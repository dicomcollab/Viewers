import { getOnScreenFilePrefixes } from '../dataSetCacheBudget';
import { extractDicomPart10, findDicomPart10Start } from '../dicomPart10';
import { isOutOfMemoryError, relieveMemoryPressure } from '../memoryPressure';
import { isInitialFramesPhase, subscribeInitialFramesPhase } from '../viewportDemandCoordinator';
import { AnswerError, CloudFileError, MemoryFullError, NoDataError } from './cloudErrors';
import {
  changeUsedCloudMemory,
  configureCloudMemory,
  getCloudMemoryBudget,
  getUsedCloudMemory,
  isBehindOtherViewer,
  lowerCloudMemoryBudget,
  subscribeBehindOtherViewer,
} from './cloudMemory';
import { EncapsulatedFrameIndex } from './encapsulatedFrameIndex';
import {
  getStudyFileLink,
  hasStorageWorked,
  reportStorageUnreachable,
  reportStorageWorked,
} from './studyFileLinks';
import { dispatchTileProgress, PROGRESS_INTERVAL_MS } from './tileProgress';

/**
 * Downloads the compressed DICOM files of a cloud study, each one once, and hands out its frames
 * while the rest is still arriving. A file comes straight from Azure storage when the PACS gave a
 * link for it, otherwise from the PACS.
 *
 * Files on screen go first. The others download in the background in the order of the study
 * prefetcher, stay compressed in memory up to a budget that fits the computer, and are decoded
 * only when they are shown.
 */

export type CloudFileRequest = {
  /** WADO-RS address of the instance. */
  instanceKey: string;
  /** Where the PACS gives the whole file, and the Accept header it needs for that. */
  fileUrl: string;
  accept: string;
};

export type CloudFrame = { bytes: Uint8Array; transferSyntaxUID: string };

/** What happens to the files of the background list, for the study prefetcher. */
export type BackgroundFilesListener = {
  /** More frames of the file have arrived, or all of them. */
  onFrames: (instanceKey: string) => void;
  onFailed: (instanceKey: string, error: unknown) => void;
  /** The rest of the list does not fit into memory and is not downloaded. */
  onMemoryFull: () => void;
  /** A complete file had to leave the memory. */
  onRemoved: (instanceKey: string) => void;
};

type FrameWaiter = {
  frameIndex: number;
  resolve: (frame: CloudFrame) => void;
  reject: (error: unknown) => void;
};

type CloudFile = {
  request: CloudFileRequest;
  state: 'idle' | 'loading' | 'complete';
  source: 'storage' | 'pacs' | null;
  /** The bytes that arrived are at the start, the rest is still empty. */
  buffer: Uint8Array;
  received: number;
  /** Size of the answer as the server stated it last, 0 when unknown. */
  total: number;
  /** Where the DICOM file starts in the answer (the PACS puts a header in front), -1 until known. */
  fileStart: number;
  index: EncapsulatedFrameIndex;

  frameWaiters: FrameWaiter[];
  /** In the background list. */
  isWanted: boolean;
  /** Lower goes first. */
  order: number;
  onScreen: boolean;
  isVisible: boolean;
  /** Its tile shows another file now: this one waits, also when a frame of it is still awaited. */
  hasLeftScreen: boolean;
  askedForScreenAt: number;
  /** Last time it was on screen or gave out a frame, 0 = only downloaded so far. */
  usedAt: number;
  /** Image whose tile shows the progress until its first frame is there. */
  tileImageId: string;
  progressSentAt: number;

  /** The running download; null when it was stopped on purpose. */
  run: AbortController | null;
  lastDataAt: number;
  retryAt: number;
  failures: number;
  linkRefused: boolean;
  usePacs: boolean;
  /** Neither storage nor PACS gave it: it is not tried again until someone asks for it. */
  hasGivenUp: boolean;
};

const MB = 1024 * 1024;

