import {
  getCinePlayhead,
  setCinePlayhead,
  subscribeCinePlayhead,
  subscribeCinePlayheadDisplay,
} from './cinePlayheadStore';

type Call = [viewportId: string, index: number | undefined];

let everyFrame: Call[] = [];
let display: Call[] = [];
let unsubscribe: (() => void)[] = [];

const at = (index: number) => ({ index, total: 90 }) as Parameters<typeof setCinePlayhead>[1];

beforeEach(() => {
  jest.useFakeTimers();
  everyFrame = [];
  display = [];
  unsubscribe = [
    subscribeCinePlayhead((id, playhead) => everyFrame.push([id, playhead?.index])),
    subscribeCinePlayheadDisplay((id, playhead) => display.push([id, playhead?.index])),
  ];
});

afterEach(() => {
  setCinePlayhead('a', null);
  setCinePlayhead('b', null);
  unsubscribe.forEach(stop => stop());
  jest.useRealTimers();
});

test('frame counters hear ten times per second, all viewports together, the latest frame', () => {
  setCinePlayhead('a', at(1));
  setCinePlayhead('b', at(5));
  jest.advanceTimersByTime(50);
  setCinePlayhead('a', at(2));
  setCinePlayhead('a', at(3));
  expect(everyFrame).toHaveLength(4);
  expect(display).toEqual([]);

  jest.advanceTimersByTime(50);
  expect(display).toEqual([
    ['a', 3],
    ['b', 5],
  ]);
  expect(getCinePlayhead('a')?.index).toBe(3);

  jest.advanceTimersByTime(1000);
  expect(display).toHaveLength(2);
});

test('a clip that stops is reported at once and not again', () => {
  setCinePlayhead('a', at(1));
  setCinePlayhead('b', at(5));
  setCinePlayhead('a', null);
  expect(display).toEqual([['a', undefined]]);

  jest.advanceTimersByTime(1000);
  expect(display).toEqual([
    ['a', undefined],
    ['b', 5],
  ]);
});

test('nobody hears anything after leaving', () => {
  setCinePlayhead('a', at(1));
  unsubscribe.forEach(stop => stop());
  jest.advanceTimersByTime(1000);
  expect(display).toEqual([]);
});
