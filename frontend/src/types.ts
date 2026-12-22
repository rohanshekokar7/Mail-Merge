export type Stage =
  | 'new'
  | 'contacted'
  | 'opened'
  | 'replied'
  | 'interested'
  | 'registered'
  | 'lost';

export const STAGES: Stage[] = [
  'new',
  'contacted',
  'opened',
  'replied',
  'interested',
  'registered',
  'lost',
];

export type RecipientStage = 'pending' | 'sent' | 'opened' | 'replied';

export const RECIPIENT_STAGES: RecipientStage[] = [
  'pending',
  'sent',
  'opened',
  'replied',
];

export interface Contact {
  id: number;
  email: string;
  name: string | null;
  stage: Stage;
  source: string | null;
  custom_fields: Record<string, unknown> | null;
  registered_at: string | null;
  unsubscribed: boolean;
  created_at: string;
  updated_at?: string | null;
}

export type TemplateFormat = 'html' | 'plaintext';

export interface Template {
  id: number;
  name: string;
  file_path: string;
  subject_template: string;
  body?: string | null;
  format: TemplateFormat;
  category?: string;
  follow_ups?: MailMergeFollowUpStep[];
  created_at?: string;
}

export interface CampaignStep {
  id?: number;
  order: number;
  template_id: number;
  day_offset: number;
}

export type CampaignStatus = 'draft' | 'active' | 'paused' | 'archived';

export interface CampaignSummary {
  enrolled?: number;
  recipients?: number;
  total_sends?: number;
  sent?: number;
  pending?: number;
  failed?: number;
  skipped?: number;
  opens?: number;
  clicks?: number;
  replies?: number;
  bounces?: number;
  open_rate?: number;
  click_rate?: number;
  reply_rate?: number;
  registered_rate?: number;
  next_send_at?: string | null;
}

export interface Campaign {
  id: number;
  name: string;
  status: CampaignStatus;
  thread_emails?: boolean;
  sheet_url?: string | null;
  sheet_sync_enabled?: boolean;
  sheet_last_synced_at?: string | null;
  sheet_sync_error?: string | null;
  created_at?: string;
  summary?: CampaignSummary;
}

export interface CampaignDetail extends Campaign {
  steps: CampaignStep[];
}

export interface CampaignStepStats {
  order: number;
  sent: number;
  opens: number;
  clicks: number;
  replies: number;
  open_rate: number;
  click_rate: number;
  reply_rate: number;
}

export interface CampaignStats {
  sent: number;
  total_sends?: number;
  recipients: number;
  opens: number;
  unique_opens: number;
  clicks: number;
  unique_clicks: number;
  replies: number;
  unique_replies: number;
  enrolled: number;
  registered: number;
  unsubscribed: number;
  rates: {
    open: number;
    click: number;
    reply: number;
    registered: number;
    unsubscribed: number;
  };
  by_step: CampaignStepStats[];
}

export interface DashboardStats {
  stage_counts: Record<Stage, number>;
  sends_today: number;
  opens_7d: number;
  clicks_7d: number;
  replies_7d: number;
  upcoming_queue_count: number;
}

export interface AnalyticsFilterParams {
  days?: number;
  date_from?: string;
  date_to?: string;
  campaign_id?: number | '';
  user_id?: number | '';
  status?: CampaignStatus | '';
  stage?: Stage | '';
  delivery_status?: 'pending' | 'sent' | 'failed' | 'skipped' | '';
  source?: string;
  search?: string;
}

export interface AnalyticsMemberBreakdown {
  user_id: number;
  name: string;
  email: string;
  role: string;
  campaigns: number;
  enrolled: number;
  sent: number;
  pending: number;
  failed: number;
  opens: number;
  clicks: number;
  replies: number;
  open_rate: number;
  click_rate: number;
  reply_rate: number;
}

export interface AnalyticsDailyPoint {
  date: string;
  sent: number;
  opened: number;
  clicked: number;
  replied: number;
  failed: number;
}

export interface AnalyticsCampaignBreakdown {
  id: number;
  name: string;
  status: string;
  created_at: string;
  owner_name: string;
  owner_email?: string | null;
  enrolled: number;
  sent: number;
  pending: number;
  failed: number;
  opens: number;
  clicks: number;
  replies: number;
  open_rate: number;
  click_rate: number;
  reply_rate: number;
}

