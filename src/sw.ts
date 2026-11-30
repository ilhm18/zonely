/// <reference lib="es2022" />
import { clientsClaim } from 'workbox-core';
import {
  precacheAndRoute,
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  type PrecacheEntry,
} from 'workbox-precaching';
import { registerRoute, NavigationRoute } from 'workbox-routing';
import { CacheFirst } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';

interface SWExtendableEvent extends Event {
  waitUntil(f: Promise<unknown>): void;
}

interface SWMessageEvent extends SWExtendableEvent {
  data: any;
}

interface SWSyncEvent extends SWExtendableEvent {
  tag: string;
}

interface SWNotification {
  close(): void;
  data?: {
    url?: string;
    fromId?: string;
    messageId?: string;
    type?: string;
  };
}

interface SWNotificationEvent extends SWExtendableEvent {
  notification: SWNotification;
}

interface SWPushMessageData {
  json(): any;
  text(): string;
}

interface SWPushEvent extends SWExtendableEvent {
  data: SWPushMessageData | null;
}

interface SWWindowClient {
  url: string;
  focused?: boolean;
  visibilityState?: string;
  focus(): Promise<SWWindowClient>;
  postMessage(message: unknown): void;
}

interface SWPushManager {
  subscribe(options: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }): Promise<PushSubscription>;
}

interface SWRegistration {
  pushManager?: SWPushManager;
  showNotification(title: string, options?: Record<string, unknown>): Promise<void>;
}

interface SWGlobalScope {
  __WB_MANIFEST: Array<PrecacheEntry | string>;
  registration: SWRegistration;
  clients: {
    matchAll(options?: { type?: string; includeUncontrolled?: boolean }): Promise<SWWindowClient[]>;
    openWindow(url: string): Promise<SWWindowClient | null>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: string, listener: (event: any) => void): void;
}

const sw = self as unknown as SWGlobalScope;

const BG_CACHE_NAME = 'zonely-bg-runtime-v1';
const BG_STATE_URL = '/__zonely_bg_state__.json';

interface StoredBgSnapshot {
  deviceId: string;
  enabled: boolean;
  lat?: number;
  lng?: number;
  accuracy?: number;
  speedKmh?: number;
  heading?: number;
  batteryLevel?: number | null;
  isCharging?: boolean;
  statusText?: string;
  detectedPlaceName?: string | null;
  ghostMode?: string;
  updatedAt?: number;
}

// Activate updates immediately so background sync handlers stay current
sw.skipWaiting();
clientsClaim();

// Precache static build assets injected by vite-plugin-pwa (must reference literal self.__WB_MANIFEST)
const manifestEntries = (self as unknown as SWGlobalScope).__WB_MANIFEST || [];
precacheAndRoute(manifestEntries);
cleanupOutdatedCaches();

// SPA navigation fallback (only when index.html is in precache manifest; exclude /api and /ws)
const hasPrecachedIndex = manifestEntries.some((entry) => {
  const url = typeof entry === 'string' ? entry : entry.url;
  return url === 'index.html' || url === '/index.html';
});

if (hasPrecachedIndex) {
  registerRoute(
    new NavigationRoute(createHandlerBoundToURL('/index.html'), {
      denylist: [/^\/api\//, /^\/ws/],
    })
  );
}

// Runtime caching for Google Fonts
registerRoute(
  ({ url }) => url.origin === 'https://fonts.googleapis.com',
  new CacheFirst({
    cacheName: 'google-fonts-cache',
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 }),
    ],
  })
);

registerRoute(
  ({ url }) => url.origin === 'https://fonts.gstatic.com',
  new CacheFirst({
    cacheName: 'gstatic-fonts-cache',
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 }),
    ],
  })
);

async function saveBgSnapshot(snapshot: StoredBgSnapshot): Promise<void> {
  try {
    const cache = await caches.open(BG_CACHE_NAME);
    await cache.put(
      BG_STATE_URL,
      new Response(JSON.stringify(snapshot), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
  } catch {
    // ignore storage errors
  }
}

async function readBgSnapshot(): Promise<StoredBgSnapshot | null> {
  try {
    const cache = await caches.open(BG_CACHE_NAME);
    const res = await cache.match(BG_STATE_URL);
    if (!res) return null;
    const data = (await res.json()) as StoredBgSnapshot;
    if (data && typeof data.deviceId === 'string' && data.deviceId) {
      return data;
    }
  } catch {
    // ignore cache errors
  }
  return null;
}

async function sendBackgroundHeartbeat(): Promise<void> {
  const snapshot = await readBgSnapshot();
  if (!snapshot || !snapshot.enabled || !snapshot.deviceId) return;

  try {
    await fetch('/api/presence/heartbeat', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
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
        source: 'service-worker',
      }),
    });
  } catch {
    // Offline — will retry on next sync / reconnect
  }
}