/** HTTP/1.1: a browser opens 6 connections to a server. Azure storage has no HTTP/2. */
const MAX_CONNECTIONS = 6;
const MAX_BACKGROUND_CONNECTIONS = 5;
/** Single frames for the study panel, while a file on screen is downloading. */
const MAX_FRAME_CONNECTIONS = 1;
/** More tiles than connections: a clip with this many frames lets a tile without a picture go first. */
const FRAMES_BEFORE_GIVING_WAY = 15;
/** Downloads share a line unevenly: a clip that is well ahead waits until all on screen can start. */
const FRAMES_TO_START = 30;
const FRAMES_WELL_AHEAD = 60;
/** But not for a download that receives nothing. */
const FLOWING_MS = 1000;
/** A file asked for by a tile counts as on screen this long, until the tile shows it. */
const ON_SCREEN_GRACE_MS = 3000;

/** Background downloads may replace files that were looked at, but not the last ones. */
const LAST_USED_FILES_KEPT = 8;
const FIRST_BUFFER_BYTES = 256 * 1024;

const STORAGE_RETRY_DELAYS_MS = [500, 2000, 5000];
/** No answer at all from a storage account that never answered: a network that blocks it. */
const FIRST_STORAGE_ANSWER_MS = 3000;
const STORAGE_STALL_MS = 20_000;
const PACS_STALL_MS = 90_000;
const CHECK_INTERVAL_MS = 1000;
/** The study panel redraws for every report, so all files report together. */
const FRAMES_REPORT_INTERVAL_MS = 500;

const EMPTY = new Uint8Array(0);

const files = new Map<string, CloudFile>();
const filesWithNewFrames = new Set<string>();
let backgroundListener: BackgroundFilesListener | null = null;
const stats = { fromStorage: 0, fromPacs: 0, resumed: 0, failed: 0 };

let getRequestHeaders: () => Record<string, string> = () => ({});
let lastOrder = 0;
let checkTimer: ReturnType<typeof setTimeout> | null = null;
let reportTimer: ReturnType<typeof setTimeout> | null = null;
let isInstalled = false;

function configureCloudFiles(options: {
  getRequestHeaders: () => Record<string, string>;
  maxMemoryMB?: number;
}): void {
  getRequestHeaders = options.getRequestHeaders;
  configureCloudMemory(options.maxMemoryMB);

  if (isInstalled) {
    return;
  }
  isInstalled = true;
  subscribeInitialFramesPhase(schedule);
  subscribeBehindOtherViewer(isBehind => {
    if (isBehind) {
      endBackgroundList();
      files.forEach(file => {
        if (!file.onScreen) {
          file.isWanted = false;
          rejectFrameWaiters(
            file,
            new CloudFileError('released', 'another viewer tab is in front')
          );
        }
      });
    }
    schedule();
    makeRoom(0, true);
  });
}

function getFile(request: CloudFileRequest): CloudFile {
  const known = files.get(request.instanceKey);
  if (known) {
    return known;
  }
  const file: CloudFile = {
    request,
    state: 'idle',
    source: null,
    buffer: EMPTY,
    received: 0,
    total: 0,
    fileStart: -1,
    index: new EncapsulatedFrameIndex(),
    frameWaiters: [],
    isWanted: false,
    order: ++lastOrder,
    onScreen: false,
    isVisible: false,
    hasLeftScreen: false,
    askedForScreenAt: 0,
    usedAt: 0,
    tileImageId: '',
    progressSentAt: 0,
    run: null,
    lastDataAt: 0,
    retryAt: 0,
    failures: 0,
    linkRefused: false,
    usePacs: false,
    hasGivenUp: false,
  };
  files.set(request.instanceKey, file);
  return file;
}

function setBuffer(file: CloudFile, buffer: Uint8Array): void {
  changeUsedCloudMemory(buffer.length - file.buffer.length);
  file.buffer = buffer;
}

