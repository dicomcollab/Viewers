/**
 * A series as a stack of parallel slices, sampled straight from the stored pixels.
 *
 * Every slice keeps its own position, so uneven slice spacing and gantry tilt
 * (slices sliding sideways along the stack) are sampled where they really are.
 * World coordinates are DICOM patient coordinates (LPS) in mm.
 */

export type Vec3 = [number, number, number];

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a: Vec3): Vec3 => {
  const size = length(a);
  return size > 1e-9 ? scale(a, 1 / size) : [0, 0, 0];
};

export type SliceInput = {
  imagePositionPatient: Vec3;
  rowCosines: Vec3;
  columnCosines: Vec3;
  rowSpacing: number;
  columnSpacing: number;
  rows: number;
  columns: number;
  data: ArrayLike<number>;
  /** value = stored * slope + intercept. Use 1 / 0 for buffers that are already rescaled. */
  slope: number;
  intercept: number;
  /** Range of buffer values that mean "not scanned". */
  padding?: [number, number];
};

export type Slice = SliceInput & {
  /** Position of the slice along the stack normal, mm. */
  position: number;
  /** Position of the first pixel along the row and column directions, mm. */
  u0: number;
  v0: number;
};

export type SliceStack = {
  slices: Slice[];
  rowCosines: Vec3;
  columnCosines: Vec3;
  normal: Vec3;
  rowSpacing: number;
  columnSpacing: number;
  rows: number;
  columns: number;
  /** Median distance between neighbouring slices, mm. */
  sliceSpacing: number;
  /** True when the slice spacing differs from the median by more than 1 %. */
  unevenSpacing: boolean;
};

const sameDirection = (a: Vec3, b: Vec3) => dot(a, b) > 0.999;

export function buildSliceStack(inputs: SliceInput[]): SliceStack {
  if (inputs.length < 2) {
    throw new Error('At least two slices are needed.');
  }
  const { rowCosines, columnCosines, rowSpacing, columnSpacing, rows, columns } = inputs[0];
  const normal = normalize(cross(rowCosines, columnCosines));

  for (const slice of inputs) {
    if (
      slice.rows !== rows ||
      slice.columns !== columns ||
      Math.abs(slice.rowSpacing - rowSpacing) > 1e-4 ||
      Math.abs(slice.columnSpacing - columnSpacing) > 1e-4 ||
      !sameDirection(slice.rowCosines, rowCosines) ||
      !sameDirection(slice.columnCosines, columnCosines)
    ) {
      throw new Error('The slices of this series differ in size, spacing or orientation.');
    }
  }

  const slices = inputs
    .map(slice => ({
      ...slice,
      position: dot(slice.imagePositionPatient, normal),
      u0: dot(slice.imagePositionPatient, rowCosines),
      v0: dot(slice.imagePositionPatient, columnCosines),
    }))
    .sort((a, b) => a.position - b.position);

  const gaps = slices.slice(1).map((slice, i) => slice.position - slices[i].position);
  if (gaps.some(gap => gap < 1e-3)) {
    throw new Error('Two slices of this series have the same position.');
  }
  const sliceSpacing = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];

  return {
    slices,
    rowCosines,
    columnCosines,
    normal,
    rowSpacing,
    columnSpacing,
    rows,
    columns,
    sliceSpacing,
    unevenSpacing: gaps.some(gap => Math.abs(gap - sliceSpacing) > sliceSpacing * 0.01),
  };
}

/** Index of the last slice at or below a position along the normal. */
function sliceBelow(stack: SliceStack, position: number): number {
  let low = 0;
  let high = stack.slices.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (stack.slices[middle].position <= position) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low;
}

/** Continuous column and row index of a world point projected onto one slice. */
export function toSliceIndex(stack: SliceStack, slice: Slice, world: Vec3): [number, number] {
  return [
    (dot(world, stack.rowCosines) - slice.u0) / stack.columnSpacing,
    (dot(world, stack.columnCosines) - slice.v0) / stack.rowSpacing,
  ];
}

export function fromSliceIndex(stack: SliceStack, slice: Slice, i: number, j: number): Vec3 {
  return add(
    slice.imagePositionPatient,
    add(
      scale(stack.rowCosines, i * stack.columnSpacing),
      scale(stack.columnCosines, j * stack.rowSpacing)
    )
  );
}

