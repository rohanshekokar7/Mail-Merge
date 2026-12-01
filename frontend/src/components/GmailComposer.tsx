import React, { useRef, useEffect, useCallback, useState } from 'react';

export interface GmailComposerProps {
  value: string;
  onChange: (val: string) => void;
  format?: 'html' | 'plaintext';
  placeholder?: string;
  onFocus?: () => void;
  insertRef?: React.MutableRefObject<((tag: string) => void) | null>;
}

// Convert clean email HTML to visual editor DOM with Streak token badges
function toEditorHtml(rawHtml: string): string {
  if (!rawHtml) return '';
  return rawHtml.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, token) => {
    return `<span class="streak-token" data-token="true" contenteditable="false">{{ ${token} }}</span>`;
  });
}

// Convert editor DOM back to clean email HTML for storage/sending
function toCleanHtml(editorHtml: string): string {
  if (!editorHtml) return '';
  return editorHtml.replace(
    /<span[^>]*data-token=["']true["'][^>]*>\s*(\{\{\s*[a-zA-Z0-9_]+\s*\}\})\s*<\/span>/gi,
    '$1'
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

  // Save selection inside the visual editor
  const saveSelection = useCallback(() => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editorRef.current) {
      const range = sel.getRangeAt(0);
      if (editorRef.current.contains(range.commonAncestorContainer)) {
        savedSelectionRef.current = range.cloneRange();
      }
    }
  }, []);

  // Restore saved selection
  const restoreSelection = useCallback(() => {
    const sel = window.getSelection();
    if (sel && savedSelectionRef.current && editorRef.current) {
      if (editorRef.current.contains(savedSelectionRef.current.commonAncestorContainer)) {
        sel.removeAllRanges();
        sel.addRange(savedSelectionRef.current);
      }
    }
  }, []);

  // Sync incoming value with editor DOM when different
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

  // Insert a variable token at current caret position
  const insertToken = useCallback(
    (tag: string) => {
      const placeholderText = `{{ ${tag} }}`;
      if (isCodeView || format === 'plaintext') {
        onChange(value + ` ${placeholderText} `);
        return;
      }

      if (!editorRef.current) return;
      editorRef.current.focus();
      restoreSelection();

      const sel = window.getSelection();
      let range: Range | null = null;
      if (sel && sel.rangeCount > 0 && editorRef.current.contains(sel.getRangeAt(0).commonAncestorContainer)) {
        range = sel.getRangeAt(0);
      }

      const tokenSpan = document.createElement('span');
      tokenSpan.className = 'streak-token';
      tokenSpan.setAttribute('data-token', 'true');
      tokenSpan.contentEditable = 'false';
      tokenSpan.textContent = placeholderText;

      const spaceNode = document.createTextNode('\u00A0');

      if (range) {
        range.deleteContents();
        range.insertNode(tokenSpan);
        range.setStartAfter(tokenSpan);
        range.insertNode(spaceNode);
        range.setStartAfter(spaceNode);
        range.collapse(true);
        sel?.removeAllRanges();
        sel?.addRange(range);
      } else {
        editorRef.current.appendChild(tokenSpan);
        editorRef.current.appendChild(spaceNode);
      }

      handleInput();
    },
    [isCodeView, format, value, restoreSelection, onChange]
  );

  // Expose variable inserter to parent via ref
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
    <div className="flex flex-col flex-1 h-full min-h-0 gap-2 p-3">
      {/* Clean Top Header & Simple Toolbar */}
      <div className="flex items-center justify-between pb-1">
        <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
          Message Body
        </label>

        {format === 'html' && (
          <div className="flex items-center gap-1">
            {!isCodeView && (
              <>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    exec('bold');
                  }}
                  className="px-2 py-0.5 font-bold text-xs border border-slate-200 rounded hover:bg-slate-100 text-slate-700 transition-colors"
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
                  className="px-2 py-0.5 italic text-xs border border-slate-200 rounded hover:bg-slate-100 text-slate-700 transition-colors"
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
                  className="px-2 py-0.5 underline text-xs border border-slate-200 rounded hover:bg-slate-100 text-slate-700 transition-colors"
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
                  className="px-2 py-0.5 text-xs border border-slate-200 rounded hover:bg-slate-100 text-slate-700 transition-colors"
                  title="Bulleted list"
                >
                  &bull; List
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleLink();
                  }}
                  className="px-2 py-0.5 text-xs border border-slate-200 rounded hover:bg-slate-100 text-slate-700 transition-colors"
                  title="Insert Link"
                >
                  Link
                </button>
                <div className="h-3.5 w-px bg-slate-200 mx-0.5" />
              </>
            )}

            <button
              type="button"
              onClick={() => setIsCodeView((prev) => !prev)}
              className={`px-2 py-0.5 text-[11px] font-mono border rounded transition-colors ${
                isCodeView
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
              title={isCodeView ? 'Switch to Normal Visual View' : 'Switch to Raw HTML Code'}
            >
              {isCodeView ? 'Visual View' : '<p> HTML'}
            </button>
          </div>
        )}
      </div>

      {/* Editor Body */}
      <div className="flex-1 flex flex-col min-h-0 border border-slate-200 rounded-xl bg-white focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-400 overflow-hidden transition-all">
        {format === 'plaintext' ? (
          <textarea
            value={value}
            onFocus={onFocus}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            className="w-full flex-1 h-full p-3 font-sans text-xs text-slate-800 leading-relaxed outline-none border-none resize-none min-h-[260px] bg-white overflow-y-auto"
          />
        ) : isCodeView ? (
          <textarea
            value={value}
            onFocus={onFocus}
            onChange={(e) => onChange(e.target.value)}
            placeholder="<p>Write your email HTML here...</p>"
            className="w-full flex-1 h-full p-3 font-mono text-xs text-slate-800 leading-relaxed outline-none border-none bg-slate-50/50 resize-none min-h-[260px] overflow-y-auto"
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
            className="gmail-editor-content flex-1 h-full p-3.5 outline-none text-slate-800 text-[14px] leading-relaxed min-h-[260px] overflow-y-auto select-text bg-white"
          />
        )}
      </div>
    </div>
  );
}
