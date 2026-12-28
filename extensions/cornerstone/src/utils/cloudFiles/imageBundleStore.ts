import { cache, Enums } from '@cornerstonejs/core';
import { getStacksOnScreen, StackOnScreen } from '../dataSetCacheBudget';
import { isOutOfMemoryError, relieveMemoryPressure } from '../memoryPressure';
import { isInitialFramesPhase, subscribeInitialFramesPhase } from '../viewportDemandCoordinator';
import {
  BundledImage,
  excludeBundleServer,
  excludeFromBundles,
  getBundledImage,
  getBundleUrl,
  resetBundledImages,
} from './bundledImages';
import { AnswerError, CloudFileError, NoDataError } from './cloudErrors';
import {
  changeUsedCloudMemory,
  getCloudMemoryBudget,
  getUsedCloudMemory,
  isBehindOtherViewer,
  lowerCloudMemoryBudget,
  subscribeBehindOtherViewer,
} from './cloudMemory';
import { IMAGE_FORMAT, ImageBundleParser } from './imageBundleParser';
import { getOpenStudyUids } from './studyFileLinks';
import { dispatchTileProgress, PROGRESS_INTERVAL_MS } from './tileProgress';

/**
 * Downloads the single images of a cloud study, many in one answer (PACS: POST
 * {wadoRoot}/image-bundles/{StudyInstanceUID}). A CT study has more than 1,000 images: one request
 * for each of them takes much longer than the images themselves.
 *
 * Images on screen go first, then the ones next to them, then the rest of their series, then the
 * list of the study prefetcher. All stay compressed in memory, within the budget of cloudMemory.ts,
 * and are decoded when they are shown. An image that cannot come this way is loaded on its own, as
 * it was before there were bundles.
 */

/** What happens to the images of the background list, for the study prefetcher. */
export type BundledImagesListener = {
  onImages: (keys: string[]) => void;
  /** These have to be loaded on their own. */
  onFailed: (keys: string[]) => void;
  /** The rest of the list does not fit into memory and is not downloaded. */
  onMemoryFull: () => void;
  onRemoved: (keys: string[]) => void;
};

type Waiter = { resolve: (bytes: Uint8Array) => void; reject: (error: unknown) => void };

type PackedImage = {
  image: BundledImage;
  /** Still compressed; null until all of it has arrived. */
  bytes: Uint8Array | null;
  waiters: Waiter[];
  /** Running bundles it is part of: two when the screen could not wait for the first one. */
  bundles: Set<Bundle>;
  /** In the background list. */
  isWanted: boolean;
  /** Lower goes first. */
  order: number;
  onScreen: boolean;
  isVisible: boolean;
  /** Its tile shows another image now, also when this one is still awaited. */
  hasLeftScreen: boolean;
  askedForScreenAt: number;
  /** Last time it was on screen or handed out, 0 = only downloaded so far. */
  usedAt: number;
  /** Image whose tile shows the progress of the download. */
  tileImageId: string;
  progressSentAt: number;
};

type Bundle = {
  images: PackedImage[];
  isForScreen: boolean;
  run: AbortController;
  startedAt: number;
  lastDataAt: number;
  /** Position of the image that is arriving now, -1 before the answer. */
  arriving: number;
  notGiven: PackedImage[];
};

const MB = 1024 * 1024;

/** HTTP/1.1: a browser opens 6 connections to a server. */
const MAX_CONNECTIONS = 6;
/** Two connections stay free: one for the image on screen and one for the images next to it. */
const MAX_IN_ADVANCE = 4;
/** Images next to the one on screen: in the direction of scrolling, and behind it. */
const NEAR_AHEAD = 8;
const NEAR_BEHIND = 2;

/** Short enough to follow a doctor who goes to another place, long enough for a slow connection. */
const BUNDLE_DURATION_MS = 3000;
const ORIGINALS_PER_BUNDLE = { first: 8, min: 4, max: 24 };
const PREVIEWS_PER_BUNDLE = { first: 16, min: 8, max: 48 };
const MAX_RAW_BYTES = 16 * MB;
/** The PACS answers when the whole bundle is ready, so big images for the screen come alone. */
const MAX_RAW_BYTES_FOR_SCREEN = 4 * MB;
/** Size of a packed image before the first one has arrived. */
const EXPECTED_PACKED_SHARE = 0.3;

