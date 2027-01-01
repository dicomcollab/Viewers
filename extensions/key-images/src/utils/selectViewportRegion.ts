import {
  getSelectionRect,
  isSelectionLargeEnough,
  type Point,
  type RegionRect,
  type ViewportSnapshot,
} from './viewportRegion';

const SHADE = 'rgba(0, 0, 0, 0.5)';
const ACCENT = '#5acce6';

let cancelActiveSelection: (() => void) | null = null;

/** Closes the selection overlay, if one is open. */
export function cancelViewportRegionSelection(): void {
  cancelActiveSelection?.();
}

function createElement(tag: string, styles: Partial<CSSStyleDeclaration>) {
  const element = document.createElement(tag);
  Object.assign(element.style, styles);
  return element;
}

/**
 * Covers the viewport with its frozen snapshot and lets the user drag a
 * rectangle on it. Resolves with the rectangle, or null when cancelled
 * (Esc, right click, a click elsewhere, or a viewport resize).
 */
export function selectViewportRegion(
  element: HTMLElement,
  snapshot: ViewportSnapshot
): Promise<RegionRect | null> {
  cancelViewportRegionSelection();

  return new Promise(resolve => {
    const bounds = element.getBoundingClientRect();

    const overlay = createElement('div', {
      position: 'fixed',
      left: `${bounds.left}px`,
      top: `${bounds.top}px`,
      width: `${bounds.width}px`,
      height: `${bounds.height}px`,
      zIndex: '10000',
      overflow: 'hidden',
      cursor: 'crosshair',
      touchAction: 'none',
      userSelect: 'none',
      pointerEvents: 'auto',
    });
    overlay.setAttribute('data-cy', 'key-image-region-overlay');

    Object.assign(snapshot.canvas.style, { display: 'block', width: '100%', height: '100%' });

    const shade = createElement('div', { position: 'absolute', inset: '0', background: SHADE });

    const selection = createElement('div', {
      position: 'absolute',
      display: 'none',
      border: `1px solid ${ACCENT}`,
      boxShadow: `0 0 0 9999px ${SHADE}`,
    });

    const hint = createElement('div', {
      position: 'absolute',
      top: '8px',
      left: '50%',
      transform: 'translateX(-50%)',
      maxWidth: 'calc(100% - 16px)',
      padding: '4px 10px',
      borderRadius: '4px',
      background: 'rgba(0, 0, 0, 0.85)',
      border: `1px solid ${ACCENT}`,
      color: '#fff',
      fontSize: '12px',
      whiteSpace: 'nowrap',
      textAlign: 'center',
      pointerEvents: 'none',
    });
    hint.textContent = 'Drag to select an area · Esc to cancel';

    const frame = createElement('div', {
      position: 'absolute',
      inset: '0',
      border: `2px solid ${ACCENT}`,
      pointerEvents: 'none',
    });

    overlay.append(snapshot.canvas, shade, selection, frame, hint);

    let start: Point | null = null;

    const toLocal = (event: PointerEvent): Point => ({
      x: event.clientX - bounds.left,
      y: event.clientY - bounds.top,
    });

    const getRect = (event: PointerEvent) => getSelectionRect(start, toLocal(event), bounds);

    const resetSelection = () => {
      start = null;
      selection.style.display = 'none';
      shade.style.display = 'block';
    };

    const finish = (rect: RegionRect | null) => {
      cancelActiveSelection = null;
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', cancel);
      document.removeEventListener('pointerdown', onOutsidePointerDown, true);
      resizeObserver.disconnect();
      overlay.remove();
      resolve(rect);
    };
    const cancel = () => finish(null);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return;
      }
      // Keep the viewer's own Escape hotkey from also firing.
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel();
    };

    const onOutsidePointerDown = (event: PointerEvent) => {
      if (!overlay.contains(event.target as Node)) {
        cancel();
      }
    };

    const resizeObserver = new ResizeObserver(() => {
      const next = element.getBoundingClientRect();
      if (Math.abs(next.width - bounds.width) > 1 || Math.abs(next.height - bounds.height) > 1) {
        cancel();
      }
    });

    overlay.addEventListener('pointerdown', event => {
      event.preventDefault();
      event.stopPropagation();
      if (event.button !== 0) {
        return;
      }
      start = toLocal(event);
      overlay.setPointerCapture(event.pointerId);
    });

    overlay.addEventListener('pointermove', event => {
      if (!start) {
        return;
      }
      const rect = getRect(event);
      shade.style.display = 'none';
      Object.assign(selection.style, {
        display: 'block',
        left: `${rect.x}px`,
        top: `${rect.y}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      });
    });

    overlay.addEventListener('pointerup', event => {
      if (!start || event.button !== 0) {
        return;
      }
      const rect = getRect(event);
      if (isSelectionLargeEnough(rect)) {
        finish(rect);
      } else {
        // A plain click: stay open so the user can drag.
        resetSelection();
      }
    });

    overlay.addEventListener('pointercancel', resetSelection);
    overlay.addEventListener('contextmenu', event => {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    });
    overlay.addEventListener('wheel', event => event.stopPropagation());

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', cancel);
    document.addEventListener('pointerdown', onOutsidePointerDown, true);
    resizeObserver.observe(element);

    cancelActiveSelection = cancel;
    (document.fullscreenElement ?? document.body).appendChild(overlay);
  });
}
