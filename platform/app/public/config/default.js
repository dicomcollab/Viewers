// Viewer app config — no credentials or deployment URLs in this file (served as app-config.js).
// Build-time public settings are injected by generate-app-config.mjs into
// window.__OHIF_BUILD_ENV__ (prepended to app-config.js). Never put credentials there.
// PACS access uses session JWT (cookie) or short-lived viewer-access tokens from RIS API.

// ---------------------------------------------------------------------------
// PACS integration: driven by cookie userPreferences_dicomSourceType (read at load):
//   "medpacs" -> medpacs; "dicom_service" -> azurepacs; missing/unknown -> medpacs
// medpacs = Med-PACS DICOMweb (session JWT / viewer-access Bearer, /api).
// azurepacs = DICOM service route (/dicomservice via resolver), same host as Med-PACS when proxied.
// ---------------------------------------------------------------------------
function readCookieRawForPacs(name) {
  if (typeof document === 'undefined' || !document.cookie) {
    return null;
  }
  const nameEQ = name + '=';
  const cookies = document.cookie.split(';');
  for (let i = 0; i < cookies.length; i++) {
    let cookie = cookies[i].trim();
    if (cookie.indexOf(nameEQ) === 0) {
      try {
        return decodeURIComponent(cookie.substring(nameEQ.length).trim());
      } catch (_) {
        return cookie.substring(nameEQ.length).trim();
      }
    }
  }
  return null;
}

function parseDicomSourceTypeCookieValue(raw) {
  if (raw == null || raw === '') {
    return null;
  }
  const trimmed = String(raw).trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    trimmed.startsWith('[') ||
    trimmed.startsWith('{')
  ) {
    try {
      return JSON.parse(trimmed);
    } catch (_) {
      return trimmed;
    }
  }
  return trimmed;
}

function resolvePacsIntegrationFromDicomSourceCookie() {
  const raw = readCookieRawForPacs('userPreferences_dicomSourceType');
  if (raw == null || raw === '') {
    return 'medpacs';
  }
  const v = String(parseDicomSourceTypeCookieValue(raw) ?? raw).trim();
  if (v === 'dicom_service') {
    return 'azurepacs';
  }
  if (v === 'medpacs') {
    return 'medpacs';
  }
  return 'medpacs';
}

const PACS_INTEGRATION = resolvePacsIntegrationFromDicomSourceCookie();

/**
 * Med-PACS WADO-RS frames requested in each instance's original (compressed) transfer syntax.
 * Selected via the RIS "Data Source Format" preference (dataSourceFormat).
 */
const ORIGINAL_SYNTAX_DATA_SOURCE = 'localviewer-original-dicom';
/** Azure PACS has no per-instance syntax source; transfer-syntax=* returns frames as stored. */
const AZURE_ORIGINAL_SYNTAX_DATA_SOURCE = 'frame-multipart-octet-wildcard';

/** User-facing names for the RIS "Data Source Format" values. */
const DATA_SOURCE_FORMAT_LABELS = {
  'localviewer-image-jpeg': 'Quick Preview (Standard Image)',
  'localviewer-application-dicom': 'Diagnostic View (Full DICOM Data)',
  'localviewer-raw-dicom': 'Advanced View (Detailed DICOM Layers)',
  [ORIGINAL_SYNTAX_DATA_SOURCE]: 'Original Quality (Compressed DICOM)',
  [AZURE_ORIGINAL_SYNTAX_DATA_SOURCE]: 'Original Quality (Compressed DICOM)',
};

function getDataSourceFormatLabel(name) {
  return DATA_SOURCE_FORMAT_LABELS[name] || name;
}

function resolveDataSourceNameForIntegration(name) {
  if (PACS_INTEGRATION === 'azurepacs' && name === ORIGINAL_SYNTAX_DATA_SOURCE) {
    return AZURE_ORIGINAL_SYNTAX_DATA_SOURCE;
  }
  return name;
}

/**
 * Public deployment settings from window.__OHIF_BUILD_ENV__ (build-time injection).
 * Never hardcode secrets here — they would be visible to every browser.
 * @param {string} key
 * @param {string} [fallback]
 */
function getBuildEnv(key, fallback) {
  if (typeof window !== 'undefined' && window.__OHIF_BUILD_ENV__) {
    const v = window.__OHIF_BUILD_ENV__[key];
    if (v != null && String(v).trim() !== '') {
      return String(v).trim();
    }
  }
  return fallback ?? '';
}

function resolveEnvValue(value, localDevFallback) {
  if (typeof value === 'string' && value.startsWith('%%') && value.endsWith('%%')) {
    return localDevFallback ?? '';
  }
  return value;
}

/** @deprecated use resolveEnvValue */
function resolveEnvUrl(value, localDevFallback) {
  return resolveEnvValue(value, localDevFallback);
}

function resolveEnvBoolean(value, fallback) {
  if (typeof value === 'string' && value.startsWith('%%') && value.endsWith('%%')) {
    return fallback;
  }
  const normalized = String(value).trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

// Demo route: study UID from public build env. Auth uses short-lived RIS JWT (never a static Basic token in the client).
const DEMO_STUDY_UID = getBuildEnv('DEMO_STUDY_UID', '');

function getCookie(name) {
  if (typeof document === 'undefined' || !document.cookie) return null;
  const nameEQ = name + '=';
  const cookies = document.cookie.split(';');
  for (let i = 0; i < cookies.length; i++) {
    let cookie = cookies[i].trim();
    if (cookie.indexOf(nameEQ) === 0) {
      try {
        return decodeURIComponent(cookie.substring(nameEQ.length).trim());
      } catch (_) {
        return cookie.substring(nameEQ.length).trim();
      }
    }
  }
  return null;
}

function isViewerSecureContext() {
  if (typeof window === 'undefined') return true;
  return window.location.protocol === 'https:' || window.location.hostname === 'localhost';
}

function setCookieOnViewer(name, value, options = {}) {
  if (typeof document === 'undefined' || !name || value == null) return false;
  const str = String(value);
  if (str.length > 3800) {
    console.warn(`[setCookieOnViewer] "${name}" length=${str.length} — skipped (browser limit)`);
    return false;
  }
  const secure = options.secure !== undefined ? options.secure : isViewerSecureContext();
  const sameSite = options.sameSite || 'lax';
  const maxAge = options.maxAge != null ? options.maxAge : 86400;
  const path = options.path || '/';
  let encoded;
  try {
    encoded = encodeURIComponent(str);
  } catch (_) {
    encoded = str;
  }
  const parts = [`${name}=${encoded}`, `path=${path}`, `max-age=${maxAge}`];
  if (secure) parts.push('Secure');
  parts.push(`SameSite=${sameSite.charAt(0).toUpperCase() + sameSite.slice(1).toLowerCase()}`);
  document.cookie = parts.join('; ');
  return document.cookie.split(';').some(part => part.trim().startsWith(`${name}=`));
}

const RIS_AUTH_COOKIE_NAMES = new Set([
  'token',
  'patientToken',
  'authSessionOnly',
  'accessToken',
  'authToken',
  'jwt',
]);

function shouldPersistRisAuthCookieName(name) {
  return RIS_AUTH_COOKIE_NAMES.has(name) || name.startsWith('userPreferences');
}

/**
 * Write AUTH_SESSION token + preference cookies on the viewer origin so reload keeps auth.
 */
function persistRisAuthSessionToCookies(data) {
  if (!data || typeof data !== 'object' || typeof document === 'undefined') return;

  const token = data.token && String(data.token).trim();
  if (token) {
    setCookieOnViewer('token', token);
  }

  const cookies = data.cookies;
  if (cookies && typeof cookies === 'object') {
    Object.keys(cookies).forEach(name => {
      if (!shouldPersistRisAuthCookieName(name)) return;
      const value = cookies[name];
      if (value == null || value === '') return;
      setCookieOnViewer(name, value);
    });
  }
}

/** In-memory auth from RIS postMessage when cookies cannot be shared cross-origin. */
let _risPostMessageAuth = {
  token: null,
  cookies: null,
  preferences: null,
};

function getRisPostMessageAuthToken() {
  const token = _risPostMessageAuth.token;
  return token && String(token).trim() ? String(token).trim() : null;
}

function getRisPostMessagePreferences() {
  return _risPostMessageAuth.preferences || null;
}

/**
 * Apply AUTH_SESSION payload from parent RIS (postMessage).
 * @param {{ token?: string, cookies?: Record<string, string>, preferences?: object }} data
 */
function coercePersistFlag(value) {
  return value === true || value === 'true';
}

function applyRisAuthSessionFromPostMessage(data) {
  if (!data || typeof data !== 'object') return;

  if (data.token && String(data.token).trim()) {
    _risPostMessageAuth.token = String(data.token).trim();
  }
  if (data.preferences && typeof data.preferences === 'object') {
    data.preferences = {
      ...data.preferences,
      persistViewerLayout: coercePersistFlag(data.preferences.persistViewerLayout),
      // Default false when RIS has not sent this flag yet (older RIS deploy).
      showToolCursor: coercePersistFlag(data.preferences.showToolCursor),
    };
    _risPostMessageAuth.preferences = data.preferences;
    _preferencesCache = data.preferences;
    _preferencesPromise = Promise.resolve(data.preferences);
  }
  if (data.cookies && typeof data.cookies === 'object') {
    _risPostMessageAuth.cookies = data.cookies;
    if (!_risPostMessageAuth.token) {
      const fromCookies =
        data.cookies.token || data.cookies.patientToken || data.cookies.accessToken || null;
      if (fromCookies) _risPostMessageAuth.token = String(fromCookies).trim();
    }
  }

  persistRisAuthSessionToCookies(data);
  if (data.preferences && typeof data.preferences === 'object') {
    const persistOn = coercePersistFlag(data.preferences.persistViewerLayout);
    const showToolCursorOn = coercePersistFlag(data.preferences.showToolCursor);
    data.preferences.persistViewerLayout = persistOn;
    data.preferences.showToolCursor = showToolCursorOn;
    setUserPreferenceCookie('persistViewerLayout', persistOn);
    setUserPreferenceCookie('showToolCursor', showToolCursorOn);
    mergePreferencesCache({
      persistViewerLayout: persistOn,
      showToolCursor: showToolCursorOn,
    });
    if (persistOn && data.preferences.viewerLayout) {
      setUserPreferenceCookie('viewerLayout', data.preferences.viewerLayout);
      mergePreferencesCache({ viewerLayout: data.preferences.viewerLayout });
    }
  }

  const sessionDataSourceFormat = acceptRisSessionDataSourceFormat(
    readDataSourceFormatFromRisPayload(data)
  );
  if (sessionDataSourceFormat) {
    mergePreferencesCache({ dataSourceFormat: sessionDataSourceFormat });
    applyDataSourceFormatBeforeAppStart(sessionDataSourceFormat);
  }

  // Keep early-bridge memory/sessionStorage in sync (iframe / new-tab handoff).
  if (typeof window !== 'undefined' && _risPostMessageAuth.token) {
    window.__RIS_AUTH_TOKEN = _risPostMessageAuth.token;
    try {
      sessionStorage.setItem('dicomris_auth_token', _risPostMessageAuth.token);
    } catch (_) {
      /* ignore */
    }
    window.__RIS_AUTH_RECEIVED = true;
    window.__RIS_AUTH_PENDING = false;
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('RIS_AUTH_SESSION', { detail: data }));
  }
}

function getTokenFromCookie() {
  // Prefer in-memory token from RIS postMessage handoff (cross-origin iframe / new tab).
  if (typeof window !== 'undefined' && window.__RIS_AUTH_TOKEN) {
    return window.__RIS_AUTH_TOKEN;
  }
  const fromCookie =
    getCookie('token') ||
    getCookie('patientToken') ||
    getCookie('accessToken') ||
    getCookie('authToken') ||
    getCookie('jwt');
  if (fromCookie) return fromCookie;

  return getRisPostMessageAuthToken();
}

// RIS environment toggle — set VIEWER_IS_DEV=true in .env for local RIS dev.
const isDev = resolveEnvBoolean(getBuildEnv('VIEWER_IS_DEV', ''), false);
// true = accept AUTH_SESSION postMessage from RIS; false = cookie auth only (shared domain).
const RIS_AUTH_SESSION_ENABLED = resolveEnvBoolean(
  getBuildEnv('RIS_AUTH_SESSION_ENABLED', 'true'),
  true
);

// URLs from public build env; localhost fallbacks only for local dev keys when unset.
const RIS_DEV_PORTAL_ORIGIN = getBuildEnv('RIS_DEV_PORTAL_ORIGIN', 'http://localhost:5173');
const RIS_PROD_PORTAL_ORIGIN = getBuildEnv('RIS_PROD_PORTAL_ORIGIN', '');
const RIS_DEV_API_BASE = getBuildEnv('RIS_DEV_API_BASE', 'http://localhost:5001');
const RIS_PROD_API_BASE = getBuildEnv('RIS_PROD_API_BASE', '');
const RIS_PORTAL_ORIGIN = isDev ? RIS_DEV_PORTAL_ORIGIN : RIS_PROD_PORTAL_ORIGIN;
const RIS_API_BASE = isDev ? RIS_DEV_API_BASE : RIS_PROD_API_BASE;

// When true, /dicomservice/* uses the same Bearer token as Med-PACS (cookieAuth).
const AZURE_PACS_PREFER_COOKIE_AUTH = true;

const MED_PACS_DICOMWEB_API_ROOT = getBuildEnv('MED_PACS_DICOMWEB_API_ROOT', '');
// Legacy separate /wadouri path (JPEG WADO-URI). Raw DICOM WADO-URI uses MED_PACS_DICOMWEB_API_ROOT + query params.
const MED_PACS_DICOMWEB_WADOURI_ROOT = getBuildEnv('MED_PACS_DICOMWEB_WADOURI_ROOT', '');
/** Optional override for archived-study WADO-RS root (default: primary /api → /archive/api). */
const MED_PACS_ARCHIVE_DICOMWEB_API_ROOT = getBuildEnv('MED_PACS_ARCHIVE_DICOMWEB_API_ROOT', '');
/** Optional override for archived-study WADO-URI root (default: primary /wadouri → /archive/wadouri). */
const MED_PACS_ARCHIVE_DICOMWEB_WADOURI_ROOT = getBuildEnv(
  'MED_PACS_ARCHIVE_DICOMWEB_WADOURI_ROOT',
  ''
);

let _cachedAzurePacsToken = null;

function getAzurePacsToken() {
  if (AZURE_PACS_PREFER_COOKIE_AUTH) {
    return null;
  }
  return _cachedAzurePacsToken;
}

