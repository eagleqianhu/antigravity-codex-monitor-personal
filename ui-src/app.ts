import { App, applyDocumentTheme } from '@modelcontextprotocol/ext-apps';
import {
  escHtml,
  highlightCode,
  highlightCommand,
  renderCommandOutput,
  renderHighlightedDiff,
} from './highlighting';

interface RateWindow {
  used_percent: number;
  remaining_percent: number;
  window_minutes: number;
  resets_at: number;
  resets_fmt?: string;
}

interface RateLimits {
  plan_type?: string;
  primary?: RateWindow | null;
  secondary?: RateWindow | null;
}

interface ModelConfig {
  model: string;
  effort: string;
  fast_mode: boolean;
  model_policy: 'allow_override' | 'inherit_only';
}

interface AvailableModel {
  slug: string;
  name?: string;
  efforts?: string[];
  supports_fast?: boolean;
}

interface FileChange {
  path: string;
  kind?: string;
  change_kind?: string;
  diff?: string;
  truncated?: boolean;
}

interface TraceEvent {
  kind: 'commentary' | 'command' | 'file_change' | 'notice' | string;
  ts?: string;
  text?: string;
  cmd?: string;
  command?: string;
  output?: string;
  exit_code?: number | null;
  duration_s?: number | null;
  status?: string;
  changes?: FileChange[];
  path?: string;
  diff?: string;
  change_kind?: string;
  truncated?: boolean;
}

interface Turn {
  turn_id: string;
  dispatch_id?: string;
  prompt: string;
  final_message?: string;
  status: string;
  started_at?: string;
  ended_at?: string;
  started_ms?: number;
  started_fmt?: string;
  ended_fmt?: string;
  duration_s?: number | null;
  model?: string;
  effort?: string;
  cmd_count?: number;
  files?: Array<{ path: string; kind?: string }>;
  events?: TraceEvent[];
  tokens?: { total?: number; cached_pct?: number; input?: number; output?: number } | null;
  error_code?: string;
  error_message?: string;
  is_summary?: boolean;
}

interface SessionItem {
  session_id: string;
  dispatch_ids?: string[];
  direction?: string;
  cwd?: string;
  project?: string;
  project_id?: string;
  project_order?: number;
  model?: string;
  effort?: string;
  updated_fmt?: string;
  updated_ms?: number;
  tokens_used?: number;
  status: string;
  turns?: Turn[];
  source?: string;
  title?: string;
}

interface ProjectMeta {
  project_id: string;
  name: string;
  cwd: string;
  order: number;
}

interface ActiveThread {
  session_id?: string;
  cwd?: string;
  title?: string;
  project?: string;
  selected_at?: string;
}

interface MonitorState {
  generated_at?: string;
  server_time_ms?: number;
  fingerprint?: string;
  changed?: boolean;
  plan_type?: string;
  rate_limits?: RateLimits | null;
  active_thread?: ActiveThread | null;
  model_config?: ModelConfig;
  available_models?: AvailableModel[];
  projects?: ProjectMeta[];
  sessions?: SessionItem[];
}

interface UpdateCheckResult {
  ok?: boolean;
  current_version?: string;
  latest_version?: string;
  has_update?: boolean;
  release_url?: string;
  release_name?: string;
  notes?: string;
  zip_url?: string;
  error?: string;
}

// IMPORTANT: conversation-issues/server.mjs patches "window.parent===window" -> "true"
const isWebMode = window.parent === window;
const isEmbedded = location.port === '18424' || window.self !== window.top;
const app = new App({ name: 'antigravity-codex-monitor', version: '1.4.0' });

// State
let currentState: MonitorState = {};
let lastFingerprint = '';
let selectedSessionId = '';
let autoFollow = true;
let searchQuery = '';
let pollTimer: number | null = null;
let progressTimer: number | null = null;
let pollInFlight = false;
let lastRenderedSessionKey = '';
let lastRunningTurnKey = '';
let doneBannerUntil = 0;
let doneBannerLabel = '';
let updateInfo: UpdateCheckResult | null = null;

// Full turn cache for "查看完整"
const fullTurnsCache = new Map<string, Turn>();
// Persisted open state of project groups & detail drawers
const openProjects = new Set<string>();
const openDrawers = new Set<string>();
// Model dock UI state
let dockOpen = false;
let dockShowModels = false;
let draftModel = '';
let draftEffort = 'medium';
let draftFast = false;
let draftPolicy: 'allow_override' | 'inherit_only' = 'allow_override';
let isSliderDragging = false;
let modalResolve: ((val: Record<string, string> | null) => void) | null = null;

// DOM refs
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
const quotaBar = $('quota-bar');
const sideSearch = $<HTMLInputElement>('side-search');
const sideList = $('side-list');
const threadMeta = $('thread-meta');
const followBtn = $<HTMLButtonElement>('follow-btn');
const updateBtn = $<HTMLButtonElement>('update-btn');
const updateBtnText = $('update-btn-text');
const themeBtn = $<HTMLButtonElement>('theme-btn');
const sessSelect = $<HTMLSelectElement>('sess-select');
const chatScroll = $('chat-scroll');
const stickyProgress = $('sticky-progress');
const chatFeed = $('chat-feed');
const newProjBtn = $<HTMLButtonElement>('new-proj-btn');
const newThreadBtn = $<HTMLButtonElement>('new-thread-btn');

// Model dock refs
const modelDock = $('codex-model-dock');
const modelDockPill = $<HTMLButtonElement>('model-dock-pill');
const dockPillModel = $('dock-pill-model');
const dockPillEffort = $('dock-pill-effort');
const fastModeBtn = $<HTMLButtonElement>('fast-mode-btn');
const fastTipTitle = $('fast-tip-title');
const modelSwitchBtn = $<HTMLButtonElement>('model-switch-btn');
const effortBigLabel = $('effort-big-label');
const popModelName = $('pop-model-name');
const effortResetBtn = $<HTMLButtonElement>('effort-reset-btn');
const effortSlider = $('effort-slider');
const effortSliderFill = $('effort-slider-fill');
const effortSliderDots = $('effort-slider-dots');
const effortSliderThumb = $('effort-slider-thumb');
const modelPicker = $('model-picker');
const mpPolicyBtn = $<HTMLButtonElement>('mp-policy-btn');

// Modal refs
const actionModal = $('action-modal');
const modalTitle = $('modal-title');
const modalBody = $('modal-body');
const modalCancel = $<HTMLButtonElement>('modal-cancel');
const modalOk = $<HTMLButtonElement>('modal-ok');

if (isEmbedded && modelDock) {
  modelDock.classList.add('is-embedded');
}

// ---------- Helpers ----------

const EFFORT_LABELS: Record<string, string> = {
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
  ultra: '超高',
};

function effortLabel(e: string): string {
  const k = (e || 'medium').toLowerCase();
  return EFFORT_LABELS[k] || e || '中';
}

// Compact model name for sidebar & header (e.g. "6.2astra", "6.2sol")
function fmtModelName(m?: string): string {
  if (!m) return '默认';
  const raw = m.trim();
  const low = raw.toLowerCase();
  const match = low.match(/^gpt-?(\d+(?:\.\d+)?)(?:-(.+))?$/);
  if (match) {
    const ver = match[1];
    const suffix = (match[2] || '').replace(/-codex$/i, '').replace(/[^a-z0-9]/g, '');
    return suffix ? `${ver}${suffix}` : `gpt${ver}`;
  }
  return raw.length > 16 ? raw.slice(0, 15) + '…' : raw;
}

