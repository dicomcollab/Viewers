/** @jest-environment node */
import { AnswerError } from './cloudErrors';
import { ImageBundleParser } from './imageBundleParser';
import { buildImageBundle } from './testImageBundle';

const image = (seed: number, size: number) =>
  Uint8Array.from({ length: size }, (_, i) => (seed + i * 7) % 256);

const parts = [
  { format: 1, bytes: image(1, 50) },
  { format: 0, bytes: new Uint8Array(0) },
  { format: 0, bytes: new Uint8Array(0) },
  { format: 2, bytes: image(2, 1) },
  { format: 1, bytes: image(3, 200) },
  { format: 0, bytes: new Uint8Array(0) },
];

function parse(answer: Uint8Array, chunkSize: number, count = parts.length, stated = 0) {
  const seen: { index: number; format: number; bytes: Uint8Array }[] = [];
  const parser = new ImageBundleParser(count, stated, (index, format, bytes) =>
    seen.push({ index, format, bytes })
  );
  for (let at = 0; at < answer.length; at += chunkSize) {
    parser.push(answer.slice(at, at + chunkSize));
  }
  return { parser, seen };
}

test.each([1, 3, 8, 57, 100, 10_000])('finds every image in pieces of %i bytes', chunkSize => {
  const answer = buildImageBundle(parts);
  const { parser, seen } = parse(answer, chunkSize, parts.length, answer.length);
  expect(seen).toEqual(parts.map((part, index) => ({ index, ...part })));
  expect(parser.isComplete).toBe(true);
});

test('gives an image as soon as its last byte is here, and says what comes next', () => {
  const answer = buildImageBundle(parts);
  const table = 8 + 8 * parts.length;
  const seen: number[] = [];
  const parser = new ImageBundleParser(parts.length, 0, index => seen.push(index));
  parser.push(answer.slice(0, table - 1));
  expect(parser.arriving).toBe(-1);
  parser.push(answer.slice(table - 1, table + 49));
  expect(seen).toEqual([]);
  expect(parser).toMatchObject({ arriving: 0, loaded: 49, size: 50 });
  parser.push(answer.slice(table + 49, table + 50));
  expect(seen).toEqual([0, 1, 2]);
  expect(parser.arriving).toBe(3);
  expect(parser.isComplete).toBe(false);
});

test('a bundle in which no image was given is complete with its table', () => {
  const none = [0, 0, 0].map(format => ({ format, bytes: new Uint8Array(0) }));
  const { parser, seen } = parse(buildImageBundle(none), 1000, 3);
  expect(seen.map(({ format }) => format)).toEqual([0, 0, 0]);
  expect(parser.isComplete).toBe(true);
});

test('every image has its own memory, so one can be freed without the others', () => {
  const { seen } = parse(buildImageBundle(parts), 10_000);
  expect(seen.map(({ bytes }) => bytes.buffer.byteLength)).toEqual([50, 0, 0, 1, 200, 0]);
});

test.each([
  ['a web page', new TextEncoder().encode('<p>Please sign in again</p>'.repeat(9))],
  ['a bundle with another number of images', buildImageBundle(parts.slice(0, 5))],
  ['an answer that goes on after the last image', Uint8Array.of(...buildImageBundle(parts), 7)],
])('refuses %s', (_, answer) => {
  expect(() => parse(answer, 1000)).toThrow(AnswerError);
});

test('refuses an answer that has another size than its table says', () => {
  const answer = buildImageBundle(parts);
  expect(() => parse(answer, 1000, parts.length, answer.length + 1)).toThrow(AnswerError);
});