function updateAzurePacsTokenEverywhere(newToken) {
  if (
    PACS_INTEGRATION !== 'azurepacs' ||
    AZURE_PACS_PREFER_COOKIE_AUTH ||
    !newToken ||
    typeof newToken !== 'string'
  ) {
    return;
  }
  _cachedAzurePacsToken = newToken;
  if (typeof window !== 'undefined') {
    window.AZURE_PACS_TOKEN = newToken;
    if (window.config && window.config.dataSources) {
      window.config.dataSources.forEach(function (ds) {
        if (
          ds.configuration &&
          Object.prototype.hasOwnProperty.call(ds.configuration, 'azureToken')
        ) {
          ds.configuration.azureToken = newToken;
        }
      });
    }
  }
}

// Azure PACS: same host as Med-PACS DICOMweb; your API proxies /dicomservice/* to Azure Healthcare DICOM.
// getAzureDicomV2BaseUrl() appends /v2; DicomWebDataSource maps .../v2 -> .../dicomservice when pacsIntegration is azurepacs.
const AZURE_DICOM_SERVICE_URL = getBuildEnv('AZURE_DICOM_SERVICE_URL', '');

function getAzureDicomV2BaseUrl() {
  const baseUrl = AZURE_DICOM_SERVICE_URL.replace(/\/v\d+\/?$/, '').replace(/\/$/, '');
  return `${baseUrl}/v2`;
}

var FRAME_RETRIEVAL_DATA_SOURCE_OPTIONS = [
  {
    sourceName: 'frame-multipart-octet-wildcard',
    friendlyName: 'Multipart octet-stream (transfer-syntax=*)',
    acceptHeader: ['multipart/related; type="application/octet-stream"; transfer-syntax=*'],
  },
  {
    sourceName: 'frame-multipart-octet-default',
    friendlyName: 'Multipart octet-stream (default 1.2.840.10008.1.2.1)',
    acceptHeader: [
      'multipart/related; type="application/octet-stream"; transfer-syntax=1.2.840.10008.1.2.1',
    ],
  },
  {
    sourceName: 'frame-multipart-octet-explicit',
    friendlyName: 'Multipart octet-stream (Little Endian Explicit)',
    acceptHeader: [
      'multipart/related; type="application/octet-stream"; transfer-syntax=1.2.840.10008.1.2.1',
    ],
  },
  {
    sourceName: 'frame-multipart-jp2-default',
    friendlyName: 'Multipart image/jp2 (default 1.2.840.10008.1.2.4.90)',
    acceptHeader: ['multipart/related; type="image/jp2"; transfer-syntax=1.2.840.10008.1.2.4.90'],
  },
  {
    sourceName: 'frame-multipart-jp2-90',
    friendlyName: 'Multipart image/jp2 (JPEG 2000 Lossless)',
    acceptHeader: ['multipart/related; type="image/jp2"; transfer-syntax=1.2.840.10008.1.2.4.90'],
  },
  {
    sourceName: 'frame-single-octet-wildcard',
    friendlyName: 'Single frame application/octet-stream (transfer-syntax=*)',
    acceptHeader: ['application/octet-stream; transfer-syntax=*'],
  },
  {
    sourceName: 'frame-any-default',
    friendlyName: 'Any (*/*, default application/octet-stream)',
    acceptHeader: ['*/*'],
  },
];

function getAzurePacsFrameRetrievalDataSources() {
  var baseUrl = getAzureDicomV2BaseUrl();
  var token = getAzurePacsToken();
  return FRAME_RETRIEVAL_DATA_SOURCE_OPTIONS.map(function (opt) {
    return {
      namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
      sourceName: opt.sourceName,
      configuration: {
        friendlyName: 'Azure PACS (Frame: ' + opt.friendlyName + ')',
        name: 'azure-pacs-v2-wadors',
        wadoUriRoot: baseUrl,
        qidoRoot: baseUrl,
        wadoRoot: baseUrl,
        qidoSupportsIncludeField: true,
        imageRendering: 'wadors',
        thumbnailRendering: 'wadors',
        enableStudyLazyLoad: true,
        supportsFuzzyMatching: true,
        supportsWildcard: true,
        staticWado: false,
        singlepart: 'bulkdata,video',
        bulkDataURI: {
          enabled: true,
          relativeResolution: 'studies',
          transform: function (url) {
            return url.replace('/pixeldata.mp4', '/rendered');
          },
        },
        omitQuotationForMultipartRequest: true,
        acceptHeader: opt.acceptHeader,
        isAzureDicomV2: true,
        azureToken: token,
        onConfiguration: function (config, context) {
          return applyMedPacsDicomWebRoots(config, context);
        },
      },
    };
  });
}

/** StudyInstanceUID(s) from the current URL query string. */
function getUrlStudyInstanceUids() {
  if (typeof window === 'undefined' || !window.location) {
    return null;
  }
  const urlParams = new URLSearchParams(window.location.search);
  return urlParams.get('StudyInstanceUIDs') || urlParams.get('studyInstanceUIDs');
}

/** True when the first StudyInstanceUID in the URL matches DEMO_STUDY_UID from .env. */
function urlStudyMatchesDemoUid() {
  if (!DEMO_STUDY_UID) {
    return false;
  }
  const studyUIDs = getUrlStudyInstanceUids();
  if (!studyUIDs) {
    return false;
  }
  return studyUIDs.split(',')[0].trim() === String(DEMO_STUDY_UID).trim();
}

// Helper function to check if we're on a demo route
function isDemoRoute() {
  if (typeof window === 'undefined' || !window.location) {
    return false;
  }
  const path = window.location.pathname;
  // Demo token only when URL study matches DEMO_STUDY_UID and path is a demo viewer route.
  return (
    urlStudyMatchesDemoUid() &&
    (path.includes('/viewer/demo') ||
      path.includes('/demo') ||
      path.includes('/localviewer-image-jpeg'))
  );
}

// Short-lived RIS JWT for demo route (fetched at runtime — never a static client credential).
let _cachedDemoAccessToken = null;
async function fetchDemoAccessToken() {
  if (_cachedDemoAccessToken) {
    return _cachedDemoAccessToken;
  }
  const studyUIDs = getUrlStudyInstanceUids();
  if (!studyUIDs) {
    return null;
  }
  const url = `${RIS_API_BASE}/api/v1/viewer/access-token`;
  try {
    const sessionToken = getTokenFromCookie();
    const headers = { 'Content-Type': 'application/json' };
    if (sessionToken) {
      headers.Authorization = `Bearer ${sessionToken}`;
      headers.token = sessionToken;
    }
    const res = await fetch(url, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({
        purpose: 'viewer-demo',
        studyInstanceUID: studyUIDs.split(',')[0],
      }),
    });
    const json = await res.json();
    if (json?.error === false && json?.data?.viewerAccessToken) {
      _cachedDemoAccessToken = json.data.viewerAccessToken;
      return _cachedDemoAccessToken;
    }
  } catch (_) {
    /* demo token unavailable */
  }
  return null;
}

/** @deprecated use urlStudyMatchesDemoUid */
function isDemoStudyOpen() {
  return urlStudyMatchesDemoUid();
}

/** @deprecated Static demo Basic credentials are never shipped to the client; always returns null. */
function getDemoEnvBasicAuthToken() {
  return null;
}

/** Demo route auth uses runtime JWT only — no baked-in Basic credential. */
function getDemoAuthHeaders() {
  return null;
}

function getDemoViewerAccessJwt() {
  if (!isDemoRoute()) {
    return null;
  }
  if (typeof window !== 'undefined' && window._demoViewerAccessToken) {
    return window._demoViewerAccessToken;
  }
  if (_cachedDemoAccessToken) {
    return _cachedDemoAccessToken;
  }
  return null;
}

function getDemoToken() {
  return getDemoViewerAccessJwt();
}

/**
 * Pathname relative to router basename (matches React Router), for auth route checks.
 */
function getAppPathnameForAuthRoutes() {
  if (typeof window === 'undefined' || !window.location) {
    return '';
  }
  let path = window.location.pathname || '';
  const cfg = window.config || {};
  let basename = cfg.routerBasename;
  if (basename == null || basename === '') {
    basename =
      typeof window.PUBLIC_URL !== 'undefined' && window.PUBLIC_URL ? window.PUBLIC_URL : '/';
  }
  basename = String(basename).replace(/\/$/, '');
  if (basename && basename !== '/' && path.startsWith(basename)) {
    path = path.slice(basename.length) || '/';
  }
  if (path && !path.startsWith('/')) {
    path = '/' + path;
  }
  return path;
}

/** Longitudinal viewer opened as /external/viewer — same UI as /viewer; JWT via ?accessToken= or RIS session */
function isExternalViewerRoute() {
  const path = getAppPathnameForAuthRoutes();
  return path === '/external/viewer' || path.startsWith('/external/viewer/');
}

/** Credential used for DICOMweb when pathname is /external/viewer (short-lived JWT via ?accessToken= or RIS session) */
function getExternalViewerAccessToken() {
  if (!isExternalViewerRoute()) {
    return null;
  }
  if (typeof window === 'undefined' || !window.location) {
    return null;
  }
  const urlParams = new URLSearchParams(window.location.search);
  const fromQuery = urlParams.get('accessToken') || urlParams.get('viewerAccessToken');
  if (fromQuery && fromQuery.trim()) {
    return fromQuery.trim();
  }
  return window._externalViewerAccessToken || getTokenFromCookie() || null;
}

/** @deprecated use getExternalViewerAccessToken — kept for callers expecting old name */
function getExternalViewerBasicToken() {
  return getExternalViewerAccessToken();
}

function getViewerProxyApiRoot() {
  return `${String(RIS_API_BASE).replace(/\/$/, '')}/api/v1/viewer/dicomweb`;
}

function getViewerProxyWadoUriRoot() {
  return `${String(RIS_API_BASE).replace(/\/$/, '')}/api/v1/viewer/wadouri`;
}

/**
 * DICOMweb always uses Med-PACS. Share / external / demo viewer-access JWTs
 * (aud: med-pacs) are Bearer credentials for the PACS API.
 * RIS is used only to mint those tokens and to check share-link expiry.
 */
function usesViewerAccessProxy() {
  return false;
}

function getActiveDicomWebApiRoot() {
  return usesViewerAccessProxy() ? getViewerProxyApiRoot() : MED_PACS_DICOMWEB_API_ROOT;
}

function getActiveDicomWebWadoUriRoot() {
  return usesViewerAccessProxy() ? getViewerProxyWadoUriRoot() : MED_PACS_DICOMWEB_WADOURI_ROOT;
}

function getShortCodeFromUrl() {
  if (typeof window === 'undefined' || !window.location) return null;
  const urlParams = new URLSearchParams(window.location.search);
  return urlParams.get('ShortCode') || urlParams.get('shortcode') || null;
}

// Cache for check-expiry to avoid multiple API calls (e.g. on load + initial layout events)
var _shareLinkExpiryCache = { apiResponse: null, expiryState: null, cacheKey: null, ts: 0 };
var SHARE_LINK_EXPIRY_CACHE_MS = 60000; // 1 minute - same shortCode reuses result

function readShareAccessTokenFromLocation() {
  if (typeof window === 'undefined' || !window.location) return '';
  const urlParams = new URLSearchParams(window.location.search);
  return (urlParams.get('accessToken') || urlParams.get('viewerAccessToken') || '').trim();
}

/**
 * Call RIS API to check if the share link (short code) is expired.
 * Sends the viewer-share JWT when the URL has one so the API can set accessGranted.
 * Stores result in window._shareLinkExpiry for use by getAuthorizationHeader.
 * Uses a short-lived cache so the API is only called once per shortCode per minute.
 * @param {string} shortCode
 * @returns {Promise<{ error: boolean, data?: { isExpired: boolean, pinRequired?: boolean, accessGranted?: boolean, tokenChecked?: boolean }, errorMessage?: string }>}
 */
async function checkShortCodeExpiry(shortCode) {
  if (!shortCode) return { error: true, errorMessage: 'No shortCode' };

  const accessToken = readShareAccessTokenFromLocation();
  const cacheKey = accessToken ? shortCode + ':with-token' : shortCode;
  const now = Date.now();
  if (
    _shareLinkExpiryCache.cacheKey === cacheKey &&
    _shareLinkExpiryCache.apiResponse != null &&
    now - _shareLinkExpiryCache.ts < SHARE_LINK_EXPIRY_CACHE_MS
  ) {
    if (typeof window !== 'undefined' && _shareLinkExpiryCache.expiryState) {
      window['_shareLinkExpiry'] = _shareLinkExpiryCache.expiryState;
    }
    return _shareLinkExpiryCache.apiResponse;
  }

  const url = `${RIS_API_BASE}/api/v1/shorturl/check-expiry/${encodeURIComponent(shortCode)}`;

  async function fetchExpiry(token) {
    const headers = {};
    if (token) {
      headers.Authorization = 'Bearer ' + token;
    }
    const res = await fetch(url, Object.keys(headers).length ? { headers: headers } : undefined);
    return res.json();
  }

  try {
    let json;
    try {
      json = await fetchExpiry(accessToken);
    } catch (withTokenErr) {
      if (!accessToken) {
        throw withTokenErr;
      }
      json = await fetchExpiry('');
    }
    const expiryState =
      json.error === false && json.data
        ? {
            shortCode: json.data.shortCode || shortCode,
            isExpired: json.data.isExpired,
            expiresAt: json.data.expiresAt,
            studyInstanceUID: json.data.studyInstanceUID,
            pinRequired: json.data.pinRequired,
            accessGranted: json.data.accessGranted === true,
            tokenChecked: json.data.tokenChecked === true,
            viewerAccessToken: json.data.viewerAccessToken || accessToken || null,
          }
        : { isExpired: true };
    if (typeof window !== 'undefined') {
      window['_shareLinkExpiry'] = expiryState;
      if (expiryState.viewerAccessToken) {
        window._shareLinkViewerAccessToken = expiryState.viewerAccessToken;
      }
    }
    _shareLinkExpiryCache = {
      apiResponse: json,
      expiryState: expiryState,
      cacheKey: cacheKey,
      ts: now,
    };
    return json;
  } catch (err) {
    const expiryState = { isExpired: true, error: err?.message };
    if (typeof window !== 'undefined') {
      window['_shareLinkExpiry'] = expiryState;
    }
    const apiResponse = { error: true, errorMessage: err?.message || 'check-expiry failed' };
    _shareLinkExpiryCache = {
      apiResponse: apiResponse,
      expiryState: expiryState,
      cacheKey: cacheKey,
      ts: now,
    };
    return apiResponse;
  }
}

