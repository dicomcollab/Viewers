/** @jest-environment node */
import {
  configureStudyFileLinks,
  getStudyFileLink,
  reportStorageUnreachable,
  requestOpenStudyFileLinks,
  resetStudyFileLinks,
} from './studyFileLinks';

const MINUTE = 60_000;
let server = 0;
let study = '';
let calls: { url: string; headers: Record<string, string> }[] = [];
let answer: () => Promise<Response> | Response;
let warnings: jest.SpyInstance;
let saved: Record<string, string> = {};

const instance = (sop: string) => `${study}/series/2.3/instances/${sop}`;

const linksFor = (sops: string[], version = 1) =>
  Response.json({
    enabled: true,
    expiresInSeconds: 900,
    files: sops.map(sop => ({
      sopInstanceUid: sop,
      url: `https://storage.test/${sop}?v=${version}`,
    })),
  });

beforeEach(() => {
  jest.useFakeTimers({ now: 1_000_000 });
  (globalThis as any).window = { location: { origin: 'https://viewer.test' } };
  saved = {};
  (globalThis as any).localStorage = {
    getItem: (key: string) => saved[key] ?? null,
    setItem: (key: string, value: string) => {
      saved[key] = value;
    },
  };
  warnings = jest.spyOn(console, 'warn').mockImplementation(() => {});
  // The module remembers servers without links, so every test has its own server.
  server += 1;
  study = `https://pacs${server}.test/wadors/studies/1.2`;
  calls = [];
  answer = () => linksFor(['7', '8']);
  globalThis.fetch = jest.fn(async (url, init) => {
    calls.push({ url: String(url), headers: init.headers });
    return answer();
  }) as any;
  configureStudyFileLinks({
    enabled: true,
    getRequestHeaders: () => ({ Authorization: 'Bearer test' }),
  });
  resetStudyFileLinks();
});

afterEach(() => {
  jest.useRealTimers();
  warnings.mockRestore();
});

function openStudy(instanceTransferSyntax = { enabled: true }) {
  (globalThis as any).window.location.search = '?StudyInstanceUIDs=1.2';
  requestOpenStudyFileLinks({
    wadoRoot: study.replace('/studies/1.2', ''),
    instanceTransferSyntax,
  });
}

test('asks once when the study opens, with the login, and gives each instance its link', async () => {
  openStudy();
  const [a, b] = await Promise.all([
    getStudyFileLink(instance('7')),
    getStudyFileLink(instance('8')),
  ]);

  expect(a).toBe('https://storage.test/7?v=1');
  expect(b).toBe('https://storage.test/8?v=1');
  expect(calls).toEqual([
    {
      url: `${study}/file-links`,
      headers: { Accept: 'application/json', Authorization: 'Bearer test' },
    },
  ]);
});

test('renews before the links expire, without making anyone wait', async () => {
  await getStudyFileLink(instance('7'));
  jest.setSystemTime(Date.now() + 12 * MINUTE);
  await getStudyFileLink(instance('7'));
  expect(calls).toHaveLength(1);

  answer = () => linksFor(['7', '8'], 2);
  jest.setSystemTime(Date.now() + 1.5 * MINUTE);
  expect(await getStudyFileLink(instance('7'))).toContain('v=1');
  await jest.advanceTimersByTimeAsync(10);
  expect(await getStudyFileLink(instance('7'))).toContain('v=2');
  expect(calls).toHaveLength(2);
});

test('gets a new link after storage refused the old one', async () => {
  await getStudyFileLink(instance('7'));
  jest.setSystemTime(Date.now() + MINUTE);
  answer = () => linksFor(['7', '8'], 2);

  const links = await Promise.all([
    getStudyFileLink(instance('7'), { refused: true }),
    getStudyFileLink(instance('8'), { refused: true }),
  ]);
  expect(links.map(link => link.slice(-1))).toEqual(['2', '2']);
  expect(calls).toHaveLength(2);
});