export interface AnalyticsActivityItem {
  id: number;
  type: EventType;
  created_at: string;
  contact_id: number;
  contact_email: string;
  contact_name: string | null;
  campaign_id: number | null;
  campaign_name: string | null;
  snippet?: string | null;
}

export interface AnalyticsResponse {
  kpis: {
    total_campaigns: number;
    total_contacts: number;
    total_sends: number;
    sent_count: number;
    pending_count: number;
    failed_count: number;
    skipped_count: number;
    sends_today: number;
    unique_opens: number;
    total_opens: number;
    unique_clicks: number;
    total_clicks: number;
    unique_replies: number;
    total_replies: number;
    bounced_count: number;
    unsubscribed_count: number;
    open_rate: number;
    click_rate: number;
    reply_rate: number;
    bounce_rate: number;
    delivery_rate: number;
  };
  stage_counts: Record<string, number>;
  recipient_stage_counts: Record<string, number>;
  daily_series: AnalyticsDailyPoint[];
  campaigns_breakdown: AnalyticsCampaignBreakdown[];
  members_breakdown?: AnalyticsMemberBreakdown[];
  recent_activity: AnalyticsActivityItem[];
  filter_options: {
    campaigns: Array<{ id: number; name: string; status: string; user_id?: number | null }>;
    users?: Array<{ id: number; name: string; email: string; role: string }>;
    sources: string[];
  };
}

export type EventType =
  | 'sent'
  | 'opened'
  | 'clicked'
  | 'replied'
  | 'bounced'
  | 'unsubscribed'
  | 'stage_change';

export interface TimelineEvent {
  id: number;
  contact_id: number;
  campaign_id?: number | null;
  step_order?: number | null;
  type: EventType;
  meta?: Record<string, unknown> | null;
  created_at: string;
}

export interface Enrollment {
  id: number;
  campaign_id: number;
  campaign_name?: string;
  contact_id: number;
  status: string;
  current_step?: number;
  enrolled_at: string;
}

export interface ContactTimeline {
  events: TimelineEvent[];
  enrollments: Enrollment[];
}

export interface PaginatedContacts {
  items: Contact[];
  total: number;
}

export interface TemplatePreview {
  subject: string;
  html: string;
  format: TemplateFormat;
}

export type EmailStatus = {
  smtp_ok: boolean;
  imap_ok: boolean;
  error: string | null;
  sender_email: string;
  sender_name?: string;
  smtp_password_set?: boolean;
  google_connected?: boolean;
  google_oauth_configured?: boolean;
};

export interface Settings {
  // Credentials
  smtp_host?: string;
  smtp_port?: number | string;
  smtp_username?: string;
  smtp_password?: string;
  smtp_use_tls?: boolean;
  imap_host?: string;
  imap_port?: number | string;
  imap_username?: string;
  imap_password?: string;
  sender_email?: string;
  sender_name?: string;
  smtp_password_set?: boolean;
  imap_password_set?: boolean;
  // App settings
  base_url?: string;
  effective_base_url?: string;
  dkim_selector?: string;
  effective_dkim_selector?: string;
  daily_send_cap?: number | string;
  unsubscribe_keyword?: string;
  [key: string]: unknown;
}

export interface DomainDeliverabilityHealth {
  domain: string;
  overall_status: 'pass' | 'warn' | 'fail';
  spf: {
    status: 'pass' | 'warn' | 'fail';
    record: string | null;
    detail: string;
    recommended?: string | null;
  };
  dkim: {
    status: 'pass' | 'warn' | 'fail';
    selector: string | null;
    key_bits: number | null;
    record: string | null;
    detail: string;
    recommended_host?: string | null;
  };
  dmarc: {
    status: 'pass' | 'warn' | 'fail';
    policy: string | null;
    record: string | null;
    detail: string;
    recommended_host?: string | null;
    recommended?: string | null;
  };
  tracking_alignment: {
    status: 'pass' | 'warn' | 'fail';
    base_url: string;
    base_host: string;
    sender_domain: string;
    is_custom_domain: boolean;
    is_https: boolean;
    is_localhost: boolean;
    domain_aligned: boolean;
    recommended_base_url: string;
    detail: string;
  };
}

