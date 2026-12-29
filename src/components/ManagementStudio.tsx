import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Camera,
  Check,
  Cloud,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Film,
  Folder,
  HardDrive,
  ImagePlus,
  ListVideo,
  Lock,
  LogOut,
  Mail,
  Pencil,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Server,
  Trash2,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  AGE_RATING_OPTIONS,
  AgeRatingValue,
  AuthStatus,
  BroadcastSettings,
  formatAgeRating,
  LinkedAccount,
  TvItem,
  TvStatePayload,
} from '../types';
import {
  deleteDriveFile,
  DriveListedFile,
  DriveQuotaInfo,
  EFIR_FOLDER_NAME,
  extractGoogleConsoleUrl,
  fetchDriveQuota,
  findOrCreateEfirFolder,
  listDriveVideos,
  makeDriveFilePublicReadable,
  sendGmailInviteEmail,
  uploadVideoResumableToDrive,
} from '../lib/driveUpload';
import {
  GoogleAuthFriendlyError,
  googleDriveSignIn,
  googleDriveSignOut,
  initGoogleAuth,
} from '../lib/firebaseAuth';
import { LiveBroadcastTab } from './LiveBroadcastTab';

type StudioTab = 'schedule' | 'disks' | 'upload' | 'accounts' | 'live';

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hrs > 0 ? `${String(hrs).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 10 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

function formatDateShort(input: number | string): string {
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleDateString('uz-UZ', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  } catch {
    return '';
  }
}

interface DeleteModalState {
  mode: 'library' | 'drive-only';
  item?: TvItem;
  driveFile?: DriveListedFile;
  accountEmail?: string;
}

interface ManagementStudioProps {
  token: string | null;
  onTokenChange: (nextToken: string | null) => void;
  playlist: TvItem[];
  library: TvItem[];
  currentSlot: {
    item: TvItem;
    startsAt: number;
    endsAt: number;
    offsetSec: number;
  } | null;
  nextItem: TvItem | null;
  viewerCount: number;
  serverOffsetMs: number;
  settings: BroadcastSettings;
  onRequestSync: () => void;
  currentItemId: string | null;
  onStateUpdated: (next: TvStatePayload) => void;
  onBackToTv: () => void;
}

export const ManagementStudio: React.FC<ManagementStudioProps> = ({
  token,
  onTokenChange,
  playlist,
  library,
  currentSlot,
  nextItem,
  viewerCount,
  serverOffsetMs,
  settings,
  onRequestSync,
  currentItemId,
  onStateUpdated,
  onBackToTv,
}) => {
  const [activeTab, setActiveTab] = useState<StudioTab>('disks');

  // Owner password auth state
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authLoading, setAuthLoading] = useState(false);

  // Google Drive Auth & Quota (in-memory token only)
  const [driveToken, setDriveToken] = useState<string | null>(null);
  const [driveEmail, setDriveEmail] = useState('');
  const [driveQuota, setDriveQuota] = useState<DriveQuotaInfo | null>(null);
  const [quotaLoading, setQuotaLoading] = useState(false);
  const [quotaError, setQuotaError] = useState('');
  const [driveBusy, setDriveBusy] = useState(false);
  const [driveError, setDriveError] = useState('');
  const [driveErrorNeedsNewTab, setDriveErrorNeedsNewTab] = useState(false);

  // Multi-Gmail Accounts & Invites
  const [accounts, setAccounts] = useState<LinkedAccount[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [pendingInviteConfirm, setPendingInviteConfirm] = useState<string | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteNotice, setInviteNotice] = useState('');
  const [inviteError, setInviteError] = useState('');
  const [lastInviteUrl, setLastInviteUrl] = useState('');
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [accountToDelete, setAccountToDelete] = useState<LinkedAccount | null>(null);

  // Disk browser state
  const [selectedDisk, setSelectedDisk] = useState<string>('local');
  const [driveFiles, setDriveFiles] = useState<DriveListedFile[]>([]);
  const [driveFilesLoading, setDriveFilesLoading] = useState(false);
  const [driveFilesError, setDriveFilesError] = useState('');
  const [driveFilesForEmail, setDriveFilesForEmail] = useState<string>('');

  // Upload state
  const [uploadDisk, setUploadDisk] = useState<string>('drive');
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState('');
  const [videoDuration, setVideoDuration] = useState(0);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreviewUrl, setCoverPreviewUrl] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [uploadAgeRating, setUploadAgeRating] = useState<AgeRatingValue>('');
  const [afterUploadAction, setAfterUploadAction] = useState<'schedule' | 'playNow' | 'diskOnly'>('schedule');
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploadedBytes, setUploadedBytes] = useState(0);
  const [speedBps, setSpeedBps] = useState(0);
  const [uploadStatusText, setUploadStatusText] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [uploadNotice, setUploadNotice] = useState('');

  // Edit / preview / delete modals & action feedback
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editAgeRating, setEditAgeRating] = useState<AgeRatingValue>('');
  const [deleteModal, setDeleteModal] = useState<DeleteModalState | null>(null);
  const [alsoDeleteFromDrive, setAlsoDeleteFromDrive] = useState(true);
  const [deleteError, setDeleteError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [studioNotice, setStudioNotice] = useState('');
  const [studioError, setStudioError] = useState('');
  const [previewItem, setPreviewItem] = useState<{ title: string; url: string; location: string } | null>(null);
  const [previewBuffering, setPreviewBuffering] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [previewRetry, setPreviewRetry] = useState(0);

  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);

  const activeDriveEmail = (driveQuota?.email || driveEmail || '').toLowerCase();

  // Build unified Disk list (each connected/invited Gmail account + active Google + unassigned Drive + Local Server)
  const diskList = useMemo(() => {
    const emailMap = new Map<
      string,
      {
        key: string;
        type: 'drive';
        email: string;
        label: string;
        status: 'connected' | 'pending';
        isActiveSession: boolean;
        limitBytes: number;
        usageBytes: number;
        libraryItems: TvItem[];
      }
    >();

    for (const acc of accounts) {
      const em = acc.email.toLowerCase();
      emailMap.set(em, {
        key: `drive:${em}`,
        type: 'drive',
        email: em,
        label: acc.displayName || em,
        status: acc.status,
        isActiveSession: Boolean(driveToken && activeDriveEmail === em),
        limitBytes: acc.limitBytes || 15 * 1024 * 1024 * 1024,
        usageBytes: acc.usageBytes || 0,
        libraryItems: [],
      });
    }

    if (activeDriveEmail) {
      const existing = emailMap.get(activeDriveEmail);
      if (existing) {
        existing.isActiveSession = Boolean(driveToken);
        existing.status = 'connected';
        if (driveQuota) {
          existing.limitBytes = driveQuota.limitBytes;
          existing.usageBytes = driveQuota.usageBytes;
          if (driveQuota.displayName) existing.label = driveQuota.displayName;
        }
      } else {
        emailMap.set(activeDriveEmail, {
          key: `drive:${activeDriveEmail}`,
          type: 'drive',
          email: activeDriveEmail,
          label: driveQuota?.displayName || activeDriveEmail,
          status: 'connected',
          isActiveSession: Boolean(driveToken),
          limitBytes: driveQuota?.limitBytes || 15 * 1024 * 1024 * 1024,
          usageBytes: driveQuota?.usageBytes || 0,
          libraryItems: [],
        });
      }
    }

    const unassignedDriveItems: TvItem[] = [];
    const localItems: TvItem[] = [];

    for (const item of library) {
      if (item.source === 'drive') {
        const em = (item.driveAccountEmail || '').toLowerCase();
        if (em) {
          if (!emailMap.has(em)) {
            emailMap.set(em, {
              key: `drive:${em}`,
              type: 'drive',
              email: em,
              label: em,
              status: 'connected',
              isActiveSession: Boolean(driveToken && activeDriveEmail === em),
              limitBytes: 15 * 1024 * 1024 * 1024,
              usageBytes: 0,
              libraryItems: [],
            });
          }
          emailMap.get(em)!.libraryItems.push(item);
        } else {
          unassignedDriveItems.push(item);
        }
      } else {
        localItems.push(item);
      }
    }

    const drives = Array.from(emailMap.values()).sort((a, b) => {
      if (a.isActiveSession !== b.isActiveSession) return a.isActiveSession ? -1 : 1;
      return a.email.localeCompare(b.email);
    });

    return { drives, unassignedDriveItems, localItems };
  }, [accounts, activeDriveEmail, driveQuota, driveToken, library]);

  // Auto-select first active drive disk if available when opening disks
  useEffect(() => {
    const validKeys = new Set<string>(['local']);
    for (const d of diskList.drives) validKeys.add(d.key);
    if (diskList.unassignedDriveItems.length > 0) validKeys.add('drive:unassigned');

    if (!validKeys.has(selectedDisk)) {
      if (diskList.drives.length > 0) {
        setSelectedDisk(diskList.drives[0].key);
      } else if (diskList.unassignedDriveItems.length > 0) {
        setSelectedDisk('drive:unassigned');
      } else {
        setSelectedDisk('local');
      }
    }
  }, [diskList, selectedDisk]);

  // Keep uploadDisk in sync with active drive when connected
  useEffect(() => {
    if (uploadDisk === 'drive' && activeDriveEmail) {
      setUploadDisk(`drive:${activeDriveEmail}`);
    }
  }, [activeDriveEmail, uploadDisk]);

  const loadAccounts = useCallback(async (ownerToken: string) => {
    try {
      const res = await fetch('/api/tv/accounts', {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      if (res.ok) {
        const data = await res.json();
        setAccounts(Array.isArray(data.accounts) ? data.accounts : []);
      }
    } catch {
      // ignore transient errors
    }
  }, []);

  const loadDriveFilesForActiveToken = useCallback(
    async (accessToken: string, emailLabel: string) => {
      setDriveFilesLoading(true);
      setDriveFilesError('');
      try {
        const files = await listDriveVideos(accessToken);
        setDriveFiles(files);
        setDriveFilesForEmail(emailLabel.toLowerCase());
      } catch (err) {
        if (err instanceof Error && err.message === 'UNAUTHORIZED') {
          setDriveToken(null);
          setDriveQuota(null);
          setDriveFiles([]);
          setDriveFilesForEmail('');
          setDriveError('Google ruxsat muddati tugadi. Qaytadan kiring.');
        } else {
          setDriveFilesError(
            err instanceof Error ? err.message : 'Google Drive fayllarini o‘qib bo‘lmadi.'
          );
        }
      } finally {
        setDriveFilesLoading(false);
      }
    },
    []
  );

  const refreshQuota = useCallback(
    async (accessToken: string, ownerToken?: string | null) => {
      setQuotaLoading(true);
      setQuotaError('');
      try {
        const q = await fetchDriveQuota(accessToken);
        setDriveQuota(q);
        if (q.email) setDriveEmail(q.email);

        const authBearer = ownerToken || token;
        if (authBearer && q.email) {
          const syncRes = await fetch('/api/tv/accounts/sync-quota', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authBearer}`,
            },
            body: JSON.stringify({
              email: q.email,
              displayName: q.displayName,
              limitBytes: q.limitBytes,
              usageBytes: q.usageBytes,
            }),
          });
          if (syncRes.ok) {
            const syncData = await syncRes.json();
            if (Array.isArray(syncData.accounts)) {
              setAccounts(syncData.accounts);
            }
          }
        }
        await loadDriveFilesForActiveToken(accessToken, q.email || driveEmail);
      } catch (err) {
        if (err instanceof Error && err.message === 'UNAUTHORIZED') {
          setDriveToken(null);
          setDriveQuota(null);
          setDriveFiles([]);
          setDriveFilesForEmail('');
          setDriveError('Google ruxsat muddati tugadi. Qaytadan kiring.');
        } else {
          setQuotaError(
            err instanceof Error
              ? err.message
              : 'Google Drive xotira holatini olib bo‘lmadi.'
          );
        }
      } finally {
        setQuotaLoading(false);
      }
    },
    [driveEmail, loadDriveFilesForActiveToken, token]
  );

  useEffect(() => {
    const unsubscribe = initGoogleAuth(
      (user, accessToken) => {
        setDriveToken(accessToken);
        if (user.email) setDriveEmail(user.email);
      },
      () => {
        setDriveToken(null);
        setDriveQuota(null);
        setDriveFiles([]);
        setDriveFilesForEmail('');
        setQuotaError('');
        setQuotaLoading(false);
      }
    );
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!driveToken) return;
    refreshQuota(driveToken, token);
    if (!token) return;
    fetch('/api/tv/drive-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ driveToken, email: activeDriveEmail }),
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driveToken, activeDriveEmail, token]);

  useEffect(() => {
    fetch('/api/auth/status', {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: AuthStatus | null) => {
        if (data) {
          setAuthStatus(data);
          if (token && !data.authenticated) {
            onTokenChange(null);
          } else if (token && data.authenticated) {
            loadAccounts(token);
          }
        }
      })
      .catch(() => {});
  }, [token, onTokenChange, loadAccounts]);

  useEffect(() => {
    return () => {
      if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
      if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
    };
  }, [videoPreviewUrl, coverPreviewUrl]);

  const showTempNotice = (msg: string) => {
    setStudioError('');
    setStudioNotice(msg);
    window.setTimeout(() => {
      setStudioNotice((prev) => (prev === msg ? '' : prev));
    }, 4000);
  };

  const handleConnectGoogleDrive = async (loginHint?: string) => {
    setDriveBusy(true);
    setDriveError('');
    setDriveErrorNeedsNewTab(false);
    setQuotaError('');
    try {
      const result = await googleDriveSignIn(loginHint);
      setDriveToken(result.accessToken);
      const em = (result.user.email || '').toLowerCase();
      if (em) {
        setDriveEmail(em);
        setSelectedDisk(`drive:${em}`);
        setUploadDisk(`drive:${em}`);
      }
      await refreshQuota(result.accessToken, token);
    } catch (err) {
      if (err instanceof GoogleAuthFriendlyError) {
        setDriveError(err.message);
        setDriveErrorNeedsNewTab(err.needsNewTabHint);
      } else {
        setDriveError(
          err instanceof Error && err.message
            ? err.message
            : 'Google akkauntga ulanish bekor qilindi yoki bloklandi. Qaytadan urinib ko‘ring.'
        );
        setDriveErrorNeedsNewTab(true);
      }
    } finally {
      setDriveBusy(false);
    }
  };

  const handleDisconnectGoogleDrive = async () => {
    await googleDriveSignOut();
    setDriveToken(null);
    setDriveEmail('');
    setDriveQuota(null);
    setDriveFiles([]);
    setDriveFilesForEmail('');
    setQuotaError('');
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    if (!authStatus) return;

    if (authStatus.needsSetup) {
      if (password.trim().length < 4) {
        setAuthError('Parol kamida 4 ta belgidan iborat bo‘lsin.');
        return;
      }
      if (password !== confirmPassword) {
        setAuthError('Parollar bir xil emas.');
        return;
      }
    }

    setAuthLoading(true);
    try {
      const endpoint = authStatus.needsSetup ? '/api/auth/claim' : '/api/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAuthError(data.error || 'Kirishda xatolik yuz berdi.');
        return;
      }
      onTokenChange(data.token);
      setAuthStatus({ ...authStatus, needsSetup: false, authenticated: true });
      setPassword('');
      setConfirmPassword('');
      loadAccounts(data.token);
    } catch {
      setAuthError('Tarmoq xatoligi yuz berdi.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogout = async () => {
    if (token) {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    onTokenChange(null);
  };

  // Schedule & Library actions
  const handleToggleSchedule = async (item: TvItem, inSchedule: boolean, playNow = false) => {
    if (!token) return;
    setBusyId(item.id);
    setStudioError('');
    try {
      const res = await fetch(`/api/tv/items/${encodeURIComponent(item.id)}/schedule`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ inSchedule, playNow }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.state) {
        throw new Error(data.error || 'Jadvalni yangilab bo‘lmadi.');
      }
      onStateUpdated(data.state);
      showTempNotice(
        playNow
          ? `"${item.title}" hozir jonli efirga chiqarildi.`
          : inSchedule
            ? `"${item.title}" efir jadvaliga qo‘shildi.`
            : `"${item.title}" jadvaldan olindi (fayl diskda saqlanib qoldi).`
      );
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Xatolik yuz berdi.');
    } finally {
      setBusyId(null);
    }
  };

  const handlePlayNow = async (item: TvItem) => {
    await handleToggleSchedule(item, true, true);
  };

  const handleMove = async (index: number, direction: -1 | 1) => {
    if (!token) return;
    const target = index + direction;
    if (target < 0 || target >= playlist.length) return;
    const nextIds = playlist.map((it) => it.id);
    const [moved] = nextIds.splice(index, 1);
    nextIds.splice(target, 0, moved);
    setBusyId(moved);
    setStudioError('');
    try {
      const res = await fetch('/api/tv/reorder', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ orderedIds: nextIds }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.state) {
        onStateUpdated(data.state);
      } else {
        setStudioError(data.error || 'Tartibni o‘zgartirib bo‘lmadi.');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveEdit = async (id: string) => {
    if (!token || !editTitle.trim()) return;
    setBusyId(id);
    setStudioError('');
    try {
      const res = await fetch(`/api/tv/items/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: editTitle.trim(),
          description: editDesc.trim(),
          ageRating: editAgeRating,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.state) {
        onStateUpdated(data.state);
        setEditingId(null);
        showTempNotice('Video ma’lumotlari saqlandi.');
      } else {
        setStudioError(data.error || 'Saqlab bo‘lmadi.');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleAddRawDriveFileToSchedule = async (
    file: DriveListedFile,
    accountEmail: string,
    playNow: boolean
  ) => {
    if (!token || !driveToken) return;
    setBusyId(file.id);
    setStudioError('');
    try {
      await makeDriveFilePublicReadable(file.id, driveToken);

      const res = await fetch('/api/tv/drive-items', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          driveFileId: file.id,
          title:
            file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 100) ||
            file.name,
          description: '',
          durationSec: 60,
          videoSize: file.size || 0,
          mimeType: file.mimeType || 'video/mp4',
          driveAccountEmail: accountEmail,
          driveFolderName: file.folderName || EFIR_FOLDER_NAME,
          driveFileName: file.name,
          addToSchedule: true,
          playNow,
        }),
      });
      const rawText = await res.text();
      let data: { state?: TvStatePayload; error?: string } = {};
      try {
        data = JSON.parse(rawText || '{}');
      } catch {
        // non-JSON response
      }
      if (res.status === 401) {
        onTokenChange(null);
        throw new Error('Boshqaruv sessiyasi tugagan. Qaytadan parol bilan kiring.');
      }
      if (!res.ok || !data.state) {
        throw new Error(
          data.error || `Videoni efir jadvaliga qo‘shib bo‘lmadi (HTTP ${res.status}).`
        );
      }
      onStateUpdated(data.state);
      showTempNotice(
        playNow
          ? `"${file.name}" jonli efirga chiqarildi.`
          : `"${file.name}" efir jadvaliga qo‘shildi.`
      );
    } catch (err) {
      if (err instanceof Error && err.message === 'UNAUTHORIZED') {
        setDriveToken(null);
        setDriveQuota(null);
        setStudioError('Google ruxsat muddati tugadi. Qaytadan ulaning.');
      } else {
        setStudioError(err instanceof Error ? err.message : 'Xatolik yuz berdi.');
      }
    } finally {
      setBusyId(null);
    }
  };

  // Delete confirmation logic (deletes from Google Drive too when selected)
  const openDeleteLibraryModal = (item: TvItem) => {
    setDeleteError('');
    setAlsoDeleteFromDrive(item.source === 'drive');
    setDeleteModal({
      mode: 'library',
      item,
      accountEmail: (item.driveAccountEmail || '').toLowerCase(),
    });
  };

  const openDeleteDriveOnlyModal = (file: DriveListedFile, accountEmail: string) => {
    setDeleteError('');
    setAlsoDeleteFromDrive(true);
    setDeleteModal({
      mode: 'drive-only',
      driveFile: file,
      accountEmail: accountEmail.toLowerCase(),
    });
  };

  const handleConfirmDelete = async () => {
    if (!token || !deleteModal) return;
    setDeleteError('');

    if (deleteModal.mode === 'drive-only' && deleteModal.driveFile) {
      if (!driveToken) {
        setDeleteError('Google Drive’dan o‘chirish uchun avval shu akkauntga ulaning.');
        return;
      }
      const fid = deleteModal.driveFile.id;
      setBusyId(fid);
      try {
        await deleteDriveFile(fid, driveToken);
        setDriveFiles((prev) => prev.filter((f) => f.id !== fid));
        setDeleteModal(null);
        showTempNotice('Video Google Drive’dan o‘chirildi.');
        refreshQuota(driveToken, token);
      } catch (err) {
        if (err instanceof Error && err.message === 'UNAUTHORIZED') {
          setDriveToken(null);
          setDriveQuota(null);
          setDeleteError('Google ruxsati tugagan. Qaytadan kiring.');
        } else {
          setDeleteError(err instanceof Error ? err.message : 'Google Drive’dan o‘chirib bo‘lmadi.');
        }
      } finally {
        setBusyId(null);
      }
      return;
    }

    const target = deleteModal.item;
    if (!target) return;

    const targetOwnerEmail = (target.driveAccountEmail || '').toLowerCase();
    const isMatchingDriveSession =
      Boolean(driveToken) &&
      (!targetOwnerEmail || activeDriveEmail === targetOwnerEmail);

    setBusyId(target.id);
    try {
      if (alsoDeleteFromDrive && target.source === 'drive' && target.driveFileId) {
        if (!driveToken) {
          setDeleteError(
            'Google Drive’dan o‘chirish uchun avval Google akkauntingizga ulaning yoki pastdagi belgini olib tashlang.'
          );
          return;
        }
        if (!isMatchingDriveSession) {
          setDeleteError(
            `Bu video ${targetOwnerEmail} diskida joylashgan. Avval shu akkauntga ulaning.`
          );
          return;
        }
        await deleteDriveFile(target.driveFileId, driveToken);
        setDriveFiles((prev) => prev.filter((f) => f.id !== target.driveFileId));
      }

      const res = await fetch(`/api/tv/items/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.state) {
        throw new Error(data.error || 'Videoni Efir TV’dan o‘chirib bo‘lmadi.');
      }
      onStateUpdated(data.state);
      setDeleteModal(null);
      showTempNotice(
        alsoDeleteFromDrive && target.source === 'drive'
          ? `"${target.title}" Efir TV va Google Drive’dan butunlay o‘chirildi.`
          : `"${target.title}" Efir TV’dan o‘chirildi.`
      );
      if (alsoDeleteFromDrive && target.source === 'drive' && driveToken) {
        refreshQuota(driveToken, token);
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'UNAUTHORIZED') {
        setDriveToken(null);
        setDriveQuota(null);
        setDeleteError('Google ruxsat muddati tugadi. Qaytadan kiring.');
      } else {
        setDeleteError(err instanceof Error ? err.message : 'O‘chirishda xatolik yuz berdi.');
      }
    } finally {
      setBusyId(null);
    }
  };

  // Invite & accounts actions
  const handleRequestInvite = (e: React.FormEvent) => {
    e.preventDefault();
    setInviteError('');
    setInviteNotice('');
    setLastInviteUrl('');
    const cleaned = inviteEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
      setInviteError('To‘g‘ri Gmail manzilini kiriting.');
      return;
    }
    setPendingInviteConfirm(cleaned);
  };

  const handleConfirmSendInvite = async () => {
    if (!token || !pendingInviteConfirm) return;
    const targetEmail = pendingInviteConfirm;
    setInviteBusy(true);
    setInviteError('');
    setInviteNotice('');
    try {
      const res = await fetch('/api/tv/accounts/invite', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ email: targetEmail }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.inviteUrl) {
        throw new Error(data.error || 'Taklif havolasini yaratib bo‘lmadi.');
      }

      if (Array.isArray(data.accounts)) setAccounts(data.accounts);
      setLastInviteUrl(data.inviteUrl);
      setInviteEmail('');

      if (driveToken) {
        try {
          await sendGmailInviteEmail(
            driveToken,
            targetEmail,
            data.inviteUrl,
            driveQuota?.email || driveEmail
          );
          setInviteNotice(`${targetEmail} manziliga Gmail orqali tasdiqlash xabari yuborildi.`);
        } catch (mailErr) {
          if (mailErr instanceof Error && mailErr.message === 'UNAUTHORIZED') {
            setDriveToken(null);
            setDriveQuota(null);
          }
          const detail =
            mailErr instanceof Error && mailErr.message !== 'UNAUTHORIZED'
              ? ` (${mailErr.message})`
              : '';
          const isScopeIssue =
            mailErr instanceof Error &&
            /scope|permission|insufficient/i.test(mailErr.message);
          setInviteNotice(
            isScopeIssue
              ? `Taklif havolasi yaratildi, lekin Gmail yuborish ruxsati yo‘q. Google akkauntingizni uzib, qaytadan ulang yoki quyidagi havolani nusxalab ${targetEmail} ga yuboring.`
              : `Taklif yaratildi, lekin Gmail yuborilmadi${detail}. Quyidagi havolani nusxalab ${targetEmail} ga yuborishingiz mumkin.`
          );
        }
      } else {
        setInviteNotice(
          'Taklif havolasi yaratildi. Gmail orqali avtomatik yuborish uchun avval Google akkauntingizni ulang yoki havolani nusxalang.'
        );
      }
    } catch (err) {
      setInviteError(
        err instanceof Error ? err.message : 'Taklif yuborishda xatolik yuz berdi.'
      );
    } finally {
      setInviteBusy(false);
      setPendingInviteConfirm(null);
    }
  };

  const handleCopyInviteUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = url;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    }
    setCopiedInvite(true);
    setTimeout(() => setCopiedInvite(false), 2000);
  };

  const handleConfirmDeleteAccount = async () => {
    if (!token || !accountToDelete) return;
    const target = accountToDelete;
    try {
      const res = await fetch(`/api/tv/accounts/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.accounts)) setAccounts(data.accounts);
      }
    } finally {
      setAccountToDelete(null);
    }
  };

  // Upload handlers
  const handleSelectVideo = (file: File | undefined | null) => {
    if (!file) return;
    setUploadError('');
    setUploadNotice('');
    if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
    setVideoFile(file);
    setVideoPreviewUrl(URL.createObjectURL(file));
    setVideoDuration(0);
    if (!title.trim()) {
      setTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 80));
    }
  };

  const handleSelectCover = (file: File | undefined | null) => {
    if (!file) return;
    setUploadError('');
    if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
    setCoverFile(file);
    setCoverPreviewUrl(URL.createObjectURL(file));
  };

  const handleCaptureFrame = () => {
    const v = previewVideoRef.current;
    if (!v || v.videoWidth === 0 || v.videoHeight === 0) return;
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1280 / v.videoWidth);
    canvas.width = Math.round(v.videoWidth * scale);
    canvas.height = Math.round(v.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], 'cover.jpg', { type: 'image/jpeg' });
        if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
        setCoverFile(file);
        setCoverPreviewUrl(URL.createObjectURL(file));
      },
      'image/jpeg',
      0.86
    );
  };

  const resetUploadForm = () => {
    if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
    if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
    setVideoFile(null);
    setVideoPreviewUrl('');
    setCoverFile(null);
    setCoverPreviewUrl('');
    setTitle('');
    setDescription('');
    setUploadAgeRating('');
    setVideoDuration(0);
    setAfterUploadAction('schedule');
    setProgress(0);
    setUploadedBytes(0);
    setSpeedBps(0);
    setUploadStatusText('');
  };

  const handleCancelUpload = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    xhrRef.current?.abort();
    xhrRef.current = null;
    setUploading(false);
    setProgress(0);
    setUploadedBytes(0);
    setSpeedBps(0);
    setUploadStatusText('');
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !videoFile) {
      setUploadError('Iltimos, avval video faylni tanlang.');
      return;
    }
    if (!title.trim()) {
      setUploadError('Video nomini kiriting.');
      return;
    }

    setUploadError('');
    setUploadNotice('');

    const isLocalTarget = uploadDisk === 'local';

    if (!isLocalTarget) {
      const targetEmail = uploadDisk.startsWith('drive:') ? uploadDisk.slice(6) : '';
      if (!driveToken) {
        setUploadError('Videoni Google Drive’ga yuklash uchun avval Google akkauntingizni ulang.');
        return;
      }
      if (targetEmail && activeDriveEmail && targetEmail !== activeDriveEmail) {
        setUploadError(`Tanlangan disk (${targetEmail}) ga yuklash uchun avval shu akkauntga ulaning.`);
        return;
      }

      setUploading(true);
      setProgress(0);
      setUploadedBytes(0);
      setSpeedBps(0);
      setUploadStatusText(`"${EFIR_FOLDER_NAME}" papkasi tayyorlanmoqda...`);

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        let folderId: string | null = null;
        let folderName = 'Asosiy disk';

        try {
          const folder = await findOrCreateEfirFolder(driveToken, controller.signal);
          folderId = folder.id;
          folderName = folder.name;
        } catch (folderErr) {
          if (folderErr instanceof DOMException && folderErr.name === 'AbortError') throw folderErr;
          if (folderErr instanceof Error && folderErr.message === 'UNAUTHORIZED') throw folderErr;
          const msg = folderErr instanceof Error ? folderErr.message : '';
          // Stop only on permission / API disabled errors so the user fixes root cause immediately
          if (/ruxsati yetarli emas|yoqilmagan|accessNotConfigured|insufficient/i.test(msg)) {
            throw folderErr;
          }
          // Otherwise proceed uploading directly into Google Drive root with a clear notice
          setUploadNotice(
            `"${EFIR_FOLDER_NAME}" papkasini yaratib bo‘lmadi, video Google Drive asosiy diskiga yuklanmoqda. (${msg})`
          );
        }

        setUploadStatusText('Video asl sifatda Google Drive’ga yuklanmoqda...');
        const uploaded = await uploadVideoResumableToDrive(
          videoFile,
          driveToken,
          folderId,
          (info) => {
            setUploadedBytes(info.uploadedBytes);
            setProgress(info.percent);
            setSpeedBps(info.bytesPerSec);
          },
          controller.signal
        );

        setUploadStatusText('Efir TV katalogiga saqlanmoqda...');
        let regRes: Response;
        if (coverFile) {
          const formData = new FormData();
          formData.append('driveFileId', uploaded.id);
          formData.append('title', title.trim());
          formData.append('description', description.trim());
          formData.append('ageRating', uploadAgeRating);
          formData.append('durationSec', String(videoDuration > 0 ? videoDuration : 60));
          formData.append('videoSize', String(uploaded.size));
          formData.append('mimeType', uploaded.mimeType);
          formData.append('driveAccountEmail', activeDriveEmail);
          formData.append('driveFolderName', folderName);
          formData.append('driveFileName', uploaded.name || videoFile.name);
          formData.append('playNow', String(afterUploadAction === 'playNow'));
          formData.append('addToSchedule', String(afterUploadAction !== 'diskOnly'));
          formData.append('cover', coverFile);

          regRes = await fetch('/api/tv/drive-items', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: formData,
          });
        } else {
          regRes = await fetch('/api/tv/drive-items', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              driveFileId: uploaded.id,
              title: title.trim(),
              description: description.trim(),
              ageRating: uploadAgeRating,
              durationSec: videoDuration > 0 ? videoDuration : 60,
              videoSize: uploaded.size,
              mimeType: uploaded.mimeType,
              driveAccountEmail: activeDriveEmail,
              driveFolderName: folderName,
              driveFileName: uploaded.name || videoFile.name,
              playNow: afterUploadAction === 'playNow',
              addToSchedule: afterUploadAction !== 'diskOnly',
            }),
          });
        }

        const rawText = await regRes.text();
        let regData: { state?: TvStatePayload; error?: string } = {};
        try {
          regData = JSON.parse(rawText || '{}');
        } catch {
          // non-JSON response
        }
        if (regRes.status === 401) {
          onTokenChange(null);
          throw new Error(
            'Video Google Drive’ga yuklandi! Katalogga qo‘shish uchun boshqaruv paroli bilan qaytadan kiring.'
          );
        }
        if (!regRes.ok || !regData.state) {
          throw new Error(
            regData.error ||
              `Video Drive’ga yuklandi, lekin katalogga qo‘shilmadi (HTTP ${regRes.status}).`
          );
        }

        onStateUpdated(regData.state);
        const savedEmail = activeDriveEmail;
        resetUploadForm();
        if (savedEmail) setSelectedDisk(`drive:${savedEmail}`);
        showTempNotice(
          `Video ${savedEmail || 'Google Drive'} (${folderName}) diskiga yuklandi!`
        );
        refreshQuota(driveToken, token);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (err instanceof Error && err.message === 'UNAUTHORIZED') {
          setDriveToken(null);
          setDriveQuota(null);
          setUploadError('Google akkaunt ruxsati tugagan. Qaytadan kiring.');
        } else {
          setUploadError(err instanceof Error ? err.message : 'Google Drive’ga yuklashda xatolik.');
        }
      } finally {
        abortControllerRef.current = null;
        setUploading(false);
        setUploadStatusText('');
      }
      return;
    }

    // Local server upload
    setUploading(true);
    setProgress(0);
    setUploadedBytes(0);
    setSpeedBps(0);
    setUploadStatusText('Server diskiga yuklanmoqda...');

    const formData = new FormData();
    formData.append('video', videoFile);
    if (coverFile) formData.append('cover', coverFile);
    formData.append('title', title.trim());
    formData.append('description', description.trim());
    formData.append('ageRating', uploadAgeRating);
    formData.append('durationSec', String(videoDuration > 0 ? videoDuration : 60));
    formData.append('playNow', String(afterUploadAction === 'playNow'));
    formData.append('addToSchedule', String(afterUploadAction !== 'diskOnly'));

    const startedAt = performance.now();
    const xhr = new XMLHttpRequest();
    xhrRef.current = xhr;
    xhr.open('POST', '/api/tv/items', true);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        setUploadedBytes(ev.loaded);
        setProgress(Math.round((ev.loaded / ev.total) * 100));
        const elapsed = Math.max(0.2, (performance.now() - startedAt) / 1000);
        setSpeedBps(ev.loaded / elapsed);
      }
    };

    xhr.onload = () => {
      xhrRef.current = null;
      setUploading(false);
      setUploadStatusText('');
      let data: { state?: TvStatePayload; error?: string } = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        // ignore
      }
      if (xhr.status >= 200 && xhr.status < 300 && data.state) {
        onStateUpdated(data.state);
        resetUploadForm();
        setSelectedDisk('local');
        showTempNotice('Video Server diskiga yuklandi!');
      } else {
        setUploadError(data.error || 'Videoni yuklab bo‘lmadi.');
      }
    };

    xhr.onerror = () => {
      xhrRef.current = null;
      setUploading(false);
      setUploadStatusText('');
      setUploadError('Tarmoq uzilishi yuz berdi.');
    };

    xhr.send(formData);
  };

  // Current selected disk details
  const selectedDriveObj = selectedDisk.startsWith('drive:') && selectedDisk !== 'drive:unassigned'
    ? diskList.drives.find((d) => d.key === selectedDisk) || null
    : null;

  const isSelectedDriveActive = Boolean(
    selectedDriveObj && selectedDriveObj.isActiveSession && driveToken
  );

  // Merge registered Efir TV items + unregistered live Google Drive files for the active disk
  const unregisteredDriveFiles = useMemo(() => {
    if (!isSelectedDriveActive || !selectedDriveObj) return [];
    if (driveFilesForEmail !== selectedDriveObj.email) return [];
    const knownIds = new Set(
      library
        .filter((it) => it.source === 'drive' && it.driveFileId)
        .map((it) => it.driveFileId!)
    );
    return driveFiles.filter((f) => !knownIds.has(f.id));
  }, [driveFiles, driveFilesForEmail, isSelectedDriveActive, library, selectedDriveObj]);

  const drivePct =
    driveQuota && driveQuota.limitBytes > 0
      ? Math.min(100, Math.round((driveQuota.usageBytes / driveQuota.limitBytes) * 100))
      : 0;

  const targetUploadEmail = uploadDisk.startsWith('drive:') ? uploadDisk.slice(6) : '';
  const needsSwitchForUpload =
    uploadDisk !== 'local' &&
    Boolean(targetUploadEmail) &&
    (!driveToken || activeDriveEmail !== targetUploadEmail);

  const deleteItemOwnerEmail = (deleteModal?.accountEmail || '').toLowerCase();
  const canDeleteFromDriveRightNow =
    Boolean(driveToken) &&
    (!deleteItemOwnerEmail || activeDriveEmail === deleteItemOwnerEmail);

  // Render full-screen password login if unauthenticated
  if (!token) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
        <header className="border-b border-slate-800 bg-slate-950/95">
          <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between px-4 sm:px-6">
            <button
              type="button"
              onClick={onBackToTv}
              className="inline-flex min-h-[36px] items-center gap-2 rounded-lg border border-slate-800 bg-slate-900 px-3 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Efir TV ga qaytish</span>
            </button>
            <span className="font-display text-base font-bold text-white">
              Efir Boshqaruvi
            </span>
          </div>
        </header>

        <main className="flex flex-1 items-center justify-center px-4 py-12">
          <form
            onSubmit={handleAuthSubmit}
            className="w-full max-w-md space-y-5 rounded-xl border border-slate-800 bg-slate-900/80 p-6 sm:p-7"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-800 text-slate-200">
                <Lock className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h1 className="font-display text-lg font-bold text-white">
                  {authStatus?.needsSetup
                    ? 'Boshqaruv parolini o‘rnating'
                    : 'Efir boshqaruviga kirish'}
                </h1>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  {authStatus?.needsSetup
                    ? 'Videolar, Google disklari va 24 soatlik efir jadvalini boshqarish uchun parol o‘rnating.'
                    : 'Disklarni, videolarni va jonli efir jadvalini boshqarish uchun parolni kiriting.'}
                </p>
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Parol
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Parolni kiriting"
                    autoFocus
                    className="h-11 w-full rounded-lg border border-slate-700 bg-slate-950 pl-3.5 pr-11 text-sm text-white placeholder:text-slate-500 focus:border-slate-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Parolni yashirish' : 'Parolni ko‘rsatish'}
                    className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800 hover:text-white cursor-pointer"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              {authStatus?.needsSetup && (
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Parolni tasdiqlang
                  </label>
                  <div className="relative">
                    <input
                      type={showConfirmPassword ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Parolni qayta kiriting"
                      className="h-11 w-full rounded-lg border border-slate-700 bg-slate-950 pl-3.5 pr-11 text-sm text-white placeholder:text-slate-500 focus:border-slate-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((prev) => !prev)}
                      aria-label={showConfirmPassword ? 'Parolni yashirish' : 'Parolni ko‘rsatish'}
                      className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800 hover:text-white cursor-pointer"
                    >
                      {showConfirmPassword ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {authError && (
              <p className="rounded-lg border border-red-900/60 bg-red-950/50 px-3 py-2 text-xs text-red-300">
                {authError}
              </p>
            )}

            <button
              type="submit"
              disabled={authLoading}
              className="h-11 w-full rounded-lg bg-white text-sm font-semibold text-slate-950 transition-colors hover:bg-slate-200 disabled:opacity-60 cursor-pointer"
            >
              {authLoading
                ? 'Tekshirilmoqda...'
                : authStatus?.needsSetup
                  ? 'Saqlash va kirish'
                  : 'Kirish'}
            </button>
          </form>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Full-Screen Studio Header */}
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-950/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBackToTv}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-3 text-xs font-medium text-slate-200 transition-colors hover:border-slate-700 hover:text-white cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Jonli efir</span>
            </button>
            <div className="min-w-0">
              <h1 className="truncate font-display text-base sm:text-lg font-bold text-white">
                Efir TV · Boshqaruv
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {driveToken && activeDriveEmail && (
              <div className="hidden md:flex items-center gap-2 rounded-lg border border-emerald-900/60 bg-emerald-950/30 px-2.5 py-1.5 text-[11px] text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                <span className="max-w-[180px] truncate">{activeDriveEmail}</span>
              </div>
            )}
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-3 text-xs text-slate-300 transition-colors hover:border-slate-700 hover:text-white cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Chiqish</span>
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="mx-auto max-w-[1440px] px-4 sm:px-6 overflow-x-auto">
          <nav className="flex items-center gap-1 border-t border-slate-800/70">
            {[
              { id: 'disks' as const, label: 'Disklar', count: diskList.drives.length + 1, Icon: HardDrive },
              { id: 'schedule' as const, label: 'Efir jadvali', count: playlist.length, Icon: ListVideo },
              { id: 'upload' as const, label: 'Video yuklash', count: null, Icon: Upload },
              { id: 'accounts' as const, label: 'Akkauntlar', count: accounts.length, Icon: Users },
              { id: 'live' as const, label: 'Jonli efir', count: null, Icon: Radio },
            ].map(({ id, label, count, Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`inline-flex h-11 shrink-0 items-center gap-2 border-b-2 px-3.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'border-white text-white'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  <span>{label}</span>
                  {count !== null && (
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      {/* Main Workspace */}
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-5 sm:px-6 sm:py-6 space-y-5">
        {/* Global notices */}
        {studioNotice && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-900/60 bg-emerald-950/40 px-4 py-2.5 text-xs text-emerald-200">
            <span>{studioNotice}</span>
            <button
              type="button"
              onClick={() => setStudioNotice('')}
              className="text-emerald-400 hover:text-white cursor-pointer"
              aria-label="Yopish"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {studioError && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-red-900/60 bg-red-950/40 px-4 py-2.5 text-xs text-red-200">
            <span>{studioError}</span>
            <button
              type="button"
              onClick={() => setStudioError('')}
              className="text-red-400 hover:text-white cursor-pointer"
              aria-label="Yopish"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* TAB 1: DISKLAR (Separate disk per Gmail account + Server Disk) */}
        {activeTab === 'disks' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-bold text-white">
                  Ulangan disklar va videolar
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Har bir Gmail akkaunt alohida disk sifatida ko‘rsatiladi. Istalgan diskdagi videoni ko‘rib, jonli efir jadvaliga qo‘shishingiz yoki Google Drive’dan o‘chirishingiz mumkin.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleConnectGoogleDrive()}
                  disabled={driveBusy}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
                >
                  <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{driveToken ? 'Boshqa Google disk ulash' : 'Google Drive ulash'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('upload')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-3 text-xs font-semibold text-slate-950 transition-colors hover:bg-slate-200 cursor-pointer"
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Video yuklash</span>
                </button>
              </div>
            </div>

            {driveError && (
              <div className="space-y-2 rounded-lg border border-amber-900/60 bg-amber-950/30 px-4 py-3 text-xs text-amber-100">
                <p>{driveError}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleConnectGoogleDrive()}
                    disabled={driveBusy}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md bg-white px-3 text-[11px] font-semibold text-slate-950 hover:bg-slate-200 cursor-pointer"
                  >
                    <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Qayta ulanish</span>
                  </button>
                  {driveErrorNeedsNewTab && (
                    <a
                      href={window.location.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-amber-700/80 px-3 text-[11px] font-medium text-amber-100 hover:bg-amber-900/40"
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Alohida oynada ochish</span>
                    </a>
                  )}
                </div>
              </div>
            )}

            {/* Disk Selector Cards Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
              {diskList.drives.map((disk) => {
                const pct =
                  disk.limitBytes > 0
                    ? Math.min(100, Math.round((disk.usageBytes / disk.limitBytes) * 100))
                    : 0;
                const selected = selectedDisk === disk.key;
                return (
                  <button
                    key={disk.key}
                    type="button"
                    onClick={() => setSelectedDisk(disk.key)}
                    className={`flex flex-col justify-between rounded-xl border p-4 text-left transition-colors cursor-pointer ${
                      selected
                        ? 'border-white bg-slate-900'
                        : 'border-slate-800 bg-slate-900/60 hover:border-slate-700 hover:bg-slate-900'
                    }`}
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-800 text-sky-300">
                          <HardDrive className="h-4.5 w-4.5" aria-hidden="true" />
                        </div>
                        <span
                          className={`text-[11px] font-medium ${
                            disk.isActiveSession
                              ? 'text-emerald-400'
                              : disk.status === 'connected'
                                ? 'text-slate-300'
                                : 'text-amber-400'
                          }`}
                        >
                          {disk.isActiveSession
                            ? 'Faol'
                            : disk.status === 'connected'
                              ? 'Ulangan'
                              : 'Tasdiqlanmagan'}
                        </span>
                      </div>

                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-white">
                          {disk.email}
                        </p>
                        <p className="text-[11px] text-slate-400">
                          {disk.isActiveSession && driveFilesForEmail === disk.email
                            ? `${disk.libraryItems.length} ta Efirda · ${driveFiles.length} ta Drive’da`
                            : `${disk.libraryItems.length} ta Efir TV video`}
                        </p>
                      </div>
                    </div>

                    <div className="mt-4 space-y-1.5">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                        <div
                          className={`h-full transition-all ${
                            pct > 90 ? 'bg-red-500' : disk.isActiveSession ? 'bg-emerald-500' : 'bg-sky-500'
                          }`}
                          style={{ width: `${Math.max(disk.usageBytes > 0 ? 2 : 0, pct)}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] font-mono text-slate-400 tabular-nums">
                        <span>{formatBytes(disk.usageBytes)}</span>
                        <span>{formatBytes(disk.limitBytes)}</span>
                      </div>
                    </div>
                  </button>
                );
              })}

              {diskList.unassignedDriveItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedDisk('drive:unassigned')}
                  className={`flex flex-col justify-between rounded-xl border p-4 text-left transition-colors cursor-pointer ${
                    selectedDisk === 'drive:unassigned'
                      ? 'border-white bg-slate-900'
                      : 'border-slate-800 bg-slate-900/60 hover:border-slate-700 hover:bg-slate-900'
                  }`}
                >
                  <div className="space-y-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-800 text-slate-300">
                      <Cloud className="h-4.5 w-4.5" aria-hidden="true" />
                    </div>
                    <div>
                      <p className="text-sm font-semibold text-white">Avvalgi Drive videolari</p>
                      <p className="text-[11px] text-slate-400">
                        {diskList.unassignedDriveItems.length} ta video
                      </p>
                    </div>
                  </div>
                  <p className="mt-4 text-[11px] text-slate-500">Akkaunti ko‘rsatilmagan</p>
                </button>
              )}

              {/* Local Server Disk Card */}
              <button
                type="button"
                onClick={() => setSelectedDisk('local')}
                className={`flex flex-col justify-between rounded-xl border p-4 text-left transition-colors cursor-pointer ${
                  selectedDisk === 'local'
                    ? 'border-white bg-slate-900'
                    : 'border-slate-800 bg-slate-900/60 hover:border-slate-700 hover:bg-slate-900'
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-800 text-slate-200">
                      <Server className="h-4.5 w-4.5" aria-hidden="true" />
                    </div>
                    <span className="text-[11px] font-medium text-emerald-400">Doimiy</span>
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-white">Server diski</p>
                    <p className="text-[11px] text-slate-400">
                      {diskList.localItems.length} ta video
                    </p>
                  </div>
                </div>
                <p className="mt-4 font-mono text-[11px] text-slate-400 tabular-nums">
                  Jami: {formatBytes(diskList.localItems.reduce((s, i) => s + (i.videoSize || 0), 0))}
                </p>
              </button>
            </div>

            {/* Selected Disk Contents Panel */}
            <section className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3.5 sm:px-5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Folder className="h-4 w-4 text-slate-400" aria-hidden="true" />
                    <h3 className="truncate font-display text-base font-semibold text-white">
                      {selectedDriveObj
                        ? `${selectedDriveObj.email} (${EFIR_FOLDER_NAME})`
                        : selectedDisk === 'drive:unassigned'
                          ? 'Avvalgi Google Drive videolari'
                          : 'Server diski videolari'}
                    </h3>
                  </div>
                  {selectedDriveObj && !isSelectedDriveActive && (
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      Ro‘yxatdagi videolarni hoziroq efir jadvaliga qo‘shishingiz mumkin. Yangi fayl yuklash, barcha Drive fayllarini ko‘rish yoki Drive’dan o‘chirish uchun shu akkauntga kiring.
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {selectedDriveObj && !isSelectedDriveActive && (
                    <button
                      type="button"
                      onClick={() => handleConnectGoogleDrive(selectedDriveObj.email)}
                      disabled={driveBusy}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-3 text-xs font-semibold text-slate-950 transition-colors hover:bg-slate-200 disabled:opacity-60 cursor-pointer"
                    >
                      <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Shu diskka kirish</span>
                    </button>
                  )}
                  {selectedDriveObj && isSelectedDriveActive && (
                    <button
                      type="button"
                      onClick={() =>
                        driveToken &&
                        refreshQuota(driveToken, token)
                      }
                      disabled={driveFilesLoading || quotaLoading}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs text-slate-200 transition-colors hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${driveFilesLoading || quotaLoading ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>Yangilash</span>
                    </button>
                  )}
                </div>
              </div>

              {selectedDriveObj && isSelectedDriveActive && driveFilesError && (
                <div className="border-b border-red-900/50 bg-red-950/40 px-4 py-2.5 text-xs text-red-200 sm:px-5">
                  {driveFilesError}
                </div>
              )}

              {/* Registered videos on this disk */}
              {(() => {
                const diskItems = selectedDriveObj
                  ? selectedDriveObj.libraryItems
                  : selectedDisk === 'drive:unassigned'
                    ? diskList.unassignedDriveItems
                    : diskList.localItems;

                const hasAny = diskItems.length > 0 || unregisteredDriveFiles.length > 0;

                if (!hasAny) {
                  return (
                    <div className="px-5 py-14 text-center space-y-3">
                      <Film className="mx-auto h-8 w-8 text-slate-600" aria-hidden="true" />
                      <p className="text-sm text-slate-400">
                        {driveFilesLoading
                          ? 'Google Drive fayllari yuklanmoqda...'
                          : 'Bu diskda hozircha video yo‘q.'}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setUploadDisk(selectedDriveObj ? selectedDriveObj.key : 'local');
                          setActiveTab('upload');
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-semibold text-slate-950 transition-colors hover:bg-slate-200 cursor-pointer"
                      >
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Shu diskka video yuklash</span>
                      </button>
                    </div>
                  );
                }

                return (
                  <div className="divide-y divide-slate-800/80">
                    {diskItems.map((item) => {
                      const isLive = item.id === currentItemId;
                      const inSched = item.inSchedule !== false;
                      const locationLabel =
                        item.source === 'drive'
                          ? `${item.driveAccountEmail || 'Google Drive'} / ${item.driveFolderName || EFIR_FOLDER_NAME}`
                          : 'Server diski';

                      return (
                        <div
                          key={item.id}
                          className="flex flex-col md:flex-row md:items-center gap-4 px-4 py-3.5 sm:px-5 hover:bg-slate-800/30 transition-colors"
                        >
                          <div className="flex items-start gap-3.5 min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={() => {
                                setPreviewError('');
                                setPreviewBuffering(true);
                                setPreviewRetry(0);
                                setPreviewItem({
                                  title: item.title,
                                  url: item.videoUrl,
                                  location: locationLabel,
                                });
                              }}
                              className="relative flex h-16 w-28 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-900 group cursor-pointer"
                              aria-label="Videoni ko‘rish"
                            >
                              {item.coverUrl ? (
                                <img
                                  src={item.coverUrl}
                                  alt={item.title}
                                  referrerPolicy="no-referrer"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <Film className="h-5 w-5 text-slate-500" aria-hidden="true" />
                              )}
                              <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity">
                                <Play className="h-5 w-5 text-white fill-white" aria-hidden="true" />
                              </span>
                            </button>

                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <h4 className="truncate text-sm font-semibold text-white">
                                  {item.title}
                                </h4>
                                {isLive ? (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-red-400">
                                    <span className="h-1.5 w-1.5 rounded-full bg-red-500 animate-live-dot" />
                                    Hozir efirda
                                  </span>
                                ) : inSched ? (
                                  <span className="text-[11px] font-medium text-emerald-400">
                                    Jadvalda
                                  </span>
                                ) : (
                                  <span className="text-[11px] text-slate-400">
                                    Faqat diskda
                                  </span>
                                )}
                              </div>
                              <p className="truncate text-[11px] text-slate-400">
                                Joylashuvi: <span className="text-slate-300">{locationLabel}</span>
                              </p>
                              <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-slate-500 tabular-nums">
                                <span>{formatDuration(item.durationSec)}</span>
                                <span>{formatBytes(item.videoSize)}</span>
                                {item.createdAt > 0 && <span>{formatDateShort(item.createdAt)}</span>}
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewItem({
                                  title: item.title,
                                  url: item.videoUrl,
                                  location: locationLabel,
                                })
                              }
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-200 hover:bg-slate-800 cursor-pointer"
                            >
                              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Ko‘rish</span>
                            </button>

                            {!isLive && (
                              <button
                                type="button"
                                disabled={busyId === item.id}
                                onClick={() => handlePlayNow(item)}
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                              >
                                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Efirga chiqarish</span>
                              </button>
                            )}

                            {inSched ? (
                              <button
                                type="button"
                                disabled={busyId === item.id}
                                onClick={() => handleToggleSchedule(item, false)}
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                              >
                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Jadvaldan olish</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busyId === item.id}
                                onClick={() => handleToggleSchedule(item, true)}
                                className="inline-flex h-8 items-center gap-1 rounded-lg bg-white px-2.5 text-xs font-semibold text-slate-950 hover:bg-slate-200 disabled:opacity-50 cursor-pointer"
                              >
                                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Jadvalga qo‘shish</span>
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={busyId === item.id}
                              onClick={() => openDeleteLibraryModal(item)}
                              aria-label="O‘chirish"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-red-900/60 bg-red-950/30 text-red-300 hover:bg-red-950/70 disabled:opacity-50 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      );
                    })}

                    {/* Unregistered live files directly found on Google Drive */}
                    {unregisteredDriveFiles.length > 0 && (
                      <div className="bg-slate-950/40 px-4 py-2 text-[11px] font-medium text-slate-400 sm:px-5">
                        Google Drive’da topilgan, jadvalga hali kiritilmagan videolar ({unregisteredDriveFiles.length})
                      </div>
                    )}

                    {unregisteredDriveFiles.map((file) => (
                      <div
                        key={file.id}
                        className="flex flex-col md:flex-row md:items-center gap-4 px-4 py-3.5 sm:px-5 hover:bg-slate-800/20"
                      >
                        <div className="flex items-start gap-3.5 min-w-0 flex-1">
                          <div className="relative flex h-16 w-28 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-950 border border-slate-800 text-slate-500">
                            <Film className="h-6 w-6" aria-hidden="true" />
                            {file.thumbnailLink && (
                              <img
                                src={file.thumbnailLink}
                                alt={file.name}
                                referrerPolicy="no-referrer"
                                onError={(e) => {
                                  e.currentTarget.style.display = 'none';
                                }}
                                className="absolute inset-0 h-full w-full object-cover"
                              />
                            )}
                          </div>
                          <div className="min-w-0 flex-1 space-y-1">
                            <h4 className="truncate text-sm font-semibold text-white">
                              {file.name}
                            </h4>
                            <p className="truncate text-[11px] text-slate-400">
                              Joylashuvi: {selectedDriveObj?.email} / {file.folderName || EFIR_FOLDER_NAME}
                            </p>
                            <div className="flex items-center gap-3 text-[11px] font-mono text-slate-500 tabular-nums">
                              <span>{formatBytes(file.size)}</span>
                              {file.createdTime && <span>{formatDateShort(file.createdTime)}</span>}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={busyId === file.id}
                            onClick={() =>
                              selectedDriveObj &&
                              handleAddRawDriveFileToSchedule(file, selectedDriveObj.email, false)
                            }
                            className="inline-flex h-8 items-center gap-1 rounded-lg bg-white px-2.5 text-xs font-semibold text-slate-950 hover:bg-slate-200 disabled:opacity-50 cursor-pointer"
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Jadvalga qo‘shish</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyId === file.id}
                            onClick={() =>
                              selectedDriveObj &&
                              handleAddRawDriveFileToSchedule(file, selectedDriveObj.email, true)
                            }
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                          >
                            <Play className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Efirga chiqarish</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyId === file.id}
                            onClick={() =>
                              selectedDriveObj &&
                              openDeleteDriveOnlyModal(file, selectedDriveObj.email)
                            }
                            aria-label="Drive’dan o‘chirish"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-red-900/60 bg-red-950/30 text-red-300 hover:bg-red-950/70 disabled:opacity-50 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </section>
          </div>
        )}

        {/* TAB 2: EFIR JADVALI (24-Hour Live Broadcast Queue) */}
        {activeTab === 'schedule' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-bold text-white">
                  24 soatlik jonli efir jadvali
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Tomoshabinlarga faqat shu jadvaldagi videolar navbatma-navbat uzatiladi. Videoni jadvaldan olsangiz, u o‘z diskida saqlanib qoladi.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('disks')}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Disklardan video qo‘shish</span>
              </button>
            </div>

            {playlist.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-slate-900/50 px-5 py-14 text-center space-y-3">
                <ListVideo className="mx-auto h-8 w-8 text-slate-600" aria-hidden="true" />
                <p className="text-sm text-slate-400">Efir jadvali bo‘sh.</p>
                <button
                  type="button"
                  onClick={() => setActiveTab('disks')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-semibold text-slate-950 hover:bg-slate-200 cursor-pointer"
                >
                  Disklardan qo‘shish
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
                {playlist.map((item, idx) => {
                  const isLive = item.id === currentItemId;
                  const isEditing = editingId === item.id;
                  const locationLabel =
                    item.source === 'drive'
                      ? `${item.driveAccountEmail || 'Google Drive'} / ${item.driveFolderName || EFIR_FOLDER_NAME}`
                      : 'Server diski';

                  return (
                    <div key={item.id} className="px-4 py-3.5 sm:px-5 space-y-3">
                      {isEditing ? (
                        <div className="space-y-2.5 max-w-2xl">
                          <input
                            type="text"
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            className="h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white focus:border-slate-500 focus:outline-none"
                          />
                          <textarea
                            value={editDesc}
                            onChange={(e) => setEditDesc(e.target.value)}
                            rows={2}
                            placeholder="Qisqa tavsif..."
                            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-slate-500 focus:outline-none"
                          />
                          <div className="space-y-1">
                            <span className="block text-[11px] font-medium text-slate-400">
                              Yoshga oid belgi
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              {AGE_RATING_OPTIONS.map((opt) => (
                                <button
                                  key={opt.value || 'none'}
                                  type="button"
                                  onClick={() => setEditAgeRating(opt.value)}
                                  className={`h-7 rounded-md border px-2.5 text-[11px] font-medium cursor-pointer ${
                                    editAgeRating === opt.value
                                      ? 'border-white bg-white text-slate-950'
                                      : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleSaveEdit(item.id)}
                              disabled={busyId === item.id}
                              className="h-8 rounded-lg bg-white px-3.5 text-xs font-semibold text-slate-950 cursor-pointer"
                            >
                              Saqlash
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="h-8 rounded-lg border border-slate-700 px-3 text-xs text-slate-300 cursor-pointer"
                            >
                              Bekor qilish
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col md:flex-row md:items-center gap-4">
                          <div className="flex items-start gap-3.5 min-w-0 flex-1">
                            <span className="mt-4 w-5 shrink-0 font-mono text-xs text-slate-500 tabular-nums">
                              {idx + 1}.
                            </span>
                            <div className="relative flex h-16 w-28 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-900">
                              {item.coverUrl ? (
                                <img
                                  src={item.coverUrl}
                                  alt={item.title}
                                  referrerPolicy="no-referrer"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <Film className="h-5 w-5 text-slate-500" aria-hidden="true" />
                              )}
                            </div>
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="truncate text-sm font-semibold text-white">
                                  {item.title}
                                </h3>
                                {formatAgeRating(item.ageRating) && (
                                  <span className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-300 whitespace-nowrap">
                                    {formatAgeRating(item.ageRating)}
                                  </span>
                                )}
                                {isLive && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-red-400">
                                    <span className="h-1.5 w-1.5 rounded-full bg-red-500 animate-live-dot" />
                                    Hozir efirda
                                  </span>
                                )}
                              </div>
                              <p className="truncate text-[11px] text-slate-400">
                                Disk: <span className="text-slate-300">{locationLabel}</span>
                              </p>
                              <div className="flex items-center gap-3 text-[11px] font-mono text-slate-500 tabular-nums">
                                <span>{formatDuration(item.durationSec)}</span>
                                <span>{formatBytes(item.videoSize)}</span>
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handlePlayNow(item)}
                              disabled={isLive || busyId === item.id}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                            >
                              <Play className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{isLive ? 'Efirda' : 'Hozir qo‘yish'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMove(idx, -1)}
                              disabled={idx === 0 || busyId === item.id}
                              aria-label="Yuqoriga"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-300 hover:text-white disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMove(idx, 1)}
                              disabled={idx === playlist.length - 1 || busyId === item.id}
                              aria-label="Pastga"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-300 hover:text-white disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(item.id);
                                setEditTitle(item.title);
                                setEditDesc(item.description || '');
                                setEditAgeRating((item.ageRating as AgeRatingValue) || '');
                              }}
                              aria-label="Tahrirlash"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-300 hover:text-white cursor-pointer"
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleSchedule(item, false)}
                              disabled={busyId === item.id}
                              title="Jadvaldan olish (fayl diskda qoladi)"
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Olish</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openDeleteLibraryModal(item)}
                              disabled={busyId === item.id}
                              aria-label="Butunlay o‘chirish"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-red-900/60 bg-red-950/30 text-red-300 hover:bg-red-950/70 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: VIDEO YUKLASH */}
        {activeTab === 'upload' && (
          <form onSubmit={handleUpload} className="max-w-3xl space-y-5">
            <div>
              <h2 className="font-display text-lg font-bold text-white">
                Yangi video yuklash
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Video hajmi chegaralanmagan va asl sifatda yuklanadi. Yuklash tugagach, tanlangan diskda ko‘rinadi.
              </p>
            </div>

            {/* Disk Target Selection */}
            <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
              <label className="block text-xs font-semibold text-slate-200">
                Qaysi diskka yuklansin?
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {diskList.drives.map((disk) => {
                  const chosen = uploadDisk === disk.key;
                  return (
                    <button
                      key={disk.key}
                      type="button"
                      onClick={() => setUploadDisk(disk.key)}
                      className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                        chosen
                          ? 'border-white bg-slate-800 text-white'
                          : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <HardDrive className="h-4 w-4 shrink-0 text-sky-300" aria-hidden="true" />
                        <span className="truncate text-xs font-medium">{disk.email}</span>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-slate-400">
                        {formatBytes(Math.max(0, disk.limitBytes - disk.usageBytes))} bo‘sh
                      </span>
                    </button>
                  );
                })}

                {diskList.drives.length === 0 && (
                  <button
                    type="button"
                    onClick={() => handleConnectGoogleDrive()}
                    className="flex items-center gap-2 rounded-lg border border-dashed border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-slate-300 hover:border-slate-500 cursor-pointer"
                  >
                    <Cloud className="h-4 w-4" aria-hidden="true" />
                    <span>Google Drive ulash (15 GB)</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setUploadDisk('local')}
                  className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                    uploadDisk === 'local'
                      ? 'border-white bg-slate-800 text-white'
                      : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  <Server className="h-4 w-4 shrink-0 text-slate-300" aria-hidden="true" />
                  <span className="text-xs font-medium">Server diski</span>
                </button>
              </div>

              {needsSwitchForUpload && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
                  <span>{targetUploadEmail} diskiga yuklash uchun avval shu akkauntga ulaning.</span>
                  <button
                    type="button"
                    onClick={() => handleConnectGoogleDrive(targetUploadEmail)}
                    className="rounded-md bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-950 cursor-pointer"
                  >
                    Ulanish
                  </button>
                </div>
              )}
            </div>

            {/* Video Picker */}
            <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
              <input
                ref={videoInputRef}
                type="file"
                accept="video/*,.mp4,.webm,.mov,.m4v,.mkv,.avi,.ts,.mpeg,.mpg,.ogv,.3gp,.flv,.wmv"
                onChange={(e) => handleSelectVideo(e.target.files?.[0])}
                className="hidden"
              />
              {!videoFile ? (
                <button
                  type="button"
                  onClick={() => videoInputRef.current?.click()}
                  className="flex h-36 w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-slate-700 bg-slate-950/80 text-slate-400 transition-colors hover:border-slate-500 hover:text-slate-200 cursor-pointer"
                >
                  <Upload className="h-6 w-6" aria-hidden="true" />
                  <span className="text-sm font-medium">Video fayl tanlang</span>
                  <span className="text-[11px] text-slate-500">
                    MP4, WebM, MOV, MKV, AVI, TS — hajm chegarasiz
                  </span>
                </button>
              ) : (
                <div className="space-y-2.5">
                  <div className="relative overflow-hidden rounded-lg bg-black">
                    <video
                      ref={previewVideoRef}
                      src={videoPreviewUrl}
                      controls
                      preload="metadata"
                      onLoadedMetadata={(e) => {
                        const d = e.currentTarget.duration;
                        if (Number.isFinite(d) && d > 0) setVideoDuration(d);
                      }}
                      className="max-h-72 w-full bg-black object-contain"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                    <span className="truncate max-w-md font-medium text-slate-200">
                      {videoFile.name} · {formatBytes(videoFile.size)}
                      {videoDuration > 0 ? ` · ${formatDuration(videoDuration)}` : ''}
                    </span>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={handleCaptureFrame}
                        className="inline-flex items-center gap-1 text-xs text-slate-300 hover:text-white cursor-pointer"
                      >
                        <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Kadrdan muqova</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => videoInputRef.current?.click()}
                        className="text-xs text-slate-300 hover:text-white cursor-pointer"
                      >
                        Almashtirish
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Video nomi
                  </label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Masalan: Kechki kino"
                    className="h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white placeholder:text-slate-500 focus:border-slate-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Muqova rasmi (ixtiyoriy)
                  </label>
                  <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => handleSelectCover(e.target.files?.[0])}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => coverInputRef.current?.click()}
                    className="inline-flex h-10 w-full items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 text-xs text-slate-300 hover:border-slate-500 cursor-pointer"
                  >
                    <ImagePlus className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {coverFile ? coverFile.name : 'JPG, PNG yoki WebP tanlash'}
                    </span>
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Tavsif (ixtiyoriy)
                </label>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={2}
                  placeholder="Efir haqida qisqacha ma’lumot..."
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-slate-500 focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">
                  Yoshga oid belgi
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {AGE_RATING_OPTIONS.map((opt) => (
                    <button
                      key={opt.value || 'none'}
                      type="button"
                      onClick={() => setUploadAgeRating(opt.value)}
                      className={`h-8 rounded-lg border px-3 text-xs font-medium transition-colors cursor-pointer ${
                        uploadAgeRating === opt.value
                          ? 'border-white bg-white text-slate-950'
                          : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5 pt-1">
                <label className="block text-xs font-medium text-slate-300">
                  Yuklangandan keyin
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {[
                    { id: 'schedule' as const, label: 'Jadvalga qo‘shish' },
                    { id: 'playNow' as const, label: 'Darhol efirga chiqarish' },
                    { id: 'diskOnly' as const, label: 'Faqat diskda saqlash' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setAfterUploadAction(opt.id)}
                      className={`h-9 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                        afterUploadAction === opt.id
                          ? 'border-white bg-slate-800 text-white'
                          : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {uploadNotice && (
              <p className="rounded-lg border border-amber-900/60 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-200">
                {uploadNotice}
              </p>
            )}

            {uploadError && (
              <div className="space-y-2 rounded-lg border border-red-900/60 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-200">
                <p>{uploadError}</p>
                <div className="flex flex-wrap items-center gap-2">
                  {extractGoogleConsoleUrl(uploadError) && (
                    <a
                      href={extractGoogleConsoleUrl(uploadError)!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-white px-3 text-[11px] font-semibold text-slate-950 hover:bg-slate-200"
                    >
                      <span>API ni yoqish</span>
                    </a>
                  )}
                  {uploadDisk !== 'local' && (
                    <button
                      type="button"
                      onClick={() => handleConnectGoogleDrive(targetUploadEmail || undefined)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-red-800 bg-red-950/50 px-3 text-[11px] font-medium text-red-100 hover:bg-red-900/60 cursor-pointer"
                    >
                      <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Google akkauntga qaytadan ulanish</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {uploading && (
              <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900 p-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-200">{uploadStatusText || 'Yuklanmoqda...'}</span>
                  <span className="font-mono font-semibold text-white tabular-nums">{progress}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full bg-emerald-500 transition-all"
                    style={{ width: `${progress}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono text-slate-400 tabular-nums">
                  <span>
                    {formatBytes(uploadedBytes)} / {formatBytes(videoFile?.size || 0)}
                    {speedBps > 0 ? ` · ${formatBytes(speedBps)}/s` : ''}
                  </span>
                  <button
                    type="button"
                    onClick={handleCancelUpload}
                    className="font-sans text-red-300 hover:text-red-200 cursor-pointer"
                  >
                    Bekor qilish
                  </button>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={uploading || !videoFile}
              className="inline-flex h-11 items-center gap-2 rounded-lg bg-white px-6 text-sm font-semibold text-slate-950 transition-colors hover:bg-slate-200 disabled:opacity-50 cursor-pointer"
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>{uploading ? 'Yuklanmoqda...' : 'Yuklashni boshlash'}</span>
            </button>
          </form>
        )}

        {/* TAB 4: AKKAUNTLAR (Google Drive auth, quota, Gmail invites) */}
        {activeTab === 'accounts' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Active Google Drive Session */}
            <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/60 p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-base font-bold text-white">
                  Faol Google Drive
                </h2>
                {driveToken && (
                  <button
                    type="button"
                    onClick={handleDisconnectGoogleDrive}
                    className="text-xs text-slate-400 hover:text-white cursor-pointer"
                  >
                    Chiqish
                  </button>
                )}
              </div>

              {!driveToken ? (
                <div className="space-y-3">
                  <p className="text-xs leading-relaxed text-slate-400">
                    Videolarni 15 GB bepul Google Drive xotirangizga yuklash, ko‘rish, o‘chirish va boshqa Gmail akkauntlarga taklif xabari yuborish uchun ulaning.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleConnectGoogleDrive()}
                    disabled={driveBusy}
                    className="gsi-material-button inline-flex h-10 items-center justify-center gap-2.5 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-900 transition-colors hover:bg-slate-100 disabled:opacity-60 cursor-pointer"
                  >
                    <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
                      <path
                        fill="#4285F4"
                        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                      />
                    </svg>
                    <span>{driveBusy ? 'Ulanmoqda...' : 'Google bilan kirish'}</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-white">
                      {driveQuota?.email || driveEmail}
                    </span>
                    <button
                      type="button"
                      onClick={() => refreshQuota(driveToken, token)}
                      disabled={quotaLoading}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-[11px] text-slate-300 hover:text-white cursor-pointer"
                    >
                      <RefreshCw className={`h-3 w-3 ${quotaLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
                      <span>Yangilash</span>
                    </button>
                  </div>

                  {quotaLoading && !driveQuota ? (
                    <p className="text-xs text-slate-400">Xotira holati yuklanmoqda...</p>
                  ) : quotaError && !driveQuota ? (
                    <div className="space-y-2 rounded-lg border border-red-900/60 bg-red-950/40 p-3 text-xs text-red-200">
                      <p>{quotaError}</p>
                      <div className="flex flex-wrap items-center gap-2">
                        {extractGoogleConsoleUrl(quotaError) && (
                          <a
                            href={extractGoogleConsoleUrl(quotaError)!}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex h-7 items-center rounded-md bg-white px-2.5 text-[11px] font-semibold text-slate-950 hover:bg-slate-200"
                          >
                            API ni yoqish
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => refreshQuota(driveToken, token)}
                          className="rounded-md bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-950 cursor-pointer"
                        >
                          Qayta urinish
                        </button>
                        <button
                          type="button"
                          onClick={() => handleConnectGoogleDrive()}
                          className="rounded-md border border-red-800 px-2.5 py-1 text-[11px] text-red-200 cursor-pointer"
                        >
                          Qayta ulash
                        </button>
                      </div>
                    </div>
                  ) : (
                    driveQuota && (
                      <div className="space-y-1.5">
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                          <div
                            className={`h-full ${drivePct > 90 ? 'bg-red-500' : 'bg-emerald-500'}`}
                            style={{ width: `${Math.max(2, drivePct)}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-xs font-mono text-slate-400 tabular-nums">
                          <span>Band: {formatBytes(driveQuota.usageBytes)}</span>
                          <span>Jami: {formatBytes(driveQuota.limitBytes)}</span>
                        </div>
                      </div>
                    )
                  )}
                </div>
              )}

              {driveError && (
                <div className="space-y-2 rounded-lg border border-amber-900/60 bg-amber-950/30 px-3 py-2.5 text-xs text-amber-100">
                  <p>{driveError}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleConnectGoogleDrive()}
                      disabled={driveBusy}
                      className="inline-flex h-7 items-center gap-1 rounded-md bg-white px-2.5 text-[11px] font-semibold text-slate-950 cursor-pointer"
                    >
                      <span>Qayta urinish</span>
                    </button>
                    {driveErrorNeedsNewTab && (
                      <a
                        href={window.location.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-700/80 px-2.5 text-[11px] text-amber-100 hover:bg-amber-900/40"
                      >
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        <span>Alohida oynada ochish</span>
                      </a>
                    )}
                  </div>
                </div>
              )}
            </section>

            {/* Invite Another Gmail Account */}
            <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/60 p-5">
              <div className="flex items-center gap-2">
                <UserPlus className="h-4 w-4 text-slate-300" aria-hidden="true" />
                <h2 className="font-display text-base font-bold text-white">
                  Boshqa Gmail akkauntlarni ulash
                </h2>
              </div>
              <p className="text-xs leading-relaxed text-slate-400">
                Gmail manzilini kiriting — unga tasdiqlash xabari yuboriladi. Tasdiqlangach, u <strong>Disklar</strong> bo‘limida alohida disk bo‘lib ko‘rinadi.
              </p>

              <form onSubmit={handleRequestInvite} className="flex gap-2">
                <input
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="boshqa@gmail.com"
                  className="h-10 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white placeholder:text-slate-500 focus:border-slate-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={inviteBusy}
                  className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-semibold text-slate-950 hover:bg-slate-200 disabled:opacity-60 cursor-pointer"
                >
                  <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Taklif yuborish</span>
                </button>
              </form>

              {inviteError && (
                <p className="rounded-lg border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-200">
                  {inviteError}
                </p>
              )}

              {inviteNotice && (
                <p className="rounded-lg border border-emerald-900/60 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-200">
                  {inviteNotice}
                </p>
              )}

              {lastInviteUrl && (
                <div className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2">
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-300">
                    {lastInviteUrl}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopyInviteUrl(lastInviteUrl)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md bg-slate-800 px-2.5 py-1 text-[11px] text-white hover:bg-slate-700 cursor-pointer"
                  >
                    {copiedInvite ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                        <span>Nusxalandi</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" aria-hidden="true" />
                        <span>Nusxalash</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </section>

            {/* Linked Accounts Full List */}
            <section className="lg:col-span-2 rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
              <div className="border-b border-slate-800 px-5 py-3.5">
                <h3 className="font-display text-sm font-semibold text-white">
                  Ulangan va kutilayotgan akkauntlar ({accounts.length})
                </h3>
              </div>
              {accounts.length === 0 ? (
                <p className="px-5 py-8 text-center text-xs text-slate-500">
                  Hozircha qo‘shimcha Gmail akkauntlar qo‘shilmagan.
                </p>
              ) : (
                <div className="divide-y divide-slate-800/80">
                  {accounts.map((acc) => {
                    const isActive = Boolean(
                      driveToken && activeDriveEmail === acc.email.toLowerCase()
                    );
                    return (
                      <div
                        key={acc.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium text-white">
                              {acc.email}
                            </span>
                            <span
                              className={`text-[11px] font-medium ${
                                isActive
                                  ? 'text-emerald-400'
                                  : acc.status === 'connected'
                                    ? 'text-sky-400'
                                    : 'text-amber-400'
                              }`}
                            >
                              {isActive
                                ? 'Faol disk'
                                : acc.status === 'connected'
                                  ? 'Tasdiqlangan'
                                  : 'Tasdiqlash kutilmoqda'}
                            </span>
                          </div>
                          <p className="text-[11px] font-mono text-slate-400 tabular-nums">
                            {formatBytes(acc.usageBytes)} / {formatBytes(acc.limitBytes)}
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleConnectGoogleDrive(acc.email)}
                            className="h-8 rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs text-slate-200 hover:bg-slate-800 cursor-pointer"
                          >
                            {isActive ? 'Qayta ulash' : 'Tanlash'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedDisk(`drive:${acc.email.toLowerCase()}`);
                              setActiveTab('disks');
                            }}
                            className="h-8 rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs text-slate-200 hover:bg-slate-800 cursor-pointer"
                          >
                            Diskni ochish
                          </button>
                          <button
                            type="button"
                            onClick={() => setAccountToDelete(acc)}
                            aria-label="Akkauntni o‘chirish"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-red-900/60 bg-red-950/30 text-red-300 hover:bg-red-950/70 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 5: JONLI EFIR (Live Preview, Channel Name, Ticker, Age Ratings & Offline Screen) */}
        {activeTab === 'live' && token && (
          <LiveBroadcastTab
            token={token}
            currentSlot={currentSlot}
            nextItem={nextItem}
            library={library}
            viewerCount={viewerCount}
            serverOffsetMs={serverOffsetMs}
            settings={settings}
            onRequestSync={onRequestSync}
            onStateUpdated={onStateUpdated}
            onShowNotice={showTempNotice}
            onShowError={setStudioError}
          />
        )}
      </main>

      {/* Video Preview Modal */}
      {previewItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          onClick={() => setPreviewItem(null)}
        >
          <div
            className="w-full max-w-4xl overflow-hidden rounded-xl border border-slate-800 bg-slate-950"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-semibold text-white">
                  {previewItem.title}
                </h3>
                <p className="truncate text-[11px] text-slate-400">
                  Joylashuvi: {previewItem.location}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
                aria-label="Yopish"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="relative aspect-video w-full bg-black">
              <video
                key={`${previewItem.url}-${previewRetry}`}
                src={(() => {
                  let u = previewItem.url;
                  if (u.includes('/api/drive-stream/') && !u.includes('remux=1')) {
                    u += `${u.includes('?') ? '&' : '?'}remux=1`;
                  }
                  if (previewRetry > 0) {
                    u += `${u.includes('?') ? '&' : '?'}r=${previewRetry}`;
                  }
                  return u;
                })()}
                controls
                autoPlay
                playsInline
                onCanPlay={() => {
                  setPreviewBuffering(false);
                  setPreviewError('');
                }}
                onPlaying={() => {
                  setPreviewBuffering(false);
                  setPreviewError('');
                }}
                onWaiting={() => setPreviewBuffering(true)}
                onError={() => {
                  setPreviewBuffering(false);
                  setPreviewError('Video oqimini ochib bo‘lmadi. Qayta urinib ko‘ring.');
                }}
                className="h-full w-full object-contain bg-black"
              />
              {previewBuffering && !previewError && (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/55">
                  <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/25 border-t-white" />
                  <span className="text-xs text-white/85">Video yuklanmoqda...</span>
                </div>
              )}
              {previewError && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/95 px-4 text-center">
                  <p className="max-w-md text-sm font-medium text-white">{previewError}</p>
                  {!driveToken && previewItem.url.includes('/api/drive-stream/') && (
                    <p className="max-w-md text-xs text-slate-400">
                      Google Drive vaqtinchalik limitga tushsa, akkauntga ulanib to‘g‘ridan-to‘g‘ri ko‘rishingiz mumkin.
                    </p>
                  )}
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewError('');
                        setPreviewBuffering(true);
                        setPreviewRetry((r) => r + 1);
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-semibold text-slate-950 hover:bg-slate-200 cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Qayta urinish</span>
                    </button>
                    {!driveToken && previewItem.url.includes('/api/drive-stream/') && (
                      <button
                        type="button"
                        onClick={() => {
                          handleConnectGoogleDrive();
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
                      >
                        <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Google Drive’ga ulanish</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Confirm Delete Video / Drive File Modal */}
      {deleteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5">
            <h3 className="font-display text-base font-bold text-white">
              {deleteModal.mode === 'drive-only'
                ? 'Videoni Google Drive’dan o‘chirish'
                : 'Videoni o‘chirish'}
            </h3>
            <p className="text-xs leading-relaxed text-slate-300">
              <strong className="text-white">
                {deleteModal.mode === 'drive-only'
                  ? deleteModal.driveFile?.name
                  : deleteModal.item?.title}
              </strong>{' '}
              {deleteModal.mode === 'drive-only'
                ? 'faylini Google Drive’dan butunlay o‘chirmoqchimisiz?'
                : 'videosini o‘chirmoqchimisiz?'}
            </p>

            {deleteModal.mode === 'library' && deleteModal.item?.source === 'drive' && (
              <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950 p-3">
                <label className="flex items-start gap-2.5 text-xs text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={alsoDeleteFromDrive}
                    onChange={(e) => setAlsoDeleteFromDrive(e.target.checked)}
                    className="mt-0.5 accent-red-500"
                  />
                  <span>
                    Google Drive’dan ham butunlay o‘chirish
                    {deleteItemOwnerEmail ? ` (${deleteItemOwnerEmail})` : ''}
                  </span>
                </label>

                {alsoDeleteFromDrive && !canDeleteFromDriveRightNow && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-amber-300">
                    <span>
                      {deleteItemOwnerEmail
                        ? `Avval ${deleteItemOwnerEmail} diskiga ulaning.`
                        : 'Avval Google Drive’ga ulaning.'}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        handleConnectGoogleDrive(deleteItemOwnerEmail || undefined)
                      }
                      className="rounded-md bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-950 cursor-pointer"
                    >
                      Ulanish
                    </button>
                  </div>
                )}
              </div>
            )}

            {deleteError && (
              <p className="rounded-lg border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-200">
                {deleteError}
              </p>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setDeleteModal(null);
                  setDeleteError('');
                }}
                className="h-9 rounded-lg border border-slate-700 px-3.5 text-xs text-slate-300 hover:text-white cursor-pointer"
              >
                Bekor qilish
              </button>
              <button
                type="button"
                disabled={Boolean(busyId)}
                onClick={handleConfirmDelete}
                className="h-9 rounded-lg bg-red-600 px-4 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50 cursor-pointer"
              >
                {busyId ? 'O‘chirilmoqda...' : 'Ha, o‘chirish'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Send Gmail Invite Modal */}
      {pendingInviteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5">
            <h3 className="font-display text-base font-bold text-white">
              Gmail taklifini yuborish
            </h3>
            <p className="text-xs leading-relaxed text-slate-300">
              <strong className="text-white">{pendingInviteConfirm}</strong> manziliga Efir TV uchun Google Drive xotirasini ulash taklifi yuborilsinmi?
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingInviteConfirm(null)}
                disabled={inviteBusy}
                className="h-9 rounded-lg border border-slate-700 px-3.5 text-xs text-slate-300 hover:text-white cursor-pointer"
              >
                Bekor qilish
              </button>
              <button
                type="button"
                onClick={handleConfirmSendInvite}
                disabled={inviteBusy}
                className="h-9 rounded-lg bg-white px-4 text-xs font-semibold text-slate-950 hover:bg-slate-200 disabled:opacity-60 cursor-pointer"
              >
                {inviteBusy ? 'Yuborilmoqda...' : 'Ha, yuborish'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Remove Linked Account Modal */}
      {accountToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5">
            <h3 className="font-display text-base font-bold text-white">
              Akkauntni ro‘yxatdan o‘chirish
            </h3>
            <p className="text-xs leading-relaxed text-slate-300">
              <strong className="text-white">{accountToDelete.email}</strong> akkaunti Efir TV boshqaruv ro‘yxatidan olib tashlansinmi? Google Drive’dagi videolaringiz saqlanib qoladi.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setAccountToDelete(null)}
                className="h-9 rounded-lg border border-slate-700 px-3.5 text-xs text-slate-300 hover:text-white cursor-pointer"
              >
                Bekor qilish
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteAccount}
                className="h-9 rounded-lg bg-red-600 px-4 text-xs font-semibold text-white hover:bg-red-500 cursor-pointer"
              >
                Olib tashlash
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
