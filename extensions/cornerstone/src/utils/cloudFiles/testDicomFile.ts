/** Builds small DICOM files in memory for the unit tests in this folder. Holds no patient data. */

export const JPEG_BASELINE = '1.2.840.10008.1.2.4.50';
export const RLE_LOSSLESS = '1.2.840.10008.1.2.5';
const EXPLICIT_LITTLE_ENDIAN = '1.2.840.10008.1.2.1';

type DicomFileOptions = {
  /** Fragments of each frame. */
  frames: Uint8Array[][];
  numberOfFrames?: number;
  transferSyntaxUID?: string;
  offsetTable?: 'none' | 'correct' | 'zeros' | 'wrong';
  delimiter?: boolean;
  extraHeaderBytes?: number;
  compressed?: boolean;
};

const text = (value: string) => Uint8Array.from(value, char => char.charCodeAt(0));

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  parts.forEach(part => {
    out.set(part, offset);
    offset += part.length;
  });
  return out;
}

const even = (value: Uint8Array) => (value.length % 2 ? concat([value, new Uint8Array(1)]) : value);

function numbers(...values: [value: number, bytes: 2 | 4][]): Uint8Array {
  const out = new Uint8Array(values.reduce((sum, [, bytes]) => sum + bytes, 0));
  const view = new DataView(out.buffer);
  let offset = 0;
  values.forEach(([value, bytes]) => {
    if (bytes === 2) {
      view.setUint16(offset, value, true);
    } else {
      view.setUint32(offset, value, true);
    }
    offset += bytes;
  });
  return out;
}

function element(group: number, tag: number, vr: string, value: Uint8Array): Uint8Array {
  const padded = even(value);
  const isLong = ['OB', 'OW', 'UN', 'SQ', 'UT'].includes(vr);
  return concat([
    numbers([group, 2], [tag, 2]),
    text(vr),
    isLong ? numbers([0, 2], [padded.length, 4]) : numbers([padded.length, 2]),
    padded,
  ]);
}

const item = (value: Uint8Array) =>
  concat([numbers([0xfffe, 2], [0xe000, 2], [value.length, 4]), value]);

/** SOI, `size` bytes that are never a marker, EOI. */
export function jpegFrame(seed: number, size: number): Uint8Array {
  const body = Uint8Array.from({ length: size }, (_, i) => (seed * 31 + i * 7) % 251);
  return concat([Uint8Array.of(0xff, 0xd8), body, Uint8Array.of(0xff, 0xd9)]);
}

export function buildDicomFile({
  frames,
  numberOfFrames = frames.length,
  transferSyntaxUID = JPEG_BASELINE,
  offsetTable = 'none',
  delimiter = true,
  extraHeaderBytes = 0,
  compressed = true,
}: DicomFileOptions): Uint8Array {
  const syntax = element(
    0x0002,
    0x0010,
    'UI',
    text(compressed ? transferSyntaxUID : EXPLICIT_LITTLE_ENDIAN)
  );
  const header = [
    new Uint8Array(128),
    text('DICM'),
    element(0x0002, 0x0000, 'UL', numbers([syntax.length, 4])),
    syntax,
    ...(extraHeaderBytes ? [element(0x0009, 0x1001, 'OB', new Uint8Array(extraHeaderBytes))] : []),
    element(0x0028, 0x0008, 'IS', text(String(numberOfFrames))),
  ];

  if (!compressed) {
    return concat([...header, element(0x7fe0, 0x0010, 'OW', concat(frames.flat()))]);
  }

  const items = frames.map(fragments => fragments.map(fragment => item(even(fragment))));
  const offsets: number[] = [];
  items.reduce((offset, frameItems) => {
    offsets.push(offset);
    return offset + frameItems.reduce((sum, bytes) => sum + bytes.length, 0);
  }, 0);

  const table = {
    none: [],
    correct: offsets,
    zeros: offsets.map(() => 0),
    wrong: offsets.map((offset, i) => (i ? offset + 2 : 0)),
  }[offsetTable];

  return concat([
    ...header,
    numbers([0x7fe0, 2], [0x0010, 2]),
    text('OB'),
    numbers([0, 2], [0xffffffff, 4]),
    item(concat(table.map(offset => numbers([offset, 4])))),
    ...items.flat(),
    ...(delimiter ? [numbers([0xfffe, 2], [0xe0dd, 2], [0, 4])] : []),
  ]);
}
