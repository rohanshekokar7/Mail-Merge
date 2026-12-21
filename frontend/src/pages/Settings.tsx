import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  getEmailStatus,
  getMyMaturity,
  getMyProfile,
  sendTestEmail,
  testEmailConnection,
  updateMyProfile,
} from '../api';
import { useAuth } from '../context/AuthContext';
import Spinner from '../components/Spinner';
import SignatureEditor from '../components/SignatureEditor';
import type {
  AccountMaturityStatus,
  EmailStatus,
} from '../types';

interface EmailSignature {
  id: string;
  name: string;
  content: string;
}

const DEFAULT_SIGNATURES: EmailSignature[] = [
  {
    id: 'ecell-default',
    name: 'E-Cell IIT Kharagpur',
    content: `<p style="margin:0;font-weight:600;color:#0f172a;">Entrepreneurship Cell, IIT Kharagpur</p><p style="margin:2px 0 0;font-size:12px;color:#475569;">Indian Institute of Technology Kharagpur</p>`,
  },
];

function StatusPill({ ok, labelOk = 'Connected', labelFail = 'Not connected' }: { ok: boolean; labelOk?: string; labelFail?: string }) {
  const cls = ok
    ? 'bg-emerald-100 text-emerald-700'
    : 'bg-amber-100 text-amber-800';
  return (
    <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-semibold ${cls}`}>
      {ok ? labelOk : labelFail}
    </span>
  );
}

export default function Settings() {
  const { user, login } = useAuth();
  const queryClient = useQueryClient();

  const { data: emailStatus, isLoading: statusLoading } = useQuery<EmailStatus>({
    queryKey: ['email-status'],
    queryFn: getEmailStatus,
    refetchInterval: 30000,
  });

  const { data: maturity } = useQuery<AccountMaturityStatus>({
    queryKey: ['account-maturity'],
    queryFn: getMyMaturity,
    refetchInterval: 30000,
  });

  const [senderName, setSenderName] = useState<string>('');
  const [appPassword, setAppPassword] = useState<string>('');
  const [credSavedMsg, setCredSavedMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [oauthBanner, setOauthBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [testResult, setTestResult] = useState<EmailStatus | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [sendTestTo, setSendTestTo] = useState<string>('');
  const [sendTestMsg, setSendTestMsg] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);

  // Gmail-Style Signatures State (shared with MailMerge composer via localStorage)
  const [signatures, setSignatures] = useState<EmailSignature[]>(() => {
    try {
      const saved = localStorage.getItem('mailmerge_signatures');
      return saved ? JSON.parse(saved) : DEFAULT_SIGNATURES;
    } catch {
      return DEFAULT_SIGNATURES;
    }
  });
  const [defaultSigId, setDefaultSigId] = useState<string>(() => {
    try {
      return localStorage.getItem('mailmerge_default_signature_id') || '';
    } catch {
      return '';
    }
  });
  const [replySigId, setReplySigId] = useState<string>(() => {
    try {
      return localStorage.getItem('mailmerge_reply_signature_id') || '';
    } catch {
      return '';
    }
  });
  const [sigBeforeQuoted, setSigBeforeQuoted] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mailmerge_sig_before_quoted') === 'true';
    } catch {
      return false;
    }
  });
  const [selectedSigId, setSelectedSigId] = useState<string | null>(() => signatures[0]?.id ?? null);
  const [sigName, setSigName] = useState<string>(() => signatures[0]?.name ?? '');
  const [sigHtml, setSigHtml] = useState<string>(() => signatures[0]?.content ?? '');
  const [sigSavedNotice, setSigSavedNotice] = useState<string | null>(null);

  // Sync user display sender name on load
  useEffect(() => {
    if (user) {
      setSenderName((prev) => prev || user.sender_name || user.name || '');
    }
  }, [user]);

  // Handle Google OAuth return directly on /settings
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const googleConnected = params.get('google_connected');
    const googleToken = params.get('google_token');
    const googleError = params.get('google_error');

    if (googleError) {
      setOauthBanner({ kind: 'err', text: googleError });
      window.history.replaceState({}, document.title, window.location.pathname);
      return;
    }

    if (googleConnected || googleToken) {
      if (googleToken) {
        localStorage.setItem('auth_token', googleToken);
        getMyProfile()
          .then((profile) => {
            login(googleToken, profile);
            queryClient.invalidateQueries({ queryKey: ['email-status'] });
            queryClient.invalidateQueries({ queryKey: ['account-maturity'] });
          })
          .catch(() => {
            // ignore profile refresh failure
          });
      } else {
        queryClient.invalidateQueries({ queryKey: ['email-status'] });
      }
      setOauthBanner({
        kind: 'ok',
        text: 'Google account connected! Gmail API sending, inbox reply detection, and Live 2-Way Google Sheets Sync are now active.',
      });
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, [login, queryClient]);

  const persistSignatures = (next: EmailSignature[]) => {
    setSignatures(next);
    try {
      localStorage.setItem('mailmerge_signatures', JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  };

  const handleSelectSig = (sig: EmailSignature) => {
    setSelectedSigId(sig.id);
    setSigName(sig.name);
    setSigHtml(sig.content);
    setSigSavedNotice(null);
  };

  const handleCreateNewSig = () => {
    const newSig: EmailSignature = {
      id: `sig-${Date.now()}`,
      name: `Signature ${signatures.length + 1}`,
      content: `<p style="margin:2px 0;color:#334155;">Regards,</p>`,
    };
    const next = [...signatures, newSig];
    persistSignatures(next);
    handleSelectSig(newSig);
  };

  const handleSaveSig = () => {
    if (!sigHtml.trim()) {
      setSigSavedNotice('Please add signature content before saving.');
      return;
    }
    const name = sigName.trim() || 'My Signature';
    if (selectedSigId) {
      const next = signatures.map((s) =>
        s.id === selectedSigId ? { ...s, name, content: sigHtml } : s,
      );
      persistSignatures(next);
      if (localStorage.getItem('mailmerge_default_signature_id') === null) {
        handleDefaultSigChange(selectedSigId);
      }
    } else {
      const newSig: EmailSignature = { id: `sig-${Date.now()}`, name, content: sigHtml };
      persistSignatures([...signatures, newSig]);
      setSelectedSigId(newSig.id);
      if (!defaultSigId) {
        handleDefaultSigChange(newSig.id);
      }
    }
    setSigSavedNotice('Signature saved.');
    setTimeout(() => setSigSavedNotice(null), 3000);
  };

  const handleDeleteSig = (id: string) => {
    const next = signatures.filter((s) => s.id !== id);
    persistSignatures(next);
    if (defaultSigId === id) {
      setDefaultSigId('');
      localStorage.removeItem('mailmerge_default_signature_id');
    }
    if (selectedSigId === id) {
      if (next[0]) {
        handleSelectSig(next[0]);
      } else {
        setSelectedSigId(null);
        setSigName('');
        setSigHtml('');
      }
    }
  };

  const handleDefaultSigChange = (id: string) => {
    setDefaultSigId(id);
    try {
      if (id) {
        localStorage.setItem('mailmerge_default_signature_id', id);
      } else {
        localStorage.removeItem('mailmerge_default_signature_id');
      }
    } catch {
      // ignore storage errors
    }
  };

  const handleReplySigChange = (id: string) => {
    setReplySigId(id);
    try {
      if (id) {
        localStorage.setItem('mailmerge_reply_signature_id', id);
      } else {
        localStorage.removeItem('mailmerge_reply_signature_id');
      }
    } catch {
      // ignore storage errors
    }
  };

  const handleSigBeforeQuotedChange = (checked: boolean) => {
    setSigBeforeQuoted(checked);
    try {
      localStorage.setItem('mailmerge_sig_before_quoted', String(checked));
    } catch {
      // ignore storage errors
    }
  };

  // Save strictly to the logged-in user's profile (never overwriting global system settings for other users)
  const saveCreds = useMutation({
    mutationFn: async () => {
      const cleanedAppPw = appPassword.replace(/\s+/g, '').trim();
      const profilePayload: Parameters<typeof updateMyProfile>[0] = {
        smtp_host: 'smtp.gmail.com',
        smtp_port: 587,
        smtp_username: user?.email,
        smtp_use_tls: true,
      };
      if (senderName.trim()) {
        profilePayload.sender_name = senderName.trim();
      }
      if (cleanedAppPw && cleanedAppPw !== '********') {
        profilePayload.smtp_password = cleanedAppPw;
      }
      return updateMyProfile(profilePayload);
    },
    onSuccess: (updatedProfile) => {
      const tok = localStorage.getItem('auth_token');
      if (tok && updatedProfile) {
        login(tok, updatedProfile);
      }
      setAppPassword('');
      setTestResult(null);
      setTestError(null);
      setCredSavedMsg({ kind: 'ok', text: 'Saved to your account.' });
      queryClient.invalidateQueries({ queryKey: ['email-status'] });
      setTimeout(() => setCredSavedMsg(null), 3000);
    },
    onError: (err: any) => {
      const detail = err?.response?.data?.detail;
      setCredSavedMsg({
        kind: 'err',
        text: typeof detail === 'string' ? detail : 'Save failed.',
      });
    },
  });

  const testConn = useMutation({
    mutationFn: testEmailConnection,
    onMutate: () => {
      setTestResult(null);
      setTestError(null);
    },
    onSuccess: (res) => {
      setTestResult(res);
      queryClient.invalidateQueries({ queryKey: ['email-status'] });
    },
    onError: (err: unknown) => {
      const message =
        err instanceof Error ? err.message : 'Connection test failed';
      setTestError(message);
    },
  });

  const sendTest = useMutation({
    mutationFn: (to: string) => {
      const activeSig = defaultSigId
        ? signatures.find((s) => s.id === defaultSigId)
        : null;
      return sendTestEmail(to, activeSig?.content || null);
    },
    onMutate: () => setSendTestMsg(null),
    onSuccess: (res) => {
      setSendTestMsg({ kind: 'ok', text: `Test email sent to ${res.to}. Check the inbox.` });
    },
    onError: (err: unknown) => {
      let text = 'Send failed';
      if (err && typeof err === 'object' && 'response' in err) {
        const r = (err as { response?: { data?: { detail?: string } } }).response;
        if (r?.data?.detail) text = r.data.detail;
      } else if (err instanceof Error) {
        text = err.message;
      }
      setSendTestMsg({ kind: 'err', text });
    },
  });

  const handleConnectGoogle = () => {
    const apiBase = import.meta.env.VITE_API_BASE || '';
    const oauthBase = window.location.hostname === 'localhost' ? apiBase : '';
    const origin = encodeURIComponent(window.location.origin);
    const tok = encodeURIComponent(localStorage.getItem('auth_token') || '');
    window.location.href = `${oauthBase}/api/auth/google/login?frontend_origin=${origin}&return_path=%2Fsettings&auth_token=${tok}`;
  };

  const credBusy = saveCreds.isPending || testConn.isPending || sendTest.isPending;
  const isGoogleConnected = Boolean(user?.google_connected || emailStatus?.google_connected);
  const hasAppPasswordSaved = Boolean(user?.smtp_password_set || emailStatus?.smtp_password_set);

  return (
    <div className="w-full flex-1 min-h-full flex flex-col gap-3 pb-0 animate-enter">
      <div className="bg-white border border-slate-200/90 rounded-xl px-4 py-2.5 shadow-sm shrink-0">
        <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">Settings</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Manage your connected Google account, sender display identity, account maturing warmup quota, and email signatures
        </p>
      </div>

      {oauthBanner && (
        <div
          className={`rounded-xl px-4 py-3 text-xs font-medium border flex items-center justify-between gap-3 shrink-0 ${
            oauthBanner.kind === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-700'
          }`}
        >
          <span>{oauthBanner.text}</span>
          <button
            type="button"
            onClick={() => setOauthBanner(null)}
            className="text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Account Maturing & Corporate Working-Hours Safe Sending Card */}
      {maturity && (
        <div className="surface-card bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5 space-y-3.5 shrink-0">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-semibold text-slate-900">
                  Account Maturing &amp; Corporate Safe-Sending Schedule
                </h2>
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                    maturity.is_custom_limit
                      ? 'bg-amber-50 text-amber-800 border border-amber-200'
                      : maturity.is_fully_matured
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-blue-50 text-[#0b57d0] border border-blue-200'
                  }`}
                >
                  {maturity.is_custom_limit
                    ? `Admin Assigned Limit (${maturity.daily_limit}/day)`
                    : maturity.is_fully_matured
                      ? 'Fully Matured (300/day)'
                      : `Day ${maturity.account_age_days} Warmup (${maturity.daily_limit}/${maturity.max_daily_limit})`}
                </span>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                  09:00–18:00 IST (Mon–Fri) • Max {maturity.hourly_limit}/hr
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                New accounts start at {maturity.initial_limit} mails/day and mature automatically (+
                {maturity.passive_daily_increment}/day passive, +{maturity.active_daily_increment}/day when hitting your daily cap) up to{' '}
                {maturity.max_daily_limit}/day. Outbound batches are strictly paced across corporate working hours (max {maturity.hourly_limit} mails/hour, 5–12s human-like spacing).
              </p>
            </div>
            <div className="text-left sm:text-right shrink-0">
              <div className="text-lg font-bold text-slate-900 tabular-nums">
                {maturity.sent_today} / {maturity.daily_limit}{' '}
                <span className="text-xs font-medium text-slate-500">sent today</span>
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums">
                {maturity.sent_last_hour} / {maturity.hourly_limit} sent in last 60 min
              </div>
            </div>
          </div>

          <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-[#0b57d0] rounded-full transition-all duration-500"
              style={{ width: `${Math.min(100, Math.max(4, maturity.maturity_pct))}%` }}
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/70">
              <div className="text-[11px] text-slate-500">Today&apos;s Max Limit</div>
              <div className="font-bold text-slate-900 mt-0.5 tabular-nums">
                {maturity.daily_limit} mails/day
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/70">
              <div className="text-[11px] text-slate-500">Remaining Today</div>
              <div className="font-bold text-emerald-700 mt-0.5 tabular-nums">
                {maturity.remaining_today} mails
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/70">
              <div className="text-[11px] text-slate-500">Hourly Batch Cap</div>
              <div className="font-bold text-slate-900 mt-0.5 tabular-nums">
                {maturity.remaining_this_hour} / {maturity.hourly_limit} this hr
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/70">
              <div className="text-[11px] text-slate-500">
                {maturity.is_custom_limit ? 'Normal Matured Baseline' : "Tomorrow's Limit"}
              </div>
              <div className="font-bold text-[#0b57d0] mt-0.5 tabular-nums">
                {maturity.is_custom_limit
                  ? `${maturity.normal_daily_limit ?? maturity.daily_limit} mails/day`
                  : `${maturity.projected_tomorrow_limit} mails/day`}
                {!maturity.is_custom_limit && !maturity.is_fully_matured && (
                  <span className="text-[10px] font-normal text-slate-500 ml-1">
                    (+{maturity.next_increment})
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 items-stretch flex-1">
        {/* Email Account & Connection */}
        <div className="surface-card bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5 space-y-4 flex flex-col justify-between">
          <div className="space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Gmail &amp; Google Sheets Connection</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Your registered email (<span className="font-semibold text-slate-800">{user?.email || emailStatus?.sender_email}</span>) is locked as your sender identity.
              </p>
            </div>

            {/* Option 1: Recommended Google OAuth */}
            <div
              className={`p-3.5 rounded-xl border space-y-2.5 ${
                isGoogleConnected
                  ? 'bg-emerald-50/70 border-emerald-200'
                  : 'bg-blue-50/60 border-blue-200'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold text-slate-900">
                      Method 1: Google OAuth (Recommended)
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        isGoogleConnected
                          ? 'bg-emerald-200/80 text-emerald-900'
                          : 'bg-blue-100 text-[#0b57d0]'
                      }`}
                    >
                      {isGoogleConnected ? 'Active' : '1-Click Setup'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Sends and receives over HTTPS (Gmail API) with <strong>no App Password needed</strong>, works on all cloud servers even when SMTP ports are blocked, and enables <strong>Live 2-Way Google Sheets Sync</strong>.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleConnectGoogle}
                  className={`shrink-0 px-3.5 py-2 text-xs font-semibold rounded-lg shadow-2xs cursor-pointer transition-colors ${
                    isGoogleConnected
                      ? 'bg-white border border-emerald-300 text-emerald-900 hover:bg-emerald-100/60'
                      : 'bg-[#0b57d0] hover:bg-[#0842a0] text-white'
                  }`}
                >
                  {isGoogleConnected ? 'Reconnect Google' : 'Connect Google'}
                </button>
              </div>
            </div>

            {/* Live Connection Status Table */}
            {emailStatus ? (
              <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 text-xs">
                <div className="flex items-center justify-between px-3.5 py-2.5">
                  <span className="text-slate-600">Active transport</span>
                  <span className="font-semibold text-slate-900">
                    {isGoogleConnected
                      ? 'Google OAuth (HTTPS Gmail & Sheets API)'
                      : hasAppPasswordSaved
                        ? 'SMTP / IMAP (16-char Google App Password)'
                        : 'Not configured yet'}
                  </span>
                </div>
                <div className="flex items-center justify-between px-3.5 py-2.5">
                  <span className="text-slate-600">Outgoing Mail Delivery</span>
                  <StatusPill ok={emailStatus.smtp_ok} />
                </div>
                <div className="flex items-center justify-between px-3.5 py-2.5">
                  <span className="text-slate-600">Inbox Reply Detection</span>
                  <StatusPill ok={emailStatus.imap_ok} />
                </div>
              </div>
            ) : statusLoading ? (
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <Spinner /> Checking email connection...
              </div>
            ) : null}

            {/* Sender Name & Optional Method 2 (16-char App Password) */}
            <div className="space-y-3 pt-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Display sender name
                  </label>
                  <input
                    type="text"
                    value={senderName}
                    onChange={(e) => setSenderName(e.target.value)}
                    placeholder="e.g. Praneet | E-Cell IIT Kharagpur"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs sm:text-sm focus:outline-none focus:border-[#0b57d0]"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-semibold text-slate-700">
                      Method 2: Google App Password
                    </label>
                    <a
                      href="https://myaccount.google.com/apppasswords"
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] font-semibold text-[#0b57d0] hover:underline"
                    >
                      Generate 16-char key ↗
                    </a>
                  </div>
                  <input
                    type="password"
                    value={appPassword}
                    onChange={(e) => setAppPassword(e.target.value)}
                    placeholder={
                      isGoogleConnected
                        ? 'Not needed (Google OAuth active)'
                        : hasAppPasswordSaved
                          ? '(16-char App Password saved)'
                          : 'abcd efgh ijkl mnop'
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs sm:text-sm focus:outline-none focus:border-[#0b57d0]"
                  />
                </div>
              </div>

              <p className="text-[11px] text-slate-500 leading-relaxed">
                <strong>Note on App Passwords:</strong> Only needed if you do not use <strong>Connect Google</strong> above. Google blocks regular Gmail login passwords for SMTP/IMAP — you must enable 2-Step Verification and paste a 16-character App Password (spaces are stripped automatically).
              </p>

              <div className="flex items-center gap-2.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => saveCreds.mutate()}
                  disabled={credBusy}
                  className="px-4 py-2 bg-slate-900 text-white text-xs font-semibold rounded-lg hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
                >
                  {saveCreds.isPending ? 'Saving...' : 'Save Sender Profile'}
                </button>
                <button
                  type="button"
                  onClick={() => testConn.mutate()}
                  disabled={credBusy}
                  className="px-3.5 py-2 border border-slate-300 text-slate-700 text-xs font-semibold rounded-lg hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                >
                  {testConn.isPending ? 'Verifying...' : 'Verify Connection'}
                </button>
                {credSavedMsg && (
                  <span
                    className={`text-xs font-medium ${
                      credSavedMsg.kind === 'ok' ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {credSavedMsg.text}
                  </span>
                )}
              </div>

              {testResult && (
                <div
                  className={`p-3 rounded-xl text-xs border leading-relaxed ${
                    testResult.smtp_ok && testResult.imap_ok
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-rose-50 border-rose-200 text-rose-700'
                  }`}
                >
                  {testResult.smtp_ok && testResult.imap_ok ? (
                    <span>
                      Connection verified for <strong>{testResult.sender_email}</strong> — ready to send and detect replies.
                    </span>
                  ) : (
                    testResult.error ||
                    `Outgoing ${testResult.smtp_ok ? 'OK' : 'failed'}, Inbox ${
                      testResult.imap_ok ? 'OK' : 'failed'
                    }`
                  )}
                </div>
              )}

              {testError && (
                <div className="p-3 rounded-xl text-xs border bg-rose-50 border-rose-200 text-rose-700">
                  {testError}
                </div>
              )}
            </div>
          </div>

          <div className="border-t border-slate-200 pt-3.5 mt-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
              Send a Smoke-Test Email
            </h3>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <input
                type="email"
                value={sendTestTo}
                onChange={(e) => setSendTestTo(e.target.value)}
                placeholder={user?.email || 'recipient@example.com'}
                className="flex-1 px-3 py-2 border border-slate-300 rounded-lg text-xs sm:text-sm focus:outline-none focus:border-[#0b57d0]"
              />
              <button
                type="button"
                onClick={() => sendTest.mutate(sendTestTo)}
                disabled={credBusy || !sendTestTo}
                className="px-4 py-2 bg-[#0b57d0] text-white text-xs font-semibold rounded-lg hover:bg-[#0842a0] disabled:opacity-60 cursor-pointer shrink-0"
              >
                {sendTest.isPending ? 'Sending...' : 'Send Test Email'}
              </button>
            </div>
            {sendTestMsg && (
              <div
                className={`p-2.5 rounded-lg text-xs border mt-2.5 ${
                  sendTestMsg.kind === 'ok'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                    : 'bg-rose-50 border-rose-200 text-rose-700'
                }`}
              >
                {sendTestMsg.text}
              </div>
            )}
          </div>
        </div>

        {/* Gmail-Style Signature Settings */}
        <div className="surface-card bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5 space-y-4 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Signatures</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Appended automatically at the end of outgoing mail merges.
                </p>
              </div>
              <button
                type="button"
                onClick={handleCreateNewSig}
                className="px-3 py-1.5 text-xs font-semibold text-[#0b57d0] bg-blue-50 hover:bg-blue-100 rounded-lg border border-blue-200 transition-colors cursor-pointer"
              >
                New Signature
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 pt-1">
              {/* Left: Signature List */}
              <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 bg-slate-50/50 self-start max-h-60 overflow-y-auto">
                {signatures.length === 0 ? (
                  <div className="p-4 text-xs text-slate-500 text-center">No signatures yet</div>
                ) : (
                  signatures.map((sig) => (
                    <div
                      key={sig.id}
                      onClick={() => handleSelectSig(sig)}
                      className={`flex items-center justify-between px-3 py-2.5 text-xs cursor-pointer transition-colors ${
                        selectedSigId === sig.id
                          ? 'bg-blue-50/80 text-[#0b57d0] font-semibold'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="truncate">{sig.name}</span>
                        {defaultSigId === sig.id && (
                          <span className="px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 text-[10px] font-semibold shrink-0">
                            Active
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteSig(sig.id);
                        }}
                        className="text-slate-400 hover:text-rose-600 p-0.5 rounded cursor-pointer"
                        title="Delete signature"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                      </button>
                    </div>
                  ))
                )}
              </div>

              {/* Right: Signature Editor */}
              <div className="md:col-span-2 space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Signature name
                  </label>
                  <input
                    type="text"
                    value={sigName}
                    onChange={(e) => setSigName(e.target.value)}
                    placeholder="e.g. E-Cell Official"
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs sm:text-sm focus:outline-none focus:border-[#0b57d0]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Signature content (supports text, links &amp; images)
                  </label>
                  <SignatureEditor value={sigHtml} onChange={setSigHtml} />
                </div>

                <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
                  {selectedSigId && defaultSigId !== selectedSigId ? (
                    <button
                      type="button"
                      onClick={() => {
                        handleDefaultSigChange(selectedSigId);
                        setSigSavedNotice('Activated as default signature for new emails.');
                        setTimeout(() => setSigSavedNotice(null), 3000);
                      }}
                      className="px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-xs font-semibold rounded-lg cursor-pointer"
                    >
                      Activate for New Emails
                    </button>
                  ) : selectedSigId && defaultSigId === selectedSigId ? (
                    <span className="text-xs text-emerald-700 font-semibold">
                      Active for outgoing emails
                    </span>
                  ) : (
                    <span />
                  )}
                  <div className="flex items-center gap-2 ml-auto">
                    {sigSavedNotice && (
                      <span className="text-xs text-emerald-600 font-medium">{sigSavedNotice}</span>
                    )}
                    <button
                      type="button"
                      onClick={handleSaveSig}
                      className="px-4 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
                    >
                      Save Signature
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Signature Defaults (Gmail Style) */}
          <div className="border-t border-slate-200 pt-3.5 space-y-3">
            <h3 className="text-xs font-semibold text-slate-900">Signature defaults</h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                  For new emails use
                </label>
                <select
                  value={defaultSigId}
                  onChange={(e) => handleDefaultSigChange(e.target.value)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white focus:outline-none focus:border-[#0b57d0]"
                >
                  <option value="">No signature</option>
                  {signatures.map((sig) => (
                    <option key={sig.id} value={sig.id}>
                      {sig.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                  On reply/forward use
                </label>
                <select
                  value={replySigId}
                  onChange={(e) => handleReplySigChange(e.target.value)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white focus:outline-none focus:border-[#0b57d0]"
                >
                  <option value="">No signature</option>
                  {signatures.map((sig) => (
                    <option key={sig.id} value={sig.id}>
                      {sig.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer pt-0.5">
              <input
                type="checkbox"
                checked={sigBeforeQuoted}
                onChange={(e) => handleSigBeforeQuotedChange(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300"
              />
              <span>
                Insert signature before quoted text in replies and remove the &quot;--&quot; line that precedes it.
              </span>
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}
