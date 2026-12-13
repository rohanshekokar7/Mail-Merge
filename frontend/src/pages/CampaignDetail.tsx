import { Fragment, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router-dom';
import {
  getCampaign,
  getCampaignStats,
  getRecipientTimeline,
  listRecipients,
  pauseCampaign,
  resumeCampaign,
  sendSafeBatchNow,
} from '../api';
import StatCard from '../components/StatCard';
import Spinner from '../components/Spinner';
import type { RecipientStage } from '../types';
import { RECIPIENT_STAGES } from '../types';
import { formatDateTime } from '../utils/date';

function pct(v: number) {
  return `${(v * 100).toFixed(1)}%`;
}

function RecipientTimeline({
  campaignId,
  enrollmentId,
}: {
  campaignId: number;
  enrollmentId: number;
}) {
  const { data, isLoading } = useQuery({
    queryKey: ['recipient-timeline', campaignId, enrollmentId],
    queryFn: () => getRecipientTimeline(campaignId, enrollmentId),
  });

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-xs text-slate-500 py-2">
        <Spinner /> Loading delivery timeline...
      </div>
    );
  }
  if (!data) return null;

  return (
    <div className="space-y-2.5 py-1.5">
      <div className="text-xs text-slate-500 flex items-center gap-2 flex-wrap">
        <span>Enrolled {formatDateTime(data.enrollment.enrolled_at)}</span>
        {data.enrollment.stopped_reason ? (
          <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 text-[11px] font-medium">
            Stopped: {data.enrollment.stopped_reason}
          </span>
        ) : null}
      </div>
      {data.sends.length === 0 ? (
        <div className="text-xs text-slate-500">No sends scheduled for this recipient.</div>
      ) : (
        <ol className="space-y-2">
          {data.sends.map((s) => (
            <li
              key={s.send_id}
              className="bg-white border border-slate-200 rounded-xl p-3 shadow-2xs"
            >
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="text-xs font-semibold text-slate-900">
                  {s.template_name ?? 'Mail Merge'}
                </div>
                <span
                  className={`inline-block px-2 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wide ${
                    s.status === 'sent'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : s.status === 'failed'
                        ? 'bg-rose-50 text-rose-700 border border-rose-200'
                        : s.status === 'skipped'
                          ? 'bg-amber-50 text-amber-800 border border-amber-200'
                          : 'bg-slate-100 text-slate-700 border border-slate-200'
                  }`}
                >
                  {s.status}
                </span>
              </div>
              <div className="text-xs text-slate-500 mt-1 flex items-center gap-2 flex-wrap">
                <span>
                  {s.sent_at
                    ? `Sent ${formatDateTime(s.sent_at)}`
                    : `Scheduled ${formatDateTime(s.send_at)}`}
                </span>
                {s.error ? <span className="text-rose-600">{s.error}</span> : null}
              </div>
              {s.events.length > 0 ? (
                <ul className="mt-2.5 pt-2 border-t border-slate-100 space-y-1.5 text-xs">
                  {s.events.map((e) => (
                    <li key={e.id} className="flex items-start gap-2 flex-wrap">
                      <span
                        className={`inline-block w-2 h-2 mt-1 rounded-full shrink-0 ${
                          e.type === 'opened'
                            ? 'bg-emerald-500'
                            : e.type === 'replied'
                              ? 'bg-amber-500'
                              : e.type === 'bounced'
                                ? 'bg-rose-600'
                                : 'bg-slate-400'
                        }`}
                      />
                      <span className="text-slate-700 font-semibold uppercase tracking-wide text-[10px]">
                        {e.type === 'bounced'
                          ? 'failed'
                          : e.type === 'opened'
                            ? 'seen'
                            : e.type}
                      </span>
                      <span className="text-slate-500">{formatDateTime(e.created_at)}</span>
                      {e.type === 'replied' && typeof e.data.snippet === 'string' ? (
                        <span className="text-slate-700 bg-amber-50/70 border border-amber-100 px-2 py-0.5 rounded italic truncate max-w-md">
                          {e.data.snippet}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function RecipientsSection({ campaignId }: { campaignId: number }) {
  const [stageFilter, setStageFilter] = useState<RecipientStage | ''>('');
  const [clickedOnly, setClickedOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<number | null>(null);

  const { data: recipients, isLoading } = useQuery({
    queryKey: ['campaign-recipients', campaignId, stageFilter, clickedOnly],
    queryFn: () =>
      listRecipients(campaignId, {
        stage: stageFilter,
        clicked: clickedOnly ? true : undefined,
      }),
    enabled: Number.isFinite(campaignId),
    refetchInterval: 15000,
  });

  const filtered = useMemo(() => {
    const list = recipients || [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (r) =>
        r.contact_email.toLowerCase().includes(q) ||
        (r.contact_name && r.contact_name.toLowerCase().includes(q)),
    );
  }, [recipients, search]);

  const exportRecipientsCsv = () => {
    if (!filtered.length) return;
    const headers = ['Email', 'Name', 'Status', 'Sent', 'Seen', 'Clicked', 'Replied', 'Next Send'];
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = filtered.map((r) =>
      [
        r.contact_email,
        r.contact_name || '',
        r.stage === 'opened' ? 'seen' : r.stage,
        r.sent_count,
        r.opens_unique,
        r.clicks_count,
        r.replies_unique,
        r.next_send_at || '',
      ]
        .map(esc)
        .join(','),
    );
    const blob = new Blob([[headers.map(esc).join(','), ...rows].join('\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `campaign-${campaignId}-recipients.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="surface-card bg-white border border-slate-200/90 rounded-xl overflow-hidden">
      <div className="px-4 py-3.5 border-b border-slate-200/80 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-slate-900">
            Recipients &amp; Delivery Log
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Select any recipient row to inspect delivery, seen, and reply timestamps
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search recipient name or email..."
            className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0b57d0] w-full sm:w-56"
          />

          <select
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value as RecipientStage | '')}
            className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white text-slate-700 focus:outline-none focus:border-[#0b57d0]"
          >
            <option value="">All statuses</option>
            {RECIPIENT_STAGES.map((s) => (
              <option key={s} value={s}>
                {s === 'opened' ? 'Seen' : s.charAt(0).toUpperCase() + s.slice(1)}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setClickedOnly((v) => !v)}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
              clickedOnly
                ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
            }`}
          >
            Clicked Link
          </button>

          <button
            type="button"
            disabled={!filtered.length}
            onClick={exportRecipientsCsv}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200/80 text-slate-700 disabled:opacity-40 transition-colors cursor-pointer"
          >
            Export CSV ({filtered.length})
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="p-6 flex items-center gap-2 text-sm text-slate-500">
          <Spinner /> Loading recipients...
        </div>
      ) : filtered.length === 0 ? (
        <div className="p-8 text-xs text-slate-500 text-center">
          No matching recipients found.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full text-xs sm:text-sm">
            <thead className="bg-slate-50/90 border-b border-slate-200">
              <tr>
                <th className="px-4 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Recipient
                </th>
                <th className="px-4 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Status
                </th>
                <th className="px-4 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Sent
                </th>
                <th className="px-4 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Seen
                </th>
                <th className="px-4 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Clicked
                </th>
                <th className="px-4 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Replied
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((r) => {
                const isOpen = expanded === r.enrollment_id;
                return (
                  <Fragment key={r.enrollment_id}>
                    <tr
                      className="hover:bg-slate-50/80 cursor-pointer transition-colors"
                      onClick={() => setExpanded(isOpen ? null : r.enrollment_id)}
                    >
                      <td className="px-4 py-2.5 text-slate-900">
                        <div className="font-semibold text-xs sm:text-sm">
                          {r.contact_name || r.contact_email}
                        </div>
                        {r.contact_name ? (
                          <div className="text-xs text-slate-500">{r.contact_email}</div>
                        ) : null}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium capitalize ${
                            r.stage === 'replied'
                              ? 'bg-amber-50 text-amber-800 border border-amber-200'
                              : r.stage === 'opened'
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : r.stage === 'sent'
                                  ? 'bg-blue-50 text-[#0b57d0] border border-blue-200'
                                  : 'bg-slate-100 text-slate-700 border border-slate-200'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              r.stage === 'replied'
                                ? 'bg-amber-500'
                                : r.stage === 'opened'
                                  ? 'bg-emerald-500'
                                  : r.stage === 'sent'
                                    ? 'bg-[#0b57d0]'
                                    : 'bg-slate-400'
                            }`}
                          />
                          {r.stage === 'opened' ? 'seen' : r.stage}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700 tabular-nums">{r.sent_count}</td>
                      <td className="px-4 py-2.5 text-slate-700 tabular-nums">{r.opens_unique}</td>
                      <td className="px-4 py-2.5 text-slate-700 tabular-nums">{r.clicks_count}</td>
                      <td className="px-4 py-2.5 text-slate-700 tabular-nums">
                        {r.replies_unique}
                      </td>
                    </tr>
                    {isOpen ? (
                      <tr className="bg-slate-50/80">
                        <td colSpan={6} className="px-4 sm:px-6 py-3">
                          <RecipientTimeline
                            campaignId={campaignId}
                            enrollmentId={r.enrollment_id}
                          />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function CampaignDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const campaignId = Number(id);
  const [batchSending, setBatchSending] = useState(false);
  const [batchMsg, setBatchMsg] = useState<string | null>(null);

  const { data: campaign, isLoading } = useQuery({
    queryKey: ['campaign', campaignId],
    queryFn: () => getCampaign(campaignId),
    enabled: Number.isFinite(campaignId),
  });

  const { data: stats } = useQuery({
    queryKey: ['campaign-stats', campaignId],
    queryFn: () => getCampaignStats(campaignId),
    enabled: Number.isFinite(campaignId),
    refetchInterval: 15000,
  });

  const togglePause = useMutation({
    mutationFn: async () => {
      if (!campaign) return;
      return campaign.status === 'paused'
        ? resumeCampaign(campaign.id)
        : pauseCampaign(campaign.id);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['campaign', campaignId] });
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
    },
  });

  if (isLoading || !campaign) {
    return (
      <div className="flex items-center gap-2 text-sm text-slate-500 py-8">
        <Spinner /> Loading report...
      </div>
    );
  }

  const csvTotal = stats?.total_sends || stats?.enrolled || stats?.recipients || 0;
  const sentCount = stats?.sent ?? 0;
  const seenCount = stats?.unique_opens ?? 0;
  const repliedCount = stats?.unique_replies ?? 0;
  const openRate = stats ? pct(stats.rates.open) : '0.0%';
  const progressPct = csvTotal > 0 ? Math.min(100, Math.round((sentCount / csvTotal) * 100)) : 0;

  return (
    <div className="w-full space-y-4 pb-8 animate-enter">
      {/* Header Card */}
      <div className="bg-white border border-slate-200/90 rounded-xl px-4 py-3.5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="text-xs font-medium text-slate-500 hover:text-slate-900 mb-1 inline-flex items-center gap-1 cursor-pointer"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
            </svg>
            <span>Back to Workspace</span>
          </button>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">
              {campaign.name}
            </h1>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium capitalize border ${
                campaign.status === 'active'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : campaign.status === 'paused'
                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                    : 'bg-slate-100 text-slate-600 border-slate-200'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  campaign.status === 'active'
                    ? 'bg-emerald-500'
                    : campaign.status === 'paused'
                      ? 'bg-amber-500'
                      : 'bg-slate-400'
                }`}
              />
              {campaign.status}
            </span>
          </div>
        </div>

        <div className="flex flex-col items-start sm:items-end gap-1.5">
          <div className="flex items-center gap-2 flex-wrap">
            {(campaign.status === 'active' || campaign.status === 'paused') && (
              <button
                type="button"
                disabled={togglePause.isPending}
                onClick={() => togglePause.mutate()}
                className="px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
              >
                {campaign.status === 'paused' ? 'Resume Queue' : 'Pause Queue'}
              </button>
            )}

            {csvTotal > sentCount && (
              <button
                type="button"
                disabled={batchSending}
                onClick={async () => {
                  setBatchSending(true);
                  setBatchMsg(null);
                  try {
                    const res = await sendSafeBatchNow(campaignId, 25);
                    setBatchMsg(
                      res.queued > 0
                        ? `Dispatching next ${res.queued} emails now (5-12s apart)...`
                        : 'No pending emails left to send.',
                    );
                    queryClient.invalidateQueries({ queryKey: ['campaign-stats', campaignId] });
                    queryClient.invalidateQueries({
                      queryKey: ['campaign-recipients', campaignId],
                    });
                  } catch (err: any) {
                    setBatchMsg(err?.response?.data?.detail || 'Failed to start batch send.');
                  } finally {
                    setBatchSending(false);
                  }
                }}
                className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
              >
                {batchSending ? 'Starting batch...' : 'Send Next 25 Now'}
              </button>
            )}
          </div>
          {batchMsg && <span className="text-[11px] text-emerald-700 font-medium">{batchMsg}</span>}
        </div>
      </div>

      {/* Delivery Progress Strip */}
      {csvTotal > 0 && (
        <div className="bg-white border border-slate-200/90 rounded-xl px-4 py-3 shadow-sm">
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="font-semibold text-slate-700">Delivery Completion</span>
            <span className="font-semibold text-slate-900 tabular-nums">
              {sentCount} / {csvTotal} sent ({progressPct}%)
            </span>
          </div>
          <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
            <div
              style={{ width: `${progressPct}%` }}
              className="h-full bg-[#0b57d0] rounded-full transition-all duration-500"
            />
          </div>
        </div>
      )}

      {/* Core Mail Merge Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <StatCard label="Total Recipients" value={csvTotal} sub="Enrolled contacts" accent="slate" />
        <StatCard
          label="Emails Sent"
          value={sentCount}
          sub={`${sentCount} of ${csvTotal}`}
          accent="blue"
        />
        <StatCard
          label="Open Rate"
          value={openRate}
          sub={`${seenCount} unique opens`}
          accent="emerald"
        />
        <StatCard
          label="Recipients Seen"
          value={seenCount}
          sub={`Out of ${sentCount} sent`}
          accent="indigo"
        />
        <StatCard
          label="Replies Received"
          value={repliedCount}
          badge={stats ? pct(stats.rates.reply) : undefined}
          sub={`Out of ${sentCount} sent`}
          accent="amber"
        />
      </div>

      <RecipientsSection campaignId={campaignId} />
    </div>
  );
}