test.each([
  ['switched off', () => Response.json({ enabled: false, files: [] })],
  ['an older PACS', () => new Response(null, { status: 404 })],
])('%s: uses the PACS and does not ask again', async (_name, give) => {
  answer = give;
  expect(await getStudyFileLink(instance('7'))).toBeNull();
  jest.setSystemTime(Date.now() + 5 * MINUTE);
  expect(await getStudyFileLink(instance('7'))).toBeNull();
  expect(calls).toHaveLength(1);
});

test('asks again after a while when the PACS had an error or the instance was not stored yet', async () => {
  answer = () => new Response(null, { status: 500 });
  expect(await getStudyFileLink(instance('9'))).toBeNull();
  expect(await getStudyFileLink(instance('9'))).toBeNull();
  expect(calls).toHaveLength(1);

  answer = () => linksFor(['7', '8']);
  jest.setSystemTime(Date.now() + MINUTE);
  expect(await getStudyFileLink(instance('9'))).toBeNull();
  expect(calls).toHaveLength(2);

  answer = () => linksFor(['7', '8', '9']);
  jest.setSystemTime(Date.now() + MINUTE);
  expect(await getStudyFileLink(instance('9'))).toContain('/9?');
});

test('does not wait for slow links longer than 3 seconds', async () => {
  answer = () => new Promise(resolve => setTimeout(() => resolve(linksFor(['7'])), 8000));
  const waiting = getStudyFileLink(instance('7'));
  await jest.advanceTimersByTimeAsync(3000);
  expect(await waiting).toBeNull();
  await jest.advanceTimersByTimeAsync(6000);
  expect(await getStudyFileLink(instance('7'))).toContain('/7?');
});

test('switched off in the settings: never asks', async () => {
  openStudy({ enabled: false });
  configureStudyFileLinks({ enabled: false, getRequestHeaders: () => ({}) });
  openStudy();
  expect(await getStudyFileLink(instance('7'))).toBeNull();
  expect(calls).toHaveLength(0);
});

test('a storage account the browser cannot read is left alone for ten minutes, with one hint', async () => {
  await getStudyFileLink(instance('7'));
  expect(reportStorageUnreachable()).toBe(false);
  expect(await getStudyFileLink(instance('8'))).toContain('/8?');
  expect(reportStorageUnreachable()).toBe(false);

  expect(await getStudyFileLink(instance('7'))).toBeNull();
  expect(warnings).toHaveBeenCalledTimes(1);
  expect(warnings.mock.calls[0][0]).toContain('https://viewer.test');
  expect(warnings.mock.calls[0][0]).not.toContain('storage.test');

  jest.setSystemTime(Date.now() + 10 * MINUTE);
  await getStudyFileLink(instance('7'));
  await jest.advanceTimersByTimeAsync(10);
  expect(await getStudyFileLink(instance('7'))).toContain('/7?');
});

test('a network that swallows the requests is remembered for an hour, also after a reload', async () => {
  const loadPage = () => {
    let page: typeof import('./studyFileLinks');
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      page = require('./studyFileLinks');
    });
    page.configureStudyFileLinks({ enabled: true, getRequestHeaders: () => ({}) });
    return page;
  };

  const first = loadPage();
  expect(await first.getStudyFileLink(instance('7'))).toContain('/7?');
  first.reportStorageUnreachable({ isSilent: true });
  first.reportStorageUnreachable({ isSilent: true });
  expect(await first.getStudyFileLink(instance('7'))).toBeNull();
  expect(JSON.stringify([saved, warnings.mock.calls])).not.toContain('storage.test');

  jest.setSystemTime(Date.now() + 59 * MINUTE);
  expect(await loadPage().getStudyFileLink(instance('7'))).toBeNull();
  jest.setSystemTime(Date.now() + MINUTE);
  expect(await loadPage().getStudyFileLink(instance('7'))).toContain('/7?');

  // The computer's clock was wrong.
  saved = { [Object.keys(saved)[0]]: String(Date.now() + 1000 * MINUTE) };
  expect(await loadPage().getStudyFileLink(instance('7'))).toContain('/7?');
});
