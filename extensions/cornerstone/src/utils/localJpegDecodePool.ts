/**
 * MedPacs Local Cache: decode 8-bit color JPEG frames (ultrasound, transfer syntax 1.2.840.10008.1.2.4.50)
 * in a pool of workers instead of on the main thread.
 *
 * Each worker decodes with the browser's own JPEG decoder (createImageBitmap, same pixels as the
 * original cornerstone decoder), drops the alpha channel and finds min/max, so the main thread only
 * receives the final RGB pixels. Measured on a 4-core laptop (1590x920 frames, full pipeline):
 * original decoder 32-38 frames/s, main-thread createImageBitmap 43-48, this pool with 7 workers
 * 220-290 frames/s, and each cached frame keeps 4.2 MB instead of 15.3 MB (no ImageData / canvas copy).
 *
 * Used only through the decode hook that localCachePerformanceProfile installs while a Local Cache
 * study is open; the patched dicom-image-loader calls it for local images only. Any failure (no
 * OffscreenCanvas, worker blocked, a frame that does not decode) returns null and the caller decodes
 * that frame the previous way.
 */

/** Keep identical to the worker in MedPacsLocalCache Service LocalApi/SpeedTestPage.html. */
const WORKER_SOURCE = `
var canvas = null;
var ctx = null;

function getContext(width, height) {
  if (!canvas) {
    canvas = new OffscreenCanvas(width, height);
    ctx = canvas.getContext('2d', { willReadFrequently: true });
  } else if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return ctx;
}

// Canvas RGBA -> RGB (or RGBA kept) with min/max, so the main thread does no pixel loop.
function toPixels(rgbaBytes, pixelCount, keepRgba) {
  var min = 255;
  var max = 0;
  var i = 0;
  var v;
  if (keepRgba) {
    var out4 = new Uint8Array(rgbaBytes.buffer, rgbaBytes.byteOffset, pixelCount * 4);
    for (; i < out4.length && (min > 0 || max < 255); i++) {
      v = out4[i];
      if (v < min) { min = v; }
      if (v > max) { max = v; }
    }
    return { pixels: out4, min: min, max: max };
  }
  // Buffer rounded up to whole 32-bit words; the pixels are the first pixelCount * 3 bytes.
  var buffer = new ArrayBuffer(Math.ceil((pixelCount * 3) / 4) * 4);
  var out = new Uint8Array(buffer, 0, pixelCount * 3);
  var out32 = new Uint32Array(buffer);
  var src32 = new Uint32Array(rgbaBytes.buffer, rgbaBytes.byteOffset, pixelCount);
  var p = 0;
  var d = 0;
  var w;
  var r;
  var g;
  var b;
  // Track min/max until 0 and 255 were both seen (almost at once for ultrasound) and the
  // position is on a 4-pixel boundary; then copy 4 pixels with three 32-bit writes.
  for (; p < pixelCount && (min > 0 || max < 255 || (p & 3) !== 0); p++) {
    w = src32[p];
    r = w & 255;
    g = (w >>> 8) & 255;
    b = (w >>> 16) & 255;
    out[d++] = r;
    out[d++] = g;
    out[d++] = b;
    if (r < min) { min = r; }
    if (r > max) { max = r; }
    if (g < min) { min = g; }
    if (g > max) { max = g; }
    if (b < min) { min = b; }
    if (b > max) { max = b; }
  }
  var q = d >> 2;
  var p0;
  var p1;
  var p2;
  var p3;
  for (; p + 4 <= pixelCount; p += 4) {
    p0 = src32[p];
    p1 = src32[p + 1];
    p2 = src32[p + 2];
    p3 = src32[p + 3];
    out32[q++] = (p0 & 0xFFFFFF) | (p1 << 24);
    out32[q++] = ((p1 >>> 8) & 0xFFFF) | (p2 << 16);
    out32[q++] = ((p2 >>> 16) & 0xFF) | (p3 << 8);
  }
  d = q << 2;
  for (; p < pixelCount; p++) {
    w = src32[p];
    out[d++] = w & 255;
    out[d++] = (w >>> 8) & 255;
    out[d++] = (w >>> 16) & 255;
  }
  return { pixels: out, min: min, max: max };
}

self.onmessage = function (event) {
  var message = event.data;
  var started = performance.now();
  createImageBitmap(new Blob([message.bytes], { type: 'image/jpeg' }))
    .then(function (bitmap) {
      var width = bitmap.width;
      var height = bitmap.height;
      var context = getContext(width, height);
      context.drawImage(bitmap, 0, 0);
      if (bitmap.close) { bitmap.close(); }
      var data = context.getImageData(0, 0, width, height).data;
      var result = toPixels(data, width * height, message.rgba === true);
      self.postMessage(
        { id: message.id, width: width, height: height, min: result.min, max: result.max,
          pixels: result.pixels, ms: performance.now() - started },
        [result.pixels.buffer]
      );
    })
    .catch(function (error) {
      self.postMessage({ id: message.id, error: String((error && error.message) || error) });
    });
};
`;

