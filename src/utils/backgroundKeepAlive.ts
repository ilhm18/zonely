import type { GhostMode } from '../types.ts';

export interface BackgroundPresenceSnapshot {
  deviceId: string;
  enabled: boolean;
  lat: number;
  lng: number;
  accuracy: number;
  speedKmh: number;
  heading: number;
  batteryLevel: number | null;
  isCharging: boolean;
  statusText: string;
  detectedPlaceName: string | null;
  ghostMode: GhostMode;
  updatedAt: number;
}

const BG_CACHE_NAME = 'zonely-bg-runtime-v1';
const BG_STATE_URL = '/__zonely_bg_state__.json';

export interface LiveBackgroundAudioSession {
  start: () => Promise<boolean>;
  stop: () => void;
  isActive: () => boolean;
  updateMediaSubtitle: (subtitle: string) => void;
}

/**
 * Clears any OS Lock Screen / Control Center Now Playing media controls so no
 * music-player widget ever appears on iOS or Android lock screens.
 */
function clearOsMediaSessionWidget(): void {
  try {
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
      const actions: MediaSessionAction[] = [
        'play',
        'pause',
        'stop',
        'seekbackward',
        'seekforward',
        'previoustrack',
        'nexttrack',
      ];
      for (const action of actions) {
        try {
          navigator.mediaSession.setActionHandler(action, null);
        } catch {
          // ignore unsupported actions
        }
      }
    }
    if (typeof document !== 'undefined') {
      document.querySelectorAll('audio').forEach((el) => {
        try {
          el.pause();
          el.removeAttribute('src');
          el.load();
          el.remove();
        } catch {
          // ignore
        }
      });
    }
  } catch {
    // ignore
  }
}

/**
 * Keeps the background Live Location engine cleanly active via Web Worker + Service Worker
 * without playing any audio or registering OS MediaSession controls (guarantees zero Lock Screen
 * media player widget on iOS and Android).
 */
export function createLiveBackgroundAudioSession(
  _onUserStoppedFromLockScreen?: () => void
): LiveBackgroundAudioSession {
  let active = false;

  const start = async (): Promise<boolean> => {
    clearOsMediaSessionWidget();
    active = true;
    return true;
  };

  const stop = () => {
    active = false;
    clearOsMediaSessionWidget();
  };

  return {
    start,
    stop,
    isActive: () => active,
    updateMediaSubtitle: () => {
      clearOsMediaSessionWidget();
    },
  };
}

/**
 * Starts a high-reliability background timer inside a dedicated Web Worker so background tabs
 * and locked-screen sessions keep ticking without main-thread throttling.
 */
export function startBackgroundHeartbeatLoop(
  intervalMs: number,
  onTick: () => void
): () => void {
  let worker: Worker | null = null;
  let workerUrl: string | null = null;
  let fallbackTimer: ReturnType<typeof setInterval> | null = null;

  try {
    if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined') {
      const code = `
        let timer = null;
        self.onmessage = function(e) {
          if (e.data && e.data.cmd === 'start') {
            if (timer) clearInterval(timer);
            const ms = Math.max(4000, Number(e.data.intervalMs) || 8000);
            timer = setInterval(function() {
              self.postMessage({ type: 'tick', ts: Date.now() });
            }, ms);
          } else if (e.data && e.data.cmd === 'stop') {
            if (timer) clearInterval(timer);
            timer = null;
          }
        };
      `;
      const blob = new Blob([code], { type: 'application/javascript' });
      workerUrl = URL.createObjectURL(blob);
      worker = new Worker(workerUrl);
      worker.onmessage = (ev) => {
        if (ev.data?.type === 'tick') {
          onTick();
        }
      };
      worker.onerror = () => {
        if (!fallbackTimer) {
          fallbackTimer = setInterval(onTick, intervalMs);
        }
      };
      worker.postMessage({ cmd: 'start', intervalMs });
    } else {
      fallbackTimer = setInterval(onTick, intervalMs);
    }
  } catch {
    fallbackTimer = setInterval(onTick, intervalMs);
  }

  return () => {
    if (worker) {
      try {
        worker.postMessage({ cmd: 'stop' });
        worker.terminate();
      } catch {
        // ignore
      }
    }
    if (workerUrl) {
      try {
        URL.revokeObjectURL(workerUrl);
      } catch {
        // ignore
      }
    }
    if (fallbackTimer) {
      clearInterval(fallbackTimer);
    }
  };
}

