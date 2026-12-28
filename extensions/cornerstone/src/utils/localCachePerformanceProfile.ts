import { imageLoadPoolManager, Enums as cs3DEnums, eventTarget } from '@cornerstonejs/core';
import {
  configureLocalJpegDecodePool,
  decodeLocalJpegFrame,
  disposeLocalJpegDecodePool,
  getDefaultDecodeWorkers,
  getLocalJpegDecodeStats,
  isLocalJpegDecodePoolAvailable,
  resetLocalJpegDecodeStats,
} from './localJpegDecodePool';
import {
  configureUsClipBuffer,
  getUsClipBufferConfig,
  getVisibleClipSummary,
  setMaxDecodingFrames,
} from './usClipBufferStore';
import { getMemoryBudgetInfo, setMemoryBudgetFloor } from './memoryPressure';
import { getDataSetCacheBudgetMB, setDataSetCacheBudgetMB } from './dataSetCacheBudget';
import { getPerfTiming } from './viewerPerfMetrics';
import {
  flushLocalCacheTelemetry,
  getBrowserToken,
  sendLocalCacheEvent,
  startLocalCacheTelemetry,
  stopLocalCacheTelemetry,
} from './localCacheTelemetry';

/**
 * Faster loading for studies served by MedPacsLocalCache (http://127.0.0.1:17890).
 * Applied only while a dicomjson study from a local cache host is open; every
 * other study keeps the cloud request/prefetch limits from appConfig.
 *
 * fastDecodePipeline (default on), while a Local Cache study is open:
 * - color JPEG frames (ultrasound) decode in a pool of workers (localJpegDecodePool), not on the
 *   main thread, so the viewer stays responsive while a page of clips decodes;
 * - clips on screen keep every worker busy (higher in-flight limits, also while cine plays);
 * - background prefetch prepares the start of the next page(s) and of the previous page
 *   (order 'page'), not the whole study: a long ultrasound study never fits in memory;
 * - the study panel shows "On this PC" instead of a download bar;
 * - the Local Cache service reports this PC's real CPU and memory (GET /api/client-profile;
 *   browsers report at most 8 GB), so bigger PCs keep more frames and look further ahead;
 * - timings go to the service log (POST /api/telemetry, [VIEWER] lines).
 * fastDecodePipeline: false = the previous release (whole-study prefetch, main-thread decode).
 */
type LocalCachePerformanceConfig = {
  enabled?: boolean;
  /** host:port values that count as the local cache. */
  hosts?: string[];
  maxNumRequests?: Partial<Record<'interaction' | 'thumbnail' | 'prefetch' | 'compute', number>>;
  studyPrefetcher?: Record<string, unknown>;
  fastDecodePipeline?: boolean;
  /** Decode workers; 0 or missing = from this PC (CPU threads - 1, between 2 and 8). */
  decodeWorkers?: number;
  /** Prefetcher settings applied over studyPrefetcher when fastDecodePipeline is on. */
  pagePrefetch?: Record<string, unknown>;
  /** Clip download limits when fastDecodePipeline is on; missing values follow the worker count. */
  usClipBuffer?: Record<string, number>;
  /** Ask the Local Cache service for this PC's CPU and memory. */
  useClientProfile?: boolean;
  /** Send timings to the Local Cache service log. */
  telemetry?: boolean;
};

type ClientProfile = {
  cpuThreads?: number;
  totalRamGb?: number;
  availableRamGb?: number;
  recommended?: {
    decodeWorkers?: number;
    imageCacheMb?: number;
    imageCacheGrowMb?: number;
    fileCacheMb?: number;
    pagesAhead?: number;
    headFrames?: number;
  };
};

/** The clips on screen (one layout page), timed from appearing until every frame was decoded. */
type PageState = {
  keys: Set<string>;
  startedAt: number;
  /** Last time a clip joined (tiles attach one after another); the page is timed once settled. */
  changedAt: number;
  /** Frames the clips already had when they appeared (prefetched start, earlier visit). */
  readyAtStart: number;
  clips: number;
  frames: number;
  downloaded: number;
  /** Every frame decoded at least once. */
  completeAt: number | null;
  reported: boolean;
};

