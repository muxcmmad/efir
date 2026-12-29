export interface DriveQuotaInfo {
  limitBytes: number;
  usageBytes: number;
  email: string;
  displayName: string;
}

export interface DriveUploadedFile {
  id: string;
  name: string;
  size: number;
  mimeType: string;
}

export interface DriveListedFile {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  createdTime: string;
  thumbnailLink?: string;
  parents?: string[];
  folderName?: string;
}

export interface UploadProgressInfo {
  uploadedBytes: number;
  totalBytes: number;
  percent: number;
  bytesPerSec: number;
}

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1';
const CHUNK_SIZE = 16 * 1024 * 1024;
export const EFIR_FOLDER_NAME = 'Efir TV';

function encodeBase64UrlUtf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function encodeMimeHeaderUtf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `=?UTF-8?B?${btoa(binary)}?=`;
}

export function extractGoogleConsoleUrl(message: string): string | null {
  const match = /https:\/\/console\.(?:developers|cloud)\.google\.com\/[^\s)\]]+/.exec(message);
  return match ? match[0] : null;
}

async function parseGoogleError(res: Response, fallback: string): Promise<Error> {
  if (res.status === 401) {
    return new Error('UNAUTHORIZED');
  }
  const errData = await res.json().catch(() => ({}));
  const rawMsg: string = errData?.error?.message || '';
  const reason: string = errData?.error?.errors?.[0]?.reason || '';

  if (
    res.status === 403 &&
    (/not been used|disabled/i.test(rawMsg) || reason === 'accessNotConfigured')
  ) {
    const isGmail = /gmail\.googleapis\.com|Gmail API/i.test(rawMsg);
    const apiName = isGmail ? 'Gmail API' : 'Google Drive API';
    const url = extractGoogleConsoleUrl(rawMsg);
    return new Error(
      `${apiName} Google loyihada yoqilmagan. Uni yoqib, 1–2 daqiqa kuting va qayta urinib ko‘ring.${url ? ` ${url}` : ''}`
    );
  }
  if (
    res.status === 403 &&
    (/insufficient|scope|permission/i.test(rawMsg) ||
      reason === 'insufficientPermissions' ||
      reason === 'forbidden')
  ) {
    return new Error(
      `Google Drive ruxsati yetarli emas. Akkauntdan chiqib, qaytadan kiring va Google Drive ruxsatini belgilang.${rawMsg ? ` (${rawMsg})` : ''}`
    );
  }
  return new Error(rawMsg ? `${fallback} (${rawMsg})` : `${fallback} (HTTP ${res.status}).`);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 15000
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
  const externalSignal = init.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      window.clearTimeout(timeoutId);
      throw new DOMException('Request aborted', 'AbortError');
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError' && !externalSignal?.aborted) {
      throw new Error('Google Drive javob bermadi (vaqt tugadi). Qayta urinib ko‘ring.');
    }
    throw err;
  } finally {
    window.clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function fetchDriveQuota(accessToken: string): Promise<DriveQuotaInfo> {
  const res = await fetchWithTimeout(
    `${DRIVE_API}/about?fields=storageQuota,user`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
    12000
  );
  if (!res.ok) {
    throw await parseGoogleError(res, 'Google Drive xotira holatini olib bo‘lmadi');
  }
  const data = await res.json();
  const limitRaw = Number(data?.storageQuota?.limit);
  const usageRaw = Number(data?.storageQuota?.usage);
  return {
    limitBytes: Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 15 * 1024 * 1024 * 1024,
    usageBytes: Number.isFinite(usageRaw) && usageRaw >= 0 ? usageRaw : 0,
    email: data?.user?.emailAddress || '',
    displayName: data?.user?.displayName || '',
  };
}

export async function sendGmailInviteEmail(
  accessToken: string,
  toEmail: string,
  inviteUrl: string,
  ownerEmail?: string
): Promise<void> {
  const subject = 'Efir TV — Google Drive xotirangizni ulash taklifi';
  const senderLabel = ownerEmail ? ownerEmail : 'Efir TV';
  const textBody = [
    'Assalomu alaykum!',
    '',
    `${senderLabel} sizni Efir TV uchun Google Drive xotirangizni (15 GB) ulashga taklif qilmoqda.`,
    '',
    'Ushbu havolani ochib, Google akkauntingiz orqali tasdiqlashingiz mumkin:',
    inviteUrl,
    '',
    'Agar bu taklifni kutmagan bo‘lsangiz, xabarga e’tibor bermang.',
  ].join('\r\n');

  const rawMessage = [
    `To: ${toEmail}`,
    `Subject: ${encodeMimeHeaderUtf8(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    btoa(
      Array.from(new TextEncoder().encode(textBody))
        .map((b) => String.fromCharCode(b))
        .join('')
    ),
  ].join('\r\n');

  const res = await fetchWithTimeout(
    `${GMAIL_API}/users/me/messages/send`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        raw: encodeBase64UrlUtf8(rawMessage),
      }),
    },
    15000
  );

  if (!res.ok) {
    throw await parseGoogleError(res, 'Gmail orqali taklif yuborib bo‘lmadi');
  }
}

export async function findOrCreateEfirFolder(
  accessToken: string,
  signal?: AbortSignal
): Promise<{ id: string; name: string }> {
  const query = encodeURIComponent(
    `name = '${EFIR_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const searchRes = await fetchWithTimeout(
    `${DRIVE_API}/files?q=${query}&fields=files(id,name)&pageSize=5`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal,
    },
    12000
  );
  if (searchRes.status === 401) throw new Error('UNAUTHORIZED');
  if (searchRes.ok) {
    const searchData = await searchRes.json();
    const existing = searchData?.files?.[0];
    if (existing?.id) return { id: existing.id as string, name: existing.name || EFIR_FOLDER_NAME };
  }

  const createRes = await fetchWithTimeout(
    `${DRIVE_API}/files?fields=id,name`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: EFIR_FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder',
      }),
      signal,
    },
    12000
  );
  if (!createRes.ok) {
    throw await parseGoogleError(createRes, `Google Drive’da "${EFIR_FOLDER_NAME}" papkasini yaratib bo‘lmadi`);
  }
  const created = await createRes.json();
  if (!created?.id) {
    throw new Error(`Google Drive’da "${EFIR_FOLDER_NAME}" papkasi identifikatori qaytmadi.`);
  }
  return { id: created.id as string, name: created.name || EFIR_FOLDER_NAME };
}

