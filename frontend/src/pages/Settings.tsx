import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  getDomainHealth,
  getEmailStatus,
  getMyMaturity,
  getSettings,
  putSettings,
  sendTestEmail,
  testEmailConnection,
  updateMyProfile,
} from '../api';
import { useAuth } from '../context/AuthContext';
import Spinner from '../components/Spinner';
import SignatureEditor from '../components/SignatureEditor';
import type {
  AccountMaturityStatus,
  DomainDeliverabilityHealth,
  EmailStatus,
  Settings as SettingsType,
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

function StatusPill({ ok }: { ok: boolean }) {
  const cls = ok
    ? 'bg-emerald-100 text-emerald-700'
    : 'bg-rose-100 text-rose-700';
  return (
    <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium ${cls}`}>
      {ok ? 'Connected' : 'Not connected'}
    </span>
  );
}

export default function Settings() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const { data: settings, isLoading } = useQuery<SettingsType>({
    queryKey: ['settings'],
    queryFn: getSettings,
  });

  const { data: emailStatus } = useQuery<EmailStatus>({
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
  const [baseUrlInput, setBaseUrlInput] = useState<string>('');
  const [dkimSelectorInput, setDkimSelectorInput] = useState<string>('google');
  const [probeDomainInput, setProbeDomainInput] = useState<string>('');
  const [dnsSavedMsg, setDnsSavedMsg] = useState<string | null>(null);
  const [credSavedMsg, setCredSavedMsg] = useState<string | null>(null);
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

  useEffect(() => {
    if (settings) {
      setSenderName(settings.sender_name ? String(settings.sender_name) : user?.sender_name || user?.name || '');
      setAppPassword(settings.smtp_password ? String(settings.smtp_password) : '');
      setBaseUrlInput(
        String(settings.base_url || settings.effective_base_url || ''),
      );
      setDkimSelectorInput(
        String(settings.dkim_selector || settings.effective_dkim_selector || 'google'),
      );
    }
    if (user?.email && !probeDomainInput) {
      const dom = user.email.includes('@') ? user.email.split('@')[1] : user.email;
      setProbeDomainInput(dom);
    }
  }, [settings, user]);

  const {
    data: domainHealth,
    isFetching: isCheckingDns,
    refetch: refetchDomainHealth,
  } = useQuery<DomainDeliverabilityHealth>({
    queryKey: ['domain-health', probeDomainInput, baseUrlInput, dkimSelectorInput],
    queryFn: () =>
      getDomainHealth({
        domain: probeDomainInput.trim() || undefined,
        base_url: baseUrlInput.trim() || undefined,
        dkim_selector: dkimSelectorInput.trim() || undefined,
      }),
    enabled: Boolean(settings),
  });

  const saveDomainSettings = useMutation({
    mutationFn: async () => {
      await putSettings({
        base_url: baseUrlInput.trim(),
        dkim_selector: dkimSelectorInput.trim() || 'google',
      });
    },
    onSuccess: () => {
      setDnsSavedMsg('Saved');
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      refetchDomainHealth();
      setTimeout(() => setDnsSavedMsg(null), 2500);
    },
    onError: () => setDnsSavedMsg('Failed to save'),
  });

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
        s.id === selectedSigId ? { ...s, name, content: sigHtml } : s
      );
      persistSignatures(next);
    } else {
      const newSig: EmailSignature = { id: `sig-${Date.now()}`, name, content: sigHtml };
      persistSignatures([...signatures, newSig]);
      setSelectedSigId(newSig.id);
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

  const saveCreds = useMutation({
    mutationFn: async () => {
      const payload: Record<string, unknown> = {
        smtp_host: 'smtp.gmail.com',
        smtp_port: 587,
        smtp_use_tls: true,
        imap_host: 'imap.gmail.com',
        imap_port: 993,
      };
      if (user?.email) {
        payload.smtp_username = user.email;
        payload.imap_username = user.email;
        payload.sender_email = user.email;
      }
      if (senderName.trim()) {
        payload.sender_name = senderName.trim();
      }
      if (appPassword && appPassword !== '********') {
        payload.smtp_password = appPassword;
        payload.imap_password = appPassword;
      }
      await putSettings(payload);

      if (user?.email) {
        const profilePayload: Parameters<typeof updateMyProfile>[0] = {
          smtp_host: 'smtp.gmail.com',
          smtp_port: 587,
          smtp_username: user.email,
          smtp_use_tls: true,
        };
        if (senderName.trim()) profilePayload.sender_name = senderName.trim();
        if (appPassword && appPassword !== '********') {
          profilePayload.smtp_password = appPassword;
        }
        await updateMyProfile(profilePayload);
      }
    },
    onSuccess: () => {
      setCredSavedMsg('Saved');
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      queryClient.invalidateQueries({ queryKey: ['email-status'] });
      setTimeout(() => setCredSavedMsg(null), 2000);
    },
    onError: () => setCredSavedMsg('Save failed'),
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
    mutationFn: (to: string) => sendTestEmail(to),
    onMutate: () => setSendTestMsg(null),
    onSuccess: (res) => {
      setSendTestMsg({ kind: 'ok', text: `Sent to ${res.to}. Check the inbox.` });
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

  const credBusy = saveCreds.isPending || testConn.isPending || sendTest.isPending;

  return (
    <div className="w-full flex-1 min-h-full flex flex-col gap-3 pb-0 animate-enter">
      <div className="bg-white border border-slate-200/90 rounded-xl px-4 py-2.5 shadow-sm shrink-0">
        <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">Settings</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Manage your email signatures, sender display identity, account maturing warmup quota, and connected Gmail account
        </p>
      </div>

      {/* Account Maturing & Safe Sending Quota Card */}
      {maturity && (
        <div className="surface-card bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  Account Maturing &amp; Safe Sending Quota
                </h2>
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                    maturity.is_fully_matured
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-blue-50 text-[#0b57d0] border border-blue-200'
                  }`}
                >
                  {maturity.is_fully_matured
                    ? 'Fully Matured (300/day)'
                    : `Day ${maturity.account_age_days} Warmup (${maturity.daily_limit}/${maturity.max_daily_limit})`}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                New accounts start at {maturity.initial_limit} mails/day and mature automatically (+
                {maturity.passive_daily_increment}/day passive, +{maturity.active_daily_increment}/day when hitting your daily cap) up to{' '}
                {maturity.max_daily_limit}/day, capped at {maturity.hourly_limit} mails/hour for inbox safety.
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
              <div className="text-[11px] text-slate-500">Safe Hourly Budget</div>
              <div className="font-bold text-slate-900 mt-0.5 tabular-nums">
                {maturity.remaining_this_hour} / {maturity.hourly_limit} this hr
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/70">
              <div className="text-[11px] text-slate-500">Tomorrow&apos;s Limit</div>
              <div className="font-bold text-[#0b57d0] mt-0.5 tabular-nums">
                {maturity.projected_tomorrow_limit} mails/day
                {!maturity.is_fully_matured && (
                  <span className="text-[10px] font-normal text-slate-500 ml-1">
                    (+{maturity.next_increment})
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 items-stretch">
      {/* Gmail-Style Signature Settings */}
      <div className="surface-card bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5 space-y-4">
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

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1">
          {/* Left: Signature List */}
          <div className="border border-gray-200 rounded-md divide-y divide-gray-100 bg-gray-50/50 self-start max-h-60 overflow-y-auto">
            {signatures.length === 0 ? (
              <div className="p-4 text-xs text-gray-500 text-center">No signatures yet</div>
            ) : (
              signatures.map((sig) => (
                <div
                  key={sig.id}
                  onClick={() => handleSelectSig(sig)}
                  className={`flex items-center justify-between px-3 py-2.5 text-xs cursor-pointer transition-colors ${
                    selectedSigId === sig.id
                      ? 'bg-blue-50/80 text-[#0b57d0] font-semibold'
                      : 'text-gray-700 hover:bg-gray-100'
                  }`}
                >
                  <span className="truncate">{sig.name}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteSig(sig.id);
                    }}
                    className="text-gray-400 hover:text-rose-600 p-0.5 rounded cursor-pointer"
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
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Signature name
              </label>
              <input
                type="text"
                value={sigName}
                onChange={(e) => setSigName(e.target.value)}
                placeholder="e.g. E-Cell Official"
                className="w-full px-3 py-1.5 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-1 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Signature content (supports text, links &amp; images)
              </label>
              <SignatureEditor value={sigHtml} onChange={setSigHtml} />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              {sigSavedNotice && (
                <span className="text-xs text-emerald-600 font-medium">{sigSavedNotice}</span>
              )}
              <button
                type="button"
                onClick={handleSaveSig}
                className="px-4 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-md cursor-pointer"
              >
                Save Signature
              </button>
            </div>
          </div>
        </div>

        {/* Signature Defaults (Gmail Style) */}
        <div className="border-t border-gray-200 pt-4 space-y-3">
          <h3 className="text-xs font-semibold text-gray-900">Signature defaults</h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-500 mb-1">
                For new emails use
              </label>
              <select
                value={defaultSigId}
                onChange={(e) => handleDefaultSigChange(e.target.value)}
                className="w-full px-3 py-1.5 border border-gray-300 rounded-md text-xs bg-white focus:outline-none focus:ring-1 focus:ring-slate-900"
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
              <label className="block text-[11px] font-semibold uppercase tracking-wide text-gray-500 mb-1">
                On reply/forward use
              </label>
              <select
                value={replySigId}
                onChange={(e) => handleReplySigChange(e.target.value)}
                className="w-full px-3 py-1.5 border border-gray-300 rounded-md text-xs bg-white focus:outline-none focus:ring-1 focus:ring-slate-900"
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

          <label className="flex items-start gap-2 text-xs text-gray-700 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={sigBeforeQuoted}
              onChange={(e) => handleSigBeforeQuotedChange(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 rounded border-gray-300"
            />
            <span>
              Insert signature before quoted text in replies and remove the &quot;--&quot; line that precedes it.
            </span>
          </label>
        </div>
      </div>

      {/* Email Account & Connection */}
      <div className="surface-card bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5 space-y-5">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">Email account</h2>
          <p className="text-xs text-gray-500 mt-0.5">
            Your logged-in email (<span className="font-medium text-gray-700">{user?.email || emailStatus?.sender_email}</span>) is used by default to send and receive all mails.
          </p>
        </div>

        {emailStatus ? (
          <div className="border border-gray-200 rounded-md divide-y divide-gray-200">
            <div className="flex items-center justify-between px-4 py-2 text-sm">
              <span className="text-gray-700">Sending &amp; receiving as</span>
              <span className="text-gray-900 font-medium">
                {user?.email || emailStatus.sender_email}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-2 text-sm">
              <span className="text-gray-700">Connection method</span>
              <span className="text-xs font-medium text-gray-700">
                {user?.google_connected || emailStatus.google_connected
                  ? 'Google OAuth (Gmail API)'
                  : 'SMTP / IMAP (App Password)'}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-2 text-sm">
              <span className="text-gray-700">SMTP / Sending</span>
              <StatusPill ok={emailStatus.smtp_ok} />
            </div>
            <div className="flex items-center justify-between px-4 py-2 text-sm">
              <span className="text-gray-700">IMAP / Receiving</span>
              <StatusPill ok={emailStatus.imap_ok} />
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-sm text-gray-500">
            <Spinner /> Checking connection...
          </div>
        )}

        <div className="flex items-center justify-between gap-3 p-3 bg-slate-50 border border-slate-200 rounded-md">
          <div className="text-xs text-slate-600">
            {user?.google_connected || emailStatus?.google_connected
              ? 'Your Gmail is connected via Google OAuth (HTTPS). No App Password needed.'
              : 'Connect with Google OAuth to send via Gmail API without an App Password.'}
          </div>
          <button
            type="button"
            onClick={() => {
              const apiBase = import.meta.env.VITE_API_BASE || '';
              const oauthBase = window.location.hostname === 'localhost' ? apiBase : '';
              const origin = encodeURIComponent(window.location.origin);
              window.location.href = `${oauthBase}/api/auth/google/login?frontend_origin=${origin}`;
            }}
            className="shrink-0 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 text-xs font-semibold rounded-md shadow-2xs cursor-pointer"
          >
            {user?.google_connected || emailStatus?.google_connected ? 'Reconnect Google' : 'Connect Google'}
          </button>
        </div>

        {isLoading ? (
          <div className="flex items-center gap-2 text-sm text-gray-500">
            <Spinner /> Loading...
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Display sender name
                </label>
                <input
                  type="text"
                  value={senderName}
                  onChange={(e) => setSenderName(e.target.value)}
                  placeholder="e.g. Entrepreneurship Cell, IIT Kharagpur"
                  className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Google App Password
                </label>
                <input
                  type="password"
                  value={appPassword}
                  onChange={(e) => setAppPassword(e.target.value)}
                  placeholder={settings?.smtp_password_set ? '(saved)' : '16-character App Password'}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm"
                />
              </div>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => saveCreds.mutate()}
                disabled={credBusy}
                className="px-4 py-2 bg-slate-900 text-white text-sm font-medium rounded-md hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
              >
                {saveCreds.isPending ? 'Saving...' : 'Save'}
              </button>
              <button
                type="button"
                onClick={() => testConn.mutate()}
                disabled={credBusy}
                className="px-4 py-2 border border-gray-300 text-gray-700 text-sm font-medium rounded-md hover:bg-gray-50 disabled:opacity-60 cursor-pointer"
              >
                {testConn.isPending ? 'Testing...' : 'Test connection'}
              </button>
              {credSavedMsg ? (
                <span className="text-sm text-emerald-600 font-medium">{credSavedMsg}</span>
              ) : null}
            </div>

            {testResult ? (
              <div
                className={`p-3 rounded text-sm border ${
                  testResult.smtp_ok && testResult.imap_ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                    : 'bg-rose-50 border-rose-200 text-rose-700'
                }`}
              >
                {testResult.smtp_ok && testResult.imap_ok ? (
                  <span>SMTP and IMAP connected ({testResult.sender_email})</span>
                ) : (
                  testResult.error ||
                  `SMTP ${testResult.smtp_ok ? 'OK' : 'failed'}, IMAP ${
                    testResult.imap_ok ? 'OK' : 'failed'
                  }`
                )}
              </div>
            ) : null}
            {testError ? (
              <div className="p-3 rounded text-sm border bg-rose-50 border-rose-200 text-rose-700">
                {testError}
              </div>
            ) : null}

            <div className="border-t border-gray-200 pt-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">
                Send a test email
              </h3>
              <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                <input
                  type="email"
                  value={sendTestTo}
                  onChange={(e) => setSendTestTo(e.target.value)}
                  placeholder="recipient@example.com"
                  className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:border-[#0b57d0]"
                />
                <button
                  type="button"
                  onClick={() => sendTest.mutate(sendTestTo)}
                  disabled={credBusy || !sendTestTo}
                  className="px-4 py-2 bg-[#0b57d0] text-white text-xs sm:text-sm font-semibold rounded-lg hover:bg-[#0842a0] disabled:opacity-60 cursor-pointer shrink-0"
                >
                  {sendTest.isPending ? 'Sending...' : 'Send test email'}
                </button>
              </div>
              {sendTestMsg ? (
                <div
                  className={`p-3 rounded-lg text-xs sm:text-sm border mt-3 ${
                    sendTestMsg.kind === 'ok'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      : 'bg-rose-50 border-rose-200 text-rose-700'
                  }`}
                >
                  {sendTestMsg.text}
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>
      </div>

      {/* Operational DNS (SPF, 2048-bit DKIM, DMARC) & HTTPS Tracking BASE_URL Alignment */}
      <div className="surface-card bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5 space-y-4 flex-1">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-semibold text-slate-900">
                Custom Domain DNS &amp; HTTPS Tracking Alignment
              </h2>
              {domainHealth && (
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-semibold uppercase ${
                    domainHealth.overall_status === 'pass'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : domainHealth.overall_status === 'warn'
                        ? 'bg-amber-50 text-amber-700 border border-amber-200'
                        : 'bg-rose-50 text-rose-700 border border-rose-200'
                  }`}
                >
                  {domainHealth.overall_status === 'pass'
                    ? 'All Checks Passed'
                    : domainHealth.overall_status === 'warn'
                      ? 'Action Recommended'
                      : 'Configuration Needed'}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              When sending from a custom domain (e.g. <code className="bg-slate-100 px-1 rounded">@ecell-iitkgp.org</code>), ensure SPF, 2048-bit DKIM, and DMARC (<code className="bg-slate-100 px-1 rounded">v=DMARC1; p=quarantine;</code> or <code className="bg-slate-100 px-1 rounded">reject</code>) TXT records are published, and set an HTTPS <code className="bg-slate-100 px-1 rounded">BASE_URL</code> matching your domain so open/click/unsubscribe URLs align.
            </p>
          </div>
          <button
            type="button"
            disabled={isCheckingDns}
            onClick={() => refetchDomainHealth()}
            className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg cursor-pointer self-start sm:self-auto shrink-0"
          >
            {isCheckingDns ? 'Checking DNS...' : 'Verify Live DNS'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Domain to Audit
            </label>
            <input
              type="text"
              value={probeDomainInput}
              onChange={(e) => setProbeDomainInput(e.target.value)}
              placeholder="ecell-iitkgp.org"
              className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs focus:outline-none focus:border-[#0b57d0]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Public HTTPS Tracking BASE_URL
            </label>
            <input
              type="url"
              value={baseUrlInput}
              onChange={(e) => setBaseUrlInput(e.target.value)}
              placeholder="https://mail.ecell-iitkgp.org"
              className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs focus:outline-none focus:border-[#0b57d0]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              DKIM Selector
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={dkimSelectorInput}
                onChange={(e) => setDkimSelectorInput(e.target.value)}
                placeholder="google"
                className="flex-1 px-3 py-1.5 border border-slate-300 rounded-lg text-xs focus:outline-none focus:border-[#0b57d0]"
              />
              <button
                type="button"
                disabled={saveDomainSettings.isPending}
                onClick={() => saveDomainSettings.mutate()}
                className="px-3 py-1.5 bg-[#0b57d0] hover:bg-[#0842a0] text-white text-xs font-semibold rounded-lg cursor-pointer shrink-0"
              >
                {saveDomainSettings.isPending ? 'Saving...' : 'Save URL'}
              </button>
              {dnsSavedMsg && (
                <span className="text-xs font-medium text-emerald-600">{dnsSavedMsg}</span>
              )}
            </div>
          </div>
        </div>

        {domainHealth && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs pt-1">
            {/* SPF */}
            <div className="p-3 rounded-xl border border-slate-200 bg-slate-50/60 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900">1. SPF TXT Record</span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    domainHealth.spf.status === 'pass'
                      ? 'bg-emerald-100 text-emerald-800'
                      : domainHealth.spf.status === 'warn'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-rose-100 text-rose-800'
                  }`}
                >
                  {domainHealth.spf.status}
                </span>
              </div>
              <p className="text-slate-600">{domainHealth.spf.detail}</p>
              {domainHealth.spf.record && (
                <code className="block p-2 rounded bg-white border border-slate-200 text-[11px] text-slate-800 break-all">
                  {domainHealth.spf.record}
                </code>
              )}
              {domainHealth.spf.recommended && (
                <div className="text-[11px] text-slate-600">
                  Recommended TXT on <code className="font-mono">@</code>:{' '}
                  <code className="bg-white px-1.5 py-0.5 border border-slate-200 rounded break-all">
                    {domainHealth.spf.recommended}
                  </code>
                </div>
              )}
            </div>

            {/* DKIM */}
            <div className="p-3 rounded-xl border border-slate-200 bg-slate-50/60 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900">
                  2. 2048-bit DKIM Public Key
                  {domainHealth.dkim.key_bits ? ` (${domainHealth.dkim.key_bits}-bit)` : ''}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    domainHealth.dkim.status === 'pass'
                      ? 'bg-emerald-100 text-emerald-800'
                      : domainHealth.dkim.status === 'warn'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-rose-100 text-rose-800'
                  }`}
                >
                  {domainHealth.dkim.status}
                </span>
              </div>
              <p className="text-slate-600">{domainHealth.dkim.detail}</p>
              {domainHealth.dkim.record && (
                <code className="block p-2 rounded bg-white border border-slate-200 text-[11px] text-slate-800 break-all">
                  {domainHealth.dkim.record}
                </code>
              )}
              {domainHealth.dkim.recommended_host && (
                <div className="text-[11px] text-slate-600">
                  Publish 2048-bit key at:{' '}
                  <code className="bg-white px-1.5 py-0.5 border border-slate-200 rounded break-all">
                    {domainHealth.dkim.recommended_host}
                  </code>
                </div>
              )}
            </div>

            {/* DMARC */}
            <div className="p-3 rounded-xl border border-slate-200 bg-slate-50/60 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900">
                  3. DMARC Policy (p=quarantine / reject)
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    domainHealth.dmarc.status === 'pass'
                      ? 'bg-emerald-100 text-emerald-800'
                      : domainHealth.dmarc.status === 'warn'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-rose-100 text-rose-800'
                  }`}
                >
                  {domainHealth.dmarc.status}
                </span>
              </div>
              <p className="text-slate-600">{domainHealth.dmarc.detail}</p>
              {domainHealth.dmarc.record && (
                <code className="block p-2 rounded bg-white border border-slate-200 text-[11px] text-slate-800 break-all">
                  {domainHealth.dmarc.record}
                </code>
              )}
              {domainHealth.dmarc.recommended && (
                <div className="text-[11px] text-slate-600">
                  Publish TXT at <code className="font-mono">{domainHealth.dmarc.recommended_host}</code>:{' '}
                  <code className="bg-white px-1.5 py-0.5 border border-slate-200 rounded break-all">
                    {domainHealth.dmarc.recommended}
                  </code>
                </div>
              )}
            </div>

            {/* HTTPS & Tracking Domain Alignment */}
            <div className="p-3 rounded-xl border border-slate-200 bg-slate-50/60 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900">
                  4. HTTPS &amp; Sender-Tracking Domain Alignment
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    domainHealth.tracking_alignment.status === 'pass'
                      ? 'bg-emerald-100 text-emerald-800'
                      : domainHealth.tracking_alignment.status === 'warn'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-rose-100 text-rose-800'
                  }`}
                >
                  {domainHealth.tracking_alignment.status}
                </span>
              </div>
              <p className="text-slate-600">{domainHealth.tracking_alignment.detail}</p>
              {!domainHealth.tracking_alignment.domain_aligned && (
                <div className="text-[11px] text-slate-600">
                  Recommended <code className="font-mono">BASE_URL</code>:{' '}
                  <code className="bg-white px-1.5 py-0.5 border border-slate-200 rounded">
                    {domainHealth.tracking_alignment.recommended_base_url}
                  </code>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
