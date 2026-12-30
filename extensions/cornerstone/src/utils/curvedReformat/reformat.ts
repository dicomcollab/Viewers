/**
 * Curved planar reformation: the image "unrolled" along a curve the user draws.
 *
 * panoramic - the curve lies on an axial slice (a dental arch). The image goes along the
 *             curve horizontally and from head to feet vertically.
 * vessel    - the curve runs through the volume (a vessel, the spine). The image goes along
 *             the curve horizontally and sideways from it vertically ("straightened").
 *
 * Lengths are true along the curve and along the vertical axis. A thick slab also shows
 * structures lying off the curve, and distances between those are not true.
 */
import {
  Vec3,
  SliceStack,
  add,
  sub,
  scale,
  dot,
  cross,
  length,
  normalize,
  sampleStackAt,
} from './sliceStack';

export type ReformatMode = 'panoramic' | 'vessel';
export type Projection = 'average' | 'mip';

export type ReformatOptions = {
  mode: ReformatMode;
  /** Slab thickness in mm; 0 shows the single surface under the curve. */
  thickness: number;
  projection: Projection;
  /** Vessel mode: turns the cut around the curve, degrees. */
  rotation?: number;
  /** Vessel mode: how far the image reaches to each side of the curve, mm. */
  halfWidth?: number;
};

export type CurveSample = { point: Vec3; tangent: Vec3; distance: number };

/** One column of the image: where it starts and which way its rows and slab go. */
export type Column = {
  /** Point of the column at offset 0. */
  origin: Vec3;
  /** Direction towards the top of the image. */
  up: Vec3;
  /** Direction through the slab. */
  through: Vec3;
  distance: number;
};

export type CurvedImage = {
  width: number;
  height: number;
  /** Values (HU for CT), row by row from the top. NaN outside the volume. */
  values: Float32Array;
  /** Size of one pixel in mm, the same both ways. */
  pixelSpacing: number;
  columns: Column[];
  /** Offset along `up` of the top row, mm. */
  topOffset: number;
  curveLength: number;
  labels: { left: string; right: string; top: string; bottom: string };
};

const MAX_WIDTH = 1600;
const MAX_HEIGHT = 900;

/** Patient direction a vector points to most: R L A P H F. */
export function directionLabel([x, y, z]: Vec3): string {
  const [ax, ay, az] = [Math.abs(x), Math.abs(y), Math.abs(z)];
  if (ax >= ay && ax >= az) {
    return x > 0 ? 'L' : 'R';
  }
  if (ay >= az) {
    return y > 0 ? 'P' : 'A';
  }
  return z > 0 ? 'H' : 'F';
}

/** Stack direction pointing towards the head. */
export function headDirection(stack: SliceStack): Vec3 {
  return stack.normal[2] >= 0 ? stack.normal : scale(stack.normal, -1);
}

export function isAxialStack(stack: SliceStack): boolean {
  return Math.abs(stack.normal[2]) > 0.8;
}

/** Centripetal Catmull-Rom: passes through every point without loops or overshoot. */
function splinePoint(p: Vec3[], times: number[], t: number): Vec3 {
  const mix = (a: Vec3, b: Vec3, ta: number, tb: number): Vec3 =>
    add(scale(a, (tb - t) / (tb - ta)), scale(b, (t - ta) / (tb - ta)));
  const [t0, t1, t2, t3] = times;
  const a1 = mix(p[0], p[1], t0, t1);
  const a2 = mix(p[1], p[2], t1, t2);
  const a3 = mix(p[2], p[3], t2, t3);
  return mix(mix(a1, a2, t0, t2), mix(a2, a3, t1, t3), t1, t2);
}

