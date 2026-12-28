import { EncapsulatedFrameIndex } from './encapsulatedFrameIndex';
import { buildDicomFile, jpegFrame, JPEG_BASELINE, RLE_LOSSLESS } from './testDicomFile';

/** Real files have a header of several KB; frames are looked for once 4 KB have arrived. */
const extraHeaderBytes = 5000;

/** Feeds the file in pieces, as a download does, and returns the frame count after each piece. */
function feed(index: EncapsulatedFrameIndex, file: Uint8Array, pieceSize: number): number[] {
  const counts: number[] = [];
  for (let received = pieceSize; received < file.length + pieceSize; received += pieceSize) {
    counts.push(index.update(file.subarray(0, Math.min(received, file.length))));
  }
  return counts;
}

describe('EncapsulatedFrameIndex', () => {
  const frames = [jpegFrame(1, 300), jpegFrame(2, 501), jpegFrame(3, 40), jpegFrame(4, 700)];

  it.each([1, 7, 64, 333, 100000])(
    'finds every frame of a clip that arrives in pieces of %i bytes',
    pieceSize => {
      const file = buildDicomFile({ frames: frames.map(frame => [frame]), extraHeaderBytes });
      const index = new EncapsulatedFrameIndex();

      feed(index, file, pieceSize);

      expect(index.state).toBe('done');
      expect(index.finish(file)).toBe(true);
      expect(index.numberOfFrames).toBe(4);
      expect(index.transferSyntaxUID).toBe(JPEG_BASELINE);
      frames.forEach((frame, i) => {
        expect(Array.from(index.getFrame(file, i)).slice(0, frame.length)).toEqual(
          Array.from(frame)
        );
      });
    }
  );

  it('gives a frame as soon as its last byte arrived, before the next frame starts', () => {
    const file = buildDicomFile({ frames: frames.map(frame => [frame]), extraHeaderBytes });
    const index = new EncapsulatedFrameIndex();
    const itemBytes = (frame: Uint8Array) => 8 + frame.length + (frame.length % 2);
    const delimiterBytes = 8;
    const secondItem =
      file.length - delimiterBytes - frames.slice(1).reduce((sum, f) => sum + itemBytes(f), 0);

    expect(index.update(file.subarray(0, secondItem - 1))).toBe(0);
    expect(index.update(file.subarray(0, secondItem))).toBe(1);
    expect(index.getFrame(file, 1)).toBeNull();
  });

  it('uses the offset table for frames split over several fragments', () => {
    const split = frames.map(frame => [frame.subarray(0, 20), frame.subarray(20)]);
    const file = buildDicomFile({ frames: split, offsetTable: 'correct', extraHeaderBytes });
    const index = new EncapsulatedFrameIndex();

    feed(index, file, 97);

    expect(index.finish(file)).toBe(true);
    expect(index.completeFrames).toBe(4);
    expect(Array.from(index.getFrame(file, 1)).slice(0, frames[1].length)).toEqual(
      Array.from(frames[1])
    );
  });

  it('finds split frames without an offset table from the JPEG markers', () => {
    const split = frames.map(frame => [frame.subarray(0, 20), frame.subarray(20)]);
    const file = buildDicomFile({ frames: split, extraHeaderBytes });
    const index = new EncapsulatedFrameIndex();

    feed(index, file, 50);

    expect(index.finish(file)).toBe(true);
    expect(Array.from(index.getFrame(file, 3))).toEqual(Array.from(frames[3]));
  });

  it('does not trust an offset table filled with zeros', () => {
    const file = buildDicomFile({
      frames: frames.map(frame => [frame]),
      offsetTable: 'zeros',
      extraHeaderBytes,
    });
    const index = new EncapsulatedFrameIndex();

    expect(index.finish(file)).toBe(true);
    expect(index.completeFrames).toBe(4);
  });

  it('joins all fragments of a single image', () => {
    const image = jpegFrame(9, 900);
    const file = buildDicomFile({
      frames: [[image.subarray(0, 300), image.subarray(300, 600), image.subarray(600)]],
      extraHeaderBytes,
    });
    const index = new EncapsulatedFrameIndex();

    feed(index, file, 128);

    expect(index.finish(file)).toBe(true);
    expect(Array.from(index.getFrame(file, 0))).toEqual(Array.from(image));
  });

  it('takes one fragment per frame for RLE', () => {
    const rle = [new Uint8Array(64).fill(1), new Uint8Array(80).fill(2)];
    const file = buildDicomFile({
      frames: rle.map(frame => [frame]),
      transferSyntaxUID: RLE_LOSSLESS,
      extraHeaderBytes,
    });
    const index = new EncapsulatedFrameIndex();

    feed(index, file, 33);

    expect(index.finish(file)).toBe(true);
    expect(Array.from(index.getFrame(file, 1))).toEqual(Array.from(rle[1]));
  });

  it('accepts a missing delimiter at the end of the file', () => {
    const file = buildDicomFile({
      frames: frames.map(frame => [frame]),
      delimiter: false,
      extraHeaderBytes,
    });
    const index = new EncapsulatedFrameIndex();

    feed(index, file, 200);

    expect(index.finish(file)).toBe(true);
    expect(index.completeFrames).toBe(4);
  });

  it('reads a file header longer than the first pieces', () => {
    const file = buildDicomFile({ frames: frames.map(frame => [frame]), extraHeaderBytes: 60000 });
    const index = new EncapsulatedFrameIndex();
    const counts = feed(index, file, 1000);

    expect(counts[counts.length - 1]).toBe(4);
    expect(index.finish(file)).toBe(true);
  });

  it.each([
    ['fewer frames than the header says', { numberOfFrames: 6 }],
    ['more frames than the header says', { numberOfFrames: 2 }],
    ['an offset table that does not match', { offsetTable: 'wrong' as const }],
    [
      'frames that do not start like a JPEG',
      { frames: [[new Uint8Array(50)], [new Uint8Array(60)]] },
    ],
    ['uncompressed pixel data', { compressed: false }],
  ])('reports %s as unsupported', (_name, options) => {
    const file = buildDicomFile({
      frames: frames.map(frame => [frame]),
      extraHeaderBytes,
      ...options,
    });
    const index = new EncapsulatedFrameIndex();

    feed(index, file, 100);

    expect(index.finish(file)).toBe(false);
    expect(index.state).toBe('unsupported');
  });

  it('reports a cut-off file as unsupported', () => {
    const file = buildDicomFile({ frames: frames.map(frame => [frame]) });
    const cut = file.subarray(0, file.length - 300);
    const index = new EncapsulatedFrameIndex();

    feed(index, cut, 100);

    expect(index.finish(cut)).toBe(false);
  });

  it('reports something that is not DICOM as unsupported', () => {
    const page = new Uint8Array(9000).fill(60);
    const index = new EncapsulatedFrameIndex();

    feed(index, page, 500);

    expect(index.finish(page)).toBe(false);
  });
});
