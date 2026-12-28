type ClipFrames = {
  imageIds: { length: number };
  ready: boolean[];
  inFlight: Set<number>;
  failed: Set<number>;
  retryAt: Map<number, number>;
};

/** Not decoded, not requested, not given up; a frame that waits for its next try is reported. */
function canRequestFrame(
  clip: ClipFrames,
  index: number,
  now: number,
  onRetryPending: (at: number) => void
): boolean {
  if (clip.ready[index] || clip.inFlight.has(index) || clip.failed.has(index)) {
    return false;
  }
  const retryAt = clip.retryAt.get(index);
  if (retryAt != null && retryAt > now) {
    onRetryPending(retryAt);
    return false;
  }
  return true;
}

/**
 * Pick the next ultrasound clip frame to download.
 *
 * Never-downloaded frames come first. Otherwise a full image cache keeps
 * re-fetching evicted frames near the playhead and the remaining frames of the
 * clip never start (progress stuck e.g. at 157/167 while cine still plays).
 * Evicted frames about to play are filled in only after every frame has been
 * downloaded at least once (or when nothing new is left to request).
 */
function selectNextClipFrame(
  clip: ClipFrames & {
    downloaded: boolean[];
    loaded: number;
    downloadedCount: number;
  },
  viewerIndexes: number[],
  now: number,
  onRetryPending: (at: number) => void,
  lookahead: number
): number {
  const total = clip.imageIds.length;
  const canRequest = (index: number) => canRequestFrame(clip, index, now, onRetryPending);

  for (let index = 0; index < total; index += 1) {
    if (!clip.downloaded[index] && canRequest(index)) {
      return index;
    }
  }

  if (clip.loaded < clip.downloadedCount) {
    for (const at of viewerIndexes) {
      const window = Math.min(total, Math.max(0, lookahead));
      for (let step = 0; step < window; step += 1) {
        const index = (((at + step) % total) + total) % total;
        if (clip.downloaded[index] && canRequest(index)) {
          return index;
        }
      }
    }
  }

  return -1;
}

/** Clip whose file downloads as a whole: its first `arrivedCount` frames are here, still compressed. */
type StreamedClipFrames = ClipFrames & { arrivedCount: number };

/**
 * The arrived frame that plays soonest and is not decoded yet, at most `lookahead` frames ahead of
 * a playhead. Null when there is nothing to decode.
 */
function selectFrameToDecode(
  clip: StreamedClipFrames,
  viewerIndexes: number[],
  now: number,
  onRetryPending: (at: number) => void,
  lookahead: number
): { index: number; framesAhead: number } | null {
  const total = clip.imageIds.length;
  let soonest: { index: number; framesAhead: number } | null = null;

  for (const at of viewerIndexes) {
    const window = Math.min(total, lookahead, soonest?.framesAhead ?? total);
    for (let framesAhead = 0; framesAhead < window; framesAhead += 1) {
      const index = (at + framesAhead) % total;
      if (index < clip.arrivedCount && canRequestFrame(clip, index, now, onRetryPending)) {
        soonest = { index, framesAhead };
        break;
      }
    }
  }

  return soonest;
}

/**
 * The next frames to arrive, up to `count` with those requested already: requested ahead, they
 * are decoded the moment they are here. When one cannot be requested (the download failed), the
 * ones after it would fail the same way.
 */
function selectFramesToAwait(
  clip: StreamedClipFrames,
  viewerIndexes: number[],
  now: number,
  onRetryPending: (at: number) => void,
  lookahead: number,
  count: number
): number[] {
  const total = clip.imageIds.length;
  const isPlayingSoon = (index: number) =>
    viewerIndexes.some(at => (index - at + total) % total < lookahead);
  const selected: number[] = [];
  let awaited = 0;

  for (let index = clip.arrivedCount; index < total && awaited < count; index += 1) {
    if (clip.ready[index] || !isPlayingSoon(index)) {
      continue;
    }
    if (!clip.inFlight.has(index)) {
      if (!canRequestFrame(clip, index, now, onRetryPending)) {
        break;
      }
      selected.push(index);
    }
    awaited += 1;
  }

  return selected;
}

export { selectFramesToAwait, selectFrameToDecode, selectNextClipFrame };
