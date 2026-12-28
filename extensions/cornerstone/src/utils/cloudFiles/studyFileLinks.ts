/**
 * Short-lived, read-only links to the image files of a study, so large clips download straight
 * from Azure Blob Storage (PACS: GET {wadoRoot}/studies/{uid}/file-links). Everything works
 * without them: no link means the file comes from the PACS.
 *
 * A link opens patient images without a login. Never log one or put it in an event.
 */

type FileLinksAnswer = {
  enabled?: boolean;
  expiresInSeconds?: number;
  files?: { sopInstanceUid: string; url: string }[];
};

type StudyLinks = {
  /** SOP Instance UID -> address of the compressed DICOM file as it was received. */
  links: Map<string, string>;
  requestedAt: number;
  renewAt: number;
  expiresAt: number;
  pending: Promise<void> | null;
};

type HeadersProvider = () => Record<string, string>;

/** A picture does not wait longer than this for the links; its file then comes from the PACS. */
const LINK_WAIT_MS = 3000;
const LINK_REQUEST_TIMEOUT_MS = 20_000;
/** New links are fetched this long before the old ones stop working. */
const RENEW_BEFORE_EXPIRY_MS = 2 * 60_000;
/** Wait before asking again after a failure, or for an instance that had no link yet. */
const ASK_AGAIN_AFTER_MS = 20_000;
/** A refused link is renewed at once, but not by every file of the study at the same time. */
const MIN_REFRESH_INTERVAL_MS = 5000;
/** Storage never answered: after this many files the PACS is used for a while. */
const MAX_FIRST_STORAGE_FAILURES = 2;
const TRY_STORAGE_AGAIN_AFTER_MS = 10 * 60_000;
/**
 * A network that swallows the requests costs every study the wait for an answer. So this pause is
 * longer and kept when the page is loaded again.
 */
const SILENT_STORAGE_PAUSE_MS = 60 * 60_000;
const SILENT_STORAGE_KEY = 'medpacs:storageSilentUntil';

let isEnabled = false;
let getRequestHeaders: HeadersProvider = () => ({});

const studies = new Map<string, StudyLinks>();
/** PACS addresses that do not give links (switched off, or an older PACS). */
const serversWithoutLinks = new Set<string>();
let storageWorked = false;
let firstStorageFailures = 0;
let storageBlockedUntil = 0;

function configureStudyFileLinks(options: {
  enabled: boolean;
  getRequestHeaders: HeadersProvider;
}): void {
  isEnabled = options.enabled;
  getRequestHeaders = options.getRequestHeaders;
  storageBlockedUntil = Math.max(storageBlockedUntil, readSilentUntil());
}

function readSilentUntil(): number {
  try {
    const until = Number(localStorage.getItem(SILENT_STORAGE_KEY)) || 0;
    return until <= Date.now() + SILENT_STORAGE_PAUSE_MS ? until : 0;
  } catch {
    return 0;
  }
}

function rememberSilentUntil(until: number): void {
  try {
    localStorage.setItem(SILENT_STORAGE_KEY, String(until));
  } catch {
    // Private mode or full: the next page load finds out again.
  }
}

