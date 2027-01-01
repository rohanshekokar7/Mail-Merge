import axios from 'axios';
import type {
  Campaign,
  CampaignDetail,
  CampaignStats,
  CampaignStep,
  Contact,
  ContactTimeline,
  DashboardStats,
  AnalyticsFilterParams,
  AnalyticsResponse,
  EmailStatus,
  PaginatedContacts,
  RecipientStage,
  Stage,
  Template,
  TemplatePreview,
  MailMergePreviewRequest,
  MailMergePreviewResponse,
  MailMergeTestRequest,
  MailMergeFollowUpStep,
  MailMergeExecuteRequest,
  MailMergeExecuteResponse,
  MailMergeStatusResponse,
  User,
  LoginResponse,
  AdminStats,
  AdminUserItem,
  PortfolioMailStats,
  AdminMailMergeAuditItem,
  AdminCampaignDetailResponse,
  AdminSendsResponse,
  AdminSendDetailResponse,
  AdminActivityResponse,
  VerifyRecipientsResponse,
  SpamAnalysisResponse,
  GoogleSheetImportResponse,
  MailMergeDraftItem,
  MailMergeDraftPayload,
  InboxReplyItem,
  InboxThreadResponse,
  AccountMaturityStatus,
  DomainDeliverabilityHealth,
  SemanticSearchResponse,
} from './types';

// Empty baseURL = same-origin relative paths. In dev, Vite's /api + /t
// proxy forwards to localhost:8000. In prod, the SPA and API are served
// from the same host so relative paths just work.
const baseURL = import.meta.env.VITE_API_BASE || '';

export const http = axios.create({
  baseURL,
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
});

// Handle expired/revoked sessions cleanly across the app
http.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const reqUrl: string = error?.config?.url || '';
    const isAuthAttempt = reqUrl.includes('/api/auth/login') || reqUrl.includes('/api/auth/register');
    if (status === 401 && !isAuthAttempt) {
      localStorage.removeItem('auth_token');
      localStorage.removeItem('auth_user');
      if (window.location.pathname !== '/login') {
        window.location.assign('/login');
      }
    }
    return Promise.reject(error);
  },
);

export const startGoogleLink = (frontendOrigin: string, returnPath = '/settings') =>
  http
    .post<{ auth_url: string }>('/api/auth/google/link-start', {
      frontend_origin: frontendOrigin,
      return_path: returnPath,
    })
    .then((r) => r.data);

export const logoutApi = () => http.post<{ ok: boolean }>('/api/auth/logout').then((r) => r.data);

// Health
export const getHealth = () => http.get('/api/health').then((r) => r.data);

// Dashboard & Filtered Analytics
export const getDashboard = () =>
  http.get<DashboardStats>('/api/stats/dashboard').then((r) => r.data);

export const getAnalytics = (params: AnalyticsFilterParams = {}) =>
  http
    .get<AnalyticsResponse>('/api/stats/analytics', {
      params: {
        days: params.days !== undefined ? params.days : undefined,
        date_from: params.date_from || undefined,
        date_to: params.date_to || undefined,
        campaign_id: params.campaign_id || undefined,
        user_id: params.user_id || undefined,
        status: params.status || undefined,
        stage: params.stage || undefined,
        delivery_status: params.delivery_status || undefined,
        source: params.source || undefined,
        search: params.search || undefined,
      },
    })
    .then((r) => r.data);

// Contacts
export interface ContactListParams {
  stage?: Stage | '';
  search?: string;
  source?: string | '';
  page?: number;
  limit?: number;
  not_enrolled_in?: number;
}

export const listContacts = (params: ContactListParams) =>
  http
    .get<PaginatedContacts>('/api/contacts', {
      params: {
        stage: params.stage || undefined,
        search: params.search || undefined,
        source: params.source || undefined,
        not_enrolled_in: params.not_enrolled_in || undefined,
        page: params.page || 1,
        limit: params.limit || undefined,
      },
    })
    .then((r) => r.data);

export const listSources = () =>
  http.get<string[]>('/api/contacts/sources').then((r) => r.data);

export const createContact = (body: {
  email: string;
  name?: string;
  custom_fields?: Record<string, unknown>;
}) => http.post<Contact>('/api/contacts', body).then((r) => r.data);

export const getContact = (id: number) =>
  http.get<Contact>(`/api/contacts/${id}`).then((r) => r.data);

export const patchContact = (
  id: number,
  body: {
    stage?: Stage;
    registered_at?: string | null;
    unsubscribed?: boolean;
    name?: string;
    source?: string;
  },
) => http.patch<Contact>(`/api/contacts/${id}`, body).then((r) => r.data);

