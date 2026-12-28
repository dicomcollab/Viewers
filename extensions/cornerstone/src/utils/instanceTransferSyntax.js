import { imageLoader, metaData } from '@cornerstonejs/core';
import dicomImageLoader from '@cornerstonejs/dicom-image-loader';
import {
  getPersistentCachedArrayBuffer,
  setPersistentCachedImage,
  toPersistentImageCacheKey,
} from './persistentImageCache';
import { getImageRequestGeneration } from './imageRequestSession';
import { extractDicomPart10 } from './dicomPart10';
import { loadJPEGImage } from './jpegImageLoader';
import { decodeFrame, isForScreen, loadBundledImage } from './cloudFiles/bundledImageLoader';
import {
  getCloudFrameCount,
  getWholeCloudFile,
  requestCloudFrame,
} from './cloudFiles/cloudFileStore';
import { isOutOfMemoryError } from './memoryPressure';

/**
 * WADO-RS in the instance's stored (original) transfer syntax.
 *
 * The PACS keeps the original compressed upload (RLE, JPEG, …) next to the
 * decompressed copies. Asked with
 *   Accept: multipart/related; type=application/dicom; transfer-syntax=<(0002,0010)>
 * it answers with the whole instance as a DICOM file in that syntax. The file is
 * downloaded once per instance and every frame is decoded from it in the image-loader
 * workers. Any failure falls back to the regular frame request (or a JPEG, see fallbackType).
 *
 * With appConfig.cloudFileStreaming the frames are shown while the file is still arriving,
 * and the file can come straight from Azure storage (cloudFiles/cloudFileStore.ts). Without
 * it the whole file is downloaded and parsed first.
 *
 * Single images that are stored uncompressed (CT, MR, X-ray) come many in one answer, packed for
 * the way (cloudFiles/imageBundleStore.ts), when the data source and the PACS have bundles.
 *
 * Data source config:
 *   instanceTransferSyntax: {
 *     enabled: true,
 *     acceptType: 'application/dicom',   // `type=` sent in the Accept header
 *     instancePath: '/frames/1',         // appended to .../instances/{sop} for the file request
 *     transferSyntaxes: [...],           // optional allow-list (defaults below)
 *     modalities: ['US'],                // optional, all modalities when omitted
 *     multiframeOnly: true,              // optional, clips only; single images use the default
 *     fallbackType: 'image/jpeg',        // optional, frames of an instance the PACS cannot give
 *                                        // as a file; default: the frame as it is stored
 *   }
 */

/**
 * Compressed syntaxes the dicom-image-loader decode worker supports.
 * Uncompressed instances (1.2.840.10008.1.2, .1.2.1, .1.2.2) are left out on purpose:
 * their transfer-syntax=* frames are already the stored pixels, fetched one frame at a
 * time, while this path downloads and holds the whole uncompressed file (hundreds of MB
 * for a long clip). Add them through `transferSyntaxes` to force the file download.
 */
const DEFAULT_TRANSFER_SYNTAXES = [
  '1.2.840.10008.1.2.5', // RLE Lossless
  '1.2.840.10008.1.2.4.50', // JPEG Baseline
  '1.2.840.10008.1.2.4.51', // JPEG Extended
  '1.2.840.10008.1.2.4.57', // JPEG Lossless
  '1.2.840.10008.1.2.4.70', // JPEG Lossless SV1
  '1.2.840.10008.1.2.4.80', // JPEG-LS Lossless
  '1.2.840.10008.1.2.4.81', // JPEG-LS Near-lossless
  '1.2.840.10008.1.2.4.90', // JPEG 2000 Lossless
  '1.2.840.10008.1.2.4.91', // JPEG 2000
  '1.2.840.10008.1.2.4.201', // HTJ2K Lossless
  '1.2.840.10008.1.2.4.202', // HTJ2K Lossless RPCL
  '1.2.840.10008.1.2.4.203', // HTJ2K
];

const DEFAULT_INSTANCE_PATH = '/frames/1';
/** After this many instances fail for one syntax, stop requesting it at all. */
const SYNTAX_DISABLE_AFTER_FAILURES = 3;
/** xhrRequest params key read by beforeSend to set the Accept header. */
const ACCEPT_PARAM = 'ohifOriginalSyntaxAccept';

