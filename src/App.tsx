/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState, useRef, useCallback } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import {
  Share2,
  Check,
  Copy,
  Navigation,
  MapPin,
  MessageSquare,
  Users,
  Send,
  Crosshair,
  X,
  Smartphone,
  ArrowRight,
  Moon,
  Sun,
  Camera,
  Activity,
  ExternalLink,
  MessageCircle,
  Lock,
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  Map as MapIcon,
  UserPlus,
  UserMinus,
  AtSign,
  CheckCircle2,
  Clock,
  User,
  Search,
  Bell,
} from 'lucide-react';
import LiveMapCanvas, { ActiveRouteSummary } from './components/LiveMapCanvas.tsx';
import ProfilePanel, { type ProfileSubSection } from './components/ProfilePanel.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import type {
  CircleMember,
  FriendRequest,
  SharedWaypoint,
  CircleReaction,
  DirectMessage,
  UserSyncPayload,
} from './types.ts';
import {
  AVATAR_PRESETS,
  REACTION_PRESETS,
  calculateDistanceMeters,
  formatDistance,
  formatRelativeTime,
  getDisplayName,
  normalizeUsername,
  compressImageToDataUrl,
  buildGoogleMapsDirectionsUrl,
} from './constants.ts';
import {
  getCanonicalDeviceSession,
  saveDeviceSession,
  loadSavedAvatarPhoto,
  saveAvatarPhoto,
  hydrateSessionFromVault,
  requestPersistentBrowserStorage,
  encodeSessionRecoveryKey,
  decodeSessionRecoveryKey,
  DEVICE_SESSION_STORAGE_KEY,
} from './utils/deviceSession.ts';
import {
  createLiveBackgroundAudioSession,
  startBackgroundHeartbeatLoop,
  sendPresenceHeartbeat,
  syncBackgroundStateToSW,
  registerBackgroundSyncs,
  getNotificationPermissionState,
  requestBackgroundNotificationPermission,
  showHiddenTabNotification,
  ensureWebPushSubscription,
  isWakeLockSupported,
  acquireScreenWakeLock,
  type BackgroundPresenceSnapshot,
  type LiveBackgroundAudioSession,
  type NotificationPermissionState,
} from './utils/backgroundKeepAlive.ts';

const MAPS_API_KEY =
  import.meta.env.VITE_GOOGLE_MAPS_API_KEY ||
  (typeof process !== 'undefined' && (process as any).env?.GOOGLE_MAPS_API_KEY) ||
  '';

const ZONELY_LOGO_URL = '/assets/aistudio/zonely_61e8f985.webp';

function createInitialDeviceMember(): CircleMember {
  const session = getCanonicalDeviceSession();
  const preset = AVATAR_PRESETS.find((a) => a.id === session.avatarId) || AVATAR_PRESETS[0];
  const avatarPhotoUrl = loadSavedAvatarPhoto();
  const isAtHome =
    session.homeCoords !== null &&
    calculateDistanceMeters(
      session.coords.lat,
      session.coords.lng,
      session.homeCoords.lat,
      session.homeCoords.lng
    ) <= 120;

  return {
    id: session.deviceId,
    username: session.username,
    name: session.name,
    avatarId: preset.id,
    avatarPhotoUrl,
    color: session.color || preset.color,
    lat: session.coords.lat,
    lng: session.coords.lng,
    accuracy: 12,
    speedKmh: 0,
    heading: 0,
    batteryLevel: null,
    isCharging: false,
    statusText: isAtHome ? 'Lagi di rumah' : 'Mendeteksi lokasi...',
    detectedPlaceName: isAtHome ? 'Rumah' : null,
    ghostMode: session.ghostMode || 'live',
    isOnline: true,
    lastUpdated: Date.now(),
  };
}

function getUrlAddFriendParam(): string | null {
  const params = new URLSearchParams(window.location.search);
  const addParam = params.get('add') || params.get('room');
  if (addParam && addParam.trim().length >= 3) {
    return addParam.trim();
  }
  return null;
}

function getInitialDarkMode(): boolean {
  const saved = localStorage.getItem('zonely_theme');
  if (saved === 'dark') return true;
  if (saved === 'light') return false;
  return (
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  );
}

interface InvitePreview {
  id: string;
  name: string;
  username: string;
  avatarId: string;
  avatarPhotoUrl?: string | null;
  color: string;
}

