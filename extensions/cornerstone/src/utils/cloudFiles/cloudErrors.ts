/**
 * released: another study was opened, or the tab gave its memory back. network: neither storage
 * nor PACS could be reached. refused: the PACS does not give this file. layout: the file is in
 * memory, but only the image loader's own parser can read it.
 */
export type CloudFileErrorKind = 'released' | 'network' | 'refused' | 'layout';

/** Why an image of a cloud study did not arrive. */
export class CloudFileError extends Error {
  constructor(
    public readonly kind: CloudFileErrorKind,
    message: string
  ) {
    super(message);
  }
}

export class MemoryFullError extends Error {}

/** The server sent nothing for too long. */
export class NoDataError extends Error {}

/** The server answered, but not with what was asked for. */
export class AnswerError extends Error {
  constructor(
    public readonly status: number,
    message = `HTTP ${status}`
  ) {
    super(message);
  }
}
