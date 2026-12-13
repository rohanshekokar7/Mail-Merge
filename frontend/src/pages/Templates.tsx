import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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

export default function Templates() {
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
  const [addOpen, setAddOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);

  const filteredTemplates = useMemo(() => {
    const list = templates || [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.subject_template.toLowerCase().includes(q),
    );
  }, [templates, search]);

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
    <div className="w-full space-y-4 pb-8 animate-enter">
      <div className="bg-white border border-slate-200/90 rounded-xl px-4 py-3.5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">
            Email Templates
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Reusable HTML and plaintext templates with Jinja2 personalization variables
          </p>
        </div>
        <button
          onClick={() => setAddOpen(true)}
          className="px-3.5 py-2 bg-slate-900 text-white text-xs font-semibold rounded-lg hover:bg-slate-800 shadow-xs transition-colors cursor-pointer self-start sm:self-auto"
        >
          New Template
        </button>
      </div>

      {isLoading ? (
        <div className="flex items-center gap-2 text-sm text-slate-500 p-4">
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
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="surface-card bg-white border border-slate-200/90 rounded-xl overflow-hidden flex flex-col max-h-[75dvh]">
            <div className="p-3 border-b border-slate-200/80 space-y-2">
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
            <ul className="divide-y divide-slate-100 overflow-y-auto flex-1">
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
                    <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-2">
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 uppercase text-[10px] font-semibold">
                        {t.format}
                      </span>
                      <span className="truncate">{t.subject_template}</span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="lg:col-span-2 surface-card bg-white border border-slate-200/90 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200/80 flex items-center justify-between gap-2 flex-wrap">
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
              <div className="p-8 text-xs text-slate-500 text-center">
                Select a template to inspect its rendered output.
              </div>
            ) : previewLoading ? (
              <div className="p-8 flex items-center gap-2 text-xs text-slate-500">
                <Spinner /> Rendering preview...
              </div>
            ) : preview ? (
              <div>
                <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/70">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Subject
                  </div>
                  <div className="text-sm font-semibold text-slate-900 mt-0.5">
                    {preview.subject}
                  </div>
                </div>
                {preview.format === 'plaintext' ? (
                  <pre className="p-4 text-xs text-slate-800 whitespace-pre-wrap font-mono max-h-[540px] overflow-auto">
                    {preview.html}
                  </pre>
                ) : (
                  <iframe
                    title="template-preview"
                    srcDoc={preview.html}
                    className="w-full h-[520px] border-0"
                  />
                )}
              </div>
            ) : (
              <div className="p-6 text-xs text-rose-600">Failed to render preview.</div>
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
  const [subject, setSubject] = useState('');
  const [format, setFormat] = useState<TemplateFormat>('html');
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (template) {
      setName(template.name);
      setSubject(template.subject_template);
      setFormat(template.format);
      setBody(template.body || '');
    } else {
      setName('');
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
          subject_template: subject.trim(),
          body,
          format,
        });
      }
      return createTemplate({
        name: name.trim(),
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
      <div className="space-y-3">
        {fileBackedNoBody ? (
          <div className="bg-amber-50 border border-amber-200 text-amber-800 p-2.5 rounded-lg text-xs">
            This template body is loaded from disk ({template?.file_path}). Saving a body here overrides the file.
          </div>
        ) : null}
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
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Body</label>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={11}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono focus:outline-none focus:border-[#0b57d0]"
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
