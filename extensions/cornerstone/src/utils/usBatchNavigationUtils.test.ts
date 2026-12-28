import { advanceUsBatch } from './usBatchNavigationUtils';
import { playAllUsViewports } from './usCinePlaybackUtils';
import { shouldSuppressCineAutoplay } from './cineAutoplaySuppress';

let mockCloudClips = true;
let mockRestoringTile = '';

jest.mock('@cornerstonejs/core', () => ({
  cache: {},
  EVENTS: { IMAGE_RENDERED: 'rendered' },
  eventTarget: new EventTarget(),
}));
jest.mock('@ohif/core', () => ({ utils: { compareDisplaySetsByReviewOrder: () => 0 } }));
jest.mock('@ohif/extension-default', () => ({
  getDisplaySetsInStudyPanelOrder: () => [],
  getStudyPanelNavigationOrder: () => [],
  isUsFrameDistributionEnabled: () => false,
}));
jest.mock('./safeViewportFrameUtils', () => ({
  getAliveViewport: (service: any, viewportId: string) =>
    service.getCornerstoneViewport(viewportId),
  getViewportStackKey: (viewport: any) => viewport.firstImageId,
  hasViewportPaintedFirstImage: (viewport: any) => viewport.isPainted,
  recoverLayoutStackViewports: jest.fn(),
}));
jest.mock('./cineClipStateUtils', () => ({ bumpCineGeneration: jest.fn() }));
jest.mock('./usFrameDistributionUtils', () => ({}));
jest.mock('./viewportDemandCoordinator', () => ({ beginViewportNavigation: jest.fn() }));
jest.mock('./usCinePlaybackUtils', () => ({ playAllUsViewports: jest.fn() }));
jest.mock('./instanceTransferSyntax', () => ({ getStreamedClip: () => mockCloudClips || null }));
jest.mock('./usInstanceFrameState', () => ({
  hasPendingUsInstanceFrameRestore: (viewportId: string) => viewportId === mockRestoringTile,
  snapshotUsLayoutInstanceFrames: jest.fn(),
}));

// Two tiles, six ultrasound clips: three pages. The last tile of page 2 shows a still picture.
const studyDisplaySets = [30, 30, 30, 1, 30, 30].map((numImageFrames, index) => ({
  displaySetInstanceUID: `clip${index}`,
  StudyInstanceUID: 'study',
  Modality: 'US',
  numImageFrames,
}));

let tiles: Record<string, { clip: string; firstImageId: string; isPainted: boolean }>;
let gridTiles: Record<string, string>;
let isPlaying: boolean;

/** The tile gets the clip; its first picture comes with `paint`. */
function bind(viewportId: string, clip: string) {
  tiles[viewportId] = { clip, firstImageId: `${clip}/1`, isPainted: false };
}
function paint(viewportId: string) {
  tiles[viewportId].isPainted = true;
}
function show(viewportId: string, clip: string) {
  bind(viewportId, clip);
  paint(viewportId);
}

const servicesManager = {
  services: {
    displaySetService: {
      activeDisplaySets: studyDisplaySets,
      getDisplaySetByUID: (uid: string) =>
        studyDisplaySets.find(displaySet => displaySet.displaySetInstanceUID === uid),
    },
    viewportGridService: {
      getState: () => ({
        activeViewportId: 'left',
        layout: { numRows: 1, numCols: 2 },
        viewports: new Map(
          ['left', 'right'].map((id, x) => [
            id,
            { x, y: 0, displaySetInstanceUIDs: [gridTiles[id]] },
          ])
        ),
      }),
      setDisplaySetsForViewports: (updates: any[]) => {
        updates.forEach(({ viewportId, displaySetInstanceUIDs }) => {
          gridTiles[viewportId] = displaySetInstanceUIDs[0];
        });
      },
    },
    cineService: {
      getState: () => ({ cines: { left: { isPlaying }, right: { isPlaying } } }),
      setCine: (cine: { isPlaying: boolean }) => {
        isPlaying = cine.isPlaying;
      },
      stopClip: jest.fn(),
    },
    cornerstoneViewportService: {
      getCornerstoneViewport: (viewportId: string) => tiles[viewportId],
      getViewportInfo: (viewportId: string) => ({
        getViewportData: () => {
          const { clip } = tiles[viewportId];
          return { data: [{ displaySetInstanceUID: clip, imageIds: [`${clip}/1`] }] };
        },
      }),
    },
  },
} as unknown as AppTypes.ServicesManager;

