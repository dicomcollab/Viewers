import { eventTarget, imageLoader } from '@cornerstonejs/core';
import {
  canShowClipFrame,
  clearClipBuffers,
  configureUsClipBuffer,
  ensureViewportClipBuffered,
  getViewportClipDebugInfo,
  getViewportClipProgress,
  initUsClipBuffering,
  isViewportClipArriving,
  onCloudFramesArrived,
  releaseViewportClip,
  setMaxDecodingFrames,
} from './usClipBufferStore';

type Load = { clip: string; frame: number; finish: () => Promise<void>; fail: () => Promise<void> };

let mockDecoded = new Set<string>();
let mockArrived: Record<string, number> = {};
let mockPlayheads: Record<string, number> = {};
let mockIsInitialPhase = false;
let loads: Load[] = [];

const mockClipOf = (imageId: string) => imageId.split('/')[0];
const mockFrameOf = (imageId: string) => Number(imageId.split('/')[2]);
const mockFiles = new Map<string, { instanceKey: string }>();

jest.mock('@cornerstonejs/core', () => ({
  cache: { removeImageLoadObject: jest.fn() },
  eventTarget: new EventTarget(),
  imageLoader: { loadAndCacheImage: jest.fn() },
  imageLoadPoolManager: { getRequestPool: () => ({}) },
  Enums: { RequestType: { Interaction: 'interaction', Thumbnail: 'thumbnail' } },
  EVENTS: { IMAGE_CACHE_IMAGE_REMOVED: 'removed', IMAGE_LOADED: 'loaded' },
}));
jest.mock('./cineFrameLoadUtils', () => ({
  isStackFrameReady: (imageId: string) => mockDecoded.has(imageId),
}));
jest.mock('./cineSyncUtils', () => ({}));
jest.mock('./safeViewportFrameUtils', () => ({
  getAliveViewport: (_service: unknown, viewportId: string) => ({
    getCurrentImageIdIndex: () => mockPlayheads[viewportId] ?? 0,
  }),
}));
jest.mock('./memoryPressure', () => ({
  isMemoryTrimmedForHiddenTab: () => false,
  isOutOfMemoryError: () => false,
  onMemoryRestore: jest.fn(),
  relieveMemoryPressure: jest.fn(),
  setProtectedImageIdsProvider: jest.fn(),
  subscribeMemoryState: jest.fn(),
}));
jest.mock('./viewportDemandCoordinator', () => ({
  isInitialFramesPhase: () => mockIsInitialPhase,
  subscribeInitialFramesPhase: jest.fn(),
}));
jest.mock('./cloudFiles/cloudFileStore', () => ({
  getCloudFrameCount: (instanceKey: string) => mockArrived[instanceKey] ?? 0,
}));
jest.mock('./instanceTransferSyntax', () => ({
  getFrameIndex: (imageId: string) => mockFrameOf(imageId) - 1,
  getStreamedClip: (imageId: string) => mockFiles.get(mockClipOf(imageId)) ?? null,
}));

const flush = async () => {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
};

const imageIdsOf = (name: string, total: number) =>
  Array.from({ length: total }, (_, index) => `${name}/frames/${index + 1}`);

/** Opens a clip in a tile. `arrived`: it comes from the cloud as one file, so many frames so far. */
function open(name: string, total: number, arrived?: number): void {
  if (arrived != null) {
    mockFiles.set(name, { instanceKey: name });
    mockArrived[name] = arrived;
  }
  ensureViewportClipBuffered(`tile ${name}`, imageIdsOf(name, total));
}

const requested = () => loads.map(({ clip, frame }) => `${clip}${frame}`);

async function finishAll(count = Infinity): Promise<void> {
  for (let i = 0; i < count && loads.length; i += 1) {
    await loads[0].finish();
  }
}

async function evict(clip: string, frame: number): Promise<void> {
  const imageId = `${clip}/frames/${frame}`;
  mockDecoded.delete(imageId);
  eventTarget.dispatchEvent(new CustomEvent('removed', { detail: { imageId } }));
  await flush();
}

beforeEach(() => {
  jest.useFakeTimers();
  mockDecoded = new Set();
  mockArrived = {};
  mockPlayheads = {};
  mockIsInitialPhase = false;
  mockFiles.clear();
  loads = [];
  (imageLoader.loadAndCacheImage as jest.Mock).mockImplementation(
    (imageId: string) =>
      new Promise((resolve, reject) => {
        const settle = async (action: () => void) => {
          loads.splice(loads.indexOf(load), 1);
          action();
          await flush();
        };
        const load: Load = {
          clip: mockClipOf(imageId),
          frame: mockFrameOf(imageId),
          finish: () =>
            settle(() => {
              mockDecoded.add(imageId);
              resolve({ imageId });
            }),
          fail: () => settle(() => reject(new Error('no connection'))),
        };
        loads.push(load);
      })
  );
  initUsClipBuffering({
    services: {
      cornerstoneViewportService: { subscribe: jest.fn(), EVENTS: {} },
      viewportGridService: { subscribe: jest.fn(), EVENTS: {} },
      cineService: { subscribe: jest.fn(), EVENTS: {}, getState: () => ({ cines: {} }) },
    },
  } as unknown as AppTypes.ServicesManager);
  setMaxDecodingFrames(6);
});

afterEach(async () => {
  clearClipBuffers();
  await finishAll(); // Requests that were still open.
  clearClipBuffers();
  jest.useRealTimers();
});