function clearBytes(file: CloudFile): void {
  setBuffer(file, EMPTY);
  file.received = 0;
  file.fileStart = -1;
  file.index = new EncapsulatedFrameIndex();
}

/** The part of the DICOM file that arrived. */
function getDicomBytes(file: CloudFile): Uint8Array {
  return file.buffer.subarray(Math.max(0, file.fileStart), file.received);
}

function readFrame(file: CloudFile, frameIndex: number): CloudFrame | null {
  const bytes = file.index.getFrame(getDicomBytes(file), frameIndex);
  return bytes ? { bytes, transferSyntaxUID: file.index.transferSyntaxUID } : null;
}

// ---------------------------------------------------------------------------------------------
// What the viewer asks for

/** One compressed frame, as soon as it has arrived. */
function requestCloudFrame(
  request: CloudFileRequest,
  frameIndex: number,
  { imageId, onScreen }: { imageId: string; onScreen: boolean }
): Promise<CloudFrame> {
  const file = getFile(request);
  file.hasGivenUp = false;
  if (onScreen) {
    file.askedForScreenAt = Date.now();
    file.hasLeftScreen = false;
  }

  return new Promise((resolve, reject) => {
    file.frameWaiters.push({ frameIndex, resolve, reject });
    answerFrameWaiters(file);
    if (!file.frameWaiters.length) {
      return;
    }
    if (onScreen && !file.tileImageId && !file.index.completeFrames) {
      file.tileImageId = imageId;
      showProgress(file, 'start');
    }
    schedule();
  });
}

/**
 * The files to download in the background, the most important one first. Replaces the previous
 * list; a running download that is still in the list goes on.
 */
function setBackgroundFiles(requests: CloudFileRequest[]): void {
  files.forEach(file => {
    file.isWanted = false;
  });
  new Set(requests.map(getFile)).forEach(file => {
    file.isWanted = file.state !== 'complete';
    file.hasGivenUp = false;
    file.order = ++lastOrder;
  });
  schedule();
}

function setBackgroundFilesListener(listener: BackgroundFilesListener): void {
  backgroundListener = listener;
}

function isCloudFileComplete(instanceKey: string): boolean {
  return files.get(instanceKey)?.state === 'complete';
}

/** How many frames have arrived; they come in order, the first one first. */
function getCloudFrameCount(instanceKey: string): number {
  return files.get(instanceKey)?.index.completeFrames ?? 0;
}

/** The complete DICOM file, for the image loader's own parser. */
function getWholeCloudFile(instanceKey: string): ArrayBuffer | null {
  const file = files.get(instanceKey);
  return file?.state === 'complete' ? extractDicomPart10(file.buffer.buffer as ArrayBuffer) : null;
}

/** Another study opens: stop everything and free the memory. */
function resetCloudFiles(): void {
  const all = Array.from(files.values());
  files.clear();
  filesWithNewFrames.clear();
  clearTimeout(checkTimer);
  clearTimeout(reportTimer);
  checkTimer = null;
  reportTimer = null;
  all.forEach(file => {
    stop(file);
    clearBytes(file);
    rejectFrameWaiters(file, new CloudFileError('released', 'study closed'));
  });
}

/** Numbers for diagnostics. */
function getCloudFileStats() {
  const all = Array.from(files.values());
  return {
    ...stats,
    files: all.length,
    complete: all.filter(file => file.state === 'complete').length,
    loading: all.filter(file => file.state === 'loading').length,
    memoryMb: Math.round(getUsedCloudMemory() / MB),
    budgetMb: Math.round(getCloudMemoryBudget() / MB),
  };
}

// ---------------------------------------------------------------------------------------------
// Which file downloads next

/** A file on screen downloads to its end, also while nobody waits for a frame of it. */
function isNeeded(file: CloudFile): boolean {
  return file.isWanted || file.frameWaiters.length > 0 || (file.onScreen && !file.hasGivenUp);
}