// Receive latest device snapshot or notification requests from active Zonely tabs
sw.addEventListener('message', (event: SWMessageEvent) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'SKIP_WAITING') {
    void sw.skipWaiting();
    return;
  }

  if (msg.type === 'ZONELY_BG_CONFIG' && msg.payload) {
    event.waitUntil(saveBgSnapshot(msg.payload as StoredBgSnapshot));
    return;
  }

  if (msg.type === 'ZONELY_BG_PING_NOW') {
    event.waitUntil(sendBackgroundHeartbeat());
    return;
  }

  if (msg.type === 'ZONELY_SHOW_NOTIFICATION' && msg.payload) {
    const { title, body, tag } = msg.payload as {
      title?: string;
      body?: string;
      tag?: string;
    };
    event.waitUntil(
      sw.registration.showNotification(title || 'Zonely', {
        body: body || 'Ada pembaruan baru di Zonely.',
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        tag: tag || 'zonely-alert',
        renotify: true,
        data: { url: '/' },
      })
    );
  }
});

// Background Sync (fires when network returns or right after app goes background)
sw.addEventListener('sync', (event: SWSyncEvent) => {
  if (event.tag === 'zonely-heartbeat-sync') {
    event.waitUntil(sendBackgroundHeartbeat());
  }
});

// Periodic Background Sync (keeps installed PWA alive periodically even when app is closed)
sw.addEventListener('periodicsync', (event: SWSyncEvent) => {
  if (event.tag === 'zonely-periodic-heartbeat') {
    event.waitUntil(sendBackgroundHeartbeat());
  }
});

function base64UrlToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

// Real-time Web Push handler: wakes up the phone and displays native OS notification even when app is closed
sw.addEventListener('push', (event: SWPushEvent) => {
  let payload: {
    title?: string;
    body?: string;
    tag?: string;
    url?: string;
    fromId?: string;
    messageId?: string;
    type?: string;
  } = {};

  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      try {
        payload = { body: event.data.text() };
      } catch {
        payload = {};
      }
    }
  }

  const title = payload.title || 'Zonely';
  const body = payload.body || 'Ada pesan baru di Zonely.';
  const tag = payload.tag || 'zonely-push';
  const url = payload.url || '/';

  // Always call showNotification on every push event (required by iOS 16.4+ Safari & Android Chrome)
  event.waitUntil(
    sw.registration.showNotification(title, {
      body,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      tag,
      renotify: true,
      vibrate: [180, 80, 180],
      data: {
        url,
        fromId: payload.fromId,
        messageId: payload.messageId,
        type: payload.type,
      },
    })
  );
});

// Automatically renew Web Push subscription if the browser rotates keys in the background
sw.addEventListener('pushsubscriptionchange', (event: SWExtendableEvent) => {
  event.waitUntil(
    (async () => {
      try {
        const snapshot = await readBgSnapshot();
        if (!snapshot?.deviceId || !sw.registration.pushManager) return;
        const keyRes = await fetch('/api/push/vapid-public-key', { credentials: 'include' });
        if (!keyRes.ok) return;
        const keyData = (await keyRes.json()) as { publicKey?: string };
        if (!keyData?.publicKey) return;

        const newSub = await sw.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: base64UrlToUint8Array(keyData.publicKey),
        });

        await fetch('/api/push/subscribe', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deviceId: snapshot.deviceId,
            subscription: newSub.toJSON(),
          }),
        });
      } catch {
        // Will recover automatically on next app open
      }
    })()
  );
});

// Tap on OS notification focuses existing Zonely window (jumping directly into sender's chat) or opens the PWA
sw.addEventListener('notificationclick', (event: SWNotificationEvent) => {
  event.notification.close();
  const data = event.notification.data || {};
  const targetUrl = data.url || '/';
  const fromId = data.fromId;

  event.waitUntil(
    sw.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if ('focus' in client) {
            if (fromId && data.type === 'dm') {
              try {
                client.postMessage({ type: 'ZONELY_OPEN_CHAT', fromId });
              } catch {
                // ignore postMessage errors
              }
            }
            return client.focus();
          }
        }
        return sw.clients.openWindow(targetUrl);
      })
  );
});
