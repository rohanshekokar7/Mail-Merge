import { sanitizeCsvCell } from '../utils/sanitize';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { getAnalytics } from '../api';
import StatCard from '../components/StatCard';
import StageBadge from '../components/StageBadge';
import Spinner from '../components/Spinner';
import type {
  AnalyticsCampaignBreakdown,
  CampaignStatus,
  Stage,
} from '../types';
import { STAGES } from '../types';
import { formatDate, formatDateTime } from '../utils/date';

type TimePreset = '1' | '7' | '30' | '90' | '0' | 'custom';
type ChartMetric = 'all' | 'sent' | 'opened' | 'replied' | 'clicked';
type CampaignSortKey = 'newest' | 'sent' | 'open_rate' | 'reply_rate' | 'click_rate';
type QuickSegment = 'all' | 'has_replies' | 'has_opens' | 'has_pending' | 'has_failures';

const EVENT_BADGE: Record<string, { label: string; cls: string; dot: string }> = {
  sent: {
    label: 'Delivered',
    cls: 'bg-blue-50 text-[#0b57d0] border-blue-200/80',
    dot: 'bg-[#0b57d0]',
  },
  opened: {
    label: 'Seen',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200/80',
    dot: 'bg-emerald-500',
  },
  clicked: {
    label: 'Clicked',
    cls: 'bg-indigo-50 text-indigo-700 border-indigo-200/80',
    dot: 'bg-indigo-500',
  },
  replied: {
    label: 'Replied',
    cls: 'bg-amber-50 text-amber-800 border-amber-200/80',
    dot: 'bg-amber-500',
  },
  bounced: {
    label: 'Bounced',
    cls: 'bg-rose-50 text-rose-700 border-rose-200/80',
    dot: 'bg-rose-500',
  },
  unsubscribed: {
    label: 'Opted Out',
    cls: 'bg-slate-100 text-slate-700 border-slate-200',
    dot: 'bg-slate-500',
  },
};

