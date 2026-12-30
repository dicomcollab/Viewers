import React, { useEffect, useState } from 'react';
import { cache } from '@cornerstonejs/core';

const POLL_MS = 200;

type Progress = { loaded: number; total: number };

/** Slices in the GPU volume so far, over every volume the viewport shows. */
function getProgress(volumeIds: string[]): Progress | null {
  let loaded = 0;
  let total = 0;
  for (const volumeId of volumeIds) {
    const volume = cache.getVolume(volumeId) as unknown as {
      imageIds?: string[];
      framesProcessed?: number;
      loadStatus?: { loaded?: boolean };
    };
    const slices = volume?.imageIds?.length;
    // Volumes without a load state (segmentations) are complete as soon as they exist.
    if (!slices || !volume.loadStatus) {
      continue;
    }
    total += slices;
    loaded += volume.loadStatus.loaded ? slices : Math.min(volume.framesProcessed || 0, slices);
  }
  return total ? { loaded, total } : null;
}

/**
 * Tells the user that an MPR / 3D viewport is loading and that the picture is not complete yet:
 * slices that have not arrived are drawn black.
 */
function VolumeLoadingOverlay({ viewportData }) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const volumeKey = (viewportData?.data ?? [])
    .map(entry => entry?.volumeId)
    .filter(Boolean)
    .join('|');

  useEffect(() => {
    setProgress(null);
    if (!volumeKey) {
      return;
    }
    const volumeIds = volumeKey.split('|');
    let timer: ReturnType<typeof setInterval> | null = null;

    const update = () => {
      const next = getProgress(volumeIds);
      const done = !next || next.loaded >= next.total;
      setProgress(done ? null : next);
      if (done && next && timer) {
        clearInterval(timer);
        timer = null;
      }
    };

    timer = setInterval(update, POLL_MS);
    update();
    return () => clearInterval(timer);
  }, [volumeKey]);

  if (!progress) {
    return null;
  }

  const percent = Math.floor((progress.loaded / progress.total) * 100);

  return (
    // pointer-events-none so scrolling and tools keep working while it loads.
    <div
      className={`pointer-events-none absolute inset-0 flex justify-center ${
        progress.loaded ? 'items-start pt-8' : 'items-center'
      }`}
      data-cy="volume-loading"
    >
      <div
        className="flex h-fit flex-col items-center gap-1 rounded-md bg-black/70 px-3 py-2"
        role="status"
      >
        {!progress.loaded && (
          <div className="border-primary-light h-8 w-8 animate-spin rounded-full border-2 border-t-transparent" />
        )}
        <p className="text-primary-light text-xs">
          Loading volume {percent}% ({progress.loaded}/{progress.total})
        </p>
        {progress.loaded > 0 && <p className="text-xs text-white/70">Image not complete yet</p>}
        <div className="h-1 w-40 overflow-hidden rounded bg-white/20">
          <div
            className="bg-primary-light h-full"
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>
    </div>
  );
}

export default VolumeLoadingOverlay;
