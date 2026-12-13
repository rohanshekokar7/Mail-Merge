import React, { useState, useRef, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  listCampaigns,
  executeMailMerge,
  sendTestMailMerge,
  deleteCampaign,
  getMailMergeEstimate,
  fetchGoogleSheet,
} from '../api';
import { useAuth } from '../context/AuthContext';
import GmailComposer from '../components/GmailComposer';
import SignatureEditor from '../components/SignatureEditor';

interface RecipientRow {
  email: string;
  name: string;
  custom_fields: Record<string, string>;
}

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

const FOLDER_TITLES: Record<string, string> = {
  all: 'Mail Merge & Outreach',
  inbox: 'Inbox',
  starred: 'Starred Mails',
  sent: 'Sent Mails',
  drafts: 'Drafts',
  scheduled: 'Scheduled Mails',
  spam: 'Spam',
  trash: 'Trash',
};

export default function MailMerge() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const activeFolder = searchParams.get('folder') || 'all';
  const queryClient = useQueryClient();

  const [starredIds, setStarredIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('mailmerge_starred_ids');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const toggleStar = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setStarredIds((prev) => {
      const next = prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
      try {
        localStorage.setItem('mailmerge_starred_ids', JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  // Compose Window State (Gmail style floating/fullscreen window)
  const [isComposeOpen, setIsComposeOpen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(true);
  const [isMinimized, setIsMinimized] = useState(false);

  // Step 1: CSV / Google Sheet Import Prompt Modal State
  const [isCsvPromptOpen, setIsCsvPromptOpen] = useState(false);
  const [isDraggingCsv, setIsDraggingCsv] = useState(false);
  const [importSourceTab, setImportSourceTab] = useState<'csv' | 'gsheet'>('csv');
  const [googleSheetUrl, setGoogleSheetUrl] = useState('');
  const [activeSheetUrl, setActiveSheetUrl] = useState<string | null>(null);
  const [isFetchingSheet, setIsFetchingSheet] = useState(false);
  const [sheetImportError, setSheetImportError] = useState<string | null>(null);
  const [detectedColumnsInfo, setDetectedColumnsInfo] = useState<{
    emailColumn: string;
    nameColumn?: string | null;
  } | null>(null);

  // Recipients & CSV
  const [csvFileName, setCsvFileName] = useState<string>('');
  const [csvHeaders, setCsvHeaders] = useState<string[]>([]);
  const [recipients, setRecipients] = useState<RecipientRow[]>([]);
  const [availableTags, setAvailableTags] = useState<string[]>(['name', 'email']);
  const [showCsvPreview, setShowCsvPreview] = useState(true);
  const [showCc, setShowCc] = useState(true);
  const [showBcc, setShowBcc] = useState(true);
  const [ccEmails, setCcEmails] = useState('');
  const [bccEmails, setBccEmails] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Email Content
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('<p>Hello,</p><p><br/></p>');

  const [activeField, setActiveField] = useState<'subject' | 'body'>('body');
  const subjectInputRef = useRef<HTMLInputElement>(null);
  const insertTokenRef = useRef<((tag: string) => void) | null>(null);

  // Sending, Schedule Send & Toast State
  const [isSending, setIsSending] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'info' | 'success' | 'error' } | null>(null);
  const [showTestModal, setShowTestModal] = useState(false);
  const [testEmailAddress, setTestEmailAddress] = useState(user?.email || '');
  const [showSendMenu, setShowSendMenu] = useState(false);
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [scheduleDateTime, setScheduleDateTime] = useState(() => {
    const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
    d.setHours(9, 0, 0, 0);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  const sendMenuRef = useRef<HTMLDivElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const [attachments, setAttachments] = useState<
    Array<{ filename: string; content_type: string; content_b64: string; size: number }>
  >([]);

  const handleAttachmentFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const maxTotal = 15 * 1024 * 1024;
    let currentSize = attachments.reduce((acc, a) => acc + a.size, 0);
    const added: Array<{ filename: string; content_type: string; content_b64: string; size: number }> = [];

    for (const file of Array.from(files)) {
      if (currentSize + file.size > maxTotal) {
        setToast({
          message: 'Total attachment size cannot exceed 15 MB.',
          type: 'error',
        });
        setTimeout(() => setToast(null), 5000);
        break;
      }
      const b64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const idx = result.indexOf(',');
          resolve(idx >= 0 ? result.slice(idx + 1) : result);
        };
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      currentSize += file.size;
      added.push({
        filename: file.name,
        content_type: file.type || 'application/octet-stream',
        content_b64: b64,
        size: file.size,
      });
    }

    if (added.length > 0) {
      setAttachments((prev) => [...prev, ...added]);
    }
    if (attachmentInputRef.current) {
      attachmentInputRef.current.value = '';
    }
  };

  const { data: scheduleEstimate } = useQuery({
    queryKey: ['mail-merge-estimate', recipients.length],
    queryFn: () => getMailMergeEstimate(recipients.length),
    enabled: isComposeOpen && recipients.length > 0,
  });

  // Gmail-Style Signature State
  const [signatures, setSignatures] = useState<EmailSignature[]>(() => {
    try {
      const saved = localStorage.getItem('mailmerge_signatures');
      return saved ? JSON.parse(saved) : DEFAULT_SIGNATURES;
    } catch {
      return DEFAULT_SIGNATURES;
    }
  });
  const [activeSignatureId, setActiveSignatureId] = useState<string | null>(null);
  const [showSignatureMenu, setShowSignatureMenu] = useState(false);
  const [showSignatureModal, setShowSignatureModal] = useState(false);
  const [editingSigId, setEditingSigId] = useState<string | null>(null);
  const [sigNameInput, setSigNameInput] = useState('');
  const [sigContentInput, setSigContentInput] = useState('');
  const signatureMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (signatureMenuRef.current && !signatureMenuRef.current.contains(e.target as Node)) {
        setShowSignatureMenu(false);
      }
      if (sendMenuRef.current && !sendMenuRef.current.contains(e.target as Node)) {
        setShowSendMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Sync signatures & default signature from Settings whenever Compose opens
  useEffect(() => {
    if (!isComposeOpen) return;
    try {
      const saved = localStorage.getItem('mailmerge_signatures');
      const list: EmailSignature[] = saved ? JSON.parse(saved) : DEFAULT_SIGNATURES;
      setSignatures(list);

      const defId = localStorage.getItem('mailmerge_default_signature_id');
      if (defId) {
        const defSig = list.find((s) => s.id === defId);
        if (defSig) {
          setActiveSignatureId(defSig.id);
          setBody((prev) => {
            if (/data-signature=["']true["']/i.test(prev)) return prev;
            return `${prev}<div data-signature="true" style="margin-top:16px;">${defSig.content}</div>`;
          });
        }
      }
    } catch {
      // ignore storage errors
    }
  }, [isComposeOpen]);

  const persistSignatures = (next: EmailSignature[]) => {
    setSignatures(next);
    try {
      localStorage.setItem('mailmerge_signatures', JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  };

  const applySignature = (sigId: string | null) => {
    // Remove any existing signature block
    const stripped = body.replace(/<div[^>]*data-signature=["']true["'][^>]*>[\s\S]*?<\/div>/gi, '').trimEnd();
    if (!sigId) {
      setBody(stripped);
      setActiveSignatureId(null);
      setShowSignatureMenu(false);
      return;
    }
    const sig = signatures.find((s) => s.id === sigId);
    if (!sig) return;
    const sigHtml = `<div data-signature="true" style="margin-top:16px;">${sig.content}</div>`;
    setBody(`${stripped}${sigHtml}`);
    setActiveSignatureId(sig.id);
    setShowSignatureMenu(false);
  };

  const openSignatureManager = (sig?: EmailSignature) => {
    setShowSignatureMenu(false);
    if (sig) {
      setEditingSigId(sig.id);
      setSigNameInput(sig.name);
      setSigContentInput(sig.content);
    } else {
      setEditingSigId(null);
      setSigNameInput('');
      setSigContentInput('');
    }
    setShowSignatureModal(true);
  };

  const handleSaveSignature = () => {
    const trimmedName = sigNameInput.trim() || 'My Signature';
    const htmlContent = sigContentInput.trim();
    if (!htmlContent) {
      alert('Please add your signature content.');
      return;
    }

    if (editingSigId) {
      const updated = signatures.map((s) =>
        s.id === editingSigId ? { ...s, name: trimmedName, content: htmlContent } : s
      );
      persistSignatures(updated);
      if (activeSignatureId === editingSigId) {
        const stripped = body.replace(/<div[^>]*data-signature=["']true["'][^>]*>[\s\S]*?<\/div>/gi, '').trimEnd();
        setBody(`${stripped}<div data-signature="true" style="margin-top:16px;">${htmlContent}</div>`);
      }
    } else {
      const newSig: EmailSignature = {
        id: `sig-${Date.now()}`,
        name: trimmedName,
        content: htmlContent,
      };
      const updated = [...signatures, newSig];
      persistSignatures(updated);
      const stripped = body.replace(/<div[^>]*data-signature=["']true["'][^>]*>[\s\S]*?<\/div>/gi, '').trimEnd();
      setBody(`${stripped}<div data-signature="true" style="margin-top:16px;">${htmlContent}</div>`);
      setActiveSignatureId(newSig.id);
    }
    setShowSignatureModal(false);
  };

  // Fetch recent campaigns to show in background (Gmail Sent/Outreach style)
  const { data: campaigns, isLoading: isCampaignsLoading } = useQuery({
    queryKey: ['campaigns'],
    queryFn: listCampaigns,
  });

  // Listen for "Send Mails" event from Sidebar
  useEffect(() => {
    const handleOpenCompose = () => {
      setSheetImportError(null);
      setIsCsvPromptOpen(true);
    };
    window.addEventListener('open-mail-merge-compose', handleOpenCompose);
    return () => window.removeEventListener('open-mail-merge-compose', handleOpenCompose);
  }, []);

  const normalizeHeaderTag = (header: string, fallbackIdx = 0): string => {
    const cleaned = header
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '');
    return cleaned || `column_${fallbackIdx + 1}`;
  };

  // Import recipients directly from a Google Sheets URL
  const handleGoogleSheetImport = async (overrideUrl?: string) => {
    const targetUrl = (overrideUrl ?? googleSheetUrl).trim();
    if (!targetUrl) {
      setSheetImportError('Please paste a Google Sheets link.');
      return;
    }

    setIsFetchingSheet(true);
    setSheetImportError(null);
    try {
      const res = await fetchGoogleSheet(targetUrl);
      setCsvHeaders(res.headers);
      setRecipients(res.recipients);
      setAvailableTags(res.available_tags);
      setCsvFileName(res.sheet_title);
      setActiveSheetUrl(targetUrl);
      setGoogleSheetUrl(targetUrl);
      setDetectedColumnsInfo({
        emailColumn: res.email_column,
        nameColumn: res.name_column,
      });
      setIsCsvPromptOpen(false);
      setIsComposeOpen(true);
      setIsMaximized(true);
      setIsMinimized(false);
      setShowCsvPreview(true);
      setToast({
        message: `Imported ${res.valid_recipients} recipients from "${res.sheet_title}" (Email: ${res.email_column}${
          res.name_column ? `, Name: ${res.name_column}` : ''
        })`,
        type: 'success',
      });
      setTimeout(() => setToast(null), 5000);
    } catch (err: any) {
      const detail = err?.response?.data?.detail;
      const msg =
        typeof detail === 'string'
          ? detail
          : err?.message || 'Failed to import Google Sheet. Ensure link sharing is enabled.';
      setSheetImportError(msg);
      if (!isCsvPromptOpen) {
        setToast({ message: msg, type: 'error' });
        setTimeout(() => setToast(null), 5000);
      }
    } finally {
      setIsFetchingSheet(false);
    }
  };

  // Process a File object
  const processCSVFile = (file: File) => {
    setCsvFileName(file.name);
    const reader = new FileReader();
    reader.onload = (event) => {
      const text = event.target?.result as string;
      if (!text) return;
      parseCSVContent(text, file.name);
    };
    reader.readAsText(file);
  };

  // Parse CSV file
  const handleCSVUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    processCSVFile(file);
    e.target.value = '';
  };

  const parseCSVContent = (text: string, filename: string) => {
    const lines = text
      .split(/\r\n|\n|\r/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    if (lines.length < 2) {
      alert('CSV must contain a header row and at least one contact row.');
      return;
    }

    const splitLine = (line: string): string[] => {
      const res: string[] = [];
      let cur = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === '"') {
          if (inQuotes && line[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (c === ',' && !inQuotes) {
          res.push(cur.trim());
          cur = '';
        } else {
          cur += c;
        }
      }
      res.push(cur.trim());
      return res;
    };

    const headers = splitLine(lines[0]).map(
      (h, idx) => h.replace(/^["']|["']$/g, '').trim() || `Column ${idx + 1}`,
    );
    const parsedDataLines = lines
      .slice(1)
      .map((ln) => splitLine(ln).map((c) => c.replace(/^["']|["']$/g, '').trim()));

    // Auto-detect email column by header AND verify against cell values
    const extractEmail = (cell: string): string => {
      if (!cell) return '';
      const trimmed = cell.trim();
      if (!trimmed.includes(' ') && trimmed.includes('@')) return trimmed;
      const m = trimmed.match(/([a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9.-]+)/);
      return m ? m[1] : '';
    };

    const emailHitsPerCol = headers.map((_, colIdx) =>
      parsedDataLines.reduce((acc, row) => acc + (extractEmail(row[colIdx] || '') ? 1 : 0), 0),
    );
    const bestValueCol = emailHitsPerCol.reduce(
      (bestIdx, hits, idx) => (hits > (emailHitsPerCol[bestIdx] ?? 0) ? idx : bestIdx),
      0,
    );

    let emailIdx = headers.findIndex((h) =>
      /^(email|e-mail|mail|email_id|email_address|work_email|official_email|contact_email)$/i.test(h),
    );
    if (emailIdx === -1) emailIdx = headers.findIndex((h) => /email|\bmail\b/i.test(h));
    if ((emailIdx === -1 || emailHitsPerCol[emailIdx] === 0) && emailHitsPerCol[bestValueCol] > 0) {
      emailIdx = bestValueCol;
    }
    if (emailIdx === -1) emailIdx = 0;

    // Find name column
    let nameIdx = headers.findIndex(
      (h, idx) => idx !== emailIdx && /^(name|full_name|first_name|contact_name|recipient|poc_name)$/i.test(h),
    );
    if (nameIdx === -1) {
      nameIdx = headers.findIndex((h, idx) => idx !== emailIdx && /^(poc|contact_person|founder)$/i.test(h));
    }
    if (nameIdx === -1) {
      nameIdx = headers.findIndex(
        (h, idx) => idx !== emailIdx && /name/i.test(h) && !/company|org|domain/i.test(h),
      );
    }
    if (nameIdx === -1) {
      nameIdx = headers.findIndex((h, idx) => idx !== emailIdx && /name/i.test(h));
    }

    const rows: RecipientRow[] = [];
    const headerTags = headers.map((h, idx) => normalizeHeaderTag(h, idx));
    const tagSet = new Set<string>(['name', 'email', ...headerTags]);

    for (let i = 0; i < parsedDataLines.length; i++) {
      const cols = parsedDataLines[i];
      const email = extractEmail(cols[emailIdx] || '');
      if (!email || !email.includes('@')) continue;

      const rawName = nameIdx !== -1 && cols[nameIdx] ? cols[nameIdx] : '';
      const name = rawName || email.split('@')[0];
      const custom_fields: Record<string, string> = {
        email,
        name,
      };

      headers.forEach((h, idx) => {
        const val = cols[idx] || '';
        const cleanKey = headerTags[idx];
        custom_fields[cleanKey] = val;
        const legacyKey = h.toLowerCase().replace(/[^a-z0-9_]/g, '_');
        if (legacyKey && !(legacyKey in custom_fields)) {
          custom_fields[legacyKey] = val;
        }
      });

      custom_fields.email = email;
      if (rawName) custom_fields.name = rawName;

      rows.push({ email, name, custom_fields });
    }

    if (rows.length === 0) {
      alert('No valid email addresses were detected in the uploaded CSV.');
      return;
    }

    setCsvHeaders(headers);
    setRecipients(rows);
    setAvailableTags(Array.from(tagSet));
    setCsvFileName(filename);
    setActiveSheetUrl(null);
    setDetectedColumnsInfo({
      emailColumn: headers[emailIdx] || 'Email',
      nameColumn: nameIdx !== -1 ? headers[nameIdx] : null,
    });
    setIsCsvPromptOpen(false);
    setIsComposeOpen(true);
    setIsMaximized(true);
    setIsMinimized(false);
    setShowCsvPreview(true);
    setToast({
      message: `Loaded ${rows.length} recipients from ${filename}`,
      type: 'info',
    });
    setTimeout(() => setToast(null), 4000);
  };

  // Load sample dataset
  const loadSampleDataset = () => {
    const sampleCSV = `Email,Name,Company Name,POC
shekokarrohan2007@gmail.com,LEAP India,LEAP India,Yashashree Borges
shekokarrohan25@kgpian.iitkgp.ac.in,Flipkart,Flipkart,Ansh
shekokarrohan6789@gmail.com,Amazon,Amazon,Shivam Makode
rohan07.iitkgp@gmail.com,Meesho,Meesho,Aakriti Dua`;
    parseCSVContent(sampleCSV, 'Sample_Contacts.csv');
  };

  // Deduplicate recipients
  const deduplicateRecipients = () => {
    const seen = new Set<string>();
    const unique: RecipientRow[] = [];
    for (const r of recipients) {
      const lower = r.email.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        unique.push(r);
      }
    }
    const removedCount = recipients.length - unique.length;
    setRecipients(unique);
    setToast({
      message: `Removed ${removedCount} duplicate contact(s). ${unique.length} unique recipients ready.`,
      type: 'success',
    });
    setTimeout(() => setToast(null), 4000);
  };

  // Insert variable token into active field (Subject or Body)
  const insertToken = (tag: string) => {
    const placeholder = `{{ ${tag} }}`;
    if (activeField === 'subject' && subjectInputRef.current) {
      const input = subjectInputRef.current;
      const start = input.selectionStart || 0;
      const end = input.selectionEnd || 0;
      const val = subject;
      const updated = val.substring(0, start) + placeholder + val.substring(end);
      setSubject(updated);
      setTimeout(() => {
        input.focus();
        input.setSelectionRange(start + placeholder.length, start + placeholder.length);
      }, 0);
    } else if (insertTokenRef.current) {
      insertTokenRef.current(tag);
    } else {
      setBody((prev) => prev + ` ${placeholder} `);
    }
  };

  // Send Mail Merge
  const handleSend = async () => {
    if (recipients.length === 0) {
      alert('Please select or upload at least one recipient (CSV file).');
      return;
    }
    if (!subject.trim()) {
      alert('Subject line cannot be empty.');
      return;
    }
    if (!body.trim()) {
      alert('Message body cannot be empty.');
      return;
    }

    setIsSending(true);
    setToast({ message: `Sending mail merge to ${recipients.length} recipients...`, type: 'info' });

    try {
      const res = await executeMailMerge({
        campaign_name: subject.slice(0, 40) || 'Mail Merge',
        subject_template: subject,
        body_template: body,
        format: 'html',
        recipients: recipients.map((r) => ({
          email: r.email,
          name: r.name,
          custom_fields: r.custom_fields,
        })),
        save_contacts: true,
        send_mode: 'immediate',
        filter_invalid: true,
        cc: ccEmails.trim() || undefined,
        bcc: bccEmails.trim() || undefined,
        attachments: attachments.length
          ? attachments.map(({ filename, content_type, content_b64 }) => ({
              filename,
              content_type,
              content_b64,
            }))
          : undefined,
      });

      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      setIsSending(false);
      setIsComposeOpen(false);
      setAttachments([]);
      const imm = res.immediate_count ?? res.scheduled_sends;
      const queued = res.queued_count ?? 0;
      const cap = res.daily_cap ?? 100;
      const finishStr = res.estimated_completion_label
        ? ` Est. completion: ${res.estimated_completion_label} (${res.estimated_duration_label || ''}).`
        : '';
      const toastMsg =
        queued > 0
          ? `✓ Safe Sending active: sending ${imm} now and scheduling ${queued} in office hours (max ${cap}/day).${finishStr}`
          : `✓ Safe Sending active: dispatching ${imm} emails with 5–12s human-like delays.`;
      setToast({
        message: toastMsg,
        type: 'success',
      });
      setTimeout(() => setToast(null), 8000);
    } catch (err: any) {
      setIsSending(false);
      const msg = err.response?.data?.detail || err.message || 'Failed to dispatch email';
      setToast({ message: `Error sending mail merge: ${msg}`, type: 'error' });
    }
  };

  // Schedule Send Mail Merge
  const handleScheduleSend = async () => {
    if (recipients.length === 0) {
      alert('Please select or upload at least one recipient (CSV file).');
      return;
    }
    if (!subject.trim()) {
      alert('Subject line cannot be empty.');
      return;
    }
    if (!body.trim()) {
      alert('Message body cannot be empty.');
      return;
    }
    if (!scheduleDateTime) {
      alert('Please pick a date and time to schedule.');
      return;
    }

    setIsSending(true);
    try {
      await executeMailMerge({
        campaign_name: subject.slice(0, 40) || 'Scheduled Mail Merge',
        subject_template: subject,
        body_template: body,
        format: 'html',
        recipients: recipients.map((r) => ({
          email: r.email,
          name: r.name,
          custom_fields: r.custom_fields,
        })),
        save_contacts: true,
        send_mode: 'queue',
        scheduled_at: new Date(scheduleDateTime).toISOString(),
        filter_invalid: true,
        cc: ccEmails.trim() || undefined,
        bcc: bccEmails.trim() || undefined,
        attachments: attachments.length
          ? attachments.map(({ filename, content_type, content_b64 }) => ({
              filename,
              content_type,
              content_b64,
            }))
          : undefined,
      });

      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      setIsSending(false);
      setShowScheduleModal(false);
      setIsComposeOpen(false);
      setAttachments([]);
      setToast({
        message: `✓ Scheduled! ${recipients.length} emails queued for ${new Date(scheduleDateTime).toLocaleString()}.`,
        type: 'success',
      });
      setTimeout(() => setToast(null), 6000);
    } catch (err: any) {
      setIsSending(false);
      const msg = err.response?.data?.detail || err.message || 'Failed to schedule email';
      setToast({ message: `Error scheduling mail merge: ${msg}`, type: 'error' });
    }
  };

  // Send Test Email
  const handleSendTest = async () => {
    if (!testEmailAddress || !testEmailAddress.includes('@')) {
      alert('Please enter a valid destination email address for the test.');
      return;
    }

    setIsSending(true);
    try {
      const sampleRec = recipients[0] || {
        email: testEmailAddress,
        name: 'Test Recipient',
        custom_fields: { company_name: 'Acme Corp', poc: 'Alex' },
      };

      await sendTestMailMerge({
        test_email: testEmailAddress,
        subject_template: subject,
        body_template: body,
        format: 'html',
        recipient_data: {
          email: sampleRec.email,
          name: sampleRec.name,
          ...sampleRec.custom_fields,
        },
        attachments: attachments.length
          ? attachments.map(({ filename, content_type, content_b64 }) => ({
              filename,
              content_type,
              content_b64,
            }))
          : undefined,
      });

      setIsSending(false);
      setShowTestModal(false);
      setToast({ message: `✓ Test email sent to ${testEmailAddress}`, type: 'success' });
      setTimeout(() => setToast(null), 4000);
    } catch (err: any) {
      setIsSending(false);
      const msg = err.response?.data?.detail || err.message || 'Failed to send test';
      alert(`Test send failed: ${msg}`);
    }
  };

  // Count duplicate recipients if any
  const duplicateCount = React.useMemo(() => {
    const seen = new Set<string>();
    let dupes = 0;
    for (const r of recipients) {
      const lower = r.email.toLowerCase();
      if (seen.has(lower)) dupes++;
      else seen.add(lower);
    }
    return dupes;
  }, [recipients]);

  const filteredCampaigns = React.useMemo(() => {
    const list = campaigns || [];
    switch (activeFolder) {
      case 'inbox':
        return list.filter((c) => (c.summary?.reply_rate ?? 0) > 0);
      case 'starred':
        return list.filter((c) => starredIds.includes(String(c.id)));
      case 'sent':
        return list.filter((c) => c.status === 'active' || (c.summary?.sent ?? 0) > 0);
      case 'drafts':
        return list.filter((c) => c.status === 'draft');
      case 'scheduled':
        return list.filter((c) => (c.status as string) === 'scheduled');
      case 'spam':
        return list.filter((c) => (c.status as string) === 'spam');
      case 'trash':
        return list.filter((c) => c.status === 'archived' || (c.status as string) === 'trash');
      default:
        return list;
    }
  }, [campaigns, activeFolder, starredIds]);

  const folderTitle = FOLDER_TITLES[activeFolder] || 'Mail Merge & Outreach';

  return (
    <div className="relative min-h-[calc(100vh-5rem)]">
      {/* Hidden File Input for CSV (available globally for Upload Prompt & Compose) */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv"
        onChange={handleCSVUpload}
        className="hidden"
      />

      {/* Background: Gmail Style Outreach Dashboard */}
      <div className="max-w-6xl mx-auto space-y-4">
        {/* Top Action Bar */}
        <div className="flex items-center justify-between pb-3 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold text-slate-900">{folderTitle}</h1>
          </div>
        </div>

        {/* Recent Outreach List (Clean Light Card) */}
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
          <div className="bg-slate-50/80 px-4 py-3 border-b border-slate-200 flex items-center justify-between text-xs font-semibold text-slate-600 uppercase tracking-wider">
            <span>{activeFolder === 'all' ? 'Recent Outreach Campaigns' : folderTitle}</span>
            <span>Total: {filteredCampaigns.length}</span>
          </div>

          {isCampaignsLoading ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading outreach activity...</div>
          ) : filteredCampaigns.length === 0 ? (
            <div className="p-12 text-center space-y-3">
              <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-400 mx-auto flex items-center justify-center">
                <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                </svg>
              </div>
              <div className="text-sm font-medium text-slate-700">
                {activeFolder === 'inbox'
                  ? 'No received mails yet'
                  : activeFolder === 'all'
                  ? 'No mail merge outreach sent yet'
                  : `No ${folderTitle.toLowerCase()} found`}
              </div>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                {activeFolder === 'inbox'
                  ? 'All incoming emails and replies received by your account will appear here.'
                  : <>Click <strong>Send Mails</strong> in the sidebar to upload a CSV file of recipients and write your mail draft in full screen.</>}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {filteredCampaigns.map((c) => {
                const isStarred = starredIds.includes(String(c.id));
                return (
                  <div
                    key={c.id}
                    onClick={() => navigate(`/campaigns/${c.id}`)}
                    className="px-4 py-3.5 hover:bg-slate-50/80 cursor-pointer flex items-center justify-between transition-colors"
                  >
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={(e) => toggleStar(e, String(c.id))}
                        className={`p-1 rounded hover:bg-slate-100 transition-colors cursor-pointer ${
                          isStarred ? 'text-amber-400' : 'text-slate-300 hover:text-amber-400'
                        }`}
                        title={isStarred ? 'Unstar' : 'Star'}
                      >
                        <svg className="w-4 h-4" fill={isStarred ? 'currentColor' : 'none'} viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.563.563 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z" />
                        </svg>
                      </button>
                      <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                      <div>
                        <div className="text-sm font-semibold text-slate-800">{c.name}</div>
                        <div className="text-xs text-slate-500">
                          {c.summary?.recipients ?? c.summary?.sent ?? 0} recipients &bull; Status: {c.status}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-medium text-blue-600 hover:underline">
                        View Report &rarr;
                      </span>
                      <button
                        type="button"
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (!window.confirm(`Delete "${c.name}"?`)) return;
                          try {
                            await deleteCampaign(c.id);
                            queryClient.invalidateQueries({ queryKey: ['campaigns'] });
                            setToast({ message: `Deleted "${c.name}"`, type: 'info' });
                            setTimeout(() => setToast(null), 3000);
                          } catch (err: any) {
                            const msg = err?.response?.data?.detail || err?.message || 'Failed to delete';
                            setToast({ message: `Delete failed: ${msg}`, type: 'error' });
                          }
                        }}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors cursor-pointer"
                        title="Delete"
                      >
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
                        </svg>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* STEP 1: RECIPIENT IMPORT MODAL (CSV File OR Google Sheet Link) */}
      {isCsvPromptOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden border border-slate-200">
            {/* Modal Header */}
            <div className="bg-slate-900 text-white px-5 py-3.5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sm">Import Recipients for Mail Merge</span>
              </div>
              <button
                type="button"
                onClick={() => setIsCsvPromptOpen(false)}
                className="text-slate-300 hover:text-white p-1 rounded-md hover:bg-white/10 transition-colors cursor-pointer"
                title="Close"
                aria-label="Close"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* Source Switcher Tabs: CSV Upload vs Google Sheet Link */}
            <div className="px-6 pt-5">
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl border border-slate-200/80">
                <button
                  type="button"
                  onClick={() => {
                    setImportSourceTab('csv');
                    setSheetImportError(null);
                  }}
                  className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    importSourceTab === 'csv'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <svg className="w-4 h-4 text-[#0b57d0]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
                  </svg>
                  <span>Upload CSV File</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setImportSourceTab('gsheet');
                    setSheetImportError(null);
                  }}
                  className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    importSourceTab === 'gsheet'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <svg className="w-4 h-4 text-emerald-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3.375 19.5h17.25m-17.25 0a1.125 1.125 0 01-1.125-1.125M3.375 19.5h7.5c.621 0 1.125-.504 1.125-1.125m-9.75 0V5.625m0 12.75v-1.5c0-.621.504-1.125 1.125-1.125m18.375 2.625V5.625m0 12.75c0 .621-.504 1.125-1.125 1.125m1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125m0 3.75h-7.5A1.125 1.125 0 0112 18.375m9.75-12.75c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125m19.5 0v1.5c0 .621-.504 1.125-1.125 1.125M2.25 5.625v1.5c0 .621.504 1.125 1.125 1.125m0 0h17.25m-17.25 0h7.5c.621 0 1.125.504 1.125 1.125M3.375 8.25c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125m17.25-3.75h-7.5c-.621 0-1.125.504-1.125 1.125m8.625-1.125c.621 0 1.125.504 1.125 1.125v1.5c0 .621-.504 1.125-1.125 1.125m-17.25 0h7.5m-7.5 0c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125M12 10.875v-1.5m0 1.5c0 .621-.504 1.125-1.125 1.125M12 10.875c0 .621.504 1.125 1.125 1.125m-2.25 0c.621 0 1.125.504 1.125 1.125M13.125 12h7.5m-7.5 0c-.621 0-1.125.504-1.125 1.125M20.625 12c.621 0 1.125.504 1.125 1.125v1.5c0 .621-.504 1.125-1.125 1.125m-17.25 0h7.5M12 14.625v-1.5m0 1.5c0 .621-.504 1.125-1.125 1.125M12 14.625c0 .621.504 1.125 1.125 1.125m-2.25 0c.621 0 1.125.504 1.125 1.125m0 1.5v-1.5m0 0c0-.621.504-1.125 1.125-1.125m0 0h7.5" />
                  </svg>
                  <span>Google Sheet Link</span>
                </button>
              </div>
            </div>

            {/* Modal Body */}
            <div className="p-6 pt-4 space-y-5">
              {importSourceTab === 'csv' ? (
                <>
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">
                      Upload CSV File of Recipients
                    </h3>
                    <p className="text-xs text-slate-500 mt-1">
                      Attach your recipient list (.csv). Columns and personalization tags are detected automatically and opened alongside the composer.
                    </p>
                  </div>

                  {/* Drag & Drop Zone */}
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDraggingCsv(true);
                    }}
                    onDragLeave={() => setIsDraggingCsv(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDraggingCsv(false);
                      const file = e.dataTransfer.files?.[0];
                      if (file && file.name.toLowerCase().endsWith('.csv')) {
                        processCSVFile(file);
                      } else if (file) {
                        alert('Please upload a valid .csv file.');
                      }
                    }}
                    onClick={() => fileInputRef.current?.click()}
                    className={`border-2 border-dashed rounded-xl p-7 text-center cursor-pointer transition-all ${
                      isDraggingCsv
                        ? 'border-[#0b57d0] bg-blue-50/70'
                        : 'border-slate-300 hover:border-[#0b57d0] hover:bg-slate-50/80'
                    }`}
                  >
                    <div className="w-12 h-12 rounded-full bg-[#e8f0fe] text-[#0b57d0] mx-auto flex items-center justify-center mb-3">
                      <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
                      </svg>
                    </div>
                    <p className="text-sm font-semibold text-slate-800">
                      Click to upload CSV file or drag and drop
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      Auto-detects <code className="bg-slate-100 px-1 py-0.5 rounded text-slate-700">Email</code>, <code className="bg-slate-100 px-1 py-0.5 rounded text-slate-700">Name</code>, <code className="bg-slate-100 px-1 py-0.5 rounded text-slate-700">Company</code>, and any custom columns
                    </p>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        fileInputRef.current?.click();
                      }}
                      className="mt-4 inline-flex items-center gap-2 bg-[#0b57d0] hover:bg-[#0842a0] text-white text-xs font-semibold px-5 py-2.5 rounded-full shadow-sm cursor-pointer transition-colors"
                    >
                      Choose CSV File
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">
                      Import from Google Sheets Link
                    </h3>
                    <p className="text-xs text-slate-500 mt-1">
                      Paste your shared Google Sheet link below. Every column, email address, recipient name, and merge variable will be detected automatically.
                    </p>
                  </div>

                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Google Sheet URL
                      </label>
                      <input
                        type="url"
                        value={googleSheetUrl}
                        onChange={(e) => {
                          setGoogleSheetUrl(e.target.value);
                          if (sheetImportError) setSheetImportError(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleGoogleSheetImport();
                          }
                        }}
                        placeholder="https://docs.google.com/spreadsheets/d/.../edit?usp=sharing"
                        autoFocus
                        className="w-full px-3.5 py-2.5 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 text-slate-900 placeholder-slate-400"
                      />
                    </div>

                    <div className="rounded-xl bg-emerald-50/70 border border-emerald-200/80 p-3 text-[11px] text-emerald-900 space-y-1">
                      <div className="font-semibold text-emerald-950">Quick sharing check</div>
                      <p className="text-emerald-800 leading-relaxed">
                        In Google Sheets, click <strong>Share</strong> and set General access to <strong>Anyone with the link (Viewer)</strong>. Specific tabs (<code className="bg-white/80 px-1 rounded">#gid=...</code>) are supported automatically.
                      </p>
                    </div>

                    {sheetImportError && (
                      <div className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-700">
                        {sheetImportError}
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={isFetchingSheet || !googleSheetUrl.trim()}
                      onClick={() => handleGoogleSheetImport()}
                      className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white text-xs font-semibold shadow-sm transition-colors flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {isFetchingSheet ? (
                        <>
                          <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                          <span>Fetching and detecting columns...</span>
                        </>
                      ) : (
                        <span>Auto-Detect &amp; Open Mail Merge</span>
                      )}
                    </button>
                  </div>
                </>
              )}

              <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
                <button
                  type="button"
                  onClick={loadSampleDataset}
                  className="text-blue-600 hover:underline font-medium cursor-pointer"
                >
                  Load sample contacts (4)
                </button>
                <button
                  type="button"
                  onClick={() => setIsCsvPromptOpen(false)}
                  className="px-3 py-1.5 text-slate-600 hover:bg-slate-100 rounded-md cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* STEP 2: GMAIL FULL-SCREEN COMPOSE & ATTACHED CSV VIEW */}
      {isComposeOpen && (
        <>
          {isMaximized && !isMinimized && (
            <div className="fixed inset-0 bg-slate-950/35 backdrop-blur-[1px] z-40" />
          )}
          <div
            className={`fixed z-50 bg-white border border-slate-200 shadow-2xl flex flex-col overflow-hidden transition-all duration-150 ${
              isMaximized
                ? 'inset-3 sm:inset-5 w-auto h-auto rounded-2xl'
                : isMinimized
                ? 'bottom-0 right-8 w-80 h-10 rounded-t-xl overflow-hidden'
                : 'bottom-0 right-8 w-[640px] max-w-[calc(100vw-2rem)] h-[580px] max-h-[calc(100vh-4rem)] rounded-t-xl'
            }`}
          >
            {/* 1. Gmail Titlebar */}
            <div className="bg-slate-900 text-white px-4 py-3 flex items-center justify-between select-none shrink-0">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-xs text-slate-100">New Message</span>
              <span className="text-[11px] text-slate-300">&bull; Mail Merge</span>
              {csvFileName && (
                <span className="hidden sm:inline-flex items-center gap-1 ml-2 bg-slate-700/80 text-slate-200 text-[11px] px-2 py-0.5 rounded-full">
                  <span>{csvFileName}</span>
                  <span className="text-emerald-400 font-semibold">({recipients.length})</span>
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 text-slate-300">
              {/* Minimize */}
              <button
                type="button"
                onClick={() => setIsMinimized((prev) => !prev)}
                className="w-6 h-6 flex items-center justify-center hover:bg-slate-700/60 rounded text-sm leading-none cursor-pointer"
                title="Minimize"
              >
                &minus;
              </button>
              {/* Fullscreen / Restore */}
              <button
                type="button"
                onClick={() => {
                  setIsMaximized((prev) => !prev);
                  setIsMinimized(false);
                }}
                className="w-6 h-6 flex items-center justify-center hover:bg-slate-700/60 rounded text-xs cursor-pointer"
                title={isMaximized ? 'Exit Fullscreen' : 'Fullscreen'}
              >
                {isMaximized ? '⤡' : '⤢'}
              </button>
              {/* Close */}
              <button
                type="button"
                onClick={() => setIsComposeOpen(false)}
                className="w-6 h-6 flex items-center justify-center hover:bg-rose-600 hover:text-white rounded text-sm leading-none cursor-pointer"
                title="Close"
              >
                &times;
              </button>
            </div>
          </div>

          {!isMinimized && (
            <div className="flex-1 flex flex-col lg:flex-row overflow-hidden bg-white">
              {/* LEFT PANEL (Full-screen formatted CSV preview) */}
              {isMaximized && showCsvPreview && recipients.length > 0 && (
                <div className="lg:w-[28%] xl:w-[25%] min-w-[260px] border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/60 flex flex-col max-h-[30vh] lg:max-h-none overflow-hidden">
                  <div className="px-4 py-2.5 bg-slate-100/90 border-b border-slate-200 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-800 truncate flex items-center gap-1.5">
                        <svg className="w-3.5 h-3.5 text-emerald-600 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                        </svg>
                        <span className="truncate">{csvFileName || (activeSheetUrl ? 'Google Sheet' : 'Attached CSV')}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {recipients.length} valid recipient{recipients.length === 1 ? '' : 's'}
                        {detectedColumnsInfo ? ` · Email: ${detectedColumnsInfo.emailColumn}` : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {activeSheetUrl && (
                        <button
                          type="button"
                          disabled={isFetchingSheet}
                          onClick={() => handleGoogleSheetImport(activeSheetUrl)}
                          className="text-[11px] font-medium text-emerald-700 hover:text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-2 py-0.5 rounded transition-colors cursor-pointer"
                          title="Re-sync latest rows from Google Sheets"
                        >
                          {isFetchingSheet ? 'Syncing...' : 'Sync'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setSheetImportError(null);
                          setImportSourceTab(activeSheetUrl ? 'gsheet' : 'csv');
                          setIsCsvPromptOpen(true);
                        }}
                        className="text-[11px] font-medium text-blue-600 hover:underline cursor-pointer"
                      >
                        Change
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowCsvPreview(false)}
                        className="text-[11px] text-slate-500 hover:text-slate-800 px-1.5 py-0.5 rounded hover:bg-slate-200/70 cursor-pointer"
                        title="Hide Recipients Table"
                      >
                        Hide
                      </button>
                    </div>
                  </div>

                  {/* Formatted CSV Table */}
                  <div className="flex-1 overflow-auto bg-white">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                        <tr>
                          <th className="py-2 px-3 font-semibold w-10">#</th>
                          {csvHeaders.length > 0 ? (
                            csvHeaders.map((h) => (
                              <th key={h} className="py-2 px-3 font-semibold whitespace-nowrap">
                                {h}
                              </th>
                            ))
                          ) : (
                            <>
                              <th className="py-2 px-3 font-semibold">Email</th>
                              <th className="py-2 px-3 font-semibold">Name</th>
                            </>
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {recipients.map((rec, idx) => (
                          <tr key={`${rec.email}-${idx}`} className="even:bg-slate-50/40 hover:bg-blue-50/50 transition-colors">
                            <td className="py-2 px-3 text-slate-400 font-mono text-[11px]">{idx + 1}</td>
                            {csvHeaders.length > 0 ? (
                              csvHeaders.map((h, hIdx) => {
                                const normKey = normalizeHeaderTag(h, hIdx);
                                const legacyKey = h.toLowerCase().replace(/[^a-z0-9_]/g, '_');
                                const val = rec.custom_fields[normKey] ?? rec.custom_fields[legacyKey] ?? '';
                                return (
                                  <td key={h} className="py-2 px-3 text-slate-700 whitespace-nowrap max-w-[180px] truncate" title={val}>
                                    {val || <span className="text-slate-300">-</span>}
                                  </td>
                                );
                              })
                            ) : (
                              <>
                                <td className="py-2 px-3 text-slate-800 font-medium">{rec.email}</td>
                                <td className="py-2 px-3 text-slate-600">{rec.name}</td>
                              </>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* RIGHT PANEL (Mail Draft Composer) */}
              <div className="flex-1 flex flex-col overflow-hidden bg-white">
                {/* 2. Recipients / "To:" Row */}
                <div className="px-4 py-2 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-white">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-slate-500 w-8 select-none">To:</span>

                    {recipients.length > 0 ? (
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${
                            activeSheetUrl
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : 'bg-[#e0e7ff] text-[#3730a3] border border-[#c7d2fe]'
                          }`}
                        >
                          <span>{csvFileName || (activeSheetUrl ? 'Google Sheet' : 'CSV Recipients')}</span>
                          <span className="font-bold">({recipients.length} recipients)</span>
                          <button
                            type="button"
                            onClick={() => {
                              setRecipients([]);
                              setCsvHeaders([]);
                              setCsvFileName('');
                              setActiveSheetUrl(null);
                              setDetectedColumnsInfo(null);
                            }}
                            className="hover:text-rose-600 ml-1 cursor-pointer"
                            title="Remove recipients"
                            aria-label="Remove recipients"
                          >
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                            </svg>
                          </button>
                        </span>

                        {duplicateCount > 0 && (
                          <button
                            type="button"
                            onClick={deduplicateRecipients}
                            className="text-[11px] text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2 py-0.5 rounded transition-colors cursor-pointer"
                            title="Click to remove repeated emails"
                          >
                            Remove {duplicateCount} duplicates
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => {
                            setSheetImportError(null);
                            setImportSourceTab(activeSheetUrl ? 'gsheet' : 'csv');
                            setIsCsvPromptOpen(true);
                          }}
                          className="text-xs text-blue-600 hover:underline cursor-pointer"
                        >
                          Change Source
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 px-3 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md text-xs font-medium border border-slate-200 transition-colors cursor-pointer"
                        >
                          <svg className="w-3.5 h-3.5 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
                          </svg>
                          <span>Upload CSV</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSheetImportError(null);
                            setImportSourceTab('gsheet');
                            setIsCsvPromptOpen(true);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 rounded-md text-xs font-medium border border-emerald-200 transition-colors cursor-pointer"
                        >
                          <span>Google Sheet Link</span>
                        </button>
                        <button
                          type="button"
                          onClick={loadSampleDataset}
                          className="text-xs text-slate-500 hover:text-slate-800 underline cursor-pointer"
                        >
                          Load sample contacts (4)
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {!showCc && (
                      <button
                        type="button"
                        onClick={() => setShowCc(true)}
                        className="text-xs font-medium text-slate-500 hover:text-slate-900 hover:underline cursor-pointer"
                      >
                        Cc
                      </button>
                    )}
                    {!showBcc && (
                      <button
                        type="button"
                        onClick={() => setShowBcc(true)}
                        className="text-xs font-medium text-slate-500 hover:text-slate-900 hover:underline cursor-pointer"
                      >
                        Bcc
                      </button>
                    )}
                    {isMaximized && !showCsvPreview && recipients.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowCsvPreview(true)}
                        className="text-xs font-medium text-blue-600 hover:text-blue-800 hover:bg-blue-50 px-2.5 py-1 rounded-md border border-blue-200 transition-colors cursor-pointer"
                      >
                        Show CSV Table ({recipients.length})
                      </button>
                    )}
                  </div>
                </div>

                {/* Optional Cc Row */}
                {showCc && (
                  <div className="px-4 py-2 border-b border-slate-200 flex items-center gap-2 bg-white">
                    <span className="text-xs font-semibold text-slate-500 w-10 select-none shrink-0">Cc:</span>
                    <input
                      type="text"
                      value={ccEmails}
                      onChange={(e) => setCcEmails(e.target.value)}
                      placeholder="Comma-separated emails (e.g. lead@ecell.in, team@ecell.in)"
                      className="w-full text-xs text-slate-900 placeholder-slate-400 focus:outline-none bg-transparent"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setCcEmails('');
                        setShowCc(false);
                      }}
                      className="text-slate-400 hover:text-slate-700 text-sm leading-none cursor-pointer"
                      title="Remove Cc"
                    >
                      &times;
                    </button>
                  </div>
                )}

                {/* Optional Bcc Row */}
                {showBcc && (
                  <div className="px-4 py-2 border-b border-slate-200 flex items-center gap-2 bg-white">
                    <span className="text-xs font-semibold text-slate-500 w-10 select-none shrink-0">Bcc:</span>
                    <input
                      type="text"
                      value={bccEmails}
                      onChange={(e) => setBccEmails(e.target.value)}
                      placeholder="Comma-separated hidden BCC emails"
                      className="w-full text-xs text-slate-900 placeholder-slate-400 focus:outline-none bg-transparent"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setBccEmails('');
                        setShowBcc(false);
                      }}
                      className="text-slate-400 hover:text-slate-700 text-sm leading-none cursor-pointer"
                      title="Remove Bcc"
                    >
                      &times;
                    </button>
                  </div>
                )}

              {/* 3. Merge Fields Row */}
              {recipients.length > 0 && (
                <div className="px-4 py-2 bg-slate-50/70 border-b border-slate-200 flex items-center gap-1.5 flex-wrap text-xs">
                  <span className="text-[11px] font-semibold text-slate-500 mr-1">Insert Variable:</span>
                  {availableTags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => insertToken(tag)}
                      className="px-2.5 py-0.5 text-[11px] font-mono font-medium rounded-full bg-white text-indigo-700 border border-indigo-200/80 hover:bg-indigo-50 hover:border-indigo-300 transition-all active:scale-95 cursor-pointer"
                    >
                      +&#123;&#123;&nbsp;{tag}&nbsp;&#125;&#125;
                    </button>
                  ))}
                </div>
              )}

              {/* 4. Subject Line */}
              <div className="px-4 py-2.5 border-b border-slate-200 flex items-center gap-2 bg-white">
                <span className="text-xs font-semibold text-slate-500 w-14 select-none shrink-0">Subject:</span>
                <input
                  ref={subjectInputRef}
                  type="text"
                  value={subject}
                  onFocus={() => setActiveField('subject')}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Enter email subject..."
                  className="w-full text-sm font-medium text-slate-900 placeholder-slate-400 focus:outline-none bg-transparent"
                />
              </div>

              {/* 5. Message Body Canvas (Clean Visual Gmail Editor) */}
              <div className="flex-1 min-h-0 flex flex-col bg-white p-1">
                <GmailComposer
                  value={body}
                  onChange={setBody}
                  format="html"
                  placeholder="Write your email message here..."
                  onFocus={() => setActiveField('body')}
                  insertRef={insertTokenRef}
                />
              </div>

              {/* Attached Files Strip */}
              {attachments.length > 0 && (
                <div className="bg-slate-50 border-t border-slate-200 px-4 py-2 flex flex-wrap items-center gap-2">
                  {attachments.map((att, idx) => (
                    <span
                      key={`${att.filename}-${idx}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white border border-slate-200 text-xs text-slate-700 shadow-2xs"
                    >
                      <svg className="w-3.5 h-3.5 text-slate-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M18.375 12.739l-7.693 7.693a4.5 4.5 0 01-6.364-6.364l10.94-10.94A3 3 0 1119.5 7.372L8.552 18.32m.009-.01l-.01.01m5.699-9.941l-7.81 7.81a1.5 1.5 0 002.112 2.13" />
                      </svg>
                      <span className="max-w-[180px] truncate font-medium">{att.filename}</span>
                      <span className="text-[10px] text-slate-400">
                        ({att.size < 1024 * 1024
                          ? `${Math.max(1, Math.round(att.size / 1024))} KB`
                          : `${(att.size / (1024 * 1024)).toFixed(1)} MB`})
                      </span>
                      <button
                        type="button"
                        onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-slate-400 hover:text-rose-600 ml-0.5 cursor-pointer"
                        title="Remove attachment"
                      >
                        &times;
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {/* 6. Safe Delivery Schedule Estimate Banner */}
              {recipients.length > 0 && scheduleEstimate && (
                <div className="bg-emerald-50/80 border-t border-emerald-200 px-4 py-2 text-[11px] text-emerald-900 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="inline-block w-2 h-2 rounded-full bg-emerald-600 shrink-0" />
                    <span>
                      <strong className="font-semibold">Safe Delivery Plan:</strong>{' '}
                      {scheduleEstimate.queued_count > 0 ? (
                        <>
                          {scheduleEstimate.immediate_count > 0
                            ? `${scheduleEstimate.immediate_count} sent now, `
                            : ''}
                          <strong>{scheduleEstimate.queued_count}</strong> scheduled in office hours (
                          {scheduleEstimate.office_hours_label}, max {scheduleEstimate.daily_cap}/day)
                        </>
                      ) : (
                        <>All {scheduleEstimate.immediate_count} emails send now (5–12s delays)</>
                      )}
                    </span>
                  </div>
                  <div className="font-medium text-emerald-800">
                    Est. time: {scheduleEstimate.estimated_duration_label}
                    {scheduleEstimate.estimated_completion_label && scheduleEstimate.queued_count > 0
                      ? ` • Finishes ${scheduleEstimate.estimated_completion_label}`
                      : ''}
                  </div>
                </div>
              )}

              {/* 7. Gmail Bottom Bar */}
              <div className="bg-white border-t border-slate-200 px-4 py-3 flex items-center justify-between select-none">
                <div className="flex items-center gap-3">
                  {/* Send & Schedule Split Button */}
                  <div className="relative inline-flex rounded-full shadow-xs" ref={sendMenuRef}>
                    <button
                      type="button"
                      disabled={isSending}
                      onClick={handleSend}
                      className="bg-[#0b57d0] hover:bg-[#0842a0] disabled:bg-slate-300 text-white px-5 py-2 rounded-l-full font-semibold text-xs transition-colors flex items-center gap-1.5 cursor-pointer"
                    >
                      {isSending ? (
                        <>
                          <span className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                          <span>Sending...</span>
                        </>
                      ) : (
                        <span>Send Mail Merge ({recipients.length})</span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowSendMenu((prev) => !prev)}
                      className="bg-[#0b57d0] hover:bg-[#0842a0] text-white px-2.5 py-2 rounded-r-full border-l border-blue-400 text-xs transition-colors cursor-pointer"
                      title="More send options"
                    >
                      &#9662;
                    </button>

                    {showSendMenu && (
                      <div className="absolute bottom-10 left-0 w-52 bg-white rounded-xl shadow-xl border border-slate-200 py-1.5 z-50 text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            setShowSendMenu(false);
                            setShowScheduleModal(true);
                          }}
                          className="w-full px-3.5 py-2 text-left text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 font-medium cursor-pointer"
                        >
                          <svg className="w-4 h-4 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
                          </svg>
                          <span>Schedule send</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowSendMenu(false);
                            setShowTestModal(true);
                          }}
                          className="w-full px-3.5 py-2 text-left text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 font-medium cursor-pointer"
                        >
                          <svg className="w-4 h-4 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 6.75v10.5a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25m19.5 0v.243a2.25 2.25 0 01-1.07 1.916l-7.5 4.615a2.25 2.25 0 01-2.36 0L3.32 8.91a2.25 2.25 0 01-1.07-1.916V6.75" />
                          </svg>
                          <span>Send test email</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Tracking Badge */}
                  <div className="flex items-center gap-1 text-[11px] text-slate-500 font-medium">
                    <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                    <span>Delivery Tracking Active</span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {/* Attach File Button */}
                  <input
                    ref={attachmentInputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(e) => handleAttachmentFiles(e.target.files)}
                  />
                  <button
                    type="button"
                    onClick={() => attachmentInputRef.current?.click()}
                    title="Attach files (PDF, images, docs up to 15 MB total)"
                    className={`p-1.5 rounded transition-colors cursor-pointer flex items-center gap-1 ${
                      attachments.length > 0
                        ? 'text-[#0b57d0] bg-blue-50 hover:bg-blue-100'
                        : 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'
                    }`}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M18.375 12.739l-7.693 7.693a4.5 4.5 0 01-6.364-6.364l10.94-10.94A3 3 0 1119.5 7.372L8.552 18.32m.009-.01l-.01.01m5.699-9.941l-7.81 7.81a1.5 1.5 0 002.112 2.13" />
                    </svg>
                    {attachments.length > 0 && (
                      <span className="text-[11px] font-semibold">{attachments.length}</span>
                    )}
                  </button>

                  {/* Gmail Signature Pen Button & Menu */}
                  <div className="relative" ref={signatureMenuRef}>
                    <button
                      type="button"
                      onClick={() => setShowSignatureMenu((prev) => !prev)}
                      className={`p-1.5 rounded transition-colors cursor-pointer ${
                        activeSignatureId
                          ? 'text-[#0b57d0] bg-blue-50 hover:bg-blue-100'
                          : 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'
                      }`}
                      title="Insert signature"
                    >
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.9}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L6.832 19.82a4.5 4.5 0 01-1.897 1.13l-2.685.8.8-2.685a4.5 4.5 0 011.13-1.897L16.863 4.487zm0 0L19.5 7.125" />
                      </svg>
                    </button>

                    {showSignatureMenu && (
                      <div className="absolute bottom-9 right-0 w-56 bg-white rounded-xl shadow-xl border border-slate-200 py-1.5 z-50 text-xs">
                        <button
                          type="button"
                          onClick={() => applySignature(null)}
                          className="w-full px-3.5 py-2 text-left text-slate-700 hover:bg-slate-50 flex items-center justify-between cursor-pointer"
                        >
                          <span>No signature</span>
                          {!activeSignatureId && <span className="text-[#0b57d0] font-bold">&#10003;</span>}
                        </button>

                        {signatures.map((sig) => (
                          <div key={sig.id} className="flex items-center justify-between hover:bg-slate-50 pr-2">
                            <button
                              type="button"
                              onClick={() => applySignature(sig.id)}
                              className="flex-1 px-3.5 py-2 text-left text-slate-700 flex items-center gap-2 truncate cursor-pointer"
                            >
                              {activeSignatureId === sig.id && (
                                <span className="text-[#0b57d0] font-bold shrink-0">&#10003;</span>
                              )}
                              <span className="truncate font-medium">{sig.name}</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openSignatureManager(sig);
                              }}
                              className="text-[11px] text-slate-400 hover:text-slate-700 px-1.5 py-0.5 rounded cursor-pointer"
                              title="Edit signature"
                            >
                              Edit
                            </button>
                          </div>
                        ))}

                        <div className="my-1 border-t border-slate-100" />
                        <button
                          type="button"
                          onClick={() => openSignatureManager()}
                          className="w-full px-3.5 py-2 text-left text-[#0b57d0] hover:bg-blue-50/60 font-medium cursor-pointer"
                        >
                          + Manage signatures...
                        </button>
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowTestModal(true)}
                    className="text-xs text-slate-600 hover:text-slate-900 underline font-medium cursor-pointer"
                  >
                    Send Test
                  </button>

                  {/* Trash / Discard Draft */}
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm('Discard this draft?')) {
                        setSubject('');
                        setBody('');
                        setRecipients([]);
                        setCsvHeaders([]);
                        setCsvFileName('');
                        setIsComposeOpen(false);
                      }
                    }}
                    className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded transition-colors"
                    title="Discard draft"
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                    </svg>
                  </button>
                </div>
              </div>
              </div>
            </div>
          )}
          </div>
        </>
      )}

      {/* Schedule Send Modal (Gmail Style) */}
      {showScheduleModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-sm w-full overflow-hidden border border-slate-200">
            <div className="bg-slate-900 text-white px-5 py-3.5 flex items-center justify-between">
              <h3 className="text-sm font-semibold">Schedule send</h3>
              <button
                type="button"
                onClick={() => setShowScheduleModal(false)}
                className="text-slate-300 hover:text-white text-lg leading-none cursor-pointer"
              >
                &times;
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Quick options
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
                    d.setHours(9, 0, 0, 0);
                    setScheduleDateTime(new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16));
                  }}
                  className="w-full px-3 py-2 text-left text-xs rounded-lg border border-slate-200 hover:bg-slate-50 flex items-center justify-between cursor-pointer"
                >
                  <span className="font-medium text-slate-800">Tomorrow morning</span>
                  <span className="text-slate-500">9:00 AM</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
                    d.setHours(14, 0, 0, 0);
                    setScheduleDateTime(new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16));
                  }}
                  className="w-full px-3 py-2 text-left text-xs rounded-lg border border-slate-200 hover:bg-slate-50 flex items-center justify-between cursor-pointer"
                >
                  <span className="font-medium text-slate-800">Tomorrow afternoon</span>
                  <span className="text-slate-500">2:00 PM</span>
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Pick date &amp; time
                </label>
                <input
                  type="datetime-local"
                  value={scheduleDateTime}
                  onChange={(e) => setScheduleDateTime(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-1 focus:ring-slate-900"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowScheduleModal(false)}
                  className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 rounded-md cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSending}
                  onClick={handleScheduleSend}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-[#0b57d0] hover:bg-[#0842a0] rounded-full shadow-xs cursor-pointer"
                >
                  {isSending ? 'Scheduling...' : 'Schedule send'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Manage Signatures Modal (Gmail Style) */}
      {showSignatureModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full overflow-hidden border border-slate-200">
            <div className="bg-slate-900 text-white px-5 py-3.5 flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {editingSigId ? 'Edit Signature' : 'Create Signature'}
              </h3>
              <button
                type="button"
                onClick={() => setShowSignatureModal(false)}
                className="text-slate-300 hover:text-white text-lg leading-none cursor-pointer"
              >
                &times;
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Signature Name
                </label>
                <input
                  type="text"
                  value={sigNameInput}
                  onChange={(e) => setSigNameInput(e.target.value)}
                  placeholder="e.g. E-Cell Official Signature"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-1 focus:ring-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Signature Content (supports text, links &amp; images)
                </label>
                <SignatureEditor value={sigContentInput} onChange={setSigContentInput} />
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                {editingSigId ? (
                  <button
                    type="button"
                    onClick={() => {
                      const remaining = signatures.filter((s) => s.id !== editingSigId);
                      persistSignatures(remaining);
                      if (activeSignatureId === editingSigId) {
                        applySignature(null);
                      }
                      setShowSignatureModal(false);
                    }}
                    className="text-xs text-rose-600 hover:underline font-medium cursor-pointer"
                  >
                    Delete signature
                  </button>
                ) : (
                  <span />
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowSignatureModal(false)}
                    className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 rounded-md cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveSignature}
                    className="px-4 py-1.5 text-xs font-semibold text-white bg-[#0b57d0] hover:bg-[#0842a0] rounded-full shadow-xs cursor-pointer"
                  >
                    Save &amp; Insert
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Test Email Modal */}
      {showTestModal && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <h3 className="text-sm font-semibold text-slate-800">Send Test Email</h3>
              <button
                type="button"
                onClick={() => setShowTestModal(false)}
                className="text-slate-400 hover:text-slate-600 text-lg leading-none"
              >
                &times;
              </button>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-600">Send test to:</label>
              <input
                type="email"
                value={testEmailAddress}
                onChange={(e) => setTestEmailAddress(e.target.value)}
                placeholder="your-email@example.com"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
              />
              <p className="text-[11px] text-slate-400">
                Sends a personalized test email using the first contact row data.
              </p>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowTestModal(false)}
                className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 rounded"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSending}
                onClick={handleSendTest}
                className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded shadow-xs"
              >
                {isSending ? 'Sending...' : 'Send Test Now'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Gmail Style Toast at bottom-left */}
      {toast && (
        <div className="fixed bottom-6 left-6 z-50 bg-[#202124] text-white px-4 py-3 rounded-lg shadow-xl text-xs flex items-center gap-3 animate-fade-in">
          <span>{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-white font-bold"
          >
            &times;
          </button>
        </div>
      )}
    </div>
  );
}
