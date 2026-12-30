import OHIF, {
  errorHandler,
  isMissingInstanceLoadError,
  shouldSuppressBenignViewerError,
} from '@ohif/core';
import React from 'react';

import * as cornerstone from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import {
  init as cs3DInit,
  eventTarget,
  EVENTS,
  metaData,
  volumeLoader,
  imageLoadPoolManager,
  getEnabledElement,
  Settings,
  utilities as csUtilities,
} from '@cornerstonejs/core';
import {
  cornerstoneStreamingImageVolumeLoader,
  cornerstoneStreamingDynamicImageVolumeLoader,
} from '@cornerstonejs/core/loaders';

import RequestTypes from '@cornerstonejs/core/enums/RequestType';

import initWADOImageLoader from './initWADOImageLoader';
import initCornerstoneTools from './initCornerstoneTools';

/**
 * cache.putImageLoadObject returns a promise that rethrows load errors, and
 * loadAndCacheImage drops it — so every failed frame (network blip, 404) became
 * an "Uncaught (in promise)" error. Failures are still reported through
 * IMAGE_LOAD_FAILED and the caller's own promise; only the orphan is handled.
 */
function markImageCacheRejectionsHandled(): void {
  const imageCache = cornerstone.cache as unknown as {
    putImageLoadObject: (imageId: string, imageLoadObject: unknown) => Promise<void>;
    __ohifRejectionsHandled?: boolean;
  };
  if (imageCache.__ohifRejectionsHandled) {
    return;
  }
  const putImageLoadObject = imageCache.putImageLoadObject.bind(imageCache);
  imageCache.putImageLoadObject = (imageId, imageLoadObject) => {
    const promise = putImageLoadObject(imageId, imageLoadObject);
    promise?.catch?.(error => {
      // Decoding into a new buffer failed: free cached frames so the retry fits.
      if (isOutOfMemoryError(error)) {
        relieveMemoryPressure('image decode');
      }
    });
    return promise;
  };
  imageCache.__ohifRejectionsHandled = true;
}

// Import image cache module to ensure it initializes early
// This sets up window.__OHIF_IMAGE_CACHE__ before image loading starts
try {
  // Dynamic import to avoid breaking if module doesn't exist
  import('../../default/src/DicomWebDataSource/utils/imageCache.js').catch(() => {
    // Silently fail - image cache is optional
  });
} catch (e) {
  // Ignore import errors
}

import { connectToolsToMeasurementService } from './initMeasurementService';
import initCineService from './initCineService';
import { initUsFrameDistribution } from './utils/usFrameDistributionUtils';
import { initUsInstanceFrameState } from './utils/usInstanceFrameState';
import {
  configureUsClipBuffer,
  getClipBufferStats,
  initUsClipBuffering,
} from './utils/usClipBufferStore';
import { initViewportDemandCoordinator } from './utils/viewportDemandCoordinator';
import { getCloudFileStats } from './utils/cloudFiles/cloudFileStore';
import { getImageBundleStats } from './utils/cloudFiles/imageBundleStore';
import { configureCineBufferPolicy } from './utils/cineBufferPolicy';
import {
  configureCloudColorDecode,
  configureLocalCachePerformance,
} from './utils/localCachePerformanceProfile';
import { installPerfDebugHandle, registerPerfSnapshotProvider } from './utils/viewerPerfMetrics';
import { installTileDiagnostics } from './utils/tileDiagnostics';
import patchStackViewportDestroyedGuard from './utils/patchStackViewportDestroyedGuard';
import presetColorPixelRange from './utils/presetColorPixelRange';
import { isAbortedImageLoadError, toHttpLoadFailure } from './utils/isAbortedImageLoadError';
import {
  installMemoryPressureManager,
  isOutOfMemoryError,
  onMemoryRestore,
  relieveMemoryPressure,
} from './utils/memoryPressure';
import { restoreStackViewportImage } from './utils/safeViewportFrameUtils';
import { installRenderLoopGuard } from './utils/renderLoopGuard';
import initStudyPrefetcherService from './initStudyPrefetcherService';
import { initVolumeLoadPriority } from './utils/volumeLoadPriority';
import interleaveCenterLoader from './utils/interleaveCenterLoader';
import nthLoader from './utils/nthLoader';
import interleaveTopToBottom from './utils/interleaveTopToBottom';
import initContextMenu from './initContextMenu';
import initDoubleClick from './initDoubleClick';
import initViewTiming from './utils/initViewTiming';
import { syncImageNumberOfComponents } from './utils/syncImageNumberOfComponents';
import { ensureImagePreScale } from './utils/ensureImagePreScale';
import { colormaps } from './utils/colormaps';
import { SegmentationRepresentations } from '@cornerstonejs/tools/enums';
import { useLutPresentationStore } from './stores/useLutPresentationStore';
import { usePositionPresentationStore } from './stores/usePositionPresentationStore';
import { useSegmentationPresentationStore } from './stores/useSegmentationPresentationStore';
import { imageRetrieveMetadataProvider } from '@cornerstonejs/core/utilities';
import { initializeWebWorkerProgressHandler } from './utils/initWebWorkerProgressHandler';

