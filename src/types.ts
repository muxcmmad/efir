export type AgeRatingValue = '' | '0+' | '6+' | '12+' | '16+' | '18+' | '21+';

export const AGE_RATING_OPTIONS: Array<{ value: AgeRatingValue; label: string }> = [
  { value: '', label: 'Belgilanmagan' },
  { value: '0+', label: '0 yosh' },
  { value: '6+', label: '6 yosh' },
  { value: '12+', label: '12 yosh' },
  { value: '16+', label: '16 yosh' },
  { value: '18+', label: '18 yosh' },
  { value: '21+', label: '21 yosh' },
];

export function formatAgeRating(rating?: string | null): string {
  if (!rating) return '';
  const match = AGE_RATING_OPTIONS.find((opt) => opt.value === rating);
  return match ? match.label : '';
}

export function formatTvTitle(title: string): string {
  if (!title) return '';
  const clean = title.replace(/^["'“](.*)["'”]$/, '$1').trim();
  if (/\b(?:b\/f|m\/f|h\/f|seriya)\b/i.test(clean)) {
    return `“${clean}”`;
  }
  return `“${clean}” b/f`;
}

export interface BroadcastSettings {
  channelName: string;
  tickerEnabled: boolean;
  tickerText: string;
  tickerSpeedSec: number;
  offlineTitle: string;
  offlineMessage: string;
  offlineImageUrl: string;
  broadcastOffline: boolean;
  premiereEnabled?: boolean;
  premiereTitle?: string;
  premiereStartsAt?: number;
  premiereItemId?: string | null;
}

export interface TvItem {
  id: string;
  title: string;
  description: string;
  ageRating?: AgeRatingValue;
  source?: 'local' | 'drive';
  driveFileId?: string | null;
  driveAccountEmail?: string | null;
  driveFolderName?: string | null;
  driveFileName?: string | null;
  inSchedule?: boolean;
  mimeType?: string;
  videoUrl: string;
  coverUrl: string;
  durationSec: number;
  videoSize: number;
  needsRemux?: boolean;
  width?: number;
  height?: number;
  videoCodec?: string;
  audioCodec?: string;
  createdAt: number;
}

export interface TvScheduleSlot {
  slotKey: string;
  item: TvItem;
  startsAt: number;
  endsAt: number;
  isCurrent: boolean;
}

export interface TvStatePayload {
  serverTime: number;
  anchorTime: number;
  totalCycleSec: number;
  viewerCount: number;
  settings: BroadcastSettings;
  current: {
    item: TvItem;
    startsAt: number;
    endsAt: number;
    offsetSec: number;
  } | null;
  premiereItem?: TvItem | null;
  schedule: TvScheduleSlot[];
  playlist: TvItem[];
  library: TvItem[];
}

export interface AuthStatus {
  needsSetup: boolean;
  envConfigured: boolean;
  authenticated: boolean;
}

export interface LinkedAccount {
  id: string;
  email: string;
  displayName: string;
  status: 'pending' | 'connected';
  limitBytes: number;
  usageBytes: number;
  invitedAt: number;
  connectedAt: number | null;
  inviteUrl?: string;
}

export interface InvitePreview {
  email: string;
  status: 'pending' | 'connected';
  invitedAt: number;
}

export const DEFAULT_COVER_PATH = '';
export const STANDBY_VIDEO_PATH = '/assets/aistudio/bbbb_21e9eca4.mp4';