export interface MailMergeRecipient {
  email: string;
  name?: string;
  custom_fields?: Record<string, unknown>;
}

export interface GoogleSheetImportResponse {
  ok: boolean;
  sheet_title: string;
  spreadsheet_id?: string;
  gid?: string | null;
  headers: string[];
  raw_rows?: string[][];
  email_column: string;
  email_columns?: string[];
  name_column?: string | null;
  available_tags: string[];
  recipients: Array<{
    email: string;
    name: string;
    custom_fields: Record<string, string>;
  }>;
  total_rows: number;
  rows_with_email?: number;
  valid_recipients: number;
  expanded_extra_emails?: number;
  skipped_rows: number;
}

export interface MailMergePreviewRequest {
  subject_template: string;
  body_template: string;
  format?: 'html' | 'plaintext';
  recipient?: Record<string, unknown>;
}

export interface MailMergePreviewResponse {
  subject: string;
  body: string;
  format: 'html' | 'plaintext';
  detected_variables: string[];
  missing_variables: string[];
  spintax_variations?: number;
  error?: string | null;
}

export interface MailMergeAttachment {
  filename: string;
  content_type: string;
  content_b64: string;
}

export interface MailMergeTestRequest {
  test_email: string;
  subject_template: string;
  body_template: string;
  format?: 'html' | 'plaintext';
  recipient_data?: Record<string, unknown>;
  attachments?: MailMergeAttachment[];
}

export interface MailMergeFollowUpStep {
  delay_days: number;
  body_template: string;
  subject_template?: string | null;
  condition?: 'no_reply' | 'not_opened';
}

export interface MailMergeExecuteRequest {
  campaign_name?: string;
  subject_template: string;
  body_template: string;
  format?: 'html' | 'plaintext';
  recipients: MailMergeRecipient[];
  save_contacts?: boolean;
  send_mode?: 'immediate' | 'queue';
  scheduled_at?: string;
  filter_invalid?: boolean;
  cc?: string;
  bcc?: string;
  attachments?: MailMergeAttachment[];
  draft_id?: number | null;
  sheet_url?: string | null;
  sheet_sync_enabled?: boolean;
  source_name?: string | null;
  source_headers?: string[];
  source_rows?: string[][];
  follow_ups?: MailMergeFollowUpStep[];
}

export interface MailMergeDraftPayload {
  subject: string;
  body: string;
  cc?: string | null;
  bcc?: string | null;
  source_name?: string | null;
  sheet_url?: string | null;
  sheet_sync_enabled?: boolean;
  headers?: string[];
  recipients?: Array<{
    email: string;
    name: string;
    custom_fields: Record<string, string>;
  }>;
  available_tags?: string[];
  attachments?: Array<{
    filename: string;
    content_type: string;
    content_b64: string;
    size?: number;
  }> | null;
  follow_ups?: MailMergeFollowUpStep[];
}

export interface MailMergeDraftItem {
  id: number;
  user_id?: number | null;
  subject: string;
  snippet: string;
  body: string;
  cc?: string | null;
  bcc?: string | null;
  source_name?: string | null;
  sheet_url?: string | null;
  sheet_sync_enabled?: boolean;
  headers: string[];
  available_tags: string[];
  recipients_count: number;
  attachments_count: number;
  follow_ups_count?: number;
  recipients: Array<{
    email: string;
    name: string;
    custom_fields: Record<string, string>;
  }>;
  attachments: Array<{
    filename: string;
    content_type: string;
    content_b64: string;
    size?: number;
  }>;
  follow_ups?: MailMergeFollowUpStep[];
  created_at: string;
  updated_at: string;
}

export interface InboxReplyItem {
  event_id: number;
  contact_id: number;
  contact_email: string;
  contact_name?: string | null;
  contact_stage?: Stage;
  campaign_id?: number | null;
  campaign_name?: string | null;
  enrollment_id?: number | null;
  send_id?: number | null;
  subject: string;
  snippet: string;
  body_text?: string;
  full_text?: string;
  created_at: string;
}