const VIDEO_FILE_EXT_RE = /\.(mp4|webm|mov|m4v|mkv|avi|ts|mpeg|mpg|ogv|3gp|flv|wmv)$/i;

export async function listDriveVideos(accessToken: string): Promise<DriveListedFile[]> {
  const folderQuery = encodeURIComponent(
    `mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const folderMap = new Map<string, string>();
  try {
    const fRes = await fetchWithTimeout(
      `${DRIVE_API}/files?q=${folderQuery}&fields=files(id,name)&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
      12000
    );
    if (fRes.status === 401) throw new Error('UNAUTHORIZED');
    if (fRes.ok) {
      const fData = await fRes.json();
      for (const f of fData?.files || []) {
        if (f?.id && f?.name) folderMap.set(f.id, f.name);
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message === 'UNAUTHORIZED') throw err;
  }

  const videoQuery = encodeURIComponent(
    `(mimeType contains 'video/' or name contains '.mp4' or name contains '.mkv' or name contains '.mov' or name contains '.webm' or name contains '.avi' or name contains '.m4v' or name contains '.ts') and trashed = false`
  );
  const res = await fetchWithTimeout(
    `${DRIVE_API}/files?q=${videoQuery}&fields=files(id,name,size,mimeType,createdTime,thumbnailLink,parents)&pageSize=100&orderBy=createdTime desc&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
    15000
  );
  if (!res.ok) {
    throw await parseGoogleError(res, 'Google Drive videolarini o‘qib bo‘lmadi');
  }
  const data = await res.json();
  const rawFiles: Array<Record<string, unknown>> = Array.isArray(data?.files) ? data.files : [];

  return rawFiles
    .filter((f) => {
      const mime = String(f.mimeType || '');
      const name = String(f.name || '');
      if (mime.startsWith('application/vnd.google-apps.')) return false;
      return mime.startsWith('video/') || VIDEO_FILE_EXT_RE.test(name);
    })
    .map((f) => {
      const parents = Array.isArray(f.parents) ? (f.parents as string[]) : [];
      const firstParent = parents[0];
      const mimeRaw = String(f.mimeType || 'video/mp4');
      return {
        id: String(f.id || ''),
        name: String(f.name || 'Nomsiz video'),
        size: Number(f.size) || 0,
        mimeType: mimeRaw.startsWith('video/') ? mimeRaw : 'video/mp4',
        createdTime: String(f.createdTime || ''),
        thumbnailLink: typeof f.thumbnailLink === 'string' ? f.thumbnailLink : undefined,
        parents,
        folderName: firstParent ? folderMap.get(firstParent) || 'Papka' : 'Asosiy disk',
      };
    });
}

export async function makeDriveFilePublicReadable(
  fileId: string,
  accessToken: string
): Promise<void> {
  const res = await fetchWithTimeout(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}/permissions`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        role: 'reader',
        type: 'anyone',
      }),
    },
    12000
  );
  if (!res.ok) {
    throw await parseGoogleError(
      res,
      'Fayl yuklandi, lekin tomoshabinlar ko‘rishi uchun ochiq havola ruxsati berilmadi'
    );
  }
}