// Native GPT-style full model name for dock pill, popover & model menu (e.g. "GPT-6.2 Sol")
function fmtModelFull(m?: string): string {
  if (!m) return '默认';
  const raw = m.trim();
  const low = raw.toLowerCase();
  const match = low.match(/^gpt-?(\d+(?:\.\d+)?)(?:-(.+))?$/);
  if (match) {
    const ver = match[1];
    const rest = match[2] || '';
    if (!rest) return `GPT-${ver}`;
    const words = rest
      .split(/[-_\s]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1));
    return `GPT-${ver} ${words.join(' ')}`;
  }
  return raw;
}

function fmtShortTime(ts?: string): string {
  if (!ts) return '';
  // Already formatted like "2026-12-02 18:51:13" or "12-02 18:51"
  const m = ts.match(/(\d{2}-\d{2})\s+(\d{2}:\d{2})/);
  if (m) return `${m[1]} ${m[2]}`;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts.slice(0, 16);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function fmtResetTime(w?: RateWindow | null): string {
  if (!w) return '';
  if (w.resets_fmt) return `重置 ${fmtShortTime(w.resets_fmt)}`;
  if (!w.resets_at) return '';
  const d = new Date(w.resets_at * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `重置 ${mm}-${dd} ${hh}:${mi}`;
}

function fmtDuration(sec?: number | null): string {
  if (sec == null || sec < 0) return '';
  if (sec < 60) return `${Math.round(sec)}秒`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return s > 0 ? `${m}分${s}秒` : `${m}分`;
}

function fmtTokens(n?: number): string {
  if (!n || n <= 0) return '';
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M tokens`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k tokens`;
  return `${n} tokens`;
}

function sessionTitle(s: SessionItem): string {
  if (s.title) return s.title;
  const firstPrompt = (s.turns && s.turns[0]?.prompt) || '';
  const firstLine = firstPrompt.split('\n').map((x) => x.trim()).find(Boolean) || '';
  return firstLine || s.session_id.slice(0, 10);
}

function getActiveSession(state: MonitorState): SessionItem | null {
  const sessions = state.sessions || [];
  if (!sessions.length) return null;
  if (!autoFollow && selectedSessionId) {
    const found = sessions.find((s) => s.session_id === selectedSessionId);
    if (found) return found;
  }
  const running = sessions.find((s) => s.status === 'running');
  if (autoFollow && running) return running;
  const boundId = state.active_thread?.session_id || '';
  if (boundId) {
    const bound = sessions.find((s) => s.session_id === boundId);
    if (bound) return bound;
  }
  if (selectedSessionId) {
    const found = sessions.find((s) => s.session_id === selectedSessionId);
    if (found) return found;
  }
  return sessions[0];
}

const GEMINI_SVG = `<svg class="mini-icon" viewBox="0 0 24 24" aria-hidden="true"><g clip-path="url(#gemStarClip)"><rect width="24" height="24" fill="#4285F4"/><circle cx="4" cy="4" r="14" fill="url(#gemRed)"/><circle cx="4" cy="20" r="14" fill="url(#gemYellow)"/><circle cx="20" cy="20" r="13.5" fill="url(#gemGreen)"/><circle cx="20" cy="4" r="14" fill="url(#gemBlue)"/></g></svg>`;
const CODEX_SVG = `<svg class="mini-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9 5.98 5.98 0 0 0 4.5 2.01 6.06 6.06 0 0 0 5.77-4.21 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.73-7.07zM13.22 22.43a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.8.8 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.5zM3.56 18.3a4.47 4.47 0 0 1-.54-3.01l.14.08 4.78 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06l-4.84 2.79a4.5 4.5 0 0 1-6.13-1.64zM2.3 7.9a4.49 4.49 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.3 7.9zm16.6 3.86-5.84-3.38 2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.1v-5.67a.79.79 0 0 0-.4-.68zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.37 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66zM8.27 12.87 6.25 11.7a.08.08 0 0 1-.04-.06V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08-4.78 2.76a.8.8 0 0 0-.39.68zm1.1-2.37 2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5z"/></svg>`;

// ---------- Transport (HTTP Web Mode vs MCP App Mode) ----------

async function callPluginTool<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (isWebMode) {
    const resp = await fetch('/api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: name, arguments: args }),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return (await resp.json()) as T;
  }
  const res = await app.callServerTool({ name, arguments: args });
  const text = (res?.content || [])
    .map((c: { type?: string; text?: string }) => (c.type === 'text' ? c.text || '' : ''))
    .join('\n')
    .trim();
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return { raw: text } as unknown as T;
  }
}

async function fetchState(forceFull = false): Promise<MonitorState | null> {
  const fp = forceFull ? '' : lastFingerprint;
  if (isWebMode) {
    const qs = new URLSearchParams();
    if (fp) qs.set('last_fingerprint', fp);
    if (selectedSessionId) qs.set('session_id', selectedSessionId);
    const resp = await fetch(`/api/state?${qs.toString()}`, { cache: 'no-store' });
    if (!resp.ok) return null;
    return (await resp.json()) as MonitorState;
  }
  return await callPluginTool<MonitorState>('poll_codex_state', {
    last_fingerprint: fp,
    session_id: selectedSessionId || '',
  });
}

// ---------- Theme ----------

function initTheme(): void {
  const saved = localStorage.getItem('ag-codex-theme') || 'light';
  applyTheme(saved === 'dark' ? 'dark' : 'light');
}

function applyTheme(mode: 'light' | 'dark'): void {
  document.documentElement.dataset.theme = mode;
  localStorage.setItem('ag-codex-theme', mode);
  try {
    applyDocumentTheme(mode);
  } catch {
    // ignore outside MCP host
  }
  if (themeBtn) {
    themeBtn.innerHTML =
      mode === 'dark'
        ? `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="3.6"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M15.3 4.7l-1.4 1.4M6.1 13.9l-1.4 1.4"/></svg><span>浅色</span>`
        : `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16.2 12.1A6.5 6.5 0 0 1 7.9 3.8a6.5 6.5 0 1 0 8.3 8.3z"/></svg><span>深色</span>`;
  }
}

// ---------- Markdown Renderer (with syntax highlighting) ----------

function renderInlineMd(text: string): string {
  const codeSpans: string[] = [];
  let s = text.replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code class="inline-code">${escHtml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });
  s = escHtml(s);
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  s = s.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
  );
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_m, i) => codeSpans[Number(i)] || '');
  return s;
}

function renderMarkdown(md: string): string {
  if (!md) return '';
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  let html = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^```(\S*)\s*$/);
    if (fence) {
      const lang = fence[1] || '';
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      html += `<pre class="md-code"><code>${highlightCode(buf.join('\n'), lang)}</code></pre>`;
      continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      html += '<hr class="md-hr"/>';
      i++;
      continue;
    }
    const hd = line.match(/^(#{1,4})\s+(.+)$/);
    if (hd) {
      const lvl = hd[1].length;
      html += `<div class="md-h md-h${lvl}">${renderInlineMd(hd[2])}</div>`;
      i++;
      continue;
    }
    if (line.startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].startsWith('>')) {
        qLines.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      html += `<blockquote class="md-quote">${qLines.map(renderInlineMd).join('<br/>')}</blockquote>`;
      continue;
    }
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const parseRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(parseRow(lines[i]));
        i++;
      }
      html += `<div class="table-wrap"><table class="md-table"><thead><tr>${headers
        .map((h) => `<th>${renderInlineMd(h)}</th>`)
        .join('')}</tr></thead><tbody>${rows
        .map((r) => `<tr>${r.map((c) => `<td>${renderInlineMd(c)}</td>`).join('')}</tr>`)
        .join('')}</tbody></table></div>`;
      continue;
    }
    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) {
      const items: Array<{ text: string; nested: boolean }> = [];
      while (i < lines.length && /^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i])) {
        const m = lines[i].match(/^(\s*)(?:[-*+]|\d+\.)\s+(.*)$/);
        if (m) items.push({ text: m[2], nested: m[1].length >= 2 });
        i++;
      }
      html += `<ul class="rich-list">${items
        .map((it) => `<li${it.nested ? ' class="nested-li"' : ''}>${renderInlineMd(it.text)}</li>`)
        .join('')}</ul>`;
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const pLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^```/.test(lines[i]) &&
      !/^#{1,4}\s/.test(lines[i]) &&
      !/^>/.test(lines[i]) &&
      !/^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i])
    ) {
      pLines.push(lines[i]);
      i++;
    }
    html += `<p>${pLines.map(renderInlineMd).join('<br/>')}</p>`;
  }
  return html;
}