const fallbackInstances = new Set();
/** Files only the image loader's own parser can split into frames. */
const unstreamableInstances = new Set();
/** File request per clip (null: not streamed). Every frame asks for it, so it is remembered. */
const streamedClips = new Map();
const failuresBySyntax = new Map();
const disabledSyntaxes = new Set();
const warned = new Set();
/** Active data source config; null while files are not streamed. */
let getStreamingSourceConfig = null;

function warnOnce(key, ...args) {
  if (warned.has(key)) {
    return;
  }
  warned.add(key);
  console.warn('[instanceTransferSyntax]', ...args);
}

function firstValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

/** Frames of one instance share a key: the WADO-RS URL up to `/frames/`. */
function getInstanceKey(imageId) {
  const url = imageId.replace(/^wadors:/i, '');
  const framesAt = url.indexOf('/frames/');
  return framesAt === -1 ? url : url.slice(0, framesAt);
}

function getFrameIndex(imageId) {
  const match = /\/frames\/(\d+)/i.exec(imageId);
  return match ? Math.max(0, parseInt(match[1], 10) - 1) : 0;
}

function getInstanceMetadata(imageId) {
  try {
    return metaData.get('instance', imageId) || null;
  } catch {
    return null;
  }
}

/**
 * Original-syntax request for this frame's instance, or null to use the data
 * source default (transfer-syntax=*).
 */
function getOriginalSyntaxRequest(sourceConfig, imageId) {
  const config = sourceConfig?.instanceTransferSyntax;

  if (!config?.enabled || typeof imageId !== 'string' || !/^wadors:/i.test(imageId)) {
    return null;
  }

  const instanceKey = getInstanceKey(imageId);

  if (fallbackInstances.has(instanceKey)) {
    return null;
  }

  const instance = getInstanceMetadata(imageId);
  const transferSyntaxUID = String(
    firstValue(instance?.TransferSyntaxUID ?? instance?.AvailableTransferSyntaxUID) ?? ''
  ).trim();

  if (!transferSyntaxUID || disabledSyntaxes.has(transferSyntaxUID)) {
    return null;
  }

  const allowed = Array.isArray(config.transferSyntaxes)
    ? config.transferSyntaxes
    : DEFAULT_TRANSFER_SYNTAXES;

  if (!allowed.includes(transferSyntaxUID)) {
    return null;
  }

  if (Array.isArray(config.modalities) && config.modalities.length) {
    const modality = firstValue(instance?.Modality);
    if (!config.modalities.includes(modality)) {
      return null;
    }
  }

  if (config.multiframeOnly && !(Number(firstValue(instance?.NumberOfFrames)) > 1)) {
    return null;
  }

  const acceptType = config.acceptType || 'application/dicom';

  return {
    accept: `multipart/related; type=${acceptType}; transfer-syntax=${transferSyntaxUID}`,
    transferSyntaxUID,
    instanceKey,
    fileUrl: `${instanceKey}${config.instancePath ?? DEFAULT_INSTANCE_PATH}`,
  };
}

function markInstanceFallback({ instanceKey, transferSyntaxUID }, reason) {
  if (!instanceKey || fallbackInstances.has(instanceKey)) {
    return;
  }

  fallbackInstances.add(instanceKey);
  streamedClips.clear();

  const failures = (failuresBySyntax.get(transferSyntaxUID) ?? 0) + 1;
  failuresBySyntax.set(transferSyntaxUID, failures);

  if (failures >= SYNTAX_DISABLE_AFTER_FAILURES) {
    disabledSyntaxes.add(transferSyntaxUID);
  }

  warnOnce(
    `${transferSyntaxUID}|${reason}`,
    `Original transfer syntax ${transferSyntaxUID} not usable (${reason}); ` +
      'falling back to the default transfer syntax for affected instances.'
  );
}

/** `window.XMLHttpRequest` is wrapped by the image loader, so `instanceof` cannot be used. */
function getFailedXhr(reason) {
  const error = reason?.error ?? reason;
  return error && typeof error === 'object' && 'readyState' in error && typeof error.status === 'number'
    ? error
    : null;
}