export async function deleteDriveFile(fileId: string, accessToken: string): Promise<void> {
  const res = await fetchWithTimeout(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    },
    15000
  );
  if (res.status === 404) return;
  if (!res.ok) {
    throw await parseGoogleError(res, 'Google Drive’dan faylni o‘chirib bo‘lmadi');
  }
}

function sendChunkXhr(
  uploadUrl: string,
  chunk: Blob,
  start: number,
  end: number,
  total: number,
  mimeType: string,
  onChunkProgress: (loadedInChunk: number) => void,
  signal?: AbortSignal
): Promise<{ status: number; responseText: string; rangeHeader: string | null }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);
    xhr.setRequestHeader('Content-Type', mimeType);
    xhr.setRequestHeader('Content-Range', `bytes ${start}-${end}/${total}`);

    const onAbort = () => xhr.abort();
    if (signal) {
      if (signal.aborted) {
        reject(new DOMException('Upload aborted', 'AbortError'));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) onChunkProgress(ev.loaded);
    };

    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      resolve({
        status: xhr.status,
        responseText: xhr.responseText || '',
        rangeHeader: xhr.getResponseHeader('Range'),
      });
    };

    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Tarmoq uzilishi'));
    };

    xhr.onabort = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new DOMException('Upload aborted', 'AbortError'));
    };

    xhr.send(chunk);
  });
}

export async function uploadVideoResumableToDrive(
  file: File,
  accessToken: string,
  folderId: string | null,
  onProgress: (info: UploadProgressInfo) => void,
  signal?: AbortSignal
): Promise<DriveUploadedFile> {
  const mimeType = file.type || 'video/mp4';
  const total = file.size;

  const initRes = await fetchWithTimeout(
    `${DRIVE_UPLOAD_API}/files?uploadType=resumable&fields=id,name,size,mimeType`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(total),
      },
      body: JSON.stringify({
        name: file.name,
        mimeType,
        ...(folderId ? { parents: [folderId] } : {}),
      }),
      signal,
    },
    20000
  );

  if (!initRes.ok) {
    throw await parseGoogleError(initRes, 'Google Drive yuklash sessiyasini boshlab bo‘lmadi');
  }

  const uploadUrl = initRes.headers.get('Location');
  if (!uploadUrl) {
    throw new Error('Google Drive yuklash manzilini qaytarmadi.');
  }

  let offset = 0;
  let retries = 0;
  const startedAt = performance.now();

  while (offset < total) {
    const end = Math.min(offset + CHUNK_SIZE - 1, total - 1);
    const chunk = file.slice(offset, end + 1);

    try {
      const result = await sendChunkXhr(
        uploadUrl,
        chunk,
        offset,
        end,
        total,
        mimeType,
        (loadedInChunk) => {
          const uploadedBytes = Math.min(total, offset + loadedInChunk);
          const elapsedSec = Math.max(0.2, (performance.now() - startedAt) / 1000);
          onProgress({
            uploadedBytes,
            totalBytes: total,
            percent: Math.round((uploadedBytes / total) * 100),
            bytesPerSec: uploadedBytes / elapsedSec,
          });
        },
        signal
      );

      if (result.status === 200 || result.status === 201) {
        const parsed = JSON.parse(result.responseText);
        await makeDriveFilePublicReadable(parsed.id, accessToken);
        onProgress({
          uploadedBytes: total,
          totalBytes: total,
          percent: 100,
          bytesPerSec: total / Math.max(0.2, (performance.now() - startedAt) / 1000),
        });
        return {
          id: parsed.id,
          name: parsed.name || file.name,
          size: Number(parsed.size) || total,
          mimeType: parsed.mimeType || mimeType,
        };
      }

      if (result.status === 308) {
        retries = 0;
        const match = result.rangeHeader ? /bytes=0-(\d+)/.exec(result.rangeHeader) : null;
        if (match) {
          offset = Number(match[1]) + 1;
        } else {
          offset = end + 1;
        }
        continue;
      }

      if (result.status === 401) throw new Error('UNAUTHORIZED');
      if (result.status >= 500 && retries < 4) {
        retries += 1;
        await new Promise((r) => setTimeout(r, 800 * retries));
        continue;
      }

      let extra = '';
      try {
        const errJson = JSON.parse(result.responseText);
        extra = errJson?.error?.message || '';
      } catch {
        // ignore
      }
      throw new Error(extra ? `Yuklash xatoligi: ${extra}` : `Yuklash xatoligi (HTTP ${result.status}).`);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      if (err instanceof Error && err.message === 'UNAUTHORIZED') throw err;
      if (retries < 4) {
        retries += 1;
        await new Promise((r) => setTimeout(r, 800 * retries));
        continue;
      }
      throw err instanceof Error ? err : new Error('Yuklash to‘xtab qoldi.');
    }
  }

  throw new Error('Yuklash yakunlanmadi.');
}