// ---------- Render Quota Card ----------

function renderQuota(state: MonitorState): void {
  if (!quotaBar) return;
  const rl = state.rate_limits;
  const plan = (rl?.plan_type || state.plan_type || '').toUpperCase();
  const primary = rl?.primary;
  const secondary = rl?.secondary;
  if (!primary && !secondary) {
    quotaBar.innerHTML = `
      <div class="quota-top">
        <span class="quota-title">Codex 额度</span>
        ${plan ? `<span class="quota-plan">${escHtml(plan)}</span>` : ''}
      </div>
      <div class="quota-reset">正在同步额度…</div>`;
    return;
  }
  const barHtml = (label: string, w?: RateWindow | null) => {
    if (!w) return '';
    const rem = Math.max(0, Math.min(100, Math.round(w.remaining_percent ?? 100 - (w.used_percent || 0))));
    const cls = rem <= 10 ? 'crit' : rem <= 25 ? 'warn' : '';
    return `
      <div class="quota-row">
        <div class="quota-row-head"><span>${label}</span><span class="quota-pct">余 ${rem}%</span></div>
        <div class="quota-track"><div class="quota-fill ${cls}" style="width:${rem}%"></div></div>
        ${fmtResetTime(w) ? `<div class="quota-reset">${escHtml(fmtResetTime(w))}</div>` : ''}
      </div>`;
  };
  quotaBar.innerHTML = `
    <div class="quota-top">
      <span class="quota-title">Codex 额度</span>
      ${plan ? `<span class="quota-plan">${escHtml(plan)}</span>` : ''}
    </div>
    ${barHtml('5小时窗口', primary)}
    ${barHtml('7天周额度', secondary)}`;
}

// ---------- Render Sidebar ----------

function renderSidebar(state: MonitorState, activeSess: SessionItem | null): void {
  if (!sideList) return;
  const allSessions = state.sessions || [];
  const projMetas = state.projects || [];
  const boundId = state.active_thread?.session_id || '';
  const activeId = activeSess?.session_id || '';
  const q = searchQuery.trim().toLowerCase();

  if (sessSelect) {
    sessSelect.innerHTML = allSessions
      .map(
        (s) =>
          `<option value="${escHtml(s.session_id)}"${s.session_id === activeId ? ' selected' : ''}>${escHtml(
            (s.project ? `[${s.project}] ` : '') + sessionTitle(s),
          )}</option>`,
      )
      .join('');
  }

  // Group sessions by project_id or project name
  interface Group {
    key: string;
    project_id: string;
    name: string;
    cwd: string;
    order: number;
    sessions: SessionItem[];
  }
  const groupMap = new Map<string, Group>();
  for (const pm of projMetas) {
    const key = pm.project_id || pm.cwd || pm.name;
    groupMap.set(key, {
      key,
      project_id: pm.project_id,
      name: pm.name,
      cwd: pm.cwd,
      order: pm.order ?? 999,
      sessions: [],
    });
  }
  for (const s of allSessions) {
    const key = s.project_id || s.cwd || s.project || '默认项目';
    let g = groupMap.get(key);
    if (!g) {
      g = {
        key,
        project_id: s.project_id || '',
        name: s.project || (s.cwd ? s.cwd.split(/[\\/]/).filter(Boolean).pop() || '默认项目' : '默认项目'),
        cwd: s.cwd || '',
        order: s.project_order ?? 9999,
        sessions: [],
      };
      groupMap.set(key, g);
    }
    g.sessions.push(s);
  }

  const groups = Array.from(groupMap.values())
    .filter((g) => g.sessions.length > 0 || !q)
    .sort((a, b) => a.order - b.order);

  if (!groups.length) {
    sideList.innerHTML = '<div class="empty-side">暂无 Codex 会话</div>';
    return;
  }

  const parts: string[] = [];
  for (const g of groups) {
    const filtered = q
      ? g.sessions.filter(
          (s) =>
            sessionTitle(s).toLowerCase().includes(q) ||
            (g.name || '').toLowerCase().includes(q) ||
            (s.model || '').toLowerCase().includes(q),
        )
      : g.sessions;
    if (q && !filtered.length) continue;

    const hasActive = filtered.some((s) => s.session_id === activeId || s.session_id === boundId);
    const isOpen =
      openProjects.size === 0 ? hasActive || groups.length <= 3 : openProjects.has(g.key) || hasActive || !!q;

    const itemsHtml = filtered
      .map((s) => {
        const isActive = s.session_id === activeId;
        const isBound = s.session_id === boundId;
        const isAg = s.direction === 'ag_to_codex';
        const iconHtml = isAg ? GEMINI_SVG : CODEX_SVG;
        const dotCls = s.status === 'running' ? 'running' : 'done';
        const title = sessionTitle(s);
        const metaTxt = `${fmtModelName(s.model)}${s.updated_fmt ? ' · ' + fmtShortTime(s.updated_fmt) : ''}`;
        return `
          <div class="side-item${isActive ? ' active' : ''}${isBound ? ' is-bound' : ''}" data-sid="${escHtml(s.session_id)}" role="button" tabindex="0">
            <div class="side-item-head">
              <span class="side-title" title="${escHtml(title)}">${escHtml(title)}</span>
              ${isBound ? '<span class="bound-tag">当前任务</span>' : ''}
              <span class="row-acts">
                <button class="row-icon-btn" data-act="rename-thread" data-sid="${escHtml(s.session_id)}" data-title="${escHtml(title)}" title="重命名对话">✎</button>
                <button class="row-icon-btn danger" data-act="delete-thread" data-sid="${escHtml(s.session_id)}" title="删除对话">✕</button>
              </span>
              <span class="status-dot ${dotCls}"></span>
            </div>
            <div class="side-meta">
              <span class="dir-icons">${iconHtml}</span>
              <span class="side-meta-txt">${escHtml(metaTxt)}</span>
            </div>
          </div>`;
      })
      .join('');

    const projActs = g.project_id
      ? `<span class="row-acts">
           <button class="row-icon-btn" data-act="rename-proj" data-pid="${escHtml(g.project_id)}" data-name="${escHtml(g.name)}" title="重命名项目">✎</button>
           <button class="row-icon-btn danger" data-act="delete-proj" data-pid="${escHtml(g.project_id)}" data-name="${escHtml(g.name)}" title="移除项目">✕</button>
         </span>`
      : '';

    parts.push(`
      <details class="proj-group" data-pkey="${escHtml(g.key)}"${isOpen ? ' open' : ''}>
        <summary class="proj-head">
          <svg class="proj-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 3.5L10.5 8 6 12.5"/></svg>
          <svg class="proj-folder" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M2.5 6.2A1.7 1.7 0 0 1 4.2 4.5h3.5l1.6 1.8h6.5a1.7 1.7 0 0 1 1.7 1.7v6.3a1.7 1.7 0 0 1-1.7 1.7H4.2a1.7 1.7 0 0 1-1.7-1.7V6.2z"/></svg>
          <span class="proj-name" title="${escHtml(g.cwd || g.name)}">${escHtml(g.name)}</span>
          ${projActs}
          <span class="proj-count">${filtered.length}</span>
        </summary>
        <div class="proj-items">${itemsHtml}</div>
      </details>`);
  }

  sideList.innerHTML = parts.join('') || '<div class="empty-side">未匹配到相关对话</div>';
}