export default function Dashboard() {
  const navigate = useNavigate();

  // Primary API filter state
  const [timePreset, setTimePreset] = useState<TimePreset>('30');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [campaignId, setCampaignId] = useState<number | ''>('');
  const [statusFilter, setStatusFilter] = useState<CampaignStatus | ''>('');
  const [stageFilter, setStageFilter] = useState<Stage | ''>('');
  const [deliveryStatus, setDeliveryStatus] = useState<
    'pending' | 'sent' | 'failed' | 'skipped' | ''
  >('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [showMobileFilters, setShowMobileFilters] = useState(false);

  // Secondary client-side analytical slicing & visualization controls
  const [chartMetric, setChartMetric] = useState<ChartMetric>('all');
  const [hoveredDayIdx, setHoveredDayIdx] = useState<number | null>(null);
  const [sortBy, setSortBy] = useState<CampaignSortKey>('newest');
  const [quickSegment, setQuickSegment] = useState<QuickSegment>('all');
  const [minSentThreshold, setMinSentThreshold] = useState<number>(0);

  const queryParams = useMemo(
    () => ({
      days: timePreset === 'custom' ? 0 : Number(timePreset),
      date_from: timePreset === 'custom' ? dateFrom : undefined,
      date_to: timePreset === 'custom' ? dateTo : undefined,
      campaign_id: campaignId,
      status: statusFilter,
      stage: stageFilter,
      delivery_status: deliveryStatus,
      source: sourceFilter,
      search: searchInput.trim() || undefined,
    }),
    [
      timePreset,
      dateFrom,
      dateTo,
      campaignId,
      statusFilter,
      stageFilter,
      deliveryStatus,
      sourceFilter,
      searchInput,
    ],
  );

  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: ['analytics', queryParams],
    queryFn: () => getAnalytics(queryParams),
    refetchInterval: 30000,
  });

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (timePreset !== '30') count++;
    if (campaignId !== '') count++;
    if (statusFilter !== '') count++;
    if (stageFilter !== '') count++;
    if (deliveryStatus !== '') count++;
    if (sourceFilter !== '') count++;
    if (searchInput.trim() !== '') count++;
    if (quickSegment !== 'all') count++;
    if (minSentThreshold > 0) count++;
    return count;
  }, [
    timePreset,
    campaignId,
    statusFilter,
    stageFilter,
    deliveryStatus,
    sourceFilter,
    searchInput,
    quickSegment,
    minSentThreshold,
  ]);

  const resetAllFilters = () => {
    setTimePreset('30');
    setDateFrom('');
    setDateTo('');
    setCampaignId('');
    setStatusFilter('');
    setStageFilter('');
    setDeliveryStatus('');
    setSourceFilter('');
    setSearchInput('');
    setQuickSegment('all');
    setMinSentThreshold(0);
    setSortBy('newest');
  };

  const refinedCampaigns = useMemo(() => {
    const list = [...(data?.campaigns_breakdown || [])];
    const segmented = list.filter((c) => {
      if (minSentThreshold > 0 && c.sent < minSentThreshold) return false;
      if (quickSegment === 'has_replies') return c.replies > 0;
      if (quickSegment === 'has_opens') return c.opens > 0;
      if (quickSegment === 'has_pending') return c.pending > 0;
      if (quickSegment === 'has_failures') return c.failed > 0;
      return true;
    });

    segmented.sort((a, b) => {
      switch (sortBy) {
        case 'sent':
          return b.sent - a.sent;
        case 'open_rate':
          return b.open_rate - a.open_rate;
        case 'reply_rate':
          return b.reply_rate - a.reply_rate;
        case 'click_rate':
          return b.click_rate - a.click_rate;
        case 'newest':
        default:
          return (b.created_at || '').localeCompare(a.created_at || '');
      }
    });
    return segmented;
  }, [data?.campaigns_breakdown, quickSegment, minSentThreshold, sortBy]);

  const exportFilteredCsv = () => {
    if (!refinedCampaigns.length) return;
    const headers = [
      'Campaign ID',
      'Campaign Name',
      'Status',
      'Owner',
      'Created At',
      'Enrolled',
      'Sent',
      'Pending',
      'Failed',
      'Unique Opens',
      'Open Rate (%)',
      'Unique Clicks',
      'Click Rate (%)',
      'Unique Replies',
      'Reply Rate (%)',
    ];
    const escapeCell = (v: unknown) => `"${sanitizeCsvCell(v).replace(/"/g, '""')}"`;
    const rows = refinedCampaigns.map((c) =>
      [
        c.id,
        c.name,
        c.status,
        c.owner_name,
        c.created_at,
        c.enrolled,
        c.sent,
        c.pending,
        c.failed,
        c.opens,
        c.open_rate,
        c.clicks,
        c.click_rate,
        c.replies,
        c.reply_rate,
      ]
        .map(escapeCell)
        .join(','),
    );
    const csvContent = [headers.map(escapeCell).join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `mailmerge-analytics-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const chartPoints = data?.daily_series || [];
  const maxChartVal = useMemo(() => {
    if (!chartPoints.length) return 1;
    let peak = 1;
    for (const pt of chartPoints) {
      const val =
        chartMetric === 'all'
          ? Math.max(pt.sent, pt.opened, pt.replied, pt.clicked)
          : pt[chartMetric];
      if (val > peak) peak = val;
    }
    return peak;
  }, [chartPoints, chartMetric]);

  const kpis = data?.kpis;

  const funnelSteps = useMemo(() => {
    if (!kpis) return [];
    const base = Math.max(kpis.total_sends, kpis.sent_count, 1);
    return [
      {
        label: 'Queued & Scheduled',
        count: kpis.total_sends,
        pct: 100,
        barColor: 'bg-slate-800',
      },
      {
        label: 'Delivered',
        count: kpis.sent_count,
        pct: Math.min(100, Math.round((kpis.sent_count / base) * 1000) / 10),
        barColor: 'bg-[#0b57d0]',
      },
      {
        label: 'Seen by Recipient',
        count: kpis.unique_opens,
        pct: kpis.open_rate,
        barColor: 'bg-emerald-500',
      },
      {
        label: 'Clicked Link',
        count: kpis.unique_clicks,
        pct: kpis.click_rate,
        barColor: 'bg-indigo-500',
      },
      {
        label: 'Replied',
        count: kpis.unique_replies,
        pct: kpis.reply_rate,
        barColor: 'bg-amber-500',
      },
    ];
  }, [kpis]);

  return (
    <div className="w-full flex-1 min-h-full flex flex-col gap-3 pb-0 animate-enter">
      {/* Top Header & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 bg-white border border-slate-200/90 rounded-xl px-4 py-2.5 shadow-sm shrink-0">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">
              Outreach Analytics
            </h1>
            {isFetching && !isLoading ? (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-50 text-[#0b57d0]">
                <span className="w-1.5 h-1.5 rounded-full bg-[#0b57d0] animate-pulse" />
                Updating
              </span>
            ) : null}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Track delivery velocity, recipient engagement, conversion funnels, and campaign performance
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Mobile filter drawer toggle */}
          <button
            type="button"
            onClick={() => setShowMobileFilters((v) => !v)}
            className="lg:hidden inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <svg className="w-3.5 h-3.5 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 3c2.755 0 5.455.232 8.083.678.533.09.917.556.917 1.096v1.044a2.25 2.25 0 01-.659 1.591l-5.432 5.432a2.25 2.25 0 00-.659 1.591v2.927a2.25 2.25 0 01-1.244 2.013L9.75 21v-6.568a2.25 2.25 0 00-.659-1.591L3.659 7.409A2.25 2.25 0 013 5.818V4.774c0-.54.384-1.006.917-1.096A48.32 48.32 0 0112 3z" />
            </svg>
            <span>Filters</span>
            {activeFilterCount > 0 ? (
              <span className="px-1.5 py-0.2 rounded-full bg-[#0b57d0] text-white text-[10px]">
                {activeFilterCount}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            onClick={() => refetch()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 transition-colors cursor-pointer"
            title="Refresh analytics"
          >
            <svg className="w-3.5 h-3.5 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182m0-4.991v4.99" />
            </svg>
            <span className="hidden sm:inline">Refresh</span>
          </button>

          <button
            type="button"
            disabled={!refinedCampaigns.length}
            onClick={exportFilteredCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
            </svg>
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* Advanced Multi-Dimensional Filter Control Panel */}
      <div
        className={`bg-white border border-slate-200/90 rounded-xl p-3.5 shadow-sm space-y-3 transition-all shrink-0 ${
          showMobileFilters ? 'block' : 'hidden lg:block'
        }`}
      >
        {/* Row 1: Timeframe Segmented Pills + Search Input */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mr-1">
              Period
            </span>
            {(
              [
                { id: '1', label: 'Today' },
                { id: '7', label: '7 Days' },
                { id: '30', label: '30 Days' },
                { id: '90', label: '90 Days' },
                { id: '0', label: 'All Time' },
                { id: 'custom', label: 'Custom Range' },
              ] as Array<{ id: TimePreset; label: string }>
            ).map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => setTimePreset(preset.id)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                  timePreset === preset.id
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'bg-slate-100/80 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
                }`}
              >
                {preset.label}
              </button>
            ))}

            {timePreset === 'custom' && (
              <div className="flex items-center gap-2 ml-1 flex-wrap">
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="px-2.5 py-1 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-[#0b57d0]"
                  aria-label="Start date"
                />
                <span className="text-xs text-slate-400">to</span>
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="px-2.5 py-1 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-[#0b57d0]"
                  aria-label="End date"
                />
              </div>
            )}
          </div>

          {/* Search across campaigns / contacts */}
          <div className="relative w-full xl:w-80">
            <svg
              className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
            </svg>
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Filter by campaign, contact name, or email..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15 focus:border-[#0b57d0] text-slate-800 placeholder-slate-400 transition-all"
            />
          </div>
        </div>

        {/* Row 2: Dimensional Selectors */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 pt-2 border-t border-slate-100">
          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
              Campaign
            </label>
            <select
              value={campaignId}
              onChange={(e) => setCampaignId(e.target.value ? Number(e.target.value) : '')}
              className="w-full px-2.5 py-1.5 text-xs bg-slate-50/80 border border-slate-200 rounded-lg text-slate-800 focus:bg-white focus:outline-none focus:border-[#0b57d0]"
            >
              <option value="">All campaigns</option>
              {(data?.filter_options.campaigns || []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
              Campaign Status
            </label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as CampaignStatus | '')}
              className="w-full px-2.5 py-1.5 text-xs bg-slate-50/80 border border-slate-200 rounded-lg text-slate-800 focus:bg-white focus:outline-none focus:border-[#0b57d0]"
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="paused">Paused</option>
              <option value="draft">Draft</option>
            </select>
          </div>

          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
              Contact CRM Stage
            </label>
            <select
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value as Stage | '')}
              className="w-full px-2.5 py-1.5 text-xs bg-slate-50/80 border border-slate-200 rounded-lg text-slate-800 focus:bg-white focus:outline-none focus:border-[#0b57d0] capitalize"
            >
              <option value="">All CRM stages</option>
              {STAGES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
              Delivery State
            </label>
            <select
              value={deliveryStatus}
              onChange={(e) =>
                setDeliveryStatus(
                  e.target.value as 'pending' | 'sent' | 'failed' | 'skipped' | '',
                )
              }
              className="w-full px-2.5 py-1.5 text-xs bg-slate-50/80 border border-slate-200 rounded-lg text-slate-800 focus:bg-white focus:outline-none focus:border-[#0b57d0]"
            >
              <option value="">All delivery states</option>
              <option value="sent">Delivered / Sent</option>
              <option value="pending">Pending in Queue</option>
              <option value="failed">Failed / Bounced</option>
              <option value="skipped">Skipped</option>
            </select>
          </div>

          <div>
            <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
              Contact Source
            </label>
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs bg-slate-50/80 border border-slate-200 rounded-lg text-slate-800 focus:bg-white focus:outline-none focus:border-[#0b57d0]"
            >
              <option value="">All sources</option>
              {(data?.filter_options.sources || []).map((src) => (
                <option key={src} value={src}>
                  {src}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Active Filter Summary Strip */}
        {activeFilterCount > 0 && (
          <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 flex-wrap text-xs">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] font-medium text-slate-500">Active filters:</span>
              {campaignId !== '' && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 text-[#0b57d0] font-medium">
                  Campaign #{campaignId}
                </span>
              )}
              {statusFilter && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-medium capitalize">
                  Status: {statusFilter}
                </span>
              )}
              {stageFilter && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 font-medium capitalize">
                  Stage: {stageFilter}
                </span>
              )}
              {deliveryStatus && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 font-medium capitalize">
                  Delivery: {deliveryStatus}
                </span>
              )}
              {sourceFilter && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 font-medium">
                  Source: {sourceFilter}
                </span>
              )}
              {searchInput.trim() && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-medium">
                  Query: &ldquo;{searchInput.trim()}&rdquo;
                </span>
              )}
              {quickSegment !== 'all' && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 text-[#0b57d0] font-medium">
                  Segment: {quickSegment.replace('has_', 'Has ')}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={resetAllFilters}
              className="text-xs font-semibold text-rose-600 hover:text-rose-700 hover:underline cursor-pointer"
            >
              Reset all filters
            </button>
          </div>
        )}
      </div>

      {isLoading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 flex-1 flex items-center justify-center gap-2.5 text-sm text-slate-500">
          <Spinner /> Loading analytics workspace...
        </div>
      ) : isError || !data || !kpis ? (
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-6 text-sm text-rose-700">
          Unable to load analytics right now. Please check your connection and refresh.
        </div>
      ) : (
        <>
          {/* 6 KPI Cards */}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2.5 shrink-0">
            <StatCard
              label="Emails Delivered"
              value={kpis.sent_count.toLocaleString()}
              badge={`${kpis.delivery_rate}%`}
              sub={`${kpis.sends_today} sent today`}
              accent="blue"
              icon={
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.27 20.876L5.999 12zm0 0h7.5" />
                </svg>
              }
            />
            <StatCard
              label="Unique Seen"
              value={kpis.unique_opens.toLocaleString()}
              badge={`${kpis.open_rate}%`}
              sub={`${kpis.total_opens} total opens`}
              accent="emerald"
              icon={
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
              }
            />
            <StatCard
              label="Unique Replies"
              value={kpis.unique_replies.toLocaleString()}
              badge={`${kpis.reply_rate}%`}
              sub={`${kpis.total_replies} total replies`}
              accent="amber"
              icon={
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3" />
                </svg>
              }
            />
            <StatCard
              label="Link Clicks"
              value={kpis.unique_clicks.toLocaleString()}
              badge={`${kpis.click_rate}%`}
              sub={`${kpis.total_clicks} total clicks`}
              accent="indigo"
              icon={
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15.042 21.672L13.684 16.6m0 0l-2.51 2.225.569-9.47 5.227 7.917-3.286-.672zM12 2.25V4.5m5.834.166l-1.591 1.591M20.25 10.5H18M7.757 14.743l-1.59 1.59M6 10.5H3.75m4.007-4.243l-1.59-1.59" />
                </svg>
              }
            />
            <StatCard
              label="Scheduled Queue"
              value={kpis.pending_count.toLocaleString()}
              sub={`Across ${kpis.total_campaigns} campaigns`}
              accent="slate"
              icon={
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              }
            />
            <StatCard
              label="Bounces & Failed"
              value={kpis.bounced_count.toLocaleString()}
              badge={`${kpis.bounce_rate}%`}
              sub={`${kpis.unsubscribed_count} opted out`}
              accent="rose"
              icon={
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
                </svg>
              }
            />
          </div>

          {/* Middle Grid: Daily Activity Chart + Conversion Funnel */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-3 shrink-0">
            {/* Daily Outreach Velocity & Engagement Chart */}
            <div className="xl:col-span-2 bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5 shadow-sm flex flex-col justify-between">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Daily Delivery &amp; Engagement Trend
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Hover any bar to inspect daily send, seen, click, and reply counts
                  </p>
                </div>

                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
                  {(
                    [
                      { id: 'all', label: 'Overview' },
                      { id: 'sent', label: 'Sent' },
                      { id: 'opened', label: 'Seen' },
                      { id: 'replied', label: 'Replied' },
                      { id: 'clicked', label: 'Clicked' },
                    ] as Array<{ id: ChartMetric; label: string }>
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setChartMetric(m.id)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-all cursor-pointer ${
                        chartMetric === m.id
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Hovered Day Summary Strip */}
              <div className="min-h-[28px] mb-2 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-between text-xs flex-wrap gap-2">
                {hoveredDayIdx !== null && chartPoints[hoveredDayIdx] ? (
                  <>
                    <span className="font-semibold text-slate-800">
                      {chartPoints[hoveredDayIdx].date}
                    </span>
                    <div className="flex items-center gap-3 flex-wrap">
                      <span className="text-[#0b57d0] font-medium">
                        Sent: {chartPoints[hoveredDayIdx].sent}
                      </span>
                      <span className="text-emerald-700 font-medium">
                        Seen: {chartPoints[hoveredDayIdx].opened}
                      </span>
                      <span className="text-amber-700 font-medium">
                        Replied: {chartPoints[hoveredDayIdx].replied}
                      </span>
                      <span className="text-indigo-700 font-medium">
                        Clicked: {chartPoints[hoveredDayIdx].clicked}
                      </span>
                      {chartPoints[hoveredDayIdx].failed > 0 && (
                        <span className="text-rose-600 font-medium">
                          Failed: {chartPoints[hoveredDayIdx].failed}
                        </span>
                      )}
                    </div>
                  </>
                ) : (
                  <span className="text-slate-500">
                    Showing {chartPoints.length} day{chartPoints.length === 1 ? '' : 's'} of activity
                  </span>
                )}
              </div>

              {/* Responsive Bar Visualization */}
              <div className="h-48 sm:h-52 flex items-end gap-1 pt-4 pb-1 px-1 overflow-x-auto">
                {chartPoints.length === 0 ? (
                  <div className="w-full h-full flex items-center justify-center text-xs text-slate-400">
                    No activity recorded in this period
                  </div>
                ) : (
                  chartPoints.map((pt, idx) => {
                    const primaryVal =
                      chartMetric === 'all' ? pt.sent : pt[chartMetric];
                    const heightPct =
                      primaryVal > 0
                        ? Math.max(8, Math.round((primaryVal / maxChartVal) * 100))
                        : 2;
                    const seenPct =
                      chartMetric === 'all' && pt.opened > 0
                        ? Math.max(6, Math.round((pt.opened / maxChartVal) * 100))
                        : 0;
                    const replyPct =
                      chartMetric === 'all' && pt.replied > 0
                        ? Math.max(5, Math.round((pt.replied / maxChartVal) * 100))
                        : 0;

                    const barColor =
                      chartMetric === 'opened'
                        ? 'bg-emerald-500'
                        : chartMetric === 'replied'
                          ? 'bg-amber-500'
                          : chartMetric === 'clicked'
                            ? 'bg-indigo-500'
                            : primaryVal > 0
                              ? 'bg-[#0b57d0]'
                              : 'bg-slate-200/70';

                    return (
                      <div
                        key={pt.date}
                        onMouseEnter={() => setHoveredDayIdx(idx)}
                        onMouseLeave={() => setHoveredDayIdx(null)}
                        className="flex-1 min-w-[8px] h-full flex flex-col justify-end items-center group cursor-pointer"
                      >
                        <div className="w-full h-full flex items-end justify-center gap-[1px] px-[1px]">
                          <div
                            style={{ height: `${heightPct}%` }}
                            className={`w-full max-w-[18px] rounded-t-sm transition-all duration-200 group-hover:opacity-90 ${barColor}`}
                          />
                          {chartMetric === 'all' && seenPct > 0 && (
                            <div
                              style={{ height: `${seenPct}%` }}
                              className="w-full max-w-[10px] rounded-t-sm bg-emerald-500 transition-all duration-200"
                            />
                          )}
                          {chartMetric === 'all' && replyPct > 0 && (
                            <div
                              style={{ height: `${replyPct}%` }}
                              className="w-full max-w-[8px] rounded-t-sm bg-amber-500 transition-all duration-200"
                            />
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {chartPoints.length > 1 && (
                <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1.5 border-t border-slate-100">
                  <span>{chartPoints[0]?.date}</span>
                  <div className="flex items-center gap-3">
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-xs bg-[#0b57d0]" /> Sent
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-xs bg-emerald-500" /> Seen
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-xs bg-amber-500" /> Replied
                    </span>
                  </div>
                  <span>{chartPoints[chartPoints.length - 1]?.date}</span>
                </div>
              )}
            </div>

            {/* Outreach Conversion Funnel */}
            <div className="bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5 shadow-sm flex flex-col justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Delivery &amp; Engagement Funnel
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Conversion progression across filtered outreach
                </p>

                <div className="mt-4 space-y-3.5">
                  {funnelSteps.map((step) => (
                    <div key={step.label} className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-700">{step.label}</span>
                        <div className="flex items-center gap-2 tabular-nums">
                          <span className="font-bold text-slate-900">
                            {step.count.toLocaleString()}
                          </span>
                          <span className="text-[11px] text-slate-500 w-12 text-right">
                            {step.pct}%
                          </span>
                        </div>
                      </div>
                      <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                        <div
                          style={{ width: `${Math.max(step.count > 0 ? 3 : 0, step.pct)}%` }}
                          className={`h-full rounded-full transition-all duration-500 ${step.barColor}`}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
                <span>Matched Contacts</span>
                <span className="font-semibold text-slate-900 tabular-nums">
                  {kpis.total_contacts.toLocaleString()}
                </span>
              </div>
            </div>
          </div>

          {/* Interactive CRM Pipeline Stage Filter Strip */}
          <div className="bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5 shadow-sm">
            <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  CRM Pipeline Distribution
                </h2>
                <p className="text-xs text-slate-500">
                  Click any stage card to filter analytics to contacts in that stage
                </p>
              </div>
              {stageFilter && (
                <button
                  type="button"
                  onClick={() => setStageFilter('')}
                  className="text-xs font-medium text-[#0b57d0] hover:underline cursor-pointer"
                >
                  Clear stage filter
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
              {STAGES.map((st) => {
                const isSelected = stageFilter === st;
                const count = data.stage_counts?.[st] ?? 0;
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStageFilter(isSelected ? '' : st)}
                    className={`text-left rounded-xl p-3 border transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-blue-50/70 border-[#0b57d0] ring-2 ring-[#0b57d0]/15 shadow-sm'
                        : 'bg-slate-50/60 border-slate-200/80 hover:bg-white hover:border-slate-300 hover:shadow-sm'
                    }`}
                  >
                    <StageBadge stage={st} />
                    <div className="mt-2 text-xl font-bold text-slate-900 tabular-nums">
                      {count.toLocaleString()}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Bottom Grid: Campaign Performance Breakdown + Live Activity Feed */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-3 flex-1 min-h-[340px]">
            {/* Campaign Performance Table (2 cols on xl) */}
            <div className="xl:col-span-2 bg-white border border-slate-200/90 rounded-xl overflow-hidden shadow-sm flex flex-col min-h-[320px]">
              <div className="p-3.5 border-b border-slate-200/80 space-y-2.5 shrink-0">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">
                      Campaign Performance Breakdown
                    </h2>
                    <p className="text-xs text-slate-500">
                      {refinedCampaigns.length} matching campaign{refinedCampaigns.length === 1 ? '' : 's'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <select
                      value={minSentThreshold}
                      onChange={(e) => setMinSentThreshold(Number(e.target.value))}
                      className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:border-[#0b57d0]"
                    >
                      <option value={0}>Min volume: Any</option>
                      <option value={5}>5+ sent</option>
                      <option value={25}>25+ sent</option>
                      <option value={100}>100+ sent</option>
                    </select>

                    <select
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as CampaignSortKey)}
                      className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:border-[#0b57d0]"
                    >
                      <option value="newest">Sort: Most Recent</option>
                      <option value="sent">Sort: Highest Volume</option>
                      <option value="open_rate">Sort: Best Open Rate</option>
                      <option value="reply_rate">Sort: Best Reply Rate</option>
                      <option value="click_rate">Sort: Best Click Rate</option>
                    </select>
                  </div>
                </div>

                {/* Quick Analytical Segment Pills */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'has_replies', label: 'With Replies' },
                      { id: 'has_opens', label: 'With Opens' },
                      { id: 'has_pending', label: 'Active Queue' },
                      { id: 'has_failures', label: 'Needs Attention' },
                    ] as Array<{ id: QuickSegment; label: string }>
                  ).map((seg) => (
                    <button
                      key={seg.id}
                      type="button"
                      onClick={() => setQuickSegment(seg.id)}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                        quickSegment === seg.id
                          ? 'bg-[#0b57d0] text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
                      }`}
                    >
                      {seg.label}
                    </button>
                  ))}
                </div>
              </div>

              {refinedCampaigns.length === 0 ? (
                <div className="flex-1 flex items-center justify-center p-10 text-center text-xs text-slate-500">
                  No campaigns match the active filter combination.
                </div>
              ) : (
                <>
                  {/* Desktop / Tablet Responsive Table */}
                  <div className="hidden md:block flex-1 min-h-0 max-h-[480px] overflow-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
                        <tr>
                          <th className="py-3 px-4">Campaign</th>
                          <th className="py-3 px-3">Status</th>
                          <th className="py-3 px-3 text-right">Sent</th>
                          <th className="py-3 px-3 text-right">Seen</th>
                          <th className="py-3 px-3 text-right">Replied</th>
                          <th className="py-3 px-3 text-right">Queue</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {refinedCampaigns.map((c: AnalyticsCampaignBreakdown) => (
                          <tr
                            key={c.id}
                            onClick={() => navigate(`/campaigns/${c.id}`)}
                            className="hover:bg-slate-50/90 transition-colors cursor-pointer"
                          >
                            <td className="py-3 px-4">
                              <div className="font-semibold text-slate-900 truncate max-w-[260px]">
                                {c.name}
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                {c.owner_name} {c.created_at ? ` / ${formatDate(c.created_at)}` : ''}
                              </div>
                            </td>
                            <td className="py-3 px-3">
                              <span
                                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium border capitalize ${
                                  c.status === 'active'
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : c.status === 'paused'
                                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                                      : 'bg-slate-100 text-slate-600 border-slate-200'
                                }`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    c.status === 'active'
                                      ? 'bg-emerald-500'
                                      : c.status === 'paused'
                                        ? 'bg-amber-500'
                                        : 'bg-slate-400'
                                  }`}
                                />
                                {c.status}
                              </span>
                            </td>
                            <td className="py-3 px-3 text-right tabular-nums">
                              <div className="font-semibold text-slate-900">{c.sent}</div>
                              <div className="text-[10px] text-slate-400">of {c.enrolled}</div>
                            </td>
                            <td className="py-3 px-3 text-right tabular-nums">
                              <div className="font-semibold text-emerald-700">{c.open_rate}%</div>
                              <div className="text-[10px] text-slate-400">{c.opens} seen</div>
                            </td>
                            <td className="py-3 px-3 text-right tabular-nums">
                              <div className="font-semibold text-amber-700">{c.reply_rate}%</div>
                              <div className="text-[10px] text-slate-400">{c.replies} replied</div>
                            </td>
                            <td className="py-3 px-3 text-right tabular-nums">
                              <span className="text-slate-700 font-medium">{c.pending}</span>
                              {c.failed > 0 && (
                                <div className="text-[10px] text-rose-600">{c.failed} failed</div>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile Stacked Cards */}
                  <div className="md:hidden flex-1 min-h-0 max-h-[480px] overflow-y-auto divide-y divide-slate-100">
                    {refinedCampaigns.map((c) => (
                      <div
                        key={c.id}
                        onClick={() => navigate(`/campaigns/${c.id}`)}
                        className="p-3.5 hover:bg-slate-50 transition-colors cursor-pointer space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-semibold text-xs text-slate-900">{c.name}</div>
                          <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase bg-slate-100 text-slate-700 shrink-0">
                            {c.status}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-[11px] bg-slate-50 rounded-lg p-2">
                          <div>
                            <div className="text-slate-400">Sent</div>
                            <div className="font-bold text-slate-900">
                              {c.sent}/{c.enrolled}
                            </div>
                          </div>
                          <div>
                            <div className="text-slate-400">Seen</div>
                            <div className="font-bold text-emerald-700">{c.open_rate}%</div>
                          </div>
                          <div>
                            <div className="text-slate-400">Replied</div>
                            <div className="font-bold text-amber-700">{c.reply_rate}%</div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* Live Engagement Stream */}
            <div className="bg-white border border-slate-200/90 rounded-xl overflow-hidden shadow-sm flex flex-col min-h-[320px]">
              <div className="p-3.5 border-b border-slate-200/80 shrink-0">
                <h2 className="text-sm font-semibold text-slate-900">Recent Engagement Stream</h2>
                <p className="text-xs text-slate-500">
                  Real-time opens, clicks, replies, and delivery events
                </p>
              </div>

              {data.recent_activity.length === 0 ? (
                <div className="flex-1 flex items-center justify-center p-8 text-center text-xs text-slate-500">
                  No recent events match your active filters.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 flex-1 min-h-0 max-h-[480px] overflow-y-auto">
                  {data.recent_activity.map((ev) => {
                    const badge = EVENT_BADGE[ev.type] || {
                      label: ev.type,
                      cls: 'bg-slate-100 text-slate-700 border-slate-200',
                      dot: 'bg-slate-400',
                    };
                    return (
                      <div
                        key={ev.id}
                        onClick={() =>
                          ev.campaign_id
                            ? navigate(`/campaigns/${ev.campaign_id}`)
                            : navigate(`/contacts/${ev.contact_id}`)
                        }
                        className="p-3.5 hover:bg-slate-50/90 transition-colors cursor-pointer space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[10px] font-semibold border ${badge.cls}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${badge.dot}`} />
                            {badge.label}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            {formatDateTime(ev.created_at)}
                          </span>
                        </div>
                        <div className="text-xs font-semibold text-slate-800 truncate">
                          {ev.contact_name || ev.contact_email}
                        </div>
                        {ev.campaign_name && (
                          <div className="text-[11px] text-slate-500 truncate">
                            {ev.campaign_name}
                          </div>
                        )}
                        {ev.snippet && (
                          <div className="text-[11px] text-slate-600 bg-amber-50/60 border border-amber-100 rounded-md px-2 py-1 italic line-clamp-2">
                            {ev.snippet}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
