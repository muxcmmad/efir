import React, { useEffect, useState } from 'react';
import { CheckCircle2, ArrowLeft, ExternalLink } from 'lucide-react';
import { InvitePreview } from '../types';
import { fetchDriveQuota } from '../lib/driveUpload';
import { GoogleAuthFriendlyError, googleDriveSignIn } from '../lib/firebaseAuth';

interface InviteApprovalViewProps {
  token: string;
  onGoHome: () => void;
}

export const InviteApprovalView: React.FC<InviteApprovalViewProps> = ({
  token,
  onGoHome,
}) => {
  const [loading, setLoading] = useState(true);
  const [invite, setInvite] = useState<InvitePreview | null>(null);
  const [error, setError] = useState('');
  const [needsNewTabHint, setNeedsNewTabHint] = useState(false);
  const [busy, setBusy] = useState(false);
  const [approvedEmail, setApprovedEmail] = useState('');

  useEffect(() => {
    let active = true;
    fetch(`/api/invites/${encodeURIComponent(token)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Taklif havolasi topilmadi.');
        return data.invite as InvitePreview;
      })
      .then((inv) => {
        if (active) {
          setInvite(inv);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Taklif havolasi eskirgan.');
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [token]);

  const handleApprove = async () => {
    if (!invite) return;
    setBusy(true);
    setError('');
    setNeedsNewTabHint(false);
    try {
      const result = await googleDriveSignIn(invite.email);
      let limitBytes = 15 * 1024 * 1024 * 1024;
      let usageBytes = 0;
      let displayName = result.user.displayName || '';
      let email = result.user.email || invite.email;

      try {
        const q = await fetchDriveQuota(result.accessToken);
        limitBytes = q.limitBytes;
        usageBytes = q.usageBytes;
        displayName = q.displayName || displayName;
        email = q.email || email;
      } catch {
        // Quota lookup is optional during approval; proceed safely
      }

      const res = await fetch(`/api/invites/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          displayName,
          limitBytes,
          usageBytes,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Tasdiqlashda xatolik yuz berdi.');
      }
      setApprovedEmail(email);
    } catch (err) {
      if (err instanceof GoogleAuthFriendlyError) {
        setError(err.message);
        setNeedsNewTabHint(err.needsNewTabHint);
      } else {
        setError(
          err instanceof Error
            ? err.message
            : 'Google akkauntga kirish bekor qilindi. Qaytadan urinib ko‘ring.'
        );
        setNeedsNewTabHint(true);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 sm:p-8 shadow-2xl space-y-5">
        <div className="flex items-center justify-between">
          <span className="font-display text-xl font-bold text-white">Efir TV</span>
          <button
            type="button"
            onClick={onGoHome}
            className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Efirga qaytish</span>
          </button>
        </div>

        {loading ? (
          <p className="py-8 text-center text-sm text-slate-400">Taklif tekshirilmoqda...</p>
        ) : approvedEmail ? (
          <div className="space-y-4 py-4 text-center">
            <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-500" />
            <div>
              <h1 className="font-display text-xl font-semibold text-white">
                Tasdiqlandi!
              </h1>
              <p className="mt-1.5 text-sm text-slate-300 leading-relaxed">
                <span className="font-medium text-white">{approvedEmail}</span> akkauntingiz Efir TV bilan muvaffaqiyatli ulandi.
              </p>
            </div>
            <button
              type="button"
              onClick={onGoHome}
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-red-600 px-4 text-sm font-semibold text-white hover:bg-red-700 cursor-pointer"
            >
              Efir TV’ga o‘tish
            </button>
          </div>
        ) : error && !invite ? (
          <div className="space-y-4 py-4 text-center">
            <h1 className="font-display text-lg font-semibold text-white">Havola yaroqsiz</h1>
            <p className="text-sm text-slate-400">{error}</p>
            <button
              type="button"
              onClick={onGoHome}
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-slate-800 px-4 text-sm font-medium text-white hover:bg-slate-700 cursor-pointer"
            >
              Bosh sahifa
            </button>
          </div>
        ) : invite ? (
          <div className="space-y-5">
            <div>
              <h1 className="font-display text-xl font-semibold text-white">
                Google Drive ulash taklifi
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-slate-300">
                Sizni <span className="font-medium text-white">{invite.email}</span> manzili orqali{' '}
                <strong className="text-white">Efir TV</strong> uchun Google Drive xotirangizni ulashga taklif qilishdi.
              </p>
              <p className="mt-2 text-xs leading-relaxed text-slate-400">
                Tasdiqlasangiz, Google Drive’dagi videolarni ko‘rish, Efir TV papkasiga yuklash va jonli efir jadvaliga qo‘shish ruxsati beriladi.
              </p>
            </div>

            {error && (
              <div className="space-y-2 rounded-lg border border-amber-800/60 bg-amber-950/40 px-3 py-2.5 text-xs text-amber-100">
                <p>{error}</p>
                {needsNewTabHint && (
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
            )}

            <button
              type="button"
              disabled={busy}
              onClick={handleApprove}
              className="gsi-material-button"
            >
              <div className="gsi-material-button-content-wrapper">
                <div className="gsi-material-button-icon">
                  <svg
                    version="1.1"
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 48 48"
                    style={{ display: 'block' }}
                  >
                    <path
                      fill="#EA4335"
                      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                    />
                    <path
                      fill="#4285F4"
                      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                    />
                    <path
                      fill="#34A853"
                      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                    />
                  </svg>
                </div>
                <span>{busy ? 'Tasdiqlanmoqda...' : 'Tasdiqlash va ulash'}</span>
              </div>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={onGoHome}
              className="w-full min-h-[40px] rounded-lg border border-slate-700 bg-transparent text-xs font-medium text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
            >
              Bekor qilish
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
};
