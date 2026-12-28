/**
 * Cine timeline position per viewport while a US clip plays.
 *
 * The playhead walks every frame 1..N at the clip's FPS whether or not the
 * frame is downloaded yet. A downloaded frame is shown in the viewport; for a
 * frame still downloading the tile shows an empty (black) frame instead, and
 * the next pass of the loop shows it once it has arrived.
 */
export type CinePlayhead = {
  index: number;
  total: number;
  /** False while this frame is still downloading — the tile shows an empty frame. */
  ready: boolean;
};

type Listener = (viewportId: string, playhead: CinePlayhead | null) => void;

const playheads = new Map<string, CinePlayhead>();
const listeners = new Set<Listener>();

/** Nobody can read a frame counter that changes with every picture. */
const DISPLAY_INTERVAL_MS = 100;
const displayListeners = new Set<Listener>();
const viewportsToDisplay = new Set<string>();
let displayTimer: ReturnType<typeof setTimeout> | null = null;

function displayPlayheads(): void {
  displayTimer = null;
  const viewportIds = Array.from(viewportsToDisplay);
  viewportsToDisplay.clear();
  viewportIds.forEach(viewportId =>
    displayListeners.forEach(listener => listener(viewportId, getCinePlayhead(viewportId)))
  );
}

function setCinePlayhead(viewportId: string | undefined, playhead: CinePlayhead | null): void {
  if (!viewportId) {
    return;
  }

  const previous = playheads.get(viewportId);

  if (!playhead) {
    if (!previous) {
      return;
    }
    playheads.delete(viewportId);
  } else {
    if (
      previous &&
      previous.index === playhead.index &&
      previous.total === playhead.total &&
      previous.ready === playhead.ready
    ) {
      return;
    }
    playheads.set(viewportId, playhead);
  }

  listeners.forEach(listener => listener(viewportId, playhead));

  if (playhead) {
    viewportsToDisplay.add(viewportId);
    displayTimer ??= setTimeout(displayPlayheads, DISPLAY_INTERVAL_MS);
  } else {
    viewportsToDisplay.delete(viewportId);
    displayListeners.forEach(listener => listener(viewportId, null));
  }
}

function getCinePlayhead(viewportId: string | undefined): CinePlayhead | null {
  return (viewportId && playheads.get(viewportId)) || null;
}

function subscribeCinePlayhead(listener: Listener): () => void {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

/**
 * For frame counters and bars: ten times per second, all viewports together, and at once when a
 * clip stops. Redrawing the page for every picture of every tile costs more than the pictures.
 */
function subscribeCinePlayheadDisplay(listener: Listener): () => void {
  displayListeners.add(listener);

  return () => displayListeners.delete(listener);
}

export { getCinePlayhead, setCinePlayhead, subscribeCinePlayhead, subscribeCinePlayheadDisplay };
