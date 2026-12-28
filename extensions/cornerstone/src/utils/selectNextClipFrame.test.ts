import {
  selectFramesToAwait,
  selectFrameToDecode,
  selectNextClipFrame,
} from './selectNextClipFrame';

const NOW = 1000;

function clip(total: number, state: { arrived?: number; ready?: number[] } = {}) {
  const ready = Array.from({ length: total }, (_, index) => (state.ready ?? []).includes(index));
  return {
    imageIds: { length: total },
    ready,
    downloaded: [...ready],
    loaded: ready.filter(Boolean).length,
    downloadedCount: ready.filter(Boolean).length,
    inFlight: new Set<number>(),
    failed: new Set<number>(),
    retryAt: new Map<number, number>(),
    arrivedCount: state.arrived ?? 0,
  };
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, step) => from + step);

describe('selectNextClipFrame', () => {
  const next = (state: ReturnType<typeof clip>, at = 0, onRetryPending = jest.fn()) =>
    selectNextClipFrame(state, [at], NOW, onRetryPending, 4);

  it('takes frames that were never downloaded in order, wherever the clip plays', () => {
    const state = clip(10, { ready: [0, 1] });
    state.inFlight.add(2);
    state.failed.add(3);
    expect(next(state, 7)).toBe(4);
  });

  it('then brings back evicted frames close to the playhead only', () => {
    const state = clip(10, { ready: range(0, 10) });
    state.loaded = 8;
    state.ready[2] = false;
    state.ready[8] = false;
    expect(next(state, 7)).toBe(8);
    expect(next(state, 3)).toBe(-1);
    expect(next(state, 9)).toBe(2);
  });

  it('reports when a frame may be tried again', () => {
    const state = clip(2);
    state.retryAt.set(0, NOW + 500);
    state.retryAt.set(1, NOW + 300);
    const onRetryPending = jest.fn();
    expect(next(state, 0, onRetryPending)).toBe(-1);
    expect(onRetryPending.mock.calls).toEqual([[NOW + 500], [NOW + 300]]);
  });
});

describe('selectFrameToDecode', () => {
  const next = (
    state: ReturnType<typeof clip>,
    viewers: number[],
    lookahead = Infinity,
    onRetryPending = jest.fn()
  ) => selectFrameToDecode(state, viewers, NOW, onRetryPending, lookahead);

  it('takes the arrived frame that plays soonest', () => {
    const state = clip(100, { arrived: 60, ready: range(0, 23) });
    expect(next(state, [20])).toEqual({ index: 23, framesAhead: 3 });
    state.inFlight.add(23);
    expect(next(state, [20])).toEqual({ index: 24, framesAhead: 4 });
  });

  it('goes on with the start of the clip when the playhead is past what has arrived', () => {
    expect(next(clip(100, { arrived: 30 }), [40])).toEqual({ index: 0, framesAhead: 60 });
  });

  it('serves the tile that needs its frame first when two tiles show the clip', () => {
    const state = clip(100, { arrived: 100, ready: [...range(0, 10), ...range(50, 53)] });
    expect(next(state, [0, 50])).toEqual({ index: 53, framesAhead: 3 });
  });

  it('looks only a few frames ahead when told so', () => {
    const state = clip(100, { arrived: 100, ready: range(0, 16) });
    expect(next(state, [0], 16)).toBeNull();
    expect(next(state, [1], 16)).toEqual({ index: 16, framesAhead: 15 });
  });

  it('has nothing to do when all arrived frames are decoded, given up or wait for a retry', () => {
    const state = clip(10, { arrived: 4, ready: [0, 1] });
    state.failed.add(2);
    state.retryAt.set(3, NOW + 200);
    const onRetryPending = jest.fn();
    expect(next(state, [0], Infinity, onRetryPending)).toBeNull();
    expect(onRetryPending).toHaveBeenCalledWith(NOW + 200);
  });
});

describe('selectFramesToAwait', () => {
  const next = (state: ReturnType<typeof clip>, viewers = [0], lookahead = Infinity) =>
    selectFramesToAwait(state, viewers, NOW, jest.fn(), lookahead, 3);

  it('asks for the frames that arrive next, counting those it asked for before', () => {
    const state = clip(50, { arrived: 20 });
    expect(next(state)).toEqual([20, 21, 22]);
    state.inFlight.add(20).add(21);
    expect(next(state)).toEqual([22]);
    expect(next(clip(50, { arrived: 48 }))).toEqual([48, 49]);
    expect(next(clip(50, { arrived: 50 }))).toEqual([]);
  });

  it('leaves out frames that are still decoded when the file has to come again', () => {
    expect(next(clip(50, { arrived: 0, ready: range(0, 40) }))).toEqual([40, 41, 42]);
  });

  it('asks for nothing behind a frame that failed', () => {
    const state = clip(50, { arrived: 20 });
    state.failed.add(20);
    expect(next(state)).toEqual([]);
  });

  it('with a full cache only asks for frames that play soon', () => {
    const state = clip(50, { arrived: 20 });
    expect(next(state, [10], 16)).toEqual([20, 21, 22]);
    expect(next(state, [30], 2)).toEqual([30, 31]);
    expect(next(state, [0], 16)).toEqual([]);
  });
});
