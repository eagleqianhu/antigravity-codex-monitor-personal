// Lightweight zero-dependency syntax highlighter for commands, code blocks, and diffs.

export function escHtml(s: unknown): string {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const KEYWORDS = new Set([
  'if', 'else', 'elif', 'for', 'while', 'do', 'switch', 'case', 'break', 'continue',
  'return', 'try', 'catch', 'finally', 'throw', 'raise', 'def', 'class', 'function',
  'async', 'await', 'import', 'from', 'export', 'default', 'const', 'let', 'var',
  'public', 'private', 'protected', 'static', 'final', 'void', 'new', 'this', 'super',
  'true', 'false', 'null', 'None', 'True', 'False', 'in', 'not', 'and', 'or', 'as',
  'with', 'yield', 'pass', 'param', 'foreach', 'elseif', 'function', 'exit',
]);

const TOKEN_RE =
  /(#[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\$[A-Za-z_][\w:]*|--?[A-Za-z][A-Za-z0-9_-]*|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

export function highlightCode(code: string, _lang = ''): string {
  if (!code) return '';
  if (code.length > 45000) return escHtml(code);
  let out = '';
  let last = 0;
  TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN_RE.exec(code)) !== null) {
    if (m.index > last) out += escHtml(code.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('#') || tok.startsWith('//') || tok.startsWith('/*')) {
      out += `<span class="hl-com">${escHtml(tok)}</span>`;
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) {
      out += `<span class="hl-str">${escHtml(tok)}</span>`;
    } else if (tok.startsWith('$')) {
      out += `<span class="hl-var">${escHtml(tok)}</span>`;
    } else if (tok.startsWith('-')) {
      out += `<span class="hl-flag">${escHtml(tok)}</span>`;
    } else if (/^\d/.test(tok)) {
      out += `<span class="hl-num">${escHtml(tok)}</span>`;
    } else if (KEYWORDS.has(tok)) {
      out += `<span class="hl-kw">${escHtml(tok)}</span>`;
    } else {
      out += escHtml(tok);
    }
    last = m.index + tok.length;
  }
  if (last < code.length) out += escHtml(code.slice(last));
  return out;
}

export function highlightCommand(cmd: string): string {
  return highlightCode(cmd, 'sh');
}

export function renderHighlightedDiff(diff: string): string {
  if (!diff) return '<div class="diff-line muted">(无 diff)</div>';
  return diff
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((ln) => {
      if (ln.startsWith('@@')) {
        return `<div class="diff-line diff-hunk">${escHtml(ln)}</div>`;
      }
      if (ln.startsWith('+++') || ln.startsWith('---') || ln.startsWith('diff --git ')) {
        return `<div class="diff-line diff-meta">${escHtml(ln)}</div>`;
      }
      if (ln.startsWith('+')) {
        return `<div class="diff-line diff-add"><span class="diff-marker">+</span>${highlightCode(ln.slice(1))}</div>`;
      }
      if (ln.startsWith('-')) {
        return `<div class="diff-line diff-del"><span class="diff-marker">-</span>${highlightCode(ln.slice(1))}</div>`;
      }
      const body = ln.startsWith(' ') ? ln.slice(1) : ln;
      const prefix = ln.startsWith(' ') ? '<span class="diff-marker"> </span>' : '';
      return `<div class="diff-line">${prefix}${highlightCode(body)}</div>`;
    })
    .join('');
}

export function renderCommandOutput(output: string): string {
  if (!output) return '<pre class="step-out"><code>(无终端输出)</code></pre>';
  if (
    output.length <= 45000 &&
    /^(?:diff --git [^\r\n]+|--- [^\r\n]+\r?\n\+\+\+ [^\r\n]+|@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@)/m.test(output)
  ) {
    return `<div class="diff-view">${renderHighlightedDiff(output)}</div>`;
  }
  return `<pre class="step-out"><code>${highlightCode(output)}</code></pre>`;
}
