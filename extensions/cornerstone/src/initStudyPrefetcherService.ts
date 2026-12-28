import {
  cache,
  imageLoadPoolManager,
  imageLoader,
  Enums,
  eventTarget,
  EVENTS as csEvents,
} from '@cornerstonejs/core';
import { getBundledImage } from './utils/cloudFiles/bundledImages';
import { setBackgroundFiles, setBackgroundFilesListener } from './utils/cloudFiles/cloudFileStore';
import {
  isBundledImageDownloaded,
  setBackgroundImages,
  setBundledImagesListener,
} from './utils/cloudFiles/imageBundleStore';
import {
  getStreamedClip,
  isStreamedFrameDownloaded,
  onStreamedFileFailed,
} from './utils/instanceTransferSyntax';
import { onCloudFramesArrived } from './utils/usClipBufferStore';

const { Events } = Enums;

function initStudyPrefetcherService(servicesManager: AppTypes.ServicesManager) {
  const { studyPrefetcherService } = servicesManager.services;

  studyPrefetcherService.requestType = Enums.RequestType.Prefetch;
  studyPrefetcherService.imageLoadPoolManager = imageLoadPoolManager;
  studyPrefetcherService.imageLoader = imageLoader;

  // A load object exists from the moment a request starts; only a loaded entry
  // is decoded and resident. isLoaded() is checked first because getImage and
  // getImageLoadObject refresh the entry's LRU timestamp (status checks must not).
  studyPrefetcherService.cache = {
    isImageCached(imageId: string): boolean {
      return cache.isLoaded(imageId);
    },
    isImageLoading(imageId: string): boolean {
      return !cache.isLoaded(imageId) && Boolean(cache.getImageLoadObject(imageId));
    },
    getImageSizeInBytes(imageId: string): number {
      return Number(cache.getImage(imageId)?.sizeInBytes) || 0;
    },
    getMaxCacheSizeInBytes(): number {
      return cache.getMaxCacheSize();
    },
  };

  // Cloud studies: clips come as whole files, single images many in one answer. Both stay
  // compressed in memory.
  studyPrefetcherService.fileDownloader = {
    getFileKey: imageId =>
      getBundledImage(imageId)?.key ?? getStreamedClip(imageId)?.instanceKey ?? null,
    isFrameDownloaded: imageId =>
      isBundledImageDownloaded(imageId) || isStreamedFrameDownloaded(imageId),
    setBackgroundFiles: imageIds => {
      setBackgroundImages(imageIds.map(getBundledImage).filter(Boolean));
      setBackgroundFiles(imageIds.map(getStreamedClip).filter(Boolean));
    },
  };
  setBundledImagesListener({
    onImages: keys => studyPrefetcherService.notifyFileFrames(...keys),
    onFailed: keys => studyPrefetcherService.notifyFileFailed(...keys),
    onMemoryFull: () => studyPrefetcherService.notifyFileMemoryFull(),
    onRemoved: keys => studyPrefetcherService.notifyFileRemoved(...keys),
  });
  setBackgroundFilesListener({
    onFrames: fileKey => {
      studyPrefetcherService.notifyFileFrames(fileKey);
      onCloudFramesArrived(fileKey);
    },
    onFailed: (fileKey, error) => {
      onStreamedFileFailed(fileKey, error);
      studyPrefetcherService.notifyFileFailed(fileKey);
    },
    onMemoryFull: () => studyPrefetcherService.notifyFileMemoryFull(),
    onRemoved: fileKey => studyPrefetcherService.notifyFileRemoved(fileKey),
  });

  eventTarget.addEventListener(csEvents.IMAGE_CACHE_IMAGE_REMOVED, (evt: CustomEvent) => {
    const imageId = evt?.detail?.imageId;
    if (imageId) {
      studyPrefetcherService.notifyImageEvicted(imageId);
    }
  });

  studyPrefetcherService.imageLoadEventsManager = {
    addEventListeners(onImageLoaded, onImageLoadFailed) {
      eventTarget.addEventListener(csEvents.IMAGE_LOADED, onImageLoaded);
      eventTarget.addEventListener(csEvents.IMAGE_LOAD_FAILED, onImageLoadFailed);

      return [
        {
          unsubscribe: () => eventTarget.removeEventListener(csEvents.IMAGE_LOADED, onImageLoaded),
        },
        {
          unsubscribe: () =>
            eventTarget.removeEventListener(csEvents.IMAGE_LOAD_FAILED, onImageLoadFailed),
        },
      ];
    },
  };

  const onVolumeModified = (evt: CustomEvent) => {
    const detail = evt?.detail || {};
    const volumeId = detail?.volumeId;
    if (!volumeId) {
      return;
    }

    const volume = cache.getVolume(volumeId) as
      | {
          loadStatus?: {
            framesProcessed?: number;
            framesLoaded?: number;
            totalNumFrames?: number;
          };
          imageIds?: string[];
        }
      | undefined;

    // Different cornerstone versions report different keys; normalize them.
    const framesProcessed =
      detail?.framesProcessed ??
      detail?.framesLoaded ??
      volume?.loadStatus?.framesProcessed ??
      volume?.loadStatus?.framesLoaded;
    const numberOfFrames =
      detail?.numberOfFrames ??
      detail?.totalNumFrames ??
      volume?.loadStatus?.totalNumFrames ??
      volume?.imageIds?.length;

    if (framesProcessed == null || numberOfFrames == null) {
      return;
    }
    studyPrefetcherService.notifyVolumeStreamProgress(volumeId, framesProcessed, numberOfFrames);
  };

  const onVolumeLoadingCompleted = (evt: CustomEvent) => {
    const volumeId = evt?.detail?.volumeId;
    if (volumeId) {
      studyPrefetcherService.notifyVolumeFullyLoaded(volumeId);
    }
  };

  eventTarget.addEventListener(Events.IMAGE_VOLUME_MODIFIED, onVolumeModified);
  eventTarget.addEventListener(Events.IMAGE_VOLUME_LOADING_COMPLETED, onVolumeLoadingCompleted);
}

export default initStudyPrefetcherService;