/** Other bundles give the line to an image on screen that would take longer than this. */
const SCREEN_PATIENCE_MS = 500;
/** Then the background waits a moment: a doctor who scrolls soon needs the next image. */
const PAUSE_AFTER_SCREEN_MS = 1000;
const LINE_SPEED_WINDOW_MS = 1500;
/** An image asked for by a tile counts as on screen this long, until the tile shows it. */
const ON_SCREEN_GRACE_MS = 3000;

const CHECK_INTERVAL_MS = 300;
const NO_DATA_MS = 30_000;
const RETRY_DELAYS_MS = [500, 2000, 5000, 10_000, 20_000, 30_000];
/** Something may block bundles that never worked. Images load without them too, so do not wait. */
const NO_FIRST_ANSWER_MS = 5000;
const MAX_FAILURES_AT_START = 1;
const NO_SUCH_ROUTE = [404, 405, 501];
/** So many images of a series not given, and none given: the others are not asked for either. */
const MIN_IMAGES_TO_JUDGE_SERIES = 4;
/** The study panel redraws for every report. */
const REPORT_INTERVAL_MS = 500;

const entries = new Map<string, PackedImage>();
const running = new Set<Bundle>();
const arrivedKeys = new Set<string>();
/** Where every stack on screen was last, and in which direction it was scrolled. */
const positions = new WeakMap<string[], { index: number; direction: number }>();
let backgroundList: PackedImage[] = [];
let listener: BundledImagesListener | null = null;
let getRequestHeaders: () => Record<string, string> = () => ({});

let imagesPerBundle = 0;
/** Which stack on screen gets the free places of the next bundle. */
let turn = 0;
const packing = { packedBytes: 0, rawBytes: 0 };
const line = { bytesPerMs: 0, received: 0, since: 0 };

let backgroundPausedUntil = 0;
let hasWorked = false;
let failures = 0;
let failedAt = 0;
let retryAt = 0;

let isInstalled = false;
let isScheduled = false;
let checkTimer: ReturnType<typeof setTimeout> | null = null;
let reportTimer: ReturnType<typeof setTimeout> | null = null;
const stats = { bundles: 0, forScreen: 0, images: 0, notGiven: 0, twice: 0, stopped: 0, failed: 0 };

/** configureCloudFiles sets the memory budget for both stores. */
function configureImageBundles(options: { getRequestHeaders: () => Record<string, string> }): void {
  getRequestHeaders = options.getRequestHeaders;
  if (isInstalled) {
    return;
  }
  isInstalled = true;
  // Cornerstone loads some images ahead. When the doctor gets to one of them it is not asked for
  // again, so the place on screen is followed as well.
  [Enums.Events.STACK_VIEWPORT_SCROLL, Enums.Events.STACK_NEW_IMAGE].forEach(eventName =>
    document.addEventListener(eventName, onPlaceChanged, true)
  );
  subscribeInitialFramesPhase(scheduleSoon);
  subscribeBehindOtherViewer(isBehind => {
    if (isBehind) {
      endBackgroundList();
      getBundlesInAdvance().forEach(stop);
      entries.forEach(entry => {
        if (!entry.onScreen) {
          rejectWaiters(entry, new CloudFileError('released', 'another viewer tab is in front'));
        }
      });
      makeRoom(0);
    }
    scheduleSoon();
  });
}

function setBundledImagesListener(newListener: BundledImagesListener): void {
  listener = newListener;
}

function getEntry(image: BundledImage): PackedImage {
  const known = entries.get(image.key);
  if (known) {
    return known;
  }
  const entry: PackedImage = {
    image,
    bytes: null,
    waiters: [],
    bundles: new Set(),
    isWanted: false,
    order: Infinity,
    onScreen: false,
    isVisible: false,
    hasLeftScreen: false,
    askedForScreenAt: 0,
    usedAt: 0,
    tileImageId: '',
    progressSentAt: 0,
  };
  entries.set(image.key, entry);
  return entry;
}

const isNeeded = (entry: PackedImage) =>
  !entry.bytes && (entry.isWanted || entry.waiters.length > 0);