export interface InboxThreadMessage {
  id: string;
  event_id?: number;
  direction: 'inbound' | 'outbound';
  kind: 'campaign_step' | 'recipient_reply' | 'quick_reply';
  step_order?: number;
  sender: string;
  subject: string;
  body_text: string;
  body_html?: string;
  full_raw_text?: string;
  timestamp: string;
}

export interface InboxThreadResponse {
  event_id: number;
  reply_subject: string;
  contact: {
    id: number;
    email: string;
    name?: string | null;
    stage: Stage;
    unsubscribed: boolean;
    custom_fields: Record<string, unknown>;
  };
  campaign?: {
    id: number;
    name: string;
  } | null;
  messages: InboxThreadMessage[];
}

export interface MailMergeExecuteResponse {
  ok: boolean;
  campaign_id: number;
  campaign_name: string;
  total_recipients: number;
  scheduled_sends: number;
  immediate_count?: number;
  queued_count?: number;
  daily_cap?: number;
  in_office_hours_now?: boolean;
  office_hours_label?: string;
  first_send_label?: string | null;
  estimated_days?: number;
  estimated_completion_label?: string | null;
  estimated_duration_label?: string;
  skipped: number;
  send_mode: 'immediate' | 'queue';
  follow_up_steps?: number;
}

export interface MailMergeScheduleEstimate {
  total_recipients: number;
  immediate_count: number;
  queued_count: number;
  daily_cap: number;
  max_daily_cap?: number;
  hourly_cap?: number;
  sent_today?: number;
  sent_last_hour?: number;
  remaining_today?: number;
  remaining_this_hour?: number;
  safe_batch_size: number;
  in_office_hours_now: boolean;
  office_hours_label: string;
  estimated_days: number;
  estimated_completion_at: string | null;
  estimated_completion_label: string | null;
  estimated_duration_label: string;
}

export interface AccountMaturityStatus {
  daily_limit: number;
  normal_daily_limit?: number;
  custom_daily_limit?: number | null;
  is_custom_limit?: boolean;
  initial_limit: number;
  max_daily_limit: number;
  passive_daily_increment: number;
  active_daily_increment: number;
  sent_today: number;
  remaining_today: number;
  hourly_limit: number;
  sent_last_hour: number;
  remaining_this_hour: number;
  hit_daily_limit_today: boolean;
  next_increment: number;
  projected_tomorrow_limit: number;
  tomorrow_if_passive: number;
  tomorrow_if_active: number;
  maturity_pct: number;
  is_fully_matured: boolean;
  account_age_days: number;
  timezone: string;
}

export interface RecipientVerificationItem {
  email: string;
  normalized_email: string;
  name?: string | null;
  custom_fields?: Record<string, unknown>;
  status: 'deliverable' | 'typo_detected' | 'undeliverable';
  reason: string;
  suggestion?: string | null;
}

export interface VerifyRecipientsResponse {
  total_processed: number;
  deliverable_count: number;
  typo_count: number;
  undeliverable_count: number;
  duplicate_count: number;
  bounce_risk_pct: number;
  deliverable: RecipientVerificationItem[];
  typos: RecipientVerificationItem[];
  undeliverable: RecipientVerificationItem[];
  duplicates: { email: string; name?: string | null; reason: string }[];
}

export interface SpamAnalysisResponse {
  spam_score: number;
  risk_level: 'low' | 'medium' | 'high';
  warnings: string[];
  has_unsubscribe: boolean;
  spintax_variations?: number;
}

export interface MailMergeStatusItem {
  send_id: number;
  contact_id: number;
  email: string;
  name: string | null;
  status: 'pending' | 'sent' | 'failed' | 'skipped';
  sent_at: string | null;
  error: string | null;
  recipient_stage?: string | null;
}

export interface MailMergeStatusResponse {
  campaign_id: number;
  campaign_name: string;
  total: number;
  counts: {
    pending: number;
    sent: number;
    failed: number;
    skipped: number;
  };
  is_complete: boolean;
  items: MailMergeStatusItem[];
}

export type UserDesignation =
  | 'student_advisor'
  | 'student_coordinator'
  | 'senior_manager'
  | 'associate_manager';

