import { isJpegRenderedImageId } from './getRelatedImageIds';

/** Hanging protocols that build a 3D volume from one series (MPR and 3D layouts). */
const VOLUME_PROTOCOL_IDS = new Set([
  'mpr',
  'primaryAxial',
  'fourUp',
  'main3D',
  'only3D',
  'primary3D',
  'mprAnd3DVolumeViewport',
]);

export function isVolumeProtocolId(protocolId: unknown): boolean {
  return typeof protocolId === 'string' && VOLUME_PROTOCOL_IDS.has(protocolId);
}

/**
 * True when the series loads as server rendered 8-bit JPEG (window already applied).
 * No volume and no Hounsfield Units can be computed from those pixels.
 */
export function isRenderedJpegDisplaySet(dataSource, displaySet): boolean {
  if (!displaySet) {
    return false;
  }
  try {
    return isJpegRenderedImageId(dataSource?.getImageIdsForDisplaySet?.(displaySet)?.[0]);
  } catch {
    return false;
  }
}