// ---------- Sticky Progress Bar ----------

function updateStickyProgress(): void {
  if (!stickyProgress) return;
  const sess = getActiveSession(currentState);
  const turns = sess?.turns || [];
  const lastTurn = turns.length ? turns[turns.length - 1] : null;
  const isRunning = sess?.status === 'running' || lastTurn?.status === 'running';

  if (isRunning && lastTurn) {
    const turnKey = `${sess?.session_id}:${lastTurn.turn_id}`;
    lastRunningTurnKey = turnKey;
    const startedMs = lastTurn.started_ms || (lastTurn.started_at ? new Date(lastTurn.started_at).getTime() : Date.now());
    const elapsedSec = Math.max(0, Math.floor((Date.now() - startedMs) / 1000));
    const cmds = lastTurn.cmd_count || 0;
    const files = (lastTurn.files || []).length;
    const pct = Math.min(
      94,
      Math.max(12, Math.round(14 + Math.min(48, elapsedSec * 0.45) + Math.min(24, cmds * 3.5) + Math.min(10, files * 2.5))),
    );
    const stats = [
      cmds > 0 ? `${cmds} 条命令` : '',
      files > 0 ? `${files} 处改动` : '',
      fmtDuration(elapsedSec),
    ]
      .filter(Boolean)
      .join(' · ');
    stickyProgress.classList.remove('is-done');
    stickyProgress.style.display = 'flex';
    stickyProgress.innerHTML = `
      <div class="prog-head">
        <span><span class="spinner" style="margin-right:6px;vertical-align:-1px"></span>Codex 正在执行中${stats ? ' · ' + escHtml(stats) : ''}</span>
        <span class="mono">${pct}%</span>
      </div>
      <div class="prog-track"><div class="prog-fill" style="width:${pct}%"></div></div>`;
    return;
  }

  if (lastRunningTurnKey && sess && lastTurn && `${sess.session_id}:${lastTurn.turn_id}` === lastRunningTurnKey) {
    lastRunningTurnKey = '';
    doneBannerUntil = Date.now() + 4500;
    doneBannerLabel =
      lastTurn.status === 'rate_limited'
        ? '额度已达上限'
        : lastTurn.status === 'aborted' || lastTurn.status === 'stopped'
          ? '已中止'
          : '本轮执行完成';
  }

  if (Date.now() < doneBannerUntil) {
    stickyProgress.classList.add('is-done');
    stickyProgress.style.display = 'flex';
    stickyProgress.innerHTML = `
      <div class="prog-head">
        <span>✓ ${escHtml(doneBannerLabel)}</span>
        <span class="mono">100%</span>
      </div>
      <div class="prog-track"><div class="prog-fill" style="width:100%"></div></div>`;
    return;
  }

  stickyProgress.style.display = 'none';
}

// ---------- Render Header & Chat Feed ----------

function renderHeader(sess: SessionItem | null, state: MonitorState): void {
  if (!threadMeta) return;
  if (!sess) {
    threadMeta.innerHTML = `<div class="thread-name">等待 Codex 任务…</div><div class="thread-sub">派发任务或从左侧选择对话</div>`;
    return;
  }
  const isBound = sess.session_id === (state.active_thread?.session_id || '');
  const isRunning = sess.status === 'running';
  const dirLabel = sess.direction === 'ag_to_codex' ? 'Antigravity → Codex' : 'Codex Desktop';
  const turns = sess.turns || [];
  const lastTok = turns.length ? turns[turns.length - 1]?.tokens : null;
  const subParts = [
    dirLabel,
    fmtModelName(sess.model),
    sess.effort || '',
    turns.length ? `${turns.length} 轮` : '',
    fmtTokens(sess.tokens_used || lastTok?.total),
    lastTok?.cached_pct != null ? `${Math.round(lastTok.cached_pct)}% 缓存` : '',
  ].filter(Boolean);

  const title = sessionTitle(sess);
  const fullTitle = (sess.project ? `${sess.project} · ` : '') + title;

  threadMeta.innerHTML = `
    <div class="thread-title-group">
      <div class="thread-title-row">
        ${isRunning ? '<span class="header-run-dot" title="执行中"></span>' : ''}
        <span class="thread-name" title="${escHtml(fullTitle)}">${escHtml(fullTitle)}</span>
        <button id="bind-pill" class="bind-pill${isBound ? '' : ' is-unbound'}" type="button"
          data-sid="${escHtml(sess.session_id)}"
          data-cwd="${escHtml(sess.cwd || '')}"
          data-title="${escHtml(title)}"
          data-proj="${escHtml(sess.project || '')}"
          data-bound="${isBound ? '1' : '0'}">
          ${isBound ? '已绑定为当前任务对话 · 解除' : '绑定为当前任务对话'}
        </button>
        ${
          isRunning
            ? `<button id="stop-task-btn" class="stop-task-btn" type="button" data-sid="${escHtml(sess.session_id)}" data-did="${escHtml((sess.dispatch_ids || [])[0] || '')}">中止任务</button>`
            : ''
        }
      </div>
      <div class="thread-sub">${escHtml(subParts.join(' · '))}</div>
    </div>`;
}

function renderTraceEvent(ev: TraceEvent, sid: string, tid: string, idx: number): string {
  const drawerKey = `${sid}:${tid}:ev:${idx}`;
  const isOpenAttr = openDrawers.has(drawerKey) ? ' open' : '';
  const kind = ev.kind || '';

  if (kind === 'commentary') {
    return `<div class="step step-note"><span class="step-icon">✦</span><div class="step-text">${renderMarkdown(ev.text || '')}</div></div>`;
  }

  if (kind === 'notice') {
    return `<div class="step step-note" style="border-color:var(--amber);background:var(--amber-soft);color:var(--ink)"><span class="step-icon">⏳</span><div class="step-text">${escHtml(ev.text || '')}</div></div>`;
  }

  if (kind === 'command') {
    const cmd = ev.cmd || ev.command || '';
    const exitCode = ev.exit_code;
    const isErr = typeof exitCode === 'number' && exitCode !== 0;
    const isRun = ev.status === 'running' || (exitCode == null && !ev.output);
    const pillCls = isRun ? 'st-run' : isErr ? 'st-err' : 'st-ok';
    const pillTxt = isRun ? '运行中' : isErr ? `exit ${exitCode}` : 'ok';
    const outHtml = renderCommandOutput(ev.output || '');
    const truncBtn = ev.truncated
      ? `<button class="expand-full-btn" type="button" data-sid="${escHtml(sid)}" data-tid="${escHtml(tid)}">查看完整输出</button>`
      : '';
    return `
      <details class="step-box" data-dkey="${escHtml(drawerKey)}"${isOpenAttr}>
        <summary>
          <span class="step-icon">$</span>
          <span class="cmd-preview" title="${escHtml(cmd)}">${highlightCommand(cmd)}</span>
          <span class="step-pill ${pillCls}">${pillTxt}</span>
        </summary>
        ${outHtml}
        ${truncBtn}
      </details>`;
  }

  if (kind === 'file_change') {
    const changes: FileChange[] =
      ev.changes && ev.changes.length
        ? ev.changes
        : ev.path
          ? [{ path: ev.path, kind: ev.change_kind || 'update', diff: ev.diff, truncated: ev.truncated }]
          : [];
    return changes
      .map((ch, cIdx) => {
        const fKey = `${drawerKey}:f:${cIdx}`;
        const fOpen = openDrawers.has(fKey) ? ' open' : '';
        const k = (ch.kind || ch.change_kind || 'update').toLowerCase();
        const kCls = k.includes('add') || k.includes('create') ? 'k-add' : k.includes('del') ? 'k-del' : 'k-upd';
        const kLbl = k.includes('add') || k.includes('create') ? '新增' : k.includes('del') ? '删除' : '修改';
        const truncBtn = ch.truncated
          ? `<button class="expand-full-btn" type="button" data-sid="${escHtml(sid)}" data-tid="${escHtml(tid)}">查看完整 Diff</button>`
          : '';
        return `
          <details class="step-box" data-dkey="${escHtml(fKey)}"${fOpen}>
            <summary>
              <span class="file-kind ${kCls}">${kLbl}</span>
              <span class="file-name" title="${escHtml(ch.path)}">${escHtml(ch.path)}</span>
              <span class="diff-hint">查看 diff</span>
            </summary>
            <div class="diff-view">${renderHighlightedDiff(ch.diff || '')}</div>
            ${truncBtn}
          </details>`;
      })
      .join('');
  }

  return '';
}

