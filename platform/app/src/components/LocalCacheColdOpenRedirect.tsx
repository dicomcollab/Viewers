import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  buildLocalDicomJsonViewerPath,
  probeLocalCacheReady,
} from '../utils/localCacheProbe';

const SESSION_KEY_PREFIX = 'medpacs.localCache.coldOpen.';

function firstStudyUidFromSearch(search: string): string | null {
  try {
    const params = new URLSearchParams(search);
    const raw =
      params.get('StudyInstanceUIDs') ||
      params.get('StudyInstanceUID') ||
      params.get('studyInstanceUIDs') ||
      '';
    const first = raw.split(/[,;]/)[0]?.trim();
    return first || null;
  } catch {
    return null;
  }
}

function modeFromPathname(pathname: string): string {
  const parts = pathname.split('/').filter(Boolean);
  if (!parts.length) {
    return 'viewer';
  }
  // e.g. /viewer, /viewer/dicomweb, /basic/localviewer-image-jpeg
  if (parts[0] === 'dicomjson' || parts[1] === 'dicomjson') {
    return parts[0] === 'dicomjson' ? 'viewer' : parts[0];
  }
  return parts[0] || 'viewer';
}

function isAlreadyLocalDicomJson(pathname: string, search: string): boolean {
  if (pathname.includes('/dicomjson')) {
    return true;
  }
  try {
    const params = new URLSearchParams(search);
    const url = params.get('url') || '';
    return /127\.0\.0\.1:17890|localhost:17890/i.test(url) && /\/dicomjson/i.test(url);
  } catch {
    return false;
  }
}

/**
 * Cold open: /viewer?StudyInstanceUIDs=… does not go through RIS postMessage.
 * If Local Cache has the study Ready, redirect once to the dicomjson data source.
 */
export default function LocalCacheColdOpenRedirect() {
  const location = useLocation();
  const navigate = useNavigate();
  const inFlight = useRef(false);

  useEffect(() => {
    const uid = firstStudyUidFromSearch(location.search);
    if (!uid || isAlreadyLocalDicomJson(location.pathname, location.search)) {
      return;
    }

    const sessionKey = `${SESSION_KEY_PREFIX}${uid}`;
    if (sessionStorage.getItem(sessionKey) === '1') {
      return;
    }

    if (inFlight.current) {
      return;
    }
    inFlight.current = true;

    void (async () => {
      try {
        const local = await probeLocalCacheReady(uid);
        if (!local.ready) {
          return;
        }
        sessionStorage.setItem(sessionKey, '1');
        const mode = modeFromPathname(location.pathname);
        navigate(buildLocalDicomJsonViewerPath(mode, uid), { replace: true });
      } finally {
        inFlight.current = false;
      }
    })();
  }, [location.pathname, location.search, navigate]);

  return null;
}
