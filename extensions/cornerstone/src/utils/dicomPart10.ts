/**
 * The DICOM file inside a WADO-RS answer. The PACS sends it as the only part of a multipart
 * body: a boundary line and headers, an empty line, the file, the closing boundary. Azure
 * storage sends the bare file.
 */

/** The multipart headers before the file are a few hundred bytes. */
const MAX_PART_HEADER_BYTES = 4096;
/** 128 bytes preamble and the "DICM" mark. */
const PART10_PREFIX_BYTES = 132;

function indexOfCrlfCrlf(bytes: Uint8Array, limit: number): number {
  const end = Math.min(bytes.length - 3, limit);
  for (let i = 0; i < end; i += 1) {
    if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10) {
      return i;
    }
  }
  return -1;
}

function lastIndexOfBytes(bytes: Uint8Array, pattern: Uint8Array, minIndex: number): number {
  for (let i = bytes.length - pattern.length; i >= minIndex; i -= 1) {
    let match = true;
    for (let j = 0; j < pattern.length; j += 1) {
      if (bytes[i + j] !== pattern[j]) {
        match = false;
        break;
      }
    }
    if (match) {
      return i;
    }
  }
  return -1;
}

function latin1Decode(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 1) {
    text += String.fromCharCode(bytes[i]);
  }
  return text;
}

function latin1Encode(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    bytes[i] = text.charCodeAt(i) & 0xff;
  }
  return bytes;
}

function isDicomPart10(bytes: Uint8Array, offset: number): boolean {
  return (
    bytes.length > offset + PART10_PREFIX_BYTES &&
    bytes[offset + 128] === 0x44 && // D
    bytes[offset + 129] === 0x49 && // I
    bytes[offset + 130] === 0x43 && // C
    bytes[offset + 131] === 0x4d // M
  );
}

/**
 * Where the DICOM file starts in an answer that is still arriving: -1 while more bytes are
 * needed to tell, null when the answer is something else.
 */
function findDicomPart10Start(bytes: Uint8Array): number | null {
  if (isDicomPart10(bytes, 0)) {
    return 0;
  }
  const headerEnd = indexOfCrlfCrlf(bytes, MAX_PART_HEADER_BYTES);
  if (headerEnd !== -1 && bytes.length > headerEnd + 4 + PART10_PREFIX_BYTES) {
    return isDicomPart10(bytes, headerEnd + 4) ? headerEnd + 4 : null;
  }
  return bytes.length > MAX_PART_HEADER_BYTES + PART10_PREFIX_BYTES ? null : -1;
}

/** The DICOM file inside a single-part multipart response (or the raw body), else null. */
function extractDicomPart10(arrayBuffer: ArrayBuffer): ArrayBuffer | null {
  const bytes = new Uint8Array(arrayBuffer);

  if (isDicomPart10(bytes, 0)) {
    return arrayBuffer;
  }

  const headerEnd = indexOfCrlfCrlf(bytes, MAX_PART_HEADER_BYTES);
  if (headerEnd === -1 || !isDicomPart10(bytes, headerEnd + 4)) {
    return null;
  }

  const offset = headerEnd + 4;
  const boundary = latin1Decode(bytes.subarray(0, headerEnd))
    .split('\r\n')
    .find(line => line.startsWith('--'));
  const end = boundary ? lastIndexOfBytes(bytes, latin1Encode(`\r\n${boundary}`), offset) : -1;

  return arrayBuffer.slice(offset, end === -1 ? bytes.length : end);
}

export { extractDicomPart10, findDicomPart10Start };
