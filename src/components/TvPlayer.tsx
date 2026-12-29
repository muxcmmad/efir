import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellRing,
  Check,
  Disc,
  Eye,
  EyeOff,
  Headphones,
  Maximize2,
  RefreshCw,
  Share2,
  Tv2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { formatTvTitle, STANDBY_VIDEO_PATH, TvItem } from '../types';
import {
  formatCountdownHMS,
  formatDurationShort,
  formatPremiereDateLabel,
  getCountdownParts,
  readReminderActive,
  shareBroadcastLink,
  subscribeReminderChanges,
  toggleReminderState,
} from '../lib/premiere';
import { AntiTobaccoAlcoholWarning } from './AntiTobaccoAlcoholWarning';

function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hrs > 0 ? `${String(hrs).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

interface TvPlayerProps {
  item: TvItem | null;
  nextItem?: TvItem | null;
  startsAt: number;
  endsAt: number;
  serverOffsetMs: number;
  viewerCount: number;
  channelName?: string;
  tickerEnabled?: boolean;
  tickerText?: string;
  tickerSpeedSec?: number;
  offlineTitle?: string;
  offlineMessage?: string;
  offlineImageUrl?: string;
  broadcastOffline?: boolean;
  premiereEnabled?: boolean;
  premiereTitle?: string;
  premiereStartsAt?: number;
  premiereItem?: TvItem | null;
  premierePreview?: boolean;
  onClosePremiere?: () => void;
  onRequestSync: () => void;
}

export const TvPlayer: React.FC<TvPlayerProps> = ({
  item,
  nextItem,
  startsAt,
  endsAt,
  serverOffsetMs,
  viewerCount,
  channelName = 'Efir TV',
  tickerEnabled = false,
  tickerText = '',
  tickerSpeedSec = 28,
  offlineTitle = 'Efir vaqtincha to‘xtatilgan',
  offlineMessage = 'Texnik ishlar olib borilmoqda. Tez orada jonli efir davom etadi.',
  offlineImageUrl = '',
  broadcastOffline = false,
  premiereEnabled = false,
  premiereTitle = '',
  premiereStartsAt = 0,
  premiereItem = null,
  premierePreview = false,
  onClosePremiere,
  onRequestSync,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [muted, setMuted] = useState(true);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [buffering, setBuffering] = useState(true);
  const [streamError, setStreamError] = useState('');
  const [retryCount, setRetryCount] = useState(0);
  const [shouldPreloadNext, setShouldPreloadNext] = useState(false);
  const [standbyVideoOk, setStandbyVideoOk] = useState(true);
  const [hideExtras, setHideExtras] = useState(false);

  // Premiere countdown state
  const [nowTickMs, setNowTickMs] = useState(() => Date.now() + serverOffsetMs);
  const [dismissedPremiereTs, setDismissedPremiereTs] = useState<number>(0);
  const [reminderActive, setReminderActive] = useState(() => readReminderActive(premiereStartsAt));
  const [copiedShare, setCopiedShare] = useState(false);
  const premiereSyncTriggeredRef = useRef<number>(0);

  // Anchor offset for live remuxed (MKV/AVI/TS) fragmented MP4 streams
  const [remuxStartSec, setRemuxStartSec] = useState(0);
  const remuxKeyRef = useRef<string>('');
  const autoRetryCountRef = useRef<number>(0);
  const autoRetryTimerRef = useRef<number | null>(null);
  const lastProgramKeyRef = useRef<string>('');

  const computeOffsetSec = (): number => {
    if (!item) return 0;
    const serverNow = Date.now() + serverOffsetMs;
    return Math.max(0, Math.min(item.durationSec, (serverNow - startsAt) / 1000));
  };

  // Keep reminder state synced across player and Teleprogramma
  useEffect(() => {
    setReminderActive(readReminderActive(premiereStartsAt));
    if (!premiereStartsAt) return;
    return subscribeReminderChanges(premiereStartsAt, setReminderActive);
  }, [premiereStartsAt]);

  // Countdown tick while premiere is enabled or previewed
  const showPremiereCheck = premierePreview || (Boolean(premiereEnabled) && premiereStartsAt > 0);
  useEffect(() => {
    if (!showPremiereCheck) return;
    setNowTickMs(Date.now() + serverOffsetMs);
    const id = window.setInterval(() => {
      const serverNow = Date.now() + serverOffsetMs;
      setNowTickMs(serverNow);
      if (
        !premierePreview &&
        premiereEnabled &&
        premiereStartsAt > 0 &&
        serverNow >= premiereStartsAt &&
        premiereSyncTriggeredRef.current !== premiereStartsAt
      ) {
        premiereSyncTriggeredRef.current = premiereStartsAt;
        if (reminderActive && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try {
            new Notification(channelName || 'Efir TV', {
              body: `${premiereTitle || premiereItem?.title || 'Premyera'} boshlandi!`,
            });
          } catch {
            // ignore notification errors
          }
        }
        onRequestSync();
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [
    showPremiereCheck,
    premierePreview,
    premiereEnabled,
    premiereStartsAt,
    premiereTitle,
    premiereItem?.title,
    reminderActive,
    channelName,
    serverOffsetMs,
    onRequestSync,
  ]);

  // Lock stream start offset whenever a new program starts or the user retries
  useEffect(() => {
    if (!item) return;
    const programKey = `${item.id}-${startsAt}`;
    if (lastProgramKeyRef.current !== programKey) {
      lastProgramKeyRef.current = programKey;
      autoRetryCountRef.current = 0;
    }
    const key = `${item.id}-${startsAt}-${retryCount}-${item.needsRemux ? 'remux' : 'direct'}`;
    if (remuxKeyRef.current !== key) {
      remuxKeyRef.current = key;
      const offset = computeOffsetSec();
      setRemuxStartSec(Math.floor(offset));
      setStreamError('');
      setBuffering(true);
    }
    setShouldPreloadNext(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id, item?.needsRemux, startsAt, retryCount]);

  useEffect(() => {
    return () => {
      if (autoRetryTimerRef.current !== null) {
        window.clearTimeout(autoRetryTimerRef.current);
      }
    };
  }, []);

  // Keep video locked tightly to the real 24-hour TV broadcast clock
  useEffect(() => {
    if (!item) return;

    const tick = () => {
      const serverNow = Date.now() + serverOffsetMs;
      const remainingSec = (endsAt - serverNow) / 1000;
      if (remainingSec <= 25 && remainingSec > 0 && nextItem && nextItem.id !== item.id && !nextItem.needsRemux) {
        setShouldPreloadNext(true);
      }
      if (serverNow >= endsAt - 150) {
        onRequestSync();
      }
      const target = computeOffsetSec();
      setElapsedSec(target);

      const video = videoRef.current;
      if (!video || video.readyState < 1) return;

      if (!item.needsRemux) {
        if (Math.abs(video.currentTime - target) > 2.2) {
          try {
            video.currentTime = target;
          } catch {
            // ignore transient seek errors
          }
        }
      }
      if (video.paused && !streamError) {
        video.play().catch(() => {});
      }
    };

    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id, item?.needsRemux, nextItem?.id, startsAt, endsAt, serverOffsetMs, onRequestSync, streamError]);

  const handleToggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    const nextMuted = !muted;
    video.muted = nextMuted;
    setMuted(nextMuted);
    if (!nextMuted && video.paused) {
      video.play().catch(() => {});
    }
  };

  const handleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else if (el.requestFullscreen) {
      el.requestFullscreen().catch(() => {});
    } else if (videoRef.current && 'webkitEnterFullscreen' in videoRef.current) {
      (videoRef.current as HTMLVideoElement & { webkitEnterFullscreen: () => void }).webkitEnterFullscreen();
    }
  };

  const handleManualRetry = () => {
    if (autoRetryTimerRef.current !== null) {
      window.clearTimeout(autoRetryTimerRef.current);
      autoRetryTimerRef.current = null;
    }
    autoRetryCountRef.current = 0;
    setStreamError('');
    setBuffering(true);
    setRetryCount((c) => c + 1);
    onRequestSync();
  };

  const cleanChannelName = channelName.trim() || 'Efir TV';
  const cleanTickerText = tickerText.trim();
  const showTicker = Boolean(tickerEnabled && cleanTickerText) && !hideExtras;

  // Determine whether the cinematic scheduled premiere screen should render
  const effectivePremiereTs =
    premiereStartsAt > 0
      ? premiereStartsAt
      : premierePreview
        ? nowTickMs + 3600_000
        : 0;
  const remainingPremiereMs = Math.max(0, effectivePremiereTs - nowTickMs);
  const canDismissPremiere = Boolean(onClosePremiere) || (Boolean(item) && !broadcastOffline);
  const isPremiereActive =
    (premierePreview || (Boolean(premiereEnabled) && premiereStartsAt > nowTickMs)) &&
    (premierePreview || !canDismissPremiere || dismissedPremiereTs !== premiereStartsAt);

  if (isPremiereActive) {
    const activeMovie = premiereItem || item;
    const rawTitle =
      premiereTitle.trim() ||
      activeMovie?.title ||
      'Yangi premyera';
    const formattedTitle = formatTvTitle(rawTitle);
    const dateLabel = formatPremiereDateLabel(effectivePremiereTs, nowTickMs);
    const parts = getCountdownParts(remainingPremiereMs);
    const coverBackdrop = activeMovie?.coverUrl || offlineImageUrl || '';
    const ageRating = activeMovie?.ageRating || '';

    const handleShareClick = async () => {
      const ok = await shareBroadcastLink(rawTitle, dateLabel);
      if (ok) {
        setCopiedShare(true);
        window.setTimeout(() => setCopiedShare(false), 2200);
      }
    };

    const handleReminderClick = async () => {
      const next = await toggleReminderState(premiereStartsAt, reminderActive);
      setReminderActive(next);
    };

    const tiles = [
      ...(parts.showDays ? [{ value: parts.days, label: 'Kun' }] : []),
      { value: parts.hours, label: 'Soat' },
      { value: parts.minutes, label: 'Daqiqa' },
      { value: parts.seconds, label: 'Soniya' },
    ];

    return (
      <div
        ref={containerRef}
        className="relative flex aspect-video w-full flex-col justify-between overflow-hidden rounded-xl bg-[#07090f] px-[4.2cqw] py-[3.1cqw] shadow-2xl shadow-black/60 [container-type:inline-size] select-none border border-white/[0.08]"
      >
        {/* Atmospheric Backdrop */}
        {coverBackdrop ? (
          <>
            <img
              src={coverBackdrop}
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full scale-105 object-cover opacity-25 blur-2xl"
            />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#07090f]/85 via-[#07090f]/75 to-[#07090f]/95" />
          </>
        ) : null}

        {/* Subtle Cinema Ambient Light Pools */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-[20%] left-1/2 h-[65%] w-[85%] -translate-x-1/2 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(245,158,11,0.16),rgba(99,102,241,0.08)_45%,transparent_75%)] blur-2xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-[28%] left-1/2 h-[55%] w-[75%] -translate-x-1/2 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(56,189,248,0.12),transparent_70%)] blur-2xl"
        />
        {/* Crisp top accent beam */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-amber-400/70 to-transparent"
        />

        {/* Top Broadcast Bar */}
        <div className="relative z-10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-[clamp(0.4rem,0.9cqw,0.85rem)] min-w-0">
            <span className="h-[clamp(0.4rem,0.72cqw,0.6rem)] w-[clamp(0.4rem,0.72cqw,0.6rem)] rounded-full bg-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.9)] animate-pulse shrink-0" />
            <span className="font-display text-[clamp(0.78rem,1.45cqw,1.3rem)] font-bold tracking-tight text-white truncate">
              {cleanChannelName}
            </span>
          </div>

          <div className="flex items-center gap-[clamp(0.5rem,1.2cqw,1.1rem)] shrink-0">
            <span className="text-[clamp(0.6rem,0.98cqw,0.88rem)] font-bold uppercase tracking-[0.2em] text-amber-300">
              Premyera
            </span>
            {ageRating && (
              <span className="text-[clamp(0.65rem,1.05cqw,0.92rem)] font-extrabold text-white/80">
                {ageRating}
              </span>
            )}
            <button
              type="button"
              onClick={handleFullscreen}
              aria-label="To‘liq ekran"
              title="To‘liq ekran"
              className="flex h-[clamp(1.7rem,2.6cqw,2.25rem)] w-[clamp(1.7rem,2.6cqw,2.25rem)] items-center justify-center rounded-lg border border-white/10 bg-white/[0.05] text-white/75 transition-colors hover:border-white/25 hover:text-white cursor-pointer"
            >
              <Maximize2 className="h-[46%] w-[46%]" />
            </button>
          </div>
        </div>

        {/* Center Stage: Title & Segmented Broadcast Countdown */}
        <div className="relative z-10 flex flex-col items-center text-center gap-[clamp(0.5rem,1.5cqw,1.35rem)] my-auto py-[1cqw]">
          {/* Glowing Broadcast Time Kicker */}
          <div className="inline-flex items-center gap-[clamp(0.35rem,0.75cqw,0.65rem)] text-[clamp(0.7rem,1.2cqw,1.05rem)] font-medium text-amber-200/95">
            <span className="relative flex h-[clamp(0.45rem,0.75cqw,0.6rem)] w-[clamp(0.45rem,0.75cqw,0.6rem)]">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" />
              <span className="relative inline-flex h-full w-full rounded-full bg-amber-400" />
            </span>
            <span className="tabular-nums font-semibold tracking-wide">{dateLabel}</span>
            {activeMovie && activeMovie.durationSec > 0 && (
              <>
                <span className="text-white/30" aria-hidden="true">·</span>
                <span className="text-slate-300 font-normal">
                  {formatDurationShort(activeMovie.durationSec)}
                </span>
              </>
            )}
          </div>

          <h2 className="max-w-[92%] truncate font-display text-[clamp(1.1rem,3.3cqw,2.85rem)] font-extrabold tracking-tight text-white drop-shadow-[0_4px_20px_rgba(0,0,0,0.85)]">
            {formattedTitle}
          </h2>

          {/* Segmented Glass Countdown Clock */}
          <div className="flex items-center justify-center gap-[clamp(0.4rem,1.3cqw,1.15rem)] pt-[0.3cqw]">
            {tiles.map((tile, idx) => (
              <React.Fragment key={tile.label}>
                <div className="relative flex min-w-[clamp(3.3rem,10.5cqw,7.6rem)] flex-col items-center justify-center overflow-hidden rounded-[clamp(0.55rem,1.35cqw,1.1rem)] border border-white/[0.12] bg-white/[0.045] px-[clamp(0.4rem,1.2cqw,1rem)] py-[clamp(0.45rem,1.25cqw,1.1rem)] backdrop-blur-md shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/30 to-transparent"
                  />
                  <span className="font-mono text-[clamp(1.6rem,5.4cqw,4.1rem)] font-bold leading-none tabular-nums bg-gradient-to-b from-white via-white to-amber-200 bg-clip-text text-transparent">
                    {tile.value}
                  </span>
                  <span className="mt-[clamp(0.2rem,0.55cqw,0.45rem)] text-[clamp(0.5rem,0.82cqw,0.72rem)] font-semibold uppercase tracking-[0.2em] text-slate-400">
                    {tile.label}
                  </span>
                </div>
                {idx < tiles.length - 1 && (
                  <span
                    aria-hidden="true"
                    className="font-mono text-[clamp(1.3rem,4cqw,3rem)] font-bold text-amber-400/70 pb-[clamp(0.6rem,1.5cqw,1.25rem)] animate-pulse"
                  >
                    :
                  </span>
                )}
              </React.Fragment>
            ))}
          </div>
        </div>

        {/* Bottom Action Controls: Ogohlantirish & Uzatish */}
        <div className="relative z-10 flex items-center justify-center gap-[clamp(0.6rem,1.5cqw,1.15rem)]">
          <button
            type="button"
            onClick={handleReminderClick}
            className={`inline-flex min-h-[clamp(2.2rem,3.6cqw,2.85rem)] items-center justify-center gap-[clamp(0.35rem,0.65cqw,0.55rem)] rounded-xl px-[clamp(0.85rem,2cqw,1.65rem)] text-[clamp(0.68rem,1.12cqw,0.92rem)] font-semibold transition-all cursor-pointer whitespace-nowrap ${
              reminderActive
                ? 'bg-amber-400 text-slate-950 shadow-[0_0_24px_rgba(251,191,36,0.42)] hover:bg-amber-300'
                : 'border border-white/15 bg-white/[0.07] text-white hover:border-amber-400/50 hover:bg-white/[0.12]'
            }`}
          >
            {reminderActive ? (
              <BellRing className="h-[clamp(0.85rem,1.35cqw,1.1rem)] w-[clamp(0.85rem,1.35cqw,1.1rem)]" />
            ) : (
              <Bell className="h-[clamp(0.85rem,1.35cqw,1.1rem)] w-[clamp(0.85rem,1.35cqw,1.1rem)]" />
            )}
            <span>{reminderActive ? 'Ogohlantirish yoqilgan' : 'Ogohlantirish'}</span>
          </button>

          <button
            type="button"
            onClick={handleShareClick}
            className="inline-flex min-h-[clamp(2.2rem,3.6cqw,2.85rem)] items-center justify-center gap-[clamp(0.35rem,0.65cqw,0.55rem)] rounded-xl border border-white/15 bg-white/[0.07] px-[clamp(0.85rem,2cqw,1.5rem)] text-[clamp(0.68rem,1.12cqw,0.92rem)] font-semibold text-white transition-colors hover:border-white/30 hover:bg-white/[0.12] cursor-pointer whitespace-nowrap"
          >
            {copiedShare ? (
              <Check className="h-[clamp(0.85rem,1.35cqw,1.1rem)] w-[clamp(0.85rem,1.35cqw,1.1rem)] text-emerald-400" />
            ) : (
              <Share2 className="h-[clamp(0.85rem,1.35cqw,1.1rem)] w-[clamp(0.85rem,1.35cqw,1.1rem)]" />
            )}
            <span>{copiedShare ? 'Nusxalandi' : 'Uzatish'}</span>
          </button>

          {canDismissPremiere && (
            <button
              type="button"
              onClick={() => {
                if (onClosePremiere) onClosePremiere();
                else setDismissedPremiereTs(premiereStartsAt);
              }}
              aria-label="Yopish"
              title="Yopish"
              className="inline-flex h-[clamp(2.2rem,3.6cqw,2.85rem)] w-[clamp(2.2rem,3.6cqw,2.85rem)] items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-slate-300 transition-colors hover:border-white/25 hover:text-white cursor-pointer"
            >
              <X className="h-[clamp(0.9rem,1.4cqw,1.15rem)] w-[clamp(0.9rem,1.4cqw,1.15rem)]" />
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!item || broadcastOffline) {
    return (
      <div
        ref={containerRef}
        className="relative flex aspect-video w-full flex-col items-center justify-center overflow-hidden rounded-xl bg-slate-950 text-center px-6 shadow-2xl shadow-black/40 border border-white/[0.06]"
      >
        {standbyVideoOk ? (
          <>
            <video
              src={STANDBY_VIDEO_PATH}
              autoPlay
              loop
              muted
              playsInline
              onError={() => setStandbyVideoOk(false)}
              className="absolute inset-0 h-full w-full object-cover"
            />
            <div className="absolute inset-0 bg-black/50" />
          </>
        ) : offlineImageUrl ? (
          <>
            <img
              src={offlineImageUrl}
              alt={offlineTitle}
              className="absolute inset-0 h-full w-full object-cover opacity-35"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/55 to-black/70" />
          </>
        ) : (
          <div className="absolute inset-0 bg-black" />
        )}

        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between px-4 py-3 text-xs">
          <span className="inline-flex items-center gap-2 font-display text-sm font-bold tracking-tight text-white/95 drop-shadow">
            <span className="inline-block h-2 w-2 rounded-full bg-slate-400" />
            <span>{cleanChannelName}</span>
          </span>
          <span className="text-[11px] font-medium text-slate-400">
            Efir uzilgan
          </span>
        </div>

        <div className="relative z-10 max-w-lg space-y-2.5">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-white/15 bg-white/10 text-white/80">
            <Tv2 className="h-5 w-5" aria-hidden="true" />
          </div>
          <h2 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-white">
            {offlineTitle || 'Efir vaqtincha to‘xtatilgan'}
          </h2>
          {offlineMessage && (
            <p className="text-xs sm:text-sm leading-relaxed text-slate-300">
              {offlineMessage}
            </p>
          )}
        </div>

        {showTicker && (
          <div className="efir-ticker-container absolute inset-x-0 bottom-0 z-10 h-7 overflow-hidden border-t border-white/10 bg-black/75 backdrop-blur-sm flex items-center">
            <div
              className="efir-ticker-track text-[11px] font-medium text-white/90"
              style={{ '--ticker-duration': `${Math.max(12, Math.min(80, tickerSpeedSec))}s` } as React.CSSProperties}
            >
              <span className="whitespace-nowrap px-8">{cleanTickerText}</span>
              <span className="whitespace-nowrap px-8" aria-hidden="true">{cleanTickerText}</span>
              <span className="whitespace-nowrap px-8" aria-hidden="true">{cleanTickerText}</span>
              <span className="whitespace-nowrap px-8" aria-hidden="true">{cleanTickerText}</span>
            </div>
          </div>
        )}
      </div>
    );
  }

  const streamSrc = item.needsRemux
    ? `${item.videoUrl}?t=${remuxStartSec}&r=${retryCount}`
    : retryCount > 0
      ? `${item.videoUrl}?r=${retryCount}`
      : item.videoUrl;

  const progressPct =
    item.durationSec > 0 ? Math.min(100, (elapsedSec / item.durationSec) * 100) : 0;

  return (
    <div
      ref={containerRef}
      className="relative aspect-video w-full overflow-hidden rounded-xl bg-black shadow-2xl shadow-black/40 [container-type:inline-size]"
    >
      <video
        key={`${item.id}-${item.needsRemux ? 'remux' : 'direct'}-${remuxStartSec}-${retryCount}`}
        ref={videoRef}
        src={streamSrc}
        poster={item.coverUrl || undefined}
        autoPlay
        playsInline
        muted={muted}
        preload="auto"
        onLoadedMetadata={(e) => {
          if (!item.needsRemux) {
            const target = computeOffsetSec();
            try {
              e.currentTarget.currentTime = target;
            } catch {
              // ignore
            }
          }
          e.currentTarget.play().catch(() => {});
        }}
        onCanPlay={() => setBuffering(false)}
        onWaiting={() => setBuffering(true)}
        onPlaying={() => {
          autoRetryCountRef.current = 0;
          setBuffering(false);
          setStreamError('');
        }}
        onError={() => {
          if (autoRetryCountRef.current < 3) {
            autoRetryCountRef.current += 1;
            setBuffering(true);
            setStreamError('');
            if (autoRetryTimerRef.current !== null) {
              window.clearTimeout(autoRetryTimerRef.current);
            }
            autoRetryTimerRef.current = window.setTimeout(() => {
              autoRetryTimerRef.current = null;
              setRetryCount((c) => c + 1);
            }, 1400);
            return;
          }
          setBuffering(false);
          setStreamError('Video oqimini yuklab bo‘lmadi. Qaytadan urinib ko‘ring.');
        }}
        onEnded={() => onRequestSync()}
        className="h-full w-full object-contain bg-black"
      />

      {/* Silent preloader for upcoming native MP4/WebM movie */}
      {shouldPreloadNext && nextItem && nextItem.id !== item.id && !nextItem.needsRemux && (
        <video
          key={`preload-${nextItem.id}`}
          src={nextItem.videoUrl}
          preload="auto"
          muted
          playsInline
          aria-hidden="true"
          className="hidden"
        />
      )}

      {/* Broadcast Top TV Overlay — hidden when Clean TV Mode is active */}
      {!hideExtras && (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-between gap-[1.5cqw] bg-gradient-to-b from-black/80 via-black/35 to-transparent px-[2.6cqw] pt-[1.8cqw] pb-[4.5cqw]">
          <div className="flex flex-wrap items-center gap-[clamp(0.45rem,1.15cqw,1.25rem)] min-w-0">
            <span className="font-display text-[clamp(0.95rem,1.95cqw,2.15rem)] font-extrabold tracking-tight text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.9)]">
              {cleanChannelName}
            </span>
            <span className="inline-flex items-center gap-[clamp(0.3rem,0.5cqw,0.55rem)] rounded-[clamp(0.25rem,0.45cqw,0.5rem)] bg-red-600 px-[clamp(0.48rem,0.9cqw,1rem)] py-[clamp(0.16rem,0.3cqw,0.36rem)] text-[clamp(0.65rem,1.02cqw,1.15rem)] font-bold tracking-wide text-white shadow-lg">
              <span className="h-[clamp(0.35rem,0.55cqw,0.6rem)] w-[clamp(0.35rem,0.55cqw,0.6rem)] rounded-full bg-white animate-live-dot" />
              Jonli efir
            </span>
            {viewerCount > 0 && (
              <span className="inline-flex items-center gap-[clamp(0.25rem,0.45cqw,0.5rem)] font-mono text-[clamp(0.72rem,1.15cqw,1.28rem)] font-semibold text-white/95 tabular-nums drop-shadow-[0_2px_4px_rgba(0,0,0,0.9)]">
                <Eye className="h-[clamp(0.85rem,1.3cqw,1.45rem)] w-[clamp(0.85rem,1.3cqw,1.45rem)]" aria-hidden="true" />
                {viewerCount}
              </span>
            )}
          </div>

          <div className="flex items-center gap-[clamp(0.4rem,0.9cqw,1rem)] shrink-0">
            <span className="font-mono text-[clamp(0.72rem,1.18cqw,1.32rem)] font-medium text-white/90 tabular-nums drop-shadow-[0_2px_6px_rgba(0,0,0,0.9)]">
              {formatClock(elapsedSec)} / {formatClock(item.durationSec)}
            </span>
          </div>
        </div>
      )}

      {/* Subtle chip to re-open dismissed premiere countdown */}
      {!premierePreview &&
        premiereEnabled &&
        premiereStartsAt > nowTickMs &&
        dismissedPremiereTs === premiereStartsAt &&
        !hideExtras && (
          <button
            type="button"
            onClick={() => setDismissedPremiereTs(0)}
            className="absolute right-[2.6cqw] top-[clamp(3rem,6.5cqw,5.5rem)] z-20 inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-slate-950/85 px-2.5 py-1 text-[11px] font-semibold text-amber-200 backdrop-blur-sm hover:bg-slate-900 cursor-pointer"
          >
            <Bell className="h-3 w-3 text-amber-400" />
            <span className="tabular-nums">Premyera: {formatCountdownHMS(remainingPremiereMs)}</span>
          </button>
        )}

      {buffering && !streamError && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black">
          {standbyVideoOk && (
            <video
              src={STANDBY_VIDEO_PATH}
              autoPlay
              loop
              muted
              playsInline
              onError={() => setStandbyVideoOk(false)}
              className="absolute inset-0 h-full w-full object-cover opacity-90"
            />
          )}
          <div className="relative z-10 flex flex-col items-center gap-2">
            <div className="h-9 w-9 animate-spin rounded-full border-2 border-white/25 border-t-white" />
            <span className="text-[11px] font-medium text-white/90 drop-shadow">Efir yuklanmoqda...</span>
          </div>
        </div>
      )}

      {streamError && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 overflow-hidden bg-black px-5 text-center">
          {standbyVideoOk ? (
            <>
              <video
                src={STANDBY_VIDEO_PATH}
                autoPlay
                loop
                muted
                playsInline
                onError={() => setStandbyVideoOk(false)}
                className="absolute inset-0 h-full w-full object-cover"
              />
              <div className="absolute inset-0 bg-black/50" />
            </>
          ) : offlineImageUrl ? (
            <>
              <img
                src={offlineImageUrl}
                alt={offlineTitle}
                className="absolute inset-0 h-full w-full object-cover opacity-30"
              />
              <div className="absolute inset-0 bg-black/55" />
            </>
          ) : null}
          <div className="relative z-10 max-w-md space-y-2">
            <p className="font-display text-lg font-bold text-white drop-shadow">
              {offlineTitle || 'Efir vaqtincha uzildi'}
            </p>
            <p className="text-xs leading-relaxed text-slate-200 drop-shadow">
              {offlineMessage || streamError}
            </p>
            <div className="pt-1">
              <button
                type="button"
                onClick={handleManualRetry}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-semibold text-slate-950 hover:bg-slate-200 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Qayta urinish</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Ticker when enabled and extras visible */}
      {showTicker && (
        <div className="efir-ticker-container absolute inset-x-0 bottom-12 z-20 h-[clamp(1.85rem,2.6cqw,2.8rem)] overflow-hidden border-t border-white/10 bg-black/75 backdrop-blur-sm flex items-center">
          <div
            className="efir-ticker-track text-[clamp(0.72rem,1.05cqw,1.15rem)] font-medium text-white/95 tracking-wide"
            style={{ '--ticker-duration': `${Math.max(12, Math.min(80, tickerSpeedSec))}s` } as React.CSSProperties}
          >
            <span className="whitespace-nowrap px-8">{cleanTickerText}</span>
            <span className="whitespace-nowrap px-8" aria-hidden="true">{cleanTickerText}</span>
            <span className="whitespace-nowrap px-8" aria-hidden="true">{cleanTickerText}</span>
            <span className="whitespace-nowrap px-8" aria-hidden="true">{cleanTickerText}</span>
          </div>
        </div>
      )}

      {/* Broadcast Watermarks — hidden when Clean TV Mode is active */}
      {!hideExtras && (
        <div
          className={`pointer-events-none absolute inset-x-0 z-10 flex items-end justify-between gap-[2cqw] px-[2.8cqw] transition-all duration-300 ${
            showTicker
              ? 'bottom-[calc(3.25rem+clamp(1.85rem,2.6cqw,2.8rem)+1.4cqw)]'
              : 'bottom-[calc(3rem+1.7cqw)]'
          }`}
        >
          {/* Left: Broadcast movie title watermark */}
          <div className="max-w-[54%] truncate pb-[0.35cqw] font-display text-[clamp(1rem,2.35cqw,2.75rem)] font-bold text-white/95 drop-shadow-[0_3px_10px_rgba(0,0,0,0.95)] tracking-tight leading-tight">
            {formatTvTitle(item.title)}
          </div>

          {/* Right: Large age rating & anti-tobacco/alcohol warning bug */}
          <AntiTobaccoAlcoholWarning
            ageRating={item.ageRating || '12+'}
            scalable
          />
        </div>
      )}

      {/* Sleek Unified Bottom Control Bar */}
      <div className="absolute inset-x-0 bottom-0 z-20 flex h-12 items-center justify-between bg-[#14161f]/90 px-4 backdrop-blur-md border-t border-white/10 select-none">
        {/* Left: Volume icon & LIVE badge */}
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={handleToggleMute}
            aria-label={muted ? 'Ovozni yoqish' : "Ovozni o'chirish"}
            className="flex items-center justify-center text-white/90 hover:text-white transition-colors cursor-pointer"
          >
            {muted ? (
              <VolumeX className="h-5 w-5" />
            ) : (
              <Volume2 className="h-5 w-5" />
            )}
          </button>
          <span className="text-xs font-bold tracking-widest text-white">LIVE</span>
        </div>

        {/* Right: Audio, Sync, Hide/Show Overlays, and Fullscreen */}
        <div className="flex items-center gap-5 text-white/80">
          <button
            type="button"
            onClick={handleToggleMute}
            aria-label={muted ? 'Ovozni yoqish' : "Ovozni o'chirish"}
            title="Audio"
            className="flex items-center justify-center hover:text-white transition-colors cursor-pointer"
          >
            <Headphones className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={onRequestSync}
            aria-label="Jonli efirga sinxronlash"
            title="Jonli efirga sinxronlash"
            className="flex items-center justify-center hover:text-white transition-colors cursor-pointer"
          >
            <Disc className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => setHideExtras((prev) => !prev)}
            aria-label={hideExtras ? 'Yozuvlarni ko‘rsatish' : 'Ortiqcha yozuvlarni yashirish'}
            title={hideExtras ? 'Yozuvlarni ko‘rsatish' : 'Ortiqcha yozuvlarni yashirish'}
            className={`flex items-center justify-center transition-colors cursor-pointer ${
              hideExtras ? 'text-cyan-400 hover:text-cyan-300' : 'hover:text-white'
            }`}
          >
            {hideExtras ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
          </button>
          <button
            type="button"
            onClick={handleFullscreen}
            aria-label="To'liq ekran"
            title="To‘liq ekran"
            className="flex items-center justify-center hover:text-white transition-colors cursor-pointer"
          >
            <Maximize2 className="h-5 w-5" />
          </button>
        </div>

        {/* Passive live broadcast progress hairline */}
        <div className="absolute inset-x-0 bottom-0 h-0.5 w-full overflow-hidden bg-white/10">
          <div
            className="h-full bg-red-600 transition-[width] duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>
    </div>
  );
};