function renderChat(sess: SessionItem | null): void {
  if (!chatFeed) return;
  if (!sess) {
    chatFeed.innerHTML = `
      <div class="empty-chat">
        <div class="empty-emblem">✦</div>
        <div class="empty-title">antigravity × codex</div>
        <div class="empty-sub">从左侧选择对话，或在 Antigravity 中派发工科任务自动接入实时监控。</div>
      </div>`;
    return;
  }

  const turns = sess.turns || [];
  if (!turns.length) {
    chatFeed.innerHTML = `
      <div class="empty-chat">
        <div class="empty-emblem">✦</div>
        <div class="empty-title">${escHtml(sessionTitle(sess))}</div>
        <div class="empty-sub">暂无执行记录，等待派单开始…</div>
      </div>`;
    return;
  }

  const wasAtBottom = chatScroll ? chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight < 64 : false;
  const sid = sess.session_id;

  const html = turns
    .map((rawTurn, idx) => {
      const cacheKey = `${sid}:${rawTurn.turn_id}`;
      const t = fullTurnsCache.get(cacheKey) || rawTurn;
      const roundNo = idx + 1;
      const isRunning = t.status === 'running';
      const isRateLimited = t.status === 'rate_limited';
      const isStopped = t.status === 'stopped' || t.status === 'aborted';
      const isAg = sess.direction === 'ag_to_codex';

      const promptText = t.prompt || '';
      const promptLines = promptText.split('\n');
      let promptHtml = '';
      if (promptLines.length > 8 || promptText.length > 480) {
        const preview = promptLines.slice(0, 6).join('\n').slice(0, 380);
        promptHtml = `
          <div class="rich-body">${renderMarkdown(preview)}</div>
          <details class="more-prompt">
            <summary>展开完整派单内容（共 ${promptLines.length} 行）</summary>
            <pre class="prompt-full">${escHtml(promptText)}</pre>
          </details>`;
      } else {
        promptHtml = `<div class="rich-body">${renderMarkdown(promptText)}</div>`;
      }

      const events = t.events || [];
      const traceKey = `${sid}:${t.turn_id}:trace`;
      const traceOpen = isRunning || openDrawers.has(traceKey) ? ' open' : '';
      const statusBadge = isRunning
        ? '<span class="live-chip"><span class="pulse-dot"></span>执行中</span>'
        : isRateLimited
          ? '<span class="step-pill st-run">额度已达上限</span>'
          : isStopped
            ? '<span class="step-pill st-err">已中止</span>'
            : '<span class="step-pill st-ok">已完成</span>';

      const traceSummaryParts = [
        t.cmd_count ? `${t.cmd_count} 条命令` : '',
        t.files?.length ? `${t.files.length} 个文件` : '',
        fmtDuration(t.duration_s),
      ].filter(Boolean);

      const traceHtml =
        events.length || isRunning || t.cmd_count
          ? `
            <details class="trace-drawer${isRunning ? ' is-running' : ''}" data-dkey="${escHtml(traceKey)}"${traceOpen}>
              <summary class="trace-summary">
                <span class="trace-icon">${isRunning ? '<span class="spinner"></span>' : '✦'}</span>
                <span class="trace-label">${statusBadge}${traceSummaryParts.length ? ' · ' + escHtml(traceSummaryParts.join(' · ')) : ''}</span>
                <span class="trace-chevron">▾</span>
              </summary>
              <div class="trace-body">
                ${events.map((ev, eIdx) => renderTraceEvent(ev, sid, t.turn_id, eIdx)).join('')}
                ${isRunning && !events.length ? '<div class="thinking-line"><span class="typing-dots"><span></span><span></span><span></span></span><span>Codex 正在思考与规划…</span></div>' : ''}
              </div>
            </details>`
          : '';

      const errCard =
        t.error_message && (isRateLimited || isStopped || t.status === 'error')
          ? `<div class="reply-card" style="border-color:var(--amber);background:var(--amber-soft);font-size:12.5px">⏳ ${escHtml(t.error_message)}</div>`
          : '';

      const touchedFiles = (t.files || []).slice(0, 12);
      const touchedHtml = touchedFiles.length
        ? `<div class="touched-row">${touchedFiles
            .map((f) => {
              const k = (f.kind || '').toLowerCase();
              const mark = k.includes('add') ? '+' : k.includes('del') ? '-' : '~';
              return `<span class="touched-chip"><span class="chip-mark">${mark}</span>${escHtml(f.path)}</span>`;
            })
            .join('')}</div>`
        : '';

      const answerHtml = t.final_message
        ? `<div class="reply-card"><div class="rich-body">${renderMarkdown(t.final_message)}</div>${touchedHtml}</div>`
        : '';

      const perTurnStop = isRunning
        ? `<button class="stop-task-btn stop-turn-btn" type="button" data-sid="${escHtml(sid)}" data-did="${escHtml(t.dispatch_id || (sess.dispatch_ids || [])[0] || '')}">中止本单</button>`
        : '';

      return `
        <div class="round-pair">
          <div class="msg-row from-right">
            <div class="msg-col ag-col">
              <div class="speaker-line right">
                ${t.started_fmt ? `<span class="speaker-time">${escHtml(fmtShortTime(t.started_fmt))}</span>` : ''}
                <span class="round-tag">第${roundNo}轮${isAg ? '派单' : '对话'}</span>
                <span class="speaker-name">${isAg ? 'Antigravity' : 'User'}</span>
                <span class="avatar">${isAg ? GEMINI_SVG : '👤'}</span>
              </div>
              <div class="bubble-dispatch">${promptHtml}</div>
            </div>
          </div>

          <div class="msg-row from-left">
            <div class="msg-col codex-col">
              <div class="speaker-line">
                <span class="avatar">${CODEX_SVG}</span>
                <span class="speaker-name">Codex</span>
                <span class="model-tag">${escHtml(fmtModelName(t.model || sess.model))}${t.effort || sess.effort ? ' · ' + escHtml(t.effort || sess.effort || '') : ''}</span>
                ${perTurnStop}
              </div>
              <div class="exec-content">
                ${traceHtml}
                ${errCard}
                ${answerHtml}
              </div>
            </div>
          </div>
        </div>`;
    })
    .join('');

  chatFeed.innerHTML = html;

  const newSessKey = `${sid}:${turns.length}`;
  if (chatScroll && (autoFollow || wasAtBottom || newSessKey !== lastRenderedSessionKey)) {
    chatScroll.scrollTop = chatScroll.scrollHeight;
  }
  lastRenderedSessionKey = newSessKey;
}

// ---------- Native GPT-style Bottom-Right Dock ----------

