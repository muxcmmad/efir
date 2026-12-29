import React, { useEffect, useRef, useState } from 'react';
import {
  CalendarClock,
  Check,
  Film,
  ImagePlus,
  Minus,
  Pencil,
  Plus,
  Power,
  Radio,
  Trash2,
  X,
} from 'lucide-react';
import {
  AGE_RATING_OPTIONS,
  AgeRatingValue,
  BroadcastSettings,
  TvItem,
  TvStatePayload,
} from '../types';
import {
  formatDurationShort,
  formatPremiereDateLabel,
  formatRelativeCountdown,
} from '../lib/premiere';
import { TvPlayer } from './TvPlayer';

function toDatePart(ts: number): string {
  const d = new Date(ts > 0 ? ts : Date.now());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function toHourPart(ts: number): string {
  const d = new Date(ts > 0 ? ts : Date.now() + 3600_000);
  return String(d.getHours()).padStart(2, '0');
}

function toMinutePart(ts: number): string {
  const d = new Date(ts > 0 ? ts : Date.now() + 3600_000);
  return String(d.getMinutes()).padStart(2, '0');
}

function combineDateTimeParts(dateStr: string, hourStr: string, minStr: string): number {
  if (!dateStr) return 0;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return 0;
  const y = Number(match[1]);
  const mo = Number(match[2]) - 1;
  const d = Number(match[3]);
  const h = Math.max(0, Math.min(23, Number(hourStr) || 0));
  const mi = Math.max(0, Math.min(59, Number(minStr) || 0));
  const ts = new Date(y, mo, d, h, mi, 0, 0).getTime();
  return Number.isFinite(ts) && ts > 0 ? ts : 0;
}

function clampTwoDigit(val: string, max: number): string {
  const digits = val.replace(/\D/g, '').slice(0, 2);
  if (!digits) return '';
  const n = Math.min(max, Number(digits));
  return String(n);
}

function stepWrapped(current: string, delta: number, max: number): string {
  const n = Number(current) || 0;
  const next = (n + delta + (max + 1)) % (max + 1);
  return String(next).padStart(2, '0');
}

type PreviewMode = 'live' | 'premiere' | 'offline';
type DateChoiceMode = 'today' | 'tomorrow' | 'custom';

interface LiveBroadcastTabProps {
  token: string;
  currentSlot: {
    item: TvItem;
    startsAt: number;
    endsAt: number;
    offsetSec: number;
  } | null;
  nextItem: TvItem | null;
  library: TvItem[];
  viewerCount: number;
  serverOffsetMs: number;
  settings: BroadcastSettings;
  onRequestSync: () => void;
  onStateUpdated: (next: TvStatePayload) => void;
  onShowNotice: (msg: string) => void;
  onShowError: (msg: string) => void;
}

export const LiveBroadcastTab: React.FC<LiveBroadcastTabProps> = ({
  token,
  currentSlot,
  nextItem,
  library,
  viewerCount,
  serverOffsetMs,
  settings,
  onRequestSync,
  onStateUpdated,
  onShowNotice,
  onShowError,
}) => {
  const [channelName, setChannelName] = useState(settings.channelName || 'Efir TV');
  const [tickerEnabled, setTickerEnabled] = useState(Boolean(settings.tickerEnabled));
  const [tickerText, setTickerText] = useState(settings.tickerText || '');
  const [tickerSpeedSec, setTickerSpeedSec] = useState(settings.tickerSpeedSec || 28);
  const [offlineTitle, setOfflineTitle] = useState(
    settings.offlineTitle || 'Efir vaqtincha to‘xtatilgan'
  );
  const [offlineMessage, setOfflineMessage] = useState(settings.offlineMessage || '');
  const [offlineImageFile, setOfflineImageFile] = useState<File | null>(null);
  const [offlineImagePreview, setOfflineImagePreview] = useState<string>(
    settings.offlineImageUrl || ''
  );
  const [clearOfflineImage, setClearOfflineImage] = useState(false);

  // Split intuitive premiere date/time controls
  const initialPremiereTs =
    settings.premiereStartsAt && settings.premiereStartsAt > 0
      ? settings.premiereStartsAt
      : 0;
  const [premiereEnabled, setPremiereEnabled] = useState(Boolean(settings.premiereEnabled));
  const [premiereTitle, setPremiereTitle] = useState(settings.premiereTitle || '');
  const [premiereItemId, setPremiereItemId] = useState<string>(settings.premiereItemId || '');
  const [premiereDatePart, setPremiereDatePart] = useState<string>(() =>
    toDatePart(initialPremiereTs)
  );
  const [premiereHourPart, setPremiereHourPart] = useState<string>(() =>
    toHourPart(initialPremiereTs)
  );
  const [premiereMinutePart, setPremiereMinutePart] = useState<string>(() =>
    toMinutePart(initialPremiereTs)
  );
  const [showCustomTitle, setShowCustomTitle] = useState(() => {
    const t = (settings.premiereTitle || '').trim();
    if (!t) return false;
    const match = library.find((it) => it.id === settings.premiereItemId);
    return !match || match.title !== t;
  });
  const [dateChoice, setDateChoice] = useState<DateChoiceMode>(() => {
    const nowStr = toDatePart(Date.now());
    const tomStr = toDatePart(Date.now() + 86400000);
    const curStr = toDatePart(initialPremiereTs);
    if (curStr === nowStr) return 'today';
    if (curStr === tomStr) return 'tomorrow';
    return 'custom';
  });
  const [nowRefMs, setNowRefMs] = useState(() => Date.now() + serverOffsetMs);

  const [previewMode, setPreviewMode] = useState<PreviewMode>(
    settings.premiereEnabled && (settings.premiereStartsAt || 0) > Date.now()
      ? 'premiere'
      : settings.broadcastOffline
        ? 'offline'
        : 'live'
  );
  const [saving, setSaving] = useState(false);
  const [powerBusy, setPowerBusy] = useState(false);
  const [ageBusy, setAgeBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const minuteInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowRefMs(Date.now() + serverOffsetMs), 10000);
    return () => window.clearInterval(id);
  }, [serverOffsetMs]);

  // Sync draft form fields when server settings arrive or update externally
  useEffect(() => {
    setChannelName(settings.channelName || 'Efir TV');
    setTickerEnabled(Boolean(settings.tickerEnabled));
    setTickerText(settings.tickerText || '');
    setTickerSpeedSec(settings.tickerSpeedSec || 28);
    setOfflineTitle(settings.offlineTitle || 'Efir vaqtincha to‘xtatilgan');
    setOfflineMessage(settings.offlineMessage || '');
    setPremiereEnabled(Boolean(settings.premiereEnabled));
    setPremiereTitle(settings.premiereTitle || '');
    setPremiereItemId(settings.premiereItemId || '');
    if (settings.premiereStartsAt && settings.premiereStartsAt > 0) {
      setPremiereDatePart(toDatePart(settings.premiereStartsAt));
      setPremiereHourPart(toHourPart(settings.premiereStartsAt));
      setPremiereMinutePart(toMinutePart(settings.premiereStartsAt));
    }
    if (!offlineImageFile) {
      setOfflineImagePreview(settings.offlineImageUrl || '');
      setClearOfflineImage(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    settings.channelName,
    settings.tickerEnabled,
    settings.tickerText,
    settings.tickerSpeedSec,
    settings.offlineTitle,
    settings.offlineMessage,
    settings.offlineImageUrl,
    settings.premiereEnabled,
    settings.premiereTitle,
    settings.premiereItemId,
    settings.premiereStartsAt,
  ]);

  useEffect(() => {
    if (!offlineImageFile) return;
    const url = URL.createObjectURL(offlineImageFile);
    setOfflineImagePreview(url);
    return () => URL.revokeObjectURL(url);
  }, [offlineImageFile]);

  const draftPremiereTs = combineDateTimeParts(
    premiereDatePart,
    premiereHourPart,
    premiereMinutePart
  );
  const selectedPremiereMovie = library.find((it) => it.id === premiereItemId) || null;
  const isPremiereInFuture = draftPremiereTs > nowRefMs;

  const applyTimestampPreset = (targetTs: number) => {
    const nextDate = toDatePart(targetTs);
    setPremiereDatePart(nextDate);
    setPremiereHourPart(toHourPart(targetTs));
    setPremiereMinutePart(toMinutePart(targetTs));
    if (nextDate === toDatePart(Date.now())) setDateChoice('today');
    else if (nextDate === toDatePart(Date.now() + 86400000)) setDateChoice('tomorrow');
    else setDateChoice('custom');
    setPremiereEnabled(true);
    setPreviewMode('premiere');
  };

  const handleSetDayPreset = (mode: DateChoiceMode) => {
    setDateChoice(mode);
    if (mode === 'today') {
      setPremiereDatePart(toDatePart(Date.now()));
    } else if (mode === 'tomorrow') {
      setPremiereDatePart(toDatePart(Date.now() + 86400000));
    }
  };

  const handleSelectPremiereMovie = (item: TvItem) => {
    const prevMovie = library.find((it) => it.id === premiereItemId);
    setPremiereItemId(item.id);
    if (!premiereTitle.trim() || (prevMovie && premiereTitle.trim() === prevMovie.title)) {
      setPremiereTitle(item.title);
    }
    setPreviewMode('premiere');
  };

  const handleClearPremiere = () => {
    setPremiereEnabled(false);
    setPremiereTitle('');
    setPremiereItemId('');
    setShowCustomTitle(false);
    setDateChoice('today');
    setPremiereDatePart(toDatePart(Date.now()));
    if (previewMode === 'premiere') setPreviewMode('live');
  };

  const handleSelectOfflineImage = (file?: File | null) => {
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      onShowError('Faqat JPG, PNG yoki WebP rasm tanlang.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      onShowError('Rasm hajmi 10 MB dan oshmasligi kerak.');
      return;
    }
    setOfflineImageFile(file);
    setClearOfflineImage(false);
  };

  const handleRemoveOfflineImage = () => {
    setOfflineImageFile(null);
    setOfflineImagePreview('');
    setClearOfflineImage(true);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (premiereEnabled && draftPremiereTs <= Date.now()) {
      onShowError('Premyera uchun kelajakdagi sana va vaqtni tanlang.');
      return;
    }
    if (premiereEnabled && !premiereItemId && library.length > 0) {
      onShowError('Premyera uchun namoyish etiladigan videoni tanlang.');
      return;
    }

    setSaving(true);
    onShowError('');
    try {
      let res: Response;
      if (offlineImageFile) {
        const fd = new FormData();
        fd.append('channelName', channelName.trim() || 'Efir TV');
        fd.append('tickerEnabled', String(tickerEnabled));
        fd.append('tickerText', tickerText.trim());
        fd.append('tickerSpeedSec', String(tickerSpeedSec));
        fd.append('offlineTitle', offlineTitle.trim() || 'Efir vaqtincha to‘xtatilgan');
        fd.append('offlineMessage', offlineMessage.trim());
        fd.append('premiereEnabled', String(premiereEnabled));
        fd.append('premiereTitle', (premiereTitle.trim() || selectedPremiereMovie?.title || ''));
        fd.append('premiereStartsAt', String(premiereEnabled ? draftPremiereTs : 0));
        fd.append('premiereItemId', premiereItemId || '');
        fd.append('cover', offlineImageFile);
        res = await fetch('/api/tv/settings', {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}` },
          body: fd,
        });
      } else {
        res = await fetch('/api/tv/settings', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            channelName: channelName.trim() || 'Efir TV',
            tickerEnabled,
            tickerText: tickerText.trim(),
            tickerSpeedSec,
            offlineTitle: offlineTitle.trim() || 'Efir vaqtincha to‘xtatilgan',
            offlineMessage: offlineMessage.trim(),
            premiereEnabled,
            premiereTitle: premiereTitle.trim() || selectedPremiereMovie?.title || '',
            premiereStartsAt: premiereEnabled ? draftPremiereTs : draftPremiereTs,
            premiereItemId: premiereItemId || null,
            clearOfflineImage,
          }),
        });
      }
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.state) {
        setOfflineImageFile(null);
        setClearOfflineImage(false);
        onStateUpdated(data.state);
        onShowNotice(
          premiereEnabled
            ? `Premyera saqlandi: ${formatPremiereDateLabel(draftPremiereTs, Date.now())}`
            : 'Jonli efir sozlamalari saqlandi.'
        );
      } else {
        onShowError(data.error || 'Sozlamalarni saqlab bo‘lmadi.');
      }
    } catch {
      onShowError('Server bilan aloqa uzildi. Qaytadan urinib ko‘ring.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleLiveBroadcast = async () => {
    setPowerBusy(true);
    onShowError('');
    try {
      const nextOffline = !settings.broadcastOffline;
      const res = await fetch('/api/tv/settings', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ broadcastOffline: nextOffline }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.state) {
        onStateUpdated(data.state);
        setPreviewMode(nextOffline ? 'offline' : 'live');
        onShowNotice(
          nextOffline
            ? 'Efir vaqtincha uzilgan holatga o‘tkazildi.'
            : 'Jonli efir qayta yoqildi.'
        );
      } else {
        onShowError(data.error || 'Efir holatini o‘zgartirib bo‘lmadi.');
      }
    } catch {
      onShowError('Server bilan aloqa uzildi.');
    } finally {
      setPowerBusy(false);
    }
  };

  const handleSetCurrentAgeRating = async (rating: AgeRatingValue) => {
    if (!currentSlot) return;
    setAgeBusy(true);
    onShowError('');
    try {
      const res = await fetch(`/api/tv/items/${encodeURIComponent(currentSlot.item.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ ageRating: rating }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.state) {
        onStateUpdated(data.state);
        onShowNotice(
          rating
            ? `"${currentSlot.item.title}" uchun yosh belgisi yangilandi.`
            : `"${currentSlot.item.title}" yosh belgisi olib tashlandi.`
        );
      } else {
        onShowError(data.error || 'Yosh belgisini saqlab bo‘lmadi.');
      }
    } catch {
      onShowError('Server bilan aloqa uzildi.');
    } finally {
      setAgeBusy(false);
    }
  };

  const activeAge: AgeRatingValue = (currentSlot?.item.ageRating as AgeRatingValue) || '';
  const todayStr = toDatePart(nowRefMs);
  const tomorrowStr = toDatePart(nowRefMs + 86400000);

  const makeTodayTime = (hour: number, minute = 0) => {
    const d = new Date(nowRefMs);
    d.setHours(hour, minute, 0, 0);
    if (d.getTime() <= nowRefMs) d.setDate(d.getDate() + 1);
    return d.getTime();
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left: Live / Premiere / Offline Preview */}
      <section className="lg:col-span-7 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
              <Radio
                className={`h-4 w-4 ${
                  settings.premiereEnabled
                    ? 'text-amber-400'
                    : settings.broadcastOffline
                      ? 'text-slate-500'
                      : 'text-red-500'
                }`}
                aria-hidden="true"
              />
              <span>Efir ko‘rinishi</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              O‘zgarishlar darhol oynada ko‘rinadi; saqlagach tomoshabinlarda ham yangilanadi.
            </p>
          </div>

          <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setPreviewMode('live')}
              className={`h-7 rounded-md px-2.5 font-medium transition-colors cursor-pointer ${
                previewMode === 'live' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Jonli efir
            </button>
            <button
              type="button"
              onClick={() => setPreviewMode('premiere')}
              className={`h-7 rounded-md px-2.5 font-medium transition-colors cursor-pointer ${
                previewMode === 'premiere'
                  ? 'bg-amber-400 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Premyera
            </button>
            <button
              type="button"
              onClick={() => setPreviewMode('offline')}
              className={`h-7 rounded-md px-2.5 font-medium transition-colors cursor-pointer ${
                previewMode === 'offline' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Uzilgan ekran
            </button>
          </div>
        </div>

        <TvPlayer
          item={currentSlot?.item || null}
          nextItem={nextItem}
          startsAt={currentSlot?.startsAt || 0}
          endsAt={currentSlot?.endsAt || 0}
          serverOffsetMs={serverOffsetMs}
          viewerCount={viewerCount}
          channelName={channelName}
          tickerEnabled={tickerEnabled}
          tickerText={tickerText}
          tickerSpeedSec={tickerSpeedSec}
          offlineTitle={offlineTitle}
          offlineMessage={offlineMessage}
          offlineImageUrl={offlineImagePreview}
          broadcastOffline={
            previewMode === 'offline' || (previewMode !== 'premiere' && settings.broadcastOffline)
          }
          premiereEnabled={premiereEnabled}
          premiereTitle={premiereTitle}
          premiereStartsAt={draftPremiereTs}
          premiereItem={selectedPremiereMovie}
          premierePreview={previewMode === 'premiere'}
          onClosePremiere={() => setPreviewMode('live')}
          onRequestSync={onRequestSync}
        />

        {/* Broadcast Power Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-white">
              Holat:{' '}
              <span
                className={
                  settings.premiereEnabled && (settings.premiereStartsAt || 0) > nowRefMs
                    ? 'text-amber-400'
                    : settings.broadcastOffline
                      ? 'text-slate-400'
                      : 'text-emerald-400'
                }
              >
                {settings.premiereEnabled && (settings.premiereStartsAt || 0) > nowRefMs
                  ? `Premyera rejalashtirilgan (${formatPremiereDateLabel(settings.premiereStartsAt || 0, nowRefMs)})`
                  : settings.broadcastOffline
                    ? 'Efir vaqtincha uzilgan'
                    : 'Jonli efir ketmoqda'}
              </span>
            </p>
            <p className="text-[11px] text-slate-400">
              {settings.premiereEnabled && (settings.premiereStartsAt || 0) > nowRefMs
                ? 'Vaqt tugaganda tanlangan video avtomatik ravishda 00:00 dan boshlanadi.'
                : settings.broadcastOffline
                  ? 'Tomoshabinlarga hozir uzilgan ekran ko‘rsatilmoqda.'
                  : 'Hozir barcha tomoshabinlar jonli efirni tomosha qilmoqda.'}
            </p>
          </div>

          <button
            type="button"
            onClick={handleToggleLiveBroadcast}
            disabled={powerBusy}
            className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer ${
              settings.broadcastOffline
                ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                : 'border border-red-900/70 bg-red-950/50 text-red-200 hover:bg-red-950'
            }`}
          >
            <Power className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {settings.broadcastOffline ? 'Efirni yoqish' : 'Efirni vaqtincha uzish'}
            </span>
          </button>
        </div>

        {/* Quick Age Rating for Currently Playing Movie */}
        {currentSlot && (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3.5 space-y-2.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-xs font-semibold text-white">
                Hozirgi kino yosh belgisi
              </p>
              <span className="truncate text-[11px] text-slate-400 max-w-xs">
                {currentSlot.item.title}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {AGE_RATING_OPTIONS.map((opt) => {
                const selected = activeAge === opt.value;
                return (
                  <button
                    key={opt.value || 'none'}
                    type="button"
                    disabled={ageBusy}
                    onClick={() => handleSetCurrentAgeRating(opt.value)}
                    className={`h-8 rounded-lg border px-3 text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer ${
                      selected
                        ? 'border-white bg-white text-slate-950'
                        : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Right: Settings & Premiere Scheduler */}
      <form
        onSubmit={handleSaveSettings}
        className="lg:col-span-5 rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-5"
      >
        <div>
          <h3 className="font-display text-base font-bold text-white">Efir va premyera sozlamalari</h3>
          <p className="mt-0.5 text-xs text-slate-400">
            Video tanlang, vaqt belgilang va premyerani bitta tugma bilan ishga tushiring.
          </p>
        </div>

        {/* Channel Name */}
        <div className="space-y-1.5">
          <label htmlFor="channel-name-input" className="block text-xs font-semibold text-slate-200">
            Kanal nomi (tepada ko‘rinadi)
          </label>
          <input
            id="channel-name-input"
            type="text"
            maxLength={40}
            value={channelName}
            onChange={(e) => setChannelName(e.target.value)}
            placeholder="Masalan: Efir TV"
            className="h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white placeholder:text-slate-500 focus:border-slate-500 focus:outline-none"
          />
        </div>

        {/* Scheduled Premiere Section — Clean, Simple & Tactile */}
        <div className="relative overflow-hidden space-y-4 rounded-2xl border border-amber-400/30 bg-gradient-to-b from-amber-500/[0.06] via-slate-950/90 to-slate-950 p-4 shadow-[0_12px_36px_rgba(0,0,0,0.35)]">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-amber-400/70 to-transparent"
          />

          {/* Header + Switch */}
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-400/15 text-amber-300">
                <CalendarClock className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <p className="text-sm font-bold text-white leading-tight">Premyera</p>
                <p className="text-[11px] text-slate-400 leading-tight mt-0.5">
                  {premiereEnabled ? 'Taymer faol' : 'O‘chirilgan'}
                </p>
              </div>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={premiereEnabled}
              onClick={() => {
                const next = !premiereEnabled;
                setPremiereEnabled(next);
                if (next) {
                  if (!isPremiereInFuture) {
                    applyTimestampPreset(Date.now() + 30 * 60_000);
                  } else {
                    setPreviewMode('premiere');
                  }
                } else if (previewMode === 'premiere') {
                  setPreviewMode('live');
                }
              }}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                premiereEnabled ? 'bg-amber-400' : 'bg-slate-700'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-slate-950 shadow transition-transform ${
                  premiereEnabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {!premiereEnabled && premiereItemId && isPremiereInFuture && (
            <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200 border border-amber-500/20">
              Taymer ko‘rinishi uchun yuqoridagi kalitni yoqing.
            </p>
          )}

          {/* Video Picker */}
          <div className="space-y-1.5">
            {library.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-700 px-3 py-3 text-xs text-slate-500 text-center">
                Hali video yuklanmagan.
              </p>
            ) : (
              <div className="max-h-36 space-y-1.5 overflow-y-auto pr-0.5">
                {library.map((it) => {
                  const selected = premiereItemId === it.id;
                  return (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => handleSelectPremiereMovie(it)}
                      className={`flex w-full items-center gap-3 rounded-xl border px-2.5 py-2 text-left transition-all cursor-pointer ${
                        selected
                          ? 'border-amber-400/70 bg-amber-400/[0.1] shadow-[0_0_16px_rgba(251,191,36,0.08)]'
                          : 'border-white/[0.07] bg-slate-900/60 hover:border-white/20'
                      }`}
                    >
                      {it.coverUrl ? (
                        <img
                          src={it.coverUrl}
                          alt=""
                          className="h-9 w-14 shrink-0 rounded-lg object-cover bg-black"
                        />
                      ) : (
                        <div className="flex h-9 w-14 shrink-0 items-center justify-center rounded-lg bg-slate-800/90 text-slate-400">
                          <Film className="h-4 w-4" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-semibold text-white">
                          {it.title}
                        </p>
                        <div className="flex items-center gap-1.5 text-[10px] text-slate-400">
                          <span>{formatDurationShort(it.durationSec)}</span>
                          {it.ageRating && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-semibold text-slate-200">{it.ageRating}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                          selected
                            ? 'border-amber-400 bg-amber-400 text-slate-950'
                            : 'border-slate-700'
                        }`}
                      >
                        {selected && <Check className="h-3 w-3 stroke-[3]" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Collapsible Custom Title */}
            {showCustomTitle ? (
              <div className="flex items-center gap-2 pt-1">
                <input
                  id="premiere-title-input"
                  type="text"
                  maxLength={120}
                  value={premiereTitle}
                  onChange={(e) => setPremiereTitle(e.target.value)}
                  placeholder={selectedPremiereMovie?.title || 'Boshqa sarlavha yozing...'}
                  className="h-9 flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 text-xs text-white placeholder:text-slate-500 focus:border-amber-400/70 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    setPremiereTitle(selectedPremiereMovie?.title || '');
                    setShowCustomTitle(false);
                  }}
                  title="Yopish"
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-700 bg-slate-900 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setShowCustomTitle(true)}
                className="inline-flex items-center gap-1 px-1 pt-0.5 text-[11px] font-medium text-slate-400 hover:text-amber-200 cursor-pointer"
              >
                <Pencil className="h-3 w-3" />
                <span>Sarlavhani o‘zgartirish</span>
              </button>
            )}
          </div>

          {/* 3-Way Day Segmented Selector */}
          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-900/90 p-1 border border-white/[0.06]">
              {[
                { key: 'today' as DateChoiceMode, label: 'Bugun' },
                { key: 'tomorrow' as DateChoiceMode, label: 'Ertaga' },
                { key: 'custom' as DateChoiceMode, label: 'Boshqa sana' },
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => handleSetDayPreset(opt.key)}
                  className={`h-8 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    dateChoice === opt.key
                      ? 'bg-amber-400 text-slate-950 shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {dateChoice === 'custom' && (
              <input
                type="date"
                value={premiereDatePart}
                onChange={(e) => {
                  const val = e.target.value;
                  setPremiereDatePart(val);
                  if (val === todayStr) setDateChoice('today');
                  else if (val === tomorrowStr) setDateChoice('tomorrow');
                }}
                className="h-10 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 text-sm font-medium text-white focus:border-amber-400/70 focus:outline-none [color-scheme:dark]"
              />
            )}
          </div>

          {/* Clean Direct Digital Time Input (HH : MM) with − / + Steppers */}
          <div className="space-y-2">
            <div className="flex items-center justify-center gap-2 rounded-2xl border border-white/[0.08] bg-slate-900/75 px-3 py-3">
              {/* Hour stepper + direct input */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPremiereHourPart((h) => stepWrapped(h, -1, 23))}
                  aria-label="Soatni kamaytirish"
                  className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800/80 text-slate-300 hover:bg-slate-700 hover:text-white cursor-pointer"
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={2}
                  aria-label="Soat"
                  value={premiereHourPart}
                  onChange={(e) => {
                    const next = clampTwoDigit(e.target.value, 23);
                    setPremiereHourPart(next);
                    if (next.length === 2) {
                      minuteInputRef.current?.focus();
                      minuteInputRef.current?.select();
                    }
                  }}
                  onBlur={() =>
                    setPremiereHourPart((h) => (h ? h.padStart(2, '0') : '00'))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setPremiereHourPart((h) => stepWrapped(h, 1, 23));
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setPremiereHourPart((h) => stepWrapped(h, -1, 23));
                    }
                  }}
                  className="h-11 w-14 rounded-xl border border-white/10 bg-slate-950 text-center font-mono text-2xl font-bold text-white tabular-nums focus:border-amber-400 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setPremiereHourPart((h) => stepWrapped(h, 1, 23))}
                  aria-label="Soatni oshirish"
                  className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800/80 text-slate-300 hover:bg-slate-700 hover:text-white cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>

              <span className="font-mono text-2xl font-bold text-amber-400/80 px-0.5">:</span>

              {/* Minute stepper + direct input */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPremiereMinutePart((m) => stepWrapped(m, -1, 59))}
                  aria-label="Daqiqani kamaytirish"
                  className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800/80 text-slate-300 hover:bg-slate-700 hover:text-white cursor-pointer"
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <input
                  ref={minuteInputRef}
                  type="text"
                  inputMode="numeric"
                  maxLength={2}
                  aria-label="Daqiqa"
                  value={premiereMinutePart}
                  onChange={(e) => setPremiereMinutePart(clampTwoDigit(e.target.value, 59))}
                  onBlur={() =>
                    setPremiereMinutePart((m) => (m ? m.padStart(2, '0') : '00'))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setPremiereMinutePart((m) => stepWrapped(m, 1, 59));
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setPremiereMinutePart((m) => stepWrapped(m, -1, 59));
                    }
                  }}
                  className="h-11 w-14 rounded-xl border border-white/10 bg-slate-950 text-center font-mono text-2xl font-bold text-white tabular-nums focus:border-amber-400 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setPremiereMinutePart((m) => stepWrapped(m, 1, 59))}
                  aria-label="Daqiqani oshirish"
                  className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800/80 text-slate-300 hover:bg-slate-700 hover:text-white cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Minimal 4 quick shortcuts */}
            <div className="grid grid-cols-4 gap-1.5">
              {[
                { label: '+15 daq', getTs: () => Date.now() + 15 * 60_000 },
                { label: '+30 daq', getTs: () => Date.now() + 30 * 60_000 },
                { label: '20:00', getTs: () => makeTodayTime(20, 0) },
                { label: '21:00', getTs: () => makeTodayTime(21, 0) },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => applyTimestampPreset(preset.getTs())}
                  className="h-7 rounded-lg bg-slate-900/90 text-[11px] font-medium text-slate-300 border border-white/[0.06] transition-colors hover:border-amber-400/40 hover:text-amber-200 cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* Live Summary Strip */}
          {draftPremiereTs > 0 && (
            <div
              className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs ${
                isPremiereInFuture
                  ? 'bg-emerald-500/[0.08] text-emerald-300'
                  : 'bg-red-500/[0.1] text-red-300'
              }`}
            >
              <span className="font-semibold tabular-nums">
                {formatPremiereDateLabel(draftPremiereTs, nowRefMs)}
              </span>
              <span className="text-[11px] opacity-90">
                {isPremiereInFuture
                  ? formatRelativeCountdown(draftPremiereTs - nowRefMs)
                  : 'O‘tgan vaqt'}
              </span>
            </div>
          )}

          {/* Direct Action Footer inside Premiere Card */}
          <div className="flex items-center gap-2 pt-0.5">
            {(premiereEnabled || premiereItemId || premiereTitle) && (
              <button
                type="button"
                onClick={handleClearPremiere}
                className="inline-flex h-9 items-center justify-center rounded-xl border border-white/10 bg-slate-900 px-3 text-xs font-medium text-slate-300 hover:border-red-800 hover:text-red-300 cursor-pointer"
              >
                Tozalash
              </button>
            )}
            <button
              type="submit"
              disabled={saving}
              className={`flex-1 inline-flex h-9 items-center justify-center gap-1.5 rounded-xl text-xs font-bold transition-all disabled:opacity-60 cursor-pointer ${
                premiereEnabled
                  ? 'bg-amber-400 text-slate-950 shadow-[0_0_20px_rgba(251,191,36,0.28)] hover:bg-amber-300'
                  : 'bg-white text-slate-950 hover:bg-slate-200'
              }`}
            >
              <Check className="h-3.5 w-3.5 stroke-[2.5]" />
              <span>{saving ? 'Saqlanmoqda...' : 'Saqlash'}</span>
            </button>
          </div>
        </div>

        {/* Scrolling Ticker */}
        <div className="space-y-2.5 border-t border-slate-800 pt-4">
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="ticker-enabled-toggle" className="text-xs font-semibold text-slate-200">
              Pastki aylanib turadigan yozuv
            </label>
            <input
              id="ticker-enabled-toggle"
              type="checkbox"
              checked={tickerEnabled}
              onChange={(e) => setTickerEnabled(e.target.checked)}
              className="h-4 w-4 accent-white cursor-pointer"
            />
          </div>

          <textarea
            rows={2}
            maxLength={500}
            value={tickerText}
            onChange={(e) => setTickerText(e.target.value)}
            placeholder="Masalan: Bugun soat 21:00 da yangi premyera!"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-slate-500 focus:outline-none"
          />

          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-400">Aylanish tezligi:</span>
            <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-[11px]">
              {[
                { label: 'Sekin', sec: 42 },
                { label: 'O‘rtacha', sec: 28 },
                { label: 'Tez', sec: 18 },
              ].map((sp) => (
                <button
                  key={sp.sec}
                  type="button"
                  onClick={() => setTickerSpeedSec(sp.sec)}
                  className={`h-6 rounded-md px-2.5 font-medium transition-colors cursor-pointer ${
                    Math.abs(tickerSpeedSec - sp.sec) <= 5
                      ? 'bg-slate-700 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {sp.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Offline / Interrupted Screen */}
        <div className="space-y-3 border-t border-slate-800 pt-4">
          <h4 className="text-xs font-semibold text-slate-200">
            Jonli efir uzilganda chiqadigan ekran
          </h4>

          <div className="space-y-1.5">
            <label htmlFor="offline-title-input" className="block text-[11px] text-slate-400">
              Sarlavha
            </label>
            <input
              id="offline-title-input"
              type="text"
              maxLength={120}
              value={offlineTitle}
              onChange={(e) => setOfflineTitle(e.target.value)}
              placeholder="Efir vaqtincha to‘xtatilgan"
              className="h-9 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-xs text-white placeholder:text-slate-500 focus:border-slate-500 focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="offline-msg-input" className="block text-[11px] text-slate-400">
              Xabar matni
            </label>
            <textarea
              id="offline-msg-input"
              rows={2}
              maxLength={300}
              value={offlineMessage}
              onChange={(e) => setOfflineMessage(e.target.value)}
              placeholder="Texnik ishlar olib borilmoqda. Tez orada jonli efir davom etadi."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-slate-500 focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <span className="block text-[11px] text-slate-400">Fon rasmi (ixtiyoriy)</span>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => handleSelectOfflineImage(e.target.files?.[0])}
              className="hidden"
            />
            {offlineImagePreview ? (
              <div className="relative overflow-hidden rounded-lg border border-slate-700 bg-slate-950">
                <img
                  src={offlineImagePreview}
                  alt="Uzilgan efir foni"
                  className="h-28 w-full object-cover opacity-80"
                />
                <div className="absolute right-2 top-2 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="h-7 rounded-md bg-black/75 px-2.5 text-[11px] font-medium text-white hover:bg-black cursor-pointer"
                  >
                    Almashtirish
                  </button>
                  <button
                    type="button"
                    onClick={handleRemoveOfflineImage}
                    aria-label="Rasmni o‘chirish"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-red-950/90 text-red-200 hover:bg-red-900 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex h-20 w-full items-center justify-center gap-2 rounded-lg border border-dashed border-slate-700 bg-slate-950/70 text-xs text-slate-400 hover:border-slate-500 hover:text-slate-200 cursor-pointer"
              >
                <ImagePlus className="h-4 w-4" aria-hidden="true" />
                <span>Rasm tanlash (JPG, PNG, WebP)</span>
              </button>
            )}
          </div>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-white text-xs font-semibold text-slate-950 hover:bg-slate-200 disabled:opacity-60 cursor-pointer"
        >
          <Check className="h-4 w-4" aria-hidden="true" />
          <span>{saving ? 'Saqlanmoqda...' : 'Sozlamalarni saqlash'}</span>
        </button>
      </form>
    </div>
  );
};