const isPadding = (slice: Slice, value: number) =>
  slice.padding !== undefined && value >= slice.padding[0] && value <= slice.padding[1];

/** Bilinear value within one slice, or NaN outside it or next to unscanned pixels. */
function sampleSlice(stack: SliceStack, slice: Slice, u: number, v: number): number {
  const x = (u - slice.u0) / stack.columnSpacing;
  const y = (v - slice.v0) / stack.rowSpacing;
  const { columns, rows, data } = slice;
  // Half a voxel beyond the outer voxel centres still belongs to the outer voxel.
  if (x < -0.5 || y < -0.5 || x > columns - 0.5 || y > rows - 0.5) {
    return NaN;
  }
  const i = x < 0 ? 0 : x > columns - 1 ? columns - 1 : x;
  const j = y < 0 ? 0 : y > rows - 1 ? rows - 1 : y;
  const i0 = i | 0;
  const j0 = j | 0;
  const i1 = i0 < columns - 1 ? i0 + 1 : i0;
  const j1 = j0 < rows - 1 ? j0 + 1 : j0;
  const a = data[j0 * columns + i0];
  const b = data[j0 * columns + i1];
  const c = data[j1 * columns + i0];
  const d = data[j1 * columns + i1];
  if (
    slice.padding !== undefined &&
    (isPadding(slice, a) || isPadding(slice, b) || isPadding(slice, c) || isPadding(slice, d))
  ) {
    return NaN;
  }
  const fx = i - i0;
  const top = a + (b - a) * fx;
  const bottom = c + (d - c) * fx;
  return (top + (bottom - top) * (j - j0)) * slice.slope + slice.intercept;
}

/**
 * Trilinear value at a point given by its distance along the row direction (u), the
 * column direction (v) and the stack normal (w). Allocation free: it is called millions
 * of times per image.
 */
export function sampleStackAt(stack: SliceStack, u: number, v: number, w: number): number {
  const { slices } = stack;
  const half = stack.sliceSpacing / 2;
  if (w < slices[0].position - half || w > slices[slices.length - 1].position + half) {
    return NaN;
  }
  const k = sliceBelow(stack, w);
  const lower = slices[k];
  const upper = slices[k + 1 < slices.length ? k + 1 : k];
  const gap = upper.position - lower.position;
  const t = gap > 0 ? Math.max(0, Math.min(1, (w - lower.position) / gap)) : 0;
  if (t <= 1e-6) {
    return sampleSlice(stack, lower, u, v);
  }
  if (t >= 1 - 1e-6) {
    return sampleSlice(stack, upper, u, v);
  }
  const a = sampleSlice(stack, lower, u, v);
  const b = sampleSlice(stack, upper, u, v);
  return a + (b - a) * t;
}

/** Trilinear value at a world point, or NaN outside the scanned volume. */
export function sampleStack(stack: SliceStack, world: Vec3): number {
  return sampleStackAt(
    stack,
    dot(world, stack.rowCosines),
    dot(world, stack.columnCosines),
    dot(world, stack.normal)
  );
}

export type StoredVoxel = { value: number; slice: number; i: number; j: number; padding: boolean };

/** The one stored voxel nearest to a world point: nothing is interpolated. */
export function nearestStoredVoxel(stack: SliceStack, world: Vec3): StoredVoxel | null {
  const { slices } = stack;
  const position = dot(world, stack.normal);
  let k = sliceBelow(stack, position);
  if (k + 1 < slices.length && slices[k + 1].position - position < position - slices[k].position) {
    k += 1;
  }
  const slice = slices[k];
  if (Math.abs(position - slice.position) > stack.sliceSpacing / 2 + 1e-6) {
    return null;
  }
  const [x, y] = toSliceIndex(stack, slice, world);
  const i = Math.round(x);
  const j = Math.round(y);
  if (i < 0 || j < 0 || i >= slice.columns || j >= slice.rows) {
    return null;
  }
  const stored = slice.data[j * slice.columns + i];
  return {
    value: stored * slice.slope + slice.intercept,
    slice: k,
    i,
    j,
    padding: isPadding(slice, stored),
  };
}
