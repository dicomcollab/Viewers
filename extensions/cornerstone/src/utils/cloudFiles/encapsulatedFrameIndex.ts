import dicomParser from 'dicom-parser';

/**
 * Finds the frames of a compressed DICOM file while the file is still downloading, so an
 * ultrasound clip shows its first picture after the first few hundred KB instead of after
 * the whole 10-25 MB.
 *
 * Compressed pixel data is a list of items (DICOM PS3.5 A.4): the Basic Offset Table (often
 * empty), the fragments, a delimiter. A frame is complete once all of its fragments arrived.
 * A file laid out in any other way ends as `unsupported`: the caller then reads it with the
 * image loader's own parser when the download is finished.
 */

type ByteRange = [start: number, end: number];

export type FrameIndexState = 'header' | 'items' | 'done' | 'unsupported';

const PIXEL_DATA = 'x7fe00010';
const RLE_LOSSLESS = '1.2.840.10008.1.2.5';

const ITEM_GROUP = 0xfffe;
const ITEM = 0xe000;
const SEQUENCE_DELIMITER = 0xe0dd;
const ITEM_HEADER_BYTES = 8;
const UNDEFINED_LENGTH = 0xffffffff;

/** Bytes to wait for before the file header is read, then this much more after each miss. */
const FIRST_HEADER_BYTES = 4096;
const HEADER_RETRY_GROWTH = 1.5;

class EncapsulatedFrameIndex {
  /** Known once the state is past `header`. */
  public transferSyntaxUID = '';
  public numberOfFrames = 0;

  private _state: FrameIndexState = 'header';
  private headerBytesNeeded = FIRST_HEADER_BYTES;
  /** Where the next item header starts. */
  private position = 0;
  /** Start of the first fragment item: offset 0 of the Basic Offset Table. -1 until it was read. */
  private firstFragment = -1;
  private frameOffsets: number[] | null = null;
  private frames: ByteRange[][] = [];
  /** Fragments of the frame that is still arriving. */
  private openFrame: ByteRange[] = [];

  public get state(): FrameIndexState {
    return this._state;
  }

  /** Frames that arrived completely. They come in order, so frames 0..n-1 are readable. */
  public get completeFrames(): number {
    return this.frames.length;
  }

  /** `data`: every byte of the file received so far. Returns the number of complete frames. */
  public update(data: Uint8Array): number {
    if (this._state === 'header') {
      this.readHeader(data);
    }
    if (this._state === 'items') {
      this.readItems(data);
    }
    return this.frames.length;
  }

  /** The download is finished. True when every frame of the file was found. */
  public finish(data: Uint8Array): boolean {
    this.headerBytesNeeded = 0;
    this.update(data);

    // Some writers leave out the delimiter after the last fragment.
    if (this._state === 'items' && this.position >= data.length) {
      this.closeFrame();
      this.settle();
    }
    if (this._state !== 'done') {
      this._state = 'unsupported';
    }
    return this._state === 'done';
  }

  /** A copy of the frame's compressed bytes (safe to hand to a decode worker), or null. */
  public getFrame(data: Uint8Array, frameIndex: number): Uint8Array | null {
    const ranges = this.frames[frameIndex];
    if (!ranges) {
      return null;
    }
    if (ranges.length === 1) {
      return data.slice(ranges[0][0], ranges[0][1]);
    }

    const frame = new Uint8Array(ranges.reduce((sum, [start, end]) => sum + end - start, 0));
    let offset = 0;
    ranges.forEach(([start, end]) => {
      frame.set(data.subarray(start, end), offset);
      offset += end - start;
    });
    return frame;
  }

  private readHeader(data: Uint8Array): void {
    if (data.length < this.headerBytesNeeded) {
      return;
    }
    this.headerBytesNeeded = Math.ceil(data.length * HEADER_RETRY_GROWTH);

    let dataSet;
    try {
      dataSet = dicomParser.parseDicom(data, { untilTag: PIXEL_DATA });
    } catch {
      return; // The header goes on after the bytes received so far.
    }

    const pixelData = dataSet.elements[PIXEL_DATA];
    if (!pixelData) {
      return;
    }
    if (!pixelData.hadUndefinedLength) {
      this._state = 'unsupported';
      return;
    }

    this.transferSyntaxUID = dataSet.string('x00020010') ?? '';
    this.numberOfFrames = dataSet.intString('x00280008') || 1;
    this.position = pixelData.dataOffset;
    this._state = 'items';
  }

