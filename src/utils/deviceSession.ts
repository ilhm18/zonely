import type { GhostMode } from '../types.ts';
import { AVATAR_PRESETS, isLegacyAutoNickname, normalizeUsername } from '../constants.ts';

export interface StoredDeviceSession {
  deviceId: string;
  name: string;
  username: string;
  avatarId: string;
  color: string;
  ghostMode: GhostMode;
  homeCoords: { lat: number; lng: number } | null;
  coords: { lat: number; lng: number };
  friendIds: string[];
  onboarded: boolean;
  backgroundModeEnabled?: boolean;
  wakeLockEnabled?: boolean;
  updatedAt: number;
}

const SESSION_LS_KEY = 'zonely_device_session';
const PHOTO_LS_KEY = 'zonely_avatar_photo';
const COOKIE_NAME = 'zonely_sid';
const IDB_DB_NAME = 'zonely_session_vault';
const IDB_STORE_NAME = 'device_state';
const IDB_SESSION_KEY = 'primary_session';
const IDB_PHOTO_KEY = 'primary_photo';
const CACHE_VAULT_NAME = 'zonely-permanent-session-v1';
const CACHE_SESSION_URL = '/__zonely_device_session__.json';
const CACHE_PHOTO_URL = '/__zonely_device_photo__.json';

const VALID_GHOST_MODES: GhostMode[] = ['live', 'frozen', 'hidden'];

let cachedCanonicalSession: StoredDeviceSession | null = null;

function generateDeviceId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `dev-${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  return `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function defaultJakartaCoords(): { lat: number; lng: number } {
  const offsetLat = (Math.random() - 0.5) * 0.008;
  const offsetLng = (Math.random() - 0.5) * 0.008;
  return {
    lat: -6.1944 + offsetLat,
    lng: 106.8229 + offsetLng,
  };
}

function safeLsGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeLsSet(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeLsRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

function readCompactCookie(): { id?: string; u?: string; o?: number } | null {
  try {
    if (typeof document === 'undefined' || !document.cookie) return null;
    const prefix = `${COOKIE_NAME}=`;
    const parts = document.cookie.split(';');
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        const raw = decodeURIComponent(trimmed.slice(prefix.length));
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return parsed;
        }
      }
    }
  } catch {
    // ignore invalid cookie
  }
  return null;
}

function writeCompactCookie(session: StoredDeviceSession): void {
  try {
    if (typeof document === 'undefined') return;
    const payload = JSON.stringify({
      id: session.deviceId,
      u: session.username || '',
      o: session.onboarded ? 1 : 0,
    });
    const secureFlag =
      typeof window !== 'undefined' && window.location.protocol === 'https:' ? '; Secure' : '';
    // Permanent sliding cookie (renewed on every visit, no practical expiration)
    document.cookie = `${COOKIE_NAME}=${encodeURIComponent(
      payload
    )}; Expires=Fri, 31 Dec 2099 23:59:59 GMT; Max-Age=315360000; Path=/; SameSite=Lax${secureFlag}`;
  } catch {
    // ignore cookie errors in restricted contexts
  }
}

async function cacheVaultSet(url: string, value: unknown): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(CACHE_VAULT_NAME);
    const response = new Response(JSON.stringify(value), {
      headers: { 'Content-Type': 'application/json' },
    });
    await cache.put(url, response);
  } catch {
    // ignore Cache API errors in restricted contexts
  }
}