describe('clips whose file downloads as a whole', () => {
  it('decodes the frame that plays soonest, over all tiles', async () => {
    open('a', 100, 50);
    await flush();
    expect(requested()).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6']);
    mockPlayheads['tile a'] = 1;
    open('b', 100, 50);
    open('c', 100, 50);
    await flush();
    expect(loads).toHaveLength(6);

    await finishAll(6);
    expect(requested()).toEqual(['b1', 'c1', 'b2', 'c2', 'b3', 'c3']);
    await finishAll(6);
    // Tile a plays frame 2 and has 5 frames ahead, the others show frame 1 and have 2.
    expect(requested()).toEqual(['b4', 'c4', 'b5', 'c5', 'a7', 'b6']);
  });

  it('gives no decoder to frames that are still on their way', async () => {
    open('a', 100, 0);
    open('b', 100, 0);
    await flush();
    expect(requested()).toEqual(['a1', 'a2', 'a3', 'b1', 'b2', 'b3']);

    mockArrived.b = 40;
    onCloudFramesArrived('b');
    await flush();
    expect(requested()).toEqual(['a1', 'a2', 'a3', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6']);
  });

  it('waits for the next frames only when everything that arrived is decoded', async () => {
    open('a', 100, 8);
    await flush();
    await finishAll(2);
    expect(requested()).toEqual(['a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10', 'a11']);
  });

  it('counts a frame as downloaded when it has arrived', async () => {
    open('a', 100, 30);
    await flush();
    expect(getViewportClipProgress('tile a')).toMatchObject({ status: 'loading', loaded: 30 });
    expect(canShowClipFrame('a/frames/30')).toBe(true);
    expect(canShowClipFrame('a/frames/31')).toBe(false);

    mockArrived.a = 100;
    onCloudFramesArrived('a');
    expect(getViewportClipProgress('tile a')).toMatchObject({ status: 'ready', loaded: 100 });
    expect(getViewportClipDebugInfo('tile a').decoded).toBe(0);
  });

  it('is arriving until it is complete or has failed', async () => {
    open('a', 100, 10);
    open('b', 100); // Downloads frame by frame.
    expect(isViewportClipArriving('tile a')).toBe(true);
    expect(isViewportClipArriving('tile b')).toBe(false);

    mockArrived.a = 100;
    onCloudFramesArrived('a');
    expect(isViewportClipArriving('tile a')).toBe(false);
  });

  it('decodes one frame per clip until every tile shows a picture', async () => {
    mockIsInitialPhase = true;
    open('a', 100, 50);
    open('b', 100, 50);
    await flush();
    expect(requested()).toEqual(['a1', 'b1']);
  });

  it('decodes only what plays next once the decoded cache is full', async () => {
    open('a', 100, 100);
    await flush();
    await finishAll(40);
    await evict('a', 1);
    mockPlayheads['tile a'] = 10;
    await finishAll();
    expect(getViewportClipDebugInfo('tile a').decoded).toBe(45);

    mockPlayheads['tile a'] = 90;
    onCloudFramesArrived('a');
    await flush();
    await finishAll();
    // Frames 91 to 100 and frame 1, which is the only one missing of the next six.
    expect(getViewportClipDebugInfo('tile a').decoded).toBe(56);
    expect(mockDecoded.has('a/frames/1')).toBe(true);
    expect(mockDecoded.has('a/frames/50')).toBe(false);

    // Another page may fit again.
    releaseViewportClip('tile a');
    open('b', 100, 100);
    await flush();
    await finishAll();
    expect(getViewportClipDebugInfo('tile b').decoded).toBe(100);
  });

  it('tries a file that failed again later, and at once when a tile shows it again', async () => {
    open('a', 100, 10);
    await flush();
    await finishAll(10);
    const failAll = async () => {
      while (loads.length) {
        await loads[0].fail();
      }
    };
    for (const delay of [500, 1500, 0]) {
      expect(requested()).toEqual(['a11', 'a12', 'a13']);
      await failAll();
      expect(loads).toHaveLength(0);
      jest.advanceTimersByTime(delay);
      await flush();
    }
    expect(getViewportClipProgress('tile a')).toMatchObject({ status: 'error', loaded: 10 });
    expect(isViewportClipArriving('tile a')).toBe(false);

    jest.advanceTimersByTime(3000);
    await flush();
    expect(getViewportClipProgress('tile a').status).toBe('loading');
    expect(requested()).toEqual(['a11', 'a12', 'a13']);
  });
});

describe('clips that download frame by frame', () => {
  beforeEach(() => {
    configureUsClipBuffer({ maxInFlightPerClip: 3, maxInFlightTotal: 6 });
  });

  it('still downloads them in order with the limits for connections', async () => {
    open('a', 100);
    await flush();
    expect(requested()).toEqual(['a1', 'a2', 'a3']);
    open('b', 100);
    await flush();
    expect(requested()).toEqual(['a1', 'a2', 'a3', 'b1', 'b2', 'b3']);
    mockPlayheads['tile a'] = 50;
    await finishAll(1);
    expect(requested()).toEqual(['a2', 'a3', 'b1', 'b2', 'b3', 'a4']);
    expect(getViewportClipProgress('tile a')).toMatchObject({ status: 'loading', loaded: 1 });
  });

  it('keeps their connections apart from clips that download as a file', async () => {
    open('a', 100, 50);
    open('b', 100);
    await flush();
    expect(requested()).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'b1', 'b2', 'b3']);
  });
});