const isFree = (entry: PackedImage) => !entry.bytes && !entry.bundles.size;

function getRawBytes({ image }: PackedImage): number {
  return (image.rows * image.columns * image.samplesPerPixel * image.bitsAllocated) / 8;
}

/** What still has to arrive for these images. */
function estimateBytes(images: Iterable<PackedImage>): number {
  const share = packing.rawBytes ? packing.packedBytes / packing.rawBytes : EXPECTED_PACKED_SHARE;
  let rawBytes = 0;
  new Set(images).forEach(entry => {
    rawBytes += entry.bytes ? 0 : getRawBytes(entry);
  });
  return rawBytes * share;
}

// ---------------------------------------------------------------------------------------------
// What the viewer asks for

/**
 * The study in the address bar opens: ask its PACS for an empty bundle. The browser finds out once
 * per study whether it may send such a request, and an older PACS says now that it has no bundles.
 */
function prepareImageBundles(sourceConfig?: { imageBundles?: boolean; wadoRoot?: string }): void {
  getOpenStudyUids().forEach(async uid => {
    const bundleUrl = getBundleUrl(sourceConfig, uid);
    if (!bundleUrl) {
      return;
    }
    try {
      // No `cache` option here and in sendRequest(): with 'no-store' Chrome repeats its check
      // whether it may send the request (OPTIONS) every time. The PACS forbids to cache the answer.
      const response = await fetch(bundleUrl, {
        method: 'POST',
        headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ images: [] }),
      });
      hasWorked = hasWorked || response.ok;
      if (NO_SUCH_ROUTE.includes(response.status)) {
        excludeBundleServer(bundleUrl);
        giveUp(Array.from(entries.values()).filter(entry => !entry.bytes));
      }
      await response.arrayBuffer();
    } catch (error) {
      // Not reachable: the first image finds out what to do.
    }
  });
}

/**
 * The compressed bytes of one image, as soon as they are here: JPEG-LS, or JPEG for a preview.
 * They stay in the store, so nobody may change them. Rejected when the image has to be loaded on
 * its own, or with kind 'released' when nobody needs it any more.
 */
function requestBundledImage(
  image: BundledImage,
  { onScreen, tileImageId = '' }: { onScreen: boolean; tileImageId?: string }
): Promise<Uint8Array> {
  const entry = getEntry(image);
  const now = Date.now();
  if (onScreen) {
    entry.askedForScreenAt = now;
    entry.hasLeftScreen = false;
  }
  if (entry.bytes) {
    entry.usedAt = now;
    return Promise.resolve(entry.bytes);
  }
  if (now < retryAt) {
    return Promise.reject(new CloudFileError('network', 'the last bundle did not arrive'));
  }

  return new Promise((resolve, reject) => {
    entry.waiters.push({ resolve, reject });
    if (onScreen && tileImageId && !entry.tileImageId) {
      entry.tileImageId = tileImageId;
      showProgress(entry, 'start');
    }
    scheduleSoon();
  });
}

/** The images to download in the background, the most important one first. Replaces the list. */
function setBackgroundImages(images: BundledImage[]): void {
  entries.forEach(entry => {
    entry.isWanted = false;
  });
  backgroundList = Array.from(new Set(images.map(getEntry)));
  backgroundList.forEach((entry, order) => {
    entry.isWanted = !entry.bytes;
    entry.order = order;
  });
  scheduleSoon();
}

function isBundledImageDownloaded(imageId: string): boolean {
  const image = getBundledImage(imageId);
  return Boolean(image && entries.get(image.key)?.bytes);
}

/** Another study opens: stop everything and free the memory. */
function resetImageBundles(): void {
  running.forEach(stop);
  const all = Array.from(entries.values());
  entries.clear();
  all.forEach(entry => {
    changeUsedCloudMemory(-(entry.bytes?.length ?? 0));
    rejectWaiters(entry, new CloudFileError('released', 'study closed'));
  });
  backgroundList = [];
  arrivedKeys.clear();
  clearTimeout(checkTimer);
  clearTimeout(reportTimer);
  checkTimer = null;
  reportTimer = null;
  imagesPerBundle = 0;
  turn = 0;
  packing.packedBytes = 0;
  packing.rawBytes = 0;
  line.bytesPerMs = 0;
  backgroundPausedUntil = 0;
  failures = 0;
  failedAt = 0;
  retryAt = 0;
  resetBundledImages();
}

