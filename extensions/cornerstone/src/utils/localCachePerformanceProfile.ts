import { imageLoadPoolManager, Enums as cs3DEnums } from '@cornerstonejs/core';

/**
 * Faster loading for studies served by MedPacsLocalCache (http://127.0.0.1:17890).
 * Applied only while a dicomjson study from a local cache host is open; every
 * other study keeps the cloud request/prefetch limits from appConfig.
 */
type LocalCachePerformanceConfig = {
  enabled?: boolean;
  /** host:port values that count as the local cache. */
  hosts?: string[];
  maxNumRequests?: Partial<Record<'interaction' | 'thumbnail' | 'prefetch' | 'compute', number>>;
  studyPrefetcher?: Record<string, unknown>;
};

const DEFAULT_HOSTS = ['127.0.0.1:17890', 'localhost:17890'];

const REQUEST_TYPE_KEYS = {
  interaction: cs3DEnums.RequestType.Interaction,
  thumbnail: cs3DEnums.RequestType.Thumbnail,
  prefetch: cs3DEnums.RequestType.Prefetch,
  compute: cs3DEnums.RequestType.Compute,
} as const;

let profileConfig: LocalCachePerformanceConfig | undefined;
let saved: {
  maxNumRequests: Record<string, number>;
  studyPrefetcher?: Record<string, unknown>;
} | null = null;

function configureLocalCachePerformance(config?: LocalCachePerformanceConfig): void {
  profileConfig = config;
}

function getLocalCacheHosts(): string[] {
  const hosts = new Set((profileConfig?.hosts?.length ? profileConfig.hosts : DEFAULT_HOSTS).map(
    h => h.toLowerCase()
  ));
  const fromWindow = (window as Window & { __MEDPACS_LOCAL_CACHE_URL__?: string })
    .__MEDPACS_LOCAL_CACHE_URL__;
  if (typeof fromWindow === 'string' && fromWindow) {
    try {
      hosts.add(new URL(fromWindow).host.toLowerCase());
    } catch {
      /* ignore bad override */
    }
  }
  return [...hosts];
}

function isLocalCacheStudyOpen(location: Location = window.location): boolean {
  if (!location.pathname.includes('/dicomjson')) {
    return false;
  }
  try {
    const url = new URLSearchParams(location.search).get('url');
    if (!url) {
      return false;
    }
    return getLocalCacheHosts().includes(new URL(url).host.toLowerCase());
  } catch {
    return false;
  }
}

function applyLocalCachePerformanceProfile(servicesManager: AppTypes.ServicesManager): boolean {
  if (!profileConfig?.enabled || saved || !isLocalCacheStudyOpen()) {
    return false;
  }

  const pool = imageLoadPoolManager as unknown as { maxNumRequests: Record<string, number> };
  const studyPrefetcherService = servicesManager.services.studyPrefetcherService as
    | {
        getConfig?: () => Record<string, unknown>;
        updateConfig?: (partial: Record<string, unknown>) => void;
      }
    | undefined;

  saved = {
    maxNumRequests: { ...pool.maxNumRequests },
    studyPrefetcher: studyPrefetcherService?.getConfig?.(),
  };

  const next = { ...pool.maxNumRequests };
  Object.entries(profileConfig.maxNumRequests ?? {}).forEach(([key, value]) => {
    const type = REQUEST_TYPE_KEYS[key as keyof typeof REQUEST_TYPE_KEYS];
    if (type && Number(value) > 0) {
      next[type] = Number(value);
    }
  });
  pool.maxNumRequests = next;

  if (profileConfig.studyPrefetcher && studyPrefetcherService?.updateConfig) {
    studyPrefetcherService.updateConfig(profileConfig.studyPrefetcher);
  }

  return true;
}

function restoreLocalCachePerformanceProfile(servicesManager: AppTypes.ServicesManager): void {
  if (!saved) {
    return;
  }

  (imageLoadPoolManager as unknown as { maxNumRequests: Record<string, number> }).maxNumRequests =
    saved.maxNumRequests;

  const studyPrefetcherService = servicesManager.services.studyPrefetcherService as
    | { updateConfig?: (partial: Record<string, unknown>) => void }
    | undefined;
  if (saved.studyPrefetcher && studyPrefetcherService?.updateConfig) {
    studyPrefetcherService.updateConfig(saved.studyPrefetcher);
  }

  saved = null;
}

export {
  configureLocalCachePerformance,
  isLocalCacheStudyOpen,
  applyLocalCachePerformanceProfile,
  restoreLocalCachePerformanceProfile,
};
