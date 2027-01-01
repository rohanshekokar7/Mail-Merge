import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createAdminUser,
  deleteAdminUser,
  getAdminCampaignDetail,
  getAdminSendDetail,
  getAdminStats,
  getAnalytics,
  getPortfolioStats,
  importAdminUsersCsv,
  listAdminActivity,
  listAdminSends,
  listAdminUsers,
  listAllMailMerges,
  setAdminUserDailyLimit,
  updateAdminUser,
} from '../api';
import Modal from '../components/Modal';
import Spinner from '../components/Spinner';
import { useAuth } from '../context/AuthContext';
import type {
  AdminMailMergeAuditItem,
  AdminUserItem,
  CampaignStatus,
  Stage,
} from '../types';
import { STAGES } from '../types';

const DESIGNATION_LABELS: Record<string, string> = {
  student_advisor: 'Student Advisor',
  student_coordinator: 'Student Coordinator',
  senior_manager: 'Senior Manager',
  associate_manager: 'Associate Manager',
};

const PORTFOLIO_OPTIONS = [
  'CnA (Competitions & Associations)',
  'SnA (Startups & Alumni Relations)',
  'Events',
  'CMR',
  'SMM',
  'Web',
  'DnCD',
  'FnL',
  'PR',
];

function parsePortfoliosList(raw?: string | null): string[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(/[,;/|]+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function togglePortfolioInList(raw: string, port: string): string {
  const list = parsePortfoliosList(raw);
  if (list.includes(port)) {
    return list.filter((p) => p !== port).join(', ');
  }
  return [...list, port].join(', ');
}

type AdminTab = 'users' | 'campaigns' | 'sends' | 'activity' | 'analytics';

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const normalized = iso.includes(' ') && !iso.includes('T') ? iso.replace(' ', 'T') : iso;
  const hasTz = /(?:Z|[+-]\d{2}:\d{2})$/i.test(normalized);
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(normalized) ? `${normalized}T00:00:00` : hasTz ? normalized : `${normalized}Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) {
  const esc = (v: string | number | null | undefined) => {
    const raw = v === null || v === undefined ? '' : String(v);
    const s = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const csv = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function Admin() {
  const { user: currentUser } = useAuth();
  const isMainAdmin = currentUser?.role === 'admin';
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<AdminTab>(isMainAdmin ? 'sends' : 'users');

  // Global cross-tab multi-dimensional filters
  const [selectedUserId, setSelectedUserId] = useState<number | ''>('');
  const [selectedCampaignId, setSelectedCampaignId] = useState<number | ''>('');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');

  // Tab-specific granular filters
  const [userRoleFilter, setUserRoleFilter] = useState<string>('');
  const [userPortfolioFilter, setUserPortfolioFilter] = useState<string>('');
  const [userDesignationFilter, setUserDesignationFilter] = useState<string>('');
  const [userStatusFilter, setUserStatusFilter] = useState<string>('');
  const [userAuthFilter, setUserAuthFilter] = useState<string>('');
  const [selectedPortfolioDrilldown, setSelectedPortfolioDrilldown] = useState<string | null>(null);

  const [campaignStatusFilter, setCampaignStatusFilter] = useState<string>('');
  const [campaignEngagementFilter, setCampaignEngagementFilter] = useState<string>('');

  const [sendStatusFilter, setSendStatusFilter] = useState<string>('');
  const [sendEngagementFilter, setSendEngagementFilter] = useState<string>('');
  const [sendStepFilter, setSendStepFilter] = useState<number | ''>('');
  const [sendStageFilter, setSendStageFilter] = useState<string>('');
  const [sendsPage, setSendsPage] = useState<number>(1);

  const [activityTypeFilter, setActivityTypeFilter] = useState<string>('');
  const [activityStageFilter, setActivityStageFilter] = useState<string>('');
  const [activityPage, setActivityPage] = useState<number>(1);

  const [analyticsDays, setAnalyticsDays] = useState<number>(30);

  // Deep Inspector Modals
  const [inspectSendId, setInspectSendId] = useState<number | null>(null);
  const [inspectCampaignId, setInspectCampaignId] = useState<number | null>(null);
  const [campaignModalTab, setCampaignModalTab] = useState<'recipients' | 'source' | 'steps'>('recipients');
  const [campaignModalStepIdx, setCampaignModalStepIdx] = useState<number>(0);
  const [campaignRecipientSearch, setCampaignRecipientSearch] = useState<string>('');
  const [campaignSourceSearch, setCampaignSourceSearch] = useState<string>('');

  // Provision & Reset Password Modals
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'user' | 'admin'>('user');
  const [newDesignation, setNewDesignation] = useState<string>('associate_manager');
  const [newPortfolio, setNewPortfolio] = useState<string>(PORTFOLIO_OPTIONS[0]);
  const [newSenderName, setNewSenderName] = useState('');
  const [customPortInput, setCustomPortInput] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);

  // Edit User Hierarchy/Portfolio Modal
  const [editOrgUser, setEditOrgUser] = useState<AdminUserItem | null>(null);
  const [editOrgDesignation, setEditOrgDesignation] = useState<string>('associate_manager');
  const [editOrgPortfolio, setEditOrgPortfolio] = useState<string>('');

  // Bulk CSV Import Users Modal
  const [showCsvModal, setShowCsvModal] = useState(false);
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [csvDefaultDesig, setCsvDefaultDesig] = useState<string>('associate_manager');
  const [csvDefaultPortfolio, setCsvDefaultPortfolio] = useState<string>('');
  const [csvDefaultPassword, setCsvDefaultPassword] = useState<string>('');
  const [csvCreateMissing, setCsvCreateMissing] = useState<boolean>(true);
  const [csvResult, setCsvResult] = useState<{
    updated: number;
    created: number;
    skipped: number;
    errors: string[];
  } | null>(null);
  const [csvError, setCsvError] = useState<string | null>(null);

  const [resetUser, setResetUser] = useState<AdminUserItem | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');

  // Per-User Daily Sending Limit Override Modal
  const [limitUser, setLimitUser] = useState<AdminUserItem | null>(null);
  const [limitInputVal, setLimitInputVal] = useState<string>('');
  const [limitError, setLimitError] = useState<string | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search.trim()), 220);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setSendsPage(1);
    setActivityPage(1);
  }, [
    selectedUserId,
    selectedCampaignId,
    dateFrom,
    dateTo,
    debouncedSearch,
    sendStatusFilter,
    sendEngagementFilter,
    sendStepFilter,
    sendStageFilter,
    activityTypeFilter,
    activityStageFilter,
  ]);

  const hasActiveFilters = Boolean(
    selectedUserId !== '' ||
      selectedCampaignId !== '' ||
      dateFrom ||
      dateTo ||
      search.trim() ||
      userRoleFilter ||
      userStatusFilter ||
      userAuthFilter ||
      campaignStatusFilter ||
      campaignEngagementFilter ||
      sendStatusFilter ||
      sendEngagementFilter ||
      sendStepFilter !== '' ||
      sendStageFilter ||
      activityTypeFilter ||
      activityStageFilter,
  );

  const resetAllFilters = () => {
    setSelectedUserId('');
    setSelectedCampaignId('');
    setDateFrom('');
    setDateTo('');
    setSearch('');
    setDebouncedSearch('');
    setUserRoleFilter('');
    setUserStatusFilter('');
    setUserAuthFilter('');
    setCampaignStatusFilter('');
    setCampaignEngagementFilter('');
    setSendStatusFilter('');
    setSendEngagementFilter('');
    setSendStepFilter('');
    setSendStageFilter('');
    setActivityTypeFilter('');
    setActivityStageFilter('');
    setSendsPage(1);
    setActivityPage(1);
  };

  const applyQuickDatePreset = (preset: 'all' | 'today' | '7d' | '30d') => {
    const now = new Date();
    const toLocalIsoDate = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (preset === 'all') {
      setDateFrom('');
      setDateTo('');
      setAnalyticsDays(0);
    } else if (preset === 'today') {
      const s = toLocalIsoDate(now);
      setDateFrom(s);
      setDateTo(s);
      setAnalyticsDays(1);
    } else if (preset === '7d') {
      const start = new Date(now);
      start.setDate(now.getDate() - 6);
      setDateFrom(toLocalIsoDate(start));
      setDateTo(toLocalIsoDate(now));
      setAnalyticsDays(7);
    } else if (preset === '30d') {
      const start = new Date(now);
      start.setDate(now.getDate() - 29);
      setDateFrom(toLocalIsoDate(start));
      setDateTo(toLocalIsoDate(now));
      setAnalyticsDays(30);
    }
  };

  // Queries
  const { data: stats, isLoading: statsLoading } = useQuery({
    queryKey: ['admin-stats'],
    queryFn: getAdminStats,
    enabled: isMainAdmin,
    refetchInterval: 20_000,
  });

  const { data: portfolioStats = [], isLoading: portfolioStatsLoading } = useQuery({
    queryKey: ['admin-portfolio-stats'],
    queryFn: getPortfolioStats,
  });

  // Always load full directory for member dropdown + filtered directory for Users tab
  const { data: allUsersDirectory = [] } = useQuery({
    queryKey: ['admin-users-directory'],
    queryFn: () => listAdminUsers(),
  });

  const { data: filteredUsers = [], isLoading: usersLoading } = useQuery({
    queryKey: [
      'admin-users',
      userRoleFilter,
      userDesignationFilter,
      userPortfolioFilter,
      userStatusFilter,
      userAuthFilter,
      debouncedSearch,
      selectedUserId,
    ],
    queryFn: () =>
      listAdminUsers({
        role: userRoleFilter || undefined,
        designation: userDesignationFilter || undefined,
        portfolio: userPortfolioFilter || undefined,
        is_active:
          userStatusFilter === 'active'
            ? true
            : userStatusFilter === 'disabled'
              ? false
              : undefined,
        auth_mode: userAuthFilter || undefined,
        search: activeTab === 'users' ? debouncedSearch || undefined : undefined,
      }),
  });

  const displayedUsers = useMemo(() => {
    if (selectedUserId === '') return filteredUsers;
    return filteredUsers.filter((u) => u.id === Number(selectedUserId));
  }, [filteredUsers, selectedUserId]);

  const allPortfolioChoices = useMemo(() => {
    const set = new Set<string>(PORTFOLIO_OPTIONS);
    for (const u of allUsersDirectory) {
      for (const p of parsePortfoliosList(u.portfolio)) {
        set.add(p);
      }
    }
    for (const ps of portfolioStats) {
      if (ps.portfolio && ps.portfolio !== 'Unassigned') {
        set.add(ps.portfolio);
      }
    }
    for (const p of parsePortfoliosList(newPortfolio)) set.add(p);
    for (const p of parsePortfoliosList(editOrgPortfolio)) set.add(p);
    return Array.from(set);
  }, [allUsersDirectory, portfolioStats, newPortfolio, editOrgPortfolio]);

  const { data: allCampaignsDirectory = [] } = useQuery<AdminMailMergeAuditItem[]>({
    queryKey: ['admin-merges-directory'],
    queryFn: () => listAllMailMerges(300),
    enabled: isMainAdmin,
  });

  const { data: merges = [], isLoading: mergesLoading } = useQuery<AdminMailMergeAuditItem[]>({
    queryKey: [
      'admin-merges',
      selectedUserId,
      campaignStatusFilter,
      campaignEngagementFilter,
      dateFrom,
      dateTo,
      debouncedSearch,
    ],
    queryFn: () =>
      listAllMailMerges({
        user_id: selectedUserId,
        status: campaignStatusFilter || undefined,
        engagement: campaignEngagementFilter || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        search: debouncedSearch || undefined,
        limit: 250,
      }),
    enabled: isMainAdmin,
  });

  const displayedMerges = useMemo(() => {
    if (selectedCampaignId === '') return merges;
    return merges.filter((m) => m.campaign_id === Number(selectedCampaignId));
  }, [merges, selectedCampaignId]);

  const { data: sendsData, isLoading: sendsLoading } = useQuery({
    queryKey: [
      'admin-sends',
      selectedUserId,
      selectedCampaignId,
      sendStatusFilter,
      sendEngagementFilter,
      sendStepFilter,
      sendStageFilter,
      dateFrom,
      dateTo,
      debouncedSearch,
      sendsPage,
    ],
    queryFn: () =>
      listAdminSends({
        user_id: selectedUserId,
        campaign_id: selectedCampaignId,
        status: sendStatusFilter || undefined,
        engagement: sendEngagementFilter || undefined,
        step_order: sendStepFilter,
        stage: sendStageFilter || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        search: debouncedSearch || undefined,
        page: sendsPage,
        limit: 50,
      }),
    enabled: isMainAdmin,
  });

  const { data: activityData, isLoading: activityLoading } = useQuery({
    queryKey: [
      'admin-activity',
      selectedUserId,
      selectedCampaignId,
      activityTypeFilter,
      activityStageFilter,
      dateFrom,
      dateTo,
      debouncedSearch,
      activityPage,
    ],
    queryFn: () =>
      listAdminActivity({
        user_id: selectedUserId,
        campaign_id: selectedCampaignId,
        event_type: activityTypeFilter || undefined,
        stage: activityStageFilter || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        search: debouncedSearch || undefined,
        page: activityPage,
        limit: 60,
      }),
    enabled: isMainAdmin,
  });

  const { data: analyticsData, isLoading: analyticsLoading } = useQuery({
    queryKey: [
      'admin-analytics',
      analyticsDays,
      dateFrom,
      dateTo,
      selectedUserId,
      selectedCampaignId,
      campaignStatusFilter,
      sendStageFilter,
      debouncedSearch,
    ],
    queryFn: () =>
      getAnalytics({
        days: dateFrom || dateTo ? 0 : analyticsDays,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        user_id: selectedUserId,
        campaign_id: selectedCampaignId,
        status: (campaignStatusFilter as CampaignStatus) || '',
        stage: (sendStageFilter as Stage) || '',
        search: debouncedSearch || undefined,
      }),
    enabled: isMainAdmin && activeTab === 'analytics',
  });

  const { data: inspectedSend, isLoading: inspectSendLoading } = useQuery({
    queryKey: ['admin-send-detail', inspectSendId],
    queryFn: () => getAdminSendDetail(inspectSendId as number),
    enabled: inspectSendId !== null,
  });

  const { data: inspectedCampaign, isLoading: inspectCampaignLoading } = useQuery({
    queryKey: ['admin-campaign-detail', inspectCampaignId],
    queryFn: () => getAdminCampaignDetail(inspectCampaignId as number),
    enabled: inspectCampaignId !== null,
  });

  // Mutations
  const createMutation = useMutation({
    mutationFn: createAdminUser,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-users-directory'] });
      queryClient.invalidateQueries({ queryKey: ['admin-stats'] });
      setShowCreateModal(false);
      setNewEmail('');
      setNewName('');
      setNewPassword('');
      setNewSenderName('');
      setModalError(null);
    },
    onError: (err: any) => {
      const d = err?.response?.data?.detail;
      setModalError(typeof d === 'string' ? d : 'Failed to create user.');
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ userId, data }: { userId: number; data: any }) =>
      updateAdminUser(userId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-users-directory'] });
      queryClient.invalidateQueries({ queryKey: ['admin-stats'] });
      setResetUser(null);
      setResetPasswordVal('');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: deleteAdminUser,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-users-directory'] });
      queryClient.invalidateQueries({ queryKey: ['admin-stats'] });
    },
  });

  const limitMutation = useMutation({
    mutationFn: ({
      userId,
      custom_daily_limit,
      reset_to_normal,
    }: {
      userId: number;
      custom_daily_limit?: number | null;
      reset_to_normal?: boolean;
    }) => setAdminUserDailyLimit(userId, { custom_daily_limit, reset_to_normal }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-users-directory'] });
      queryClient.invalidateQueries({ queryKey: ['account-maturity'] });
      queryClient.invalidateQueries({ queryKey: ['mail-merge-estimate'] });
      setLimitUser(null);
      setLimitError(null);
    },
    onError: (err: any) => {
      const d = err?.response?.data?.detail;
      setLimitError(typeof d === 'string' ? d : 'Failed to update daily limit.');
    },
  });

  const handleSaveCustomLimit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!limitUser) return;
    const parsed = Number(limitInputVal);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 2000) {
      setLimitError('Please enter a valid daily limit between 1 and 2000 mails/day.');
      return;
    }
    setLimitError(null);
    limitMutation.mutate({
      userId: limitUser.id,
      custom_daily_limit: Math.round(parsed),
      reset_to_normal: false,
    });
  };

  const csvImportMutation = useMutation({
    mutationFn: importAdminUsersCsv,
    onSuccess: (res) => {
      setCsvResult(res);
      setCsvError(null);
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      queryClient.invalidateQueries({ queryKey: ['admin-users-directory'] });
      queryClient.invalidateQueries({ queryKey: ['admin-portfolio-stats'] });
      queryClient.invalidateQueries({ queryKey: ['admin-stats'] });
    },
    onError: (err: any) => {
      setCsvError(err?.response?.data?.detail || 'Failed to import CSV.');
    },
  });

  const handleCreateUser = (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    createMutation.mutate({
      email: newEmail.trim(),
      name: newName.trim(),
      password: newPassword.trim() || undefined,
      role: newRole,
      designation: newDesignation,
      portfolio: newPortfolio || null,
      sender_name: newSenderName.trim() || undefined,
    });
  };

  const handleSaveOrgUser = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editOrgUser) return;
    updateMutation.mutate(
      {
        userId: editOrgUser.id,
        data: {
          designation: editOrgDesignation,
          portfolio: editOrgPortfolio || null,
        },
      },
      {
        onSuccess: () => {
          setEditOrgUser(null);
          queryClient.invalidateQueries({ queryKey: ['admin-portfolio-stats'] });
        },
      },
    );
  };

  const handleCsvImportSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!csvFile) {
      setCsvError('Please choose a CSV file first.');
      return;
    }
    setCsvError(null);
    const fd = new FormData();
    fd.append('file', csvFile);
    if (csvDefaultDesig) fd.append('default_designation', csvDefaultDesig);
    if (csvDefaultPortfolio) fd.append('default_portfolio', csvDefaultPortfolio);
    if (csvDefaultPassword.trim()) fd.append('default_password', csvDefaultPassword.trim());
    fd.append('create_missing', csvCreateMissing ? 'true' : 'false');
    csvImportMutation.mutate(fd);
  };

  const handleResetPassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetUser || !resetPasswordVal.trim()) return;
    updateMutation.mutate({
      userId: resetUser.id,
      data: { reset_password: resetPasswordVal.trim() },
    });
  };

  const handleExportCurrentView = () => {
    if (activeTab === 'users') {
      downloadCsv(
        'ecell_admin_members.csv',
        [
          'ID',
          'Name',
          'Email',
          'Role',
          'Active',
          'Google OAuth',
          'Daily Limit',
          'Sent Today',
          'Campaigns',
          'Total Sent',
          'Pending',
          'Failed',
          'Opened',
          'Replied',
          'Open Rate %',
          'Reply Rate %',
        ],
        displayedUsers.map((u) => [
          u.id,
          u.name,
          u.email,
          u.role,
          u.is_active ? 'Yes' : 'No',
          u.google_connected ? 'Connected' : 'No',
          u.daily_limit ?? 20,
          u.sent_today ?? 0,
          u.campaigns_count,
          u.mails_sent ?? 0,
          u.mails_pending ?? 0,
          u.mails_failed ?? 0,
          u.mails_opened ?? 0,
          u.mails_replied ?? 0,
          u.open_rate ?? 0,
          u.reply_rate ?? 0,
        ]),
      );
    } else if (activeTab === 'campaigns') {
      downloadCsv(
        'ecell_admin_campaigns.csv',
        [
          'Campaign ID',
          'Campaign Name',
          'Owner Name',
          'Owner Email',
          'Status',
          'Steps',
          'Recipients',
          'Sent',
          'Pending',
          'Failed',
          'Opened',
          'Clicked',
          'Replied',
          'Open Rate %',
          'Reply Rate %',
          'Created At',
        ],
        displayedMerges.map((m) => [
          m.campaign_id,
          m.campaign_name,
          m.user_name || 'Workspace',
          m.user_email || '',
          m.status,
          m.steps_count ?? 1,
          m.total_recipients,
          m.sent_count,
          m.pending_count,
          m.failed_count,
          m.opened_count ?? 0,
          m.clicked_count ?? 0,
          m.replied_count ?? 0,
          m.open_rate ?? 0,
          m.reply_rate ?? 0,
          m.created_at,
        ]),
      );
    } else if (activeTab === 'sends') {
      downloadCsv(
        'ecell_admin_sent_mails.csv',
        [
          'Send ID',
          'Status',
          'Step',
          'Sender Name',
          'Sender Email',
          'Recipient Name',
          'Recipient Email',
          'CRM Stage',
          'Campaign',
          'Subject',
          'Sent/Scheduled At',
          'Opens',
          'Clicks',
          'Replies',
          'Error',
        ],
        (sendsData?.items || []).map((s) => [
          s.send_id,
          s.status,
          `Step ${s.step_order + 1}`,
          s.sender_name,
          s.sender_email,
          s.recipient_name || '',
          s.recipient_email,
          s.recipient_stage,
          s.campaign_name,
          s.subject,
          s.sent_at || s.send_at || '',
          s.opens_count,
          s.clicks_count,
          s.replies_count,
          s.error || '',
        ]),
      );
    } else if (activeTab === 'activity') {
      downloadCsv(
        'ecell_admin_activity_log.csv',
        [
          'Event ID',
          'Timestamp',
          'Event Type',
          'Member Name',
          'Member Email',
          'Recipient Name',
          'Recipient Email',
          'Campaign',
          'Subject',
          'Detail',
        ],
        (activityData?.items || []).map((a) => [
          a.event_id,
          a.created_at,
          a.event_type,
          a.user_name,
          a.user_email || '',
          a.contact_name || '',
          a.contact_email,
          a.campaign_name || '',
          a.subject,
          a.detail,
        ]),
      );
    } else if (activeTab === 'analytics') {
      downloadCsv(
        'ecell_admin_team_analytics.csv',
        [
          'Member Name',
          'Email',
          'Campaigns',
          'Enrolled',
          'Sent',
          'Pending',
          'Failed',
          'Opens',
          'Clicks',
          'Replies',
          'Open Rate %',
          'Reply Rate %',
        ],
        (analyticsData?.members_breakdown || []).map((mb) => [
          mb.name,
          mb.email,
          mb.campaigns,
          mb.enrolled,
          mb.sent,
          mb.pending,
          mb.failed,
          mb.opens,
          mb.clicks,
          mb.replies,
          mb.open_rate,
          mb.reply_rate,
        ]),
      );
    }
  };

  const totalSendPages = sendsData ? Math.max(1, Math.ceil(sendsData.total / sendsData.limit)) : 1;
  const totalActivityPages = activityData
    ? Math.max(1, Math.ceil(activityData.total / activityData.limit))
    : 1;

  return (
    <div className="w-full flex flex-col gap-2.5 pb-6 animate-enter">
      {/* Header Bar */}
      <div className="bg-white border border-slate-200/90 rounded-xl px-4 py-2.5 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 shrink-0">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider rounded bg-slate-900 text-white">
              Admin Command Center
            </span>
            <span className="text-xs text-slate-500 font-medium">
              Restricted to @ecell-iitkgp.co.in Cell Accounts
            </span>
          </div>
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 mt-0.5">
            Organization Audit, Sent Mails &amp; Team Activity
          </h1>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleExportCurrentView}
            className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
          >
            Export Filtered CSV
          </button>
          {isMainAdmin && (
            <>
              <button
                type="button"
                onClick={() => {
                  setShowCsvModal(true);
                  setCsvError(null);
                  setCsvResult(null);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0b57d0] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors cursor-pointer"
              >
                <span>Import Users CSV</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowCreateModal(true);
                  setModalError(null);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg shadow-xs transition-colors cursor-pointer"
              >
                <span>+ Provision Cell Member</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Organization KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 shrink-0">
        <div className="bg-white border border-slate-200/90 rounded-xl px-3.5 py-2.5 shadow-2xs">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Authorized Members
          </div>
          <div className="text-xl font-bold text-slate-900 mt-0.5 tabular-nums">
            {statsLoading ? '...' : stats?.users.total ?? 0}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {stats?.users.active ?? 0} active • {stats?.users.oauth_connected ?? 0} OAuth
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-xl px-3.5 py-2.5 shadow-2xs">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Total Campaigns
          </div>
          <div className="text-xl font-bold text-slate-900 mt-0.5 tabular-nums">
            {statsLoading ? '...' : stats?.merges.total_campaigns ?? 0}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {stats?.merges.active_campaigns ?? 0} active • {stats?.merges.total_contacts ?? 0} contacts
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-xl px-3.5 py-2.5 shadow-2xs">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Mails Dispatched
          </div>
          <div className="text-xl font-bold text-[#0b57d0] mt-0.5 tabular-nums">
            {statsLoading ? '...' : stats?.deliveries.sent ?? 0}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {stats?.deliveries.sent_today ?? 0} sent today
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-xl px-3.5 py-2.5 shadow-2xs">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Queue &amp; Failures
          </div>
          <div className="text-xl font-bold text-slate-900 mt-0.5 tabular-nums">
            {statsLoading ? '...' : stats?.deliveries.pending ?? 0}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            queued •{' '}
            <span className={(stats?.deliveries.failed ?? 0) > 0 ? 'text-rose-600 font-semibold' : ''}>
              {stats?.deliveries.failed ?? 0} failed
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-xl px-3.5 py-2.5 shadow-2xs">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Seen / Open Rate
          </div>
          <div className="text-xl font-bold text-emerald-700 mt-0.5 tabular-nums">
            {statsLoading ? '...' : `${stats?.deliveries.open_rate ?? 0}%`}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {stats?.deliveries.opened ?? 0} opened • {stats?.deliveries.clicked ?? 0} clicked
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-xl px-3.5 py-2.5 shadow-2xs">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Replies / Conversion
          </div>
          <div className="text-xl font-bold text-amber-700 mt-0.5 tabular-nums">
            {statsLoading ? '...' : `${stats?.deliveries.reply_rate ?? 0}%`}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {stats?.deliveries.replied ?? 0} unique replies
          </div>
        </div>
      </div>

      {/* Unified Multi-Dimensional Filtration Bar */}
      <div className="bg-white border border-slate-200/90 rounded-xl px-3.5 py-2.5 shadow-2xs space-y-2 shrink-0">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2 items-center">
          {/* Search */}
          <div className="lg:col-span-3 relative">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search person, recipient, subject, campaign, error..."
              className="w-full pl-3 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-[#0b57d0]"
            />
          </div>

          {/* Member Filter */}
          <div className="lg:col-span-3">
            <select
              value={selectedUserId}
              onChange={(e) =>
                setSelectedUserId(e.target.value ? Number(e.target.value) : '')
              }
              className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-[#0b57d0]"
            >
              <option value="">All Cell Members ({allUsersDirectory.length})</option>
              {allUsersDirectory.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.email})
                </option>
              ))}
            </select>
          </div>

          {/* Campaign Filter */}
          <div className="lg:col-span-3">
            <select
              value={selectedCampaignId}
              onChange={(e) =>
                setSelectedCampaignId(e.target.value ? Number(e.target.value) : '')
              }
              className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-[#0b57d0]"
            >
              <option value="">
                All Campaigns ({allCampaignsDirectory.length})
              </option>
              {allCampaignsDirectory
                .filter((c) => selectedUserId === '' || c.user_id === Number(selectedUserId))
                .map((c) => (
                  <option key={c.campaign_id} value={c.campaign_id}>
                    #{c.campaign_id} • {c.campaign_name} ({c.user_name || 'System'})
                  </option>
                ))}
            </select>
          </div>

          {/* Date Range + Quick Presets */}
          <div className="lg:col-span-3 flex items-center gap-1.5">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              title="From Date"
              className="w-full px-2 py-1.5 text-[11px] bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-[#0b57d0]"
            />
            <span className="text-slate-400 text-xs">–</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              title="To Date"
              className="w-full px-2 py-1.5 text-[11px] bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-[#0b57d0]"
            />
          </div>
        </div>

        {/* Second Row: Contextual Dimension Filters + Date Presets + Reset */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-1.5">
            {activeTab === 'users' && (
              <>
                {isMainAdmin && (
                  <>
                    <select
                      value={userPortfolioFilter}
                      onChange={(e) => setUserPortfolioFilter(e.target.value)}
                      className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                    >
                      <option value="">All Portfolios</option>
                      {allPortfolioChoices.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                      <option value="__unassigned__">Unassigned</option>
                    </select>
                    <select
                      value={userDesignationFilter}
                      onChange={(e) => setUserDesignationFilter(e.target.value)}
                      className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                    >
                      <option value="">All Positions</option>
                      <option value="student_advisor">Student Advisor</option>
                      <option value="student_coordinator">Student Coordinator</option>
                      <option value="senior_manager">Senior Manager</option>
                      <option value="associate_manager">Associate Manager</option>
                    </select>
                    <select
                      value={userRoleFilter}
                      onChange={(e) => setUserRoleFilter(e.target.value)}
                      className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                    >
                      <option value="">All Roles</option>
                      <option value="admin">Admins</option>
                      <option value="user">Members</option>
                    </select>
                  </>
                )}
                <select
                  value={userStatusFilter}
                  onChange={(e) => setUserStatusFilter(e.target.value)}
                  className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <option value="">All Account States</option>
                  <option value="active">Active Only</option>
                  <option value="disabled">Disabled Only</option>
                </select>
                <select
                  value={userAuthFilter}
                  onChange={(e) => setUserAuthFilter(e.target.value)}
                  className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <option value="">All Auth Modes</option>
                  <option value="oauth">Google OAuth Connected</option>
                  <option value="smtp">SMTP Password Configured</option>
                  <option value="unconfigured">Not Yet Connected</option>
                </select>
              </>
            )}

            {activeTab === 'campaigns' && (
              <>
                <select
                  value={campaignStatusFilter}
                  onChange={(e) => setCampaignStatusFilter(e.target.value)}
                  className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <option value="">All Campaign Statuses</option>
                  <option value="active">Active</option>
                  <option value="paused">Paused</option>
                  <option value="draft">Draft</option>
                  <option value="archived">Archived</option>
                </select>
                <select
                  value={campaignEngagementFilter}
                  onChange={(e) => setCampaignEngagementFilter(e.target.value)}
                  className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <option value="">All Engagement Profiles</option>
                  <option value="has_replies">Has Replies</option>
                  <option value="has_opens">Has Opens</option>
                  <option value="has_pending">Has Queued Sends</option>
                  <option value="has_failures">Has Bounces / Failures</option>
                  <option value="completed">Completed Dispatches</option>
                </select>
              </>
            )}

            {activeTab === 'sends' && (
              <>
                <select
                  value={sendStatusFilter}
                  onChange={(e) => setSendStatusFilter(e.target.value)}
                  className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <option value="">All Delivery Statuses</option>
                  <option value="sent">Sent</option>
                  <option value="pending">Pending / Scheduled</option>
                  <option value="failed">Failed / Error</option>
                  <option value="skipped">Skipped</option>
                </select>
                <select
                  value={sendEngagementFilter}
                  onChange={(e) => setSendEngagementFilter(e.target.value)}
                  className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <option value="">All Engagement States</option>
                  <option value="opened">Opened (Seen)</option>
                  <option value="clicked">Clicked Link</option>
                  <option value="replied">Replied</option>
                  <option value="bounced">Bounced / Failed</option>
                  <option value="unopened">Sent but Unopened</option>
                  <option value="no_reply">Sent with No Reply Yet</option>
                </select>
                <select
                  value={sendStepFilter}
                  onChange={(e) =>
                    setSendStepFilter(e.target.value === '' ? '' : Number(e.target.value))
                  }
                  className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <option value="">All Sequence Steps</option>
                  <option value={0}>Step 1 (Initial Mailer)</option>
                  <option value={99}>All Follow-Up Steps (Step 2+)</option>
                  <option value={1}>Step 2 (Follow-Up 1)</option>
                  <option value={2}>Step 3 (Follow-Up 2)</option>
                  <option value={3}>Step 4 (Follow-Up 3)</option>
                </select>
                <select
                  value={sendStageFilter}
                  onChange={(e) => setSendStageFilter(e.target.value)}
                  className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg capitalize"
                >
                  <option value="">All CRM Stages</option>
                  {STAGES.map((st) => (
                    <option key={st} value={st}>
                      Stage: {st}
                    </option>
                  ))}
                </select>
              </>
            )}

            {activeTab === 'activity' && (
              <>
                {[
                  { key: '', label: 'All Events' },
                  { key: 'sent', label: 'Sent' },
                  { key: 'opened', label: 'Opened' },
                  { key: 'clicked', label: 'Clicked' },
                  { key: 'replied', label: 'Replied' },
                  { key: 'bounced', label: 'Bounced' },
                  { key: 'unsubscribed', label: 'Unsubscribed' },
                  { key: 'stage_change', label: 'Stage Change' },
                ].map((ev) => {
                  const cnt = ev.key
                    ? activityData?.counts_by_type?.[ev.key] ?? 0
                    : activityData?.total ?? 0;
                  const active = activityTypeFilter === ev.key;
                  return (
                    <button
                      key={ev.key || 'all'}
                      type="button"
                      onClick={() => setActivityTypeFilter(ev.key)}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors cursor-pointer ${
                        active
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {ev.label} ({cnt})
                    </button>
                  );
                })}
                <select
                  value={activityStageFilter}
                  onChange={(e) => setActivityStageFilter(e.target.value)}
                  className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg capitalize"
                >
                  <option value="">All CRM Stages</option>
                  {STAGES.map((st) => (
                    <option key={st} value={st}>
                      Stage: {st}
                    </option>
                  ))}
                </select>
              </>
            )}

            {activeTab === 'analytics' && (
              <>
                <select
                  value={campaignStatusFilter}
                  onChange={(e) => setCampaignStatusFilter(e.target.value)}
                  className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <option value="">All Campaign Statuses</option>
                  <option value="active">Active</option>
                  <option value="paused">Paused</option>
                  <option value="draft">Draft</option>
                </select>
                <select
                  value={sendStageFilter}
                  onChange={(e) => setSendStageFilter(e.target.value)}
                  className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <option value="">All CRM Stages</option>
                  {STAGES.map((st) => (
                    <option key={st} value={st}>
                      Stage: {st}
                    </option>
                  ))}
                </select>
              </>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-slate-400 font-medium">Window:</span>
            {(
              [
                { id: 'all', label: 'All Time' },
                { id: 'today', label: 'Today' },
                { id: '7d', label: '7d' },
                { id: '30d', label: '30d' },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyQuickDatePreset(p.id)}
                className="px-2 py-0.5 text-[11px] font-semibold rounded bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
              >
                {p.label}
              </button>
            ))}

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetAllFilters}
                className="ml-1 px-2.5 py-0.5 text-[11px] font-semibold rounded bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 cursor-pointer"
              >
                Reset Filters
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Tabbed Audit Surface */}
      <div className="surface-card bg-white border border-slate-200/90 rounded-xl shadow-xs flex flex-col">
        {/* Primary Audit Tabs */}
        <div className="flex items-center border-b border-slate-200 px-3 sm:px-4 pt-2.5 gap-4 sm:gap-6 overflow-x-auto shrink-0">
          {(
            isMainAdmin
              ? ([
                  {
                    id: 'sends',
                    label: 'Sent & Queued Mails',
                    count: sendsData?.total ?? stats?.deliveries.total ?? 0,
                  },
                  {
                    id: 'activity',
                    label: 'Detailed Activity Log',
                    count: activityData?.total ?? stats?.deliveries.total_events ?? 0,
                  },
                  {
                    id: 'campaigns',
                    label: 'All Campaigns & Details',
                    count: displayedMerges.length,
                  },
                  {
                    id: 'analytics',
                    label: 'Team & Member Analytics',
                    count: allUsersDirectory.length,
                  },
                  {
                    id: 'users',
                    label: 'Members & Provisioning',
                    count: displayedUsers.length,
                  },
                ] as const)
              : ([
                  {
                    id: 'users',
                    label: 'Portfolio Associate Managers',
                    count: displayedUsers.length,
                  },
                ] as const)
          ).map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`pb-2.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors flex items-center gap-1.5 shrink-0 cursor-pointer ${
                  active
                    ? 'border-[#0b57d0] text-[#0b57d0]'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <span>{t.label}</span>
                <span
                  className={`px-1.5 py-0.2 rounded text-[10px] font-mono tabular-nums ${
                    active ? 'bg-blue-50 text-[#0b57d0]' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {t.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* =================================================================
            TAB 1: SENT & QUEUED MAILS EXPLORER
        ================================================================== */}
        {activeTab === 'sends' && (
          <div className="p-3 sm:p-4 flex-1 min-h-0 flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-semibold text-slate-700">
                  Matching Mails: {sendsData?.total ?? 0}
                </span>
                <span className="px-2 py-0.5 rounded bg-blue-50 text-[#0b57d0] font-semibold">
                  {sendsData?.summary_counts.sent ?? 0} sent
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold">
                  {sendsData?.summary_counts.pending ?? 0} queued
                </span>
                {(sendsData?.summary_counts.failed ?? 0) > 0 && (
                  <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 font-semibold">
                    {sendsData?.summary_counts.failed} failed
                  </span>
                )}
              </div>
              <div className="text-[11px] text-slate-500">
                Click any row or <strong>Inspect Mail</strong> to read the exact rendered HTML body &amp; event timeline.
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider font-semibold text-[11px]">
                  <tr>
                    <th className="py-2.5 px-3">Status / Step</th>
                    <th className="py-2.5 px-3">Sender (Member)</th>
                    <th className="py-2.5 px-3">Recipient</th>
                    <th className="py-2.5 px-3">Subject &amp; Campaign</th>
                    <th className="py-2.5 px-3 text-center">Engagement</th>
                    <th className="py-2.5 px-3">Timestamp</th>
                    <th className="py-2.5 px-3 text-right">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sendsLoading ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">
                        <span className="inline-flex items-center gap-2">
                          <Spinner /> Loading individual mails...
                        </span>
                      </td>
                    </tr>
                  ) : !sendsData || sendsData.items.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">
                        No dispatched or scheduled mails match the active filters.
                      </td>
                    </tr>
                  ) : (
                    sendsData.items.map((s) => (
                      <tr
                        key={s.send_id}
                        onClick={() => setInspectSendId(s.send_id)}
                        className="hover:bg-blue-50/40 cursor-pointer transition-colors"
                      >
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase ${
                                s.status === 'sent'
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : s.status === 'pending'
                                    ? 'bg-blue-50 text-[#0b57d0] border border-blue-200'
                                    : s.status === 'failed'
                                      ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                      : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {s.status}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-mono">
                              S{s.step_order + 1}
                            </span>
                          </div>
                          {s.error && (
                            <div className="text-[10px] text-rose-600 truncate max-w-[140px] mt-0.5">
                              {s.error}
                            </div>
                          )}
                        </td>

                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900 truncate max-w-[160px]">
                            {s.sender_name}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono truncate max-w-[170px]">
                            {s.sender_email}
                          </div>
                        </td>

                        <td className="py-2.5 px-3">
                          <div className="font-medium text-slate-900 truncate max-w-[160px]">
                            {s.recipient_name || s.recipient_email}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono truncate max-w-[180px] flex items-center gap-1">
                            <span className="truncate">{s.recipient_email}</span>
                            <span className="px-1 py-0.2 rounded bg-slate-100 text-slate-600 text-[9px] uppercase font-sans shrink-0">
                              {s.recipient_stage}
                            </span>
                          </div>
                        </td>

                        <td className="py-2.5 px-3 max-w-[300px]">
                          <div className="font-semibold text-slate-900 truncate">
                            {s.subject}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            Campaign: {s.campaign_name}
                          </div>
                          {s.reply_snippet && (
                            <div className="text-[11px] text-amber-800 bg-amber-50/80 px-1.5 py-0.5 rounded mt-1 truncate">
                              Reply: &ldquo;{s.reply_snippet}&rdquo;
                            </div>
                          )}
                        </td>

                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                s.opens_count > 0
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-slate-50 text-slate-400'
                              }`}
                            >
                              {s.opens_count} open
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                s.clicks_count > 0
                                  ? 'bg-blue-50 text-[#0b57d0]'
                                  : 'bg-slate-50 text-slate-400'
                              }`}
                            >
                              {s.clicks_count} click
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                s.replies_count > 0
                                  ? 'bg-amber-50 text-amber-800'
                                  : 'bg-slate-50 text-slate-400'
                              }`}
                            >
                              {s.replies_count} reply
                            </span>
                          </div>
                        </td>

                        <td className="py-2.5 px-3 text-[11px] text-slate-500 whitespace-nowrap">
                          <div>{formatDateTime(s.sent_at || s.send_at)}</div>
                          {s.status === 'pending' && (
                            <div className="text-[10px] text-[#0b57d0]">Scheduled</div>
                          )}
                        </td>

                        <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setInspectSendId(s.send_id);
                            }}
                            className="px-2.5 py-1 text-[11px] font-semibold text-[#0b57d0] bg-blue-50 hover:bg-blue-100 rounded-md cursor-pointer"
                          >
                            Inspect Mail
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setCampaignModalTab('source');
                              setCampaignSourceSearch('');
                              setInspectCampaignId(s.campaign_id);
                            }}
                            className="px-2 py-1 text-[11px] font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/80 rounded-md cursor-pointer"
                            title="View the exact Google Sheet or Excel/CSV dataset used in this campaign"
                          >
                            Sheet / Data
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {sendsData && sendsData.total > sendsData.limit && (
              <div className="flex items-center justify-between text-xs text-slate-600 shrink-0">
                <span>
                  Page {sendsData.page} of {totalSendPages} ({sendsData.total} total mails)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={sendsPage <= 1}
                    onClick={() => setSendsPage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 border border-slate-200 rounded bg-white disabled:opacity-40 cursor-pointer"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={sendsPage >= totalSendPages}
                    onClick={() => setSendsPage((p) => Math.min(totalSendPages, p + 1))}
                    className="px-2.5 py-1 border border-slate-200 rounded bg-white disabled:opacity-40 cursor-pointer"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* =================================================================
            TAB 2: DETAILED CHRONOLOGICAL ACTIVITY LOG OF ALL PEOPLE
        ================================================================== */}
        {activeTab === 'activity' && (
          <div className="p-3 sm:p-4 flex-1 min-h-0 flex flex-col gap-2.5">
            <div className="flex-1 min-h-0 overflow-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider font-semibold text-[11px]">
                  <tr>
                    <th className="py-2.5 px-3">Timestamp</th>
                    <th className="py-2.5 px-3">Event</th>
                    <th className="py-2.5 px-3">Member (Owner)</th>
                    <th className="py-2.5 px-3">Contact / Recipient</th>
                    <th className="py-2.5 px-3">Campaign &amp; Subject</th>
                    <th className="py-2.5 px-3">Activity Detail</th>
                    <th className="py-2.5 px-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activityLoading ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">
                        <span className="inline-flex items-center gap-2">
                          <Spinner /> Loading live activity stream...
                        </span>
                      </td>
                    </tr>
                  ) : !activityData || activityData.items.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">
                        No activity events match the active filters.
                      </td>
                    </tr>
                  ) : (
                    activityData.items.map((ev) => (
                      <tr key={ev.event_id} className="hover:bg-slate-50/80">
                        <td className="py-2.5 px-3 text-[11px] text-slate-500 whitespace-nowrap">
                          {formatDateTime(ev.created_at)}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase ${
                              ev.event_type === 'replied'
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : ev.event_type === 'opened'
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : ev.event_type === 'clicked'
                                    ? 'bg-blue-50 text-[#0b57d0] border border-blue-200'
                                    : ev.event_type === 'bounced'
                                      ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                      : ev.event_type === 'sent'
                                        ? 'bg-slate-900 text-white'
                                        : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {ev.event_type}
                          </span>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900 truncate max-w-[150px]">
                            {ev.user_name}
                          </div>
                          {ev.user_email && (
                            <div className="text-[11px] text-slate-500 font-mono truncate max-w-[160px]">
                              {ev.user_email}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-slate-900 truncate max-w-[160px]">
                            {ev.contact_name || ev.contact_email}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono truncate max-w-[170px]">
                            {ev.contact_email}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 max-w-[240px]">
                          <div className="font-semibold text-slate-900 truncate">
                            {ev.subject || '—'}
                          </div>
                          {ev.campaign_name && (
                            <div className="text-[11px] text-slate-500 truncate">
                              {ev.campaign_name}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 max-w-[280px] text-slate-700">
                          <div className="line-clamp-2 text-[11px]">{ev.detail}</div>
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1">
                          {ev.send_id && (
                            <button
                              type="button"
                              onClick={() => setInspectSendId(ev.send_id!)}
                              className="px-2 py-1 text-[11px] font-semibold text-[#0b57d0] bg-blue-50 hover:bg-blue-100 rounded cursor-pointer"
                            >
                              View Mail
                            </button>
                          )}
                          {ev.campaign_id && (
                            <button
                              type="button"
                              onClick={() => {
                                setCampaignModalTab('recipients');
                                setInspectCampaignId(ev.campaign_id!);
                              }}
                              className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                            >
                              Campaign
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {activityData && activityData.total > activityData.limit && (
              <div className="flex items-center justify-between text-xs text-slate-600 shrink-0">
                <span>
                  Page {activityData.page} of {totalActivityPages} ({activityData.total} events)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={activityPage <= 1}
                    onClick={() => setActivityPage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 border border-slate-200 rounded bg-white disabled:opacity-40 cursor-pointer"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={activityPage >= totalActivityPages}
                    onClick={() => setActivityPage((p) => Math.min(totalActivityPages, p + 1))}
                    className="px-2.5 py-1 border border-slate-200 rounded bg-white disabled:opacity-40 cursor-pointer"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* =================================================================
            TAB 3: ALL CAMPAIGNS & DEEP CAMPAIGN INSPECTOR
        ================================================================== */}
        {activeTab === 'campaigns' && (
          <div className="p-3 sm:p-4 flex-1 min-h-0 flex flex-col">
            <div className="flex-1 min-h-0 overflow-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider font-semibold text-[11px]">
                  <tr>
                    <th className="py-2.5 px-3">Campaign &amp; Initial Subject</th>
                    <th className="py-2.5 px-3">Owner (Sender)</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3 text-center">Steps</th>
                    <th className="py-2.5 px-3 text-center">Recipients</th>
                    <th className="py-2.5 px-3 text-center">Sent / Queued / Fail</th>
                    <th className="py-2.5 px-3 text-center">Open / Reply Rate</th>
                    <th className="py-2.5 px-3">Created</th>
                    <th className="py-2.5 px-3 text-right">Drill-Down</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {mergesLoading ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-slate-400">
                        <span className="inline-flex items-center gap-2">
                          <Spinner /> Loading organization campaigns...
                        </span>
                      </td>
                    </tr>
                  ) : displayedMerges.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-slate-400">
                        No campaigns match the active filters.
                      </td>
                    </tr>
                  ) : (
                    displayedMerges.map((m) => (
                      <tr
                        key={m.campaign_id}
                        onClick={() => {
                          setCampaignModalTab('recipients');
                          setCampaignModalStepIdx(0);
                          setInspectCampaignId(m.campaign_id);
                        }}
                        className="hover:bg-blue-50/40 cursor-pointer transition-colors"
                      >
                        <td className="py-2.5 px-3 max-w-[270px]">
                          <div className="font-semibold text-slate-900 truncate">
                            {m.campaign_name}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {m.subject_preview || '—'}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5">
                            <span
                              className={`inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-medium truncate max-w-[210px] ${
                                m.source_type === 'google_sheet' || m.sheet_url
                                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200/80'
                                  : 'bg-slate-100 text-slate-600 border border-slate-200/80'
                              }`}
                              title={m.source_name || undefined}
                            >
                              {m.source_type === 'google_sheet' || m.sheet_url
                                ? `Sheet: ${m.source_name || 'Google Sheet'}`
                                : m.source_type === 'excel'
                                  ? `Excel: ${m.source_name || 'Workbook.xlsx'}`
                                  : `Data: ${m.source_name || 'CSV Recipients'}`}
                            </span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-slate-900">
                            {m.user_name || 'Workspace'}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {m.user_email || 'Default Relay'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-semibold uppercase ${
                              m.status === 'active'
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : m.status === 'paused'
                                  ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                  : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {m.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-center font-mono">
                          {m.steps_count ?? 1}
                        </td>
                        <td className="py-2.5 px-3 text-center font-semibold text-slate-800 tabular-nums">
                          {m.total_recipients}
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap tabular-nums">
                          <span className="font-bold text-[#0b57d0]">{m.sent_count}</span>
                          <span className="text-slate-300 mx-1">/</span>
                          <span className="text-slate-600">{m.pending_count}</span>
                          <span className="text-slate-300 mx-1">/</span>
                          <span className={m.failed_count > 0 ? 'text-rose-600 font-bold' : 'text-slate-400'}>
                            {m.failed_count}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap tabular-nums">
                          <span className="text-emerald-700 font-semibold">
                            {m.opened_count ?? 0} ({m.open_rate ?? 0}%)
                          </span>
                          <span className="text-slate-300 mx-1">•</span>
                          <span className="text-amber-700 font-semibold">
                            {m.replied_count ?? 0} ({m.reply_rate ?? 0}%)
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-[11px] text-slate-500 whitespace-nowrap">
                          {formatDateTime(m.created_at)}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setCampaignModalTab('source');
                              setCampaignSourceSearch('');
                              setInspectCampaignId(m.campaign_id);
                            }}
                            className="px-2.5 py-1 text-[11px] font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded cursor-pointer"
                            title="Inspect and export the exact Google Sheet or Excel/CSV dataset used in this campaign"
                          >
                            View Data
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setCampaignModalTab('recipients');
                              setCampaignModalStepIdx(0);
                              setInspectCampaignId(m.campaign_id);
                            }}
                            className="px-2.5 py-1 text-[11px] font-semibold text-[#0b57d0] bg-blue-50 hover:bg-blue-100 rounded cursor-pointer"
                          >
                            Inspect Details
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedCampaignId(m.campaign_id);
                              setActiveTab('sends');
                            }}
                            className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                          >
                            Mails
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* =================================================================
            TAB 4: TEAM & PER-MEMBER ANALYTICS
        ================================================================== */}
        {activeTab === 'analytics' && (
          <div className="p-3 sm:p-4 flex-1 min-h-0 overflow-auto space-y-3">
            {analyticsLoading ? (
              <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Spinner /> Computing filtered organization analytics...
              </div>
            ) : analyticsData ? (
              <>
                {/* Filtered KPI Summary */}
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                  {[
                    { label: 'Filtered Sends', val: analyticsData.kpis.sent_count, sub: `${analyticsData.kpis.pending_count} queued` },
                    { label: 'Delivery Rate', val: `${analyticsData.kpis.delivery_rate}%`, sub: `${analyticsData.kpis.failed_count} failed` },
                    { label: 'Unique Opens', val: analyticsData.kpis.unique_opens, sub: `${analyticsData.kpis.open_rate}% open rate` },
                    { label: 'Unique Clicks', val: analyticsData.kpis.unique_clicks, sub: `${analyticsData.kpis.click_rate}% CTR` },
                    { label: 'Unique Replies', val: analyticsData.kpis.unique_replies, sub: `${analyticsData.kpis.reply_rate}% reply rate` },
                    { label: 'Bounces', val: analyticsData.kpis.bounced_count, sub: `${analyticsData.kpis.bounce_rate}% bounce` },
                    { label: 'Unsubscribed', val: analyticsData.kpis.unsubscribed_count, sub: 'opt-outs honored' },
                  ].map((k) => (
                    <div
                      key={k.label}
                      className="bg-slate-50/80 border border-slate-200/80 rounded-lg p-2.5"
                    >
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        {k.label}
                      </div>
                      <div className="text-lg font-bold text-slate-900 mt-0.5 tabular-nums">
                        {k.val}
                      </div>
                      <div className="text-[11px] text-slate-500">{k.sub}</div>
                    </div>
                  ))}
                </div>

                {/* Per-Member Outreach Leaderboard */}
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-900">
                      Per-Member Outreach Performance Breakdown
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Click any member to filter Sent Mails &amp; Activity to that member
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-white border-b border-slate-100 text-[11px] text-slate-500 uppercase font-semibold">
                        <tr>
                          <th className="py-2 px-3">Member</th>
                          <th className="py-2 px-3 text-center">Campaigns</th>
                          <th className="py-2 px-3 text-center">Enrolled</th>
                          <th className="py-2 px-3 text-center">Sent</th>
                          <th className="py-2 px-3 text-center">Pending</th>
                          <th className="py-2 px-3 text-center">Failed</th>
                          <th className="py-2 px-3 text-center">Opens</th>
                          <th className="py-2 px-3 text-center">Clicks</th>
                          <th className="py-2 px-3 text-center">Replies</th>
                          <th className="py-2 px-3 text-right">Drill-Down</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(analyticsData.members_breakdown || []).map((mb) => (
                          <tr key={mb.user_id} className="hover:bg-blue-50/40">
                            <td className="py-2 px-3">
                              <div className="font-semibold text-slate-900">{mb.name}</div>
                              <div className="text-[11px] text-slate-500 font-mono">{mb.email}</div>
                            </td>
                            <td className="py-2 px-3 text-center font-semibold">{mb.campaigns}</td>
                            <td className="py-2 px-3 text-center">{mb.enrolled}</td>
                            <td className="py-2 px-3 text-center font-bold text-[#0b57d0]">
                              {mb.sent}
                            </td>
                            <td className="py-2 px-3 text-center">{mb.pending}</td>
                            <td className="py-2 px-3 text-center text-rose-600">{mb.failed}</td>
                            <td className="py-2 px-3 text-center text-emerald-700 font-medium">
                              {mb.opens} ({mb.open_rate}%)
                            </td>
                            <td className="py-2 px-3 text-center">{mb.clicks}</td>
                            <td className="py-2 px-3 text-center text-amber-700 font-semibold">
                              {mb.replies} ({mb.reply_rate}%)
                            </td>
                            <td className="py-2 px-3 text-right whitespace-nowrap space-x-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedUserId(mb.user_id);
                                  setActiveTab('sends');
                                }}
                                className="px-2 py-0.5 text-[11px] font-semibold text-[#0b57d0] bg-blue-50 hover:bg-blue-100 rounded cursor-pointer"
                              >
                                Sent Mails
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedUserId(mb.user_id);
                                  setActiveTab('activity');
                                }}
                                className="px-2 py-0.5 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                              >
                                Activity
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* CRM Stage Distribution */}
                <div className="border border-slate-200 rounded-xl p-3.5">
                  <div className="text-xs font-bold text-slate-900 mb-2">
                    CRM Pipeline Stage Distribution (Filtered)
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                    {STAGES.map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => {
                          setSendStageFilter(st);
                          setActiveTab('sends');
                        }}
                        className="p-2.5 rounded-lg border border-slate-200 hover:border-[#0b57d0] bg-white text-left transition-colors cursor-pointer"
                      >
                        <div className="text-[10px] font-semibold uppercase text-slate-400">
                          {st}
                        </div>
                        <div className="text-base font-bold text-slate-900 mt-0.5 tabular-nums">
                          {analyticsData.stage_counts[st] ?? 0}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            ) : null}
          </div>
        )}

        {/* =================================================================
            TAB 5: MEMBERS, AUTH STATUS, QUOTAS & PROVISIONING
        ================================================================== */}
        {activeTab === 'users' && (
          <div className="p-3 sm:p-4 flex-1 min-h-0 flex flex-col gap-3">
            {/* Portfolio Mail Summary Cards (click a portfolio to drill down into per-person mail counts) */}
            {!portfolioStatsLoading && portfolioStats.length > 0 && (
              <div className="shrink-0 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Mails Sent by Portfolio (Click a portfolio for member breakdown)
                  </span>
                  {selectedPortfolioDrilldown && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPortfolioDrilldown(null);
                        setUserPortfolioFilter('');
                      }}
                      className="text-[11px] font-semibold text-[#0b57d0] hover:underline cursor-pointer"
                    >
                      Clear Portfolio Selection
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                  {portfolioStats.map((ps) => {
                    const isSelected = selectedPortfolioDrilldown === ps.portfolio;
                    return (
                      <button
                        key={ps.portfolio}
                        type="button"
                        onClick={() => {
                          if (isSelected) {
                            setSelectedPortfolioDrilldown(null);
                            if (isMainAdmin) setUserPortfolioFilter('');
                          } else {
                            setSelectedPortfolioDrilldown(ps.portfolio);
                            if (isMainAdmin) {
                              setUserPortfolioFilter(
                                ps.portfolio === 'Unassigned' ? '__unassigned__' : ps.portfolio,
                              );
                            }
                          }
                        }}
                        className={`text-left p-3 rounded-xl border transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-blue-50/70 border-[#0b57d0] ring-1 ring-[#0b57d0]/30'
                            : 'bg-slate-50/70 border-slate-200 hover:border-slate-300 hover:bg-white'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-slate-900 truncate">
                            {ps.portfolio}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-semibold text-slate-600 shrink-0">
                            {ps.users_count} {ps.users_count === 1 ? 'member' : 'members'}
                          </span>
                        </div>
                        <div className="mt-2 flex items-baseline gap-2">
                          <span className="text-xl font-bold text-[#0b57d0] tabular-nums">
                            {ps.mails_sent}
                          </span>
                          <span className="text-[11px] text-slate-500">
                            mails sent ({ps.sent_today} today)
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-3 text-[11px] text-slate-600 tabular-nums">
                          <span>Opened: {ps.mails_opened} ({ps.open_rate}%)</span>
                          <span>Replied: {ps.mails_replied} ({ps.reply_rate}%)</span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Drill-down per-person table when a portfolio is clicked */}
                {selectedPortfolioDrilldown && (
                  <div className="border border-blue-200 bg-blue-50/30 rounded-xl p-3">
                    {(() => {
                      const activePort = portfolioStats.find(
                        (p) => p.portfolio === selectedPortfolioDrilldown,
                      );
                      if (!activePort) return null;
                      return (
                        <>
                          <div className="flex items-center justify-between mb-2">
                            <div className="text-xs font-bold text-slate-900">
                              {activePort.portfolio} — Member Mail Details ({activePort.members.length})
                            </div>
                            <span className="text-[11px] text-slate-500">
                              Total Sent: <strong>{activePort.mails_sent}</strong> · Opened:{' '}
                              <strong>{activePort.mails_opened}</strong> · Replied:{' '}
                              <strong>{activePort.mails_replied}</strong>
                            </span>
                          </div>
                          <div className="overflow-x-auto bg-white border border-slate-200 rounded-lg">
                            <table className="w-full text-left text-xs">
                              <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-wider text-slate-500">
                                <tr>
                                  <th className="py-2 px-3">Member</th>
                                  <th className="py-2 px-3">Position</th>
                                  <th className="py-2 px-3 text-center">Mails Sent</th>
                                  <th className="py-2 px-3 text-center">Today / Cap</th>
                                  <th className="py-2 px-3 text-center">Opened (Rate)</th>
                                  <th className="py-2 px-3 text-center">Replied (Rate)</th>
                                  <th className="py-2 px-3 text-center">Pending / Failed</th>
                                  <th className="py-2 px-3">Last Login</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {activePort.members.map((m) => (
                                  <tr key={m.id} className="hover:bg-slate-50">
                                    <td className="py-2 px-3">
                                      <div className="font-semibold text-slate-900">{m.name}</div>
                                      <div className="text-[10px] font-mono text-slate-500">{m.email}</div>
                                    </td>
                                    <td className="py-2 px-3">
                                      <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-semibold">
                                        {DESIGNATION_LABELS[m.designation || 'associate_manager'] ||
                                          m.designation ||
                                          'Associate Manager'}
                                      </span>
                                    </td>
                                    <td className="py-2 px-3 text-center font-bold text-[#0b57d0] tabular-nums">
                                      {m.mails_sent ?? 0}
                                    </td>
                                    <td className="py-2 px-3 text-center tabular-nums text-slate-700">
                                      {m.sent_today ?? 0} / {m.daily_limit ?? 20}
                                    </td>
                                    <td className="py-2 px-3 text-center tabular-nums text-emerald-700">
                                      {m.mails_opened ?? 0} ({m.open_rate ?? 0}%)
                                    </td>
                                    <td className="py-2 px-3 text-center tabular-nums text-amber-700">
                                      {m.mails_replied ?? 0} ({m.reply_rate ?? 0}%)
                                    </td>
                                    <td className="py-2 px-3 text-center tabular-nums text-slate-500">
                                      {m.mails_pending ?? 0} / {m.mails_failed ?? 0}
                                    </td>
                                    <td className="py-2 px-3 text-[11px] text-slate-500 whitespace-nowrap">
                                      {formatDateTime(m.last_login_at || m.created_at)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </>
                      );
                    })()}
                  </div>
                )}
              </div>
            )}

            <div className="overflow-x-hidden border border-slate-200 rounded-lg">
              <table className="w-full table-fixed text-left text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider font-semibold text-[10px]">
                  <tr>
                    <th className="py-2 px-2.5 w-[22%]">Member &amp; Email</th>
                    <th className="py-2 px-2 w-[16%]">Portfolio &amp; Position</th>
                    <th className="py-2 px-2 w-[11%]">Role / Auth</th>
                    <th className="py-2 px-2 w-[11%] text-center">Today / Cap</th>
                    <th className="py-2 px-2 w-[13%] text-center">Mails &amp; Replies</th>
                    <th className="py-2 px-2 w-[9%]">Last Login</th>
                    <th className="py-2 px-2.5 w-[18%] text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {usersLoading ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">
                        Loading member directory...
                      </td>
                    </tr>
                  ) : displayedUsers.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">
                        No members match the active filters.
                      </td>
                    </tr>
                  ) : (
                    displayedUsers.map((u) => (
                      <tr key={u.id} className="hover:bg-slate-50/70">
                        <td className="py-2 px-2.5 align-top">
                          <div className="font-semibold text-slate-900 truncate" title={u.name}>
                            {u.name}
                          </div>
                          <div
                            className="font-mono text-[11px] text-slate-600 truncate"
                            title={u.email}
                          >
                            {u.email}
                          </div>
                          {u.sender_name && u.sender_name !== u.name && (
                            <div className="text-[10px] text-slate-400 truncate">
                              Sender: &ldquo;{u.sender_name}&rdquo;
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2 align-top">
                          <div className="flex flex-col gap-1 items-start">
                            <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-semibold">
                              {DESIGNATION_LABELS[u.designation || 'associate_manager'] ||
                                u.designation ||
                                'Associate Manager'}
                            </span>
                            <div className="flex flex-wrap gap-1">
                              {parsePortfoliosList(u.portfolio).length > 0 ? (
                                parsePortfoliosList(u.portfolio).map((port) => (
                                  <span
                                    key={port}
                                    className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-medium"
                                  >
                                    {port}
                                  </span>
                                ))
                              ) : (
                                <span className="text-[11px] text-slate-400">Unassigned</span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase ${
                                u.role === 'admin'
                                  ? 'bg-slate-900 text-white'
                                  : 'bg-slate-100 text-slate-700 border border-slate-200'
                              }`}
                            >
                              {u.role}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                u.is_active
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-rose-50 text-rose-700'
                              }`}
                            >
                              {u.is_active ? 'Active' : 'Disabled'}
                            </span>
                            {u.google_connected ? (
                              <span className="px-1.5 py-0.5 rounded bg-blue-50 text-[#0b57d0] text-[10px] font-semibold">
                                OAuth
                              </span>
                            ) : u.smtp_password_set ? (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold">
                                SMTP
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 text-[10px]">
                                Unlinked
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-center tabular-nums whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <span className="font-semibold text-slate-900">
                              {u.sent_today ?? 0}
                            </span>
                            <span className="text-slate-400">/ {u.daily_limit ?? 20}</span>
                            <button
                              type="button"
                              onClick={() => {
                                setLimitUser(u);
                                setLimitInputVal(String(u.daily_limit ?? 20));
                                setLimitError(null);
                              }}
                              className="px-1.5 py-0.5 text-[10px] font-semibold text-[#0b57d0] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded cursor-pointer"
                              title="Change daily sending limit for this user"
                            >
                              Set Limit
                            </button>
                          </div>
                          {u.is_custom_limit ? (
                            <div className="mt-1 flex items-center justify-center gap-1">
                              <span className="px-1.5 py-0.2 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold">
                                Custom (Normal: {u.normal_daily_limit ?? 20})
                              </span>
                              <button
                                type="button"
                                disabled={limitMutation.isPending}
                                onClick={() =>
                                  limitMutation.mutate({
                                    userId: u.id,
                                    reset_to_normal: true,
                                  })
                                }
                                className="px-1.5 py-0.2 rounded bg-slate-900 hover:bg-slate-800 text-white text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                                title={`Reset back to normal matured limit (${u.normal_daily_limit ?? 20}/day)`}
                              >
                                Back to Normal
                              </button>
                            </div>
                          ) : (
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              Auto-maturing
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2 text-center tabular-nums align-top">
                          <div>
                            <span className="font-bold text-[#0b57d0]">{u.mails_sent ?? 0}</span>{' '}
                            <span className="text-[10px] text-slate-500">sent</span>
                            <span className="text-slate-300 mx-1">·</span>
                            <span className="text-[11px] font-medium text-slate-700">
                              {u.campaigns_count}
                            </span>{' '}
                            <span className="text-[10px] text-slate-400">camp</span>
                          </div>
                          <div className="text-[10px] mt-0.5">
                            <span className="text-emerald-700 font-semibold">
                              {u.mails_opened ?? 0} seen
                            </span>
                            <span className="text-slate-300 mx-1">/</span>
                            <span className="text-amber-700 font-semibold">
                              {u.mails_replied ?? 0} rep
                            </span>
                          </div>
                        </td>
                        <td className="py-2 px-2 text-[11px] text-slate-500 align-top">
                          {formatDateTime(u.last_login_at || u.created_at)}
                        </td>
                        <td className="py-2 px-2.5 text-right align-top">
                          <div className="flex flex-wrap justify-end gap-1">
                          {isMainAdmin && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditOrgUser(u);
                                  setEditOrgDesignation(u.designation || 'associate_manager');
                                  setEditOrgPortfolio(u.portfolio || '');
                                }}
                                className="px-2 py-0.5 text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded cursor-pointer"
                              >
                                Portfolio
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedUserId(u.id);
                                  setActiveTab('sends');
                                }}
                                className="px-2 py-0.5 text-[11px] font-semibold text-[#0b57d0] bg-blue-50 hover:bg-blue-100 rounded cursor-pointer"
                              >
                                Inspect Mails
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedUserId(u.id);
                              setActiveTab('activity');
                            }}
                            className="px-2 py-0.5 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                          >
                            Activity
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateMutation.mutate({
                                userId: u.id,
                                data: { is_active: !u.is_active },
                              })
                            }
                            className="text-[11px] font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
                          >
                            {u.is_active ? 'Disable' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateMutation.mutate({
                                userId: u.id,
                                data: { role: u.role === 'admin' ? 'user' : 'admin' },
                              })
                            }
                            className="text-[11px] font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
                          >
                            {u.role === 'admin' ? 'Demote' : 'Admin'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setResetUser(u);
                              setResetPasswordVal('');
                            }}
                            className="text-[11px] font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
                          >
                            Reset PW
                          </button>
                          {u.id !== 1 && !u.is_protected_admin && (
                            <button
                              type="button"
                              onClick={() => {
                                if (
                                  window.confirm(
                                    `Delete member ${u.email}? This action cannot be undone.`,
                                  )
                                ) {
                                  deleteMutation.mutate(u.id);
                                }
                              }}
                              className="text-[11px] font-medium text-rose-600 hover:text-rose-800 underline cursor-pointer"
                            >
                              Delete
                            </button>
                          )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* =====================================================================
          MODAL 1: INDIVIDUAL SENT / SCHEDULED MAIL FULL INSPECTOR
      ====================================================================== */}
      <Modal
        open={inspectSendId !== null}
        size="xl"
        onClose={() => setInspectSendId(null)}
        title={
          inspectedSend
            ? `Mail Inspector #${inspectedSend.send_id} — Step ${inspectedSend.step_order + 1} (${inspectedSend.status.toUpperCase()})`
            : 'Inspecting Dispatched Mail...'
        }
      >
        {inspectSendLoading || !inspectedSend ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Spinner /> Loading rendered email body and delivery timeline...
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col gap-3">
            {/* Envelope Metadata */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs">
              <div>
                <div className="text-[10px] font-semibold uppercase text-slate-400">
                  From (Member Sender)
                </div>
                <div className="font-semibold text-slate-900 mt-0.5">
                  {inspectedSend.sender
                    ? `${inspectedSend.sender.name} <${inspectedSend.sender.email}>`
                    : 'System Relay'}
                </div>
                {inspectedSend.campaign && (
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Campaign: <strong>{inspectedSend.campaign.name}</strong>
                  </div>
                )}
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase text-slate-400">
                  To (Recipient)
                </div>
                <div className="font-semibold text-slate-900 mt-0.5">
                  {inspectedSend.recipient
                    ? `${inspectedSend.recipient.name || inspectedSend.recipient.email} <${inspectedSend.recipient.email}>`
                    : '—'}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Dispatched: {formatDateTime(inspectedSend.sent_at || inspectedSend.send_at)} • CRM Stage:{' '}
                  <strong className="uppercase">{inspectedSend.recipient?.stage || 'new'}</strong>
                </div>
              </div>
              <div className="sm:col-span-2 pt-1.5 border-t border-slate-200/80">
                <div className="text-[10px] font-semibold uppercase text-slate-400">Subject</div>
                <div className="text-sm font-bold text-slate-900 mt-0.5">
                  {inspectedSend.subject}
                </div>
                {inspectedSend.error && (
                  <div className="mt-1.5 px-2.5 py-1.5 rounded bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                    <strong>Delivery Error:</strong> {inspectedSend.error}
                  </div>
                )}
              </div>
            </div>

            {/* Split View: Rendered HTML Body + Event Timeline */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 flex-1 min-h-[340px]">
              <div className="lg:col-span-2 border border-slate-200 rounded-xl overflow-hidden flex flex-col bg-white min-h-[300px]">
                <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
                  Exact Rendered Email Content
                </div>
                {inspectedSend.format === 'plaintext' ? (
                  <pre className="p-3 text-xs font-mono whitespace-pre-wrap overflow-auto flex-1">
                    {inspectedSend.body_html}
                  </pre>
                ) : (
                  <iframe
                    title="admin-mail-inspector"
                    sandbox=""
                    srcDoc={inspectedSend.body_html}
                    className="w-full flex-1 min-h-[300px] border-0"
                  />
                )}
              </div>

              <div className="border border-slate-200 rounded-xl overflow-hidden flex flex-col bg-white">
                <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
                  Delivery &amp; Engagement Timeline ({inspectedSend.events.length})
                </div>
                <div className="p-3 overflow-y-auto flex-1 space-y-2.5 text-xs">
                  {inspectedSend.events.length === 0 ? (
                    <div className="text-slate-400 text-center py-6">
                      No tracking events recorded yet.
                    </div>
                  ) : (
                    inspectedSend.events.map((ev) => (
                      <div
                        key={ev.id}
                        className="p-2.5 rounded-lg border border-slate-200/90 bg-slate-50/60 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="px-1.5 py-0.5 rounded bg-slate-900 text-white text-[10px] font-semibold uppercase">
                            {ev.type}
                          </span>
                          <span className="text-[11px] text-slate-500">
                            {formatDateTime(ev.created_at)}
                          </span>
                        </div>
                        {ev.url && (
                          <div className="text-[11px] text-[#0b57d0] break-all">
                            Clicked: {ev.url}
                          </div>
                        )}
                        {(ev.body_text || ev.snippet) && (
                          <div className="text-[11px] text-slate-800 bg-white p-2 rounded border border-slate-200 whitespace-pre-wrap">
                            {ev.body_text || ev.snippet}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* =====================================================================
          MODAL 2: DEEP CAMPAIGN DETAIL INSPECTOR
      ====================================================================== */}
      <Modal
        open={inspectCampaignId !== null}
        size="xl"
        onClose={() => {
          setInspectCampaignId(null);
          setCampaignRecipientSearch('');
          setCampaignSourceSearch('');
        }}
        title={
          inspectedCampaign
            ? `Campaign Audit: ${inspectedCampaign.campaign.name}`
            : 'Loading Campaign Details...'
        }
      >
        {inspectCampaignLoading || !inspectedCampaign ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Spinner /> Loading campaign steps, templates, and recipient statuses...
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col gap-3">
            {/* Owner + KPI Summary */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div>
                <div className="font-bold text-slate-900">
                  Owner:{' '}
                  {inspectedCampaign.owner
                    ? `${inspectedCampaign.owner.name} (${inspectedCampaign.owner.email})`
                    : 'Workspace Default'}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Status: <strong className="uppercase">{inspectedCampaign.campaign.status}</strong> •{' '}
                  {inspectedCampaign.steps.length} Sequence Step(s) • Created{' '}
                  {formatDateTime(inspectedCampaign.campaign.created_at)}
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap tabular-nums">
                <span className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 font-semibold">
                  {inspectedCampaign.kpis.total_recipients} Recipients
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-blue-50 text-[#0b57d0] font-semibold">
                  {inspectedCampaign.kpis.sent} Sent
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 font-semibold">
                  {inspectedCampaign.kpis.unique_opens} Seen ({inspectedCampaign.kpis.open_rate}%)
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 font-semibold">
                  {inspectedCampaign.kpis.unique_replies} Replied ({inspectedCampaign.kpis.reply_rate}%)
                </span>
              </div>
            </div>

            {/* Sub-tabs: Recipients vs Source Data (Sheet / Excel / CSV) vs Sequence Templates */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => setCampaignModalTab('recipients')}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                    campaignModalTab === 'recipients'
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  Recipients &amp; Per-Step Delivery ({inspectedCampaign.recipients.length})
                </button>
                <button
                  type="button"
                  onClick={() => setCampaignModalTab('source')}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                    campaignModalTab === 'source'
                      ? 'bg-emerald-700 text-white'
                      : 'bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100'
                  }`}
                >
                  Source Data (Sheet / Excel) ({inspectedCampaign.source_dataset?.total_rows ?? inspectedCampaign.recipients.length})
                </button>
                <button
                  type="button"
                  onClick={() => setCampaignModalTab('steps')}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                    campaignModalTab === 'steps'
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  Sequence Mailer Templates ({inspectedCampaign.steps.length})
                </button>
              </div>
              {campaignModalTab === 'recipients' && (
                <input
                  type="search"
                  value={campaignRecipientSearch}
                  onChange={(e) => setCampaignRecipientSearch(e.target.value)}
                  placeholder="Filter recipients..."
                  className="px-2.5 py-1 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none"
                />
              )}
              {campaignModalTab === 'source' && (
                <input
                  type="search"
                  value={campaignSourceSearch}
                  onChange={(e) => setCampaignSourceSearch(e.target.value)}
                  placeholder="Search any cell or column..."
                  className="px-2.5 py-1 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none"
                />
              )}
            </div>

            {campaignModalTab === 'recipients' ? (
              <div className="flex-1 min-h-[280px] max-h-[52dvh] overflow-auto border border-slate-200 rounded-lg">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] uppercase text-slate-500 font-semibold">
                    <tr>
                      <th className="py-2 px-3">Recipient</th>
                      <th className="py-2 px-3">Stage</th>
                      <th className="py-2 px-3">Step Deliveries (Click to Inspect Mail)</th>
                      <th className="py-2 px-3 text-center">Opens / Replies</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {inspectedCampaign.recipients
                      .filter((r) => {
                        const q = campaignRecipientSearch.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          r.email.toLowerCase().includes(q) ||
                          (r.name || '').toLowerCase().includes(q) ||
                          r.recipient_stage.toLowerCase().includes(q)
                        );
                      })
                      .map((r) => (
                        <tr key={r.enrollment_id} className="hover:bg-slate-50">
                          <td className="py-2 px-3">
                            <div className="font-semibold text-slate-900">
                              {r.name || r.email}
                            </div>
                            <div className="text-[11px] text-slate-500 font-mono">{r.email}</div>
                            {r.last_reply_snippet && (
                              <div className="text-[11px] text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded mt-1 max-w-xs truncate">
                                Reply: &ldquo;{r.last_reply_snippet}&rdquo;
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-3">
                            <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold uppercase">
                              {r.recipient_stage}
                            </span>
                          </td>
                          <td className="py-2 px-3">
                            <div className="flex flex-wrap gap-1.5">
                              {r.sends.map((sd) => (
                                <button
                                  key={sd.send_id}
                                  type="button"
                                  onClick={() => setInspectSendId(sd.send_id)}
                                  className={`px-2 py-0.5 rounded text-[11px] font-semibold border cursor-pointer ${
                                    sd.status === 'sent'
                                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                                      : sd.status === 'pending'
                                        ? 'bg-blue-50 text-[#0b57d0] border-blue-200 hover:bg-blue-100'
                                        : 'bg-rose-50 text-rose-700 border-rose-200'
                                  }`}
                                >
                                  Step {sd.step_order + 1}: {sd.status}
                                </button>
                              ))}
                            </div>
                          </td>
                          <td className="py-2 px-3 text-center tabular-nums">
                            <span className="text-emerald-700 font-semibold">
                              {r.opens_total} open
                            </span>{' '}
                            /{' '}
                            <span className="text-amber-700 font-semibold">
                              {r.replies_total} reply
                            </span>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            ) : campaignModalTab === 'source' ? (
              <div className="flex-1 min-h-[280px] flex flex-col gap-2.5">
                {(() => {
                  const ds = inspectedCampaign.source_dataset;
                  const headers = ds?.headers || ['Email', 'Name'];
                  const rawRows = ds?.rows || [];
                  const q = campaignSourceSearch.trim().toLowerCase();
                  const filteredRows = q
                    ? rawRows.filter((row) =>
                        row.some((cell) => (cell || '').toLowerCase().includes(q)),
                      )
                    : rawRows;
                  const srcType = ds?.source_type || (inspectedCampaign.campaign.sheet_url ? 'google_sheet' : 'csv');
                  const sheetLink = ds?.sheet_url || inspectedCampaign.campaign.sheet_url;

                  return (
                    <>
                      <div className="px-3 py-2 rounded-xl bg-emerald-50/60 border border-emerald-200/80 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 flex-wrap min-w-0">
                          <span className="px-2 py-0.5 rounded bg-emerald-700 text-white text-[10px] font-semibold uppercase">
                            {srcType === 'google_sheet'
                              ? 'Google Sheet'
                              : srcType === 'excel'
                                ? 'Excel (.xlsx)'
                                : 'CSV / Tabular'}
                          </span>
                          <strong className="text-slate-900 truncate max-w-[300px]">
                            {ds?.source_name || inspectedCampaign.campaign.name}
                          </strong>
                          <span className="text-[11px] text-slate-600">
                            • {rawRows.length} row{rawRows.length === 1 ? '' : 's'} × {headers.length} column{headers.length === 1 ? '' : 's'}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 flex-wrap">
                          {sheetLink && (
                            <a
                              href={sheetLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-emerald-50 text-emerald-800 border border-emerald-300 text-[11px] font-semibold transition-colors"
                            >
                              <span>Open Google Sheet ↗</span>
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              const safeName = (
                                ds?.source_name ||
                                `campaign-${inspectedCampaign.campaign.id}-source`
                              )
                                .replace(/[^a-zA-Z0-9._-]+/g, '_')
                                .replace(/\.csv$/i, '');
                              downloadCsv(`${safeName}.csv`, headers, rawRows);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold cursor-pointer"
                          >
                            <span>Download CSV / Excel</span>
                          </button>
                        </div>
                      </div>

                      <div className="flex-1 min-h-[240px] max-h-[46dvh] overflow-auto border border-slate-200 rounded-lg bg-white">
                        {filteredRows.length === 0 ? (
                          <div className="py-10 text-center text-xs text-slate-400">
                            No spreadsheet rows match your filter.
                          </div>
                        ) : (
                          <table className="w-full text-left text-xs border-collapse">
                            <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-600 font-semibold">
                              <tr>
                                <th className="py-2 px-3 w-10 border-r border-slate-200/80">#</th>
                                {headers.map((h, hIdx) => (
                                  <th
                                    key={`${h}-${hIdx}`}
                                    className="py-2 px-3 whitespace-nowrap border-r border-slate-100 last:border-r-0"
                                  >
                                    {h}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {filteredRows.map((row, rIdx) => (
                                <tr key={rIdx} className="even:bg-slate-50/40 hover:bg-blue-50/30">
                                  <td className="py-2 px-3 font-mono text-[11px] text-slate-400 border-r border-slate-100">
                                    {rIdx + 1}
                                  </td>
                                  {headers.map((_, cIdx) => {
                                    const cellVal = row[cIdx] ?? '';
                                    return (
                                      <td
                                        key={cIdx}
                                        className="py-2 px-3 text-slate-800 whitespace-nowrap max-w-[260px] truncate border-r border-slate-50 last:border-r-0"
                                        title={cellVal}
                                      >
                                        {cellVal || <span className="text-slate-300">—</span>}
                                      </td>
                                    );
                                  })}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    </>
                  );
                })()}
              </div>
            ) : (
              <div className="flex-1 min-h-[300px] flex flex-col gap-2">
                <div className="flex items-center gap-1.5 overflow-x-auto">
                  {inspectedCampaign.steps.map((st, idx) => (
                    <button
                      key={st.step_id}
                      type="button"
                      onClick={() => setCampaignModalStepIdx(idx)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                        campaignModalStepIdx === idx
                          ? 'bg-[#0b57d0] text-white'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      Step {st.order + 1}
                      {st.order > 0 ? ` (+${st.day_offset}d if ${st.condition})` : ' (Initial)'} •{' '}
                      {st.sent_count} sent
                    </button>
                  ))}
                </div>
                {inspectedCampaign.steps[campaignModalStepIdx] && (
                  <div className="flex-1 min-h-[260px] border border-slate-200 rounded-xl overflow-hidden flex flex-col">
                    <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-xs">
                      <span className="text-slate-400 font-semibold uppercase text-[10px] mr-2">
                        Subject:
                      </span>
                      <strong className="text-slate-900">
                        {inspectedCampaign.steps[campaignModalStepIdx].subject_template}
                      </strong>
                    </div>
                    <iframe
                      title="admin-campaign-step-template"
                      sandbox=""
                      srcDoc={inspectedCampaign.steps[campaignModalStepIdx].body_html}
                      className="w-full flex-1 min-h-[240px] border-0"
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* =====================================================================
          MODAL 3: PROVISION NEW CELL MEMBER (@ecell-iitkgp.co.in)
      ====================================================================== */}
      <Modal
        open={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        title="Provision Authorized E-Cell Member"
      >
        <form onSubmit={handleCreateUser} className="space-y-3">
          {modalError && (
            <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {modalError}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Full Name *
            </label>
            <input
              type="text"
              required
              placeholder="e.g., Member Name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0b57d0]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Official Cell Email (@ecell-iitkgp.co.in) *
            </label>
            <input
              type="email"
              required
              placeholder="member@ecell-iitkgp.co.in"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono focus:outline-none focus:border-[#0b57d0]"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Only official <strong>@ecell-iitkgp.co.in</strong> cell emails are permitted to sign in or authenticate via OAuth.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Initial Password (Optional)
              </label>
              <input
                type="password"
                minLength={4}
                placeholder="Blank = Google OAuth Sign-In"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0b57d0]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Workspace Role
              </label>
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as 'user' | 'admin')}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#0b57d0]"
              >
                <option value="user">Standard Member</option>
                <option value="admin">Administrator</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Position / Hierarchy
              </label>
              <select
                value={newDesignation}
                onChange={(e) => setNewDesignation(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#0b57d0]"
              >
                <option value="associate_manager">Associate Manager</option>
                <option value="senior_manager">Senior Manager</option>
                <option value="student_coordinator">Student Coordinator</option>
                <option value="student_advisor">Student Advisor</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Portfolios (Select one or more)
              </label>
              <div className="space-y-1.5 p-2.5 border border-slate-300 rounded-lg bg-slate-50/50 max-h-48 overflow-y-auto">
                {allPortfolioChoices.map((p) => {
                  const checked = parsePortfoliosList(newPortfolio).includes(p);
                  return (
                    <label key={p} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => setNewPortfolio((prev) => togglePortfolioInList(prev, p))}
                        className="rounded border-slate-300"
                      />
                      <span>{p}</span>
                    </label>
                  );
                })}
                <div className="flex items-center gap-1.5 pt-1">
                  <input
                    type="text"
                    placeholder="Add other portfolio..."
                    value={customPortInput}
                    onChange={(e) => setCustomPortInput(e.target.value)}
                    className="flex-1 px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const v = customPortInput.trim();
                      if (!v) return;
                      setNewPortfolio((prev) =>
                        parsePortfoliosList(prev).includes(v) ? prev : togglePortfolioInList(prev, v),
                      );
                      setCustomPortInput('');
                    }}
                    className="px-2 py-1 text-[11px] font-semibold bg-slate-200 hover:bg-slate-300 rounded cursor-pointer"
                  >
                    Add
                  </button>
                </div>
                <div className="text-[10px] text-slate-400 pt-0.5">
                  Leave all unchecked for Admins / Student Advisors overseeing all portfolios.
                </div>
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Sender Display Name (Optional)
            </label>
            <input
              type="text"
              placeholder="e.g., E-Cell IIT Kharagpur"
              value={newSenderName}
              onChange={(e) => setNewSenderName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0b57d0]"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowCreateModal(false)}
              className="px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={createMutation.isPending}
              className="px-4 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-50 cursor-pointer"
            >
              {createMutation.isPending ? 'Provisioning...' : 'Create Account'}
            </button>
          </div>
        </form>
      </Modal>

      {/* =====================================================================
          MODAL 3B: EDIT POSITION & PORTFOLIO
      ====================================================================== */}
      <Modal
        open={editOrgUser !== null}
        onClose={() => setEditOrgUser(null)}
        title={editOrgUser ? `Update Portfolio & Position — ${editOrgUser.name}` : 'Update Portfolio'}
      >
        {editOrgUser && (
          <form onSubmit={handleSaveOrgUser} className="space-y-3">
            <div className="text-xs text-slate-500 font-mono">{editOrgUser.email}</div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Position / Hierarchy
              </label>
              <select
                value={editOrgDesignation}
                onChange={(e) => setEditOrgDesignation(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#0b57d0]"
              >
                <option value="associate_manager">Associate Manager</option>
                <option value="senior_manager">Senior Manager</option>
                <option value="student_coordinator">Student Coordinator</option>
                <option value="student_advisor">Student Advisor</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Portfolios (Select one or more)
              </label>
              <div className="space-y-1.5 p-2.5 border border-slate-300 rounded-lg bg-slate-50/50 max-h-48 overflow-y-auto">
                {allPortfolioChoices.map((p) => {
                  const checked = parsePortfoliosList(editOrgPortfolio).includes(p);
                  return (
                    <label key={p} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setEditOrgPortfolio((prev) => togglePortfolioInList(prev, p))
                        }
                        className="rounded border-slate-300"
                      />
                      <span>{p}</span>
                    </label>
                  );
                })}
                <div className="flex items-center gap-1.5 pt-1">
                  <input
                    type="text"
                    placeholder="Add other portfolio..."
                    value={customPortInput}
                    onChange={(e) => setCustomPortInput(e.target.value)}
                    className="flex-1 px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const v = customPortInput.trim();
                      if (!v) return;
                      setEditOrgPortfolio((prev) =>
                        parsePortfoliosList(prev).includes(v) ? prev : togglePortfolioInList(prev, v),
                      );
                      setCustomPortInput('');
                    }}
                    className="px-2 py-1 text-[11px] font-semibold bg-slate-200 hover:bg-slate-300 rounded cursor-pointer"
                  >
                    Add
                  </button>
                </div>
                <div className="text-[10px] text-slate-400 pt-0.5">
                  Leave all unchecked for All / Unassigned.
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditOrgUser(null)}
                className="px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={updateMutation.isPending}
                className="px-4 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-50 cursor-pointer"
              >
                {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* =====================================================================
          MODAL 3C: BULK IMPORT / UPDATE USERS FROM CSV
      ====================================================================== */}
      <Modal
        open={showCsvModal}
        onClose={() => setShowCsvModal(false)}
        title="Bulk Import / Update Members from CSV"
      >
        <form onSubmit={handleCsvImportSubmit} className="space-y-3">
          {csvError && (
            <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {csvError}
            </div>
          )}
          {csvResult && (
            <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 space-y-1">
              <div className="font-semibold">
                Import complete: {csvResult.updated} updated, {csvResult.created} created,{' '}
                {csvResult.skipped} skipped.
              </div>
              {csvResult.errors.length > 0 && (
                <div className="text-[11px] text-rose-700">{csvResult.errors.join(' | ')}</div>
              )}
            </div>
          )}

          <p className="text-xs text-slate-600">
            Upload a CSV with columns like <code>name</code>, <code>email</code>,{' '}
            <code>portfolios</code> (or <code>portfolio</code>), and <code>position</code>. Existing
            users matched by email will have their portfolio &amp; position updated automatically.
          </p>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">CSV File *</label>
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => setCsvFile(e.target.files?.[0] || null)}
              className="w-full text-xs text-slate-700 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-slate-300 file:text-xs file:font-semibold file:bg-slate-50 hover:file:bg-slate-100"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Fallback Position (if missing in CSV)
              </label>
              <select
                value={csvDefaultDesig}
                onChange={(e) => setCsvDefaultDesig(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#0b57d0]"
              >
                <option value="associate_manager">Associate Manager</option>
                <option value="senior_manager">Senior Manager</option>
                <option value="student_coordinator">Student Coordinator</option>
                <option value="student_advisor">Student Advisor</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Fallback Portfolio (if missing in CSV)
              </label>
              <select
                value={csvDefaultPortfolio}
                onChange={(e) => setCsvDefaultPortfolio(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#0b57d0]"
              >
                <option value="">Use CSV column</option>
                {allPortfolioChoices.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Default Password for New Users (Optional)
              </label>
              <input
                type="password"
                placeholder="Blank = random / OAuth only"
                value={csvDefaultPassword}
                onChange={(e) => setCsvDefaultPassword(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0b57d0]"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700 mt-4 cursor-pointer">
              <input
                type="checkbox"
                checked={csvCreateMissing}
                onChange={(e) => setCsvCreateMissing(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>Create accounts for emails not yet in portal</span>
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowCsvModal(false)}
              className="px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={csvImportMutation.isPending}
              className="px-4 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-50 cursor-pointer"
            >
              {csvImportMutation.isPending ? 'Importing...' : 'Upload & Sync CSV'}
            </button>
          </div>
        </form>
      </Modal>

      {/* =====================================================================
          MODAL 4: RESET PASSWORD
      ====================================================================== */}
      <Modal
        open={resetUser !== null}
        onClose={() => setResetUser(null)}
        title={resetUser ? `Reset Password — ${resetUser.email}` : 'Reset Password'}
      >
        <form onSubmit={handleResetPassword} className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              New Password *
            </label>
            <input
              type="password"
              required
              minLength={4}
              placeholder="Enter new password"
              value={resetPasswordVal}
              onChange={(e) => setResetPasswordVal(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0b57d0]"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setResetUser(null)}
              className="px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={updateMutation.isPending}
              className="px-4 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-50 cursor-pointer"
            >
              {updateMutation.isPending ? 'Updating...' : 'Save Password'}
            </button>
          </div>
        </form>
      </Modal>

      {/* =====================================================================
          MODAL 5: PER-USER DAILY SENDING LIMIT OVERRIDE & BACK TO NORMAL
      ====================================================================== */}
      <Modal
        open={limitUser !== null}
        onClose={() => {
          setLimitUser(null);
          setLimitError(null);
        }}
        title={
          limitUser
            ? `Daily Sending Limit — ${limitUser.name} (${limitUser.email})`
            : 'Manage Daily Sending Limit'
        }
      >
        {limitUser && (
          <form onSubmit={handleSaveCustomLimit} className="space-y-3.5">
            {limitError && (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
                {limitError}
              </div>
            )}

            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Current Effective Daily Limit:</span>
                <strong className="text-slate-900">
                  {limitUser.daily_limit ?? 20} mails/day{' '}
                  {limitUser.is_custom_limit ? '(Custom Override)' : '(Normal Auto-Maturing)'}
                </strong>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Normal Auto-Matured Limit:</span>
                <strong className="text-emerald-700">
                  {limitUser.normal_daily_limit ?? 20} mails/day
                </strong>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Sent Today:</span>
                <strong className="text-slate-800">{limitUser.sent_today ?? 0} mails</strong>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Set Custom Daily Sending Limit (mails/day)
              </label>
              <input
                type="number"
                min={1}
                max={2000}
                required
                value={limitInputVal}
                onChange={(e) => setLimitInputVal(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0b57d0]"
              />
              <div className="flex flex-wrap items-center gap-1.5 mt-2">
                <span className="text-[11px] text-slate-500 mr-1">Quick Presets:</span>
                {[20, 50, 100, 150, 200, 300, 500].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setLimitInputVal(String(preset))}
                    className={`px-2 py-0.5 text-[11px] font-semibold rounded border cursor-pointer ${
                      Number(limitInputVal) === preset
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {preset}/day
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={limitMutation.isPending}
                onClick={() =>
                  limitMutation.mutate({
                    userId: limitUser.id,
                    reset_to_normal: true,
                  })
                }
                className="px-3 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg cursor-pointer disabled:opacity-50"
              >
                Back to Normal ({limitUser.normal_daily_limit ?? 20}/day)
              </button>

              <div className="flex items-center gap-2 ml-auto">
                <button
                  type="button"
                  onClick={() => setLimitUser(null)}
                  className="px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={limitMutation.isPending}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-[#0b57d0] hover:bg-[#0842a0] rounded-lg disabled:opacity-50 cursor-pointer"
                >
                  {limitMutation.isPending ? 'Saving...' : 'Save Custom Limit'}
                </button>
              </div>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