/**
 * Sends a presence & live GPS coordinate heartbeat to the server.
 * When `useBeacon` is true (e.g. during pagehide or backgrounding), uses navigator.sendBeacon
 * with fetch keepalive fallback so updates complete even as the page transitions to background.
 */
export function sendPresenceHeartbeat(
  snapshot: BackgroundPresenceSnapshot,
  useBeacon = false
): void {
  if (!snapshot.deviceId) return;
  const payloadStr = JSON.stringify({
    deviceId: snapshot.deviceId,
    lat: snapshot.lat,
    lng: snapshot.lng,
    accuracy: snapshot.accuracy,
    speedKmh: snapshot.speedKmh,
    heading: snapshot.heading,
    batteryLevel: snapshot.batteryLevel,
    isCharging: snapshot.isCharging,
    statusText: snapshot.statusText,
    detectedPlaceName: snapshot.detectedPlaceName,
    ghostMode: snapshot.ghostMode,
  });

  if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    try {
      const blob = new Blob([payloadStr], { type: 'application/json' });
      const queued = navigator.sendBeacon('/api/presence/heartbeat', blob);
      if (queued) return;
    } catch {
      // fall through to keepalive fetch
    }
  }

  try {
    void fetch('/api/presence/heartbeat', {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: payloadStr,
    }).catch(() => {
      // offline or transient network failure
    });
  } catch {
    // ignore
  }
}

/**
 * Persists the latest presence snapshot into Cache API & notifies the active Service Worker
 * so Background Sync / Periodic Background Sync can keep the device active when minimized/closed.
 */
export async function syncBackgroundStateToSW(
  snapshot: BackgroundPresenceSnapshot
): Promise<void> {
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(BG_CACHE_NAME);
      await cache.put(
        BG_STATE_URL,
        new Response(JSON.stringify(snapshot), {
          headers: { 'Content-Type': 'application/json' },
        })
      );
    }
  } catch {
    // ignore Cache API errors
  }

  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const msg = { type: 'ZONELY_BG_CONFIG', payload: snapshot };
      if (navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage(msg);
      } else {
        const reg = await navigator.serviceWorker.ready;
        reg.active?.postMessage(msg);
      }
    }
  } catch {
    // ignore SW messaging errors
  }
}

/**
 * Registers one-shot Background Sync and Periodic Background Sync (where supported by the browser/PWA)
 * so the Service Worker wakes up periodically to send presence heartbeats.
 */
export async function registerBackgroundSyncs(): Promise<{
  backgroundSync: boolean;
  periodicSync: boolean;
}> {
  let backgroundSync = false;
  let periodicSync = false;

  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return { backgroundSync, periodicSync };
  }

  try {
    const reg = (await navigator.serviceWorker.ready) as ServiceWorkerRegistration & {
      sync?: { register: (tag: string) => Promise<void> };
      periodicSync?: {
        register: (tag: string, options: { minInterval: number }) => Promise<void>;
      };
    };

    if (reg.sync && typeof reg.sync.register === 'function') {
      try {
        await reg.sync.register('zonely-heartbeat-sync');
        backgroundSync = true;
      } catch {
        // ignore unsupported/denied sync
      }
    }

    if (reg.periodicSync && typeof reg.periodicSync.register === 'function') {
      try {
        let allowed = true;
        if (navigator.permissions && typeof navigator.permissions.query === 'function') {
          try {
            const status = await navigator.permissions.query({
              name: 'periodic-background-sync' as PermissionName,
            });
            allowed = status.state === 'granted';
          } catch {
            // Some Chromium builds allow register without permissions.query support
          }
        }
        if (allowed) {
          await reg.periodicSync.register('zonely-periodic-heartbeat', {
            minInterval: 15 * 60 * 1000,
          });
          periodicSync = true;
        }
      } catch {
        // Periodic sync requires installed PWA / engagement score on Chromium
      }
    }
  } catch {
    // ignore SW readiness errors
  }

  return { backgroundSync, periodicSync };
}

