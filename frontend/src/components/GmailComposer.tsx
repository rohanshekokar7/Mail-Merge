import React, { useRef, useEffect, useCallback, useState } from 'react';

export interface GmailComposerProps {
  value: string;
  onChange: (val: string) => void;
  format?: 'html' | 'plaintext';
  placeholder?: string;
  onFocus?: () => void;
  insertRef?: React.MutableRefObject<((tag: string) => void) | null>;
}

function escapeHtmlText(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&');
}

function toEditorHtml(rawHtml: string): string {
  if (!rawHtml) return '';
  // Match HTML tags first so {{ variables }} inside attributes (e.g. href="{{ unsubscribe_url }}")
  // remain untouched, while text-node Jinja2 expressions ({{ poc | default("Team") }}) render as tokens.
  return rawHtml.replace(/(<[^>]+>)|(\{\{[^{}<>]+\}\})/g, (_full, htmlTag, jinjaExpr) => {
    if (htmlTag) return htmlTag;
    const normalized = String(jinjaExpr).trim();
    return `<span class="streak-token" data-token="true" contenteditable="false">${escapeHtmlText(normalized)}</span>`;
  });
}

function toCleanHtml(editorHtml: string): string {
  if (!editorHtml) return '';
  return editorHtml.replace(
    /<span[^>]*data-token=["']true["'][^>]*>([\s\S]*?)<\/span>/gi,
    (_match, inner) => decodeHtmlEntities(String(inner)).trim(),
  );
}

export default function GmailComposer({
  value,
  onChange,
  format = 'html',
  placeholder = 'Write your email here...',
  onFocus,
  insertRef,
}: GmailComposerProps) {
  const [isCodeView, setIsCodeView] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);
  const savedSelectionRef = useRef<Range | null>(null);

  const saveSelection = useCallback(() => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editorRef.current) {
      const range = sel.getRangeAt(0);
      if (editorRef.current.contains(range.commonAncestorContainer)) {
        savedSelectionRef.current = range.cloneRange();
      }
    }
  }, []);

  const restoreSelection = useCallback(() => {
    const sel = window.getSelection();
    if (sel && savedSelectionRef.current && editorRef.current) {
      if (editorRef.current.contains(savedSelectionRef.current.commonAncestorContainer)) {
        sel.removeAllRanges();
        sel.addRange(savedSelectionRef.current);
      }
    }
  }, []);

  useEffect(() => {
    if (isCodeView || !editorRef.current) return;
    const currentClean = toCleanHtml(editorRef.current.innerHTML);
    if (currentClean !== value) {
      editorRef.current.innerHTML = toEditorHtml(value);
    }
  }, [value, isCodeView]);

  const handleInput = () => {
    if (!editorRef.current) return;
    const clean = toCleanHtml(editorRef.current.innerHTML);
    onChange(clean);
    saveSelection();
  };

  const insertToken = useCallback(
    (tagOrExpr: string) => {
      const trimmed = tagOrExpr.trim();
      const isRawExpr = trimmed.startsWith('{{') || trimmed.startsWith('{');
      const placeholderText = isRawExpr ? trimmed : `{{ ${trimmed} }}`;
      const isJinjaChip = placeholderText.startsWith('{{') && placeholderText.endsWith('}}');
      if (isCodeView || format === 'plaintext') {
        onChange(value + ` ${placeholderText} `);
        return;
      }

      if (!editorRef.current) return;
      editorRef.current.focus();
      restoreSelection();

      const sel = window.getSelection();
      let range: Range | null = null;
      if (
        sel &&
        sel.rangeCount > 0 &&
        editorRef.current.contains(sel.getRangeAt(0).commonAncestorContainer)
      ) {
        range = sel.getRangeAt(0);
      }

      const nodeToInsert: Node = isJinjaChip
        ? (() => {
            const tokenSpan = document.createElement('span');
            tokenSpan.className = 'streak-token';
            tokenSpan.setAttribute('data-token', 'true');
            tokenSpan.contentEditable = 'false';
            tokenSpan.textContent = placeholderText;
            return tokenSpan;
          })()
        : document.createTextNode(placeholderText);

      const spaceNode = document.createTextNode('\u00A0');

      if (range) {
        range.deleteContents();
        range.insertNode(nodeToInsert);
        range.setStartAfter(nodeToInsert);
        range.insertNode(spaceNode);
        range.setStartAfter(spaceNode);
        range.collapse(true);
        sel?.removeAllRanges();
        sel?.addRange(range);
      } else {
        editorRef.current.appendChild(nodeToInsert);
        editorRef.current.appendChild(spaceNode);
      }

      handleInput();
    },
    [isCodeView, format, value, restoreSelection, onChange],
  );

  useEffect(() => {
    if (insertRef) {
      insertRef.current = insertToken;
    }
    return () => {
      if (insertRef) insertRef.current = null;
    };
  }, [insertRef, insertToken]);

  const exec = (cmd: string, val: string | undefined = undefined) => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    restoreSelection();
    document.execCommand(cmd, false, val);
    handleInput();
  };

  const handleLink = () => {
    const url = window.prompt('Enter link URL (e.g. https://example.com):', 'https://');
    if (url && url.trim() && url !== 'https://') {
      exec('createLink', url.trim());
    }
  };

  return (
    <div className="flex flex-col flex-1 h-full min-h-0 gap-1.5 p-2 sm:p-2.5">
      {/* Clean Formatting Toolbar */}
      <div className="flex items-center justify-between gap-2 pb-1 overflow-x-auto">
        <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider shrink-0">
          Message Body
        </label>

        {format === 'html' && (
          <div className="flex items-center gap-1 shrink-0">
            {!isCodeView && (
              <>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    exec('bold');
                  }}
                  className="w-7 h-7 flex items-center justify-center font-bold text-xs border border-slate-200 rounded-md hover:bg-slate-100 text-slate-700 transition-colors cursor-pointer"
                  title="Bold (Ctrl+B)"
                >
                  B
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    exec('italic');
                  }}
                  className="w-7 h-7 flex items-center justify-center italic font-serif text-xs border border-slate-200 rounded-md hover:bg-slate-100 text-slate-700 transition-colors cursor-pointer"
                  title="Italic (Ctrl+I)"
                >
                  I
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    exec('underline');
                  }}
                  className="w-7 h-7 flex items-center justify-center underline text-xs border border-slate-200 rounded-md hover:bg-slate-100 text-slate-700 transition-colors cursor-pointer"
                  title="Underline (Ctrl+U)"
                >
                  U
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    exec('insertUnorderedList');
                  }}
                  className="px-2 h-7 flex items-center gap-1 text-xs border border-slate-200 rounded-md hover:bg-slate-100 text-slate-700 transition-colors cursor-pointer"
                  title="Bulleted list"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 6.75h12M8.25 12h12m-12 5.25h12M3.75 6.75h.007v.008H3.75V6.75zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zM3.75 12h.007v.008H3.75V12zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm-.375 5.25h.007v.008H3.75v-.008zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z" />
                  </svg>
                  <span className="hidden sm:inline">List</span>
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleLink();
                  }}
                  className="px-2 h-7 flex items-center gap-1 text-xs border border-slate-200 rounded-md hover:bg-slate-100 text-slate-700 transition-colors cursor-pointer"
                  title="Insert Link"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" />
                  </svg>
                  <span className="hidden sm:inline">Link</span>
                </button>
                <div className="h-4 w-px bg-slate-200 mx-0.5" />
              </>
            )}

            <button
              type="button"
              onClick={() => setIsCodeView((prev) => !prev)}
              className={`px-2.5 h-7 text-[11px] font-mono border rounded-md transition-colors cursor-pointer ${
                isCodeView
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
              title={isCodeView ? 'Switch to Visual Editor' : 'Switch to Raw HTML Code'}
            >
              {isCodeView ? 'Visual' : 'HTML'}
            </button>
          </div>
        )}
      </div>

      {/* Editor Surface */}
      <div className="flex-1 flex flex-col min-h-0 border border-slate-200/90 rounded-xl bg-white focus-within:ring-2 focus-within:ring-[#0b57d0]/15 focus-within:border-[#0b57d0] overflow-hidden transition-all">
        {format === 'plaintext' ? (
          <textarea
            value={value}
            onFocus={onFocus}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            className="w-full flex-1 h-full p-3 font-sans text-xs text-slate-800 leading-relaxed outline-none border-none resize-none min-h-[150px] bg-white overflow-y-auto"
          />
        ) : isCodeView ? (
          <textarea
            value={value}
            onFocus={onFocus}
            onChange={(e) => onChange(e.target.value)}
            placeholder="<p>Write your email HTML here...</p>"
            className="w-full flex-1 h-full p-3 font-mono text-xs text-slate-800 leading-relaxed outline-none border-none bg-slate-50/50 resize-none min-h-[150px] overflow-y-auto"
          />
        ) : (
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            data-placeholder={placeholder}
            onFocus={() => {
              onFocus?.();
              saveSelection();
            }}
            onBlur={saveSelection}
            onKeyUp={saveSelection}
            onMouseUp={saveSelection}
            onInput={handleInput}
            className="gmail-editor-content flex-1 h-full p-3 sm:p-3.5 outline-none text-slate-800 text-[14px] leading-relaxed min-h-[150px] overflow-y-auto select-text bg-white"
          />
        )}
      </div>
    </div>
  );
}
