import { cache } from '@cornerstonejs/core';
import { getImageRequestGeneration } from '../imageRequestSession';
import {
  getFrameIndex,
  getStreamedClip,
  isStreamedFrameDownloaded,
} from '../instanceTransferSyntax';
import { getJpegUrlOfWadoRsFrame } from '../jpegWadoUriUtils';

/**
 * Study panel pictures of clips. The PACS keeps a JPEG of every frame (about 90 KB), so a
 * thumbnail does not have to start the download of its whole clip.
 */

/** Size of Cornerstone's thumbnails. */
const THUMBNAIL_SIZE = 256;
/** Few at a time: the clips on screen need the connections. */
const MAX_REQUESTS = 2;
const REQUEST_TIMEOUT_MS = 20_000;

let getRequestHeaders: () => Record<string, string> = () => ({});
let running = 0;
const waiting: (() => void)[] = [];

function configureClipPreviews(options: { getRequestHeaders: () => Record<string, string> }): void {
  getRequestHeaders = options.getRequestHeaders;
}

async function takeTurn(): Promise<() => void> {
  if (running >= MAX_REQUESTS) {
    await new Promise<void>(resolve => waiting.push(resolve));
  } else {
    running += 1;
  }
  return () => {
    const next = waiting.shift();
    if (next) {
      next();
    } else {
      running -= 1;
    }
  };
}

async function drawThumbnail(picture: Blob): Promise<string> {
  const image = await createImageBitmap(picture);
  const canvas = document.createElement('canvas');
  canvas.width = THUMBNAIL_SIZE;
  canvas.height = THUMBNAIL_SIZE;
  const context = canvas.getContext('2d');
  context.fillRect(0, 0, THUMBNAIL_SIZE, THUMBNAIL_SIZE);

  const scale = Math.min(THUMBNAIL_SIZE / image.width, THUMBNAIL_SIZE / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  context.imageSmoothingQuality = 'high';
  context.drawImage(
    image,
    (THUMBNAIL_SIZE - width) / 2,
    (THUMBNAIL_SIZE - height) / 2,
    width,
    height
  );
  image.close();
  return canvas.toDataURL();
}

/**
 * Data URL for the thumbnail of a clip, or null when it is made from the image itself: not a
 * clip that downloads as a whole file, the frame is here already, or there is no JPEG of it.
 */
async function getClipPreviewSrc(imageId: string): Promise<string | null> {
  const clip = getStreamedClip(imageId);
  const url =
    clip && getJpegUrlOfWadoRsFrame(`${clip.instanceKey}/frames/${getFrameIndex(imageId) + 1}`);
  if (!url) {
    return null;
  }

  const generation = getImageRequestGeneration();
  const isHere = () => cache.isLoaded(imageId) || isStreamedFrameDownloaded(imageId);
  const endTurn = await takeTurn();
  try {
    if (generation !== getImageRequestGeneration()) {
      throw new Error('study closed');
    }
    if (isHere()) {
      return null;
    }
    const picture = await fetch(url, {
      headers: { Accept: 'image/jpeg', ...getRequestHeaders() },
      priority: 'low',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }).then(
      response => (response.ok ? response.blob() : null),
      () => null
    );
    return picture && (await drawThumbnail(picture).catch(() => null));
  } finally {
    endTurn();
  }
}

export { configureClipPreviews, getClipPreviewSrc };