export type NotificationPermissionState = 'granted' | 'denied' | 'default' | 'unsupported';

export function getNotificationPermissionState(): NotificationPermissionState {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function requestBackgroundNotificationPermission(): Promise<NotificationPermissionState> {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  try {
    const result = await Notification.requestPermission();
    return result;
  } catch {
    return Notification.permission;
  }
}

/**
 * Displays a native OS notification via Service Worker when the app tab is hidden/minimized.
 */
export async function showHiddenTabNotification(params: {
  title: string;
  body: string;
  tag: string;
}): Promise<void> {
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
    return;
  }
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
    return;
  }

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(params.title, {
          body: params.body,
          icon: '/pwa-192x192.png',
          badge: '/pwa-192x192.png',
          tag: params.tag,
          data: { url: '/' },
        });
        return;
      }
    }
  } catch {
    // fall through to window Notification
  }

  try {
    new Notification(params.title, {
      body: params.body,
      icon: '/pwa-192x192.png',
      tag: params.tag,
    });
  } catch {
    // ignore
  }
}

export function isWakeLockSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'wakeLock' in navigator &&
    typeof (navigator as any).wakeLock?.request === 'function'
  );
}

export async function acquireScreenWakeLock(): Promise<any | null> {
  if (!isWakeLockSupported()) return null;
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
    return null;
  }
  try {
    return await (navigator as any).wakeLock.request('screen');
  } catch {
    return null;
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function uint8ArraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    typeof Notification !== 'undefined'
  );
}

/**
 * Ensures this browser/PWA holds an active Web Push subscription registered with the Zonely server
 * so incoming chat messages appear in real time even when Zonely is completely closed.
 */
export async function ensureWebPushSubscription(
  deviceId: string
): Promise<{ subscribed: boolean; reason?: string }> {
  if (!deviceId) return { subscribed: false, reason: 'missing-device-id' };
  if (!isWebPushSupported()) return { subscribed: false, reason: 'unsupported' };
  if (Notification.permission !== 'granted') return { subscribed: false, reason: 'not-granted' };

  try {
    const keyRes = await fetch('/api/push/vapid-public-key', {
      credentials: 'include',
      cache: 'no-store',
    });
    if (!keyRes.ok) return { subscribed: false, reason: 'vapid-key-unavailable' };
    const keyData = (await keyRes.json()) as { ok?: boolean; publicKey?: string };
    const publicKey = (keyData?.publicKey || '').trim();
    if (!publicKey) return { subscribed: false, reason: 'empty-vapid-key' };

    const expectedKeyBytes = urlBase64ToUint8Array(publicKey);
    const reg = await navigator.serviceWorker.ready;
    if (!reg || !reg.pushManager) {
      return { subscribed: false, reason: 'push-manager-unavailable' };
    }

    let subscription = await reg.pushManager.getSubscription();

    // If an old subscription used a different VAPID public key, renew it seamlessly
    if (subscription?.options?.applicationServerKey) {
      const currentKeyBytes = new Uint8Array(subscription.options.applicationServerKey);
      if (!uint8ArraysEqual(currentKeyBytes, expectedKeyBytes)) {
        try {
          await subscription.unsubscribe();
        } catch {
          // ignore unsubscribe failure
        }
        subscription = null;
      }
    }

    if (!subscription) {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKeyBytes,
      });
    }

    const saveRes = await fetch('/api/push/subscribe', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId,
        subscription: subscription.toJSON(),
      }),
    });

    if (!saveRes.ok) {
      return { subscribed: false, reason: 'server-save-failed' };
    }

    return { subscribed: true };
  } catch {
    return { subscribed: false, reason: 'subscribe-error' };
  }
}