function isShareLinkMode() {
  return !!getShortCodeFromUrl();
}

function getShareLinkExpiryResult() {
  return typeof window !== 'undefined' ? window['_shareLinkExpiry'] : null;
}

function getShareLinkAccessToken() {
  if (!isShareLinkMode()) return null;
  if (typeof window !== 'undefined' && window.location) {
    const urlParams = new URLSearchParams(window.location.search);
    const fromQuery = urlParams.get('accessToken') || urlParams.get('viewerAccessToken');
    if (fromQuery && fromQuery.trim()) {
      return fromQuery.trim();
    }
  }
  const result = getShareLinkExpiryResult();
  if (!result || result.isExpired) return null;
  if (typeof window !== 'undefined' && window._shareLinkViewerAccessToken) {
    return window._shareLinkViewerAccessToken;
  }
  return result.viewerAccessToken || null;
}

/** @deprecated — returns viewer-access JWT (Bearer), not Basic */
function getShareLinkBasicToken() {
  return getShareLinkAccessToken();
}

/**
 * Bearer token for PACS DICOMweb: share / external / demo viewer-access JWT, or session cookie JWT.
 */
function getViewerAccessBearerToken() {
  if (isShareLinkMode()) {
    return getShareLinkAccessToken();
  }
  if (isExternalViewerRoute()) {
    return getExternalViewerAccessToken();
  }
  if (isDemoRoute()) {
    return getDemoViewerAccessJwt();
  }
  return getTokenFromCookie();
}

function applyProxyAwareDicomWebRoots(config) {
  if (!usesViewerAccessProxy()) {
    return config;
  }
  const apiRoot = getViewerProxyApiRoot();
  const wadoUriRoot = getViewerProxyWadoUriRoot();
  const usesSeparateWadoUri =
    config.wadoUriRoot &&
    config.qidoRoot &&
    String(config.wadoUriRoot).replace(/\/$/, '') !== String(config.qidoRoot).replace(/\/$/, '');
  config.qidoRoot = apiRoot;
  config.wadoRoot = apiRoot;
  config.wadoUriRoot = usesSeparateWadoUri ? wadoUriRoot : apiRoot;
  return config;
}

/**
 * True when the viewer URL has archived=1 (RIS launch for Cool-storage studies).
 * @param {URLSearchParams|{archived?: string}|null|undefined} query
 */
function isArchivedStudyFromUrl(query) {
  const isArchivedFlag = value => {
    const v = value == null ? '' : String(value).trim().toLowerCase();
    return v === '1' || v === 'true' || v === 'yes';
  };

  if (query) {
    if (typeof query.get === 'function') {
      if (isArchivedFlag(query.get('archived'))) {
        return true;
      }
    } else if (isArchivedFlag(query.archived)) {
      return true;
    }
  }

  if (typeof window !== 'undefined' && window.location) {
    try {
      const params = new URLSearchParams(window.location.search || '');
      if (isArchivedFlag(params.get('archived'))) {
        return true;
      }
    } catch (_) {
      /* ignore */
    }
  }

  return false;
}

/** Archive WADO-RS / QIDO-style retrieve root: {host}/archive/api */
function getArchiveDicomWebApiRoot() {
  const override = String(MED_PACS_ARCHIVE_DICOMWEB_API_ROOT || '').replace(/\/$/, '');
  if (override) {
    return override;
  }
  const primary = String(MED_PACS_DICOMWEB_API_ROOT || '').replace(/\/$/, '');
  if (!primary) {
    return '';
  }
  if (/\/api$/i.test(primary)) {
    return primary.replace(/\/api$/i, '/archive/api');
  }
  return `${primary}/archive/api`;
}

/** Archive WADO-URI root: {host}/archive/wadouri */
function getArchiveDicomWebWadoUriRoot() {
  const override = String(MED_PACS_ARCHIVE_DICOMWEB_WADOURI_ROOT || '').replace(/\/$/, '');
  if (override) {
    return override;
  }
  const primaryUri = String(MED_PACS_DICOMWEB_WADOURI_ROOT || '').replace(/\/$/, '');
  if (primaryUri && /\/wadouri$/i.test(primaryUri)) {
    return primaryUri.replace(/\/wadouri$/i, '/archive/wadouri');
  }
  const archiveApi = getArchiveDicomWebApiRoot();
  if (!archiveApi) {
    return '';
  }
  if (/\/archive\/api$/i.test(archiveApi)) {
    return archiveApi.replace(/\/archive\/api$/i, '/archive/wadouri');
  }
  return `${archiveApi}/wadouri`;
}

/**
 * When archived=1: retrieve from Cool archive APIs (full DICOM only).
 * QIDO stays on primary Hot /api (study/series index still in SQL).
 * Forces wadouri so Lens does not call /frames (not stored in archive).
 */
function applyArchivedStudyDicomWebRoots(config, context) {
  if (!config || !isArchivedStudyFromUrl(context && context.query)) {
    return config;
  }

  const archiveApi = getArchiveDicomWebApiRoot();
  const archiveWadoUri = getArchiveDicomWebWadoUriRoot();
  if (!archiveApi) {
    console.warn(
      '[ArchiveStudy] archived=1 but MED_PACS_DICOMWEB_API_ROOT is empty; cannot rewrite WADO root.'
    );
    return config;
  }

  const primaryApi = String(MED_PACS_DICOMWEB_API_ROOT || '').replace(/\/$/, '');
  // Keep study/series QIDO on primary Hot API when possible.
  if (primaryApi && !usesViewerAccessProxy()) {
    config.qidoRoot = primaryApi;
  }

  config.wadoRoot = archiveApi;
  config.wadoUriRoot = archiveWadoUri || archiveApi;
  config.imageRendering = 'wadouri';
  config.thumbnailRendering = 'wadouri';
  // Archived Cool storage is Med-PACS archive WADO, not Azure DICOM service.
  config.isAzureDicomV2 = false;
  // Do not request JPEG WADO-URI transform — archive has no image-jpeg blobs.
  if (config.wadouriTransform) {
    delete config.wadouriTransform;
  }
  if (config.instanceTransferSyntax && typeof config.instanceTransferSyntax === 'object') {
    config.instanceTransferSyntax = Object.assign({}, config.instanceTransferSyntax, {
      enabled: false,
    });
  }
  // The archive has no image bundles.
  config.imageBundles = false;

  console.log(
    '[ArchiveStudy] archived=1 → wadoRoot=%s wadoUriRoot=%s imageRendering=wadouri (qidoRoot=%s)',
    config.wadoRoot,
    config.wadoUriRoot,
    config.qidoRoot
  );
  return config;
}

/** Keep PACS DICOMweb roots, then rewrite WADO to Cool archive when archived=1. */
function applyMedPacsDicomWebRoots(config, context) {
  config = applyProxyAwareDicomWebRoots(config);
  return applyArchivedStudyDicomWebRoots(config, context);
}

// Auth helpers exposed to extensions (no secrets on window)
if (typeof window !== 'undefined') {
  window.DEMO_STUDY_UID = DEMO_STUDY_UID;
  window.isDemoRoute = isDemoRoute;
  window.getDemoToken = getDemoToken;
  window.getDemoEnvBasicAuthToken = getDemoEnvBasicAuthToken;
  window.getDemoAuthHeaders = getDemoAuthHeaders;
  window.getDemoViewerAccessJwt = getDemoViewerAccessJwt;
  window.fetchDemoAccessToken = fetchDemoAccessToken;
  window.isExternalViewerRoute = isExternalViewerRoute;
  window.getExternalViewerAccessToken = getExternalViewerAccessToken;
  window.getExternalViewerBasicToken = getExternalViewerBasicToken;
  window.getViewerAccessBearerToken = getViewerAccessBearerToken;
  window.getRisPostMessageAuthToken = getRisPostMessageAuthToken;
  window.applyRisAuthSessionFromPostMessage = applyRisAuthSessionFromPostMessage;
  window.getShortCodeFromUrl = getShortCodeFromUrl;
  window.checkShortCodeExpiry = checkShortCodeExpiry;
  window.isShareLinkMode = isShareLinkMode;
  window.getShareLinkExpiryResult = getShareLinkExpiryResult;
  window.getShareLinkAccessToken = getShareLinkAccessToken;
  window.getShareLinkBasicToken = getShareLinkBasicToken;
  window.isArchivedStudyFromUrl = isArchivedStudyFromUrl;
  window.getArchiveDicomWebApiRoot = getArchiveDicomWebApiRoot;
  window.getArchiveDicomWebWadoUriRoot = getArchiveDicomWebWadoUriRoot;
  window.applyProxyAwareDicomWebRoots = applyProxyAwareDicomWebRoots;
  if (PACS_INTEGRATION === 'azurepacs') {
    if (!AZURE_PACS_PREFER_COOKIE_AUTH && _cachedAzurePacsToken) {
      window.AZURE_PACS_TOKEN = _cachedAzurePacsToken;
    }
    window.getAzurePacsToken = getAzurePacsToken;
    window.updateAzurePacsTokenEverywhere = updateAzurePacsTokenEverywhere;
    window.getAzureDicomV2BaseUrl = getAzureDicomV2BaseUrl;
  }
}

// ---------------------------------------------------------------------------
// RIS → viewer AUTH_SESSION handoff (postMessage).
// Needed when cookies cannot be shared (cross-origin iframe / Azure static apps).
// Protocol mirrors DicomRISFronted/src/Common/risViewerAuthBridge.js:
//   Viewer → RIS: { source: 'DICOMRIS_VIEWER', type: 'VIEWER_READY' }
//   RIS → Viewer: { source: 'DICOMRIS', type: 'AUTH_SESSION', token, cookies, preferences }
// ---------------------------------------------------------------------------
const RIS_AUTH_SS_TOKEN_KEY = 'dicomris_auth_token';
const RIS_AUTH_SS_RELOAD_KEY = 'dicomris_auth_reloaded';
const RIS_AUTH_HANDOFF_MAX_MS = 15000;

function getRisAuthAllowedOrigins() {
  return [RIS_DEV_PORTAL_ORIGIN, RIS_PROD_PORTAL_ORIGIN, RIS_PORTAL_ORIGIN].filter(Boolean);
}

function isEmbeddedOrPopupViewer() {
  try {
    if (window.opener && !window.opener.closed) return true;
    return window.parent && window.parent !== window;
  } catch (_) {
    return true;
  }
}