/** Aborted, timed out or dropped: says nothing about whether the PACS serves the syntax. */
function isTransportFailure(reason) {
  return getFailedXhr(reason)?.status === 0;
}

function describeFailure(reason) {
  const xhr = getFailedXhr(reason);
  if (xhr) {
    return `HTTP ${xhr.status}`;
  }
  const error = reason?.error ?? reason;
  return error?.message || String(error);
}

function createInstanceFileRequest(request) {
  const { fileUrl, accept, transferSyntaxUID } = request;
  const separator = fileUrl.includes('?') ? '&' : '?';
  const cacheKey = toPersistentImageCacheKey(
    `${fileUrl}${separator}ohifTransferSyntax=${transferSyntaxUID}`
  );

  return async (_uri, imageId) => {
    const streamed = getWholeCloudFile(request.instanceKey);
    if (streamed) {
      return streamed;
    }

    const cached = await getPersistentCachedArrayBuffer(cacheKey);

    if (cached) {
      // Viewport download overlays finish on this event; a cache hit has no XHR.
      window.dispatchEvent(
        new CustomEvent('ohif:dicom-loader-xhr', {
          detail: { phase: 'end', imageId, url: fileUrl },
        })
      );
      return cached;
    }

    const response = await dicomImageLoader.internal.xhrRequest(
      fileUrl,
      imageId,
      { Accept: accept },
      { [ACCEPT_PARAM]: accept }
    );
    const part10 = response instanceof ArrayBuffer ? extractDicomPart10(response) : null;

    if (!part10) {
      throw new Error('response is not a DICOM file');
    }

    void setPersistentCachedImage(cacheKey, part10);
    return part10;
  };
}

function loadFrameFromOriginalInstance(imageId, options, request, fallbackLoader) {
  const { dataSetCacheManager, loadImageFromPromise } = dicomImageLoader.wadouri;
  const frameIndex = getFrameIndex(imageId);
  const dataSetKey = `${request.fileUrl}#transfer-syntax=${request.transferSyntaxUID}`;

  const dataSetPromise = dataSetCacheManager
    .load(dataSetKey, createInstanceFileRequest(request), imageId)
    .then(dataSet => {
      const numberOfFrames = dataSet.intString('x00280008') || 1;
      if (frameIndex >= numberOfFrames) {
        throw new Error(`file has ${numberOfFrames} frame(s), frame ${frameIndex + 1} requested`);
      }
      return dataSet;
    });

  const loadOptions = { ...options };
  delete loadOptions.loader;

  const imageLoadObject = loadImageFromPromise(
    dataSetPromise,
    imageId,
    frameIndex,
    dataSetKey,
    loadOptions
  );

  const generation = getImageRequestGeneration();
  let released = false;

  const promise = imageLoadObject.promise.then(
    image => {
      // loadImageFromPromise tags every frame with the file key. Cornerstone treats tagged
      // images as volume members: never evicted and not counted as purgeable, so a few
      // clips filled the cache for good and every later frame was dropped (black tiles).
      // The file is still released through `decache` when the frame is evicted.
      image.sharedCacheKey = undefined;
      return image;
    },
    reason => {
      released = true;
      dataSetCacheManager.unload(dataSetKey);
      // Study switched, or the download was cut: fail this frame; the next request retries.
      if (generation !== getImageRequestGeneration() || isTransportFailure(reason)) {
        throw reason;
      }
      markInstanceFallback(request, describeFailure(reason));
      return fallbackLoader(imageId, options).promise;
    }
  );

  return {
    promise,
    cancelFn: undefined,
    decache: () => {
      if (!released) {
        dataSetCacheManager.unload(dataSetKey);
      }
    },
  };
}

/** One frame as soon as it has arrived; the rest of its file keeps downloading. */
function loadFrameFromStreamedFile(imageId, options, request, fallbackLoader) {
  const generation = getImageRequestGeneration();
  const startedAt = Date.now();

  const promise = requestCloudFrame(request, getFrameIndex(imageId), {
    imageId,
    onScreen: isForScreen(options),
  })
    .then(({ bytes, transferSyntaxUID }) =>
      decodeFrame(imageId, bytes, transferSyntaxUID, options, startedAt)
    )
    .catch(reason => {
      // Study switched, connection lost, out of memory: fail this frame; the next request retries.
      if (
        generation !== getImageRequestGeneration() ||
        ['released', 'network'].includes(reason?.kind) ||
        isOutOfMemoryError(reason)
      ) {
        throw reason;
      }
      if (reason?.kind === 'layout') {
        unstreamableInstances.add(request.instanceKey);
        return loadFrameFromOriginalInstance(imageId, options, request, fallbackLoader).promise;
      }
      markInstanceFallback(request, describeFailure(reason));
      return fallbackLoader(imageId, options).promise;
    });

  return { promise, cancelFn: undefined };
}