function parseInstanceKey(instanceKey: string) {
  const match = /^(https?:\/\/.+\/studies\/[^/]+)\/series\/[^/]+\/instances\/([^/?#]+)$/i.exec(
    instanceKey
  );
  return match ? { studyUrl: match[1], sopInstanceUid: match[2] } : null;
}

function getServer(studyUrl: string): string {
  return studyUrl.slice(0, studyUrl.toLowerCase().lastIndexOf('/studies/'));
}

function canUseLinks(studyUrl: string): boolean {
  return (
    isEnabled && Date.now() >= storageBlockedUntil && !serversWithoutLinks.has(getServer(studyUrl))
  );
}

async function fetchLinks(studyUrl: string, study: StudyLinks): Promise<void> {
  const response = await fetch(`${studyUrl}/file-links`, {
    headers: { Accept: 'application/json', ...getRequestHeaders() },
    cache: 'no-store',
    signal: AbortSignal.timeout(LINK_REQUEST_TIMEOUT_MS),
  });
  const isMissingRoute = [404, 405, 501].includes(response.status);
  if (!response.ok && !isMissingRoute) {
    return;
  }

  const answer: FileLinksAnswer = isMissingRoute ? {} : await response.json();
  if (!answer.enabled) {
    serversWithoutLinks.add(getServer(studyUrl));
    return;
  }

  const lifetimeMs = (Number(answer.expiresInSeconds) || 0) * 1000;
  study.expiresAt = study.requestedAt + lifetimeMs;
  study.renewAt = study.expiresAt - Math.min(RENEW_BEFORE_EXPIRY_MS, lifetimeMs / 2);
  study.links = new Map(
    (answer.files ?? []).map(({ sopInstanceUid, url }) => [sopInstanceUid, url])
  );
}

/** `studyUrl`: {wadoRoot}/studies/{StudyInstanceUID}. */
function requestStudyFileLinks(studyUrl: string): void {
  if (!canUseLinks(studyUrl)) {
    return;
  }
  const study: StudyLinks = studies.get(studyUrl) ?? {
    links: new Map(),
    requestedAt: 0,
    renewAt: 0,
    expiresAt: 0,
    pending: null,
  };
  if (study.pending) {
    return;
  }
  studies.set(studyUrl, study);
  study.requestedAt = Date.now();
  study.renewAt = study.requestedAt + ASK_AGAIN_AFTER_MS;
  study.pending = fetchLinks(studyUrl, study)
    // PACS not reachable or too slow: asked again later, the files come from the PACS meanwhile.
    .catch(() => {})
    .finally(() => {
      study.pending = null;
    });
}

/** The studies in the address bar. */
function getOpenStudyUids(): string[] {
  const uids: string[] = [];
  new URLSearchParams(window.location.search).forEach((value, name) => {
    if (name.toLowerCase() === 'studyinstanceuids') {
      uids.push(...value.split(',').filter(Boolean));
    }
  });
  return uids;
}

/** The study in the address bar opens: ask now, so the links are there for its first picture. */
function requestOpenStudyFileLinks(sourceConfig?: {
  wadoRoot?: string;
  instanceTransferSyntax?: { enabled?: boolean };
}): void {
  if (!sourceConfig?.wadoRoot || !sourceConfig.instanceTransferSyntax?.enabled) {
    return;
  }
  getOpenStudyUids().forEach(uid =>
    requestStudyFileLinks(`${sourceConfig.wadoRoot}/studies/${uid}`)
  );
}

/**
 * The link of one instance, or null when its file has to come from the PACS.
 * `refused`: storage did not accept the link it was given before.
 */
async function getStudyFileLink(
  instanceKey: string,
  { refused = false }: { refused?: boolean } = {}
): Promise<string | null> {
  const instance = parseInstanceKey(instanceKey);
  if (!instance || !canUseLinks(instance.studyUrl)) {
    return null;
  }

  const { studyUrl, sopInstanceUid } = instance;
  const known = studies.get(studyUrl);
  const age = Date.now() - (known?.requestedAt ?? 0);
  // An instance without a link: the study was still being sent when the links were made.
  const isMissing = !known?.links.has(sopInstanceUid);
  if (
    !known ||
    Date.now() >= known.renewAt ||
    (refused && age > MIN_REFRESH_INTERVAL_MS) ||
    (isMissing && age > ASK_AGAIN_AFTER_MS)
  ) {
    requestStudyFileLinks(studyUrl);
  }

  const study = studies.get(studyUrl);
  if (study?.pending && (isMissing || refused || Date.now() >= study.expiresAt)) {
    await Promise.race([study.pending, new Promise(resolve => setTimeout(resolve, LINK_WAIT_MS))]);
  }

  return study && canUseLinks(studyUrl) && Date.now() < study.expiresAt
    ? (study.links.get(sopInstanceUid) ?? null)
    : null;
}

/** Storage answered the browser: a later network failure is only temporary. */
function reportStorageWorked(): void {
  storageWorked = true;
}

function hasStorageWorked(): boolean {
  return storageWorked;
}

/**
 * The browser could not read from storage. Returns true when it is worth trying again (it worked
 * before). When it never worked, the storage account has no CORS rule for this viewer address or
 * the network blocks it. `isSilent`: there was no answer at all, not even a refusal.
 */
function reportStorageUnreachable({ isSilent = false }: { isSilent?: boolean } = {}): boolean {
  if (storageWorked) {
    return true;
  }
  firstStorageFailures += 1;
  if (firstStorageFailures >= MAX_FIRST_STORAGE_FAILURES) {
    firstStorageFailures = 0;
    storageBlockedUntil =
      Date.now() + (isSilent ? SILENT_STORAGE_PAUSE_MS : TRY_STORAGE_AGAIN_AFTER_MS);
    if (isSilent) {
      rememberSilentUntil(storageBlockedUntil);
    }
    console.warn(
      '[cloudFiles] Files cannot be read directly from storage, so they come through the PACS. ' +
        (isSilent
          ? 'Storage does not answer: check that the network allows its address. Next try in an hour.'
          : `Check the storage account's CORS rule for ${window.location.origin}.`)
    );
  }
  return false;
}

/** Another study opens. */
function resetStudyFileLinks(): void {
  studies.clear();
}

export {
  configureStudyFileLinks,
  getOpenStudyUids,
  getStudyFileLink,
  hasStorageWorked,
  reportStorageUnreachable,
  reportStorageWorked,
  requestOpenStudyFileLinks,
  resetStudyFileLinks,
};
