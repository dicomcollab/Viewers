import { buildSliceStack, sampleStack, nearestStoredVoxel, SliceInput, Vec3 } from './sliceStack';
import {
  sampleCurve,
  renderCurvedImage,
  renderCrossSection,
  worldAtPixel,
  directionLabel,
  ReformatOptions,
} from './reformat';

const SIZE = 101;
const ORIGIN = -50;

/** Axial slices 1 mm apart (or at the given heights), valued by a function of position. */
function makeSlices(
  valueAt: (x: number, y: number, z: number) => number,
  heights = Array.from({ length: 41 }, (_, k) => k),
  shiftAt: (z: number) => number = () => 0
): SliceInput[] {
  return heights.map(z => {
    const data = new Int16Array(SIZE * SIZE);
    const y0 = ORIGIN + shiftAt(z);
    for (let j = 0; j < SIZE; j++) {
      for (let i = 0; i < SIZE; i++) {
        data[j * SIZE + i] = valueAt(ORIGIN + i, y0 + j, z) + 1024;
      }
    }
    return {
      imagePositionPatient: [ORIGIN, y0, z] as Vec3,
      rowCosines: [1, 0, 0] as Vec3,
      columnCosines: [0, 1, 0] as Vec3,
      rowSpacing: 1,
      columnSpacing: 1,
      rows: SIZE,
      columns: SIZE,
      data,
      slope: 1,
      intercept: -1024,
    };
  });
}

const ARCH_RADIUS = 30;
/** Points of a U shaped arch from the patient's right (x < 0) over the front to the left. */
const arch: Vec3[] = Array.from({ length: 9 }, (_, i) => {
  const angle = Math.PI - (i * Math.PI) / 8;
  return [ARCH_RADIUS * Math.cos(angle), -ARCH_RADIUS * Math.sin(angle), 20];
});

/** Bright "teeth" on the arch between 10 and 30 mm height; a marker on the patient's right. */
const jaw = (x: number, y: number, z: number) => {
  const onArch = y <= 0 && Math.abs(Math.hypot(x, y) - ARCH_RADIUS) <= 2 && z >= 10 && z <= 30;
  return onArch ? (x < -25 ? 2000 : 1000) : 0;
};

const panoramic: ReformatOptions = { mode: 'panoramic', thickness: 0, projection: 'average' };

describe('slice stack', () => {
  it('orders slices by position, whatever order they arrive in', () => {
    const stack = buildSliceStack(makeSlices((x, y, z) => z, [3, 0, 2, 1]));

    expect(stack.slices.map(slice => slice.position)).toEqual([0, 1, 2, 3]);
    expect(stack.unevenSpacing).toBe(false);
  });

  it('reads stored values exactly at voxel centres and linearly between them', () => {
    const stack = buildSliceStack(makeSlices((x, y, z) => x + 2 * y + 10 * z));

    expect(sampleStack(stack, [5, 7, 3])).toBe(49);
    expect(sampleStack(stack, [5.5, 7.25, 3.5])).toBeCloseTo(55, 6);
  });

  it('returns NaN outside the scanned volume', () => {
    const stack = buildSliceStack(makeSlices(() => 1));

    expect(sampleStack(stack, [80, 0, 5])).toBeNaN();
    expect(sampleStack(stack, [0, 0, 60])).toBeNaN();
  });

  it('uses the true slice positions when the spacing is uneven', () => {
    const stack = buildSliceStack(makeSlices((x, y, z) => z * 10, [0, 1, 2, 3, 8]));

    expect(stack.unevenSpacing).toBe(true);
    expect(sampleStack(stack, [0, 0, 5])).toBeCloseTo(50, 6);
  });

  it('follows slices that shift sideways (gantry tilt)', () => {
    // The value is the patient y coordinate, and each slice starts 0.5 mm further along y.
    const stack = buildSliceStack(
      makeSlices(
        (x, y) => Math.round(2 * y),
        undefined,
        z => z / 2
      )
    );

    expect(sampleStack(stack, [0, 12, 7])).toBeCloseTo(24, 6);
  });

  it('reports the one stored voxel nearest to a point, rescaled', () => {
    const stack = buildSliceStack(makeSlices((x, y, z) => x + 2 * y + 10 * z));

    expect(nearestStoredVoxel(stack, [5.4, 6.6, 3.4])).toEqual({
      value: 49,
      slice: 3,
      i: 55,
      j: 57,
      padding: false,
    });
    expect(nearestStoredVoxel(stack, [0, 0, 45])).toBeNull();
  });

  it('refuses slices of different orientation', () => {
    const slices = makeSlices(() => 0, [0, 1]);
    slices[1].rowCosines = [0, 1, 0];

    expect(() => buildSliceStack(slices)).toThrow('orientation');
  });
});