export default function App() {
  // Dual-Theme (Light / Dark Mode) state synced with <html class="dark">
  const [isDark, setIsDark] = useState<boolean>(getInitialDarkMode);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    localStorage.setItem('zonely_theme', isDark ? 'dark' : 'light');
  }, [isDark]);

  // Tier 1 & Tier 2 Google Maps Platform Quota state
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  useEffect(() => {
    const handleQuota = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', handleQuota);
  }, []);

  const [selfMember, setSelfMember] = useState<CircleMember>(createInitialDeviceMember);
  const [friendsMap, setFriendsMap] = useState<Record<string, CircleMember>>({});
  const [incomingRequests, setIncomingRequests] = useState<FriendRequest[]>([]);
  const [outgoingRequests, setOutgoingRequests] = useState<FriendRequest[]>([]);
  const [directMessages, setDirectMessages] = useState<DirectMessage[]>([]);
  const [waypoint, setWaypoint] = useState<SharedWaypoint | null>(null);
  const [activeReactions, setActiveReactions] = useState<Record<string, CircleReaction>>({});

  // Toast banners above map
  const [recentReactionBanner, setRecentReactionBanner] = useState<CircleReaction | null>(null);
  const [recentDmBanner, setRecentDmBanner] = useState<DirectMessage | null>(null);
  const [recentRequestBanner, setRecentRequestBanner] = useState<FriendRequest | null>(null);
  const [connectedToast, setConnectedToast] = useState<string | null>(null);

  // Onboarding & Personal Invite Link (?add=username)
  const [hasOnboarded, setHasOnboarded] = useState<boolean>(() => {
    return getCanonicalDeviceSession().onboarded;
  });
  const [urlInviteQuery, setUrlInviteQuery] = useState<string | null>(() => {
    const raw = getUrlAddFriendParam();
    if (!raw) return null;
    const ownUsername = getCanonicalDeviceSession().username;
    if (ownUsername && normalizeUsername(raw) === ownUsername.toLowerCase()) return null;
    return raw;
  });
  const [invitePreview, setInvitePreview] = useState<InvitePreview | null>(null);

  const [showOnboardingModal, setShowOnboardingModal] = useState<boolean>(() => {
    const session = getCanonicalDeviceSession();
    const rawInvite = getUrlAddFriendParam();
    const hasExternalInvite = Boolean(
      rawInvite &&
        (!session.username || normalizeUsername(rawInvite) !== session.username.toLowerCase())
    );
    return !session.onboarded || hasExternalInvite;
  });

  // Add Friend inputs & feedback
  const [addFriendInput, setAddFriendInput] = useState<string>(() => getUrlAddFriendParam() || '');
  const [friendFeedback, setFriendFeedback] = useState<{ ok: boolean; message: string } | null>(
    null
  );
  const [profileError, setProfileError] = useState<string | null>(null);
  const [usernameFeedback, setUsernameFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [onboardingUsernameDraft, setOnboardingUsernameDraft] = useState<string>(
    () => getCanonicalDeviceSession().username
  );
  const [onboardingUsernameStatus, setOnboardingUsernameStatus] = useState<{
    state: 'idle' | 'checking' | 'available' | 'unavailable';
    message?: string;
  }>({ state: 'idle' });

  // Active workspace sidebar tab & mobile/tablet sheet state
  const [activeTab, setActiveTab] = useState<'friends' | 'meetup' | 'chat' | 'profile'>('friends');
  const [profileSection, setProfileSection] = useState<ProfileSubSection>('identity');
  const [mobileSheetOpen, setMobileSheetOpen] = useState<boolean>(false);
  const [activeDmPartnerId, setActiveDmPartnerId] = useState<string | null>(null);
  const [unreadDmByPartner, setUnreadDmByPartner] = useState<Record<string, number>>({});
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [mapClickMode, setMapClickMode] = useState<'none' | 'move_self' | 'set_waypoint'>('none');

  // Navigation Route state (Google Maps Routes API)
  const [routeTarget, setRouteTarget] = useState<{
    lat: number;
    lng: number;
    name: string;
    mode: 'DRIVING' | 'WALKING';
  } | null>(null);
  const [routeSummary, setRouteSummary] = useState<ActiveRouteSummary | null>(null);

  // Copy Link & UI Feedback states
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedUsername, setCopiedUsername] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [gpsEnabled, setGpsEnabled] = useState(true);
  const [gpsStatusMsg, setGpsStatusMsg] = useState<string>('Siap membagikan lokasi');
  const [dmInput, setDmInput] = useState('');

  // Custom Waypoint Form State
  const [wpTitleInput, setWpTitleInput] = useState('');
  const [wpNoteInput, setWpNoteInput] = useState('');

  // Personal Home Geofence & Profile Photo Upload State
  const [homeCoords, setHomeCoords] = useState<{ lat: number; lng: number } | null>(
    () => getCanonicalDeviceSession().homeCoords
  );
  const [storageProtected, setStorageProtected] = useState<boolean>(true);
  const [backgroundModeEnabled, setBackgroundModeEnabled] = useState<boolean>(
    () => getCanonicalDeviceSession().backgroundModeEnabled !== false
  );
  const [wakeLockEnabled, setWakeLockEnabled] = useState<boolean>(
    () => Boolean(getCanonicalDeviceSession().wakeLockEnabled)
  );
  const [wakeLockActive, setWakeLockActive] = useState<boolean>(false);
  const [wakeLockSupported] = useState<boolean>(() => isWakeLockSupported());
  const [liveAudioSessionActive, setLiveAudioSessionActive] = useState<boolean>(false);
  const [gpsWatchRestartSeq, setGpsWatchRestartSeq] = useState<number>(0);
  const [notificationPermission, setNotificationPermission] =
    useState<NotificationPermissionState>(() => getNotificationPermissionState());
  const [notifPromptDismissed, setNotifPromptDismissed] = useState<boolean>(false);
  const [chatSearchQuery, setChatSearchQuery] = useState<string>('');
  const [showNewChatPicker, setShowNewChatPicker] = useState<boolean>(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const manualMoveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const homeCoordsRef = useRef<{ lat: number; lng: number } | null>(homeCoords);
  const savedFriendIdsRef = useRef<string[]>(getCanonicalDeviceSession().friendIds);
  const backgroundModeEnabledRef = useRef<boolean>(backgroundModeEnabled);
  const gpsEnabledRef = useRef<boolean>(gpsEnabled);
  const reconnectWsNowRef = useRef<(() => void) | null>(null);
  const wakeLockSentinelRef = useRef<any | null>(null);
  const liveAudioSessionRef = useRef<LiveBackgroundAudioSession | null>(null);
  const batteryManagerRef = useRef<any | null>(null);
  const lastGpsFixAtRef = useRef<number>(0);
  const webPushSubscribedRef = useRef<boolean>(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const activeTabRef = useRef(activeTab);
  const activeDmPartnerIdRef = useRef(activeDmPartnerId);
  const mobileSheetOpenRef = useRef(mobileSheetOpen);
  const pendingAddOnConnectRef = useRef<{
    query: string;
    autoAcceptFromInviteLink: boolean;
  } | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const selfMemberRef = useRef<CircleMember>(selfMember);
  const prevCoordsRef = useRef<{ lat: number; lng: number; time: number }>({
    lat: selfMember.lat,
    lng: selfMember.lng,
    time: Date.now(),
  });

  useEffect(() => {
    backgroundModeEnabledRef.current = backgroundModeEnabled;
    saveDeviceSession({ backgroundModeEnabled });
  }, [backgroundModeEnabled]);

  useEffect(() => {
    gpsEnabledRef.current = gpsEnabled;
  }, [gpsEnabled]);

  useEffect(() => {
    saveDeviceSession({ wakeLockEnabled });
  }, [wakeLockEnabled]);

  useEffect(() => {
    homeCoordsRef.current = homeCoords;
  }, [homeCoords]);

  useEffect(() => {
    activeTabRef.current = activeTab;
    activeDmPartnerIdRef.current = activeDmPartnerId;
    mobileSheetOpenRef.current = mobileSheetOpen;
  }, [activeTab, activeDmPartnerId, mobileSheetOpen]);

  useEffect(() => {
    return () => {
      if (manualMoveTimerRef.current) {
        clearTimeout(manualMoveTimerRef.current);
      }
    };
  }, []);

  // Persist locked per-device session redundantly (localStorage + Cookie + IndexedDB)
  useEffect(() => {
    selfMemberRef.current = selfMember;
    saveDeviceSession({
      deviceId: selfMember.id,
      name: selfMember.name,
      username: selfMember.username,
      avatarId: selfMember.avatarId,
      color: selfMember.color,
      ghostMode: selfMember.ghostMode,
      coords: { lat: selfMember.lat, lng: selfMember.lng },
    });
    saveAvatarPhoto(selfMember.avatarPhotoUrl ?? null);
  }, [selfMember]);

  // Recover & lock device session from IndexedDB Vault + Server HttpOnly Cookie + Cross-tab sync
  useEffect(() => {
    let cancelled = false;

    const sendRegisterNow = (memberToRegister: CircleMember, friendIds: string[]) => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'user:register',
            payload: {
              member: memberToRegister,
              knownFriendIds: friendIds,
            },
          })
        );
      }
    };

    const bindServerCookie = (deviceId: string) => {
      fetch('/api/session/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId }),
      }).catch(() => {
        // ignore network errors
      });
    };

    void (async () => {
      const persisted = await requestPersistentBrowserStorage();
      if (!cancelled && persisted) {
        setStorageProtected(true);
      }

      // 1. Check IndexedDB Vault (survives localStorage clear)
      const { session: vaultSession, avatarPhotoUrl: vaultPhoto } = await hydrateSessionFromVault();
      if (cancelled) return;

      const current = selfMemberRef.current;
      const isFreshUnconfigured = !hasOnboarded && !current.name && !current.username;

      if (vaultSession) {
        // Restore missing profile photo from IndexedDB if localStorage dropped it
        if (!current.avatarPhotoUrl && vaultPhoto) {
          setSelfMember((curr) => ({ ...curr, avatarPhotoUrl: vaultPhoto }));
        }

        // If localStorage was wiped and generated a fresh unconfigured session, restore vault session
        if (isFreshUnconfigured && vaultSession.deviceId !== current.id) {
          const restored: CircleMember = {
            ...current,
            id: vaultSession.deviceId,
            name: vaultSession.name,
            username: vaultSession.username,
            avatarId: vaultSession.avatarId,
            color: vaultSession.color,
            ghostMode: vaultSession.ghostMode || 'live',
            avatarPhotoUrl: vaultPhoto || current.avatarPhotoUrl || null,
            lat: vaultSession.coords?.lat ?? current.lat,
            lng: vaultSession.coords?.lng ?? current.lng,
            lastUpdated: Date.now(),
          };
          savedFriendIdsRef.current = vaultSession.friendIds || [];
          selfMemberRef.current = restored;
          setSelfMember(restored);
          if (vaultSession.homeCoords) setHomeCoords(vaultSession.homeCoords);
          if (vaultSession.onboarded) {
            setHasOnboarded(true);
            setShowOnboardingModal(Boolean(urlInviteQuery));
          }
          saveDeviceSession(vaultSession);
          bindServerCookie(restored.id);
          sendRegisterNow(restored, savedFriendIdsRef.current);
          return;
        }
      }

      // 2. Check Server HttpOnly Cookie session (survives both localStorage & JS cookie clear)
      try {
        const res = await fetch('/api/session/current');
        if (!cancelled && res.ok) {
          const data = await res.json();
          if (
            data?.found &&
            data.member &&
            isFreshUnconfigured &&
            data.deviceId &&
            data.deviceId !== selfMemberRef.current.id
          ) {
            const srv: CircleMember = data.member;
            const srvFriends: string[] = Array.isArray(data.friendIds) ? data.friendIds : [];
            const restored: CircleMember = {
              ...selfMemberRef.current,
              id: srv.id,
              name: srv.name || '',
              username: srv.username || '',
              avatarId: srv.avatarId || selfMemberRef.current.avatarId,
              avatarPhotoUrl: srv.avatarPhotoUrl ?? selfMemberRef.current.avatarPhotoUrl ?? null,
              color: srv.color || selfMemberRef.current.color,
              ghostMode: srv.ghostMode || 'live',
              lastUpdated: Date.now(),
            };
            savedFriendIdsRef.current = srvFriends;
            selfMemberRef.current = restored;
            setSelfMember(restored);
            setHasOnboarded(true);
            setShowOnboardingModal(Boolean(urlInviteQuery));
            saveDeviceSession({
              deviceId: restored.id,
              name: restored.name,
              username: restored.username,
              avatarId: restored.avatarId,
              color: restored.color,
              ghostMode: restored.ghostMode,
              friendIds: srvFriends,
              onboarded: true,
            });
            saveAvatarPhoto(restored.avatarPhotoUrl ?? null);
            sendRegisterNow(restored, srvFriends);
            return;
          }
        }
      } catch {
        // ignore network errors
      }

      // 3. Bind active canonical deviceId into server HttpOnly cookie so it stays locked for 1 year
      if (!cancelled) {
        bindServerCookie(selfMemberRef.current.id);
      }
    })();

    // Cross-tab synchronization: keep multiple tabs on the same browser locked to the same session
    const handleStorageSync = (ev: StorageEvent) => {
      if (ev.key !== DEVICE_SESSION_STORAGE_KEY || !ev.newValue) return;
      try {
        const parsed = JSON.parse(ev.newValue);
        if (!parsed || typeof parsed.deviceId !== 'string') return;
        const nextMember: CircleMember = {
          ...selfMemberRef.current,
          id: parsed.deviceId,
          name: typeof parsed.name === 'string' ? parsed.name : selfMemberRef.current.name,
          username:
            typeof parsed.username === 'string' ? parsed.username : selfMemberRef.current.username,
          avatarId: parsed.avatarId || selfMemberRef.current.avatarId,
          color: parsed.color || selfMemberRef.current.color,
          ghostMode: parsed.ghostMode || selfMemberRef.current.ghostMode,
        };
        if (Array.isArray(parsed.friendIds)) {
          savedFriendIdsRef.current = parsed.friendIds;
        }
        selfMemberRef.current = nextMember;
        setSelfMember(nextMember);
        if (parsed.homeCoords !== undefined) {
          setHomeCoords(parsed.homeCoords);
        }
      } catch {
        // ignore malformed storage sync
      }
    };
    window.addEventListener('storage', handleStorageSync);

    return () => {
      cancelled = true;
      window.removeEventListener('storage', handleStorageSync);
    };
  }, []);

  // Lookup inviter preview if opened via 1-click invite link (?add=CODE)
  useEffect(() => {
    if (!urlInviteQuery) return;
    let cancelled = false;
    fetch(`/api/users/lookup?q=${encodeURIComponent(urlInviteQuery)}`)
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && data?.found && data.user && data.user.id !== selfMemberRef.current.id) {
          setInvitePreview(data.user);
        }
      })
      .catch(() => {
        // Ignore lookup errors
      });
    return () => {
      cancelled = true;
    };
  }, [urlInviteQuery]);

  // Keep onboarding username draft synced with authoritative selfMember.username
  useEffect(() => {
    setOnboardingUsernameDraft(selfMember.username);
  }, [selfMember.username]);

  // Live uniqueness check for onboarding modal username field
  useEffect(() => {
    if (!showOnboardingModal) return;
    const clean = normalizeUsername(onboardingUsernameDraft);
    if (!clean) {
      setOnboardingUsernameStatus({ state: 'idle' });
      return;
    }
    if (clean === selfMember.username && clean.length >= 3) {
      setOnboardingUsernameStatus({
        state: 'available',
        message: `@${clean} sedang aktif untuk perangkatmu.`,
      });
      return;
    }
    if (clean.length < 3) {
      setOnboardingUsernameStatus({
        state: 'unavailable',
        message: 'Username minimal 3 karakter (huruf kecil, angka, _ atau .).',
      });
      return;
    }

    let cancelled = false;
    setOnboardingUsernameStatus({ state: 'checking', message: 'Memeriksa ketersediaan...' });

    const timer = setTimeout(() => {
      fetch(
        `/api/users/check-username?username=${encodeURIComponent(clean)}&excludeId=${encodeURIComponent(
          selfMember.id
        )}`
      )
        .then((res) => res.json())
        .then((data) => {
          if (cancelled) return;
          if (data?.available) {
            setOnboardingUsernameStatus({
              state: 'available',
              message: `@${clean} tersedia untukmu.`,
            });
          } else {
            setOnboardingUsernameStatus({
              state: 'unavailable',
              message:
                data?.reason ||
                `Username @${clean} sudah dipakai pengguna lain. Pilih username lain.`,
            });
          }
        })
        .catch(() => {
          if (!cancelled) setOnboardingUsernameStatus({ state: 'idle' });
        });
    }, 280);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [showOnboardingModal, onboardingUsernameDraft, selfMember.username, selfMember.id]);

  // Real-time device battery reader & broadcaster (Web Battery API)
  const syncRealBatteryFromManager = useCallback((battery: any) => {
    if (!battery) return;
    const rawLevel = battery.level;
    const level =
      typeof rawLevel === 'number' && Number.isFinite(rawLevel)
        ? Math.max(0, Math.min(100, Math.round(rawLevel * 100)))
        : null;
    const charging = Boolean(battery.charging);

    setSelfMember((prev) => {
      if (prev.batteryLevel === level && prev.isCharging === charging) {
        return prev;
      }
      const next: CircleMember = {
        ...prev,
        batteryLevel: level,
        isCharging: charging,
        lastUpdated: Date.now(),
      };
      selfMemberRef.current = next;
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'location:update',
            payload: next,
          })
        );
      } else if (backgroundModeEnabledRef.current) {
        sendPresenceHeartbeat(
          {
            deviceId: next.id,
            enabled: true,
            lat: next.lat,
            lng: next.lng,
            accuracy: next.accuracy,
            speedKmh: next.speedKmh,
            heading: next.heading,
            batteryLevel: next.batteryLevel,
            isCharging: next.isCharging,
            statusText: next.statusText,
            detectedPlaceName: next.detectedPlaceName ?? null,
            ghostMode: next.ghostMode,
            updatedAt: next.lastUpdated,
          },
          false
        );
      }
      return next;
    });
  }, []);

  const refreshBatteryNow = useCallback(() => {
    if (batteryManagerRef.current) {
      syncRealBatteryFromManager(batteryManagerRef.current);
      return;
    }
    if ('getBattery' in navigator && typeof (navigator as any).getBattery === 'function') {
      (navigator as any)
        .getBattery()
        .then((battery: any) => {
          batteryManagerRef.current = battery;
          syncRealBatteryFromManager(battery);
        })
        .catch(() => {
          // Unsupported browser
        });
    }
  }, [syncRealBatteryFromManager]);

  useEffect(() => {
    let active = true;
    let attachedBattery: any = null;
    const handleBatteryChange = () => {
      if (!active || !attachedBattery) return;
      syncRealBatteryFromManager(attachedBattery);
    };

    if ('getBattery' in navigator && typeof (navigator as any).getBattery === 'function') {
      (navigator as any)
        .getBattery()
        .then((battery: any) => {
          if (!active) return;
          attachedBattery = battery;
          batteryManagerRef.current = battery;
          syncRealBatteryFromManager(battery);
          battery.addEventListener('levelchange', handleBatteryChange);
          battery.addEventListener('chargingchange', handleBatteryChange);
        })
        .catch(() => {
          // Unsupported browser (e.g. iOS Safari) stays null -> N/A
        });
    }

    // Fallback foreground poll every 15s in case OS delays levelchange event
    const batteryPollTimer = setInterval(() => {
      if (batteryManagerRef.current) {
        syncRealBatteryFromManager(batteryManagerRef.current);
      }
    }, 15000);

    return () => {
      active = false;
      clearInterval(batteryPollTimer);
      if (attachedBattery) {
        attachedBattery.removeEventListener('levelchange', handleBatteryChange);
        attachedBattery.removeEventListener('chargingchange', handleBatteryChange);
      }
    };
  }, [syncRealBatteryFromManager]);

  // Connect WebSocket immediately so user is discoverable by their code/@username
  useEffect(() => {
    let isUnmounted = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    function connect() {
      if (isUnmounted) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (isUnmounted) return;
        setWsConnected(true);
        ws.send(
          JSON.stringify({
            type: 'user:register',
            payload: {
              member: selfMemberRef.current,
              knownFriendIds: savedFriendIdsRef.current,
            },
          })
        );
        ws.send(
          JSON.stringify({
            type: 'client:visibility',
            payload: {
              visible: document.visibilityState === 'visible',
            },
          })
        );

        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          void ensureWebPushSubscription(selfMemberRef.current.id).then((res) => {
            webPushSubscribedRef.current = res.subscribed;
          });
        }

        // Flush any queued friend request submitted right before WS finished connecting
        if (pendingAddOnConnectRef.current) {
          const queued = pendingAddOnConnectRef.current;
          pendingAddOnConnectRef.current = null;
          ws.send(
            JSON.stringify({
              type: 'friend:request',
              payload: queued,
            })
          );
        }
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'pong') {
            return;
          }
          if (msg.type === 'sync:state') {
            const state: UserSyncPayload = msg.payload;
            if (state.self) {
              setSelfMember((curr) => ({
                ...curr,
                username: state.self.username ?? curr.username,
              }));
            }
            const nextFriends: Record<string, CircleMember> = {};
            const mergedFriendIdSet = new Set<string>(savedFriendIdsRef.current);
            (state.friendIds || []).forEach((fid) => {
              if (fid && fid !== selfMemberRef.current.id) {
                mergedFriendIdSet.add(fid);
              }
            });
            (state.friends || []).forEach((f) => {
              if (f.id !== selfMemberRef.current.id) {
                nextFriends[f.id] = f;
                mergedFriendIdSet.add(f.id);
              }
            });
            const mergedFriendIds = Array.from(mergedFriendIdSet);
            savedFriendIdsRef.current = mergedFriendIds;
            setFriendsMap(nextFriends);
            saveDeviceSession({ friendIds: mergedFriendIds });

            setIncomingRequests(state.incomingRequests || []);
            setOutgoingRequests(state.outgoingRequests || []);
            setDirectMessages(state.directMessages || []);
            setWaypoint(state.waypoint || null);
          } else if (msg.type === 'friend:updated') {
            const updated: CircleMember = msg.payload;
            if (updated.id === selfMemberRef.current.id) return;
            setFriendsMap((prev) => ({
              ...prev,
              [updated.id]: updated,
            }));
          } else if (msg.type === 'friend:request:received') {
            const req: FriendRequest = msg.payload;
            setRecentRequestBanner(req);
            if (backgroundModeEnabledRef.current && !webPushSubscribedRef.current) {
              const senderLabel =
                req.fromName?.trim() || (req.fromUsername ? `@${req.fromUsername}` : 'Teman');
              void showHiddenTabNotification({
                title: `From ${senderLabel}`,
                body: 'Ingin berteman dan berbagi lokasi denganmu.',
                tag: `zonely-req-${req.fromId}`,
              });
            }
          } else if (msg.type === 'friend:connected') {
            const text = String(msg.payload?.message || 'Teman baru terhubung di petamu!');
            const friendObj = msg.payload?.friend as CircleMember | undefined;
            const friendLabel =
              friendObj?.name?.trim() ||
              (friendObj?.username ? `@${friendObj.username}` : 'Zonely');
            setConnectedToast(text);
            if (backgroundModeEnabledRef.current && !webPushSubscribedRef.current) {
              void showHiddenTabNotification({
                title: `From ${friendLabel}`,
                body: text,
                tag: 'zonely-friend-connected',
              });
            }
            setTimeout(() => {
              setConnectedToast((curr) => (curr === text ? null : curr));
            }, 5000);
          } else if (msg.type === 'friend:feedback') {
            const fb = msg.payload as { ok: boolean; message: string };
            setFriendFeedback(fb);
            if (fb.ok) {
              setAddFriendInput('');
            }
          } else if (msg.type === 'profile:error') {
            setProfileError(String(msg.payload?.message || 'Username tidak tersedia.'));
          } else if (msg.type === 'username:result') {
            const res = msg.payload as { ok: boolean; username: string; message: string };
            setSelfMember((curr) => ({
              ...curr,
              username: typeof res.username === 'string' ? res.username : curr.username,
              lastUpdated: Date.now(),
            }));
            setUsernameFeedback({
              ok: Boolean(res.ok),
              message: String(res.message || ''),
            });
            setProfileError(res.ok ? null : String(res.message || 'Username sudah dipakai.'));
          } else if (msg.type === 'waypoint:updated') {
            setWaypoint(msg.payload);
          } else if (msg.type === 'dm:received') {
            const newDm: DirectMessage = msg.payload;
            setDirectMessages((prev) => {
              if (prev.some((d) => d.id === newDm.id)) return prev;
              return [...prev, newDm];
            });

            if (newDm.fromId !== selfMemberRef.current.id) {
              const isDesktop = window.innerWidth >= 1024;
              const isViewingThisDm =
                (isDesktop || mobileSheetOpenRef.current) &&
                activeTabRef.current === 'chat' &&
                activeDmPartnerIdRef.current === newDm.fromId;

              if (!isViewingThisDm) {
                setUnreadDmByPartner((prev) => ({
                  ...prev,
                  [newDm.fromId]: (prev[newDm.fromId] || 0) + 1,
                }));
                setRecentDmBanner(newDm);
                setTimeout(() => {
                  setRecentDmBanner((curr) => (curr?.id === newDm.id ? null : curr));
                }, 6500);
              }
              if (backgroundModeEnabledRef.current && !webPushSubscribedRef.current) {
                void showHiddenTabNotification({
                  title: `From ${newDm.fromName}`,
                  body: newDm.text,
                  tag: `zonely-dm-${newDm.fromId}`,
                });
              }
            }
          } else if (msg.type === 'reaction:received') {
            const rx: CircleReaction = msg.payload;
            const targetKey = rx.toId === 'all' ? rx.fromId : rx.toId;
            setActiveReactions((prev) => ({
              ...prev,
              [targetKey]: rx,
              [rx.fromId]: rx,
            }));
            setRecentReactionBanner(rx);

            setTimeout(() => {
              setActiveReactions((prev) => {
                const copy = { ...prev };
                if (copy[targetKey]?.id === rx.id) delete copy[targetKey];
                if (copy[rx.fromId]?.id === rx.id) delete copy[rx.fromId];
                return copy;
              });
            }, 4500);
          }
        } catch (err) {
          console.error('Failed to parse WS message:', err);
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!isUnmounted) {
          if (reconnectTimer) clearTimeout(reconnectTimer);
          reconnectTimer = setTimeout(connect, 2000);
        }
      };
    }

    reconnectWsNowRef.current = () => {
      if (isUnmounted) return;
      const cur = wsRef.current;
      if (!cur || (cur.readyState !== WebSocket.OPEN && cur.readyState !== WebSocket.CONNECTING)) {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        connect();
      }
    };

    connect();

    return () => {
      isUnmounted = true;
      reconnectWsNowRef.current = null;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (wsRef.current) {
        wsRef.current.close();
      }
    };
  }, []);

  // Build snapshot helper for background Worker, sendBeacon, and Service Worker Sync
  const buildBackgroundSnapshot = useCallback(
    (enabledOverride?: boolean): BackgroundPresenceSnapshot => {
      const m = selfMemberRef.current;
      return {
        deviceId: m.id,
        enabled: enabledOverride ?? backgroundModeEnabledRef.current,
        lat: m.lat,
        lng: m.lng,
        accuracy: m.accuracy,
        speedKmh: m.speedKmh,
        heading: m.heading,
        batteryLevel: m.batteryLevel,
        isCharging: m.isCharging,
        statusText: m.statusText,
        detectedPlaceName: m.detectedPlaceName ?? null,
        ghostMode: m.ghostMode,
        updatedAt: Date.now(),
      };
    },
    []
  );

  // Broadcast local profile/location updates over WebSocket + fallback HTTP keepalive when WS is reconnecting
  const broadcastSelfUpdate = useCallback((updated: CircleMember) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'location:update',
          payload: updated,
        })
      );
    } else if (backgroundModeEnabledRef.current) {
      sendPresenceHeartbeat(
        {
          deviceId: updated.id,
          enabled: true,
          lat: updated.lat,
          lng: updated.lng,
          accuracy: updated.accuracy,
          speedKmh: updated.speedKmh,
          heading: updated.heading,
          batteryLevel: updated.batteryLevel,
          isCharging: updated.isCharging,
          statusText: updated.statusText,
          detectedPlaceName: updated.detectedPlaceName ?? null,
          ghostMode: updated.ghostMode,
          updatedAt: updated.lastUpdated,
        },
        false
      );
    }
  }, []);

  // Unified live GPS fix handler used by watchPosition, 8s Web Worker polling, and wake refresh
  const applyLiveGpsPosition = useCallback(
    (pos: GeolocationPosition) => {
      const { latitude, longitude, accuracy, speed, heading } = pos.coords;
      const now = Date.now();
      const prev = prevCoordsRef.current;
      const distM = calculateDistanceMeters(prev.lat, prev.lng, latitude, longitude);
      const dtHours = Math.max(0.0005, (now - prev.time) / 3600000);

      let computedSpeedKmh = 0;
      if (speed !== null && speed !== undefined && !Number.isNaN(speed)) {
        computedSpeedKmh = Math.max(0, speed * 3.6);
      } else if (distM > 3) {
        computedSpeedKmh = Math.min(140, distM / 1000 / dtHours);
      }

      lastGpsFixAtRef.current = now;
      prevCoordsRef.current = { lat: latitude, lng: longitude, time: now };
      saveDeviceSession({ coords: { lat: latitude, lng: longitude } });

      setGpsStatusMsg(`Live GPS Aktif (±${Math.round(accuracy || 10)} m)`);

      setSelfMember((curr) => {
        const isMoving = computedSpeedKmh >= 6;
        const savedHome = homeCoordsRef.current;
        const isAtSavedHome =
          !isMoving &&
          savedHome !== null &&
          calculateDistanceMeters(latitude, longitude, savedHome.lat, savedHome.lng) <= 120;

        const nextStatusText = isMoving
          ? 'Sedang di perjalanan'
          : isAtSavedHome
            ? 'Lagi di rumah'
            : curr.statusText === 'Sedang di perjalanan'
              ? 'Mendeteksi lokasi...'
              : curr.statusText;

        const nextPlaceName = isMoving
          ? null
          : isAtSavedHome
            ? 'Rumah'
            : curr.statusText === 'Sedang di perjalanan'
              ? null
              : curr.detectedPlaceName ?? null;

        const next: CircleMember = {
          ...curr,
          lat: latitude,
          lng: longitude,
          accuracy: Math.round(accuracy || 10),
          speedKmh: computedSpeedKmh,
          heading: heading && !Number.isNaN(heading) ? heading : curr.heading,
          statusText: nextStatusText,
          detectedPlaceName: nextPlaceName,
          lastUpdated: now,
        };
        selfMemberRef.current = next;
        broadcastSelfUpdate(next);

        if (liveAudioSessionRef.current?.isActive()) {
          const speedLabel = isMoving ? ` · ${Math.round(computedSpeedKmh)} km/j` : '';
          liveAudioSessionRef.current.updateMediaSubtitle(
            `${nextStatusText}${speedLabel}`
          );
        }

        return next;
      });
    },
    [broadcastSelfUpdate]
  );

  // Silent Audio + MediaSession Keep-Alive lifecycle: prevents mobile browsers from freezing JS/GPS when screen locks
  const startLiveAudioKeepAlive = useCallback(async (): Promise<boolean> => {
    if (!liveAudioSessionRef.current) {
      liveAudioSessionRef.current = createLiveBackgroundAudioSession(() => {
        setLiveAudioSessionActive(false);
      });
    }
    const ok = await liveAudioSessionRef.current.start();
    setLiveAudioSessionActive(ok);
    return ok;
  }, []);

  useEffect(() => {
    if (!backgroundModeEnabled) {
      liveAudioSessionRef.current?.stop();
      setLiveAudioSessionActive(false);
      return;
    }

    let cancelled = false;
    const tryUnlock = () => {
      if (cancelled || !backgroundModeEnabledRef.current) return;
      if (liveAudioSessionRef.current?.isActive()) {
        setLiveAudioSessionActive(true);
        return;
      }
      void startLiveAudioKeepAlive().then((ok) => {
        if (ok && !cancelled) {
          window.removeEventListener('pointerdown', tryUnlock);
          window.removeEventListener('touchstart', tryUnlock);
          window.removeEventListener('keydown', tryUnlock);
        }
      });
    };

    tryUnlock();
    window.addEventListener('pointerdown', tryUnlock, { passive: true });
    window.addEventListener('touchstart', tryUnlock, { passive: true });
    window.addEventListener('keydown', tryUnlock, { passive: true });

    return () => {
      cancelled = true;
      window.removeEventListener('pointerdown', tryUnlock);
      window.removeEventListener('touchstart', tryUnlock);
      window.removeEventListener('keydown', tryUnlock);
    };
  }, [backgroundModeEnabled, startLiveAudioKeepAlive]);

  // Sync latest device snapshot to Service Worker Cache whenever profile/location/bg-mode updates
  useEffect(() => {
    void syncBackgroundStateToSW(buildBackgroundSnapshot(backgroundModeEnabled));
  }, [
    backgroundModeEnabled,
    selfMember.id,
    selfMember.lat,
    selfMember.lng,
    selfMember.speedKmh,
    selfMember.batteryLevel,
    selfMember.isCharging,
    selfMember.statusText,
    selfMember.ghostMode,
    buildBackgroundSnapshot,
  ]);

  // Continuous Live Location Engine: 8s Web Worker GPS polling + watchPosition recovery + sendBeacon + Service Worker Sync
  useEffect(() => {
    if (!backgroundModeEnabled) {
      return;
    }

    void registerBackgroundSyncs();
    sendPresenceHeartbeat(buildBackgroundSnapshot(true), false);

    // Web Worker timer runs every 8 seconds with minimal throttling even in background/screen-off sessions
    const stopLoop = startBackgroundHeartbeatLoop(8000, () => {
      refreshBatteryNow();
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(
            JSON.stringify({
              type: 'ping',
              payload: { ts: Date.now(), visible: document.visibilityState === 'visible' },
            })
          );
        } catch {
          // ignore
        }
      } else {
        reconnectWsNowRef.current?.();
      }

      const now = Date.now();
      const canReadLiveGps =
        gpsEnabledRef.current &&
        selfMemberRef.current.ghostMode === 'live' &&
        'geolocation' in navigator;

      if (canReadLiveGps) {
        const msSinceLastFix = now - lastGpsFixAtRef.current;

        // Actively poll fresh GPS position every 8s if watchPosition hasn't pushed a new fix
        if (msSinceLastFix >= 7500) {
          navigator.geolocation.getCurrentPosition(
            applyLiveGpsPosition,
            () => {
              // ignore transient GPS lock timeout while indoors/tunnel
            },
            { enableHighAccuracy: true, maximumAge: 3000, timeout: 10000 }
          );
        }

        // Watchdog: restart stalled watchPosition automatically after 35s without a fix
        if (lastGpsFixAtRef.current > 0 && msSinceLastFix >= 35000) {
          lastGpsFixAtRef.current = now - 20000;
          setGpsWatchRestartSeq((seq) => seq + 1);
        }
      }

      const snap = buildBackgroundSnapshot(true);
      sendPresenceHeartbeat(snap, false);
      void syncBackgroundStateToSW(snap);
    });

    const notifyServerVisibility = (visible: boolean) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'client:visibility', payload: { visible } }));
        } catch {
          // ignore
        }
      }
    };

    const flushBeforeSuspend = () => {
      notifyServerVisibility(false);
      const snap = buildBackgroundSnapshot(true);
      sendPresenceHeartbeat(snap, true);
      void syncBackgroundStateToSW(snap);
      void registerBackgroundSyncs();
    };

    const resumeFromBackground = () => {
      notifyServerVisibility(true);
      refreshBatteryNow();
      reconnectWsNowRef.current?.();
      const snap = buildBackgroundSnapshot(true);
      sendPresenceHeartbeat(snap, false);
      void syncBackgroundStateToSW(snap);
      setGpsWatchRestartSeq((seq) => seq + 1);

      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        void ensureWebPushSubscription(selfMemberRef.current.id).then((res) => {
          webPushSubscribedRef.current = res.subscribed;
        });
      }

      if (
        gpsEnabledRef.current &&
        selfMemberRef.current.ghostMode === 'live' &&
        'geolocation' in navigator
      ) {
        navigator.geolocation.getCurrentPosition(
          applyLiveGpsPosition,
          () => {
            // ignore one-shot wake error; watchPosition remains active
          },
          { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 }
        );
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushBeforeSuspend();
      } else if (document.visibilityState === 'visible') {
        resumeFromBackground();
      }
    };

    const handleWindowBlur = () => {
      if (document.visibilityState === 'hidden') {
        notifyServerVisibility(false);
      }
    };

    const handleWindowFocus = () => {
      notifyServerVisibility(true);
    };

    window.addEventListener('pagehide', flushBeforeSuspend);
    window.addEventListener('pageshow', resumeFromBackground);
    window.addEventListener('online', resumeFromBackground);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      stopLoop();
      window.removeEventListener('pagehide', flushBeforeSuspend);
      window.removeEventListener('pageshow', resumeFromBackground);
      window.removeEventListener('online', resumeFromBackground);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [backgroundModeEnabled, buildBackgroundSnapshot, applyLiveGpsPosition, refreshBatteryNow]);

  // Screen Wake Lock lifecycle (optional mode to keep GPS active without screen sleep on trips)
  useEffect(() => {
    let cancelled = false;

    const releaseLock = async () => {
      const sentinel = wakeLockSentinelRef.current;
      wakeLockSentinelRef.current = null;
      if (sentinel) {
        try {
          await sentinel.release();
        } catch {
          // ignore
        }
      }
      if (!cancelled) setWakeLockActive(false);
    };

    const acquireLock = async () => {
      if (!wakeLockEnabled || cancelled) return;
      if (wakeLockSentinelRef.current && !wakeLockSentinelRef.current.released) {
        setWakeLockActive(true);
        return;
      }
      const sentinel = await acquireScreenWakeLock();
      if (cancelled) {
        if (sentinel) {
          try {
            await sentinel.release();
          } catch {
            // ignore
          }
        }
        return;
      }
      if (sentinel) {
        wakeLockSentinelRef.current = sentinel;
        setWakeLockActive(true);
        sentinel.addEventListener?.('release', () => {
          if (!cancelled) setWakeLockActive(false);
        });
      } else {
        setWakeLockActive(false);
      }
    };

    if (wakeLockEnabled) {
      void acquireLock();
    } else {
      void releaseLock();
    }

    const handleVis = () => {
      if (document.visibilityState === 'visible' && wakeLockEnabled) {
        void acquireLock();
      }
    };
    document.addEventListener('visibilitychange', handleVis);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVis);
      void releaseLock();
    };
  }, [wakeLockEnabled]);

  const handleRequestBackgroundNotifications = useCallback(async () => {
    const nextPerm = await requestBackgroundNotificationPermission();
    setNotificationPermission(nextPerm);
    setNotifPromptDismissed(true);
    if (nextPerm === 'granted') {
      const pushRes = await ensureWebPushSubscription(selfMemberRef.current.id);
      webPushSubscribedRef.current = pushRes.subscribed;
      setConnectedToast('Notifikasi aktif! Pesan & ajakan teman akan muncul walau Zonely tidak dibuka.');
      setTimeout(() => setConnectedToast(null), 4000);
    }
  }, []);

  // Automatically register/refresh Web Push subscription whenever permission is granted
  useEffect(() => {
    if (notificationPermission !== 'granted') {
      webPushSubscribedRef.current = false;
      return;
    }
    let cancelled = false;
    void ensureWebPushSubscription(selfMember.id).then((res) => {
      if (!cancelled) {
        webPushSubscribedRef.current = res.subscribed;
      }
    });
    return () => {
      cancelled = true;
    };
  }, [notificationPermission, selfMember.id]);

  // Open target chat automatically when tapping a closed-app or background push notification
  useEffect(() => {
    const openChatForSender = (fromId: string) => {
      if (!fromId) return;
      setActiveTab('chat');
      setActiveDmPartnerId(fromId);
      setMobileSheetOpen(true);
      setUnreadDmByPartner((prev) => {
        if (!prev[fromId]) return prev;
        const copy = { ...prev };
        delete copy[fromId];
        return copy;
      });
    };

    try {
      const params = new URLSearchParams(window.location.search);
      const chatFromId = (params.get('chat') || '').trim();
      const tabParam = (params.get('tab') || '').trim();
      if (chatFromId) {
        openChatForSender(chatFromId);
        params.delete('chat');
        const nextSearch = params.toString();
        window.history.replaceState(
          {},
          '',
          `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`
        );
      } else if (tabParam === 'friends') {
        setActiveTab('friends');
        setMobileSheetOpen(true);
        params.delete('tab');
        const nextSearch = params.toString();
        window.history.replaceState(
          {},
          '',
          `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`
        );
      }
    } catch {
      // ignore URL parsing issues
    }

    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const handleSwMessage = (event: MessageEvent) => {
      const data = event.data;
      if (data?.type === 'ZONELY_OPEN_CHAT' && typeof data.fromId === 'string') {
        openChatForSender(data.fromId);
      }
    };
    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    };
  }, []);

  // Automatically request notification permission on app open (where browser allows without gesture)
  useEffect(() => {
    if (showOnboardingModal) return;
    if (notificationPermission !== 'default') return;
    let cancelled = false;
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        const res = Notification.requestPermission();
        if (res && typeof res.then === 'function') {
          res
            .then((perm) => {
              if (!cancelled) {
                setNotificationPermission(perm);
                if (perm !== 'default') {
                  setNotifPromptDismissed(true);
                }
                if (perm === 'granted') {
                  void ensureWebPushSubscription(selfMemberRef.current.id).then((pushRes) => {
                    if (!cancelled) {
                      webPushSubscribedRef.current = pushRes.subscribed;
                    }
                  });
                }
              }
            })
            .catch(() => {
              // iOS Safari / strict browsers require direct tap — handled by open-app prompt card
            });
        }
      }
    } catch {
      // Handled by open-app prompt card
    }
    return () => {
      cancelled = true;
    };
  }, [showOnboardingModal, notificationPermission]);

  // Real browser Geolocation continuous watchPosition (auto-restarted by watchdog if OS stalls)
  useEffect(() => {
    if (!gpsEnabled || selfMember.ghostMode !== 'live') {
      if (!gpsEnabled) {
        setGpsStatusMsg('Pelacakan GPS dijeda olehmu');
      } else if (selfMember.ghostMode === 'frozen') {
        setGpsStatusMsg('Mode Beku: Koordinat terakhir dikunci');
      } else {
        setGpsStatusMsg('Mode Sembunyi: Lokasi tidak terlihat');
      }
      return;
    }

    if (!('geolocation' in navigator)) {
      setGpsStatusMsg('GPS perangkat tidak tersedia — gunakan Ketuk Peta');
      return;
    }

    setGpsStatusMsg('Melacak sinyal Live GPS real-time...');

    const watchId = navigator.geolocation.watchPosition(
      applyLiveGpsPosition,
      () => {
        setGpsStatusMsg('Posisi peta interaktif (Ketuk Peta untuk pindah)');
      },
      {
        enableHighAccuracy: true,
        maximumAge: 3000,
        timeout: 15000,
      }
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [gpsEnabled, selfMember.ghostMode, gpsWatchRestartSeq, applyLiveGpsPosition]);

  // Automatic nearby place status callback from LiveMapCanvas (Places API New)
  const handleAutoPlaceDetected = useCallback(
    (result: { statusText: string; placeName: string | null; lat: number; lng: number }) => {
      setSelfMember((curr) => {
        if (curr.speedKmh >= 6 || curr.ghostMode !== 'live') {
          return curr;
        }
        if (
          curr.statusText === result.statusText &&
          (curr.detectedPlaceName ?? null) === result.placeName
        ) {
          return curr;
        }
        const next: CircleMember = {
          ...curr,
          statusText: result.statusText,
          detectedPlaceName: result.placeName,
          lastUpdated: Date.now(),
        };
        broadcastSelfUpdate(next);
        return next;
      });
    },
    [broadcastSelfUpdate]
  );

  // Manual move on map click (shows 'Sedang di perjalanan', then settles & auto-detects place/home)
  const handleManualMove = useCallback(
    (lat: number, lng: number) => {
      const now = Date.now();
      const prev = prevCoordsRef.current;
      const distM = calculateDistanceMeters(prev.lat, prev.lng, lat, lng);
      const dtSec = Math.max(1, (now - prev.time) / 1000);
      const simulatedSpeedKmh = Math.max(12, Math.min(95, Math.round((distM / dtSec) * 3.6)));

      prevCoordsRef.current = { lat, lng, time: now };
      saveDeviceSession({ coords: { lat, lng } });

      if (manualMoveTimerRef.current) {
        clearTimeout(manualMoveTimerRef.current);
      }

      setSelfMember((curr) => {
        const next: CircleMember = {
          ...curr,
          lat,
          lng,
          speedKmh: simulatedSpeedKmh,
          statusText: 'Sedang di perjalanan',
          detectedPlaceName: null,
          lastUpdated: now,
        };
        broadcastSelfUpdate(next);
        return next;
      });

      manualMoveTimerRef.current = setTimeout(() => {
        setSelfMember((curr) => {
          const savedHome = homeCoordsRef.current;
          const isAtHome =
            savedHome !== null &&
            calculateDistanceMeters(curr.lat, curr.lng, savedHome.lat, savedHome.lng) <= 120;

          const next: CircleMember = {
            ...curr,
            speedKmh: 0,
            statusText: isAtHome ? 'Lagi di rumah' : 'Mendeteksi lokasi...',
            detectedPlaceName: isAtHome ? 'Rumah' : null,
            lastUpdated: Date.now(),
          };
          broadcastSelfUpdate(next);
          return next;
        });
      }, 2500);
    },
    [broadcastSelfUpdate]
  );

  const handleUpdateProfile = useCallback(
    (
      changes: Partial<
        Pick<
          CircleMember,
          | 'name'
          | 'username'
          | 'avatarId'
          | 'avatarPhotoUrl'
          | 'color'
          | 'statusText'
          | 'detectedPlaceName'
          | 'ghostMode'
        >
      >
    ) => {
      if (changes.username !== undefined) {
        setProfileError(null);
      }
      setSelfMember((curr) => {
        const next: CircleMember = {
          ...curr,
          ...changes,
          lastUpdated: Date.now(),
        };
        broadcastSelfUpdate(next);
        return next;
      });
    },
    [broadcastSelfUpdate]
  );

  const handleClaimUsername = useCallback((candidate: string) => {
    const clean = normalizeUsername(candidate);
    setProfileError(null);
    setUsernameFeedback(null);

    if (clean && clean.length < 3) {
      const msg = 'Username minimal 3 karakter (huruf kecil, angka, _ atau .).';
      setProfileError(msg);
      setUsernameFeedback({ ok: false, message: msg });
      return;
    }

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'username:claim',
          payload: { username: clean },
        })
      );
    } else {
      const msg = 'Koneksi real-time belum tersambung. Coba sesaat lagi.';
      setProfileError(msg);
      setUsernameFeedback({ ok: false, message: msg });
    }
  }, []);

  const handleResetProfile = useCallback(() => {
    saveDeviceSession({
      name: '',
      username: '',
      avatarId: AVATAR_PRESETS[0].id,
      color: AVATAR_PRESETS[0].color,
      ghostMode: 'live',
      homeCoords: null,
    });
    saveAvatarPhoto(null);
    setHomeCoords(null);
    setPhotoError(null);
    setProfileError(null);
    handleUpdateProfile({
      name: '',
      username: '',
      avatarId: AVATAR_PRESETS[0].id,
      avatarPhotoUrl: null,
      color: AVATAR_PRESETS[0].color,
      ghostMode: 'live',
      detectedPlaceName: null,
      statusText: 'Mendeteksi lokasi...',
    });
    setConnectedToast('Tampilan profil direset (sesi perangkatmu tetap terjaga).');
    setTimeout(() => setConnectedToast(null), 3500);
  }, [handleUpdateProfile]);

  const handleGetSessionRecoveryKey = useCallback((): string => {
    const current = selfMemberRef.current;
    return encodeSessionRecoveryKey({
      deviceId: current.id,
      name: current.name,
      username: current.username,
      avatarId: current.avatarId,
      color: current.color,
      ghostMode: current.ghostMode,
      homeCoords: homeCoordsRef.current,
      coords: { lat: current.lat, lng: current.lng },
      friendIds: savedFriendIdsRef.current,
      onboarded: true,
      updatedAt: Date.now(),
    });
  }, []);

  const handleRestoreDeviceSession = useCallback(
    (rawKey: string): { ok: boolean; message: string } => {
      const decoded = decodeSessionRecoveryKey(rawKey);
      if (!decoded || !decoded.deviceId) {
        return {
          ok: false,
          message: 'Kunci pemulihan tidak valid. Pastikan diawali ZN- dan disalin utuh.',
        };
      }

      const nextFriends = decoded.friendIds || [];
      savedFriendIdsRef.current = nextFriends;

      const restoredMember: CircleMember = {
        ...selfMemberRef.current,
        id: decoded.deviceId,
        name: decoded.name ?? '',
        username: decoded.username ?? '',
        avatarId: decoded.avatarId || AVATAR_PRESETS[0].id,
        color: decoded.color || AVATAR_PRESETS[0].color,
        lastUpdated: Date.now(),
      };

      selfMemberRef.current = restoredMember;
      setSelfMember(restoredMember);
      setHasOnboarded(true);
      setShowOnboardingModal(false);

      saveDeviceSession({
        deviceId: restoredMember.id,
        name: restoredMember.name,
        username: restoredMember.username,
        avatarId: restoredMember.avatarId,
        color: restoredMember.color,
        friendIds: nextFriends,
        onboarded: true,
      });

      fetch('/api/session/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: restoredMember.id }),
      }).catch(() => {
        // ignore network errors
      });

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'user:register',
            payload: {
              member: restoredMember,
              knownFriendIds: nextFriends,
            },
          })
        );
      }

      const restoredLabel = restoredMember.username ? `@${restoredMember.username}` : 'perangkatmu';
      setConnectedToast(`Sesi ${restoredLabel} berhasil dipulihkan & dikunci!`);
      setTimeout(() => setConnectedToast(null), 4500);
      return {
        ok: true,
        message: `Sesi ${restoredLabel} berhasil dipulihkan.`,
      };
    },
    []
  );

  const handlePhotoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setPhotoError('Pilih file gambar (JPG, PNG, WebP).');
      return;
    }

    try {
      setPhotoError(null);
      const dataUrl = await compressImageToDataUrl(file);
      handleUpdateProfile({ avatarPhotoUrl: dataUrl });
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : 'Gagal memproses foto profil.');
    }
  };

  const handleSetCurrentLocationAsHome = () => {
    const nextHome = { lat: selfMember.lat, lng: selfMember.lng };
    saveDeviceSession({ homeCoords: nextHome });
    setHomeCoords(nextHome);
    if (selfMember.speedKmh < 6) {
      handleUpdateProfile({
        statusText: 'Lagi di rumah',
        detectedPlaceName: 'Rumah',
      });
    }
  };

  const handleClearHomeLocation = () => {
    saveDeviceSession({ homeCoords: null });
    setHomeCoords(null);
  };

  // Friend Graph Actions: Request / Accept / Decline / Cancel / Remove
  const sendFriendRequest = useCallback((rawQuery: string, autoAcceptFromInviteLink = false) => {
    const cleaned = rawQuery.trim();
    if (!cleaned) {
      setFriendFeedback({
        ok: false,
        message: 'Masukkan @username teman terlebih dahulu.',
      });
      return;
    }
    setFriendFeedback(null);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'friend:request',
          payload: { query: cleaned, autoAcceptFromInviteLink },
        })
      );
    } else {
      pendingAddOnConnectRef.current = { query: cleaned, autoAcceptFromInviteLink };
    }
  }, []);

  const handleAddFriendSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    sendFriendRequest(addFriendInput, false);
  };

  const handleRespondFriendRequest = (fromId: string, accept: boolean) => {
    setRecentRequestBanner((curr) => (curr?.fromId === fromId ? null : curr));
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'friend:respond',
          payload: { fromId, accept },
        })
      );
    }
  };

  const handleCancelOutgoingRequest = (toId: string) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'friend:cancel',
          payload: { toId },
        })
      );
    }
  };

  const handleRemoveFriend = (friendId: string) => {
    const filtered = savedFriendIdsRef.current.filter((id) => id !== friendId);
    savedFriendIdsRef.current = filtered;
    saveDeviceSession({ friendIds: filtered });

    if (activeDmPartnerId === friendId) {
      setActiveDmPartnerId(null);
    }
    if (selectedMemberId === friendId) {
      setSelectedMemberId(null);
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'friend:remove',
          payload: { friendId },
        })
      );
    }
  };

  const handleSendReaction = useCallback((toId: string | 'all', emoji: string, label: string) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'reaction:send',
          payload: {
            toId,
            emoji,
            label,
            fromName: getDisplayName(selfMemberRef.current.name),
          },
        })
      );
    }
  }, []);

  const handleSetWaypoint = useCallback(
    (wp: { title: string; note: string; lat: number; lng: number } | null) => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
      if (!wp) {
        wsRef.current.send(
          JSON.stringify({
            type: 'waypoint:set',
            payload: { clear: true },
          })
        );
      } else {
        wsRef.current.send(
          JSON.stringify({
            type: 'waypoint:set',
            payload: {
              ...wp,
              createdByName: getDisplayName(selfMemberRef.current.name),
            },
          })
        );
      }
    },
    []
  );

  const handleOpenPrivateChat = useCallback((partnerId: string) => {
    if (!partnerId || partnerId === selfMemberRef.current.id) return;
    setActiveTab('chat');
    setActiveDmPartnerId(partnerId);
    setMobileSheetOpen(true);
    setSelectedMemberId(null);
    setRecentDmBanner((curr) => (curr?.fromId === partnerId ? null : curr));
    setUnreadDmByPartner((prev) => {
      if (!prev[partnerId]) return prev;
      const copy = { ...prev };
      delete copy[partnerId];
      return copy;
    });
  }, []);

  const handleSendDirectMessage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!dmInput.trim() || !activeDmPartnerId) return;
    const partner = friendsMap[activeDmPartnerId];
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'dm:send',
          payload: {
            toId: activeDmPartnerId,
            text: dmInput.trim(),
            fromName: getDisplayName(selfMember.name),
            toName: partner ? getDisplayName(partner.name) : 'Teman',
          },
        })
      );
      setDmInput('');
    }
  };

  const handleOpenMobileTab = (tab: 'friends' | 'meetup' | 'chat' | 'profile') => {
    if (mobileSheetOpen && activeTab === tab) {
      setMobileSheetOpen(false);
    } else {
      setActiveTab(tab);
      setMobileSheetOpen(true);
    }
  };

  const handleOpenProfileMenu = (section: ProfileSubSection = 'identity') => {
    setProfileSection(section);
    setActiveTab('profile');
    setMobileSheetOpen(true);
  };

  const handleCopyInviteLink = async () => {
    const inviteHandle = selfMember.username.trim();
    if (!inviteHandle) {
      setConnectedToast('Atur @username dulu di tab Profil untuk membagikan tautan undangan.');
      setTimeout(() => setConnectedToast(null), 4000);
      handleOpenProfileMenu('identity');
      return;
    }
    const shareUrl = `${window.location.origin}${window.location.pathname}?add=${encodeURIComponent(
      inviteHandle
    )}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      // Fallback
    }
  };

  const handleCopyUsername = async () => {
    if (!selfMember.username) return;
    try {
      await navigator.clipboard.writeText(`@${selfMember.username}`);
      setCopiedUsername(true);
      setTimeout(() => setCopiedUsername(false), 2000);
    } catch {
      // Fallback
    }
  };

  const finishOnboarding = (addFriendQuery?: string, fromInviteLink = false) => {
    const cleanDraft = normalizeUsername(onboardingUsernameDraft);
    if (cleanDraft && cleanDraft !== selfMember.username) {
      if (cleanDraft.length < 3 || onboardingUsernameStatus.state === 'unavailable') {
        setProfileError(
          onboardingUsernameStatus.message ||
            `Username @${cleanDraft} tidak bisa digunakan. Pilih username lain.`
        );
        return;
      }
      handleClaimUsername(cleanDraft);
    }

    saveDeviceSession({ onboarded: true });
    setHasOnboarded(true);
    setShowOnboardingModal(false);
    setUrlInviteQuery(null);
    setInvitePreview(null);

    // Trigger notification permission directly from user's tap gesture
    if (notificationPermission === 'default') {
      void handleRequestBackgroundNotifications();
    }

    // Clean `?add=...` from address bar once processed
    const cleanUrl = `${window.location.origin}${window.location.pathname}`;
    window.history.replaceState({}, '', cleanUrl);

    if (addFriendQuery && addFriendQuery.trim().length > 0) {
      sendFriendRequest(addFriendQuery.trim(), fromInviteLink);
    }
  };

  // Connected friends sorted by most recently updated
  const connectedFriends = Object.values(friendsMap).sort((a, b) => b.lastUpdated - a.lastUpdated);
  // Map markers = ONLY self + mutually connected friends
  const mapMembers = [selfMember, ...connectedFriends];

  const selfPreset = AVATAR_PRESETS.find((a) => a.id === selfMember.avatarId) || AVATAR_PRESETS[0];
  const isNearSavedHome =
    homeCoords !== null &&
    calculateDistanceMeters(selfMember.lat, selfMember.lng, homeCoords.lat, homeCoords.lng) <= 120;

  const totalUnreadDms = Object.values(unreadDmByPartner).reduce((sum, n) => sum + n, 0);
  const activeDmPartner = activeDmPartnerId ? friendsMap[activeDmPartnerId] || null : null;
  const activeDmThread = activeDmPartnerId
    ? directMessages.filter(
        (dm) =>
          (dm.fromId === selfMember.id && dm.toId === activeDmPartnerId) ||
          (dm.fromId === activeDmPartnerId && dm.toId === selfMember.id)
      )
    : [];

  useEffect(() => {
    if (activeTab === 'chat' && activeDmPartnerId) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [activeTab, activeDmPartnerId, activeDmThread.length]);

  return (
    <div className="h-[100dvh] flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-hidden transition-colors duration-200">
      {/* Shared hidden file input for manual profile photo upload */}
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        onChange={handlePhotoFileChange}
        className="hidden"
      />

      {/* Mandatory Google Maps Platform Quota Notice Banner */}
      {quotaExceeded && (
        <div className="bg-amber-50 dark:bg-amber-950/90 border-b border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-100 px-4 py-2 text-xs md:text-sm text-center shrink-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 dark:text-amber-200 hover:text-amber-800 dark:hover:text-white"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {/* First-Time Setup / Add Friend Invite Modal */}
      {showOnboardingModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 border-t sm:border border-slate-200 dark:border-slate-800 rounded-t-3xl sm:rounded-3xl shadow-2xl max-w-lg w-full max-h-[92dvh] overflow-y-auto p-5 sm:p-7 space-y-5 my-auto transition-colors">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3.5 min-w-0">
                <div className="w-11 h-11 rounded-2xl overflow-hidden bg-[#f5f4f0] border border-slate-200 dark:border-slate-700 shadow-sm shrink-0 mt-0.5">
                  <img
                    src={ZONELY_LOGO_URL}
                    alt="Logo Zonely"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover scale-[1.45]"
                  />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                    Berbagi Lokasi Privat · Tambah Teman via @username
                  </div>
                  <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white mt-1">
                    {urlInviteQuery ? 'Undangan Pertemanan Zonely' : 'Selamat Datang di Zonely'}
                  </h1>
                  <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                    Petamu bersifat pribadi. Hanya teman atau keluarga yang saling kamu tambahkan
                    lewat <span className="font-semibold text-slate-900 dark:text-white">@username</span>{' '}
                    yang bisa melihat lokasimu.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsDark((prev) => !prev)}
                  className="p-2 text-slate-500 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer"
                  aria-label={isDark ? 'Aktifkan Tema Terang' : 'Aktifkan Tema Gelap'}
                >
                  {isDark ? (
                    <Sun className="w-4 h-4 text-amber-400" />
                  ) : (
                    <Moon className="w-4 h-4" />
                  )}
                </button>
                {hasOnboarded && (
                  <button
                    type="button"
                    onClick={() => setShowOnboardingModal(false)}
                    className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-white rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    aria-label="Tutup"
                  >
                    <X className="w-5 h-5" />
                  </button>
                )}
              </div>
            </div>

            {/* Direct Invite Preview Card when opened from a friend's 1-click link */}
            {urlInviteQuery && (
              <div className="p-4 rounded-2xl border-2 border-indigo-200 dark:border-indigo-800 bg-indigo-50/50 dark:bg-indigo-950/50 space-y-3">
                <div className="flex items-center gap-3">
                  {(() => {
                    const invPreset =
                      AVATAR_PRESETS.find((a) => a.id === invitePreview?.avatarId) ||
                      AVATAR_PRESETS[0];
                    return (
                      <div
                        className="w-11 h-11 rounded-xl overflow-hidden flex items-center justify-center text-xl bg-white dark:bg-slate-900 shrink-0"
                        style={{ border: `2px solid ${invitePreview?.color || invPreset.color}` }}
                      >
                        {invitePreview?.avatarPhotoUrl ? (
                          <img
                            src={invitePreview.avatarPhotoUrl}
                            alt={getDisplayName(invitePreview.name)}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          invPreset.emoji
                        )}
                      </div>
                    );
                  })()}
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      {invitePreview
                        ? getDisplayName(invitePreview.name)
                        : `Undangan @${urlInviteQuery.replace(/^@+/, '')}`}
                    </div>
                    <div className="text-xs text-slate-600 dark:text-slate-300 font-mono">
                      {invitePreview?.username
                        ? `@${invitePreview.username}`
                        : `@${urlInviteQuery.replace(/^@+/, '')}`}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => finishOnboarding(urlInviteQuery, true)}
                  className="w-full h-11 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors shadow-sm cursor-pointer"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>Terima Undangan & Tambah Teman</span>
                </button>
              </div>
            )}

            {/* Step 1: Per-Device Profile Setup (Photo, Name, @username) */}
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                  <Smartphone className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  <span>1. Profil & Username Perangkatmu</span>
                </label>
              </div>

              <div className="flex items-center gap-2.5">
                <div className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => photoInputRef.current?.click()}
                    className="w-11 h-11 rounded-xl overflow-hidden flex items-center justify-center bg-white dark:bg-slate-900 shadow-sm cursor-pointer"
                    style={{ border: `2px solid ${selfMember.color || selfPreset.color}` }}
                    title="Unggah foto profil manual"
                  >
                    {selfMember.avatarPhotoUrl ? (
                      <img
                        src={selfMember.avatarPhotoUrl}
                        alt={getDisplayName(selfMember.name)}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span className="text-xl leading-none">{selfPreset.emoji}</span>
                    )}
                    <span className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-indigo-600 text-white flex items-center justify-center shadow border border-white dark:border-slate-900">
                      <Camera className="w-2.5 h-2.5" />
                    </span>
                  </button>
                  {selfMember.avatarPhotoUrl && (
                    <button
                      type="button"
                      onClick={() => handleUpdateProfile({ avatarPhotoUrl: null })}
                      className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-slate-800 dark:bg-slate-700 hover:bg-rose-600 text-white flex items-center justify-center shadow cursor-pointer"
                      title="Hapus foto profil"
                      aria-label="Hapus foto profil"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  )}
                </div>

                <input
                  type="text"
                  value={selfMember.name}
                  onChange={(e) => handleUpdateProfile({ name: e.target.value })}
                  placeholder="Masukkan nama"
                  maxLength={24}
                  className="flex-1 h-11 px-3.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-semibold text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-indigo-600 dark:focus:border-indigo-400"
                />
              </div>

              {/* Username input (strictly 1 user per username) */}
              <div className="space-y-1">
                <div className="relative flex items-center">
                  <AtSign className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3.5 pointer-events-none" />
                  <input
                    type="text"
                    value={onboardingUsernameDraft}
                    onChange={(e) => {
                      setOnboardingUsernameDraft(normalizeUsername(e.target.value));
                      setProfileError(null);
                    }}
                    placeholder="Buat username"
                    maxLength={20}
                    className={`w-full h-10 pl-9 pr-3.5 bg-white dark:bg-slate-900 border rounded-xl text-xs sm:text-sm font-mono text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none transition-colors ${
                      onboardingUsernameStatus.state === 'unavailable'
                        ? 'border-rose-500 dark:border-rose-400'
                        : onboardingUsernameStatus.state === 'available'
                          ? 'border-emerald-500 dark:border-emerald-400'
                          : 'border-slate-200 dark:border-slate-700 focus:border-indigo-600 dark:focus:border-indigo-400'
                    }`}
                  />
                </div>
                {profileError ? (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400 font-medium">
                    {profileError}
                  </p>
                ) : onboardingUsernameStatus.state === 'unavailable' &&
                  onboardingUsernameStatus.message ? (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400 font-medium">
                    {onboardingUsernameStatus.message}
                  </p>
                ) : onboardingUsernameStatus.state === 'available' &&
                  onboardingUsernameStatus.message ? (
                  <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                    {onboardingUsernameStatus.message}
                  </p>
                ) : onboardingUsernameStatus.state === 'checking' &&
                  onboardingUsernameStatus.message ? (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                    {onboardingUsernameStatus.message}
                  </p>
                ) : null}
              </div>
              {photoError && (
                <p className="text-[11px] text-rose-600 dark:text-rose-400 font-medium">
                  {photoError}
                </p>
              )}

              <div className="flex items-center gap-1.5">
                {AVATAR_PRESETS.map((preset) => {
                  const active = !selfMember.avatarPhotoUrl && selfMember.avatarId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() =>
                        handleUpdateProfile({
                          avatarId: preset.id,
                          avatarPhotoUrl: null,
                          color: preset.color,
                        })
                      }
                      className={`flex-1 h-10 rounded-xl flex items-center justify-center text-lg transition-all cursor-pointer ${
                        active
                          ? 'bg-white dark:bg-slate-900 shadow-sm ring-2 ring-indigo-600 dark:ring-indigo-400 scale-105'
                          : 'bg-white/70 dark:bg-slate-900/60 hover:bg-white dark:hover:bg-slate-900 border border-slate-200/80 dark:border-slate-700/80 opacity-75 hover:opacity-100'
                      }`}
                      title={`Pakai avatar ${preset.label}`}
                    >
                      {preset.emoji}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Step 2: Optional Add Friend by Code / Username OR Open Map Directly */}
            <div className="space-y-3">
              {!urlInviteQuery && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    finishOnboarding(addFriendInput, false);
                  }}
                  className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 space-y-2.5"
                >
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    2. Tambah Teman Pertama (Opsional)
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Masukkan <strong>@username</strong> teman untuk mengirim permintaan pertemanan:
                  </p>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={addFriendInput}
                      onChange={(e) => setAddFriendInput(e.target.value)}
                      placeholder="Masukkan @username teman..."
                      className="flex-1 h-11 px-3.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-indigo-600 dark:focus:border-indigo-400"
                    />
                    <button
                      type="submit"
                      disabled={!addFriendInput.trim()}
                      className="h-11 px-4 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 transition-colors shrink-0 cursor-pointer"
                    >
                      <UserPlus className="w-4 h-4" />
                      <span>Tambah</span>
                    </button>
                  </div>
                </form>
              )}

              <button
                type="button"
                onClick={() => finishOnboarding(undefined, false)}
                className="w-full h-11 px-4 bg-slate-900 dark:bg-white hover:bg-slate-800 dark:hover:bg-slate-100 text-white dark:text-slate-950 text-xs sm:text-sm font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <span>Mulai & Buka Petaku</span>
                <ArrowRight className="w-4 h-4" />
              </button>

              <p className="text-center text-[11px] text-slate-400 dark:text-slate-500 pt-1">
                created by{' '}
                <a
                  href="https://instagram.com/ilhamm.18"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 hover:underline transition-colors"
                >
                  @ilhamm.18
                </a>
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Automatic Notification Permission Approval Prompt on App Open */}
      {!showOnboardingModal && notificationPermission === 'default' && !notifPromptDismissed && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-2xl bg-indigo-100 dark:bg-indigo-950/80 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                <Bell className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Izinkan Notifikasi Zonely
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                  Aktifkan notifikasi agar pesan dan permintaan teman tetap masuk secara real-time saat aplikasi tidak sedang dibuka.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setNotifPromptDismissed(true)}
                className="flex-1 h-11 px-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
              >
                Nanti
              </button>
              <button
                type="button"
                onClick={() => void handleRequestBackgroundNotifications()}
                className="flex-1 h-11 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors cursor-pointer shadow-sm"
              >
                Izinkan Notifikasi
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="flex items-center justify-between gap-4 lg:gap-8 px-4 py-2.5 lg:px-6 lg:py-3.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0 z-30 transition-colors">
        {/* Zone 1: Brand icon + wordmark */}
        <a
          href={window.location.pathname}
          className="inline-flex items-center gap-2.5 text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
        >
          <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg overflow-hidden bg-[#f5f4f0] border border-slate-200/90 dark:border-slate-700/80 shadow-xs shrink-0 flex items-center justify-center">
            <img
              src={ZONELY_LOGO_URL}
              alt="Logo Zonely"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover scale-[1.45]"
            />
          </span>
          <span>Zonely</span>
        </a>

        {/* Zone 2: 5 clean single-line text navigation links (Desktop) */}
        <nav className="hidden lg:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-400">
          <button
            type="button"
            onClick={() => setActiveTab('friends')}
            className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'friends'
                ? 'text-slate-900 dark:text-white underline underline-offset-8 decoration-2 decoration-indigo-600 dark:decoration-indigo-400'
                : ''
            }`}
          >
            Teman{incomingRequests.length > 0 ? ` (${incomingRequests.length})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('meetup')}
            className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'meetup'
                ? 'text-slate-900 dark:text-white underline underline-offset-8 decoration-2 decoration-indigo-600 dark:decoration-indigo-400'
                : ''
            }`}
          >
            Titik Kumpul
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('chat')}
            className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'chat'
                ? 'text-slate-900 dark:text-white underline underline-offset-8 decoration-2 decoration-indigo-600 dark:decoration-indigo-400'
                : ''
            }`}
          >
            Chat Pribadi{totalUnreadDms > 0 ? ` (${totalUnreadDms})` : ''}
          </button>
          <button
            type="button"
            onClick={() => handleOpenProfileMenu('privacy')}
            className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'profile' && profileSection === 'privacy'
                ? 'text-slate-900 dark:text-white underline underline-offset-8 decoration-2 decoration-indigo-600 dark:decoration-indigo-400'
                : ''
            }`}
          >
            Privasi
          </button>
          <button
            type="button"
            onClick={() => handleOpenProfileMenu('identity')}
            className={`hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'profile' && profileSection !== 'privacy'
                ? 'text-slate-900 dark:text-white underline underline-offset-8 decoration-2 decoration-indigo-600 dark:decoration-indigo-400'
                : ''
            }`}
          >
            Profil
          </button>
        </nav>

        {/* Zone 3: 1 primary action (Copy personal 1-click add-friend link) */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={handleCopyInviteLink}
            className="h-9 sm:h-10 px-3.5 sm:px-4 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 sm:gap-2 shadow-sm cursor-pointer"
          >
            {copiedLink ? (
              <>
                <Check className="w-3.5 h-3.5" />
                <span>Tautan Tersalin!</span>
              </>
            ) : (
              <>
                <Share2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Bagikan Tautan Tambah Teman</span>
                <span className="sm:hidden">Undang Teman</span>
              </>
            )}
          </button>
        </div>
      </header>

      {/* Main Responsive Workspace: Full-Bleed Map + Collapsible Sheet (Mobile/Tablet), Split View (Desktop) */}
      <main className="relative flex-1 flex flex-col lg:flex-row overflow-hidden">
        {/* Map Viewport */}
        <div className="relative flex-1 h-full w-full">
          {/* Friend Connected Success Toast */}
          {connectedToast && (
            <div className="absolute top-16 left-3 right-3 sm:right-auto sm:left-4 z-20 bg-emerald-600 text-white px-3.5 py-2.5 rounded-2xl shadow-lg flex items-center justify-between gap-2.5 text-xs sm:max-w-sm">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span className="font-medium truncate">{connectedToast}</span>
              </div>
              <button
                type="button"
                onClick={() => setConnectedToast(null)}
                className="text-emerald-100 hover:text-white p-1 shrink-0 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Incoming Friend Request Floating Toast */}
          {recentRequestBanner && (
            <div className="absolute top-16 left-3 right-3 sm:right-auto sm:left-4 z-20 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-indigo-200 dark:border-indigo-800 text-slate-900 dark:text-white px-3.5 py-3 rounded-2xl shadow-xl space-y-2.5 text-xs sm:w-80">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                    <UserPlus className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold truncate">Permintaan Pertemanan Baru</div>
                    <p className="text-slate-600 dark:text-slate-300 truncate mt-0.5">
                      {getDisplayName(recentRequestBanner.fromName)}
                      {recentRequestBanner.fromUsername
                        ? ` (@${recentRequestBanner.fromUsername})`
                        : ''}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setRecentRequestBanner(null)}
                  className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleRespondFriendRequest(recentRequestBanner.fromId, true)}
                  className="flex-1 h-8 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-lg transition-colors cursor-pointer"
                >
                  Terima
                </button>
                <button
                  type="button"
                  onClick={() => handleRespondFriendRequest(recentRequestBanner.fromId, false)}
                  className="flex-1 h-8 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-semibold rounded-lg transition-colors cursor-pointer"
                >
                  Tolak
                </button>
              </div>
            </div>
          )}

          {/* Floating Live Reaction Notification Toast */}
          {recentReactionBanner && !recentRequestBanner && (
            <div className="absolute top-16 left-3 right-3 sm:right-auto sm:left-4 z-20 bg-slate-900/95 dark:bg-slate-800/95 border border-transparent dark:border-slate-700 text-white px-3.5 py-2.5 rounded-2xl shadow-lg flex items-center justify-between sm:justify-start gap-2.5 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-lg shrink-0">{recentReactionBanner.emoji}</span>
                <div className="truncate">
                  <span className="font-semibold">{recentReactionBanner.fromName}</span>{' '}
                  <span className="text-slate-300">mengirim</span>{' '}
                  <span className="font-semibold text-amber-300">
                    {recentReactionBanner.label}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRecentReactionBanner(null)}
                className="text-slate-400 hover:text-white ml-1 p-1 shrink-0 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Incoming Private DM Toast Notification */}
          {recentDmBanner && !recentRequestBanner && (
            <div className="absolute top-16 sm:top-20 left-3 right-3 sm:right-auto sm:left-4 z-20 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-indigo-200 dark:border-indigo-800 text-slate-900 dark:text-white px-3.5 py-2.5 rounded-2xl shadow-xl flex items-center justify-between gap-3 text-xs sm:max-w-sm">
              <div className="min-w-0 flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
                  <MessageCircle className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="font-bold truncate">
                    Pesan Pribadi · {recentDmBanner.fromName}
                  </div>
                  <p className="text-slate-600 dark:text-slate-300 truncate mt-0.5">
                    {recentDmBanner.text}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => handleOpenPrivateChat(recentDmBanner.fromId)}
                  className="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-lg transition-colors cursor-pointer"
                >
                  Balas
                </button>
                <button
                  type="button"
                  onClick={() => setRecentDmBanner(null)}
                  className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                  aria-label="Tutup notifikasi"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Active Route Overlay Card + Direct Open in Google Maps */}
          {routeTarget && (
            <div className="absolute top-16 left-3 right-3 sm:left-auto sm:top-4 sm:right-4 sm:w-80 z-20 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200 dark:border-slate-700 rounded-2xl shadow-lg p-3.5 transition-colors">
              <div className="flex items-center justify-between gap-3">
                <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5 min-w-0">
                  <Navigation className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <span className="truncate">Rute ke {routeTarget.name}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setRouteTarget(null)}
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-white text-xs font-medium shrink-0 cursor-pointer"
                >
                  Tutup
                </button>
              </div>

              {routeSummary ? (
                <div className="mt-1.5 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 font-mono tabular-nums">
                  <span className="font-semibold text-indigo-700 dark:text-indigo-400">
                    {routeSummary.durationText}
                  </span>
                  <span>·</span>
                  <span>{routeSummary.distanceText}</span>
                  <span>·</span>
                  <span>{routeSummary.travelMode === 'DRIVING' ? 'Kendaraan' : 'Jalan Kaki'}</span>
                </div>
              ) : (
                <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Menghitung rute terbaik...
                </div>
              )}

              <div className="mt-2.5 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setRouteTarget((prev) => (prev ? { ...prev, mode: 'DRIVING' } : null))
                  }
                  className={`flex-1 py-1.5 px-2.5 text-[11px] font-semibold rounded-lg transition-colors cursor-pointer ${
                    routeTarget.mode === 'DRIVING'
                      ? 'bg-slate-900 dark:bg-indigo-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  Mobil / Motor
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setRouteTarget((prev) => (prev ? { ...prev, mode: 'WALKING' } : null))
                  }
                  className={`flex-1 py-1.5 px-2.5 text-[11px] font-semibold rounded-lg transition-colors cursor-pointer ${
                    routeTarget.mode === 'WALKING'
                      ? 'bg-slate-900 dark:bg-indigo-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  Jalan Kaki
                </button>
              </div>

              <a
                href={buildGoogleMapsDirectionsUrl(
                  selfMember.lat,
                  selfMember.lng,
                  routeTarget.lat,
                  routeTarget.lng,
                  routeTarget.mode
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 w-full h-9 px-3 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5 transition-colors shadow-sm"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Buka Rute di Google Maps</span>
              </a>
            </div>
          )}

          <APIProvider
            apiKey={MAPS_API_KEY}
            language="id"
            region="ID"
            libraries={['places', 'routes', 'marker']}
          >
            <LiveMapCanvas
              isDark={isDark}
              selfMember={selfMember}
              members={mapMembers}
              waypoint={waypoint}
              activeReactions={activeReactions}
              selectedMemberId={selectedMemberId}
              onSelectMember={setSelectedMemberId}
              onSendReaction={handleSendReaction}
              onManualMove={handleManualMove}
              onSetWaypoint={handleSetWaypoint}
              mapClickMode={mapClickMode}
              setMapClickMode={setMapClickMode}
              routeTarget={routeTarget}
              setRouteTarget={setRouteTarget}
              onRouteSummaryChange={setRouteSummary}
              homeCoords={homeCoords}
              onAutoPlaceDetected={handleAutoPlaceDetected}
              onStartPrivateChat={handleOpenPrivateChat}
            />
          </APIProvider>
        </div>

        {/* Mobile Backdrop Scrim (only on phones when bottom sheet is open) */}
        {mobileSheetOpen && (
          <div
            onClick={() => setMobileSheetOpen(false)}
            className="fixed inset-0 bottom-[60px] z-20 bg-slate-950/35 backdrop-blur-[1px] md:hidden"
            aria-hidden="true"
          />
        )}

        {/* Responsive Control Panel:
            - Mobile (< md): Slide-up Bottom Sheet above bottom nav bar
            - Tablet (md..lg): Floating Right Side Drawer so map stays visible alongside
            - Desktop (lg+): Permanent Right Split Sidebar */}
        <aside
          className={`fixed inset-x-0 bottom-[60px] z-30 max-h-[82dvh] overflow-hidden rounded-t-3xl md:inset-x-auto md:right-4 md:bottom-[72px] md:w-[430px] md:max-h-[calc(100dvh-148px)] md:rounded-3xl md:border lg:static lg:right-auto lg:bottom-auto lg:w-[420px] xl:w-[450px] lg:h-full lg:max-h-none lg:rounded-none bg-white dark:bg-slate-900 border-t lg:border-t-0 lg:border-l border-slate-200 dark:border-slate-800 shadow-2xl lg:shadow-none flex flex-col shrink-0 transition-[transform,opacity] duration-200 ease-out ${
            mobileSheetOpen
              ? 'translate-y-0 opacity-100 pointer-events-auto'
              : 'translate-y-[115%] opacity-0 pointer-events-none lg:translate-y-0 lg:opacity-100 lg:pointer-events-auto'
          }`}
        >
          {/* Compact Unified Mobile & Tablet Sheet Header (maximizes vertical space for content) */}
          <div className="lg:hidden px-4 pt-2 pb-2.5 border-b border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 shrink-0">
            <div className="flex justify-center mb-1.5">
              <button
                type="button"
                onClick={() => setMobileSheetOpen(false)}
                className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700 cursor-pointer focus:outline-none"
                aria-label="Tutup panel dan lihat peta"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                  {activeTab === 'friends'
                    ? 'Teman & Undangan'
                    : activeTab === 'meetup'
                      ? 'Titik Kumpul'
                      : activeTab === 'chat'
                        ? 'Chat Pribadi'
                        : 'Profil & Pengaturan'}
                </div>
                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                  {selfMember.username ? `@${selfMember.username}` : 'Belum ada @username'}
                  {wsConnected ? ' · Database Terhubung' : ' · Menyambungkan...'}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsDark((prev) => !prev)}
                  className="w-9 h-9 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-xl flex items-center justify-center transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  aria-label={isDark ? 'Ganti ke Tema Terang' : 'Ganti ke Tema Gelap'}
                  title={isDark ? 'Ganti ke Tema Terang' : 'Ganti ke Tema Gelap'}
                >
                  {isDark ? (
                    <Sun className="w-4 h-4 text-amber-400" />
                  ) : (
                    <Moon className="w-4 h-4 text-indigo-600" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setMobileSheetOpen(false)}
                  className="h-9 px-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                >
                  <span>Peta</span>
                  <ChevronDown className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Desktop Personal Identity Header Card (shown on lg+ split sidebar) */}
          <div className="hidden lg:block p-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => handleOpenProfileMenu('identity')}
                  className="w-10 h-10 rounded-xl overflow-hidden flex items-center justify-center bg-white dark:bg-slate-900 shadow-sm shrink-0 cursor-pointer transition-transform active:scale-95"
                  style={{ border: `2px solid ${selfMember.color || selfPreset.color}` }}
                  title="Buka Menu Profil"
                >
                  {selfMember.avatarPhotoUrl ? (
                    <img
                      src={selfMember.avatarPhotoUrl}
                      alt={getDisplayName(selfMember.name)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span className="text-lg leading-none">{selfPreset.emoji}</span>
                  )}
                </button>
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => handleOpenProfileMenu('identity')}
                    className="text-left block w-full group cursor-pointer"
                  >
                    <div className="text-sm font-bold text-slate-900 dark:text-white truncate group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
                      {selfMember.name.trim() ? selfMember.name : 'Atur Nama Profil'}
                    </div>
                  </button>
                  <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                    {selfMember.username ? (
                      <>
                        <span className="text-xs font-mono text-indigo-600 dark:text-indigo-400 truncate">
                          @{selfMember.username}
                        </span>
                        <button
                          type="button"
                          onClick={handleCopyUsername}
                          className="p-1 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
                          title="Salin @username"
                        >
                          {copiedUsername ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleOpenProfileMenu('identity')}
                        className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                      >
                        Atur @username
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-col items-end gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsDark((prev) => !prev)}
                  className="h-8 px-2.5 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-xl flex items-center gap-1.5 transition-colors cursor-pointer"
                  aria-label={isDark ? 'Ganti ke Tema Terang' : 'Ganti ke Tema Gelap'}
                >
                  {isDark ? (
                    <>
                      <Sun className="w-3.5 h-3.5 text-amber-400" />
                      <span>Terang</span>
                    </>
                  ) : (
                    <>
                      <Moon className="w-3.5 h-3.5 text-indigo-600" />
                      <span>Gelap</span>
                    </>
                  )}
                </button>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {wsConnected ? 'Database Terhubung' : 'Menyambungkan...'}
                </span>
              </div>
            </div>
          </div>

          {/* Desktop Interactive Segmented Tab Bar */}
          <div className="hidden lg:block px-4 pt-3 pb-2 border-b border-slate-100 dark:border-slate-800 shrink-0">
            <div className="grid grid-cols-4 gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-xl">
              <button
                type="button"
                onClick={() => setActiveTab('friends')}
                className={`py-2 px-2 text-xs font-semibold rounded-lg flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                  activeTab === 'friends'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Users className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Teman ({connectedFriends.length})
                  {incomingRequests.length > 0 ? `+${incomingRequests.length}` : ''}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('meetup')}
                className={`py-2 px-2 text-xs font-semibold rounded-lg flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                  activeTab === 'meetup'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <MapPin className="w-3.5 h-3.5 shrink-0" />
                <span>Kumpul</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('chat')}
                className={`py-2 px-2 text-xs font-semibold rounded-lg flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                  activeTab === 'chat'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                <span>Chat{totalUnreadDms > 0 ? ` (${totalUnreadDms})` : ''}</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('profile')}
                className={`py-2 px-2 text-xs font-semibold rounded-lg flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                  activeTab === 'profile'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <User className="w-3.5 h-3.5 shrink-0" />
                <span>Profil</span>
              </button>
            </div>
          </div>

          {/* Scrollable Tab Content Area */}
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3.5 pb-6 space-y-4 overscroll-contain">
            {/* TAB 1: FRIENDS, ADD BY CODE/USERNAME & PERSONAL PROFILE */}
            {activeTab === 'friends' && (
              <>
                {/* Add Friend by @username */}
                <div className="p-3.5 rounded-2xl border border-indigo-200/80 dark:border-indigo-900/80 bg-indigo-50/40 dark:bg-indigo-950/35 space-y-2.5">
                  <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <UserPlus className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>Tambah Teman via Username</span>
                  </div>
                  <form onSubmit={handleAddFriendSubmit} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={addFriendInput}
                      onChange={(e) => {
                        setAddFriendInput(e.target.value);
                        setFriendFeedback(null);
                      }}
                      placeholder="Contoh: @budi"
                      className="flex-1 h-10 px-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm font-medium text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-indigo-600 dark:focus:border-indigo-400"
                    />
                    <button
                      type="submit"
                      className="h-10 px-3.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 transition-colors shrink-0 cursor-pointer shadow-sm"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      <span>Tambah</span>
                    </button>
                  </form>
                  {friendFeedback && (
                    <p
                      className={`text-[11px] font-medium leading-snug ${
                        friendFeedback.ok
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {friendFeedback.message}
                    </p>
                  )}
                </div>

                {/* Incoming Friend Requests */}
                {incomingRequests.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-indigo-700 dark:text-indigo-400">
                      Permintaan Pertemanan Masuk ({incomingRequests.length})
                    </div>
                    <div className="space-y-2">
                      {incomingRequests.map((req) => {
                        const preset =
                          AVATAR_PRESETS.find((a) => a.id === req.fromAvatarId) ||
                          AVATAR_PRESETS[0];
                        const reqName = getDisplayName(req.fromName);
                        return (
                          <div
                            key={req.id}
                            className="p-3 rounded-2xl border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-2.5"
                          >
                            <div className="flex items-center gap-2.5 min-w-0 flex-1">
                              <div
                                className="w-9 h-9 rounded-xl overflow-hidden flex items-center justify-center text-lg bg-slate-50 dark:bg-slate-800 shrink-0"
                                style={{ border: `2px solid ${req.fromColor || preset.color}` }}
                              >
                                {req.fromAvatarPhotoUrl ? (
                                  <img
                                    src={req.fromAvatarPhotoUrl}
                                    alt={reqName}
                                    className="w-full h-full object-cover"
                                  />
                                ) : (
                                  preset.emoji
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                                  {reqName}
                                </div>
                                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                                  {req.fromUsername ? `@${req.fromUsername}` : 'Pengguna Zonely'}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleRespondFriendRequest(req.fromId, true)}
                                className="h-8 px-3 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                              >
                                Terima
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRespondFriendRequest(req.fromId, false)}
                                className="h-8 px-2.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                              >
                                Tolak
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Outgoing Pending Requests */}
                {outgoingRequests.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5" />
                      <span>Menunggu Konfirmasi ({outgoingRequests.length})</span>
                    </div>
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden bg-white dark:bg-slate-900/60">
                      {outgoingRequests.map((req) => (
                        <div
                          key={req.id}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-slate-800 dark:text-slate-100">
                              {getDisplayName(req.toName)}
                            </span>{' '}
                            {req.toUsername && (
                              <span className="font-mono text-slate-500 dark:text-slate-400">
                                @{req.toUsername}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => handleCancelOutgoingRequest(req.toId)}
                            className="text-[11px] font-semibold text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer shrink-0"
                          >
                            Batalkan
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Connected Friends List (Starts clean — ONLY mutual friends!) */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Daftar Teman di Petamu ({connectedFriends.length})
                    </h3>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[190px]">
                      {gpsStatusMsg}
                    </span>
                  </div>

                  {connectedFriends.length === 0 ? (
                    <div className="p-5 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white/60 dark:bg-slate-900/40 text-center space-y-2">
                      <Users className="w-6 h-6 text-slate-400 dark:text-slate-500 mx-auto" />
                      <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                        Petamu Masih Pribadi (Belum Ada Teman)
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                        Tambahkan teman dengan memasukkan <strong>@username</strong> mereka di atas,
                        atau klik <strong>Undang Teman</strong> untuk membagikan tautanmu.
                      </p>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden bg-white dark:bg-slate-900/70">
                      {connectedFriends.map((member) => {
                        const preset =
                          AVATAR_PRESETS.find((a) => a.id === member.avatarId) ||
                          AVATAR_PRESETS[0];
                        const displayName = getDisplayName(member.name);
                        const distMeters = calculateDistanceMeters(
                          selfMember.lat,
                          selfMember.lng,
                          member.lat,
                          member.lng
                        );

                        return (
                          <div
                            key={member.id}
                            className={`p-3.5 transition-colors ${
                              selectedMemberId === member.id
                                ? 'bg-indigo-50/50 dark:bg-indigo-950/50'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedMemberId(member.id);
                                  setMobileSheetOpen(false);
                                }}
                                className="flex items-center gap-3 text-left flex-1 min-w-0 cursor-pointer"
                              >
                                <div
                                  className="w-10 h-10 rounded-xl overflow-hidden flex items-center justify-center text-xl shrink-0 bg-slate-50 dark:bg-slate-800"
                                  style={{ border: `2px solid ${member.color || preset.color}` }}
                                >
                                  {member.avatarPhotoUrl ? (
                                    <img
                                      src={member.avatarPhotoUrl}
                                      alt={displayName}
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    preset.emoji
                                  )}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                                      {displayName}
                                    </span>
                                    {member.username && (
                                      <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500 truncate">
                                        @{member.username}
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                                    <span>{member.statusText || 'Aktif'}</span>
                                    {member.detectedPlaceName &&
                                      member.detectedPlaceName !== 'Rumah' &&
                                      !member.statusText?.includes(member.detectedPlaceName) && (
                                        <>
                                          <span aria-hidden="true">·</span>
                                          <span className="font-sans text-indigo-600 dark:text-indigo-400 truncate max-w-[120px]">
                                            {member.detectedPlaceName}
                                          </span>
                                        </>
                                      )}
                                    <span aria-hidden="true">·</span>
                                    <span>{Math.round(member.speedKmh)} km/j</span>
                                    <span aria-hidden="true">·</span>
                                    <span>
                                      {member.ghostMode === 'hidden'
                                        ? 'Mode Sembunyi'
                                        : formatDistance(distMeters)}
                                    </span>
                                  </div>
                                </div>
                              </button>

                              <div className="flex items-center gap-1 shrink-0">
                                {member.ghostMode !== 'hidden' && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRouteTarget({
                                        lat: member.lat,
                                        lng: member.lng,
                                        name: displayName,
                                        mode: 'DRIVING',
                                      });
                                      setMobileSheetOpen(false);
                                    }}
                                    className="h-9 px-2.5 bg-indigo-50 dark:bg-indigo-950 hover:bg-indigo-100 dark:hover:bg-indigo-900 text-indigo-700 dark:text-indigo-300 text-xs font-semibold rounded-xl flex items-center gap-1 transition-colors cursor-pointer"
                                    title="Tampilkan Rute ke Teman"
                                  >
                                    <Navigation className="w-3.5 h-3.5" />
                                    <span className="hidden sm:inline">Rute</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleOpenPrivateChat(member.id)}
                                  className="relative h-9 w-9 bg-slate-900 dark:bg-indigo-600 hover:bg-slate-800 dark:hover:bg-indigo-500 text-white rounded-xl flex items-center justify-center transition-colors cursor-pointer"
                                  title={`Chat Pribadi dengan ${displayName}`}
                                  aria-label={`Chat Pribadi dengan ${displayName}`}
                                >
                                  <MessageCircle className="w-4 h-4" />
                                  {(unreadDmByPartner[member.id] || 0) > 0 && (
                                    <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center">
                                      {unreadDmByPartner[member.id]}
                                    </span>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveFriend(member.id)}
                                  className="h-9 w-9 bg-slate-100 dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/70 text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 rounded-xl flex items-center justify-center transition-colors cursor-pointer"
                                  title={`Hapus ${displayName} dari daftar teman`}
                                  aria-label={`Hapus ${displayName} dari daftar teman`}
                                >
                                  <UserMinus className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Compact Live Status & Quick Shortcut to Dedicated Profile Menu */}
                <button
                  type="button"
                  onClick={() => handleOpenProfileMenu('identity')}
                  className="w-full p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 hover:bg-slate-100/80 dark:hover:bg-slate-800/70 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Activity
                      className={`w-4 h-4 shrink-0 ${
                        selfMember.speedKmh >= 6
                          ? 'text-indigo-600 dark:text-indigo-400'
                          : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {selfMember.statusText || 'Mendeteksi lokasi...'}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        Atur foto, username, rumah & privasi di menu Profil
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 shrink-0">
                    <span>Profil</span>
                    <ChevronRight className="w-4 h-4" />
                  </div>
                </button>

                {/* Broadcast Quick Emoji Burst to Connected Friends Only */}
                {connectedFriends.length > 0 && (
                  <div>
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                      Kirim Sapaan Kilat ke Temanmu
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {REACTION_PRESETS.map((rx) => (
                        <button
                          key={rx.emoji}
                          type="button"
                          onClick={() => handleSendReaction('all', rx.emoji, rx.label)}
                          className="py-2 px-2.5 bg-white dark:bg-slate-800/70 hover:bg-indigo-50/70 dark:hover:bg-indigo-950/60 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-medium text-slate-800 dark:text-slate-100 flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer"
                        >
                          <span className="text-base">{rx.emoji}</span>
                          <span className="truncate">{rx.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {/* In-app PWA Install Banner (auto-hidden when already installed) */}
                <PWAInstallButton variant="banner" />
              </>
            )}

            {/* TAB 2: SHARED MEETUP POINT (TITIK KUMPUL WITH FRIENDS) */}
            {activeTab === 'meetup' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Titik Kumpul Bersama Teman
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                    Pasang pin lokasi pertemuan agar teman yang terhubung denganmu bisa melihat
                    jarak serta membuka navigasi langsung di Google Maps.
                  </p>
                </div>

                {waypoint ? (
                  <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 space-y-3">
                    <div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white">
                        {waypoint.title}
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                        {waypoint.note}
                      </p>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
                        Dipasang oleh {waypoint.createdByName} ·{' '}
                        {formatDistance(
                          calculateDistanceMeters(
                            selfMember.lat,
                            selfMember.lng,
                            waypoint.lat,
                            waypoint.lng
                          )
                        )}{' '}
                        darimu
                      </div>
                    </div>

                    <div className="space-y-2 pt-1">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setRouteTarget({
                              lat: waypoint.lat,
                              lng: waypoint.lng,
                              name: waypoint.title,
                              mode: 'DRIVING',
                            });
                            setMobileSheetOpen(false);
                          }}
                          className="flex-1 h-10 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <Navigation className="w-3.5 h-3.5" />
                          <span>Rute di Peta</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSetWaypoint(null)}
                          className="h-10 px-3 bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/60 hover:text-rose-600 dark:hover:text-rose-400 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-xl transition-colors cursor-pointer"
                        >
                          Hapus
                        </button>
                      </div>
                      <a
                        href={buildGoogleMapsDirectionsUrl(
                          selfMember.lat,
                          selfMember.lng,
                          waypoint.lat,
                          waypoint.lng,
                          'DRIVING'
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full h-10 px-3 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5 transition-colors shadow-sm"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Buka Rute di Google Maps</span>
                      </a>
                    </div>
                  </div>
                ) : (
                  <div className="p-3.5 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-1.5">
                    <MapPin className="w-5 h-5 text-slate-400 dark:text-slate-500 mx-auto" />
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Belum ada Titik Kumpul aktif
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      Cari nama tempat di kotak pencarian peta, ketuk peta langsung, atau pakai
                      lokasimu saat ini.
                    </p>
                  </div>
                )}

                <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/50 space-y-3">
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Pasang Titik Kumpul Baru
                  </div>
                  <input
                    type="text"
                    value={wpTitleInput}
                    onChange={(e) => setWpTitleInput(e.target.value)}
                    placeholder="Nama Tempat (mis: Stasiun MRT Dukuh Atas)"
                    className="w-full h-10 px-3 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-600 dark:focus:border-indigo-400"
                  />
                  <input
                    type="text"
                    value={wpNoteInput}
                    onChange={(e) => setWpNoteInput(e.target.value)}
                    placeholder="Catatan (mis: Kumpul jam 19.00 dekat pintu utara)"
                    className="w-full h-10 px-3 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-600 dark:focus:border-indigo-400"
                  />

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        handleSetWaypoint({
                          title: wpTitleInput.trim() || `Lokasi ${getDisplayName(selfMember.name)}`,
                          note: wpNoteInput.trim() || 'Ketemuan di titik lokasiku sekarang!',
                          lat: selfMember.lat,
                          lng: selfMember.lng,
                        });
                        setWpTitleInput('');
                        setWpNoteInput('');
                      }}
                      className="h-10 px-3 bg-slate-900 dark:bg-indigo-600 hover:bg-slate-800 dark:hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Crosshair className="w-3.5 h-3.5" />
                      <span>Pakai Lokasiku</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setMapClickMode((prev) => {
                          const next = prev === 'set_waypoint' ? 'none' : 'set_waypoint';
                          if (next === 'set_waypoint') setMobileSheetOpen(false);
                          return next;
                        });
                      }}
                      className={`h-10 px-3 text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                        mapClickMode === 'set_waypoint'
                          ? 'bg-amber-500 text-slate-950'
                          : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100'
                      }`}
                    >
                      <MapPin className="w-3.5 h-3.5" />
                      <span>
                        {mapClickMode === 'set_waypoint'
                          ? 'Ketuk Peta Sekarang...'
                          : 'Pilih Titik di Peta'}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 3: PRIVATE 1-ON-1 CHAT WITH CONNECTED FRIENDS */}
            {activeTab === 'chat' && (
              <div className="flex flex-col h-full min-h-[300px] space-y-3">
                {!activeDmPartnerId ? (
                  <div className="space-y-3 overflow-y-auto flex-1">
                    {/* Choose / Search Friend to Start Chat (Replaces static header) */}
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1 flex items-center">
                        <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 pointer-events-none" />
                        <input
                          type="text"
                          value={chatSearchQuery}
                          onChange={(e) => setChatSearchQuery(e.target.value)}
                          placeholder="Cari teman atau @username untuk chat..."
                          className="w-full h-10 pl-9 pr-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-indigo-600 dark:focus:border-indigo-400"
                        />
                        {chatSearchQuery && (
                          <button
                            type="button"
                            onClick={() => setChatSearchQuery('')}
                            className="p-1 absolute right-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                            aria-label="Hapus pencarian"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      {connectedFriends.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowNewChatPicker((prev) => !prev)}
                          className={`h-10 px-3 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors shrink-0 cursor-pointer ${
                            showNewChatPicker
                              ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                              : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200'
                          }`}
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span>{showNewChatPicker ? 'Tutup' : 'Pilih Teman'}</span>
                        </button>
                      )}
                    </div>

                    {connectedFriends.length === 0 ? (
                      <div className="p-6 text-center border border-dashed border-slate-200 dark:border-slate-700 rounded-2xl space-y-2.5">
                        <MessageCircle className="w-6 h-6 text-slate-400 dark:text-slate-500 mx-auto" />
                        <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                          Belum ada teman untuk diajak chat
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Tambahkan teman terlebih dahulu lewat <strong>@username</strong> di tab{' '}
                          <strong>Teman</strong>.
                        </p>
                        <button
                          type="button"
                          onClick={() => setActiveTab('friends')}
                          className="h-9 px-3.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                          <span>Tambah Teman</span>
                        </button>
                      </div>
                    ) : (() => {
                      const cleanQuery = chatSearchQuery.trim().toLowerCase().replace(/^@+/, '');
                      const isSearchingOrPicking = cleanQuery.length > 0 || showNewChatPicker;

                      // Build list of friends with actual chat history (sorted by latest message)
                      const threadsByFriend = connectedFriends
                        .map((member) => {
                          const thread = directMessages.filter(
                            (dm) =>
                              (dm.fromId === selfMember.id && dm.toId === member.id) ||
                              (dm.fromId === member.id && dm.toId === selfMember.id)
                          );
                          const lastMsg = thread[thread.length - 1] || null;
                          return { member, lastMsg };
                        })
                        .filter((item) => item.lastMsg !== null)
                        .sort((a, b) => (b.lastMsg?.timestamp || 0) - (a.lastMsg?.timestamp || 0));

                      const filteredPickerFriends = connectedFriends.filter((member) => {
                        if (!cleanQuery) return true;
                        const nameMatch = getDisplayName(member.name)
                          .toLowerCase()
                          .includes(cleanQuery);
                        const usernameMatch = (member.username || '')
                          .toLowerCase()
                          .includes(cleanQuery);
                        return nameMatch || usernameMatch;
                      });

                      if (isSearchingOrPicking) {
                        return filteredPickerFriends.length === 0 ? (
                          <div className="p-5 text-center border border-dashed border-slate-200 dark:border-slate-700 rounded-2xl space-y-1.5">
                            <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                              Teman tidak ditemukan
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              Coba kata kunci nama atau @username lain dari daftar temanmu.
                            </p>
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 px-1">
                              Pilih teman untuk mulai chat ({filteredPickerFriends.length})
                            </div>
                            <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden bg-white dark:bg-slate-900/70">
                              {filteredPickerFriends.map((member) => {
                                const preset =
                                  AVATAR_PRESETS.find((a) => a.id === member.avatarId) ||
                                  AVATAR_PRESETS[0];
                                const displayName = getDisplayName(member.name);
                                return (
                                  <button
                                    key={member.id}
                                    type="button"
                                    onClick={() => {
                                      setChatSearchQuery('');
                                      setShowNewChatPicker(false);
                                      handleOpenPrivateChat(member.id);
                                    }}
                                    className="w-full p-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
                                  >
                                    <div className="flex items-center gap-3 min-w-0 flex-1">
                                      <div
                                        className="w-9 h-9 rounded-xl overflow-hidden flex items-center justify-center text-lg shrink-0 bg-slate-50 dark:bg-slate-800"
                                        style={{ border: `2px solid ${member.color || preset.color}` }}
                                      >
                                        {member.avatarPhotoUrl ? (
                                          <img
                                            src={member.avatarPhotoUrl}
                                            alt={displayName}
                                            className="w-full h-full object-cover"
                                          />
                                        ) : (
                                          preset.emoji
                                        )}
                                      </div>
                                      <div className="min-w-0 flex-1">
                                        <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                                          {displayName}
                                        </div>
                                        {member.username && (
                                          <div className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                                            @{member.username}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      }

                      if (threadsByFriend.length === 0) {
                        return (
                          <div className="p-6 text-center border border-dashed border-slate-200 dark:border-slate-700 rounded-2xl space-y-2.5">
                            <MessageCircle className="w-6 h-6 text-slate-400 dark:text-slate-500 mx-auto" />
                            <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                              Belum ada riwayat chat
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              Cari atau pilih teman di atas untuk mulai mengirim pesan.
                            </p>
                            <button
                              type="button"
                              onClick={() => setShowNewChatPicker(true)}
                              className="h-9 px-3.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                            >
                              <MessageSquare className="w-3.5 h-3.5" />
                              <span>Pilih Teman untuk Chat</span>
                            </button>
                          </div>
                        );
                      }

                      return (
                        <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden bg-white dark:bg-slate-900/70">
                          {threadsByFriend.map(({ member, lastMsg }) => {
                            const preset =
                              AVATAR_PRESETS.find((a) => a.id === member.avatarId) ||
                              AVATAR_PRESETS[0];
                            const displayName = getDisplayName(member.name);
                            const unread = unreadDmByPartner[member.id] || 0;

                            return (
                              <button
                                key={member.id}
                                type="button"
                                onClick={() => handleOpenPrivateChat(member.id)}
                                className="w-full p-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
                              >
                                <div className="flex items-center gap-3 min-w-0 flex-1">
                                  <div
                                    className="w-10 h-10 rounded-xl overflow-hidden flex items-center justify-center text-xl shrink-0 bg-slate-50 dark:bg-slate-800"
                                    style={{ border: `2px solid ${member.color || preset.color}` }}
                                  >
                                    {member.avatarPhotoUrl ? (
                                      <img
                                        src={member.avatarPhotoUrl}
                                        alt={displayName}
                                        className="w-full h-full object-cover"
                                      />
                                    ) : (
                                      preset.emoji
                                    )}
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                                        {displayName}
                                        {member.username ? (
                                          <span className="text-xs font-mono font-normal text-slate-400 dark:text-slate-500 ml-1">
                                            @{member.username}
                                          </span>
                                        ) : null}
                                      </span>
                                      {lastMsg && (
                                        <span className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500 shrink-0">
                                          {formatRelativeTime(lastMsg.timestamp)}
                                        </span>
                                      )}
                                    </div>
                                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                      {lastMsg
                                        ? `${lastMsg.fromId === selfMember.id ? 'Kamu: ' : ''}${lastMsg.text}`
                                        : ''}
                                    </p>
                                  </div>
                                </div>

                                {unread > 0 && (
                                  <span className="min-w-[22px] h-5 px-1.5 rounded-full bg-indigo-600 text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                                    {unread}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      );
                    })()}
                  </div>
                ) : (
                  <div className="flex-1 flex flex-col justify-between space-y-3 min-h-0">
                    {/* Active DM Thread Header */}
                    <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-slate-800 shrink-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <button
                          type="button"
                          onClick={() => setActiveDmPartnerId(null)}
                          className="p-1.5 -ml-1 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                          aria-label="Kembali ke daftar chat pribadi"
                        >
                          <ChevronLeft className="w-4 h-4" />
                        </button>
                        {(() => {
                          const pPreset =
                            AVATAR_PRESETS.find((a) => a.id === activeDmPartner?.avatarId) ||
                            AVATAR_PRESETS[0];
                          const pName = activeDmPartner
                            ? getDisplayName(activeDmPartner.name)
                            : 'Teman';
                          return (
                            <>
                              <div
                                className="w-8 h-8 rounded-xl overflow-hidden flex items-center justify-center text-base shrink-0 bg-slate-50 dark:bg-slate-800"
                                style={{
                                  border: `2px solid ${activeDmPartner?.color || pPreset.color}`,
                                }}
                              >
                                {activeDmPartner?.avatarPhotoUrl ? (
                                  <img
                                    src={activeDmPartner.avatarPhotoUrl}
                                    alt={pName}
                                    className="w-full h-full object-cover"
                                  />
                                ) : (
                                  pPreset.emoji
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                                  {pName}
                                </div>
                                <div className="text-[10px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                                  <Lock className="w-2.5 h-2.5 text-emerald-600 dark:text-emerald-400" />
                                  <span>Chat Pribadi · Hanya kalian berdua</span>
                                </div>
                              </div>
                            </>
                          );
                        })()}
                      </div>

                      {activeDmPartner && activeDmPartner.ghostMode !== 'hidden' && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedMemberId(activeDmPartner.id);
                            setMobileSheetOpen(false);
                          }}
                          className="px-2.5 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold rounded-lg transition-colors shrink-0 cursor-pointer"
                        >
                          Lihat Pin
                        </button>
                      )}
                    </div>

                    {/* Private Messages Stream */}
                    <div className="space-y-2.5 overflow-y-auto flex-1 max-h-[340px] pr-1">
                      {activeDmThread.length === 0 ? (
                        <div className="p-5 text-center border border-dashed border-slate-200 dark:border-slate-700 rounded-2xl">
                          <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                            Belum ada pesan pribadi dengan{' '}
                            <strong>
                              {activeDmPartner
                                ? getDisplayName(activeDmPartner.name)
                                : 'teman ini'}
                            </strong>
                            .
                          </p>
                          <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">
                            Pesan di sini bersifat privat dan hanya terkirim ke kalian berdua.
                          </p>
                        </div>
                      ) : (
                        activeDmThread.map((dm) => {
                          const isMine = dm.fromId === selfMember.id;
                          return (
                            <div
                              key={dm.id}
                              className={`p-3 rounded-2xl text-xs ${
                                isMine
                                  ? 'bg-indigo-600 text-white ml-8'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 mr-8'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 mb-1">
                                <span className="font-bold">
                                  {isMine ? 'Kamu' : dm.fromName}
                                </span>
                                <span
                                  className={`text-[10px] font-mono tabular-nums ${
                                    isMine
                                      ? 'text-indigo-200'
                                      : 'text-slate-500 dark:text-slate-400'
                                  }`}
                                >
                                  {formatRelativeTime(dm.timestamp)}
                                </span>
                              </div>
                              <p className="leading-relaxed break-words">{dm.text}</p>
                            </div>
                          );
                        })
                      )}
                      <div ref={chatEndRef} />
                    </div>

                    <form
                      onSubmit={handleSendDirectMessage}
                      className="flex items-center gap-2 pt-1 shrink-0"
                    >
                      <input
                        type="text"
                        value={dmInput}
                        onChange={(e) => setDmInput(e.target.value)}
                        placeholder={`Pesan pribadi ke ${
                          activeDmPartner ? getDisplayName(activeDmPartner.name) : 'teman'
                        }...`}
                        className="flex-1 h-11 px-3.5 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-sm sm:text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-indigo-600 dark:focus:border-indigo-400"
                      />
                      <button
                        type="submit"
                        className="h-11 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 transition-colors shrink-0 cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>Kirim</span>
                      </button>
                    </form>
                  </div>
                )}
              </div>
            )}

            {/* TAB 4: DEDICATED PROFILE, PRIVACY & DEVICE SETTINGS MENU */}
            {activeTab === 'profile' && (
              <ProfilePanel
                selfMember={selfMember}
                connectedFriendsCount={connectedFriends.length}
                isDark={isDark}
                onToggleDark={(nextDark) => setIsDark(nextDark)}
                activeSection={profileSection}
                onSectionChange={setProfileSection}
                profileError={profileError}
                usernameFeedback={usernameFeedback}
                onClaimUsername={handleClaimUsername}
                onClearUsernameFeedback={() => {
                  setUsernameFeedback(null);
                  setProfileError(null);
                }}
                photoError={photoError}
                gpsEnabled={gpsEnabled}
                gpsStatusMsg={gpsStatusMsg}
                onToggleGps={() => setGpsEnabled((prev) => !prev)}
                homeCoords={homeCoords}
                isNearSavedHome={isNearSavedHome}
                onSetCurrentLocationAsHome={handleSetCurrentLocationAsHome}
                onClearHomeLocation={handleClearHomeLocation}
                mapClickMode={mapClickMode}
                onToggleSimulateMove={() => {
                  setMapClickMode((prev) => {
                    const next = prev === 'move_self' ? 'none' : 'move_self';
                    if (next === 'move_self') setMobileSheetOpen(false);
                    return next;
                  });
                }}
                onTriggerPhotoUpload={() => photoInputRef.current?.click()}
                onUpdateProfile={handleUpdateProfile}
                onCopyInviteLink={handleCopyInviteLink}
                copiedLink={copiedLink}
                onOpenOnboarding={() => setShowOnboardingModal(true)}
                onResetProfile={handleResetProfile}
                storageProtected={storageProtected}
                onGetSessionRecoveryKey={handleGetSessionRecoveryKey}
                onRestoreDeviceSession={handleRestoreDeviceSession}
                backgroundModeEnabled={backgroundModeEnabled}
                liveAudioSessionActive={liveAudioSessionActive}
                onToggleBackgroundMode={() => {
                  setBackgroundModeEnabled((prev) => {
                    const next = !prev;
                    if (next) {
                      void startLiveAudioKeepAlive();
                    }
                    return next;
                  });
                }}
                onActivateLiveKeepAlive={() => {
                  setBackgroundModeEnabled(true);
                  void startLiveAudioKeepAlive();
                }}
                wakeLockEnabled={wakeLockEnabled}
                wakeLockActive={wakeLockActive}
                wakeLockSupported={wakeLockSupported}
                onToggleWakeLock={() => setWakeLockEnabled((prev) => !prev)}
                notificationPermission={notificationPermission}
                onRequestNotifications={handleRequestBackgroundNotifications}
              />
            )}
          </div>

          {/* Quiet Creator Credit Footer */}
          <footer className="px-4 py-2 border-t border-slate-100 dark:border-slate-800/80 text-center text-[11px] text-slate-400 dark:text-slate-500 shrink-0">
            <span>Zonely</span>
            <span className="mx-1.5" aria-hidden="true">·</span>
            <span>
              created by{' '}
              <a
                href="https://instagram.com/ilhamm.18"
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 hover:underline transition-colors"
              >
                @ilhamm.18
              </a>
            </span>
          </footer>
        </aside>
      </main>

      {/* Mobile & Tablet Thumb-Zone Bottom Navigation Bar (< lg) */}
      <nav
        aria-label="Navigasi Mobile Zonely"
        className="lg:hidden h-[60px] shrink-0 z-40 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-5 items-center gap-1 px-1.5 transition-colors"
      >
        <button
          type="button"
          onClick={() => setMobileSheetOpen(false)}
          className={`min-h-[46px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/80 focus-visible:ring-inset ${
            !mobileSheetOpen
              ? 'text-indigo-600 dark:text-indigo-400 bg-indigo-50/80 dark:bg-indigo-500/15'
              : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <MapIcon className="w-5 h-5" />
          <span className="text-[10px] font-semibold leading-none">Peta</span>
        </button>

        <button
          type="button"
          onClick={() => handleOpenMobileTab('friends')}
          className={`min-h-[46px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/80 focus-visible:ring-inset ${
            mobileSheetOpen && activeTab === 'friends'
              ? 'text-indigo-600 dark:text-indigo-400 bg-indigo-50/80 dark:bg-indigo-500/15'
              : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <div className="relative">
            <Users className="w-5 h-5" />
            {incomingRequests.length > 0 ? (
              <span className="absolute -top-1.5 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[9px] font-bold flex items-center justify-center">
                {incomingRequests.length}
              </span>
            ) : (
              <span className="absolute -top-1.5 -right-2.5 text-[9px] font-mono font-bold text-slate-600 dark:text-slate-300">
                {connectedFriends.length}
              </span>
            )}
          </div>
          <span className="text-[10px] font-semibold leading-none">Teman</span>
        </button>

        <button
          type="button"
          onClick={() => handleOpenMobileTab('meetup')}
          className={`min-h-[46px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/80 focus-visible:ring-inset ${
            mobileSheetOpen && activeTab === 'meetup'
              ? 'text-indigo-600 dark:text-indigo-400 bg-indigo-50/80 dark:bg-indigo-500/15'
              : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <MapPin className="w-5 h-5" />
          <span className="text-[10px] font-semibold leading-none">Kumpul</span>
        </button>

        <button
          type="button"
          onClick={() => handleOpenMobileTab('chat')}
          className={`min-h-[46px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/80 focus-visible:ring-inset ${
            mobileSheetOpen && activeTab === 'chat'
              ? 'text-indigo-600 dark:text-indigo-400 bg-indigo-50/80 dark:bg-indigo-500/15'
              : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          <div className="relative">
            <MessageSquare className="w-5 h-5" />
            {totalUnreadDms > 0 && (
              <span className="absolute -top-1.5 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[9px] font-bold flex items-center justify-center">
                {totalUnreadDms}
              </span>
            )}
          </div>
          <span className="text-[10px] font-semibold leading-none">Chat</span>
        </button>

        <button
          type="button"
          onClick={() => handleOpenMobileTab('profile')}
          className={`min-h-[46px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/80 focus-visible:ring-inset ${
            mobileSheetOpen && activeTab === 'profile'
              ? 'text-indigo-600 dark:text-indigo-400 bg-indigo-50/80 dark:bg-indigo-500/15'
              : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          {selfMember.avatarPhotoUrl ? (
            <span
              className="w-5 h-5 rounded-full overflow-hidden flex items-center justify-center"
              style={{
                border: `1.5px solid ${
                  mobileSheetOpen && activeTab === 'profile'
                    ? '#4F46E5'
                    : selfMember.color || selfPreset.color
                }`,
              }}
            >
              <img
                src={selfMember.avatarPhotoUrl}
                alt={getDisplayName(selfMember.name)}
                className="w-full h-full object-cover"
              />
            </span>
          ) : (
            <User className="w-5 h-5" />
          )}
          <span className="text-[10px] font-semibold leading-none">Profil</span>
        </button>
      </nav>

      {/* Non-intrusive PWA Offline Connectivity Indicator */}
      <OfflineIndicator />
    </div>
  );
}
