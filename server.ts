import { execFile, spawn } from 'child_process';
import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import http from 'http';
import multer from 'multer';
import path from 'path';
import { Readable } from 'stream';
import type { ReadableStream as NodeReadableStream } from 'stream/web';
import { fileURLToPath } from 'url';
import { WebSocket, WebSocketServer } from 'ws';

dotenv.config();

interface StoredTvItem {
  id: string;
  title: string;
  description: string;
  source?: 'local' | 'drive';
  videoFilename: string | null;
  driveFileId?: string | null;
  driveAccountEmail?: string | null;
  driveFolderName?: string | null;
  driveFileName?: string | null;
  inSchedule?: boolean;
  mimeType?: string;
  coverFilename: string | null;
  durationSec: number;
  videoSize: number;
  needsRemux?: boolean;
  videoCodec?: string;
  audioCodec?: string;
  width?: number;
  height?: number;
  containerFormat?: string;
  ageRating?: string;
  createdAt: number;
}

interface StoredBroadcastSettings {
  channelName: string;
  tickerEnabled: boolean;
  tickerText: string;
  tickerSpeedSec: number;
  offlineTitle: string;
  offlineMessage: string;
  offlineImageFilename: string | null;
  broadcastOffline: boolean;
  premiereEnabled: boolean;
  premiereTitle: string;
  premiereStartsAt: number;
  premiereItemId: string | null;
}

interface StoredPlaylistData {
  anchorTime: number;
  items: StoredTvItem[];
}

interface StoredAuthData {
  salt: string;
  hash: string;
  createdAt: number;
}

interface StoredLinkedAccount {
  id: string;
  email: string;
  displayName: string;
  status: 'pending' | 'connected';
  limitBytes: number;
  usageBytes: number;
  invitedAt: number;
  connectedAt: number | null;
  inviteTokenHash: string | null;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const MAX_COVER_BYTES = 10 * 1024 * 1024; // 10 MB
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const DEFAULT_COVER_PATH = '';

const DATA_DIR = path.resolve(__dirname, 'data');
const UPLOADS_DIR = path.resolve(__dirname, 'uploads');
const COVERS_DIR = path.resolve(UPLOADS_DIR, 'covers');
const PLAYLIST_FILE = path.resolve(DATA_DIR, 'tv-playlist.json');
const SETTINGS_FILE = path.resolve(DATA_DIR, 'tv-settings.json');
const AUTH_FILE = path.resolve(DATA_DIR, 'tv-auth.json');
const ACCOUNTS_FILE = path.resolve(DATA_DIR, 'tv-accounts.json');
const SESSIONS_FILE = path.resolve(DATA_DIR, 'tv-sessions.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(COVERS_DIR, { recursive: true });

const ALLOWED_VIDEO_EXTS = new Set([
  '.mp4',
  '.webm',
  '.mov',
  '.m4v',
  '.mkv',
  '.avi',
  '.ts',
  '.mpeg',
  '.mpg',
  '.ogv',
  '.3gp',
  '.flv',
  '.wmv',
]);
const ALLOWED_COVER_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const VIDEO_FILENAME_RE = /^[a-f0-9-]{8,64}\.(mp4|webm|mov|m4v|mkv|avi|ts|mpeg|mpg|ogv|3gp|flv|wmv)$/i;
const COVER_FILENAME_RE = /^[a-f0-9-]{8,64}\.(jpg|jpeg|png|webp)$/i;
const DRIVE_FILE_ID_RE = /^[a-zA-Z0-9_-]{10,120}$/;
const ITEM_ID_RE = /^[a-zA-Z0-9_-]{4,32}$/;

const MIME_BY_EXT: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg',
  '.ogv': 'video/ogg',
  '.3gp': 'video/3gpp',
  '.flv': 'video/x-flv',
  '.wmv': 'video/x-ms-wmv',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function safeResolveWithin(baseDir: string, filename: string): string | null {
  const resolved = path.resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + path.sep)) return null;
  return resolved;
}

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

const ALLOWED_AGE_RATINGS = new Set(['', '0+', '6+', '12+', '16+', '18+']);

function sanitizeAgeRating(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return ALLOWED_AGE_RATINGS.has(trimmed) ? trimmed : '';
}

function generateId(): string {
  return crypto.randomBytes(6).toString('base64url').replace(/[^a-zA-Z0-9]/g, 'x').slice(0, 10);
}

function probeVideoDuration(filePath: string): Promise<number> {
  return new Promise((resolve) => {
    execFile(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
      { timeout: 15000 },
      (err, stdout) => {
        if (err) {
          resolve(0);
          return;
        }
        const parsed = parseFloat(stdout.trim());
        resolve(Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 10) / 10 : 0);
      }
    );
  });
}

interface RemoteProbeResult {
  durationSec: number;
  videoCodec: string;
  audioCodec: string;
  width: number;
  height: number;
  containerFormat: string;
  needsRemux: boolean;
}

const DRIVE_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB bounded range chunks balance throughput and reliability
const DRIVE_CACHE_DIR = path.resolve(DATA_DIR, 'drive-cache');
fs.mkdirSync(DRIVE_CACHE_DIR, { recursive: true });
const DRIVE_SIZE_CACHE = new Map<string, number>();
const DRIVE_HEAD_CACHE = new Map<string, Buffer>(); // first 256 KB per fileId for instant MKV header seeks
const DRIVE_TAIL_CACHE = new Map<string, { start: number; data: Buffer }>(); // last 512 KB per fileId for instant Cues seeks
const DRIVE_HEAD_CACHE_BYTES = 256 * 1024;
const DRIVE_TAIL_CACHE_BYTES = 512 * 1024;

function loadCachedHead(fileId: string): Buffer | undefined {
  const mem = DRIVE_HEAD_CACHE.get(fileId);
  if (mem) return mem;
  if (!DRIVE_FILE_ID_RE.test(fileId)) return undefined;
  try {
    const p = safeResolveWithin(DRIVE_CACHE_DIR, `${fileId}.head`);
    if (p && fs.existsSync(p)) {
      const buf = fs.readFileSync(p);
      if (buf.length > 0) {
        DRIVE_HEAD_CACHE.set(fileId, buf);
        return buf;
      }
    }
  } catch {
    // ignore
  }
  return undefined;
}

function saveCachedHead(fileId: string, buf: Buffer): void {
  if (!DRIVE_FILE_ID_RE.test(fileId) || buf.length === 0) return;
  DRIVE_HEAD_CACHE.set(fileId, buf);
  try {
    const p = safeResolveWithin(DRIVE_CACHE_DIR, `${fileId}.head`);
    if (p) fs.writeFile(p, buf, () => {});
  } catch {
    // ignore
  }
}

function loadCachedTail(fileId: string, knownTotal: number): { start: number; data: Buffer } | undefined {
  const mem = DRIVE_TAIL_CACHE.get(fileId);
  if (mem) return mem;
  if (!DRIVE_FILE_ID_RE.test(fileId) || knownTotal <= 0) return undefined;
  try {
    const p = safeResolveWithin(DRIVE_CACHE_DIR, `${fileId}.tail`);
    if (p && fs.existsSync(p)) {
      const buf = fs.readFileSync(p);
      if (buf.length > 0 && buf.length <= knownTotal) {
        const entry = { start: knownTotal - buf.length, data: buf };
        DRIVE_TAIL_CACHE.set(fileId, entry);
        return entry;
      }
    }
  } catch {
    // ignore
  }
  return undefined;
}

function saveCachedTail(fileId: string, start: number, buf: Buffer): void {
  if (!DRIVE_FILE_ID_RE.test(fileId) || buf.length === 0) return;
  DRIVE_TAIL_CACHE.set(fileId, { start, data: buf });
  try {
    const p = safeResolveWithin(DRIVE_CACHE_DIR, `${fileId}.tail`);
    if (p) fs.writeFile(p, buf, () => {});
  } catch {
    // ignore
  }
}

const inMemoryDriveTokens = new Map<string, { token: string; expiresAt: number }>();
const driveQuotaCooldownUntil = new Map<string, number>();

async function isAnonymousDriveQuotaBlocked(fileId: string, signal?: AbortSignal): Promise<boolean> {
  const now = Date.now();
  const until = driveQuotaCooldownUntil.get(fileId) || 0;
  if (until > now) return true;

  try {
    const res = await fetchDriveChunkOnce(
      fileId,
      0,
      65535,
      signal || AbortSignal.timeout(4000),
      null
    );
    const ok = isValidDriveMediaResponse(res, 0);
    cancelResponseBody(res);
    if (!ok) {
      driveQuotaCooldownUntil.set(fileId, Date.now() + 15000);
      return true;
    }
    driveQuotaCooldownUntil.delete(fileId);
    return false;
  } catch {
    return false;
  }
}

function getActiveDriveToken(email?: string | null): string | null {
  const now = Date.now();
  if (email) {
    const entry = inMemoryDriveTokens.get(email.toLowerCase());
    if (entry && entry.expiresAt > now) return entry.token;
  }
  for (const entry of inMemoryDriveTokens.values()) {
    if (entry && entry.expiresAt > now) return entry.token;
  }
  return null;
}

function buildDriveDownloadUrl(fileId: string): string {
  const u = new URL('https://drive.usercontent.google.com/download');
  u.searchParams.set('id', fileId);
  u.searchParams.set('export', 'download');
  u.searchParams.set('confirm', 't');
  return u.toString();
}

function buildLocalRawDriveUrl(fileId: string): string {
  return `http://127.0.0.1:${PORT}/api/_drive-raw/${encodeURIComponent(fileId)}`;
}

function isValidDriveMediaResponse(res: Response, start: number): boolean {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('text/plain')) return false;
  if (res.status === 206) return true;
  if (res.status === 200 && start === 0) return true;
  return false;
}

function cancelResponseBody(res: Response | null | undefined): void {
  if (!res || !res.body) return;
  try {
    void res.body.cancel().catch(() => {});
  } catch {
    // ignore
  }
}

async function fetchDriveChunkOnce(
  fileId: string,
  start: number,
  end: number,
  signal: AbortSignal,
  accountEmail?: string | null
): Promise<Response> {
  const token = getActiveDriveToken(accountEmail);
  if (token) {
    try {
      const apiUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
      const res = await fetch(apiUrl, {
        headers: {
          Authorization: `Bearer ${token}`,
          Range: `bytes=${start}-${end}`,
        },
        signal,
      });
      if (isValidDriveMediaResponse(res, start)) {
        return res;
      }
      cancelResponseBody(res);
    } catch {
      // ignore
    }
  }

  const downloadUrl = buildDriveDownloadUrl(fileId);
  return fetch(downloadUrl, {
    headers: {
      Range: `bytes=${start}-${end}`,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      Accept: '*/*',
    },
    redirect: 'follow',
    signal,
  });
}

