/** @jest-environment node */
import { configureBundledImages, getBundledImage } from './bundledImages';
import { configureCloudMemory, getUsedCloudMemory } from './cloudMemory';
import {
  configureImageBundles,
  getImageBundleStats,
  isBundledImageDownloaded,
  prepareImageBundles,
  requestBundledImage,
  resetImageBundles,
  setBackgroundImages,
  setBundledImagesListener,
} from './imageBundleStore';
import { buildImageBundle } from './testImageBundle';

let mockStacks: { imageIds: string[]; index: number }[] = [];
let mockInstances: Record<string, Record<string, unknown>> = {};
let mockDecoded: string[] = [];
let mockOpenStudies: string[] = [];
let mockIsInitialPhase = false;
let mockPhaseListener: () => void;
let mockMemoryListener: (state: { behindOtherViewer: boolean }) => void;
const mockRelieveMemory = jest.fn();

jest.mock('@cornerstonejs/core', () => ({
  Enums: { Events: { STACK_VIEWPORT_SCROLL: 'scroll', STACK_NEW_IMAGE: 'new image' } },
  cache: { isLoaded: (imageId: string) => mockDecoded.includes(imageId) },
  metaData: {
    get: (_type: string, imageId: string) => {
      const [, study, series, sop] =
        /studies\/(\w+)\/series\/(\w+)\/instances\/(\w+)/.exec(imageId) ?? [];
      return {
        StudyInstanceUID: study,
        SeriesInstanceUID: series,
        SOPInstanceUID: sop,
        TransferSyntaxUID: '1.2.840.10008.1.2.1',
        PhotometricInterpretation: 'MONOCHROME2',
        SamplesPerPixel: 1,
        BitsAllocated: 16,
        PixelRepresentation: 1,
        Rows: 512,
        Columns: 512,
        ...mockInstances[series],
        ...mockInstances[sop],
      };
    },
  },
}));
jest.mock('../dataSetCacheBudget', () => ({
  getFilePrefix: (imageId: string) => imageId.replace(/^[a-z-]+:|\/frames\/1$/g, ''),
  getStacksOnScreen: () => mockStacks,
}));
jest.mock('../memoryPressure', () => ({
  isOutOfMemoryError: (error: Error) => /allocation failed/.test(error?.message),
  relieveMemoryPressure: (reason: string) => mockRelieveMemory(reason),
  subscribeMemoryState: (listener: typeof mockMemoryListener) => {
    mockMemoryListener = listener;
  },
}));
jest.mock('../viewportDemandCoordinator', () => ({
  isInitialFramesPhase: () => mockIsInitialPhase,
  subscribeInitialFramesPhase: (listener: () => void) => {
    mockPhaseListener = listener;
  },
}));
jest.mock('./studyFileLinks', () => ({ getOpenStudyUids: () => mockOpenStudies }));

const MB = 1024 * 1024;
let pacsNumber = 0;
let source = { imageBundles: true, wadoRoot: '' };

const settle = () => jest.advanceTimersByTimeAsync(0);
const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);

/** What the PACS gives for an image: by default 1,000 bytes that differ per image. */
let packed: Record<string, { format: number; bytes: Uint8Array }> = {};
let packedSize = 1000;
function getPacked(sop: string) {
  const byte = sop.split('').reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 251, 7);
  packed[sop] ??= { format: 1, bytes: new Uint8Array(packedSize).fill(byte) };
  return packed[sop];
}
const NOT_GIVEN = { format: 0, bytes: new Uint8Array(0) };

/** Cornerstone tells its tiles where the doctor scrolls to; the store listens once, for all tests. */
const page = new EventTarget();
Object.assign(globalThis, { document: page });

/** One request for a bundle. The test decides when and how much the PACS answers. */
class FakeBundle {
  public isAborted = false;
  public isEnded = false;
  public body: { preview: boolean; onScreen: boolean; images: Record<string, unknown>[] };
  private answer: Uint8Array;
  private sent = 0;
  private chunks: Uint8Array[] = [];
  private error: unknown = null;
  private wake: () => void = () => {};

  constructor(
    public url: string,
    public init: RequestInit & { priority: string }
  ) {
    this.body = JSON.parse(init.body as string);
    this.answer = buildImageBundle(this.sops.map(getPacked));
    init.signal?.addEventListener('abort', () => {
      this.isAborted = true;
      this.drop(init.signal.reason);
    });
  }

  get sops() {
    return this.body.images.map(image => image.sopInstanceUid as string);
  }

  get size() {
    return this.answer.length;
  }

  async send(bytes: number) {
    this.chunks.push(this.answer.slice(this.sent, this.sent + bytes));
    this.sent = Math.min(this.answer.length, this.sent + bytes);
    this.isEnded = this.sent === this.answer.length;
    this.wake();
    await settle();
  }