/** No memory for more. Downloads that are running have theirs already and go on. */
function endBackgroundList(): void {
  files.forEach(file => {
    file.isWanted = file.isWanted && Boolean(file.run);
  });
  backgroundListener?.onMemoryFull();
}

function schedule(): void {
  const now = Date.now();
  const visibleKeys = new Set(getOnScreenFilePrefixes());
  const unfinished = Array.from(files.values()).filter(file => {
    const isVisible = visibleKeys.has(file.request.instanceKey);
    const isTileWaiting =
      Boolean(file.tileImageId) || now - file.askedForScreenAt < ON_SCREEN_GRACE_MS;
    file.hasLeftScreen = !isVisible && (file.isVisible || file.hasLeftScreen);
    file.isVisible = isVisible;
    file.onScreen = isVisible || (isTileWaiting && !file.hasLeftScreen);
    if (isVisible) {
      file.usedAt = now;
    }
    return file.state !== 'complete';
  });

  const onScreen = unfinished.filter(
    file => file.onScreen && (file.run || (isNeeded(file) && file.retryAt <= now))
  );
  const isScreenLoading = onScreen.length > 0;
  const isStartMissing = onScreen.some(
    file =>
      file.index.completeFrames < FRAMES_TO_START &&
      (!file.run || now - file.lastDataAt < FLOWING_MS)
  );
  // Whole files for later wait. Single frames go on: a tile that just opened may need one that
  // was asked for in the background (Cornerstone does not ask twice).
  const canWait = (file: CloudFile) =>
    file.onScreen
      ? isStartMissing && file.index.completeFrames >= FRAMES_WELL_AHEAD
      : file.hasLeftScreen || !file.frameWaiters.length;

  // Tile closed or no longer in the list: nobody needs the rest of this file now. The files that
  // can wait leave the line to the screen. Not reading them on is not enough, the browser still
  // receives several MB of each. The PACS cannot resume a file, so files from there go on.
  unfinished
    .filter(
      file =>
        file.run &&
        (!isNeeded(file) || (isScreenLoading && canWait(file) && file.source !== 'pacs'))
    )
    .forEach(stop);

  const waiting = unfinished.filter(file => !file.run && isNeeded(file) && file.retryAt <= now);
  waiting
    .filter(file => file.onScreen && !canWait(file))
    .sort(
      (a, b) =>
        Number(a.index.completeFrames > 0) - Number(b.index.completeFrames > 0) || a.order - b.order
    )
    .forEach(file => {
      const running = unfinished.filter(other => other.run);
      const givesWay = running.length < MAX_CONNECTIONS ? null : pickFileToStop(running, file);
      if (givesWay) {
        stop(givesWay);
      }
      if (givesWay || running.length < MAX_CONNECTIONS) {
        void download(file);
      }
    });

  if (!isBehindOtherViewer()) {
    const isScreenFirst = isScreenLoading || isInitialFramesPhase();
    const running = unfinished.filter(file => file.run);
    const frameDownloads = running.filter(file => !file.onScreen && !canWait(file));
    const free = Math.min(
      MAX_BACKGROUND_CONNECTIONS - running.length,
      isScreenFirst ? MAX_FRAME_CONNECTIONS - frameDownloads.length : MAX_BACKGROUND_CONNECTIONS
    );
    waiting
      .filter(file => !file.onScreen && !(isScreenFirst && canWait(file)))
      .sort((a, b) => Number(canWait(a)) - Number(canWait(b)) || a.order - b.order)
      .slice(0, Math.max(0, free))
      .forEach(file => void download(file));
  }

  if (!checkTimer && unfinished.some(file => file.run || isNeeded(file))) {
    checkTimer = setTimeout(check, CHECK_INTERVAL_MS);
  }
}