type Session = {
  studyUid: string | null;
  startedAt: number;
  workers: number;
  profile: ClientProfile | null;
  firstImageAt: number | null;
  onImageLoaded: ((evt: Event) => void) | null;
  onPageHide: (() => void) | null;
  pageTimer: ReturnType<typeof setInterval> | null;
  statsTimer: ReturnType<typeof setInterval> | null;
  page: PageState | null;
  pageEndedAt: number | null;
  pagesReady: number;
  pagesLeft: number;
  framesDecoded: number;
  /** Viewer first-image timings already reported (see takeFirstImagesMs). */
  navTimingsSeen: number;
  phaseTimingsSeen: number;
  /** The service's memory numbers were applied (undone when the study closes). */
  memoryFloorApplied: boolean;
  closed: boolean;
};

const DEFAULT_HOSTS = ['127.0.0.1:17890', 'localhost:17890'];
/** With fastDecodePipeline, unless appConfig sets localCachePerformance.pagePrefetch. */
const DEFAULT_PAGE_PREFETCH = {
  order: 'page',
  pagesAhead: 1,
  maxImagesPerDisplaySetToPrefetch: 8,
  prefetchAllSeries: false,
};
const CLIENT_PROFILE_TIMEOUT_MS = 1500;
const PAGE_TRACK_INTERVAL_MS = 100;
/** A page is timed once no clip joined it for this long. */
const PAGE_SETTLE_MS = 300;
/** Shorter pages are layout transitions, not pages the doctor left. */
const MIN_PAGE_LEFT_MS = 250;
/** Empty tiles between two pages: the new page started when the old one ended. */
const PAGE_GAP_MS = 1000;
const STATS_INTERVAL_MS = 60_000;

const REQUEST_TYPE_KEYS = {
  interaction: cs3DEnums.RequestType.Interaction,
  thumbnail: cs3DEnums.RequestType.Thumbnail,
  prefetch: cs3DEnums.RequestType.Prefetch,
  compute: cs3DEnums.RequestType.Compute,
} as const;

let profileConfig: LocalCachePerformanceConfig | undefined;
let saved: {
  maxNumRequests: Record<string, number>;
  studyPrefetcher?: Record<string, unknown>;
  clipBuffer?: ReturnType<typeof getUsClipBufferConfig>;
  clipLimitsRaised?: boolean;
  dataSetBudgetMb?: number;
} | null = null;
let session: Session | null = null;
let boundServicesManager: AppTypes.ServicesManager | null = null;

function configureLocalCachePerformance(config?: LocalCachePerformanceConfig): void {
  profileConfig = config;
}

function getLocalCacheHosts(): string[] {
  const hosts = new Set((profileConfig?.hosts?.length ? profileConfig.hosts : DEFAULT_HOSTS).map(
    h => h.toLowerCase()
  ));
  const fromWindow = (window as Window & { __MEDPACS_LOCAL_CACHE_URL__?: string })
    .__MEDPACS_LOCAL_CACHE_URL__;
  if (typeof fromWindow === 'string' && fromWindow) {
    try {
      hosts.add(new URL(fromWindow).host.toLowerCase());
    } catch {
      /* ignore bad override */
    }
  }
  return [...hosts];
}

function isLocalCacheStudyOpen(location: Location = window.location): boolean {
  if (!location.pathname.includes('/dicomjson')) {
    return false;
  }
  try {
    const url = new URLSearchParams(location.search).get('url');
    if (!url) {
      return false;
    }
    return getLocalCacheHosts().includes(new URL(url).host.toLowerCase());
  } catch {
    return false;
  }
}

/** Service address and study UID of the open study (?url=…/api/studies/{uid}/dicomjson). */
function getLocalStudyInfo(): { baseUrl: string | null; studyUid: string | null } {
  try {
    const url = new URL(new URLSearchParams(window.location.search).get('url') ?? '');
    const match = /\/api\/studies\/([^/]+)\/dicomjson/i.exec(url.pathname);
    return {
      baseUrl: url.origin,
      studyUid: match ? decodeURIComponent(match[1]) : null,
    };
  } catch {
    return { baseUrl: null, studyUid: null };
  }
}

function isLocalImageId(imageId: string): boolean {
  try {
    const host = new URL(imageId.replace(/^[a-z-]+:(?=https?:)/i, '')).host.toLowerCase();
    return getLocalCacheHosts().includes(host);
  } catch {
    return false;
  }
}

