import { eventTarget, Enums } from '@cornerstonejs/core';

/**
 * While a volume on screen (MPR / 3D) is loading, the background study prefetcher sends no new
 * requests, so the connections go to the slices the user is waiting for.
 */
const PAUSE_REASON = 'volumeLoad';
/** A volume that never completes must not hold background loading back for good. */
const MAX_HOLD_MS = 60_000;

type Prefetcher = { setPaused?: (paused: boolean, reason?: string) => void };

let prefetcher: Prefetcher | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let listening = false;
const pending = new Set<string>();

function release(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  pending.clear();
  prefetcher?.setPaused?.(false, PAUSE_REASON);
}

function onVolumeDone(evt: Event): void {
  const volumeId = (evt as CustomEvent).detail?.volumeId;
  if (volumeId && pending.delete(volumeId) && !pending.size) {
    release();
  }
}

export function initVolumeLoadPriority(servicesManager: AppTypes.ServicesManager): void {
  prefetcher = (servicesManager.services.studyPrefetcherService as Prefetcher) ?? null;
  if (!listening) {
    listening = true;
    eventTarget.addEventListener(Enums.Events.IMAGE_VOLUME_LOADING_COMPLETED, onVolumeDone);
  }
}

export function holdPrefetchForVolumes(volumeIds: string[]): void {
  if (!prefetcher || !volumeIds.length) {
    return;
  }
  const isNewVolume = volumeIds.some(volumeId => !pending.has(volumeId));
  volumeIds.forEach(volumeId => pending.add(volumeId));
  // Viewports of one layout share the volume; only a new volume restarts the time limit.
  if (!isNewVolume) {
    return;
  }
  if (timer) {
    clearTimeout(timer);
  }
  timer = setTimeout(release, MAX_HOLD_MS);
  prefetcher.setPaused?.(true, PAUSE_REASON);
}
