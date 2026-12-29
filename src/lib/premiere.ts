export function formatCountdownHMS(msRemaining: number): string {
  const totalSec = Math.max(0, Math.ceil(msRemaining / 1000));
  const days = Math.floor(totalSec / 86400);
  const hrs = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const hh = String(hrs).padStart(2, '0');
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return days > 0 ? `${days} kun ${hh}:${mm}:${ss}` : `${hh}:${mm}:${ss}`;
}

export function getCountdownParts(msRemaining: number): {
  days: string;
  hours: string;
  minutes: string;
  seconds: string;
  showDays: boolean;
} {
  const totalSec = Math.max(0, Math.ceil(msRemaining / 1000));
  const days = Math.floor(totalSec / 86400);
  const hrs = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return {
    days: String(days).padStart(2, '0'),
    hours: String(hrs).padStart(2, '0'),
    minutes: String(mins).padStart(2, '0'),
    seconds: String(secs).padStart(2, '0'),
    showDays: days > 0,
  };
}

export function formatPremiereDateLabel(targetTs: number, nowTs: number): string {
  if (!targetTs) return '';
  const target = new Date(targetTs);
  const now = new Date(nowTs);
  const timeStr = `${String(target.getHours()).padStart(2, '0')}:${String(target.getMinutes()).padStart(2, '0')}`;

  const targetDay = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diffDays = Math.round((targetDay - today) / 86400000);

  if (diffDays === 0) return `Bugun, ${timeStr}`;
  if (diffDays === 1) return `Ertaga, ${timeStr}`;
  const dd = String(target.getDate()).padStart(2, '0');
  const mo = String(target.getMonth() + 1).padStart(2, '0');
  const yyyy = target.getFullYear();
  return `${dd}.${mo}.${yyyy}, ${timeStr}`;
}

export function formatRelativeCountdown(msRemaining: number): string {
  const totalMin = Math.max(0, Math.ceil(msRemaining / 60000));
  if (totalMin <= 1) return '1 daqiqadan kam qoldi';
  const days = Math.floor(totalMin / 1440);
  const hrs = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return hrs > 0 ? `${days} kun ${hrs} soatdan so‘ng` : `${days} kundan so‘ng`;
  if (hrs > 0) return mins > 0 ? `${hrs} soat ${mins} daqiqadan so‘ng` : `${hrs} soatdan so‘ng`;
  return `${mins} daqiqadan so‘ng`;
}

export function formatDurationShort(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) return `${hrs} soat ${mins} daq`;
  if (mins > 0) return secs > 0 ? `${mins} daq ${secs} s` : `${mins} daq`;
  return `${secs} s`;
}

const REMINDER_EVENT = 'efir:reminder-changed';

export function readReminderActive(premiereStartsAt: number): boolean {
  if (!premiereStartsAt) return false;
  try {
    return localStorage.getItem(`efir_reminder_${premiereStartsAt}`) === '1';
  } catch {
    return false;
  }
}

export async function toggleReminderState(premiereStartsAt: number, currentActive: boolean): Promise<boolean> {
  const nextState = !currentActive;
  if (nextState && typeof Notification !== 'undefined' && Notification.permission === 'default') {
    try {
      await Notification.requestPermission();
    } catch {
      // ignore permission prompt error
    }
  }
  if (premiereStartsAt) {
    try {
      if (nextState) {
        localStorage.setItem(`efir_reminder_${premiereStartsAt}`, '1');
      } else {
        localStorage.removeItem(`efir_reminder_${premiereStartsAt}`);
      }
    } catch {
      // ignore storage errors
    }
    window.dispatchEvent(
      new CustomEvent(REMINDER_EVENT, { detail: { premiereStartsAt, active: nextState } })
    );
  }
  return nextState;
}

export function subscribeReminderChanges(
  premiereStartsAt: number,
  onChange: (active: boolean) => void
): () => void {
  const handler = (event: Event) => {
    const custom = event as CustomEvent<{ premiereStartsAt: number; active: boolean }>;
    if (custom.detail?.premiereStartsAt === premiereStartsAt) {
      onChange(Boolean(custom.detail.active));
    }
  };
  window.addEventListener(REMINDER_EVENT, handler);
  return () => window.removeEventListener(REMINDER_EVENT, handler);
}

export async function shareBroadcastLink(title: string, timeLabel?: string): Promise<boolean> {
  const url = window.location.href;
  const text = timeLabel
    ? `${title} — ${timeLabel} da jonli premyera!`
    : `${title} — jonli efirda!`;

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text, url });
      return true;
    } catch (err) {
      // Fall back to clipboard only if user didn't simply cancel share sheet
      if (err instanceof Error && err.name === 'AbortError') return false;
    }
  }

  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(`${text}\n${url}`);
      return true;
    } catch {
      // ignore
    }
  }
  return false;
}