describe('curve', () => {
  it('measures a half circle to within 0.2 % and samples it evenly', () => {
    const { samples, curveLength } = sampleCurve(arch, 0.5);

    expect(Math.abs(curveLength - Math.PI * ARCH_RADIUS)).toBeLessThan(0.19);
    const gap = Math.hypot(
      samples[11].point[0] - samples[10].point[0],
      samples[11].point[1] - samples[10].point[1]
    );
    expect(gap).toBeCloseTo(0.5, 2);
  });

  it('ignores a point placed twice', () => {
    const { curveLength } = sampleCurve(
      [
        [0, 0, 0],
        [0, 0, 0],
        [3, 4, 0],
      ],
      1
    );

    expect(curveLength).toBeCloseTo(5, 6);
  });
});

describe('panoramic', () => {
  const stack = buildSliceStack(makeSlices(jaw));
  const rowOfHeight = (image, z: number) =>
    Math.round((image.topOffset - z) / image.pixelSpacing) * image.width;

  it('unrolls the arch: teeth at their height, nothing above or below', () => {
    const image = renderCurvedImage(stack, arch, panoramic);
    const middle = Math.floor(image.width / 2);

    expect(image.height).toBe(41);
    expect(image.values[rowOfHeight(image, 20) + middle]).toBeGreaterThan(950);
    expect(image.values[rowOfHeight(image, 35) + middle]).toBeCloseTo(0, 0);
    expect(image.values[rowOfHeight(image, 5) + middle]).toBeCloseTo(0, 0);
  });

  it('puts the patient right on the left, whichever end the curve was started from', () => {
    for (const points of [arch, [...arch].reverse()]) {
      const image = renderCurvedImage(stack, points, panoramic);
      const row = rowOfHeight(image, 20);

      expect(image.values[row + 3]).toBeGreaterThan(1900);
      expect(image.values[row + image.width - 4]).toBeLessThan(1100);
      expect(image.labels).toEqual({ left: 'R', right: 'L', top: 'H', bottom: 'F' });
    }
  });

  it('maps a pixel back to the patient position it shows', () => {
    const image = renderCurvedImage(stack, arch, panoramic);
    const world = worldAtPixel(image, Math.floor(image.width / 2), image.topOffset - 12);

    expect(world[0]).toBeCloseTo(0, 0);
    expect(world[1]).toBeCloseTo(-ARCH_RADIUS, 0);
    expect(world[2]).toBeCloseTo(12, 6);
  });

  it('keeps the brightest value of a thick slab with MIP and the mean with average', () => {
    // A thin bright wire 4 mm in front of the drawn line.
    const wire = buildSliceStack(makeSlices((x, y) => (y === -4 && Math.abs(x) < 20 ? 900 : 0)));
    const line: Vec3[] = [
      [-10, 0, 20],
      [10, 0, 20],
    ];
    const at = (thickness: number, projection: 'mip' | 'average') => {
      const image = renderCurvedImage(wire, line, { mode: 'panoramic', thickness, projection });
      return image.values[20 * image.width + 10];
    };

    expect(at(0, 'mip')).toBe(0);
    expect(at(10, 'mip')).toBe(900);
    expect(at(10, 'average')).toBeCloseTo(900 / 11, 3);
  });

  it('cuts across the arch at a chosen column', () => {
    const image = renderCurvedImage(stack, arch, panoramic);
    const cut = renderCrossSection(stack, image, Math.floor(image.width / 2), 10);
    const row = Math.round(image.topOffset - 20) * cut.width;

    expect(cut.width).toBe(21);
    expect(cut.values[row + 10]).toBeGreaterThan(950);
    expect(cut.values[row]).toBeCloseTo(0, 0);
    expect([cut.labels.left, cut.labels.right].sort()).toEqual(['A', 'P']);
  });
});

