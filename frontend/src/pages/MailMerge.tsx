import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { escapeHtml, sanitizeHtml } from '../utils/sanitize';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  listCampaigns,
  listTemplates,
  executeMailMerge,
  sendTestMailMerge,
  deleteCampaign,
  getMailMergeEstimate,
  fetchGoogleSheet,
  parseTabularFile,
  previewMailMerge,
  analyzeSpamRisk,
  verifyRecipients,
  listMailMergeDrafts,
  createMailMergeDraft,
  updateMailMergeDraft,
  deleteMailMergeDraft,
  listInboxReplies,
  getInboxReplyThread,
  sendInboxQuickReply,
  patchContact,
  semanticWorkspaceSearch,
} from '../api';
import type {
  InboxReplyItem,
  InboxThreadResponse,
  MailMergeDraftItem,
  MailMergeDraftPayload,
  MailMergeFollowUpStep,
  SpamAnalysisResponse,
  Stage,
  Template,
  VerifyRecipientsResponse,
} from '../types';
import { useAuth } from '../context/AuthContext';
import GmailComposer from '../components/GmailComposer';
import SignatureEditor from '../components/SignatureEditor';
import StatCard from '../components/StatCard';
import Modal from '../components/Modal';
import { formatDate, formatDateTime } from '../utils/date';
import {
  buildMailboxCollections,
  isItemInSet,
  readStringListStorage,
  type MailboxEntry,
  type MailboxFolderKey,
} from '../utils/mailboxes';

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

const DEFAULT_BODY_HTML = '<p>Hello,</p><p><br/></p>';

const SPINTAX_PRESETS: Array<{ label: string; expr: string }> = [
  { label: 'Greeting', expr: '{Hi|Hello|Greetings}' },
  {
    label: 'E-Cell Intro',
    expr: '{Quick question|Connecting from E-Cell IIT Kharagpur|Reaching out from IIT Kharagpur}',
  },
  {
    label: 'Call CTA',
    expr: '{Would you be open to a quick 10-minute chat this week?|Happy to share a concise 2-page brief if helpful.}',
  },
  { label: 'Sign-off', expr: '{Warm regards|Best regards|Thanks}' },
];

const FOLLOW_UP_PRESETS: Array<{ label: string; delay: number; body: string }> = [
  {
    label: 'Gentle 3-Day Bump',
    delay: 3,
    body: '<p>Hi {{ name | default("there") }},</p><p>Bumping this to the top of your inbox in case my previous note got buried. Let me know if you would be open to a quick 10-minute chat this week.</p><p>Warm regards,<br/>Entrepreneurship Cell, IIT Kharagpur</p>',
  },
  {
    label: 'Quick Check-in',
    delay: 4,
    body: '<p>Hi {{ name | default("there") }},</p><p>Following up quickly from Entrepreneurship Cell, IIT Kharagpur. Happy to share a short 2-page brief or connect you with our student coordinators whenever convenient.</p><p>Best,<br/>Entrepreneurship Cell, IIT Kharagpur</p>',
  },
  {
    label: 'Polite Closing Loop',
    delay: 5,
    body: '<p>Hi {{ name | default("there") }},</p><p>I do not want to crowd your inbox, so this will be my last follow-up for now. If timelines line up later, feel free to reply to this thread anytime.</p><p>Thanks,<br/>Entrepreneurship Cell, IIT Kharagpur</p>',
  },
];

const FOLDER_TITLES: Record<MailboxFolderKey, string> = {
  all: 'Mail Merge Workspace',
  inbox: 'Inbox',
  starred: 'Starred Mails',
  sent: 'Sent Mails',
  drafts: 'Drafts',
  scheduled: 'Scheduled Mails',
  spam: 'Bounces & Spam',
  trash: 'Trash',
};

const FOLDER_SUBTITLES: Record<MailboxFolderKey, string> = {
  all: 'Import contacts from a CSV file or live Google Sheet link, personalize merge fields, and track every reply',
  inbox: 'Incoming replies detected from recipients across your outreach campaigns',
  starred: 'Important outreach batches, replies, and drafts you have starred',
  sent: 'Completed and active mail merges with delivered emails',
  drafts: 'Unsent mail merge drafts saved automatically as you compose',
  scheduled: 'Queued mail merges scheduled for upcoming delivery windows',
  spam: 'Outreach batches with bounced addresses or SMTP delivery failures',
  trash: 'Items moved to Trash — restore them anytime or delete permanently',
};

const emitStorageUpdate = () => {
  window.dispatchEvent(new CustomEvent('mailmerge-storage-updated'));
};

