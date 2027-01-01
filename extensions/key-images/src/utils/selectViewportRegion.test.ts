/** @jest-environment jsdom */
import { cancelViewportRegionSelection, selectViewportRegion } from './selectViewportRegion';

const rect = { left: 100, top: 50, width: 400, height: 300, right: 500, bottom: 350 };

function setup() {
  const element = document.createElement('div');
  element.getBoundingClientRect = () => rect as DOMRect;
  document.body.appendChild(element);
  const snapshot = {
    canvas: document.createElement('canvas'),
    scale: 2,
    cssWidth: 400,
    cssHeight: 300,
  };
  const promise = selectViewportRegion(element, snapshot);
  return { element, promise, overlay: getOverlay() };
}

const getOverlay = () =>
  document.querySelector<HTMLElement>('[data-cy="key-image-region-overlay"]');

// jsdom has no PointerEvent, so dispatch a MouseEvent with the pointer event's name.
function pointer(target: EventTarget, type: string, x: number, y: number, button = 0) {
  target.dispatchEvent(
    new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button })
  );
}

beforeAll(() => {
  (global as any).ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  (HTMLElement.prototype as any).setPointerCapture = () => {};
});

afterEach(() => {
  cancelViewportRegionSelection();
  document.body.innerHTML = '';
});

describe('selectViewportRegion', () => {
  it('returns the dragged area relative to the viewport and removes the overlay', async () => {
    const { overlay, promise } = setup();

    pointer(overlay, 'pointerdown', 150, 100);
    pointer(overlay, 'pointermove', 250, 180);
    pointer(overlay, 'pointerup', 250, 180);

    await expect(promise).resolves.toEqual({ x: 50, y: 50, width: 100, height: 80 });
    expect(getOverlay()).toBeNull();
  });

  it('stays open after a plain click', async () => {
    const { overlay, promise } = setup();

    pointer(overlay, 'pointerdown', 150, 100);
    pointer(overlay, 'pointerup', 150, 100);
    expect(getOverlay()).not.toBeNull();

    pointer(overlay, 'pointerdown', 150, 100);
    pointer(overlay, 'pointerup', 200, 150);
    await expect(promise).resolves.toEqual({ x: 50, y: 50, width: 50, height: 50 });
  });

  it('cancels on Escape without letting the viewer hotkey see it', async () => {
    const { promise } = setup();
    const hotkey = jest.fn();
    document.addEventListener('keydown', hotkey);

    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );

    await expect(promise).resolves.toBeNull();
    expect(hotkey).not.toHaveBeenCalled();
    document.removeEventListener('keydown', hotkey);
  });

  it('cancels on right click', async () => {
    const { overlay, promise } = setup();
    overlay.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    await expect(promise).resolves.toBeNull();
  });

  it('cancels when the user clicks elsewhere', async () => {
    const { promise } = setup();
    pointer(document.body, 'pointerdown', 5, 5);
    await expect(promise).resolves.toBeNull();
  });

  it('keeps only one overlay open', async () => {
    const first = setup();
    setup();

    await expect(first.promise).resolves.toBeNull();
    expect(document.querySelectorAll('[data-cy="key-image-region-overlay"]')).toHaveLength(1);
  });
});