/** Samples the smooth curve through the points every `step` mm of its own length. */
export function sampleCurve(
  points: Vec3[],
  step: number
): { samples: CurveSample[]; curveLength: number } {
  const control = points.filter((p, i) => i === 0 || length(sub(p, points[i - 1])) > 0.1);
  if (control.length < 2) {
    return { samples: [], curveLength: 0 };
  }

  const extended = [
    sub(scale(control[0], 2), control[1]),
    ...control,
    sub(scale(control[control.length - 1], 2), control[control.length - 2]),
  ];
  const dense: Vec3[] = [control[0]];
  for (let s = 0; s < control.length - 1; s++) {
    const four = extended.slice(s, s + 4);
    const times = [0];
    for (let i = 1; i < 4; i++) {
      times.push(times[i - 1] + Math.sqrt(length(sub(four[i], four[i - 1]))));
    }
    const pieces = Math.max(16, Math.ceil(length(sub(four[2], four[1])) / 0.1));
    for (let i = 1; i <= pieces; i++) {
      dense.push(splinePoint(four, times, times[1] + ((times[2] - times[1]) * i) / pieces));
    }
  }

  const along = [0];
  for (let i = 1; i < dense.length; i++) {
    along.push(along[i - 1] + length(sub(dense[i], dense[i - 1])));
  }
  const curveLength = along[along.length - 1];

  const count = Math.floor(curveLength / step + 1e-6) + 1;
  const found: Array<{ point: Vec3; distance: number }> = [];
  let segment = 0;
  for (let n = 0; n < count; n++) {
    const distance = n * step;
    while (segment < dense.length - 2 && along[segment + 1] < distance) {
      segment++;
    }
    const span = along[segment + 1] - along[segment];
    const t = span > 0 ? (distance - along[segment]) / span : 0;
    found.push({
      point: add(dense[segment], scale(sub(dense[segment + 1], dense[segment]), t)),
      distance,
    });
  }

  const samples = found.map((sample, i) => {
    const before = found[Math.max(0, i - 1)].point;
    const after = found[Math.min(found.length - 1, i + 1)].point;
    return { ...sample, tangent: normalize(sub(after, before)) };
  });
  return { samples, curveLength };
}

/** The part of `vector` at right angles to the unit vector `axis`. */
const perpendicular = (vector: Vec3, axis: Vec3): Vec3 =>
  sub(vector, scale(axis, dot(vector, axis)));

/**
 * Sideways directions that twist as little as possible along the curve
 * (double reflection, Wang et al. 2008).
 */
function sidewaysFrames(samples: CurveSample[], head: Vec3): Vec3[] {
  const first = samples[0].tangent;
  const towardsHead = perpendicular(head, first);
  // A curve running head to feet (aorta) starts with the cut across the patient instead.
  let side = normalize(length(towardsHead) > 0.5 ? towardsHead : perpendicular([1, 0, 0], first));
  const sides = [side];
  for (let i = 1; i < samples.length; i++) {
    const chord = sub(samples[i].point, samples[i - 1].point);
    const c1 = dot(chord, chord);
    const tangent = samples[i - 1].tangent;
    const reflected = sub(side, scale(chord, (2 / c1) * dot(chord, side)));
    const turned = sub(tangent, scale(chord, (2 / c1) * dot(chord, tangent)));
    const second = sub(samples[i].tangent, turned);
    const c2 = dot(second, second);
    side =
      c2 > 1e-12 ? sub(reflected, scale(second, (2 / c2) * dot(second, reflected))) : reflected;
    side = normalize(perpendicular(side, samples[i].tangent));
    sides.push(side);
  }
  return sides;
}

/** Turns `side` around the unit `axis` it is at right angles to. */
function rotate(side: Vec3, axis: Vec3, degrees: number): Vec3 {
  const angle = (degrees * Math.PI) / 180;
  return add(scale(side, Math.cos(angle)), scale(cross(axis, side), Math.sin(angle)));
}

function outputSpacing(stack: SliceStack): number {
  return Math.max(0.3, Math.min(1, stack.rowSpacing, stack.columnSpacing));
}