export interface User {
  id: number;
  email: string;
  name: string;
  role: 'admin' | 'user';
  designation?: UserDesignation | string;
  portfolio?: string | null;
  is_active: boolean;
  sender_name?: string | null;
  smtp_host?: string | null;
  smtp_port?: number | null;
  smtp_username?: string | null;
  smtp_password_set: boolean;
  google_connected?: boolean;
  daily_limit?: number;
  normal_daily_limit?: number;
  custom_daily_limit?: number | null;
  is_custom_limit?: boolean;
  created_at: string;
  last_login_at?: string | null;
}

export interface LoginResponse {
  token: string;
  user: User;
}

export interface AdminStats {
  users: {
    total: number;
    active: number;
    oauth_connected?: number;
  };
  merges: {
    total_campaigns: number;
    active_campaigns?: number;
    total_contacts: number;
    total_drafts?: number;
  };
  deliveries: {
    total: number;
    sent: number;
    sent_today?: number;
    pending: number;
    failed: number;
    opened?: number;
    clicked?: number;
    replied?: number;
    total_events?: number;
    delivery_rate: number;
    open_rate?: number;
    click_rate?: number;
    reply_rate?: number;
  };
}

export interface AdminUserItem extends User {
  is_protected_admin?: boolean;
  campaigns_count: number;
  drafts_count?: number;
  sent_today?: number;
  remaining_today?: number;
  mails_sent?: number;
  mails_pending?: number;
  mails_failed?: number;
  mails_opened?: number;
  mails_clicked?: number;
  mails_replied?: number;
  open_rate?: number;
  reply_rate?: number;
}

export interface PortfolioMailStats {
  portfolio: string;
  users_count: number;
  mails_sent: number;
  sent_today: number;
  mails_opened: number;
  mails_replied: number;
  mails_failed: number;
  mails_pending: number;
  open_rate: number;
  reply_rate: number;
  members: AdminUserItem[];
}

export interface AdminMailMergeAuditItem {
  campaign_id: number;
  campaign_name: string;
  subject_preview?: string;
  steps_count?: number;
  thread_emails?: boolean;
  sheet_url?: string | null;
  sheet_sync_enabled?: boolean;
  source_type?: string | null;
  source_name?: string | null;
  status: string;
  created_at: string;
  next_send_at?: string | null;
  user_id: number | null;
  user_email: string | null;
  user_name: string | null;
  total_recipients: number;
  sent_count: number;
  pending_count: number;
  failed_count: number;
  skipped_count?: number;
  opened_count?: number;
  clicked_count?: number;
  replied_count?: number;
  open_rate?: number;
  reply_rate?: number;
}

export interface PortfolioMailStats {
  portfolio: string;
  users_count: number;
  mails_sent: number;
  sent_today: number;
  mails_opened: number;
  mails_replied: number;
  mails_failed: number;
  mails_pending: number;
  open_rate: number;
  reply_rate: number;
  members: AdminUserItem[];
}

export interface AdminCampaignDetailResponse {
  campaign: {
    id: number;
    name: string;
    status: string;
    thread_emails: boolean;
    created_at: string;
    sheet_url?: string | null;
    sheet_sync_enabled: boolean;
    sheet_last_synced_at?: string | null;
    sheet_sync_error?: string | null;
    source_type?: string | null;
    source_name?: string | null;
    attachments: Array<{ filename: string; content_type: string; size?: number }>;
  };
  source_dataset?: {
    source_type: string;
    source_name: string;
    sheet_url?: string | null;
    headers: string[];
    rows: string[][];
    total_rows: number;
    is_reconstructed?: boolean;
  };
  owner?: {
    id: number;
    name: string;
    email: string;
    sender_name: string;
    daily_limit: number;
    google_connected: boolean;
  } | null;
  kpis: {
    total_recipients: number;
    sent: number;
    pending: number;
    failed: number;
    skipped: number;
    unique_opens: number;
    unique_clicks: number;
    unique_replies: number;
    open_rate: number;
    click_rate: number;
    reply_rate: number;
  };
  steps: Array<{
    step_id: number;
    order: number;
    day_offset: number;
    condition: string;
    template_id: number;
    subject_template: string;
    body_html: string;
    format: string;
    sent_count: number;
    pending_count: number;
    failed_count: number;
    opens_count: number;
    clicks_count: number;
    replies_count: number;
  }>;
  recipients: Array<{
    enrollment_id: number;
    contact_id: number;
    email: string;
    name?: string | null;
    contact_stage: string;
    recipient_stage: string;
    enrollment_status: string;
    current_step: number;
    opens_total: number;
    clicks_total: number;
    replies_total: number;
    last_reply_snippet?: string | null;
    sends: Array<{
      send_id: number;
      step_order: number;
      status: string;
      subject: string;
      send_at?: string | null;
      sent_at?: string | null;
      error?: string | null;
      opens: number;
      clicks: number;
      replies: number;
    }>;
  }>;
}