/** Numbers for diagnostics. */
function getImageBundleStats() {
  const all = Array.from(entries.values());
  return {
    ...stats,
    known: all.length,
    kept: all.filter(entry => entry.bytes).length,
    wanted: all.filter(entry => entry.isWanted).length,
    running: running.size,
    imagesPerBundle,
    lineMbit: Math.round((line.bytesPerMs * 8) / 100) / 10,
  };
}

// ---------------------------------------------------------------------------------------------
// Which images download next

/** Images asked for in one go share a bundle. */
function scheduleSoon(): void {
  if (!isScheduled) {
    isScheduled = true;
    void Promise.resolve().then(() => {
      isScheduled = false;
      schedule();
    });
  }
}

/** The timer runs as long as something is missing. */
function onPlaceChanged(): void {
  if (checkTimer) {
    scheduleSoon();
  }
}

function schedule(): void {
  if (!entries.size) {
    return;
  }
  const now = Date.now();
  const stacks = getStacksOnScreen();
  updateWhatIsOnScreen(stacks, now);

  if (now >= retryAt) {
    const awaited = Array.from(entries.values()).filter(
      entry => entry.onScreen && entry.waiters.length > 0
    );
    downloadForScreen(awaited, now);
    const isScreenAlone =
      awaited.length > 0 && (isInitialFramesPhase() || needsWholeLine(awaited, 1));
    if (!isScreenAlone && !isBehindOtherViewer()) {
      downloadInAdvance(stacks, awaited.length > 0 || now < backgroundPausedUntil);
    }
  }

  if (!checkTimer && (running.size || Array.from(entries.values()).some(isNeeded))) {
    checkTimer = setTimeout(check, CHECK_INTERVAL_MS);
  }
}

function check(): void {
  checkTimer = null;
  const patience = hasWorked ? NO_DATA_MS : NO_FIRST_ANSWER_MS;
  running.forEach(bundle => {
    if (Date.now() - bundle.lastDataAt > patience) {
      bundle.run.abort(new NoDataError('no data'));
    }
  });
  schedule();
}

function updateWhatIsOnScreen(stacks: StackOnScreen[], now: number): void {
  const visible = new Set(
    stacks
      .map(({ imageIds, index }) => getBundledImage(imageIds[index]))
      .filter(Boolean)
      .map(getEntry)
  );
  entries.forEach(entry => {
    const isVisible = visible.has(entry);
    entry.hasLeftScreen = !isVisible && (entry.isVisible || entry.hasLeftScreen);
    entry.isVisible = isVisible;
    entry.onScreen =
      isVisible || (now - entry.askedForScreenAt < ON_SCREEN_GRACE_MS && !entry.hasLeftScreen);
    if (isVisible) {
      entry.usedAt = now;
    }
  });
}

/** Once its images have left the screen, a bundle for the screen is one like the others. */
const isForScreen = (bundle: Bundle) =>
  bundle.isForScreen && bundle.images.some(entry => entry.onScreen);

const getBundlesInAdvance = () => Array.from(running).filter(bundle => !isForScreen(bundle));

/** The bundle that brings this image without many others before it. */
const getNextBundleWith = (entry: PackedImage) =>
  Array.from(entry.bundles).find(
    bundle =>
      isForScreen(bundle) ||
      (bundle.arriving >= 0 && bundle.images.indexOf(entry) - bundle.arriving <= 1)
  );

/** With `others` more bundles on the line, these images for the screen would take too long. */
function needsWholeLine(images: PackedImage[], others: number): boolean {
  return (
    images.length > 0 &&
    line.bytesPerMs > 0 &&
    (estimateBytes(images) * (others + 1)) / line.bytesPerMs > SCREEN_PATIENCE_MS
  );
}