function getStudyPrefetcherService() {
  return boundServicesManager?.services?.studyPrefetcherService as
    | {
        getConfig?: () => Record<string, unknown>;
        updateConfig?: (partial: Record<string, unknown>) => void;
      }
    | undefined;
}

function positiveNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// ---------------------------------------------------------------------------
// Worker decoding and clip limits
// ---------------------------------------------------------------------------

/**
 * Enough frames in flight to keep every decode worker busy, also while cine plays: decoding
 * runs in the workers, so it no longer competes with painting (the reason the normal limits
 * drop to 1 frame per clip while playing). One clip on screen (1×1) can use every worker.
 */
function getClipLimits(workers: number) {
  const configured = profileConfig?.usClipBuffer ?? {};
  const pick = (key: string, fallback: number): number =>
    Math.floor(positiveNumber(configured[key])) || fallback;
  // Study panel thumbnails (one whole clip file each) do not hold the clips on screen back.
  const thumbnailsWait = Number(configured.thumbnailsFirstMaxWaitMs);
  return {
    maxInFlightTotal: pick('maxInFlightTotal', Math.max(6, workers * 2)),
    maxInFlightPerClip: pick('maxInFlightPerClip', Math.max(3, workers)),
    maxInFlightTotalWhilePlaying: pick('maxInFlightTotalWhilePlaying', Math.max(2, workers)),
    maxInFlightPerClipWhilePlaying: pick('maxInFlightPerClipWhilePlaying', Math.max(2, workers)),
    maxInFlightPerClipWhenReady: pick('maxInFlightPerClipWhenReady', 2),
    playheadLookaheadFrames: pick('playheadLookaheadFrames', 16),
    thumbnailsFirstMaxWaitMs:
      Number.isFinite(thumbnailsWait) && thumbnailsWait >= 0 ? Math.floor(thumbnailsWait) : 0,
  };
}

function raiseClipLimits(workers: number): void {
  if (!saved) {
    return;
  }
  saved.clipBuffer ??= getUsClipBufferConfig();
  configureUsClipBuffer(getClipLimits(workers));
  saved.clipLimitsRaised = true;
}

/** Back to the normal limits (study closed, or workers unavailable so frames decode on the main thread). */
function restoreClipLimits(): void {
  if (saved?.clipBuffer && saved.clipLimitsRaised) {
    configureUsClipBuffer(saved.clipBuffer);
    saved.clipLimitsRaised = false;
  }
}

/**
 * Called by the patched dicom-image-loader (decodeImageFrame.js) for Local Cache color JPEG
 * frames. null = decode the previous way (createImageBitmap on the main thread).
 */
function installDecodeHook(): void {
  (window as Window & { __medpacsLocalJpegDecode?: unknown }).__medpacsLocalJpegDecode = (
    pixelData: Uint8Array,
    options?: { useRGBA?: boolean; requestType?: string }
  ) => {
    if (!isLocalJpegDecodePoolAvailable()) {
      restoreClipLimits();
      setMaxDecodingFrames();
      return null;
    }
    const requestType = options?.requestType;
    return decodeLocalJpegFrame(pixelData, {
      rgba: options?.useRGBA === true,
      // Frames for the tiles on screen go first; study panel thumbnails and prefetch after them.
      urgent: !requestType || requestType === cs3DEnums.RequestType.Interaction,
    });
  };
}

function removeDecodeHook(): void {
  delete (window as Window & { __medpacsLocalJpegDecode?: unknown }).__medpacsLocalJpegDecode;
}

/**
 * Cloud studies (appConfig.workerColorJpegDecode): the same worker pool for color JPEG frames
 * inside DICOM files, instead of base64 image decoding on the main thread. The patched
 * dicom-image-loader checks __medpacsCloudColorJpegDecode.
 */
let cloudColorDecodeEnabled = false;
const MAX_CLOUD_DECODE_WORKERS = 6;

function startCloudColorDecode(): void {
  if (!cloudColorDecodeEnabled || !isLocalJpegDecodePoolAvailable()) {
    return;
  }
  const workers = Math.min(MAX_CLOUD_DECODE_WORKERS, getDefaultDecodeWorkers());
  configureLocalJpegDecodePool({ workers });
  setMaxDecodingFrames(workers * 2);
  installDecodeHook();
}