async function cacheVaultGet<T>(url: string): Promise<T | null> {
  try {
    if (typeof caches === 'undefined') return null;
    const cache = await caches.open(CACHE_VAULT_NAME);
    const res = await cache.match(url);
    if (!res) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function openVaultDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      const request = indexedDB.open(IDB_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
          db.createObjectStore(IDB_STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openVaultDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, 'readonly');
      const store = tx.objectStore(IDB_STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
      const store = tx.objectStore(IDB_STORE_NAME);
      store.put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function parseJsonSafe<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function sanitizeCoords(raw: unknown): { lat: number; lng: number } | null {
  if (
    raw &&
    typeof raw === 'object' &&
    typeof (raw as any).lat === 'number' &&
    typeof (raw as any).lng === 'number' &&
    Number.isFinite((raw as any).lat) &&
    Number.isFinite((raw as any).lng)
  ) {
    return { lat: (raw as any).lat, lng: (raw as any).lng };
  }
  return null;
}

function sanitizeFriendIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim().length > 0 && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

/**
 * Synchronously loads or initializes the canonical device session ONCE per page load.
 * Reads from:
 * 1. Canonical localStorage snapshot (`zonely_device_session`)
 * 2. Individual localStorage keys (`zonely_device_id`, `zonely_profile`, etc.)
 * 3. Long-lived first-party cookie (`zonely_sid`) if localStorage was wiped
 * Never regenerates a new deviceId when any persisted layer already holds one.
 */
export function getCanonicalDeviceSession(): StoredDeviceSession {
  if (cachedCanonicalSession) {
    return cachedCanonicalSession;
  }

  const storedBundle = parseJsonSafe<Partial<StoredDeviceSession>>(safeLsGet(SESSION_LS_KEY));
  const cookieData = readCompactCookie();

  const lsDeviceId = safeLsGet('zonely_device_id');
  const lsProfile = parseJsonSafe<Record<string, any>>(safeLsGet('zonely_profile'));
  const lsHome = sanitizeCoords(parseJsonSafe(safeLsGet('zonely_home_coords')));
  const lsCoords = sanitizeCoords(parseJsonSafe(safeLsGet('zonely_device_coords')));
  const lsFriendIds = sanitizeFriendIds(parseJsonSafe(safeLsGet('zonely_friend_ids')));
  const lsOnboarded = safeLsGet('zonely_onboarded') === 'true';

  const deviceId =
    (typeof storedBundle?.deviceId === 'string' && storedBundle.deviceId.trim()) ||
    (typeof lsDeviceId === 'string' && lsDeviceId.trim()) ||
    (typeof cookieData?.id === 'string' && cookieData.id.trim()) ||
    generateDeviceId();

  const rawName =
    typeof storedBundle?.name === 'string'
      ? storedBundle.name
      : typeof lsProfile?.name === 'string'
        ? lsProfile.name
        : '';
  const name = isLegacyAutoNickname(rawName) ? '' : rawName;

  const rawUsername =
    typeof storedBundle?.username === 'string' && storedBundle.username
      ? storedBundle.username
      : typeof lsProfile?.username === 'string' && lsProfile.username
        ? lsProfile.username
        : typeof cookieData?.u === 'string'
          ? cookieData.u
          : '';
  const username = normalizeUsername(rawUsername);

  const avatarId =
    (typeof storedBundle?.avatarId === 'string' && storedBundle.avatarId) ||
    (typeof lsProfile?.avatarId === 'string' && lsProfile.avatarId) ||
    AVATAR_PRESETS[0].id;
  const preset = AVATAR_PRESETS.find((a) => a.id === avatarId) || AVATAR_PRESETS[0];

  const color =
    (typeof storedBundle?.color === 'string' && storedBundle.color.startsWith('#')
      ? storedBundle.color
      : '') ||
    (typeof lsProfile?.color === 'string' && lsProfile.color.startsWith('#')
      ? lsProfile.color
      : '') ||
    preset.color;

  const ghostMode: GhostMode =
    storedBundle?.ghostMode && VALID_GHOST_MODES.includes(storedBundle.ghostMode)
      ? storedBundle.ghostMode
      : 'live';

  const homeCoords = sanitizeCoords(storedBundle?.homeCoords) || lsHome || null;
  const coords = sanitizeCoords(storedBundle?.coords) || lsCoords || defaultJakartaCoords();

  const mergedFriends = sanitizeFriendIds([
    ...(storedBundle?.friendIds || []),
    ...lsFriendIds,
  ]).filter((fid) => fid !== deviceId);

  const onboarded = Boolean(storedBundle?.onboarded || lsOnboarded || cookieData?.o === 1);

  const session: StoredDeviceSession = {
    deviceId,
    name,
    username,
    avatarId: preset.id,
    color,
    ghostMode,
    homeCoords,
    coords,
    friendIds: mergedFriends,
    onboarded,
    backgroundModeEnabled: storedBundle?.backgroundModeEnabled !== false,
    wakeLockEnabled: Boolean(storedBundle?.wakeLockEnabled),
    updatedAt: typeof storedBundle?.updatedAt === 'number' ? storedBundle.updatedAt : Date.now(),
  };

  cachedCanonicalSession = session;
  saveDeviceSession(session);
  return session;
}

/**
 * Reads the locally saved profile photo separately from the core session
 * so large photo data never causes quota failures on the core device identity.
 */
export function loadSavedAvatarPhoto(): string | null {
  const dedicated = safeLsGet(PHOTO_LS_KEY);
  if (dedicated && dedicated.startsWith('data:image/')) {
    return dedicated;
  }
  const lsProfile = parseJsonSafe<Record<string, any>>(safeLsGet('zonely_profile'));
  if (
    typeof lsProfile?.avatarPhotoUrl === 'string' &&
    lsProfile.avatarPhotoUrl.startsWith('data:image/')
  ) {
    safeLsSet(PHOTO_LS_KEY, lsProfile.avatarPhotoUrl);
    return lsProfile.avatarPhotoUrl;
  }
  return null;
}

export function saveAvatarPhoto(photoUrl: string | null): void {
  if (photoUrl && photoUrl.startsWith('data:image/')) {
    safeLsSet(PHOTO_LS_KEY, photoUrl);
    void idbSet(IDB_PHOTO_KEY, photoUrl);
    void cacheVaultSet(CACHE_PHOTO_URL, photoUrl);
  } else {
    safeLsRemove(PHOTO_LS_KEY);
    void idbSet(IDB_PHOTO_KEY, null);
    void cacheVaultSet(CACHE_PHOTO_URL, null);
  }
}

/**
 * Persists the canonical device session across localStorage, long-lived Cookie, and IndexedDB.
 */
export function saveDeviceSession(
  partial: Partial<StoredDeviceSession>
): StoredDeviceSession {
  const base = cachedCanonicalSession || {
    deviceId: generateDeviceId(),
    name: '',
    username: '',
    avatarId: AVATAR_PRESETS[0].id,
    color: AVATAR_PRESETS[0].color,
    ghostMode: 'live' as GhostMode,
    homeCoords: null,
    coords: defaultJakartaCoords(),
    friendIds: [],
    onboarded: false,
    backgroundModeEnabled: true,
    wakeLockEnabled: false,
    updatedAt: Date.now(),
  };

  const next: StoredDeviceSession = {
    ...base,
    ...partial,
    friendIds:
      partial.friendIds !== undefined
        ? sanitizeFriendIds(partial.friendIds).filter((fid) => fid !== (partial.deviceId || base.deviceId))
        : base.friendIds,
    updatedAt: Date.now(),
  };

  cachedCanonicalSession = next;

  // 1. Write canonical bundle + mirror individual keys (excluding heavy photo)
  safeLsSet(SESSION_LS_KEY, JSON.stringify(next));
  safeLsSet('zonely_device_id', next.deviceId);
  safeLsSet('zonely_device_coords', JSON.stringify(next.coords));
  safeLsSet('zonely_friend_ids', JSON.stringify(next.friendIds));
  if (next.onboarded) {
    safeLsSet('zonely_onboarded', 'true');
  }
  if (next.homeCoords) {
    safeLsSet('zonely_home_coords', JSON.stringify(next.homeCoords));
  } else {
    safeLsRemove('zonely_home_coords');
  }
  safeLsSet(
    'zonely_profile',
    JSON.stringify({
      name: next.name,
      username: next.username,
      avatarId: next.avatarId,
      color: next.color,
    })
  );

  // 2. Write permanent auto-renewing cookie backup
  writeCompactCookie(next);

  // 3. Write IndexedDB + Cache API permanent vault backups (no expiration)
  void idbSet(IDB_SESSION_KEY, next);
  void cacheVaultSet(CACHE_SESSION_URL, next);

  return next;
}

/**
 * Hydrates from IndexedDB and Cache API vaults if localStorage was wiped or missing fields.
 */
export async function hydrateSessionFromVault(): Promise<{
  session: StoredDeviceSession | null;
  avatarPhotoUrl: string | null;
}> {
  const [idbSession, idbPhoto, cacheSession, cachePhoto] = await Promise.all([
    idbGet<StoredDeviceSession>(IDB_SESSION_KEY),
    idbGet<string | null>(IDB_PHOTO_KEY),
    cacheVaultGet<StoredDeviceSession>(CACHE_SESSION_URL),
    cacheVaultGet<string | null>(CACHE_PHOTO_URL),
  ]);

  const resolvedSession =
    idbSession && typeof idbSession.deviceId === 'string'
      ? idbSession
      : cacheSession && typeof cacheSession.deviceId === 'string'
        ? cacheSession
        : null;

  const resolvedPhoto =
    typeof idbPhoto === 'string' && idbPhoto.startsWith('data:image/')
      ? idbPhoto
      : typeof cachePhoto === 'string' && cachePhoto.startsWith('data:image/')
        ? cachePhoto
        : null;

  return {
    session: resolvedSession,
    avatarPhotoUrl: resolvedPhoto,
  };
}

/**
 * Ask the browser to mark site storage as persistent (prevents automatic eviction on mobile).
 */
export async function requestPersistentBrowserStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      return await navigator.storage.persist();
    }
  } catch {
    // ignore unsupported environments
  }
  return false;
}

/**
 * Encodes a compact, portable Session Recovery Key (`ZN-...`) so users can lock & restore
 * their exact device identity across browsers or when moving to a custom domain (e.g. zonely.my.id).
 */
export function encodeSessionRecoveryKey(session: StoredDeviceSession): string {
  const payload = {
    v: 2,
    d: session.deviceId,
    u: session.username || '',
    n: session.name || '',
    a: session.avatarId || AVATAR_PRESETS[0].id,
    k: session.color || AVATAR_PRESETS[0].color,
    f: session.friendIds || [],
  };
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64url = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `ZN-${base64url}`;
}

export function decodeSessionRecoveryKey(raw: string): Partial<StoredDeviceSession> | null {
  try {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('ZN-')) return null;
    let b64 = trimmed.slice(3).replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) {
      b64 += '=';
    }
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json);
    if (!parsed || typeof parsed.d !== 'string') {
      return null;
    }
    const deviceId = parsed.d.trim();
    if (!deviceId) return null;

    const preset =
      AVATAR_PRESETS.find((a) => a.id === parsed.a) || AVATAR_PRESETS[0];

    return {
      deviceId,
      username: typeof parsed.u === 'string' ? normalizeUsername(parsed.u) : '',
      name: typeof parsed.n === 'string' ? parsed.n.slice(0, 32) : '',
      avatarId: preset.id,
      color:
        typeof parsed.k === 'string' && parsed.k.startsWith('#') ? parsed.k : preset.color,
      friendIds: sanitizeFriendIds(parsed.f).filter((fid) => fid !== deviceId),
      onboarded: true,
    };
  } catch {
    return null;
  }
}

export function clearCachedSessionReference(): void {
  cachedCanonicalSession = null;
}

export const DEVICE_SESSION_STORAGE_KEY = SESSION_LS_KEY;
