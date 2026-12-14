import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  createContact,
  deleteContact,
  enrollCampaign,
  listCampaigns,
  listContacts,
  listSources,
  patchContact,
} from '../api';
import Modal from '../components/Modal';
import StageBadge from '../components/StageBadge';
import Spinner from '../components/Spinner';
import EmptyState from '../components/EmptyState';
import type { Stage } from '../types';
import { STAGES } from '../types';
import { formatDate } from '../utils/date';

export default function Contacts() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [stage, setStage] = useState<Stage | ''>('');
  const [source, setSource] = useState<string>('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [addOpen, setAddOpen] = useState(false);
  const [enrollOpen, setEnrollOpen] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ['contacts', { stage, source, search, page }],
    queryFn: () => listContacts({ stage, source, search, page }),
  });

  const { data: sources } = useQuery({
    queryKey: ['contact-sources'],
    queryFn: listSources,
  });

  const { data: campaigns } = useQuery({
    queryKey: ['campaigns'],
    queryFn: listCampaigns,
  });

  const del = useMutation({
    mutationFn: (id: number) => deleteContact(id),
    onSuccess: (_d, id) => {
      setSelected((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
    },
  });

  const unsubscribe = useMutation({
    mutationFn: (id: number) => patchContact(id, { unsubscribed: true }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['contacts'] }),
  });

  const resubscribe = useMutation({
    mutationFn: (id: number) => patchContact(id, { unsubscribed: false }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['contacts'] }),
  });

  const toggle = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allChecked =
    !!data?.items?.length && data.items.every((c) => selected.has(c.id));
  const toggleAll = () => {
    if (!data?.items) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (allChecked) {
        data.items.forEach((c) => next.delete(c.id));
      } else {
        data.items.forEach((c) => next.add(c.id));
      }
      return next;
    });
  };

  return (
    <div className="w-full flex-1 min-h-full flex flex-col gap-2.5 pb-0 animate-enter">
      <div className="bg-white border border-slate-200/90 rounded-xl px-4 py-2.5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shrink-0">
        <div>
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">
            CRM Contacts
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Directory of recipients imported from CSVs, Google Sheets, and manual outreach
          </p>
        </div>
        <button
          onClick={() => setAddOpen(true)}
          className="px-3.5 py-2 bg-slate-900 text-white text-xs font-semibold rounded-lg hover:bg-slate-800 shadow-xs transition-colors cursor-pointer self-start sm:self-auto"
        >
          Add Contact
        </button>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200/90 rounded-xl p-2.5 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shadow-2xs shrink-0">
        <select
          value={stage}
          onChange={(e) => {
            setStage(e.target.value as Stage | '');
            setPage(1);
          }}
          className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs bg-slate-50/80 text-slate-800 capitalize focus:bg-white focus:outline-none focus:border-[#0b57d0]"
        >
          <option value="">All stages</option>
          {STAGES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>

        {sources && sources.length > 0 && (
          <select
            value={source}
            onChange={(e) => {
              setSource(e.target.value);
              setPage(1);
            }}
            className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs bg-slate-50/80 text-slate-800 focus:bg-white focus:outline-none focus:border-[#0b57d0]"
          >
            <option value="">All sources</option>
            {sources.map((src) => (
              <option key={src} value={src}>
                {src}
              </option>
            ))}
          </select>
        )}

        <input
          type="search"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          placeholder="Search by email address or contact name..."
          className="flex-1 px-3 py-1.5 border border-slate-200 rounded-lg text-xs bg-slate-50/80 focus:bg-white focus:outline-none focus:border-[#0b57d0]"
        />
      </div>

      {selected.size > 0 ? (
        <div className="bg-blue-50/80 border border-blue-200 rounded-xl px-4 py-2 flex items-center justify-between gap-2 flex-wrap shrink-0">
          <div className="text-xs font-semibold text-[#0b57d0]">
            {selected.size} contact{selected.size === 1 ? '' : 's'} selected
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => setEnrollOpen(true)}
              className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0b57d0] rounded-lg hover:bg-[#0842a0] cursor-pointer"
            >
              Enroll in campaign
            </button>
            <button
              onClick={() => setSelected(new Set())}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
            >
              Clear
            </button>
          </div>
        </div>
      ) : null}

      {isLoading ? (
        <div className="surface-card bg-white border border-slate-200/90 rounded-xl flex-1 flex items-center justify-center gap-2 text-sm text-slate-500 p-8">
          <Spinner /> Loading contacts...
        </div>
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          title="No contacts found"
          description="Try adjusting your stage/search filters or add a new contact."
        />
      ) : (
        <div className="surface-card bg-white border border-slate-200/90 rounded-xl overflow-hidden flex-1 min-h-[360px] flex flex-col">
          {/* Desktop Table */}
          <div className="hidden md:block flex-1 min-h-0 overflow-auto">
            <table className="min-w-full text-xs sm:text-sm">
              <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 text-left w-10">
                    <input type="checkbox" checked={allChecked} onChange={toggleAll} />
                  </th>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Email
                  </th>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Name
                  </th>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Stage
                  </th>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Source
                  </th>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Added
                  </th>
                  <th className="px-4 py-3 text-right text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((c) => (
                  <tr
                    key={c.id}
                    className="hover:bg-slate-50/80 cursor-pointer transition-colors"
                    onClick={() => navigate(`/contacts/${c.id}`)}
                  >
                    <td
                      className="px-4 py-2.5"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggle(c.id);
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selected.has(c.id)}
                        onChange={() => toggle(c.id)}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </td>
                    <td className="px-4 py-2.5 font-semibold text-slate-900">
                      <span>{c.email}</span>
                      {c.unsubscribed ? (
                        <span className="ml-2 px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 text-[10px] uppercase font-semibold">
                          Opted Out
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{c.name || '-'}</td>
                    <td className="px-4 py-2.5">
                      <StageBadge stage={c.stage} />
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">{c.source || '-'}</td>
                    <td className="px-4 py-2.5 text-slate-500">{formatDate(c.created_at)}</td>
                    <td
                      className="px-4 py-2.5 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {!c.unsubscribed ? (
                        <button
                          onClick={() => {
                            if (
                              window.confirm(
                                `Mark ${c.email} as unsubscribed? Active campaigns for this contact will stop.`,
                              )
                            ) {
                              unsubscribe.mutate(c.id);
                            }
                          }}
                          disabled={unsubscribe.isPending}
                          className="text-slate-600 hover:text-rose-700 text-xs font-medium disabled:opacity-50 mr-3 cursor-pointer"
                        >
                          Unsubscribe
                        </button>
                      ) : (
                        <button
                          onClick={() => {
                            if (window.confirm(`Re-subscribe ${c.email}?`)) {
                              resubscribe.mutate(c.id);
                            }
                          }}
                          disabled={resubscribe.isPending}
                          className="text-emerald-700 hover:text-emerald-800 text-xs font-medium disabled:opacity-50 mr-3 cursor-pointer"
                        >
                          Re-subscribe
                        </button>
                      )}
                      <button
                        onClick={() => {
                          if (window.confirm(`Delete ${c.email}?`)) {
                            del.mutate(c.id);
                          }
                        }}
                        disabled={del.isPending}
                        className="text-rose-600 hover:text-rose-800 text-xs font-medium disabled:opacity-50 cursor-pointer"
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
            {data.items.map((c) => (
              <div
                key={c.id}
                onClick={() => navigate(`/contacts/${c.id}`)}
                className="p-3.5 space-y-2 hover:bg-slate-50 cursor-pointer"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 truncate">
                      {c.name || c.email}
                    </div>
                    {c.name && (
                      <div className="text-[11px] text-slate-500 truncate">{c.email}</div>
                    )}
                  </div>
                  <StageBadge stage={c.stage} />
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>{c.source || 'Direct'}</span>
                  <span>{formatDate(c.created_at)}</span>
                </div>
              </div>
            ))}
          </div>

          <PaginationBar
            page={page}
            setPage={setPage}
            shown={data.items.length}
            total={data.total}
            limit={50}
          />
        </div>
      )}

      <AddContactModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onSaved={() => queryClient.invalidateQueries({ queryKey: ['contacts'] })}
      />

      <EnrollModal
        open={enrollOpen}
        onClose={() => setEnrollOpen(false)}
        contactIds={Array.from(selected)}
        campaigns={(campaigns || []).map((c) => ({ id: c.id, name: c.name }))}
        onDone={() => {
          setEnrollOpen(false);
          setSelected(new Set());
        }}
      />
    </div>
  );
}