function getAllowedEffortsForModel(modelSlug: string, state: MonitorState): string[] {
  const plan = (state.plan_type || state.rate_limits?.plan_type || '').toLowerCase();
  const isPro = plan === 'pro' || plan === 'enterprise' || plan === 'team';
  const defaultStops = isPro ? ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] : ['low', 'medium', 'high', 'xhigh', 'ultra'];
  const models = state.available_models || [];
  const found = models.find((m) => m.slug === modelSlug);
  let list = found?.efforts && found.efforts.length >= 2 ? [...found.efforts] : defaultStops;
  if (!isPro) {
    list = list.filter((e) => e.toLowerCase() !== 'max');
  }
  return list.length ? list : defaultStops;
}

function syncModelDockFromState(state: MonitorState): void {
  const mc = state.model_config;
  if (!mc) return;
  if (!isSliderDragging) {
    draftModel = mc.model || '';
    draftEffort = mc.effort || 'medium';
    draftFast = Boolean(mc.fast_mode);
    draftPolicy = mc.model_policy === 'inherit_only' ? 'inherit_only' : 'allow_override';
  }
  renderModelDock(state);
}

function renderModelDock(state?: MonitorState): void {
  const st = state || currentState;
  const defaultSlug = st.available_models?.[0]?.slug || '';
  const effModel = draftModel || defaultSlug;
  const efforts = getAllowedEffortsForModel(effModel, st);
  let idx = efforts.findIndex((e) => e.toLowerCase() === (draftEffort || 'medium').toLowerCase());
  if (idx < 0) idx = Math.min(1, efforts.length - 1);
  const activeEff = efforts[idx] || 'medium';

  if (dockPillModel) dockPillModel.textContent = fmtModelFull(effModel);
  if (dockPillEffort) dockPillEffort.textContent = effortLabel(activeEff);
  if (modelDockPill) {
    modelDockPill.classList.toggle('is-fast', draftFast);
    modelDockPill.setAttribute('aria-expanded', dockOpen ? 'true' : 'false');
  }
  if (effortBigLabel) effortBigLabel.textContent = effortLabel(activeEff);
  if (popModelName) popModelName.textContent = fmtModelFull(effModel);

  // Fast mode button (strictly manual)
  if (fastModeBtn) {
    fastModeBtn.classList.toggle('is-on', draftFast);
    fastModeBtn.setAttribute('aria-pressed', draftFast ? 'true' : 'false');
  }
  if (fastTipTitle) {
    fastTipTitle.textContent = draftFast ? '1.5 倍速度（已开启）' : '1.5 倍速度（关闭）';
  }

  // Policy lock button
  if (mpPolicyBtn) {
    const locked = draftPolicy === 'inherit_only';
    mpPolicyBtn.classList.toggle('is-locked', locked);
    mpPolicyBtn.textContent = locked ? '强制继承面板' : '允许按单指定';
    mpPolicyBtn.title = locked
      ? '已锁定：run-codex.ps1 将忽略脚本入参，强制使用面板模型与推理强度'
      : '默认：允许派单脚本按任务覆盖模型与推理强度';
  }

  // Effort slider geometry
  const n = efforts.length;
  const pct = n <= 1 ? 0 : (idx / (n - 1)) * 100;
  const leftExpr = `calc(15px + (100% - 30px) * ${pct / 100})`;
  const fillExpr = `calc(30px + (100% - 30px) * ${pct / 100})`;
  if (effortSliderThumb) effortSliderThumb.style.left = leftExpr;
  if (effortSliderFill) effortSliderFill.style.width = fillExpr;
  if (effortSliderDots) {
    effortSliderDots.innerHTML = efforts
      .map((_e, i) => `<span class="effort-dot${i < idx ? ' is-passed' : ''}"></span>`)
      .join('');
  }

  // Model list
  if (modelPicker) {
    const models = st.available_models || [];
    const chkSvg = `<svg class="model-opt-chk" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg>`;
    const defaultOpt = `
      <button class="model-opt${!draftModel ? ' is-active' : ''}" type="button" data-model="">
        <span class="model-opt-main"><span>默认</span><span class="model-opt-sub">推荐模型集</span></span>
        ${!draftModel ? chkSvg : ''}
      </button>`;
    const listHtml = models
      .map((m) => {
        const active = draftModel === m.slug;
        return `
          <button class="model-opt${active ? ' is-active' : ''}" type="button" data-model="${escHtml(m.slug)}">
            <span class="model-opt-main"><span>${escHtml(fmtModelFull(m.slug))}</span></span>
            ${active ? chkSvg : ''}
          </button>`;
      })
      .join('');
    modelPicker.innerHTML = defaultOpt + listHtml;
  }

  if (modelDock) {
    modelDock.classList.toggle('is-open', dockOpen);
    modelDock.classList.toggle('show-models', dockOpen && dockShowModels);
  }
}

async function commitModelConfig(): Promise<void> {
  try {
    const res = await callPluginTool<MonitorState>('set_codex_model', {
      model: draftModel,
      effort: draftEffort,
      fast_mode: draftFast,
      model_policy: draftPolicy,
    });
    if (res && res.sessions) renderAll(res);
    else await pollNow(true);
  } catch (err) {
    console.error('set_codex_model failed:', err);
  }
}

// ---------- Modal Dialog ----------

function openModal(
  title: string,
  bodyHtml: string,
  okText = '确定',
  showCancel = true,
): Promise<Record<string, string> | null> {
  if (!actionModal || !modalTitle || !modalBody || !modalOk || !modalCancel) {
    return Promise.resolve(null);
  }
  modalTitle.textContent = title;
  modalBody.innerHTML = bodyHtml;
  modalOk.textContent = okText;
  modalCancel.style.display = showCancel ? '' : 'none';
  actionModal.classList.add('open');
  const firstInput = modalBody.querySelector('input') as HTMLInputElement | null;
  if (firstInput) setTimeout(() => firstInput.focus(), 30);
  return new Promise((resolve) => {
    modalResolve = resolve;
  });
}

function closeModal(result: Record<string, string> | null): void {
  if (actionModal) actionModal.classList.remove('open');
  const r = modalResolve;
  modalResolve = null;
  if (r) r(result);
}

modalCancel?.addEventListener('click', () => closeModal(null));
modalOk?.addEventListener('click', () => {
  const vals: Record<string, string> = {};
  modalBody?.querySelectorAll('input').forEach((inp) => {
    const el = inp as HTMLInputElement;
    if (el.name) vals[el.name] = el.value.trim();
  });
  closeModal(vals);
});
actionModal?.addEventListener('click', (e) => {
  if (e.target === actionModal) closeModal(null);
});

// ---------- Update Checker ----------

async function runUpdateCheck(silent = true): Promise<void> {
  try {
    const res = await callPluginTool<UpdateCheckResult>('check_update', { force: !silent });
    updateInfo = res;
    if (updateBtn && updateBtnText) {
      if (res.has_update && res.latest_version) {
        updateBtn.classList.add('has-update');
        updateBtnText.textContent = `发现 v${res.latest_version}`;
      } else {
        updateBtn.classList.remove('has-update');
        updateBtnText.textContent = '更新';
      }
    }
    if (!silent) {
      await showUpdateModal();
    }
  } catch (err) {
    if (!silent) {
      await openModal('检查更新失败', `<div style="font-size:12px;color:var(--crimson)">${escHtml(String(err))}</div>`, '知道了', false);
    }
  }
}