  /** The next images, whole. */
  async sendImages(count: number) {
    const table = 8 + 8 * this.sops.length;
    let end = table;
    for (const sop of this.sops) {
      if (end > Math.max(this.sent, table - 1) && count-- <= 0) {
        break;
      }
      end += getPacked(sop).bytes.length;
    }
    await this.send(end - this.sent);
  }

  async sendRest() {
    await this.send(this.answer.length - this.sent);
    await this.close();
  }

  async close() {
    this.isEnded = true;
    this.wake();
    await settle();
  }

  async drop(error: unknown = new TypeError('network error')) {
    this.error = error;
    this.wake();
    await settle();
  }

  async read(): Promise<{ done: boolean; value?: Uint8Array }> {
    while (!this.chunks.length && !this.error && !this.isEnded) {
      await new Promise<void>(resolve => {
        this.wake = resolve;
      });
    }
    if (this.error) {
      throw this.error;
    }
    return this.chunks.length ? { done: false, value: this.chunks.shift() } : { done: true };
  }
}

let bundles: FakeBundle[] = [];
let status = 200;
let isOffline = false;
let events: Record<string, unknown>[] = [];
let reports: string[] = [];

/** The bundles that are still running, as lists like "a1 a2 a3". */
const running = () =>
  bundles.filter(({ isAborted, isEnded }) => !isAborted && !isEnded).map(b => b.sops.join(' '));
const latest = () => bundles[bundles.length - 1];
const report = (what: string) => (keys: string[]) =>
  reports.push(`${what} ${keys.map(key => key.split('/').pop()).join(' ')}`);

const idOf = (sop: string, study = 'st') =>
  `wadors:${source.wadoRoot}/studies/${study}/series/${sop.replace(/\d+$/, '')}/instances/${sop}/frames/1`;
/** The image ids of a series: a1, a2, a3 ... */
const series = (name: string, count: number) =>
  Array.from({ length: count }, (_, i) => idOf(`${name}${i + 1}`));
const range = (name: string, from: number, to: number) =>
  Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => name + (from + (to < from ? -i : i)));

const show = (...stacks: [string[], number][]) => {
  mockStacks = stacks.map(([imageIds, number]) => ({ imageIds, index: number - 1 }));
};
const prefetch = (imageIds: string[]) => setBackgroundImages(imageIds.map(getBundledImage));

/** The result of a request, readable without waiting for it. */
function ask(sop: string, onScreen = true, imageId = idOf(sop)) {
  const result: { bytes?: Uint8Array; error?: { kind: string } } = {};
  requestBundledImage(getBundledImage(imageId), {
    onScreen,
    tileImageId: onScreen ? imageId : '',
  }).then(
    bytes => {
      result.bytes = bytes;
    },
    error => {
      result.error = error;
    }
  );
  return result;
}

beforeEach(async () => {
  jest.useFakeTimers({ now: 1_000_000 });
  pacsNumber += 1;
  source = { imageBundles: true, wadoRoot: `https://pacs${pacsNumber}.test/api` };
  mockStacks = [];
  mockInstances = {};
  mockDecoded = [];
  mockOpenStudies = [];
  mockIsInitialPhase = false;
  packed = {};
  packedSize = 1000;
  bundles = [];
  status = 200;
  isOffline = false;
  events = [];
  reports = [];

  const viewerWindow = new EventTarget();
  viewerWindow.addEventListener('ohif:dicom-loader-xhr', event => {
    events.push((event as CustomEvent).detail);
  });
  Object.assign(globalThis, { window: viewerWindow });
  jest.spyOn(console, 'warn').mockImplementation(() => {});

  globalThis.fetch = jest.fn(async (url: string, init: FakeBundle['init']) => {
    const call = new FakeBundle(url, init);
    bundles.push(call);
    if (isOffline) {
      throw new TypeError('Failed to fetch');
    }
    return {
      ok: status === 200,
      status,
      headers: { get: () => String(call.size) },
      body: { getReader: () => call },
      arrayBuffer: async () => new ArrayBuffer(8),
    };
  }) as unknown as typeof fetch;

  configureCloudMemory(100);
  configureBundledImages({ enabled: true, getSourceConfig: () => source });
  configureImageBundles({ getRequestHeaders: () => ({ Authorization: 'Bearer test' }) });
  setBundledImagesListener({
    onImages: report('images'),
    onFailed: report('failed'),
    onMemoryFull: () => reports.push('memory full'),
    onRemoved: report('removed'),
  });
  mockMemoryListener({ behindOtherViewer: false });
  resetImageBundles();
  // Bundles have worked before, as in a viewer that is open for a while.
  ask('warm1');
  await settle();
  await latest().sendRest();
  await wait(1000);
  resetImageBundles();
  bundles = [];
  events = [];
  reports = [];
});