function downloadForScreen(awaited: PackedImage[], now: number): void {
  const bringing = new Set(awaited.map(getNextBundleWith));
  const others = getBundlesInAdvance().filter(bundle => !bringing.has(bundle));
  if (others.length && needsWholeLine(awaited, others.length)) {
    others.forEach(stop);
    backgroundPausedUntil = now + PAUSE_AFTER_SCREEN_MS;
  }

  let missing = awaited
    .filter(entry => !getNextBundleWith(entry))
    .sort((a, b) => b.askedForScreenAt - a.askedForScreenAt);
  while (missing.length) {
    if (running.size >= MAX_CONNECTIONS) {
      const latest = getBundlesInAdvance().pop();
      if (!latest) {
        return;
      }
      stop(latest);
    }
    const images = takeBundle(missing, Infinity, MAX_RAW_BYTES_FOR_SCREEN);
    missing = missing.filter(entry => !images.includes(entry));
    void download(images, true);
  }
}

function downloadInAdvance(stacks: StackOnScreen[], onlyUrgent: boolean): void {
  while (running.size < MAX_CONNECTIONS && getBundlesInAdvance().length < MAX_IN_ADVANCE + 1) {
    const { urgent, rest, isNear } = pickInAdvance(stacks, onlyUrgent);
    if (!isNear && getBundlesInAdvance().length >= MAX_IN_ADVANCE) {
      return;
    }

    const isFull = !hasRoomFor([...urgent, ...rest]);
    const images = isFull ? urgent : [...urgent, ...rest];
    if (isFull && rest.length) {
      endBackgroundList();
    }
    if (!images.length) {
      return;
    }
    makeRoom(estimateBytes(images));
    turn += 1;
    void download(images, false);
  }
}

/**
 * The next bundle in advance. Urgent are images someone waits for without showing them now
 * (Cornerstone decodes ahead, a volume loads) and the ones next to the images on screen. The rest
 * follows when the screen needs nothing else.
 */
function pickInAdvance(stacks: StackOnScreen[], onlyUrgent: boolean) {
  const isOpening = isInitialFramesPhase();
  const first = turn % Math.max(1, stacks.length);
  const around = isOpening
    ? []
    : [...stacks.slice(first), ...stacks.slice(0, first)].map(getImagesAround);
  const asked = Array.from(entries.values()).filter(
    entry => entry.waiters.length && !entry.onScreen
  );
  const near = around.flatMap(images => images.near);
  const { max, first: firstSize } = asked.concat(near, backgroundList)[0]?.image.isPreview
    ? PREVIEWS_PER_BUNDLE
    : ORIGINALS_PER_BUNDLE;
  const size = Math.min(max, imagesPerBundle || firstSize);

  const urgent = takeBundle(
    [...asked, ...near].filter(isFree),
    Math.max(size, NEAR_AHEAD + NEAR_BEHIND)
  );
  const others =
    isOpening || onlyUrgent
      ? []
      : [...around.flatMap(images => images.others), ...backgroundList].filter(
          entry => isFree(entry) && entry.isWanted && !urgent.includes(entry)
        );
  const images = takeBundle([...urgent, ...others], Math.max(size, urgent.length));
  return {
    urgent,
    rest: images.slice(urgent.length),
    isNear: urgent.some(entry => near.includes(entry)),
  };
}

/** The first of these images that fit into one bundle: same study, same kind, not too big. */
function takeBundle(
  images: PackedImage[],
  maxImages: number,
  maxRawBytes = MAX_RAW_BYTES
): PackedImage[] {
  const taken = new Set<PackedImage>();
  let rawBytes = 0;
  for (const entry of images) {
    const { bundleUrl, isPreview } = images[0].image;
    if (entry.image.bundleUrl !== bundleUrl || entry.image.isPreview !== isPreview) {
      continue;
    }
    rawBytes += taken.has(entry) || isPreview ? 0 : getRawBytes(entry);
    if (taken.size && (taken.size >= maxImages || rawBytes > maxRawBytes)) {
      break;
    }
    taken.add(entry);
  }
  return Array.from(taken);
}

/**
 * The other images of a stack, the next ones in the direction of scrolling first. `near` are the
 * ones the doctor sees next, unless Cornerstone has them ready to show already.
 */
