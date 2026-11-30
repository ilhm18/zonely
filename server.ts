import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import dotenv from 'dotenv';
import type * as WebPushModule from 'web-push';
import type {
  CircleMember,
  FriendRequest,
  SharedWaypoint,
  CircleReaction,
  DirectMessage,
  GhostMode,
  UserSyncPayload,
} from './src/types.ts';

dotenv.config();

const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof WebPushModule;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STATE_FILE_PATH = path.join(__dirname, '.zonely_state.json');
const SESSION_COOKIE_NAME = 'zonely_device_cookie';

// Authoritative Server-Side User & Mutual Friendship Graph
const users: Record<string, CircleMember> = {};
const usernameToUserId = new Map<string, string>();
const friendships = new Map<string, Set<string>>();
const pendingRequests = new Map<string, FriendRequest>(); // key: `${fromId}->${toId}`
const directMessages: DirectMessage[] = [];
const userWaypoints = new Map<string, SharedWaypoint>();
const userSockets = new Map<string, Set<WebSocket>>();
const socketToUserId = new WeakMap<WebSocket, string>();
const socketAlive = new WeakMap<WebSocket, boolean>();
const socketVisible = new WeakMap<WebSocket, boolean>();
const socketLastVisibleAt = new WeakMap<WebSocket, number>();
const lastHeartbeatAt = new Map<string, number>();

interface StoredPushSubscription {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
  updatedAt: number;
}

const pushSubscriptions = new Map<string, StoredPushSubscription[]>();
const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 6;

// Configure Web Push (VAPID) from server-side environment variables with an in-memory fallback
const rawVapidPublic = (process.env.VAPID_PUBLIC_KEY || '').trim();
const rawVapidPrivate = (process.env.VAPID_PRIVATE_KEY || '').trim();
const rawVapidSubject = (process.env.VAPID_SUBJECT || 'mailto:noreply@zonely.my.id').trim();
const activeVapidKeys =
  rawVapidPublic && rawVapidPrivate
    ? { publicKey: rawVapidPublic, privateKey: rawVapidPrivate }
    : webpush.generateVAPIDKeys();

try {
  webpush.setVapidDetails(
    rawVapidSubject.startsWith('mailto:') || rawVapidSubject.startsWith('https://')
      ? rawVapidSubject
      : 'mailto:noreply@zonely.my.id',
    activeVapidKeys.publicKey,
    activeVapidKeys.privateKey
  );
} catch (err) {
  console.error('Failed to configure Web Push VAPID details:', err);
}

function isSafePushEndpoint(rawEndpoint: string): boolean {
  if (!rawEndpoint || rawEndpoint.length > 2048) return false;
  try {
    const parsed = new URL(rawEndpoint);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host === '::1' ||
      host === '[::1]' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^0\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function validatePushSubscription(raw: unknown): StoredPushSubscription | null {
  if (!raw || typeof raw !== 'object') return null;
  const sub = raw as Record<string, unknown>;
  const endpoint = typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
  if (!isSafePushEndpoint(endpoint)) return null;

  const keys = sub.keys as Record<string, unknown> | undefined;
  if (!keys || typeof keys !== 'object') return null;
  const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys.auth === 'string' ? keys.auth.trim() : '';
  if (
    p256dh.length < 16 ||
    p256dh.length > 256 ||
    auth.length < 8 ||
    auth.length > 128 ||
    !/^[A-Za-z0-9\-_+=]+$/.test(p256dh) ||
    !/^[A-Za-z0-9\-_+=]+$/.test(auth)
  ) {
    return null;
  }

  return {
    endpoint,
    expirationTime: typeof sub.expirationTime === 'number' ? sub.expirationTime : null,
    keys: { p256dh, auth },
    updatedAt: Date.now(),
  };
}

function hasActiveVisibleSocket(userId: string): boolean {
  const sockets = userSockets.get(userId);
  if (!sockets || sockets.size === 0) return false;
  const now = Date.now();
  for (const ws of sockets) {
    if (
      ws.readyState === WebSocket.OPEN &&
      socketVisible.get(ws) === true &&
      now - (socketLastVisibleAt.get(ws) || 0) < 25000
    ) {
      return true;
    }
  }
  return false;
}

interface PushNotificationPayload {
  type: 'dm' | 'friend_request' | 'friend_connected';
  title: string;
  body: string;
  tag: string;
  url: string;
  fromId?: string;
  messageId?: string;
}

async function sendPushNotificationToUser(
  userId: string,
  payload: PushNotificationPayload,
  skipIfVisibleForeground = true
): Promise<void> {
  if (skipIfVisibleForeground && hasActiveVisibleSocket(userId)) {
    return;
  }

  const subs = pushSubscriptions.get(userId);
  if (!subs || subs.length === 0) return;

  const bodyStr = JSON.stringify(payload);
  const expiredEndpoints = new Set<string>();

  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            expirationTime: sub.expirationTime ?? null,
            keys: sub.keys,
          },
          bodyStr,
          {
            TTL: 60 * 60 * 24,
            urgency: 'high',
          }
        );
      } catch (err: any) {
        const statusCode = Number(err?.statusCode || 0);
        if (statusCode === 404 || statusCode === 410 || statusCode === 401 || statusCode === 403) {
          expiredEndpoints.add(sub.endpoint);
        }
      }
    })
  );

  if (expiredEndpoints.size > 0) {
    const remaining = (pushSubscriptions.get(userId) || []).filter(
      (s) => !expiredEndpoints.has(s.endpoint)
    );
    if (remaining.length > 0) {
      pushSubscriptions.set(userId, remaining);
    } else {
      pushSubscriptions.delete(userId);
    }
    schedulePersistState();
  }
}