function stripSignatureBlocks(html: string): string {
  if (!html) return '';
  if (typeof document === 'undefined') {
    return html
      .replace(/<div[^>]*data-signature=["']true["'][^>]*>[\s\S]*?<\/div>/gi, '')
      .trimEnd();
  }
  const container = document.createElement('div');
  container.innerHTML = html;
  container.querySelectorAll('[data-signature="true"]').forEach((node) => node.remove());
  return container.innerHTML.trimEnd();
}

function hasSignatureBlock(html: string): boolean {
  if (!html) return false;
  if (typeof document === 'undefined') {
    return /data-signature=["']true["']/i.test(html);
  }
  const container = document.createElement('div');
  container.innerHTML = html;
  return container.querySelector('[data-signature="true"]') !== null;
}

function detectSignatureIdInHtml(html: string): string | null {
  if (!html || typeof document === 'undefined') return null;
  const container = document.createElement('div');
  container.innerHTML = html;
  const el = container.querySelector('[data-signature="true"]');
  if (!el) return null;
  return el.getAttribute('data-signature-id') || null;
}

function attachSignatureBlock(html: string, sig: EmailSignature | null | undefined): string {
  const base = stripSignatureBlocks(html);
  if (!sig || !sig.content.trim()) return base;
  return `${base}<div data-signature="true" data-signature-id="${sig.id}" style="margin-top:16px;">${sig.content}</div>`;
}

function readStoredDefaultSignature(): { list: EmailSignature[]; defaultSig: EmailSignature | null } {
  try {
    const saved = localStorage.getItem('mailmerge_signatures');
    const list: EmailSignature[] = saved ? JSON.parse(saved) : DEFAULT_SIGNATURES;
    const defId = localStorage.getItem('mailmerge_default_signature_id');
    const defaultSig = defId ? list.find((s) => s.id === defId) || null : null;
    return { list, defaultSig };
  } catch {
    return { list: DEFAULT_SIGNATURES, defaultSig: null };
  }
}

function stripSignatureAndHtml(html: string): string {
  if (!html) return '';
  const withoutSig = stripSignatureBlocks(html);
  return withoutSig
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasMeaningfulDraftContent(params: {
  subject: string;
  body: string;
  recipientsCount: number;
  cc: string;
  bcc: string;
  attachmentsCount: number;
}): boolean {
  if (params.subject.trim().length > 0) return true;
  if (params.recipientsCount > 0) return true;
  if (params.cc.trim().length > 0 || params.bcc.trim().length > 0) return true;
  if (params.attachmentsCount > 0) return true;
  const plainBody = stripSignatureAndHtml(params.body);
  return plainBody.length > 0 && plainBody.toLowerCase() !== 'hello,';
}

export default function MailMerge() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawFolder = searchParams.get('folder') || 'all';
  const activeFolder: MailboxFolderKey = (
    ['all', 'inbox', 'starred', 'sent', 'drafts', 'scheduled', 'spam', 'trash'].includes(
      rawFolder,
    )
      ? rawFolder
      : 'all'
  ) as MailboxFolderKey;
  const urlQuery = searchParams.get('q') || '';
  const queryClient = useQueryClient();

  const [localSearch, setLocalSearch] = useState(urlQuery);
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'paused'>('all');
  const [selectedReply, setSelectedReply] = useState<InboxReplyItem | null>(null);
  const [quickReplyBody, setQuickReplyBody] = useState('');
  const [isSendingQuickReply, setIsSendingQuickReply] = useState(false);
  const [isUpdatingReplyStage, setIsUpdatingReplyStage] = useState(false);

  useEffect(() => {
    setLocalSearch(urlQuery);
  }, [urlQuery]);

  // Reset status filter whenever switching mailbox sections so stale filters never hide rows
  useEffect(() => {
    setStatusFilter('all');
  }, [activeFolder]);

  // Starred, Trashed & Permanently Dismissed Reply keys
  const [starredIds, setStarredIds] = useState<string[]>(() =>
    readStringListStorage('mailmerge_starred_ids'),
  );
  const [trashedIds, setTrashedIds] = useState<string[]>(() =>
    readStringListStorage('mailmerge_trashed_ids'),
  );
  const [dismissedReplyIds, setDismissedReplyIds] = useState<string[]>(() =>
    readStringListStorage('mailmerge_dismissed_reply_ids'),
  );

  const persistListStorage = (
    key: string,
    next: string[],
    setter: React.Dispatch<React.SetStateAction<string[]>>,
  ) => {
    setter(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      emitStorageUpdate();
    } catch {
      // ignore storage errors
    }
  };

  const toggleStarEntry = (e: React.MouseEvent, entry: MailboxEntry) => {
    e.stopPropagation();
    const currentlyStarred = isItemInSet(starredIds, entry);
    const next = currentlyStarred
      ? starredIds.filter((k) => k !== entry.itemKey && k !== entry.legacyKey)
      : [...starredIds, entry.itemKey];
    persistListStorage('mailmerge_starred_ids', next, setStarredIds);
  };

  const moveEntryToTrash = (e: React.MouseEvent, entry: MailboxEntry, label: string) => {
    e.stopPropagation();
    if (isItemInSet(trashedIds, entry)) return;
    const next = [...trashedIds, entry.itemKey];
    persistListStorage('mailmerge_trashed_ids', next, setTrashedIds);
    showToastMessage(`Moved "${label}" to Trash`, 'info');
  };

  const restoreEntryFromTrash = (e: React.MouseEvent, entry: MailboxEntry, label: string) => {
    e.stopPropagation();
    const next = trashedIds.filter((k) => k !== entry.itemKey && k !== entry.legacyKey);
    persistListStorage('mailmerge_trashed_ids', next, setTrashedIds);
    showToastMessage(`Restored "${label}"`, 'success');
  };

  const deleteEntryPermanently = async (
    e: React.MouseEvent,
    entry: MailboxEntry,
    label: string,
  ) => {
    e.stopPropagation();
    if (!window.confirm(`Permanently delete "${label}"? This cannot be undone.`)) {
      return;
    }
    try {
      if (entry.kind === 'campaign') {
        await deleteCampaign(entry.campaign.id);
        queryClient.invalidateQueries({ queryKey: ['campaigns'] });
        queryClient.invalidateQueries({ queryKey: ['analytics'] });
      } else if (entry.kind === 'merge_draft') {
        await deleteMailMergeDraft(entry.draft.id);
        if (draftIdRef.current === entry.draft.id) {
          draftIdRef.current = null;
          setActiveDraftId(null);
        }
        queryClient.invalidateQueries({ queryKey: ['mail-merge-drafts'] });
      } else if (entry.kind === 'reply') {
        const nextDismissed = [...dismissedReplyIds, entry.itemKey];
        persistListStorage(
          'mailmerge_dismissed_reply_ids',
          nextDismissed,
          setDismissedReplyIds,
        );
      }
      const nextTrashed = trashedIds.filter(
        (k) => k !== entry.itemKey && k !== entry.legacyKey,
      );
      persistListStorage('mailmerge_trashed_ids', nextTrashed, setTrashedIds);
      const nextStarred = starredIds.filter(
        (k) => k !== entry.itemKey && k !== entry.legacyKey,
      );
      persistListStorage('mailmerge_starred_ids', nextStarred, setStarredIds);
      showToastMessage(`Permanently deleted "${label}"`, 'info');
    } catch (err: any) {
      const msg = err?.response?.data?.detail || err?.message || 'Failed to delete';
      showToastMessage(`Delete failed: ${msg}`, 'error');
    }
  };

  // Compose Window & Draft Tracking State
  const [isComposeOpen, setIsComposeOpen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(true);
  const [isMinimized, setIsMinimized] = useState(false);
  const [mobileComposeTab, setMobileComposeTab] = useState<
    'compose' | 'recipients' | 'preview'
  >('compose');
  const [showDesktopPreview, setShowDesktopPreview] = useState(false);
  const [previewIdx, setPreviewIdx] = useState(0);

  const [activeDraftId, setActiveDraftId] = useState<number | null>(null);
  const draftIdRef = useRef<number | null>(null);
  const saveChainRef = useRef<Promise<number | null>>(Promise.resolve(null));
  const [draftSaveState, setDraftSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');

  // Pre-flight Spam & Recipient Verification State
  const [spamResult, setSpamResult] = useState<SpamAnalysisResponse | null>(null);
  const [verifyResult, setVerifyResult] = useState<VerifyRecipientsResponse | null>(null);
  const [isRunningCheck, setIsRunningCheck] = useState(false);

  // Step 1: CSV / Google Sheet Import Prompt Modal State
  const [isCsvPromptOpen, setIsCsvPromptOpen] = useState(false);
  const [isDraggingCsv, setIsDraggingCsv] = useState(false);
  const [importSourceTab, setImportSourceTab] = useState<'csv' | 'gsheet'>('csv');
  const [googleSheetUrl, setGoogleSheetUrl] = useState('');
  const [activeSheetUrl, setActiveSheetUrl] = useState<string | null>(null);
  const [sheetSyncEnabled, setSheetSyncEnabled] = useState<boolean>(false);
  const [isFetchingSheet, setIsFetchingSheet] = useState(false);
  const [sheetImportError, setSheetImportError] = useState<string | null>(null);
  const [detectedColumnsInfo, setDetectedColumnsInfo] = useState<{
    emailColumn: string;
    nameColumn?: string | null;
  } | null>(null);

  // Recipients & Tabular Data
  const [csvFileName, setCsvFileName] = useState<string>('');
  const [csvHeaders, setCsvHeaders] = useState<string[]>([]);
  const [sourceRawRows, setSourceRawRows] = useState<string[][]>([]);
  const [recipients, setRecipients] = useState<RecipientRow[]>([]);
  const [availableTags, setAvailableTags] = useState<string[]>(['name', 'email']);
  const [showCsvPreview, setShowCsvPreview] = useState(true);
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  const [ccEmails, setCcEmails] = useState('');
  const [bccEmails, setBccEmails] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Email Content & Multi-Step Automated Follow-Up Sequence
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState(DEFAULT_BODY_HTML);
  const [followUps, setFollowUps] = useState<MailMergeFollowUpStep[]>([]);
  const [activeStepTab, setActiveStepTab] = useState<number>(0);

  const [activeField, setActiveField] = useState<'subject' | 'body'>('body');
  const [helperDrawer, setHelperDrawer] = useState<
    'none' | 'fallback' | 'spintax' | 'templates'
  >('none');
  const [templateCatFilter, setTemplateCatFilter] = useState<string>('All');
  const [fallbackTagKey, setFallbackTagKey] = useState<string>('name');
  const [fallbackDefaultVal, setFallbackDefaultVal] = useState<string>('there');
  const [customSpintaxInput, setCustomSpintaxInput] = useState<string>(
    'Quick question | Connecting from E-Cell IIT Kharagpur',
  );
  const subjectInputRef = useRef<HTMLInputElement>(null);
  const followUpSubjectInputRef = useRef<HTMLInputElement>(null);
  const subjectPickerRef = useRef<HTMLDivElement>(null);
  const [showSubjectColPicker, setShowSubjectColPicker] = useState(false);
  const insertTokenRef = useRef<((tag: string) => void) | null>(null);

  // Signature State
  const [signatures, setSignatures] = useState<EmailSignature[]>(
    () => readStoredDefaultSignature().list,
  );
  const [activeSignatureId, setActiveSignatureId] = useState<string | null>(
    () => readStoredDefaultSignature().defaultSig?.id ?? null,
  );
  const [showSignatureMenu, setShowSignatureMenu] = useState(false);
  const [showSignatureModal, setShowSignatureModal] = useState(false);
  const [editingSigId, setEditingSigId] = useState<string | null>(null);
  const [sigNameInput, setSigNameInput] = useState('');
  const [sigContentInput, setSigContentInput] = useState('');
  const signatureMenuRef = useRef<HTMLDivElement>(null);

  const ensureActiveSignatureOnHtml = useCallback(
    (html: string): string => {
      if (!activeSignatureId) return html;
      if (hasSignatureBlock(html)) return html;
      const sig = signatures.find((s) => s.id === activeSignatureId);
      return sig ? attachSignatureBlock(html, sig) : html;
    },
    [activeSignatureId, signatures],
  );

  // Sending, Schedule Send & Toast State
  const [isSending, setIsSending] = useState(false);
  const sendingRef = useRef(false);
  const [toast, setToast] = useState<{
    message: string;
    type: 'info' | 'success' | 'error';
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToastMessage = useCallback(
    (
      message: string,
      type: 'info' | 'success' | 'error' = 'info',
      duration = 5000,
    ) => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      setToast({ message, type });
      toastTimerRef.current = window.setTimeout(() => setToast(null), duration);
    },
    [],
  );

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

  // Fetch Campaigns, Saved Mail Merge Drafts, and Inbox Replies
  const { data: campaigns = [], isLoading: isCampaignsLoading } = useQuery({
    queryKey: ['campaigns'],
    queryFn: listCampaigns,
    refetchInterval: 20000,
  });

  const { data: savedDrafts = [], isLoading: isDraftsLoading } = useQuery({
    queryKey: ['mail-merge-drafts'],
    queryFn: listMailMergeDrafts,
    refetchInterval: 20000,
  });

  const { data: reusableTemplates = [] } = useQuery<Template[]>({
    queryKey: ['templates'],
    queryFn: listTemplates,
  });

  const { data: inboxReplies = [], isLoading: isInboxLoading } = useQuery({
    queryKey: ['mail-merge-inbox'],
    queryFn: listInboxReplies,
    refetchInterval: 25000,
  });

  const {
    data: replyThread,
    isLoading: isThreadLoading,
    refetch: refetchReplyThread,
  } = useQuery<InboxThreadResponse>({
    queryKey: ['inbox-reply-thread', selectedReply?.event_id],
    queryFn: () => getInboxReplyThread(selectedReply!.event_id),
    enabled: Boolean(selectedReply?.event_id),
  });

  const threadScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (replyThread && threadScrollRef.current) {
      threadScrollRef.current.scrollTop = threadScrollRef.current.scrollHeight;
    }
  }, [replyThread?.messages.length, selectedReply?.event_id]);

  const handleTagReplyContactStage = async (nextStage: Stage) => {
    const cid = replyThread?.contact.id ?? selectedReply?.contact_id;
    if (!cid) return;
    setIsUpdatingReplyStage(true);
    try {
      await patchContact(cid, { stage: nextStage });
      setSelectedReply((prev) => (prev ? { ...prev, contact_stage: nextStage } : prev));
      queryClient.invalidateQueries({ queryKey: ['mail-merge-inbox'] });
      queryClient.invalidateQueries({ queryKey: ['inbox-reply-thread', selectedReply?.event_id] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      showToastMessage(`Tagged contact as "${nextStage}"`, 'success', 3500);
    } catch (err: any) {
      showToastMessage(err?.response?.data?.detail || 'Failed to update contact stage', 'error');
    } finally {
      setIsUpdatingReplyStage(false);
    }
  };

  const handleSendQuickReply = async (stageOverride?: Stage) => {
    if (!selectedReply) return;
    const trimmed = quickReplyBody.trim();
    if (!trimmed) {
      showToastMessage('Please write a reply message first.', 'error');
      return;
    }
    setIsSendingQuickReply(true);
    try {
      let outboundReplyHtml = trimmed;
      try {
        const replySigId = localStorage.getItem('mailmerge_reply_signature_id');
        if (replySigId) {
          const { list } = readStoredDefaultSignature();
          const replySig = list.find((s) => s.id === replySigId);
          if (replySig && !hasSignatureBlock(outboundReplyHtml)) {
            outboundReplyHtml = attachSignatureBlock(
              `<p>${escapeHtml(outboundReplyHtml).replace(/\n/g, '<br/>')}</p>`,
              replySig,
            );
          }
        }
      } catch {
        // ignore storage read error
      }
      const res = await sendInboxQuickReply(selectedReply.event_id, {
        body: outboundReplyHtml,
        format: 'html',
        stage: stageOverride,
      });
      setQuickReplyBody('');
      if (res.contact_stage) {
        setSelectedReply((prev) =>
          prev ? { ...prev, contact_stage: res.contact_stage } : prev,
        );
      }
      await refetchReplyThread();
      queryClient.invalidateQueries({ queryKey: ['mail-merge-inbox'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      showToastMessage(
        stageOverride
          ? `Sent reply to ${res.sent_to} and tagged "${stageOverride}"`
          : `Sent threaded reply to ${res.sent_to}`,
        'success',
        4500,
      );
    } catch (err: any) {
      showToastMessage(
        err?.response?.data?.detail || err?.message || 'Failed to send reply',
        'error',
      );
    } finally {
      setIsSendingQuickReply(false);
    }
  };

  // One-time migration of any legacy localStorage 'mailmerge_unsent_draft' into backend Drafts
  useEffect(() => {
    try {
      const legacyRaw = localStorage.getItem('mailmerge_unsent_draft');
      if (!legacyRaw) return;
      localStorage.removeItem('mailmerge_unsent_draft');
      emitStorageUpdate();
      const snap = JSON.parse(legacyRaw);
      const recips = Array.isArray(snap?.recipients) ? snap.recipients : [];
      if (
        hasMeaningfulDraftContent({
          subject: snap?.subject || '',
          body: snap?.body || '',
          recipientsCount: recips.length || Number(snap?.recipientsCount || 0),
          cc: snap?.ccEmails || '',
          bcc: snap?.bccEmails || '',
          attachmentsCount: 0,
        })
      ) {
        createMailMergeDraft({
          subject: snap.subject || '',
          body: snap.body || DEFAULT_BODY_HTML,
          cc: snap.ccEmails || null,
          bcc: snap.bccEmails || null,
          source_name: snap.csvFileName || null,
          sheet_url: snap.activeSheetUrl || null,
          headers: Array.isArray(snap.csvHeaders) ? snap.csvHeaders : [],
          recipients: recips,
          available_tags: Array.isArray(snap.availableTags)
            ? snap.availableTags
            : ['name', 'email'],
        })
          .then(() => {
            queryClient.invalidateQueries({ queryKey: ['mail-merge-drafts'] });
          })
          .catch(() => {
            // ignore migration error
          });
      }
    } catch {
      // ignore
    }
  }, [queryClient]);

  // Reset composer state cleanly when starting a brand-new mail merge
  const prepareFreshDraftSession = useCallback(() => {
    const { list, defaultSig } = readStoredDefaultSignature();
    setSignatures(list);
    draftIdRef.current = null;
    setActiveDraftId(null);
    setDraftSaveState('idle');
    setSubject('');
    setActiveSignatureId(defaultSig ? defaultSig.id : null);
    setBody(defaultSig ? attachSignatureBlock(DEFAULT_BODY_HTML, defaultSig) : DEFAULT_BODY_HTML);
    setFollowUps([]);
    setActiveStepTab(0);
    setCcEmails('');
    setBccEmails('');
    setShowCc(false);
    setShowBcc(false);
    setCsvFileName('');
    setCsvHeaders([]);
    setSourceRawRows([]);
    setRecipients([]);
    setAvailableTags(['name', 'email']);
    setActiveSheetUrl(null);
    setSheetSyncEnabled(false);
    setGoogleSheetUrl('');
    setDetectedColumnsInfo(null);
    setAttachments([]);
    setSpamResult(null);
    setVerifyResult(null);
    setPreviewIdx(0);
    setMobileComposeTab('compose');
  }, []);

  // Pick up any template launched via "Use Sequence in Mail Merge" from /templates
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('mailmerge_preload_template');
      if (!raw) return;
      sessionStorage.removeItem('mailmerge_preload_template');
      const tpl = JSON.parse(raw);
      prepareFreshDraftSession();
      const { defaultSig } = readStoredDefaultSignature();
      setSubject(tpl.subject || '');
      const initialTplBody = tpl.body || DEFAULT_BODY_HTML;
      setBody(defaultSig ? attachSignatureBlock(initialTplBody, defaultSig) : initialTplBody);
      const embeddedFollowUps: MailMergeFollowUpStep[] = Array.isArray(tpl.follow_ups)
        ? tpl.follow_ups
            .filter((f: any) => f && typeof f.body_template === 'string' && f.body_template.trim())
            .map((f: any) => ({
              delay_days: Number(f.delay_days) || 3,
              condition: f.condition === 'not_opened' ? 'not_opened' : 'no_reply',
              subject_template: f.subject_template || null,
              body_template: defaultSig
                ? attachSignatureBlock(f.body_template, defaultSig)
                : f.body_template,
            }))
        : [];
      setFollowUps(embeddedFollowUps);
      setActiveStepTab(0);
      setIsComposeOpen(true);
      setIsMaximized(true);
      setIsMinimized(false);
      showToastMessage(
        embeddedFollowUps.length > 0
          ? `Loaded "${tpl.name || 'Template'}" + ${embeddedFollowUps.length} automated follow-up steps`
          : `Loaded template "${tpl.name || 'Template'}" into Composer`,
        'info',
        4200,
      );
    } catch {
      // ignore
    }
  }, [prepareFreshDraftSession, showToastMessage]);

  const applyTemplateToComposer = (tpl: Template) => {
    const activeSigObj = activeSignatureId
      ? signatures.find((s) => s.id === activeSignatureId) || null
      : readStoredDefaultSignature().defaultSig;
    if (activeSigObj && !activeSignatureId) {
      setActiveSignatureId(activeSigObj.id);
    }
    const rawTplBody = tpl.body || DEFAULT_BODY_HTML;
    const tplBody = activeSigObj ? attachSignatureBlock(rawTplBody, activeSigObj) : rawTplBody;
    const embeddedFollowUps: MailMergeFollowUpStep[] = Array.isArray(tpl.follow_ups)
      ? tpl.follow_ups
          .filter((f) => f && typeof f.body_template === 'string' && f.body_template.trim())
          .map((f) => ({
            delay_days: Number(f.delay_days) || 3,
            condition: f.condition === 'not_opened' ? 'not_opened' : 'no_reply',
            subject_template: f.subject_template || null,
            body_template: activeSigObj
              ? attachSignatureBlock(f.body_template, activeSigObj)
              : f.body_template,
          }))
      : [];

    if (activeStepTab === 0) {
      setSubject(tpl.subject_template || '');
      setBody(tplBody);
      if (embeddedFollowUps.length > 0) {
        setFollowUps(embeddedFollowUps);
      }
    } else {
      setFollowUps((prev) =>
        prev.map((it, idx) =>
          idx === activeStepTab - 1
            ? {
                ...it,
                subject_template: tpl.subject_template || it.subject_template,
                body_template: tplBody,
              }
            : it,
        ),
      );
    }
    setHelperDrawer('none');
    showToastMessage(
      activeStepTab === 0 && embeddedFollowUps.length > 0
        ? `Loaded "${tpl.name}" + ${embeddedFollowUps.length} follow-up step${embeddedFollowUps.length > 1 ? 's' : ''}`
        : `Applied "${tpl.name}" to Step ${activeStepTab + 1}`,
      'success',
      3500,
    );
  };

  // Build current draft payload snapshot
  const latestDraftPayloadRef = useRef<MailMergeDraftPayload | null>(null);
  const hasDraftContentNow =
    followUps.length > 0 ||
    hasMeaningfulDraftContent({
      subject,
      body,
      recipientsCount: recipients.length,
      cc: ccEmails,
      bcc: bccEmails,
      attachmentsCount: attachments.length,
    });

  useEffect(() => {
    if (!hasDraftContentNow && draftIdRef.current === null) {
      latestDraftPayloadRef.current = null;
      return;
    }
    latestDraftPayloadRef.current = {
      subject,
      body,
      cc: ccEmails.trim() || null,
      bcc: bccEmails.trim() || null,
      source_name: csvFileName || null,
      sheet_url: activeSheetUrl || null,
      sheet_sync_enabled: Boolean(activeSheetUrl && sheetSyncEnabled),
      headers: csvHeaders,
      recipients: recipients.slice(0, 1000),
      available_tags: availableTags,
      attachments: attachments.length > 0 ? attachments : null,
      follow_ups: followUps,
    };
  }, [
    hasDraftContentNow,
    subject,
    body,
    followUps,
    ccEmails,
    bccEmails,
    csvFileName,
    activeSheetUrl,
    sheetSyncEnabled,
    csvHeaders,
    recipients,
    availableTags,
    attachments,
  ]);

  // Serialized backend draft saver (prevents duplicate POSTs during rapid typing)
  const flushDraftSave = useCallback((): Promise<number | null> => {
    const payload = latestDraftPayloadRef.current;
    if (!payload) return Promise.resolve(draftIdRef.current);

    setDraftSaveState('saving');
    const nextOp = saveChainRef.current.then(async () => {
      try {
        if (draftIdRef.current !== null) {
          const updated = await updateMailMergeDraft(draftIdRef.current, payload);
          setDraftSaveState('saved');
          queryClient.invalidateQueries({ queryKey: ['mail-merge-drafts'] });
          return updated.id;
        } else {
          const created = await createMailMergeDraft(payload);
          draftIdRef.current = created.id;
          setActiveDraftId(created.id);
          setDraftSaveState('saved');
          // Ensure a newly edited draft isn't marked trashed
          setTrashedIds((prev) => {
            const key = `draft:${created.id}`;
            if (!prev.includes(key)) return prev;
            const cleaned = prev.filter((k) => k !== key);
            localStorage.setItem('mailmerge_trashed_ids', JSON.stringify(cleaned));
            emitStorageUpdate();
            return cleaned;
          });
          queryClient.invalidateQueries({ queryKey: ['mail-merge-drafts'] });
          return created.id;
        }
      } catch {
        setDraftSaveState('idle');
        return draftIdRef.current;
      }
    });
    saveChainRef.current = nextOp;
    return nextOp;
  }, [queryClient]);

  // Debounced auto-save while composer is open
  useEffect(() => {
    if (!isComposeOpen) return;
    if (!hasDraftContentNow && draftIdRef.current === null) return;
    const timer = window.setTimeout(() => {
      flushDraftSave();
    }, 500);
    return () => window.clearTimeout(timer);
  }, [
    isComposeOpen,
    hasDraftContentNow,
    subject,
    body,
    followUps,
    ccEmails,
    bccEmails,
    csvFileName,
    activeSheetUrl,
    sheetSyncEnabled,
    recipients,
    attachments,
    flushDraftSave,
  ]);

  const handleCloseComposer = async (announce = false) => {
    if (hasDraftContentNow || draftIdRef.current !== null) {
      await flushDraftSave();
      if (announce) {
        showToastMessage('Draft saved to Drafts', 'success', 3500);
      }
    }
    setIsComposeOpen(false);
  };

  const openSavedDraftInComposer = (draft: MailMergeDraftItem) => {
    const { list, defaultSig } = readStoredDefaultSignature();
    setSignatures(list);
    draftIdRef.current = draft.id;
    setActiveDraftId(draft.id);
    setDraftSaveState('saved');
    setSubject(draft.subject || '');
    const draftBody = draft.body || DEFAULT_BODY_HTML;
    const detectedId = detectSignatureIdInHtml(draftBody);
    if (detectedId && list.some((s) => s.id === detectedId)) {
      setActiveSignatureId(detectedId);
      setBody(draftBody);
    } else if (hasSignatureBlock(draftBody)) {
      setActiveSignatureId(defaultSig?.id ?? list[0]?.id ?? null);
      setBody(draftBody);
    } else if (defaultSig) {
      setActiveSignatureId(defaultSig.id);
      setBody(attachSignatureBlock(draftBody, defaultSig));
    } else {
      setActiveSignatureId(null);
      setBody(draftBody);
    }
    setFollowUps(Array.isArray(draft.follow_ups) ? draft.follow_ups : []);
    setActiveStepTab(0);
    setCcEmails(draft.cc || '');
    setBccEmails(draft.bcc || '');
    setShowCc(Boolean(draft.cc));
    setShowBcc(Boolean(draft.bcc));
    setCsvFileName(draft.source_name || '');
    setActiveSheetUrl(draft.sheet_url || null);
    setSheetSyncEnabled(Boolean(draft.sheet_sync_enabled));
    setGoogleSheetUrl(draft.sheet_url || '');
    setCsvHeaders(Array.isArray(draft.headers) ? draft.headers : []);
    setSourceRawRows([]);
    setRecipients(Array.isArray(draft.recipients) ? draft.recipients : []);
    setAvailableTags(
      Array.isArray(draft.available_tags) && draft.available_tags.length > 0
        ? draft.available_tags
        : ['name', 'email'],
    );
    setAttachments(
      Array.isArray(draft.attachments)
        ? draft.attachments.map((a) => ({
            filename: a.filename,
            content_type: a.content_type || 'application/octet-stream',
            content_b64: a.content_b64,
            size: a.size ?? Math.round((a.content_b64.length * 3) / 4),
          }))
        : [],
    );
    setDetectedColumnsInfo(null);
    setSpamResult(null);
    setVerifyResult(null);
    setPreviewIdx(0);
    setMobileComposeTab('compose');
    setShowCsvPreview(true);
    setIsComposeOpen(true);
    setIsMaximized(true);
    setIsMinimized(false);
  };

  const handleAttachmentFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const maxTotal = 15 * 1024 * 1024;
    let currentSize = attachments.reduce((acc, a) => acc + a.size, 0);
    const added: Array<{
      filename: string;
      content_type: string;
      content_b64: string;
      size: number;
    }> = [];

    for (const file of Array.from(files)) {
      if (currentSize + file.size > maxTotal) {
        showToastMessage('Total attachment size cannot exceed 15 MB.', 'error');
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

  const safePreviewIdx = recipients.length
    ? Math.min(previewIdx, recipients.length - 1)
    : 0;
  const activePreviewRecipient = recipients[safePreviewIdx];

  const activeFollowUp =
    activeStepTab > 0 && activeStepTab <= followUps.length
      ? followUps[activeStepTab - 1]
      : null;

  const activeEditorBody = activeFollowUp ? activeFollowUp.body_template : body;
  const activePreviewSubject = activeFollowUp
    ? activeFollowUp.subject_template && activeFollowUp.subject_template.trim()
      ? activeFollowUp.subject_template.trim()
      : subject.trim().toLowerCase().startsWith('re:')
        ? subject
        : `Re: ${subject || '(No subject)'}`
    : subject || '(No subject)';

  const handleActiveBodyChange = useCallback(
    (nextVal: string) => {
      if (activeStepTab === 0) {
        setBody(nextVal);
      } else {
        setFollowUps((prev) =>
          prev.map((item, idx) =>
            idx === activeStepTab - 1 ? { ...item, body_template: nextVal } : item,
          ),
        );
      }
    },
    [activeStepTab],
  );

  const addFollowUpStep = () => {
    const preset = FOLLOW_UP_PRESETS[Math.min(followUps.length, FOLLOW_UP_PRESETS.length - 1)];
    const activeSigObj = activeSignatureId
      ? signatures.find((s) => s.id === activeSignatureId) || null
      : null;
    const baseFuBody = preset?.body ?? FOLLOW_UP_PRESETS[0].body;
    const newStep: MailMergeFollowUpStep = {
      delay_days: preset?.delay ?? 3,
      condition: 'no_reply',
      body_template: activeSigObj ? attachSignatureBlock(baseFuBody, activeSigObj) : baseFuBody,
    };
    const nextLen = followUps.length + 1;
    setFollowUps((prev) => [...prev, newStep]);
    setActiveStepTab(nextLen);
  };

  const removeFollowUpStep = (stepIdxZeroBased: number) => {
    setFollowUps((prev) => prev.filter((_, idx) => idx !== stepIdxZeroBased));
    setActiveStepTab((cur) => {
      if (cur === stepIdxZeroBased + 1) return Math.max(0, cur - 1);
      if (cur > stepIdxZeroBased + 1) return cur - 1;
      return cur;
    });
  };

  const previewBodyWithSignature = useMemo(
    () => ensureActiveSignatureOnHtml(activeEditorBody),
    [activeEditorBody, ensureActiveSignatureOnHtml],
  );

  const { data: livePreview, isLoading: isPreviewLoading } = useQuery({
    queryKey: [
      'mail-merge-live-preview',
      activePreviewSubject,
      previewBodyWithSignature,
      activePreviewRecipient?.email,
      safePreviewIdx,
      activeStepTab,
    ],
    queryFn: () =>
      previewMailMerge({
        subject_template: activePreviewSubject,
        body_template: previewBodyWithSignature,
        format: 'html',
        recipient: activePreviewRecipient
          ? {
              email: activePreviewRecipient.email,
              name: activePreviewRecipient.name,
              custom_fields: activePreviewRecipient.custom_fields,
            }
          : { email: 'recipient@example.com', name: 'Sample Contact' },
      }),
    enabled: isComposeOpen && (showDesktopPreview || mobileComposeTab === 'preview'),
  });

  const runDeliverabilityAudit = async () => {
    setIsRunningCheck(true);
    try {
      const [spam, ver] = await Promise.all([
        analyzeSpamRisk(subject, body),
        recipients.length > 0
          ? verifyRecipients(
              recipients.slice(0, 300).map((r) => ({
                email: r.email,
                name: r.name,
                custom_fields: r.custom_fields,
              })),
            )
          : Promise.resolve(null),
      ]);
      setSpamResult(spam);
      setVerifyResult(ver);
    } catch (err: any) {
      showToastMessage(
        err?.response?.data?.detail || 'Failed to run deliverability check',
        'error',
      );
    } finally {
      setIsRunningCheck(false);
    }
  };

  const applyTypoSuggestions = () => {
    if (!verifyResult || verifyResult.typos.length === 0) return;
    const typoMap = new Map<string, string>();
    for (const t of verifyResult.typos) {
      if (t.suggestion) typoMap.set(t.email.toLowerCase(), t.suggestion);
    }
    if (typoMap.size === 0) return;
    setRecipients((prev) =>
      prev.map((r) => {
        const fixed = typoMap.get(r.email.toLowerCase());
        if (!fixed) return r;
        return {
          ...r,
          email: fixed,
          custom_fields: { ...r.custom_fields, email: fixed },
        };
      }),
    );
    setVerifyResult(null);
    showToastMessage(`Fixed ${typoMap.size} email domain typo(s).`, 'success');
  };

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (signatureMenuRef.current && !signatureMenuRef.current.contains(e.target as Node)) {
        setShowSignatureMenu(false);
      }
      if (sendMenuRef.current && !sendMenuRef.current.contains(e.target as Node)) {
        setShowSendMenu(false);
      }
      if (subjectPickerRef.current && !subjectPickerRef.current.contains(e.target as Node)) {
        setShowSubjectColPicker(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (!isComposeOpen) return;
    const { list, defaultSig } = readStoredDefaultSignature();
    setSignatures(list);

    if (defaultSig && draftIdRef.current === null) {
      setActiveSignatureId((cur) => cur ?? defaultSig.id);
      setBody((prev) => (hasSignatureBlock(prev) ? prev : attachSignatureBlock(prev, defaultSig)));
    }
  }, [isComposeOpen]);

  const persistSignatures = (next: EmailSignature[]) => {
    setSignatures(next);
    try {
      localStorage.setItem('mailmerge_signatures', JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const applySignature = (sigId: string | null) => {
    if (!sigId) {
      setBody((prev) => stripSignatureBlocks(prev));
      setFollowUps((prev) =>
        prev.map((fu) => ({ ...fu, body_template: stripSignatureBlocks(fu.body_template) })),
      );
      setActiveSignatureId(null);
      setShowSignatureMenu(false);
      return;
    }
    const sig = signatures.find((s) => s.id === sigId);
    if (!sig) return;
    setBody((prev) => attachSignatureBlock(prev, sig));
    setFollowUps((prev) =>
      prev.map((fu) => ({ ...fu, body_template: attachSignatureBlock(fu.body_template, sig) })),
    );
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
      showToastMessage('Please add signature content before saving.', 'error');
      return;
    }

    if (editingSigId) {
      const updatedSig: EmailSignature = {
        id: editingSigId,
        name: trimmedName,
        content: htmlContent,
      };
      const updated = signatures.map((s) => (s.id === editingSigId ? updatedSig : s));
      persistSignatures(updated);
      if (activeSignatureId === editingSigId) {
        setBody((prev) => attachSignatureBlock(prev, updatedSig));
        setFollowUps((prev) =>
          prev.map((fu) => ({
            ...fu,
            body_template: attachSignatureBlock(fu.body_template, updatedSig),
          })),
        );
      }
    } else {
      const newSig: EmailSignature = {
        id: `sig-${Date.now()}`,
        name: trimmedName,
        content: htmlContent,
      };
      const updated = [...signatures, newSig];
      persistSignatures(updated);
      try {
        if (!localStorage.getItem('mailmerge_default_signature_id')) {
          localStorage.setItem('mailmerge_default_signature_id', newSig.id);
        }
      } catch {
        // ignore
      }
      setBody((prev) => attachSignatureBlock(prev, newSig));
      setFollowUps((prev) =>
        prev.map((fu) => ({
          ...fu,
          body_template: attachSignatureBlock(fu.body_template, newSig),
        })),
      );
      setActiveSignatureId(newSig.id);
    }
    setShowSignatureModal(false);
  };

  useEffect(() => {
    const handleOpenCompose = () => {
      if (!isComposeOpen) {
        prepareFreshDraftSession();
      }
      setSheetImportError(null);
      setIsCsvPromptOpen(true);
    };
    window.addEventListener('open-mail-merge-compose', handleOpenCompose);
    return () => window.removeEventListener('open-mail-merge-compose', handleOpenCompose);
  }, [isComposeOpen, prepareFreshDraftSession]);

  const normalizeHeaderTag = (header: string, fallbackIdx = 0): string => {
    const cleaned = header
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '');
    return cleaned || `column_${fallbackIdx + 1}`;
  };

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
      setSourceRawRows(Array.isArray(res.raw_rows) ? res.raw_rows : []);
      setRecipients(res.recipients);
      setAvailableTags(res.available_tags);
      setCsvFileName(res.sheet_title);
      setActiveSheetUrl(targetUrl);
      setSheetSyncEnabled(Boolean(user?.google_connected));
      setGoogleSheetUrl(targetUrl);
      setDetectedColumnsInfo({
        emailColumn: res.email_column,
        nameColumn: res.name_column,
      });
      setPreviewIdx(0);
      setVerifyResult(null);
      setIsCsvPromptOpen(false);
      setIsComposeOpen(true);
      setIsMaximized(true);
      setIsMinimized(false);
      setShowCsvPreview(true);
      setMobileComposeTab('compose');
      const extraNote =
        res.expanded_extra_emails && res.expanded_extra_emails > 0
          ? ` (auto-expanded +${res.expanded_extra_emails} multi-email entries across ${res.rows_with_email ?? res.total_rows} rows)`
          : '';
      showToastMessage(
        `Imported ${res.valid_recipients} recipient emails from "${res.sheet_title}"${extraNote} — Email col(s): ${
          res.email_column
        }${res.name_column ? `, Name: ${res.name_column}` : ''}`,
        'success',
      );
    } catch (err: any) {
      const detail = err?.response?.data?.detail;
      const msg =
        typeof detail === 'string'
          ? detail
          : err?.message || 'Failed to import Google Sheet. Ensure link sharing is enabled.';
      setSheetImportError(msg);
      if (!isCsvPromptOpen) {
        showToastMessage(msg, 'error');
      }
    } finally {
      setIsFetchingSheet(false);
    }
  };

  const processCSVFile = async (file: File) => {
    setCsvFileName(file.name);
    setIsFetchingSheet(true);
    try {
      const b64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const resStr = String(reader.result || '');
          const commaIdx = resStr.indexOf(',');
          resolve(commaIdx >= 0 ? resStr.slice(commaIdx + 1) : resStr);
        };
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });

      const res = await parseTabularFile(file.name, b64);
      setCsvHeaders(res.headers);
      setSourceRawRows(Array.isArray(res.raw_rows) ? res.raw_rows : []);
      setRecipients(res.recipients);
      setAvailableTags(res.available_tags);
      setCsvFileName(file.name);
      setActiveSheetUrl(null);
      setSheetSyncEnabled(false);
      setDetectedColumnsInfo({
        emailColumn: res.email_column,
        nameColumn: res.name_column,
      });
      setPreviewIdx(0);
      setVerifyResult(null);
      setIsCsvPromptOpen(false);
      setIsComposeOpen(true);
      setIsMaximized(true);
      setIsMinimized(false);
      setShowCsvPreview(true);
      setMobileComposeTab('compose');
      const extraNote =
        res.expanded_extra_emails && res.expanded_extra_emails > 0
          ? ` (auto-expanded +${res.expanded_extra_emails} multi-email addresses across ${res.rows_with_email ?? res.total_rows} rows)`
          : '';
      showToastMessage(
        `Loaded ${res.valid_recipients} recipient emails from ${file.name}${extraNote}`,
        'success',
      );
    } catch (err: any) {
      if (!file.name.toLowerCase().endsWith('.xlsx')) {
        const textReader = new FileReader();
        textReader.onload = (event) => {
          const text = event.target?.result as string;
          if (text) {
            parseCSVContent(text, file.name);
          } else {
            const msg = err?.response?.data?.detail || err?.message || 'Could not parse file.';
            showToastMessage(msg, 'error');
          }
        };
        textReader.readAsText(file);
      } else {
        const msg =
          err?.response?.data?.detail ||
          err?.message ||
          'Failed to parse Excel (.xlsx) workbook.';
        showToastMessage(msg, 'error');
      }
    } finally {
      setIsFetchingSheet(false);
    }
  };

  const handleCSVUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    void processCSVFile(file);
    e.target.value = '';
  };

  const parseCSVContent = (text: string, filename: string) => {
    const lines = text
      .split(/\r\n|\n|\r/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    if (lines.length < 2) {
      showToastMessage(
        'File must contain a header row and at least one contact row.',
        'error',
      );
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

    const extractAllEmails = (cell: string): string[] => {
      if (!cell) return [];
      const matches = cell.match(/([a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)/g) || [];
      const seen = new Set<string>();
      const out: string[] = [];
      for (const m of matches) {
        const clean = m.trim().replace(/^[.,;:]+|[.,;:]+$/g, '').toLowerCase();
        if (clean && clean.includes('@') && !seen.has(clean)) {
          seen.add(clean);
          out.push(clean);
        }
      }
      return out;
    };

    const ccBccRe = /^(?:cc|bcc|cc[-_ ]?e?mail|bcc[-_ ]?e?mail)s?$/i;
    const emailHeaderRe =
      /(?:e[-_ ]?mail|\bmail(?:[-_ ]?\d+|\b)|email\d+|mail\d+|primary[-_ ]?mail|secondary[-_ ]?mail|alt(?:ernate)?[-_ ]?mail)/i;

    const emailHitsPerCol = headers.map((_, colIdx) =>
      parsedDataLines.reduce(
        (acc, row) => acc + (extractAllEmails(row[colIdx] || '').length > 0 ? 1 : 0),
        0,
      ),
    );
    const nonEmptyPerCol = headers.map((_, colIdx) =>
      parsedDataLines.reduce((acc, row) => acc + ((row[colIdx] || '').trim() ? 1 : 0), 0),
    );

    const emailColIndices: number[] = [];
    headers.forEach((h, idx) => {
      if (ccBccRe.test(h.trim())) return;
      const hits = emailHitsPerCol[idx] || 0;
      const nonEmpty = nonEmptyPerCol[idx] || 0;
      const ratio = nonEmpty > 0 ? hits / nonEmpty : 0;
      if ((emailHeaderRe.test(h) && hits > 0) || (hits > 0 && ratio >= 0.2)) {
        emailColIndices.push(idx);
      }
    });

    if (emailColIndices.length === 0) {
      const bestValueCol = emailHitsPerCol.reduce(
        (bestIdx, hits, idx) => (hits > (emailHitsPerCol[bestIdx] ?? 0) ? idx : bestIdx),
        0,
      );
      emailColIndices.push(bestValueCol);
    }
    const emailColSet = new Set<number>(emailColIndices);

    let nameIdx = headers.findIndex(
      (h, idx) =>
        !emailColSet.has(idx) &&
        /^(name|full_name|first_name|contact_name|recipient|poc_name|speaker_name|investor_name)$/i.test(
          h,
        ),
    );
    if (nameIdx === -1) {
      nameIdx = headers.findIndex(
        (h, idx) =>
          !emailColSet.has(idx) && /^(poc|contact_person|founder|speaker|investor)$/i.test(h),
      );
    }
    if (nameIdx === -1) {
      nameIdx = headers.findIndex(
        (h, idx) =>
          !emailColSet.has(idx) && /name/i.test(h) && !/company|org|domain|firm|startup/i.test(h),
      );
    }
    if (nameIdx === -1) {
      nameIdx = headers.findIndex((h, idx) => !emailColSet.has(idx) && /name/i.test(h));
    }

    const rows: RecipientRow[] = [];
    const headerTags = headers.map((h, idx) => normalizeHeaderTag(h, idx));
    const tagSet = new Set<string>(['name', 'email', ...headerTags]);

    for (let i = 0; i < parsedDataLines.length; i++) {
      const cols = parsedDataLines[i];
      const rowEmails: string[] = [];
      const seenRow = new Set<string>();
      for (const ecIdx of emailColIndices) {
        for (const em of extractAllEmails(cols[ecIdx] || '')) {
          if (!seenRow.has(em)) {
            seenRow.add(em);
            rowEmails.push(em);
          }
        }
      }
      if (rowEmails.length === 0) continue;

      const rawName = nameIdx !== -1 && cols[nameIdx] ? cols[nameIdx] : '';
      const baseFields: Record<string, string> = {};
      headers.forEach((h, idx) => {
        const val = cols[idx] || '';
        const cleanKey = headerTags[idx];
        baseFields[cleanKey] = val;
        if (h.trim() && !(h.trim() in baseFields)) {
          baseFields[h.trim()] = val;
        }
        const legacyKey = h.toLowerCase().replace(/[^a-z0-9_]/g, '_');
        if (legacyKey && !(legacyKey in baseFields)) {
          baseFields[legacyKey] = val;
        }
      });

      for (const email of rowEmails) {
        const name = rawName || email.split('@')[0];
        const custom_fields: Record<string, string> = {
          ...baseFields,
          email,
          name: rawName || name,
          _person_group: `row_${i + 1}`,
        };
        if (rowEmails.length > 1) {
          custom_fields._all_row_emails = rowEmails.join(', ');
        }
        rows.push({ email, name, custom_fields });
      }
    }

    if (rows.length === 0) {
      showToastMessage('No valid email addresses were detected in the file.', 'error');
      return;
    }

    const emailColNames = emailColIndices.map((idx) => headers[idx]).filter(Boolean);
    setCsvHeaders(headers);
    setSourceRawRows(parsedDataLines);
    setRecipients(rows);
    setAvailableTags(Array.from(tagSet));
    setCsvFileName(filename);
    setActiveSheetUrl(null);
    setDetectedColumnsInfo({
      emailColumn: emailColNames.join(', ') || 'Email',
      nameColumn: nameIdx !== -1 ? headers[nameIdx] : null,
    });
    setPreviewIdx(0);
    setVerifyResult(null);
    setIsCsvPromptOpen(false);
    setIsComposeOpen(true);
    setIsMaximized(true);
    setIsMinimized(false);
    setShowCsvPreview(true);
    setMobileComposeTab('compose');
    showToastMessage(`Loaded ${rows.length} recipient emails from ${filename}`, 'info');
  };

  const loadSampleDataset = () => {
    const sampleCSV = `Email,Name,Company Name,POC
alice@example.com,Alice Johnson,Acme Labs,Alice Johnson
bob@example.com,Bob Patel,Northstar Ventures,Bob Patel
carol@example.org,Carol Rivera,Meridian Tech,Carol Rivera
david@example.org,David Kim,Atlas Robotics,David Kim`;
    parseCSVContent(sampleCSV, 'Sample_Contacts.csv');
  };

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
    showToastMessage(
      `Removed ${removedCount} duplicate contact(s). ${unique.length} unique recipients ready.`,
      'success',
    );
  };

  const subjectColumnOptions = useMemo(() => {
    const items: Array<{ label: string; tag: string; sample: string }> = [];
    const seen = new Set<string>();
    const addOpt = (label: string, tag: string) => {
      const cleanTag = tag.trim();
      if (!cleanTag || cleanTag.startsWith('_') || seen.has(cleanTag)) return;
      seen.add(cleanTag);
      let sample = '';
      if (activePreviewRecipient) {
        if (cleanTag === 'email') sample = activePreviewRecipient.email || '';
        else if (cleanTag === 'name') sample = activePreviewRecipient.name || '';
        else {
          sample =
            activePreviewRecipient.custom_fields[cleanTag] ??
            activePreviewRecipient.custom_fields[label] ??
            '';
        }
      }
      items.push({ label, tag: cleanTag, sample });
    };

    csvHeaders.forEach((h, idx) => {
      addOpt(h, normalizeHeaderTag(h, idx));
    });
    availableTags.forEach((t) => {
      addOpt(t, t);
    });
    return items;
  }, [csvHeaders, availableTags, activePreviewRecipient]);

  const liveRenderedSubjectLine = useMemo(() => {
    const raw = activePreviewSubject;
    if (!raw || (!raw.includes('{{') && !/\{[^{}|]+\|[^{}]+\}/.test(raw))) {
      return null;
    }
    const rec = activePreviewRecipient;
    const lookupValue = (rawVar: string): string => {
      const norm = normalizeHeaderTag(rawVar, 0);
      if (!rec) {
        if (norm === 'name') return 'Sample Contact';
        if (norm === 'email') return 'recipient@example.com';
        return `[${rawVar.trim()}]`;
      }
      if (norm === 'email') return rec.email || '';
      if (norm === 'name') return rec.name || '';
      const cf = rec.custom_fields || {};
      if (rawVar.trim() in cf && cf[rawVar.trim()]) return cf[rawVar.trim()];
      if (norm in cf && cf[norm]) return cf[norm];
      const aliases: Record<string, string> = {
        company: 'company_name',
        company_name: 'company',
        firm: 'firm_name',
        firm_name: 'firm',
        startup: 'startup_name',
        startup_name: 'startup',
        speaker: 'speaker_name',
        speaker_name: 'speaker',
        investor: 'investor_name',
        investor_name: 'investor',
        poc: 'poc_name',
        poc_name: 'poc',
      };
      const alt = aliases[norm];
      if (alt && cf[alt]) return cf[alt];
      return '';
    };

    let out = raw.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_full, exprStr: string) => {
      const defaultMatch = exprStr.match(
        /^([A-Za-z_][A-Za-z0-9_ \-./]*?)\s*(?:\|\s*(?:default|d|fallback|first_name)\s*\(\s*["']([^"']*)["']\s*\)|\s+or\s+["']([^"']*)["'])$/i,
      );
      if (defaultMatch) {
        const varPart = defaultMatch[1];
        const fallbackVal = defaultMatch[2] ?? defaultMatch[3] ?? '';
        const val = lookupValue(varPart).trim();
        if (!val) return fallbackVal;
        if (/\|\s*first_name\s*\(/i.test(exprStr)) {
          return val.split(/\s+/)[0]?.replace(/[,.;:]+$/, '') || fallbackVal;
        }
        return val;
      }
      const val = lookupValue(exprStr.split('|')[0]).trim();
      return val;
    });

    out = out.replace(/(?<!\{)\{([^{}%|]+(?:\|[^{}%]*)+)\}(?!\})/g, (_m, choices: string) => {
      const parts = choices
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean);
      if (parts.length === 0) return '';
      return parts[safePreviewIdx % parts.length];
    });
    return out.replace(/\s+/g, ' ').trim();
  }, [activePreviewSubject, activePreviewRecipient, safePreviewIdx]);

  const insertIntoSubject = (tagOrExpr: string) => {
    const trimmed = tagOrExpr.trim();
    const isRaw = trimmed.startsWith('{{') || trimmed.startsWith('{');
    const placeholder = isRaw ? trimmed : `{{ ${trimmed} }}`;
    setActiveField('subject');

    if (activeStepTab === 0) {
      const input = subjectInputRef.current;
      const val = subject;
      const start = input ? (input.selectionStart ?? val.length) : val.length;
      const end = input ? (input.selectionEnd ?? val.length) : val.length;
      const updated = val.substring(0, start) + placeholder + val.substring(end);
      setSubject(updated);
      setTimeout(() => {
        if (subjectInputRef.current) {
          subjectInputRef.current.focus();
          const cursor = start + placeholder.length;
          subjectInputRef.current.setSelectionRange(cursor, cursor);
        }
      }, 0);
    } else {
      const input = followUpSubjectInputRef.current;
      const curFu = followUps[activeStepTab - 1];
      const baseVal =
        curFu?.subject_template && curFu.subject_template.trim().length > 0
          ? curFu.subject_template
          : subject
            ? subject.trim().toLowerCase().startsWith('re:')
              ? `${subject} `
              : `Re: ${subject} `
            : '';
      const start =
        input && curFu?.subject_template
          ? (input.selectionStart ?? baseVal.length)
          : baseVal.length;
      const end =
        input && curFu?.subject_template
          ? (input.selectionEnd ?? baseVal.length)
          : baseVal.length;
      const updated = baseVal.substring(0, start) + placeholder + baseVal.substring(end);
      setFollowUps((prev) =>
        prev.map((it, idx) =>
          idx === activeStepTab - 1 ? { ...it, subject_template: updated } : it,
        ),
      );
      setTimeout(() => {
        if (followUpSubjectInputRef.current) {
          followUpSubjectInputRef.current.focus();
          const cursor = start + placeholder.length;
          followUpSubjectInputRef.current.setSelectionRange(cursor, cursor);
        }
      }, 0);
    }
  };

  const insertToken = (tagOrExpr: string) => {
    const trimmed = tagOrExpr.trim();
    const isRaw = trimmed.startsWith('{{') || trimmed.startsWith('{');
    const placeholder = isRaw ? trimmed : `{{ ${trimmed} }}`;
    if (activeField === 'subject') {
      insertIntoSubject(placeholder);
    } else if (insertTokenRef.current) {
      insertTokenRef.current(placeholder);
    } else {
      handleActiveBodyChange(activeEditorBody + ` ${placeholder} `);
    }
  };

  const handleSend = async () => {
    if (sendingRef.current) return;
    if (recipients.length === 0) {
      showToastMessage('Please import recipients via CSV or Google Sheet first.', 'error');
      return;
    }
    if (!subject.trim()) {
      showToastMessage('Subject line cannot be empty.', 'error');
      return;
    }
    if (!body.trim()) {
      showToastMessage('Message body cannot be empty.', 'error');
      return;
    }

    sendingRef.current = true;
    setIsSending(true);
    latestDraftPayloadRef.current = null;
    showToastMessage(`Dispatching mail merge to ${recipients.length} recipients...`, 'info');

    try {
      // Wait for any in-flight draft creation so draftIdRef is up to date before deleting on send
      await saveChainRef.current;
      const originatingDraftId = draftIdRef.current;

      const finalInitialBody = ensureActiveSignatureOnHtml(body);
      const finalFollowUps = followUps
        .filter((f) => f.body_template.trim().length > 0)
        .map((f) => ({
          ...f,
          body_template: ensureActiveSignatureOnHtml(f.body_template),
        }));

      const res = await executeMailMerge({
        campaign_name: subject.slice(0, 60) || 'Mail Merge',
        subject_template: subject,
        body_template: finalInitialBody,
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
        draft_id: originatingDraftId,
        sheet_url: activeSheetUrl || undefined,
        sheet_sync_enabled: Boolean(activeSheetUrl && sheetSyncEnabled),
        source_name: csvFileName || undefined,
        source_headers: csvHeaders.length > 0 ? csvHeaders : undefined,
        source_rows: sourceRawRows.length > 0 ? sourceRawRows : undefined,
        follow_ups: finalFollowUps,
      });

      draftIdRef.current = null;
      setActiveDraftId(null);
      latestDraftPayloadRef.current = null;
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['mail-merge-drafts'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      sendingRef.current = false;
      setIsSending(false);
      setIsComposeOpen(false);
      prepareFreshDraftSession();

      const imm = res.immediate_count ?? res.scheduled_sends;
      const queued = res.queued_count ?? 0;
      const cap = res.daily_cap ?? 100;
      const finishStr = res.estimated_completion_label
        ? ` Est. completion: ${res.estimated_completion_label}.`
        : '';
      const toastMsg =
        imm === 0 && queued > 0
          ? `Outside working hours: 0 sent right now — queued all ${queued} emails to start at ${
              res.first_send_label || '09:00 AM'
            } (${res.office_hours_label || '09:00–18:00 IST'}, max 25/hr, ${cap}/day).${finishStr}`
          : queued > 0
            ? `Safe Sending active: dispatching ${imm} now and scheduling ${queued} across working hours (max ${cap}/day).${finishStr}`
            : `Safe Sending active: dispatching ${imm} emails with 5-12s human-like pacing.`;
      showToastMessage(toastMsg, 'success', 8000);
    } catch (err: any) {
      sendingRef.current = false;
      setIsSending(false);
      const msg = err.response?.data?.detail || err.message || 'Failed to dispatch email';
      showToastMessage(`Error sending mail merge: ${msg}`, 'error');
    }
  };

  const handleScheduleSend = async () => {
    if (sendingRef.current) return;
    if (recipients.length === 0) {
      showToastMessage('Please import recipients via CSV or Google Sheet first.', 'error');
      return;
    }
    if (!subject.trim()) {
      showToastMessage('Subject line cannot be empty.', 'error');
      return;
    }
    if (!body.trim()) {
      showToastMessage('Message body cannot be empty.', 'error');
      return;
    }
    if (!scheduleDateTime) {
      showToastMessage('Please pick a date and time to schedule.', 'error');
      return;
    }

    sendingRef.current = true;
    setIsSending(true);
    latestDraftPayloadRef.current = null;
    try {
      await saveChainRef.current;
      const originatingDraftId = draftIdRef.current;

      const finalInitialBody = ensureActiveSignatureOnHtml(body);
      const finalFollowUps = followUps
        .filter((f) => f.body_template.trim().length > 0)
        .map((f) => ({
          ...f,
          body_template: ensureActiveSignatureOnHtml(f.body_template),
        }));

      const schedRes = await executeMailMerge({
        campaign_name: subject.slice(0, 60) || 'Scheduled Mail Merge',
        subject_template: subject,
        body_template: finalInitialBody,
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
        draft_id: originatingDraftId,
        sheet_url: activeSheetUrl || undefined,
        sheet_sync_enabled: Boolean(activeSheetUrl && sheetSyncEnabled),
        source_name: csvFileName || undefined,
        source_headers: csvHeaders.length > 0 ? csvHeaders : undefined,
        source_rows: sourceRawRows.length > 0 ? sourceRawRows : undefined,
        follow_ups: finalFollowUps,
      });

      draftIdRef.current = null;
      setActiveDraftId(null);
      latestDraftPayloadRef.current = null;
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['mail-merge-drafts'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      sendingRef.current = false;
      setIsSending(false);
      setShowScheduleModal(false);
      setIsComposeOpen(false);
      prepareFreshDraftSession();
      showToastMessage(
        `Scheduled ${recipients.length} emails starting ${
          schedRes.first_send_label || new Date(scheduleDateTime).toLocaleString()
        } (${schedRes.office_hours_label || 'within working hours'}).`,
        'success',
        6500,
      );
    } catch (err: any) {
      sendingRef.current = false;
      setIsSending(false);
      const msg = err.response?.data?.detail || err.message || 'Failed to schedule email';
      showToastMessage(`Error scheduling mail merge: ${msg}`, 'error');
    }
  };

  const handleSendTest = async () => {
    if (!testEmailAddress || !testEmailAddress.includes('@')) {
      showToastMessage('Please enter a valid destination email address for the test.', 'error');
      return;
    }

    setIsSending(true);
    try {
      const sampleRec = recipients[0] || {
        email: testEmailAddress,
        name: 'Test Recipient',
        custom_fields: { company_name: 'Acme Corp', poc: 'Alex' },
      };

      const testSubjectTpl =
        activeStepTab > 0 ? activePreviewSubject : subject || 'Test Mail Merge';
      const testBodyTpl = ensureActiveSignatureOnHtml(
        activeStepTab > 0 ? activeEditorBody : body,
      );

      await sendTestMailMerge({
        test_email: testEmailAddress,
        subject_template: testSubjectTpl,
        body_template: testBodyTpl,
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
      showToastMessage(`Test email sent to ${testEmailAddress}`, 'success');
    } catch (err: any) {
      setIsSending(false);
      const msg = err.response?.data?.detail || err.message || 'Failed to send test';
      showToastMessage(`Test send failed: ${msg}`, 'error');
    }
  };

  const duplicateCount = useMemo(() => {
    const seen = new Set<string>();
    let dupes = 0;
    for (const r of recipients) {
      const lower = r.email.toLowerCase();
      if (seen.has(lower)) dupes++;
      else seen.add(lower);
    }
    return dupes;
  }, [recipients]);

  // Unified Mailbox Collections (identical source of truth with Sidebar!)
  const mailboxCollections = useMemo(
    () =>
      buildMailboxCollections({
        campaigns,
        drafts: savedDrafts,
        replies: inboxReplies,
        starredIds,
        trashedIds,
        permanentlyDismissedReplyKeys: dismissedReplyIds,
      }),
    [campaigns, savedDrafts, inboxReplies, starredIds, trashedIds, dismissedReplyIds],
  );

  // Overview KPIs across submitted non-trashed outreach campaigns
  const workspaceTotals = useMemo(() => {
    let sent = 0;
    let opens = 0;
    let replies = 0;
    let pending = 0;
    for (const entry of mailboxCollections.all) {
      if (entry.kind === 'campaign') {
        sent += entry.campaign.summary?.sent ?? 0;
        opens += entry.campaign.summary?.opens ?? 0;
        replies += entry.campaign.summary?.replies ?? 0;
        pending += entry.campaign.summary?.pending ?? 0;
      }
    }
    return {
      campaignsCount: mailboxCollections.all.length,
      sent,
      opens,
      replies,
      pending,
    };
  }, [mailboxCollections.all]);

  const showCampaignStatusFilter = ['all', 'sent', 'scheduled', 'spam'].includes(
    activeFolder,
  );

  const trimmedLocalQuery = localSearch.trim();
  const { data: semanticLocalMatches } = useQuery({
    queryKey: ['mailmerge-local-semantic', trimmedLocalQuery],
    queryFn: () =>
      semanticWorkspaceSearch({
        q: trimmedLocalQuery,
        types: 'campaign,reply,draft',
        limit: 40,
      }),
    enabled: trimmedLocalQuery.length >= 2,
    staleTime: 8000,
  });

  const semanticMatchedIdSets = useMemo(() => {
    const campIds = new Set<number>();
    const replyEvIds = new Set<number>();
    const draftIds = new Set<number>();
    for (const r of semanticLocalMatches?.results || []) {
      if (r.entity_type === 'campaign') campIds.add(r.entity_id);
      else if (r.entity_type === 'reply') replyEvIds.add(r.entity_id);
      else if (r.entity_type === 'draft') draftIds.add(r.entity_id);
    }
    return { campIds, replyEvIds, draftIds };
  }, [semanticLocalMatches?.results]);

  const visibleEntries = useMemo(() => {
    const base = mailboxCollections[activeFolder] || [];
    const q = localSearch.trim().toLowerCase();
    return base.filter((entry) => {
      if (showCampaignStatusFilter && statusFilter !== 'all') {
        if (entry.kind !== 'campaign' || entry.campaign.status !== statusFilter) {
          return false;
        }
      }
      if (!q) return true;
      if (entry.kind === 'campaign') {
        return (
          entry.campaign.name.toLowerCase().includes(q) ||
          semanticMatchedIdSets.campIds.has(entry.campaign.id)
        );
      }
      if (entry.kind === 'merge_draft') {
        return (
          (entry.draft.subject || '').toLowerCase().includes(q) ||
          (entry.draft.snippet || '').toLowerCase().includes(q) ||
          (entry.draft.source_name || '').toLowerCase().includes(q) ||
          semanticMatchedIdSets.draftIds.has(entry.draft.id)
        );
      }
      return (
        (entry.reply.subject || '').toLowerCase().includes(q) ||
        (entry.reply.contact_email || '').toLowerCase().includes(q) ||
        (entry.reply.contact_name || '').toLowerCase().includes(q) ||
        (entry.reply.snippet || '').toLowerCase().includes(q) ||
        (entry.reply.body_text || '').toLowerCase().includes(q) ||
        (entry.reply.campaign_name || '').toLowerCase().includes(q) ||
        semanticMatchedIdSets.replyEvIds.has(entry.reply.event_id)
      );
    });
  }, [
    mailboxCollections,
    activeFolder,
    localSearch,
    statusFilter,
    showCampaignStatusFilter,
    semanticMatchedIdSets,
  ]);

  const isSectionLoading =
    (activeFolder === 'inbox' && isInboxLoading) ||
    (activeFolder === 'drafts' && (isDraftsLoading || isCampaignsLoading)) ||
    (!['inbox', 'drafts'].includes(activeFolder) && isCampaignsLoading);

  const folderTitle = FOLDER_TITLES[activeFolder];
  const folderSubtitle = FOLDER_SUBTITLES[activeFolder];

  return (
    <div className="relative w-full flex-1 min-h-full flex flex-col gap-2.5 pb-0 animate-enter">
      {/* Hidden CSV / Excel Input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,.tsv,.xlsx"
        onChange={handleCSVUpload}
        className="hidden"
      />

      {/* Workspace Header Card */}
      <div className="bg-white border border-slate-200/90 rounded-xl px-4 py-2.5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shrink-0">
        <div>
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">
            {folderTitle}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">{folderSubtitle}</p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => {
              prepareFreshDraftSession();
              setSheetImportError(null);
              setImportSourceTab('gsheet');
              setIsCsvPromptOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200/90 text-xs font-semibold transition-colors cursor-pointer"
          >
            <svg className="w-3.5 h-3.5 text-emerald-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" />
            </svg>
            <span>Google Sheet Link</span>
          </button>

          <button
            type="button"
            onClick={() => {
              prepareFreshDraftSession();
              setSheetImportError(null);
              setImportSourceTab('csv');
              setIsCsvPromptOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.27 20.876L5.999 12zm0 0h7.5" />
            </svg>
            <span>New Mail Merge</span>
          </button>
        </div>
      </div>

      {/* Quick Summary KPIs on Main Workspace */}
      {activeFolder === 'all' && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 shrink-0">
          <StatCard
            label="Outreach Batches"
            value={workspaceTotals.campaignsCount}
            sub="Active & historical"
            accent="slate"
          />
          <StatCard
            label="Emails Delivered"
            value={workspaceTotals.sent.toLocaleString()}
            sub={
              workspaceTotals.pending > 0
                ? `${workspaceTotals.pending} queued in office hours`
                : 'Queue clear'
            }
            accent="blue"
          />
          <StatCard
            label="Recipients Seen"
            value={workspaceTotals.opens.toLocaleString()}
            badge={
              workspaceTotals.sent > 0
                ? `${((workspaceTotals.opens / workspaceTotals.sent) * 100).toFixed(1)}%`
                : undefined
            }
            sub="Unique opened recipients"
            accent="emerald"
          />
          <StatCard
            label="Replies Detected"
            value={workspaceTotals.replies.toLocaleString()}
            badge={
              workspaceTotals.sent > 0
                ? `${((workspaceTotals.replies / workspaceTotals.sent) * 100).toFixed(1)}%`
                : undefined
            }
            sub="Auto-tracked via Gmail / IMAP"
            accent="amber"
          />
        </div>
      )}

      {/* Unified Section List Card */}
      <div className="surface-card bg-white border border-slate-200/90 rounded-xl overflow-hidden flex-1 min-h-[360px] flex flex-col">
        {/* Filter & Search Bar */}
        <div className="bg-slate-50/90 px-4 py-2.5 border-b border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-semibold text-slate-700">
              {activeFolder === 'all' ? 'Outreach Campaigns' : folderTitle}
            </span>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-200/70 text-slate-700 tabular-nums">
              {visibleEntries.length}
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative flex-1 sm:flex-initial sm:w-64">
              <svg
                className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
              </svg>
              <input
                type="search"
                value={localSearch}
                onChange={(e) => {
                  const val = e.target.value;
                  setLocalSearch(val);
                  if (!val && urlQuery) {
                    const next = new URLSearchParams(searchParams);
                    next.delete('q');
                    setSearchParams(next);
                  }
                }}
                placeholder={
                  activeFolder === 'inbox'
                    ? 'Search sender, subject, or reply...'
                    : activeFolder === 'drafts'
                      ? 'Search drafts by subject or sheet...'
                      : 'Filter by subject or title...'
                }
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-[#0b57d0]"
              />
            </div>

            {showCampaignStatusFilter && (
              <select
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as 'all' | 'active' | 'paused')
                }
                className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:border-[#0b57d0]"
              >
                <option value="all">All statuses</option>
                <option value="active">Active</option>
                <option value="paused">Paused</option>
              </select>
            )}
          </div>
        </div>

        {isSectionLoading ? (
          <div className="flex-1 flex flex-col items-center justify-center p-10 text-center text-sm text-slate-500">
            Loading {folderTitle.toLowerCase()}...
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 sm:p-12 text-center space-y-3">
            <div className="w-12 h-12 rounded-xl bg-slate-100 text-slate-400 mx-auto flex items-center justify-center">
              <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1.5}
                  d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
                />
              </svg>
            </div>
            <div className="text-sm font-semibold text-slate-800">
              {activeFolder === 'inbox'
                ? 'No received replies yet'
                : activeFolder === 'drafts'
                  ? 'No saved drafts'
                  : activeFolder === 'scheduled'
                    ? 'No scheduled mails in queue'
                    : activeFolder === 'starred'
                      ? 'No starred items yet'
                      : activeFolder === 'spam'
                        ? 'No bounced or failed deliveries'
                        : activeFolder === 'trash'
                          ? 'Trash is empty'
                          : 'No mail merge outreach sent yet'}
            </div>
            <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
              {activeFolder === 'inbox'
                ? 'Replies sent by your recipients via Gmail or IMAP appear directly here.'
                : activeFolder === 'drafts'
                  ? 'Open the composer to start writing or attach a CSV/Google Sheet — unsent drafts save here automatically.'
                  : activeFolder === 'scheduled'
                    ? 'Use Schedule send in the composer or Safe Sending queues to schedule future deliveries.'
                    : 'Upload a CSV file or paste a Google Sheet link to launch a personalized mail merge.'}
            </p>
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-100">
            {visibleEntries.map((entry) => {
              const isStarred = isItemInSet(starredIds, entry);
              const isTrashed = isItemInSet(trashedIds, entry);

              // 1. MAIL MERGE COMPOSER DRAFT ROW
              if (entry.kind === 'merge_draft') {
                const d = entry.draft;
                const draftTitle = d.subject.trim() || '(No subject)';
                return (
                  <div
                    key={entry.itemKey}
                    onClick={() => openSavedDraftInComposer(d)}
                    className="px-4 py-3.5 hover:bg-slate-50/90 cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors group"
                  >
                    <div className="flex items-start sm:items-center gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={(e) => toggleStarEntry(e, entry)}
                        className={`p-1 rounded-md hover:bg-slate-100 transition-colors cursor-pointer shrink-0 mt-0.5 sm:mt-0 ${
                          isStarred
                            ? 'text-amber-400'
                            : 'text-slate-300 hover:text-amber-400'
                        }`}
                        title={isStarred ? 'Unstar' : 'Star'}
                        aria-label={isStarred ? 'Unstar' : 'Star'}
                      >
                        <svg
                          className="w-4 h-4"
                          fill={isStarred ? 'currentColor' : 'none'}
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                          strokeWidth={2}
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.563.563 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z"
                          />
                        </svg>
                      </button>

                      <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-rose-50 text-rose-700 border border-rose-200/80 shrink-0 mt-0.5 sm:mt-0">
                        Draft
                      </span>

                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold text-slate-900 truncate">
                            {draftTitle}
                          </span>
                          {d.snippet && (
                            <span className="text-xs text-slate-500 truncate max-w-md">
                              {d.snippet}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-3 flex-wrap">
                          <span>
                            {d.recipients_count > 0
                              ? `${d.recipients_count} recipients${
                                  d.source_name ? ` (${d.source_name})` : ''
                                }`
                              : 'No recipient list attached yet'}
                          </span>
                          {d.attachments_count > 0 && (
                            <span>{d.attachments_count} attachment(s)</span>
                          )}
                          {(d.follow_ups_count ?? 0) > 0 && (
                            <span className="text-[#0b57d0] font-medium">
                              +{d.follow_ups_count} follow-up step(s)
                            </span>
                          )}
                          {d.updated_at && (
                            <span>Saved {formatDateTime(d.updated_at)}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-2 pl-7 sm:pl-0 shrink-0">
                      <span className="text-xs font-semibold text-[#0b57d0] group-hover:underline px-1.5">
                        Edit Draft
                      </span>

                      {isTrashed ? (
                        <>
                          <button
                            type="button"
                            onClick={(e) => restoreEntryFromTrash(e, entry, draftTitle)}
                            className="px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-50 rounded-md transition-colors cursor-pointer"
                          >
                            Restore
                          </button>
                          <button
                            type="button"
                            onClick={(e) => deleteEntryPermanently(e, entry, draftTitle)}
                            className="px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50 rounded-md transition-colors cursor-pointer"
                          >
                            Delete Forever
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => moveEntryToTrash(e, entry, draftTitle)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors cursor-pointer"
                          title="Move to Trash"
                          aria-label="Move to Trash"
                        >
                          <svg
                            className="w-4 h-4"
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                            strokeWidth={1.75}
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"
                            />
                          </svg>
                        </button>
                      )}
                    </div>
                  </div>
                );
              }

              // 2. INBOX REPLY ROW
              if (entry.kind === 'reply') {
                const r = entry.reply;
                const senderLabel = r.contact_name
                  ? `${r.contact_name} (${r.contact_email})`
                  : r.contact_email;
                return (
                  <div
                    key={entry.itemKey}
                    onClick={() => setSelectedReply(r)}
                    className="px-4 py-3.5 hover:bg-slate-50/90 cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors group"
                  >
                    <div className="flex items-start sm:items-center gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={(e) => toggleStarEntry(e, entry)}
                        className={`p-1 rounded-md hover:bg-slate-100 transition-colors cursor-pointer shrink-0 mt-0.5 sm:mt-0 ${
                          isStarred
                            ? 'text-amber-400'
                            : 'text-slate-300 hover:text-amber-400'
                        }`}
                        title={isStarred ? 'Unstar' : 'Star'}
                        aria-label={isStarred ? 'Unstar' : 'Star'}
                      >
                        <svg
                          className="w-4 h-4"
                          fill={isStarred ? 'currentColor' : 'none'}
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                          strokeWidth={2}
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.563.563 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z"
                          />
                        </svg>
                      </button>

                      <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-amber-50 text-amber-800 border border-amber-200/80 shrink-0 mt-0.5 sm:mt-0">
                        Reply
                      </span>

                      {r.contact_stage && r.contact_stage !== 'replied' && (
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide border shrink-0 mt-0.5 sm:mt-0 ${
                            r.contact_stage === 'registered'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : r.contact_stage === 'interested'
                                ? 'bg-blue-50 text-[#0b57d0] border-blue-200'
                                : 'bg-slate-100 text-slate-600 border-slate-200'
                          }`}
                        >
                          {r.contact_stage}
                        </span>
                      )}

                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold text-slate-900 truncate">
                            {senderLabel}
                          </span>
                          <span className="text-xs font-medium text-slate-700 truncate">
                            {r.subject}
                          </span>
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-3 flex-wrap">
                          {r.snippet && (
                            <span className="text-slate-600 italic truncate max-w-lg">
                              &ldquo;{r.snippet}&rdquo;
                            </span>
                          )}
                          {r.created_at && <span>{formatDateTime(r.created_at)}</span>}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-2 pl-7 sm:pl-0 shrink-0">
                      <span className="text-xs font-semibold text-[#0b57d0] group-hover:underline px-1.5">
                        Open Reply
                      </span>

                      {isTrashed ? (
                        <>
                          <button
                            type="button"
                            onClick={(e) => restoreEntryFromTrash(e, entry, r.subject)}
                            className="px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-50 rounded-md transition-colors cursor-pointer"
                          >
                            Restore
                          </button>
                          <button
                            type="button"
                            onClick={(e) => deleteEntryPermanently(e, entry, r.subject)}
                            className="px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50 rounded-md transition-colors cursor-pointer"
                          >
                            Delete Forever
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => moveEntryToTrash(e, entry, r.subject)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors cursor-pointer"
                          title="Move to Trash"
                          aria-label="Move to Trash"
                        >
                          <svg
                            className="w-4 h-4"
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                            strokeWidth={1.75}
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"
                            />
                          </svg>
                        </button>
                      )}
                    </div>
                  </div>
                );
              }

              // 3. CAMPAIGN OUTREACH ROW
              const c = entry.campaign;
              const totalRecips = c.summary?.recipients ?? 0;
              const sentCnt = c.summary?.sent ?? 0;
              const pendingCnt = c.summary?.pending ?? 0;
              const opensCnt = c.summary?.opens ?? 0;
              const repliesCnt = c.summary?.replies ?? 0;
              const bouncesCnt = c.summary?.bounces ?? 0;
              const nextSendAt = c.summary?.next_send_at;

              return (
                <div
                  key={entry.itemKey}
                  onClick={() => navigate(`/campaigns/${c.id}`)}
                  className="px-4 py-3.5 hover:bg-slate-50/90 cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors group"
                >
                  <div className="flex items-start sm:items-center gap-3 min-w-0">
                    <button
                      type="button"
                      onClick={(e) => toggleStarEntry(e, entry)}
                      className={`p-1 rounded-md hover:bg-slate-100 transition-colors cursor-pointer shrink-0 mt-0.5 sm:mt-0 ${
                        isStarred
                          ? 'text-amber-400'
                          : 'text-slate-300 hover:text-amber-400'
                      }`}
                      title={isStarred ? 'Unstar' : 'Star'}
                      aria-label={isStarred ? 'Unstar' : 'Star'}
                    >
                      <svg
                        className="w-4 h-4"
                        fill={isStarred ? 'currentColor' : 'none'}
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth={2}
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.563.563 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z"
                        />
                      </svg>
                    </button>

                    <span
                      className={`w-2 h-2 rounded-full shrink-0 mt-2 sm:mt-0 ${
                        c.status === 'draft'
                          ? 'bg-rose-400'
                          : pendingCnt > 0 && sentCnt === 0
                            ? 'bg-[#0b57d0]'
                            : c.status === 'active'
                              ? 'bg-emerald-500'
                              : 'bg-amber-500'
                      }`}
                    />

                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-slate-900 truncate">
                          {c.name}
                        </span>
                        {c.status === 'draft' ? (
                          <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-rose-50 text-rose-700 border border-rose-200/80">
                            Campaign Draft
                          </span>
                        ) : pendingCnt > 0 && sentCnt === 0 ? (
                          <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-blue-50 text-[#0b57d0] border border-blue-200/80">
                            Scheduled
                          </span>
                        ) : (
                          <span className="px-2 py-0.2 rounded text-[10px] font-semibold uppercase tracking-wide bg-slate-100 text-slate-600 capitalize">
                            {c.status}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-3 flex-wrap">
                        <span>{totalRecips} recipients</span>
                        {nextSendAt && pendingCnt > 0 && (
                          <span className="text-[#0b57d0] font-medium">
                            Next send: {formatDateTime(nextSendAt)}
                          </span>
                        )}
                        {c.created_at && <span>{formatDate(c.created_at)}</span>}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-2 sm:gap-3 pl-7 sm:pl-0 flex-wrap">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium tabular-nums flex-wrap">
                      {sentCnt > 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-blue-50 text-[#0b57d0]">
                          {sentCnt} sent
                        </span>
                      )}
                      {opensCnt > 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700">
                          {opensCnt} seen
                        </span>
                      )}
                      {repliesCnt > 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800">
                          {repliesCnt} replied
                        </span>
                      )}
                      {pendingCnt > 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700">
                          {pendingCnt} scheduled
                        </span>
                      )}
                      {bouncesCnt > 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700">
                          {bouncesCnt} failed
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1">
                      <span className="text-xs font-semibold text-[#0b57d0] group-hover:underline px-1.5">
                        {c.status === 'draft' ? 'Configure' : 'Report'}
                      </span>

                      {isTrashed ? (
                        <>
                          <button
                            type="button"
                            onClick={(e) => restoreEntryFromTrash(e, entry, c.name)}
                            className="px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-50 rounded-md transition-colors cursor-pointer"
                          >
                            Restore
                          </button>
                          <button
                            type="button"
                            onClick={(e) => deleteEntryPermanently(e, entry, c.name)}
                            className="px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50 rounded-md transition-colors cursor-pointer"
                          >
                            Delete Forever
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => moveEntryToTrash(e, entry, c.name)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors cursor-pointer"
                          title="Move to Trash"
                          aria-label="Move to Trash"
                        >
                          <svg
                            className="w-4 h-4"
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                            strokeWidth={1.75}
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"
                            />
                          </svg>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Unified Reply Inbox Thread & Quick Reply Modal */}
      <Modal
        open={!!selectedReply}
        size="xl"
        onClose={() => {
          setSelectedReply(null);
          setQuickReplyBody('');
        }}
        title={replyThread?.reply_subject || selectedReply?.subject || 'Conversation Thread'}
        footer={
          selectedReply ? (
            <>
              <button
                type="button"
                onClick={() => {
                  const cid = selectedReply.contact_id;
                  setSelectedReply(null);
                  setQuickReplyBody('');
                  navigate(`/contacts/${cid}`);
                }}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Contact Profile
              </button>
              {selectedReply.campaign_id && (
                <button
                  type="button"
                  onClick={() => {
                    const campId = selectedReply.campaign_id;
                    setSelectedReply(null);
                    setQuickReplyBody('');
                    navigate(`/campaigns/${campId}`);
                  }}
                  className="px-3.5 py-1.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                >
                  Campaign Report
                </button>
              )}
            </>
          ) : undefined
        }
      >
        {selectedReply && (
          <div className="flex-1 min-h-0 flex flex-col gap-3 text-xs">
            {/* Contact Header & One-Click CRM Stage Tagging */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-slate-200 shrink-0">
              <div className="min-w-0">
                <div className="font-semibold text-slate-900 text-sm truncate">
                  {replyThread?.contact.name ||
                    selectedReply.contact_name ||
                    selectedReply.contact_email}
                </div>
                <div className="text-slate-500 truncate">
                  {replyThread?.contact.email || selectedReply.contact_email}
                  {(replyThread?.campaign?.name || selectedReply.campaign_name) && (
                    <span className="ml-2 text-slate-400">
                      • {replyThread?.campaign?.name || selectedReply.campaign_name}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mr-0.5">
                  Tag:
                </span>
                {(['interested', 'registered', 'replied', 'lost'] as Stage[]).map((st) => {
                  const currentSt =
                    replyThread?.contact.stage || selectedReply.contact_stage || 'replied';
                  const active = currentSt === st;
                  return (
                    <button
                      key={st}
                      type="button"
                      disabled={isUpdatingReplyStage}
                      onClick={() => handleTagReplyContactStage(st)}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-semibold capitalize border transition-colors cursor-pointer ${
                        active
                          ? st === 'registered'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : st === 'interested'
                              ? 'bg-[#0b57d0] text-white border-[#0b57d0]'
                              : st === 'lost'
                                ? 'bg-rose-600 text-white border-rose-600'
                                : 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {st}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Chronological Conversation Thread (scrolls smoothly with historical messages) */}
            <div
              ref={threadScrollRef}
              className="flex-1 min-h-[160px] max-h-[44dvh] overflow-y-auto space-y-2.5 pr-1"
            >
              {isThreadLoading ? (
                <div className="p-6 text-center text-slate-500">Loading full thread...</div>
              ) : replyThread && replyThread.messages.length > 0 ? (
                replyThread.messages.map((msg) => {
                  const isInbound = msg.direction === 'inbound';
                  return (
                    <div
                      key={msg.id}
                      className={`p-3 rounded-xl border space-y-1.5 ${
                        isInbound
                          ? 'bg-amber-50/50 border-amber-200/80'
                          : 'bg-slate-50/80 border-slate-200/80'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                              isInbound
                                ? 'bg-amber-100 text-amber-900'
                                : 'bg-blue-100 text-[#0b57d0]'
                            }`}
                          >
                            {isInbound
                              ? 'Recipient Reply'
                              : msg.kind === 'quick_reply'
                                ? 'Your Quick Reply'
                                : `Sent Step ${(msg.step_order ?? 0) + 1}`}
                          </span>
                          <span className="font-semibold text-slate-800 truncate">
                            {msg.sender}
                          </span>
                        </div>
                        {msg.timestamp && (
                          <span className="text-[11px] text-slate-400 shrink-0">
                            {formatDateTime(msg.timestamp)}
                          </span>
                        )}
                      </div>

                      <div className="text-slate-800 leading-relaxed whitespace-pre-wrap text-xs sm:text-[13px]">
                        {msg.body_text || '(Empty message)'}
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 text-slate-800 leading-relaxed whitespace-pre-wrap text-xs sm:text-sm">
                  {selectedReply.body_text ||
                    selectedReply.snippet ||
                    'Reply detected.'}
                </div>
              )}
            </div>

            {/* Inline Quick Reply Composer (pinned cleanly below scrollable thread) */}
            <div className="pt-2.5 border-t border-slate-200 space-y-2 shrink-0">
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Quick Reply (threads onto {replyThread?.reply_subject || selectedReply.subject})
              </label>
              <textarea
                rows={3}
                value={quickReplyBody}
                onChange={(e) => setQuickReplyBody(e.target.value)}
                placeholder={`Write your reply to ${
                  selectedReply.contact_name || selectedReply.contact_email
                }...`}
                className="w-full p-2.5 text-xs sm:text-sm text-slate-900 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#0b57d0]/15 focus:border-[#0b57d0] resize-y max-h-36"
              />
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={isSendingQuickReply || !quickReplyBody.trim()}
                  onClick={() => handleSendQuickReply('interested')}
                  className="px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 disabled:opacity-50 text-[#0b57d0] border border-blue-200 text-xs font-semibold cursor-pointer"
                >
                  Send &amp; Mark Interested
                </button>
                <button
                  type="button"
                  disabled={isSendingQuickReply || !quickReplyBody.trim()}
                  onClick={() => handleSendQuickReply('registered')}
                  className="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 disabled:opacity-50 text-emerald-800 border border-emerald-200 text-xs font-semibold cursor-pointer"
                >
                  Send &amp; Mark Registered
                </button>
                <button
                  type="button"
                  disabled={isSendingQuickReply || !quickReplyBody.trim()}
                  onClick={() => handleSendQuickReply()}
                  className="px-4 py-1.5 rounded-lg bg-[#0b57d0] hover:bg-[#0842a0] disabled:opacity-50 text-white text-xs font-semibold shadow-2xs cursor-pointer"
                >
                  {isSendingQuickReply ? 'Sending...' : 'Send Reply'}
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Floating Mobile Compose Action Button */}
      {!isComposeOpen && (
        <button
          type="button"
          onClick={() => {
            prepareFreshDraftSession();
            setSheetImportError(null);
            setIsCsvPromptOpen(true);
          }}
          className="lg:hidden fixed bottom-5 right-4 z-30 bg-slate-900 hover:bg-slate-800 text-white px-4 py-3 rounded-full shadow-elevated flex items-center gap-2 text-xs font-semibold cursor-pointer active:scale-95 transition-transform"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.27 20.876L5.999 12zm0 0h7.5" />
          </svg>
          <span>Send Mails</span>
        </button>
      )}

      {/* STEP 1: RECIPIENT IMPORT MODAL (CSV File OR Google Sheet Link) */}
      {isCsvPromptOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center z-50 p-2 sm:p-3.5">
          <div className="bg-white rounded-2xl shadow-elevated max-w-xl w-full max-h-[92dvh] flex flex-col overflow-hidden border border-slate-200 animate-scale-in">
            <div className="bg-slate-900 text-white px-5 py-3 flex items-center justify-between shrink-0">
              <span className="font-semibold text-sm">Import Recipients for Mail Merge</span>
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

            <div className="px-5 sm:px-6 pt-4 shrink-0">
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl border border-slate-200/80">
                <button
                  type="button"
                  onClick={() => {
                    setImportSourceTab('csv');
                    setSheetImportError(null);
                  }}
                  className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    importSourceTab === 'csv'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <svg className="w-4 h-4 text-[#0b57d0]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
                  </svg>
                  <span>Upload CSV / Excel</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setImportSourceTab('gsheet');
                    setSheetImportError(null);
                  }}
                  className={`flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    importSourceTab === 'gsheet'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <svg className="w-4 h-4 text-emerald-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3.375 19.5h17.25m-17.25 0a1.125 1.125 0 01-1.125-1.125M3.375 19.5h7.5c.621 0 1.125-.504 1.125-1.125m-9.75 0V5.625m0 12.75v-1.5c0-.621.504-1.125 1.125-1.125m18.375 2.625V5.625m0 12.75c0 .621-.504 1.125-1.125 1.125m1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125m0 3.75h-7.5A1.125 1.125 0 0112 18.375m9.75-12.75c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125m19.5 0v1.5c0 .621-.504 1.125-1.125 1.125M2.25 5.625v1.5c0 .621.504 1.125 1.125 1.125m0 0h17.25m-17.25 0h7.5c.621 0 1.125.504 1.125 1.125M3.375 8.25c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125m17.25-3.75h-7.5c-.621 0-1.125.504-1.125 1.125m8.625-1.125c.621 0 1.125.504 1.125 1.125v1.5c0 .621-.504 1.125-1.125 1.125m-17.25 0h7.5" />
                  </svg>
                  <span>Google Sheet Link</span>
                </button>
              </div>
            </div>

            <div className="px-5 sm:px-6 py-4 space-y-4 overflow-y-auto flex-1 min-h-0">
              {importSourceTab === 'csv' ? (
                <>
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">
                      Upload CSV or Excel (.xlsx) File of Recipients
                    </h3>
                    <p className="text-xs text-slate-500 mt-1">
                      Attach your recipient list (.csv, .tsv, or .xlsx). Automatically expands comma-separated emails in a cell as well as multiple email columns (<code className="bg-slate-100 px-1 rounded">email1</code>, <code className="bg-slate-100 px-1 rounded">email2</code>, <code className="bg-slate-100 px-1 rounded">email3</code>).
                    </p>
                  </div>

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
                      if (file && /\.(csv|tsv|xlsx)$/i.test(file.name)) {
                        void processCSVFile(file);
                      } else if (file) {
                        showToastMessage('Please upload a valid .csv, .tsv, or .xlsx file.', 'error');
                      }
                    }}
                    onClick={() => fileInputRef.current?.click()}
                    className={`border-2 border-dashed rounded-xl p-6 text-center cursor-pointer transition-all ${
                      isDraggingCsv
                        ? 'border-[#0b57d0] bg-blue-50/70'
                        : 'border-slate-300 hover:border-[#0b57d0] hover:bg-slate-50/80'
                    }`}
                  >
                    <div className="w-11 h-11 rounded-full bg-[#e8f0fe] text-[#0b57d0] mx-auto flex items-center justify-center mb-2.5">
                      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
                      </svg>
                    </div>
                    <p className="text-sm font-semibold text-slate-800">
                      Click to upload CSV / Excel (.xlsx) or drag and drop
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      Supports comma-separated multi-email cells, <code className="bg-slate-100 px-1 py-0.5 rounded text-slate-700">Email 1 / Email 2</code> columns, and custom fields
                    </p>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        fileInputRef.current?.click();
                      }}
                      className="mt-3.5 inline-flex items-center gap-2 bg-[#0b57d0] hover:bg-[#0842a0] text-white text-xs font-semibold px-5 py-2 rounded-full shadow-xs cursor-pointer transition-colors"
                    >
                      {isFetchingSheet ? 'Parsing File...' : 'Choose CSV / Excel File'}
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
                        In Google Sheets, click <strong>Share</strong> and set General access to <strong>Anyone with the link (Viewer)</strong>. Specific worksheet tabs (<code className="bg-white/80 px-1 rounded">#gid=...</code>) are detected automatically.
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
                      className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white text-xs font-semibold shadow-xs transition-colors flex items-center justify-center gap-2 cursor-pointer"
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
            </div>

            <div className="px-5 sm:px-6 py-3 bg-slate-50/80 border-t border-slate-100 flex items-center justify-between gap-2 text-xs shrink-0">
              <button
                type="button"
                onClick={loadSampleDataset}
                className="text-[#0b57d0] hover:underline font-medium cursor-pointer"
              >
                Load sample contacts (4)
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsCsvPromptOpen(false);
                    setIsComposeOpen(true);
                    setIsMaximized(true);
                    setIsMinimized(false);
                  }}
                  className="px-3 py-1.5 text-slate-600 hover:bg-slate-200/60 rounded-md cursor-pointer"
                >
                  Open Blank Composer
                </button>
                <button
                  type="button"
                  onClick={() => setIsCsvPromptOpen(false)}
                  className="px-3 py-1.5 text-slate-600 hover:bg-slate-200/60 rounded-md cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* STEP 2: FULL-SCREEN / FLOATING COMPOSE & RECIPIENT WORKSPACE */}
      {isComposeOpen && (
        <>
          {isMaximized && !isMinimized && (
            <div className="fixed inset-0 bg-slate-950/40 backdrop-blur-[2px] z-40" />
          )}
          <div
            className={`fixed z-50 bg-white border border-slate-200 shadow-2xl flex flex-col overflow-hidden transition-all duration-200 ${
              isMinimized
                ? 'bottom-0 right-4 sm:right-8 w-72 sm:w-80 h-11 rounded-t-xl overflow-hidden'
                : isMaximized
                  ? 'inset-0 sm:inset-1.5 lg:inset-2 w-auto h-auto sm:rounded-2xl'
                  : 'bottom-0 right-0 sm:right-4 w-full sm:w-[720px] sm:max-w-[calc(100vw-1.5rem)] h-[92dvh] sm:h-[640px] sm:max-h-[calc(100dvh-1.5rem)] rounded-t-xl'
            }`}
          >
            {/* 1. Titlebar */}
            <div className="bg-slate-900 text-white px-3.5 sm:px-4 py-2.5 flex items-center justify-between select-none shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-semibold text-xs text-slate-100">
                  {activeDraftId ? 'Edit Draft' : 'Mail Merge Composer'}
                </span>
                {csvFileName && (
                  <span className="inline-flex items-center gap-1.5 bg-slate-800 border border-slate-700 text-slate-200 text-[11px] px-2.5 py-0.5 rounded-full truncate max-w-[160px] sm:max-w-[240px]">
                    <span className="truncate">{csvFileName}</span>
                    <span className="text-emerald-400 font-semibold shrink-0">
                      ({recipients.length})
                    </span>
                  </span>
                )}
                {draftSaveState === 'saving' && (
                  <span className="hidden sm:inline text-[11px] text-slate-400">
                    Saving draft...
                  </span>
                )}
                {draftSaveState === 'saved' && (
                  <span className="hidden sm:inline text-[11px] text-emerald-400">
                    Draft saved
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1 text-slate-300 shrink-0">
                {!isMinimized && isMaximized && (
                  <button
                    type="button"
                    onClick={() => {
                      const next = !showDesktopPreview;
                      setShowDesktopPreview(next);
                      if (next) runDeliverabilityAudit();
                    }}
                    className={`hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium mr-1 transition-colors cursor-pointer ${
                      showDesktopPreview
                        ? 'bg-[#0b57d0] text-white'
                        : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
                    }`}
                  >
                    <span>Preview &amp; Check</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setIsMinimized((prev) => !prev)}
                  className="w-7 h-7 flex items-center justify-center hover:bg-slate-700/70 rounded-md cursor-pointer"
                  title={isMinimized ? 'Restore' : 'Minimize'}
                  aria-label="Minimize"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 12h-15" />
                  </svg>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setIsMaximized((prev) => !prev);
                    setIsMinimized(false);
                  }}
                  className="hidden sm:flex w-7 h-7 items-center justify-center hover:bg-slate-700/70 rounded-md cursor-pointer"
                  title={isMaximized ? 'Compact Window' : 'Fullscreen'}
                  aria-label="Toggle Fullscreen"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d={
                        isMaximized
                          ? 'M9 9V4.5M9 9H4.5M9 9L3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5l5.25 5.25'
                          : 'M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15'
                      }
                    />
                  </svg>
                </button>

                <button
                  type="button"
                  onClick={() => handleCloseComposer(true)}
                  className="w-7 h-7 flex items-center justify-center hover:bg-rose-600 hover:text-white rounded-md cursor-pointer"
                  title="Save draft & close"
                  aria-label="Close composer"
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>

            {!isMinimized && (
              <>
                {/* Mobile & Tablet Segmented Switcher (< lg) */}
                <div className="lg:hidden bg-slate-100 border-b border-slate-200 px-3 py-1.5 flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setMobileComposeTab('compose')}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                      mobileComposeTab === 'compose'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Draft Editor
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobileComposeTab('recipients')}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                      mobileComposeTab === 'recipients'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Recipients ({recipients.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileComposeTab('preview');
                      runDeliverabilityAudit();
                    }}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                      mobileComposeTab === 'preview'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600'
                    }`}
                  >
                    Preview &amp; Check
                  </button>
                </div>

                <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden bg-white">
                  {/* LEFT PANEL: Formatted Recipients Table */}
                  {((isMaximized && showCsvPreview && recipients.length > 0) ||
                    mobileComposeTab === 'recipients') && (
                    <div
                      className={`${
                        mobileComposeTab === 'recipients' ? 'flex flex-1' : 'hidden lg:flex'
                      } lg:w-[27%] xl:w-[25%] lg:min-w-[260px] lg:flex-initial border-r border-slate-200 bg-slate-50/60 flex-col min-h-0 overflow-hidden`}
                    >
                      <div className="px-3.5 py-2.5 bg-slate-100/90 border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-800 truncate flex items-center gap-1.5">
                            <svg
                              className="w-3.5 h-3.5 text-emerald-600 shrink-0"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                              strokeWidth={2}
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                              />
                            </svg>
                            <span className="truncate">
                              {csvFileName || (activeSheetUrl ? 'Google Sheet' : 'Recipients')}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {recipients.length} contact{recipients.length === 1 ? '' : 's'}
                            {detectedColumnsInfo
                              ? ` / Email: ${detectedColumnsInfo.emailColumn}`
                              : ''}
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
                            className="text-[11px] font-medium text-[#0b57d0] hover:underline cursor-pointer"
                          >
                            Change
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowCsvPreview(false)}
                            className="hidden lg:inline-block text-[11px] text-slate-500 hover:text-slate-800 px-1.5 py-0.5 rounded hover:bg-slate-200/70 cursor-pointer"
                            title="Hide Recipients Table"
                          >
                            Hide
                          </button>
                        </div>
                      </div>

                      {recipients.length === 0 ? (
                        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3">
                          <p className="text-xs text-slate-500">
                            No recipients loaded yet. Upload a CSV or import a Google Sheet link.
                          </p>
                          <button
                            type="button"
                            onClick={() => setIsCsvPromptOpen(true)}
                            className="px-3.5 py-1.5 rounded-lg bg-[#0b57d0] text-white text-xs font-semibold cursor-pointer"
                          >
                            Import Recipients
                          </button>
                        </div>
                      ) : (
                        <>
                          <div className="flex-1 min-h-0 overflow-auto bg-white">
                            <table className="w-full text-left border-collapse text-xs">
                            <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500 z-10">
                              <tr>
                                <th className="py-2 px-3 font-semibold w-9">#</th>
                                <th className="py-2 px-3 font-semibold whitespace-nowrap text-[#0b57d0]">
                                  Deliver To
                                </th>
                                {csvHeaders.length > 0 ? (
                                  csvHeaders.map((h) => (
                                    <th
                                      key={h}
                                      className="py-2 px-3 font-semibold whitespace-nowrap"
                                    >
                                      {h}
                                    </th>
                                  ))
                                ) : (
                                  <th className="py-2 px-3 font-semibold">Name</th>
                                )}
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {recipients.map((rec, idx) => (
                                <tr
                                  key={`${rec.email}-${idx}`}
                                  onClick={() => setPreviewIdx(idx)}
                                  className={`cursor-pointer transition-colors ${
                                    idx === safePreviewIdx
                                      ? 'bg-blue-50/70'
                                      : 'even:bg-slate-50/40 hover:bg-blue-50/40'
                                  }`}
                                >
                                  <td className="py-2 px-3 text-slate-400 font-mono text-[11px]">
                                    {idx + 1}
                                  </td>
                                  <td
                                    className="py-2 px-3 text-slate-900 font-medium whitespace-nowrap max-w-[190px] truncate"
                                    title={rec.email}
                                  >
                                    {rec.email}
                                  </td>
                                  {csvHeaders.length > 0 ? (
                                    csvHeaders.map((h, hIdx) => {
                                      const normKey = normalizeHeaderTag(h, hIdx);
                                      const legacyKey = h
                                        .toLowerCase()
                                        .replace(/[^a-z0-9_]/g, '_');
                                      const val =
                                        rec.custom_fields[h.trim()] ??
                                        rec.custom_fields[normKey] ??
                                        rec.custom_fields[legacyKey] ??
                                        '';
                                      return (
                                        <td
                                          key={h}
                                          className="py-2 px-3 text-slate-700 whitespace-nowrap max-w-[180px] truncate"
                                          title={val}
                                        >
                                          {val || <span className="text-slate-300">-</span>}
                                        </td>
                                      );
                                    })
                                  ) : (
                                    <td className="py-2 px-3 text-slate-600">{rec.name}</td>
                                  )}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          <div className="px-3 py-1.5 bg-slate-50 border-t border-slate-200 text-[11px] text-slate-500 flex items-center justify-between gap-2 shrink-0">
                            <span>
                              {recipients.length} email{recipients.length === 1 ? '' : 's'}
                              {sourceRawRows.length > 0 && sourceRawRows.length !== recipients.length
                                ? ` (${sourceRawRows.length} rows)`
                                : ''}{' '}
                              • {csvHeaders.length || 2} columns
                            </span>
                            <span className="text-slate-400">Click row to preview</span>
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {/* CENTER PANEL: Mail Draft Composer */}
                  <div
                    className={`${
                      mobileComposeTab === 'compose' ? 'flex' : 'hidden lg:flex'
                    } flex-1 flex-col min-w-0 min-h-0 overflow-hidden bg-white`}
                  >
                    {/* Recipients "To:" Row */}
                    <div className="px-3.5 sm:px-4 py-2 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-white shrink-0">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="text-xs font-semibold text-slate-500 w-7 select-none">
                          To
                        </span>

                        {recipients.length > 0 ? (
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${
                                activeSheetUrl
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : 'bg-blue-50 text-[#0b57d0] border-blue-200'
                              }`}
                            >
                              <span className="truncate max-w-[180px]">
                                {csvFileName ||
                                  (activeSheetUrl ? 'Google Sheet' : 'CSV Recipients')}
                              </span>
                              <span className="font-bold">({recipients.length})</span>
                              <button
                                type="button"
                                onClick={() => {
                                  setRecipients([]);
                                  setCsvHeaders([]);
                                  setSourceRawRows([]);
                                  setCsvFileName('');
                                  setActiveSheetUrl(null);
                                  setDetectedColumnsInfo(null);
                                }}
                                className="hover:text-rose-600 ml-0.5 cursor-pointer"
                                title="Remove recipients"
                                aria-label="Remove recipients"
                              >
                                <svg
                                  className="w-3.5 h-3.5"
                                  fill="none"
                                  viewBox="0 0 24 24"
                                  stroke="currentColor"
                                  strokeWidth={2}
                                >
                                  <path
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    d="M6 18L18 6M6 6l12 12"
                                  />
                                </svg>
                              </button>
                            </span>

                            {duplicateCount > 0 && (
                              <button
                                type="button"
                                onClick={deduplicateRecipients}
                                className="text-[11px] text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2 py-0.5 rounded-md transition-colors cursor-pointer"
                              >
                                Deduplicate ({duplicateCount})
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => {
                                setSheetImportError(null);
                                setImportSourceTab(activeSheetUrl ? 'gsheet' : 'csv');
                                setIsCsvPromptOpen(true);
                              }}
                              className="text-xs text-[#0b57d0] hover:underline cursor-pointer"
                            >
                              Change Source
                            </button>

                            {activeSheetUrl && (
                              <label
                                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50/80 text-emerald-800 border border-emerald-200 cursor-pointer select-none"
                                title="Automatically write back Delivery Status, Seen At, and Replied columns into your Google Sheet via Google OAuth"
                              >
                                <input
                                  type="checkbox"
                                  checked={sheetSyncEnabled}
                                  onChange={(e) => setSheetSyncEnabled(e.target.checked)}
                                  className="h-3 w-3 rounded border-emerald-300 accent-emerald-600"
                                />
                                <span>Live 2-Way Sheet Sync</span>
                              </label>
                            )}
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 flex-wrap">
                            <button
                              type="button"
                              onClick={() => fileInputRef.current?.click()}
                              className="inline-flex items-center gap-1.5 px-3 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-medium border border-slate-200 transition-colors cursor-pointer"
                            >
                              <span>Upload CSV / Excel</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSheetImportError(null);
                                setImportSourceTab('gsheet');
                                setIsCsvPromptOpen(true);
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 rounded-lg text-xs font-medium border border-emerald-200 transition-colors cursor-pointer"
                            >
                              <span>Google Sheet Link</span>
                            </button>
                            <button
                              type="button"
                              onClick={loadSampleDataset}
                              className="text-xs text-slate-500 hover:text-slate-800 underline cursor-pointer"
                            >
                              Sample (4)
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0">
                        {!showCc && (
                          <button
                            type="button"
                            onClick={() => setShowCc(true)}
                            className="text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                          >
                            Cc
                          </button>
                        )}
                        {!showBcc && (
                          <button
                            type="button"
                            onClick={() => setShowBcc(true)}
                            className="text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                          >
                            Bcc
                          </button>
                        )}
                        {isMaximized && !showCsvPreview && recipients.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setShowCsvPreview(true)}
                            className="hidden lg:inline-flex text-xs font-medium text-[#0b57d0] hover:bg-blue-50 px-2.5 py-1 rounded-md border border-blue-200 transition-colors cursor-pointer"
                          >
                            Show Sheet ({recipients.length})
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Optional Cc Row */}
                    {showCc && (
                      <div className="px-3.5 sm:px-4 py-1.5 border-b border-slate-200 flex items-center gap-2 bg-white shrink-0">
                        <span className="text-xs font-semibold text-slate-500 w-9 select-none shrink-0">
                          Cc
                        </span>
                        <input
                          type="text"
                          value={ccEmails}
                          onChange={(e) => setCcEmails(e.target.value)}
                          placeholder="Comma-separated Cc emails"
                          className="w-full text-xs text-slate-900 placeholder-slate-400 focus:outline-none bg-transparent"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setCcEmails('');
                            setShowCc(false);
                          }}
                          className="text-slate-400 hover:text-slate-700 p-0.5 rounded cursor-pointer"
                          aria-label="Remove Cc"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </div>
                    )}

                    {/* Optional Bcc Row */}
                    {showBcc && (
                      <div className="px-3.5 sm:px-4 py-1.5 border-b border-slate-200 flex items-center gap-2 bg-white shrink-0">
                        <span className="text-xs font-semibold text-slate-500 w-9 select-none shrink-0">
                          Bcc
                        </span>
                        <input
                          type="text"
                          value={bccEmails}
                          onChange={(e) => setBccEmails(e.target.value)}
                          placeholder="Comma-separated hidden Bcc emails"
                          className="w-full text-xs text-slate-900 placeholder-slate-400 focus:outline-none bg-transparent"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setBccEmails('');
                            setShowBcc(false);
                          }}
                          className="text-slate-400 hover:text-slate-700 p-0.5 rounded cursor-pointer"
                          aria-label="Remove Bcc"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </div>
                    )}

                    {/* Merge Fields, Blank-Cell Fallbacks & Spintax Strip */}
                    <div className="px-3.5 sm:px-4 py-1.5 bg-slate-50/80 border-b border-slate-200 space-y-1.5 shrink-0">
                      <div className="flex items-center justify-between gap-2 overflow-x-auto">
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-[11px] font-semibold text-slate-500 mr-0.5 shrink-0">
                            Merge Tags
                          </span>
                          {availableTags.map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => insertToken(tag)}
                              className="px-2.5 py-0.5 text-[11px] font-mono font-medium rounded-md bg-white text-[#0b57d0] border border-blue-200/90 hover:bg-blue-50 hover:border-blue-300 transition-all active:scale-95 cursor-pointer shrink-0"
                              title={`Insert {{ ${tag} }} into ${activeField === 'subject' ? 'Subject line' : 'Message body'}`}
                            >
                              {`{{ ${tag} }}`}
                            </button>
                          ))}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              setHelperDrawer((cur) =>
                                cur === 'templates' ? 'none' : 'templates',
                              )
                            }
                            className={`px-2.5 py-0.5 text-[11px] font-semibold rounded-md border transition-colors cursor-pointer ${
                              helperDrawer === 'templates'
                                ? 'bg-[#0b57d0] text-white border-[#0b57d0]'
                                : 'bg-blue-50/80 text-[#0b57d0] border-blue-200 hover:bg-blue-100'
                            }`}
                            title="Load a curated E-Cell IIT Kharagpur template into the current step"
                          >
                            E-Cell Templates ({reusableTemplates.length})
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              if (!availableTags.includes(fallbackTagKey)) {
                                setFallbackTagKey(availableTags[0] || 'name');
                              }
                              setHelperDrawer((cur) => (cur === 'fallback' ? 'none' : 'fallback'));
                            }}
                            className={`px-2.5 py-0.5 text-[11px] font-semibold rounded-md border transition-colors cursor-pointer ${
                              helperDrawer === 'fallback'
                                ? 'bg-slate-900 text-white border-slate-900'
                                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                            }`}
                            title='Insert fallback filter when cell is blank, e.g. {{ poc | default("Team") }}'
                          >
                            + Fallback Filter
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setHelperDrawer((cur) => (cur === 'spintax' ? 'none' : 'spintax'))
                            }
                            className={`px-2.5 py-0.5 text-[11px] font-semibold rounded-md border transition-colors cursor-pointer ${
                              helperDrawer === 'spintax'
                                ? 'bg-slate-900 text-white border-slate-900'
                                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                            }`}
                            title="Insert Spintax phrase variations so bulk emails have distinct content hashes"
                          >
                            + Spintax Variation
                          </button>
                        </div>
                      </div>

                      {helperDrawer === 'templates' && (
                        <div className="pt-1.5 border-t border-slate-200/80 space-y-2 text-xs">
                          <div className="flex items-center justify-between gap-2 overflow-x-auto">
                            <div className="flex items-center gap-1 shrink-0">
                              {[
                                'All',
                                'CnA (Competitions & Associations)',
                                'SnA (Startups & Alumni Relations)',
                                'Events',
                              ].map((cat) => (
                                <button
                                  key={cat}
                                  type="button"
                                  onClick={() => setTemplateCatFilter(cat)}
                                  className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border cursor-pointer shrink-0 ${
                                    templateCatFilter === cat
                                      ? 'bg-slate-900 text-white border-slate-900'
                                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                                  }`}
                                >
                                  {cat}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-40 overflow-y-auto pr-1">
                            {reusableTemplates
                              .filter(
                                (t) =>
                                  templateCatFilter === 'All' ||
                                  (t.category || 'Events') === templateCatFilter,
                              )
                              .map((tpl) => {
                                const fuCnt = Array.isArray(tpl.follow_ups)
                                  ? tpl.follow_ups.length
                                  : 0;
                                return (
                                  <button
                                    key={tpl.id}
                                    type="button"
                                    onClick={() => applyTemplateToComposer(tpl)}
                                    className="p-2 rounded-lg bg-white hover:bg-blue-50/70 border border-slate-200 hover:border-blue-300 text-left transition-colors cursor-pointer"
                                  >
                                    <div className="text-[11px] font-semibold text-slate-900 truncate">
                                      {tpl.name}
                                    </div>
                                    <div className="text-[10px] text-slate-500 truncate mt-0.5 flex items-center gap-1">
                                      <span>{(tpl.category || 'Events').split('(')[0].trim()}</span>
                                      {fuCnt > 0 && (
                                        <span className="px-1 py-0.2 rounded bg-emerald-50 text-emerald-700 font-semibold">
                                          +{fuCnt} follow-ups
                                        </span>
                                      )}
                                      <span className="truncate">• {tpl.subject_template}</span>
                                    </div>
                                  </button>
                                );
                              })}
                          </div>
                        </div>
                      )}

                      {helperDrawer === 'fallback' && (
                        <div className="pt-1 border-t border-slate-200/70 flex flex-wrap items-center gap-2 text-xs">
                          <span className="text-[11px] text-slate-600 font-medium">
                            If column
                          </span>
                          <select
                            value={fallbackTagKey}
                            onChange={(e) => setFallbackTagKey(e.target.value)}
                            className="px-2 py-0.5 bg-white border border-slate-300 rounded text-xs font-mono text-slate-800"
                          >
                            {availableTags.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                          <span className="text-[11px] text-slate-600 font-medium">
                            is blank, use
                          </span>
                          <input
                            type="text"
                            value={fallbackDefaultVal}
                            onChange={(e) => setFallbackDefaultVal(e.target.value)}
                            placeholder="there / Team"
                            className="w-28 px-2 py-0.5 bg-white border border-slate-300 rounded text-xs text-slate-800"
                          />
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              const safeFallback = (fallbackDefaultVal || 'there').replace(
                                /"/g,
                                "'",
                              );
                              insertToken(`{{ ${fallbackTagKey} | default("${safeFallback}") }}`);
                              setHelperDrawer('none');
                            }}
                            className="px-2.5 py-0.5 rounded bg-[#0b57d0] hover:bg-[#0842a0] text-white text-[11px] font-semibold cursor-pointer"
                          >
                            Insert {`{{ ${fallbackTagKey} | default("${fallbackDefaultVal || 'there'}") }}`}
                          </button>
                        </div>
                      )}

                      {helperDrawer === 'spintax' && (
                        <div className="pt-1 border-t border-slate-200/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[11px] text-slate-500 font-medium">
                              1-Click Presets:
                            </span>
                            {SPINTAX_PRESETS.map((sp) => (
                              <button
                                key={sp.label}
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => {
                                  insertToken(sp.expr);
                                  setHelperDrawer('none');
                                }}
                                className="px-2 py-0.5 rounded bg-white hover:bg-blue-50 text-[#0b57d0] border border-blue-200 text-[11px] font-medium cursor-pointer"
                              >
                                {sp.label}
                              </button>
                            ))}
                          </div>

                          <div className="flex items-center gap-1.5 flex-1 min-w-[240px]">
                            <input
                              type="text"
                              value={customSpintaxInput}
                              onChange={(e) => setCustomSpintaxInput(e.target.value)}
                              placeholder="Option 1 | Option 2 | Option 3"
                              className="flex-1 px-2 py-0.5 bg-white border border-slate-300 rounded text-xs text-slate-800"
                            />
                            <button
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                const parts = customSpintaxInput
                                  .split('|')
                                  .map((p) => p.trim())
                                  .filter(Boolean);
                                if (parts.length < 2) {
                                  showToastMessage(
                                    'Separate at least 2 variations with | (pipe).',
                                    'error',
                                  );
                                  return;
                                }
                                insertToken(`{${parts.join('|')}}`);
                                setHelperDrawer('none');
                              }}
                              className="px-2.5 py-0.5 rounded bg-[#0b57d0] hover:bg-[#0842a0] text-white text-[11px] font-semibold cursor-pointer shrink-0"
                            >
                              Insert Spintax
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                     {/* Subject Line & Automated Follow-Up Sequence Bar */}
                    <div className="px-3.5 sm:px-4 py-1.5 bg-slate-50/90 border-b border-slate-200 flex items-center justify-between gap-2 overflow-x-auto shrink-0">
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setActiveStepTab(0)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                            activeStepTab === 0
                              ? 'bg-slate-900 text-white shadow-2xs'
                              : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          Step 1: Initial Mail
                        </button>

                        {followUps.map((fu, idx) => {
                          const tabIndex = idx + 1;
                          const isSelected = activeStepTab === tabIndex;
                          return (
                            <div
                              key={`fu-tab-${idx}`}
                              className={`inline-flex items-center rounded-lg text-xs font-semibold border transition-colors ${
                                isSelected
                                  ? 'bg-[#0b57d0] text-white border-[#0b57d0] shadow-2xs'
                                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => setActiveStepTab(tabIndex)}
                                className="px-2.5 py-1 cursor-pointer"
                              >
                                Step {tabIndex + 1}: +{fu.delay_days}d (
                                {fu.condition === 'not_opened' ? 'If Unopened' : 'If No Reply'})
                              </button>
                              <button
                                type="button"
                                onClick={() => removeFollowUpStep(idx)}
                                className={`pr-2 pl-0.5 py-1 cursor-pointer ${
                                  isSelected
                                    ? 'text-blue-100 hover:text-white'
                                    : 'text-slate-400 hover:text-rose-600'
                                }`}
                                title="Remove follow-up step"
                                aria-label="Remove follow-up step"
                              >
                                ×
                              </button>
                            </div>
                          );
                        })}

                        {followUps.length < 9 && (
                          <button
                            type="button"
                            onClick={addFollowUpStep}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-[#0b57d0] bg-blue-50/90 hover:bg-blue-100 border border-blue-200/90 transition-colors cursor-pointer shrink-0"
                          >
                            <span>
                              + Add Follow-up Step
                              {followUps.length === 0 ? ' (If No Reply after 3 Days)' : ''}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div ref={subjectPickerRef} className="relative border-b border-slate-200 bg-white shrink-0">
                      {activeFollowUp ? (
                        <div>
                          <div className="px-3.5 sm:px-4 py-2 bg-blue-50/40 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex flex-wrap items-center gap-1.5 text-slate-700">
                              <span className="font-semibold text-slate-800">Auto-send</span>
                              <input
                                type="number"
                                min={1}
                                max={60}
                                value={activeFollowUp.delay_days}
                                onChange={(e) => {
                                  const days = Math.max(1, Math.min(60, Number(e.target.value) || 3));
                                  setFollowUps((prev) =>
                                    prev.map((it, idx) =>
                                      idx === activeStepTab - 1 ? { ...it, delay_days: days } : it,
                                    ),
                                  );
                                }}
                                className="w-14 px-2 py-0.5 text-xs font-semibold bg-white border border-slate-300 rounded-md text-center focus:outline-none focus:border-[#0b57d0]"
                              />
                              <span>days after Step {activeStepTab} if</span>
                              <select
                                value={activeFollowUp.condition || 'no_reply'}
                                onChange={(e) => {
                                  const cond = e.target.value as 'no_reply' | 'not_opened';
                                  setFollowUps((prev) =>
                                    prev.map((it, idx) =>
                                      idx === activeStepTab - 1 ? { ...it, condition: cond } : it,
                                    ),
                                  );
                                }}
                                className="px-2 py-0.5 text-xs font-semibold bg-white border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:border-[#0b57d0]"
                              >
                                <option value="no_reply">No Reply (Recommended)</option>
                                <option value="not_opened">Not Opened</option>
                              </select>
                            </div>

                            <div className="flex items-center gap-1 flex-wrap">
                              <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold mr-0.5">
                                Presets:
                              </span>
                              {FOLLOW_UP_PRESETS.map((preset) => (
                                <button
                                  key={preset.label}
                                  type="button"
                                  onClick={() => {
                                    const activeSigObj = activeSignatureId
                                      ? signatures.find((s) => s.id === activeSignatureId) || null
                                      : null;
                                    const nextPresetBody = activeSigObj
                                      ? attachSignatureBlock(preset.body, activeSigObj)
                                      : preset.body;
                                    setFollowUps((prev) =>
                                      prev.map((it, idx) =>
                                        idx === activeStepTab - 1
                                          ? { ...it, body_template: nextPresetBody }
                                          : it,
                                      ),
                                    );
                                  }}
                                  className="px-2 py-0.5 rounded bg-white hover:bg-slate-100 border border-slate-200 text-[11px] text-slate-700 font-medium cursor-pointer"
                                >
                                  {preset.label}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="px-3.5 sm:px-4 py-2 flex items-center gap-2 bg-white">
                            <span className="text-xs font-semibold text-slate-500 w-14 select-none shrink-0">
                              Subject
                            </span>
                            <input
                              ref={followUpSubjectInputRef}
                              type="text"
                              value={activeFollowUp.subject_template || ''}
                              onFocus={() => setActiveField('subject')}
                              onChange={(e) => {
                                const val = e.target.value;
                                setFollowUps((prev) =>
                                  prev.map((it, idx) =>
                                    idx === activeStepTab - 1
                                      ? { ...it, subject_template: val }
                                      : it,
                                  ),
                                );
                              }}
                              placeholder={`Subject (default: Re: ${subject || 'Initial Subject'}) — supports {{ column }}`}
                              className="w-full min-w-0 text-sm font-medium text-slate-900 placeholder-slate-400 focus:outline-none bg-transparent"
                            />
                            <button
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => setShowSubjectColPicker((p) => !p)}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer shrink-0 ${
                                showSubjectColPicker
                                  ? 'bg-[#0b57d0] text-white border-[#0b57d0]'
                                  : 'bg-blue-50/80 hover:bg-blue-100 text-[#0b57d0] border-blue-200'
                              }`}
                              title="Insert personalized sheet/CSV column into Follow-Up Subject"
                            >
                              <span>+ Subject Column</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="px-3.5 sm:px-4 py-2 flex items-center gap-2 bg-white">
                          <span className="text-xs font-semibold text-slate-500 w-14 select-none shrink-0">
                            Subject
                          </span>
                          <input
                            ref={subjectInputRef}
                            type="text"
                            value={subject}
                            onFocus={() => setActiveField('subject')}
                            onChange={(e) => setSubject(e.target.value)}
                            placeholder="Enter subject line — click + Column or use {{ company_name }} to personalize..."
                            className="w-full text-sm font-medium text-slate-900 placeholder-slate-400 focus:outline-none bg-transparent"
                          />
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => setShowSubjectColPicker((p) => !p)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer shrink-0 ${
                              showSubjectColPicker
                                ? 'bg-[#0b57d0] text-white border-[#0b57d0]'
                                : 'bg-blue-50/80 hover:bg-blue-100 text-[#0b57d0] border-blue-200'
                            }`}
                            title="Insert any custom sheet/CSV column directly into the Subject line"
                          >
                            <span>+ Insert Column</span>
                          </button>
                        </div>
                      )}

                      {showSubjectColPicker && (
                        <div className="absolute right-3 top-full mt-1 w-80 max-w-[calc(100vw-2rem)] bg-white border border-slate-200 rounded-xl shadow-elevated z-30 p-2 space-y-1.5">
                          <div className="flex items-center justify-between px-1.5 pb-1 border-b border-slate-100">
                            <span className="text-[11px] font-semibold text-slate-700">
                              Insert Column in Subject
                            </span>
                            <span className="text-[10px] text-slate-400">
                              {activePreviewRecipient
                                ? `Sample: ${activePreviewRecipient.email}`
                                : 'Click to insert'}
                            </span>
                          </div>
                          <div className="max-h-52 overflow-y-auto divide-y divide-slate-100">
                            {subjectColumnOptions.map((opt) => (
                              <button
                                key={opt.tag}
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => {
                                  insertIntoSubject(opt.tag);
                                  setShowSubjectColPicker(false);
                                }}
                                className="w-full px-2 py-1.5 text-left hover:bg-blue-50/70 rounded-md flex items-center justify-between gap-2 text-xs cursor-pointer"
                              >
                                <div className="min-w-0">
                                  <div className="font-medium text-slate-800 truncate">
                                    {opt.label}
                                  </div>
                                  <div className="text-[10px] font-mono text-[#0b57d0]">
                                    {`{{ ${opt.tag} }}`}
                                  </div>
                                </div>
                                {opt.sample ? (
                                  <span className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200/80 px-1.5 py-0.5 rounded max-w-[130px] truncate shrink-0">
                                    {opt.sample}
                                  </span>
                                ) : (
                                  <span className="text-[10px] text-slate-400 shrink-0">
                                    Insert
                                  </span>
                                )}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {liveRenderedSubjectLine !== null && (
                        <div className="px-3.5 sm:px-4 py-1 bg-slate-50/90 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px]">
                          <div className="min-w-0 flex items-center gap-1.5 truncate">
                            <span className="font-semibold text-emerald-700 shrink-0">
                              Subject Preview
                              {activePreviewRecipient
                                ? ` (${safePreviewIdx + 1}/${recipients.length}):`
                                : ':'}
                            </span>
                            <span className="text-slate-800 font-medium truncate" title={liveRenderedSubjectLine}>
                              {liveRenderedSubjectLine}
                            </span>
                          </div>
                          {recipients.length > 1 && (
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                disabled={safePreviewIdx <= 0}
                                onClick={() => setPreviewIdx((i) => Math.max(0, i - 1))}
                                className="px-1.5 py-0.2 rounded border border-slate-200 bg-white text-slate-600 disabled:opacity-40 cursor-pointer"
                                title="Previous recipient"
                              >
                                ‹
                              </button>
                              <button
                                type="button"
                                disabled={safePreviewIdx >= recipients.length - 1}
                                onClick={() =>
                                  setPreviewIdx((i) => Math.min(recipients.length - 1, i + 1))
                                }
                                className="px-1.5 py-0.2 rounded border border-slate-200 bg-white text-slate-600 disabled:opacity-40 cursor-pointer"
                                title="Next recipient"
                              >
                                ›
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Message Body Canvas */}
                    <div className="flex-1 min-h-0 flex flex-col bg-white">
                      <GmailComposer
                        value={activeEditorBody}
                        onChange={handleActiveBodyChange}
                        format="html"
                        placeholder={
                          activeFollowUp
                            ? 'Write your threaded follow-up message here...'
                            : 'Write your email message here...'
                        }
                        onFocus={() => setActiveField('body')}
                        insertRef={insertTokenRef}
                      />
                    </div>

                    {/* Attached Files Strip */}
                    {attachments.length > 0 && (
                      <div className="bg-slate-50 border-t border-slate-200 px-3.5 py-1.5 flex flex-wrap items-center gap-1.5 max-h-16 overflow-y-auto shrink-0">
                        {attachments.map((att, idx) => (
                          <span
                            key={`${att.filename}-${idx}`}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white border border-slate-200 text-xs text-slate-700 shadow-2xs"
                          >
                            <svg
                              className="w-3.5 h-3.5 text-slate-500 shrink-0"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                              strokeWidth={1.75}
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="M18.375 12.739l-7.693 7.693a4.5 4.5 0 01-6.364-6.364l10.94-10.94A3 3 0 1119.5 7.372L8.552 18.32m.009-.01l-.01.01m5.699-9.941l-7.81 7.81a1.5 1.5 0 002.112 2.13"
                              />
                            </svg>
                            <span className="max-w-[160px] truncate font-medium">
                              {att.filename}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              {att.size < 1024 * 1024
                                ? `${Math.max(1, Math.round(att.size / 1024))} KB`
                                : `${(att.size / (1024 * 1024)).toFixed(1)} MB`}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setAttachments((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="text-slate-400 hover:text-rose-600 ml-0.5 cursor-pointer"
                              aria-label="Remove attachment"
                            >
                              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                              </svg>
                            </button>
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Safe Delivery Schedule Estimate Banner */}
                    {recipients.length > 0 && scheduleEstimate && (
                      <div className="bg-emerald-50/80 border-t border-emerald-200 px-3.5 sm:px-4 py-1.5 text-[11px] text-emerald-900 flex flex-wrap items-center justify-between gap-2 shrink-0">
                        <div className="flex items-center gap-2">
                          <span className="inline-block w-2 h-2 rounded-full bg-emerald-600 shrink-0" />
                          <span>
                            <strong className="font-semibold">Safe Delivery Plan:</strong>{' '}
                            {scheduleEstimate.queued_count > 0 ? (
                              <>
                                {scheduleEstimate.immediate_count > 0
                                  ? `${scheduleEstimate.immediate_count} now, `
                                  : ''}
                                <strong>{scheduleEstimate.queued_count}</strong> in office hours (
                                {scheduleEstimate.office_hours_label}, matured quota{' '}
                                {scheduleEstimate.daily_cap}/{scheduleEstimate.max_daily_cap ?? 300}/day, max{' '}
                                {scheduleEstimate.hourly_cap ?? 25}/hr)
                              </>
                            ) : (
                              <>
                                All {scheduleEstimate.immediate_count} send now (5-12s pacing, quota{' '}
                                {scheduleEstimate.daily_cap}/{scheduleEstimate.max_daily_cap ?? 300}/day, max{' '}
                                {scheduleEstimate.hourly_cap ?? 25}/hr)
                              </>
                            )}
                          </span>
                        </div>
                        <div className="font-medium text-emerald-800">
                          {scheduleEstimate.estimated_duration_label}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* RIGHT PANEL: Live Personalized Preview & Spam/MX Deliverability Check */}
                  {(showDesktopPreview || mobileComposeTab === 'preview') && (
                    <div
                      className={`${
                        mobileComposeTab === 'preview' ? 'flex flex-1' : 'hidden lg:flex'
                      } lg:w-[32%] xl:w-[30%] lg:min-w-[300px] lg:flex-initial border-l border-slate-200 bg-slate-50/70 flex-col min-h-0 overflow-y-auto p-3 space-y-3`}
                    >
                      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-2xs">
                        <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-900">
                            Personalized Preview
                          </span>
                          {recipients.length > 0 && (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={safePreviewIdx <= 0}
                                onClick={() => setPreviewIdx((i) => Math.max(0, i - 1))}
                                className="px-2 py-0.5 text-[11px] border border-slate-200 rounded bg-white disabled:opacity-40 cursor-pointer"
                              >
                                Prev
                              </button>
                              <span className="text-[11px] text-slate-500 tabular-nums px-1">
                                {safePreviewIdx + 1} / {recipients.length}
                              </span>
                              <button
                                type="button"
                                disabled={safePreviewIdx >= recipients.length - 1}
                                onClick={() =>
                                  setPreviewIdx((i) => Math.min(recipients.length - 1, i + 1))
                                }
                                className="px-2 py-0.5 text-[11px] border border-slate-200 rounded bg-white disabled:opacity-40 cursor-pointer"
                              >
                                Next
                              </button>
                            </div>
                          )}
                        </div>

                        <div className="p-3.5 space-y-2.5 text-xs">
                          <div className="text-[11px] text-slate-500 truncate">
                            Recipient:{' '}
                            <span className="font-medium text-slate-800">
                              {activePreviewRecipient
                                ? `${activePreviewRecipient.name} <${activePreviewRecipient.email}>`
                                : 'Sample Contact'}
                            </span>
                          </div>

                          {livePreview?.spintax_variations &&
                            livePreview.spintax_variations > 1 && (
                              <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-800 flex items-center justify-between">
                                <span>
                                  <strong>{livePreview.spintax_variations}</strong> unique Spintax phrase variations active
                                </span>
                                <span className="text-[10px] font-semibold uppercase text-emerald-700">
                                  Anti-Bulk Hash
                                </span>
                              </div>
                            )}

                          {livePreview?.missing_variables &&
                            livePreview.missing_variables.length > 0 && (
                              <div className="p-2 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-800 space-y-1">
                                <div>
                                  Empty variable(s) for this row:{' '}
                                  <span className="font-mono font-semibold">
                                    {livePreview.missing_variables.join(', ')}
                                  </span>
                                </div>
                                <div className="text-[10px] text-amber-700">
                                  Tip: Use <code className="bg-white px-1 rounded">{`{{ ${livePreview.missing_variables[0]} | default("Team") }}`}</code> via <strong>+ Fallback Filter</strong> so blank cells render naturally.
                                </div>
                              </div>
                            )}

                          {livePreview?.error && (
                            <div className="p-2 rounded-lg bg-rose-50 border border-rose-200 text-[11px] text-rose-700">
                              Template syntax error: {livePreview.error}
                            </div>
                          )}

                          <div className="border-t border-slate-100 pt-2">
                            <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                              Rendered Subject
                            </div>
                            <div className="text-xs font-semibold text-slate-900 mt-0.5">
                              {isPreviewLoading
                                ? 'Rendering...'
                                : livePreview?.subject || '(Empty subject)'}
                            </div>
                          </div>

                          <div className="border-t border-slate-100 pt-2">
                            <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold mb-1">
                              Rendered Message
                            </div>
                            <div
                              className="prose prose-sm max-w-none text-xs text-slate-800 bg-slate-50/60 border border-slate-100 rounded-lg p-3 max-h-72 overflow-y-auto"
                              dangerouslySetInnerHTML={{
                                __html: sanitizeHtml(livePreview?.body || body),
                              }}
                            />
                          </div>
                        </div>
                      </div>

                      <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="text-xs font-semibold text-slate-900">
                              Deliverability &amp; Spam Guard
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Pre-flight copy &amp; MX domain check
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={isRunningCheck}
                            onClick={runDeliverabilityAudit}
                            className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold cursor-pointer"
                          >
                            {isRunningCheck ? 'Checking...' : 'Run Check'}
                          </button>
                        </div>

                        {spamResult && (
                          <div className="space-y-2 pt-1 border-t border-slate-100">
                            <div className="flex items-center justify-between text-xs">
                              <span className="text-slate-600 font-medium">Spam Risk Score</span>
                              <span
                                className={`px-2 py-0.5 rounded-full text-[11px] font-semibold capitalize ${
                                  spamResult.risk_level === 'low'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : spamResult.risk_level === 'medium'
                                      ? 'bg-amber-50 text-amber-800'
                                      : 'bg-rose-50 text-rose-700'
                                }`}
                              >
                                {spamResult.risk_level} ({spamResult.spam_score}/100)
                              </span>
                            </div>

                            {spamResult.warnings.length > 0 ? (
                              <ul className="space-y-1 text-[11px] text-amber-800 bg-amber-50/70 border border-amber-200/80 rounded-lg p-2.5">
                                {spamResult.warnings.map((w, i) => (
                                  <li key={i}>{w}</li>
                                ))}
                              </ul>
                            ) : (
                              <div className="text-[11px] text-emerald-700 bg-emerald-50/70 border border-emerald-200/80 rounded-lg p-2">
                                Clean copy: no spam trigger phrases detected.
                              </div>
                            )}
                          </div>
                        )}

                        {verifyResult && (
                          <div className="space-y-2 pt-2 border-t border-slate-100 text-xs">
                            <div className="grid grid-cols-3 gap-1.5 text-center">
                              <div className="p-2 rounded-lg bg-emerald-50/70">
                                <div className="font-bold text-emerald-800">
                                  {verifyResult.deliverable_count}
                                </div>
                                <div className="text-[10px] text-emerald-700">Valid MX</div>
                              </div>
                              <div className="p-2 rounded-lg bg-amber-50/70">
                                <div className="font-bold text-amber-800">
                                  {verifyResult.typo_count}
                                </div>
                                <div className="text-[10px] text-amber-700">Typos</div>
                              </div>
                              <div className="p-2 rounded-lg bg-rose-50/70">
                                <div className="font-bold text-rose-800">
                                  {verifyResult.undeliverable_count}
                                </div>
                                <div className="text-[10px] text-rose-700">Invalid</div>
                              </div>
                            </div>

                            {verifyResult.typo_count > 0 && (
                              <button
                                type="button"
                                onClick={applyTypoSuggestions}
                                className="w-full py-1.5 px-3 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 text-[11px] font-semibold transition-colors cursor-pointer"
                              >
                                Auto-Fix {verifyResult.typo_count} Domain Typo(s)
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Persistent Compose Bottom Action Bar */}
                <div className="bg-white border-t border-slate-200 px-3 sm:px-4 py-2.5 flex items-center justify-between gap-2 select-none shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="relative inline-flex rounded-full shadow-xs" ref={sendMenuRef}>
                      <button
                        type="button"
                        disabled={isSending}
                        onClick={handleSend}
                        className="bg-[#0b57d0] hover:bg-[#0842a0] disabled:bg-slate-300 text-white px-4 sm:px-5 py-2 rounded-l-full font-semibold text-xs transition-colors flex items-center gap-1.5 cursor-pointer"
                      >
                        {isSending ? (
                          <>
                            <span className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin" />
                            <span>Sending...</span>
                          </>
                        ) : (
                          <span>Send ({recipients.length})</span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowSendMenu((prev) => !prev)}
                        className="bg-[#0b57d0] hover:bg-[#0842a0] text-white px-2.5 py-2 rounded-r-full border-l border-blue-400/60 transition-colors cursor-pointer flex items-center"
                        title="More send options"
                        aria-label="More send options"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
                        </svg>
                      </button>

                      {showSendMenu && (
                        <div className="absolute bottom-11 left-0 w-52 bg-white rounded-xl shadow-elevated border border-slate-200 py-1.5 z-50 text-xs animate-scale-in">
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

                    <button
                      type="button"
                      onClick={() => handleCloseComposer(true)}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700 transition-colors cursor-pointer"
                    >
                      Save Draft
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5 sm:gap-2">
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
                      title="Attach files (up to 15 MB total)"
                      className={`p-1.5 rounded-lg transition-colors cursor-pointer flex items-center gap-1 ${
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

                    {/* Signature Picker */}
                    <div className="relative" ref={signatureMenuRef}>
                      <button
                        type="button"
                        onClick={() => setShowSignatureMenu((prev) => !prev)}
                        className={`px-2 py-1.5 rounded-lg transition-colors cursor-pointer inline-flex items-center gap-1.5 text-xs font-medium ${
                          activeSignatureId
                            ? 'text-[#0b57d0] bg-blue-50 hover:bg-blue-100 border border-blue-200/80'
                            : 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'
                        }`}
                        title="Choose or manage email signature"
                      >
                        <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.9}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L6.832 19.82a4.5 4.5 0 01-1.897 1.13l-2.685.8.8-2.685a4.5 4.5 0 011.13-1.897L16.863 4.487zm0 0L19.5 7.125" />
                        </svg>
                        <span className="hidden md:inline max-w-[120px] truncate">
                          {activeSignatureId
                            ? signatures.find((s) => s.id === activeSignatureId)?.name || 'Signature'
                            : 'Signature'}
                        </span>
                      </button>

                      {showSignatureMenu && (
                        <div className="absolute bottom-10 right-0 w-56 bg-white rounded-xl shadow-elevated border border-slate-200 py-1.5 z-50 text-xs animate-scale-in">
                          <button
                            type="button"
                            onClick={() => applySignature(null)}
                            className="w-full px-3.5 py-2 text-left text-slate-700 hover:bg-slate-50 flex items-center justify-between cursor-pointer"
                          >
                            <span>No signature</span>
                            {!activeSignatureId && (
                              <span className="w-2 h-2 rounded-full bg-[#0b57d0]" />
                            )}
                          </button>

                          {signatures.map((sig) => (
                            <div
                              key={sig.id}
                              className="flex items-center justify-between hover:bg-slate-50 pr-2"
                            >
                              <button
                                type="button"
                                onClick={() => applySignature(sig.id)}
                                className="flex-1 px-3.5 py-2 text-left text-slate-700 flex items-center gap-2 truncate cursor-pointer"
                              >
                                {activeSignatureId === sig.id && (
                                  <span className="w-2 h-2 rounded-full bg-[#0b57d0] shrink-0" />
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
                              >
                                Edit
                              </button>
                            </div>
                          ))}

                          <div className="my-1 border-t border-slate-100" />
                          <button
                            type="button"
                            onClick={() => openSignatureManager()}
                            className="w-full px-3.5 py-2 text-left text-[#0b57d0] hover:bg-blue-50/60 font-semibold cursor-pointer"
                          >
                            Manage signatures
                          </button>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowTestModal(true)}
                      className="hidden sm:inline-block px-2.5 py-1 rounded-md text-xs text-slate-600 hover:text-slate-900 hover:bg-slate-100 font-medium cursor-pointer"
                    >
                      Send Test
                    </button>

                    <button
                      type="button"
                      onClick={async () => {
                        if (!window.confirm('Discard this draft?')) return;
                        await saveChainRef.current;
                        if (draftIdRef.current !== null) {
                          try {
                            await deleteMailMergeDraft(draftIdRef.current);
                            queryClient.invalidateQueries({
                              queryKey: ['mail-merge-drafts'],
                            });
                          } catch {
                            // ignore
                          }
                        }
                        latestDraftPayloadRef.current = null;
                        prepareFreshDraftSession();
                        setIsComposeOpen(false);
                        showToastMessage('Draft discarded', 'info', 3000);
                      }}
                      className="p-1.5 text-slate-500 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                      title="Discard draft"
                      aria-label="Discard draft"
                    >
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={1.85}
                          d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                        />
                      </svg>
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </>
      )}

      {/* Schedule Send Modal */}
      {showScheduleModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center z-50 p-2 sm:p-3.5">
          <div className="bg-white rounded-2xl shadow-elevated max-w-sm w-full max-h-[92dvh] flex flex-col overflow-hidden border border-slate-200 animate-scale-in">
            <div className="bg-slate-900 text-white px-5 py-3 flex items-center justify-between shrink-0">
              <h3 className="text-sm font-semibold">Schedule send</h3>
              <button
                type="button"
                onClick={() => setShowScheduleModal(false)}
                className="text-slate-300 hover:text-white p-1 rounded-md hover:bg-white/10 cursor-pointer"
                aria-label="Close"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Quick options
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
                    d.setHours(9, 0, 0, 0);
                    setScheduleDateTime(
                      new Date(d.getTime() - d.getTimezoneOffset() * 60000)
                        .toISOString()
                        .slice(0, 16),
                    );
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
                    setScheduleDateTime(
                      new Date(d.getTime() - d.getTimezoneOffset() * 60000)
                        .toISOString()
                        .slice(0, 16),
                    );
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
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0b57d0]"
                />
              </div>
            </div>

            <div className="px-5 py-3 bg-slate-50/80 border-t border-slate-100 flex justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowScheduleModal(false)}
                className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-200/60 rounded-lg cursor-pointer"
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
      )}

      {/* Manage Signatures Modal */}
      {showSignatureModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center z-50 p-2 sm:p-3.5">
          <div className="bg-white rounded-2xl shadow-elevated max-w-lg w-full max-h-[92dvh] flex flex-col overflow-hidden border border-slate-200 animate-scale-in">
            <div className="bg-slate-900 text-white px-5 py-3 flex items-center justify-between shrink-0">
              <h3 className="text-sm font-semibold">
                {editingSigId ? 'Edit Signature' : 'Create Signature'}
              </h3>
              <button
                type="button"
                onClick={() => setShowSignatureModal(false)}
                className="text-slate-300 hover:text-white p-1 rounded-md hover:bg-white/10 cursor-pointer"
                aria-label="Close"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Signature Name
                </label>
                <input
                  type="text"
                  value={sigNameInput}
                  onChange={(e) => setSigNameInput(e.target.value)}
                  placeholder="e.g. E-Cell Official Signature"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0b57d0]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Signature Content (supports text, links &amp; images)
                </label>
                <SignatureEditor value={sigContentInput} onChange={setSigContentInput} />
              </div>
            </div>

            <div className="px-5 py-3 bg-slate-50/80 border-t border-slate-100 flex items-center justify-between shrink-0">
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
                  className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-200/60 rounded-lg cursor-pointer"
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
      )}

      {/* Test Email Modal */}
      {showTestModal && (
        <div className="fixed inset-0 bg-slate-900/45 backdrop-blur-xs flex items-center justify-center z-50 p-2 sm:p-3.5">
          <div className="bg-white rounded-2xl shadow-elevated max-w-md w-full max-h-[92dvh] flex flex-col overflow-hidden border border-slate-200 animate-scale-in">
            <div className="bg-slate-900 text-white px-5 py-3 flex items-center justify-between shrink-0">
              <h3 className="text-sm font-semibold">Send Test Email</h3>
              <button
                type="button"
                onClick={() => setShowTestModal(false)}
                className="text-slate-300 hover:text-white p-1 rounded-md hover:bg-white/10 cursor-pointer"
                aria-label="Close"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700">Send test to</label>
                <input
                  type="email"
                  value={testEmailAddress}
                  onChange={(e) => setTestEmailAddress(e.target.value)}
                  placeholder="your-email@example.com"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-[#0b57d0]"
                />
                <p className="text-[11px] text-slate-500">
                  Renders and sends a personalized preview using the first recipient row.
                </p>
              </div>
            </div>
            <div className="px-5 py-3 bg-slate-50/80 border-t border-slate-100 flex justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowTestModal(false)}
                className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-200/60 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSending}
                onClick={handleSendTest}
                className="px-4 py-1.5 text-xs font-semibold text-white bg-[#0b57d0] hover:bg-[#0842a0] rounded-full shadow-xs cursor-pointer"
              >
                {isSending ? 'Sending...' : 'Send Test Now'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-5 left-4 right-4 sm:right-auto sm:max-w-md z-50 px-4 py-3 rounded-xl shadow-elevated text-xs flex items-center justify-between gap-3 animate-fade-in border ${
            toast.type === 'error'
              ? 'bg-rose-950 text-rose-50 border-rose-800'
              : 'bg-slate-900 text-white border-slate-700'
          }`}
        >
          <span className="leading-snug">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-white p-0.5 rounded cursor-pointer shrink-0"
            aria-label="Dismiss notification"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}