afterEach(() => {
  resetImageBundles();
  expect(getUsedCloudMemory()).toBe(0);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('one bundle', () => {
  test('asks for the images of one go together and hands out each one as soon as it is here', async () => {
    show([series('a', 1), 1], [series('b', 1), 1]);
    const first = ask('a1');
    const second = ask('b1');
    const again = ask('a1');
    await settle();
    expect(bundles).toHaveLength(1);
    expect(latest().url).toBe(`${source.wadoRoot}/image-bundles/st`);
    expect(latest().init).toMatchObject({
      method: 'POST',
      priority: 'high',
      headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
    });
    expect(latest().body).toEqual({
      preview: false,
      onScreen: true,
      images: ['a', 'b'].map(name => ({
        seriesInstanceUid: name,
        sopInstanceUid: `${name}1`,
        frame: 1,
        rows: 512,
        columns: 512,
        samplesPerPixel: 1,
        bitsAllocated: 16,
      })),
    });

    await latest().sendImages(1);
    expect(first.bytes).toEqual(getPacked('a1').bytes);
    expect(again.bytes).toBe(first.bytes);
    expect(second.bytes).toBeUndefined();
    expect(isBundledImageDownloaded(idOf('a1'))).toBe(true);
    expect(isBundledImageDownloaded(idOf('b1'))).toBe(false);

    await latest().sendRest();
    expect(second.bytes).toEqual(getPacked('b1').bytes);
    expect(getUsedCloudMemory()).toBe(2000);

    const later = ask('a1');
    await settle();
    expect(later.bytes).toBe(first.bytes);
    expect(bundles).toHaveLength(1);
  });

  test('the tile sees the progress of its own image only', async () => {
    show([series('a', 20), 1]);
    ask('a1');
    ask('a2', false);
    await settle();
    expect(bundles.map(({ body }) => body.onScreen)).toEqual([true, false]);
    await bundles[0].send(8 + 8 + 100);
    await wait(200);
    await bundles[0].send(100);
    await bundles[0].sendRest();
    await bundles[1].sendRest();
    expect(events.map(event => event.phase)).toEqual(['start', 'progress', 'end']);
    expect(events[1]).toEqual({
      phase: 'progress',
      imageId: idOf('a1'),
      url: idOf('a1').slice(7),
      loaded: 200,
      total: 1000,
      lengthComputable: true,
    });
  });

  test('previews come in their own bundles, with more images', async () => {
    const previews = series('a', 100).map(
      id => `dicomweb-jpeg:${id.slice(7)}?contentType=image/jpeg`
    );
    range('a', 1, 100).forEach(sop => {
      packed[sop] = { format: 2, bytes: new Uint8Array(50).fill(3) };
    });
    prefetch([...previews, ...series('b', 40)]);
    await settle();
    expect(bundles.map(({ body }) => [body.preview, body.images.length])).toEqual([
      [true, 16],
      [true, 16],
      [true, 16],
      [true, 16],
    ]);
    await bundles[0].sendRest();
    expect(isBundledImageDownloaded(previews[0])).toBe(true);
    expect(isBundledImageDownloaded(idOf('a1'))).toBe(false);
  });

  test('images of two studies never share a bundle', async () => {
    const other = idOf('b1', 'other');
    show([series('a', 1), 1], [[other], 1]);
    ask('a1');
    ask('b1', true, other);
    await settle();
    expect(bundles.map(({ url }) => url.split('/').pop())).toEqual(['st', 'other']);
  });
});

describe('order', () => {
  test('while tiles wait for their first image, only that is downloaded', async () => {
    mockIsInitialPhase = true;
    show([series('a', 100), 10]);
    prefetch(series('a', 100));
    ask('a10');
    await settle();
    expect(running()).toEqual(['a10']);
    await latest().sendRest();
    await wait(400);
    expect(running()).toEqual([]);

    mockIsInitialPhase = false;
    mockPhaseListener();
    await settle();
    expect(running()).toEqual([
      'a11 a12 a13 a14 a15 a16 a17 a18 a9 a8',
      range('a', 19, 26).join(' '),
      range('a', 27, 34).join(' '),
      range('a', 35, 42).join(' '),
    ]);
    expect(bundles[1].init.priority).toBe('low');
    expect(bundles[1].body.onScreen).toBe(false);
  });

  test('the rest of the series on screen comes before the list; four bundles at a time', async () => {
    prefetch([...series('b', 9), ...series('a', 40)]);
    show([series('a', 40), 38]);
    await settle();
    expect(running()).toEqual([
      'a39 a40 a37 a36 a35 a34 a33 a32',
      range('a', 31, 24).join(' '),
      range('a', 23, 16).join(' '),
      range('a', 15, 8).join(' '),
    ]);
    await wait(3000);
    await bundles[0].sendRest();
    expect(running()).toHaveLength(4);
    expect(running()[3]).toBe('a7 a6 a5 a4 a3 a2 a1 b1');
    await bundles[1].sendRest();
    expect(running()[3]).toBe(range('b', 2, 9).join(' '));
    // The study panel redraws for every report, so all that arrived is in one.
    await wait(500);
    expect(reports).toEqual([`images ${[...bundles[0].sops, ...bundles[1].sops].join(' ')}`]);
  });

  test('follows the direction of scrolling, but not a jump', async () => {
    const stack = series('a', 200);
    show([stack, 100]);
    ask('a100');
    await settle();
    expect(running()).toEqual(['a100', 'a101 a102 a103 a104 a105 a106 a107 a108 a99 a98']);
    await bundles[0].sendRest();
    await bundles[1].sendRest();
    show([stack, 97]);
    ask('a97');
    await settle();
    expect(running()).toEqual(['a97', 'a96 a95 a94 a93 a92 a91 a90 a89']);
    await bundles[2].sendRest();
    await bundles[3].sendRest();
    expect(running()).toEqual([]);

    show([stack, 40]);
    ask('a40');
    await settle();
    expect(running()).toEqual(['a40', 'a41 a42 a43 a44 a45 a46 a47 a48 a39 a38']);
  });

  test('an image that was asked for ahead goes first as soon as the doctor gets to it', async () => {
    const stack = series('a', 200);
    show([stack, 1]);
    prefetch(stack);
    ask('a1');
    await settle();
    await bundles[0].sendRest();
    // Cornerstone asks once: it waits for this answer when the doctor gets there.
    const ahead = ask('a3', false);
    await settle();
    expect(running()).toHaveLength(4);
    expect(running().join(' ').split(' ')).toContain('a3');

    show([stack, 3]);
    page.dispatchEvent(new Event('scroll'));
    await settle();
    expect(running()).toHaveLength(5);
    expect(running()[4]).toBe('a3');
    expect(latest().body.onScreen).toBe(true);
    await latest().sendRest();
    expect(ahead.bytes).toEqual(getPacked('a3').bytes);
  });

  test('another series on screen, with an image that is here already, is loaded next', async () => {
    const [a, b] = [series('a', 60), series('b', 100)];
    prefetch([idOf('b50'), ...a, ...b]);
    await settle();
    expect(running()[0].split(' ').slice(0, 2)).toEqual(['b50', 'a1']);
    await bundles[0].sendImages(1);

    show([b, 50]);
    page.dispatchEvent(new Event('new image'));
    await settle();
    expect(running()).toHaveLength(5);
    expect(running()[4]).toBe('b51 b52 b53 b54 b55 b56 b57 b58 b49 b48');
  });

  test('images Cornerstone has ready already are not downloaded because they are near', async () => {
    mockDecoded = [idOf('a2'), idOf('a4')];
    show([series('a', 30), 1]);
    ask('a1');
    await settle();
    expect(running()).toEqual(['a1', 'a3 a5 a6 a7 a8 a9']);
  });

  test('stacks on screen take turns', async () => {
    const stacks: [string[], number][] = [
      [series('a', 60), 1],
      [series('b', 60), 1],
    ];
    show(...stacks);
    prefetch([...stacks[0][0], ...stacks[1][0]]);
    ask('a1');
    ask('b1');
    await settle();
    // First what is on screen, then what is next to it.
    expect(running()).toEqual(['a1 b1', 'a2 a3 a4 a5 a6 a7 a8 a9 b2 b3', 'b4 b5 b6 b7 b8 b9']);
    await bundles[0].sendRest();
    expect(running().slice(2)).toEqual([
      range('a', 10, 17).join(' '),
      range('b', 10, 17).join(' '),
    ]);
  });

  test('an image on screen gets its own request next to the running bundles', async () => {
    const stack = series('a', 300);
    show([stack, 1]);
    prefetch(stack);
    ask('a1');
    await settle();
    await bundles[0].sendRest();
    expect(running()).toHaveLength(4);

    show([stack, 200]);
    ask('a200');
    await settle();
    // Four in advance, one for the images next to the screen, one for the screen.
    expect(running()).toHaveLength(6);
    expect(running()[4]).toBe('a200');
    expect(bundles[bundles.length - 2].body.onScreen).toBe(true);
    expect(running()[5]).toBe('a201 a202 a203 a204 a205 a206 a207 a208 a199 a198');
  });

  test('an image that arrives next in a running bundle is not asked for again', async () => {
    const stack = series('a', 30);
    show([stack, 1]);
    ask('a1');
    await settle();
    await bundles[0].sendRest();
    expect(running()).toEqual(['a2 a3 a4 a5 a6 a7 a8 a9']);

    await bundles[1].sendImages(1);
    show([stack, 4]);
    const next = ask('a4');
    await settle();
    expect(bundles.filter(({ sops }) => sops.includes('a4'))).toHaveLength(1);
    await bundles[1].sendImages(2);
    expect(next.bytes).toEqual(getPacked('a4').bytes);

    show([stack, 8]);
    const later = ask('a8');
    await settle();
    const own = bundles.filter(({ sops }) => sops.includes('a8'));
    expect(own.map(({ sops }) => sops.length)).toEqual([8, 1]);
    await own[1].sendRest();
    expect(later.bytes).toEqual(getPacked('a8').bytes);
    await bundles[1].sendRest();
    expect(isBundledImageDownloaded(idOf('a9'))).toBe(true);
    expect(getImageBundleStats().twice).toBe(1);
  });

  test('when all connections are busy, the screen takes the one started last', async () => {
    const names = 'abcdefg'.split('');
    names.forEach(name => {
      mockInstances[name] = { Rows: 1600, Columns: 1500 };
    });
    prefetch(series('x', 100));
    await settle();
    const inAdvance = running();
    expect(inAdvance).toHaveLength(4);

    show(...names.map((name): [string[], number] => [series(name, 1), 1]));
    ask('a1');
    ask('b1');
    ask('c1');
    await settle();
    // Big images come alone. Two connections were free, the third takes one from the background.
    expect(running()).toEqual([...inAdvance.slice(0, 3), 'a1', 'b1', 'c1']);
    expect(bundles[3].isAborted).toBe(true);

    names.slice(3).forEach(name => ask(`${name}1`));
    await settle();
    expect(running()).toEqual(['a1', 'b1', 'c1', 'd1', 'e1', 'f1']);
    await bundles.find(({ sops }) => sops[0] === 'a1').sendRest();
    expect(running()).toEqual(['b1', 'c1', 'd1', 'e1', 'f1', 'g1']);
  });

  test('the image asked for last goes first', async () => {
    mockIsInitialPhase = true;
    mockInstances.a = { Rows: 1600, Columns: 1500 };
    // More than fit on the line: the first six, then the newest of the others.
    for (let i = 1; i <= 9; i += 1) {
      ask(`a${i}`);
      await wait(10);
    }
    expect(running()).toEqual(range('a', 1, 6));
    await bundles[0].sendRest();
    await bundles[1].sendRest();
    await bundles[2].sendRest();
    expect(running().slice(3)).toEqual(['a9', 'a8', 'a7']);
  });

  test('on a slow line everything else stops for the screen, and goes on a moment later', async () => {
    packedSize = 130_000;
    const stack = series('a', 300);
    show([stack, 1]);
    prefetch(stack);
    await settle();
    expect(running()).toHaveLength(4);
    // 10 KB for each of them in 100 ms: 3.2 Mbit/s, an image takes 325 ms alone and 1.6 s with them.
    for (let i = 0; i < 40; i += 1) {
      await wait(100);
      await Promise.all(bundles.map(bundle => bundle.send(10_000)));
    }
    expect(getImageBundleStats().lineMbit).toBeCloseTo(3.2, 1);
    const kept = getImageBundleStats().kept;
    expect(kept).toBe(12);

    show([stack, 200]);
    ask('a200');
    await settle();
    expect(running()).toEqual(['a200']);
    expect(getImageBundleStats().kept).toBe(kept);
    await latest().sendRest();
    // The next images yes, the rest of the list not yet.
    expect(running()).toEqual(['a201 a202 a203 a204 a205 a206 a207 a208 a199 a198']);
    await latest().sendRest();
    await wait(300);
    expect(running()).toEqual([]);
    await wait(1000);
    expect(running()).toHaveLength(4);
  });

  test('a pause in the downloads does not count as a slow line', async () => {
    prefetch(series('a', 300));
    await settle();
    await wait(20_000);
    await Promise.all(bundles.map(bundle => bundle.sendImages(1)));
    expect(getImageBundleStats().lineMbit).toBe(0);
  });

  test('bundles get as big as the line can bring in a few seconds', async () => {
    prefetch(series('a', 300));
    await settle();
    await bundles[0].sendRest();
    expect(latest().sops).toHaveLength(24);
    await wait(28_000);
    await bundles[1].sendRest();
    expect(latest().sops).toHaveLength(4);
  });

  test('big images: fewer in one bundle', async () => {
    mockInstances.a = { Rows: 2000, Columns: 2000 };
    prefetch(series('a', 10));
    await settle();
    expect(running()).toEqual(['a1 a2', 'a3 a4', 'a5 a6', 'a7 a8']);
  });

  test('what nobody shows any more gives way', async () => {
    mockInstances.a = { Rows: 1600, Columns: 1500 };
    const stack = series('a', 40);
    show([stack, 1]);
    ask('a1');
    await settle();
    for (let i = 2; i <= 12; i += 1) {
      show([stack, i]);
      ask(`a${i}`);
      await wait(50);
    }
    // The last one is on its way, whatever was asked for before it.
    expect(running().some(list => list.split(' ')[0] === 'a12')).toBe(true);
    expect(running().length).toBeLessThanOrEqual(6);
  });
});

describe('when something fails', () => {
  test('a PACS without bundles says so when the study opens', async () => {
    mockOpenStudies = ['st'];
    status = 404;
    ask('a1');
    prepareImageBundles(source);
    const early = ask('a1');
    await settle();
    expect(bundles[0].body.images).toEqual([]);
    await wait(100);
    expect(early.error.kind).toBe('refused');
    expect(getBundledImage(idOf('a1'))).toBeNull();
    expect(getBundledImage(idOf('b7'))).toBeNull();
    const before = bundles.length;
    prepareImageBundles(source);
    await wait(1000);
    expect(bundles).toHaveLength(before);
  });

  test('a PACS that refuses: all missing images are loaded one by one', async () => {
    for (const refusal of [400, 401, 403, 404]) {
      bundles = [];
      reports = [];
      status = 200;
      source = { ...source, wadoRoot: `https://pacs-${refusal}.test/api` };
      const given = ask('a1');
      await settle();
      await latest().sendRest();
      expect(given.bytes).toBeDefined();
      prefetch(series('b', 10));
      status = refusal;
      const refused = ask('b2');
      await settle();
      expect(refused.error.kind).toBe('refused');
      await wait(60_000);
      expect(bundles.length).toBeLessThanOrEqual(4);
      expect(reports.filter(text => text.startsWith('failed'))).toHaveLength(1);
      expect(getBundledImage(idOf('b9'))).toBeNull();
      expect(getBundledImage(idOf('a1')) === null).toBe(refusal === 404);
      resetImageBundles();
    }
  });

  test('a lost connection: images are loaded on their own until bundles work again', async () => {
    const stack = series('a', 100);
    show([stack, 1]);
    prefetch(stack);
    const waiting = ask('a1');
    await settle();
    const first = bundles.slice();
    await first[1].sendImages(3);
    await Promise.all(first.map(bundle => bundle.drop()));
    expect(waiting.error.kind).toBe('network');
    const meanwhile = ask('a2x1');
    await settle();
    expect(meanwhile.error.kind).toBe('network');
    expect(isBundledImageDownloaded(idOf(first[1].sops[0]))).toBe(true);
    expect(running()).toEqual([]);

    await wait(900);
    expect(running().length).toBeGreaterThan(0);
    expect(running().join(' ').split(' ')).not.toContain(first[1].sops[0]);
    // All failed together, that was one failure.
    expect(reports.filter(text => text.startsWith('failed'))).toEqual([]);
  });

  test('gives up when the PACS does not come back', async () => {
    prefetch(series('a', 10));
    isOffline = true;
    await wait(120_000);
    expect(reports).toEqual([`failed ${range('a', 1, 10).join(' ')}`]);
    expect(getBundledImage(idOf('a1'))).toBeNull();
    // 7 rounds of 2 bundles.
    expect(bundles).toHaveLength(14);
  });

  test('a server error is tried again, and one good answer resets the count', async () => {
    prefetch(series('a', 4));
    status = 503;
    await wait(4000);
    const tries = bundles.length;
    expect(tries).toBe(3);
    status = 200;
    await wait(6000);
    await latest().sendRest();
    expect(isBundledImageDownloaded(idOf('a4'))).toBe(true);
    status = 503;
    prefetch(series('b', 4));
    await wait(700);
    expect(bundles).toHaveLength(tries + 3);
  });

  test('one bundle fails late, after another one worked again: it is still tried again', async () => {
    prefetch(series('a', 24));
    await settle();
    await wait(10);
    await bundles[0].drop();
    await bundles[1].sendImages(1);
    await bundles[2].drop();
    await wait(1000);
    expect(running()).toHaveLength(2 + 1);
    expect(running().flatMap(list => list.split(' '))).toHaveLength(24);
  });

  test('a connection that brings nothing is given up after half a minute', async () => {
    const waiting = ask('a1');
    await wait(29_000);
    expect(waiting.error).toBeUndefined();
    await wait(2000);
    expect(waiting.error.kind).toBe('network');
    expect(bundles[0].isAborted).toBe(true);
  });

  test('a line that stays silent is given up, also when bundles did not start together', async () => {
    prefetch(series('a', 40));
    await wait(3000);
    ask('b1');
    await wait(60_000);
    expect(reports).toEqual([]);
    // 7 rounds of half a minute, and the pauses between them.
    await wait(240_000);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatch(/^failed a1 a2 a3 /);
    expect(running()).toEqual([]);
  });

  test('blocked from the start: images load on their own soon, in the next studies too', async () => {
    let viewer: typeof import('./bundledImages') & typeof import('./imageBundleStore');
    jest.isolateModules(() => {
      viewer = { ...require('./bundledImages'), ...require('./imageBundleStore') };
    });
    viewer.configureBundledImages({ enabled: true, getSourceConfig: () => source });
    viewer.configureImageBundles({ getRequestHeaders: () => ({}) });
    viewer.setBackgroundImages(series('a', 30).map(viewer.getBundledImage));
    await wait(2000);
    const waiting = jest.fn();
    viewer
      .requestBundledImage(viewer.getBundledImage(idOf('a9')), { onScreen: true })
      .catch(error => waiting(error.kind));
    await wait(5500);
    expect(waiting).toHaveBeenCalledWith('network');
    expect(viewer.getBundledImage(idOf('a9'))).not.toBeNull();
    await wait(6000);
    expect(running()).toEqual([]);
    expect(viewer.getBundledImage(idOf('a9'))).toBeNull();
    expect(viewer.getBundledImage(idOf('b1', 'other'))).toBeNull();
    viewer.resetImageBundles();
  });

  test('an answer that ends too early or is something else', async () => {
    const short = ask('a1');
    await settle();
    await latest().send(500);
    await latest().close();
    expect(short.error.kind).toBe('refused');
    expect(getBundledImage(idOf('a1'))).toBeNull();
  });

  test('images the PACS does not pack are loaded on their own', async () => {
    packed.a2 = NOT_GIVEN;
    prefetch(series('a', 3));
    const image = ask('a2', false);
    await settle();
    await latest().sendRest();
    expect(image.error.kind).toBe('refused');
    expect(getBundledImage(idOf('a2'))).toBeNull();
    await wait(600);
    expect(reports.sort()).toEqual(['failed a2', 'images a1 a3']);
  });

  test('a series of which nothing can be packed is not asked for any more', async () => {
    range('a', 1, 10).forEach(sop => {
      packed[sop] = NOT_GIVEN;
    });
    packed.b1 = NOT_GIVEN;
    prefetch([...series('b', 6), ...series('a', 100)]);
    await settle();
    await Promise.all(bundles.slice(0, 2).map(bundle => bundle.sendRest()));
    expect(getBundledImage(idOf('a50'))).toBeNull();
    expect(getBundledImage(idOf('b7'))).not.toBeNull();
    expect(
      reports
        .filter(text => text.startsWith('failed'))
        .join(' ')
        .split(' ')
        .filter(sop => /^a/.test(sop))
    ).toHaveLength(100);
  });
});

test('whatever happens: nobody waits for ever, and the PACS is not flooded with requests', async () => {
  let seed = 20261228;
  const random = (below: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * below);
  };
  configureCloudMemory(6);
  packedSize = 50_000;
  const stacks = [series('a', 60), series('b', 60), series('c', 30)];
  range('c', 1, 30).forEach((sop, i) => {
    packed[sop] = i % 7 ? getPacked(sop) : NOT_GIVEN;
  });
  const results: { sop: string; result: ReturnType<typeof ask> }[] = [];
  const active = () => bundles.filter(({ isAborted, isEnded }) => !isAborted && !isEnded);

  const happens = [
    () => {
      show(...stacks.map((stack): [string[], number] => [stack, 1 + random(stack.length)]));
      mockStacks.forEach(({ imageIds, index }) => {
        const imageId = imageIds[index];
        const sop = imageId.split('/')[9];
        if (getBundledImage(imageId)) {
          results.push({ sop, result: ask(sop, random(3) > 0) });
        }
      });
    },
    () => prefetch(stacks[random(3)].slice(random(20)).filter(getBundledImage)),
    () => active()[random(6)]?.sendImages(1 + random(5)),
    () => active()[random(6)]?.sendRest(),
    () => active()[random(6)]?.sendRest(),
    () => random(4) || active()[random(6)]?.drop(),
    () => {
      status = random(8) ? 200 : 503;
    },
    () => {
      mockIsInitialPhase = !random(5);
      mockPhaseListener();
    },
    () => random(6) || mockMemoryListener({ behindOtherViewer: !random(3) }),
    () => wait(random(700)),
  ];
  for (let step = 0; step < 6000; step += 1) {
    await happens[random(happens.length)]();
    if (step % 10 === 0) {
      await settle();
      expect(running().length).toBeLessThanOrEqual(6);
    }
  }

  status = 200;
  mockIsInitialPhase = false;
  mockMemoryListener({ behindOtherViewer: false });
  for (let i = 0; i < 300 && results.some(({ result }) => !result.bytes && !result.error); i += 1) {
    await wait(300);
    await Promise.all(active().map(bundle => bundle.sendRest()));
  }
  results.forEach(({ sop, result }) => {
    if (result.bytes) {
      expect([result.bytes.length, result.bytes[9]]).toEqual([packedSize, getPacked(sop).bytes[9]]);
    } else {
      expect(['network', 'refused', 'released']).toContain(result.error?.kind);
    }
  });
  expect(results.filter(({ result }) => result.bytes).length).toBeGreaterThan(results.length / 4);
  expect(getUsedCloudMemory()).toBe(getImageBundleStats().kept * packedSize);
  expect(bundles.length).toBeLessThan(results.length * 2);
});

describe('memory', () => {
  test('the background fills the memory and then stops', async () => {
    packedSize = 2 * MB;
    prefetch(series('a', 100));
    for (let i = 0; i < 20; i += 1) {
      await settle();
      await Promise.all(bundles.filter(bundle => !bundle.isEnded).map(b => b.sendRest()));
    }
    expect(running()).toEqual([]);
    expect(reports.filter(text => text === 'memory full')).toHaveLength(1);
    expect(reports.filter(text => text.startsWith('removed'))).toEqual([]);
    expect(getUsedCloudMemory()).toBeGreaterThan(60 * MB);
    expect(getUsedCloudMemory()).toBeLessThanOrEqual(100 * MB);
  });

  test('the screen always gets its image: the ones used longest ago leave', async () => {
    configureCloudMemory(5);
    packedSize = MB;
    mockIsInitialPhase = true;
    for (const sop of range('a', 1, 5)) {
      show([[idOf(sop)], 1]);
      ask(sop);
      await settle();
      await latest().sendRest();
      await wait(10);
    }
    expect(reports.filter(text => text.startsWith('removed'))).toEqual([]);
    mockIsInitialPhase = false;
    show([[idOf('a6')], 1]);
    const image = ask('a6');
    await settle();
    await latest().sendRest();
    expect(image.bytes).toHaveLength(MB);
    show([[idOf('a6')], 1]);
    ask('a7', false);
    await settle();
    expect(reports.filter(text => text.startsWith('removed'))[0]).toMatch(/^removed a1/);
    expect(isBundledImageDownloaded(idOf('a1'))).toBe(false);
    expect(isBundledImageDownloaded(idOf('a6'))).toBe(true);
  });

  test('behind another viewer tab: no background downloads and little memory', async () => {
    configureCloudMemory(400);
    packedSize = 2 * MB;
    prefetch(series('a', 100));
    for (let i = 0; i < 4; i += 1) {
      await settle();
      await Promise.all(bundles.filter(bundle => !bundle.isEnded).map(b => b.sendRest()));
    }
    expect(getUsedCloudMemory()).toBeGreaterThan(128 * MB);
    const waiting = ask('b1', false);
    await settle();
    mockMemoryListener({ behindOtherViewer: true });
    await settle();
    expect(waiting.error.kind).toBe('released');
    expect(running()).toEqual([]);
    expect(getUsedCloudMemory()).toBeLessThanOrEqual(128 * MB);

    const onScreen = ask('c1');
    await settle();
    await latest().sendRest();
    expect(onScreen.bytes).toBeDefined();
  });

  test('out of memory: the request fails as such and the budget shrinks', async () => {
    const waiting = ask('a1');
    prefetch(series('b', 30));
    await settle();
    await bundles[0].drop(new RangeError('Array buffer allocation failed'));
    expect(waiting.error.message).toMatch(/allocation failed/);
    expect(mockRelieveMemory).toHaveBeenCalled();
    expect(reports).toContain('memory full');
  });

  test('another study: everything stops and the memory is free', async () => {
    show([series('a', 100), 1]);
    prefetch(series('a', 100));
    const waiting = ask('a1');
    await settle();
    await bundles[1].sendImages(2);
    expect(getUsedCloudMemory()).toBe(2000);
    resetImageBundles();
    await settle();
    expect(waiting.error.kind).toBe('released');
    expect(running()).toEqual([]);
    expect(getUsedCloudMemory()).toBe(0);
    const before = bundles.length;
    await wait(5000);
    expect(bundles).toHaveLength(before);
    expect(reports).toEqual([]);
  });
});