// Keep users online for 60 minutes across tunnels, weak signal, or background OS sleep
// while continuous Live Location heartbeats refresh position & online status.
const BACKGROUND_PRESENCE_GRACE_MS = 60 * 60 * 1000;

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function persistStateNow() {
  try {
    const serializedFriendships: Record<string, string[]> = {};
    for (const [uid, set] of friendships.entries()) {
      if (set.size > 0) {
        serializedFriendships[uid] = Array.from(set);
      }
    }
    const serializedPushSubs: Record<string, StoredPushSubscription[]> = {};
    for (const [uid, list] of pushSubscriptions.entries()) {
      if (list.length > 0) {
        serializedPushSubs[uid] = list;
      }
    }
    const payload = {
      version: 2,
      savedAt: Date.now(),
      users,
      friendships: serializedFriendships,
      pendingRequests: Array.from(pendingRequests.entries()),
      userWaypoints: Array.from(userWaypoints.entries()),
      directMessages: directMessages.slice(-300),
      pushSubscriptions: serializedPushSubs,
    };
    const tmpPath = `${STATE_FILE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
    fs.renameSync(tmpPath, STATE_FILE_PATH);
  } catch (err) {
    console.error('Failed to persist Zonely state snapshot:', err);
  }
}

function schedulePersistState() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistStateNow();
  }, 450);
}

function loadPersistedState() {
  try {
    if (!fs.existsSync(STATE_FILE_PATH)) return;
    const raw = fs.readFileSync(STATE_FILE_PATH, 'utf8');
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;

    if (parsed.users && typeof parsed.users === 'object') {
      for (const [uid, rawMember] of Object.entries(parsed.users)) {
        const m = rawMember as CircleMember;
        if (!m || typeof m.id !== 'string' || !m.id) continue;
        const hydrated: CircleMember = {
          ...m,
          isOnline: false,
        };
        users[uid] = hydrated;
        if (hydrated.username) {
          const clean = normalizeUsername(hydrated.username);
          if (clean.length >= 3) {
            usernameToUserId.set(clean, uid);
          }
        }
      }
    }

    if (parsed.friendships && typeof parsed.friendships === 'object') {
      for (const [uid, list] of Object.entries(parsed.friendships)) {
        if (Array.isArray(list)) {
          const set = getFriendSet(uid);
          for (const fid of list) {
            if (typeof fid === 'string' && fid && fid !== uid) {
              set.add(fid);
            }
          }
        }
      }
    }

    if (Array.isArray(parsed.pendingRequests)) {
      for (const entry of parsed.pendingRequests) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && entry[1]) {
          pendingRequests.set(entry[0], entry[1] as FriendRequest);
        }
      }
    }

    if (Array.isArray(parsed.userWaypoints)) {
      for (const entry of parsed.userWaypoints) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && entry[1]) {
          userWaypoints.set(entry[0], entry[1] as SharedWaypoint);
        }
      }
    }

    if (Array.isArray(parsed.directMessages)) {
      for (const rawDm of parsed.directMessages) {
        const dm = rawDm as DirectMessage;
        if (dm && typeof dm.id === 'string' && typeof dm.fromId === 'string' && typeof dm.toId === 'string' && typeof dm.text === 'string') {
          directMessages.push(dm);
        }
      }
      if (directMessages.length > 600) {
        directMessages.splice(0, directMessages.length - 600);
      }
    }

    if (parsed.pushSubscriptions && typeof parsed.pushSubscriptions === 'object') {
      for (const [uid, rawList] of Object.entries(parsed.pushSubscriptions)) {
        if (!Array.isArray(rawList)) continue;
        const validSubs: StoredPushSubscription[] = [];
        for (const item of rawList) {
          const valid = validatePushSubscription(item);
          if (valid) validSubs.push(valid);
        }
        if (validSubs.length > 0) {
          pushSubscriptions.set(uid, validSubs.slice(-MAX_PUSH_SUBSCRIPTIONS_PER_USER));
        }
      }
    }
  } catch (err) {
    console.error('Failed to load Zonely state snapshot:', err);
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  if (!cookieHeader) return map;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      map[key] = decodeURIComponent(val);
    } catch {
      map[key] = val;
    }
  }
  return map;
}

function setDeviceSessionCookie(req: express.Request, res: express.Response, deviceId: string) {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '')
      .toLowerCase()
      .includes('https');
  const securePart = isHttps ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(
      deviceId
    )}; Path=/; Expires=Fri, 31 Dec 2099 23:59:59 GMT; Max-Age=315360000; HttpOnly; SameSite=Lax${securePart}`
  );
}

function normalizeUsername(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_.]/g, '')
    .slice(0, 20);
}

function sanitizePhoto(raw: unknown): string | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== 'string') return undefined;
  if (!raw.startsWith('data:image/')) return null;
  if (raw.length > 120000) return null;
  return raw;
}

function getFriendSet(userId: string): Set<string> {
  let set = friendships.get(userId);
  if (!set) {
    set = new Set<string>();
    friendships.set(userId, set);
  }
  return set;
}

function areFriends(aId: string, bId: string): boolean {
  return Boolean(friendships.get(aId)?.has(bId));
}

function addMutualFriendship(aId: string, bId: string) {
  if (!aId || !bId || aId === bId) return;
  getFriendSet(aId).add(bId);
  getFriendSet(bId).add(aId);
  pendingRequests.delete(`${aId}->${bId}`);
  pendingRequests.delete(`${bId}->${aId}`);
}

function removeMutualFriendship(aId: string, bId: string) {
  friendships.get(aId)?.delete(bId);
  friendships.get(bId)?.delete(aId);
}

function resolveUserByQuery(rawQuery: string): CircleMember | null {
  const trimmed = (rawQuery || '').trim();
  if (!trimmed) return null;

  const cleanUsername = normalizeUsername(trimmed);
  if (cleanUsername) {
    const byUsernameId = usernameToUserId.get(cleanUsername);
    if (byUsernameId && users[byUsernameId]) {
      return users[byUsernameId];
    }
  }

  return null;
}