// Google Drive probabilistically serves 200 text/html ("Quota exceeded") on some edge nodes for large files,
// while sibling requests succeed in ~0.3s with 206 binary media at 10+ MB/s.
// Try 1 solo request first; if quota-gated, run short hedged waves of 3 parallel requests and cancel losers immediately.
async function fetchDriveChunkWithRetry(
  fileId: string,
  start: number,
  end: number,
  parentSignal: AbortSignal,
  accountEmail?: string | null
): Promise<Response | null> {
  if (parentSignal.aborted) return null;

  // Attempt 0: single gentle request
  try {
    const res = await fetchDriveChunkOnce(fileId, start, end, parentSignal, accountEmail);
    if (isValidDriveMediaResponse(res, start)) return res;
    cancelResponseBody(res);
  } catch {
    if (parentSignal.aborted) return null;
  }

  // Calm hedged retry waves to avoid triggering Google Drive edge rate limits
  const maxWaves = 2;
  const waveSize = 2;
  for (let wave = 0; wave < maxWaves; wave++) {
    if (parentSignal.aborted) return null;
    if (wave > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(400, 80 + wave * 60));
        parentSignal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      });
      if (parentSignal.aborted) return null;
    }

    const winner = await new Promise<Response | null>((resolve) => {
      const waveControllers: AbortController[] = [];
      let settled = false;
      let pending = waveSize;

      const onParentAbort = () => {
        if (!settled) {
          settled = true;
          for (const c of waveControllers) c.abort();
          resolve(null);
        }
      };
      parentSignal.addEventListener('abort', onParentAbort, { once: true });

      const finishFail = () => {
        pending -= 1;
        if (pending <= 0 && !settled) {
          settled = true;
          parentSignal.removeEventListener('abort', onParentAbort);
          resolve(null);
        }
      };

      for (let i = 0; i < waveSize; i++) {
        const ac = new AbortController();
        waveControllers.push(ac);
        fetchDriveChunkOnce(fileId, start, end, ac.signal, accountEmail)
          .then((res) => {
            if (settled) {
              cancelResponseBody(res);
              return;
            }
            if (isValidDriveMediaResponse(res, start)) {
              settled = true;
              parentSignal.removeEventListener('abort', onParentAbort);
              for (const other of waveControllers) {
                if (other !== ac) other.abort();
              }
              resolve(res);
            } else {
              cancelResponseBody(res);
              finishFail();
            }
          })
          .catch(() => {
            finishFail();
          });
      }
    });

    if (winner) return winner;
  }

  // Adaptive fallback: if a large chunk span was quota-gated by a Drive edge node, retry cleanly with smaller bursts
  const fullSpan = end - start + 1;
  const fallbackSpans = [2 * 1024 * 1024, 512 * 1024].filter((span) => span < fullSpan);
  for (const span of fallbackSpans) {
    if (parentSignal.aborted) return null;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 250);
      parentSignal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
    });
    if (parentSignal.aborted) return null;
    try {
      const shrunkEnd = Math.min(end, start + span - 1);
      const res = await fetchDriveChunkOnce(fileId, start, shrunkEnd, parentSignal, accountEmail);
      if (isValidDriveMediaResponse(res, start)) return res;
      cancelResponseBody(res);
    } catch {
      if (parentSignal.aborted) return null;
    }
  }

  return null;
}

function parseTotalSizeFromContentRange(header: string | null): number {
  if (!header) return 0;
  const m = /\/(\d+)$/.exec(header.trim());
  return m ? Number(m[1]) || 0 : 0;
}

function isRemuxNeededByNameOrMime(fileName?: string | null, mimeType?: string | null): boolean {
  const name = (fileName || '').toLowerCase();
  const mime = (mimeType || '').toLowerCase();
  if (/\.(mkv|avi|ts|mpeg|mpg|flv|wmv|ogv)$/.test(name)) return true;
  if (
    mime.includes('matroska') ||
    mime.includes('msvideo') ||
    mime.includes('mp2t') ||
    mime.includes('flv') ||
    mime.includes('wmv') ||
    mime.includes('mpeg')
  ) {
    return true;
  }
  return false;
}

function probeRemoteDriveMedia(fileId: string): Promise<RemoteProbeResult | null> {
  if (!DRIVE_FILE_ID_RE.test(fileId)) return Promise.resolve(null);
  const url = buildLocalRawDriveUrl(fileId);
  return new Promise((resolve) => {
    execFile(
      'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_entries',
        'format=format_name,duration:stream=index,codec_type,codec_name,width,height',
        url,
      ],
      { timeout: 25000, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(null);
          return;
        }
        try {
          const parsed = JSON.parse(stdout);
          const formatName = String(parsed?.format?.format_name || '').toLowerCase();
          const rawDur = parseFloat(String(parsed?.format?.duration || '0'));
          const durationSec = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur * 10) / 10 : 0;

          const streams: Array<Record<string, unknown>> = Array.isArray(parsed?.streams)
            ? parsed.streams
            : [];
          const videoStream = streams.find((s) => s.codec_type === 'video' && s.codec_name !== 'mjpeg');
          const audioStream = streams.find((s) => s.codec_type === 'audio');

          const videoCodec = String(videoStream?.codec_name || '').toLowerCase();
          const audioCodec = String(audioStream?.codec_name || '').toLowerCase();
          const width = Number(videoStream?.width) || 0;
          const height = Number(videoStream?.height) || 0;

          const containerNeedsRemux =
            formatName.includes('matroska') ||
            formatName.includes('avi') ||
            formatName.includes('mpegts') ||
            formatName.includes('flv') ||
            formatName.includes('asf');
          const codecNeedsRemux =
            (videoCodec && !['h264', 'vp8', 'vp9', 'av1'].includes(videoCodec)) ||
            (audioCodec && !['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(audioCodec));

          resolve({
            durationSec,
            videoCodec,
            audioCodec,
            width,
            height,
            containerFormat: formatName,
            needsRemux: Boolean(containerNeedsRemux || codecNeedsRemux),
          });
        } catch {
          resolve(null);
        }
      }
    );
  });
}

// Auth management (process.env.TV_ADMIN_PASSCODE overrides claimed hash)
// Persist only SHA-256 hashes of session tokens so owner sessions survive restarts securely.
function loadSessions(): Map<string, number> {
  const map = new Map<string, number>();
  try {
    if (!fs.existsSync(SESSIONS_FILE)) return map;
    const raw = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf-8'));
    const now = Date.now();
    if (Array.isArray(raw)) {
      for (const entry of raw) {
        if (entry && typeof entry.hash === 'string' && typeof entry.exp === 'number' && entry.exp > now) {
          map.set(entry.hash, entry.exp);
        }
      }
    }
  } catch {
    // ignore corrupt session file
  }
  return map;
}

