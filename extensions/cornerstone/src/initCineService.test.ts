import initCineService from './initCineService';
import { getCinePlayhead, setCinePlayhead } from './utils/cinePlayheadStore';
import { getCineWaitingForFrame } from './utils/cineFrameWaitStore';
import { endCineAutoplaySuppress, suppressCineAutoplay } from './utils/cineAutoplaySuppress';
import { ensureLayoutCinePlayback } from './utils/usCinePlaybackUtils';
import { startSyncStartDriver, stopSyncPlaybackDriver } from './utils/usCineSyncPlaybackDriver';

type Tile = {
  id: string;
  element: HTMLElement;
  total: number;
  /** Frames that are here, from the first one on. */
  here: number;
  /** The clip comes from the cloud as one file. */
  isStreamed: boolean;
  hasFailed: boolean;
  /** Frame in the picture. */
  index: number;
};

const mockTiles = new Map<string, Tile>();

const mockIsHere = (imageId: string) => {
  const [id, frame] = imageId.split('/');
  return Number(frame) < mockTiles.get(id).here;
};

jest.mock('@cornerstonejs/core', () => ({
  Enums: { ViewportStatus: { RENDERED: 'rendered' }, Events: { STACK_NEW_IMAGE: 'newImage' } },
  EVENTS: { IMAGE_LOADED: 'loaded', STACK_VIEWPORT_SCROLL: 'scroll' },
  eventTarget: new EventTarget(),
  getEnabledElement: () => null,
}));
jest.mock('@cornerstonejs/tools', () => ({
  utilities: { cine: { playClip: jest.fn(), stopClip: jest.fn() } },
}));
jest.mock('./utils/usClipBufferStore', () => ({
  canShowClipFrame: (imageId: string) => mockIsHere(imageId),
  ensureViewportClipBuffered: jest.fn(),
  isClipFrameFailed: () => false,
  isUsClipViewport: () => true,
  isViewportClipArriving: (id: string) => {
    const tile = mockTiles.get(id);
    return tile.isStreamed && !tile.hasFailed && tile.here < tile.total;
  },
}));
jest.mock('./utils/cineFrameLoadUtils', () => ({
  isStackFrameReady: (imageId: string) => mockIsHere(imageId),
}));
jest.mock('./utils/safeViewportFrameUtils', () => ({
  getAliveViewport: (_service: unknown, id: string) => mockViewportOf(id),
  getViewportFrameCount: viewport => viewport.getImageIds().length,
  getViewportFrameIndex: viewport => viewport.getCurrentImageIdIndex(),
  getViewportStackKey: viewport => viewport.getImageIds()[0],
  hasViewportPaintedFirstImage: () => true,
  isViewportAlive: viewport => Boolean(viewport),
  setViewportFrameIndex: (viewport, index: number) => {
    mockTiles.get(viewport.id).index = index;
  },
  setViewportFrameIndexAsync: async (viewport, index: number) => {
    mockTiles.get(viewport.id).index = index;
    return true;
  },
}));
jest.mock('./utils/usGridViewportUtils', () => ({
  getUsCineCapableLayoutViewportIds: () => Array.from(mockTiles.keys()),
}));
jest.mock('./utils/cineSyncUtils', () => ({}));
jest.mock('./utils/usCinePlaybackUtils', () => ({
  ensureLayoutCinePlayback: jest.fn(() => true),
}));
jest.mock('./utils/usBatchNavigationUtils', () => ({}));
jest.mock('./utils/viewerPerfMetrics', () => ({
  countPerf: jest.fn(),
  recordPerfTiming: jest.fn(),
}));

function mockViewportOf(id: string) {
  const tile = mockTiles.get(id);
  return (
    tile && {
      id,
      element: tile.element,
      viewportStatus: 'rendered',
      csImage: {},
      getImageIds: () => Array.from({ length: tile.total }, (_, index) => `${id}/${index}`),
      setImageIdIndex: jest.fn(),
      getCurrentImageIdIndex: () => tile.index,
    }
  );
}

const FPS = 30;
let playClip: (element: HTMLElement, options: object) => void;
let onGridChanged: () => void;
const servicesManager = {
  services: {
    cineService: {
      getState: () => ({ cines: {} }),
      setServiceImplementation: implementation => {
        playClip = implementation.playClip;
      },
    },
    cornerstoneViewportService: {},
    viewportGridService: {
      subscribe: (_event: string, callback: () => void) => {
        onGridChanged = callback;
      },
      EVENTS: {},
    },
  },
} as unknown as AppTypes.ServicesManager;

function addTile(id: string, tile: Partial<Tile>): Tile {
  const added: Tile = {
    id,
    element: document.createElement('div'),
    total: 100,
    here: 100,
    isStreamed: true,
    hasFailed: false,
    index: 0,
    ...tile,
  };
  mockTiles.set(id, added);
  return added;
}

function play(tile: Tile): void {
  playClip(tile.element, { viewportId: tile.id, framesPerSecond: FPS });
}

