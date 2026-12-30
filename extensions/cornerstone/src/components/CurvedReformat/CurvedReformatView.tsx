import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@ohif/ui-next';
import { loadSliceStack, LoadedSeries } from '../../utils/curvedReformat/loadSliceStack';
import {
  add,
  dot,
  scale,
  fromSliceIndex,
  toSliceIndex,
  nearestStoredVoxel,
  Vec3,
} from '../../utils/curvedReformat/sliceStack';
import {
  CurvedImage,
  Projection,
  ReformatMode,
  renderCurvedImage,
  renderCrossSection,
  sampleCurve,
  worldAtPixel,
  directionLabel,
  isAxialStack,
} from '../../utils/curvedReformat/reformat';
import { formatPixelReading } from '../../utils/pixelProbe';
import { EdgeLabels, FittedView, GrayCanvas, Voi } from './ImageViews';

const CT_WINDOWS: Array<{ name: string; voi: Voi }> = [
  { name: 'Bone', voi: { width: 2500, center: 500 } },
  { name: 'Teeth', voi: { width: 4000, center: 1000 } },
  { name: 'Angio', voi: { width: 700, center: 200 } },
  { name: 'Soft', voi: { width: 400, center: 40 } },
];

const MODE_DEFAULTS = {
  panoramic: { thickness: 10, projection: 'average' as Projection, window: 'Bone' },
  vessel: { thickness: 0, projection: 'average' as Projection, window: 'Angio' },
};

/** Window for a series without one in its header: the range of its middle slice. */
function rangeWindow(series: LoadedSeries): Voi {
  const { data, slope, intercept } = series.stack.slices[series.stack.slices.length >> 1];
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < data.length; i++) {
    min = Math.min(min, data[i]);
    max = Math.max(max, data[i]);
  }
  return {
    center: ((min + max) / 2) * slope + intercept,
    width: Math.max(1, (max - min) * slope),
  };
}

function defaultWindow(series: LoadedSeries, mode: ReformatMode): Voi {
  if (series.modality === 'CT') {
    return CT_WINDOWS.find(preset => preset.name === MODE_DEFAULTS[mode].window).voi;
  }
  return series.window ?? rangeWindow(series);
}

/** Position of a mouse event inside an element, as fractions of its width and height. */
function fraction(event: React.MouseEvent): [number, number] {
  const rect = event.currentTarget.getBoundingClientRect();
  return [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height];
}

const clampIndex = (value: number, count: number) =>
  Math.max(0, Math.min(count - 1, Math.floor(value)));

function Slider({ label, value, min, max, step = 1, unit = '', onChange, dataCy }) {
  return (
    <label className="flex items-center gap-1 text-xs">
      {label}
      <input
        type="range"
        data-cy={dataCy}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={event => onChange(Number(event.target.value))}
        className="w-24"
      />
      <span className="w-12 tabular-nums">
        {Math.round(value)}
        {unit}
      </span>
    </label>
  );
}