async function showUpdateModal(): Promise<void> {
  const info = updateInfo;
  if (!info || info.error) {
    await openModal(
      '检查更新',
      `<div style="font-size:12.5px;color:var(--ink-2)">${escHtml(info?.error || '未能获取最新版本信息')}</div>`,
      '关闭',
      false,
    );
    return;
  }
  if (!info.has_update) {
    await openModal(
      '已是最新版本',
      `<div style="font-size:12.5px;color:var(--ink-2)">当前版本：<strong>v${escHtml(info.current_version || '1.4.0')}</strong>，已是最新。</div>`,
      '好的',
      false,
    );
    return;
  }
  const hasRunning = (currentState.sessions || []).some((s) => s.status === 'running');
  const body = `
    <div style="font-size:12.5px;color:var(--ink-2);line-height:1.55">
      <div>当前版本：<code>v${escHtml(info.current_version)}</code> → 最新版本：<strong>v${escHtml(info.latest_version)}</strong></div>
      ${info.notes ? `<pre class="prompt-full" style="max-height:180px">${escHtml(info.notes)}</pre>` : ''}
      ${hasRunning ? '<div style="margin-top:8px;color:var(--crimson)">当前有运行中的 Codex 任务，请先等待完成或中止后再更新。</div>' : ''}
    </div>`;
  const ans = await openModal(
    `发现新版本 v${info.latest_version}`,
    body,
    hasRunning ? '知道了' : '立即安装更新',
    !hasRunning,
  );
  if (ans && !hasRunning) {
    try {
      const r = await callPluginTool<{ ok?: boolean; message?: string; error?: string }>('install_update', {
        zip_url: info.zip_url || '',
      });
      await openModal(
        r.ok ? '更新已安装' : '安装失败',
        `<div style="font-size:12.5px;color:var(--ink-2)">${escHtml(r.message || r.error || '完成，请刷新页面或重启监控服务。')}</div>`,
        '知道了',
        false,
      );
    } catch (e) {
      await openModal('安装失败', `<div style="font-size:12px;color:var(--crimson)">${escHtml(String(e))}</div>`, '关闭', false);
    }
  }
}

// ---------- Main Poll Loop ----------

function renderAll(state: MonitorState): void {
  currentState = state;
  if (state.fingerprint) lastFingerprint = state.fingerprint;
  const activeSess = getActiveSession(state);
  if (!selectedSessionId && activeSess) {
    selectedSessionId = activeSess.session_id;
  }
  renderQuota(state);
  renderSidebar(state, activeSess);
  renderHeader(activeSess, state);
  renderChat(activeSess);
  syncModelDockFromState(state);
  updateStickyProgress();
}

async function pollNow(forceFull = false): Promise<void> {
  if (pollInFlight) return;
  pollInFlight = true;
  try {
    const st = await fetchState(forceFull);
    if (!st) return;
    if (st.fingerprint) lastFingerprint = st.fingerprint;
    if (st.changed === false && !forceFull) {
      updateStickyProgress();
      return;
    }
    renderAll(st);
  } catch (err) {
    console.warn('poll error:', err);
  } finally {
    pollInFlight = false;
  }
}

// ---------- Event Listeners ----------

followBtn?.addEventListener('click', () => {
  autoFollow = !autoFollow;
  followBtn.classList.toggle('is-on', autoFollow);
  followBtn.setAttribute('aria-pressed', autoFollow ? 'true' : 'false');
  if (autoFollow) pollNow(true);
});

themeBtn?.addEventListener('click', () => {
  const cur = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
});

updateBtn?.addEventListener('click', () => {
  runUpdateCheck(false);
});

sideSearch?.addEventListener('input', () => {
  searchQuery = sideSearch.value;
  renderSidebar(currentState, getActiveSession(currentState));
});

sessSelect?.addEventListener('change', () => {
  selectedSessionId = sessSelect.value;
  autoFollow = false;
  followBtn?.classList.remove('is-on');
  pollNow(true);
});

// Sidebar click delegation
sideList?.addEventListener(
  'toggle',
  (e) => {
    const det = e.target as HTMLDetailsElement;
    if (det?.matches('details.proj-group') && det.dataset.pkey) {
      if (det.open) openProjects.add(det.dataset.pkey);
      else openProjects.delete(det.dataset.pkey);
    }
  },
  true,
);

sideList?.addEventListener('click', async (e) => {
  const target = e.target as HTMLElement;
  const actBtn = target.closest<HTMLElement>('[data-act]');
  if (actBtn) {
    e.stopPropagation();
    e.preventDefault();
    const act = actBtn.dataset.act;
    if (act === 'rename-thread') {
      const sid = actBtn.dataset.sid || '';
      const cur = actBtn.dataset.title || '';
      const res = await openModal('重命名对话', `<label class="modal-field">新名称<input name="title" value="${escHtml(cur)}"/></label>`);
      if (res?.title) {
        const st = await callPluginTool<MonitorState>('manage_codex_thread', { action: 'rename', session_id: sid, title: res.title });
        if (st?.sessions) renderAll(st);
        else await pollNow(true);
      }
    } else if (act === 'delete-thread') {
      const sid = actBtn.dataset.sid || '';
      const res = await openModal('删除对话', '<div style="font-size:12.5px;color:var(--ink-2)">确定从列表中隐藏/归档该对话？</div>', '删除');
      if (res) {
        const st = await callPluginTool<MonitorState>('manage_codex_thread', { action: 'delete', session_id: sid });
        if (st?.sessions) renderAll(st);
        else await pollNow(true);
      }
    } else if (act === 'rename-proj') {
      const pid = actBtn.dataset.pid || '';
      const cur = actBtn.dataset.name || '';
      const res = await openModal('重命名项目', `<label class="modal-field">项目显示名称<input name="name" value="${escHtml(cur)}"/></label>`);
      if (res?.name) {
        const st = await callPluginTool<MonitorState>('manage_codex_project', { action: 'rename', project_id: pid, name: res.name });
        if (st?.sessions) renderAll(st);
        else await pollNow(true);
      }
    } else if (act === 'delete-proj') {
      const pid = actBtn.dataset.pid || '';
      const name = actBtn.dataset.name || pid;
      const res = await openModal('移除项目', `<div style="font-size:12.5px;color:var(--ink-2)">确定移除项目分组 <strong>${escHtml(name)}</strong>？</div>`, '移除');
      if (res) {
        const st = await callPluginTool<MonitorState>('manage_codex_project', { action: 'delete', project_id: pid });
        if (st?.sessions) renderAll(st);
        else await pollNow(true);
      }
    }
    return;
  }

  const item = target.closest<HTMLElement>('.side-item[data-sid]');
  if (item?.dataset.sid) {
    selectedSessionId = item.dataset.sid;
    autoFollow = false;
    followBtn?.classList.remove('is-on');
    await pollNow(true);
  }
});

// New project & new thread buttons
newProjBtn?.addEventListener('click', async () => {
  const res = await openModal(
    '新建项目',
    `<label class="modal-field">项目目录路径<input name="root_path" placeholder="例如 E:\\Star-CCM+automation"/></label>
     <label class="modal-field">显示名称（可选）<input name="name" placeholder="项目别名"/></label>`,
    '创建',
  );
  if (res?.root_path) {
    const st = await callPluginTool<MonitorState>('manage_codex_project', {
      action: 'create',
      root_path: res.root_path,
      name: res.name || '',
    });
    if (st?.sessions) renderAll(st);
    else await pollNow(true);
  }
});

newThreadBtn?.addEventListener('click', async () => {
  const actSess = getActiveSession(currentState);
  const defaultCwd = actSess?.cwd || currentState.active_thread?.cwd || '';
  const res = await openModal(
    '新建对话',
    `<label class="modal-field">工作目录<input name="cwd" value="${escHtml(defaultCwd)}" placeholder="项目目录路径"/></label>
     <label class="modal-field">对话标题（可选）<input name="title" placeholder="新任务对话"/></label>`,
    '创建',
  );
  if (res?.cwd) {
    const st = await callPluginTool<MonitorState>('manage_codex_thread', {
      action: 'create',
      cwd: res.cwd,
      title: res.title || '',
    });
    if (st?.sessions) renderAll(st);
    else await pollNow(true);
  }
});