function saveSessions(map: Map<string, number>): void {
  try {
    const now = Date.now();
    const list: Array<{ hash: string; exp: number }> = [];
    for (const [hash, exp] of map.entries()) {
      if (exp > now) list.push({ hash, exp });
      else map.delete(hash);
    }
    const tmp = `${SESSIONS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf-8');
    fs.renameSync(tmp, SESSIONS_FILE);
  } catch {
    // ignore disk write issues
  }
}

const activeSessionHashes = loadSessions();

function getEnvPasscode(): string {
  return (process.env.TV_ADMIN_PASSCODE || '').trim();
}

function loadAuthData(): StoredAuthData | null {
  try {
    if (!fs.existsSync(AUTH_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf-8'));
    if (raw && typeof raw.salt === 'string' && typeof raw.hash === 'string') {
      return raw as StoredAuthData;
    }
  } catch {
    // ignore corrupt auth file
  }
  return null;
}

function saveAuthData(data: StoredAuthData): void {
  const tmp = `${AUTH_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmp, AUTH_FILE);
}

function hashPasswordScrypt(password: string, salt: string): Buffer {
  return crypto.scryptSync(password, salt, 64);
}

function verifyPassword(password: string): boolean {
  if (!password || password.length > 200) return false;
  const auth = loadAuthData();
  if (auth) {
    const actual = hashPasswordScrypt(password, auth.salt);
    const expected = Buffer.from(auth.hash, 'hex');
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  }
  const envCode = getEnvPasscode();
  if (envCode) {
    const a = crypto.createHash('sha256').update(password).digest();
    const b = crypto.createHash('sha256').update(envCode).digest();
    return crypto.timingSafeEqual(a, b);
  }
  return false;
}

function hashTokenSha256(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function createSessionToken(): string {
  const token = crypto.randomBytes(32).toString('hex');
  activeSessionHashes.set(hashTokenSha256(token), Date.now() + SESSION_TTL_MS);
  saveSessions(activeSessionHashes);
  return token;
}

function isValidSession(req: express.Request): boolean {
  const header = req.header('authorization') || '';
  const match = /^Bearer\s+([a-f0-9]{64})$/i.exec(header);
  if (!match) return false;
  const tokenHash = hashTokenSha256(match[1]);
  const exp = activeSessionHashes.get(tokenHash);
  if (!exp) return false;
  if (exp < Date.now()) {
    activeSessionHashes.delete(tokenHash);
    saveSessions(activeSessionHashes);
    return false;
  }
  return true;
}

function getBaseUrl(req: express.Request): string {
  const envUrl = (process.env.APP_URL || '').trim();
  if (envUrl && /^https?:\/\//i.test(envUrl) && !envUrl.includes('MY_APP_URL')) {
    return envUrl.replace(/\/+$/, '');
  }
  const forwardedProto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim();
  const forwardedHost = (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim();
  const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : req.protocol;
  const host = forwardedHost || req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function loadLinkedAccounts(): StoredLinkedAccount[] {
  try {
    if (!fs.existsSync(ACCOUNTS_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf-8'));
    if (Array.isArray(parsed)) return parsed as StoredLinkedAccount[];
  } catch {
    // ignore corrupt accounts file
  }
  return [];
}

function saveLinkedAccounts(list: StoredLinkedAccount[]): void {
  const tmp = `${ACCOUNTS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf-8');
  fs.renameSync(tmp, ACCOUNTS_FILE);
}

const linkedAccounts = loadLinkedAccounts();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function serializeAccount(acc: StoredLinkedAccount) {
  return {
    id: acc.id,
    email: acc.email,
    displayName: acc.displayName,
    status: acc.status,
    limitBytes: acc.limitBytes,
    usageBytes: acc.usageBytes,
    invitedAt: acc.invitedAt,
    connectedAt: acc.connectedAt,
  };
}

function requireOwner(req: express.Request, res: express.Response, next: express.NextFunction): void {
  if (!isValidSession(req)) {
    res.status(401).json({ error: 'Boshqaruv uchun avval parol bilan kiring.' });
    return;
  }
  next();
}

// Playlist management (24-hour continuous television loop)
function loadPlaylist(): StoredPlaylistData {
  try {
    if (fs.existsSync(PLAYLIST_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PLAYLIST_FILE, 'utf-8'));
      if (parsed && Array.isArray(parsed.items)) {
        const validItems = parsed.items.filter((item: StoredTvItem) => {
          if (!item || typeof item.id !== 'string') return false;
          if (item.source === 'drive' && item.driveFileId && DRIVE_FILE_ID_RE.test(item.driveFileId)) {
            return true;
          }
          if (!item.videoFilename || !VIDEO_FILENAME_RE.test(item.videoFilename)) {
            return false;
          }
          const vp = safeResolveWithin(UPLOADS_DIR, item.videoFilename);
          return Boolean(vp && fs.existsSync(vp));
        });
        if (validItems.length > 0) {
          return {
            anchorTime: typeof parsed.anchorTime === 'number' ? parsed.anchorTime : Date.now(),
            items: validItems,
          };
        }
      }
    }
  } catch (err) {
    console.error('Failed to load TV playlist:', err);
  }

  // Seed default Efir TV 24-hour program schedule with real MP4 videos on disk
  const now = Date.now();
  const candidates: Array<{
    id: string;
    title: string;
    description: string;
    videoFilename: string;
    coverFilename: string | null;
    durationSec: number;
  }> = [
    {
      id: 'tv01',
      title: 'Toshkent kechki panoramasi',
      description: 'Poytaxtning kechki ko‘rinishi va shahar manzaralari bilan jonli televizion dastur.',
      videoFilename: '11111111-1111-4111-8111-000000000001.mp4',
      coverFilename: '11111111-1111-4111-8111-000000000001.jpg',
      durationSec: 30,
    },
    {
      id: 'tv02',
      title: 'Tog‘ va tabiat hujjatli filmi',
      description: 'Tonggi tuman qoplagan tog‘ ko‘li va quyosh chiqishi haqidagi HD film.',
      videoFilename: '22222222-2222-4222-8222-000000000002.mp4',
      coverFilename: '22222222-2222-4222-8222-000000000002.jpg',
      durationSec: 30,
    },
    {
      id: 'tv03',
      title: 'Konsert zali — Klassik oqshom',
      description: 'Katta sahnada ijro etiladigan sokin klassik musiqa dasturi.',
      videoFilename: '33333333-3333-4333-8333-000000000003.mp4',
      coverFilename: '33333333-3333-4333-8333-000000000003.jpg',
      durationSec: 30,
    },
    {
      id: 'tv04',
      title: 'Uyda — Maxsus ko‘rsatuv',
      description: 'Yuklangan mualliflik videosi.',
      videoFilename: 'a1c1a9fa-bab4-4232-a0ec-f5393ac174f4.mp4',
      coverFilename: null,
      durationSec: 136.3,
    },
  ];

  const items: StoredTvItem[] = [];
  for (const c of candidates) {
    const vp = safeResolveWithin(UPLOADS_DIR, c.videoFilename);
    if (!vp || !fs.existsSync(vp)) continue;
    let size = 0;
    try {
      size = fs.statSync(vp).size;
    } catch {
      continue;
    }
    const hasCover =
      c.coverFilename &&
      (() => {
        const cp = safeResolveWithin(COVERS_DIR, c.coverFilename!);
        return Boolean(cp && fs.existsSync(cp));
      })();

    items.push({
      id: c.id,
      title: c.title,
      description: c.description,
      videoFilename: c.videoFilename,
      coverFilename: hasCover ? c.coverFilename : null,
      durationSec: c.durationSec,
      videoSize: size,
      createdAt: now,
    });
  }

  const seeded: StoredPlaylistData = { anchorTime: now, items };
  persistPlaylist(seeded);
  return seeded;
}

function persistPlaylist(data: StoredPlaylistData): void {
  try {
    const tmp = `${PLAYLIST_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmp, PLAYLIST_FILE);
  } catch (err) {
    console.error('Failed to save TV playlist:', err);
  }
}

const DEFAULT_SETTINGS: StoredBroadcastSettings = {
  channelName: 'Efir TV',
  tickerEnabled: false,
  tickerText: '',
  tickerSpeedSec: 28,
  offlineTitle: 'Efir vaqtincha to‘xtatilgan',
  offlineMessage: 'Texnik ishlar olib borilmoqda. Tez orada jonli efir davom etadi.',
  offlineImageFilename: null,
  broadcastOffline: false,
  premiereEnabled: false,
  premiereTitle: '',
  premiereStartsAt: 0,
  premiereItemId: null,
};

function loadSettings(): StoredBroadcastSettings {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
      const rawSpeed = Number(parsed?.tickerSpeedSec);
      const rawPremiereStartsAt = Number(parsed?.premiereStartsAt);
      const offlineImg =
        typeof parsed?.offlineImageFilename === 'string' &&
        COVER_FILENAME_RE.test(parsed.offlineImageFilename)
          ? parsed.offlineImageFilename
          : null;
      const validOfflineImg =
        offlineImg &&
        (() => {
          const cp = safeResolveWithin(COVERS_DIR, offlineImg);
          return Boolean(cp && fs.existsSync(cp));
        })()
          ? offlineImg
          : null;
      return {
        channelName: sanitizeText(parsed?.channelName, 40) || DEFAULT_SETTINGS.channelName,
        tickerEnabled: Boolean(parsed?.tickerEnabled),
        tickerText: sanitizeText(parsed?.tickerText, 500),
        tickerSpeedSec:
          Number.isFinite(rawSpeed) && rawSpeed >= 12 && rawSpeed <= 80
            ? Math.round(rawSpeed)
            : DEFAULT_SETTINGS.tickerSpeedSec,
        offlineTitle: sanitizeText(parsed?.offlineTitle, 120) || DEFAULT_SETTINGS.offlineTitle,
        offlineMessage: sanitizeText(parsed?.offlineMessage, 300),
        offlineImageFilename: validOfflineImg,
        broadcastOffline: Boolean(parsed?.broadcastOffline),
        premiereEnabled: Boolean(parsed?.premiereEnabled),
        premiereTitle: sanitizeText(parsed?.premiereTitle, 120),
        premiereStartsAt:
          Number.isFinite(rawPremiereStartsAt) && rawPremiereStartsAt > 0
            ? Math.floor(rawPremiereStartsAt)
            : 0,
        premiereItemId:
          typeof parsed?.premiereItemId === 'string' && parsed.premiereItemId.trim()
            ? parsed.premiereItemId.trim().slice(0, 64)
            : null,
      };
    }
  } catch (err) {
    console.error('Failed to read TV settings:', err);
  }
  return { ...DEFAULT_SETTINGS };
}

function persistSettings(data: StoredBroadcastSettings): void {
  try {
    const tmp = `${SETTINGS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmp, SETTINGS_FILE);
  } catch (err) {
    console.error('Failed to save TV settings:', err);
  }
}

let broadcastSettings = loadSettings();

function serializeSettings() {
  return {
    channelName: broadcastSettings.channelName || 'Efir TV',
    tickerEnabled: broadcastSettings.tickerEnabled,
    tickerText: broadcastSettings.tickerText,
    tickerSpeedSec: broadcastSettings.tickerSpeedSec,
    offlineTitle: broadcastSettings.offlineTitle || DEFAULT_SETTINGS.offlineTitle,
    offlineMessage: broadcastSettings.offlineMessage,
    offlineImageUrl: broadcastSettings.offlineImageFilename
      ? `/api/covers/${broadcastSettings.offlineImageFilename}`
      : '',
    broadcastOffline: broadcastSettings.broadcastOffline,
    premiereEnabled: broadcastSettings.premiereEnabled,
    premiereTitle: broadcastSettings.premiereTitle,
    premiereStartsAt: broadcastSettings.premiereStartsAt,
    premiereItemId: broadcastSettings.premiereItemId,
  };
}

const playlistState = loadPlaylist();
const connectedViewers = new Set<WebSocket>();

function serializeItem(item: StoredTvItem) {
  const isDrive = item.source === 'drive' && Boolean(item.driveFileId);
  const needsRemux =
    typeof item.needsRemux === 'boolean'
      ? item.needsRemux
      : isRemuxNeededByNameOrMime(item.driveFileName || item.title, item.mimeType);
  return {
    id: item.id,
    title: item.title,
    description: item.description,
    ageRating: sanitizeAgeRating(item.ageRating),
    source: isDrive ? ('drive' as const) : ('local' as const),
    driveFileId: isDrive ? item.driveFileId : null,
    driveAccountEmail: isDrive ? item.driveAccountEmail || null : null,
    driveFolderName: isDrive ? item.driveFolderName || 'Efir TV' : null,
    driveFileName: item.driveFileName || null,
    inSchedule: item.inSchedule !== false,
    mimeType: item.mimeType || 'video/mp4',
    videoUrl: isDrive
      ? `/api/drive-stream/${encodeURIComponent(item.driveFileId!)}`
      : `/api/videos/${item.videoFilename}`,
    coverUrl: item.coverFilename ? `/api/covers/${item.coverFilename}` : DEFAULT_COVER_PATH,
    durationSec: Math.max(1, item.durationSec || 60),
    videoSize: item.videoSize,
    needsRemux: isDrive ? needsRemux : false,
    width: item.width || 0,
    height: item.height || 0,
    videoCodec: item.videoCodec || '',
    audioCodec: item.audioCodec || '',
    createdAt: item.createdAt,
  };
}

function getScheduledItems(): StoredTvItem[] {
  return playlistState.items.filter((it) => it.inSchedule !== false);
}

let premiereTimer: NodeJS.Timeout | null = null;

function maybeLaunchPremiere(now = Date.now()): boolean {
  if (
    !broadcastSettings.premiereEnabled ||
    !broadcastSettings.premiereStartsAt ||
    now < broadcastSettings.premiereStartsAt
  ) {
    return false;
  }

  const startAt = broadcastSettings.premiereStartsAt;
  const targetId = broadcastSettings.premiereItemId;

  broadcastSettings = {
    ...broadcastSettings,
    premiereEnabled: false,
    broadcastOffline: false,
  };
  persistSettings(broadcastSettings);

  if (targetId) {
    const targetItem = playlistState.items.find((it) => it.id === targetId);
    if (targetItem) {
      if (targetItem.inSchedule === false) {
        targetItem.inSchedule = true;
      }
      const scheduled = getScheduledItems();
      const idx = scheduled.findIndex((it) => it.id === targetId);
      if (idx >= 0) {
        const precedingSec = scheduled
          .slice(0, idx)
          .reduce((sum, it) => sum + Math.max(1, it.durationSec), 0);
        playlistState.anchorTime = startAt - precedingSec * 1000;
        persistPlaylist(playlistState);
      }
    }
  }
  return true;
}

function schedulePremiereTimer(): void {
  if (premiereTimer) {
    clearTimeout(premiereTimer);
    premiereTimer = null;
  }
  if (!broadcastSettings.premiereEnabled || !broadcastSettings.premiereStartsAt) {
    return;
  }
  const delayMs = broadcastSettings.premiereStartsAt - Date.now();
  if (delayMs <= 0) {
    if (maybeLaunchPremiere(Date.now())) {
      broadcastTvState();
    }
    return;
  }
  // Cap setTimeout delay below 32-bit signed max (~24.8 days)
  const safeDelay = Math.min(delayMs, 2_000_000_000);
  premiereTimer = setTimeout(() => {
    premiereTimer = null;
    if (Date.now() >= broadcastSettings.premiereStartsAt) {
      if (maybeLaunchPremiere(Date.now())) {
        broadcastTvState();
      }
    } else {
      schedulePremiereTimer();
    }
  }, safeDelay);
  premiereTimer.unref?.();
}

function buildTvState(now = Date.now()) {
  maybeLaunchPremiere(now);
  const allLibrary = playlistState.items.map(serializeItem);
  const premiereRaw = broadcastSettings.premiereItemId
    ? playlistState.items.find((it) => it.id === broadcastSettings.premiereItemId) || null
    : null;
  const premiereItem = premiereRaw ? serializeItem(premiereRaw) : null;
  const items = getScheduledItems();
  const serializedPlaylist = items.map(serializeItem);

  if (items.length === 0) {
    return {
      serverTime: now,
      anchorTime: playlistState.anchorTime,
      totalCycleSec: 0,
      viewerCount: connectedViewers.size,
      settings: serializeSettings(),
      current: null,
      premiereItem,
      schedule: [],
      playlist: [],
      library: allLibrary,
    };
  }

  const durations = serializedPlaylist.map((it) => Math.max(1, it.durationSec));
  const totalCycleSec = durations.reduce((sum, d) => sum + d, 0);
  const rawElapsedSec = (now - playlistState.anchorTime) / 1000;
  const cyclePosSec = ((rawElapsedSec % totalCycleSec) + totalCycleSec) % totalCycleSec;

  let acc = 0;
  let currentIndex = 0;
  let offsetSec = 0;
  for (let i = 0; i < durations.length; i++) {
    if (cyclePosSec < acc + durations[i]) {
      currentIndex = i;
      offsetSec = cyclePosSec - acc;
      break;
    }
    acc += durations[i];
  }

  const currentItem = serializedPlaylist[currentIndex];
  const currentStartsAt = now - offsetSec * 1000;
  const currentEndsAt = currentStartsAt + currentItem.durationSec * 1000;

  // Build upcoming schedule listing: show current + next up to 48 programs (or full cycle)
  const schedule: Array<{
    slotKey: string;
    item: ReturnType<typeof serializeItem>;
    startsAt: number;
    endsAt: number;
    isCurrent: boolean;
  }> = [];

  const maxSlots = Math.max(items.length, Math.min(48, Math.ceil(3600 / totalCycleSec) * items.length));
  let cursor = currentStartsAt;
  for (let k = 0; k < maxSlots; k++) {
    const idx = (currentIndex + k) % items.length;
    const item = serializedPlaylist[idx];
    const startsAt = cursor;
    const endsAt = startsAt + item.durationSec * 1000;
    schedule.push({
      slotKey: `${item.id}-${Math.round(startsAt)}`,
      item,
      startsAt,
      endsAt,
      isCurrent: k === 0,
    });
    cursor = endsAt;
  }

  return {
    serverTime: now,
    anchorTime: playlistState.anchorTime,
    totalCycleSec,
    viewerCount: connectedViewers.size,
    settings: serializeSettings(),
    current: {
      item: currentItem,
      startsAt: currentStartsAt,
      endsAt: currentEndsAt,
      offsetSec,
    },
    premiereItem,
    schedule,
    playlist: serializedPlaylist,
    library: allLibrary,
  };
}

function broadcastTvState(): void {
  const payload = JSON.stringify({ type: 'tv:state', state: buildTvState() });
  for (const ws of connectedViewers) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    }
  }
}

// Multer setup
const storage = multer.diskStorage({
  destination: (_req, file, cb) => {
    cb(null, file.fieldname === 'cover' ? COVERS_DIR : UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const rawExt = path.extname(file.originalname).toLowerCase();
    if (file.fieldname === 'cover') {
      cb(null, `${crypto.randomUUID()}${ALLOWED_COVER_EXTS.has(rawExt) ? rawExt : '.jpg'}`);
    } else {
      cb(null, `${crypto.randomUUID()}${ALLOWED_VIDEO_EXTS.has(rawExt) ? rawExt : '.mp4'}`);
    }
  },
});

const upload = multer({
  storage,
  limits: { files: 2 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (file.fieldname === 'video') {
      const okMime = file.mimetype.startsWith('video/') || file.mimetype === 'application/octet-stream';
      if (okMime || ALLOWED_VIDEO_EXTS.has(ext)) {
        cb(null, true);
        return;
      }
      cb(new Error('Iltimos, video fayl tanlang.'));
      return;
    }
    if (file.fieldname === 'cover') {
      const okCoverMime = ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype);
      if (okCoverMime || (file.mimetype.startsWith('image/') && ALLOWED_COVER_EXTS.has(ext))) {
        cb(null, true);
        return;
      }
      cb(new Error('Muqova rasmi faqat JPG, PNG yoki WebP formatida bo‘lishi kerak.'));
      return;
    }
    cb(new Error('Ruxsat etilmagan fayl maydoni.'));
  },
});

function cleanupFile(file?: Express.Multer.File): void {
  if (file?.path) fs.unlink(file.path, () => {});
}

function streamMediaWithRanges(
  req: express.Request,
  res: express.Response,
  filePath: string,
  mimeType: string
): void {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    res.status(404).json({ error: 'Fayl topilmadi.' });
    return;
  }

  const fileSize = stat.size;
  const range = req.headers.range;
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', mimeType);
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (!range) {
    res.writeHead(200, { 'Content-Length': fileSize });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match) {
    res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
    return;
  }

  const start = match[1] ? Number(match[1]) : 0;
  const end = match[2] ? Math.min(Number(match[2]), fileSize - 1) : fileSize - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= fileSize) {
    res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
    return;
  }

  res.writeHead(206, {
    'Content-Range': `bytes ${start}-${end}/${fileSize}`,
    'Content-Length': end - start + 1,
  });
  fs.createReadStream(filePath, { start, end }).pipe(res);
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  // Public 24-hour TV state
  app.get('/api/tv/state', (_req, res) => {
    res.json(buildTvState());
  });

  // Owner auth routes
  app.get('/api/auth/status', (req, res) => {
    const envConfigured = Boolean(getEnvPasscode());
    const authData = loadAuthData();
    res.json({
      needsSetup: !envConfigured && !authData,
      envConfigured,
      authenticated: isValidSession(req),
    });
  });

  app.post('/api/auth/claim', (req, res) => {
    if (getEnvPasscode() || loadAuthData()) {
      res.status(409).json({ error: 'Boshqaruv paroli allaqachon o‘rnatilgan.' });
      return;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    if (password.length < 4 || password.length > 120) {
      res.status(400).json({ error: 'Parol kamida 4 ta belgidan iborat bo‘lsin.' });
      return;
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPasswordScrypt(password, salt).toString('hex');
    saveAuthData({ salt, hash, createdAt: Date.now() });
    res.status(201).json({ token: createSessionToken() });
  });

  app.post('/api/auth/login', (req, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    if (!verifyPassword(password)) {
      res.status(401).json({ error: 'Parol noto‘g‘ri.' });
      return;
    }
    res.json({ token: createSessionToken() });
  });

  app.post('/api/auth/logout', (req, res) => {
    const header = req.header('authorization') || '';
    const match = /^Bearer\s+([a-f0-9]{64})$/i.exec(header);
    if (match) {
      activeSessionHashes.delete(hashTokenSha256(match[1]));
      saveSessions(activeSessionHashes);
    }
    res.json({ ok: true });
  });

  // Linked Gmail accounts & invitation approval routes
  app.get('/api/tv/accounts', requireOwner, (_req, res) => {
    res.json({ accounts: linkedAccounts.map(serializeAccount) });
  });

  app.post('/api/tv/accounts/invite', requireOwner, (req, res) => {
    const email = sanitizeText(req.body?.email, 120).toLowerCase();
    if (!EMAIL_RE.test(email)) {
      res.status(400).json({ error: 'To‘g‘ri Gmail manzilini kiriting.' });
      return;
    }

    const rawToken = crypto.randomBytes(24).toString('base64url');
    const tokenHash = hashTokenSha256(rawToken);
    const now = Date.now();

    let existing = linkedAccounts.find((a) => a.email.toLowerCase() === email);
    if (existing) {
      existing.inviteTokenHash = tokenHash;
      existing.invitedAt = now;
      if (existing.status !== 'connected') {
        existing.status = 'pending';
      }
    } else {
      existing = {
        id: generateId(),
        email,
        displayName: '',
        status: 'pending',
        limitBytes: 15 * 1024 * 1024 * 1024,
        usageBytes: 0,
        invitedAt: now,
        connectedAt: null,
        inviteTokenHash: tokenHash,
      };
      linkedAccounts.push(existing);
    }

    saveLinkedAccounts(linkedAccounts);
    const inviteUrl = `${getBaseUrl(req)}/tasdiqlash/${rawToken}`;
    res.status(201).json({
      account: serializeAccount(existing),
      inviteUrl,
      accounts: linkedAccounts.map(serializeAccount),
    });
  });

  app.post('/api/tv/accounts/sync-quota', requireOwner, (req, res) => {
    const email = sanitizeText(req.body?.email, 120).toLowerCase();
    if (!EMAIL_RE.test(email)) {
      res.status(400).json({ error: "Noto'g'ri email." });
      return;
    }
    const displayName = sanitizeText(req.body?.displayName, 80);
    const limitBytes = Math.max(0, Number(req.body?.limitBytes) || 15 * 1024 * 1024 * 1024);
    const usageBytes = Math.max(0, Number(req.body?.usageBytes) || 0);
    const now = Date.now();

    let existing = linkedAccounts.find((a) => a.email.toLowerCase() === email);
    if (existing) {
      existing.displayName = displayName || existing.displayName;
      existing.status = 'connected';
      existing.limitBytes = limitBytes;
      existing.usageBytes = usageBytes;
      existing.connectedAt = existing.connectedAt || now;
      existing.inviteTokenHash = null;
    } else {
      existing = {
        id: generateId(),
        email,
        displayName,
        status: 'connected',
        limitBytes,
        usageBytes,
        invitedAt: now,
        connectedAt: now,
        inviteTokenHash: null,
      };
      linkedAccounts.unshift(existing);
    }

    saveLinkedAccounts(linkedAccounts);
    res.json({ accounts: linkedAccounts.map(serializeAccount) });
  });

  app.delete('/api/tv/accounts/:id', requireOwner, (req, res) => {
    const id = req.params.id;
    const idx = linkedAccounts.findIndex((a) => a.id === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Akkaunt topilmadi.' });
      return;
    }
    linkedAccounts.splice(idx, 1);
    saveLinkedAccounts(linkedAccounts);
    res.json({ accounts: linkedAccounts.map(serializeAccount) });
  });

  // Public invite preview & user approval completion routes
  app.get('/api/invites/:token', (req, res) => {
    const rawToken = req.params.token;
    if (!rawToken || rawToken.length < 16 || rawToken.length > 128) {
      res.status(400).json({ error: 'Havola noto‘g‘ri.' });
      return;
    }
    const tokenHash = hashTokenSha256(rawToken);
    const acc = linkedAccounts.find(
      (a) => a.inviteTokenHash && a.inviteTokenHash === tokenHash
    );
    if (!acc) {
      res.status(404).json({ error: 'Taklif havolasi topilmadi yoki eskirgan.' });
      return;
    }
    res.json({
      invite: {
        email: acc.email,
        status: acc.status,
        invitedAt: acc.invitedAt,
      },
    });
  });

  app.post('/api/invites/:token/accept', (req, res) => {
    const rawToken = req.params.token;
    if (!rawToken || rawToken.length < 16 || rawToken.length > 128) {
      res.status(400).json({ error: 'Havola noto‘g‘ri.' });
      return;
    }
    const tokenHash = hashTokenSha256(rawToken);
    const acc = linkedAccounts.find(
      (a) => a.inviteTokenHash && a.inviteTokenHash === tokenHash
    );
    if (!acc) {
      res.status(404).json({ error: 'Taklif havolasi topilmadi yoki allaqachon ishlatilgan.' });
      return;
    }

    const signedEmail = sanitizeText(req.body?.email, 120).toLowerCase();
    if (!EMAIL_RE.test(signedEmail)) {
      res.status(400).json({ error: 'Google akkaunt emaili aniqlanmadi.' });
      return;
    }

    acc.email = signedEmail;
    acc.displayName = sanitizeText(req.body?.displayName, 80);
    acc.limitBytes = Math.max(0, Number(req.body?.limitBytes) || 15 * 1024 * 1024 * 1024);
    acc.usageBytes = Math.max(0, Number(req.body?.usageBytes) || 0);
    acc.status = 'connected';
    acc.connectedAt = Date.now();
    acc.inviteTokenHash = null;

    saveLinkedAccounts(linkedAccounts);
    res.json({ ok: true, account: serializeAccount(acc) });
  });

  app.post('/api/tv/drive-token', requireOwner, (req, res) => {
    const rawToken = typeof req.body?.driveToken === 'string' ? req.body.driveToken.trim() : '';
    const email = sanitizeText(req.body?.email, 120).toLowerCase();
    if (rawToken && rawToken.length > 20) {
      inMemoryDriveTokens.set(email || 'default', {
        token: rawToken,
        expiresAt: Date.now() + 55 * 60 * 1000,
      });
      // Immediately clear any anonymous quota cooldown now that authenticated Drive API access is available
      driveQuotaCooldownUntil.clear();
    } else if (email) {
      inMemoryDriveTokens.delete(email);
    }
    res.json({ ok: true });
  });

  // Owner playlist management routes
  app.post('/api/tv/items', requireOwner, (req, res) => {
    upload.fields([
      { name: 'video', maxCount: 1 },
      { name: 'cover', maxCount: 1 },
    ])(req, res, async (err) => {
      if (err) {
        const message = err.message || 'Faylni yuklashda xatolik yuz berdi.';
        res.status(400).json({ error: message });
        return;
      }

      const files = req.files as { video?: Express.Multer.File[]; cover?: Express.Multer.File[] } | undefined;
      const videoFile = files?.video?.[0];
      const coverFile = files?.cover?.[0];

      if (!videoFile) {
        cleanupFile(coverFile);
        res.status(400).json({ error: 'Video faylni tanlang.' });
        return;
      }

      if (coverFile && coverFile.size > MAX_COVER_BYTES) {
        cleanupFile(videoFile);
        cleanupFile(coverFile);
        res.status(400).json({ error: 'Muqova rasmi 10 MB dan oshmasligi kerak.' });
        return;
      }

      const title = sanitizeText(req.body?.title, 120);
      if (!title) {
        cleanupFile(videoFile);
        cleanupFile(coverFile);
        res.status(400).json({ error: 'Kino yoki video nomini kiriting.' });
        return;
      }

      const description = sanitizeText(req.body?.description, 400);
      const clientDur = Number(req.body?.durationSec);
      let durationSec = Number.isFinite(clientDur) && clientDur > 0 ? Math.round(clientDur * 10) / 10 : 0;
      if (durationSec <= 0) {
        durationSec = await probeVideoDuration(videoFile.path);
      }
      if (durationSec <= 0) durationSec = 60;

      const playNow = req.body?.playNow === 'true' || req.body?.playNow === true;
      const addToSchedule =
        playNow || !(req.body?.addToSchedule === 'false' || req.body?.addToSchedule === false);

      const newItem: StoredTvItem = {
        id: generateId(),
        title,
        description,
        ageRating: sanitizeAgeRating(req.body?.ageRating),
        source: 'local',
        videoFilename: videoFile.filename,
        driveFileId: null,
        driveAccountEmail: null,
        driveFolderName: null,
        driveFileName: sanitizeText(videoFile.originalname, 180) || null,
        inSchedule: addToSchedule,
        mimeType: videoFile.mimetype || 'video/mp4',
        coverFilename: coverFile ? coverFile.filename : null,
        durationSec,
        videoSize: videoFile.size,
        createdAt: Date.now(),
      };

      playlistState.items.push(newItem);

      if (playNow) {
        const scheduled = getScheduledItems();
        const precedingSec = scheduled
          .slice(0, -1)
          .reduce((sum, it) => sum + Math.max(1, it.durationSec), 0);
        playlistState.anchorTime = Date.now() - precedingSec * 1000;
      }

      persistPlaylist(playlistState);
      broadcastTvState();
      res.status(201).json({ state: buildTvState() });
    });
  });

  // Register a video already uploaded directly to the owner's Google Drive (original quality)
  // Supports both application/json (no cover file) and multipart/form-data (with optional cover file).
  app.post('/api/tv/drive-items', requireOwner, (req, res) => {
    const handleRegister = (
      body: Record<string, unknown>,
      coverFile?: Express.Multer.File
    ) => {
      try {
        if (coverFile && coverFile.size > MAX_COVER_BYTES) {
          cleanupFile(coverFile);
          res.status(400).json({ error: 'Muqova rasmi 10 MB dan oshmasligi kerak.' });
          return;
        }

        const driveFileId = typeof body?.driveFileId === 'string' ? body.driveFileId.trim() : '';
        if (!DRIVE_FILE_ID_RE.test(driveFileId)) {
          cleanupFile(coverFile);
          res.status(400).json({ error: "Noto'g'ri Google Drive fayl identifikatori." });
          return;
        }

        const title = sanitizeText(body?.title, 120);
        if (!title) {
          cleanupFile(coverFile);
          res.status(400).json({ error: 'Kino yoki video nomini kiriting.' });
          return;
        }

        const description = sanitizeText(body?.description, 400);
        const rawDuration = Number(body?.durationSec);
        const durationSec = Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration * 10) / 10 : 60;
        const rawSize = Number(body?.videoSize);
        const videoSize = Number.isFinite(rawSize) && rawSize > 0 ? Math.round(rawSize) : 0;
        const rawMime = typeof body?.mimeType === 'string' ? body.mimeType.trim() : 'video/mp4';
        const mimeType = rawMime.startsWith('video/') ? rawMime.slice(0, 64) : 'video/mp4';

        const rawAccountEmail = sanitizeText(body?.driveAccountEmail, 120).toLowerCase();
        const driveAccountEmail = EMAIL_RE.test(rawAccountEmail) ? rawAccountEmail : null;
        const driveFolderName = sanitizeText(body?.driveFolderName, 80) || 'Efir TV';
        const driveFileName = sanitizeText(body?.driveFileName, 180) || null;
        const playNow = body?.playNow === 'true' || body?.playNow === true;
        const addToSchedule =
          playNow || !(body?.addToSchedule === 'false' || body?.addToSchedule === false);

        const ageRating = sanitizeAgeRating(body?.ageRating);

        // Avoid duplicating an already-registered Drive file; update metadata & schedule flag instead
        const existingItem = playlistState.items.find(
          (it) => it.source === 'drive' && it.driveFileId === driveFileId
        );
        if (existingItem) {
          existingItem.title = title;
          if (description) existingItem.description = description;
          if (typeof body?.ageRating === 'string') existingItem.ageRating = ageRating;
          if (driveAccountEmail) existingItem.driveAccountEmail = driveAccountEmail;
          existingItem.driveFolderName = driveFolderName;
          if (driveFileName) existingItem.driveFileName = driveFileName;
          if (durationSec > 0) existingItem.durationSec = durationSec;
          if (videoSize > 0) existingItem.videoSize = videoSize;
          if (coverFile) existingItem.coverFilename = coverFile.filename;
          if (addToSchedule) existingItem.inSchedule = true;
          if (playNow) {
            const scheduled = getScheduledItems();
            const idx = scheduled.findIndex((it) => it.id === existingItem.id);
            const precedingSec = scheduled
              .slice(0, Math.max(0, idx))
              .reduce((sum, it) => sum + Math.max(1, it.durationSec), 0);
            playlistState.anchorTime = Date.now() - precedingSec * 1000;
          }
          persistPlaylist(playlistState);
          broadcastTvState();
          res.status(200).json({ state: buildTvState(), item: serializeItem(existingItem) });
          return;
        }

        const newItem: StoredTvItem = {
          id: generateId(),
          title,
          description,
          ageRating,
          source: 'drive',
          videoFilename: null,
          driveFileId,
          driveAccountEmail,
          driveFolderName,
          driveFileName,
          inSchedule: addToSchedule,
          mimeType,
          coverFilename: coverFile ? coverFile.filename : null,
          durationSec,
          videoSize,
          createdAt: Date.now(),
        };

        playlistState.items.push(newItem);

        if (playNow) {
          const scheduled = getScheduledItems();
          const precedingSec = scheduled
            .slice(0, -1)
            .reduce((sum, it) => sum + Math.max(1, it.durationSec), 0);
          playlistState.anchorTime = Date.now() - precedingSec * 1000;
        }

        // Pre-flag remux need immediately by filename/mime before background ffprobe finishes
        if (isRemuxNeededByNameOrMime(driveFileName || title, mimeType)) {
          newItem.needsRemux = true;
        }

        persistPlaylist(playlistState);
        broadcastTvState();
        res.status(201).json({ state: buildTvState(), item: serializeItem(newItem) });

        // Probe real duration & codecs asynchronously so full movies never stay stuck at 60s
        probeRemoteDriveMedia(driveFileId)
          .then((probe) => {
            if (!probe) return;
            const target = playlistState.items.find((it) => it.id === newItem.id);
            if (!target) return;
            let changed = false;
            if (probe.durationSec > 0 && Math.abs(target.durationSec - probe.durationSec) > 1) {
              target.durationSec = probe.durationSec;
              changed = true;
            }
            if (target.needsRemux !== probe.needsRemux) {
              target.needsRemux = probe.needsRemux;
              changed = true;
            }
            target.videoCodec = probe.videoCodec;
            target.audioCodec = probe.audioCodec;
            target.width = probe.width;
            target.height = probe.height;
            target.containerFormat = probe.containerFormat;
            if (changed) {
              persistPlaylist(playlistState);
              broadcastTvState();
            }
          })
          .catch(() => {});
      } catch (innerErr) {
        cleanupFile(coverFile);
        console.error('Failed to register Drive item:', innerErr);
        res.status(500).json({
          error: innerErr instanceof Error ? innerErr.message : 'Katalogga saqlashda ichki xatolik.',
        });
      }
    };

    if (req.is('application/json')) {
      handleRegister((req.body || {}) as Record<string, unknown>);
      return;
    }

    upload.fields([{ name: 'cover', maxCount: 1 }])(req, res, (err) => {
      if (err) {
        res.status(400).json({ error: err.message || 'Muqova rasmini yuklab bo‘lmadi.' });
        return;
      }
      const files = req.files as { cover?: Express.Multer.File[] } | undefined;
      handleRegister((req.body || {}) as Record<string, unknown>, files?.cover?.[0]);
    });
  });

  app.put('/api/tv/settings', requireOwner, (req, res) => {
    const applySettings = (body: Record<string, unknown>, coverFile?: Express.Multer.File) => {
      try {
        if (coverFile && coverFile.size > MAX_COVER_BYTES) {
          cleanupFile(coverFile);
          res.status(400).json({ error: 'Rasm hajmi 10 MB dan oshmasligi kerak.' });
          return;
        }

        const next: StoredBroadcastSettings = { ...broadcastSettings };
        if (typeof body.channelName === 'string') {
          next.channelName = sanitizeText(body.channelName, 40) || 'Efir TV';
        }
        if (body.tickerEnabled !== undefined) {
          next.tickerEnabled = body.tickerEnabled === true || body.tickerEnabled === 'true';
        }
        if (typeof body.tickerText === 'string') {
          next.tickerText = sanitizeText(body.tickerText, 500);
        }
        if (body.tickerSpeedSec !== undefined) {
          const sp = Number(body.tickerSpeedSec);
          if (Number.isFinite(sp)) {
            next.tickerSpeedSec = Math.max(12, Math.min(80, Math.round(sp)));
          }
        }
        if (typeof body.offlineTitle === 'string') {
          next.offlineTitle = sanitizeText(body.offlineTitle, 120) || DEFAULT_SETTINGS.offlineTitle;
        }
        if (typeof body.offlineMessage === 'string') {
          next.offlineMessage = sanitizeText(body.offlineMessage, 300);
        }
        if (body.broadcastOffline !== undefined) {
          next.broadcastOffline =
            body.broadcastOffline === true || body.broadcastOffline === 'true';
        }
        if (body.premiereEnabled !== undefined) {
          next.premiereEnabled =
            body.premiereEnabled === true || body.premiereEnabled === 'true';
        }
        if (typeof body.premiereTitle === 'string') {
          next.premiereTitle = sanitizeText(body.premiereTitle, 120);
        }
        if (body.premiereStartsAt !== undefined) {
          const ts = Number(body.premiereStartsAt);
          next.premiereStartsAt = Number.isFinite(ts) && ts > 0 ? Math.floor(ts) : 0;
        }
        if (body.premiereItemId !== undefined) {
          if (typeof body.premiereItemId === 'string' && body.premiereItemId.trim()) {
            const candidate = body.premiereItemId.trim().slice(0, 64);
            const exists = playlistState.items.some((it) => it.id === candidate);
            next.premiereItemId = exists ? candidate : null;
          } else {
            next.premiereItemId = null;
          }
        }

        const prevOfflineFile = broadcastSettings.offlineImageFilename;
        if (body.clearOfflineImage === true || body.clearOfflineImage === 'true') {
          next.offlineImageFilename = null;
        }
        if (coverFile) {
          next.offlineImageFilename = coverFile.filename;
        }

        broadcastSettings = next;
        persistSettings(broadcastSettings);
        schedulePremiereTimer();

        if (prevOfflineFile && prevOfflineFile !== next.offlineImageFilename) {
          const stillUsed = playlistState.items.some((it) => it.coverFilename === prevOfflineFile);
          if (!stillUsed) {
            const fp = safeResolveWithin(COVERS_DIR, prevOfflineFile);
            if (fp) fs.unlink(fp, () => {});
          }
        }

        broadcastTvState();
        res.json({ state: buildTvState(), settings: serializeSettings() });
      } catch (err) {
        cleanupFile(coverFile);
        console.error('Failed to update broadcast settings:', err);
        res.status(500).json({ error: 'Sozlamalarni saqlashda xatolik yuz berdi.' });
      }
    };

    if (req.is('application/json')) {
      applySettings((req.body || {}) as Record<string, unknown>);
      return;
    }

    upload.fields([{ name: 'cover', maxCount: 1 }])(req, res, (err) => {
      if (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Rasm yuklanmadi.' });
        return;
      }
      const files = req.files as { cover?: Express.Multer.File[] } | undefined;
      applySettings((req.body || {}) as Record<string, unknown>, files?.cover?.[0]);
    });
  });

  app.patch('/api/tv/items/:id', requireOwner, (req, res) => {
    const id = req.params.id;
    if (!ITEM_ID_RE.test(id)) {
      res.status(400).json({ error: "Noto'g'ri ID." });
      return;
    }
    const item = playlistState.items.find((it) => it.id === id);
    if (!item) {
      res.status(404).json({ error: 'Video topilmadi.' });
      return;
    }
    const hasTitle = typeof req.body?.title === 'string';
    const hasDesc = typeof req.body?.description === 'string';
    const hasAge = typeof req.body?.ageRating === 'string';

    if (hasTitle) {
      const title = sanitizeText(req.body.title, 120);
      if (!title) {
        res.status(400).json({ error: 'Sarlavha bo‘sh bo‘lmasligi kerak.' });
        return;
      }
      item.title = title;
    }
    if (hasDesc) {
      item.description = sanitizeText(req.body.description, 400);
    }
    if (hasAge) {
      item.ageRating = sanitizeAgeRating(req.body.ageRating);
    }
    if (!hasTitle && !hasDesc && !hasAge) {
      res.status(400).json({ error: "O'zgartirish uchun ma'lumot yuborilmadi." });
      return;
    }
    persistPlaylist(playlistState);
    broadcastTvState();
    res.json({ state: buildTvState() });
  });

  app.post('/api/tv/reorder', requireOwner, (req, res) => {
    const orderedIds = req.body?.orderedIds;
    const scheduled = getScheduledItems();
    if (!Array.isArray(orderedIds) || orderedIds.length !== scheduled.length) {
      res.status(400).json({ error: "Noto'g'ri tartib ro'yxati." });
      return;
    }
    const byId = new Map(scheduled.map((it) => [it.id, it]));
    const nextScheduled: StoredTvItem[] = [];
    for (const id of orderedIds) {
      if (typeof id !== 'string') {
        res.status(400).json({ error: "Noto'g'ri ID." });
        return;
      }
      const found = byId.get(id);
      if (!found) {
        res.status(400).json({ error: 'Tartibda topilmagan video bor.' });
        return;
      }
      nextScheduled.push(found);
      byId.delete(id);
    }
    const unscheduled = playlistState.items.filter((it) => it.inSchedule === false);
    playlistState.items = [...nextScheduled, ...unscheduled];
    persistPlaylist(playlistState);
    broadcastTvState();
    res.json({ state: buildTvState() });
  });

  app.post('/api/tv/items/:id/schedule', requireOwner, (req, res) => {
    const id = req.params.id;
    const item = playlistState.items.find((it) => it.id === id);
    if (!item) {
      res.status(404).json({ error: 'Video topilmadi.' });
      return;
    }
    const playNow = Boolean(req.body?.playNow);
    const inSchedule = playNow ? true : Boolean(req.body?.inSchedule);
    item.inSchedule = inSchedule;

    if (playNow) {
      const scheduled = getScheduledItems();
      const idx = scheduled.findIndex((it) => it.id === id);
      const precedingSec = scheduled
        .slice(0, Math.max(0, idx))
        .reduce((sum, it) => sum + Math.max(1, it.durationSec), 0);
      playlistState.anchorTime = Date.now() - precedingSec * 1000;
    }

    persistPlaylist(playlistState);
    broadcastTvState();
    res.json({ state: buildTvState() });
  });

  app.post('/api/tv/play-now/:id', requireOwner, (req, res) => {
    const id = req.params.id;
    const item = playlistState.items.find((it) => it.id === id);
    if (!item) {
      res.status(404).json({ error: 'Video topilmadi.' });
      return;
    }
    item.inSchedule = true;
    const scheduled = getScheduledItems();
    const idx = scheduled.findIndex((it) => it.id === id);
    const precedingSec = scheduled
      .slice(0, Math.max(0, idx))
      .reduce((sum, it) => sum + Math.max(1, it.durationSec), 0);
    playlistState.anchorTime = Date.now() - precedingSec * 1000;
    persistPlaylist(playlistState);
    broadcastTvState();
    res.json({ state: buildTvState() });
  });

  app.delete('/api/tv/items/:id', requireOwner, (req, res) => {
    const id = req.params.id;
    const idx = playlistState.items.findIndex((it) => it.id === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Video topilmadi.' });
      return;
    }
    const [removed] = playlistState.items.splice(idx, 1);
    persistPlaylist(playlistState);

    if (removed.videoFilename) {
      const stillUsedVideo = playlistState.items.some((it) => it.videoFilename === removed.videoFilename);
      if (!stillUsedVideo) {
        const vp = safeResolveWithin(UPLOADS_DIR, removed.videoFilename);
        if (vp) fs.unlink(vp, () => {});
      }
    }
    if (removed.coverFilename) {
      const stillUsedCover = playlistState.items.some((it) => it.coverFilename === removed.coverFilename);
      if (!stillUsedCover) {
        const cp = safeResolveWithin(COVERS_DIR, removed.coverFilename);
        if (cp) fs.unlink(cp, () => {});
      }
    }

    broadcastTvState();
    res.json({ state: buildTvState() });
  });

  // Safe media streaming routes
  app.get('/api/videos/:filename', (req, res) => {
    const filename = req.params.filename;
    if (!VIDEO_FILENAME_RE.test(filename)) {
      res.status(400).json({ error: "Noto'g'ri fayl nomi." });
      return;
    }
    const filePath = safeResolveWithin(UPLOADS_DIR, filename);
    if (!filePath) {
      res.status(400).json({ error: "Ruxsat etilmagan yo'l." });
      return;
    }
    const ext = path.extname(filename).toLowerCase();
    streamMediaWithRanges(req, res, filePath, MIME_BY_EXT[ext] || 'video/mp4');
  });

  // Internal loopback-only bounded 8 MB chunk streamer for Google Drive files.
  // Google Drive returns 200 HTML ("Quota exceeded") on open-ended Range: bytes=0- requests for large files,
  // but reliably serves 206 Partial Content binary video bytes on bounded byte ranges.
  app.get('/api/_drive-raw/:fileId', async (req, res) => {
    const remoteIp = req.socket.remoteAddress || '';
    const isLoopback =
      remoteIp === '127.0.0.1' ||
      remoteIp === '::1' ||
      remoteIp === '::ffff:127.0.0.1';
    if (!isLoopback) {
      res.status(403).end();
      return;
    }

    const fileId = req.params.fileId;
    if (!DRIVE_FILE_ID_RE.test(fileId)) {
      res.status(400).end();
      return;
    }
    const item = playlistState.items.find((it) => it.source === 'drive' && it.driveFileId === fileId);
    if (!item) {
      res.status(404).end();
      return;
    }

    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    let start = match && match[1] ? Number(match[1]) : 0;
    const requestedEnd = match && match[2] ? Number(match[2]) : null;
    if (!Number.isFinite(start) || start < 0) start = 0;

    let knownTotal = DRIVE_SIZE_CACHE.get(fileId) || (item.videoSize > 0 ? item.videoSize : 0);
    const controller = new AbortController();
    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        controller.abort();
      }
    });

    try {
      // Serve instant RAM/disk-cached head/tail ranges so ffmpeg MKV seeking starts in < 5ms
      const cachedHead = loadCachedHead(fileId);
      const cachedTail = loadCachedTail(fileId, knownTotal);

      if (
        cachedHead &&
        knownTotal > 0 &&
        requestedEnd !== null &&
        start >= 0 &&
        requestedEnd < cachedHead.length &&
        requestedEnd >= start
      ) {
        const slice = cachedHead.subarray(start, requestedEnd + 1);
        res.status(206);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Length', String(slice.length));
        res.setHeader('Content-Range', `bytes ${start}-${requestedEnd}/${knownTotal}`);
        res.end(slice);
        return;
      }

      if (
        cachedTail &&
        knownTotal > 0 &&
        start >= cachedTail.start &&
        start < knownTotal
      ) {
        const effEnd =
          requestedEnd !== null && Number.isFinite(requestedEnd) && requestedEnd >= start
            ? Math.min(requestedEnd, knownTotal - 1)
            : knownTotal - 1;
        const relStart = start - cachedTail.start;
        const relEnd = effEnd - cachedTail.start + 1;
        if (relEnd <= cachedTail.data.length) {
          const slice = cachedTail.data.subarray(relStart, relEnd);
          res.status(match ? 206 : 200);
          res.setHeader('Content-Type', 'application/octet-stream');
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Content-Length', String(slice.length));
          if (match) {
            res.setHeader('Content-Range', `bytes ${start}-${effEnd}/${knownTotal}`);
          }
          res.end(slice);
          return;
        }
      }

      const pipeWebBody = async (response: Response, allowCapture: boolean, captureHead = false, captureTail = false, capturedParts: Buffer[] = [], state = { bytes: 0 }): Promise<number> => {
        if (!response.body) return 0;
        const reader = response.body.getReader();
        let written = 0;
        try {
          while (!clientClosed) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            const buf = Buffer.from(value);
            written += buf.length;
            if (allowCapture && (captureHead || captureTail)) {
              const limit = captureHead ? DRIVE_HEAD_CACHE_BYTES : DRIVE_TAIL_CACHE_BYTES;
              if (state.bytes < limit) {
                const take = Math.min(buf.length, limit - state.bytes);
                capturedParts.push(take === buf.length ? buf : buf.subarray(0, take));
                state.bytes += take;
              }
            }
            if (!res.write(buf)) {
              await new Promise<void>((resolve) => {
                const onDrain = () => {
                  res.removeListener('close', onClose);
                  resolve();
                };
                const onClose = () => {
                  res.removeListener('drain', onDrain);
                  resolve();
                };
                res.once('drain', onDrain);
                res.once('close', onClose);
              });
            }
          }
        } finally {
          reader.releaseLock();
        }
        return written;
      };

      // Fast path: when ffmpeg sends open-ended Range: bytes=0- and we already have cachedHead in RAM,
      // stream cachedHead immediately (< 1ms) with ZERO Drive network hit before continuing lazily past it.
      if (start === 0 && cachedHead && knownTotal > 0) {
        const finalEnd =
          requestedEnd !== null && Number.isFinite(requestedEnd) && requestedEnd >= 0
            ? Math.min(requestedEnd, knownTotal - 1)
            : knownTotal - 1;
        res.status(match ? 206 : 200);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Length', String(finalEnd + 1));
        if (match) {
          res.setHeader('Content-Range', `bytes 0-${finalEnd}/${knownTotal}`);
        }
        const headSlice = finalEnd + 1 < cachedHead.length ? cachedHead.subarray(0, finalEnd + 1) : cachedHead;
        if (!res.write(headSlice)) {
          await new Promise<void>((resolve) => {
            const onDrain = () => {
              res.removeListener('close', onClose);
              resolve();
            };
            const onClose = () => {
              res.removeListener('drain', onDrain);
              resolve();
            };
            res.once('drain', onDrain);
            res.once('close', onClose);
          });
        }
        let cursor = headSlice.length;
        while (!clientClosed && cursor <= finalEnd) {
          const nextEnd = Math.min(finalEnd, cursor + DRIVE_CHUNK_BYTES - 1);
          const chunkRes = await fetchDriveChunkWithRetry(
            fileId,
            cursor,
            nextEnd,
            controller.signal,
            item.driveAccountEmail
          );
          if (!chunkRes || clientClosed) {
            cancelResponseBody(chunkRes);
            break;
          }
          const written = await pipeWebBody(chunkRes, false);
          if (written === 0) break;
          cursor += written;
        }
        if (!res.writableEnded) res.end();
        return;
      }

      // Use a small fast first burst when probing/seeking near start or tail, then ramp to 8 MB chunks
      const isTailRead = knownTotal > 0 && knownTotal - start <= DRIVE_TAIL_CACHE_BYTES * 2;
      const firstMaxSpan =
        isTailRead || start === 0
          ? 512 * 1024
          : Math.min(DRIVE_CHUNK_BYTES, 2 * 1024 * 1024);

      const rawEnd =
        requestedEnd !== null && Number.isFinite(requestedEnd) && requestedEnd >= start
          ? knownTotal > 0
            ? Math.min(requestedEnd, knownTotal - 1)
            : requestedEnd
          : knownTotal > 0
            ? knownTotal - 1
            : start + firstMaxSpan - 1;
      const firstChunkEnd = Math.min(rawEnd, start + firstMaxSpan - 1);
      const firstRes = await fetchDriveChunkWithRetry(
        fileId,
        start,
        firstChunkEnd,
        controller.signal,
        item.driveAccountEmail
      );
      if (clientClosed) {
        cancelResponseBody(firstRes);
        return;
      }

      if (!firstRes) {
        driveQuotaCooldownUntil.set(fileId, Date.now() + 15000);
        console.warn('Drive raw chunk temporarily unavailable (quota/rate limit):', fileId, start, firstChunkEnd);
        if (!res.headersSent) res.status(503).end();
        return;
      }

      const detectedTotal = parseTotalSizeFromContentRange(firstRes.headers.get('content-range'));
      if (detectedTotal > 0) {
        knownTotal = detectedTotal;
        DRIVE_SIZE_CACHE.set(fileId, detectedTotal);
      }

      const finalEnd =
        requestedEnd !== null && Number.isFinite(requestedEnd) && requestedEnd >= start
          ? knownTotal > 0
            ? Math.min(requestedEnd, knownTotal - 1)
            : requestedEnd
          : knownTotal > 0
            ? knownTotal - 1
            : firstChunkEnd;

      res.status(match ? 206 : 200);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Accept-Ranges', 'bytes');
      if (knownTotal > 0) {
        res.setHeader('Content-Length', String(finalEnd - start + 1));
        if (match) {
          res.setHeader('Content-Range', `bytes ${start}-${finalEnd}/${knownTotal}`);
        }
      }

      const captureHead = start === 0 && !DRIVE_HEAD_CACHE.has(fileId);
      const captureTail =
        knownTotal > 0 &&
        !DRIVE_TAIL_CACHE.has(fileId) &&
        start >= Math.max(0, knownTotal - DRIVE_TAIL_CACHE_BYTES);
      const capturedParts: Buffer[] = [];
      const captureState = { bytes: 0 };

      const firstWritten = await pipeWebBody(firstRes, true, captureHead, captureTail, capturedParts, captureState);
      if (captureState.bytes > 0) {
        if (captureHead && captureState.bytes >= Math.min(DRIVE_HEAD_CACHE_BYTES, knownTotal || DRIVE_HEAD_CACHE_BYTES)) {
          saveCachedHead(fileId, Buffer.concat(capturedParts));
        } else if (captureTail && knownTotal > 0 && start + firstWritten >= knownTotal) {
          saveCachedTail(fileId, start, Buffer.concat(capturedParts));
        }
      }
      let cursor = start + firstWritten;

      // Stream remaining bounded chunks seamlessly until finalEnd
      while (!clientClosed && cursor <= finalEnd) {
        const nextEnd = Math.min(finalEnd, cursor + DRIVE_CHUNK_BYTES - 1);
        const chunkRes = await fetchDriveChunkWithRetry(
          fileId,
          cursor,
          nextEnd,
          controller.signal,
          item.driveAccountEmail
        );
        if (!chunkRes || clientClosed) {
          cancelResponseBody(chunkRes);
          break;
        }
        const written = await pipeWebBody(chunkRes, false);
        if (written === 0) break;
        cursor += written;
      }

      if (!res.writableEnded) res.end();
    } catch {
      if (!clientClosed && !res.headersSent) res.status(502).end();
      else if (!res.writableEnded) res.end();
    }
  });

  // High-speed original-quality Google Drive streaming proxy
  // - For browser-native MP4/WebM: direct HTTP 206 Range byte streaming via bounded chunks
  // - For MKV/AVI/TS/non-AAC: live lossless ffmpeg remux to fragmented MP4 with ?t=<offsetSec> seeking
  app.get('/api/drive-stream/:fileId', async (req, res) => {
    const fileId = req.params.fileId;
    if (!DRIVE_FILE_ID_RE.test(fileId)) {
      res.status(400).json({ error: "Noto'g'ri Google Drive fayl identifikatori." });
      return;
    }

    // Strict allowlist: only stream Drive files registered in the Efir TV catalog
    const item = playlistState.items.find((it) => it.source === 'drive' && it.driveFileId === fileId);
    if (!item) {
      res.status(404).json({ error: 'Video efir ro‘yxatida topilmadi.' });
      return;
    }

    const localRawUrl = buildLocalRawDriveUrl(fileId);
    const forceRemux = req.query.remux === '1';
    const shouldRemux =
      forceRemux ||
      (typeof item.needsRemux === 'boolean'
        ? item.needsRemux
        : isRemuxNeededByNameOrMime(item.driveFileName || item.title, item.mimeType));

    if (shouldRemux) {
      const rawOffset = Number(req.query.t);
      const maxDur = item.durationSec > 1 ? Math.max(0, item.durationSec - 2) : 0;
      const offsetSec =
        Number.isFinite(rawOffset) && rawOffset > 0
          ? Math.min(Math.floor(rawOffset), maxDur > 0 ? Math.floor(maxDur) : 86400)
          : 0;

      const videoCodec = (item.videoCodec || '').toLowerCase();
      const audioCodec = (item.audioCodec || '').toLowerCase();
      const canCopyVideo = !videoCodec || videoCodec === 'h264';
      const canCopyAudio = !audioCodec || audioCodec === 'aac' || audioCodec === 'mp3';

      const activeToken = getActiveDriveToken(item.driveAccountEmail);

      // When streaming anonymously (no owner OAuth token in memory), do a quick 64 KB preflight check
      // before spawning ffmpeg so we avoid spawning failing ffmpeg processes during temporary Drive quota blocks.
      if (!activeToken) {
        const blocked = await isAnonymousDriveQuotaBlocked(fileId);
        if (blocked) {
          res.status(503).json({
            error: 'Google Drive vaqtinchalik yuklash limitiga tushdi. Boshqaruv → Akkauntlar bo‘limidan Google Drive’ga qayta ulaning.',
            code: 'DRIVE_QUOTA',
          });
          return;
        }
      }

      // Build ffmpeg input sources in priority order:
      // 1) Authenticated Drive v3 alt=media API (if owner OAuth token is in memory) — zero anonymous quota issues
      // 2) Loopback bounded-Range proxy (/api/_drive-raw/:fileId) — ALWAYS sends bounded bytes=A-B so Drive returns
      //    206 binary video instead of 200 HTML quota pages, and serves RAM-cached head/tail for ~2.5s MKV seeks
      const candidates: Array<{ url: string; headers?: string; remote?: boolean }> = [];
      if (activeToken) {
        candidates.push({
          url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
          headers: `Authorization: Bearer ${activeToken}\r\n`,
          remote: true,
        });
      }
      candidates.push({
        url: localRawUrl,
        remote: false,
      });

      let clientClosed = false;
      let activeFf: ReturnType<typeof spawn> | null = null;
      let headersCommitted = false;

      const killActive = () => {
        if (activeFf && !activeFf.killed) {
          try {
            activeFf.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
        activeFf = null;
      };

      res.on('close', () => {
        if (!res.writableEnded) {
          clientClosed = true;
          killActive();
        }
      });

      const runCandidate = (index: number) => {
        if (clientClosed) return;
        const candidate = candidates[index];
        if (!candidate) {
          if (!headersCommitted && !res.headersSent) {
            res.status(502).json({
              error: 'Google Drive video oqimini ochib bo‘lmadi. Qaytadan urinib ko‘ring.',
            });
          } else if (!res.writableEnded) {
            res.end();
          }
          return;
        }

        const args: string[] = [
          '-loglevel',
          'error',
          '-analyzeduration',
          '1000000',
          '-probesize',
          '1000000',
          '-fflags',
          '+genpts+discardcorrupt',
        ];
        if (candidate.remote) {
          args.push(
            '-user_agent',
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
            '-reconnect',
            '1',
            '-reconnect_streamed',
            '1',
            '-reconnect_delay_max',
            '2'
          );
        }
        if (candidate.headers) {
          args.push('-headers', candidate.headers);
        }
        if (offsetSec > 0) {
          args.push('-ss', String(offsetSec));
        }
        args.push(
          '-i',
          candidate.url,
          '-map',
          '0:v:0',
          '-map',
          '0:a:0?',
          '-sn',
          ...(canCopyVideo
            ? ['-c:v', 'copy']
            : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p']),
          ...(canCopyAudio
            ? ['-c:a', 'copy']
            : ['-c:a', 'aac', '-b:a', '192k', '-ac', '2']),
          '-avoid_negative_ts',
          'make_zero',
          '-frag_duration',
          '1000000',
          '-flush_packets',
          '1',
          '-f',
          'mp4',
          '-movflags',
          'frag_keyframe+empty_moov+default_base_moof',
          'pipe:1'
        );

        const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
        activeFf = ff;
        let wroteBytes = false;
        let stderrBuf = '';

        ff.stderr.on('data', (chunk) => {
          if (stderrBuf.length < 2000) stderrBuf += chunk.toString('utf-8');
        });

        ff.stdout.on('data', (chunk: Buffer) => {
          if (clientClosed) return;
          if (!headersCommitted) {
            headersCommitted = true;
            res.status(200);
            res.setHeader('Content-Type', 'video/mp4');
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('X-Accel-Buffering', 'no');
          }
          wroteBytes = true;
          if (!res.write(chunk)) {
            ff.stdout.pause();
            res.once('drain', () => {
              if (!clientClosed && activeFf === ff) ff.stdout.resume();
            });
          }
        });

        ff.on('error', (err) => {
          console.error('ffmpeg remux spawn error:', err);
          if (activeFf === ff) activeFf = null;
          if (!wroteBytes && !clientClosed && index + 1 < candidates.length) {
            runCandidate(index + 1);
          } else if (!headersCommitted && !res.headersSent) {
            res.status(502).json({ error: 'Videoni oqimga o‘girib bo‘lmadi.' });
          } else if (!res.writableEnded) {
            res.end();
          }
        });

        ff.on('close', (code) => {
          if (activeFf === ff) activeFf = null;
          if (clientClosed) return;
          if (!wroteBytes && index + 1 < candidates.length) {
            if (stderrBuf) {
              console.warn(`ffmpeg candidate ${index} produced 0 bytes (code ${code}), falling back:`, stderrBuf.slice(0, 200));
            }
            runCandidate(index + 1);
            return;
          }
          if (code && code !== 0 && stderrBuf && !clientClosed) {
            if (/5XX|Server Error|Quota|Invalid data/i.test(stderrBuf)) {
              console.warn('ffmpeg remux temporarily interrupted:', code, stderrBuf.slice(0, 220));
            } else {
              console.error('ffmpeg remux exited with code', code, stderrBuf.slice(0, 400));
            }
          }
          if (!headersCommitted && !res.headersSent) {
            const hasToken = Boolean(getActiveDriveToken(item.driveAccountEmail));
            res.status(503).json({
              error: hasToken
                ? 'Google Drive video oqimini ochib bo‘lmadi. Qaytadan urinib ko‘ring.'
                : 'Google Drive vaqtinchalik yuklash limitiga tushdi. Boshqaruv → Akkauntlar bo‘limidan Google Drive’ga qayta ulaning.',
            });
          } else if (!res.writableEnded) {
            res.end();
          }
        });
      };

      runCandidate(0);
      return;
    }

    // Native browser MP4/WebM HTTP Range streaming via bounded local Drive proxy
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    const headers: Record<string, string> = {};
    if (typeof req.headers.range === 'string') {
      headers['Range'] = req.headers.range;
    }

    try {
      const upstream = await fetch(localRawUrl, {
        headers,
        signal: controller.signal,
      });

      if (!upstream.ok && upstream.status !== 206) {
        res.status(upstream.status === 404 ? 404 : 502).json({
          error: 'Google Drive’dan videoni oqimda uzatib bo‘lmadi.',
        });
        return;
      }

      const rawType = (item.mimeType || 'video/mp4').toLowerCase();
      const safeType =
        rawType === 'video/matroska'
          ? 'video/x-matroska'
          : rawType.startsWith('video/')
            ? rawType
            : 'video/mp4';
      res.status(upstream.status);
      res.setHeader('Content-Type', safeType);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
      const contentLength = upstream.headers.get('content-length');
      if (contentLength) res.setHeader('Content-Length', contentLength);

      if (!upstream.body) {
        res.end();
        return;
      }

      const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeReadableStream<Uint8Array>);
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.destroy();
      });
      nodeStream.pipe(res);
    } catch {
      if (!res.headersSent) {
        res.status(502).json({ error: 'Google Drive aloqasida xatolik.' });
      }
    }
  });

  app.get('/api/covers/:filename', (req, res) => {
    const filename = req.params.filename;
    if (!COVER_FILENAME_RE.test(filename)) {
      res.status(400).json({ error: "Noto'g'ri rasm nomi." });
      return;
    }
    const filePath = safeResolveWithin(COVERS_DIR, filename);
    if (!filePath || !fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Rasm topilmadi.' });
      return;
    }
    const ext = path.extname(filename).toLowerCase();
    res.setHeader('Content-Type', MIME_BY_EXT[ext] || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    fs.createReadStream(filePath).pipe(res);
  });

  // Guarantee JSON error responses on /api/* instead of HTML error pages
  app.use('/api', (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('API error:', err);
    if (res.headersSent) return;
    const message = err instanceof Error ? err.message : 'Serverda ichki xatolik yuz berdi.';
    res.status(500).json({ error: message });
  });

  // Vite dev / static production serving
  let viteServer: import('vite').ViteDevServer | null = null;
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    viteServer = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.use(viteServer.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { index: false }));
  }

  app.get('*', async (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/ws') {
      next();
      return;
    }
    try {
      const htmlPath = IS_PROD
        ? path.resolve(__dirname, 'dist', 'index.html')
        : path.resolve(__dirname, 'index.html');
      let template = fs.readFileSync(htmlPath, 'utf-8');
      if (viteServer) {
        template = await viteServer.transformIndexHtml(req.originalUrl, template);
      }
      res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(template);
    } catch (err) {
      next(err);
    }
  });

  const server = http.createServer(app);
  server.requestTimeout = 0;
  server.timeout = 0;
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    connectedViewers.add(ws);
    ws.send(JSON.stringify({ type: 'tv:state', state: buildTvState() }));
    broadcastTvState();

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf-8'));
        if (msg?.type === 'ping') {
          ws.send(JSON.stringify({ type: 'tv:state', state: buildTvState() }));
        }
      } catch {
        // ignore invalid frames
      }
    });

    ws.on('close', () => {
      connectedViewers.delete(ws);
      broadcastTvState();
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Efir TV 24/7 server listening on http://localhost:${PORT}`);
    schedulePremiereTimer();

    // Background probe for any existing Drive videos missing real duration or codec metadata
    (async () => {
      for (const it of playlistState.items) {
        if (it.source !== 'drive' || !it.driveFileId) continue;
        const needsProbe =
          !it.videoCodec ||
          typeof it.needsRemux !== 'boolean' ||
          it.durationSec <= 60;
        if (!needsProbe) continue;
        try {
          const probe = await probeRemoteDriveMedia(it.driveFileId);
          if (!probe) continue;
          let changed = false;
          if (probe.durationSec > 0 && Math.abs(it.durationSec - probe.durationSec) > 1) {
            it.durationSec = probe.durationSec;
            changed = true;
          }
          if (it.needsRemux !== probe.needsRemux) {
            it.needsRemux = probe.needsRemux;
            changed = true;
          }
          it.videoCodec = probe.videoCodec;
          it.audioCodec = probe.audioCodec;
          it.width = probe.width;
          it.height = probe.height;
          it.containerFormat = probe.containerFormat;
          if (changed) {
            persistPlaylist(playlistState);
            broadcastTvState();
            console.log(`Probed Drive video "${it.title}": ${it.durationSec}s, remux=${it.needsRemux}`);
          }
        } catch {
          // ignore background probe failures
        }
      }

      // Pre-warm RAM head/tail cache for scheduled Drive videos so the very first viewer starts in ~2.5s
      for (const it of getScheduledItems()) {
        if (it.source !== 'drive' || !it.driveFileId) continue;
        const fid = it.driveFileId;
        try {
          if (!loadCachedHead(fid)) {
            const ac = new AbortController();
            const headRes = await fetchDriveChunkWithRetry(fid, 0, DRIVE_HEAD_CACHE_BYTES - 1, ac.signal, it.driveAccountEmail);
            if (headRes) {
              const total = parseTotalSizeFromContentRange(headRes.headers.get('content-range'));
              if (total > 0) DRIVE_SIZE_CACHE.set(fid, total);
              const buf = Buffer.from(await headRes.arrayBuffer());
              if (buf.length > 0) saveCachedHead(fid, buf);
            }
          }
          const knownTotal = DRIVE_SIZE_CACHE.get(fid) || it.videoSize || 0;
          if (knownTotal > DRIVE_TAIL_CACHE_BYTES && !loadCachedTail(fid, knownTotal)) {
            const start = knownTotal - DRIVE_TAIL_CACHE_BYTES;
            const ac = new AbortController();
            const tailRes = await fetchDriveChunkWithRetry(fid, start, knownTotal - 1, ac.signal, it.driveAccountEmail);
            if (tailRes) {
              const buf = Buffer.from(await tailRes.arrayBuffer());
              if (buf.length > 0) saveCachedTail(fid, start, buf);
            }
          }
        } catch {
          // ignore warm-up errors
        }
      }
    })();
  });
}

startServer().catch((err) => {
  console.error('Server failed to start:', err);
  process.exit(1);
});
