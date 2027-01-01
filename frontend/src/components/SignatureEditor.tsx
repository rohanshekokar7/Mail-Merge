import React, { useEffect, useRef } from 'react';
import { isSafeExternalUrl, sanitizeHtml } from '../utils/sanitize';

interface SignatureEditorProps {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
}

export default function SignatureEditor({
  value,
  onChange,
  placeholder = 'Write or paste your signature (supports text, links, and images)...',
}: SignatureEditorProps) {
  const editorRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  // Sync incoming value when switching between signatures
  useEffect(() => {
    if (!editorRef.current) return;
    if (editorRef.current.innerHTML !== value) {
      editorRef.current.innerHTML = sanitizeHtml(value || '');
    }
  }, [value]);

  const emitChange = () => {
    if (!editorRef.current) return;
    onChange(sanitizeHtml(editorRef.current.innerHTML));
  };

  const exec = (cmd: string, val?: string) => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    document.execCommand(cmd, false, val);
    emitChange();
  };

  const handleInsertLink = () => {
    const url = window.prompt('Enter URL (e.g. https://www.ecell-iitkgp.in):', 'https://');
    if (url && url.trim() && url !== 'https://') {
      if (!isSafeExternalUrl(url.trim(), true)) {
        window.alert('Only http://, https://, or mailto: links are allowed.');
        return;
      }
      exec('createLink', url.trim());
    }
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const allowedTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    if (!allowedTypes.has(file.type.toLowerCase())) {
      window.alert('Only PNG, JPEG, WebP, or GIF images are allowed (SVG is blocked for security).');
      e.target.value = '';
      return;
    }
    if (file.size > 250 * 1024) {
      window.alert('Signature image must be 250 KB or smaller.');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = (ev) => {
      const dataUrl = ev.target?.result as string;
      if (!dataUrl || !editorRef.current) return;
      editorRef.current.focus();
      const safeImg = sanitizeHtml(
        `<img src="${dataUrl}" alt="Signature image" style="max-height:110px;width:auto;display:inline-block;vertical-align:middle;margin:4px 0;" />`,
      );
      document.execCommand('insertHTML', false, safeImg);
      emitChange();
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  return (
    <div className="border border-gray-300 rounded-md overflow-hidden bg-white focus-within:ring-1 focus-within:ring-slate-900 focus-within:border-slate-900">
      {/* Hidden Image File Input */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        onChange={handleImageUpload}
        className="hidden"
      />

      {/* Rich-Text + Image Toolbar (Gmail Style) */}
      <div className="flex items-center gap-1 px-2 py-1.5 bg-gray-50 border-b border-gray-200 select-none">
        <button
          type="button"
          onClick={() => exec('bold')}
          className="px-2 py-1 text-xs font-bold text-slate-700 hover:bg-gray-200 rounded cursor-pointer"
          title="Bold"
        >
          B
        </button>
        <button
          type="button"
          onClick={() => exec('italic')}
          className="px-2 py-1 text-xs italic font-serif text-slate-700 hover:bg-gray-200 rounded cursor-pointer"
          title="Italic"
        >
          I
        </button>
        <button
          type="button"
          onClick={() => exec('underline')}
          className="px-2 py-1 text-xs underline text-slate-700 hover:bg-gray-200 rounded cursor-pointer"
          title="Underline"
        >
          U
        </button>
        <div className="h-4 w-px bg-gray-300 mx-1" />
        <button
          type="button"
          onClick={handleInsertLink}
          className="px-2 py-1 text-xs text-slate-700 hover:bg-gray-200 rounded flex items-center gap-1 cursor-pointer"
          title="Insert link"
        >
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" />
          </svg>
          <span>Link</span>
        </button>
        <button
          type="button"
          onClick={() => imageInputRef.current?.click()}
          className="px-2 py-1 text-xs font-medium text-[#0b57d0] bg-blue-50 hover:bg-blue-100 rounded flex items-center gap-1 cursor-pointer"
          title="Insert image"
        >
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H3.75A1.5 1.5 0 002.25 6v12a1.5 1.5 0 001.5 1.5zm10.5-11.25h.008v.008h-.008V8.25zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z" />
          </svg>
          <span>Insert Image</span>
        </button>
      </div>

      {/* Editable Rich HTML Canvas */}
      <div
        ref={editorRef}
        contentEditable
        onInput={emitChange}
        onBlur={emitChange}
        data-placeholder={placeholder}
        className="min-h-[140px] max-h-[260px] overflow-y-auto p-3 text-sm text-slate-800 focus:outline-none empty:before:content-[attr(data-placeholder)] empty:before:text-gray-400"
      />
    </div>
  );
}
