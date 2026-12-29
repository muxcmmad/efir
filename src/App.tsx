import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellRing,
  Check,
  ChevronLeft,
  ChevronRight,
  Radio,
  Settings2,
  Share2,
  Tv,
  X,
} from 'lucide-react';
import { ManagementStudio } from './components/ManagementStudio';
import { InviteApprovalView } from './components/InviteApprovalView';
import { TvPlayer } from './components/TvPlayer';
import { formatTvTitle, TvStatePayload } from './types';
import {
  BrowserNotificationState,
  formatCountdownHMS,
  formatDurationShort,
  formatPremiereDateLabel,
  playPremiereChime,
  readReminderActive,
  sendBrowserNotification,
  shareBroadcastLink,
  subscribeNotificationStatus,
  subscribeReminderChanges,
  toggleReminderState,
} from './lib/premiere';

function parseInviteToken(pathname: string): string | null {
  const match = /^\/tasdiqlash\/([a-zA-Z0-9_-]{16,128})\/?$/.exec(pathname);
  return match ? match[1] : null;
}

function isBoshqaruvPath(pathname: string): boolean {
  return /^\/boshqaruv\/?$/.test(pathname);
}

function formatClockHM(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString('uz-UZ', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function formatClockHMS(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString('uz-UZ', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

export default function App() {
  const [inviteToken, setInviteToken] = useState<string | null>(() =>
    parseInviteToken(window.location.pathname)
  );
  const [tvState, setTvState] = useState<TvStatePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [expandedSlotKey, setExpandedSlotKey] = useState<string | null>(null);
  const [dayOffset, setDayOffset] = useState<number>(0);
  const [premiereReminderOn, setPremiereReminderOn] = useState(false);
  const [premiereShared, setPremiereShared] = useState(false);
  const [notifyToast, setNotifyToast] = useState<{
    message: string;
    tone: 'ok' | 'warn';
  } | null>(null);
  const notifiedPremiereRef = useRef<number>(0);

  // Owner panel state (Bearer token strictly in React memory)
  const [adminOpen, setAdminOpen] = useState<boolean>(() =>
    isBoshqaruvPath(window.location.pathname)
  );
  const [adminToken, setAdminToken] = useState<string | null>(null);

  const navigateTo = useCallback((path: '/' | '/boshqaruv') => {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setInviteToken(null);
    setAdminOpen(path === '/boshqaruv');
  }, []);

  useEffect(() => {
    const onPopState = () => {
      const nextInvite = parseInviteToken(window.location.pathname);
      setInviteToken(nextInvite);
      setAdminOpen(!nextInvite && isBoshqaruvPath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const serverOffsetRef = useRef<number>(0);
  const wsRef = useRef<WebSocket | null>(null);

  const applyServerState = useCallback((state: TvStatePayload) => {
    serverOffsetRef.current = state.serverTime - Date.now();
    setTvState(state);
    setLoading(false);
  }, []);

  const requestSync = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'ping' }));
      return;
    }
    fetch('/api/tv/state')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: TvStatePayload | null) => {
        if (data) applyServerState(data);
      })
      .catch(() => {});
  }, [applyServerState]);

  // Initial HTTP state fetch
  useEffect(() => {
    fetch('/api/tv/state')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: TvStatePayload | null) => {
        if (data) applyServerState(data);
        else setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [applyServerState]);

  // WebSocket live 24-hour sync
  useEffect(() => {
    let destroyed = false;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;

    const connect = () => {
      if (destroyed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (pingTimer) window.clearInterval(pingTimer);
        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 15000);
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg?.type === 'tv:state' && msg.state) {
            applyServerState(msg.state);
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        if (pingTimer) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!destroyed) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };

      ws.onerror = () => ws.close();
    };

    connect();
    return () => {
      destroyed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (pingTimer) window.clearInterval(pingTimer);
      wsRef.current?.close();
    };
  }, [applyServerState]);

  // Real broadcast digital clock tick
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now() + serverOffsetRef.current);
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const premiereStartsAt = tvState?.settings?.premiereStartsAt || 0;
  useEffect(() => {
    setPremiereReminderOn(readReminderActive(premiereStartsAt));
    if (!premiereStartsAt) return;
    return subscribeReminderChanges(premiereStartsAt, setPremiereReminderOn);
  }, [premiereStartsAt]);

  // Show inline feedback whenever browser notification permission / reminder changes
  useEffect(() => {
    let hideTimer: number | null = null;
    const unsub = subscribeNotificationStatus(({ message, permission }) => {
      const tone: 'ok' | 'warn' =
        permission === 'denied' || permission === 'unsupported' ? 'warn' : 'ok';
      setNotifyToast({ message, tone });
      if (hideTimer) window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => setNotifyToast(null), 5500);
    });
    return () => {
      unsub();
      if (hideTimer) window.clearTimeout(hideTimer);
    };
  }, []);

  // Authoritative real-time premiere notification + chime + live sync when countdown reaches 0
  useEffect(() => {
    const enabled = Boolean(tvState?.settings?.premiereEnabled);
    if (!enabled || !premiereStartsAt) return;
    if (notifiedPremiereRef.current === premiereStartsAt) return;

    const remainingMs = premiereStartsAt - (Date.now() + serverOffsetRef.current);
    const fire = () => {
      if (notifiedPremiereRef.current === premiereStartsAt) return;
      notifiedPremiereRef.current = premiereStartsAt;
      const ch = tvState?.settings?.channelName || 'Efir TV';
      const title =
        tvState?.settings?.premiereTitle?.trim() ||
        tvState?.premiereItem?.title ||
        'Premyera';

      if (readReminderActive(premiereStartsAt)) {
        const sent = sendBrowserNotification(
          `${ch} — Premyera boshlandi!`,
          `“${title}” hozir jonli efirda!`,
          { tag: `efir-live-${premiereStartsAt}`, requireInteraction: true }
        );
        playPremiereChime();
        setNotifyToast({
          message: sent
            ? `“${title}” premyerasi boshlandi! Bildirishnoma yuborildi.`
            : `“${title}” premyerasi hozir jonli efirda boshlandi!`,
          tone: 'ok',
        });
      }
      requestSync();
    };

    if (remainingMs <= 0) {
      fire();
      return;
    }

    const safeDelay = Math.min(remainingMs, 2_000_000_000);
    const timer = window.setTimeout(() => {
      if (Date.now() + serverOffsetRef.current >= premiereStartsAt) {
        fire();
      }
    }, safeDelay);
    return () => window.clearTimeout(timer);
  }, [
    tvState?.settings?.premiereEnabled,
    tvState?.settings?.premiereTitle,
    tvState?.settings?.channelName,
    tvState?.premiereItem?.title,
    premiereStartsAt,
    requestSync,
  ]);

  if (inviteToken) {
    return (
      <InviteApprovalView
        token={inviteToken}
        onGoHome={() => navigateTo('/')}
      />
    );
  }

  const current = tvState?.current || null;
  const premiereItem = tvState?.premiereItem || null;
  const schedule = tvState?.schedule || [];
  const broadcastSettings = tvState?.settings || {
    channelName: 'Efir TV',
    tickerEnabled: false,
    tickerText: '',
    tickerSpeedSec: 28,
    offlineTitle: 'Efir vaqtincha to‘xtatilgan',
    offlineMessage: 'Texnik ishlar olib borilmoqda. Tez orada jonli efir davom etadi.',
    offlineImageUrl: '',
    broadcastOffline: false,
    premiereEnabled: false,
    premiereTitle: '',
    premiereStartsAt: 0,
    premiereItemId: null,
  };

  if (adminOpen) {
    return (
      <ManagementStudio
        token={adminToken}
        onTokenChange={setAdminToken}
        playlist={tvState?.playlist || []}
        library={tvState?.library || tvState?.playlist || []}
        currentSlot={current}
        nextItem={schedule[1]?.item || null}
        viewerCount={tvState?.viewerCount || 0}
        serverOffsetMs={serverOffsetRef.current}
        settings={broadcastSettings}
        onRequestSync={requestSync}
        currentItemId={current?.item.id || null}
        onStateUpdated={applyServerState}
        onBackToTv={() => navigateTo('/')}
      />
    );
  }

  const isPremiereActive =
    Boolean(broadcastSettings.premiereEnabled) &&
    Boolean(broadcastSettings.premiereStartsAt) &&
    (broadcastSettings.premiereStartsAt || 0) > nowMs;

  const premiereMovie = premiereItem || current?.item || null;
  const premiereDisplayTitle =
    broadcastSettings.premiereTitle?.trim() ||
    premiereMovie?.title ||
    'Yangi premyera';
  const premiereRemainingMs = Math.max(0, (broadcastSettings.premiereStartsAt || 0) - nowMs);
  const premiereEndsAt =
    (broadcastSettings.premiereStartsAt || 0) + (premiereMovie?.durationSec || 0) * 1000;

  // Under-player shows ONLY movie title and age rating
  const bottomBarTitle = isPremiereActive
    ? premiereDisplayTitle
    : current?.item.title || premiereMovie?.title || '';
  const bottomBarAgeRating = isPremiereActive
    ? premiereMovie?.ageRating || '12+'
    : current?.item.ageRating || premiereMovie?.ageRating || '12+';

  // Detect single-video premiere day (so Teleprogramma doesn't repeat the same movie below)
  const uniqueScheduledIds = new Set((tvState?.playlist || []).map((it) => it.id));
  const isSingleVideoPremiere =
    isPremiereActive &&
    (uniqueScheduledIds.size === 0 ||
      (uniqueScheduledIds.size === 1 &&
        broadcastSettings.premiereItemId &&
        uniqueScheduledIds.has(broadcastSettings.premiereItemId)));

  const handleSidebarReminderToggle = async () => {
    const label = formatPremiereDateLabel(premiereStartsAt, nowMs);
    const result = await toggleReminderState(premiereStartsAt, premiereReminderOn, {
      title: premiereDisplayTitle,
      dateLabel: label,
      channelName: broadcastSettings.channelName || 'Efir TV',
    });
    setPremiereReminderOn(result.active);
    void (result.permission as BrowserNotificationState);
  };

  const handleSidebarShare = async () => {
    const label = formatPremiereDateLabel(premiereStartsAt, nowMs);
    const ok = await shareBroadcastLink(premiereDisplayTitle, label);
    if (ok) {
      setPremiereShared(true);
      window.setTimeout(() => setPremiereShared(false), 2200);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Minimal TV Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-slate-950/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-4">
            <span className="font-display text-xl font-bold tracking-tight text-white whitespace-nowrap">
              {broadcastSettings.channelName || 'Efir TV'}
            </span>
          </div>

          <div className="flex items-center gap-4">
            <span className="font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
              {formatClockHMS(nowMs)}
            </span>
            <button
              type="button"
              onClick={() => navigateTo('/boshqaruv')}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-3 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white cursor-pointer whitespace-nowrap"
            >
              <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Boshqaruv</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Television Screen + Teleprogramma */}
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-5 sm:px-6 sm:py-6">
        {notifyToast && (
          <div
            role="status"
            className={`mb-4 flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs font-medium shadow-lg ${
              notifyToast.tone === 'warn'
                ? 'border-amber-500/40 bg-amber-950/70 text-amber-100'
                : 'border-emerald-500/40 bg-emerald-950/70 text-emerald-100'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <BellRing className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="leading-snug">{notifyToast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setNotifyToast(null)}
              aria-label="Yopish"
              className="shrink-0 rounded p-1 hover:bg-white/10 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
        {loading ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-8 space-y-4">
              <div className="aspect-video w-full animate-pulse rounded-xl bg-slate-900" />
              <div className="h-7 w-1/2 animate-pulse rounded bg-slate-900" />
            </div>
            <div className="lg:col-span-4 h-[520px] animate-pulse rounded-xl bg-slate-900" />
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Live TV Broadcast / Premiere Countdown */}
            <section className="lg:col-span-8 space-y-4">
              <TvPlayer
                item={current?.item || null}
                nextItem={schedule[1]?.item || null}
                startsAt={current?.startsAt || 0}
                endsAt={current?.endsAt || 0}
                serverOffsetMs={serverOffsetRef.current}
                viewerCount={tvState?.viewerCount || 0}
                channelName={broadcastSettings.channelName}
                tickerEnabled={broadcastSettings.tickerEnabled}
                tickerText={broadcastSettings.tickerText}
                tickerSpeedSec={broadcastSettings.tickerSpeedSec}
                offlineTitle={broadcastSettings.offlineTitle}
                offlineMessage={broadcastSettings.offlineMessage}
                offlineImageUrl={broadcastSettings.offlineImageUrl}
                broadcastOffline={broadcastSettings.broadcastOffline}
                premiereEnabled={broadcastSettings.premiereEnabled}
                premiereTitle={broadcastSettings.premiereTitle}
                premiereStartsAt={broadcastSettings.premiereStartsAt}
                premiereItem={premiereItem}
                onRequestSync={requestSync}
              />

              {/* Strictly minimal under-player bar: movie title + age rating ONLY */}
              {bottomBarTitle && (
                <div className="flex items-center justify-between gap-3 px-1 pt-1">
                  <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white drop-shadow-sm min-w-0 truncate">
                    {formatTvTitle(bottomBarTitle)}
                  </h1>
                  <span className="shrink-0 rounded-md border border-white/20 bg-slate-900 px-3 py-1 font-sans text-sm sm:text-base font-extrabold text-white">
                    {bottomBarAgeRating}
                  </span>
                </div>
              )}
            </section>

            {/* Right Sidebar: Teleprogramma */}
            {(() => {
              const displayDate = new Date(nowMs + dayOffset * 86400000);
              const dateFormatted = `${String(displayDate.getDate()).padStart(2, '0')}.${String(displayDate.getMonth() + 1).padStart(2, '0')}.${displayDate.getFullYear()}`;
              const activeElapsed = current ? Math.max(0, Math.min(current.item.durationSec, (nowMs - current.startsAt) / 1000)) : 0;
              const activeProgressPct = current && current.item.durationSec > 0
                ? Math.min(100, (activeElapsed / current.item.durationSec) * 100)
                : 0;

              const premiereDate = isPremiereActive
                ? new Date(broadcastSettings.premiereStartsAt || 0)
                : null;
              const showPremiereOnSelectedDay =
                isPremiereActive &&
                premiereDate !== null &&
                premiereDate.getDate() === displayDate.getDate() &&
                premiereDate.getMonth() === displayDate.getMonth() &&
                premiereDate.getFullYear() === displayDate.getFullYear();

              return (
                <aside className="lg:col-span-4 flex flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-[#11141e]/90 backdrop-blur-sm lg:max-h-[calc(100vh-100px)] shadow-xl">
                  {/* Channel Branding & Date Picker Header */}
                  <div className="flex flex-col items-center justify-center p-4 border-b border-slate-800/80 bg-slate-950/60">
                    <div className="flex items-center gap-2 mb-0.5">
                      <div className="h-6 w-6 rounded-full bg-gradient-to-tr from-amber-500 to-red-600 flex items-center justify-center shadow-md shadow-red-950/40">
                        <Tv className="h-3 w-3 text-white" />
                      </div>
                      <span className="font-display text-base font-bold tracking-tight text-white">
                        {broadcastSettings.channelName || 'Efir TV'}
                      </span>
                    </div>
                    <span className="text-[11px] text-slate-400 font-medium">Teleprogramma</span>

                    {/* Date Picker Bar */}
                    <div className="mt-3 flex items-center justify-center gap-2 w-full max-w-[220px]">
                      <button
                        type="button"
                        onClick={() => setDayOffset((d) => d - 1)}
                        className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white transition-colors cursor-pointer"
                        aria-label="Oldingi kun"
                        title="Oldingi kun"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                      <div className="flex-1 py-1 px-3 rounded-full bg-slate-900 border border-slate-800 text-center text-xs font-mono font-medium text-slate-200">
                        {dateFormatted}
                      </div>
                      <button
                        type="button"
                        onClick={() => setDayOffset((d) => d + 1)}
                        className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white transition-colors cursor-pointer"
                        aria-label="Keyingi kun"
                        title="Keyingi kun"
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 p-2.5 space-y-2 overflow-y-auto">
                    {/* Glowing Premiere Broadcast Card */}
                    {showPremiereOnSelectedDay && (
                      <div className="relative overflow-hidden rounded-xl border border-amber-400/50 bg-gradient-to-br from-amber-500/[0.14] via-slate-900/95 to-indigo-950/70 p-3.5 shadow-[0_0_24px_rgba(245,158,11,0.16)]">
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-amber-400/80 to-transparent"
                        />

                        <div className="flex items-start gap-3">
                          {/* Glowing broadcast time column */}
                          <div className="flex flex-col items-center justify-center min-w-[54px] pt-0.5">
                            <span className="font-mono text-sm font-bold text-amber-300 tabular-nums drop-shadow-[0_0_10px_rgba(251,191,36,0.75)]">
                              {formatClockHM(premiereStartsAt)}
                            </span>
                            <span className="mt-1.5 relative flex h-2.5 w-2.5">
                              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-80" />
                              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.9)]" />
                            </span>
                          </div>

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center gap-2 text-[11px] font-semibold">
                              <span className="uppercase tracking-wider text-amber-300">Premyera</span>
                              <span className="text-white/25" aria-hidden="true">·</span>
                              <span className="font-mono text-slate-200 tabular-nums">
                                {formatCountdownHMS(premiereRemainingMs)}
                              </span>
                            </div>

                            <h3 className="text-sm font-bold text-white leading-snug line-clamp-2">
                              {premiereDisplayTitle}
                            </h3>

                            <div className="flex items-center gap-2 text-[11px] text-slate-300">
                              <span className="font-mono tabular-nums">
                                {formatClockHM(premiereStartsAt)}
                                {premiereMovie?.durationSec ? ` – ${formatClockHM(premiereEndsAt)}` : ''}
                              </span>
                              {premiereMovie?.ageRating && (
                                <>
                                  <span className="text-white/25" aria-hidden="true">·</span>
                                  <span className="font-bold text-white">{premiereMovie.ageRating}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Ogohlantirish & Uzatish actions */}
                        <div className="mt-3 flex items-center gap-2 pt-2.5 border-t border-white/10">
                          <button
                            type="button"
                            onClick={handleSidebarReminderToggle}
                            className={`flex-1 inline-flex h-8 items-center justify-center gap-1.5 rounded-lg text-[11px] font-semibold transition-all cursor-pointer ${
                              premiereReminderOn
                                ? 'bg-amber-400 text-slate-950 shadow-[0_0_14px_rgba(251,191,36,0.35)] hover:bg-amber-300'
                                : 'bg-white/[0.08] text-white hover:bg-white/[0.14]'
                            }`}
                          >
                            {premiereReminderOn ? (
                              <BellRing className="h-3.5 w-3.5" />
                            ) : (
                              <Bell className="h-3.5 w-3.5" />
                            )}
                            <span>{premiereReminderOn ? 'Yoqilgan' : 'Ogohlantirish'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={handleSidebarShare}
                            className="flex-1 inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-white/[0.08] text-[11px] font-semibold text-white transition-colors hover:bg-white/[0.14] cursor-pointer"
                          >
                            {premiereShared ? (
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Share2 className="h-3.5 w-3.5" />
                            )}
                            <span>{premiereShared ? 'Nusxalandi' : 'Uzatish'}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Regular schedule list */}
                    {isSingleVideoPremiere ? (
                      <p className="px-2 pt-2 pb-3 text-center text-[11px] text-slate-400 leading-relaxed">
                        {showPremiereOnSelectedDay
                          ? 'Premyera vaqti kelganda efir avtomatik boshlanadi.'
                          : `${formatPremiereDateLabel(premiereStartsAt, nowMs)} kuni premyera bo‘lib o‘tadi.`}
                      </p>
                    ) : schedule.length === 0 ? (
                      !showPremiereOnSelectedDay && (
                        <div className="px-4 py-12 text-center text-sm text-slate-500">
                          Hozircha ro‘yxat bo‘sh.
                        </div>
                      )
                    ) : (
                      <div className="space-y-1">
                        {schedule.map((slot) => {
                          const isLive =
                            dayOffset === 0 &&
                            slot.isCurrent &&
                            !broadcastSettings.broadcastOffline &&
                            !isPremiereActive;
                          const isPausedCurrent =
                            dayOffset === 0 &&
                            slot.isCurrent &&
                            (broadcastSettings.broadcastOffline || isPremiereActive);
                          const slotStart = slot.startsAt + dayOffset * 86400000;
                          const slotEnd = slot.endsAt + dayOffset * 86400000;
                          const expanded = expandedSlotKey === slot.slotKey;

                          if (isLive) {
                            return (
                              <div
                                key={slot.slotKey}
                                className="relative my-1 overflow-hidden rounded-lg border border-cyan-500/40 bg-[#0e3b5e]/90 text-white shadow-lg transition-all"
                              >
                                <button
                                  type="button"
                                  onClick={() => setExpandedSlotKey(expanded ? null : slot.slotKey)}
                                  className="w-full p-3 text-left cursor-pointer"
                                >
                                  <div className="flex items-center gap-3">
                                    <div className="flex flex-col items-center justify-center min-w-[50px]">
                                      <span className="font-mono text-xs font-bold text-cyan-200 tabular-nums">
                                        {formatClockHM(slotStart)}
                                      </span>
                                      <Radio className="h-3.5 w-3.5 text-cyan-300 mt-0.5 animate-pulse" />
                                    </div>
                                    <div className="min-w-0 flex-1">
                                      <h3 className="text-sm font-bold text-white line-clamp-2">
                                        {slot.item.title}
                                      </h3>
                                      <div className="flex items-center gap-2 mt-0.5 text-[11px] text-cyan-200/80">
                                        <span>Hozir efirda</span>
                                        {slot.item.ageRating && (
                                          <>
                                            <span className="text-cyan-200/40" aria-hidden="true">·</span>
                                            <span className="font-semibold text-cyan-100">
                                              {slot.item.ageRating}
                                            </span>
                                          </>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                  {expanded && slot.item.description && (
                                    <p className="mt-2 text-xs text-cyan-100/90 leading-relaxed pl-2 border-l border-cyan-400/40">
                                      {slot.item.description}
                                    </p>
                                  )}
                                </button>
                                {/* Live progress hairline */}
                                <div className="absolute inset-x-0 bottom-0 h-1 bg-cyan-950/80">
                                  <div
                                    className="h-full bg-cyan-400 transition-[width] duration-500"
                                    style={{ width: `${activeProgressPct}%` }}
                                  />
                                </div>
                              </div>
                            );
                          }

                          return (
                            <div key={slot.slotKey}>
                              <button
                                type="button"
                                onClick={() => setExpandedSlotKey(expanded ? null : slot.slotKey)}
                                className={`w-full flex items-center gap-3.5 py-2.5 px-3 text-left rounded-lg transition-colors hover:bg-slate-800/50 cursor-pointer ${
                                  isPausedCurrent ? 'opacity-65' : ''
                                }`}
                              >
                                <span className="font-mono text-xs text-slate-400 min-w-[50px] tabular-nums">
                                  {formatClockHM(slotStart)}
                                </span>
                                <span className="text-xs sm:text-sm font-medium text-slate-200 line-clamp-1 flex-1">
                                  {slot.item.title}
                                </span>
                                {isPausedCurrent && (
                                  <span className="text-[10px] text-amber-300/90 shrink-0">
                                    Kutilmoqda
                                  </span>
                                )}
                                {slot.item.ageRating && (
                                  <span className="text-[11px] font-semibold text-slate-400 shrink-0">
                                    {slot.item.ageRating}
                                  </span>
                                )}
                              </button>
                              {expanded && (
                                <div className="mx-3 mb-2 p-2.5 rounded-lg bg-slate-900/80 border border-slate-800 text-xs text-slate-300">
                                  <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                                    <span>Vaqti: {formatClockHM(slotStart)} – {formatClockHM(slotEnd)}</span>
                                    <span>Davomiyligi: {formatDurationShort(slot.item.durationSec)}</span>
                                  </div>
                                  {slot.item.description && (
                                    <p className="leading-relaxed mt-1">{slot.item.description}</p>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </aside>
              );
            })()}
          </div>
        )}
      </main>
    </div>
  );
}