  private readItems(data: Uint8Array): void {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

    while (this._state === 'items' && this.position + ITEM_HEADER_BYTES <= data.length) {
      const group = view.getUint16(this.position, true);
      const element = view.getUint16(this.position + 2, true);
      const length = view.getUint32(this.position + 4, true);

      if (group === ITEM_GROUP && element === SEQUENCE_DELIMITER && this.firstFragment >= 0) {
        this.closeFrame();
        this.settle();
        return;
      }
      if (group !== ITEM_GROUP || element !== ITEM || length === UNDEFINED_LENGTH) {
        this._state = 'unsupported';
        return;
      }

      const start = this.position + ITEM_HEADER_BYTES;
      const end = start + length;

      if (this.firstFragment < 0) {
        if (end > data.length) {
          return;
        }
        this.readOffsetTable(view, start, length);
        this.firstFragment = end;
        this.position = end;
        continue;
      }

      // The first two bytes tell whether a new frame starts here.
      if (length >= 2 && start + 2 > data.length) {
        return;
      }
      if (this.startsFrame(data, start)) {
        this.closeFrame();
      } else if (!this.openFrame.length) {
        this._state = 'unsupported';
      }
      if (this._state !== 'items' || end > data.length) {
        return;
      }

      this.openFrame.push([start, end]);
      this.position = end;
      if (this.endsFrame(data, start, end)) {
        this.closeFrame();
      }
    }
  }

  /** Used only when it fits the file: one entry per frame, going up from 0. */
  private readOffsetTable(view: DataView, start: number, length: number): void {
    if (length !== this.numberOfFrames * 4) {
      return;
    }
    const offsets: number[] = [];
    for (let i = 0; i < this.numberOfFrames; i += 1) {
      offsets.push(view.getUint32(start + i * 4, true));
    }
    if (offsets.every((offset, i) => (i === 0 ? offset === 0 : offset > offsets[i - 1]))) {
      this.frameOffsets = offsets;
    }
  }

  private startsFrame(data: Uint8Array, start: number): boolean {
    if (this.numberOfFrames === 1) {
      return !this.openFrame.length;
    }
    if (this.frameOffsets) {
      const next = this.frames.length + (this.openFrame.length ? 1 : 0);
      return this.frameOffsets[next] === this.position - this.firstFragment;
    }
    // RLE: one fragment per frame. JPEG family: a frame starts with SOI (FFD8) or SOC (FF4F).
    return (
      this.transferSyntaxUID === RLE_LOSSLESS ||
      (data[start] === 0xff && (data[start + 1] === 0xd8 || data[start + 1] === 0x4f))
    );
  }

  /** True when the frame is known to be complete without looking at the next item. */
  private endsFrame(data: Uint8Array, start: number, end: number): boolean {
    if (this.numberOfFrames === 1) {
      return false;
    }
    if (this.frameOffsets) {
      return this.frameOffsets[this.frames.length + 1] === end - this.firstFragment;
    }
    if (this.transferSyntaxUID === RLE_LOSSLESS) {
      return true;
    }
    // EOI / EOC (FFD9) never occurs inside JPEG data. One padding byte makes the length even.
    const isEndMarkerAt = (at: number) => at >= start && data[at] === 0xff && data[at + 1] === 0xd9;
    return isEndMarkerAt(end - 2) || (data[end - 1] === 0 && isEndMarkerAt(end - 3));
  }

  private closeFrame(): void {
    if (!this.openFrame.length) {
      return;
    }
    this.frames.push(this.openFrame);
    this.openFrame = [];
    if (this.frames.length > this.numberOfFrames) {
      this._state = 'unsupported';
    }
  }

  private settle(): void {
    if (this._state === 'items') {
      this._state = this.frames.length === this.numberOfFrames ? 'done' : 'unsupported';
    }
  }
}

export { EncapsulatedFrameIndex };