export interface AdminSendItem {
  send_id: number;
  status: 'sent' | 'pending' | 'failed' | 'skipped';
  step_order: number;
  day_offset: number;
  subject: string;
  send_at?: string | null;
  sent_at?: string | null;
  error?: string | null;
  gmail_message_id?: string | null;
  gmail_thread_id?: string | null;
  campaign_id: number;
  campaign_name: string;
  sender_id?: number | null;
  sender_name: string;
  sender_email: string;
  contact_id: number;
  recipient_email: string;
  recipient_name?: string | null;
  recipient_stage: string;
  opens_count: number;
  clicks_count: number;
  replies_count: number;
  first_opened_at?: string | null;
  replied_at?: string | null;
  reply_snippet?: string | null;
}

export interface AdminSendsResponse {
  total: number;
  page: number;
  limit: number;
  summary_counts: {
    sent: number;
    pending: number;
    failed: number;
    skipped: number;
  };
  items: AdminSendItem[];
}

export interface AdminSendDetailResponse {
  send_id: number;
  status: string;
  step_order: number;
  day_offset: number;
  condition: string;
  subject: string;
  body_html: string;
  format: string;
  send_at?: string | null;
  sent_at?: string | null;
  error?: string | null;
  gmail_message_id?: string | null;
  gmail_thread_id?: string | null;
  sender?: {
    id: number;
    name: string;
    email: string;
    sender_name: string;
  } | null;
  recipient?: {
    id: number;
    email: string;
    name?: string | null;
    stage: string;
    unsubscribed: boolean;
    source?: string | null;
    custom_fields: Record<string, unknown>;
  } | null;
  campaign?: {
    id: number;
    name: string;
    status: string;
    attachments: Array<{ filename: string; content_type: string; size?: number }>;
  } | null;
  events: Array<{
    id: number;
    type: string;
    created_at: string;
    url?: string | null;
    snippet?: string | null;
    body_text?: string | null;
    subject?: string | null;
    data?: Record<string, unknown>;
  }>;
}

export interface AdminActivityItem {
  event_id: number;
  event_type: string;
  created_at: string;
  user_id?: number | null;
  user_name: string;
  user_email?: string | null;
  campaign_id?: number | null;
  campaign_name?: string | null;
  send_id?: number | null;
  step_order: number;
  subject: string;
  contact_id: number;
  contact_email: string;
  contact_name?: string | null;
  contact_stage: string;
  detail: string;
}

export interface AdminActivityResponse {
  total: number;
  page: number;
  limit: number;
  counts_by_type: Record<string, number>;
  items: AdminActivityItem[];
}

export type SemanticEntityType =
  | 'template'
  | 'campaign'
  | 'contact'
  | 'reply'
  | 'draft'
  | 'sent_mail';

export interface SemanticSearchResultItem {
  id: string;
  entity_type: SemanticEntityType;
  entity_id: number;
  title: string;
  subtitle: string;
  snippet: string;
  badge: string;
  score: number;
  match_pct: number;
  matched_concepts: string[];
  route: string;
  metadata: Record<string, unknown>;
}

export interface SemanticSearchResponse {
  query: string;
  rag_summary: string;
  expanded_concepts: string[];
  total_matches: number;
  counts_by_type: Partial<Record<SemanticEntityType, number>>;
  results: SemanticSearchResultItem[];
}

