import React, { useState, useEffect } from 'react';
import {
  Camera,
  Check,
  Copy,
  Share2,
  RefreshCw,
  AtSign,
  Home,
  Activity,
  Crosshair,
  Radio,
  Snowflake,
  EyeOff,
  Sun,
  Moon,
  X,
  RotateCcw,
  User,
  Shield,
  SlidersHorizontal,
  Smartphone,
  ShieldCheck,
  KeyRound,
  Bell,
  Zap,
} from 'lucide-react';
import type { CircleMember, GhostMode } from '../types.ts';
import type { NotificationPermissionState } from '../utils/backgroundKeepAlive.ts';
import { AVATAR_PRESETS, getDisplayName, normalizeUsername } from '../constants.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';

export type ProfileSubSection = 'identity' | 'privacy' | 'settings';

const PIN_COLOR_SWATCHES = [
  { id: 'indigo', label: 'Indigo', hex: '#4F46E5' },
  { id: 'emerald', label: 'Zamrud', hex: '#10B981' },
  { id: 'amber', label: 'Amber', hex: '#F59E0B' },
  { id: 'rose', label: 'Mawar', hex: '#F43F5E' },
  { id: 'sky', label: 'Langit', hex: '#0EA5E9' },
  { id: 'violet', label: 'Ungu', hex: '#8B5CF6' },
];

interface ProfilePanelProps {
  selfMember: CircleMember;
  connectedFriendsCount: number;
  isDark: boolean;
  onToggleDark: (nextDark: boolean) => void;
  activeSection: ProfileSubSection;
  onSectionChange: (section: ProfileSubSection) => void;
  profileError: string | null;
  usernameFeedback: { ok: boolean; message: string } | null;
  onClaimUsername: (candidate: string) => void;
  onClearUsernameFeedback: () => void;
  photoError: string | null;
  gpsEnabled: boolean;
  gpsStatusMsg: string;
  onToggleGps: () => void;
  homeCoords: { lat: number; lng: number } | null;
  isNearSavedHome: boolean;
  onSetCurrentLocationAsHome: () => void;
  onClearHomeLocation: () => void;
  mapClickMode: 'none' | 'move_self' | 'set_waypoint';
  onToggleSimulateMove: () => void;
  onTriggerPhotoUpload: () => void;
  onUpdateProfile: (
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
  ) => void;
  onCopyInviteLink: () => void;
  copiedLink: boolean;
  onOpenOnboarding: () => void;
  onResetProfile: () => void;
  storageProtected: boolean;
  onGetSessionRecoveryKey: () => string;
  onRestoreDeviceSession: (rawKey: string) => { ok: boolean; message: string };
  backgroundModeEnabled: boolean;
  liveAudioSessionActive: boolean;
  onToggleBackgroundMode: () => void;
  onActivateLiveKeepAlive: () => void;
  wakeLockEnabled: boolean;
  wakeLockActive: boolean;
  wakeLockSupported: boolean;
  onToggleWakeLock: () => void;
  notificationPermission: NotificationPermissionState;
  onRequestNotifications: () => Promise<void>;
}