export const getContactTimeline = (id: number) =>
  http.get<ContactTimeline>(`/api/contacts/${id}/timeline`).then((r) => r.data);

export const deleteContact = (id: number) =>
  http.delete(`/api/contacts/${id}`).then((r) => r.data);

// Templates
export const listTemplates = () =>
  http.get<Template[]>('/api/templates').then((r) => r.data);

export const createTemplate = (body: {
  name: string;
  subject_template: string;
  body?: string;
  format?: 'html' | 'plaintext';
  category?: string;
  file_path?: string;
  follow_ups?: MailMergeFollowUpStep[];
}) => http.post<Template>('/api/templates', body).then((r) => r.data);

export const updateTemplate = (
  id: number,
  body: {
    name?: string;
    subject_template?: string;
    body?: string;
    format?: 'html' | 'plaintext';
    category?: string;
    follow_ups?: MailMergeFollowUpStep[];
  },
) => http.patch<Template>(`/api/templates/${id}`, body).then((r) => r.data);

export const deleteTemplate = (id: number) =>
  http.delete(`/api/templates/${id}`).then((r) => r.data);

export const duplicateTemplate = (id: number, body: { name?: string }) =>
  http
    .post<Template>(`/api/templates/${id}/duplicate`, body)
    .then((r) => r.data);

export const previewTemplate = (id: number, contact_id?: number, step = 0) =>
  http
    .get<TemplatePreview>(`/api/templates/${id}/preview`, {
      params: { contact_id, step },
    })
    .then((r) => r.data);

// Campaigns
export const listCampaigns = () =>
  http.get<Campaign[]>('/api/campaigns').then((r) => r.data);

export const createCampaign = (body: { name: string; thread_emails?: boolean }) =>
  http.post<Campaign>('/api/campaigns', body).then((r) => r.data);

export const getCampaign = (id: number) =>
  http.get<CampaignDetail>(`/api/campaigns/${id}`).then((r) => r.data);

export const deleteCampaign = (id: number) =>
  http.delete<{ ok: boolean }>(`/api/campaigns/${id}`).then((r) => r.data);

export const patchCampaign = (
  id: number,
  body: {
    status?: string;
    name?: string;
    thread_emails?: boolean;
    sheet_sync_enabled?: boolean;
  },
) => http.patch<Campaign>(`/api/campaigns/${id}`, body).then((r) => r.data);

export const syncCampaignSheetNow = (id: number) =>
  http
    .post<{
      ok: boolean;
      campaign_id: number;
      sheet_title: string;
      updated_rows: number;
      synced_at: string;
    }>(`/api/campaigns/${id}/sync-sheet`)
    .then((r) => r.data);

export const putCampaignSteps = (id: number, steps: CampaignStep[]) =>
  http
    .put<CampaignDetail>(`/api/campaigns/${id}/steps`, { steps })
    .then((r) => r.data);

export const enrollCampaign = (
  id: number,
  body: {
    contact_ids?: number[];
    filter?: { stage?: Stage; source?: string };
  },
) => http.post(`/api/campaigns/${id}/enroll`, body).then((r) => r.data);

export const removeEnrollment = (campaignId: number, enrollmentId: number) =>
  http
    .delete<{ ok: boolean; deleted_sends: number }>(
      `/api/campaigns/${campaignId}/enrollments/${enrollmentId}`,
    )
    .then((r) => r.data);

export const duplicateCampaign = (
  id: number,
  body: { name?: string; copy_recipients?: boolean },
) =>
  http
    .post<CampaignDetail>(`/api/campaigns/${id}/duplicate`, body)
    .then((r) => r.data);

export const pauseCampaign = (id: number) =>
  http.post(`/api/campaigns/${id}/pause`).then((r) => r.data);

export const resumeCampaign = (id: number) =>
  http.post(`/api/campaigns/${id}/resume`).then((r) => r.data);

export const getCampaignStats = (id: number) =>
  http.get<CampaignStats>(`/api/campaigns/${id}/stats`).then((r) => r.data);

export interface UpcomingSend {
  send_id: number;
  send_at: string;
  step_order: number;
  template_name: string;
  contact_id: number;
  contact_email: string;
  contact_name: string | null;
}

export const getCampaignUpcoming = (id: number, limit = 20) =>
  http
    .get<UpcomingSend[]>(`/api/campaigns/${id}/upcoming`, { params: { limit } })
    .then((r) => r.data);

