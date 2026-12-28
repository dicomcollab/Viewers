import { createElement } from 'react';
import { act, render } from '@testing-library/react';
import ViewportImageSliceLoadingIndicator from './ViewportImageSliceLoadingIndicator';

let mockIsArriving = true;
const mockArrivedFrames = new Set(['frame:1']);

jest.mock('@cornerstonejs/core', () => ({
  Enums: {
    Events: {
      STACK_VIEWPORT_SCROLL: 'scroll',
      PRE_STACK_NEW_IMAGE: 'frame-change-start',
      STACK_NEW_IMAGE: 'frame-shown',
      IMAGE_LOAD_ERROR: 'load-error',
    },
  },
}));
jest.mock('@ohif/core', () => ({ isMissingInstanceLoadError: () => false }));
jest.mock('../../utils/usClipBufferStore', () => ({
  canShowClipFrame: (imageId: string) => mockArrivedFrames.has(imageId),
  isViewportClipArriving: () => mockIsArriving,
}));

const element = document.createElement('div');
let tile: ReturnType<typeof render>;

const send = (type: string, imageId: string, ms = 100) =>
  act(() => {
    element.dispatchEvent(new CustomEvent(type, { detail: { imageId } }));
    jest.advanceTimersByTime(ms);
  });
const getNote = () => tile.container.querySelector('p')?.textContent ?? '';

beforeEach(() => {
  jest.useFakeTimers();
  mockIsArriving = true;
  tile = render(
    createElement(ViewportImageSliceLoadingIndicator, {
      viewportData: {},
      element,
      viewportId: 'tile',
    })
  );
});

afterEach(() => {
  tile.unmount();
  jest.useRealTimers();
});

test('a jump to a frame that is still arriving: the tile says so until the frame is shown', () => {
  send('frame-change-start', 'frame:179', 40);
  expect(getNote()).toBe('');
  send('unrelated', '', 20);
  expect(getNote()).toBe('Loading…');

  send('frame-shown', 'frame:179');
  expect(getNote()).toBe('');
});

test('frames that are here, and all other clips: no note', () => {
  send('frame-change-start', 'frame:1');
  expect(getNote()).toBe('');

  mockIsArriving = false;
  send('frame-change-start', 'frame:179');
  expect(getNote()).toBe('');
});