function setRisHostCookie(name, value) {
  if (!name || value == null || value === '') return;
  try {
    const encoded = encodeURIComponent(String(value));
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=${encoded}; path=/; max-age=86400; SameSite=Lax${secure}`;
  } catch (_) {
    /* ignore */
  }
}

let _lastRisAuthSessionPayload = null;
let _lastRisAuthSessionSignature = null;

function getRisAuthSessionSignature(payload) {
  try {
    return JSON.stringify([
      payload.token || '',
      payload.cookies || null,
      payload.preferences || null,
    ]);
  } catch (_) {
    return null;
  }
}

function applyRisAuthSessionPayload(payload) {
  if (!payload || typeof payload !== 'object') return false;

  // Up to three listeners (early bridge + two React bridges) receive the same message, and RIS
  // may answer every VIEWER_READY with an identical AUTH_SESSION; apply each distinct one once.
  const signature = getRisAuthSessionSignature(payload);
  if (
    payload === _lastRisAuthSessionPayload ||
    (signature && signature === _lastRisAuthSessionSignature)
  ) {
    _lastRisAuthSessionPayload = payload;
    return Boolean(window.__RIS_AUTH_RECEIVED);
  }
  _lastRisAuthSessionPayload = payload;
  _lastRisAuthSessionSignature = signature;

  // Shared apply path: in-memory token, preference cache, viewer-origin cookies.
  applyRisAuthSessionFromPostMessage(payload);

  const token =
    (typeof payload.token === 'string' && payload.token.trim()) ||
    getRisPostMessageAuthToken() ||
    '';
  const cookies = payload.cookies && typeof payload.cookies === 'object' ? payload.cookies : {};

  if (token) {
    window.__RIS_AUTH_TOKEN = token;
    try {
      sessionStorage.setItem(RIS_AUTH_SS_TOKEN_KEY, token);
    } catch (_) {
      /* ignore */
    }
    setRisHostCookie('token', token);
  }

  Object.keys(cookies).forEach(function (name) {
    if (!name) return;
    setRisHostCookie(name, cookies[name]);
  });

  // Flatten preferences object into userPreferences_* cookies when cookie map omitted them.
  const prefs = payload.preferences;
  if (prefs && typeof prefs === 'object' && !Array.isArray(prefs)) {
    Object.keys(prefs).forEach(function (key) {
      const cookieName = key.indexOf('userPreferences_') === 0 ? key : 'userPreferences_' + key;
      if (cookies[cookieName] != null) return;
      try {
        const val = prefs[key];
        const str = typeof val === 'string' ? val : JSON.stringify(val);
        setRisHostCookie(cookieName, str);
      } catch (_) {
        /* ignore */
      }
    });
  }

  window.__RIS_AUTH_RECEIVED = Boolean(token || Object.keys(cookies).length);
  window.__RIS_AUTH_PENDING = false;
  return window.__RIS_AUTH_RECEIVED;
}

function restoreRisAuthSessionFromStorage() {
  try {
    const token = sessionStorage.getItem(RIS_AUTH_SS_TOKEN_KEY);
    if (token && token.trim()) {
      window.__RIS_AUTH_TOKEN = token.trim();
      setRisHostCookie('token', token.trim());
      window.__RIS_AUTH_RECEIVED = true;
      window.__RIS_AUTH_PENDING = false;
      return true;
    }
  } catch (_) {
    /* ignore */
  }
  return false;
}

const VIEWER_READY_MIN_INTERVAL_MS = 1000;
let _lastViewerReadyAt = 0;

/**
 * All VIEWER_READY announcements go through here (early bridge and both React bridges).
 * RIS may answer each one with a fresh getPreferences + AUTH_SESSION, so keep them rare.
 */
function postViewerReadyToRis() {
  const now = Date.now();
  if (now - _lastViewerReadyAt < VIEWER_READY_MIN_INTERVAL_MS) {
    return;
  }
  _lastViewerReadyAt = now;
  const msg = { source: 'DICOMRIS_VIEWER', type: 'VIEWER_READY' };
  const origins = getRisAuthAllowedOrigins();
  const targets = [];
  try {
    if (window.opener && !window.opener.closed) targets.push(window.opener);
  } catch (_) {
    /* ignore */
  }
  try {
    if (window.parent && window.parent !== window) targets.push(window.parent);
  } catch (_) {
    /* ignore */
  }
  targets.forEach(function (target) {
    origins.forEach(function (origin) {
      try {
        target.postMessage(msg, origin);
      } catch (_) {
        /* ignore */
      }
    });
  });
}

function installRisAuthSessionBridge() {
  if (typeof window === 'undefined' || window.__RIS_AUTH_BRIDGE_INSTALLED) {
    return;
  }
  window.__RIS_AUTH_BRIDGE_INSTALLED = true;

  if (!RIS_AUTH_SESSION_ENABLED) {
    window.__RIS_AUTH_PENDING = false;
    console.log('[RisAuthSession] disabled (RIS_AUTH_SESSION_ENABLED=false) — using cookie auth');
    return;
  }

  restoreRisAuthSessionFromStorage();

  const allowed = {};
  getRisAuthAllowedOrigins().forEach(function (o) {
    allowed[o] = true;
  });

  const needsHandoff = isEmbeddedOrPopupViewer() && !getTokenFromCookie();
  window.__RIS_AUTH_PENDING = needsHandoff;

  window.addEventListener('message', function (event) {
    if (!event || !allowed[event.origin]) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.source !== 'DICOMRIS' || data.type !== 'AUTH_SESSION') return;

    const hadToken = Boolean(getTokenFromCookie());
    const applied = applyRisAuthSessionPayload(data);
    if (!applied) return;

    console.log('[RisAuthSession] AUTH_SESSION applied', {
      origin: event.origin,
      hadTokenBefore: hadToken,
    });

    // If study requests may already have fired without auth, reload once with token in sessionStorage.
    if (!hadToken && isEmbeddedOrPopupViewer()) {
      try {
        const reloadKey = RIS_AUTH_SS_RELOAD_KEY + ':' + location.pathname + location.search;
        if (!sessionStorage.getItem(reloadKey)) {
          sessionStorage.setItem(reloadKey, '1');
          window.location.reload();
        }
      } catch (_) {
        /* ignore */
      }
    }
  });

  if (!needsHandoff) {
    return;
  }

  // Back off (1s, 2s, 4s, ...) instead of announcing every 250ms until AUTH_SESSION arrives.
  postViewerReadyToRis();
  var startedAt = Date.now();
  var delayMs = 1000;
  var scheduleAnnounce = function () {
    setTimeout(function () {
      if (
        window.__RIS_AUTH_RECEIVED ||
        getTokenFromCookie() ||
        Date.now() - startedAt >= RIS_AUTH_HANDOFF_MAX_MS
      ) {
        window.__RIS_AUTH_PENDING = false;
        return;
      }
      postViewerReadyToRis();
      delayMs = Math.min(delayMs * 2, 4000);
      scheduleAnnounce();
    }, delayMs);
  };
  scheduleAnnounce();

  setTimeout(function () {
    window.__RIS_AUTH_PENDING = false;
  }, RIS_AUTH_HANDOFF_MAX_MS + 500);
}

if (typeof window !== 'undefined') {
  installRisAuthSessionBridge();
  window.applyRisAuthSessionPayload = applyRisAuthSessionPayload;
  window.postViewerReadyToRis = postViewerReadyToRis;
}

// Shared cache: one in-flight promise and resolved result so getPreferences is called only once per session
let _preferencesPromise = null;
let _preferencesCache = undefined;
let _preferencesApiPromise = null;
let _preferencesApiData = undefined;

const USER_PREFERENCES_COOKIE_PREFIX = 'userPreferences_';

/**
 * Parse a cookie value that may be a JSON string (e.g. "#d952e6" or "[{...}]")
 * @param {string} value - Raw cookie value
 * @returns {*} Parsed value or original string
 */
function parseCookieValue(value) {
  if (value == null || value === '') return value;
  const trimmed = String(value).trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    trimmed.startsWith('[') ||
    trimmed.startsWith('{')
  ) {
    try {
      return JSON.parse(trimmed);
    } catch (_) {
      return value;
    }
  }
  return value;
}

/**
 * Read all user preferences from cookies (keys: userPreferences_*).
 * Maps cookie names to preference keys and parses JSON where needed.
 * Hotkeys may be split across userPreferences_hotkeys_0, userPreferences_hotkeys_1, etc.
 * @returns {Object|null} Preferences object in API shape, or null if no preference cookies found
 */
function getPreferencesFromCookies() {
  const fromPostMessage = getRisPostMessagePreferences();
  if (fromPostMessage && typeof fromPostMessage === 'object') {
    if (fromPostMessage.viewerLayout) {
      return {
        ...fromPostMessage,
        persistViewerLayout: coercePersistFlag(fromPostMessage.persistViewerLayout),
      };
    }
  }
  if (typeof document === 'undefined' || !document.cookie) {
    console.log('[getPreferencesFromCookies] No document or document.cookie');
    return null;
  }
  const cookieString = document.cookie;
  const cookies = cookieString.split(';');
  const raw = {};
  const foundCookieNames = [];
  for (let i = 0; i < cookies.length; i++) {
    const trimmed = cookies[i].trim();
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx < 0) continue;
    const namePart = trimmed.slice(0, eqIdx).trim();
    let name;
    try {
      name = decodeURIComponent(namePart);
    } catch (_) {
      name = namePart;
    }
    name = name.replace(/^\uFEFF/, '').trim(); // BOM
    const value = trimmed.slice(eqIdx + 1).trim();
    let decoded;
    try {
      decoded = decodeURIComponent(value);
    } catch (e) {
      decoded = value;
    }
    // Match userPreferences_* cookies
    if (name.startsWith(USER_PREFERENCES_COOKIE_PREFIX)) {
      foundCookieNames.push(name);
      const key = name.slice(USER_PREFERENCES_COOKIE_PREFIX.length);
      if (key.startsWith('hotkeys_')) {
        const index = key.replace(/^hotkeys_/, ''); // "hotkeys_0" -> "0"
        if (!raw._hotkeysParts) raw._hotkeysParts = {};
        raw._hotkeysParts[index] = decoded;
      } else {
        raw[key] = decoded;
      }
      continue;
    }
    // Fallback: some backends set cookies as hotkeys_0, hotkeys_1 without userPreferences_ prefix
    if (name === 'hotkeys_0' || name === 'hotkeys_1' || /^hotkeys_\d+$/.test(name)) {
      const index = name.replace('hotkeys_', '');
      if (!raw._hotkeysParts) raw._hotkeysParts = {};
      raw._hotkeysParts[index] = decoded;
      foundCookieNames.push('(fallback) ' + name);
    }
  }
  const hasHotkeysParts = raw._hotkeysParts && Object.keys(raw._hotkeysParts).length > 0;
  // console.log(
  //   '[getPreferencesFromCookies] userPreferences_ cookies found:',
  //   foundCookieNames,
  //   '| hotkeys parts:',
  //   hasHotkeysParts ? Object.keys(raw._hotkeysParts) : 'none',
  //   '| cookie names in document.cookie:',
  //   cookieString
  //     .split(';')
  //     .map(s => s.trim().split('=')[0])
  //     .filter(Boolean)
  // );
  if (Object.keys(raw).length === 0 && !raw._hotkeysParts) return null;

  const prefs = {};
  if (raw._hotkeysParts) {
    const indices = Object.keys(raw._hotkeysParts).sort((a, b) => {
      const na = parseInt(a, 10);
      const nb = parseInt(b, 10);
      if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
      return String(a).localeCompare(String(b));
    });
    console.log(
      '[Hotkeys cookie] Found hotkeys parts:',
      indices,
      'part0 length=',
      raw._hotkeysParts[indices[0]]?.length
    );
    const parts = indices.map(i => raw._hotkeysParts[i]);
    let hotkeysStr = (parts[0] || '') + (parts.slice(1).join('') || '');
    // When hotkeys are split across cookies, the boundary has ..."previousSta" + "ge"... => ..."previousSta""ge"... Remove the duplicate "" so we get ..."previousStage"...
    hotkeysStr = hotkeysStr.replace(/""/g, '');
    try {
      let parsed = JSON.parse(hotkeysStr);
      while (typeof parsed === 'string') {
        parsed = JSON.parse(parsed);
      }
      prefs.hotkeys = Array.isArray(parsed) ? parsed : [];
      // [Hotkeys debug] Cookie hotkeys parsed
      const zoomIn = (prefs.hotkeys || []).find(h => h.commandName === 'scaleUpViewport');
      console.log(
        '[Hotkeys cookie] Parsed hotkeys count:',
        (prefs.hotkeys || []).length,
        'Zoom In (scaleUpViewport) keys:',
        zoomIn?.keys,
        'raw:',
        zoomIn
      );
    } catch (e) {
      console.warn(
        '[Hotkeys cookie] Parse failed:',
        e?.message || e,
        'hotkeysStr length:',
        hotkeysStr?.length
      );
      prefs.hotkeys = [];
    }
  }
  if (raw.globalLineColor != null) prefs.globalLineColor = parseCookieValue(raw.globalLineColor);
  if (raw.globalTextColor != null) prefs.globalTextColor = parseCookieValue(raw.globalTextColor);
  if (raw.globalToolColor != null) prefs.globalToolColor = parseCookieValue(raw.globalToolColor);
  if (raw.mousePreferences != null) {
    try {
      let parsed =
        typeof raw.mousePreferences === 'string'
          ? JSON.parse(raw.mousePreferences)
          : raw.mousePreferences;
      // Cookie may be double-encoded: "{\"bindings\":{\"WindowLevel\":\"Primary\",...}}"
      while (typeof parsed === 'string') {
        parsed = JSON.parse(parsed);
      }
      prefs.mousePreferences = parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
      prefs.mousePreferences = null;
    }
  }
  if (raw.cinePreferences != null) {
    try {
      let parsed =
        typeof raw.cinePreferences === 'string'
          ? JSON.parse(raw.cinePreferences)
          : raw.cinePreferences;
      while (typeof parsed === 'string') {
        parsed = JSON.parse(parsed);
      }
      prefs.cinePreferences = parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
      prefs.cinePreferences = null;
    }
  }
  if (raw.viewerLayout != null) {
    try {
      let parsed =
        typeof raw.viewerLayout === 'string' ? JSON.parse(raw.viewerLayout) : raw.viewerLayout;
      while (typeof parsed === 'string') {
        parsed = JSON.parse(parsed);
      }
      prefs.viewerLayout = parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
      prefs.viewerLayout = null;
    }
  }
  if (raw.persistViewerLayout != null) {
    prefs.persistViewerLayout = coercePersistFlag(parseCookieValue(raw.persistViewerLayout));
  }
  if (raw.showToolCursor != null) {
    prefs.showToolCursor = coercePersistFlag(parseCookieValue(raw.showToolCursor));
  }
  if (raw.tools != null) {
    try {
      let parsed = typeof raw.tools === 'string' ? JSON.parse(raw.tools) : raw.tools;
      // Cookie may be double-encoded (value stored as JSON string): "[{\"toolId\":...}]"
      while (typeof parsed === 'string') {
        parsed = JSON.parse(parsed);
      }
      prefs.tools = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
    } catch (_) {
      prefs.tools = [];
    }
  }
  if (raw.windowLevelPresets != null) {
    try {
      prefs.windowLevelPresets =
        typeof raw.windowLevelPresets === 'string'
          ? JSON.parse(raw.windowLevelPresets)
          : raw.windowLevelPresets;
    } catch (_) {
      prefs.windowLevelPresets = raw.windowLevelPresets;
    }
  }
  if (raw.dataSourceFormat != null) prefs.dataSourceFormat = parseCookieValue(raw.dataSourceFormat);

  const hasAny =
    prefs.hotkeys?.length > 0 ||
    prefs.globalLineColor != null ||
    prefs.globalTextColor != null ||
    prefs.globalToolColor != null ||
    (prefs.tools &&
      (Array.isArray(prefs.tools)
        ? prefs.tools.length > 0
        : Object.keys(prefs.tools).length > 0)) ||
    (prefs.mousePreferences && Object.keys(prefs.mousePreferences).length > 0) ||
    (prefs.cinePreferences && Object.keys(prefs.cinePreferences).length > 0) ||
    (prefs.viewerLayout && Object.keys(prefs.viewerLayout).length > 0) ||
    prefs.persistViewerLayout === true ||
    prefs.persistViewerLayout === false ||
    prefs.showToolCursor === true ||
    prefs.showToolCursor === false ||
    prefs.windowLevelPresets != null ||
    prefs.dataSourceFormat != null;
  const cookiePrefs = hasAny ? prefs : null;
  if (fromPostMessage && typeof fromPostMessage === 'object') {
    const persistFromCookie =
      cookiePrefs && cookiePrefs.persistViewerLayout != null
        ? coercePersistFlag(cookiePrefs.persistViewerLayout)
        : null;
    const showToolCursorFromCookie =
      cookiePrefs && cookiePrefs.showToolCursor != null
        ? coercePersistFlag(cookiePrefs.showToolCursor)
        : null;
    return {
      ...fromPostMessage,
      ...(cookiePrefs || {}),
      viewerLayout: cookiePrefs?.viewerLayout || fromPostMessage.viewerLayout || null,
      persistViewerLayout:
        persistFromCookie !== null
          ? persistFromCookie
          : coercePersistFlag(fromPostMessage.persistViewerLayout),
      // Older RIS / missing flag → false so tool-icon cursor stays off by default.
      showToolCursor:
        showToolCursorFromCookie !== null
          ? showToolCursorFromCookie
          : coercePersistFlag(fromPostMessage.showToolCursor),
    };
  }
  // Prefer explicit false when other prefs exist but showToolCursor cookie is absent.
  if (cookiePrefs && cookiePrefs.showToolCursor == null) {
    cookiePrefs.showToolCursor = false;
  }
  return cookiePrefs;
}

// Function to fetch preferences: first from cookies (userPreferences_*), then from API if no cookie data
async function fetchPreferences() {
  if (_preferencesCache !== undefined) {
    return _preferencesCache;
  }
  if (_preferencesPromise) {
    return _preferencesPromise;
  }
  _preferencesPromise = (async () => {
    try {
      const fromCookies = getPreferencesFromCookies();
      if (fromCookies != null) {
        _preferencesCache = fromCookies;
        const zoomIn = (fromCookies.hotkeys || []).find(h => h.commandName === 'scaleUpViewport');
        // console.log(
        //   '[fetchPreferences] Using cookie preferences. Hotkeys count=',
        //   (fromCookies.hotkeys || []).length,
        //   'Zoom In keys=',
        //   zoomIn?.keys
        // );
        return fromCookies;
      }

      const data = await requestPreferencesFromApi();
      if (data == null) {
        console.warn('No token found in cookie');
        return null;
      }
      _preferencesCache = data;
      return data;
    } catch (error) {
      console.error('Error fetching preferences:', error);
      _preferencesCache = null;
      return null;
    } finally {
      _preferencesPromise = null;
    }
  })();
  return _preferencesPromise;
}

// Optional: clear cache (e.g. after save so next read gets fresh data)
function clearPreferencesCache() {
  _preferencesPromise = null;
  _preferencesCache = undefined;
}

function mergePreferencesCache(partial) {
  if (!partial || typeof partial !== 'object') {
    return;
  }
  if (!_preferencesCache || typeof _preferencesCache !== 'object') {
    _preferencesCache = { ...partial };
    return;
  }
  _preferencesCache = { ..._preferencesCache, ...partial };
}

function setUserPreferenceCookie(key, value) {
  if (!key) return;
  const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  setCookieOnViewer('userPreferences_' + key, str);
}

async function waitForAuthToken(maxMs = 4000) {
  const started = Date.now();
  let token = getTokenFromCookie();
  while (!token && Date.now() - started < maxMs) {
    await new Promise(resolve => setTimeout(resolve, 200));
    token = getTokenFromCookie();
  }
  return token;
}

/** Failed GET for a token: auth failures are final for that token, others retry after a cooldown. */
let _preferencesApiFailure = null;
const PREFERENCES_API_RETRY_COOLDOWN_MS = 60000;

function isPreferencesApiBlocked(token) {
  if (!_preferencesApiFailure || _preferencesApiFailure.token !== token) {
    return false;
  }
  if (_preferencesApiFailure.status === 401 || _preferencesApiFailure.status === 403) {
    return true;
  }
  return Date.now() - _preferencesApiFailure.at < PREFERENCES_API_RETRY_COOLDOWN_MS;
}

/**
 * The only GET /preferences/getPreferences of the page. Every reader shares the
 * in-flight request and then the stored response; saves and resets update the
 * stored copy instead of fetching again. A failed request is not repeated for the
 * same token (see isPreferencesApiBlocked), so many readers cannot fan out into
 * many requests. Waiting for a token happens outside the shared request so a
 * reader that does not wait is never held up by one that does.
 */
async function requestPreferencesFromApi({ waitForTokenMs = 0 } = {}) {
  if (_preferencesApiData !== undefined) {
    return _preferencesApiData;
  }
  if (_preferencesApiPromise) {
    return _preferencesApiPromise;
  }
  let token = getTokenFromCookie();
  if (!token && waitForTokenMs > 0) {
    token = await waitForAuthToken(waitForTokenMs);
    if (_preferencesApiData !== undefined) {
      return _preferencesApiData;
    }
    if (_preferencesApiPromise) {
      return _preferencesApiPromise;
    }
  }
  if (!token || isPreferencesApiBlocked(token)) {
    return null;
  }
  _preferencesApiPromise = (async () => {
    let response;
    try {
      response = await fetch(`${RIS_API_BASE}/api/v1/preferences/getPreferences`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          Token: token,
        },
      });
    } catch (error) {
      _preferencesApiFailure = { token, status: 0, at: Date.now() };
      throw error;
    }
    if (!response.ok) {
      _preferencesApiFailure = { token, status: response.status, at: Date.now() };
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    const data = await response.json();
    _preferencesApiData = data;
    _preferencesApiFailure = null;
    return data;
  })().finally(() => {
    _preferencesApiPromise = null;
  });
  return _preferencesApiPromise;
}

function mergePreferencesApiData(partial) {
  if (_preferencesApiData && typeof _preferencesApiData === 'object' && partial) {
    _preferencesApiData = { ..._preferencesApiData, ...partial };
  }
}

async function fetchViewerLayoutFromApi() {
  try {
    const data = await requestPreferencesFromApi({ waitForTokenMs: 8000 });
    if (!data) {
      return null;
    }
    const persist = coercePersistFlag(data?.persistViewerLayout);
    const layout = data?.viewerLayout || null;
    setUserPreferenceCookie('persistViewerLayout', persist);
    mergePreferencesCache({ persistViewerLayout: persist });
    if (layout) {
      setUserPreferenceCookie('viewerLayout', layout);
      mergePreferencesCache({ viewerLayout: layout });
      if (_risPostMessageAuth.preferences && typeof _risPostMessageAuth.preferences === 'object') {
        _risPostMessageAuth.preferences = {
          ..._risPostMessageAuth.preferences,
          persistViewerLayout: persist,
          viewerLayout: layout,
        };
      }
    } else if (
      _risPostMessageAuth.preferences &&
      typeof _risPostMessageAuth.preferences === 'object'
    ) {
      _risPostMessageAuth.preferences = {
        ..._risPostMessageAuth.preferences,
        persistViewerLayout: persist,
      };
    }
    return { viewerLayout: layout, persistViewerLayout: persist };
  } catch (error) {
    console.warn('[fetchViewerLayoutFromApi]', error);
    return null;
  }
}

async function savePreferences(payload) {
  try {
    const token = payload?.viewerLayout ? await waitForAuthToken(8000) : getTokenFromCookie();
    if (!token) {
      console.warn('[savePreferences] No token found in cookie');
      return null;
    }
    if (!RIS_API_BASE) {
      console.warn(
        '[savePreferences] RIS_API_BASE is empty — set VIEWER_IS_DEV / RIS_DEV_API_BASE'
      );
      return null;
    }
    const response = await fetch(`${RIS_API_BASE}/api/v1/preferences/savePreferences`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Token: token,
      },
      body: JSON.stringify(payload || {}),
    });
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    if (payload?.viewerLayout) {
      const existingLayout = getPreferencesFromCookies()?.viewerLayout;
      const incoming = payload.viewerLayout;
      const mergedLayout =
        incoming?.standalone || incoming?.iframe
          ? {
              version: 2,
              standalone: incoming.standalone || existingLayout?.standalone || existingLayout,
              iframe: incoming.iframe || existingLayout?.iframe,
            }
          : incoming;
      setUserPreferenceCookie('viewerLayout', mergedLayout);
      console.log('[savePreferences] viewerLayout posted to RIS');
      mergePreferencesApiData({ ...payload, viewerLayout: mergedLayout });
    } else {
      mergePreferencesApiData(payload);
    }
    clearPreferencesCache();
    return await response.json();
  } catch (error) {
    console.error('Error saving preferences:', error);
    return null;
  }
}

const VIEWER_RESET_COOKIE_KEYS = [
  'hotkeys',
  'windowLevelPresets',
  'globalToolColor',
  'globalLineColor',
  'globalTextColor',
  'tools',
  'mousePreferences',
  'persistViewerLayout',
  'viewerLayout',
];

function expireCookie(name) {
  if (typeof document === 'undefined' || !name) return;
  document.cookie = `${name}=; path=/; max-age=0`;
}

function deleteUserPreferenceCookie(key) {
  expireCookie('userPreferences_' + key);
  for (let i = 0; i < 20; i++) {
    expireCookie('userPreferences_' + key + '_' + i);
  }
}

function notifyRisViewerPreferencesReset(preferences) {
  if (typeof window === 'undefined') return;
  const payload = {
    source: 'DICOMRIS_VIEWER',
    type: 'VIEWER_PREFERENCES_RESET',
    preferences: preferences || {},
  };
  let targetOrigin = '*';
  try {
    if (window.document?.referrer) {
      targetOrigin = new URL(window.document.referrer).origin;
    }
  } catch (_) {
    targetOrigin = '*';
  }
  const targets = [];
  try {
    if (window.parent && window.parent !== window) targets.push(window.parent);
  } catch (_) {
    /* ignore */
  }
  try {
    if (window.opener && !window.opener.closed) targets.push(window.opener);
  } catch (_) {
    /* ignore */
  }
  targets.forEach(win => {
    try {
      win.postMessage(payload, targetOrigin);
    } catch (_) {
      /* ignore */
    }
  });
}

function applyResetPreferencesLocally(prefs) {
  const persist = coercePersistFlag(prefs?.persistViewerLayout);
  const layout =
    prefs?.viewerLayout && typeof prefs.viewerLayout === 'object' ? prefs.viewerLayout : null;
  const next = {
    ...(prefs && typeof prefs === 'object' ? prefs : {}),
    persistViewerLayout: persist,
    viewerLayout: layout,
  };
  VIEWER_RESET_COOKIE_KEYS.forEach(deleteUserPreferenceCookie);
  for (let i = 0; i < 20; i++) {
    expireCookie('hotkeys_' + i);
  }

  const cookieWrites = {
    persistViewerLayout: persist,
    mousePreferences: next.mousePreferences,
    globalToolColor: next.globalToolColor,
    globalLineColor: next.globalLineColor,
    globalTextColor: next.globalTextColor,
    tools: Array.isArray(next.tools) ? next.tools : [],
    hotkeys: next.hotkeys,
  };
  if (layout) {
    cookieWrites.viewerLayout = layout;
  }
  Object.keys(cookieWrites).forEach(key => {
    if (cookieWrites[key] !== undefined) {
      setUserPreferenceCookie(key, cookieWrites[key]);
    }
  });

  _preferencesCache = next;
  _preferencesPromise = Promise.resolve(next);
  _preferencesApiData = next;
  if (_risPostMessageAuth.preferences && typeof _risPostMessageAuth.preferences === 'object') {
    _risPostMessageAuth.preferences = {
      ..._risPostMessageAuth.preferences,
      ...next,
      persistViewerLayout: persist,
      viewerLayout: layout,
    };
  }
  if (typeof window.resetViewerLayoutPersistence === 'function') {
    window.resetViewerLayoutPersistence({
      persistViewerLayout: persist,
      viewerLayout: layout,
    });
  }
  if (typeof window.applyDefaultViewerInteractionPreferences === 'function') {
    window.applyDefaultViewerInteractionPreferences();
  }
  notifyRisViewerPreferencesReset(next);
  return next;
}

async function resetViewerPreferences(payload) {
  try {
    const token = await waitForAuthToken(8000);
    if (!token) {
      throw new Error('[resetViewerPreferences] No token found in cookie');
    }
    if (!RIS_API_BASE) {
      throw new Error('[resetViewerPreferences] RIS_API_BASE is empty');
    }
    const body = {};
    if (Array.isArray(payload?.hotkeys) && payload.hotkeys.length > 0) {
      body.hotkeys = payload.hotkeys;
    }
    const response = await fetch(`${RIS_API_BASE}/api/v1/preferences/resetViewerPreferences`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Token: token,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    const data = await response.json();
    applyResetPreferencesLocally(data?.preferences || {});
    return data;
  } catch (error) {
    console.error('Error resetting viewer preferences:', error);
    throw error;
  }
}

const DATA_SOURCE_FORMAT_VERIFIED_KEY = 'ohifDataSourceFormatVerified';
const DATA_SOURCE_FORMAT_SWITCH_KEY_PREFIX = 'ohifDataSourceFormatSwitch:';

function normalizeDataSourceFormat(value) {
  const parsed = parseCookieValue(value);
  return typeof parsed === 'string' ? parsed.trim() : '';
}

function readDataSourceFormatCookie() {
  return normalizeDataSourceFormat(getCookie('userPreferences_dataSourceFormat'));
}

function readDataSourceFormatFromRisPayload(data) {
  const fromPreferences = normalizeDataSourceFormat(data?.preferences?.dataSourceFormat);
  if (fromPreferences) return fromPreferences;
  return normalizeDataSourceFormat(data?.cookies?.userPreferences_dataSourceFormat);
}

/**
 * Last value confirmed by GET getPreferences, with the cookie value seen at that time.
 * A cookie that can't be overwritten from the viewer (e.g. set on the RIS parent domain)
 * would otherwise keep winning over the newer API value on every load.
 * `stale`: older values the API value replaced. A RIS tab opened before the change keeps
 * sending its old value with every AUTH_SESSION message.
 */
function readVerifiedDataSourceFormat() {
  try {
    const parsed = JSON.parse(localStorage.getItem(DATA_SOURCE_FORMAT_VERIFIED_KEY) || 'null');
    if (parsed && typeof parsed.value === 'string' && parsed.value) {
      return {
        value: parsed.value,
        cookie: typeof parsed.cookie === 'string' ? parsed.cookie : '',
        stale: Array.isArray(parsed.stale) ? parsed.stale : [],
      };
    }
  } catch (_) {
    /* ignore */
  }
  return null;
}

function writeVerifiedDataSourceFormat(value, olderValues = []) {
  try {
    const previous = readVerifiedDataSourceFormat();
    const stale = new Set(olderValues);
    if (previous) {
      if (previous.value === value) {
        previous.stale.forEach(old => stale.add(old));
      } else {
        stale.add(previous.value);
      }
    }
    stale.delete(value);
    stale.delete('');
    localStorage.setItem(
      DATA_SOURCE_FORMAT_VERIFIED_KEY,
      JSON.stringify({ value, cookie: readDataSourceFormatCookie(), stale: [...stale] })
    );
  } catch (_) {
    /* ignore */
  }
}

/** API-verified value unless the cookie holds one not seen before; the API check then confirms it. */
function getPreferredDataSourceFormat() {
  const cookieValue = readDataSourceFormatCookie();
  const verified = readVerifiedDataSourceFormat();
  if (
    verified &&
    (!cookieValue || verified.cookie === cookieValue || verified.stale.includes(cookieValue))
  ) {
    return verified.value;
  }
  return cookieValue;
}

/** Values RIS sent to this page in AUTH_SESSION messages. */
const _risSessionDataSourceFormats = new Set();
let _dataSourceFormatVerifiedOnThisPage = false;

/**
 * The data source of an AUTH_SESSION message, or the API-verified one when the message holds a
 * value that was already replaced (the message has also written it to the cookie: put it back).
 */
function acceptRisSessionDataSourceFormat(value) {
  if (!value) return value;
  _risSessionDataSourceFormats.add(value);
  const verified = readVerifiedDataSourceFormat();
  if (!verified || verified.value === value) return value;
  if (!_dataSourceFormatVerifiedOnThisPage && !verified.stale.includes(value)) return value;
  setUserPreferenceCookie('dataSourceFormat', verified.value);
  writeVerifiedDataSourceFormat(verified.value, [value]);
  return verified.value;
}

function getAppStartupDataSourceName() {
  return typeof window !== 'undefined' ? window.__OHIF_STARTUP_DATA_SOURCE || null : null;
}

/** Data source named in the URL (/{mode}/{dataSource} or ?datasources=), which always wins. */
function getExplicitRouteDataSourceName() {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search || '');
    for (const [key, value] of params) {
      if (key.toLowerCase() === 'datasources' && value) return value;
    }
  } catch (_) {
    /* ignore */
  }
  const known = new Set(
    ((window.config && window.config.dataSources) || []).map(ds => ds && ds.sourceName)
  );
  const segments = (window.location.pathname || '').split('/').filter(Boolean);
  for (const segment of segments) {
    let name = segment;
    try {
      name = decodeURIComponent(segment);
    } catch (_) {
      /* ignore */
    }
    if (known.has(name)) return name;
  }
  return null;
}

/** Before the app has read its config, a new value only needs to replace the default. */
function applyDataSourceFormatBeforeAppStart(format) {
  if (!format || getAppStartupDataSourceName()) return false;
  const resolved = resolveDataSourceNameForIntegration(format);
  try {
    localStorage.setItem('defaultDataSourceName', resolved);
  } catch (_) {
    /* ignore */
  }
  if (typeof window !== 'undefined' && window.config) {
    window.config.defaultDataSourceName = resolved;
  }
  return true;
}

function showDataSourceSwitchNotice(fromName, toName) {
  if (typeof document === 'undefined' || !document.body) return;
  const id = 'ohif-data-source-switch-notice';
  if (document.getElementById(id)) return;
  const notice = document.createElement('div');
  notice.id = id;
  notice.setAttribute('role', 'status');
  notice.style.cssText =
    'position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:99999;background:#111827;color:#f9fafb;padding:12px 18px;border-radius:8px;box-shadow:0 10px 30px rgba(0,0,0,0.45);font-family:system-ui,-apple-system,sans-serif;font-size:14px;line-height:1.4;max-width:90vw;';
  notice.textContent = `Data source updated in RIS: switching from ${getDataSourceFormatLabel(fromName)} to ${getDataSourceFormatLabel(toName)}…`;
  document.body.appendChild(notice);
}

/**
 * Store the RIS data source preference (cookie + localStorage) and, if the running app
 * started with a different one, reload once so the new data source is used.
 */
function applyDataSourceFormatPreference(format) {
  const value = normalizeDataSourceFormat(format);
  if (!value) return;

  const previousCookie = readDataSourceFormatCookie();
  if (previousCookie !== value) {
    setUserPreferenceCookie('dataSourceFormat', value);
  }
  writeVerifiedDataSourceFormat(value, [previousCookie, ..._risSessionDataSourceFormats]);
  _dataSourceFormatVerifiedOnThisPage = true;
  mergePreferencesCache({ dataSourceFormat: value });
  mergePreferencesApiData({ dataSourceFormat: value });

  if (applyDataSourceFormatBeforeAppStart(value)) return;

  const resolved = resolveDataSourceNameForIntegration(value);
  try {
    localStorage.setItem('defaultDataSourceName', resolved);
  } catch (_) {
    /* ignore */
  }
  const startup = getAppStartupDataSourceName();
  const switchKey = `${DATA_SOURCE_FORMAT_SWITCH_KEY_PREFIX}${window.location.pathname}${window.location.search}`;
  if (startup === resolved) {
    try {
      sessionStorage.removeItem(switchKey);
    } catch (_) {
      /* ignore */
    }
    return;
  }
  if (getExplicitRouteDataSourceName()) return;

  // A reload to this same target already happened and did not stick: never loop.
  try {
    if (sessionStorage.getItem(switchKey) === resolved) {
      console.warn(
        `[DataSourcePreference] "${resolved}" differs from running "${startup}" but this page was already reloaded for it; not reloading again.`
      );
      return;
    }
    sessionStorage.setItem(switchKey, resolved);
  } catch (_) {
    return;
  }

  console.log(
    `[DataSourcePreference] RIS data source changed: ${startup} -> ${resolved}; reloading.`
  );
  showDataSourceSwitchNotice(startup, resolved);
  setTimeout(() => window.location.reload(), 600);
}

async function syncDataSourcePreferenceFromApi() {
  try {
    const data = await requestPreferencesFromApi({ waitForTokenMs: 8000 });
    if (data && data.dataSourceFormat) {
      applyDataSourceFormatPreference(data.dataSourceFormat);
    }
  } catch (error) {
    console.warn('[DataSourcePreference] Could not verify data source with RIS:', error);
  }
}

/**
 * Studies the user switched to the original data source because the PACS could not serve them in
 * the preferred format (written by dataSource406Fallback.js in the cornerstone extension):
 * { [StudyInstanceUIDs]: { from, to, at } }. Opening or reloading such a study with the source
 * that failed goes straight to the one that works. The saved preference is not changed.
 */
function applyRememberedStudyDataSource() {
  try {
    const { pathname, search, hash } = window.location;
    let studyKey = '';
    for (const [key, value] of new URLSearchParams(search)) {
      if (key.toLowerCase() === 'studyinstanceuids') studyKey = value;
    }
    if (!studyKey) return;
    const remembered = JSON.parse(localStorage.getItem('ohifStudyDataSourceFallback') || '{}')[
      studyKey
    ];
    if (!remembered || !remembered.to) return;
    const known = window.config.dataSources.some(ds => ds.sourceName === remembered.to);
    const explicit = getExplicitRouteDataSourceName();
    if (!known || (explicit || window.config.defaultDataSourceName) !== remembered.from) return;

    const segments = pathname.split('/').filter(Boolean);
    const index = segments.lastIndexOf(remembered.from);
    if (index !== -1) {
      segments[index] = remembered.to;
    } else if (!explicit && segments[segments.length - 1] === 'viewer') {
      segments.push(remembered.to);
    } else {
      return;
    }
    window.history.replaceState(window.history.state, '', `/${segments.join('/')}${search}${hash}`);
  } catch (_) {
    /* ignore */
  }
}

function getDefaultDataSourceName() {
  // Archived Cool studies: prefer full-DICOM wadouri source (no frame blobs in archive).
  if (isArchivedStudyFromUrl()) {
    const archivedDefault = 'localviewer-application-dicom';
    console.log(`Using archived-study default data source: ${archivedDefault}`);
    return archivedDefault;
  }

  const preferredDataSource = getPreferredDataSourceFormat();
  if (preferredDataSource) {
    const resolved = resolveDataSourceNameForIntegration(preferredDataSource);
    console.log(`Using preferred default data source: ${resolved}`);
    localStorage.setItem('defaultDataSourceName', resolved);
    return resolved;
  }

  // Check localStorage first for cached value
  const cachedDataSource = localStorage.getItem('defaultDataSourceName');
  if (cachedDataSource) {
    const resolved = resolveDataSourceNameForIntegration(cachedDataSource);
    console.log(`Using cached default data source: ${resolved}`);
    return resolved;
  }
  const defaultName = PACS_INTEGRATION === 'azurepacs' ? 'dicomweb' : ORIGINAL_SYNTAX_DATA_SOURCE;
  console.log(`Using fallback default data source: ${defaultName}`);
  return defaultName;
}

/**
 * Med-PACS vs Azure clinical DICOMweb sources (dicomweb, localviewer-*, demo).
 * Sample servers (ohif/ohif2/ohif3) and local5000/orthanc/proxy stay in main config.
 */
function getClinicalDicomWebDataSources() {
  if (PACS_INTEGRATION === 'azurepacs') {
    var baseUrl = getAzureDicomV2BaseUrl();
    var token = getAzurePacsToken();
    return [
      {
        namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
        sourceName: 'dicomweb',
        configuration: {
          friendlyName: 'Azure PACS DICOM v2',
          name: 'azure-pacs-v2',
          wadoUriRoot: baseUrl,
          qidoRoot: baseUrl,
          wadoRoot: baseUrl,
          qidoSupportsIncludeField: true,
          imageRendering: 'wadors',
          thumbnailRendering: 'wadors',
          enableStudyLazyLoad: true,
          supportsFuzzyMatching: true,
          supportsWildcard: true,
          staticWado: false,
          singlepart: 'bulkdata,video',
          bulkDataURI: {
            enabled: true,
            relativeResolution: 'studies',
            transform: url => url.replace('/pixeldata.mp4', '/rendered'),
          },
          omitQuotationForMultipartRequest: false,
          acceptHeader: [
            'multipart/related; type="image/jp2";transfer-syntax=1.2.840.10008.1.2.4.90',
          ],
          isAzureDicomV2: true,
          azureToken: token,
          onConfiguration: (config, context) => applyMedPacsDicomWebRoots(config, context),
        },
      },
      ...getAzurePacsFrameRetrievalDataSources(),
      {
        namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
        sourceName: 'localviewer-image-jpeg',
        configuration: {
          friendlyName: 'Azure PACS DICOM v2 (WADO-RS)',
          name: 'azure-pacs-v2-wadors',
          wadoUriRoot: baseUrl,
          qidoRoot: baseUrl,
          wadoRoot: baseUrl,
          qidoSupportsIncludeField: true,
          imageRendering: 'wadors',
          thumbnailRendering: 'wadors',
          enableStudyLazyLoad: true,
          supportsFuzzyMatching: true,
          supportsWildcard: true,
          staticWado: false,
          singlepart: 'bulkdata,video',
          bulkDataURI: {
            enabled: true,
            relativeResolution: 'studies',
            transform: url => url.replace('/pixeldata.mp4', '/rendered'),
          },
          omitQuotationForMultipartRequest: true,
          acceptHeader: '*/*',
          isAzureDicomV2: true,
          azureToken: token,
          onConfiguration: (config, context) => applyMedPacsDicomWebRoots(config, context),
        },
      },
      {
        namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
        sourceName: 'localviewer-application-dicom',
        configuration: {
          friendlyName: 'Azure PACS DICOM v2 (WADO-RS)',
          name: 'azure-pacs-v2-wadors',
          wadoUriRoot: baseUrl,
          qidoRoot: baseUrl,
          wadoRoot: baseUrl,
          qidoSupportsIncludeField: true,
          imageRendering: 'wadors',
          thumbnailRendering: 'wadors',
          enableStudyLazyLoad: true,
          supportsFuzzyMatching: true,
          supportsWildcard: true,
          staticWado: false,
          singlepart: 'bulkdata,video',
          bulkDataURI: {
            enabled: true,
            relativeResolution: 'studies',
            transform: url => url.replace('/pixeldata.mp4', '/rendered'),
          },
          omitQuotationForMultipartRequest: true,
          acceptHeader: '*/*',
          isAzureDicomV2: true,
          azureToken: token,
          onConfiguration: (config, context) => applyMedPacsDicomWebRoots(config, context),
        },
      },
      {
        namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
        sourceName: 'localviewer-raw-dicom',
        configuration: {
          friendlyName: 'Azure PACS DICOM v2 (WADO-RS)',
          name: 'azure-pacs-v2-wadors',
          wadoUriRoot: baseUrl,
          qidoRoot: baseUrl,
          wadoRoot: baseUrl,
          qidoSupportsIncludeField: true,
          imageRendering: 'wadors',
          thumbnailRendering: 'wadors',
          enableStudyLazyLoad: true,
          supportsFuzzyMatching: true,
          supportsWildcard: true,
          staticWado: false,
          singlepart: 'bulkdata,video',
          bulkDataURI: {
            enabled: true,
            relativeResolution: 'studies',
            transform: url => url.replace('/pixeldata.mp4', '/rendered'),
          },
          omitQuotationForMultipartRequest: true,
          acceptHeader: '*/*',
          isAzureDicomV2: true,
          azureToken: token,
          onConfiguration: (config, context) => applyMedPacsDicomWebRoots(config, context),
        },
      },
      {
        namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
        sourceName: 'demo',
        configuration: {
          friendlyName: 'Azure PACS DICOM v2 (Demo)',
          name: 'azure-pacs-v2-demo',
          wadoUriRoot: baseUrl,
          qidoRoot: baseUrl,
          wadoRoot: baseUrl,
          qidoSupportsIncludeField: true,
          imageRendering: 'wadors',
          thumbnailRendering: 'wadors',
          enableStudyLazyLoad: true,
          supportsFuzzyMatching: true,
          supportsWildcard: true,
          staticWado: false,
          singlepart: 'bulkdata,video',
          bulkDataURI: {
            enabled: true,
            relativeResolution: 'studies',
            transform: url => url.replace('/pixeldata.mp4', '/rendered'),
          },
          omitQuotationForMultipartRequest: true,
          acceptHeader: [
            'multipart/related; type="image/jp2";transfer-syntax=1.2.840.10008.1.2.4.90',
          ],
          isAzureDicomV2: true,
          azureToken: token,
          onConfiguration: (config, context) => applyMedPacsDicomWebRoots(config, context),
          requestOptions: {},
        },
      },
    ];
  }

  return [
    {
      namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
      sourceName: 'dicomweb',
      configuration: {
        friendlyName: 'AWS S3 Static wado server',
        name: 'aws',
        wadoUriRoot: MED_PACS_DICOMWEB_API_ROOT,
        qidoRoot: MED_PACS_DICOMWEB_API_ROOT,
        wadoRoot: MED_PACS_DICOMWEB_API_ROOT,
        qidoSupportsIncludeField: false,
        imageRendering: 'wadors',
        thumbnailRendering: 'wadors',
        enableStudyLazyLoad: true,
        supportsFuzzyMatching: false,
        supportsWildcard: true,
        staticWado: true,
        singlepart: 'bulkdata,video',
        bulkDataURI: {
          enabled: true,
          relativeResolution: 'studies',
          transform: url => url.replace('/pixeldata.mp4', '/rendered'),
        },
        omitQuotationForMultipartRequest: true,
        onConfiguration: (config, context) => applyMedPacsDicomWebRoots(config, context),
      },
    },
    {
      namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
      sourceName: 'localviewer-image-jpeg',
      configuration: {
        friendlyName: 'AWS S3 Static wado server',
        name: 'aws',
        wadoUriRoot: MED_PACS_DICOMWEB_WADOURI_ROOT,
        qidoRoot: MED_PACS_DICOMWEB_API_ROOT,
        wadoRoot: MED_PACS_DICOMWEB_API_ROOT,
        qidoSupportsIncludeField: true,
        imageRendering: 'wadouri',
        // Lossy JPEG and RLE clips (ultrasound) come as their original file, as in Original Quality:
        // a page of four clips needs several hundred previews, and one request for each of them
        // cannot keep up. A JPEG file is about as small as its previews; an RLE file is bigger, but
        // still ready sooner. Everything else stays previews.
        instanceTransferSyntax: {
          enabled: true,
          acceptType: 'application/dicom',
          transferSyntaxes: [
            '1.2.840.10008.1.2.4.50', // JPEG baseline
            '1.2.840.10008.1.2.4.51', // JPEG extended
            '1.2.840.10008.1.2.5', // RLE lossless
          ],
          multiframeOnly: true,
          fallbackType: 'image/jpeg',
        },
        // Previews of single images: many in one answer (cloudFileStreaming.imageBundles).
        imageBundles: true,
        thumbnailRendering: 'wadouri',
        enableStudyLazyLoad: true,
        supportsFuzzyMatching: false,
        supportsWildcard: true,
        staticWado: true,
        singlepart: 'bulkdata,video',
        bulkDataURI: {
          enabled: true,
          relativeResolution: 'studies',
          transform: url => url.replace('/pixeldata.mp4', '/rendered'),
        },
        wadouriTransform: url =>
          url.replace('contentType=application/dicom', 'contentType=image/jpeg'),
        omitQuotationForMultipartRequest: true,
        acceptHeader: '*/*',
        onConfiguration: (config, context) => applyMedPacsDicomWebRoots(config, context),
      },
    },
    {
      namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
      sourceName: 'localviewer-application-dicom',
      configuration: {
        friendlyName: 'AWS S3 Static wado server',
        name: 'aws',
        wadoUriRoot: MED_PACS_DICOMWEB_WADOURI_ROOT,
        qidoRoot: MED_PACS_DICOMWEB_API_ROOT,
        wadoRoot: MED_PACS_DICOMWEB_API_ROOT,
        qidoSupportsIncludeField: true,
        imageRendering: 'wadouri',
        // Compressed clips load as in Original Quality: the same file, but it plays while it
        // downloads. Single images and uncompressed clips stay as they are.
        instanceTransferSyntax: {
          enabled: true,
          acceptType: 'application/dicom',
          multiframeOnly: true,
        },
        thumbnailRendering: 'wadouri',
        enableStudyLazyLoad: true,
        supportsFuzzyMatching: false,
        supportsWildcard: true,
        staticWado: true,
        singlepart: 'bulkdata,video',
        bulkDataURI: {
          enabled: true,
          relativeResolution: 'studies',
          transform: url => url.replace('/pixeldata.mp4', '/rendered'),
        },
        omitQuotationForMultipartRequest: true,
        acceptHeader: '*/*',
        onConfiguration: (config, context) => applyMedPacsDicomWebRoots(config, context),
      },
    },
    {
      namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
      sourceName: 'localviewer-raw-dicom',
      configuration: {
        friendlyName: 'Med-PACS raw DICOM (WADO-RS frames)',
        name: 'aws',
        wadoUriRoot: MED_PACS_DICOMWEB_API_ROOT,
        qidoRoot: MED_PACS_DICOMWEB_API_ROOT,
        wadoRoot: MED_PACS_DICOMWEB_API_ROOT,
        qidoSupportsIncludeField: true,
        // Use WADO-RS image retrieval so requests go through /studies/.../series/.../instances/.../frames/{FrameList}.
        imageRendering: 'wadors',
        // Clips come as their compressed original file, as in Original Quality: one uncompressed
        // frame is 2 to 4 MB, a clip several hundred MB. Single images stay uncompressed frames.
        instanceTransferSyntax: {
          enabled: true,
          acceptType: 'application/dicom',
          multiframeOnly: true,
        },
        // Single images that are stored uncompressed: many in one answer, packed without loss.
        imageBundles: true,
        thumbnailRendering: 'wadors',
        enableStudyLazyLoad: true,
        supportsFuzzyMatching: false,
        supportsWildcard: true,
        staticWado: true,
        singlepart: 'bulkdata,video',
        bulkDataURI: {
          enabled: true,
          relativeResolution: 'studies',
          transform: url => url.replace('/pixeldata.mp4', '/rendered'),
        },
        omitQuotationForMultipartRequest: true,
        onConfiguration: (config, context) => applyMedPacsDicomWebRoots(config, context),
      },
    },
    {
      namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
      sourceName: ORIGINAL_SYNTAX_DATA_SOURCE,
      configuration: {
        friendlyName: 'Med-PACS original compressed DICOM (WADO-RS frames)',
        name: 'aws',
        wadoUriRoot: MED_PACS_DICOMWEB_API_ROOT,
        qidoRoot: MED_PACS_DICOMWEB_API_ROOT,
        wadoRoot: MED_PACS_DICOMWEB_API_ROOT,
        qidoSupportsIncludeField: true,
        imageRendering: 'wadors',
        thumbnailRendering: 'wadors',
        enableStudyLazyLoad: true,
        supportsFuzzyMatching: false,
        supportsWildcard: true,
        staticWado: true,
        singlepart: 'bulkdata,video',
        bulkDataURI: {
          enabled: true,
          relativeResolution: 'studies',
          transform: url => url.replace('/pixeldata.mp4', '/rendered'),
        },
        omitQuotationForMultipartRequest: true,
        /**
         * Request each frame in the instance's original stored transfer syntax
         * ((0002,0010) from series metadata), e.g. RLE 1.2.840.10008.1.2.5:
         *   Accept: multipart/related; type=application/dicom; transfer-syntax=<TransferSyntaxUID>
         * Instances that are uncompressed, have no TransferSyntaxUID, or that the
         * PACS cannot serve in that syntax fall back to transfer-syntax=*.
         * Optional: transferSyntaxes: [...allow-list], modalities: ['US'].
         */
        instanceTransferSyntax: {
          enabled: true,
          acceptType: 'application/dicom',
        },
        // Single images that are stored uncompressed (CT, MR, X-ray): many in one answer, packed
        // without loss (cloudFileStreaming.imageBundles).
        imageBundles: true,
        onConfiguration: (config, context) => applyMedPacsDicomWebRoots(config, context),
      },
    },
    {
      namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
      sourceName: 'demo',
      configuration: {
        friendlyName: 'Demo PACS',
        name: 'Demo PACS',
        wadoUriRoot: MED_PACS_DICOMWEB_API_ROOT,
        qidoRoot: MED_PACS_DICOMWEB_API_ROOT,
        wadoRoot: MED_PACS_DICOMWEB_API_ROOT,
        qidoSupportsIncludeField: false,
        imageRendering: 'wadors',
        thumbnailRendering: 'wadors',
        enableStudyLazyLoad: true,
        supportsFuzzyMatching: false,
        supportsWildcard: true,
        staticWado: true,
        singlepart: 'bulkdata,video',
        bulkDataURI: {
          enabled: true,
          relativeResolution: 'studies',
          transform: url => url.replace('/pixeldata.mp4', '/rendered'),
        },
        omitQuotationForMultipartRequest: true,
        onConfiguration: (config, context) => applyMedPacsDicomWebRoots(config, context),
        requestOptions: {},
      },
    },
  ];
}

/** @type {AppTypes.Config} */
// @ts-expect-error - Adding custom property to window
window.config = {
  name: 'config/default.js',
  isDev,
  routerBasename: null,
  // whiteLabeling: {},
  extensions: [],
  modes: [],
  customizationService: {},
  showStudyList: true,
  // Report: createreport base — local dev: createReportAppBaseUrl. Production: createReportAppBaseUrlProduction or risWorklistUrl origin (used with viewDicomImg dicomData._id).
  createReportAppBaseUrl: isDev ? RIS_DEV_PORTAL_ORIGIN : undefined,
  createReportAppBaseUrlProduction: `${RIS_PORTAL_ORIGIN}`, // optional; default = new URL(risWorklistUrl).origin
  // RIS redirects (see platform/core risEnvironmentDefaults for build-time defaults)
  redirectRootToRis: false,
  redirectToRisOn401: false,
  // Optional: override targets (else risWorklistUrl + built-in fallbacks)
  // risRootRedirectUrl: `${RIS_PORTAL_ORIGIN}/worklist`,
  // risAuthRedirectUrl: `${RIS_PORTAL_ORIGIN}/login`,

  risWorklistUrl: `${RIS_PORTAL_ORIGIN}/worklist`,
  /** “← Report” → POST viewDicomImg, then Synapse `/createreport/{dicomData._id}/{studyUID}?tempId=`. */
  risReportUseViewDicomApi: true,
  risApiBase: RIS_API_BASE,
  keyImagesUploadUrl: `${RIS_API_BASE}/api/v1/key-images-user/upload`,
  // Med-PACS DICOM API (same as RIS VITE_REACT_APP_DICOM_API); "Download Study" uses its /vault/download endpoints.
  dicomApiRoot: MED_PACS_DICOMWEB_API_ROOT,
  // JWT session auth via cookie (see getKeyImagesAuthHeader) — no Basic credentials in client config.
  // risReportUrl: `${RIS_PORTAL_ORIGIN}/report`,
  // Decode workers, at most CPU threads - 1. Lower to 3 if a Windows PC has trouble with more.
  maxNumberOfWebWorkers: 6,
  // Color JPEG frames inside DICOM files (ultrasound): decode in workers, not on the main thread.
  workerColorJpegDecode: true,
  // below flag is for performance reasons, but it might not work for all servers
  showWarningMessageForCrossOrigin: true,
  showCPUFallbackMessage: true,
  showLoadingIndicator: true,
  experimentalStudyBrowserSort: false,
  strictZSpacingForVolumeViewport: true,
  groupEnabledModesFirst: true,
  allowMultiSelectExport: false,
  /**
   * Ultrasound cine player defaults (US only — other modalities do not autoplay).
   * RIS can override per doctor via cookie: userPreferences_cinePreferences
   * e.g. {"showFps":true,"showFr":false,"autoPlay":true,"syncMode":"syncPlayback"}
   * Default cine uses per-instance DICOM FPS. Enable fr (frame-step) from doctor preferences when needed.
   * syncMode: 'none' (independent), 'syncStart' (start together, own FPS) or 'syncPlayback' (shared play/pause).
   * Layout: 1×1 for all modalities; 1×2 / 2×2 auto only for US (see hanging protocols).
   */
  cinePreferences: {
    showFps: true,
    showFr: false,
    autoPlay: true,
    syncMode: 'syncPlayback',
  },
  // Show the first images before the metadata of every series is loaded (requires enableStudyLazyLoad on data source).
  loadSeriesMetadataOnDemand: true,
  // Image series loaded before the first images show; 4 fills a 2×2 page. The other series
  // follow in the background, a few at a time. 0 = wait for every series.
  initialSeriesMetadataCount: 4,
  // Only for a hanging protocol with its own minSeriesLoaded: remaining series to load (0 = all).
  loadSeriesMetadataOnDemandBackgroundCount: 5,
  /**
   * Browser-side image cache (IndexedDB) so reopening a study / reloading the page
   * does not re-download pixels. Least-recently-used eviction past maxSizeMB (also
   * capped at 50% of browser quota), entries expire after maxAgeDays, wiped when a
   * different user signs in on the device and on logout (window.clearOhifImageCache()).
   * Off: every study opened from RIS downloads its images from the PACS again; the cache
   * stored by earlier builds is deleted once per browser.
   */
  persistentImageCache: {
    enabled: false,
    maxSizeMB: 1024,
    maxAgeDays: 7,
  },
  /**
   * Cloud studies: the files that data sources load as they are stored (instanceTransferSyntax).
   * enabled: a clip shows its first picture while the rest still downloads, and the background
   * download keeps the files compressed in memory (sized from the computer).
   * directStorage: read the files straight from Azure storage with
   * the short-lived links of the PACS (studyFileLinks setting there, plus a CORS rule for this
   * address on the storage account); without them they come through the PACS.
   * imageBundles: single images (CT, MR, X-ray, previews) of the data sources with
   * `imageBundles: true` come many in one answer, packed without loss (imageBundles setting of
   * the PACS). An older PACS has none: then every image has its own request, as before.
   * enabled: false = download and parse every file completely first, as before.
   */
  cloudFileStreaming: {
    enabled: true,
    directStorage: true,
    imageBundles: true,
  },
  /**
   * Whole DICOM files kept in memory to decode frames from (original-syntax instances,
   * WADO-URI). Not part of the decoded-image cache budget; past this size the files of
   * clips that are not on screen are released (their decoded frames stay).
   */
  dicomFileCacheMaxSizeMB: 512,
  studyPrefetcher: {
    enabled: true,
    // Download the whole open study in the background without a click (until maxCacheFraction).
    autoDownloadStudy: true,
    // Concurrent prefetch requests, including ones still running from before a page change.
    // 5 leaves one of the browser's ~6 HTTP/1.1 connections for the image on screen.
    maxNumPrefetchRequests: 5,
    maxPrefetchWhenActiveLoading: 4,
    maxPrefetchWhilePlaying: 3,
    // Look-ahead: the next 4 display sets (one 2×2 page) after the active one…
    displaySetsCount: 4,
    // …first 30 frames each (enough to show it and start its cine). "Download study" loads
    // these first for every display set, then the remaining frames.
    maxImagesPerDisplaySetToPrefetch: 30,
    // true: look-ahead covers every display set of the study (still first frames only).
    prefetchAllSeries: false,
    // Prefetched frames may use at most this share of the decoded-image cache, so a
    // study larger than memory is not downloaded only to be evicted again.
    maxCacheFraction: 0.5,
  },
  // US cine. waitForFrames false: play on at the clip FPS; a frame not downloaded yet shows
  // empty and appears on a later loop. true: start (and resume after running dry) only on
  // decoded frames, about startSeconds of playback, between minStartFrames and maxStartFrames.
  // A cloud clip whose file is still arriving (cloudFileStreaming) always waits like this, for its
  // frames to arrive.
  cineBuffer: {
    waitForFrames: false,
    startSeconds: 0.75,
    minStartFrames: 8,
    maxStartFrames: 30,
    resumeFraction: 0.5,
  },
  // In-order US clip downloads. Kept at/under HTTP/1.1's ~6 connections per host so
  // original-DICOM frames do not queue large bodies ahead of the frames on screen.
  // Raise only when DevTools > Network > Protocol shows "h2".
  usClipBuffer: {
    maxInFlightPerClip: 3,
    maxInFlightTotal: 6,
  },
  // While viewports wait for their first image (page change, study open), prefetch pauses
  // and clips download one frame each; capped so a stuck tile cannot block them for good.
  viewportDemand: {
    maxInitialPhaseMs: 6000,
  },
  // Browser HTTP/1.1 ≈ 6 connections per host; original-DICOM responses are large.
  // Higher numbers only buffer more downloads in memory ahead of on-screen frames.
  maxNumRequests: {
    interaction: 8,
    thumbnail: 4,
    prefetch: 5,
  },
  /**
   * Studies opened from MedPacsLocalCache (dicomjson ?url=http://127.0.0.1:17890/...).
   * Files are on this PC. Cloud studies keep the values above. enabled: false = same as cloud.
   */
  localCachePerformance: {
    enabled: true,
    hosts: ['127.0.0.1:17890', 'localhost:17890'],
    // JPEG Baseline color (e.g. US): decode with createImageBitmap instead of base64 data URLs
    // (patches/@cornerstonejs+dicom-image-loader+4.9.1.patch). Cloud studies are not affected.
    fastJpegColorDecode: true,
    // Color JPEG frames (ultrasound) decode in a pool of workers (the viewer stays responsive),
    // clips on screen keep every worker busy, background prefetch prepares only the start of
    // the neighbouring pages (pagePrefetch), memory is sized from this PC, and timings go to
    // the Local Cache service log. false = previous release: whole-study prefetch
    // (studyPrefetcher below) and decoding on the main thread.
    fastDecodePipeline: true,
    // Decode workers. 0 = from this PC: CPU threads - 1, between 2 and 8.
    decodeWorkers: 0,
    // Ask the Local Cache service for this PC's CPU and memory (browsers report at most 8 GB).
    // PCs with 12 GB or more then keep more frames and prepare more of the next pages.
    useClientProfile: true,
    // Page timings in the Local Cache service log ([VIEWER] lines: study UID and numbers only).
    telemetry: true,
    // With fastDecodePipeline, applied over studyPrefetcher: the first frames of each display
    // set of the next page and of the previous page (a page = the layout, e.g. 2×2).
    // Clip limits follow the worker count; to fix them add usClipBuffer: { maxInFlightTotal, … }.
    pagePrefetch: {
      order: 'page',
      pagesAhead: 1,
      maxImagesPerDisplaySetToPrefetch: 8,
      prefetchAllSeries: false,
    },
    maxNumRequests: {
      interaction: 8,
      thumbnail: 6,
      prefetch: 6,
    },
    // maxCacheFraction keeps prefetch inside half of the decoded-image cache.
    studyPrefetcher: {
      maxNumPrefetchRequests: 6,
      prefetchAllSeries: true,
      maxImagesPerDisplaySetToPrefetch: 0,
      maxCacheFraction: 0.5,
      maxPrefetchWhenActiveLoading: 4,
      maxPrefetchWhilePlaying: 4,
    },
  },
  showErrorDetails: 'dev', // 'always' | 'dev' (no full-screen overlay in production) | 'production'
  // When PACS rejects the requested format (HTTP 406/415, e.g. US rejecting image/jpeg), prompt a
  // restart of this study with the original data source. Original is the last resort, so it has no entry.
  dataSource406Fallback: {
    enabled: true,
    fallbackMap: {
      'localviewer-image-jpeg': resolveDataSourceNameForIntegration(ORIGINAL_SYNTAX_DATA_SOURCE),
      'localviewer-application-dicom': resolveDataSourceNameForIntegration(
        ORIGINAL_SYNTAX_DATA_SOURCE
      ),
      'localviewer-raw-dicom': resolveDataSourceNameForIntegration(ORIGINAL_SYNTAX_DATA_SOURCE),
    },
  },
  dataSourceFormatLabels: DATA_SOURCE_FORMAT_LABELS,
  /**
   * Dev/demo iframe embed preview: when true, the root page shows a 50/50 split — left side is a
   * placeholder parent app, right side loads this viewer inside an iframe (same URL). Set false
   * for normal full-screen viewer or production builds.
   */
  iframePreviewHalfScreen: false,
  // RIS → viewer: LOAD_STUDY (reuse one tab). Independent of AUTH_SESSION cookie/postMessage mode.
  risPostMessage: {
    enabled: true,
    allowedOrigins: [RIS_DEV_PORTAL_ORIGIN, RIS_PROD_PORTAL_ORIGIN, RIS_PORTAL_ORIGIN].filter(
      Boolean
    ),
  },
  // RIS → viewer AUTH_SESSION (token handoff). false = cookie auth only (shared domain).
  // Driven by RIS_AUTH_SESSION_ENABLED in .env / public build env.
  risAuthSession: {
    enabled: RIS_AUTH_SESSION_ENABLED,
    allowedOrigins: [RIS_DEV_PORTAL_ORIGIN, RIS_PROD_PORTAL_ORIGIN, RIS_PORTAL_ORIGIN].filter(
      Boolean
    ),
  },
  // filterQueryParam: false,
  // Defines multi-monitor layouts
  multimonitor: [
    {
      id: 'split',
      test: ({ multimonitor }) => multimonitor === 'split',
      screens: [
        {
          id: 'ohif0',
          screen: null,
          location: {
            screen: 0,
            width: 0.5,
            height: 1,
            left: 0,
            top: 0,
          },
          options: 'location=no,menubar=no,scrollbars=no,status=no,titlebar=no',
        },
        {
          id: 'ohif1',
          screen: null,
          location: {
            width: 0.5,
            height: 1,
            left: 0.5,
            top: 0,
          },
          options: 'location=no,menubar=no,scrollbars=no,status=no,titlebar=no',
        },
      ],
    },

    {
      id: '2',
      test: ({ multimonitor }) => multimonitor === '2',
      screens: [
        {
          id: 'ohif0',
          screen: 0,
          location: {
            width: 1,
            height: 1,
            left: 0,
            top: 0,
          },
          options: 'fullscreen=yes,location=no,menubar=no,scrollbars=no,status=no,titlebar=no',
        },
        {
          id: 'ohif1',
          screen: 1,
          location: {
            width: 1,
            height: 1,
            left: 0,
            top: 0,
          },
          options: 'fullscreen=yes,location=no,menubar=no,scrollbars=no,status=no,titlebar=no',
        },
      ],
    },
  ],
  defaultDataSourceName: getDefaultDataSourceName(), // synchronous with localStorage cache
  pacsIntegration: PACS_INTEGRATION,
  azurePacsPreferCookieAuth: AZURE_PACS_PREFER_COOKIE_AUTH,
  // Cookie-based authentication configuration
  // Token (or patientToken) is read from cookies and passed in all API request headers, including PACS (study, series, instance)
  cookieAuth: {
    enabled: true, // Set to false to disable cookie-based auth
    cookieName: 'token', // Primary cookie for token (clinician app)
    patientTokenCookieName: 'patientToken', // Fallback cookie for patient-facing app; either token or patientToken is used for PACS API
  },
  /* Dynamic config allows user to pass "configUrl" query string this allows to load config without recompiling application. The regex will ensure valid configuration source */
  // dangerouslyUseDynamicConfig: {
  //   enabled: true,
  //   // regex will ensure valid configuration source and default is /.*/ which matches any character. To use this, setup your own regex to choose a specific source of configuration only.
  //   // Example 1, to allow numbers and letters in an absolute or sub-path only.
  //   // regex: /(0-9A-Za-z.]+)(\/[0-9A-Za-z.]+)*/
  //   // Example 2, to restricts to either hosptial.com or othersite.com.
  //   // regex: /(https:\/\/hospital.com(\/[0-9A-Za-z.]+)*)|(https:\/\/othersite.com(\/[0-9A-Za-z.]+)*)/
  //   regex: /.*/,
  // },
  dataSources: [
    ...getClinicalDicomWebDataSources(),

    {
      namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
      sourceName: 'local5000',
      configuration: {
        friendlyName: 'Static WADO Local Data',
        name: 'DCM4CHEE',
        qidoRoot: 'http://localhost:5000/dicomweb',
        wadoRoot: 'http://localhost:5000/dicomweb',
        qidoSupportsIncludeField: false,
        supportsReject: true,
        supportsStow: true,
        imageRendering: 'wadors',
        thumbnailRendering: 'wadors',
        enableStudyLazyLoad: true,
        supportsFuzzyMatching: false,
        supportsWildcard: true,
        staticWado: true,
        singlepart: 'video',
        bulkDataURI: {
          enabled: true,
          relativeResolution: 'studies',
        },
      },
    },
    {
      namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
      sourceName: 'orthanc',
      configuration: {
        friendlyName: 'local Orthanc DICOMWeb Server',
        name: 'DCM4CHEE',
        wadoUriRoot: 'http://localhost/pacs/dicom-web',
        qidoRoot: 'http://localhost/pacs/dicom-web',
        wadoRoot: 'http://localhost/pacs/dicom-web',
        qidoSupportsIncludeField: true,
        supportsReject: true,
        dicomUploadEnabled: true,
        imageRendering: 'wadors',
        thumbnailRendering: 'wadors',
        enableStudyLazyLoad: true,
        supportsFuzzyMatching: true,
        supportsWildcard: true,
        omitQuotationForMultipartRequest: true,
        bulkDataURI: {
          enabled: true,
          // This is an example config that can be used to fix the retrieve URL
          // where it has the wrong prefix (eg a canned prefix).  It is better to
          // just use the correct prefix out of the box, but that is sometimes hard
          // when URLs go through several systems.
          // Example URLS are:
          // "BulkDataURI" : "http://localhost/dicom-web/studies/1.2.276.0.7230010.3.1.2.2344313775.14992.1458058363.6979/series/1.2.276.0.7230010.3.1.3.1901948703.36080.1484835349.617/instances/1.2.276.0.7230010.3.1.4.1901948703.36080.1484835349.618/bulk/00420011",
          // when running on http://localhost:3003 with no server running on localhost.  This can be corrected to:
          // /orthanc/dicom-web/studies/1.2.276.0.7230010.3.1.2.2344313775.14992.1458058363.6979/series/1.2.276.0.7230010.3.1.3.1901948703.36080.1484835349.617/instances/1.2.276.0.7230010.3.1.4.1901948703.36080.1484835349.618/bulk/00420011
          // which is a valid relative URL, and will result in using the http://localhost:3003/orthanc/.... path
          // startsWith: 'http://localhost/',
          // prefixWith: '/orthanc/',
        },
      },
    },

    {
      namespace: '@ohif/extension-default.dataSourcesModule.dicomwebproxy',
      sourceName: 'dicomwebproxy',
      configuration: {
        friendlyName: 'dicomweb delegating proxy',
        name: 'dicomwebproxy',
      },
    },
    {
      namespace: '@ohif/extension-default.dataSourcesModule.dicomjson',
      sourceName: 'dicomjson',
      configuration: {
        friendlyName: 'dicom json',
        name: 'json',
      },
    },
    {
      namespace: '@ohif/extension-default.dataSourcesModule.dicomlocal',
      sourceName: 'dicomlocal',
      configuration: {
        friendlyName: 'dicom local',
      },
    },
  ],
  httpErrorHandler: error => {
    // dicomweb-client rejects with Error('request failed') + status, request (XHR), response
    // @ts-expect-error - augmented error from dicomweb-client
    const status = error?.status ?? error?.statusCode;
    const message = String(error?.message ?? '');
    // No status means no HTTP response: cine / paging cancelled the GET, or the
    // rejection carried no error at all. Not CORS, not a server failure.
    const isCancelledRetrieve =
      status == null ||
      status === '' ||
      status === 0 ||
      status === '0' ||
      /abort/i.test(message) ||
      /cannot convert undefined or null to object/i.test(message);

    if (isCancelledRetrieve) {
      return;
    }

    // @ts-expect-error
    const xhr = error?.request;
    const url =
      (xhr && (xhr.responseURL || xhr._url || xhr.url)) || '(see Network tab for failing URL)';
    if (status === 404) {
      return;
    }

    // Cine retries a failing frame every tick; report each status + URL once per 30s.
    const logKey = `${status} ${url}`;
    const now = Date.now();
    const loggedAt = (window.__ohifHttpErrorLoggedAt = window.__ohifHttpErrorLoggedAt || new Map());
    if (now - (loggedAt.get(logKey) || 0) < 30000) {
      return;
    }
    loggedAt.set(logKey, now);
    if (loggedAt.size > 500) {
      loggedAt.clear();
    }

    console.error('[DICOMweb] request failed', {
      status,
      url,
      message: error?.message,
    });
    if (status === 401 || status === 403) {
      console.warn(
        '[DICOMweb] Auth rejected — check session cookie / viewer-access token (and ShortCode share link if used).'
      );
    } else if (status === 406 || status === 415) {
      console.warn(
        '[DICOMweb] PACS rejected the requested representation (e.g. JPEG for ultrasound). Offering Change with the original data source.'
      );
      if (typeof window !== 'undefined' && typeof window.handleDataSource406 === 'function') {
        window.handleDataSource406({ source: 'config-http-error-handler' });
      }
    }
  },
  // segmentation: {
  //   segmentLabel: {
  //     enabledByDefault: true,
  //     labelColor: [255, 255, 0, 1], // must be an array
  //     hoverTimeout: 1,
  //     background: 'rgba(100, 100, 100, 0.5)', // can be any valid css color
  //   },
  // },
  // whiteLabeling: {
  //   createLogoComponentFn: function (React) {
  //     return React.createElement(
  //       'a',
  //       {
  //         target: '_self',
  //         rel: 'noopener noreferrer',
  //         className: 'text-purple-600 line-through',
  //         href: '_X___IDC__LOGO__LINK___Y_',
  //       },
  //       React.createElement('img', {
  //         src: './Logo.svg',
  //         className: 'w-14 h-14',
  //       })
  //     );
  //   },
  // },
};

applyRememberedStudyDataSource();

// Verify the data source against RIS (shares the page's single getPreferences request).
syncDataSourcePreferenceFromApi();

// One-time cleanup: older builds stored ohif406ActiveDataSource and redirected every visit.
try {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem('ohif406ActiveDataSource');
  }
} catch (_) {}

// Expose preferences API for Settings UI (single shared fetch; response cached for app)
if (typeof window !== 'undefined') {
  window.fetchPreferences = fetchPreferences;
  window.savePreferences = savePreferences;
  window.savePreferences = savePreferences;
  window.clearPreferencesCache = clearPreferencesCache;
  window.getPreferencesFromCookies = getPreferencesFromCookies;
  window.mergePreferencesCache = mergePreferencesCache;
  window.setUserPreferenceCookie = setUserPreferenceCookie;
  window.fetchViewerLayoutFromApi = fetchViewerLayoutFromApi;
  window.resetViewerPreferences = resetViewerPreferences;
  window.applyResetPreferencesLocally = applyResetPreferencesLocally;
}
