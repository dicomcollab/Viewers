/**
 * Study open in two steps: the metadata of the first few image series, then the first images,
 * then the metadata of the other series in the background.
 */

const NON_IMAGE_MODALITIES = new Set([
  'SR',
  'PR',
  'SEG',
  'KO',
  'DOC',
  'SM',
  'RTSTRUCT',
  'RTPLAN',
  'RTDOSE',
  'PMAP',
]);

/** Leaves connections for the images on screen, and time to paint between two series. */
const BACKGROUND_SERIES_AT_ONCE = 3;

type SeriesPromise = {
  /** Series-level attributes from the series search. */
  metadata?: { Modality?: string };
  start: () => Promise<unknown>;
};

type DisplaySetLike = {
  displaySetInstanceUID: string;
  Modality?: string;
  numImageFrames?: number;
  unsupported?: boolean;
  excludeFromThumbnailBrowser?: boolean;
};

function isImageDisplaySet(displaySet: DisplaySetLike): boolean {
  return (
    !displaySet.unsupported &&
    !displaySet.excludeFromThumbnailBrowser &&
    displaySet.numImageFrames > 0 &&
    !NON_IMAGE_MODALITIES.has(displaySet.Modality)
  );
}

export function hasImageDisplaySet(displaySets: DisplaySetLike[]): boolean {
  return displaySets.some(isImageDisplaySet);
}

/**
 * The first `count` image series and the rest, or null when the layout can only be chosen with
 * every series: modality unknown, no image series, or ultrasound mixed with another modality
 * (ultrasound opens 1×2 / 2×2, everything else 1×1).
 */
export function splitInitialSeries(
  series: unknown,
  count: number
): { initial: SeriesPromise[]; remaining: SeriesPromise[] } | null {
  if (!Array.isArray(series) || !(count > 0)) {
    return null;
  }

  const modalities = series.map(item => item?.metadata?.Modality);
  if (modalities.some(modality => !modality)) {
    return null;
  }

  const imageSeries = series.filter((_, index) => !NON_IMAGE_MODALITIES.has(modalities[index]));
  const imageModalities = new Set(imageSeries.map(item => item.metadata.Modality));
  if (!imageSeries.length || (imageModalities.has('US') && imageModalities.size > 1)) {
    return null;
  }

  const initial = imageSeries.slice(0, count);
  return { initial, remaining: series.filter(item => !initial.includes(item)) };
}

/** Start the series in order, a few at a time. One that fails does not stop the others. */
export async function startWithLimit(
  series: SeriesPromise[],
  isActive: () => boolean,
  limit = BACKGROUND_SERIES_AT_ONCE
): Promise<void> {
  const queue = [...series];

  const worker = async () => {
    while (queue.length && isActive()) {
      try {
        await queue.shift().start();
      } catch (error) {
        console.warn('Failed to load series metadata', error);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
}

/**
 * A saved layout with more tiles than the initial series (e.g. 2×4) has empty tiles until the
 * other series arrive. Tiles that already show something are not touched.
 */
export function fillEmptyViewports(servicesManager: AppTypes.ServicesManager): void {
  const { displaySetService, viewportGridService } = servicesManager.services;
  const viewports = Array.from(viewportGridService.getState().viewports.values());
  const shown = new Set(viewports.flatMap(viewport => viewport.displaySetInstanceUIDs ?? []));
  const unused = displaySetService
    .getActiveDisplaySets()
    .filter(displaySet => isImageDisplaySet(displaySet) && !shown.has(displaySet.displaySetInstanceUID));

  const updates = viewports
    .filter(viewport => !viewport.displaySetInstanceUIDs?.length)
    .slice(0, unused.length)
    .map((viewport, index) => ({
      viewportId: viewport.viewportId,
      displaySetInstanceUIDs: [unused[index].displaySetInstanceUID],
      viewportOptions: { viewportType: 'stack', toolGroupId: 'default' },
    }));

  if (updates.length) {
    viewportGridService.setDisplaySetsForViewports(updates);
  }
}
