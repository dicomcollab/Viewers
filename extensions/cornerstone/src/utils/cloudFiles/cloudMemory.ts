import { subscribeMemoryState } from '../memoryPressure';

/**
 * One memory budget for everything cloud studies keep the way it was downloaded, still compressed:
 * whole files (cloudFileStore.ts) and single images (imageBundleStore.ts). It fits the computer,
 * and it is small while another viewer tab is in front.
 */

const MB = 1024 * 1024;
const MEMORY_MB_PER_DEVICE_GB = 64;
const MIN_MEMORY_MB = 192;
const MAX_MEMORY_MB = 1024;
/** Another viewer tab is in front: keep little more than the images on screen. */
const BEHIND_OTHER_VIEWER_MEMORY_MB = 128;

let deviceBudgetBytes = MIN_MEMORY_MB * MB;
let usedBytes = 0;
let isBehind = false;
let isInstalled = false;
const behindListeners = new Set<(isBehind: boolean) => void>();

function configureCloudMemory(maxMemoryMB?: number): void {
  const deviceGb = Number((navigator as { deviceMemory?: number }).deviceMemory) || 4;
  const megabytes =
    Number(maxMemoryMB) > 0
      ? Number(maxMemoryMB)
      : Math.max(MIN_MEMORY_MB, Math.min(MAX_MEMORY_MB, deviceGb * MEMORY_MB_PER_DEVICE_GB));
  deviceBudgetBytes = megabytes * MB;

  if (isInstalled) {
    return;
  }
  isInstalled = true;
  subscribeMemoryState(({ behindOtherViewer }) => {
    isBehind = behindOtherViewer;
    behindListeners.forEach(listener => listener(isBehind));
  });
}

function isBehindOtherViewer(): boolean {
  return isBehind;
}

function subscribeBehindOtherViewer(listener: (isBehind: boolean) => void): void {
  behindListeners.add(listener);
}

function getCloudMemoryBudget(): number {
  return isBehind
    ? Math.min(deviceBudgetBytes, BEHIND_OTHER_VIEWER_MEMORY_MB * MB)
    : deviceBudgetBytes;
}

function getUsedCloudMemory(): number {
  return usedBytes;
}

/** Every buffer that is kept or freed is counted here. */
function changeUsedCloudMemory(bytes: number): void {
  usedBytes += bytes;
}

/** The browser could not allocate more: do not come near this size again. */
function lowerCloudMemoryBudget(): void {
  deviceBudgetBytes = Math.max(MIN_MEMORY_MB * MB, Math.floor(usedBytes / 2));
}

export {
  changeUsedCloudMemory,
  configureCloudMemory,
  getCloudMemoryBudget,
  getUsedCloudMemory,
  isBehindOtherViewer,
  lowerCloudMemoryBudget,
  subscribeBehindOtherViewer,
};
