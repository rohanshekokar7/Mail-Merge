import { Fragment, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router-dom';
import { getCampaign, getCampaignStats, getRecipientTimeline, listRecipients, sendSafeBatchNow } from '../api';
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
      <div className="flex items-center gap-2 text-sm text-gray-500 py-2">
        <Spinner /> Loading timeline...
      </div>
    );
  }
  if (!data) return null;

  return (
    <div className="space-y-3 py-2">
      <div className="text-xs text-gray-500">
        Enrolled {formatDateTime(data.enrollment.enrolled_at)}
        {data.enrollment.stopped_reason ? ` · stopped (${data.enrollment.stopped_reason})` : ''}
      </div>
      {data.sends.length === 0 ? (
        <div className="text-sm text-gray-500">No sends scheduled for this recipient.</div>
      ) : (
        <ol className="space-y-2">
          {data.sends.map((s) => (
            <li key={s.send_id} className="bg-white border border-gray-200 rounded-md p-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="text-sm font-medium text-gray-900">
                  {s.template_name ?? 'Mail Merge'}
                </div>
                <span
                  className={`inline-block px-2 py-0.5 rounded text-[11px] uppercase tracking-wide ${
                    s.status === 'sent'
                      ? 'bg-emerald-100 text-emerald-800'
                      : s.status === 'failed'
                        ? 'bg-rose-100 text-rose-800'
                        : s.status === 'skipped'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-gray-100 text-gray-700'
                  }`}
                >
                  {s.status}
                </span>
              </div>
              <div className="text-xs text-gray-500 mt-1">
                {s.sent_at ? <>Sent {formatDateTime(s.sent_at)}</> : <>Scheduled {formatDateTime(s.send_at)}</>}
                {s.error ? <span className="text-rose-600 ml-2">· {s.error}</span> : null}
              </div>
              {s.events.length > 0 ? (
                <ul className="mt-2 space-y-1 text-xs">
                  {s.events.map((e) => (
                    <li key={e.id} className="flex items-start gap-2">
                      <span
                        className={`inline-block w-2 h-2 mt-1 rounded-full ${
                          e.type === 'opened'
                            ? 'bg-emerald-500'
                            : e.type === 'replied'
                              ? 'bg-amber-500'
                              : e.type === 'bounced'
                                ? 'bg-rose-600'
                                : 'bg-gray-400'
                        }`}
                      />
                      <span className="text-gray-700 uppercase tracking-wide text-[10px]">
                        {e.type === 'bounced' ? 'failed' : e.type === 'opened' ? 'seen' : e.type}
                      </span>
                      <span className="text-gray-500">{formatDateTime(e.created_at)}</span>
                      {e.type === 'replied' && typeof e.data.snippet === 'string' ? (
                        <span className="text-gray-500 italic truncate max-w-md">"{e.data.snippet}"</span>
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
  const { data: recipients, isLoading } = useQuery({
    queryKey: ['campaign-recipients', campaignId, stageFilter],
    queryFn: () => listRecipients(campaignId, { stage: stageFilter }),
    enabled: Number.isFinite(campaignId),
    refetchInterval: 15000,
  });
  const [expanded, setExpanded] = useState<number | null>(null);

  return (
    <div className="bg-white border border-gray-200 rounded-xl overflow-hidden shadow-xs">
      <div className="px-5 py-3.5 border-b border-gray-200 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-sm font-semibold text-gray-900">CSV Recipients &amp; Delivery Status</div>
          <p className="text-xs text-gray-500 mt-0.5">
            Click any recipient row to inspect send, seen, and reply timestamps.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <select
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value as RecipientStage | '')}
            className="px-2.5 py-1 border border-gray-300 rounded-md text-xs bg-white"
          >
            <option value="">All statuses</option>
            {RECIPIENT_STAGES.map((s) => (
              <option key={s} value={s}>
                Status: {s === 'opened' ? 'seen' : s}
              </option>
            ))}
          </select>
          <span className="text-xs text-gray-500">{recipients?.length ?? 0} shown</span>
        </div>
      </div>

      {isLoading ? (
        <div className="p-6 flex items-center gap-2 text-sm text-gray-500">
          <Spinner /> Loading recipients...
        </div>
      ) : !recipients || recipients.length === 0 ? (
        <div className="p-8 text-sm text-gray-500 text-center">No recipients found.</div>
      ) : (
        <table className="min-w-full text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-4 py-2.5 text-left text-xs uppercase tracking-wide text-gray-500">Recipient</th>
              <th className="px-4 py-2.5 text-left text-xs uppercase tracking-wide text-gray-500">Status</th>
              <th className="px-4 py-2.5 text-left text-xs uppercase tracking-wide text-gray-500">Sent</th>
              <th className="px-4 py-2.5 text-left text-xs uppercase tracking-wide text-gray-500">Seen</th>
              <th className="px-4 py-2.5 text-left text-xs uppercase tracking-wide text-gray-500">Replied</th>
            </tr>
          </thead>
          <tbody>
            {recipients.map((r) => {
              const isOpen = expanded === r.enrollment_id;
              return (
                <Fragment key={r.enrollment_id}>
                  <tr
                    className="border-t border-gray-100 hover:bg-gray-50 cursor-pointer"
                    onClick={() => setExpanded(isOpen ? null : r.enrollment_id)}
                  >
                    <td className="px-4 py-2.5 text-gray-900">
                      <div className="font-medium">{r.contact_name || r.contact_email}</div>
                      {r.contact_name ? (
                        <div className="text-xs text-gray-500">{r.contact_email}</div>
                      ) : null}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium capitalize ${
                          r.stage === 'replied'
                            ? 'bg-amber-100 text-amber-800'
                            : r.stage === 'opened'
                              ? 'bg-emerald-100 text-emerald-800'
                              : r.stage === 'sent'
                                ? 'bg-blue-100 text-blue-800'
                                : 'bg-gray-100 text-gray-700'
                        }`}
                      >
                        {r.stage === 'opened' ? 'seen' : r.stage}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-gray-700">{r.sent_count}</td>
                    <td className="px-4 py-2.5 text-gray-700">{r.opens_unique}</td>
                    <td className="px-4 py-2.5 text-gray-700">{r.replies_unique}</td>
                  </tr>
                  {isOpen ? (
                    <tr className="bg-gray-50 border-t border-gray-100">
                      <td colSpan={5} className="px-6 py-3">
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

  if (isLoading || !campaign) {
    return (
      <div className="flex items-center gap-2 text-sm text-gray-500 py-8">
        <Spinner /> Loading report...
      </div>
    );
  }

  const csvTotal = stats?.total_sends || stats?.recipients || stats?.enrolled || 0;
  const sentCount = stats?.sent ?? 0;
  const seenCount = stats?.unique_opens ?? 0;
  const repliedCount = stats?.unique_replies ?? 0;
  const openRate = stats ? pct(stats.rates.open) : '0.0%';

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      <div className="flex items-start justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="text-xs text-slate-500 hover:text-slate-900 mb-1 inline-flex items-center gap-1 cursor-pointer"
          >
            &larr; Back to Mail Merge
          </button>
          <h1 className="text-2xl font-semibold text-gray-900">{campaign.name}</h1>
          <div className="text-xs text-gray-500 mt-1">Status: {campaign.status}</div>
        </div>

        {csvTotal > sentCount && (
          <div className="flex flex-col items-end gap-1.5">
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
                      ? `Sending next ${res.queued} emails now (5–12s apart)...`
                      : 'No pending emails left to send.'
                  );
                  queryClient.invalidateQueries({ queryKey: ['campaign-stats', campaignId] });
                  queryClient.invalidateQueries({ queryKey: ['campaign-recipients', campaignId] });
                } catch (err: any) {
                  setBatchMsg(err?.response?.data?.detail || 'Failed to start batch send.');
                } finally {
                  setBatchSending(false);
                }
              }}
              className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
            >
              {batchSending ? 'Starting batch...' : 'Send Next 25 Now'}
            </button>
            {batchMsg && <span className="text-[11px] text-emerald-700 font-medium">{batchMsg}</span>}
          </div>
        )}
      </div>

      {/* Core Mail Merge Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
        <StatCard label="CSV Contacts" value={csvTotal} sub="Total in CSV" />
        <StatCard label="Mails Sent" value={sentCount} sub={`${sentCount} of ${csvTotal}`} />
        <StatCard label="Open Rate" value={openRate} sub={`${seenCount} of ${sentCount} sent`} />
        <StatCard label="Mails Seen" value={seenCount} sub={`${seenCount} of ${sentCount} sent`} />
        <StatCard
          label="Replied"
          value={repliedCount}
          sub={`${repliedCount} of ${sentCount} sent`}
        />
      </div>

      <RecipientsSection campaignId={campaignId} />
    </div>
  );
}