export interface Recipient {
  enrollment_id: number;
  contact_id: number;
  contact_email: string;
  contact_name: string | null;
  stage: RecipientStage;
  status: string;
  enrolled_at: string;
  sent_count: number;
  opens_unique: number;
  replies_unique: number;
  clicks_count: number;
  next_send_at: string | null;
  unsubscribed: boolean;
}

export const listRecipients = (
  campaignId: number,
  params: { stage?: RecipientStage | ''; clicked?: boolean } = {},
) =>
  http
    .get<Recipient[]>(`/api/campaigns/${campaignId}/recipients`, {
      params: {
        stage: params.stage || undefined,
        clicked: params.clicked === undefined ? undefined : params.clicked,
      },
    })
    .then((r) => r.data);

export interface RecipientTimelineEvent {
  id: number;
  type: string;
  created_at: string;
  data: Record<string, unknown>;
}

export interface RecipientSend {
  send_id: number;
  step_order: number | null;
  template_name: string | null;
  status: string;
  send_at: string;
  sent_at: string | null;
  error: string | null;
  events: RecipientTimelineEvent[];
}

export interface RecipientTimeline {
  enrollment: {
    id: number;
    campaign_id: number;
    contact_id: number;
    contact_email: string;
    contact_name: string | null;
    stage: string;
    status: string;
    enrolled_at: string;
    stopped_reason: string | null;
  };
  sends: RecipientSend[];
  stage_events: { id: number; created_at: string; data: Record<string, unknown> }[];
}

export const getRecipientTimeline = (campaignId: number, enrollmentId: number) =>
  http
    .get<RecipientTimeline>(
      `/api/campaigns/${campaignId}/recipients/${enrollmentId}/timeline`,
    )
    .then((r) => r.data);

export const sendNow = (campaignId: number, sendId: number) =>
  http
    .post<{
      send_id: number;
      status: string;
      sent_at: string | null;
      error: string | null;
    }>(`/api/campaigns/${campaignId}/sends/${sendId}/send-now`)
    .then((r) => r.data);

export const sendAll = (campaignId: number) =>
  http
    .post<{ queued: number }>(`/api/campaigns/${campaignId}/sends/send-all`)
    .then((r) => r.data);

export const retryFailedSends = (campaignId: number) =>
  http
    .post<{
      retried: number;
      queued: number;
      immediate_count: number;
      deferred_count: number;
      first_send_label?: string | null;
    }>(`/api/campaigns/${campaignId}/sends/retry-failed`)
    .then((r) => r.data);

// Auth
export const getEmailStatus = () =>
  http.get<EmailStatus>('/api/auth/email/status').then((r) => r.data);

export const testEmailConnection = () =>
  http.post<EmailStatus>('/api/auth/email/test').then((r) => r.data);

export const sendTestEmail = (to: string, signature_html?: string | null) =>
  http
    .post<{ sent: boolean; to: string; message_id: string }>(
      '/api/auth/email/send-test',
      { to, signature_html: signature_html || undefined },
    )
    .then((r) => r.data);

// Settings
export const getSettings = () =>
  http.get<Record<string, unknown>>('/api/settings').then((r) => r.data);

export const putSettings = (body: Record<string, unknown>) =>
  http.put<Record<string, unknown>>('/api/settings', body).then((r) => r.data);

export const getDomainHealth = (params?: {
  domain?: string;
  base_url?: string;
  dkim_selector?: string;
}) =>
  http
    .get<DomainDeliverabilityHealth>('/api/settings/domain-health', { params })
    .then((r) => r.data);

// Mail Merge (Streak-style)
export const listMailMergeDrafts = () =>
  http.get<MailMergeDraftItem[]>('/api/mail-merge/drafts').then((r) => r.data);

export const createMailMergeDraft = (payload: MailMergeDraftPayload) =>
  http.post<MailMergeDraftItem>('/api/mail-merge/drafts', payload).then((r) => r.data);

export const updateMailMergeDraft = (draftId: number, payload: MailMergeDraftPayload) =>
  http.put<MailMergeDraftItem>(`/api/mail-merge/drafts/${draftId}`, payload).then((r) => r.data);

export const deleteMailMergeDraft = (draftId: number) =>
  http
    .delete<{ ok: boolean; deleted_id: number }>(`/api/mail-merge/drafts/${draftId}`)
    .then((r) => r.data);

export const listInboxReplies = () =>
  http.get<InboxReplyItem[]>('/api/mail-merge/inbox').then((r) => r.data);

export const getInboxReplyThread = (eventId: number) =>
  http
    .get<InboxThreadResponse>(`/api/mail-merge/inbox/${eventId}/thread`)
    .then((r) => r.data);

