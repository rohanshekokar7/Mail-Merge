import React, { useState, useRef, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  listTemplates,
  listContacts,
  previewMailMerge,
  sendTestMailMerge,
  executeMailMerge,
  getMailMergeStatus,
  verifyRecipients,
  analyzeSpamRisk,
} from '../api';
import type {
  MailMergeRecipient,
  MailMergePreviewResponse,
  MailMergeStatusResponse,
  VerifyRecipientsResponse,
  SpamAnalysisResponse,
} from '../types';
import Spinner from '../components/Spinner';
import { useAuth } from '../context/AuthContext';

type Step = 'recipients' | 'compose' | 'preview' | 'launch';

interface ParsedCSVRow {
  email: string;
  name: string;
  custom_fields: Record<string, string>;
  raw: Record<string, string>;
}

export default function MailMerge() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // Wizard Step
  const [currentStep, setCurrentStep] = useState<Step>('recipients');

  // Recipient Source ('csv' or 'crm')
  const [recipientSource, setRecipientSource] = useState<'csv' | 'crm'>('csv');
  const [csvFileName, setCsvFileName] = useState<string>('');
  const [parsedRows, setParsedRows] = useState<ParsedCSVRow[]>([]);
  const [csvHeaders, setCsvHeaders] = useState<string[]>([]);
  const [selectedContactIds, setSelectedContactIds] = useState<Set<number>>(new Set());
  const [crmSearch, setCrmSearch] = useState('');

  // Compose State
  const [campaignTitle, setCampaignTitle] = useState('Executive Outreach');
  const [subjectTemplate, setSubjectTemplate] = useState('Brief question regarding {{ company }}');
  const [bodyTemplate, setBodyTemplate] = useState(
    `<p>Hello {{ name }},</p>\n<p>I hope this message finds you well at {{ company }}.</p>\n<p>I am reaching out to discuss how our platform can support your team with streamlined outreach and communication workflows.</p>\n<p>Would you be open to a brief conversation later this week?</p>\n<p>Sincerely,<br/>Account Executive</p>\n<p style="font-size:12px;color:#94a3b8;margin-top:28px;">To opt out of future emails, reply with {{ unsubscribe_keyword }}.</p>`
  );
  const [format, setFormat] = useState<'html' | 'plaintext'>('html');
  const [selectedTemplateId, setSelectedTemplateId] = useState<number | ''>('');

  // Active input tracker for variable insertion ('subject' or 'body')
  const [lastFocusedField, setLastFocusedField] = useState<'subject' | 'body'>('body');
  const subjectInputRef = useRef<HTMLInputElement>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement>(null);

  // Preview State
  const [previewIndex, setPreviewIndex] = useState(0);
  const [previewData, setPreviewData] = useState<MailMergePreviewResponse | null>(null);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [testEmailAddress, setTestEmailAddress] = useState('');

  useEffect(() => {
    if (user?.email && !testEmailAddress) {
      setTestEmailAddress(user.email);
    }
  }, [user]);

  const [testSendStatus, setTestSendStatus] = useState<{ loading: boolean; success?: boolean; error?: string }>({
    loading: false,
  });

  const [sendMode, setSendMode] = useState<'immediate' | 'queue'>('immediate');
  const [saveToCrm, setSaveToCrm] = useState(true);
  const [activeCampaignId, setActiveCampaignId] = useState<number | null>(null);
  const [liveStatus, setLiveStatus] = useState<MailMergeStatusResponse | null>(null);
  const [isExecuting, setIsExecuting] = useState(false);
  const [executeError, setExecuteError] = useState<string | null>(null);

  // Deliverability Pre-Flight & Anti-Spam State
  const [deliverabilityReport, setDeliverabilityReport] = useState<VerifyRecipientsResponse | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [filterInvalidAtSend, setFilterInvalidAtSend] = useState(true);
  const [spamAnalysis, setSpamAnalysis] = useState<SpamAnalysisResponse | null>(null);
  const [isSpamAnalyzing, setIsSpamAnalyzing] = useState(false);
  const [showFlaggedDrawer, setShowFlaggedDrawer] = useState(false);

  // Fetch templates for quick load
  const { data: templates } = useQuery({
    queryKey: ['templates'],
    queryFn: listTemplates,
  });

  // Fetch CRM contacts for picker
  const { data: crmContactsData, isLoading: isCrmLoading } = useQuery({
    queryKey: ['contacts', { search: crmSearch, limit: 100 }],
    queryFn: () => listContacts({ search: crmSearch, limit: 100 }),
    enabled: recipientSource === 'crm',
  });

  // Helper to parse CSV string
  const parseCSVText = (text: string, filename: string = 'contacts.csv') => {
    const lines = text
      .split(/\r\n|\n|\r/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    if (lines.length < 2) {
      alert('CSV file must contain a header row and at least one recipient row.');
      return;
    }

    const splitCSVLine = (line: string): string[] => {
      const result: string[] = [];
      let cur = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (char === '"') {
          if (inQuotes && line[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (char === ',' && !inQuotes) {
          result.push(cur.trim());
          cur = '';
        } else {
          cur += char;
        }
      }
      result.push(cur.trim());
      return result;
    };

    const rawHeaders = splitCSVLine(lines[0]);
    const headers = rawHeaders.map((h) => h.replace(/^["']|["']$/g, '').trim());

    let emailIdx = headers.findIndex((h) =>
      /^(email|e-mail|mail|email_address|contact_email)$/i.test(h)
    );
    if (emailIdx === -1) {
      emailIdx = headers.findIndex((h) => /email/i.test(h));
    }
    if (emailIdx === -1) emailIdx = 0;

    let nameIdx = headers.findIndex((h) =>
      /^(name|full_name|fullname|first_name|firstname|contact_name)$/i.test(h)
    );
    if (nameIdx === -1) {
      nameIdx = headers.findIndex((h) => /name/i.test(h));
    }

    const rows: ParsedCSVRow[] = [];
    for (let i = 1; i < lines.length; i++) {
      const values = splitCSVLine(lines[i]);
      const email = values[emailIdx]?.replace(/^["']|["']$/g, '').trim() || '';
      if (!email || !email.includes('@')) continue;

      const name = nameIdx !== -1 && values[nameIdx] ? values[nameIdx].replace(/^["']|["']$/g, '').trim() : '';

      const customFields: Record<string, string> = {};
      const rawObj: Record<string, string> = {};

      headers.forEach((h, idx) => {
        const val = values[idx]?.replace(/^["']|["']$/g, '').trim() || '';
        const cleanHeader = h.toLowerCase().replace(/[^a-z0-9_]/g, '_');
        rawObj[h] = val;
        if (idx !== emailIdx && idx !== nameIdx && val) {
          customFields[cleanHeader] = val;
        }
      });

      rows.push({
        email,
        name,
        custom_fields: customFields,
        raw: rawObj,
      });
    }

    setCsvFileName(filename);
    setCsvHeaders(headers);
    setParsedRows(rows);
    setPreviewIndex(0);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      if (content) parseCSVText(content, file.name);
    };
    reader.readAsText(file);
  };

  const loadDemoCSV = () => {
    const demo = `Email,Name,Company,Role,Location
alex.taylor@enterprise.com,Alex Taylor,Apex Logistics,VP Engineering,San Francisco
sarah.chen@globaltech.com,Sarah Chen,GlobalTech,Head of Operations,New York
marcus.vance@capitalpartners.com,Marcus Vance,Vance Capital,Managing Director,Austin
elena.rostova@cloudscale.io,Elena Rostova,CloudScale,Product Lead,Seattle`;
    parseCSVText(demo, 'sample_recipients.csv');
  };

  const getRecipientsList = (): MailMergeRecipient[] => {
    if (recipientSource === 'csv') {
      return parsedRows.map((r) => ({
        email: r.email,
        name: r.name,
        custom_fields: r.custom_fields,
      }));
    } else {
      const items = crmContactsData?.items || [];
      return items
        .filter((c) => selectedContactIds.has(c.id))
        .map((c) => ({
          email: c.email,
          name: c.name || undefined,
          custom_fields: (c.custom_fields as Record<string, unknown>) || {},
        }));
    }
  };

  const totalRecipients = recipientSource === 'csv' ? parsedRows.length : selectedContactIds.size;

  const runDeliverabilityCheck = async (recs?: MailMergeRecipient[]) => {
    const listToCheck = recs || getRecipientsList();
    if (!listToCheck || listToCheck.length === 0) return;
    setIsVerifying(true);
    try {
      const res = await verifyRecipients(listToCheck);
      setDeliverabilityReport(res);
    } catch (err) {
      console.error('Deliverability verification failed', err);
    } finally {
      setIsVerifying(false);
    }
  };

  const applyAutoClean = () => {
    if (!deliverabilityReport) return;
    if (recipientSource === 'csv') {
      const typoMap = new Map<string, string>();
      for (const t of deliverabilityReport.typos) {
        if (t.suggestion) {
          typoMap.set(t.email.toLowerCase(), t.suggestion);
        }
      }
      const deadSet = new Set(deliverabilityReport.undeliverable.map((u) => u.email.toLowerCase()));

      const seen = new Set<string>();
      const cleanedRows: ParsedCSVRow[] = [];

      for (const row of parsedRows) {
        let email = row.email.trim();
        const lower = email.toLowerCase();
        if (deadSet.has(lower)) {
          continue;
        }
        if (typoMap.has(lower)) {
          email = typoMap.get(lower)!;
        }
        if (seen.has(email.toLowerCase())) {
          continue;
        }
        seen.add(email.toLowerCase());
        cleanedRows.push({
          ...row,
          email,
        });
      }

      setParsedRows(cleanedRows);
      runDeliverabilityCheck(
        cleanedRows.map((r) => ({
          email: r.email,
          name: r.name,
          custom_fields: r.custom_fields,
        }))
      );
    }
  };

  useEffect(() => {
    if (parsedRows.length > 0) {
      runDeliverabilityCheck(
        parsedRows.map((r) => ({
          email: r.email,
          name: r.name,
          custom_fields: r.custom_fields,
        }))
      );
      if (parsedRows.length > 15) {
        setSendMode('queue');
      }
    } else {
      setDeliverabilityReport(null);
    }
  }, [parsedRows.length]);

  useEffect(() => {
    if (!subjectTemplate && !bodyTemplate) return;
    const timer = setTimeout(async () => {
      setIsSpamAnalyzing(true);
      try {
        const res = await analyzeSpamRisk(subjectTemplate, bodyTemplate);
        setSpamAnalysis(res);
      } catch (err) {
        console.error('Spam analysis failed', err);
      } finally {
        setIsSpamAnalyzing(false);
      }
    }, 600);
    return () => clearTimeout(timer);
  }, [subjectTemplate, bodyTemplate]);

  const insertOptOutFooter = () => {
    const footer = '\n\n<p style="font-size:11px;color:#94a3b8;margin-top:24px;">To opt out of future emails, reply with {{ unsubscribe_keyword }}.</p>';
    setBodyTemplate((prev) => prev + footer);
  };

  const availableTags = React.useMemo(() => {
    const tags = new Set<string>(['name', 'email', 'unsubscribe_keyword']);
    if (recipientSource === 'csv') {
      csvHeaders.forEach((h) => {
        const clean = h.toLowerCase().replace(/[^a-z0-9_]/g, '_');
        tags.add(clean);
      });
      parsedRows.forEach((r) => {
        Object.keys(r.custom_fields).forEach((k) => tags.add(k));
      });
    } else {
      const items = crmContactsData?.items || [];
      items.forEach((c) => {
        if (c.custom_fields && typeof c.custom_fields === 'object') {
          Object.keys(c.custom_fields).forEach((k) => tags.add(k));
        }
      });
    }
    return Array.from(tags).sort();
  }, [recipientSource, csvHeaders, parsedRows, crmContactsData]);

  const insertVariableTag = (tag: string) => {
    const placeholder = `{{ ${tag} }}`;
    if (lastFocusedField === 'subject' && subjectInputRef.current) {
      const input = subjectInputRef.current;
      const start = input.selectionStart || 0;
      const end = input.selectionEnd || 0;
      const val = subjectTemplate;
      const updated = val.substring(0, start) + placeholder + val.substring(end);
      setSubjectTemplate(updated);
      setTimeout(() => {
        input.focus();
        input.setSelectionRange(start + placeholder.length, start + placeholder.length);
      }, 0);
    } else if (bodyTextareaRef.current) {
      const textarea = bodyTextareaRef.current;
      const start = textarea.selectionStart || 0;
      const end = textarea.selectionEnd || 0;
      const val = bodyTemplate;
      const updated = val.substring(0, start) + placeholder + val.substring(end);
      setBodyTemplate(updated);
      setTimeout(() => {
        textarea.focus();
        textarea.setSelectionRange(start + placeholder.length, start + placeholder.length);
      }, 0);
    }
  };

  const wrapSelectionWithTag = (openTag: string, closeTag: string) => {
    if (!bodyTextareaRef.current) return;
    const textarea = bodyTextareaRef.current;
    const start = textarea.selectionStart || 0;
    const end = textarea.selectionEnd || 0;
    const val = bodyTemplate;
    const selected = val.substring(start, end) || 'text';
    const updated = val.substring(0, start) + `${openTag}${selected}${closeTag}` + val.substring(end);
    setBodyTemplate(updated);
    setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(
        start + openTag.length,
        start + openTag.length + selected.length
      );
    }, 0);
  };

  const handleTemplateSelect = (idStr: string) => {
    if (!idStr) {
      setSelectedTemplateId('');
      return;
    }
    const id = Number(idStr);
    setSelectedTemplateId(id);
    const tpl = templates?.find((t) => t.id === id);
    if (tpl) {
      setSubjectTemplate(tpl.subject_template);
      setBodyTemplate(tpl.body || '');
      setFormat(tpl.format || 'html');
    }
  };

  const currentRecipient = React.useMemo(() => {
    const list = getRecipientsList();
    if (!list.length) return null;
    const safeIdx = Math.max(0, Math.min(previewIndex, list.length - 1));
    return list[safeIdx];
  }, [previewIndex, recipientSource, parsedRows, selectedContactIds, crmContactsData]);

  const loadPreview = async () => {
    if (!currentRecipient) return;
    setIsPreviewLoading(true);
    try {
      const res = await previewMailMerge({
        subject_template: subjectTemplate,
        body_template: bodyTemplate,
        format,
        recipient: {
          email: currentRecipient.email,
          name: currentRecipient.name,
          ...currentRecipient.custom_fields,
        },
      });
      setPreviewData(res);
    } catch (err: any) {
      console.error('Preview render error', err);
    } finally {
      setIsPreviewLoading(false);
    }
  };

  useEffect(() => {
    if (currentStep === 'preview') {
      loadPreview();
    }
  }, [currentStep, previewIndex, subjectTemplate, bodyTemplate, format]);

  const handleSendTest = async () => {
    if (!testEmailAddress || !testEmailAddress.includes('@')) {
      alert('Please provide a valid destination email address.');
      return;
    }
    setTestSendStatus({ loading: true });
    try {
      await sendTestMailMerge({
        test_email: testEmailAddress,
        subject_template: subjectTemplate,
        body_template: bodyTemplate,
        format,
        recipient_data: currentRecipient
          ? {
              email: currentRecipient.email,
              name: currentRecipient.name,
              ...currentRecipient.custom_fields,
            }
          : {},
      });
      setTestSendStatus({ loading: false, success: true });
    } catch (err: any) {
      const msg = err.response?.data?.detail || err.message || 'Failed to dispatch test message';
      setTestSendStatus({ loading: false, success: false, error: msg });
    }
  };

  const handleLaunch = async () => {
    const recipients = getRecipientsList();
    if (!recipients.length) {
      alert('Please specify at least one recipient.');
      return;
    }
    if (!subjectTemplate.trim()) {
      alert('Subject line is required.');
      return;
    }
    if (!bodyTemplate.trim()) {
      alert('Email body content is required.');
      return;
    }

    const confirmed = window.confirm(
      `Confirm dispatch of mail merge to ${recipients.length} recipient(s)?`
    );
    if (!confirmed) return;

    setIsExecuting(true);
    setExecuteError(null);

    try {
      const res = await executeMailMerge({
        campaign_name: campaignTitle.trim() || undefined,
        subject_template: subjectTemplate,
        body_template: bodyTemplate,
        format,
        recipients,
        save_contacts: saveToCrm,
        send_mode: sendMode,
        filter_invalid: filterInvalidAtSend,
      });

      setActiveCampaignId(res.campaign_id);
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
    } catch (err: any) {
      const msg = err.response?.data?.detail || err.message || 'Execution failed';
      setExecuteError(msg);
      setIsExecuting(false);
    }
  };

  useEffect(() => {
    if (!activeCampaignId) return;

    let intervalId: any = null;
    const fetchStatus = async () => {
      try {
        const res = await getMailMergeStatus(activeCampaignId);
        setLiveStatus(res);
        if (res.is_complete) {
          setIsExecuting(false);
          clearInterval(intervalId);
        }
      } catch (err) {
        console.error('Failed to poll status', err);
      }
    };

    fetchStatus();
    intervalId = setInterval(fetchStatus, 1500);

    return () => clearInterval(intervalId);
  }, [activeCampaignId]);

  const stepsList: { key: Step; label: string }[] = [
    { key: 'recipients', label: '1. Recipients' },
    { key: 'compose', label: '2. Compose & Fields' },
    { key: 'preview', label: '3. Preview & Test' },
    { key: 'launch', label: '4. Delivery & Status' },
  ];

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-5 border-b border-slate-200 gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-slate-900">Mail Merge</h1>
            <span className="px-2 py-0.5 text-[11px] font-medium tracking-wide uppercase rounded bg-slate-100 text-slate-700 border border-slate-200">
              Personalized Delivery
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Configure, validate, and execute targeted email communications with dynamic variable interpolation.
          </p>
        </div>

        {/* Step Indicator */}
        <div className="flex items-center bg-slate-100 p-1 rounded-lg border border-slate-200/80">
          {stepsList.map((s) => {
            const isActive = currentStep === s.key;
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => {
                  if (activeCampaignId && currentStep === 'launch') return;
                  setCurrentStep(s.key);
                }}
                disabled={activeCampaignId !== null && currentStep === 'launch'}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-all ${
                  isActive
                    ? 'bg-white text-slate-900 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {s.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Verified Sender Identity Bar */}
      {user && (
        <div className="bg-white border border-slate-200/90 rounded-lg p-3 px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs shadow-2xs">
          <div className="flex items-center gap-2.5">
            <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
            <span className="font-semibold text-slate-700">Verified Sender:</span>
            <span className="font-bold text-slate-900">{user.name}</span>
            <span className="font-mono text-slate-700 px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-[11px]">
              &lt;{user.email}&gt;
            </span>
          </div>
          <div className="text-[11px] text-slate-500 flex items-center gap-1.5 font-medium">
            <svg className="w-3.5 h-3.5 text-emerald-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" />
            </svg>
            <span>Sender Locking Active: Outbound mail merges dispatch strictly via your registered address</span>
          </div>
        </div>
      )}

      {/* STEP 1: RECIPIENTS */}
      {currentStep === 'recipients' && (
        <div className="bg-white rounded-lg border border-slate-200/90 shadow-xs p-6 space-y-6">
          <div className="flex items-center justify-between border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-900">
                Recipient Selection
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Import contacts from an external CSV file or select from the internal CRM directory.
              </p>
            </div>
            <div className="flex items-center gap-1.5 p-1 bg-slate-100 rounded-md border border-slate-200/70">
              <button
                type="button"
                onClick={() => setRecipientSource('csv')}
                className={`px-3 py-1 text-xs font-medium rounded transition-all ${
                  recipientSource === 'csv'
                    ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                CSV Upload
              </button>
              <button
                type="button"
                onClick={() => setRecipientSource('crm')}
                className={`px-3 py-1 text-xs font-medium rounded transition-all ${
                  recipientSource === 'crm'
                    ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                CRM Directory ({crmContactsData?.total || 0})
              </button>
            </div>
          </div>

          {recipientSource === 'csv' ? (
            <div className="space-y-4">
              {/* Upload Zone */}
              <div className="border border-dashed border-slate-300 hover:border-slate-400 bg-slate-50/50 hover:bg-slate-50 rounded-lg p-8 text-center transition-all">
                <input
                  type="file"
                  id="csv-file-input"
                  accept=".csv,text/csv"
                  onChange={handleFileUpload}
                  className="hidden"
                />
                <div className="flex flex-col items-center justify-center space-y-2.5">
                  <div className="w-10 h-10 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center border border-slate-200">
                    <svg className="w-5 h-5 stroke-1.75" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 16.5V9.75m0 0l3 3m-3-3l-3 3M6.75 19.5a4.5 4.5 0 01-1.41-8.775 5.25 5.25 0 0110.233-2.33 3 3 0 013.758 3.848A3.752 3.752 0 0118 19.5H6.75z" />
                    </svg>
                  </div>
                  <div>
                    <label
                      htmlFor="csv-file-input"
                      className="cursor-pointer text-sm font-semibold text-slate-900 hover:text-slate-700 underline underline-offset-2"
                    >
                      Select CSV file
                    </label>
                    <span className="text-slate-500 text-sm"> or drag and drop</span>
                  </div>
                  <p className="text-xs text-slate-400">
                    Standard comma-separated format with header column names.
                  </p>
                </div>
              </div>

              {/* Sample Dataset Action */}
              <div className="flex items-center justify-between text-xs text-slate-500 pt-1">
                <span>Need reference test data?</span>
                <button
                  type="button"
                  onClick={loadDemoCSV}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 rounded-md border border-slate-200 shadow-2xs transition-colors"
                >
                  <svg className="w-3.5 h-3.5 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M20.25 6.375c0 2.278-3.694 4.125-8.25 4.125S3.75 8.653 3.75 6.375m16.5 0c0-2.278-3.694-4.125-8.25-4.125S3.75 4.097 3.75 6.375m16.5 0v11.25c0 2.278-3.694 4.125-8.25 4.125s-8.25-1.847-8.25-4.125V6.375m16.5 5.625c0 2.278-3.694 4.125-8.25 4.125s-8.25-1.847-8.25-4.125m16.5 5.625c0 2.278-3.694 4.125-8.25 4.125s-8.25-1.847-8.25-4.125" />
                  </svg>
                  <span>Load Sample Dataset (4 Contacts)</span>
                </button>
              </div>

              {/* Parsed CSV Details */}
              {parsedRows.length > 0 && (
                <div className="mt-4 border border-slate-200 rounded-lg p-4 bg-slate-50/50 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-slate-900 font-mono">
                        {csvFileName}
                      </span>
                      <span className="px-2 py-0.5 text-xs font-medium rounded bg-emerald-50 text-emerald-800 border border-emerald-200/80">
                        {parsedRows.length} valid records identified
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setParsedRows([]);
                        setCsvFileName('');
                      }}
                      className="text-xs text-slate-500 hover:text-slate-800 font-medium"
                    >
                      Clear File
                    </button>
                  </div>

                  <div>
                    <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-1.5">
                      Interpolation Fields Identified:
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {availableTags.map((t) => (
                        <span
                          key={t}
                          className="px-2 py-0.5 text-xs font-mono font-medium rounded bg-white text-slate-800 border border-slate-200"
                        >
                          {`{{ ${t} }}`}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Deliverability & Bounce Shield */}
                  <div className="p-4 bg-white border border-slate-200 rounded-lg shadow-2xs space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-emerald-500"></span>
                        <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                          Deliverability & Bounce Shield
                        </h3>
                        {isVerifying && (
                          <span className="text-[11px] text-slate-400 flex items-center gap-1 font-medium">
                            <Spinner size={12} /> Inspecting DNS MX records...
                          </span>
                        )}
                      </div>

                      {deliverabilityReport && (
                        <span
                          className={`px-2.5 py-0.5 rounded text-[11px] font-semibold uppercase tracking-wider ${
                            deliverabilityReport.bounce_risk_pct === 0
                              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                              : deliverabilityReport.bounce_risk_pct < 5
                              ? 'bg-amber-50 text-amber-800 border border-amber-200'
                              : 'bg-rose-50 text-rose-800 border border-rose-200'
                          }`}
                        >
                          {deliverabilityReport.bounce_risk_pct === 0
                            ? '0% Bounce Risk · Clean & Ready'
                            : `Bounce Risk: ${deliverabilityReport.bounce_risk_pct}%`}
                        </span>
                      )}
                    </div>

                    {deliverabilityReport ? (
                      <div className="space-y-3">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                          <div className="p-2.5 bg-emerald-50/50 border border-emerald-100 rounded-md">
                            <div className="text-[10px] uppercase font-semibold text-emerald-800">Deliverable</div>
                            <div className="text-base font-bold text-emerald-950 mt-0.5">
                              {deliverabilityReport.deliverable_count}
                            </div>
                            <div className="text-[10px] text-emerald-600">Active MX confirmed</div>
                          </div>

                          <div className="p-2.5 bg-amber-50/50 border border-amber-100 rounded-md">
                            <div className="text-[10px] uppercase font-semibold text-amber-800">Domain Typos</div>
                            <div className="text-base font-bold text-amber-950 mt-0.5">
                              {deliverabilityReport.typo_count}
                            </div>
                            <div className="text-[10px] text-amber-600">e.g. @gmai.com</div>
                          </div>

                          <div className="p-2.5 bg-rose-50/50 border border-rose-100 rounded-md">
                            <div className="text-[10px] uppercase font-semibold text-rose-800">Dead / No MX</div>
                            <div className="text-base font-bold text-rose-950 mt-0.5">
                              {deliverabilityReport.undeliverable_count}
                            </div>
                            <div className="text-[10px] text-rose-600">Address Not Found / 550</div>
                          </div>

                          <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-md">
                            <div className="text-[10px] uppercase font-semibold text-slate-600">Duplicates</div>
                            <div className="text-base font-bold text-slate-900 mt-0.5">
                              {deliverabilityReport.duplicate_count}
                            </div>
                            <div className="text-[10px] text-slate-500">Repeated addresses</div>
                          </div>
                        </div>

                        {(deliverabilityReport.typo_count > 0 ||
                          deliverabilityReport.undeliverable_count > 0 ||
                          deliverabilityReport.duplicate_count > 0) && (
                          <div className="p-3 bg-slate-50 border border-slate-200 rounded-md flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                            <div className="text-slate-600 leading-normal">
                              <strong>Protection Recommended:</strong> Flagged addresses cause 550 bounces and trigger spam filters. Auto-Clean fixes typos, drops dead domains, and guarantees 0% bounce rate.
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => setShowFlaggedDrawer(!showFlaggedDrawer)}
                                className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-50"
                              >
                                {showFlaggedDrawer ? 'Hide Issues' : 'Inspect Issues'}
                              </button>
                              <button
                                type="button"
                                onClick={applyAutoClean}
                                className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded shadow-2xs"
                              >
                                Auto-Clean List (1-Click)
                              </button>
                            </div>
                          </div>
                        )}

                        {showFlaggedDrawer && (
                          <div className="border border-slate-200 rounded-md p-3 bg-white space-y-2 text-xs">
                            <div className="font-semibold text-slate-800">Flagged Recipient Details:</div>
                            <div className="max-h-40 overflow-y-auto space-y-1 font-mono text-[11px]">
                              {deliverabilityReport.typos.map((t, idx) => (
                                <div key={idx} className="p-1.5 bg-amber-50 rounded border border-amber-200 text-amber-900 flex items-center justify-between">
                                  <span>{t.email}</span>
                                  <span className="font-sans text-[11px] font-semibold text-amber-800">Suggestion: {t.suggestion}</span>
                                </div>
                              ))}
                              {deliverabilityReport.undeliverable.map((u, idx) => (
                                <div key={idx} className="p-1.5 bg-rose-50 rounded border border-rose-200 text-rose-900 flex items-center justify-between">
                                  <span>{u.email}</span>
                                  <span className="font-sans text-[11px] text-rose-700">{u.reason}</span>
                                </div>
                              ))}
                              {deliverabilityReport.duplicates.map((d, idx) => (
                                <div key={idx} className="p-1.5 bg-slate-100 rounded border border-slate-200 text-slate-700 flex items-center justify-between">
                                  <span>{d.email}</span>
                                  <span className="font-sans text-[11px] text-slate-500">Duplicate row</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center justify-between text-xs text-slate-500 pt-1">
                        <span>Inspect DNS MX records to eliminate "Address Not Found" bounces before sending.</span>
                        <button
                          type="button"
                          disabled={isVerifying}
                          onClick={() => runDeliverabilityCheck()}
                          className="px-3 py-1.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded border border-slate-200"
                        >
                          {isVerifying ? 'Inspecting MX...' : 'Run Deliverability Check'}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Table preview */}
                  <div className="mt-2 overflow-x-auto border border-slate-200 rounded-md bg-white">
                    <table className="min-w-full divide-y divide-slate-200 text-xs">
                      <thead className="bg-slate-50 text-slate-600 font-medium">
                        <tr>
                          <th className="px-3 py-2 text-left">Row</th>
                          <th className="px-3 py-2 text-left">Email</th>
                          <th className="px-3 py-2 text-left">Name</th>
                          {csvHeaders
                            .filter(
                              (h) => !/^(email|e-mail|name|full_name)$/i.test(h)
                            )
                            .slice(0, 3)
                            .map((h) => (
                              <th key={h} className="px-3 py-2 text-left">
                                {h}
                              </th>
                            ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-slate-700">
                        {parsedRows.slice(0, 4).map((row, idx) => (
                          <tr key={idx} className="hover:bg-slate-50/60">
                            <td className="px-3 py-2 text-slate-400 font-mono">{idx + 1}</td>
                            <td className="px-3 py-2 font-medium text-slate-900">{row.email}</td>
                            <td className="px-3 py-2">{row.name || '—'}</td>
                            {csvHeaders
                              .filter(
                                (h) => !/^(email|e-mail|name|full_name)$/i.test(h)
                              )
                              .slice(0, 3)
                              .map((h) => {
                                const cleanH = h.toLowerCase().replace(/[^a-z0-9_]/g, '_');
                                return (
                                  <td key={h} className="px-3 py-2 text-slate-600">
                                    {row.custom_fields[cleanH] || row.raw[h] || '—'}
                                  </td>
                                );
                              })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* CRM Contact Selector */
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <input
                  type="text"
                  placeholder="Search by contact name or email..."
                  value={crmSearch}
                  onChange={(e) => setCrmSearch(e.target.value)}
                  className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-md focus:ring-1 focus:ring-slate-900"
                />
                <button
                  type="button"
                  onClick={() => {
                    const items = crmContactsData?.items || [];
                    const allIds = new Set(items.map((c) => c.id));
                    if (selectedContactIds.size === items.length) {
                      setSelectedContactIds(new Set());
                    } else {
                      setSelectedContactIds(allIds);
                    }
                  }}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                >
                  {selectedContactIds.size === (crmContactsData?.items?.length || 0) && (crmContactsData?.items?.length || 0) > 0
                    ? 'Deselect All'
                    : 'Select All Visible'}
                </button>
              </div>

              {isCrmLoading ? (
                <div className="py-8 text-center text-xs text-slate-500">
                  <Spinner /> Loading contact directory...
                </div>
              ) : (
                <div className="max-h-72 overflow-y-auto border border-slate-200 rounded-md divide-y divide-slate-100">
                  {crmContactsData?.items?.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-400">
                      No matching records found.
                    </div>
                  ) : (
                    crmContactsData?.items?.map((c) => {
                      const isSelected = selectedContactIds.has(c.id);
                      return (
                        <div
                          key={c.id}
                          onClick={() => {
                            setSelectedContactIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(c.id)) next.delete(c.id);
                              else next.add(c.id);
                              return next;
                            });
                          }}
                          className={`flex items-center justify-between px-4 py-2.5 cursor-pointer text-xs transition-colors ${
                            isSelected ? 'bg-slate-100/70 font-medium' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center gap-3">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => {}}
                              className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                            />
                            <div>
                              <div className="text-slate-900">{c.name || c.email}</div>
                              <div className="text-[11px] text-slate-400">{c.email}</div>
                            </div>
                          </div>
                          <span className="text-[11px] font-medium text-slate-500 capitalize">
                            {c.stage}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}

          {/* Navigation */}
          <div className="flex items-center justify-between pt-4 border-t border-slate-200">
            <span className="text-xs text-slate-500">
              Validated Recipients: <strong className="text-slate-900 font-semibold">{totalRecipients}</strong>
            </span>
            <button
              type="button"
              disabled={totalRecipients === 0}
              onClick={() => setCurrentStep('compose')}
              className={`px-4 py-2 text-xs font-semibold rounded-md shadow-xs transition-all ${
                totalRecipients > 0
                  ? 'bg-slate-900 hover:bg-slate-800 text-white'
                  : 'bg-slate-200 text-slate-400 cursor-not-allowed'
              }`}
            >
              Next: Compose & Fields →
            </button>
          </div>
        </div>
      )}

      {/* STEP 2: COMPOSE & FIELDS */}
      {currentStep === 'compose' && (
        <div className="bg-white rounded-lg border border-slate-200/90 shadow-xs p-6 space-y-6">
          <div className="flex items-center justify-between border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-900">
                Message Composition
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Draft subject line and email body. Insert variable tokens to personalize per recipient.
              </p>
            </div>
            <select
              value={selectedTemplateId}
              onChange={(e) => handleTemplateSelect(e.target.value)}
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-md text-slate-700 bg-white"
            >
              <option value="">Load template...</option>
              {templates?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-2 space-y-1">
              <label className="text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                Outreach Title
              </label>
              <input
                type="text"
                value={campaignTitle}
                onChange={(e) => setCampaignTitle(e.target.value)}
                placeholder="e.g. Q4 Executive Outreach"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:ring-1 focus:ring-slate-900 focus:border-slate-900"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                MIME Encoding
              </label>
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as 'html' | 'plaintext')}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white focus:ring-1 focus:ring-slate-900"
              >
                <option value="html">HTML Multipart (Standard)</option>
                <option value="plaintext">Plain Text</option>
              </select>
            </div>
          </div>

          {/* Live Spam Trigger & Content Shield */}
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-slate-800">Spam Filter Diagnostic:</span>
                {isSpamAnalyzing ? (
                  <span className="text-[11px] text-slate-400">Analyzing content...</span>
                ) : spamAnalysis ? (
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider ${
                      spamAnalysis.risk_level === 'low'
                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                        : spamAnalysis.risk_level === 'medium'
                        ? 'bg-amber-100 text-amber-800 border border-amber-300'
                        : 'bg-rose-100 text-rose-800 border border-rose-300'
                    }`}
                  >
                    {spamAnalysis.risk_level === 'low'
                      ? `Low Spam Risk (${spamAnalysis.spam_score}/100)`
                      : spamAnalysis.risk_level === 'medium'
                      ? `Medium Spam Risk (${spamAnalysis.spam_score}/100)`
                      : `High Spam Risk (${spamAnalysis.spam_score}/100)`}
                  </span>
                ) : null}
              </div>

              {spamAnalysis && !spamAnalysis.has_unsubscribe && (
                <button
                  type="button"
                  onClick={insertOptOutFooter}
                  className="px-2.5 py-1 text-[11px] font-semibold text-slate-800 bg-white hover:bg-slate-100 rounded border border-slate-300 shadow-2xs"
                >
                  + Insert Unsubscribe Footer
                </button>
              )}
            </div>

            {spamAnalysis && spamAnalysis.warnings.length > 0 && (
              <ul className="list-disc list-inside text-[11px] text-slate-600 space-y-0.5 pt-1 border-t border-slate-200">
                {spamAnalysis.warnings.map((w, idx) => (
                  <li key={idx} className="leading-normal">{w}</li>
                ))}
              </ul>
            )}
          </div>

          {/* Merge Fields Insertion Bar */}
          <div className="border border-slate-200 bg-slate-50/70 rounded-md p-3 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700">
                Insert Merge Field into <span className="font-semibold text-slate-900 underline">{lastFocusedField}</span>:
              </span>
              <span className="text-[11px] text-slate-500">
                Click field to insert token at cursor
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {availableTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => insertVariableTag(tag)}
                  className="px-2 py-1 text-xs font-mono font-medium rounded bg-white text-slate-800 border border-slate-300 hover:bg-slate-100 hover:border-slate-400 shadow-2xs transition-all active:scale-98"
                >
                  +{`{{ ${tag} }}`}
                </button>
              ))}
            </div>
          </div>

          {/* Subject Line */}
          <div className="space-y-1">
            <div className="flex justify-between items-center">
              <label className="text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                Subject Line
              </label>
              <span className="text-[11px] text-slate-400 font-mono">
                {subjectTemplate.length} chars
              </span>
            </div>
            <input
              ref={subjectInputRef}
              type="text"
              value={subjectTemplate}
              onFocus={() => setLastFocusedField('subject')}
              onChange={(e) => setSubjectTemplate(e.target.value)}
              placeholder="e.g. Brief inquiry regarding {{ company }}"
              className="w-full px-3 py-2 text-xs font-medium border border-slate-300 rounded-md focus:ring-1 focus:ring-slate-900 focus:border-slate-900"
            />
          </div>

          {/* Body Editor */}
          <div className="space-y-1">
            <div className="flex items-center justify-between pb-1">
              <label className="text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                Message Body
              </label>
              {format === 'html' && (
                <div className="flex items-center gap-1 text-xs">
                  <button
                    type="button"
                    onClick={() => wrapSelectionWithTag('<b>', '</b>')}
                    className="px-2 py-0.5 font-bold text-xs border border-slate-200 rounded hover:bg-slate-100 text-slate-700"
                    title="Bold"
                  >
                    B
                  </button>
                  <button
                    type="button"
                    onClick={() => wrapSelectionWithTag('<i>', '</i>')}
                    className="px-2 py-0.5 italic text-xs border border-slate-200 rounded hover:bg-slate-100 text-slate-700"
                    title="Italic"
                  >
                    I
                  </button>
                  <button
                    type="button"
                    onClick={() => wrapSelectionWithTag('<p>', '</p>')}
                    className="px-2 py-0.5 text-xs font-mono border border-slate-200 rounded hover:bg-slate-100 text-slate-700"
                    title="Paragraph"
                  >
                    &lt;p&gt;
                  </button>
                  <button
                    type="button"
                    onClick={() => wrapSelectionWithTag('<a href="https://">', '</a>')}
                    className="px-2 py-0.5 text-xs border border-slate-200 rounded hover:bg-slate-100 text-slate-700"
                    title="Link"
                  >
                    Link
                  </button>
                </div>
              )}
            </div>

            <textarea
              ref={bodyTextareaRef}
              rows={12}
              value={bodyTemplate}
              onFocus={() => setLastFocusedField('body')}
              onChange={(e) => setBodyTemplate(e.target.value)}
              className="w-full font-mono text-xs p-3 border border-slate-300 rounded-md focus:ring-1 focus:ring-slate-900 focus:border-slate-900 leading-relaxed bg-white"
            />
          </div>

          {/* Navigation */}
          <div className="flex items-center justify-between pt-4 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setCurrentStep('recipients')}
              className="px-4 py-2 text-xs font-medium text-slate-700 hover:text-slate-900 border border-slate-300 rounded-md hover:bg-slate-50"
            >
              ← Back to Recipients
            </button>
            <button
              type="button"
              onClick={() => setCurrentStep('preview')}
              className="px-4 py-2 text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white rounded-md shadow-xs"
            >
              Next: Preview & Test →
            </button>
          </div>
        </div>
      )}

      {/* STEP 3: PREVIEW & TEST */}
      {currentStep === 'preview' && (
        <div className="bg-white rounded-lg border border-slate-200/90 shadow-xs p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-900">
                Personalized Preview
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Inspect actual rendered output with contact-specific substitutions.
              </p>
            </div>

            {totalRecipients > 0 && (
              <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 p-1 rounded-md">
                <button
                  type="button"
                  disabled={previewIndex <= 0}
                  onClick={() => setPreviewIndex((prev) => Math.max(0, prev - 1))}
                  className="px-2.5 py-1 text-xs font-medium rounded bg-white border border-slate-200 text-slate-700 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50 flex items-center gap-1"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15.75 19.5L8.25 12l7.5-7.5" />
                  </svg>
                  <span>Previous</span>
                </button>

                <span className="text-xs font-mono font-medium px-2 text-slate-600">
                  {previewIndex + 1} / {totalRecipients}
                </span>

                <button
                  type="button"
                  disabled={previewIndex >= totalRecipients - 1}
                  onClick={() => setPreviewIndex((prev) => Math.min(totalRecipients - 1, prev + 1))}
                  className="px-2.5 py-1 text-xs font-medium rounded bg-white border border-slate-200 text-slate-700 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50 flex items-center gap-1"
                >
                  <span>Next</span>
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                  </svg>
                </button>
              </div>
            )}
          </div>

          {/* Missing fields warning */}
          {previewData?.missing_variables && previewData.missing_variables.length > 0 && (
            <div className="p-3 bg-amber-50/80 border border-amber-200/90 rounded-md text-xs text-amber-900 flex items-start gap-2.5">
              <svg className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
              </svg>
              <div>
                <span className="font-semibold">Unresolved variables for this recipient:</span>{' '}
                <span className="font-mono text-amber-800">
                  {previewData.missing_variables.map((v) => `{{ ${v} }}`).join(', ')}
                </span>
                <div className="text-[11px] text-amber-700 mt-0.5">
                  These tokens currently have no data for this contact and will evaluate as empty.
                </div>
              </div>
            </div>
          )}

          {/* Syntax Error */}
          {previewData?.error && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-md text-xs text-rose-800 font-mono">
              <strong>Template syntax error:</strong> {previewData.error}
            </div>
          )}

          {/* Rendered Message Card */}
          <div className="border border-slate-200 rounded-lg overflow-hidden shadow-2xs">
            <div className="bg-slate-50 px-4 py-2.5 border-b border-slate-200 flex items-center justify-between text-xs text-slate-600">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-slate-800">Preview:</span>
                <span className="font-mono text-slate-600">{currentRecipient?.email}</span>
              </div>
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-mono font-medium">
                {format}
              </span>
            </div>

            <div className="p-4 bg-slate-50/30 border-b border-slate-100 space-y-1.5 text-xs text-slate-700">
              <div className="flex">
                <span className="w-16 font-semibold text-slate-500">To:</span>
                <span className="text-slate-900">
                  {currentRecipient?.name ? `${currentRecipient.name} <${currentRecipient.email}>` : currentRecipient?.email}
                </span>
              </div>
              <div className="flex">
                <span className="w-16 font-semibold text-slate-500">Subject:</span>
                <span className="font-semibold text-slate-900">
                  {isPreviewLoading ? 'Rendering...' : previewData?.subject || subjectTemplate}
                </span>
              </div>
            </div>

            <div className="p-6 bg-white min-h-[220px]">
              {isPreviewLoading ? (
                <div className="py-12 text-center text-slate-400 text-xs">
                  <Spinner /> Rendering preview...
                </div>
              ) : format === 'html' ? (
                <div
                  className="prose prose-sm max-w-none text-slate-800"
                  dangerouslySetInnerHTML={{
                    __html: previewData?.body || '<p>No content</p>',
                  }}
                />
              ) : (
                <pre className="whitespace-pre-wrap font-sans text-xs text-slate-800">
                  {previewData?.body || 'No content'}
                </pre>
              )}
            </div>
          </div>

          {/* Test Email Section */}
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
              Dispatch Verification Test
            </div>
            <div className="flex flex-col sm:flex-row items-center gap-2">
              <input
                type="email"
                placeholder="Enter test destination email..."
                value={testEmailAddress}
                onChange={(e) => setTestEmailAddress(e.target.value)}
                className="flex-1 w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white focus:ring-1 focus:ring-slate-900"
              />
              <button
                type="button"
                disabled={testSendStatus.loading || !testEmailAddress}
                onClick={handleSendTest}
                className="w-full sm:w-auto px-4 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md shadow-2xs transition-colors disabled:opacity-50"
              >
                {testSendStatus.loading ? 'Dispatching...' : 'Send Test Email'}
              </button>
            </div>

            {testSendStatus.success && (
              <div className="text-xs text-emerald-700 font-medium flex items-center gap-1.5">
                <svg className="w-4 h-4 text-emerald-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                </svg>
                <span>Test message dispatched successfully to {testEmailAddress}.</span>
              </div>
            )}
            {testSendStatus.error && (
              <div className="text-xs text-rose-600 font-medium flex items-center gap-1.5">
                <svg className="w-4 h-4 text-rose-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
                <span>{testSendStatus.error}</span>
              </div>
            )}
          </div>

          {/* Navigation */}
          <div className="flex items-center justify-between pt-4 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setCurrentStep('compose')}
              className="px-4 py-2 text-xs font-medium text-slate-700 hover:text-slate-900 border border-slate-300 rounded-md hover:bg-slate-50"
            >
              ← Back to Compose
            </button>
            <button
              type="button"
              onClick={() => setCurrentStep('launch')}
              className="px-4 py-2 text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white rounded-md shadow-xs"
            >
              Next: Review & Delivery →
            </button>
          </div>
        </div>
      )}

      {/* STEP 4: DELIVERY & STATUS */}
      {currentStep === 'launch' && (
        <div className="bg-white rounded-lg border border-slate-200/90 shadow-xs p-6 space-y-6">
          {!activeCampaignId ? (
            <div className="space-y-6">
              <div>
                <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-900">
                  Pre-Flight Review
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Confirm delivery mode and tracking parameters before initiating the merge.
                </p>
              </div>

              {/* Metric summary */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                  <div className="text-[11px] text-slate-500 font-semibold uppercase">Total Recipients</div>
                  <div className="text-2xl font-bold text-slate-900 mt-1">{totalRecipients}</div>
                </div>
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                  <div className="text-[11px] text-slate-500 font-semibold uppercase">Encoding & Telemetry</div>
                  <div className="text-xs font-bold text-slate-900 mt-2">
                    {format.toUpperCase()} · Open & Click Tracking Active
                  </div>
                </div>
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                  <div className="text-[11px] text-slate-500 font-semibold uppercase">Campaign Descriptor</div>
                  <div className="text-xs font-bold text-slate-900 mt-2 truncate">
                    {campaignTitle || 'Executive Outreach'}
                  </div>
                </div>
              </div>

              {/* Delivery Modes */}
              <div className="border border-slate-200 rounded-lg p-5 space-y-4">
                <h3 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">
                  Dispatch Options
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label
                    onClick={() => setSendMode('immediate')}
                    className={`flex items-start gap-3 p-4 rounded-lg border cursor-pointer transition-all ${
                      sendMode === 'immediate'
                        ? 'border-slate-900 bg-slate-50 ring-1 ring-slate-900'
                        : 'border-slate-200 hover:bg-slate-50/60'
                    }`}
                  >
                    <input
                      type="radio"
                      name="sendMode"
                      checked={sendMode === 'immediate'}
                      onChange={() => setSendMode('immediate')}
                      className="mt-0.5 text-slate-900 focus:ring-slate-900"
                    />
                    <div>
                      <div className="font-semibold text-xs text-slate-900">
                        Direct Delivery (Sequential)
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1 leading-normal">
                        Dispatches sequentially with random jitter spacing (2–10 seconds) to ensure optimal deliverability while providing live progress tracking.
                      </div>
                    </div>
                  </label>

                  <label
                    onClick={() => setSendMode('queue')}
                    className={`flex items-start gap-3 p-4 rounded-lg border cursor-pointer transition-all ${
                      sendMode === 'queue'
                        ? 'border-slate-900 bg-slate-50 ring-1 ring-slate-900'
                        : 'border-slate-200 hover:bg-slate-50/60'
                    }`}
                  >
                    <input
                      type="radio"
                      name="sendMode"
                      checked={sendMode === 'queue'}
                      onChange={() => setSendMode('queue')}
                      className="mt-0.5 text-slate-900 focus:ring-slate-900"
                    />
                    <div>
                      <div className="font-semibold text-xs text-slate-900">
                        Scheduled Queue (Delivery Window)
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1 leading-normal">
                        Enrolls recipients into the background scheduler queue, adhering to configured business-hours windows and daily quota limits.
                      </div>
                    </div>
                  </label>
                </div>

                {sendMode === 'immediate' && totalRecipients > 20 && (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 flex items-start gap-2.5">
                    <svg className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
                    </svg>
                    <div>
                      <strong>Anti-Spam Velocity Advisory:</strong> You have {totalRecipients} recipients. Blasting bulk emails instantaneously risks triggering recipient spam heuristics (Google Workspace, Microsoft 365, Yahoo). We recommend <strong>Scheduled Queue</strong> to space sends out with human jitter.
                    </div>
                  </div>
                )}

                <div className="pt-1 space-y-2">
                  <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={filterInvalidAtSend}
                      onChange={(e) => setFilterInvalidAtSend(e.target.checked)}
                      className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                    />
                    <span>
                      <strong>Deliverability Guard:</strong> Automatically verify MX records and skip dead/undeliverable domains (Prevents 550 bounces)
                    </span>
                  </label>

                  <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={saveToCrm}
                      onChange={(e) => setSaveToCrm(e.target.checked)}
                      className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                    />
                    <span>Automatically synchronize recipient records into CRM database</span>
                  </label>
                </div>
              </div>

              {executeError && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-md">
                  {executeError}
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex items-center justify-between pt-4 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setCurrentStep('preview')}
                  className="px-4 py-2 text-xs font-medium text-slate-700 hover:text-slate-900 border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  ← Back to Preview
                </button>
                <button
                  type="button"
                  disabled={isExecuting || totalRecipients === 0}
                  onClick={handleLaunch}
                  className="px-5 py-2.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md shadow-xs transition-all flex items-center gap-2"
                >
                  {isExecuting ? (
                    <>
                      <Spinner /> Initializing Delivery...
                    </>
                  ) : (
                    <>
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.27 20.876L5.999 12zm0 0h7.5" />
                      </svg>
                      <span>Execute Mail Merge ({totalRecipients} Recipients)</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : (
            /* LIVE MONITOR */
            <div className="space-y-6">
              <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    {liveStatus?.campaign_name || campaignTitle}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {liveStatus?.is_complete
                      ? 'Mail merge execution completed.'
                      : sendMode === 'immediate'
                      ? 'Active dispatch in progress (jitter spacing active)...'
                      : 'All records scheduled in background send queue.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => navigate(`/campaigns/${activeCampaignId}`)}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 rounded-md border border-slate-300 shadow-2xs"
                >
                  View Campaign Details →
                </button>
              </div>

              {/* Progress Bar */}
              {liveStatus && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs font-medium text-slate-600">
                    <span>
                      Delivery Status:{' '}
                      {(liveStatus.counts.sent / (liveStatus.total || 1) * 100).toFixed(0)}%
                    </span>
                    <span>
                      {liveStatus.counts.sent} of {liveStatus.total} Delivered
                    </span>
                  </div>
                  <div className="w-full bg-slate-200 rounded-full h-2 overflow-hidden">
                    <div
                      className="bg-slate-900 h-2 rounded-full transition-all duration-300"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.max(
                            4,
                            (liveStatus.counts.sent / (liveStatus.total || 1)) * 100
                          )
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Counters */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-center">
                  <div className="text-[11px] text-slate-500 font-medium uppercase">Total</div>
                  <div className="text-xl font-bold text-slate-900 mt-0.5">
                    {liveStatus?.total || 0}
                  </div>
                </div>
                <div className="p-3 bg-emerald-50/70 border border-emerald-200 rounded-lg text-center">
                  <div className="text-[11px] text-emerald-800 font-medium uppercase">Delivered</div>
                  <div className="text-xl font-bold text-emerald-800 mt-0.5">
                    {liveStatus?.counts.sent || 0}
                  </div>
                </div>
                <div className="p-3 bg-amber-50/70 border border-amber-200 rounded-lg text-center">
                  <div className="text-[11px] text-amber-800 font-medium uppercase">Pending</div>
                  <div className="text-xl font-bold text-amber-800 mt-0.5">
                    {liveStatus?.counts.pending || 0}
                  </div>
                </div>
                <div className="p-3 bg-rose-50/70 border border-rose-200 rounded-lg text-center">
                  <div className="text-[11px] text-rose-800 font-medium uppercase">Failed</div>
                  <div className="text-xl font-bold text-rose-800 mt-0.5">
                    {liveStatus?.counts.failed || 0}
                  </div>
                </div>
              </div>

              {/* Recipient status table */}
              <div className="border border-slate-200 rounded-lg overflow-hidden bg-white">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
                  Recipient Dispatch Log
                </div>
                <div className="max-h-80 overflow-y-auto">
                  <table className="min-w-full divide-y divide-slate-100 text-xs">
                    <thead className="bg-slate-50/40 text-slate-500 font-medium">
                      <tr>
                        <th className="px-4 py-2 text-left">Recipient</th>
                        <th className="px-4 py-2 text-left">Status</th>
                        <th className="px-4 py-2 text-left">Timestamp</th>
                        <th className="px-4 py-2 text-left">Diagnostic Info</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {liveStatus?.items.map((item) => (
                        <tr key={item.send_id} className="hover:bg-slate-50/50">
                          <td className="px-4 py-2.5">
                            <div className="font-medium text-slate-900">
                              {item.name || item.email}
                            </div>
                            {item.name && (
                              <div className="text-[11px] text-slate-400 font-mono">{item.email}</div>
                            )}
                          </td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`px-2 py-0.5 text-[10px] font-medium rounded border uppercase ${
                                item.status === 'sent'
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : item.status === 'pending'
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : item.status === 'failed'
                                  ? 'bg-rose-50 text-rose-800 border-rose-200'
                                  : 'bg-slate-100 text-slate-600 border-slate-200'
                              }`}
                            >
                              {item.status}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-slate-500 font-mono text-[11px]">
                            {item.sent_at ? new Date(item.sent_at).toLocaleTimeString() : '—'}
                          </td>
                          <td className="px-4 py-2.5 text-slate-500">
                            {item.error ? (
                              <span className="text-rose-600 font-mono text-[11px]">{item.error}</span>
                            ) : item.status === 'sent' ? (
                              <span className="text-emerald-700 font-medium">Delivered</span>
                            ) : (
                              <span className="text-slate-400">Queued for delivery</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setActiveCampaignId(null);
                    setLiveStatus(null);
                    setCurrentStep('recipients');
                  }}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 rounded-md border border-slate-300 shadow-2xs"
                >
                  Start New Merge Batch
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