export default function ProfilePanel({
  selfMember,
  connectedFriendsCount,
  isDark,
  onToggleDark,
  activeSection,
  onSectionChange,
  profileError,
  usernameFeedback,
  onClaimUsername,
  onClearUsernameFeedback,
  photoError,
  gpsEnabled,
  gpsStatusMsg,
  onToggleGps,
  homeCoords,
  isNearSavedHome,
  onSetCurrentLocationAsHome,
  onClearHomeLocation,
  mapClickMode,
  onToggleSimulateMove,
  onTriggerPhotoUpload,
  onUpdateProfile,
  onCopyInviteLink,
  copiedLink,
  onOpenOnboarding,
  onResetProfile,
  storageProtected,
  onGetSessionRecoveryKey,
  onRestoreDeviceSession,
  backgroundModeEnabled,
  liveAudioSessionActive,
  onToggleBackgroundMode,
  onActivateLiveKeepAlive,
  wakeLockEnabled,
  wakeLockActive,
  wakeLockSupported,
  onToggleWakeLock,
  notificationPermission,
  onRequestNotifications,
}: ProfilePanelProps) {
  const [copiedUsername, setCopiedUsername] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [copiedRecoveryKey, setCopiedRecoveryKey] = useState(false);
  const [showRestoreBox, setShowRestoreBox] = useState(false);
  const [restoreInput, setRestoreInput] = useState('');
  const [restoreFeedback, setRestoreFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [usernameDraft, setUsernameDraft] = useState<string>(selfMember.username);
  const [usernameStatus, setUsernameStatus] = useState<{
    state: 'idle' | 'checking' | 'available' | 'unavailable';
    message?: string;
  }>({ state: 'idle' });

  // Sync draft when authoritative server username changes (e.g. claim succeeded, reset, or server sync)
  useEffect(() => {
    setUsernameDraft(selfMember.username);
  }, [selfMember.username]);

  const selfPreset = AVATAR_PRESETS.find((a) => a.id === selfMember.avatarId) || AVATAR_PRESETS[0];
  const displayName = getDisplayName(selfMember.name);

  // Live username availability check (debounced against server unique index)
  useEffect(() => {
    const clean = normalizeUsername(usernameDraft);
    if (!clean) {
      setUsernameStatus({ state: 'idle' });
      return;
    }
    if (clean === selfMember.username && clean.length >= 3) {
      setUsernameStatus({
        state: 'available',
        message: `@${clean} sedang aktif khusus untuk akunmu.`,
      });
      return;
    }
    if (clean.length < 3) {
      setUsernameStatus({
        state: 'unavailable',
        message: 'Username minimal 3 karakter (huruf kecil, angka, _ atau .).',
      });
      return;
    }

    let cancelled = false;
    setUsernameStatus({ state: 'checking', message: 'Memeriksa ketersediaan username...' });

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
            setUsernameStatus({
              state: 'available',
              message: `@${clean} tersedia! Klik Simpan untuk mengunci username ini.`,
            });
          } else {
            setUsernameStatus({
              state: 'unavailable',
              message:
                data?.reason ||
                `Username @${clean} sudah dipakai pengguna lain. Pilih username lain.`,
            });
          }
        })
        .catch(() => {
          if (!cancelled) setUsernameStatus({ state: 'idle' });
        });
    }, 280);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [usernameDraft, selfMember.username, selfMember.id]);

  const normalizedDraft = normalizeUsername(usernameDraft);
  const isUsernameDirty = normalizedDraft !== selfMember.username;
  const canSubmitUsername =
    isUsernameDirty &&
    (normalizedDraft === '' ||
      (normalizedDraft.length >= 3 && usernameStatus.state === 'available'));

  const handleUsernameFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmitUsername) return;
    onClaimUsername(normalizedDraft);
  };

  const handleCopyUsername = async () => {
    if (!selfMember.username) return;
    try {
      await navigator.clipboard.writeText(`@${selfMember.username}`);
      setCopiedUsername(true);
      setTimeout(() => setCopiedUsername(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const ghostLabel =
    selfMember.ghostMode === 'live'
      ? 'Lokasi Live'
      : selfMember.ghostMode === 'frozen'
        ? 'Lokasi Beku'
        : 'Mode Hantu';

  return (
    <div className="space-y-4">
      {/* Compact Profile Identity Summary Header */}
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex items-center gap-3.5">
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={onTriggerPhotoUpload}
            className="w-16 h-16 rounded-2xl overflow-hidden flex items-center justify-center bg-white dark:bg-slate-900 shadow-sm cursor-pointer transition-transform active:scale-95"
            style={{ border: `3px solid ${selfMember.color || selfPreset.color}` }}
            title="Unggah atau ganti foto profil"
          >
            {selfMember.avatarPhotoUrl ? (
              <img
                src={selfMember.avatarPhotoUrl}
                alt={displayName}
                className="w-full h-full object-cover"
              />
            ) : (
              <span className="text-3xl leading-none">{selfPreset.emoji}</span>
            )}
          </button>
          <button
            type="button"
            onClick={onTriggerPhotoUpload}
            className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white border-2 border-white dark:border-slate-900 flex items-center justify-center shadow cursor-pointer"
            title="Unggah foto profil"
            aria-label="Unggah foto profil"
          >
            <Camera className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="min-w-0 flex-1">
          <div className="text-base font-bold text-slate-900 dark:text-white truncate">
            {selfMember.name.trim() ? selfMember.name : 'Belum ada nama'}
          </div>
          <div className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate mt-0.5">
            {selfMember.username ? `@${selfMember.username}` : 'Username belum diatur'}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums truncate">
            <span>{connectedFriendsCount} Teman</span>
            <span aria-hidden="true"> · </span>
            <span>
              Baterai{' '}
              {selfMember.batteryLevel !== null
                ? `${selfMember.batteryLevel}%${selfMember.isCharging ? '⚡' : ''}`
                : 'N/A'}
            </span>
            <span aria-hidden="true"> · </span>
            <span
              className={
                selfMember.ghostMode === 'live'
                  ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                  : 'text-amber-600 dark:text-amber-400 font-semibold'
              }
            >
              {ghostLabel}
            </span>
          </div>
        </div>
      </div>

      {/* Sub-Navigation Segmented Control inside Profile Menu */}
      <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-xl">
        <button
          type="button"
          onClick={() => onSectionChange('identity')}
          className={`min-h-[38px] px-2 text-xs font-semibold rounded-lg flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
            activeSection === 'identity'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <User className="w-3.5 h-3.5 shrink-0" />
          <span>Identitas</span>
        </button>
        <button
          type="button"
          onClick={() => onSectionChange('privacy')}
          className={`min-h-[38px] px-2 text-xs font-semibold rounded-lg flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
            activeSection === 'privacy'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <Shield className="w-3.5 h-3.5 shrink-0" />
          <span>Privasi</span>
        </button>
        <button
          type="button"
          onClick={() => onSectionChange('settings')}
          className={`min-h-[38px] px-2 text-xs font-semibold rounded-lg flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
            activeSection === 'settings'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
          <span>Pengaturan</span>
        </button>
      </div>

      {/* SECTION 1: IDENTITAS, FOTO, USERNAME & AVATAR */}
      {activeSection === 'identity' && (
        <div className="space-y-4">
          {/* Edit Name, @username & Photo Controls */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Informasi Profil
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onTriggerPhotoUpload}
                  className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                >
                  {selfMember.avatarPhotoUrl ? 'Ganti Foto' : 'Unggah Foto'}
                </button>
                {selfMember.avatarPhotoUrl && (
                  <>
                    <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                      ·
                    </span>
                    <button
                      type="button"
                      onClick={() => onUpdateProfile({ avatarPhotoUrl: null })}
                      className="text-xs font-semibold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                    >
                      Hapus Foto
                    </button>
                  </>
                )}
              </div>
            </div>

            {photoError && (
              <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                {photoError}
              </p>
            )}

            <div className="space-y-1">
              <label
                htmlFor="profile-display-name"
                className="text-[11px] font-medium text-slate-600 dark:text-slate-400"
              >
                Nama Tampilan
              </label>
              <input
                id="profile-display-name"
                type="text"
                value={selfMember.name}
                onChange={(e) => onUpdateProfile({ name: e.target.value })}
                placeholder="Masukkan nama"
                maxLength={24}
                className="w-full h-11 px-3.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-indigo-600 dark:focus:border-indigo-400"
              />
            </div>

            <form onSubmit={handleUsernameFormSubmit} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="profile-username"
                  className="text-[11px] font-medium text-slate-600 dark:text-slate-400"
                >
                  Username Unik (1 username untuk 1 pengguna)
                </label>
                {selfMember.username && isUsernameDirty && (
                  <button
                    type="button"
                    onClick={() => {
                      setUsernameDraft(selfMember.username);
                      onClearUsernameFeedback();
                    }}
                    className="text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                  >
                    Batal
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <div className="relative flex-1 flex items-center">
                  <AtSign className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 pointer-events-none" />
                  <input
                    id="profile-username"
                    type="text"
                    value={usernameDraft}
                    onChange={(e) => {
                      setUsernameDraft(normalizeUsername(e.target.value));
                      onClearUsernameFeedback();
                    }}
                    placeholder="contoh: budi.santoso"
                    maxLength={20}
                    className={`w-full h-11 pl-9 pr-3 bg-white dark:bg-slate-900 border rounded-xl text-sm font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none transition-colors ${
                      usernameStatus.state === 'unavailable' ||
                      (usernameFeedback && !usernameFeedback.ok)
                        ? 'border-rose-500 dark:border-rose-400'
                        : isUsernameDirty && usernameStatus.state === 'available'
                          ? 'border-emerald-500 dark:border-emerald-400'
                          : 'border-slate-200 dark:border-slate-700 focus:border-indigo-600 dark:focus:border-indigo-400'
                    }`}
                  />
                </div>
                {isUsernameDirty ? (
                  <button
                    type="submit"
                    disabled={!canSubmitUsername}
                    className="h-11 px-3.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-45 disabled:cursor-not-allowed text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors shrink-0 cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    <span>Simpan</span>
                  </button>
                ) : (
                  selfMember.username && (
                    <button
                      type="button"
                      onClick={handleCopyUsername}
                      className="h-11 px-3 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors shrink-0 cursor-pointer"
                      title="Salin username"
                    >
                      {copiedUsername ? (
                        <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                      <span>{copiedUsername ? 'Tersalin' : 'Salin'}</span>
                    </button>
                  )
                )}
              </div>
              {usernameFeedback ? (
                <p
                  className={`text-[11px] font-medium ${
                    usernameFeedback.ok
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {usernameFeedback.message}
                </p>
              ) : profileError ? (
                <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                  {profileError}
                </p>
              ) : usernameStatus.state === 'checking' && usernameStatus.message ? (
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  {usernameStatus.message}
                </p>
              ) : usernameStatus.state === 'available' && usernameStatus.message ? (
                <p className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                  {usernameStatus.message}
                </p>
              ) : usernameStatus.state === 'unavailable' && usernameStatus.message ? (
                <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                  {usernameStatus.message}
                </p>
              ) : null}
            </form>
          </div>

          {/* Avatar Emoji & Pin Border Color */}
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-3">
            <div>
              <h3 className="text-xs font-bold text-slate-800 dark:text-slate-100 mb-2">
                Avatar Emoji
              </h3>
              <div className="grid grid-cols-6 gap-1.5">
                {AVATAR_PRESETS.map((preset) => {
                  const active = !selfMember.avatarPhotoUrl && selfMember.avatarId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() =>
                        onUpdateProfile({
                          avatarId: preset.id,
                          avatarPhotoUrl: null,
                          color: preset.color,
                        })
                      }
                      className={`h-11 rounded-xl flex items-center justify-center text-xl transition-all cursor-pointer ${
                        active
                          ? 'bg-white dark:bg-slate-900 shadow-sm ring-2 ring-indigo-600 dark:ring-indigo-400 scale-105'
                          : 'bg-slate-50 dark:bg-slate-800/60 hover:bg-white dark:hover:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80 opacity-80 hover:opacity-100'
                      }`}
                      title={`Pakai avatar ${preset.label}`}
                    >
                      {preset.emoji}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <h3 className="text-xs font-bold text-slate-800 dark:text-slate-100 mb-2">
                Warna Bingkai Pin di Peta
              </h3>
              <div className="flex items-center gap-2.5">
                {PIN_COLOR_SWATCHES.map((swatch) => {
                  const active = (selfMember.color || selfPreset.color).toLowerCase() === swatch.hex.toLowerCase();
                  return (
                    <button
                      key={swatch.id}
                      type="button"
                      onClick={() => onUpdateProfile({ color: swatch.hex })}
                      className={`w-9 h-9 rounded-full flex items-center justify-center transition-transform cursor-pointer ${
                        active ? 'scale-110 ring-2 ring-offset-2 ring-slate-900 dark:ring-white dark:ring-offset-slate-900' : 'hover:scale-105'
                      }`}
                      style={{ backgroundColor: swatch.hex }}
                      title={`Warna ${swatch.label}`}
                      aria-label={`Pilih warna bingkai ${swatch.label}`}
                    >
                      {active && <Check className="w-4 h-4 text-white" />}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Personal Invite Link (Username-based) */}
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
            <h3 className="text-xs font-bold text-slate-800 dark:text-slate-100">
              Tautan Undangan Teman
            </h3>

            <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 space-y-2.5">
              <button
                type="button"
                onClick={onCopyInviteLink}
                className="w-full h-10 px-3.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                {copiedLink ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Tautan Undangan Tersalin!</span>
                  </>
                ) : (
                  <>
                    <Share2 className="w-3.5 h-3.5" />
                    <span>Salin Tautan Tambah Teman Sekali Klik</span>
                  </>
                )}
              </button>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                Teman bisa langsung menambahkanmu lewat tautan ini atau dengan mencari{' '}
                <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                  {selfMember.username ? `@${selfMember.username}` : '@username-mu'}
                </span>
                .
              </p>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 2: PRIVASI GHOST MODE, STATUS OTOMATIS & LOKASI RUMAH */}
      {activeSection === 'privacy' && (
        <div className="space-y-4">
          {/* Auto-Detected Live Status & Home Anchor */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-bold text-slate-800 dark:text-slate-100">
              Status Otomatis & Lokasi Rumah
            </h3>
            <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5 min-w-0">
                  <Activity
                    className={`w-4 h-4 mt-0.5 shrink-0 ${
                      selfMember.speedKmh >= 6
                        ? 'text-indigo-600 dark:text-indigo-400'
                        : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {selfMember.statusText || 'Mendeteksi lokasi...'}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                      {Math.round(selfMember.speedKmh)} km/j · {gpsStatusMsg}
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={onSetCurrentLocationAsHome}
                  className={`flex-1 min-h-[40px] px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    isNearSavedHome
                      ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                      : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Home className="w-3.5 h-3.5" />
                  <span>{isNearSavedHome ? 'Titik Rumah Aktif' : 'Tandai Lokasi Ini Rumah'}</span>
                </button>
                {homeCoords && (
                  <button
                    type="button"
                    onClick={onClearHomeLocation}
                    className="min-h-[40px] px-3 bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/60 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 rounded-xl text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                    title="Hapus titik Rumah tersimpan"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Hapus</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={onToggleSimulateMove}
                className={`w-full min-h-[40px] px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  mapClickMode === 'move_self'
                    ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Crosshair className="w-3.5 h-3.5" />
                <span>
                  {mapClickMode === 'move_self'
                    ? 'Matikan Mode Ketuk Peta'
                    : 'Simulasi Pindah Lokasi di Peta'}
                </span>
              </button>
            </div>
          </div>

          {/* 3 Ghost Mode Options */}
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
            <div>
              <h3 className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Mode Privasi & Ghost Mode
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Atur bagaimana pin lokasimu tampil di peta teman yang terhubung.
              </p>
            </div>
            {(
              [
                {
                  mode: 'live' as GhostMode,
                  title: 'Lokasi Real-Time Presisi',
                  desc: 'Teman yang terhubung dapat melihat pergerakan dan status lokasimu secara langsung.',
                  icon: Radio,
                },
                {
                  mode: 'frozen' as GhostMode,
                  title: 'Bekukan Lokasi (Frozen Mode)',
                  desc: 'Pin kamu tetap terlihat di titik terakhir sebelum dibekukan dan tidak bergerak.',
                  icon: Snowflake,
                },
                {
                  mode: 'hidden' as GhostMode,
                  title: 'Mode Hantu (Sembunyikan Pin)',
                  desc: 'Pin lokasimu disembunyikan dari peta teman-temanmu sampai kamu mengaktifkannya kembali.',
                  icon: EyeOff,
                },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = selfMember.ghostMode === item.mode;
              return (
                <button
                  key={item.mode}
                  type="button"
                  onClick={() => onUpdateProfile({ ghostMode: item.mode })}
                  className={`w-full p-3.5 rounded-2xl border text-left transition-all flex items-start gap-3 cursor-pointer ${
                    active
                      ? 'border-indigo-600 dark:border-indigo-400 bg-indigo-50/40 dark:bg-indigo-950/50'
                      : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                      active
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="flex-1">
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      {item.title}
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 leading-relaxed">
                      {item.desc}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Explicit Revocable GPS Consent Switch */}
          <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                Izin Sensor GPS Perangkat
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Matikan kapan saja untuk menghentikan pembacaan geolokasi browser.
              </p>
            </div>
            <button
              type="button"
              onClick={onToggleGps}
              className={`min-h-[38px] px-3.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                gpsEnabled
                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                  : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-300 dark:hover:bg-slate-600'
              }`}
            >
              {gpsEnabled ? 'GPS Aktif' : 'GPS Dijeda'}
            </button>
          </div>
        </div>
      )}

      {/* SECTION 3: PENGATURAN TEMA, PERANGKAT & RESET */}
      {activeSection === 'settings' && (
        <div className="space-y-4">
          {/* Theme Segmented Control */}
          <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 space-y-2.5">
            <div>
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                Tampilan Tema Aplikasi & Peta
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Menyesuaikan warna Google Maps dan seluruh panel Zonely secara otomatis.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onToggleDark(false)}
                className={`min-h-[42px] px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 border transition-colors cursor-pointer ${
                  !isDark
                    ? 'bg-white text-slate-900 border-indigo-600 shadow-sm'
                    : 'bg-slate-900/50 text-slate-400 border-slate-700 hover:text-white'
                }`}
              >
                <Sun className="w-4 h-4 text-amber-500" />
                <span>Mode Terang</span>
              </button>
              <button
                type="button"
                onClick={() => onToggleDark(true)}
                className={`min-h-[42px] px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 border transition-colors cursor-pointer ${
                  isDark
                    ? 'bg-slate-900 text-white border-indigo-400 shadow-sm'
                    : 'bg-white/60 text-slate-600 border-slate-200 hover:text-slate-900'
                }`}
              >
                <Moon className="w-4 h-4 text-indigo-500 dark:text-indigo-400" />
                <span>Mode Gelap</span>
              </button>
            </div>
          </div>

          {/* PWA Web App Installation Card */}
          <PWAInstallButton variant="settings" />

          {/* Locked Permanent Device Session Persistence & Cross-Domain Recovery */}
          <div className="p-3.5 rounded-2xl border border-emerald-200/80 dark:border-emerald-900/70 bg-emerald-50/50 dark:bg-emerald-950/25 space-y-3">
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0 mt-0.5">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  Sesi Perangkat Tersimpan Selamanya
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                  Sesi perangkat
                  {selfMember.username ? (
                    <>
                      {' '}
                      (<span className="font-mono font-semibold">@{selfMember.username}</span>)
                    </>
                  ) : null}{' '}
                  disimpan permanen tanpa batas waktu di perangkat (penyimpanan lokal, IndexedDB,
                  cache vault, dan cookie perpanjangan otomatis) serta server
                  {storageProtected ? '.' : '.'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  try {
                    const key = onGetSessionRecoveryKey();
                    await navigator.clipboard.writeText(key);
                    setCopiedRecoveryKey(true);
                    setTimeout(() => setCopiedRecoveryKey(false), 2500);
                  } catch {
                    // ignore clipboard fallback
                  }
                }}
                className="flex-1 min-h-[40px] px-3 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                {copiedRecoveryKey ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>Kunci Sesi Tersalin!</span>
                  </>
                ) : (
                  <>
                    <KeyRound className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>Salin Kunci Pemulihan</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowRestoreBox((prev) => !prev);
                  setRestoreFeedback(null);
                }}
                className="min-h-[40px] px-3 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-xl transition-colors cursor-pointer"
              >
                {showRestoreBox ? 'Tutup' : 'Pulihkan Sesi'}
              </button>
            </div>

            {showRestoreBox && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const result = onRestoreDeviceSession(restoreInput);
                  setRestoreFeedback(result);
                  if (result.ok) {
                    setRestoreInput('');
                    setShowRestoreBox(false);
                  }
                }}
                className="space-y-2 pt-2 border-t border-emerald-200/70 dark:border-emerald-900/60"
              >
                <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                  Tempel kunci <span className="font-mono">ZN-...</span> dari browser/domain lama
                  untuk membawa profil, @username, dan daftar temanmu ke sini.
                </p>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={restoreInput}
                    onChange={(e) => {
                      setRestoreInput(e.target.value);
                      setRestoreFeedback(null);
                    }}
                    placeholder="Tempel kunci ZN-..."
                    className="flex-1 h-10 px-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-indigo-600 dark:focus:border-indigo-400"
                  />
                  <button
                    type="submit"
                    disabled={!restoreInput.trim()}
                    className="h-10 px-3.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl transition-colors shrink-0 cursor-pointer"
                  >
                    Terapkan
                  </button>
                </div>
                {restoreFeedback && (
                  <p
                    className={`text-[11px] font-medium ${
                      restoreFeedback.ok
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {restoreFeedback.message}
                  </p>
                )}
              </form>
            )}
          </div>

          {/* Device Setup & Reset */}
          <div className="space-y-2">
            <button
              type="button"
              onClick={onOpenOnboarding}
              className="w-full min-h-[44px] px-3.5 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center justify-between gap-2 transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>Buka Layar Pengaturan Awal Perangkat</span>
              </span>
            </button>

            <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    Reset Profil Lokal
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Kosongkan nama, username, foto profil, dan titik rumah tersimpan di perangkat ini.
                  </p>
                </div>
              </div>
              {!confirmReset ? (
                <button
                  type="button"
                  onClick={() => setConfirmReset(true)}
                  className="min-h-[38px] px-3.5 bg-slate-100 dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/60 text-slate-700 dark:text-slate-200 hover:text-rose-600 dark:hover:text-rose-400 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset Profil</span>
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onResetProfile();
                      setConfirmReset(false);
                    }}
                    className="flex-1 min-h-[38px] px-3 bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer"
                  >
                    Ya, Reset Sekarang
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmReset(false)}
                    className="flex-1 min-h-[38px] px-3 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-xl transition-colors cursor-pointer"
                  >
                    Batal
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Legal & End User Terms Notice */}
          <div className="space-y-2.5 pt-2.5 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-2.5">
              <span className="w-7 h-7 rounded-lg overflow-hidden bg-[#f5f4f0] border border-slate-200 dark:border-slate-700 shrink-0 flex items-center justify-center">
                <img
                  src="/assets/aistudio/zonely_61e8f985.webp"
                  alt="Logo Zonely"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover scale-[1.45]"
                />
              </span>
              <div className="min-w-0">
                <div className="text-xs font-bold text-slate-900 dark:text-white leading-tight">
                  Zonely
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight">
                  Berbagi Lokasi Real-Time Privat · created by{' '}
                  <a
                    href="https://instagram.com/ilhamm.18"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-slate-700 dark:text-slate-200 hover:text-indigo-600 dark:hover:text-indigo-400 hover:underline transition-colors"
                  >
                    @ilhamm.18
                  </a>
                </div>
              </div>
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              Data lokasi di Zonely bersifat sementara (ephemeral), hanya dibagikan kepada teman
            yang kamu setujui, dan tidak disimpan ke database permanen. Fitur peta menggunakan
            Google Maps Platform dan tunduk pada{' '}
            <a
              href="https://maps.google.com/help/terms_maps/?utm_campaign=gmp_mcp_codeassist_v1_aistudio"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-slate-800 dark:hover:text-slate-200"
            >
              Persyaratan Layanan Tambahan Pengguna Akhir Google Maps
            </a>{' '}
            serta{' '}
            <a
              href="https://policies.google.com/privacy?utm_campaign=gmp_mcp_codeassist_v1_aistudio"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-slate-800 dark:hover:text-slate-200"
            >
              Kebijakan Privasi Google
            </a>
            .
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