function getImagesAround({ imageIds, index }: StackOnScreen) {
  const last = positions.get(imageIds) ?? { index, direction: 1 };
  const step = index - last.index;
  // A jump says nothing about where it goes on.
  const isJump = Math.abs(step) > NEAR_AHEAD;
  const direction = isJump ? 1 : Math.sign(step) || last.direction;
  positions.set(imageIds, { index, direction });

  const after = imageIds.slice(index + 1);
  const before = imageIds.slice(0, index).reverse();
  const [ahead, behind] = direction > 0 ? [after, before] : [before, after];
  const toEntries = (ids: string[]) => ids.map(getBundledImage).filter(Boolean).map(getEntry);
  const nextIds = [...ahead.slice(0, NEAR_AHEAD), ...behind.slice(0, NEAR_BEHIND)];
  return {
    near: toEntries(nextIds.filter(imageId => !cache.isLoaded(imageId))),
    others: toEntries([...ahead.slice(NEAR_AHEAD), ...behind.slice(NEAR_BEHIND)]),
  };
}

/** What arrived is kept, the other images of the bundle are free for the next one. */
function stop(bundle: Bundle): void {
  end(bundle);
  bundle.run.abort();
  stats.stopped += 1;
}

function end(bundle: Bundle): void {
  if (!running.delete(bundle)) {
    return;
  }
  bundle.images.forEach(entry => entry.bundles.delete(bundle));
  if (bundle.notGiven.length) {
    listener?.onFailed(bundle.notGiven.map(entry => entry.image.key));
    giveUpUselessSeries(bundle);
  }
}

// ---------------------------------------------------------------------------------------------
// One bundle

async function download(images: PackedImage[], forScreen: boolean): Promise<void> {
  const now = Date.now();
  const bundle: Bundle = {
    images,
    isForScreen: forScreen,
    run: new AbortController(),
    startedAt: now,
    lastDataAt: now,
    arriving: -1,
    notGiven: [],
  };
  running.add(bundle);
  images.forEach(entry => entry.bundles.add(bundle));

  try {
    await receive(bundle, await sendRequest(bundle));
    end(bundle);
    stats.bundles += 1;
    stats.forScreen += forScreen ? 1 : 0;
    adaptBundleSize(bundle);
  } catch (error) {
    const wasStopped = !running.has(bundle);
    bundle.run.abort(); // Closes the connection of an answer that was not read to its end.
    if (wasStopped) {
      return;
    }
    end(bundle);
    onBundleFailed(bundle, error);
  }
  scheduleSoon();
}

async function sendRequest({ images, isForScreen: onScreen, run }: Bundle): Promise<Response> {
  const { bundleUrl, isPreview } = images[0].image;
  const response = await fetch(bundleUrl, {
    method: 'POST',
    headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      preview: isPreview,
      onScreen,
      images: images.map(({ image }) => ({
        seriesInstanceUid: image.seriesInstanceUid,
        sopInstanceUid: image.sopInstanceUid,
        frame: 1,
        rows: image.rows,
        columns: image.columns,
        samplesPerPixel: image.samplesPerPixel,
        bitsAllocated: image.bitsAllocated,
      })),
    }),
    priority: onScreen ? 'high' : 'low',
    signal: run.signal,
  } as RequestInit);
  if (!response.ok) {
    throw new AnswerError(response.status);
  }
  return response;
}

async function receive(bundle: Bundle, response: Response): Promise<void> {
  const { images, run } = bundle;
  const statedSize = Number(response.headers.get('Content-Length')) || 0;
  const parser = new ImageBundleParser(images.length, statedSize, (index, format, bytes) =>
    onImageArrived(bundle, images[index], format, bytes)
  );
  const reader = response.body.getReader();
  while (!parser.isComplete) {
    const { done, value } = await reader.read();
    run.signal.throwIfAborted();
    if (done) {
      throw new AnswerError(200, 'the bundle ended too early');
    }
    bundle.lastDataAt = Date.now();
    measureLine(value.length);
    parser.push(value);
    bundle.arriving = parser.arriving;
    if (parser.arriving >= 0 && !parser.isComplete) {
      showProgress(images[parser.arriving], 'progress', parser.loaded, parser.size);
    }
  }
}

