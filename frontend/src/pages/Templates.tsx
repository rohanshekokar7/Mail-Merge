import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  createTemplate,
  deleteTemplate,
  duplicateTemplate,
  listContacts,
  listTemplates,
  previewTemplate,
  semanticWorkspaceSearch,
  updateTemplate,
} from '../api';
import Modal from '../components/Modal';
import Spinner from '../components/Spinner';
import EmptyState from '../components/EmptyState';
import { useAuth } from '../context/AuthContext';
import type { MailMergeFollowUpStep, Template, TemplateFormat } from '../types';

export const PORTFOLIO_CATEGORIES = [
  'CnA (Competitions & Associations)',
  'SnA (Startups & Alumni Relations)',
  'Events',
  'CMR',
  'SMM',
  'Web',
  'DnCD',
  'FnL',
  'PR',
] as const;

export default function Templates() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const { data: templates, isLoading } = useQuery({
    queryKey: ['templates'],
    queryFn: listTemplates,
  });

  const { data: contacts } = useQuery({
    queryKey: ['contacts', { page: 1, search: '', stage: '' }],
    queryFn: () => listContacts({ page: 1 }),
  });

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [previewStep, setPreviewStep] = useState<number>(0);
  const [contactId, setContactId] = useState<number | ''>('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [addOpen, setAddOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);

  // Support deep-linking from Global Semantic RAG Search (?select=<id>)
  useEffect(() => {
    const sel = searchParams.get('select');
    if (sel && templates && templates.length > 0) {
      const targetId = Number(sel);
      const found = templates.find((t) => t.id === targetId);
      if (found) {
        setSelectedCategory('All');
        setSelectedId(found.id);
        setPreviewStep(0);
      }
      const next = new URLSearchParams(searchParams);
      next.delete('select');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, templates, setSearchParams]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [search]);

  const { data: semanticResults } = useQuery({
    queryKey: ['templates-semantic-rag', debouncedSearch],
    queryFn: () =>
      semanticWorkspaceSearch({
        q: debouncedSearch,
        types: 'template',
        limit: 30,
      }),
    enabled: debouncedSearch.length >= 2,
    staleTime: 10_000,
  });

  const availableCategories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of templates || []) {
      const cat = t.category || 'Events';
      counts.set(cat, (counts.get(cat) || 0) + 1);
    }
    const ordered: Array<{ name: string; count: number }> = [
      { name: 'All', count: (templates || []).length },
    ];
    for (const preset of PORTFOLIO_CATEGORIES) {
      ordered.push({ name: preset, count: counts.get(preset) || 0 });
      counts.delete(preset);
    }
    for (const [cat, cnt] of counts.entries()) {
      if (cnt > 0) ordered.push({ name: cat, count: cnt });
    }
    return ordered;
  }, [templates]);

  const filteredTemplates = useMemo(() => {
    const list = templates || [];
    const byCat = list.filter(
      (t) => selectedCategory === 'All' || (t.category || 'Events') === selectedCategory,
    );
    const q = search.trim().toLowerCase();
    if (!q) return byCat;

    const ragRank = new Map<number, number>();
    for (const item of semanticResults?.results || []) {
      if (item.entity_type === 'template') {
        ragRank.set(item.entity_id, item.score);
      }
    }

    const matched = byCat.filter((t) => {
      if (ragRank.has(t.id)) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.subject_template.toLowerCase().includes(q) ||
        (t.category || '').toLowerCase().includes(q)
      );
    });

    if (ragRank.size > 0) {
      return [...matched].sort(
        (a, b) => (ragRank.get(b.id) ?? 0) - (ragRank.get(a.id) ?? 0),
      );
    }
    return matched;
  }, [templates, search, selectedCategory, semanticResults]);

  const activeId =
    selectedId !== null && filteredTemplates.some((t) => t.id === selectedId)
      ? selectedId
      : filteredTemplates[0]
        ? filteredTemplates[0].id
        : null;

  const activeTemplate = useMemo(
    () => templates?.find((t) => t.id === activeId) ?? null,
    [templates, activeId],
  );

  const activeFollowUps = useMemo(
    () => (Array.isArray(activeTemplate?.follow_ups) ? activeTemplate!.follow_ups! : []),
    [activeTemplate],
  );

  const userPortfolios = useMemo(
    () =>
      (user?.portfolio || '')
        .split(/[,;/|]+/)
        .map((p) => p.trim())
        .filter(Boolean),
    [user?.portfolio],
  );

  const canModifyActiveTemplate = Boolean(
    activeTemplate &&
      (user?.role === 'admin' ||
        (user?.designation === 'senior_manager' &&
          activeTemplate.category &&
          userPortfolios.includes(activeTemplate.category))),
  );
  const allDynamicPortfolios = useMemo(() => {
    const set = new Set<string>(PORTFOLIO_CATEGORIES);
    for (const t of templates || []) {
      if (t.category) set.add(t.category);
    }
    for (const p of userPortfolios) set.add(p);
    return Array.from(set);
  }, [templates, userPortfolios]);

  const allowedPortfolios: string[] =
    user?.role === 'admin' || (user?.designation === 'student_advisor' && userPortfolios.length === 0)
      ? allDynamicPortfolios
      : userPortfolios;

  useEffect(() => {
    setPreviewStep(0);
  }, [activeId]);

  const safePreviewStep =
    previewStep > activeFollowUps.length ? 0 : previewStep;

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['templates'] });

  const { data: preview, isLoading: previewLoading } = useQuery({
    queryKey: [
      'template-preview',
      activeId,
      contactId,
      safePreviewStep,
      activeTemplate?.body,
      activeTemplate?.format,
      activeFollowUps.length,
    ],
    queryFn: () =>
      previewTemplate(
        activeId as number,
        contactId === '' ? undefined : Number(contactId),
        safePreviewStep,
      ),
    enabled: activeId !== null,
  });

  const del = useMutation({
    mutationFn: (id: number) => deleteTemplate(id),
    onSuccess: () => {
      setSelectedId(null);
      invalidate();
    },
  });

  const dup = useMutation({
    mutationFn: (vars: { id: number; name: string }) =>
      duplicateTemplate(vars.id, { name: vars.name }),
    onSuccess: (t) => {
      invalidate();
      setSelectedId(t.id);
    },
  });

  return (
    <div className="w-full flex-1 min-h-full flex flex-col gap-2.5 pb-0 animate-enter">
      <div className="bg-white border border-slate-200/90 rounded-xl px-4 py-2.5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shrink-0">
        <div>
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">
            E-Cell IIT Kharagpur Portfolio Outreach Sequences
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Generalized, self-contained mailers with embedded multi-step follow-up campaigns across CnA, SnA, and Events
          </p>
        </div>
        <button
          onClick={() => setAddOpen(true)}
          className="px-3.5 py-2 bg-slate-900 text-white text-xs font-semibold rounded-lg hover:bg-slate-800 shadow-xs transition-colors cursor-pointer self-start sm:self-auto"
        >
          New Portfolio Template
        </button>
      </div>

      {/* Portfolio Filter Pills */}
      {templates && templates.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 shrink-0">
          {availableCategories.map((cat) => {
            const isActive = selectedCategory === cat.name;
            return (
              <button
                key={cat.name}
                type="button"
                onClick={() => {
                  setSelectedCategory(cat.name);
                  setSelectedId(null);
                }}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer shrink-0 flex items-center gap-1.5 ${
                  isActive
                    ? 'bg-slate-900 text-white border-slate-900 shadow-2xs'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <span>{cat.name}</span>
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] tabular-nums ${
                    isActive ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {cat.count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {isLoading ? (
        <div className="surface-card bg-white border border-slate-200/90 rounded-xl flex-1 flex items-center justify-center gap-2 text-sm text-slate-500 p-8">
          <Spinner /> Loading portfolio sequences...
        </div>
      ) : !templates || templates.length === 0 ? (
        <EmptyState
          title="No portfolio templates yet"
          description="Create a portfolio template with embedded follow-up steps."
          action={
            <button
              onClick={() => setAddOpen(true)}
              className="px-4 py-2 bg-slate-900 text-white text-xs font-semibold rounded-lg hover:bg-slate-800 cursor-pointer"
            >
              New Portfolio Template
            </button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 flex-1 min-h-[440px] lg:h-[calc(100dvh-176px)]">
          <div className="surface-card bg-white border border-slate-200/90 rounded-xl overflow-hidden flex flex-col min-h-[280px] max-h-[55dvh] lg:max-h-none lg:h-full">
            <div className="p-3 border-b border-slate-200/80 space-y-2 shrink-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900">
                  Portfolio Sequences ({filteredTemplates.length})
                </span>
                {debouncedSearch.length >= 2 && semanticResults?.expanded_concepts?.length ? (
                  <span className="text-[10px] font-semibold text-[#0b57d0] bg-blue-50 px-1.5 py-0.5 rounded">
                    Semantic RAG
                  </span>
                ) : null}
              </div>
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Semantic search (e.g. shark tank, podcast, climate, alumni, empresario)..."
                className="w-full px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-[#0b57d0]"
              />
            </div>
            <ul className="divide-y divide-slate-100 overflow-y-auto flex-1 min-h-0">
              {filteredTemplates.map((t) => {
                const fuCount = Array.isArray(t.follow_ups) ? t.follow_ups.length : 0;
                const shortBadge = (t.category || 'Events').split('(')[0].trim();
                return (
                  <li key={t.id}>
                    <button
                      onClick={() => setSelectedId(t.id)}
                      className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                        activeId === t.id
                          ? 'bg-blue-50/70 border-l-2 border-l-[#0b57d0]'
                          : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-xs font-semibold text-slate-900 truncate">
                        {t.name}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-1.5 flex-wrap">
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-blue-50 text-[#0b57d0] text-[10px] font-semibold shrink-0">
                          {shortBadge}
                        </span>
                        {fuCount > 0 && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-semibold shrink-0">
                            +{fuCount} follow-up{fuCount > 1 ? 's' : ''}
                          </span>
                        )}
                        <span className="truncate">{t.subject_template}</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="lg:col-span-2 surface-card bg-white border border-slate-200/90 rounded-xl overflow-hidden flex flex-col min-h-[420px] lg:h-full">
            <div className="px-4 py-2.5 border-b border-slate-200/80 flex items-center justify-between gap-2 flex-wrap shrink-0">
              <div className="text-xs font-semibold text-slate-900 flex items-center gap-2">
                <span>Live Sequence Preview</span>
                {activeTemplate && (
                  <span className="text-[11px] font-medium text-slate-500">
                    ({1 + activeFollowUps.length}-step self-contained campaign)
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={contactId}
                  onChange={(e) =>
                    setContactId(e.target.value ? Number(e.target.value) : '')
                  }
                  className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0b57d0]"
                >
                  <option value="">Generalized fallback preview (no extra info)</option>
                  {(contacts?.items || []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name ? `${c.name} (${c.email})` : c.email}
                    </option>
                  ))}
                </select>
                {activeTemplate ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        try {
                          sessionStorage.setItem(
                            'mailmerge_preload_template',
                            JSON.stringify({
                              name: activeTemplate.name,
                              subject: activeTemplate.subject_template,
                              body: activeTemplate.body || '',
                              follow_ups: activeFollowUps,
                            }),
                          );
                        } catch {
                          // ignore storage errors
                        }
                        navigate('/');
                      }}
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0b57d0] hover:bg-[#0842a0] rounded-lg shadow-2xs cursor-pointer"
                    >
                      Use Sequence in Mail Merge
                    </button>
                    {canModifyActiveTemplate && (
                      <button
                        onClick={() => setEditOpen(true)}
                        className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                      >
                        Edit
                      </button>
                    )}
                    <button
                      onClick={() => {
                        const suggested = `${activeTemplate.name} (copy)`;
                        const name = window.prompt('New template name:', suggested);
                        if (name && name.trim()) {
                          dup.mutate({ id: activeTemplate.id, name: name.trim() });
                        }
                      }}
                      disabled={dup.isPending}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                    >
                      Duplicate
                    </button>
                    {canModifyActiveTemplate && (
                      <button
                        onClick={() => {
                          if (window.confirm(`Delete template "${activeTemplate.name}"?`)) {
                            del.mutate(activeTemplate.id);
                          }
                        }}
                        className="px-2.5 py-1.5 text-xs font-medium text-rose-700 bg-white border border-rose-200 rounded-lg hover:bg-rose-50 cursor-pointer"
                      >
                        Delete
                      </button>
                    )}
                  </>
                ) : null}
              </div>
            </div>

            {/* Embedded Campaign Sequence Step Switcher */}
            {activeTemplate && (
              <div className="px-4 py-2 bg-slate-50/90 border-b border-slate-200/80 flex items-center gap-1.5 overflow-x-auto shrink-0">
                <button
                  type="button"
                  onClick={() => setPreviewStep(0)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
                    safePreviewStep === 0
                      ? 'bg-slate-900 text-white shadow-2xs'
                      : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Step 1: Initial Mailer
                </button>
                {activeFollowUps.map((fu, idx) => {
                  const stepNum = idx + 1;
                  const isSel = safePreviewStep === stepNum;
                  return (
                    <button
                      key={`preview-fu-${idx}`}
                      type="button"
                      onClick={() => setPreviewStep(stepNum)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
                        isSel
                          ? 'bg-[#0b57d0] text-white shadow-2xs'
                          : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      Follow-Up {stepNum} (+{fu.delay_days}d if{' '}
                      {fu.condition === 'not_opened' ? 'Unopened' : 'No Reply'})
                    </button>
                  );
                })}
              </div>
            )}

            {activeId === null ? (
              <div className="flex-1 flex items-center justify-center p-8 text-xs text-slate-500 text-center">
                Select a portfolio sequence to inspect its initial mailer and embedded follow-ups.
              </div>
            ) : previewLoading ? (
              <div className="flex-1 flex items-center justify-center p-8 gap-2 text-xs text-slate-500">
                <Spinner /> Rendering preview...
              </div>
            ) : preview ? (
              <div className="flex-1 min-h-0 flex flex-col">
                <div className="px-4 py-2.5 border-b border-slate-100 bg-slate-50/70 shrink-0">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    {safePreviewStep === 0
                      ? 'Initial Mail Subject'
                      : `Follow-Up ${safePreviewStep} Subject`}
                  </div>
                  <div className="text-sm font-semibold text-slate-900 mt-0.5">
                    {preview.subject}
                  </div>
                </div>
                {preview.format === 'plaintext' ? (
                  <pre className="p-4 text-xs text-slate-800 whitespace-pre-wrap font-mono flex-1 min-h-[300px] overflow-auto">
                    {preview.html}
                  </pre>
                ) : (
                  <iframe
                    title="template-preview"
                    sandbox=""
                    srcDoc={preview.html}
                    className="w-full flex-1 min-h-[340px] border-0"
                  />
                )}
              </div>
            ) : (
              <div className="flex-1 flex items-center justify-center p-6 text-xs text-rose-600">
                Failed to render preview.
              </div>
            )}
          </div>
        </div>
      )}

      <TemplateEditorModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        allowedPortfolios={allowedPortfolios}
        onSaved={(t) => {
          invalidate();
          setSelectedId(t.id);
        }}
      />
      <TemplateEditorModal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        template={activeTemplate}
        allowedPortfolios={allowedPortfolios}
        onSaved={() => invalidate()}
      />
    </div>
  );
}

function TemplateEditorModal({
  open,
  onClose,
  onSaved,
  template,
  allowedPortfolios,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (t: Template) => void;
  template?: Template | null;
  allowedPortfolios: string[];
}) {
  const isEdit = !!template;
  const [name, setName] = useState('');
  const [category, setCategory] = useState<string>(PORTFOLIO_CATEGORIES[0]);
  const [subject, setSubject] = useState('');
  const [format, setFormat] = useState<TemplateFormat>('html');
  const [body, setBody] = useState('');
  const [followUps, setFollowUps] = useState<MailMergeFollowUpStep[]>([]);
  const [editorStepTab, setEditorStepTab] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (template) {
      setName(template.name);
      setCategory(template.category || PORTFOLIO_CATEGORIES[2]);
      setSubject(template.subject_template);
      setFormat(template.format);
      setBody(template.body || '');
      setFollowUps(
        Array.isArray(template.follow_ups)
          ? template.follow_ups.map((fu) => ({ ...fu }))
          : [],
      );
    } else {
      setName('');
      setCategory(allowedPortfolios[0] || PORTFOLIO_CATEGORIES[0]);
      setSubject('');
      setFormat('html');
      setBody('');
      setFollowUps([]);
    }
    setEditorStepTab(0);
    setError(null);
  }, [open, template, allowedPortfolios]);

  const mut = useMutation({
    mutationFn: async () => {
      setError(null);
      const cleanedFollowUps = followUps.filter((f) => (f.body_template || '').trim());
      if (isEdit && template) {
        return updateTemplate(template.id, {
          name: name.trim(),
          category,
          subject_template: subject.trim(),
          body,
          format,
          follow_ups: cleanedFollowUps,
        });
      }
      return createTemplate({
        name: name.trim(),
        category,
        subject_template: subject.trim(),
        body,
        format,
        follow_ups: cleanedFollowUps,
      });
    },
    onSuccess: (t) => {
      onSaved(t);
      onClose();
    },
    onError: (err: unknown) => {
      let msg = 'Save failed';
      if (err && typeof err === 'object' && 'response' in err) {
        const r = (err as { response?: { data?: { detail?: unknown } } }).response;
        const detail = r?.data?.detail;
        if (typeof detail === 'string') msg = detail;
      }
      setError(msg);
    },
  });

  const valid = name.trim() && subject.trim() && body.trim();
  const activeEditorFu =
    editorStepTab > 0 && editorStepTab <= followUps.length
      ? followUps[editorStepTab - 1]
      : null;

  return (
    <Modal
      open={open}
      size="xl"
      onClose={onClose}
      title={isEdit ? 'Edit Portfolio Sequence Template' : 'New Portfolio Sequence Template'}
      footer={
        <>
          <button
            onClick={onClose}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            onClick={() => valid && mut.mutate()}
            disabled={!valid || mut.isPending}
            className="px-4 py-1.5 text-xs font-semibold text-white bg-[#0b57d0] rounded-lg hover:bg-[#0842a0] disabled:opacity-60 cursor-pointer"
          >
            {mut.isPending ? 'Saving...' : 'Save Sequence Template'}
          </button>
        </>
      }
    >
      <div className="flex-1 min-h-0 flex flex-col gap-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Template Name
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Events: Custom Speaker or Partner Invitation"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:border-[#0b57d0]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Portfolio
            </label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              disabled={allowedPortfolios.length <= 1}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white disabled:bg-slate-100 disabled:text-slate-600 focus:outline-none focus:border-[#0b57d0]"
            >
              {(allowedPortfolios.length > 0 ? allowedPortfolios : [...PORTFOLIO_CATEGORIES]).map(
                (cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ),
              )}
            </select>
          </div>
        </div>

        {/* Step Tabs inside Editor */}
        <div className="flex items-center gap-1.5 overflow-x-auto py-1 border-y border-slate-200 shrink-0">
          <button
            type="button"
            onClick={() => setEditorStepTab(0)}
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer shrink-0 ${
              editorStepTab === 0
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            Step 1: Initial Mailer
          </button>
          {followUps.map((fu, idx) => {
            const tab = idx + 1;
            const isSel = editorStepTab === tab;
            return (
              <div
                key={`ed-fu-${idx}`}
                className={`inline-flex items-center rounded-lg text-xs font-semibold shrink-0 ${
                  isSel
                    ? 'bg-[#0b57d0] text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setEditorStepTab(tab)}
                  className="px-2.5 py-1 cursor-pointer"
                >
                  Follow-Up {tab} (+{fu.delay_days}d)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFollowUps((prev) => prev.filter((_, i) => i !== idx));
                    setEditorStepTab((cur) => (cur >= tab ? Math.max(0, cur - 1) : cur));
                  }}
                  className="pr-2 pl-0.5 py-1 cursor-pointer opacity-80 hover:opacity-100"
                  title="Remove follow-up"
                >
                  ×
                </button>
              </div>
            );
          })}
          {followUps.length < 9 && (
            <button
              type="button"
              onClick={() => {
                const nextLen = followUps.length + 1;
                setFollowUps((prev) => [
                  ...prev,
                  {
                    delay_days: 3,
                    condition: 'no_reply',
                    subject_template: subject ? `Re: ${subject}` : '',
                    body_template:
                      '<p>Hello {{ name | default("Sir/Ma\'am") }},</p>\n<p>Greetings from Entrepreneurship Cell, IIT Kharagpur! Following up gently on our previous email.</p>\n<p>Warm regards,<br/><strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>',
                  },
                ]);
                setEditorStepTab(nextLen);
              }}
              className="px-2.5 py-1 rounded-lg text-xs font-semibold text-[#0b57d0] bg-blue-50 hover:bg-blue-100 border border-blue-200 cursor-pointer shrink-0"
            >
              + Add Follow-Up Step
            </button>
          )}
        </div>

        {editorStepTab === 0 ? (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
              <div className="sm:col-span-3">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Initial Subject
                </label>
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="[E-Cell, IIT Kharagpur]: Invitation..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:border-[#0b57d0]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Format
                </label>
                <div className="flex gap-3 text-xs py-2">
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      checked={format === 'html'}
                      onChange={() => setFormat('html')}
                    />
                    HTML
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="radio"
                      checked={format === 'plaintext'}
                      onChange={() => setFormat('plaintext')}
                    />
                    Text
                  </label>
                </div>
              </div>
            </div>
            <div className="flex-1 min-h-0 flex flex-col">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Initial Mailer Body
              </label>
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={11}
                className="w-full flex-1 min-h-[210px] px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono focus:outline-none focus:border-[#0b57d0] resize-y"
              />
            </div>
          </>
        ) : activeEditorFu ? (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Delay (Days after prev step)
                </label>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={activeEditorFu.delay_days}
                  onChange={(e) => {
                    const days = Math.max(1, Math.min(60, Number(e.target.value) || 3));
                    setFollowUps((prev) =>
                      prev.map((it, i) =>
                        i === editorStepTab - 1 ? { ...it, delay_days: days } : it,
                      ),
                    );
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:border-[#0b57d0]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Trigger Condition
                </label>
                <select
                  value={activeEditorFu.condition || 'no_reply'}
                  onChange={(e) => {
                    const cond = e.target.value as 'no_reply' | 'not_opened';
                    setFollowUps((prev) =>
                      prev.map((it, i) =>
                        i === editorStepTab - 1 ? { ...it, condition: cond } : it,
                      ),
                    );
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:border-[#0b57d0]"
                >
                  <option value="no_reply">If No Reply</option>
                  <option value="not_opened">If Not Opened</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Follow-Up Subject
                </label>
                <input
                  type="text"
                  value={activeEditorFu.subject_template || ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFollowUps((prev) =>
                      prev.map((it, i) =>
                        i === editorStepTab - 1 ? { ...it, subject_template: val } : it,
                      ),
                    );
                  }}
                  placeholder={subject ? `Re: ${subject}` : 'Gentle Reminder...'}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:border-[#0b57d0]"
                />
              </div>
            </div>
            <div className="flex-1 min-h-0 flex flex-col">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Follow-Up {editorStepTab} Body
              </label>
              <textarea
                value={activeEditorFu.body_template}
                onChange={(e) => {
                  const val = e.target.value;
                  setFollowUps((prev) =>
                    prev.map((it, i) =>
                      i === editorStepTab - 1 ? { ...it, body_template: val } : it,
                    ),
                  );
                }}
                rows={11}
                className="w-full flex-1 min-h-[210px] px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono focus:outline-none focus:border-[#0b57d0] resize-y"
              />
            </div>
          </>
        ) : null}

        {error ? <div className="text-xs text-rose-700">{error}</div> : null}
      </div>
    </Modal>
  );
}
