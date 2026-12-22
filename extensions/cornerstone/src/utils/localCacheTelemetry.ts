/**
 * Timings of studies opened from MedPacs Local Cache, written to the Local Cache service log as
 * [VIEWER] lines (POST /api/telemetry), so each PC's log shows how fast studies open and pages
 * become ready. Only the study UID, numbers and short technical words are sent (the service also
 * drops anything else); nothing about the patient.
 *
 * Sent as text/plain (no CORS preflight) in small batches; failures are ignored, the viewer
 * never waits for this.
 */

type TelemetryValue = number | string | boolean;
type TelemetryEvent = { event: string; uid?: string; data: Record<string, TelemetryValue> };

const FLUSH_DELAY_MS = 3000;
const MAX_BATCH = 20;

let endpoint: string | null = null;
let queue: TelemetryEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function clean(data: Record<string, unknown>): Record<string, TelemetryValue> {
  const result: Record<string, TelemetryValue> = {};
  Object.entries(data).forEach(([key, value]) => {
    if (typeof value === 'number') {
      if (Number.isFinite(value)) {
        result[key] = Math.round(value * 100) / 100;
      }
    } else if (typeof value === 'boolean') {
      result[key] = value;
    } else if (typeof value === 'string' && /^[A-Za-z0-9._:/+-]{1,48}$/.test(value)) {
      result[key] = value;
    }
  });
  return result;
}

function post(events: TelemetryEvent[]): void {
  if (!endpoint || !events.length) {
    return;
  }
  const target = endpoint;
  try {
    fetch(target, {
      method: 'POST',
      mode: 'cors',
      keepalive: true,
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ events }),
    })
      .then(response => {
        // An older Local Cache service has no /api/telemetry: stop sending until the next study.
        if (response.status === 404 && endpoint === target) {
          endpoint = null;
          queue = [];
          if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
          }
        }
      })
      .catch(() => {
        // Service not reachable: timings are optional.
      });
  } catch {
    // Old browser / blocked: timings are optional.
  }
}

export function flushLocalCacheTelemetry(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  while (queue.length) {
    post(queue.splice(0, MAX_BATCH));
  }
}

/** Where to send: the Local Cache service the study came from (e.g. http://127.0.0.1:17890). */
export function startLocalCacheTelemetry(serviceBaseUrl: string | null): void {
  endpoint = serviceBaseUrl ? `${serviceBaseUrl.replace(/\/$/, '')}/api/telemetry` : null;
}

export function stopLocalCacheTelemetry(): void {
  flushLocalCacheTelemetry();
  endpoint = null;
}

export function sendLocalCacheEvent(
  event: string,
  studyUid: string | null,
  data: Record<string, unknown>
): void {
  if (!endpoint || !/^[a-z][a-z0-9._-]{0,47}$/.test(event)) {
    return;
  }
  queue.push({
    event,
    uid: studyUid && /^[0-9][0-9.]{0,63}$/.test(studyUid) ? studyUid : undefined,
    data: clean(data),
  });
  if (queue.length >= MAX_BATCH) {
    flushLocalCacheTelemetry();
    return;
  }
  if (!flushTimer) {
    flushTimer = setTimeout(flushLocalCacheTelemetry, FLUSH_DELAY_MS);
  }
}

/** "edge-131" / "chrome-131" / "firefox-133" / "other" (a token the service accepts). */
export function getBrowserToken(): string {
  const userAgent = navigator.userAgent || '';
  // Edge also reports "Chrome/…", so it is checked first.
  const browsers: [string, RegExp][] = [
    ['edge', /\bEdg\/(\d+)/],
    ['chrome', /\bChrome\/(\d+)/],
    ['firefox', /\bFirefox\/(\d+)/],
  ];
  for (const [name, pattern] of browsers) {
    const match = pattern.exec(userAgent);
    if (match) {
      return `${name}-${match[1]}`;
    }
  }
  return 'other';
}