export const sendInboxQuickReply = (
  eventId: number,
  payload: {
    body: string;
    subject?: string;
    format?: 'html' | 'plaintext';
    stage?: Stage;
  },
) =>
  http
    .post<{
      ok: boolean;
      message_id: string;
      thread_id: string;
      sent_to: string;
      subject: string;
      contact_stage: Stage;
    }>(`/api/mail-merge/inbox/${eventId}/reply`, payload)
    .then((r) => r.data);

export const fetchGoogleSheet = (sheet_url: string) =>
  http
    .post<GoogleSheetImportResponse>('/api/mail-merge/fetch-google-sheet', { sheet_url })
    .then((r) => r.data);

export const parseTabularFile = (filename: string, content_b64: string) =>
  http
    .post<GoogleSheetImportResponse>('/api/mail-merge/parse-file', {
      filename,
      content_b64,
    })
    .then((r) => r.data);

export const previewMailMerge = (payload: MailMergePreviewRequest) =>
  http
    .post<MailMergePreviewResponse>('/api/mail-merge/preview', payload)
    .then((r) => r.data);

export const sendTestMailMerge = (payload: MailMergeTestRequest) =>
  http
    .post<{ ok: boolean; message_id: string; sent_to: string }>(
      '/api/mail-merge/send-test',
      payload,
    )
    .then((r) => r.data);

export const executeMailMerge = (payload: MailMergeExecuteRequest) =>
  http
    .post<MailMergeExecuteResponse>('/api/mail-merge/execute', payload)
    .then((r) => r.data);

export const getMailMergeStatus = (campaignId: number) =>
  http
    .get<MailMergeStatusResponse>(`/api/mail-merge/${campaignId}/status`)
    .then((r) => r.data);

export const getMailMergeEstimate = (count: number) =>
  http
    .get<import('./types').MailMergeScheduleEstimate>('/api/mail-merge/estimate', {
      params: { count },
    })
    .then((r) => r.data);

export const sendSafeBatchNow = (campaignId: number, limit = 25) =>
  http
    .post<{ queued: number }>(`/api/campaigns/${campaignId}/sends/send-safe-batch`, null, {
      params: { limit },
    })
    .then((r) => r.data);

// Deliverability & Verification
export const verifyRecipients = (recipients: Array<{ email: string; name?: string | null; custom_fields?: Record<string, unknown> }>) =>
  http
    .post<VerifyRecipientsResponse>('/api/mail-merge/verify-recipients', { recipients })
    .then((r) => r.data);

export const analyzeSpamRisk = (subject: string, body: string) =>
  http
    .post<SpamAnalysisResponse>('/api/mail-merge/analyze-spam', { subject, body })
    .then((r) => r.data);

// Authentication Portal
export const loginUser = (body: { email: string; password: string }) =>
  http.post<LoginResponse>('/api/auth/login', body).then((r) => r.data);

export const registerUser = (body: {
  email: string;
  name: string;
  password: string;
  sender_name?: string;
  smtp_password?: string;
}) => http.post<LoginResponse>('/api/auth/register', body).then((r) => r.data);

export const getMyProfile = () =>
  http.get<User>('/api/auth/me').then((r) => r.data);

export const getMyMaturity = () =>
  http.get<AccountMaturityStatus>('/api/auth/maturity').then((r) => r.data);

export const updateMyProfile = (body: {
  name?: string;
  sender_name?: string;
  smtp_host?: string;
  smtp_port?: number;
  smtp_username?: string;
  smtp_password?: string;
  smtp_use_tls?: boolean;
  new_password?: string;
}) => http.patch<User>('/api/auth/me', body).then((r) => r.data);

// Admin Portal
export const getAdminStats = () =>
  http.get<AdminStats>('/api/admin/stats').then((r) => r.data);

export const listAdminUsers = (params?: {
  role?: string;
  designation?: string;
  portfolio?: string;
  is_active?: boolean;
  auth_mode?: string;
  search?: string;
}) =>
  http
    .get<AdminUserItem[]>('/api/admin/users', { params })
    .then((r) => r.data);

export const getPortfolioStats = () =>
  http.get<PortfolioMailStats[]>('/api/admin/portfolios/stats').then((r) => r.data);

