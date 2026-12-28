import { AnswerError } from './cloudErrors';

/** What the bytes of an image are. The PACS decides these numbers (ImageBundle.cs). */
export const IMAGE_FORMAT = {
  /** The PACS does not give this image in a bundle. */
  NOT_GIVEN: 0,
  JPEG_LS_LOSSLESS: 1,
  JPEG_PREVIEW: 2,
};

const MAGIC = 'MPB1';
const HEADER_BYTES = 8;
const ENTRY_BYTES = 8;
const EMPTY = new Uint8Array(0);

type ImagePart = { format: number; size: number };

/**
 * Cuts the answer of the PACS into its images while it is still arriving: "MPB1", the number of
 * images, format and size of every image, then the images in the order of the request. All numbers
 * are 4 bytes, little endian.
 */
export class ImageBundleParser {
  /** The image whose bytes come next; -1 until the table has arrived. */
  public arriving = -1;
  /** How much of that image is here, and its size. */
  public loaded = 0;
  private buffer: Uint8Array;
  private parts: ImagePart[] = [];

  constructor(
    private readonly imageCount: number,
    /** Size of the answer as the server stated it, 0 when unknown. */
    private readonly statedSize: number,
    private readonly onImage: (index: number, format: number, bytes: Uint8Array) => void
  ) {
    this.buffer = new Uint8Array(HEADER_BYTES + ENTRY_BYTES * imageCount);
  }

  get size(): number {
    return this.buffer.length;
  }

  get isComplete(): boolean {
    return this.arriving === this.imageCount;
  }

  public push(chunk: Uint8Array): void {
    let rest = chunk;
    while (rest.length) {
      if (this.isComplete) {
        throw new AnswerError(200, 'the bundle is longer than its table says');
      }
      const part = rest.subarray(0, this.buffer.length - this.loaded);
      this.buffer.set(part, this.loaded);
      this.loaded += part.length;
      rest = rest.subarray(part.length);
      if (this.loaded === this.buffer.length) {
        this.finishPart();
      }
    }
  }

  /** The table or an image is complete: get ready for the next image that has bytes. */
  private finishPart(): void {
    if (this.arriving === -1) {
      this.readTable();
    } else {
      this.onImage(this.arriving, this.parts[this.arriving].format, this.buffer);
    }
    this.arriving += 1;
    while (!this.isComplete && !this.parts[this.arriving].size) {
      this.onImage(this.arriving, IMAGE_FORMAT.NOT_GIVEN, EMPTY);
      this.arriving += 1;
    }
    this.buffer = this.isComplete ? EMPTY : new Uint8Array(this.parts[this.arriving].size);
    this.loaded = 0;
  }

  private readTable(): void {
    const table = this.buffer;
    const view = new DataView(table.buffer);
    const magic = String.fromCharCode(...table.subarray(0, MAGIC.length));
    if (magic !== MAGIC || view.getUint32(4, true) !== this.imageCount) {
      throw new AnswerError(200, 'the answer is not an image bundle');
    }

    this.parts = Array.from({ length: this.imageCount }, (_, i) => ({
      format: view.getUint32(HEADER_BYTES + ENTRY_BYTES * i, true),
      size: view.getUint32(HEADER_BYTES + ENTRY_BYTES * i + 4, true),
    }));
    const size = this.parts.reduce((sum, part) => sum + part.size, table.length);
    if (this.statedSize && this.statedSize !== size) {
      throw new AnswerError(200, 'the bundle does not have the size its table says');
    }
  }
}