function Choice({ selected, onClick, disabled = false, children, title = undefined }) {
  return (
    <Button
      size="sm"
      variant="ghost"
      className={selected ? 'bg-white/20 ring-1 ring-white/70' : ''}
      disabled={disabled}
      title={title}
      aria-pressed={selected}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

export default function CurvedReformatView({ imageIds }: { imageIds: string[] }) {
  const [series, setSeries] = useState<LoadedSeries | null>(null);
  const [problem, setProblem] = useState('');
  const [progress, setProgress] = useState(0);

  const [mode, setMode] = useState<ReformatMode>('panoramic');
  const [points, setPoints] = useState<Vec3[]>([]);
  const [sliceIndex, setSliceIndex] = useState(0);
  const [thickness, setThickness] = useState(MODE_DEFAULTS.panoramic.thickness);
  const [projection, setProjection] = useState<Projection>('average');
  const [rotation, setRotation] = useState(0);
  const [voi, setVoi] = useState<Voi>({ center: 500, width: 2500 });
  const [image, setImage] = useState<CurvedImage | null>(null);
  const [column, setColumn] = useState<number | null>(null);
  const [reading, setReading] = useState('');
  const dragged = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadSliceStack(
      imageIds,
      (loaded, total) => !cancelled && setProgress(Math.floor((loaded / total) * 100)),
      () => cancelled
    )
      .then(result => {
        if (cancelled || !result) {
          return;
        }
        const initialMode = isAxialStack(result.stack) ? 'panoramic' : 'vessel';
        setMode(initialMode);
        setThickness(MODE_DEFAULTS[initialMode].thickness);
        setVoi(defaultWindow(result, initialMode));
        setSliceIndex(result.stack.slices.length >> 1);
        setSeries(result);
      })
      .catch(error => {
        console.warn('Curved reformat failed to load', error);
        if (!cancelled) {
          setProblem(error?.message || 'The series could not be loaded.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [imageIds]);

  // Computed after a short pause so that dragging a point or a slider stays responsive.
  useEffect(() => {
    if (!series || points.length < 2) {
      setImage(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setImage(renderCurvedImage(series.stack, points, { mode, thickness, projection, rotation }));
    }, 80);
    return () => window.clearTimeout(timer);
  }, [series, points, mode, thickness, projection, rotation]);

  const curve = useMemo(() => sampleCurve(points, 1), [points]);
  const cursor = image ? clampIndex(column ?? image.width / 2, image.width) : null;
  const section = useMemo(
    () => (image && series ? renderCrossSection(series.stack, image, cursor) : null),
    [series, image, cursor]
  );
  const slice = series?.stack.slices[sliceIndex];
  const sliceValues = useMemo(() => {
    if (!slice) {
      return null;
    }
    const values = new Float32Array(slice.columns * slice.rows);
    for (let i = 0; i < values.length; i++) {
      values[i] = slice.data[i] * slice.slope + slice.intercept;
    }
    return values;
  }, [slice]);

  if (problem) {
    return (
      <div
        className="p-6 text-white"
        data-cy="curved-reformat-problem"
      >
        {problem}
      </div>
    );
  }
  if (!series || !slice) {
    return (
      <div
        className="p-6 text-white"
        data-cy="curved-reformat-loading"
      >
        Loading series {progress}%
      </div>
    );
  }

  const { stack } = series;
  const axial = isAxialStack(stack);
  const onSlice = (point: Vec3) =>
    Math.abs(dot(point, stack.normal) - slice.position) <= stack.sliceSpacing / 2;

  const chooseMode = (next: ReformatMode) => {
    setMode(next);
    setThickness(MODE_DEFAULTS[next].thickness);
    setProjection(MODE_DEFAULTS[next].projection);
    setVoi(defaultWindow(series, next));
    setRotation(0);
    setColumn(null);
  };

  const scrollSlices = (event: React.WheelEvent) =>
    setSliceIndex(index => clampIndex(index + Math.sign(event.deltaY), stack.slices.length));

  const describe = (world: Vec3, suffix = '') => {
    const voxel = nearestStoredVoxel(stack, world);
    if (!voxel) {
      return setReading('');
    }
    if (voxel.padding) {
      return setReading('Outside the scanned field');
    }
    const note = series.lossy ? 'lossy compressed, approximate' : undefined;
    setReading(formatPixelReading({ value: voxel.value, unit: series.unit, note }) + suffix);
  };

  /** Slice index coordinates of a mouse event; pixel centres are whole numbers. */
  const sliceCoordinates = (event: React.MouseEvent): [number, number] => {
    const [x, y] = fraction(event);
    return [x * slice.columns - 0.5, y * slice.rows - 0.5];
  };

  const placePoint = (event: React.PointerEvent) => {
    if (event.button !== 0) {
      return;
    }
    const handle = (event.target as Element).getAttribute('data-point');
    if (handle !== null) {
      dragged.current = Number(handle);
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    const [i, j] = sliceCoordinates(event);
    setPoints(current => [...current, fromSliceIndex(stack, slice, i, j)]);
  };

  const moveOnSlice = (event: React.PointerEvent) => {
    const [i, j] = sliceCoordinates(event);
    const world = fromSliceIndex(stack, slice, i, j);
    describe(world);
    const index = dragged.current;
    if (index !== null) {
      setPoints(current =>
        current.map((point, n) =>
          // A dragged point moves within its own slice.
          n === index
            ? add(world, scale(stack.normal, dot(point, stack.normal) - slice.position))
            : point
        )
      );
    }
  };

  const sliceAspect = (slice.columns * stack.columnSpacing) / (slice.rows * stack.rowSpacing);
  const project = (world: Vec3) => toSliceIndex(stack, slice, world);
  const cursorColumn = image ? image.columns[cursor] : null;
  const cursorLine = cursorColumn && [
    project(
      add(
        worldAtPixel(image, cursor, Math.round(image.height / 2)),
        scale(cursorColumn.through, -15)
      )
    ),
    project(
      add(
        worldAtPixel(image, cursor, Math.round(image.height / 2)),
        scale(cursorColumn.through, 15)
      )
    ),
  ];
  // Row of the curved image at the height of the slice on the left (panoramic only).
  const sliceRow =
    image && mode === 'panoramic'
      ? (image.topOffset - slice.position * (stack.normal[2] >= 0 ? 1 : -1)) / image.pixelSpacing
      : null;

  const hoverCurved = (event: React.MouseEvent) => {
    const [x, y] = fraction(event);
    const c = clampIndex(x * image.width, image.width);
    const r = clampIndex(y * image.height, image.height);
    // With a slab, the pixel is a mix of voxels: the value named is the one at its middle.
    const where = thickness > 0 ? ' at the middle of the slab' : '';
    describe(
      worldAtPixel(image, c, r),
      `${where}, ${image.columns[c].distance.toFixed(1)} mm along`
    );
  };

  const pickColumn = (event: React.MouseEvent) => {
    const [x, y] = fraction(event);
    const c = clampIndex(x * image.width, image.width);
    setColumn(c);
    const world = worldAtPixel(
      image,
      c,
      mode === 'panoramic' ? clampIndex(y * image.height, image.height) : image.height >> 1
    );
    const position = dot(world, stack.normal);
    const nearest = stack.slices.reduce(
      (best, candidate, k) =>
        Math.abs(candidate.position - position) < Math.abs(stack.slices[best].position - position)
          ? k
          : best,
      0
    );
    setSliceIndex(nearest);
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col gap-2 text-white"
      data-cy="curved-reformat"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <div className="flex gap-1">
          <Choice
            selected={mode === 'panoramic'}
            disabled={!axial}
            title={axial ? undefined : 'Needs a series acquired in axial slices'}
            onClick={() => chooseMode('panoramic')}
          >
            Panoramic (dental)
          </Choice>
          <Choice
            selected={mode === 'vessel'}
            onClick={() => chooseMode('vessel')}
          >
            Vessel (straightened)
          </Choice>
        </div>
        <div className="flex gap-1">
          <Choice
            selected={projection === 'average'}
            onClick={() => setProjection('average')}
          >
            Average
          </Choice>
          <Choice
            selected={projection === 'mip'}
            onClick={() => setProjection('mip')}
          >
            MIP
          </Choice>
        </div>
        <Slider
          label="Slab"
          dataCy="curved-thickness"
          min={0}
          max={40}
          unit=" mm"
          value={thickness}
          onChange={setThickness}
        />
        {mode === 'vessel' && (
          <Slider
            label="Turn"
            dataCy="curved-rotation"
            min={0}
            max={180}
            unit="°"
            value={rotation}
            onChange={setRotation}
          />
        )}
        {series.modality === 'CT' && (
          <div className="flex gap-1">
            {CT_WINDOWS.map(preset => (
              <Choice
                key={preset.name}
                selected={voi.center === preset.voi.center && voi.width === preset.voi.width}
                onClick={() => setVoi(preset.voi)}
              >
                {preset.name}
              </Choice>
            ))}
          </div>
        )}
        <Slider
          label="W"
          dataCy="curved-window-width"
          min={1}
          max={6000}
          value={voi.width}
          onChange={width => setVoi(current => ({ ...current, width }))}
        />
        <Slider
          label="L"
          dataCy="curved-window-center"
          min={-1000}
          max={3000}
          value={voi.center}
          onChange={center => setVoi(current => ({ ...current, center }))}
        />
        <div className="flex gap-1">
          <Choice
            selected={false}
            disabled={!points.length}
            onClick={() => setPoints(current => current.slice(0, -1))}
          >
            Undo point
          </Choice>
          <Choice
            selected={false}
            disabled={!points.length}
            onClick={() => {
              setPoints([]);
              setColumn(null);
            }}
          >
            Clear
          </Choice>
        </div>
      </div>

      <div className="flex min-h-0 flex-[11] gap-2">
        <div className="flex min-h-0 min-w-0 flex-[3] flex-col gap-1">
          <FittedView
            aspect={sliceAspect}
            title={`Source slice ${sliceIndex + 1} / ${stack.slices.length}`}
            dataCy="curved-source"
            onWheel={scrollSlices}
          >
            {({ width }) => {
              // Radius of a point in slice pixels, so that it is 5 px on screen.
              const radius = (5 * slice.columns) / width;
              return (
                <>
                  <GrayCanvas
                    values={sliceValues}
                    width={slice.columns}
                    height={slice.rows}
                    voi={voi}
                    invert={series.invert}
                  />
                  <svg
                    data-cy="curved-source-overlay"
                    className="absolute inset-0 h-full w-full cursor-crosshair"
                    viewBox={`-0.5 -0.5 ${slice.columns} ${slice.rows}`}
                    preserveAspectRatio="none"
                    onPointerDown={placePoint}
                    onPointerMove={moveOnSlice}
                    onPointerUp={() => (dragged.current = null)}
                    onPointerLeave={() => setReading('')}
                    onContextMenu={event => event.preventDefault()}
                  >
                    <polyline
                      points={curve.samples.map(s => project(s.point).join(',')).join(' ')}
                      fill="none"
                      stroke="#22d3ee"
                      strokeWidth={2}
                      vectorEffect="non-scaling-stroke"
                      pointerEvents="none"
                    />
                    {cursorLine && (
                      <line
                        x1={cursorLine[0][0]}
                        y1={cursorLine[0][1]}
                        x2={cursorLine[1][0]}
                        y2={cursorLine[1][1]}
                        stroke="#f97316"
                        strokeWidth={2}
                        vectorEffect="non-scaling-stroke"
                        pointerEvents="none"
                      />
                    )}
                    {points.map((point, index) => {
                      const [x, y] = project(point);
                      const here = mode === 'panoramic' || onSlice(point);
                      return (
                        <circle
                          key={index}
                          data-point={index}
                          // A point on another slice must not catch the click that adds one
                          // here: along a vessel they all lie nearly on top of each other.
                          pointerEvents={here ? undefined : 'none'}
                          cx={x}
                          cy={y}
                          r={radius}
                          fill={here ? '#22d3ee' : 'transparent'}
                          stroke="#22d3ee"
                          strokeWidth={1.5}
                          vectorEffect="non-scaling-stroke"
                          onContextMenu={event => {
                            event.preventDefault();
                            setPoints(current => current.filter((_, n) => n !== index));
                          }}
                        />
                      );
                    })}
                  </svg>
                  <EdgeLabels
                    labels={{
                      left: directionLabel(scale(stack.rowCosines, -1)),
                      right: directionLabel(stack.rowCosines),
                      top: directionLabel(scale(stack.columnCosines, -1)),
                      bottom: directionLabel(stack.columnCosines),
                    }}
                  />
                </>
              );
            }}
          </FittedView>
          <input
            type="range"
            data-cy="curved-slice"
            aria-label="Source slice"
            min={0}
            max={stack.slices.length - 1}
            value={sliceIndex}
            onChange={event => setSliceIndex(Number(event.target.value))}
          />
        </div>

        <div className="flex min-h-0 min-w-0 flex-[2] flex-col">
          {section ? (
            <FittedView
              aspect={section.width / section.height}
              title="Cross-section at the orange line"
              dataCy="curved-section"
            >
              {() => (
                <>
                  <GrayCanvas
                    values={section.values}
                    width={section.width}
                    height={section.height}
                    voi={voi}
                    invert={series.invert}
                  />
                  <div
                    className="absolute inset-0"
                    onMouseMove={event => {
                      const [x, y] = fraction(event);
                      describe(
                        add(
                          section.topLeft,
                          add(
                            scale(section.right, clampIndex(x * section.width, section.width)),
                            scale(section.down, clampIndex(y * section.height, section.height))
                          )
                        )
                      );
                    }}
                    onMouseLeave={() => setReading('')}
                  />
                  <EdgeLabels labels={section.labels} />
                </>
              )}
            </FittedView>
          ) : (
            <div className="flex flex-1 items-center justify-center bg-black p-4 text-center text-sm text-white/60">
              The cross-section appears once the curve has two points.
            </div>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-[9] flex-col">
        {image ? (
          <FittedView
            aspect={image.width / image.height}
            title={mode === 'panoramic' ? 'Panoramic' : 'Straightened vessel'}
            dataCy="curved-image"
          >
            {() => (
              <>
                <GrayCanvas
                  values={image.values}
                  width={image.width}
                  height={image.height}
                  voi={voi}
                  invert={series.invert}
                />
                <svg
                  data-cy="curved-image-overlay"
                  className="absolute inset-0 h-full w-full cursor-crosshair"
                  viewBox={`0 0 ${image.width} ${image.height}`}
                  preserveAspectRatio="none"
                  onClick={pickColumn}
                  onMouseMove={hoverCurved}
                  onMouseLeave={() => setReading('')}
                >
                  <line
                    x1={cursor + 0.5}
                    x2={cursor + 0.5}
                    y1={0}
                    y2={image.height}
                    stroke="#f97316"
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                  />
                  {sliceRow !== null && (
                    <line
                      x1={0}
                      x2={image.width}
                      y1={sliceRow + 0.5}
                      y2={sliceRow + 0.5}
                      stroke="#22d3ee"
                      strokeWidth={1}
                      strokeDasharray="4 4"
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                </svg>
                <EdgeLabels labels={image.labels} />
              </>
            )}
          </FittedView>
        ) : (
          <div
            className="flex flex-1 items-center justify-center bg-black p-4 text-center text-sm text-white/80"
            data-cy="curved-instructions"
          >
            {mode === 'panoramic'
              ? 'Scroll to the level of the teeth, then click along the arch on the slice to place points.'
              : 'Scroll to a slice, click the middle of the vessel, then repeat on further slices along it.'}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span
          className="text-sm font-semibold tabular-nums"
          data-cy="curved-reading"
        >
          {reading}
        </span>
        <span className="text-white/70">
          {image && `Curve length ${image.curveLength.toFixed(1)} mm. `}
          {stack.unevenSpacing && 'Slice spacing is uneven in this series. '}
          Click adds a point, drag moves it, right-click removes it. Lengths are true along the
          curve and vertically, not off the curve in a thick slab. Confirm findings on the source
          images.
        </span>
      </div>
    </div>
  );
}
