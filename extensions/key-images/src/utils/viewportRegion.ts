/**
 * "Capture area" support: freeze what the viewport currently shows (image plus
 * annotations) and cut a user-selected rectangle out of it.
 *
 * The live layers are composited instead of using captureViewportImage, because
 * that renders a fresh off-screen viewport which does not keep the zoom, pan,
 * rotation or flip the user selected the area on.
 */

/** Rectangle in CSS pixels, relative to the viewport element. */
export type RegionRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type Point = { x: number; y: number };

export type ViewportSnapshot = {
  canvas: HTMLCanvasElement;
  /** Snapshot pixels per CSS pixel. */
  scale: number;
  cssWidth: number;
  cssHeight: number;
};

export const MIN_SELECTION_SIZE = 10;
/** Small crops are enlarged to this, so they are not tiny in a report. */
export const MIN_OUTPUT_SIZE = 512;
const MAX_SNAPSHOT_SIZE = 4096;
/** Annotation lines and text are vector, so they are drawn at 2x or better. */
const MIN_SNAPSHOT_SCALE = 2;

const SVG_STYLE_PROPERTIES = [
  'display',
  'visibility',
  'opacity',
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'paint-order',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'text-anchor',
  'dominant-baseline',
];

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** Builds a rectangle from a drag in any direction, limited to the viewport. */
export function getSelectionRect(
  start: Point,
  end: Point,
  bounds: { width: number; height: number }
): RegionRect {
  const x1 = clamp(Math.min(start.x, end.x), 0, bounds.width);
  const y1 = clamp(Math.min(start.y, end.y), 0, bounds.height);
  const x2 = clamp(Math.max(start.x, end.x), 0, bounds.width);
  const y2 = clamp(Math.max(start.y, end.y), 0, bounds.height);

  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

export function isSelectionLargeEnough(rect: RegionRect): boolean {
  return rect.width >= MIN_SELECTION_SIZE && rect.height >= MIN_SELECTION_SIZE;
}

/** Size of the saved image for a crop of the given snapshot pixel size. */
export function getRegionOutputSize(width: number, height: number) {
  const factor = Math.max(1, MIN_OUTPUT_SIZE / Math.max(width, height));

  return {
    width: Math.max(1, Math.round(width * factor)),
    height: Math.max(1, Math.round(height * factor)),
  };
}

function createCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Canvas is not available');
  }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  return { canvas, context };
}

function svgToImage(
  svg: SVGSVGElement,
  size: { width: number; height: number },
  scale: number
): Promise<HTMLImageElement> {
  const clone = svg.cloneNode(true) as SVGSVGElement;

  // A serialized SVG cannot see the page stylesheets, so copy the resolved styles.
  const sources = [svg, ...Array.from(svg.querySelectorAll('*'))];
  const targets = [clone, ...Array.from(clone.querySelectorAll('*'))] as SVGElement[];
  sources.forEach((source, index) => {
    const computed = window.getComputedStyle(source);
    SVG_STYLE_PROPERTIES.forEach(property => {
      const value = computed.getPropertyValue(property);
      if (value) {
        targets[index].style?.setProperty(property, value);
      }
    });
  });

  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(size.width * scale));
  clone.setAttribute('height', String(size.height * scale));
  clone.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`);
  clone.style.position = 'static';
  clone.style.width = `${size.width * scale}px`;
  clone.style.height = `${size.height * scale}px`;

  const markup = new XMLSerializer().serializeToString(clone);

  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Failed to draw the annotations'));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  });
}

/**
 * Copies the current on-screen content of a cornerstone viewport element.
 * The layers are read before the first await, so the result is the frame that
 * was visible at the time of the call even if cine is playing.
 */
export async function snapshotViewport(element: HTMLElement): Promise<ViewportSnapshot> {
  const bounds = element.getBoundingClientRect();
  if (!bounds.width || !bounds.height) {
    throw new Error('The viewport is not visible');
  }

  const layers = Array.from(
    element.querySelectorAll<HTMLCanvasElement | SVGSVGElement>('canvas, svg.svg-layer')
  )
    .map(node => ({ node, rect: node.getBoundingClientRect() }))
    .filter(({ rect }) => rect.width > 0 && rect.height > 0);

  const nativeScale = Math.max(
    MIN_SNAPSHOT_SCALE,
    ...layers.map(({ node, rect }) =>
      node instanceof HTMLCanvasElement ? node.width / rect.width : 0
    )
  );
  const scale = Math.min(nativeScale, MAX_SNAPSHOT_SIZE / Math.max(bounds.width, bounds.height));

  const drawables = layers.map(({ node, rect }) => {
    let source: Promise<CanvasImageSource>;

    if (node instanceof HTMLCanvasElement) {
      const copy = createCanvas(node.width, node.height);
      copy.context.drawImage(node, 0, 0);
      source = Promise.resolve(copy.canvas);
    } else {
      source = svgToImage(node, rect, scale);
    }

    return { source, rect };
  });

  const images = await Promise.all(drawables.map(({ source }) => source));

  const { canvas, context } = createCanvas(bounds.width * scale, bounds.height * scale);
  context.fillStyle = '#000';
  context.fillRect(0, 0, canvas.width, canvas.height);

  images.forEach((image, index) => {
    const { rect } = drawables[index];
    context.drawImage(
      image,
      (rect.left - bounds.left) * scale,
      (rect.top - bounds.top) * scale,
      rect.width * scale,
      rect.height * scale
    );
  });

  return { canvas, scale, cssWidth: bounds.width, cssHeight: bounds.height };
}

/** Cuts the selected rectangle out of a snapshot as a PNG. */
export async function cropSnapshot(
  snapshot: ViewportSnapshot,
  rect: RegionRect
): Promise<{ blob: Blob; dataUrl: string }> {
  const { canvas, scale } = snapshot;
  const sourceX = rect.x * scale;
  const sourceY = rect.y * scale;
  const sourceWidth = Math.min(rect.width * scale, canvas.width - sourceX);
  const sourceHeight = Math.min(rect.height * scale, canvas.height - sourceY);

  const size = getRegionOutputSize(sourceWidth, sourceHeight);
  const output = createCanvas(size.width, size.height);
  output.context.drawImage(
    canvas,
    sourceX,
    sourceY,
    sourceWidth,
    sourceHeight,
    0,
    0,
    output.canvas.width,
    output.canvas.height
  );

  const blob = await new Promise<Blob | null>(resolve =>
    output.canvas.toBlob(resolve, 'image/png')
  );
  if (!blob) {
    throw new Error('Failed to create the image');
  }

  return { blob, dataUrl: output.canvas.toDataURL('image/png') };
}
