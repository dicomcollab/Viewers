/** @jest-environment node */
import {
  configureCloudFiles,
  getCloudFileStats,
  getCloudFrameCount,
  getWholeCloudFile,
  isCloudFileComplete,
  requestCloudFrame,
  resetCloudFiles,
  setBackgroundFiles,
  setBackgroundFilesListener,
} from './cloudFileStore';
import { buildDicomFile, jpegFrame } from './testDicomFile';

let mockVisibleFiles: string[] = [];
let mockLinks: Record<string, string | null> = {};
let mockLinkRequests: { sop: string; refused: boolean }[] = [];
let mockStorageWorked = false;
let mockSilentFailures: boolean[] = [];
let mockMemoryListener: (state: { behindOtherViewer: boolean }) => void;
let mockPhaseListener: () => void;
let mockIsInitialPhase = false;

jest.mock('../dataSetCacheBudget', () => ({ getOnScreenFilePrefixes: () => mockVisibleFiles }));
jest.mock('../memoryPressure', () => ({
  isOutOfMemoryError: (error: Error) => /allocation failed/.test(error?.message),
  relieveMemoryPressure: jest.fn(),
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
jest.mock('./studyFileLinks', () => ({
  getStudyFileLink: async (key: string, { refused }: { refused: boolean }) => {
    const sop = key.split('/').pop();
    mockLinkRequests.push({ sop, refused });
    const version = refused ? 2 : 1;
    return mockLinks[sop] === undefined ? `https://storage.test/${sop}?v=${version}` : null;
  },
  hasStorageWorked: () => mockStorageWorked,
  reportStorageWorked: () => {
    mockStorageWorked = true;
  },
  reportStorageUnreachable: ({ isSilent }: { isSilent: boolean }) => {
    mockSilentFailures.push(isSilent);
    return mockStorageWorked;
  },
}));

const MB = 1024 * 1024;
const FRAME_BYTES = 1000;

/** One request to the fake network. The test decides when and how much it answers. */
class FakeRequest {
  public sent = 0;
  public isAborted = false;
  private chunks: Uint8Array[] = [];
  private isEnded = false;
  private error: unknown = null;
  private wake: () => void = () => {};

  constructor(
    public sop: string,
    public url: string,
    public init: { headers: Record<string, string>; signal: AbortSignal; credentials?: string },
    private body: Uint8Array
  ) {
    init.signal.addEventListener('abort', () => {
      this.isAborted = true;
      this.drop(init.signal.reason);
    });
  }

  get range() {
    return this.init.headers.Range;
  }

  async send(bytes: number) {
    this.chunks.push(this.body.slice(this.sent, this.sent + bytes));
    this.sent = Math.min(this.body.length, this.sent + bytes);
    this.wake();
    await settle();
  }

  async sendFrames(count: number) {
    await this.send(5300 + count * (FRAME_BYTES + 12) - this.sent);
  }

  async sendRest() {
    this.isEnded = true;
    await this.send(this.body.length - this.sent);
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

const stored = new Map<string, Uint8Array>();
let requests: FakeRequest[] = [];
let answers: Record<string, number | Error> = {};
let events: Record<string, unknown>[] = [];
let hidesLength = false;

const settle = () => jest.advanceTimersByTimeAsync(0);
const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const running = () => requests.filter(request => !request.isAborted).map(request => request.sop);
const latest = (sop: string) => requests.filter(request => request.sop === sop).pop();

const request = (sop: string) => {
  const instanceKey = `https://pacs.test/wadors/studies/1/series/2/instances/${sop}`;
  return { instanceKey, fileUrl: `${instanceKey}/frames/1`, accept: 'multipart/related; test' };
};
const keyOf = (sop: string) => request(sop).instanceKey;

function store(sop: string, frameCount = 20) {
  const frames = Array.from({ length: frameCount }, (_, i) => [jpegFrame(i, FRAME_BYTES)]);
  stored.set(sop, buildDicomFile({ frames, extraHeaderBytes: 5000 }));
}

/** The result of a frame request, readable without waiting for it. */
function ask(sop: string, frameIndex = 0, onScreen = true) {
  const result: { frame?: Uint8Array; error?: any; syntax?: string } = {};
  requestCloudFrame(request(sop), frameIndex, { imageId: `image:${sop}`, onScreen }).then(
    ({ bytes, transferSyntaxUID }) => {
      result.frame = bytes;
      result.syntax = transferSyntaxUID;
    },
    error => {
      result.error = error;
    }
  );
  return result;
}

/** What the background list reported. Arrived frames are reported several times per file. */
let reports: string[] = [];
const reported = () => Array.from(new Set(reports)).sort();
const report = (what: string) => (key: string) => reports.push(`${what} ${key.split('/').pop()}`);
const prefetch = (sops: string) => setBackgroundFiles(sops.split('').map(request));

beforeEach(async () => {
  jest.useFakeTimers({ now: 1_000_000 });
  requests = [];
  answers = {};
  events = [];
  reports = [];
  hidesLength = false;
  mockIsInitialPhase = false;
  mockVisibleFiles = [];
  mockLinks = {};
  mockLinkRequests = [];
  mockStorageWorked = true;
  mockSilentFailures = [];
  stored.clear();
  'abcdefghijkl'.split('').forEach(sop => store(sop));

  const viewerWindow = new EventTarget();
  viewerWindow.addEventListener('ohif:dicom-loader-xhr', event => {
    events.push((event as CustomEvent).detail);
  });
  (globalThis as any).window = viewerWindow;

  globalThis.fetch = jest.fn(async (url: string, init: any) => {
    const fromStorage = url.startsWith('https://storage.test/');
    const sop = fromStorage ? url.slice(21).split('?')[0] : url.split('/')[9];
    const start = Number(/bytes=(\d+)-/.exec(init.headers.Range ?? '')?.[1] ?? 0);
    const file = stored.get(sop);
    const header = Buffer.from('\r\n--part\r\nContent-Type: application/dicom\r\n\r\n');
    const body = fromStorage
      ? file.slice(start)
      : Uint8Array.from(Buffer.concat([header, file, Buffer.from('\r\n--part--')]));
    const call = new FakeRequest(sop, url, init, body);
    requests.push(call);
    const answer = answers[url] ?? answers[fromStorage ? 'storage' : 'pacs'];
    if (answer instanceof Error) {
      throw answer;
    }
    return {
      ok: !answer,
      status: answer ?? (start ? 206 : 200),
      headers: { get: () => (hidesLength ? null : String(body.length)) },
      body: { getReader: () => call },
    };
  }) as any;

  configureCloudFiles({ getRequestHeaders: () => ({ Authorization: 'Bearer test' }) });
  setBackgroundFilesListener({
    onFrames: report('frames'),
    onFailed: (key, error) => reports.push(`failed ${key.split('/').pop()} ${(error as any).kind}`),
    onMemoryFull: () => reports.push('memory full'),
    onRemoved: report('removed'),
  });
  mockMemoryListener({ behindOtherViewer: false });
  resetCloudFiles();
});

afterEach(() => {
  resetCloudFiles();
  jest.useRealTimers();
});

describe('one file', () => {
  test('the first picture is there while the clip is still arriving', async () => {
    const first = ask('a', 0);
    const later = ask('a', 5);
    await settle();
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('https://storage.test/a?v=1');
    expect(requests[0].init.credentials).toBe('omit');
    expect(requests[0].init.headers).toEqual({});

    await requests[0].sendFrames(1);
    expect(first.frame).toEqual(jpegFrame(0, FRAME_BYTES));
    expect(first.syntax).toBe('1.2.840.10008.1.2.4.50');
    expect(later.frame).toBeUndefined();
    expect(isCloudFileComplete(keyOf('a'))).toBe(false);

    await requests[0].sendRest();
    expect(later.frame).toEqual(jpegFrame(5, FRAME_BYTES));
    expect(isCloudFileComplete(keyOf('a'))).toBe(true);
    expect(getCloudFrameCount(keyOf('a'))).toBe(20);

    const again = ask('a', 19);
    await settle();
    expect(again.frame).toEqual(jpegFrame(19, FRAME_BYTES));
    expect(requests).toHaveLength(1);
  });

  test('without a link it comes from the PACS, with the login', async () => {
    mockLinks.a = null;
    const first = ask('a', 0);
    await settle();
    expect(requests[0].url).toBe(`${keyOf('a')}/frames/1`);
    expect(requests[0].init.headers).toEqual({
      Accept: 'multipart/related; test',
      Authorization: 'Bearer test',
    });
    await requests[0].sendFrames(2);
    expect(first.frame).toEqual(jpegFrame(0, FRAME_BYTES));

    const last = ask('a', 19);
    await requests[0].sendRest();
    expect(last.frame).toEqual(jpegFrame(19, FRAME_BYTES));
    expect(new Uint8Array(getWholeCloudFile(keyOf('a')))).toEqual(stored.get('a'));
  });

  test('works when the server does not state the size', async () => {
    hidesLength = true;
    store('a', 400);
    const last = ask('a', 399);
    await settle();
    await requests[0].sendFrames(3);
    await requests[0].sendRest();
    expect(last.frame).toEqual(jpegFrame(399, FRAME_BYTES));
  });

  test('a file only the old parser can read is handed over whole', async () => {
    const frames = [[jpegFrame(1, FRAME_BYTES)]];
    stored.set('a', buildDicomFile({ frames, compressed: false }));
    const frame = ask('a', 0);
    const tooFar = ask('b', 20);
    await settle();
    await Promise.all(requests.map(call => call.sendRest()));
    expect(frame.error.kind).toBe('layout');
    expect(tooFar.error.kind).toBe('layout');
    await wait(500);
    expect(reported()).toEqual(['failed a layout', 'frames b']);
    expect(new Uint8Array(getWholeCloudFile(keyOf('a')))).toEqual(stored.get('a'));
  });

  test('the tile sees the progress until its first picture, never the link', async () => {
    ask('a', 0);
    ask('a', 1);
    await settle();
    await requests[0].send(100);
    await wait(200);
    await requests[0].send(100);
    await requests[0].sendFrames(4);
    await requests[0].sendRest();
    expect(events.map(event => event.phase)).toEqual(['start', 'progress', 'end']);
    expect(events[1]).toMatchObject({
      imageId: 'image:a',
      url: request('a').fileUrl,
      loaded: 200,
      total: stored.get('a').length,
      lengthComputable: true,
    });
    expect(JSON.stringify(events)).not.toContain('storage.test');

    ask('b', 0, false);
    await settle();
    prefetch('c');
    await settle();
    await latest('b').sendRest();
    await latest('c').sendRest();
    expect(events).toHaveLength(3);
  });
});

describe('when something fails', () => {
  test('storage that never answered the browser: the PACS takes over at once', async () => {
    mockStorageWorked = false;
    answers.storage = new TypeError('Failed to fetch');
    const first = ask('a', 0);
    await settle();
    expect(requests.map(call => call.url)).toEqual([
      'https://storage.test/a?v=1',
      `${keyOf('a')}/frames/1`,
    ]);
    await latest('a').sendRest();
    expect(first.frame).toEqual(jpegFrame(0, FRAME_BYTES));
    expect(mockSilentFailures).toEqual([false]);
  });

  test('storage that is silently blocked: the PACS takes over after 3 to 4 seconds', async () => {
    mockStorageWorked = false;
    const fetchNow = globalThis.fetch;
    globalThis.fetch = ((url: string, init: any) =>
      url.startsWith('https://storage.test/')
        ? new Promise((_, reject) => {
            init.signal.addEventListener('abort', () => reject(init.signal.reason));
          })
        : fetchNow(url, init)) as any;
    const first = ask('a', 0);
    await wait(3000);
    expect(requests).toHaveLength(0);
    await wait(1500);
    await latest('a').sendRest();
    expect(first.frame).toEqual(jpegFrame(0, FRAME_BYTES));
    expect(mockSilentFailures).toEqual([true]);
  });

  test('a dropped connection goes on where it stopped', async () => {
    const first = ask('a', 0);
    const last = ask('a', 19);
    await settle();
    await requests[0].sendFrames(6);
    const received = requests[0].sent;
    await requests[0].drop();
    expect(first.frame).toBeDefined();
    expect(last.error).toBeUndefined();

    await wait(1500);
    expect(requests).toHaveLength(2);
    expect(requests[1].range).toBe(`bytes=${received}-`);
    await requests[1].sendRest();
    expect(last.frame).toEqual(jpegFrame(19, FRAME_BYTES));
    expect(new Uint8Array(getWholeCloudFile(keyOf('a')))).toEqual(stored.get('a'));
  });

  test('a connection that sends nothing for 20 seconds is replaced', async () => {
    const last = ask('a', 19);
    await settle();
    await requests[0].sendFrames(6);
    await wait(19_000);
    expect(requests).toHaveLength(1);
    await wait(5000);
    expect(requests[0].isAborted).toBe(true);
    expect(requests[1].range).toMatch(/^bytes=\d+-$/);
    await requests[1].sendRest();
    expect(last.frame).toEqual(jpegFrame(19, FRAME_BYTES));
  });

  test('a file replaced in storage meanwhile is read again from the start', async () => {
    const last = ask('a', 24);
    await settle();
    await requests[0].sendFrames(6);
    store('a', 25);
    await requests[0].drop();
    await wait(1500);
    await wait(3000);
    expect(latest('a').range).toBeUndefined();
    await latest('a').sendRest();
    expect(last.frame).toEqual(jpegFrame(24, FRAME_BYTES));
  });

  test('storage keeps failing: three more tries, then the PACS', async () => {
    answers.storage = 503;
    const first = ask('a', 0);
    await wait(12_000);
    expect(requests.map(call => call.url.startsWith('https://storage'))).toEqual([
      true,
      true,
      true,
      true,
      false,
    ]);
    await latest('a').sendRest();
    expect(first.frame).toBeDefined();
  });

  test('an expired link is replaced once, then the PACS takes over', async () => {
    answers['https://storage.test/a?v=1'] = 403;
    const a = ask('a', 0);
    await settle();
    expect(requests.map(call => call.url)).toEqual([
      'https://storage.test/a?v=1',
      'https://storage.test/a?v=2',
    ]);
    await latest('a').sendRest();
    expect(a.frame).toBeDefined();

    answers['https://storage.test/b?v=1'] = 403;
    answers['https://storage.test/b?v=2'] = 403;
    ask('b', 0);
    await settle();
    expect(latest('b').url).toBe(`${keyOf('b')}/frames/1`);
  });

  test('a file missing in storage comes from the PACS without waiting', async () => {
    answers.storage = 404;
    ask('a', 0);
    await settle();
    expect(latest('a').url).toBe(`${keyOf('a')}/frames/1`);
  });

  test('tells apart a PACS that refuses the file and one that is not reachable', async () => {
    mockLinks = { a: null, b: null };
    answers[request('a').fileUrl] = 406;
    answers[request('b').fileUrl] = new TypeError('Failed to fetch');
    const a = ask('a', 0);
    const b = ask('b', 0);
    await settle();
    expect(a.error).toMatchObject({ kind: 'refused', message: 'HTTP 406' });
    expect(b.error.kind).toBe('network');
    expect(events.filter(event => event.phase === 'end')).toHaveLength(2);

    delete answers[request('b').fileUrl];
    mockVisibleFiles = [keyOf('b')];
    await wait(5000);
    expect(requests).toHaveLength(2);
    const retry = ask('b', 0);
    await settle();
    await latest('b').sendRest();
    expect(retry.frame).toBeDefined();
  });

  test('an answer that is not a DICOM file is refused', async () => {
    mockLinks.a = null;
    const header = new Uint8Array(6000).fill(32);
    stored.set('a', header);
    const a = ask('a', 0);
    await settle();
    await latest('a').sendRest();
    expect(a.error).toMatchObject({ kind: 'refused', message: 'response is not a DICOM file' });
  });

  test('another study: everything stops and the memory is free', async () => {
    const a = ask('a', 0);
    prefetch('b');
    await settle();
    resetCloudFiles();
    await settle();
    expect(a.error.kind).toBe('released');
    expect(running()).toEqual([]);
    expect(getCloudFileStats()).toMatchObject({ files: 0, memoryMb: 0 });
  });
});

describe('order', () => {
  test('background downloads: at most five, the next one when one is done', async () => {
    prefetch('abcdefg');
    await settle();
    expect(running()).toEqual(['a', 'b', 'c', 'd', 'e']);

    await latest('b').sendFrames(3);
    await latest('b').sendFrames(6);
    await latest('c').sendFrames(1);
    expect(reports).toEqual([]);
    await wait(500);
    expect(reports).toEqual(['frames b', 'frames c']);
    expect(getCloudFrameCount(keyOf('b'))).toBe(6);
    await latest('b').sendRest();
    await wait(500);
    expect(reports).toEqual(['frames b', 'frames c', 'frames b']);
    expect(running()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  test('a new list changes the order; downloads that are still wanted go on', async () => {
    prefetch('abcdefg');
    await settle();
    await latest('a').sendFrames(4);
    prefetch('ligabc');
    await settle();
    expect(running()).toEqual(['a', 'b', 'c', 'l', 'i']);
    await latest('b').sendRest();
    expect(running()).toEqual(['a', 'b', 'c', 'l', 'i', 'g']);
  });

  test('while tiles wait for their first picture nothing starts in the background', async () => {
    mockIsInitialPhase = true;
    prefetch('ab');
    await wait(2500);
    expect(requests).toHaveLength(0);

    ask('c', 0);
    await settle();
    expect(running()).toEqual(['c']);
    await latest('c').sendRest();
    expect(running()).toEqual(['c']);

    mockIsInitialPhase = false;
    mockPhaseListener();
    await settle();
    expect(running()).toEqual(['c', 'a', 'b']);
  });

  test('files on screen go first: the background stops and goes on afterwards', async () => {
    prefetch('ab');
    await settle();
    await latest('a').sendFrames(4);
    const received = latest('a').sent;

    ask('c', 0);
    prefetch('abd');
    await settle();
    expect(running()).toEqual(['c']);

    await latest('c').sendRest();
    expect(running()).toEqual(['c', 'a', 'b', 'd']);
    expect(latest('a').range).toBe(`bytes=${received}-`);
  });

  test('a file from the PACS cannot be resumed, so it goes on next to the screen', async () => {
    mockLinks = { a: null };
    prefetch('ab');
    await settle();
    ask('c', 0);
    await settle();
    expect(running()).toEqual(['a', 'c']);
  });

  test('a page that is already here does not stop the background', async () => {
    mockVisibleFiles = [keyOf('a')];
    ask('a', 0);
    await settle();
    await latest('a').sendRest();
    prefetch('bc');
    await settle();

    mockIsInitialPhase = true;
    mockPhaseListener();
    ask('a', 1);
    await settle();
    expect(running()).toEqual(['a', 'b', 'c']);
  });

  test('single frames asked for in the background do not wait for the screen, but come one by one', async () => {
    ask('a', 0);
    await settle();
    const still = ask('b', 0, false);
    ask('d', 0, false);
    prefetch('c');
    await settle();
    expect(running()).toEqual(['a', 'b']);
    await latest('b').sendRest();
    expect(still.frame).toBeDefined();
    expect(running()).toEqual(['a', 'b', 'd']);
  });

  test('tiles without a connection get one from the background, where the least is lost', async () => {
    mockLinks = { a: null, b: null, c: null, d: null, e: null };
    prefetch('abcde');
    await settle();
    await latest('b').sendFrames(5);
    await latest('e').sendFrames(2);

    'ghij'.split('').forEach(sop => ask(sop, 0));
    await settle();
    expect(running()).toEqual(['b', 'e', 'g', 'h', 'i', 'j']);

    await Promise.all('ghij'.split('').map(sop => latest(sop).sendRest()));
    await wait(1000);
    expect(running()).toEqual(['b', 'e', 'g', 'h', 'i', 'j', 'a', 'c', 'd']);
  });

  test('more tiles than connections: a clip that already plays lets the others show a picture', async () => {
    mockVisibleFiles = 'abcdefgh'.split('').map(keyOf);
    'abcdefgh'.split('').forEach(sop => {
      ask(sop, 0);
      ask(sop, 19);
    });
    await settle();
    expect(running()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);

    await latest('c').sendFrames(5);
    await wait(1000);
    expect(running()).not.toContain('g');
    await latest('c').sendFrames(16);
    await wait(1000);
    expect(running()).toEqual(['a', 'b', 'd', 'e', 'f', 'g']);

    await latest('g').sendFrames(16);
    await wait(1000);
    expect(running()).toEqual(['a', 'b', 'd', 'e', 'f', 'h']);
    // Everyone has a turn, now the clips are finished one after the other.
    await latest('h').sendFrames(16);
    await wait(1000);
    expect(running()).toEqual(['a', 'b', 'd', 'e', 'f', 'h']);
    await latest('h').sendRest();
    expect(running()).toEqual(['a', 'b', 'd', 'e', 'f', 'h', 'c']);
  });

  test('a clip that is well ahead waits until all on screen can start', async () => {
    ['a', 'b'].forEach(sop => store(sop, 100));
    mockVisibleFiles = ['a', 'b'].map(keyOf);
    ask('a', 99);
    ask('b', 99);
    await settle();
    await latest('a').sendFrames(55);
    expect(running()).toEqual(['a', 'b']);
    await latest('a').sendFrames(65);
    expect(running()).toEqual(['b']);

    await latest('b').sendFrames(25);
    expect(running()).toEqual(['b']);
    await latest('b').sendFrames(35);
    expect(running()).toEqual(['b', 'a']);
    expect(latest('a').range).toMatch(/^bytes=\d+-$/);
  });

  test('a clip that is well ahead does not wait for a download that receives nothing', async () => {
    ['a', 'b'].forEach(sop => store(sop, 100));
    mockVisibleFiles = ['a', 'b'].map(keyOf);
    ask('a', 99);
    ask('b', 99);
    await settle();
    await latest('a').sendFrames(65);
    expect(running()).toEqual(['b']);
    await wait(2000);
    expect(running()).toEqual(['b', 'a']);
  });

  test('the next page: the files of the page before give way at once', async () => {
    mockVisibleFiles = ['a', 'b'].map(keyOf);
    const awaited = ask('a', 10);
    ask('b', 0);
    await settle();
    await latest('a').sendFrames(2);
    await latest('b').sendFrames(4);

    mockVisibleFiles = [keyOf('c')];
    ask('c', 0);
    await settle();
    expect(running()).toEqual(['c']);

    await latest('c').sendRest();
    expect(running()).toEqual(['c', 'a']);
    await latest('a').sendRest();
    expect(awaited.frame).toEqual(jpegFrame(10, FRAME_BYTES));
  });

  test('back to the page before: its files go first again', async () => {
    mockVisibleFiles = [keyOf('a')];
    const awaited = ask('a', 10);
    await settle();
    await latest('a').sendFrames(2);
    mockVisibleFiles = [keyOf('b')];
    ask('b', 10);
    await settle();
    expect(running()).toEqual(['b']);

    mockVisibleFiles = [keyOf('a')];
    await wait(1000);
    expect(running()).toEqual(['a']);
    await latest('a').sendRest();
    expect(awaited.frame).toEqual(jpegFrame(10, FRAME_BYTES));
    expect(running()).toEqual(['a', 'b']);
  });

  test('back to the page before: a file goes first again as soon as its tile asks for a picture', async () => {
    mockVisibleFiles = [keyOf('a')];
    ask('a', 10);
    await settle();
    await latest('a').sendFrames(2);
    mockVisibleFiles = [keyOf('b')];
    ask('b', 10);
    await settle();

    // An ultrasound tile asks for its picture first and shows the clip afterwards.
    const picture = ask('a', 5);
    await latest('a').sendFrames(4);
    await latest('a').sendFrames(8);
    expect(picture.frame).toEqual(jpegFrame(5, FRAME_BYTES));
  });

  test('a slow first picture still counts as on screen', async () => {
    ask('a', 0);
    prefetch('b');
    await wait(10_000);
    expect(running()).toEqual(['a']);
  });

  test('a download nobody needs any more stops, and what arrived is kept', async () => {
    prefetch('a');
    await settle();
    await latest('a').sendFrames(4);
    prefetch('');
    await settle();
    expect(running()).toEqual([]);

    const frame = ask('a', 3, false);
    await settle();
    expect(frame.frame).toEqual(jpegFrame(3, FRAME_BYTES));
    expect(requests).toHaveLength(1);

    prefetch('a');
    await settle();
    expect(latest('a').range).toMatch(/^bytes=\d+-$/);
  });

  test('a file is complete with its last byte, even when it leaves the list right then', async () => {
    prefetch('a');
    await settle();
    await latest('a').send(stored.get('a').length);
    prefetch('');
    await settle();
    expect(isCloudFileComplete(keyOf('a'))).toBe(true);
  });

  test('a tile that shows the file keeps it downloading when it leaves the list', async () => {
    mockVisibleFiles = [keyOf('a')];
    prefetch('a');
    await settle();
    prefetch('');
    await wait(5000);
    expect(running()).toEqual(['a']);
  });

  test('a file that cannot be downloaded is reported and does not block the others', async () => {
    mockLinks = { a: null, b: null };
    answers[request('a').fileUrl] = 500;
    answers[request('b').fileUrl] = new TypeError('Failed to fetch');
    prefetch('abc');
    await settle();
    await latest('c').sendRest();
    await wait(5000);
    expect(reported()).toEqual(['failed a refused', 'failed b network', 'frames c']);
    expect(requests).toHaveLength(3);
  });
});

describe('memory', () => {
  const bigFile = (sop: string) => {
    store(sop, 3);
    const file = stored.get(sop);
    const big = new Uint8Array(20 * MB);
    big.set(file);
    stored.set(sop, big);
  };
  const removed = () =>
    reports.filter(text => text.startsWith('removed')).map(text => text.slice(8));

  beforeEach(() => {
    'abcdefghijkl'.split('').forEach(bigFile);
    configureCloudFiles({ getRequestHeaders: () => ({}), maxMemoryMB: 100 });
  });

  const show = async (sop: string) => {
    mockVisibleFiles = [keyOf(sop)];
    ask(sop, 0);
    await settle();
    await latest(sop)?.sendRest();
    await wait(4000);
  };

  test('the background fills the budget and then stops', async () => {
    prefetch('abcdefg');
    await settle();
    for (const sop of 'abcde') {
      await latest(sop).sendRest();
    }
    await wait(3000);
    expect(reported()).toEqual([
      'frames a',
      'frames b',
      'frames c',
      'frames d',
      'frames e',
      'memory full',
    ]);
    expect(latest('f').isAborted).toBe(true);
    expect(latest('g')).toBeUndefined();
    expect(getCloudFileStats()).toMatchObject({ complete: 5, memoryMb: 100, budgetMb: 100 });

    // Its size is known now: no request just to find out that it does not fit.
    prefetch('f');
    await settle();
    expect(requests).toHaveLength(6);
  });

  test('the background replaces files that were looked at, except the last eight', async () => {
    configureCloudFiles({ getRequestHeaders: () => ({}), maxMemoryMB: 200 });
    for (const sop of 'abcdefghi') {
      await show(sop);
    }
    mockVisibleFiles = [];
    prefetch('jkl');
    await settle();
    for (const sop of 'jk') {
      await latest(sop).sendRest();
    }
    await wait(1000);
    expect(removed()).toEqual(['a']);
    expect(reports).toContain('memory full');
    expect(isCloudFileComplete(keyOf('k'))).toBe(true);
    expect(latest('l').isAborted).toBe(true);
  });

  test('the screen always gets its file: first the ones shown long ago leave', async () => {
    for (const sop of 'abc') {
      await show(sop);
    }
    mockVisibleFiles = [keyOf('c')];
    prefetch('de');
    await settle();
    await latest('d').sendRest();
    await latest('e').sendRest();
    expect(getCloudFileStats().memoryMb).toBe(100);

    await show('f');
    expect(removed()).toEqual(['a']);
    await show('g');
    await show('h');
    expect(removed()).toEqual(['a', 'b', 'c']);
    expect(isCloudFileComplete(keyOf('h'))).toBe(true);
  });

  test('a removed file is downloaded again when it is needed', async () => {
    for (const sop of 'abcdef') {
      await show(sop);
    }
    expect(removed()).toEqual(['a']);
    requests = [];
    const frame = ask('a', 1);
    await settle();
    await latest('a').sendRest();
    expect(frame.frame).toEqual(jpegFrame(1, FRAME_BYTES));
  });

  test('behind another viewer tab: no background downloads and little memory', async () => {
    configureCloudFiles({ getRequestHeaders: () => ({}), maxMemoryMB: 1000 });
    for (const sop of 'abcdefgh') {
      await show(sop);
    }
    prefetch('i');
    const still = ask('j', 0, false);
    await settle();
    mockMemoryListener({ behindOtherViewer: true });
    await settle();
    expect(reports).toContain('memory full');
    expect(still.error.kind).toBe('released');
    expect(running()).not.toContain('i');
    expect(running()).not.toContain('j');
    expect(getCloudFileStats().memoryMb).toBeLessThanOrEqual(128);
    expect(isCloudFileComplete(keyOf('h'))).toBe(true);
  });

  test('out of memory: the request fails as such and the budget shrinks', async () => {
    configureCloudFiles({ getRequestHeaders: () => ({}), maxMemoryMB: 1000 });
    await show('a');
    const frame = ask('b', 0);
    await settle();
    await latest('b').drop(new RangeError('Array buffer allocation failed'));
    expect(frame.error.message).toBe('Array buffer allocation failed');
    expect(getCloudFileStats().budgetMb).toBeLessThan(1000);
  });
});