/** Head-to-feet extent of the stack as offsets along the head direction. */
function headRange(stack: SliceStack): [number, number] {
  const sign = stack.normal[2] >= 0 ? 1 : -1;
  const first = sign * stack.slices[0].position;
  const last = sign * stack.slices[stack.slices.length - 1].position;
  return [Math.min(first, last), Math.max(first, last)];
}

/** Lowest and highest offset along `up` that the image covers, mm. */
function verticalRange(stack: SliceStack, options: ReformatOptions): [number, number] {
  const halfWidth = options.halfWidth ?? 25;
  return options.mode === 'panoramic' ? headRange(stack) : [-halfWidth, halfWidth];
}

/** The columns of the image for a curve. Shared with the cross section and the hover. */
export function curveColumns(
  stack: SliceStack,
  points: Vec3[],
  options: ReformatOptions
): { columns: Column[]; curveLength: number; step: number } {
  const [bottom, top] = verticalRange(stack, options);
  let step = Math.max(outputSpacing(stack), (top - bottom) / (MAX_HEIGHT - 1));
  let curve = sampleCurve(points, step);
  if (curve.samples.length > MAX_WIDTH) {
    step = curve.curveLength / (MAX_WIDTH - 1);
    curve = sampleCurve(points, step);
  }
  let { samples } = curve;
  const { curveLength } = curve;
  if (samples.length < 2) {
    return { columns: [], curveLength: 0, step };
  }
  const head = headDirection(stack);

  if (options.mode === 'panoramic') {
    // Patient right is always on the left of the image, however the curve was drawn.
    // Judged at the middle of the curve, which for an arch is the front teeth.
    const middle = samples[Math.floor(samples.length / 2)].tangent;
    const reverse = Math.abs(middle[0]) >= Math.abs(middle[1]) ? middle[0] < 0 : middle[1] < 0;
    if (reverse) {
      samples = sampleCurve([...points].reverse(), step).samples;
    }
    const columns = samples.map(({ point, tangent, distance }) => {
      const flat = normalize(perpendicular(tangent, head));
      return {
        // Height 0 along the head direction: rows are absolute table positions.
        origin: perpendicular(point, head),
        up: head,
        through: normalize(cross(flat, head)),
        distance,
      };
    });
    return { columns, curveLength, step };
  }

  const sides = sidewaysFrames(samples, head);
  const columns = samples.map(({ point, tangent, distance }, i) => {
    const up = rotate(sides[i], tangent, options.rotation ?? 0);
    return { origin: point, up, through: normalize(cross(tangent, up)), distance };
  });
  return { columns, curveLength, step };
}

function slabOffsets(stack: SliceStack, thickness: number): number[] {
  if (thickness <= 0) {
    return [0];
  }
  const step = Math.max(0.3, Math.min(stack.rowSpacing, stack.columnSpacing));
  const count = Math.ceil(thickness / step) + 1;
  return Array.from({ length: count }, (_, i) => -thickness / 2 + (thickness * i) / (count - 1));
}

/**
 * Fills a grid: column c, row r is at origin(c) + up(c) * (topOffset - r * spacing),
 * projected through the slab along through(c).
 */