const wait = (ms: number) => jest.advanceTimersByTime(ms);
const play = playAllUsViewports as jest.Mock;

beforeEach(() => {
  jest.useFakeTimers({ now: 1_000_000 });
  play.mockClear();
  mockCloudClips = true;
  mockRestoringTile = '';
  tiles = {};
  gridTiles = { left: 'clip0', right: 'clip1' };
  isPlaying = true;
  show('left', 'clip0');
  show('right', 'clip1');
});

afterEach(() => {
  wait(5000);
  jest.useRealTimers();
});

test('cloud clips play as soon as all of the new page show a picture', () => {
  gridTiles = { left: 'clip2', right: 'clip3' };
  advanceUsBatch(servicesManager);
  // The old page is still on the tiles.
  wait(300);
  expect(play).not.toHaveBeenCalled();

  show('left', 'clip4');
  bind('right', 'clip5');
  wait(300);
  expect(play).not.toHaveBeenCalled();

  paint('right');
  wait(200);
  expect(play).toHaveBeenCalledTimes(1);
  expect(shouldSuppressCineAutoplay()).toBe(false);
  wait(5000);
  expect(play).toHaveBeenCalledTimes(1);
});

test('a still picture that is not there yet does not hold the clip', () => {
  advanceUsBatch(servicesManager);
  show('left', 'clip2');
  bind('right', 'clip3');
  wait(200);
  expect(play).toHaveBeenCalledTimes(1);
});

test('a tile that goes back to its last frame first: not before it is there', () => {
  advanceUsBatch(servicesManager);
  show('left', 'clip2');
  mockRestoringTile = 'left';
  wait(1000);
  expect(play).not.toHaveBeenCalled();
  mockRestoringTile = '';
  wait(200);
  expect(play).toHaveBeenCalledTimes(1);
});

test('two quick clicks: the page that was asked for last counts', () => {
  advanceUsBatch(servicesManager);
  gridTiles = { left: 'clip2', right: 'clip3' };
  wait(50);
  advanceUsBatch(servicesManager);
  show('left', 'clip2');
  wait(300);
  expect(play).not.toHaveBeenCalled();

  show('left', 'clip4');
  show('right', 'clip5');
  // They start once: autoplay may not come first.
  for (let ms = 0; ms < 200; ms += 10) {
    wait(10);
    expect(shouldSuppressCineAutoplay()).toBe(!play.mock.calls.length);
  }
  expect(play).toHaveBeenCalledTimes(1);
});

test('nothing played before: only the pause ends early, autoplay decides', () => {
  isPlaying = false;
  advanceUsBatch(servicesManager);
  bind('left', 'clip2');
  wait(300);
  expect(shouldSuppressCineAutoplay()).toBe(true);

  paint('left');
  wait(100);
  expect(shouldSuppressCineAutoplay()).toBe(false);
  wait(5000);
  expect(play).not.toHaveBeenCalled();
});

test('nothing played before, other clips: the pause stays 2.2 seconds', () => {
  isPlaying = false;
  mockCloudClips = false;
  advanceUsBatch(servicesManager);
  show('left', 'clip2');
  wait(2150);
  expect(shouldSuppressCineAutoplay()).toBe(true);
  wait(100);
  expect(shouldSuppressCineAutoplay()).toBe(false);
});

test('all other clips wait 2.2 seconds, as before', () => {
  mockCloudClips = false;
  advanceUsBatch(servicesManager);
  show('left', 'clip2');
  show('right', 'clip3');
  wait(2150);
  expect(play).not.toHaveBeenCalled();
  wait(400);
  expect(play).toHaveBeenCalledTimes(1);
});