/** A file for the screen has no connection: which running download gives up its own? */
function pickFileToStop(running: CloudFile[], forFile: CloudFile): CloudFile | null {
  const bytesLost = (file: CloudFile) => (file.source === 'pacs' ? file.received : 0);
  const [background] = running
    .filter(file => !file.onScreen)
    .sort((a, b) => bytesLost(a) - bytesLost(b) || b.order - a.order);
  if (background) {
    return background;
  }
  if (forFile.index.completeFrames) {
    return null;
  }
  const [playing] = running
    .filter(
      file => file.source === 'storage' && file.index.completeFrames >= FRAMES_BEFORE_GIVING_WAY
    )
    .sort((a, b) => b.index.completeFrames - a.index.completeFrames);
  return playing ?? null;
}

function check(): void {
  checkTimer = null;
  const now = Date.now();
  files.forEach(file => {
    if (file.run && now - file.lastDataAt > getStallLimit(file)) {
      file.run.abort(new NoDataError('no data'));
    }
  });
  schedule();
}

function getStallLimit(file: CloudFile): number {
  if (file.source !== 'storage') {
    return PACS_STALL_MS;
  }
  return hasStorageWorked() ? STORAGE_STALL_MS : FIRST_STORAGE_ANSWER_MS;
}

/** What arrived is kept: storage goes on from there, and the frames can already be shown. */
function stop(file: CloudFile): void {
  const { run } = file;
  file.run = null;
  if (file.state === 'loading') {
    file.state = 'idle';
  }
  run?.abort();
}

// ---------------------------------------------------------------------------------------------
// One download

async function download(file: CloudFile): Promise<void> {
  const run = new AbortController();
  file.run = run;
  file.state = 'loading';
  file.lastDataAt = Date.now();

  try {
    const response = await sendRequest(file, run.signal);
    await receive(file, response, run.signal);
    finish(file);
  } catch (error) {
    const wasStopped = file.run !== run;
    run.abort(); // Closes the connection of an answer that was not read to its end.
    if (wasStopped) {
      return;
    }
    file.run = null;
    file.state = 'idle';
    onDownloadFailed(file, error);
  }
  schedule();
}

async function sendRequest(file: CloudFile, signal: AbortSignal): Promise<Response> {
  const { instanceKey, fileUrl, accept } = file.request;
  const priority = file.onScreen ? 'high' : 'low';

  const link = file.usePacs
    ? null
    : await getStudyFileLink(instanceKey, { refused: file.linkRefused });
  signal.throwIfAborted();

  const source = link ? 'storage' : 'pacs';
  const canGoOn =
    source === 'storage' && file.source === source && !(file.total && file.received >= file.total);
  if (!canGoOn) {
    clearBytes(file);
  }
  file.source = source;
  file.lastDataAt = Date.now();
  reserveMemory(file);

  const init: RequestInit = link
    ? {
        headers: file.received ? { Range: `bytes=${file.received}-` } : {},
        credentials: 'omit',
        cache: 'no-store',
        priority,
        signal,
      }
    : { headers: { ...getRequestHeaders(), Accept: accept }, priority, signal };
  const response = await fetch(link ?? fileUrl, init);

  if (link) {
    reportStorageWorked();
  }
  if (!response.ok) {
    throw new AnswerError(response.status);
  }

  if (file.received && response.status !== 206) {
    clearBytes(file);
  }
  const size = Number(response.headers.get('Content-Length')) || 0;
  const total = size ? file.received + size : 0;
  if (file.received && total && file.total && total !== file.total) {
    clearBytes(file);
    throw new Error('the file was replaced');
  }
  stats.resumed += file.received ? 1 : 0;
  file.total = total;

  reserveMemory(file);
  growBuffer(file, total);
  return response;
}

function reserveMemory(file: CloudFile): void {
  if (!makeRoom(file.total - file.buffer.length, isUrgent(file))) {
    throw new MemoryFullError();
  }
}