async function runFor(ms: number): Promise<void> {
  for (let passed = 0; passed < ms; passed += 8) {
    jest.advanceTimersByTime(8);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  }
}

const frames = (count: number) => (count * 1000) / FPS;

beforeEach(() => {
  jest.useFakeTimers();
  initCineService(servicesManager);
});

afterEach(() => {
  stopSyncPlaybackDriver();
  mockTiles.forEach(({ id }) => setCinePlayhead(id, null));
  mockTiles.clear();
  jest.advanceTimersByTime(8); // The clips notice that their tiles are gone.
  jest.useRealTimers();
});

describe('a clip whose file is still arriving', () => {
  it('waits with its last picture until enough frames are here', async () => {
    const tile = addTile('a', { here: 22 });
    play(tile);
    await runFor(1000);
    expect(getCinePlayhead('a')).toEqual({ index: 0, total: 100, ready: true });

    tile.here = 23; // Three quarters of a second.
    await runFor(2000);
    expect(getCinePlayhead('a')).toEqual({ index: 22, total: 100, ready: true });
    expect(tile.index).toBe(22);

    tile.here = 34;
    await runFor(1000);
    expect(tile.index).toBe(22);

    tile.here = 35; // Half of the start.
    await runFor(1000);
    expect(tile.index).toBe(34);

    tile.here = 100;
    await runFor(frames(80));
    expect(tile.index).toBeLessThan(34); // It loops.
    expect(getCinePlayhead('a').ready).toBe(true);
  });

  it('tells the doctor only about a longer wait', async () => {
    play(addTile('a', { here: 5 }));
    await runFor(2900);
    expect(getCineWaitingForFrame('a')).toBeNull();
    await runFor(200);
    expect(getCineWaitingForFrame('a')).toMatchObject({ imageIndex: 5 });

    mockTiles.get('a').here = 60;
    await runFor(16);
    expect(getCineWaitingForFrame('a')).toBeNull();
  });

  it('plays on over the missing part once its download has failed', async () => {
    const tile = addTile('a', { here: 30 });
    play(tile);
    await runFor(3000);
    expect(tile.index).toBe(29);

    tile.hasFailed = true;
    await runFor(frames(20));
    expect(getCinePlayhead('a').ready).toBe(false);
    expect(getCinePlayhead('a').index).toBeGreaterThan(40);
    await runFor(frames(70));
    expect(getCinePlayhead('a').ready).toBe(true);
  });

  it('does not stand still in a part that is missing', async () => {
    const tile = addTile('a', { here: 50 });
    play(tile);
    await runFor(500);

    tile.index = 80;
    tile.element.dispatchEvent(new CustomEvent('scroll', { detail: { newImageIdIndex: 80 } }));
    await runFor(frames(10));
    expect(getCinePlayhead('a').ready).toBe(false);
    expect(getCinePlayhead('a').index).toBeGreaterThan(85);

    await runFor(frames(90));
    expect(getCinePlayhead('a')).toEqual({ index: 49, total: 100, ready: true });
  });
});

it('other clips keep their speed and show missing frames empty', async () => {
  const tile = addTile('a', { here: 5, isStreamed: false });
  play(tile);
  await runFor(frames(20));
  expect(getCinePlayhead('a').ready).toBe(false);
  expect(getCinePlayhead('a').index).toBeGreaterThan(17);
  expect(tile.index).toBe(4);
});

describe('sync start', () => {
  it('starts together when the last one has its first frames', async () => {
    const complete = addTile('a', {});
    const arriving = addTile('b', { here: 5 });
    const clock = performance.now.bind(performance);
    let lateBy = 0;
    jest.spyOn(performance, 'now').mockImplementation(() => clock() + lateBy);
    startSyncStartDriver(servicesManager, { a: FPS, b: FPS });
    lateBy = 200; // The page is busy when the first tick is due.
    for (const ms of [8, 1000]) {
      await runFor(ms);
      expect([complete.index, arriving.index]).toEqual([0, 0]);
    }

    arriving.here = 60;
    await runFor(frames(20));
    expect(complete.index).toBeGreaterThan(17);
    expect(arriving.index).toBe(complete.index);
  });

  it('starts a complete layout at once', async () => {
    const tiles = [addTile('a', {}), addTile('b', { isStreamed: false, here: 5 })];
    startSyncStartDriver(servicesManager, { a: FPS, b: FPS });
    await runFor(frames(20));
    expect(tiles[0].index).toBeGreaterThan(17);
    expect(getCinePlayhead('b')).toMatchObject({ index: tiles[0].index, ready: false });
  });
});

it('autoplay after a page change waits for the paging pause, also when it ends early', () => {
  suppressCineAutoplay(2200);
  onGridChanged();
  jest.advanceTimersByTime(1000);
  expect(ensureLayoutCinePlayback).not.toHaveBeenCalled();

  endCineAutoplaySuppress();
  jest.advanceTimersByTime(100);
  expect(ensureLayoutCinePlayback).toHaveBeenCalledTimes(1);
});