/**
 * One or two bundles do not fill a line with a long delay, so they say nothing about its speed.
 * Neither does a time in which nothing was downloaded.
 */
function measureLine(bytes: number): void {
  const now = Date.now();
  const elapsed = now - line.since;
  if (running.size < MAX_IN_ADVANCE || elapsed > 2 * LINE_SPEED_WINDOW_MS) {
    line.received = 0;
    line.since = now;
    return;
  }
  line.received += bytes;
  if (elapsed >= LINE_SPEED_WINDOW_MS) {
    line.bytesPerMs = line.received / elapsed;
    line.received = 0;
    line.since = now;
  }
}

function onImageArrived(
  bundle: Bundle,
  entry: PackedImage,
  format: number,
  bytes: Uint8Array
): void {
  const { image } = entry;
  if (entries.get(image.key) !== entry) {
    return;
  }
  if (entry.bytes) {
    stats.twice += 1;
    return;
  }
  if (format !== (image.isPreview ? IMAGE_FORMAT.JPEG_PREVIEW : IMAGE_FORMAT.JPEG_LS_LOSSLESS)) {
    stats.notGiven += 1;
    bundle.notGiven.push(entry);
    forget(entry);
    return;
  }

  entry.bytes = bytes;
  entry.isWanted = false;
  changeUsedCloudMemory(bytes.length);
  packing.packedBytes += bytes.length;
  packing.rawBytes += getRawBytes(entry);
  stats.images += 1;
  hasWorked = true;
  failures = 0;

  if (entry.waiters.length) {
    entry.usedAt = Date.now();
    entry.waiters.splice(0).forEach(waiter => waiter.resolve(bytes));
  }
  showProgress(entry, 'end');
  reportArrived(image.key);
  if (entry.onScreen) {
    scheduleSoon();
  }
}

function reportArrived(key: string): void {
  arrivedKeys.add(key);
  reportTimer ??= setTimeout(() => {
    reportTimer = null;
    const keys = Array.from(arrivedKeys);
    arrivedKeys.clear();
    listener?.onImages(keys);
  }, REPORT_INTERVAL_MS);
}

function adaptBundleSize({ images, isForScreen: forScreen, startedAt }: Bundle): void {
  const { min, max } = images[0].image.isPreview ? PREVIEWS_PER_BUNDLE : ORIGINALS_PER_BUNDLE;
  if (!forScreen && images.length >= min) {
    const perImage = Math.max(1, Date.now() - startedAt) / images.length;
    imagesPerBundle = Math.max(min, Math.min(max, Math.round(BUNDLE_DURATION_MS / perImage)));
  }
}

function rejectWaiters(entry: PackedImage, error: unknown): void {
  entry.waiters.splice(0).forEach(waiter => waiter.reject(error));
  showProgress(entry, 'end');
}

// ---------------------------------------------------------------------------------------------
// When images do not come in bundles

/** This image is loaded on its own from now on. */
function forget(entry: PackedImage): void {
  entry.isWanted = false;
  excludeFromBundles(entry.image.key);
  entries.delete(entry.image.key);
  rejectWaiters(entry, new CloudFileError('refused', 'the PACS gives no bundle with this image'));
}

function giveUp(images: PackedImage[]): void {
  if (!images.length) {
    return;
  }
  images.forEach(forget);
  // Their connections are needed now.
  running.forEach(bundle => {
    if (bundle.images.every(entry => entry.bytes || entries.get(entry.image.key) !== entry)) {
      stop(bundle);
    }
  });
  listener?.onFailed(images.map(entry => entry.image.key));
}

/** None of its images can be packed (for example only noise): do not ask for the others. */
function giveUpUselessSeries({ images, notGiven }: Bundle): void {
  const isGiven = (entry: PackedImage) => !notGiven.includes(entry);
  new Set(notGiven.map(entry => entry.image.seriesInstanceUid)).forEach(seriesInstanceUid => {
    const isInSeries = (entry: PackedImage) => entry.image.seriesInstanceUid === seriesInstanceUid;
    const asked = images.filter(isInSeries);
    const others = Array.from(entries.values()).filter(isInSeries);
    if (
      asked.length >= MIN_IMAGES_TO_JUDGE_SERIES &&
      !asked.some(isGiven) &&
      !others.some(entry => entry.bytes)
    ) {
      excludeFromBundles(seriesInstanceUid);
      giveUp(others);
    }
  });
}