async function receive(file: CloudFile, response: Response, signal: AbortSignal): Promise<void> {
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    signal.throwIfAborted();
    if (done) {
      break;
    }

    append(file, value);
    file.lastDataAt = Date.now();
    file.failures = 0;
    file.linkRefused = false;
    readArrivedFrames(file);

    // With its last frame here nobody waits for the file any more, so its download could be
    // stopped before the end of the answer is read.
    if (file.received === file.total) {
      break;
    }
  }

  if (file.received < file.total) {
    throw new Error('connection closed early');
  }
}

function growBuffer(file: CloudFile, size: number): void {
  if (size > file.buffer.length) {
    const grown = new Uint8Array(size);
    grown.set(file.buffer.subarray(0, file.received));
    setBuffer(file, grown);
  }
}

function append(file: CloudFile, chunk: Uint8Array): void {
  const needed = file.received + chunk.length;
  if (needed > file.buffer.length) {
    growBuffer(file, Math.max(needed, file.buffer.length * 2, FIRST_BUFFER_BYTES));
  }
  file.buffer.set(chunk, file.received);
  file.received = needed;
}

function readArrivedFrames(file: CloudFile): void {
  if (file.fileStart < 0) {
    const start = findDicomPart10Start(file.buffer.subarray(0, file.received));
    if (start === null) {
      throw new AnswerError(200, 'response is not a DICOM file');
    }
    file.fileStart = start;
  }

  const before = file.index.completeFrames;
  const arrived = file.fileStart < 0 ? 0 : file.index.update(getDicomBytes(file));
  if (arrived > before) {
    answerFrameWaiters(file);
    reportNewFrames(file);
  }
  showProgress(file, arrived ? 'end' : 'progress');
  if ([FRAMES_TO_START, FRAMES_WELL_AHEAD].some(count => before < count && arrived >= count)) {
    schedule();
  }
}

function reportNewFrames(file: CloudFile): void {
  filesWithNewFrames.add(file.request.instanceKey);
  reportTimer ??= setTimeout(() => {
    reportTimer = null;
    const instanceKeys = Array.from(filesWithNewFrames);
    filesWithNewFrames.clear();
    instanceKeys.forEach(instanceKey => backgroundListener?.onFrames(instanceKey));
  }, FRAMES_REPORT_INTERVAL_MS);
}

function finish(file: CloudFile): void {
  if (file.fileStart < 0) {
    throw new AnswerError(200, 'response is not a DICOM file');
  }
  const isReadable = file.index.finish(getDicomBytes(file));
  if (file.buffer.length > file.received) {
    setBuffer(file, file.buffer.slice(0, file.received));
  }
  file.state = 'complete';
  file.run = null;
  file.isWanted = false;
  stats[file.source === 'storage' ? 'fromStorage' : 'fromPacs'] += 1;

  answerFrameWaiters(file);
  showProgress(file, 'end');
  if (isReadable) {
    reportNewFrames(file);
  } else {
    backgroundListener?.onFailed(
      file.request.instanceKey,
      new CloudFileError('layout', 'frames not found')
    );
  }
}

function answerFrameWaiters(file: CloudFile): void {
  file.frameWaiters = file.frameWaiters.filter(({ frameIndex, resolve, reject }) => {
    try {
      const frame = readFrame(file, frameIndex);
      if (frame) {
        file.usedAt = Date.now();
        resolve(frame);
      } else if (file.state === 'complete') {
        reject(new CloudFileError('layout', `frame ${frameIndex + 1} not found in the file`));
      } else {
        return true;
      }
    } catch (error) {
      reject(error);
    }
    return false;
  });
}

function rejectFrameWaiters(file: CloudFile, error: unknown): void {
  file.frameWaiters.splice(0).forEach(waiter => waiter.reject(error));
  showProgress(file, 'end');
}

