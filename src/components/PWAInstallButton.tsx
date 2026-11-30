import React, { useState } from 'react';
import { Download, Smartphone, CheckCircle2, Share, PlusSquare, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';

interface PWAInstallButtonProps {
  variant?: 'settings' | 'banner';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ variant = 'settings' }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [dismissedBanner, setDismissedBanner] = useState(false);

  // Banner variant: auto-hide when installed, dismissed, or browser does not support prompt/iOS
  if (variant === 'banner') {
    if (isInstalled || dismissedBanner || (!isInstallable && !isIOS)) {
      return null;
    }

    return (
      <>
        <div className="p-3 rounded-2xl border border-indigo-200/80 dark:border-indigo-900/70 bg-indigo-50/60 dark:bg-indigo-950/35 flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-9 h-9 rounded-xl overflow-hidden bg-[#f5f4f0] border border-slate-200 dark:border-slate-700 shrink-0 flex items-center justify-center">
              <img
                src="/pwa-192x192.png"
                alt="Ikon Aplikasi Zonely"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                Pasang Aplikasi Zonely
              </div>
              <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                Akses layar penuh dari layar utama
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (isInstallable) {
                  void install();
                } else {
                  setShowGuideModal(true);
                }
              }}
              className="min-h-[38px] px-3 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Pasang</span>
            </button>
            <button
              type="button"
              onClick={() => setDismissedBanner(true)}
              className="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white flex items-center justify-center transition-colors cursor-pointer"
              aria-label="Tutup ajakan pasang aplikasi"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {showGuideModal && (
          <InstallGuideModal isIOS={isIOS} onClose={() => setShowGuideModal(false)} />
        )}
      </>
    );
  }

  // Settings variant: always accessible inside Profil -> Pengaturan
  return (
    <>
      <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 space-y-2.5">
        <div className="flex items-start gap-2.5">
          <span className="w-9 h-9 rounded-xl overflow-hidden bg-[#f5f4f0] border border-slate-200 dark:border-slate-700 shrink-0 flex items-center justify-center mt-0.5">
            <img
              src="/pwa-192x192.png"
              alt="Ikon Aplikasi Zonely"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-bold text-slate-900 dark:text-white">
              Aplikasi Web (PWA)
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
              {isInstalled
                ? 'Zonely sedang berjalan sebagai aplikasi mandiri di perangkatmu.'
                : 'Pasang Zonely ke layar utama HP atau komputer agar terbuka layar penuh tanpa bar browser dan lebih cepat.'}
            </p>
          </div>
        </div>

        {isInstalled ? (
          <div className="min-h-[40px] px-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/80 dark:border-emerald-900/70 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>Sudah Terpasang sebagai Aplikasi</span>
          </div>
        ) : isInstallable ? (
          <button
            type="button"
            onClick={() => void install()}
            className="w-full min-h-[42px] px-3.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors shadow-sm cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Pasang Zonely ke Layar Utama</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setShowGuideModal(true)}
            className="w-full min-h-[42px] px-3.5 bg-slate-900 dark:bg-white hover:bg-slate-800 dark:hover:bg-slate-100 text-white dark:text-slate-950 text-xs font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <Smartphone className="w-4 h-4" />
            <span>{isIOS ? 'Cara Pasang di iPhone / iPad' : 'Cara Pasang Aplikasi di Browser'}</span>
          </button>
        )}
      </div>

      {showGuideModal && (
        <InstallGuideModal isIOS={isIOS} onClose={() => setShowGuideModal(false)} />
      )}
    </>
  );
};

interface InstallGuideModalProps {
  isIOS: boolean;
  onClose: () => void;
}

const InstallGuideModal: React.FC<InstallGuideModalProps> = ({ isIOS, onClose }) => {
  return (
    <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full max-w-sm rounded-t-3xl sm:rounded-3xl bg-white dark:bg-slate-900 border-t sm:border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-2xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="w-10 h-10 rounded-xl overflow-hidden bg-[#f5f4f0] border border-slate-200 dark:border-slate-700 shrink-0">
              <img
                src="/pwa-192x192.png"
                alt="Logo Zonely"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </span>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {isIOS ? 'Pasang di iPhone / iPad' : 'Pasang Aplikasi Zonely'}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Buka Zonely langsung dari layar utama
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white transition-colors cursor-pointer"
            aria-label="Tutup panduan pasang"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {isIOS ? (
          <ol className="space-y-2.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            <li className="flex items-start gap-2.5">
              <Share className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
              <span>
                1. Ketuk tombol <strong>Bagikan (Share)</strong> di bilah bawah Safari.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <PlusSquare className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
              <span>
                2. Gulir ke bawah lalu pilih <strong>Tambahkan ke Layar Utama (Add to Home Screen)</strong>.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <span>
                3. Ketuk <strong>Tambah</strong> di pojok kanan atas untuk selesai.
              </span>
            </li>
          </ol>
        ) : (
          <ol className="space-y-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            <li>
              1. Buka menu browser (ikon titik tiga <strong>⋮</strong> di Chrome/Edge atau ikon
              pasang di bilah alamat).
            </li>
            <li>
              2. Pilih <strong>Tambahkan ke layar utama</strong> atau <strong>Pasang Zonely</strong>.
            </li>
            <li>3. Konfirmasi <strong>Pasang</strong> agar ikon Zonely muncul seperti aplikasi native.</li>
          </ol>
        )}

        <button
          type="button"
          onClick={onClose}
          className="w-full min-h-[42px] rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 transition-colors cursor-pointer"
        >
          Mengerti
        </button>
      </div>
    </div>
  );
};