/**
 * A lost connection is tried again after a pause; images asked for meanwhile are loaded on their
 * own. When the PACS refuses, or does not come back, all missing images are.
 */
function onBundleFailed({ images, startedAt }: Bundle, error: unknown): void {
  if (isOutOfMemoryError(error)) {
    lowerCloudMemoryBudget();
    makeRoom(0);
    relieveMemoryPressure('image bundle');
    endBackgroundList();
    images.forEach(entry => rejectWaiters(entry, error));
    return;
  }

  const status = error instanceof AnswerError ? error.status : 0;
  const isTemporary = !status || status === 429 || (status >= 500 && status !== 501);
  const maxFailures = hasWorked ? RETRY_DELAYS_MS.length : MAX_FAILURES_AT_START;
  stats.failed += 1;
  // Bundles that ran at the same time fail together, that counts once.
  if (startedAt > failedAt || !failures) {
    failures += 1;
    failedAt = Date.now();
  }

  if (isTemporary && failures <= maxFailures) {
    retryAt = failedAt + RETRY_DELAYS_MS[failures - 1];
    const reason = new CloudFileError('network', (error as Error)?.message || String(error));
    images.forEach(entry => rejectWaiters(entry, reason));
    return;
  }

  const { bundleUrl } = images[0].image;
  const hasNeverAnswered = !status && !hasWorked;
  if (NO_SUCH_ROUTE.includes(status) || hasNeverAnswered) {
    excludeBundleServer(bundleUrl);
  }
  console.warn(`[imageBundles] Images are loaded one by one (${status || 'no connection'}).`);
  giveUp(
    Array.from(entries.values()).filter(
      entry => !entry.bytes && entry.image.bundleUrl === bundleUrl
    )
  );
}

// ---------------------------------------------------------------------------------------------
// Memory and progress

/** No memory for more. Bundles that are running go on. */
function endBackgroundList(): void {
  entries.forEach(entry => {
    entry.isWanted = false;
  });
  backgroundList = [];
  listener?.onMemoryFull();
}

function hasRoomFor(images: PackedImage[]): boolean {
  const onTheWay = Array.from(running).flatMap(bundle => bundle.images);
  return getUsedCloudMemory() + estimateBytes([...onTheWay, ...images]) <= getCloudMemoryBudget();
}

/** Remove images that nobody shows or waits for: used longest ago first, then the last in the list. */
function makeRoom(bytes: number): void {
  const isTooMuch = () => getUsedCloudMemory() + bytes > getCloudMemoryBudget();
  if (!isTooMuch()) {
    return;
  }
  const removable = Array.from(entries.values())
    .filter(entry => entry.bytes && !entry.onScreen)
    .sort(
      (a, b) => Number(!a.usedAt) - Number(!b.usedAt) || a.usedAt - b.usedAt || b.order - a.order
    );
  const removed: string[] = [];
  for (const entry of removable) {
    if (!isTooMuch()) {
      break;
    }
    changeUsedCloudMemory(-entry.bytes.length);
    entry.bytes = null;
    removed.push(entry.image.key);
  }
  if (removed.length) {
    listener?.onRemoved(removed);
  }
}

function showProgress(
  entry: PackedImage,
  phase: 'start' | 'progress' | 'end',
  loaded = 0,
  total = 0
): void {
  const now = Date.now();
  if (
    !entry.tileImageId ||
    (phase === 'progress' && now - entry.progressSentAt < PROGRESS_INTERVAL_MS)
  ) {
    return;
  }
  entry.progressSentAt = now;
  const imageId = entry.tileImageId;
  if (phase === 'end') {
    entry.tileImageId = '';
  }
  dispatchTileProgress({ phase, imageId, url: imageId.replace(/^[a-z-]+:/i, ''), loaded, total });
}

export {
  configureImageBundles,
  getImageBundleStats,
  isBundledImageDownloaded,
  prepareImageBundles,
  requestBundledImage,
  resetImageBundles,
  setBackgroundImages,
  setBundledImagesListener,
};