const { registerColormap } = csUtilities.colormap;

// TODO: Cypress tests are currently grabbing this from the window?
(window as any).cornerstone = cornerstone;
(window as any).cornerstoneTools = cornerstoneTools;
/**
 *
 */
export default async function init({
  servicesManager,
  commandsManager,
  extensionManager,
  appConfig,
}: withAppTypes): Promise<void> {
  // Use a public library path of PUBLIC_URL plus the component name
  // This safely separates components that are loaded as-is.
  window.PUBLIC_LIB_URL ||= './${component}/';

  // Note: this should run first before initializing the cornerstone
  // DO NOT CHANGE THE ORDER

  await cs3DInit({
    peerImport: appConfig.peerImport,
  });

  patchStackViewportDestroyedGuard();
  presetColorPixelRange();
  installRenderLoopGuard();

  // For debugging e2e tests that are failing on CI
  cornerstone.setUseCPURendering(Boolean(appConfig.useCPURendering));

  cornerstone.setConfiguration({
    ...cornerstone.getConfiguration(),
    rendering: {
      ...cornerstone.getConfiguration().rendering,
      strictZSpacingForVolumeViewport: appConfig.strictZSpacingForVolumeViewport,
    },
  });

  // Device-sized cache budget (appConfig.maxCacheSize overrides it), trimmed in
  // hidden tabs and after allocation failures so several open studies fit in memory.
  installMemoryPressureManager({ configuredMaxCacheSize: appConfig.maxCacheSize });
  onMemoryRestore(() => {
    cornerstone.getRenderingEngines().forEach(engine => {
      if (engine.hasBeenDestroyed) {
        return;
      }
      engine.getViewports().forEach(viewport => {
        void restoreStackViewportImage(viewport);
      });
    });
  });

  initCornerstoneTools();

  Settings.getRuntimeSettings().set('useCursors', Boolean(appConfig.useCursors));

  const {
    userAuthenticationService,
    customizationService,
    uiModalService,
    uiNotificationService,
    cornerstoneViewportService,
    hangingProtocolService,
    viewportGridService,
    segmentationService,
    measurementService,
    colorbarService,
    displaySetService,
    toolbarService,
  } = servicesManager.services;

  toolbarService.registerEventForToolbarUpdate(colorbarService, [
    colorbarService.EVENTS.STATE_CHANGED,
  ]);

  toolbarService.registerEventForToolbarUpdate(segmentationService, [
    segmentationService.EVENTS.SEGMENTATION_MODIFIED,
    segmentationService.EVENTS.SEGMENTATION_REPRESENTATION_MODIFIED,
    segmentationService.EVENTS.SEGMENTATION_ANNOTATION_CUT_MERGE_PROCESS_COMPLETED,
  ]);

  window.services = servicesManager.services;
  window.extensionManager = extensionManager;
  window.commandsManager = commandsManager;

  if (appConfig.showCPUFallbackMessage && cornerstone.getShouldUseCPURendering()) {
    _showCPURenderingModal(uiModalService, hangingProtocolService);
  }
  const { getPresentationId: getLutPresentationId } = useLutPresentationStore.getState();

  const { getPresentationId: getSegmentationPresentationId } =
    useSegmentationPresentationStore.getState();

  const { getPresentationId: getPositionPresentationId } = usePositionPresentationStore.getState();

  // register presentation id providers
  viewportGridService.addPresentationIdProvider(
    'positionPresentationId',
    getPositionPresentationId
  );
  viewportGridService.addPresentationIdProvider('lutPresentationId', getLutPresentationId);
  viewportGridService.addPresentationIdProvider(
    'segmentationPresentationId',
    getSegmentationPresentationId
  );

  cornerstoneTools.segmentation.config.style.setStyle(
    { type: SegmentationRepresentations.Contour },
    {
      renderFill: false,
    }
  );

  const metadataProvider = OHIF.classes.MetadataProvider;

  volumeLoader.registerVolumeLoader(
    'cornerstoneStreamingImageVolume',
    cornerstoneStreamingImageVolumeLoader
  );

  volumeLoader.registerVolumeLoader(
    'cornerstoneStreamingDynamicImageVolume',
    cornerstoneStreamingDynamicImageVolumeLoader
  );

  // Register strategies using the wrapper
  const imageLoadStrategies = {
    interleaveCenter: interleaveCenterLoader,
    interleaveTopToBottom: interleaveTopToBottom,
    nth: nthLoader,
  };

  Object.entries(imageLoadStrategies).forEach(([name, strategyFn]) => {
    hangingProtocolService.registerImageLoadStrategy(
      name,
      createMetadataWrappedStrategy(strategyFn)
    );
  });

  // add metadata providers
  metaData.addProvider(
    csUtilities.calibratedPixelSpacingMetadataProvider.get.bind(
      csUtilities.calibratedPixelSpacingMetadataProvider
    )
  ); // this provider is required for Calibration tool
  metaData.addProvider(metadataProvider.get.bind(metadataProvider), 9999);

  // Fallback so Cornerstone never reads scalingModule.scaled from undefined (PT / multiframe / JPEG).
  metaData.addProvider((type, imageId) => {
    if (type !== 'scalingModule' || !imageId) {
      return;
    }
    const scaling = metadataProvider.get('scalingModule', imageId);
    return {
      scaled: false,
      ...(typeof scaling === 'object' && scaling ? scaling : {}),
    };
  }, 10000);

  markImageCacheRejectionsHandled();

  // These are set reasonably low to allow for interleaved retrieves and slower
  // connections.
  imageLoadPoolManager.maxNumRequests = {
    [RequestTypes.Interaction]: appConfig?.maxNumRequests?.interaction || 10,
    [RequestTypes.Thumbnail]: appConfig?.maxNumRequests?.thumbnail || 5,
    [RequestTypes.Prefetch]: appConfig?.maxNumRequests?.prefetch || 5,
    [RequestTypes.Compute]: appConfig?.maxNumRequests?.compute || 10,
  };

  initWADOImageLoader(userAuthenticationService, appConfig, extensionManager);

  // Keep VTK component count aligned with pixel buffer (OT / PALETTE / JPEG metadata mismatches).
  eventTarget.addEventListener(EVENTS.IMAGE_LOADED, (evt: CustomEvent) => {
    const image = evt.detail?.image;
    if (image) {
      syncImageNumberOfComponents(image);
      ensureImagePreScale(image);
    }
  });

  /* Measurement Service */
  this.measurementServiceSource = connectToolsToMeasurementService({
    servicesManager,
    commandsManager,
    extensionManager,
  });

  configureCineBufferPolicy(appConfig.cineBuffer);
  initCineService(servicesManager);
  initUsInstanceFrameState(servicesManager);
  configureUsClipBuffer(appConfig.usClipBuffer);
  configureLocalCachePerformance(appConfig.localCachePerformance);
  configureCloudColorDecode(appConfig.workerColorJpegDecode);
  initUsClipBuffering(servicesManager);
  installTileDiagnostics(servicesManager);
  initUsFrameDistribution(servicesManager);
  initStudyPrefetcherService(servicesManager);
  initVolumeLoadPriority(servicesManager);
  initViewportDemandCoordinator(servicesManager, {
    maxInitialPhaseMs: appConfig.viewportDemand?.maxInitialPhaseMs,
  });
  registerPerfSnapshotProvider('imageCache', () => ({
    sizeMB: Math.round(cornerstone.cache.getCacheSize() / (1024 * 1024)),
    maxMB: Math.round(cornerstone.cache.getMaxCacheSize() / (1024 * 1024)),
  }));
  registerPerfSnapshotProvider('requestPool', () => {
    const pool = imageLoadPoolManager as unknown as {
      numRequests?: Record<string, number>;
      getRequestPool: () => Record<string, Record<string, unknown[]>>;
    };
    const queued = {};
    Object.entries(pool.getRequestPool() ?? {}).forEach(([type, byPriority]) => {
      queued[type] = Object.values(byPriority ?? {}).reduce(
        (sum: number, requests) => sum + (Array.isArray(requests) ? requests.length : 0),
        0
      );
    });
    return { running: { ...(pool.numRequests ?? {}) }, queued };
  });
  registerPerfSnapshotProvider('clipBuffer', getClipBufferStats);
  registerPerfSnapshotProvider('cloudFiles', getCloudFileStats);
  registerPerfSnapshotProvider('imageBundles', getImageBundleStats);
  registerPerfSnapshotProvider('studyPrefetcher', () =>
    servicesManager.services.studyPrefetcherService?.getStats?.()
  );
  installPerfDebugHandle();

  measurementService.subscribe(measurementService.EVENTS.JUMP_TO_MEASUREMENT, evt => {
    const { measurement } = evt;
    const { uid: annotationUID } = measurement;
    commandsManager.runCommand('jumpToMeasurementViewport', { measurement, annotationUID, evt });
  });

  // When a custom image load is performed, update the relevant viewports
  hangingProtocolService.subscribe(
    hangingProtocolService.EVENTS.CUSTOM_IMAGE_LOAD_PERFORMED,
    volumeInputArrayMap => {
      const { lutPresentationStore } = useLutPresentationStore.getState();
      const { segmentationPresentationStore } = useSegmentationPresentationStore.getState();
      const { positionPresentationStore } = usePositionPresentationStore.getState();

      for (const entry of volumeInputArrayMap.entries()) {
        const [viewportId, volumeInputArray] = entry;
        const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);

        const ohifViewport = cornerstoneViewportService.getViewportInfo(viewportId);

        const { presentationIds } = ohifViewport.getViewportOptions();

        const presentations = {
          positionPresentation: positionPresentationStore[presentationIds?.positionPresentationId],
          lutPresentation: lutPresentationStore[presentationIds?.lutPresentationId],
          segmentationPresentation:
            segmentationPresentationStore[presentationIds?.segmentationPresentationId],
        };

        cornerstoneViewportService.setVolumesForViewport(viewport, volumeInputArray, presentations);
      }
    }
  );

  initContextMenu({
    cornerstoneViewportService,
    customizationService,
    commandsManager,
  });

  initDoubleClick({
    customizationService,
    commandsManager,
  });

  /**
   * Runs error handler for failed requests.
   * @param event
   */
  const imageLoadFailedHandler = ({ detail }) => {
    const error = detail?.error ?? detail;

    // Cine/paging cancels in-flight frames (status 0 / status undefined).
    // That is not CORS — do not log or treat as a failed study load.
    // Rejections without an HTTP status (empty reason, decode failure) are not HTTP
    // errors; cine re-requests the frame every tick, so forwarding them floods the console.
    const httpFailure = toHttpLoadFailure(error);
    if (
      !httpFailure ||
      isMissingInstanceLoadError(httpFailure) ||
      isAbortedImageLoadError(httpFailure) ||
      shouldSuppressBenignViewerError(httpFailure)
    ) {
      return;
    }

    const handler = errorHandler.getHTTPErrorHandler();
    handler(httpFailure);
  };

  eventTarget.addEventListener(EVENTS.IMAGE_LOAD_FAILED, imageLoadFailedHandler);
  eventTarget.addEventListener(EVENTS.IMAGE_LOAD_ERROR, imageLoadFailedHandler);

  const getDisplaySetFromVolumeId = (volumeId: string) => {
    const allDisplaySets = displaySetService.getActiveDisplaySets();
    const volume = cornerstone.cache.getVolume(volumeId);
    const imageIds = volume.imageIds;
    return allDisplaySets.find(ds => ds.imageIds?.some(id => imageIds.includes(id)));
  };

  function elementEnabledHandler(evt) {
    const { element } = evt.detail;
    const { viewport } = getEnabledElement(element);
    initViewTiming({ element });

    element.addEventListener(EVENTS.CAMERA_RESET, evt => {
      const { element } = evt.detail;
      const enabledElement = getEnabledElement(element);
      if (!enabledElement) {
        return;
      }
      const { viewportId } = enabledElement;
      commandsManager.runCommand('resetCrosshairs', { viewportId });
    });

    // limitation: currently supporting only volume viewports with fusion
    if (viewport.type !== cornerstone.Enums.ViewportType.ORTHOGRAPHIC) {
      return;
    }
  }

  eventTarget.addEventListener(EVENTS.ELEMENT_ENABLED, elementEnabledHandler.bind(null));

  colormaps.forEach(registerColormap);

  // Event listener
  eventTarget.addEventListenerDebounced(
    EVENTS.ERROR_EVENT,
    ({ detail }) => {
      if (
        isMissingInstanceLoadError(detail) ||
        isMissingInstanceLoadError(detail?.error) ||
        isMissingInstanceLoadError({ message: detail?.message })
      ) {
        return;
      }

      // Create a stable ID for deduplication based on error type and message
      const errorId = `cornerstone-error-${detail.type}-${detail.message.substring(0, 50)}`;

      uiNotificationService.show({
        title: detail.type,
        message: detail.message,
        type: 'error',
        id: errorId,
        allowDuplicates: false, // Prevent duplicate error notifications
        deduplicationInterval: 30000, // 30 seconds deduplication window
      });
    },
    100
  );

  // Subscribe to actor events to dynamically update colorbars

  // Call this function when initializing
  initializeWebWorkerProgressHandler(servicesManager.services.uiNotificationService);
}