function PaginationBar({
  page,
  setPage,
  shown,
  total,
  limit,
}: {
  page: number;
  setPage: (p: number) => void;
  shown: number;
  total: number;
  limit: number;
}) {
  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <div className="mt-auto shrink-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-2.5 border-t border-slate-100 text-xs text-slate-600 bg-slate-50/70">
      <div>
        Showing <strong className="text-slate-900">{shown}</strong> of{' '}
        <strong className="text-slate-900">{total}</strong>
      </div>
      <div className="flex items-center gap-2">
        <button
          onClick={() => setPage(Math.max(1, page - 1))}
          disabled={page <= 1}
          className="px-3 py-1 bg-white border border-slate-200 rounded-lg disabled:opacity-40 cursor-pointer"
        >
          Previous
        </button>
        <span className="px-2 py-1 tabular-nums">
          Page {page} of {totalPages}
        </span>
        <button
          onClick={() => setPage(Math.min(totalPages, page + 1))}
          disabled={page >= totalPages}
          className="px-3 py-1 bg-white border border-slate-200 rounded-lg disabled:opacity-40 cursor-pointer"
        >
          Next
        </button>
      </div>
    </div>
  );
}

function AddContactModal({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const mut = useMutation({
    mutationFn: () =>
      createContact({ email: email.trim(), name: name.trim() || undefined }),
    onMutate: () => setError(null),
    onSuccess: () => {
      onSaved();
      onClose();
      setEmail('');
      setName('');
    },
    onError: (err: unknown) => {
      let msg = 'Failed to add contact';
      if (err && typeof err === 'object' && 'response' in err) {
        const r = (err as { response?: { data?: { detail?: unknown } } }).response;
        const detail = r?.data?.detail;
        if (typeof detail === 'string') msg = detail;
      } else if (err instanceof Error) {
        msg = err.message;
      }
      setError(msg);
    },
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add Contact"
      footer={
        <>
          <button
            onClick={onClose}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            onClick={() => email.trim() && mut.mutate()}
            disabled={!email.trim() || mut.isPending}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-[#0b57d0] rounded-lg hover:bg-[#0842a0] disabled:opacity-60 cursor-pointer"
          >
            Save Contact
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Email</label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="contact@company.com"
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:border-[#0b57d0]"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Name</label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Full Name"
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:border-[#0b57d0]"
          />
        </div>
        {error ? (
          <div className="bg-rose-50 border border-rose-200 text-rose-700 p-3 rounded-lg text-xs">
            {error}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

function EnrollModal({
  open,
  onClose,
  contactIds,
  campaigns,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  contactIds: number[];
  campaigns: { id: number; name: string }[];
  onDone: () => void;
}) {
  const [campaignId, setCampaignId] = useState<number | ''>('');
  const mut = useMutation({
    mutationFn: () => enrollCampaign(Number(campaignId), { contact_ids: contactIds }),
    onSuccess: onDone,
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Enroll in Campaign"
      footer={
        <>
          <button
            onClick={onClose}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            onClick={() => campaignId && mut.mutate()}
            disabled={!campaignId || mut.isPending}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-[#0b57d0] rounded-lg hover:bg-[#0842a0] disabled:opacity-60 cursor-pointer"
          >
            Enroll {contactIds.length}
          </button>
        </>
      }
    >
      <label className="block text-xs font-semibold text-slate-700 mb-1">Campaign</label>
      <select
        value={campaignId}
        onChange={(e) => setCampaignId(e.target.value ? Number(e.target.value) : '')}
        className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:border-[#0b57d0]"
      >
        <option value="">Select campaign</option>
        {campaigns.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </Modal>
  );
}