function configureCloudColorDecode(enabled?: boolean): void {
  cloudColorDecodeEnabled = enabled === true;
  (
    window as Window & { __medpacsCloudColorJpegDecode?: boolean }
  ).__medpacsCloudColorJpegDecode = cloudColorDecodeEnabled;
  // A Local Cache study owns the pool while it is open; stopFastPipeline hands it back.
  if (!session) {
    startCloudColorDecode();
  }
}

function setWorkers(current: Session, workers: number): void {
  const next = Math.min(8, Math.max(1, Math.floor(workers)));
  if (next === current.workers) {
    return;
  }
  current.workers = next;
  configureLocalJpegDecodePool({ workers: next });
  if (saved?.clipLimitsRaised) {
    configureUsClipBuffer(getClipLimits(next));
  }
}

async function fetchClientProfile(baseUrl: string): Promise<ClientProfile | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), CLIENT_PROFILE_TIMEOUT_MS);
  try {
    const response = await fetch(`${baseUrl}/api/client-profile`, {
      mode: 'cors',
      cache: 'no-store',
      signal: controller.signal,
    });
    // An older Local Cache service has no profile (404): the browser's numbers are used.
    return response.ok ? ((await response.json()) as ClientProfile) : null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/** This PC's real numbers. Only ever raises what appConfig and the browser already allow. */
function applyClientProfile(current: Session, profile: ClientProfile): void {
  current.profile = profile;
  const recommended = profile.recommended ?? {};

  // decodeWorkers in appConfig wins over the PC's recommendation.
  const configuredWorkers = Math.floor(positiveNumber(profileConfig?.decodeWorkers));
  const recommendedWorkers = Math.floor(positiveNumber(recommended.decodeWorkers));
  if (!configuredWorkers && recommendedWorkers) {
    setWorkers(current, recommendedWorkers);
  }

  const imageCacheMb = positiveNumber(recommended.imageCacheMb);
  if (imageCacheMb) {
    setMemoryBudgetFloor({
      visibleMb: imageCacheMb,
      growCeilingMb: positiveNumber(recommended.imageCacheGrowMb) || imageCacheMb,
    });
    current.memoryFloorApplied = true;
  }

  const fileCacheMb = positiveNumber(recommended.fileCacheMb);
  if (fileCacheMb > (saved?.dataSetBudgetMb ?? 0)) {
    setDataSetCacheBudgetMB(fileCacheMb);
  }

  // Bigger PCs prepare more of the neighbouring pages.
  const pagePrefetch = { ...DEFAULT_PAGE_PREFETCH, ...(profileConfig?.pagePrefetch ?? {}) };
  const partial: Record<string, unknown> = {};
  const pagesAhead = Math.floor(positiveNumber(recommended.pagesAhead));
  if (pagesAhead > positiveNumber(pagePrefetch.pagesAhead)) {
    partial.pagesAhead = pagesAhead;
  }
  const headFrames = Math.floor(positiveNumber(recommended.headFrames));
  const configuredHead = positiveNumber(pagePrefetch.maxImagesPerDisplaySetToPrefetch);
  // 0 in appConfig means whole display sets: never lowered to a head.
  if (configuredHead && headFrames > configuredHead) {
    partial.maxImagesPerDisplaySetToPrefetch = headFrames;
  }
  if (Object.keys(partial).length) {
    getStudyPrefetcherService()?.updateConfig?.(partial);
  }
}

// ---------------------------------------------------------------------------
// Timings for the service log (study UID and numbers only)
// ---------------------------------------------------------------------------

function poolLabel(): string {
  return isLocalJpegDecodePoolAvailable() ? 'workers' : 'main-thread';
}

function reportStudyOpen(current: Session): void {
  const now = performance.now();
  const dicomjson = (performance.getEntriesByType?.('resource') ?? [])
    .filter(entry => entry.name.includes('/dicomjson'))
    .pop();
  const memory = getMemoryBudgetInfo();
  sendLocalCacheEvent('study.open', current.studyUid, {
    firstImageMs: (current.firstImageAt ?? now) - current.startedAt,
    sincePageLoadMs: current.firstImageAt ?? now,
    dicomjsonMs: dicomjson ? dicomjson.duration : -1,
    workers: current.workers,
    pool: poolLabel(),
    profile: current.profile ? 'service' : 'browser',
    cpuThreads: current.profile?.cpuThreads ?? (Number(navigator.hardwareConcurrency) || -1),
    totalRamGb:
      current.profile?.totalRamGb ??
      (Number((navigator as Navigator & { deviceMemory?: number }).deviceMemory) || -1),
    cacheLimitMb: memory.maxCacheMb,
    browser: getBrowserToken(),
  });
}

/**
 * The viewer's own "first images" time for the page being reported: Next / Previous until every
 * tile shows an image (navigationToImagesMs), else study open / layout change (firstImagesMs).
 * -1 = not measured. Each recorded timing is reported once.
 */
function takeFirstImagesMs(current: Session): number {
  const navigation = getPerfTiming('navigationToImagesMs');
  const phase = getPerfTiming('firstImagesMs');
  if (navigation.count > current.navTimingsSeen) {
    current.navTimingsSeen = navigation.count;
    current.phaseTimingsSeen = phase.count;
    return navigation.lastMs;
  }
  if (phase.count > current.phaseTimingsSeen) {
    current.phaseTimingsSeen = phase.count;
    return phase.lastMs;
  }
  return -1;
}

function reportPageReady(current: Session, page: PageState): void {
  page.reported = true;
  const decodedNow = page.frames - page.readyAtStart;
  const firstImagesMs = takeFirstImagesMs(current);
  // Every frame was ready when the page appeared (visited before): nothing to time.
  if (page.completeAt === null || decodedNow <= 0) {
    return;
  }
  current.pagesReady += 1;
  const ms = page.completeAt - page.startedAt;
  sendLocalCacheEvent('page.ready', current.studyUid, {
    ms,
    firstImagesMs,
    frames: page.frames,
    decodedNow,
    fps: ms > 0 ? decodedNow / (ms / 1000) : 0,
    clips: page.clips,
    workers: current.workers,
    pool: poolLabel(),
    cacheMb: getMemoryBudgetInfo().cacheMb,
  });
}

function endPage(current: Session, page: PageState, now: number): void {
  current.pageEndedAt = now;
  if (page.reported || !page.frames) {
    return;
  }
  if (page.completeAt !== null) {
    reportPageReady(current, page);
    return;
  }
  if (now - page.startedAt < MIN_PAGE_LEFT_MS) {
    return;
  }
  // Left before every frame was decoded (e.g. Next pressed while the page was loading).
  current.pagesLeft += 1;
  sendLocalCacheEvent('page.left', current.studyUid, {
    afterMs: now - page.startedAt,
    frames: page.frames,
    ready: page.downloaded,
    clips: page.clips,
    firstImagesMs: takeFirstImagesMs(current),
  });
}

function trackPage(current: Session): void {
  if (current.closed || document.visibilityState === 'hidden') {
    return;
  }
  const summary = getVisibleClipSummary();
  const now = performance.now();
  const keys = summary.visible.map(clip => clip.key);
  let page = current.page;

  // Same page while its clips stay on screen (more may still attach); any clip gone = new page.
  if (page && ![...page.keys].every(key => keys.includes(key))) {
    endPage(current, page, now);
    page = null;
    current.page = null;
  }
  if (!keys.length) {
    return;
  }
  const active: PageState = page ?? {
    keys: new Set(),
    startedAt:
      current.pageEndedAt !== null && now - current.pageEndedAt <= PAGE_GAP_MS
        ? current.pageEndedAt
        : now,
    changedAt: now,
    readyAtStart: 0,
    clips: 0,
    frames: 0,
    downloaded: 0,
    completeAt: null,
    reported: false,
  };
  current.page = active;

  summary.visible.forEach(clip => {
    if (!active.keys.has(clip.key)) {
      active.keys.add(clip.key);
      active.readyAtStart += clip.downloaded;
      active.changedAt = now;
    }
  });
  active.clips = summary.clips;
  active.frames = summary.framesTotal;
  active.downloaded = summary.framesDownloaded;

  // Reset when a clip with frames still missing joins the page.
  if (summary.framesDownloaded < summary.framesTotal) {
    active.completeAt = null;
  } else {
    active.completeAt ??= now;
  }

  if (!active.reported && active.completeAt !== null && now - active.changedAt >= PAGE_SETTLE_MS) {
    reportPageReady(current, active);
  }
}

function reportDecodeStats(current: Session, final: boolean): void {
  const pool = getLocalJpegDecodeStats();
  current.framesDecoded += pool.decoded;
  if (!final && !pool.decoded && !pool.failed && !pool.timedOut) {
    return;
  }
  const memory = getMemoryBudgetInfo();
  const data: Record<string, unknown> = {
    decoded: pool.decoded,
    failed: pool.failed,
    timedOut: pool.timedOut,
    avgWorkerMs: pool.avgWorkerMs,
    avgQueueMs: pool.avgQueueMs,
    maxQueued: pool.maxQueued,
    workers: pool.poolSize,
    pool: pool.disabled ? 'main-thread' : 'workers',
    cacheMb: memory.cacheMb,
    cacheLimitMb: memory.maxCacheMb,
    outOfMemory: memory.hadOutOfMemory,
  };
  if (final) {
    Object.assign(data, {
      openSeconds: (performance.now() - current.startedAt) / 1000,
      framesDecoded: current.framesDecoded,
      pagesReady: current.pagesReady,
      pagesLeft: current.pagesLeft,
    });
  }
  resetLocalJpegDecodeStats();
  sendLocalCacheEvent(final ? 'study.close' : 'decode.minute', current.studyUid, data);
}

function closeSession(current: Session): void {
  if (current.closed) {
    return;
  }
  current.closed = true;
  if (current.onImageLoaded) {
    eventTarget.removeEventListener(cs3DEnums.Events.IMAGE_LOADED, current.onImageLoaded);
    current.onImageLoaded = null;
  }
  if (current.onPageHide) {
    window.removeEventListener('pagehide', current.onPageHide);
    current.onPageHide = null;
  }
  if (current.pageTimer) {
    clearInterval(current.pageTimer);
    current.pageTimer = null;
  }
  if (current.statsTimer) {
    clearInterval(current.statsTimer);
    current.statsTimer = null;
  }
  if (current.page) {
    endPage(current, current.page, performance.now());
    current.page = null;
  }
  reportDecodeStats(current, true);
  flushLocalCacheTelemetry();
}

function startSessionTracking(current: Session): void {
  const onImageLoaded = (evt: Event) => {
    const imageId = (evt as CustomEvent).detail?.image?.imageId;
    if (current.firstImageAt !== null || typeof imageId !== 'string' || !isLocalImageId(imageId)) {
      return;
    }
    current.firstImageAt = performance.now();
    eventTarget.removeEventListener(cs3DEnums.Events.IMAGE_LOADED, onImageLoaded);
    current.onImageLoaded = null;
    reportStudyOpen(current);
  };
  current.onImageLoaded = onImageLoaded;
  eventTarget.addEventListener(cs3DEnums.Events.IMAGE_LOADED, onImageLoaded);

  // Tab or browser closed without leaving the study: still log the session.
  current.onPageHide = () => closeSession(current);
  window.addEventListener('pagehide', current.onPageHide);

  current.pageTimer = setInterval(() => trackPage(current), PAGE_TRACK_INTERVAL_MS);
  current.statsTimer = setInterval(() => reportDecodeStats(current, false), STATS_INTERVAL_MS);
}

function startFastPipeline(): void {
  const { baseUrl, studyUid } = getLocalStudyInfo();
  const configuredWorkers = Math.floor(positiveNumber(profileConfig?.decodeWorkers));
  const workers = configuredWorkers ? Math.min(8, configuredWorkers) : getDefaultDecodeWorkers();

  const current: Session = {
    studyUid,
    startedAt: performance.now(),
    workers,
    profile: null,
    firstImageAt: null,
    onImageLoaded: null,
    onPageHide: null,
    pageTimer: null,
    statsTimer: null,
    page: null,
    pageEndedAt: null,
    pagesReady: 0,
    pagesLeft: 0,
    framesDecoded: 0,
    // Timings recorded for earlier studies in this tab are not this study's.
    navTimingsSeen: getPerfTiming('navigationToImagesMs').count,
    phaseTimingsSeen: getPerfTiming('firstImagesMs').count,
    memoryFloorApplied: false,
    closed: false,
  };
  session = current;

  configureLocalJpegDecodePool({ workers });
  resetLocalJpegDecodeStats();
  if (saved) {
    saved.dataSetBudgetMb = getDataSetCacheBudgetMB();
  }

  // No worker support in this browser: frames decode on the main thread as in the previous
  // release, with the previous clip limits.
  if (isLocalJpegDecodePoolAvailable()) {
    installDecodeHook();
    raiseClipLimits(workers);
  }

  if (profileConfig?.telemetry !== false && baseUrl) {
    startLocalCacheTelemetry(baseUrl);
    startSessionTracking(current);
  }

  if (profileConfig?.useClientProfile !== false && baseUrl) {
    fetchClientProfile(baseUrl).then(profile => {
      if (profile && session === current && !current.closed) {
        applyClientProfile(current, profile);
      }
    });
  }
}

/** Undo startFastPipeline. Nothing to do when fastDecodePipeline was off. */
function stopFastPipeline(): void {
  const current = session;
  if (!current) {
    return;
  }
  session = null;
  closeSession(current);
  stopLocalCacheTelemetry();
  removeDecodeHook();
  disposeLocalJpegDecodePool();
  if (current.memoryFloorApplied) {
    setMemoryBudgetFloor(null);
  }
  restoreClipLimits();
  if (saved?.dataSetBudgetMb) {
    setDataSetCacheBudgetMB(saved.dataSetBudgetMb);
  }
  startCloudColorDecode();
}

// ---------------------------------------------------------------------------

function applyLocalCachePerformanceProfile(servicesManager: AppTypes.ServicesManager): boolean {
  if (!profileConfig?.enabled || saved || !isLocalCacheStudyOpen()) {
    return false;
  }

  boundServicesManager = servicesManager;
  const pool = imageLoadPoolManager as unknown as { maxNumRequests: Record<string, number> };
  const studyPrefetcherService = getStudyPrefetcherService();

  saved = {
    maxNumRequests: { ...pool.maxNumRequests },
    studyPrefetcher: studyPrefetcherService?.getConfig?.(),
  };

  const next = { ...pool.maxNumRequests };
  Object.entries(profileConfig.maxNumRequests ?? {}).forEach(([key, value]) => {
    const type = REQUEST_TYPE_KEYS[key as keyof typeof REQUEST_TYPE_KEYS];
    if (type && Number(value) > 0) {
      next[type] = Number(value);
    }
  });
  pool.maxNumRequests = next;

  const fastPipeline = profileConfig.fastDecodePipeline !== false;
  const prefetcherConfig: Record<string, unknown> = { ...(profileConfig.studyPrefetcher ?? {}) };
  if (fastPipeline) {
    Object.assign(prefetcherConfig, DEFAULT_PAGE_PREFETCH, profileConfig.pagePrefetch ?? {}, {
      localStudy: true,
    });
  }
  if (Object.keys(prefetcherConfig).length && studyPrefetcherService?.updateConfig) {
    studyPrefetcherService.updateConfig(prefetcherConfig);
  }

  if (fastPipeline) {
    startFastPipeline();
  }

  return true;
}

function restoreLocalCachePerformanceProfile(servicesManager: AppTypes.ServicesManager): void {
  if (!saved) {
    return;
  }

  stopFastPipeline();

  (imageLoadPoolManager as unknown as { maxNumRequests: Record<string, number> }).maxNumRequests =
    saved.maxNumRequests;

  const studyPrefetcherService = servicesManager.services.studyPrefetcherService as
    | { updateConfig?: (partial: Record<string, unknown>) => void }
    | undefined;
  if (saved.studyPrefetcher && studyPrefetcherService?.updateConfig) {
    studyPrefetcherService.updateConfig(saved.studyPrefetcher);
  }

  saved = null;
  boundServicesManager = null;
}

export {
  configureCloudColorDecode,
  configureLocalCachePerformance,
  isLocalCacheStudyOpen,
  applyLocalCachePerformanceProfile,
  restoreLocalCachePerformanceProfile,
};
