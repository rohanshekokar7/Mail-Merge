import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router-dom';
import { getContact, getContactTimeline, patchContact } from '../api';
import StageBadge from '../components/StageBadge';
import Spinner from '../components/Spinner';
import type { EventType, Stage } from '../types';
import { STAGES } from '../types';
import { formatDateTime } from '../utils/date';

const EVENT_LABEL: Record<EventType, { label: string; dot: string }> = {
  sent: { label: 'Sent', dot: 'bg-[#0b57d0]' },
  opened: { label: 'Seen', dot: 'bg-emerald-500' },
  clicked: { label: 'Clicked', dot: 'bg-indigo-500' },
  replied: { label: 'Replied', dot: 'bg-amber-500' },
  bounced: { label: 'Failed', dot: 'bg-rose-600' },
  unsubscribed: { label: 'Unsubscribed', dot: 'bg-rose-500' },
  stage_change: { label: 'Stage Updated', dot: 'bg-slate-500' },
};

function ContactFieldsCard({
  contactId,
  initialName,
  initialSource,
}: {
  contactId: number;
  initialName: string;
  initialSource: string;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(initialName);
  const [source, setSource] = useState(initialSource);

  useEffect(() => {
    setName(initialName);
    setSource(initialSource);
  }, [initialName, initialSource]);

  const mut = useMutation({
    mutationFn: () =>
      patchContact(contactId, { name: name.trim(), source: source.trim() }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contact', contactId] });
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
    },
  });

  const dirty = name !== initialName || source !== initialSource;

  return (
    <div className="surface-card bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5">
      <h2 className="text-sm font-semibold text-slate-900 mb-3">Contact Details</h2>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Name</label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:border-[#0b57d0]"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Source</label>
          <input
            type="text"
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder="e.g. mail_merge, google_sheet, referral"
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:border-[#0b57d0]"
          />
        </div>
      </div>
      <div className="mt-3.5 flex items-center gap-3">
        <button
          onClick={() => mut.mutate()}
          disabled={!dirty || mut.isPending}
          className="px-4 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
        >
          {mut.isPending ? 'Saving...' : dirty ? 'Save Changes' : 'Saved'}
        </button>
        {mut.isError ? (
          <span className="text-xs text-rose-700">Save failed.</span>
        ) : null}
      </div>
    </div>
  );
}

export default function ContactDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const contactId = Number(id);
  const queryClient = useQueryClient();

  const { data: contact, isLoading } = useQuery({
    queryKey: ['contact', contactId],
    queryFn: () => getContact(contactId),
    enabled: Number.isFinite(contactId),
  });

  const { data: timeline } = useQuery({
    queryKey: ['contact-timeline', contactId],
    queryFn: () => getContactTimeline(contactId),
    enabled: Number.isFinite(contactId),
  });

  const mut = useMutation({
    mutationFn: (stage: Stage) => patchContact(contactId, { stage }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contact', contactId] });
      queryClient.invalidateQueries({ queryKey: ['contact-timeline', contactId] });
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
    },
  });

  if (isLoading || !contact) {
    return (
      <div className="surface-card bg-white border border-slate-200/90 rounded-xl flex-1 flex items-center justify-center gap-2 text-sm text-slate-500 py-8">
        <Spinner /> Loading contact...
      </div>
    );
  }

  const customFields = contact.custom_fields || {};

  const stageBtnClass = (s: Stage) => {
    const emphasized = s === 'interested' || s === 'registered' || s === 'lost';
    const base =
      'px-3 py-1.5 rounded-lg text-xs font-semibold border capitalize transition-colors cursor-pointer';
    if (contact.stage === s) {
      return `${base} bg-slate-900 text-white border-slate-900 shadow-xs`;
    }
    if (emphasized) {
      return `${base} bg-amber-50/80 text-amber-800 border-amber-200 hover:bg-amber-100`;
    }
    return `${base} bg-white text-slate-700 border-slate-200 hover:bg-slate-50`;
  };

  return (
    <div className="w-full flex-1 min-h-full flex flex-col gap-2.5 pb-0 animate-enter">
      <div className="bg-white border border-slate-200/90 rounded-xl px-4 py-2.5 shadow-sm shrink-0">
        <button
          type="button"
          onClick={() => navigate('/contacts')}
          className="text-xs font-medium text-slate-500 hover:text-slate-900 mb-1 inline-flex items-center gap-1 cursor-pointer"
        >
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
          </svg>
          <span>Back to Contacts</span>
        </button>
        <div className="flex items-center gap-2.5 flex-wrap">
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">
            {contact.name || contact.email}
          </h1>
          <StageBadge stage={contact.stage} />
          {contact.unsubscribed ? (
            <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium bg-rose-50 text-rose-700 border border-rose-200">
              Unsubscribed
            </span>
          ) : null}
        </div>
        <div className="text-xs text-slate-500 mt-0.5">{contact.email}</div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 shrink-0">
        <ContactFieldsCard
          contactId={contactId}
          initialName={contact.name || ''}
          initialSource={contact.source || ''}
        />

        <div className="surface-card bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5">
          <h2 className="text-sm font-semibold text-slate-900 mb-1">CRM Stage Pipeline</h2>
          <p className="text-xs text-slate-500 mb-3">
            Update this contact&apos;s outreach stage manually
          </p>
          <div className="flex flex-wrap gap-2">
            {STAGES.map((s) => (
              <button
                key={s}
                onClick={() => mut.mutate(s)}
                disabled={mut.isPending}
                className={stageBtnClass(s)}
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 shrink-0">
        <div className="surface-card bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5 flex flex-col">
          <h2 className="text-sm font-semibold text-slate-900 mb-3 shrink-0">
            Merge Variables &amp; Custom Fields
          </h2>
          {Object.keys(customFields).length === 0 ? (
            <div className="text-xs text-slate-500">No custom fields stored.</div>
          ) : (
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-52 overflow-y-auto pr-1">
              {Object.entries(customFields).map(([k, v]) => (
                <div key={k} className="bg-slate-50/70 border border-slate-200/70 rounded-lg p-2.5">
                  <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    {k}
                  </dt>
                  <dd className="text-xs font-medium text-slate-900 mt-0.5 break-words">
                    {String(v)}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>

        <div className="surface-card bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5 flex flex-col">
          <h2 className="text-sm font-semibold text-slate-900 mb-3 shrink-0">
            Campaign Enrollments
          </h2>
          {!timeline?.enrollments?.length ? (
            <div className="text-xs text-slate-500">Not enrolled in any campaigns yet.</div>
          ) : (
            <ul className="space-y-2 max-h-52 overflow-y-auto pr-1">
              {timeline.enrollments.map((e) => (
                <li
                  key={e.id}
                  onClick={() => navigate(`/campaigns/${e.campaign_id}`)}
                  className="flex items-center justify-between border border-slate-200/80 hover:bg-slate-50 rounded-lg px-3 py-2 text-xs cursor-pointer transition-colors"
                >
                  <span className="font-semibold text-slate-900">
                    {e.campaign_name || `Campaign #${e.campaign_id}`}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 capitalize font-medium">
                    {e.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="surface-card bg-white border border-slate-200/90 rounded-xl p-4 sm:p-5 flex-1 min-h-[220px] flex flex-col">
        <h2 className="text-sm font-semibold text-slate-900 mb-3 shrink-0">Engagement Timeline</h2>
        {!timeline?.events?.length ? (
          <div className="flex-1 flex items-center justify-center text-xs text-slate-500 py-6">
            No delivery or engagement events recorded yet.
          </div>
        ) : (
          <ol className="space-y-3 flex-1 min-h-0 max-h-[380px] overflow-y-auto pr-1">
            {timeline.events.map((ev) => {
              const info = EVENT_LABEL[ev.type] || {
                label: ev.type,
                dot: 'bg-slate-400',
              };
              return (
                <li key={ev.id} className="flex items-start gap-3">
                  <span
                    className={`mt-1 inline-block w-2 h-2 rounded-full shrink-0 ${info.dot}`}
                    aria-hidden="true"
                  />
                  <div className="flex-1">
                    <div className="text-xs sm:text-sm text-slate-900 flex items-center gap-2 flex-wrap">
                      <span className="font-semibold">{info.label}</span>
                      {ev.campaign_id ? (
                        <span className="text-xs text-slate-500">Campaign #{ev.campaign_id}</span>
                      ) : null}
                    </div>
                    <div className="text-xs text-slate-500">{formatDateTime(ev.created_at)}</div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}
