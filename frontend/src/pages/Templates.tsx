import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  createTemplate,
  deleteTemplate,
  duplicateTemplate,
  listContacts,
  listTemplates,
  previewTemplate,
  updateTemplate,
} from '../api';
import Modal from '../components/Modal';
import Spinner from '../components/Spinner';
import EmptyState from '../components/EmptyState';
import type { Template, TemplateFormat } from '../types';

const TEMPLATE_CATEGORIES = [
  'Startup Outreach',
  'Speaker & Jury',
  'Alumni Approach',
  'Associations & EAD',
  'VC & Sponsorship',
  'Follow-Up Sequences',
  'General',
];

export default function Templates() {
  const navigate = useNavigate();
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
  const [contactId, setContactId] = useState<number | ''>('');
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [addOpen, setAddOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);

  const availableCategories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of templates || []) {
      const cat = t.category || 'General';
      counts.set(cat, (counts.get(cat) || 0) + 1);
    }
    const ordered: Array<{ name: string; count: number }> = [
      { name: 'All', count: (templates || []).length },
    ];
    for (const preset of TEMPLATE_CATEGORIES) {
      const cnt = counts.get(preset);
      if (cnt) {
        ordered.push({ name: preset, count: cnt });
        counts.delete(preset);
      }
    }
    for (const [cat, cnt] of counts.entries()) {
      ordered.push({ name: cat, count: cnt });
    }
    return ordered;
  }, [templates]);

  const filteredTemplates = useMemo(() => {
    const list = templates || [];
    const q = search.trim().toLowerCase();
    return list.filter((t) => {
      if (selectedCategory !== 'All' && (t.category || 'General') !== selectedCategory) {
        return false;
      }
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.subject_template.toLowerCase().includes(q) ||
        (t.category || '').toLowerCase().includes(q)
      );
    });
  }, [templates, search, selectedCategory]);

  const activeId =
    selectedId !== null
      ? selectedId
      : filteredTemplates[0]
        ? filteredTemplates[0].id
        : null;
  const activeTemplate = useMemo(
    () => templates?.find((t) => t.id === activeId) ?? null,
    [templates, activeId],
  );

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['templates'] });

  const { data: preview, isLoading: previewLoading } = useQuery({
    queryKey: [
      'template-preview',
      activeId,
      contactId,
      activeTemplate?.body,
      activeTemplate?.format,
    ],
    queryFn: () =>
      previewTemplate(
        activeId as number,
        contactId === '' ? undefined : Number(contactId),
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
            E-Cell IIT Kharagpur Outreach Templates
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Curated startup, speaker, alumni, EAD association, sponsorship, and follow-up templates with Spintax and fallback merge filters
          </p>
        </div>
        <button
          onClick={() => setAddOpen(true)}
          className="px-3.5 py-2 bg-slate-900 text-white text-xs font-semibold rounded-lg hover:bg-slate-800 shadow-xs transition-colors cursor-pointer self-start sm:self-auto"
        >
          New Template
        </button>
      </div>

      {/* Category Filter Pills */}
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
          <Spinner /> Loading templates...
        </div>
      ) : !templates || templates.length === 0 ? (
        <EmptyState
          title="No templates yet"
          description="Create your first reusable email template."
          action={
            <button
              onClick={() => setAddOpen(true)}
              className="px-4 py-2 bg-slate-900 text-white text-xs font-semibold rounded-lg hover:bg-slate-800 cursor-pointer"
            >
              New Template
            </button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 flex-1 min-h-[440px] lg:h-[calc(100dvh-176px)]">
          <div className="surface-card bg-white border border-slate-200/90 rounded-xl overflow-hidden flex flex-col min-h-[280px] max-h-[55dvh] lg:max-h-none lg:h-full">
            <div className="p-3 border-b border-slate-200/80 space-y-2 shrink-0">
              <div className="text-xs font-semibold text-slate-900">
                Saved Templates ({filteredTemplates.length})
              </div>
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter templates..."
                className="w-full px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-[#0b57d0]"
              />
            </div>
            <ul className="divide-y divide-slate-100 overflow-y-auto flex-1 min-h-0">
              {filteredTemplates.map((t) => (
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
                    <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-1.5">
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-blue-50 text-[#0b57d0] text-[10px] font-semibold shrink-0">
                        {t.category || 'General'}
                      </span>
                      <span className="truncate">{t.subject_template}</span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="lg:col-span-2 surface-card bg-white border border-slate-200/90 rounded-xl overflow-hidden flex flex-col min-h-[420px] lg:h-full">
            <div className="px-4 py-2.5 border-b border-slate-200/80 flex items-center justify-between gap-2 flex-wrap shrink-0">
              <div className="text-xs font-semibold text-slate-900">Live Template Preview</div>
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={contactId}
                  onChange={(e) =>
                    setContactId(e.target.value ? Number(e.target.value) : '')
                  }
                  className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0b57d0]"
                >
                  <option value="">Sample preview data</option>
                  {(contacts?.items || []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.email}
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
                              body: activeTemplate.body || preview?.html || '',
                            }),
                          );
                        } catch {
                          // ignore storage errors
                        }
                        navigate('/');
                      }}
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0b57d0] hover:bg-[#0842a0] rounded-lg shadow-2xs cursor-pointer"
                    >
                      Use in Mail Merge
                    </button>
                    <button
                      onClick={() => setEditOpen(true)}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                    >
                      Edit
                    </button>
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
                  </>
                ) : null}
              </div>
            </div>
            {activeId === null ? (
              <div className="flex-1 flex items-center justify-center p-8 text-xs text-slate-500 text-center">
                Select a template to inspect its rendered output.
              </div>
            ) : previewLoading ? (
              <div className="flex-1 flex items-center justify-center p-8 gap-2 text-xs text-slate-500">
                <Spinner /> Rendering preview...
              </div>
            ) : preview ? (
              <div className="flex-1 min-h-0 flex flex-col">
                <div className="px-4 py-2.5 border-b border-slate-100 bg-slate-50/70 shrink-0">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Subject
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
        onSaved={(t) => {
          invalidate();
          setSelectedId(t.id);
        }}
      />
      <TemplateEditorModal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        template={activeTemplate}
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
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (t: Template) => void;
  template?: Template | null;
}) {
  const isEdit = !!template;
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Startup Outreach');
  const [subject, setSubject] = useState('');
  const [format, setFormat] = useState<TemplateFormat>('html');
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (template) {
      setName(template.name);
      setCategory(template.category || 'General');
      setSubject(template.subject_template);
      setFormat(template.format);
      setBody(template.body || '');
    } else {
      setName('');
      setCategory('Startup Outreach');
      setSubject('');
      setFormat('html');
      setBody('');
    }
    setError(null);
  }, [open, template]);

  const fileBackedNoBody = isEdit && !!template?.file_path && !template?.body;

  const mut = useMutation({
    mutationFn: async () => {
      setError(null);
      if (isEdit && template) {
        return updateTemplate(template.id, {
          name: name.trim(),
          category,
          subject_template: subject.trim(),
          body,
          format,
        });
      }
      return createTemplate({
        name: name.trim(),
        category,
        subject_template: subject.trim(),
        body,
        format,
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

  return (
    <Modal
      open={open}
      size="xl"
      onClose={onClose}
      title={isEdit ? 'Edit Template' : 'New Template'}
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
            {mut.isPending ? 'Saving...' : 'Save Template'}
          </button>
        </>
      }
    >
      <div className="flex-1 min-h-0 flex flex-col gap-3">
        {fileBackedNoBody ? (
          <div className="bg-amber-50 border border-amber-200 text-amber-800 p-2.5 rounded-lg text-xs shrink-0">
            This template body is loaded from disk ({template?.file_path}). Saving a body here overrides the file.
          </div>
        ) : null}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
            <label className="block text-xs font-semibold text-slate-700 mb-1">Category</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:border-[#0b57d0]"
            >
              {TEMPLATE_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Subject</label>
          <input
            type="text"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Hi {{ name }}"
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:border-[#0b57d0]"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Format</label>
          <div className="flex gap-4 text-xs">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                checked={format === 'html'}
                onChange={() => setFormat('html')}
              />
              HTML
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                checked={format === 'plaintext'}
                onChange={() => setFormat('plaintext')}
              />
              Plaintext
            </label>
          </div>
        </div>
        <div className="flex-1 min-h-0 flex flex-col">
          <label className="block text-xs font-semibold text-slate-700 mb-1">Body</label>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={12}
            className="w-full flex-1 min-h-[220px] px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono focus:outline-none focus:border-[#0b57d0] resize-y"
            placeholder={
              format === 'plaintext'
                ? 'Hi {{ name }},\n\nThanks for connecting...\n'
                : '<p>Hi {{ name }},</p>\n<p>...</p>'
            }
          />
        </div>
        {error ? <div className="text-xs text-rose-700">{error}</div> : null}
      </div>
    </Modal>
  );
}