describe('very tall scan', () => {
  // 1.2 m of 1 mm pixels would be more rows than an image is allowed to have.
  const heights = Array.from({ length: 121 }, (_, k) => k * 10);
  const stack = buildSliceStack(makeSlices((x, y, z) => z, heights));
  const image = renderCurvedImage(
    stack,
    [
      [-20, 0, 0],
      [20, 0, 0],
    ],
    panoramic
  );

  it('keeps square pixels, and each row where it says it is', () => {
    expect(image.height).toBeLessThanOrEqual(900);
    // The bottom row is the bottom of the scan, not somewhere in the middle of it.
    expect(worldAtPixel(image, 0, image.height - 1)[2]).toBeCloseTo(0, 0);
    expect((image.height - 1) * image.pixelSpacing).toBeCloseTo(1200, 0);
    // The same pixel size sideways; the grid stops less than one pixel short of the curve end.
    const drawn = (image.width - 1) * image.pixelSpacing;
    expect(drawn).toBeGreaterThan(40 - image.pixelSpacing);
    expect(drawn).toBeLessThanOrEqual(40 + 1e-6);
    for (const row of [0, 300, image.height - 1]) {
      expect(image.values[row * image.width + 5]).toBeCloseTo(worldAtPixel(image, 5, row)[2], 1);
    }
  });
});

describe('straightened vessel', () => {
  // A 3 mm radius tube along a line climbing from one slice to another.
  const start: Vec3 = [-20, -10, 8];
  const end: Vec3 = [20, 10, 32];
  const direction = end.map((v, i) => v - start[i]);
  const size = Math.hypot(...direction);
  const tube = (x: number, y: number, z: number) => {
    const offset = [x - start[0], y - start[1], z - start[2]];
    const along = offset.reduce((sum, v, i) => sum + (v * direction[i]) / size, 0);
    const away = Math.sqrt(Math.max(0, offset.reduce((sum, v) => sum + v * v, 0) - along * along));
    return away <= 3 && along >= 0 && along <= size ? 300 : -100;
  };
  const stack = buildSliceStack(makeSlices(tube));
  const options: ReformatOptions = {
    mode: 'vessel',
    thickness: 0,
    projection: 'average',
    halfWidth: 10,
  };

  it('lays the tube straight along the middle row, at any rotation', () => {
    for (const rotation of [0, 45, 90]) {
      const image = renderCurvedImage(stack, [start, end], { ...options, rotation });
      const middle = Math.floor(image.height / 2);
      const column = Math.floor(image.width / 2);

      expect(image.curveLength).toBeCloseTo(size, 6);
      expect(image.values[middle * image.width + column]).toBeCloseTo(300, 0);
      expect(image.values[column]).toBeCloseTo(-100, 0);
    }
  });
});

describe('direction labels', () => {
  it('names the patient direction a vector points to most', () => {
    expect(directionLabel([1, 0.2, 0])).toBe('L');
    expect(directionLabel([-1, 0, 0])).toBe('R');
    expect(directionLabel([0, 1, 0])).toBe('P');
    expect(directionLabel([0, -1, 0])).toBe('A');
    expect(directionLabel([0, 0, 1])).toBe('H');
    expect(directionLabel([0, 0, -1])).toBe('F');
  });
});