/**
 * Creates a wrapped image load strategy with metadata handling
 * @param strategyFn - The image loading strategy function to wrap
 * @returns A wrapped strategy function that handles metadata configuration
 */
const createMetadataWrappedStrategy = (strategyFn: (args: any) => any) => {
  return (args: any) => {
    const clonedConfig = imageRetrieveMetadataProvider.clone();
    imageRetrieveMetadataProvider.clear();

    try {
      const result = strategyFn(args);
      return result;
    } finally {
      // Ensure metadata is always restored, even if there's an error
      setTimeout(() => {
        imageRetrieveMetadataProvider.restore(clonedConfig);
      }, 10);
    }
  };
};

function CPUModal() {
  return (
    <div>
      <p>
        Your computer does not have enough GPU power to support the default GPU rendering mode. OHIF
        has switched to CPU rendering mode. Please note that CPU rendering does not support all
        features such as Volume Rendering, Multiplanar Reconstruction, and Segmentation Overlays.
      </p>
    </div>
  );
}

function _showCPURenderingModal(uiModalService, hangingProtocolService) {
  const callback = progress => {
    if (progress === 100) {
      uiModalService.show({
        content: CPUModal,
        title: 'OHIF Fell Back to CPU Rendering',
      });

      return true;
    }
  };

  const { unsubscribe } = hangingProtocolService.subscribe(
    hangingProtocolService.EVENTS.PROTOCOL_CHANGED,
    () => {
      const done = callback(100);

      if (done) {
        unsubscribe();
      }
    }
  );
}