function sendToUser(userId: string, payload: unknown) {
  const sockets = userSockets.get(userId);
  if (!sockets || sockets.size === 0) return;
  const data = JSON.stringify(payload);
  for (const ws of sockets) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(data);
    }
  }
}

function sendToFriendsAndSelf(userId: string, payload: unknown, includeSelf = false) {
  const friendIds = friendships.get(userId);
  if (friendIds) {
    for (const fid of friendIds) {
      sendToUser(fid, payload);
    }
  }
  if (includeSelf) {
    sendToUser(userId, payload);
  }
}

function getLatestVisibleWaypoint(userId: string): SharedWaypoint | null {
  const candidates: SharedWaypoint[] = [];
  const own = userWaypoints.get(userId);
  if (own) candidates.push(own);

  const friendIds = friendships.get(userId);
  if (friendIds) {
    for (const fid of friendIds) {
      const wp = userWaypoints.get(fid);
      if (wp) candidates.push(wp);
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.createdAt - a.createdAt);
  return candidates[0];
}

function serializeUserState(userId: string): UserSyncPayload | null {
  const self = users[userId];
  if (!self) return null;

  const friendIds = Array.from(friendships.get(userId) || []);
  const friends: CircleMember[] = [];
  for (const fid of friendIds) {
    if (users[fid]) {
      friends.push(users[fid]);
    }
  }

  const incomingRequests: FriendRequest[] = [];
  const outgoingRequests: FriendRequest[] = [];
  for (const req of pendingRequests.values()) {
    if (req.toId === userId) {
      incomingRequests.push(req);
    } else if (req.fromId === userId) {
      outgoingRequests.push(req);
    }
  }
  incomingRequests.sort((a, b) => b.createdAt - a.createdAt);
  outgoingRequests.sort((a, b) => b.createdAt - a.createdAt);

  const scopedDms = directMessages
    .filter((dm) => dm.fromId === userId || dm.toId === userId)
    .slice(-150);

  return {
    self,
    friends,
    friendIds,
    incomingRequests,
    outgoingRequests,
    directMessages: scopedDms,
    waypoint: getLatestVisibleWaypoint(userId),
  };
}

function syncUserState(userId: string) {
  const state = serializeUserState(userId);
  if (state) {
    sendToUser(userId, { type: 'sync:state', payload: state });
  }
}

function updateUsernameIndex(userId: string, oldUsername: string, rawNewUsername: string): {
  username: string;
  conflict: boolean;
  tooShort: boolean;
} {
  const clean = normalizeUsername(rawNewUsername);
  if (!clean) {
    if (oldUsername && usernameToUserId.get(oldUsername) === userId) {
      usernameToUserId.delete(oldUsername);
    }
    return { username: '', conflict: false, tooShort: false };
  }

  if (clean.length < 3) {
    return { username: oldUsername, conflict: false, tooShort: true };
  }

  // Strict 1-user-only uniqueness check (index + authoritative user registry guard)
  const existingOwner = usernameToUserId.get(clean);
  if (existingOwner && existingOwner !== userId) {
    return { username: oldUsername, conflict: true, tooShort: false };
  }
  for (const other of Object.values(users)) {
    if (other.id !== userId && other.username && other.username.toLowerCase() === clean) {
      usernameToUserId.set(clean, other.id);
      return { username: oldUsername, conflict: true, tooShort: false };
    }
  }

  if (oldUsername && oldUsername !== clean && usernameToUserId.get(oldUsername) === userId) {
    usernameToUserId.delete(oldUsername);
  }
  usernameToUserId.set(clean, userId);
  return { username: clean, conflict: false, tooShort: false };
}

async function startServer() {
  loadPersistedState();

  const app = express();
  const server = http.createServer(app);
  const PORT = 3000;

  app.use(express.json({ limit: '250kb' }));
  // Support navigator.sendBeacon text/plain payloads for background presence heartbeats
  app.use(express.text({ type: ['text/plain', 'application/octet-stream'], limit: '100kb' }));

  // API: Background presence & location heartbeat (used by Web Worker, sendBeacon, and Service Worker Sync)
  app.post('/api/presence/heartbeat', (req, res) => {
    let body: Record<string, unknown> = {};
    if (typeof req.body === 'string' && req.body.trim()) {
      try {
        const parsed = JSON.parse(req.body);
        if (parsed && typeof parsed === 'object') {
          body = parsed as Record<string, unknown>;
        }
      } catch {
        // ignore malformed beacon text
      }
    } else if (req.body && typeof req.body === 'object') {
      body = req.body as Record<string, unknown>;
    }

    const cookies = parseCookies(req.headers.cookie);
    const deviceId = String(body.deviceId || cookies[SESSION_COOKIE_NAME] || '').trim();
    if (!deviceId || deviceId.length > 80) {
      res.status(400).json({ ok: false });
      return;
    }

    const now = Date.now();
    lastHeartbeatAt.set(deviceId, now);
    setDeviceSessionCookie(req, res, deviceId);

    const existing = users[deviceId];
    if (existing) {
      const wasOffline = !existing.isOnline;
      const validGhost: GhostMode =
        body.ghostMode === 'live' || body.ghostMode === 'frozen' || body.ghostMode === 'hidden'
          ? body.ghostMode
          : existing.ghostMode;

      const nextLat =
        validGhost !== 'frozen' && typeof body.lat === 'number' && Number.isFinite(body.lat)
          ? body.lat
          : existing.lat;
      const nextLng =
        validGhost !== 'frozen' && typeof body.lng === 'number' && Number.isFinite(body.lng)
          ? body.lng
          : existing.lng;
      const nextAccuracy =
        typeof body.accuracy === 'number' && Number.isFinite(body.accuracy)
          ? body.accuracy
          : existing.accuracy;
      const nextSpeed =
        validGhost === 'live' && typeof body.speedKmh === 'number' && Number.isFinite(body.speedKmh)
          ? body.speedKmh
          : existing.speedKmh;
      const nextHeading =
        typeof body.heading === 'number' && Number.isFinite(body.heading)
          ? body.heading
          : existing.heading;
      const nextBattery =
        typeof body.batteryLevel === 'number' && Number.isFinite(body.batteryLevel)
          ? Math.max(0, Math.min(100, Math.round(body.batteryLevel)))
          : existing.batteryLevel;
      const nextCharging =
        typeof body.isCharging === 'boolean' ? body.isCharging : existing.isCharging;
      const isMovingNow = validGhost === 'live' && nextSpeed >= 6;
      const nextStatus =
        typeof body.statusText === 'string' && body.statusText.trim()
          ? body.statusText.slice(0, 80)
          : isMovingNow
            ? 'Sedang di perjalanan'
            : existing.statusText;
      const nextPlaceName =
        body.detectedPlaceName === null
          ? null
          : typeof body.detectedPlaceName === 'string'
            ? body.detectedPlaceName.slice(0, 80)
            : existing.detectedPlaceName;

      const meaningfulChange =
        wasOffline ||
        Math.abs(nextLat - existing.lat) > 0.00001 ||
        Math.abs(nextLng - existing.lng) > 0.00001 ||
        Math.abs(nextSpeed - existing.speedKmh) >= 2 ||
        nextBattery !== existing.batteryLevel ||
        nextCharging !== existing.isCharging ||
        nextStatus !== existing.statusText ||
        validGhost !== existing.ghostMode;

      const updated: CircleMember = {
        ...existing,
        lat: nextLat,
        lng: nextLng,
        accuracy: nextAccuracy,
        speedKmh: nextSpeed,
        heading: nextHeading,
        batteryLevel: nextBattery,
        isCharging: nextCharging,
        statusText: nextStatus,
        detectedPlaceName: nextPlaceName,
        ghostMode: validGhost,
        isOnline: true,
        lastUpdated: now,
      };
      users[deviceId] = updated;

      if (meaningfulChange) {
        schedulePersistState();
        sendToFriendsAndSelf(
          deviceId,
          {
            type: 'friend:updated',
            payload: updated,
          },
          false
        );
      }
    }

    res.json({ ok: true, serverTime: now });
  });

  // API: Read remembered device session bound to this browser's HttpOnly cookie (and refresh sliding lifetime)
  app.get('/api/session/current', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const deviceId = (cookies[SESSION_COOKIE_NAME] || '').trim();
    if (!deviceId) {
      res.json({ found: false });
      return;
    }
    setDeviceSessionCookie(req, res, deviceId);
    const existing = users[deviceId];
    const friendIds = Array.from(friendships.get(deviceId) || []);
    res.json({
      found: Boolean(existing),
      deviceId,
      member: existing || null,
      friendIds,
    });
  });

  // API: Bind & remember this deviceId permanently in an auto-renewing HttpOnly cookie
  app.post('/api/session/bind', (req, res) => {
    const rawId = typeof req.body?.deviceId === 'string' ? req.body.deviceId.trim() : '';
    if (!rawId || rawId.length > 80) {
      res.status(400).json({ ok: false });
      return;
    }
    setDeviceSessionCookie(req, res, rawId);
    const existing = users[rawId] || null;
    const friendIds = Array.from(friendships.get(rawId) || []);
    res.json({
      ok: true,
      deviceId: rawId,
      member: existing,
      friendIds,
    });
  });

  // API: Return public VAPID key so clients can subscribe to background Web Push notifications
  app.get('/api/push/vapid-public-key', (_req, res) => {
    res.json({
      ok: true,
      publicKey: activeVapidKeys.publicKey,
    });
  });

  // API: Register a browser/PWA PushSubscription for this device so chat notifications arrive even when app is closed
  app.post('/api/push/subscribe', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const cookieDeviceId = (cookies[SESSION_COOKIE_NAME] || '').trim();
    const bodyDeviceId = typeof req.body?.deviceId === 'string' ? req.body.deviceId.trim() : '';
    const deviceId = cookieDeviceId || bodyDeviceId;

    if (!deviceId || deviceId.length > 80) {
      res.status(400).json({ ok: false, error: 'Invalid device session' });
      return;
    }
    if (cookieDeviceId && bodyDeviceId && cookieDeviceId !== bodyDeviceId) {
      res.status(403).json({ ok: false, error: 'Device session mismatch' });
      return;
    }

    const validSub = validatePushSubscription(req.body?.subscription);
    if (!validSub) {
      res.status(400).json({ ok: false, error: 'Invalid push subscription' });
      return;
    }

    setDeviceSessionCookie(req, res, deviceId);

    // Ensure an endpoint belongs only to the latest active device session on this browser
    for (const [uid, existingList] of pushSubscriptions.entries()) {
      if (uid === deviceId) continue;
      const filtered = existingList.filter((s) => s.endpoint !== validSub.endpoint);
      if (filtered.length !== existingList.length) {
        if (filtered.length > 0) {
          pushSubscriptions.set(uid, filtered);
        } else {
          pushSubscriptions.delete(uid);
        }
      }
    }

    const currentList = (pushSubscriptions.get(deviceId) || []).filter(
      (s) => s.endpoint !== validSub.endpoint
    );
    currentList.push(validSub);
    pushSubscriptions.set(deviceId, currentList.slice(-MAX_PUSH_SUBSCRIPTIONS_PER_USER));
    schedulePersistState();

    res.json({ ok: true, count: pushSubscriptions.get(deviceId)?.length || 1 });
  });

  // API: Remove a browser/PWA PushSubscription
  app.post('/api/push/unsubscribe', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const cookieDeviceId = (cookies[SESSION_COOKIE_NAME] || '').trim();
    const bodyDeviceId = typeof req.body?.deviceId === 'string' ? req.body.deviceId.trim() : '';
    const deviceId = cookieDeviceId || bodyDeviceId;
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';

    if (!deviceId || !endpoint || (cookieDeviceId && bodyDeviceId && cookieDeviceId !== bodyDeviceId)) {
      res.status(400).json({ ok: false });
      return;
    }

    const currentList = pushSubscriptions.get(deviceId) || [];
    const nextList = currentList.filter((s) => s.endpoint !== endpoint);
    if (nextList.length > 0) {
      pushSubscriptions.set(deviceId, nextList);
    } else {
      pushSubscriptions.delete(deviceId);
    }
    schedulePersistState();
    res.json({ ok: true });
  });

  // API: Check username availability
  app.get('/api/users/check-username', (req, res) => {
    const clean = normalizeUsername(String(req.query.username || ''));
    const excludeId = String(req.query.excludeId || '');
    if (!clean) {
      res.json({ available: true, username: '' });
      return;
    }
    if (clean.length < 3) {
      res.json({
        available: false,
        username: clean,
        reason: 'Username minimal 3 karakter (huruf, angka, _ atau .).',
      });
      return;
    }
    const owner = usernameToUserId.get(clean);
    const available = !owner || owner === excludeId;
    res.json({
      available,
      username: clean,
      reason: available ? undefined : `Username @${clean} sudah dipakai perangkat lain.`,
    });
  });

  // API: Look up a user preview by @username (no location leaked!)
  app.get('/api/users/lookup', (req, res) => {
    const q = String(req.query.q || '').trim();
    const found = resolveUserByQuery(q);
    if (!found) {
      res.json({ found: false });
      return;
    }
    res.json({
      found: true,
      user: {
        id: found.id,
        name: found.name,
        username: found.username,
        avatarId: found.avatarId,
        avatarPhotoUrl: found.avatarPhotoUrl ?? null,
        color: found.color,
        isOnline: found.isOnline,
      },
    });
  });

  // WebSocket Server for Real-Time Friend-Only Location, Requests & Private Chat
  // Uses noServer mode so non-/ws upgrade requests (e.g. Vite HMR) are never aborted.
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    try {
      const pathname = new URL(request.url || '/', 'http://localhost').pathname;
      if (pathname === '/ws') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      }
    } catch {
      // Ignore malformed upgrade URLs
    }
  });

  wss.on('connection', (ws: WebSocket) => {
    socketAlive.set(ws, true);
    socketVisible.set(ws, true);
    socketLastVisibleAt.set(ws, Date.now());
    ws.on('pong', () => {
      socketAlive.set(ws, true);
      const uid = socketToUserId.get(ws);
      if (uid) {
        lastHeartbeatAt.set(uid, Date.now());
      }
    });

    ws.on('message', (rawData) => {
      try {
        const msg = JSON.parse(rawData.toString());
        const { type, payload } = msg;

        if (type === 'client:visibility') {
          const isVisible = Boolean(payload?.visible);
          socketVisible.set(ws, isVisible);
          if (isVisible) {
            socketLastVisibleAt.set(ws, Date.now());
          }
          return;
        }

        if (type === 'ping') {
          socketAlive.set(ws, true);
          if (typeof payload?.visible === 'boolean') {
            socketVisible.set(ws, payload.visible);
            if (payload.visible) {
              socketLastVisibleAt.set(ws, Date.now());
            }
          } else if (socketVisible.get(ws) === true) {
            socketLastVisibleAt.set(ws, Date.now());
          }
          const uid = socketToUserId.get(ws);
          if (uid) {
            lastHeartbeatAt.set(uid, Date.now());
            if (users[uid] && !users[uid].isOnline) {
              users[uid].isOnline = true;
              users[uid].lastUpdated = Date.now();
              sendToFriendsAndSelf(uid, { type: 'friend:updated', payload: users[uid] }, false);
            }
          }
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'pong', payload: { ts: Date.now() } }));
          }
          return;
        }

        if (type === 'user:register') {
          const member: CircleMember = payload?.member;
          if (!member || !member.id) return;

          const userId = String(member.id);
          lastHeartbeatAt.set(userId, Date.now());

          // Detach from any previous userId mapping on this socket
          const prevUserId = socketToUserId.get(ws);
          if (prevUserId && prevUserId !== userId) {
            userSockets.get(prevUserId)?.delete(ws);
          }

          socketToUserId.set(ws, userId);
          let sockets = userSockets.get(userId);
          if (!sockets) {
            sockets = new Set<WebSocket>();
            userSockets.set(userId, sockets);
          }
          sockets.add(ws);

          const existing = users[userId];

          // Assign or preserve unique username (strictly 1 user per username)
          const desiredUsername =
            member.username && member.username.trim().length > 0
              ? String(member.username)
              : (existing?.username || '');
          const usernameRes = updateUsernameIndex(
            userId,
            existing?.username || '',
            desiredUsername
          );
          const finalUsername = usernameRes.username;

          const safePhoto = sanitizePhoto(member.avatarPhotoUrl);
          const registered: CircleMember = {
            ...(existing || {}),
            ...member,
            id: userId,
            username: finalUsername,
            name:
              typeof member.name === 'string' && member.name.trim().length > 0
                ? member.name
                : (existing?.name ?? ''),
            avatarPhotoUrl:
              safePhoto !== undefined ? safePhoto : (existing?.avatarPhotoUrl ?? null),
            isOnline: true,
            lastUpdated: Date.now(),
          };
          users[userId] = registered;

          // Rehydrate any saved mutual friend IDs from local device cache (preserve even if peer is offline)
          if (Array.isArray(payload?.knownFriendIds)) {
            for (const fid of payload.knownFriendIds) {
              if (typeof fid === 'string' && fid && fid !== userId) {
                addMutualFriendship(userId, fid);
                if (users[fid]) {
                  // Let reconnected peer also see us immediately
                  sendToUser(fid, { type: 'friend:updated', payload: registered });
                }
              }
            }
          }

          schedulePersistState();

          // Send full scoped state (ONLY self + connected friends + requests + own DMs)
          syncUserState(userId);

          if (usernameRes.conflict) {
            const attempted = normalizeUsername(desiredUsername);
            sendToUser(userId, {
              type: 'username:result',
              payload: {
                ok: false,
                username: finalUsername,
                message: `Username @${attempted} sudah dipakai pengguna lain. Silakan pilih username lain.`,
              },
            });
          }

          // Notify connected friends that this user is online / updated
          sendToFriendsAndSelf(
            userId,
            {
              type: 'friend:updated',
              payload: registered,
            },
            false
          );
        } else if (type === 'location:update') {
          const userId = socketToUserId.get(ws);
          if (!userId || !users[userId]) return;
          lastHeartbeatAt.set(userId, Date.now());

          const current = users[userId];
          const nextGhostMode: GhostMode = payload.ghostMode ?? current.ghostMode;

          const updatedLat =
            nextGhostMode === 'frozen' ? current.lat : (payload.lat ?? current.lat);
          const updatedLng =
            nextGhostMode === 'frozen' ? current.lng : (payload.lng ?? current.lng);

          let nextPhoto = current.avatarPhotoUrl ?? null;
          if (payload.avatarPhotoUrl === null) {
            nextPhoto = null;
          } else if (
            typeof payload.avatarPhotoUrl === 'string' &&
            payload.avatarPhotoUrl.startsWith('data:image/') &&
            payload.avatarPhotoUrl.length <= 120000
          ) {
            nextPhoto = payload.avatarPhotoUrl;
          }

          let nextUsername = current.username;
          if (payload.username !== undefined) {
            const res = updateUsernameIndex(userId, current.username, String(payload.username));
            nextUsername = res.username;
            if (res.conflict) {
              const attempted = normalizeUsername(String(payload.username));
              const message = `Username @${attempted} sudah dipakai pengguna lain. Pilih username lain.`;
              sendToUser(userId, {
                type: 'profile:error',
                payload: { message },
              });
              sendToUser(userId, {
                type: 'username:result',
                payload: {
                  ok: false,
                  username: nextUsername,
                  message,
                },
              });
            }
          }

          const updated: CircleMember = {
            ...current,
            username: nextUsername,
            name: payload.name !== undefined ? String(payload.name).slice(0, 32) : current.name,
            avatarId: payload.avatarId ?? current.avatarId,
            avatarPhotoUrl: nextPhoto,
            color: payload.color ?? current.color,
            lat: updatedLat,
            lng: updatedLng,
            accuracy: payload.accuracy ?? current.accuracy,
            speedKmh: nextGhostMode === 'live' ? (payload.speedKmh ?? current.speedKmh) : 0,
            heading: payload.heading ?? current.heading,
            batteryLevel:
              payload.batteryLevel !== undefined ? payload.batteryLevel : current.batteryLevel,
            isCharging: payload.isCharging ?? current.isCharging,
            statusText: payload.statusText ?? current.statusText,
            detectedPlaceName:
              payload.detectedPlaceName !== undefined
                ? payload.detectedPlaceName
                : current.detectedPlaceName,
            ghostMode: nextGhostMode,
            isOnline: true,
            lastUpdated: Date.now(),
          };

          users[userId] = updated;
          schedulePersistState();

          // Update any pending friend request display fields for this user
          for (const req of pendingRequests.values()) {
            if (req.fromId === userId) {
              req.fromName = updated.name;
              req.fromUsername = updated.username;
              req.fromAvatarId = updated.avatarId;
              req.fromAvatarPhotoUrl = updated.avatarPhotoUrl;
              req.fromColor = updated.color;
            }
            if (req.toId === userId) {
              req.toName = updated.name;
              req.toUsername = updated.username;
            }
          }

          // Broadcast ONLY to mutually connected friends (never to strangers)
          sendToFriendsAndSelf(
            userId,
            {
              type: 'friend:updated',
              payload: updated,
            },
            false
          );
        } else if (type === 'username:claim') {
          const userId = socketToUserId.get(ws);
          if (!userId || !users[userId]) return;

          const current = users[userId];
          const rawCandidate = String(payload?.username ?? '');
          const clean = normalizeUsername(rawCandidate);
          const res = updateUsernameIndex(userId, current.username, clean);

          if (res.tooShort) {
            sendToUser(userId, {
              type: 'username:result',
              payload: {
                ok: false,
                username: current.username,
                message: 'Username minimal 3 karakter (huruf kecil, angka, _ atau .).',
              },
            });
            return;
          }

          if (res.conflict) {
            const message = `Username @${clean} sudah dipakai pengguna lain. Setiap username hanya untuk 1 pengguna.`;
            sendToUser(userId, {
              type: 'profile:error',
              payload: { message },
            });
            sendToUser(userId, {
              type: 'username:result',
              payload: {
                ok: false,
                username: current.username,
                message,
              },
            });
            return;
          }

          const updated: CircleMember = {
            ...current,
            username: res.username,
            lastUpdated: Date.now(),
          };
          users[userId] = updated;
          schedulePersistState();

          // Keep any pending friend requests synced with the newly claimed username
          for (const req of pendingRequests.values()) {
            if (req.fromId === userId) req.fromUsername = updated.username;
            if (req.toId === userId) req.toUsername = updated.username;
          }

          sendToUser(userId, {
            type: 'username:result',
            payload: {
              ok: true,
              username: updated.username,
              message: updated.username
                ? `Username @${updated.username} berhasil disimpan khusus untuk akunmu.`
                : 'Username berhasil dikosongkan.',
            },
          });

          sendToFriendsAndSelf(
            userId,
            {
              type: 'friend:updated',
              payload: updated,
            },
            false
          );
        } else if (type === 'friend:request') {
          const userId = socketToUserId.get(ws);
          if (!userId || !users[userId]) return;

          const sender = users[userId];
          const query = String(payload?.query || '').trim();
          const autoAcceptFromInviteLink = Boolean(payload?.autoAcceptFromInviteLink);

          if (!query) {
            sendToUser(userId, {
              type: 'friend:feedback',
              payload: {
                ok: false,
                message: 'Masukkan @username teman terlebih dahulu.',
              },
            });
            return;
          }

          const target = resolveUserByQuery(query);
          if (!target) {
            sendToUser(userId, {
              type: 'friend:feedback',
              payload: {
                ok: false,
                message: `Pengguna "${query}" belum ditemukan. Pastikan temanmu sudah membuka Zonely dan @username-nya benar.`,
              },
            });
            return;
          }

          if (target.id === userId) {
            sendToUser(userId, {
              type: 'friend:feedback',
              payload: {
                ok: false,
                message: 'Kamu tidak bisa menambahkan perangkatmu sendiri.',
              },
            });
            return;
          }

          if (areFriends(userId, target.id)) {
            sendToUser(userId, {
              type: 'friend:feedback',
              payload: {
                ok: false,
                message: `Kamu sudah berteman dengan ${target.name || (target.username ? `@${target.username}` : 'pengguna ini')}.`,
              },
            });
            return;
          }

          // If target already sent us a request OR user clicked target's personal 1-click invite link -> connect mutually immediately
          const reverseKey = `${target.id}->${userId}`;
          if (pendingRequests.has(reverseKey) || autoAcceptFromInviteLink) {
            addMutualFriendship(userId, target.id);
            schedulePersistState();
            syncUserState(userId);
            syncUserState(target.id);

            const targetLabel =
              target.name.trim() || (target.username ? `@${target.username}` : 'Teman');
            const senderLabel =
              sender.name.trim() || (sender.username ? `@${sender.username}` : 'Teman');

            sendToUser(userId, {
              type: 'friend:feedback',
              payload: {
                ok: true,
                message: `Sekarang kamu dan ${targetLabel} sudah saling terhubung di peta!`,
              },
            });
            sendToUser(target.id, {
              type: 'friend:connected',
              payload: {
                friend: sender,
                message: `${senderLabel} bergabung lewat tautan undanganmu dan kini berteman denganmu!`,
              },
            });
            void sendPushNotificationToUser(target.id, {
              type: 'friend_connected',
              title: `From ${senderLabel}`,
              body: `${senderLabel} bergabung lewat tautan undanganmu dan kini berteman denganmu!`,
              tag: 'zonely-friend-connected',
              url: '/?tab=friends',
              fromId: sender.id,
            });
            return;
          }

          const reqKey = `${userId}->${target.id}`;
          if (pendingRequests.has(reqKey)) {
            sendToUser(userId, {
              type: 'friend:feedback',
              payload: {
                ok: false,
                message: 'Permintaan pertemanan sudah terkirim dan sedang menunggu konfirmasi.',
              },
            });
            return;
          }

          const newReq: FriendRequest = {
            id: `freq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            fromId: sender.id,
            fromName: sender.name,
            fromUsername: sender.username,
            fromAvatarId: sender.avatarId,
            fromAvatarPhotoUrl: sender.avatarPhotoUrl ?? null,
            fromColor: sender.color,
            toId: target.id,
            toName: target.name,
            toUsername: target.username,
            createdAt: Date.now(),
          };
          pendingRequests.set(reqKey, newReq);
          schedulePersistState();

          syncUserState(userId);
          syncUserState(target.id);

          sendToUser(target.id, {
            type: 'friend:request:received',
            payload: newReq,
          });
          const senderReqLabel =
            sender.name.trim() || (sender.username ? `@${sender.username}` : 'Pengguna');
          void sendPushNotificationToUser(target.id, {
            type: 'friend_request',
            title: `From ${senderReqLabel}`,
            body: 'Ingin berteman dan berbagi lokasi denganmu.',
            tag: `zonely-req-${sender.id}`,
            url: '/?tab=friends',
            fromId: sender.id,
          });
          const targetLabel =
            target.name.trim() || (target.username ? `@${target.username}` : 'Teman');
          sendToUser(userId, {
            type: 'friend:feedback',
            payload: {
              ok: true,
              message: `Permintaan pertemanan terkirim ke ${targetLabel}. Menunggu persetujuan.`,
            },
          });
        } else if (type === 'friend:respond') {
          const userId = socketToUserId.get(ws);
          if (!userId || !users[userId]) return;

          const fromId = String(payload?.fromId || '');
          const accept = Boolean(payload?.accept);
          const reqKey = `${fromId}->${userId}`;
          const existingReq = pendingRequests.get(reqKey);
          if (!existingReq) return;

          pendingRequests.delete(reqKey);

          if (accept && users[fromId]) {
            addMutualFriendship(userId, fromId);
            schedulePersistState();
            syncUserState(userId);
            syncUserState(fromId);

            const accepter = users[userId];
            const accepterLabel =
              accepter.name.trim() ||
              (accepter.username ? `@${accepter.username}` : 'Teman');

            sendToUser(fromId, {
              type: 'friend:connected',
              payload: {
                friend: accepter,
                message: `${accepterLabel} menerima permintaan pertemananmu!`,
              },
            });
            void sendPushNotificationToUser(fromId, {
              type: 'friend_connected',
              title: `From ${accepterLabel}`,
              body: `${accepterLabel} menerima permintaan pertemananmu!`,
              tag: 'zonely-friend-connected',
              url: '/?tab=friends',
              fromId: accepter.id,
            });
          } else {
            schedulePersistState();
            syncUserState(userId);
            syncUserState(fromId);
          }
        } else if (type === 'friend:cancel') {
          const userId = socketToUserId.get(ws);
          if (!userId) return;
          const toId = String(payload?.toId || '');
          pendingRequests.delete(`${userId}->${toId}`);
          schedulePersistState();
          syncUserState(userId);
          syncUserState(toId);
        } else if (type === 'friend:remove') {
          const userId = socketToUserId.get(ws);
          if (!userId) return;
          const friendId = String(payload?.friendId || '');
          if (!friendId) return;

          removeMutualFriendship(userId, friendId);
          schedulePersistState();
          syncUserState(userId);
          syncUserState(friendId);
        } else if (type === 'dm:send') {
          const userId = socketToUserId.get(ws);
          if (!userId || !users[userId]) return;

          const toId = String(payload?.toId || '').trim();
          const text = String(payload?.text || '').trim();
          if (!toId || !text || toId === userId) return;
          if (!areFriends(userId, toId)) return;

          const sender = users[userId];
          const recipient = users[toId];
          const newDm: DirectMessage = {
            id: `dm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            fromId: userId,
            fromName: (sender?.name || '').trim() || (sender?.username ? `@${sender.username}` : 'Pengguna'),
            fromColor: sender ? sender.color : '#4F46E5',
            toId,
            toName:
              (recipient?.name || '').trim() ||
              (recipient?.username ? `@${recipient.username}` : 'Pengguna'),
            text: text.slice(0, 400),
            timestamp: Date.now(),
          };

          directMessages.push(newDm);
          if (directMessages.length > 600) {
            directMessages.splice(0, directMessages.length - 600);
          }
          schedulePersistState();

          sendToUser(userId, { type: 'dm:received', payload: newDm });
          sendToUser(toId, { type: 'dm:received', payload: newDm });

          // Real-time Web Push delivery to target user's phone even when Zonely is closed or locked
          void sendPushNotificationToUser(
            toId,
            {
              type: 'dm',
              title: `From ${newDm.fromName}`,
              body: newDm.text,
              tag: `zonely-dm-${newDm.fromId}`,
              url: `/?chat=${encodeURIComponent(userId)}`,
              fromId: userId,
              messageId: newDm.id,
            },
            true
          );
        } else if (type === 'reaction:send') {
          const userId = socketToUserId.get(ws);
          if (!userId || !users[userId]) return;

          const sender = users[userId];
          const toId = String(payload?.toId || 'all');
          const reaction: CircleReaction = {
            id: `rx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            fromId: userId,
            fromName:
              (sender?.name || '').trim() ||
              (sender?.username ? `@${sender.username}` : payload?.fromName || 'Teman'),
            toId,
            emoji: payload?.emoji || '👋',
            label: payload?.label || 'Menyapa!',
            timestamp: Date.now(),
          };

          if (toId === 'all') {
            sendToFriendsAndSelf(userId, { type: 'reaction:received', payload: reaction }, true);
          } else if (areFriends(userId, toId)) {
            sendToUser(userId, { type: 'reaction:received', payload: reaction });
            sendToUser(toId, { type: 'reaction:received', payload: reaction });
          }
        } else if (type === 'waypoint:set') {
          const userId = socketToUserId.get(ws);
          if (!userId || !users[userId]) return;

          if (!payload || payload.clear) {
            userWaypoints.delete(userId);
          } else {
            const sender = users[userId];
            userWaypoints.set(userId, {
              id: `wp-${Date.now()}`,
              title: payload.title || 'Titik Kumpul',
              note: payload.note || 'Ketemuan di sini!',
              lat: Number(payload.lat),
              lng: Number(payload.lng),
              createdBy: userId,
              createdByName:
                (sender?.name || '').trim() ||
                (sender?.username ? `@${sender.username}` : payload.createdByName || 'Teman'),
              createdAt: Date.now(),
            });
          }

          schedulePersistState();

          // Push updated visible waypoint to self and connected friends
          sendToUser(userId, {
            type: 'waypoint:updated',
            payload: getLatestVisibleWaypoint(userId),
          });
          const friendIds = friendships.get(userId);
          if (friendIds) {
            for (const fid of friendIds) {
              sendToUser(fid, {
                type: 'waypoint:updated',
                payload: getLatestVisibleWaypoint(fid),
              });
            }
          }
        }
      } catch (err) {
        console.error('WebSocket message error:', err);
      }
    });

    ws.on('close', () => {
      const userId = socketToUserId.get(ws);
      if (!userId) return;

      const sockets = userSockets.get(userId);
      if (sockets) {
        sockets.delete(ws);
        // Do NOT mark offline immediately when mobile OS suspends the WebSocket in background.
        // Record last activity timestamp; the background presence sweeper handles real timeouts.
        if (sockets.size === 0 && users[userId]) {
          if (!lastHeartbeatAt.has(userId)) {
            lastHeartbeatAt.set(userId, Date.now());
          }
        }
      }
    });
  });

  // Periodic WebSocket keepalive ping (prevents Cloudflare / Cloud Run idle connection drops)
  const wsKeepaliveTimer = setInterval(() => {
    for (const client of wss.clients) {
      if (socketAlive.get(client) === false) {
        client.terminate();
        continue;
      }
      socketAlive.set(client, false);
      try {
        client.ping();
      } catch {
        // ignore closed socket
      }
    }
  }, 25000);

  // Background presence sweeper: mark users offline only after grace window expires with 0 active sockets
  const presenceSweepTimer = setInterval(() => {
    const now = Date.now();
    for (const member of Object.values(users)) {
      if (!member.isOnline) continue;
      const activeSockets = userSockets.get(member.id);
      const hasOpenSocket = Boolean(
        activeSockets && Array.from(activeSockets).some((s) => s.readyState === WebSocket.OPEN)
      );
      if (hasOpenSocket) {
        lastHeartbeatAt.set(member.id, now);
        continue;
      }
      const lastSeen = lastHeartbeatAt.get(member.id) ?? member.lastUpdated ?? 0;
      if (now - lastSeen > BACKGROUND_PRESENCE_GRACE_MS) {
        member.isOnline = false;
        member.lastUpdated = now;
        schedulePersistState();
        sendToFriendsAndSelf(
          member.id,
          {
            type: 'friend:updated',
            payload: member,
          },
          false
        );
      }
    }
  }, 60000);

  wss.on('close', () => {
    clearInterval(wsKeepaliveTimer);
    clearInterval(presenceSweepTimer);
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server, path: '/__vite_hmr' },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Zonely server running on http://localhost:${PORT}`);
  });
}

startServer();
