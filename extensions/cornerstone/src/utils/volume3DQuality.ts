import { cache, eventTarget, Enums } from '@cornerstonejs/core';

/**
 * Keeps 3D volume rendering within what the GPU can draw in time. A ray cast frame that takes
 * too long makes the operating system reset the graphics driver, which crashes the tab, and the
 * full quality step is used for every redraw while slices still stream in.
 *
 * So the ray step is coarse while the volume loads or the user rotates it, and full otherwise.
 * This only changes how finely the 3D picture is drawn, never a voxel value or a measurement.
 */

/** Ray step multiplier while loading or rotating. */
const COARSE_STEP_FACTOR = 3;
/** Most samples one full quality ray takes through the whole volume. */
const MAX_SAMPLES_PER_RAY = 1600;

const cleanups = new WeakMap<HTMLElement, () => void>();

/** Half the mean voxel size (the Cornerstone default), coarser only for very large volumes. */
export function getFullSampleDistance(dimensions: number[], spacing: number[]): number {
  const diagonal = Math.hypot(
    dimensions[0] * spacing[0],
    dimensions[1] * spacing[1],
    dimensions[2] * spacing[2]
  );
  const halfVoxel = (spacing[0] + spacing[1] + spacing[2]) / 6;
  return Math.max(halfVoxel, diagonal / MAX_SAMPLES_PER_RAY);
}

export function applyVolume3DQuality(viewport, volumeId: string): void {
  const element: HTMLElement = viewport?.element;
  const mapper = viewport?.getDefaultActor?.()?.actor?.getMapper?.();
  const imageData = mapper?.getInputData?.();
  if (!element || !imageData || !mapper.setSampleDistance) {
    return;
  }
  cleanups.get(element)?.();

  const full = getFullSampleDistance(imageData.getDimensions(), imageData.getSpacing());
  const coarse = full * COARSE_STEP_FACTOR;
  let idle = cache.getVolume(volumeId)?.loadStatus?.loaded ? full : coarse;
  let interacting = false;

  const draw = (distance: number) => {
    try {
      mapper.setSampleDistance(distance);
      viewport.render();
    } catch {
      // Viewport destroyed while the layout changed.
    }
  };

  const onLoaded = (evt: Event) => {
    if ((evt as CustomEvent).detail?.volumeId !== volumeId || idle !== coarse) {
      return;
    }
    idle = full;
    if (!interacting) {
      draw(full);
    }
  };
  const onPointerDown = () => {
    if (interacting) {
      return;
    }
    // The quality slider may have changed the step since the last time.
    idle = mapper.getSampleDistance();
    interacting = true;
    mapper.setSampleDistance(Math.max(idle, coarse));
  };
  const onPointerUp = () => {
    if (interacting) {
      interacting = false;
      draw(idle);
    }
  };

  element.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('pointercancel', onPointerUp, true);
  eventTarget.addEventListener(Enums.Events.IMAGE_VOLUME_LOADING_COMPLETED, onLoaded);

  cleanups.set(element, () => {
    element.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('pointerup', onPointerUp, true);
    window.removeEventListener('pointercancel', onPointerUp, true);
    eventTarget.removeEventListener(Enums.Events.IMAGE_VOLUME_LOADING_COMPLETED, onLoaded);
  });

  mapper.setSampleDistance(idle);
}
