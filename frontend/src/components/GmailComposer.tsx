import React, { useRef, useEffect, useCallback, useState } from 'react';
import { isSafeExternalUrl, sanitizeHtml } from '../utils/sanitize';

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

const STRIPPED_INLINE_PROPS = new Set([
  'color',
  'background',
  'background-color',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'letter-spacing',
  'border',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-radius',
  'padding',
  'padding-left',
  'padding-right',
  'padding-top',
  'padding-bottom',
  'margin-left',
  'margin-right',
  'box-shadow',
  'vertical-align',
  'display',
]);

const LEAKED_TOKEN_STYLE_RE =
  /#0b57d0|rgb\(\s*11\s*,\s*87\s*,\s*208\s*\)|#eff6ff|rgb\(\s*239\s*,\s*246\s*,\s*255\s*\)|#bfdbfe|ui-monospace|sfmono-regular|menlo|consolas/i;

function filterStyleDeclarations(styleText: string): string {
  return styleText
    .split(';')
    .map((decl) => decl.trim())
    .filter((decl) => {
      if (!decl) return false;
      const colonIdx = decl.indexOf(':');
      if (colonIdx === -1) return false;
      const prop = decl.slice(0, colonIdx).trim().toLowerCase();
      return !STRIPPED_INLINE_PROPS.has(prop);
    })
    .join('; ');
}

function promoteSemanticInlineFormatting(root: HTMLElement): void {
  const spans = Array.from(root.querySelectorAll('span'));
  for (const span of spans) {
    if (
      span.closest('[data-signature="true"]') ||
      span.hasAttribute('data-token') ||
      span.classList.contains('streak-token')
    ) {
      continue;
    }
    const fw = (span.style.fontWeight || '').trim().toLowerCase();
    const fs = (span.style.fontStyle || '').trim().toLowerCase();
    const td = (span.style.textDecoration || span.style.textDecorationLine || '').trim().toLowerCase();

    const isBold = fw === 'bold' || fw === 'bolder' || (Number.isFinite(Number(fw)) && Number(fw) >= 600);
    const isItalic = fs === 'italic' || fs === 'oblique';
    const isUnderline = td.includes('underline') && !span.closest('a');

    if (!isBold && !isItalic && !isUnderline) continue;

    // Wrap inner contents in semantic tags so bold/italic/underline survive style sanitization
    let wrapper: HTMLElement | null = null;
    const wrapWith = (tag: 'strong' | 'em' | 'u') => {
      const el = document.createElement(tag);
      if (!wrapper) {
        while (span.firstChild) el.appendChild(span.firstChild);
        wrapper = el;
      } else {
        el.appendChild(wrapper);
        wrapper = el;
      }
    };
    if (isUnderline) wrapWith('u');
    if (isItalic) wrapWith('em');
    if (isBold) wrapWith('strong');
    if (wrapper) span.appendChild(wrapper);
  }
}