// Header bind / stop actions
threadMeta?.addEventListener('click', async (e) => {
  const target = e.target as HTMLElement;
  const bindBtn = target.closest<HTMLElement>('#bind-pill');
  if (bindBtn) {
    const sid = bindBtn.dataset.sid || '';
    const isBound = bindBtn.dataset.bound === '1';
    const st = await callPluginTool<MonitorState>('select_codex_thread', {
      session_id: isBound ? '' : sid,
      cwd: isBound ? '' : bindBtn.dataset.cwd || '',
      title: isBound ? '' : bindBtn.dataset.title || '',
      project: isBound ? '' : bindBtn.dataset.proj || '',
    });
    if (st?.sessions) renderAll(st);
    else await pollNow(true);
    return;
  }
  const stopBtn = target.closest<HTMLElement>('#stop-task-btn');
  if (stopBtn) {
    const sid = stopBtn.dataset.sid || '';
    const did = stopBtn.dataset.did || '';
    const st = await callPluginTool<MonitorState>('stop_codex_task', {
      session_id: sid,
      dispatch_id: did,
      reason: '用户点击中止任务',
    });
    if (st?.sessions) renderAll(st);
    else await pollNow(true);
  }
});

// Chat feed delegation: drawer open state, "查看完整", per-turn stop
chatFeed?.addEventListener(
  'toggle',
  (e) => {
    const det = e.target as HTMLDetailsElement;
    if (det?.dataset.dkey) {
      if (det.open) openDrawers.add(det.dataset.dkey);
      else openDrawers.delete(det.dataset.dkey);
    }
  },
  true,
);

chatFeed?.addEventListener('click', async (e) => {
  const target = e.target as HTMLElement;
  const expandBtn = target.closest<HTMLButtonElement>('.expand-full-btn');
  if (expandBtn) {
    const sid = expandBtn.dataset.sid || '';
    const tid = expandBtn.dataset.tid || '';
    expandBtn.disabled = true;
    expandBtn.textContent = '加载完整内容…';
    try {
      const res = await callPluginTool<{ turn?: Turn }>('get_full_turn', { session_id: sid, turn_id: tid });
      if (res?.turn) {
        fullTurnsCache.set(`${sid}:${tid}`, res.turn);
        renderChat(getActiveSession(currentState));
      }
    } catch (err) {
      expandBtn.disabled = false;
      expandBtn.textContent = '加载失败，重试';
      console.error('get_full_turn failed:', err);
    }
    return;
  }
  const stopTurnBtn = target.closest<HTMLButtonElement>('.stop-turn-btn');
  if (stopTurnBtn) {
    const sid = stopTurnBtn.dataset.sid || '';
    const did = stopTurnBtn.dataset.did || '';
    stopTurnBtn.disabled = true;
    stopTurnBtn.textContent = '中止中…';
    const st = await callPluginTool<MonitorState>('stop_codex_task', {
      session_id: sid,
      dispatch_id: did,
      reason: '中止本单',
    });
    if (st?.sessions) renderAll(st);
    else await pollNow(true);
  }
});

// ---------- Model Dock Interactions ----------

modelDockPill?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (dockOpen && dockShowModels) {
    dockShowModels = false;
  } else {
    dockOpen = !dockOpen;
    dockShowModels = false;
  }
  renderModelDock();
});

modelSwitchBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  dockShowModels = true;
  renderModelDock();
});

fastModeBtn?.addEventListener('click', async (e) => {
  e.stopPropagation();
  draftFast = !draftFast;
  renderModelDock();
  await commitModelConfig();
});

effortResetBtn?.addEventListener('click', async (e) => {
  e.stopPropagation();
  draftEffort = 'medium';
  draftFast = false;
  renderModelDock();
  await commitModelConfig();
});

mpPolicyBtn?.addEventListener('click', async (e) => {
  e.stopPropagation();
  draftPolicy = draftPolicy === 'inherit_only' ? 'allow_override' : 'inherit_only';
  renderModelDock();
  await commitModelConfig();
});

modelPicker?.addEventListener('click', async (e) => {
  const opt = (e.target as HTMLElement).closest<HTMLButtonElement>('.model-opt');
  if (!opt) return;
  e.stopPropagation();
  draftModel = opt.dataset.model || '';
  const allowed = getAllowedEffortsForModel(draftModel || currentState.available_models?.[0]?.slug || '', currentState);
  if (!allowed.includes(draftEffort)) {
    draftEffort = allowed.includes('medium') ? 'medium' : allowed[0] || 'medium';
  }
  dockShowModels = false;
  renderModelDock();
  await commitModelConfig();
});

function setEffortFromClientX(clientX: number): void {
  if (!effortSlider) return;
  const rect = effortSlider.getBoundingClientRect();
  const efforts = getAllowedEffortsForModel(draftModel || currentState.available_models?.[0]?.slug || '', currentState);
  if (!efforts.length) return;
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left - 15) / Math.max(1, rect.width - 30)));
  const idx = Math.round(ratio * (efforts.length - 1));
  const next = efforts[idx];
  if (next && next !== draftEffort) {
    draftEffort = next;
    renderModelDock();
  }
}

effortSlider?.addEventListener('pointerdown', (e) => {
  isSliderDragging = true;
  effortSlider.classList.add('is-dragging');
  effortSlider.setPointerCapture(e.pointerId);
  setEffortFromClientX(e.clientX);
});

effortSlider?.addEventListener('pointermove', (e) => {
  if (!isSliderDragging) return;
  setEffortFromClientX(e.clientX);
});

effortSlider?.addEventListener('pointerup', async (e) => {
  if (!isSliderDragging) return;
  isSliderDragging = false;
  effortSlider.classList.remove('is-dragging');
  try {
    effortSlider.releasePointerCapture(e.pointerId);
  } catch {
    // ignore
  }
  await commitModelConfig();
});

effortSlider?.addEventListener('keydown', async (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  e.preventDefault();
  const efforts = getAllowedEffortsForModel(draftModel || currentState.available_models?.[0]?.slug || '', currentState);
  const idx = Math.max(0, efforts.indexOf(draftEffort));
  const nextIdx = e.key === 'ArrowRight' ? Math.min(efforts.length - 1, idx + 1) : Math.max(0, idx - 1);
  if (efforts[nextIdx] && efforts[nextIdx] !== draftEffort) {
    draftEffort = efforts[nextIdx];
    renderModelDock();
    await commitModelConfig();
  }
});

document.addEventListener('click', (e) => {
  if (!dockOpen) return;
  if (modelDock && !modelDock.contains(e.target as Node)) {
    dockOpen = false;
    dockShowModels = false;
    renderModelDock();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (actionModal?.classList.contains('open')) {
      closeModal(null);
    } else if (dockOpen) {
      dockOpen = false;
      dockShowModels = false;
      renderModelDock();
    }
  }
});

// ---------- Boot ----------

async function boot(): Promise<void> {
  initTheme();
  if (!isWebMode) {
    try {
      await app.connect();
    } catch (err) {
      console.warn('MCP App connect failed, continuing:', err);
    }
  }

  const params = new URLSearchParams(location.search);
  if (params.get('refresh_quota') === '1') {
    callPluginTool('refresh_codex_quota', {}).catch(() => {});
  }

  await pollNow(true);
  pollTimer = window.setInterval(() => {
    if (!document.hidden) pollNow(false);
  }, 1500);

  progressTimer = window.setInterval(() => {
    if (!document.hidden) updateStickyProgress();
  }, 1000);

  window.setTimeout(() => runUpdateCheck(true), 2500);
}

boot();
