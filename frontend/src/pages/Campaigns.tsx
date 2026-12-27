import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  createCampaign,
  deleteCampaign,
  duplicateCampaign,
  listCampaigns,
} from '../api';
import Modal from '../components/Modal';
import Spinner from '../components/Spinner';
import EmptyState from '../components/EmptyState';
import type { Campaign } from '../types';
import { formatDate } from '../utils/date';

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { bg: string; text: string; border: string; dot: string }> = {
    draft: {
      bg: 'bg-slate-50',
      text: 'text-slate-700',
      border: 'border-slate-200',
      dot: 'bg-slate-400',
    },
    active: {
      bg: 'bg-emerald-50/80',
      text: 'text-emerald-800',
      border: 'border-emerald-200/80',
      dot: 'bg-emerald-500',
    },
    paused: {
      bg: 'bg-amber-50/80',
      text: 'text-amber-800',
      border: 'border-amber-200/80',
      dot: 'bg-amber-500',
    },
    archived: {
      bg: 'bg-slate-50',
      text: 'text-slate-500',
      border: 'border-slate-200',
      dot: 'bg-slate-300',
    },
  };
  const c = map[status] || map.draft;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium border ${c.bg} ${c.text} ${c.border}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${c.dot}`} />
      <span className="capitalize">{status}</span>
    </span>
  );
}

export default function Campaigns() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['campaigns'],
    queryFn: listCampaigns,
  });

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'paused' | 'draft'>('all');
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [threadEmails, setThreadEmails] = useState(false);

  const [dupSource, setDupSource] = useState<Campaign | null>(null);
  const [dupName, setDupName] = useState('');
  const [dupCopyRecipients, setDupCopyRecipients] = useState(false);

  const create = useMutation({
    mutationFn: createCampaign,
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      setOpen(false);
      setName('');
      setThreadEmails(false);
      navigate(`/campaigns/${res.id}`);
    },
  });

  const duplicate = useMutation({
    mutationFn: (vars: { id: number; name: string; copy_recipients: boolean }) =>
      duplicateCampaign(vars.id, {
        name: vars.name,
        copy_recipients: vars.copy_recipients,
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      setDupSource(null);
      setDupName('');
      setDupCopyRecipients(false);
      navigate(`/campaigns/${res.id}`);
    },
  });

  const remove = useMutation({
    mutationFn: (id: number) => deleteCampaign(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
    },
  });

  const filtered = useMemo(() => {
    const list = data || [];
    const q = search.trim().toLowerCase();
    return list.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (q && !c.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [data, search, statusFilter]);

  const fmtPct = (v: number | undefined) =>
    v === undefined ? '0.0%' : `${(v * 100).toFixed(1)}%`;

  return (
    <div className="w-full flex-1 min-h-full flex flex-col gap-2.5 pb-0 animate-enter">
      {/* Header */}
      <div className="bg-white border border-slate-200/90 rounded-xl px-4 py-2.5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shrink-0">
        <div>
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">
            Campaigns
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Manage multi-step sequences and single-shot mail merge batches
          </p>
        </div>
        <button
          onClick={() => setOpen(true)}
          className="px-3.5 py-2 bg-slate-900 text-white text-xs font-semibold rounded-lg hover:bg-slate-800 shadow-xs transition-colors cursor-pointer self-start sm:self-auto"
        >
          New Campaign
        </button>
      </div>

      {/* Filter Bar */}
      <div className="bg-white border border-slate-200/90 rounded-xl p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-2xs shrink-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          {(['all', 'active', 'paused', 'draft'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1 rounded-lg text-xs font-medium capitalize transition-colors cursor-pointer ${
                statusFilter === st
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
              }`}
            >
              {st}
            </button>
          ))}
        </div>

        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter campaigns by name..."
          className="w-full sm:w-64 px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-[#0b57d0]"
        />
      </div>

      {isLoading ? (
        <div className="surface-card bg-white border border-slate-200/90 rounded-xl flex-1 flex items-center justify-center gap-2 text-sm text-slate-500 p-8">
          <Spinner /> Loading campaigns...
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState
          title="No campaigns match"
          description="Create a new campaign or adjust your active filters."
          action={
            <button
              onClick={() => setOpen(true)}
              className="px-4 py-2 bg-slate-900 text-white text-xs font-semibold rounded-lg hover:bg-slate-800 shadow-xs transition-colors cursor-pointer"
            >
              New Campaign
            </button>
          }
        />
      ) : (
        <div className="surface-card bg-white border border-slate-200/90 rounded-xl overflow-hidden flex-1 min-h-[360px] flex flex-col">
          {/* Desktop Table */}
          <div className="hidden md:block flex-1 min-h-0 overflow-auto">
            <table className="min-w-full text-xs sm:text-sm">
              <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    Name
                  </th>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    Status
                  </th>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    Recipients
                  </th>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    Sent
                  </th>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    Open Rate
                  </th>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    Click Rate
                  </th>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    Reply Rate
                  </th>
                  <th className="px-4 py-3 text-right text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((c) => (
                  <tr
                    key={c.id}
                    className="hover:bg-slate-50/80 cursor-pointer transition-colors"
                    onClick={() => navigate(`/campaigns/${c.id}`)}
                  >
                    <td className="px-4 py-3 font-semibold text-slate-900">
                      <div>{c.name}</div>
                      {c.created_at && (
                        <div className="text-[11px] font-normal text-slate-400">
                          {formatDate(c.created_at)}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={c.status} />
                    </td>
                    <td className="px-4 py-3 text-slate-700 tabular-nums">
                      {c.summary?.recipients ?? 0}
                    </td>
                    <td className="px-4 py-3 text-slate-700 tabular-nums">
                      {c.summary?.sent ?? 0}
                    </td>
                    <td className="px-4 py-3 text-emerald-700 font-medium tabular-nums">
                      {fmtPct(c.summary?.open_rate)}
                    </td>
                    <td className="px-4 py-3 text-slate-700 tabular-nums">
                      {fmtPct(c.summary?.click_rate)}
                    </td>
                    <td className="px-4 py-3 text-amber-700 font-medium tabular-nums">
                      {fmtPct(c.summary?.reply_rate)}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDupSource(c);
                          setDupName(`${c.name} (copy)`);
                          setDupCopyRecipients(false);
                        }}
                        className="text-slate-600 hover:text-slate-900 text-xs font-medium mr-3 cursor-pointer"
                      >
                        Duplicate
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/campaigns/${c.id}`);
                        }}
                        className="text-[#0b57d0] hover:underline text-xs font-semibold mr-3 cursor-pointer"
                      >
                        Report
                      </button>
                      <button
                        type="button"
                        disabled={remove.isPending}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (window.confirm(`Delete campaign "${c.name}"? This cannot be undone.`)) {
                            remove.mutate(c.id);
                          }
                        }}
                        className="text-rose-600 hover:text-rose-800 text-xs font-semibold disabled:opacity-50 cursor-pointer"
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile Stacked Cards */}
          <div className="md:hidden flex-1 min-h-0 overflow-y-auto divide-y divide-slate-100">
            {filtered.map((c) => (
              <div
                key={c.id}
                onClick={() => navigate(`/campaigns/${c.id}`)}
                className="p-3.5 space-y-2.5 hover:bg-slate-50 cursor-pointer"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">{c.name}</div>
                    {c.created_at && (
                      <div className="text-[11px] text-slate-400">{formatDate(c.created_at)}</div>
                    )}
                  </div>
                  <StatusBadge status={c.status} />
                </div>

                <div className="grid grid-cols-3 gap-2 text-xs bg-slate-50 rounded-lg p-2.5">
                  <div>
                    <div className="text-[10px] text-slate-400 uppercase">Sent</div>
                    <div className="font-bold text-slate-900">
                      {c.summary?.sent ?? 0}/{c.summary?.recipients ?? 0}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400 uppercase">Open Rate</div>
                    <div className="font-bold text-emerald-700">
                      {fmtPct(c.summary?.open_rate)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400 uppercase">Reply Rate</div>
                    <div className="font-bold text-amber-700">
                      {fmtPct(c.summary?.reply_rate)}
                    </div>
                  </div>
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    disabled={remove.isPending}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (window.confirm(`Delete campaign "${c.name}"? This cannot be undone.`)) {
                        remove.mutate(c.id);
                      }
                    }}
                    className="text-rose-600 hover:text-rose-800 text-xs font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-auto px-4 py-2.5 border-t border-slate-100 bg-slate-50/60 text-xs text-slate-500 flex items-center justify-between shrink-0">
            <span>
              Showing <strong className="text-slate-800">{filtered.length}</strong> campaign
              {filtered.length === 1 ? '' : 's'}
            </span>
            <span className="text-[11px] text-slate-400">Click any row for full delivery report</span>
          </div>
        </div>
      )}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="New Campaign"
        footer={
          <>
            <button
              onClick={() => setOpen(false)}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              onClick={() =>
                name.trim() &&
                create.mutate({ name: name.trim(), thread_emails: threadEmails })
              }
              disabled={!name.trim() || create.isPending}
              className="px-4 py-1.5 text-xs font-semibold text-white bg-[#0b57d0] rounded-lg hover:bg-[#0842a0] disabled:opacity-60 cursor-pointer"
            >
              Create Campaign
            </button>
          </>
        }
      >
        <label className="block text-xs font-semibold text-slate-700 mb-1">
          Campaign Name
        </label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
          className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:border-[#0b57d0]"
          placeholder="e.g. Spring Corporate Outreach"
        />
        <label className="flex items-start gap-2.5 mt-4 text-xs text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={threadEmails}
            onChange={(e) => setThreadEmails(e.target.checked)}
            className="mt-0.5 rounded border-slate-300"
          />
          <span>
            <strong className="font-semibold text-slate-900">Thread follow-up emails</strong>
            <span className="block text-slate-500 mt-0.5">
              Send follow-up sequence steps as replies in the same conversation thread.
            </span>
          </span>
        </label>
      </Modal>

      <Modal
        open={!!dupSource}
        onClose={() => setDupSource(null)}
        title={dupSource ? `Duplicate "${dupSource.name}"` : 'Duplicate Campaign'}
        footer={
          <>
            <button
              onClick={() => setDupSource(null)}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              onClick={() => {
                if (!dupSource || !dupName.trim()) return;
                duplicate.mutate({
                  id: dupSource.id,
                  name: dupName.trim(),
                  copy_recipients: dupCopyRecipients,
                });
              }}
              disabled={!dupSource || !dupName.trim() || duplicate.isPending}
              className="px-4 py-1.5 text-xs font-semibold text-white bg-[#0b57d0] rounded-lg hover:bg-[#0842a0] disabled:opacity-60 cursor-pointer"
            >
              {duplicate.isPending ? 'Duplicating...' : 'Duplicate'}
            </button>
          </>
        }
      >
        <label className="block text-xs font-semibold text-slate-700 mb-1">
          New campaign name
        </label>
        <input
          type="text"
          value={dupName}
          onChange={(e) => setDupName(e.target.value)}
          autoFocus
          className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:border-[#0b57d0]"
        />
        <p className="text-xs text-slate-500 mt-2">
          Sequence steps are copied automatically and the duplicate starts in draft mode.
        </p>
        <label className="flex items-start gap-2.5 mt-4 text-xs text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={dupCopyRecipients}
            onChange={(e) => setDupCopyRecipients(e.target.checked)}
            className="mt-0.5 rounded"
          />
          <span>
            <strong className="font-semibold text-slate-900">Also copy recipients</strong>
            <span className="block text-slate-500 mt-0.5">
              Enroll every active contact from the source campaign into the new campaign.
            </span>
          </span>
        </label>
      </Modal>
    </div>
  );
}