export type LocalDecodedFrame = {
  width: number;
  height: number;
  /** RGB (or RGBA when asked), ready for cornerstone. */
  pixelData: Uint8Array;
  min: number;
  max: number;
  decodeTimeInMS: number;
};

type Job = {
  id: number;
  bytes: Uint8Array;
  rgba: boolean;
  queuedAt: number;
  resolve: (frame: LocalDecodedFrame | null) => void;
};

type PoolWorker = {
  worker: Worker;
  job: Job | null;
  timer: ReturnType<typeof setTimeout> | null;
};

/** A frame normally decodes in 5-40 ms; this only catches a hung worker. */
const JOB_TIMEOUT_MS = 15_000;
const MIN_WORKERS = 1;
const MAX_WORKERS = 8;
/**
 * With both queues waiting, every 4th frame is a background one (thumbnails, prefetch), so
 * they still progress while clips on screen keep refilling (pages larger than memory).
 */
const BACKGROUND_EVERY = 4;

let desiredSize = 0;
let workers: PoolWorker[] = [];
let workerUrl: string | null = null;
let disabledReason: string | null = null;
let nextJobId = 1;
/** Study closed: the workers stop once the frames already queued are decoded. */
let draining = false;
/** Urgent frames dispatched in a row while background frames were waiting. */
let urgentStreak = 0;
/** Frames for the tiles on screen, before thumbnails and prefetch (background). */
const urgentQueue: Job[] = [];
const backgroundQueue: Job[] = [];

const stats = {
  decoded: 0,
  failed: 0,
  timedOut: 0,
  workerMsTotal: 0,
  queueMsTotal: 0,
  maxQueued: 0,
};

export function getDefaultDecodeWorkers(): number {
  const threads = Number(navigator.hardwareConcurrency) || 4;
  return Math.min(MAX_WORKERS, Math.max(2, threads - 1));
}

/** Pool size (workers are started on the first frame). Resizing keeps busy workers until done. */
export function configureLocalJpegDecodePool({ workers: size }: { workers?: number } = {}): void {
  const wanted = Math.floor(Number(size));
  draining = false;
  desiredSize = Math.min(
    MAX_WORKERS,
    Math.max(MIN_WORKERS, Number.isFinite(wanted) && wanted > 0 ? wanted : getDefaultDecodeWorkers())
  );
  // Shrink: stop idle workers past the new size; busy ones stop when their frame is done.
  while (workers.length > desiredSize) {
    const idleIndex = workers.findIndex(entry => !entry.job);
    if (idleIndex < 0) {
      break;
    }
    const [idle] = workers.splice(idleIndex, 1);
    idle.worker.terminate();
  }
  dispatch();
}

export function isLocalJpegDecodePoolAvailable(): boolean {
  return (
    !disabledReason &&
    typeof Worker !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' &&
    typeof createImageBitmap === 'function'
  );
}

function disablePool(reason: string): void {
  if (disabledReason) {
    return;
  }
  disabledReason = reason;
  console.warn(`[localJpegDecodePool] Worker decoding off, decoding on the main thread: ${reason}`);
  const pending = [...urgentQueue.splice(0), ...backgroundQueue.splice(0)];
  workers.forEach(entry => {
    if (entry.timer) {
      clearTimeout(entry.timer);
    }
    if (entry.job) {
      pending.push(entry.job);
    }
    entry.worker.terminate();
  });
  workers = [];
  pending.forEach(job => job.resolve(null));
}

function getWorkerUrl(): string {
  if (!workerUrl) {
    workerUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
  }
  return workerUrl;
}

function finishJob(entry: PoolWorker, frame: LocalDecodedFrame | null): void {
  const job = entry.job;
  entry.job = null;
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  // Pool shrank while this worker was busy.
  if (workers.length > desiredSize && workers.includes(entry)) {
    workers.splice(workers.indexOf(entry), 1);
    entry.worker.terminate();
  }
  job?.resolve(frame);
  dispatch();
  stopWorkersIfDrained();
}

function stopWorkersIfDrained(): void {
  if (
    !draining ||
    urgentQueue.length ||
    backgroundQueue.length ||
    workers.some(entry => entry.job)
  ) {
    return;
  }
  draining = false;
  workers.forEach(entry => entry.worker.terminate());
  workers = [];
}