export const importAdminUsersCsv = (formData: FormData) =>
  http
    .post<{
      ok: boolean;
      updated: number;
      created: number;
      skipped: number;
      errors: string[];
    }>('/api/admin/users/import-csv', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    .then((r) => r.data);

export const createAdminUser = (body: {
  email: string;
  name: string;
  password?: string;
  role: 'admin' | 'user';
  designation?: string;
  portfolio?: string | null;
  is_active?: boolean;
  sender_name?: string;
}) => http.post<User>('/api/admin/users', body).then((r) => r.data);

export const updateAdminUser = (
  userId: number,
  body: {
    name?: string;
    role?: 'admin' | 'user';
    designation?: string;
    portfolio?: string | null;
    is_active?: boolean;
    reset_password?: string;
    sender_name?: string;
    custom_daily_limit?: number;
    reset_daily_limit?: boolean;
  },
) =>
  http
    .patch<{
      ok: boolean;
      user_id: number;
      email: string;
      role: string;
      is_active: boolean;
      daily_limit: number;
      normal_daily_limit: number;
      custom_daily_limit: number | null;
      is_custom_limit: boolean;
    }>(`/api/admin/users/${userId}`, body)
    .then((r) => r.data);

export const setAdminUserDailyLimit = (
  userId: number,
  body: { custom_daily_limit?: number | null; reset_to_normal?: boolean },
) =>
  http
    .post<{
      ok: boolean;
      user_id: number;
      daily_limit: number;
      normal_daily_limit: number;
      custom_daily_limit: number | null;
      is_custom_limit: boolean;
    }>(`/api/admin/users/${userId}/daily-limit`, body)
    .then((r) => r.data);

export const deleteAdminUser = (userId: number) =>
  http.delete<{ ok: boolean; deleted_user_id: number }>(`/api/admin/users/${userId}`).then((r) => r.data);

export const listAllMailMerges = (
  params:
    | number
    | {
        user_id?: number | '';
        status?: string;
        engagement?: string;
        date_from?: string;
        date_to?: string;
        search?: string;
        limit?: number;
      } = 200,
) => {
  const q =
    typeof params === 'number'
      ? { limit: params }
      : {
          user_id: params.user_id || undefined,
          status: params.status || undefined,
          engagement: params.engagement || undefined,
          date_from: params.date_from || undefined,
          date_to: params.date_to || undefined,
          search: params.search || undefined,
          limit: params.limit || 200,
        };
  return http
    .get<AdminMailMergeAuditItem[]>('/api/admin/merges', { params: q })
    .then((r) => r.data);
};

export const getAdminCampaignDetail = (campaignId: number) =>
  http
    .get<AdminCampaignDetailResponse>(`/api/admin/campaigns/${campaignId}/detail`)
    .then((r) => r.data);

export const listAdminSends = (params: {
  user_id?: number | '';
  campaign_id?: number | '';
  status?: string;
  engagement?: string;
  step_order?: number | '';
  stage?: string;
  date_from?: string;
  date_to?: string;
  search?: string;
  page?: number;
  limit?: number;
}) =>
  http
    .get<AdminSendsResponse>('/api/admin/sends', {
      params: {
        user_id: params.user_id || undefined,
        campaign_id: params.campaign_id || undefined,
        status: params.status || undefined,
        engagement: params.engagement || undefined,
        step_order: params.step_order !== '' && params.step_order !== undefined ? params.step_order : undefined,
        stage: params.stage || undefined,
        date_from: params.date_from || undefined,
        date_to: params.date_to || undefined,
        search: params.search || undefined,
        page: params.page || 1,
        limit: params.limit || 50,
      },
    })
    .then((r) => r.data);

export const getAdminSendDetail = (sendId: number) =>
  http
    .get<AdminSendDetailResponse>(`/api/admin/sends/${sendId}`)
    .then((r) => r.data);

export const listAdminActivity = (params: {
  user_id?: number | '';
  campaign_id?: number | '';
  event_type?: string;
  stage?: string;
  date_from?: string;
  date_to?: string;
  search?: string;
  page?: number;
  limit?: number;
}) =>
  http
    .get<AdminActivityResponse>('/api/admin/activity', {
      params: {
        user_id: params.user_id || undefined,
        campaign_id: params.campaign_id || undefined,
        event_type: params.event_type || undefined,
        stage: params.stage || undefined,
        date_from: params.date_from || undefined,
        date_to: params.date_to || undefined,
        search: params.search || undefined,
        page: params.page || 1,
        limit: params.limit || 60,
      },
    })
    .then((r) => r.data);

// Semantic RAG Workspace Search
export const semanticWorkspaceSearch = (params: {
  q: string;
  types?: string;
  limit?: number;
}) =>
  http
    .get<SemanticSearchResponse>('/api/search/semantic', {
      params: {
        q: params.q,
        types: params.types || undefined,
        limit: params.limit || 25,
      },
    })
    .then((r) => r.data);