/** Storage is tried again from where it stopped, then the PACS. Without either the request fails. */
function onDownloadFailed(file: CloudFile, error: unknown): void {
  if (error instanceof MemoryFullError) {
    endBackgroundList();
    return;
  }

  const isOutOfMemory = isOutOfMemoryError(error);
  const status = error instanceof AnswerError ? error.status : 0;

  if (file.source === 'storage' && !isOutOfMemory) {
    if (status === 403 && !file.linkRefused) {
      file.linkRefused = true;
      return;
    }
    const canRetry = status
      ? status >= 500 || status === 429
      : reportStorageUnreachable({ isSilent: error instanceof NoDataError });
    if (canRetry && file.failures < STORAGE_RETRY_DELAYS_MS.length) {
      file.retryAt = Date.now() + STORAGE_RETRY_DELAYS_MS[file.failures];
      file.failures += 1;
      return;
    }
    file.usePacs = true;
    return;
  }

  // The next request starts over.
  file.failures = 0;
  file.retryAt = 0;
  file.usePacs = false;
  file.linkRefused = false;
  file.hasGivenUp = true;
  stats.failed += 1;

  if (isOutOfMemory) {
    lowerCloudMemoryBudget();
    makeRoom(0, true);
    relieveMemoryPressure('cloud image file');
  }
  const reason = isOutOfMemory
    ? error
    : new CloudFileError(
        status ? 'refused' : 'network',
        (error as Error)?.message || String(error)
      );
  rejectFrameWaiters(file, reason);
  if (file.isWanted) {
    file.isWanted = false;
    backgroundListener?.onFailed(file.request.instanceKey, reason);
  }
}

// ---------------------------------------------------------------------------------------------
// Memory and progress

/** Someone waits for a frame of this file now, it is not just downloaded for later. */
function isUrgent(file: CloudFile): boolean {
  return file.onScreen || file.frameWaiters.length > 0;
}

/**
 * Remove files until `bytes` more fit. For an urgent file everything off screen may go, the ones
 * used longest ago first, then those the background downloaded last; it is loaded even when that
 * is not enough. The background only replaces files that were used, except the last ones. Returns
 * false when the file must not be loaded.
 */
function makeRoom(bytes: number, forUrgentFile: boolean): boolean {
  const fits = () => getUsedCloudMemory() + bytes <= getCloudMemoryBudget();
  if (fits()) {
    return true;
  }

  const removable = Array.from(files.values()).filter(
    file => !file.run && !file.onScreen && !file.frameWaiters.length && file.buffer.length
  );
  const used = removable.filter(file => file.usedAt).sort((a, b) => a.usedAt - b.usedAt);
  const notUsed = removable.filter(file => !file.usedAt).sort((a, b) => b.order - a.order);
  const candidates = forUrgentFile
    ? [...used, ...notUsed]
    : used.slice(0, Math.max(0, used.length - LAST_USED_FILES_KEPT));

  for (const file of candidates) {
    if (fits()) {
      break;
    }
    const { instanceKey } = file.request;
    clearBytes(file);
    if (!file.isWanted) {
      files.delete(instanceKey);
    }
    if (file.state === 'complete') {
      backgroundListener?.onRemoved(instanceKey);
    }
  }
  return fits() || forUrgentFile;
}

function showProgress(file: CloudFile, phase: 'start' | 'progress' | 'end'): void {
  const now = Date.now();
  if (
    !file.tileImageId ||
    (phase === 'progress' && now - file.progressSentAt < PROGRESS_INTERVAL_MS)
  ) {
    return;
  }
  file.progressSentAt = now;
  const imageId = file.tileImageId;
  if (phase === 'end') {
    file.tileImageId = '';
  }
  dispatchTileProgress({
    phase,
    imageId,
    url: file.request.fileUrl,
    loaded: file.received,
    total: file.total,
  });
}

export {
  configureCloudFiles,
  getCloudFileStats,
  getCloudFrameCount,
  getWholeCloudFile,
  isCloudFileComplete,
  requestCloudFrame,
  resetCloudFiles,
  setBackgroundFiles,
  setBackgroundFilesListener,
};
