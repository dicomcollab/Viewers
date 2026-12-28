/** Builds the answer of the PACS for several images (ImageBundle.cs), for the unit tests here. */
export function buildImageBundle(parts: { format: number; bytes: Uint8Array }[]): Uint8Array {
  const tableBytes = 8 + 8 * parts.length;
  const answer = new Uint8Array(parts.reduce((sum, { bytes }) => sum + bytes.length, tableBytes));
  const view = new DataView(answer.buffer);
  answer.set(new TextEncoder().encode('MPB1'));
  view.setUint32(4, parts.length, true);

  let offset = tableBytes;
  parts.forEach(({ format, bytes }, i) => {
    view.setUint32(8 + 8 * i, format, true);
    view.setUint32(12 + 8 * i, bytes.length, true);
    answer.set(bytes, offset);
    offset += bytes.length;
  });
  return answer;
}
