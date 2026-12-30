import React, { useEffect, useRef, useState } from 'react';

export type Voi = { center: number; width: number };

/** Draws values through the DICOM linear window; NaN (nothing scanned) is black. */
export function GrayCanvas({
  values,
  width,
  height,
  voi,
  invert,
}: {
  values: ArrayLike<number>;
  width: number;
  height: number;
  voi: Voi;
  invert: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const context = ref.current?.getContext('2d');
    if (!context) {
      return;
    }
    const image = context.createImageData(width, height);
    const low = voi.center - 0.5;
    const range = Math.max(1, voi.width - 1);
    for (let i = 0; i < width * height; i++) {
      const value = values[i];
      let gray = 0;
      if (value === value) {
        gray = ((value - low) / range + 0.5) * 255;
        gray = gray < 0 ? 0 : gray > 255 ? 255 : gray;
        if (invert) {
          gray = 255 - gray;
        }
      }
      image.data[4 * i] = image.data[4 * i + 1] = image.data[4 * i + 2] = gray;
      image.data[4 * i + 3] = 255;
    }
    context.putImageData(image, 0, 0);
  }, [values, width, height, voi.center, voi.width, invert]);

  return (
    <canvas
      ref={ref}
      width={width}
      height={height}
      className="absolute inset-0 h-full w-full"
    />
  );
}

/** A black panel that keeps its content at the given width / height ratio. */
export function FittedView({
  aspect,
  title,
  dataCy,
  onWheel,
  children,
}: {
  aspect: number;
  title: string;
  dataCy: string;
  onWheel?: React.WheelEventHandler;
  children: (size: { width: number; height: number }) => React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [panel, setPanel] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const element = ref.current;
    const measure = () => setPanel({ width: element.clientWidth, height: element.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  const width = Math.max(0, Math.min(panel.width, panel.height * aspect));
  const height = width / aspect;

  return (
    <div
      ref={ref}
      data-cy={dataCy}
      onWheel={onWheel}
      className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-black"
    >
      <div
        className="relative select-none"
        style={{ width, height }}
      >
        {width > 0 && children({ width, height })}
      </div>
      <span className="pointer-events-none absolute left-2 top-1 text-xs text-white/60">
        {title}
      </span>
    </div>
  );
}

/** Patient direction letters on the four edges of an image. */
export function EdgeLabels({
  labels,
}: {
  labels: { left: string; right: string; top: string; bottom: string };
}) {
  const style = 'pointer-events-none absolute text-sm font-semibold text-yellow-300';
  return (
    <>
      <span className={`${style} left-1 top-1/2 -translate-y-1/2`}>{labels.left}</span>
      <span className={`${style} right-1 top-1/2 -translate-y-1/2`}>{labels.right}</span>
      <span className={`${style} left-1/2 top-0 -translate-x-1/2`}>{labels.top}</span>
      <span className={`${style} bottom-0 left-1/2 -translate-x-1/2`}>{labels.bottom}</span>
    </>
  );
}
