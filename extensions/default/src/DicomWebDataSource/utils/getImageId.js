import getWADORSImageId from './getWADORSImageId';

function isJpegWadoUriUrl(url) {
  return (
    typeof url === 'string' &&
    (url.includes('contentType=image/jpeg') || url.includes('contentType=image%2Fjpeg'))
  );
}

/** Use dicomweb-jpeg: whenever the WADO-URI requests image/jpeg (not only when transform edits the URL). */
export function normalizeJpegImageId(imageId) {
  if (
    typeof imageId === 'string' &&
    imageId.startsWith('dicomweb:') &&
    !imageId.startsWith('dicomweb-jpeg:') &&
    isJpegWadoUriUrl(imageId)
  ) {
    return `dicomweb-jpeg:${imageId.substring('dicomweb:'.length)}`;
  }
  return imageId;
}

/** Implicit, explicit and big endian, deflated: the pixels are not compressed. */
const UNCOMPRESSED_TRANSFER_SYNTAX = /^1\.2\.840\.10008\.1\.2(\.1|\.1\.99|\.2)?$/;

function firstValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * With `instanceTransferSyntax` in the data source a compressed clip loads as its original file,
 * whatever single images use: one request per picture cannot keep up with a playing clip.
 * `transferSyntaxes` there limits it to clips in these syntaxes.
 */
function isClipLoadedAsFile(config, instance) {
  const { enabled, transferSyntaxes } = config?.instanceTransferSyntax ?? {};
  if (!enabled || !(Number(firstValue(instance.NumberOfFrames)) > 1)) {
    return false;
  }

  const transferSyntaxUID = String(
    firstValue(instance.TransferSyntaxUID ?? instance.AvailableTransferSyntaxUID) ?? ''
  ).trim();
  return Array.isArray(transferSyntaxes)
    ? transferSyntaxes.includes(transferSyntaxUID)
    : Boolean(transferSyntaxUID) && !UNCOMPRESSED_TRANSFER_SYNTAX.test(transferSyntaxUID);
}

function buildInstanceWadoUrl(config, instance) {
  if (!instance) {
    throw new Error('buildInstanceWadoUrl: instance is required');
  }

  const { StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID } = instance;

  if (!StudyInstanceUID || !SeriesInstanceUID || !SOPInstanceUID) {
    throw new Error(
      `buildInstanceWadoUrl: Missing required UIDs. StudyInstanceUID: ${StudyInstanceUID}, SeriesInstanceUID: ${SeriesInstanceUID}, SOPInstanceUID: ${SOPInstanceUID}`
    );
  }

  const params = [];

  params.push('requestType=WADO');
  params.push(`studyUID=${StudyInstanceUID}`);
  params.push(`seriesUID=${SeriesInstanceUID}`);
  params.push(`objectUID=${SOPInstanceUID}`);
  params.push('contentType=application/dicom');
  params.push('transferSyntax=*');

  const paramString = params.join('&');

  if (!config || !config.wadoUriRoot) {
    throw new Error('buildInstanceWadoUrl: config.wadoUriRoot is required');
  }

  return `${config.wadoUriRoot}?${paramString}`;
}

/**
 * Obtain an imageId for Cornerstone from an image instance
 *
 * @param instance
 * @param frame
 * @param thumbnail
 * @returns {string} The imageId to be used by Cornerstone
 */
export default function getImageId({ instance, frame, config, thumbnail = false }) {
  if (!instance) {
    return;
  }

  if (instance.imageId && frame === undefined) {
    return normalizeJpegImageId(instance.imageId);
  }

  if (instance.url) {
    let imageId = instance.url;
    // Pre-built wadouri:/dicomweb: URLs (local cache dicomjson) must still
    // receive &frame=N so multiframe cine advances like dicomlocal.
    if (frame !== undefined && frame !== null) {
      const base = String(imageId).split('&frame=')[0];
      imageId = `${base}&frame=${frame}`;
    }
    return imageId;
  }

  const renderingAttr = thumbnail ? 'thumbnailRendering' : 'imageRendering';

  if (
    !isClipLoadedAsFile(config, instance) &&
    (!config || !config[renderingAttr] || config[renderingAttr] === 'wadouri')
  ) {
    if (!config || !config.wadoUriRoot) {
      console.warn('getImageId: config or wadoUriRoot is missing');
      return;
    }

    try {
      let wadouri = buildInstanceWadoUrl(config, instance);

      // Apply wadouriTransform if it exists in the config
      if (config.wadouriTransform && typeof config.wadouriTransform === 'function') {
        try {
          wadouri = config.wadouriTransform(wadouri);
        } catch (error) {
          console.error('Error applying wadouriTransform:', error);
          // Continue with original URL if transform fails
        }
      }

      const useJPEGProtocol = isJpegWadoUriUrl(wadouri);
      const protocol = useJPEGProtocol ? 'dicomweb-jpeg:' : 'dicomweb:';
      let imageId = protocol + wadouri;
      if (frame !== undefined) {
        imageId += '&frame=' + frame;
      }

      return imageId;
    } catch (error) {
      console.error('Error in getImageId (wadouri):', error);
      // Return undefined to let the caller handle the error
      return;
    }
  } else {
    try {
      return getWADORSImageId(instance, config, frame); // WADO-RS Retrieve Frame
    } catch (error) {
      console.error('Error in getImageId (wadors):', error);
      return;
    }
  }
}