function cleanDomFragment(root: HTMLElement): void {
  // 1. Unwrap explicit merge-token chips into plain text
  const tokens = Array.from(root.querySelectorAll('[data-token], .streak-token'));
  for (const tok of tokens) {
    const txt = document.createTextNode((tok.textContent || '').trim());
    tok.replaceWith(txt);
  }

  // 2. Unwrap <code>/<tt>/<kbd>/<samp> wrapping {{ ... }} merge tags (e.g. pasted from Docs/Markdown)
  const codeNodes = Array.from(root.querySelectorAll('code, tt, kbd, samp'));
  for (const cn of codeNodes) {
    const t = cn.textContent || '';
    if (t.includes('{{') && t.includes('}}')) {
      while (cn.firstChild) {
        cn.parentNode?.insertBefore(cn.firstChild, cn);
      }
      cn.remove();
    }
  }

  // 3. Strip leaked inline font/color/size/background overrides on <span> and <font>
  //    (skipping explicit <a> links and [data-signature="true"] blocks)
  const candidates = Array.from(root.querySelectorAll('span, font'));
  for (const el of candidates) {
    if (el.closest('[data-signature="true"]') || el.closest('a')) {
      continue;
    }
    const text = el.textContent || '';
    const styleAttr = el.getAttribute('style') || '';
    const hasVariable = text.includes('{{') && text.includes('}}');
    const hasLeakedTokenStyle =
      LEAKED_TOKEN_STYLE_RE.test(styleAttr) ||
      el.tagName.toLowerCase() === 'font' ||
      el.classList.contains('streak-token');

    if (hasVariable || hasLeakedTokenStyle) {
      if (styleAttr) {
        const remaining = filterStyleDeclarations(styleAttr);
        if (remaining) {
          el.setAttribute('style', remaining);
        } else {
          el.removeAttribute('style');
        }
      }
      if (el.tagName.toLowerCase() === 'font') {
        el.removeAttribute('color');
        el.removeAttribute('face');
        el.removeAttribute('size');
      }
      el.classList.remove('streak-token');
      if (!el.getAttribute('class')) {
        el.removeAttribute('class');
      }
    }

    // Unwrap empty-attribute <span> / <font> wrappers so text inherits paragraph styling cleanly
    if (el.attributes.length === 0) {
      while (el.firstChild) {
        el.parentNode?.insertBefore(el.firstChild, el);
      }
      el.remove();
    }
  }
}

function toCleanHtml(editorHtml: string): string {
  if (!editorHtml) return '';
  if (typeof document === 'undefined') {
    return editorHtml.replace(
      /<span[^>]*data-token=["']true["'][^>]*>([\s\S]*?)<\/span>/gi,
      (_match, inner) => decodeHtmlEntities(String(inner)).trim(),
    );
  }
  const container = document.createElement('div');
  container.innerHTML = editorHtml;
  cleanDomFragment(container);
  return container.innerHTML;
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

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (!editorRef.current) return;
    const htmlData = e.clipboardData.getData('text/html');
    const plainData = e.clipboardData.getData('text/plain');
    if (!htmlData && !plainData) return;

    // Always sanitize pasted rich HTML so copied chips, Google Docs, or browser spans never
    // inject blue colors, monospace fonts, or mismatched font sizes into the email body.
    if (htmlData) {
      e.preventDefault();
      const temp = document.createElement('div');
      temp.innerHTML = htmlData;
      // Strip <meta>, <style>, <script> tags from clipboard HTML
      temp.querySelectorAll('meta, style, script, link').forEach((n) => n.remove());
      // Preserve Google Docs / rich-text bold, italic, underline as semantic tags before cleaning styles
      promoteSemanticInlineFormatting(temp);
      // Strip inline font/color/size/background overrides on all pasted inline spans/fonts
      temp.querySelectorAll('span, font, p, div, li').forEach((el) => {
        if (el.closest('a')) return;
        const st = el.getAttribute('style');
        if (st) {
          const cleanedStyle = filterStyleDeclarations(st);
          if (cleanedStyle) el.setAttribute('style', cleanedStyle);
          else el.removeAttribute('style');
        }
        if (el.tagName.toLowerCase() === 'font') {
          el.removeAttribute('color');
          el.removeAttribute('face');
          el.removeAttribute('size');
        }
        el.removeAttribute('class');
      });
      cleanDomFragment(temp);
      const safeHtml = sanitizeHtml(toEditorHtml(toCleanHtml(temp.innerHTML)));
      document.execCommand('insertHTML', false, safeHtml);
      handleInput();
    }
  };

  const handleLink = () => {
    const url = window.prompt('Enter link URL (e.g. https://example.com):', 'https://');
    if (url && url.trim() && url !== 'https://') {
      if (!isSafeExternalUrl(url.trim(), true)) {
        window.alert('Only http://, https://, or mailto: links are allowed.');
        return;
      }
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
            onPaste={handlePaste}
            onDrop={() => {
              window.setTimeout(() => handleInput(), 0);
            }}
            onInput={handleInput}
            className="gmail-editor-content flex-1 h-full p-3 sm:p-3.5 outline-none text-slate-800 text-[14px] leading-relaxed min-h-[150px] overflow-y-auto select-text bg-white"
          />
        )}
      </div>
    </div>
  );
}
