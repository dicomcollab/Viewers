const DEFAULT_PORT = 17890;
const DEFAULT_TIMEOUT_MS = 800;

export type LocalCacheReadyResult = {
  ready: boolean;
  studyInstanceUid: string;
  status?: string;
};

function getLocalCacheBaseUrl(): string {
  const fromWindow = (window as Window & { __MEDPACS_LOCAL_CACHE_URL__?: string })
    .__MEDPACS_LOCAL_CACHE_URL__;
  if (fromWindow && typeof fromWindow === 'string') {
    return fromWindow.replace(/\/$/, '');
  }
  return `http://127.0.0.1:${DEFAULT_PORT}`;
}

/**
 * Ask the MedPacsLocalCache Windows service whether a study is ready on disk.
 * Fail-open: any network/timeout error returns ready=false so cloud open continues.
 */
export async function probeLocalCacheReady(
  studyInstanceUid: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<LocalCacheReadyResult> {
  const uid = (studyInstanceUid || '').trim();
  if (!uid) {
    return { ready: false, studyInstanceUid: uid };
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${getLocalCacheBaseUrl()}/api/studies/${encodeURIComponent(uid)}/ready`;
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      mode: 'cors',
      cache: 'no-store',
    });
    if (!response.ok) {
      return { ready: false, studyInstanceUid: uid };
    }
    const json = (await response.json()) as { ready?: boolean; status?: string };
    return {
      ready: !!json.ready,
      studyInstanceUid: uid,
      status: json.status,
    };
  } catch {
    return { ready: false, studyInstanceUid: uid };
  } finally {
    window.clearTimeout(timer);
  }
}

export function buildLocalDicomJsonViewerPath(
  mode: string,
  studyInstanceUid: string
): string {
  const base = getLocalCacheBaseUrl();
  const dicomJsonUrl = `${base}/api/studies/${encodeURIComponent(studyInstanceUid)}/dicomjson`;
  const params = new URLSearchParams();
  params.set('url', dicomJsonUrl);
  params.set('StudyInstanceUIDs', studyInstanceUid);
  const modePart = (mode || 'viewer').replace(/^\//, '');
  return `/${modePart}/dicomjson?${params.toString()}`;
}