function startWorker(): PoolWorker | null {
  let worker: Worker;
  try {
    worker = new Worker(getWorkerUrl());
  } catch (error) {
    disablePool(`cannot start a worker (${(error as Error)?.message ?? error})`);
    return null;
  }
  const entry: PoolWorker = { worker, job: null, timer: null };
  worker.onmessage = (event: MessageEvent) => {
    const data = event.data || {};
    const job = entry.job;
    if (!job || data.id !== job.id) {
      return;
    }
    if (data.error || !data.pixels) {
      stats.failed += 1;
      finishJob(entry, null);
      return;
    }
    stats.decoded += 1;
    stats.workerMsTotal += Number(data.ms) || 0;
    finishJob(entry, {
      width: data.width,
      height: data.height,
      pixelData: data.pixels,
      min: data.min,
      max: data.max,
      decodeTimeInMS: Math.round(Number(data.ms) || 0),
    });
  };
  // Script error (e.g. OffscreenCanvas missing): the pool cannot work in this browser.
  worker.onerror = event => {
    event.preventDefault?.();
    disablePool(`worker error (${event.message || 'unknown'})`);
  };
  workers.push(entry);
  return entry;
}

function dispatch(): void {
  if (disabledReason) {
    return;
  }
  while (urgentQueue.length || backgroundQueue.length) {
    const entry =
      workers.find(candidate => !candidate.job) ??
      (workers.length < desiredSize ? startWorker() : null);
    if (!entry || disabledReason) {
      return;
    }
    const takeBackground =
      backgroundQueue.length > 0 &&
      (urgentQueue.length === 0 || urgentStreak >= BACKGROUND_EVERY - 1);
    const job = (takeBackground ? backgroundQueue : urgentQueue).shift();
    if (!job) {
      return;
    }
    urgentStreak = takeBackground || !backgroundQueue.length ? 0 : urgentStreak + 1;
    entry.job = job;
    stats.queueMsTotal += performance.now() - job.queuedAt;
    entry.timer = setTimeout(() => {
      // Hung worker: replace it and let the caller decode this frame the previous way.
      stats.timedOut += 1;
      const index = workers.indexOf(entry);
      if (index >= 0) {
        workers.splice(index, 1);
      }
      entry.worker.terminate();
      const stuck = entry.job;
      entry.job = null;
      entry.timer = null;
      stuck?.resolve(null);
      dispatch();
      stopWorkersIfDrained();
    }, JOB_TIMEOUT_MS);
    // The job owns a copy of the frame (see decodeLocalJpegFrame), so transferring it is safe.
    entry.worker.postMessage({ id: job.id, bytes: job.bytes, rgba: job.rgba }, [job.bytes.buffer]);
  }
}

/**
 * Decode one JPEG frame. `urgent` frames (tiles on screen) are taken before the others.
 * Resolves null when the pool cannot decode it; the caller then uses the previous decoder.
 */
export function decodeLocalJpegFrame(
  compressed: Uint8Array,
  { rgba = false, urgent = true }: { rgba?: boolean; urgent?: boolean } = {}
): Promise<LocalDecodedFrame | null> {
  if (!isLocalJpegDecodePoolAvailable() || !compressed?.length) {
    return Promise.resolve(null);
  }
  if (!desiredSize) {
    desiredSize = getDefaultDecodeWorkers();
  }
  return new Promise(resolve => {
    const job: Job = {
      id: nextJobId++,
      // Copy only this frame: `compressed` is usually a view into the whole DICOM file, and
      // transferring (or cloning) that buffer would detach (or copy) the entire file.
      bytes: compressed.slice(),
      rgba,
      queuedAt: performance.now(),
      resolve,
    };
    (urgent ? urgentQueue : backgroundQueue).push(job);
    stats.maxQueued = Math.max(stats.maxQueued, urgentQueue.length + backgroundQueue.length);
    dispatch();
  });
}

/**
 * Study closed: stop the workers. Frames already queued are decoded first (at most a few dozen,
 * well under a second): resolving them null would make the caller decode each one again on the
 * main thread. A later configure / frame keeps or restarts the pool.
 */
export function disposeLocalJpegDecodePool(): void {
  draining = true;
  stopWorkersIfDrained();
}

export function getLocalJpegDecodeStats() {
  const decoded = stats.decoded;
  return {
    poolSize: desiredSize || getDefaultDecodeWorkers(),
    running: workers.length,
    busy: workers.filter(entry => entry.job).length,
    queued: urgentQueue.length + backgroundQueue.length,
    decoded,
    failed: stats.failed,
    timedOut: stats.timedOut,
    avgWorkerMs: decoded ? Math.round((stats.workerMsTotal / decoded) * 10) / 10 : 0,
    avgQueueMs: decoded ? Math.round((stats.queueMsTotal / decoded) * 10) / 10 : 0,
    maxQueued: stats.maxQueued,
    disabled: disabledReason,
  };
}

export function resetLocalJpegDecodeStats(): void {
  stats.decoded = 0;
  stats.failed = 0;
  stats.timedOut = 0;
  stats.workerMsTotal = 0;
  stats.queueMsTotal = 0;
  stats.maxQueued = 0;
}
