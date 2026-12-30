import React, { useEffect, useState } from 'react';
import { Enums, getEnabledElement } from '@cornerstonejs/core';
import { formatPixelReading, readPixelAtCanvasPoint } from '../../utils/pixelProbe';

/** HU / PET value of the voxel under the mouse. Turn off with `showHoverPixelValue: false`. */
function ViewportHoverValue({ element, viewportData }) {
  const [text, setText] = useState('');

  useEffect(() => {
    setText('');
    if (!element || (window as any).config?.showHoverPixelValue === false) {
      return;
    }
    let position: [number, number] | null = null;
    let frame: number | null = null;

    const read = () => {
      frame = null;
      let next = '';
      if (position) {
        try {
          const viewport = getEnabledElement(element)?.viewport;
          const reading = readPixelAtCanvasPoint(viewport, position);
          next = reading ? formatPixelReading(reading) : '';
        } catch {
          // Viewport without an image yet.
        }
      }
      setText(next);
    };
    const schedule = () => {
      frame ??= requestAnimationFrame(read);
    };
    const onMouseMove = (event: MouseEvent) => {
      const rect = element.getBoundingClientRect();
      position = [event.clientX - rect.left, event.clientY - rect.top];
      schedule();
    };
    const onMouseLeave = () => {
      position = null;
      schedule();
    };

    element.addEventListener('mousemove', onMouseMove);
    element.addEventListener('mouseleave', onMouseLeave);
    // Scrolling with the wheel changes the voxel under a mouse that does not move.
    element.addEventListener(Enums.Events.IMAGE_RENDERED, schedule);

    return () => {
      element.removeEventListener('mousemove', onMouseMove);
      element.removeEventListener('mouseleave', onMouseLeave);
      element.removeEventListener(Enums.Events.IMAGE_RENDERED, schedule);
      if (frame !== null) {
        cancelAnimationFrame(frame);
      }
    };
  }, [element, viewportData]);

  if (!text) {
    return null;
  }

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
      <div
        className="rounded bg-black/70 px-2 py-0.5 text-sm tabular-nums text-white"
        data-cy="viewport-hover-value"
      >
        {text}
      </div>
    </div>
  );
}

export default ViewportHoverValue;