/**
 * File request of the clip (more than one frame) this frame belongs to, for the background
 * download of whole files. Null for single images and everything that is not streamed.
 */
function getStreamedClip(imageId) {
  const sourceConfig = getStreamingSourceConfig?.();
  if (!sourceConfig?.instanceTransferSyntax?.enabled) {
    return null;
  }
  const instanceKey = getInstanceKey(imageId);
  if (unstreamableInstances.has(instanceKey)) {
    return null;
  }
  if (!streamedClips.has(instanceKey)) {
    const instance = getInstanceMetadata(imageId);
    if (!instance) {
      return null;
    }
    streamedClips.set(
      instanceKey,
      Number(firstValue(instance.NumberOfFrames)) > 1
        ? getOriginalSyntaxRequest(sourceConfig, imageId)
        : null
    );
  }
  return streamedClips.get(instanceKey);
}

function isStreamedFrameDownloaded(imageId) {
  return getFrameIndex(imageId) < getCloudFrameCount(getInstanceKey(imageId));
}

/** The background could not use a file: its frames are loaded another way from now on. */
function onStreamedFileFailed(instanceKey, error) {
  const request = streamedClips.get(instanceKey);
  if (error?.kind === 'layout') {
    unstreamableInstances.add(instanceKey);
  } else if (error?.kind === 'refused' && request) {
    markInstanceFallback(request, describeFailure(error));
  }
}

/**
 * Route `wadors:` frames of instances stored in a compressed syntax through the
 * whole-instance original-syntax download. Must run after dicomImageLoader.init().
 */
function registerOriginalSyntaxWadorsLoader(getSourceConfig, { streamFiles = false } = {}) {
  const wadorsLoader = dicomImageLoader?.wadors?.loadImage;

  if (typeof wadorsLoader !== 'function' || !dicomImageLoader?.wadouri?.dataSetCacheManager) {
    return;
  }

  getStreamingSourceConfig = streamFiles ? getSourceConfig : null;

  imageLoader.registerImageLoader('wadors', (imageId, options = {}) => {
    let request = null;
    let frameLoader = wadorsLoader;
    try {
      const sourceConfig = getSourceConfig();
      if (sourceConfig?.instanceTransferSyntax?.fallbackType === 'image/jpeg') {
        frameLoader = loadJPEGImage;
      }
      request = getOriginalSyntaxRequest(sourceConfig, imageId);
    } catch {
      request = null;
    }

    if (!request) {
      return loadBundledImage(imageId, options, frameLoader) ?? frameLoader(imageId, options);
    }
    return streamFiles && !unstreamableInstances.has(request.instanceKey)
      ? loadFrameFromStreamedFile(imageId, options, request, frameLoader)
      : loadFrameFromOriginalInstance(imageId, options, request, frameLoader);
  });
}

/** Accept header for the original-syntax file request (from xhrRequest params), if any. */
function getOriginalSyntaxAcceptFromParams(params) {
  return params?.[ACCEPT_PARAM] || null;
}

/** Study switch: failures of the previous study must not send the next one to transfer-syntax=*. */
function resetOriginalSyntaxState() {
  fallbackInstances.clear();
  unstreamableInstances.clear();
  streamedClips.clear();
  failuresBySyntax.clear();
  disabledSyntaxes.clear();
  warned.clear();
}

export {
  DEFAULT_TRANSFER_SYNTAXES,
  getFrameIndex,
  getOriginalSyntaxAcceptFromParams,
  getOriginalSyntaxRequest,
  getStreamedClip,
  isStreamedFrameDownloaded,
  onStreamedFileFailed,
  registerOriginalSyntaxWadorsLoader,
  resetOriginalSyntaxState,
};