export function renderColumns(
  stack: SliceStack,
  columns: Column[],
  { height, topOffset, spacing }: { height: number; topOffset: number; spacing: number },
  thickness: number,
  projection: Projection
): Float32Array {
  const width = columns.length;
  const values = new Float32Array(width * height);
  const offsets = slabOffsets(stack, thickness);
  const { rowCosines, columnCosines, normal } = stack;
  const mip = projection === 'mip';

  for (let c = 0; c < width; c++) {
    const { origin, up, through } = columns[c];
    const u0 = dot(origin, rowCosines);
    const v0 = dot(origin, columnCosines);
    const w0 = dot(origin, normal);
    const uUp = dot(up, rowCosines);
    const vUp = dot(up, columnCosines);
    const wUp = dot(up, normal);
    const uThrough = dot(through, rowCosines);
    const vThrough = dot(through, columnCosines);
    const wThrough = dot(through, normal);

    for (let r = 0; r < height; r++) {
      const rise = topOffset - r * spacing;
      let sum = 0;
      let max = -Infinity;
      let count = 0;
      for (let s = 0; s < offsets.length; s++) {
        const offset = offsets[s];
        const value = sampleStackAt(
          stack,
          u0 + uUp * rise + uThrough * offset,
          v0 + vUp * rise + vThrough * offset,
          w0 + wUp * rise + wThrough * offset
        );
        // NaN (outside the volume) is not equal to itself.
        if (value === value) {
          sum += value;
          count++;
          if (value > max) {
            max = value;
          }
        }
      }
      values[r * width + c] = count === 0 ? NaN : mip ? max : sum / count;
    }
  }
  return values;
}

export function renderCurvedImage(
  stack: SliceStack,
  points: Vec3[],
  options: ReformatOptions
): CurvedImage | null {
  const { columns, curveLength, step } = curveColumns(stack, points, options);
  if (columns.length < 2) {
    return null;
  }
  const [bottom, top] = verticalRange(stack, options);
  const grid = {
    height: Math.floor((top - bottom) / step + 1e-6) + 1,
    topOffset: top,
    spacing: step,
  };
  const values = renderColumns(stack, columns, grid, options.thickness, options.projection);
  const middle = columns[Math.floor(columns.length / 2)];
  const alongEnd = sub(columns[columns.length - 1].origin, columns[0].origin);
  const along =
    options.mode === 'panoramic'
      ? cross(middle.up, middle.through) // the tangent at the middle of the arch
      : alongEnd;

  return {
    width: columns.length,
    height: grid.height,
    values,
    pixelSpacing: step,
    columns,
    topOffset: grid.topOffset,
    curveLength,
    labels: {
      left: directionLabel(scale(along, -1)),
      right: directionLabel(along),
      top: directionLabel(middle.up),
      bottom: directionLabel(scale(middle.up, -1)),
    },
  };
}

/** World point shown by one pixel of a curved image (the middle of the slab). */
export function worldAtPixel(image: CurvedImage, column: number, row: number): Vec3 {
  const { origin, up } = image.columns[column];
  return add(origin, scale(up, image.topOffset - row * image.pixelSpacing));
}

export type CrossSection = {
  width: number;
  height: number;
  values: Float32Array;
  pixelSpacing: number;
  /** World point of the top left pixel and the steps to the right and down. */
  topLeft: Vec3;
  right: Vec3;
  down: Vec3;
  labels: { left: string; right: string; top: string; bottom: string };
};

/** A thin flat cut at right angles to the curve at one column of the curved image. */
export function renderCrossSection(
  stack: SliceStack,
  image: CurvedImage,
  column: number,
  halfWidth = 20
): CrossSection {
  const { through, up, origin } = image.columns[column];
  const spacing = image.pixelSpacing;
  const height = image.height;
  const width = Math.floor((2 * halfWidth) / spacing) + 1;
  // Each output column is a line going up, stepping sideways through the curve.
  const lines = Array.from({ length: width }, (_, i) => ({
    origin: add(origin, scale(through, -halfWidth + i * spacing)),
    up,
    through: [0, 0, 0] as Vec3,
    distance: i * spacing,
  }));
  const values = renderColumns(
    stack,
    lines,
    { height, topOffset: image.topOffset, spacing },
    0,
    'average'
  );
  return {
    width,
    height,
    values,
    pixelSpacing: spacing,
    topLeft: add(add(origin, scale(through, -halfWidth)), scale(up, image.topOffset)),
    right: scale(through, spacing),
    down: scale(up, -spacing),
    labels: {
      left: directionLabel(scale(through, -1)),
      right: directionLabel(through),
      top: directionLabel(up),
      bottom: directionLabel(scale(up, -1)),
    },
  };
}
