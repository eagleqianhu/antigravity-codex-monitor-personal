import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, '..', 'plugin', 'ui');
fs.mkdirSync(outDir, { recursive: true });

// Resolve node_modules from ui-src/node_modules or fallback to installed conversation-issues/node_modules
const fallbackNm = path.resolve(process.env.USERPROFILE || process.env.HOME || '', '.gemini', 'config', 'plugins', 'conversation-issues', 'node_modules');
const nmRoot = fs.existsSync(path.join(here, 'node_modules', 'esbuild')) ? path.join(here, 'node_modules') : fallbackNm;
const esbuildMod = await import(pathToFileURL(path.join(nmRoot, 'esbuild', 'lib', 'main.js')).href);
const esbuild = esbuildMod.default || esbuildMod;
const sdkBundlePath = path.join(nmRoot, '@modelcontextprotocol', 'ext-apps', 'dist', 'src', 'app-with-deps.js');

const built = await esbuild.build({
  entryPoints: [path.join(here, 'app.ts')],
  tsconfigRaw: {},
  plugins: [
    {
      name: 'local-sdk',
      setup(build) {
        build.onResolve({ filter: /^@modelcontextprotocol\/ext-apps$/ }, () => ({ path: 'sdk', namespace: 'local-sdk' }));
        build.onLoad({ filter: /.*/, namespace: 'local-sdk' }, () => ({
          contents: fs.readFileSync(sdkBundlePath, 'utf8'),
          loader: 'js',
        }));
      },
    },
  ],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  minify: true,
  write: false,
});

const js = built.outputFiles[0].text.replace(/<\/script>/gi, '<\\/script>');

const css = `
:root, [data-theme="light"] {
  --canvas: #faf9f5;
  --surface: #ffffff;
  --surface-warm: #f3f1ea;
  --surface-subtle: #f6f4ee;
  --bubble-ag: #efece3;
  --bubble-ag-border: #e3dfd2;
  --border: #e7e4db;
  --border-soft: #efede6;
  --ink: #24221f;
  --ink-2: #66625a;
  --ink-3: #8d887e;
  --clay: #c96442;
  --clay-soft: rgba(201, 100, 66, 0.11);
  --ag-accent: #5268a8;
  --ag-soft: rgba(82, 104, 168, 0.11);
  --sage: #2e7d5b;
  --sage-soft: rgba(46, 125, 91, 0.11);
  --amber: #b36b1d;
  --amber-soft: rgba(179, 107, 29, 0.12);
  --crimson: #c2413a;
  --crimson-soft: rgba(194, 65, 58, 0.11);
  --code-bg: #f4f2ec;
  --hl-kw: #8a3ab9;
  --hl-str: #2e7d5b;
  --hl-num: #b36b1d;
  --hl-com: #948f85;
  --hl-var: #3b5998;
  --hl-flag: #c96442;
  --shadow-sm: 0 1px 2px rgba(28, 25, 21, 0.04);
  --sans: "Noto Sans SC", "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif;
  --serif: "Georgia", "Sitka Text", "Noto Serif SC", "STSong", serif;
  --mono: "Cascadia Code", "JetBrains Mono", ui-monospace, Consolas, monospace;
}

[data-theme="dark"] {
  --canvas: #1c1b18;
  --surface: #252420;
  --surface-warm: #2c2a25;
  --surface-subtle: #21201c;
  --bubble-ag: #2d2b25;
  --bubble-ag-border: #3a372f;
  --border: #33312b;
  --border-soft: #2a2823;
  --ink: #eceae3;
  --ink-2: #a5a096;
  --ink-3: #7c776e;
  --clay: #de7d5c;
  --clay-soft: rgba(222, 125, 92, 0.15);
  --ag-accent: #8ca4e8;
  --ag-soft: rgba(140, 164, 232, 0.14);
  --sage: #58b88d;
  --sage-soft: rgba(88, 184, 141, 0.14);
  --amber: #e3a24c;
  --amber-soft: rgba(227, 162, 76, 0.15);
  --crimson: #e0716a;
  --crimson-soft: rgba(224, 113, 106, 0.15);
  --code-bg: #181714;
  --hl-kw: #c792ea;
  --hl-str: #7fd4a8;
  --hl-num: #f0b76a;
  --hl-com: #78736a;
  --hl-var: #89b4fa;
  --hl-flag: #ef9a7a;
  --shadow-sm: 0 1px 3px rgba(0, 0, 0, 0.22);
}

* { box-sizing: border-box; }
html, body {
  margin: 0; height: 100%;
  background: var(--canvas); color: var(--ink);
  font-family: var(--sans); font-size: 13.5px; line-height: 1.62;
  -webkit-font-smoothing: antialiased;
}
.shell { display: grid; grid-template-columns: 248px minmax(0, 1fr); height: 100vh; overflow: hidden; }
.compact-switcher { display: none; }
@media (max-width: 780px) {
  .shell { grid-template-columns: 1fr; }
  .sidebar { display: none; }
  .compact-switcher { display: flex; align-items: center; gap: 8px; padding: 8px 14px 4px; background: var(--canvas); }
}

.sidebar { background: var(--surface-subtle); border-right: 1px solid var(--border-soft); display: flex; flex-direction: column; overflow: hidden; }
.side-brand { display: flex; align-items: center; gap: 11px; padding: 15px 14px 12px; }
.brand-medallions { display: inline-flex; align-items: center; flex-shrink: 0; }
.medal {
  width: 36px; height: 36px; border-radius: 10px;
  background: linear-gradient(135deg,#1e293b,#0f172a);
  border: 1px solid rgba(56,189,248,0.35);
  box-shadow: 0 2px 6px rgba(28, 25, 21, 0.12);
  display: grid; place-items: center; overflow: hidden;
}
.brand-copy { display: flex; flex-direction: column; min-width: 0; line-height: 1.24; }
.brand-title { font-family: var(--serif); font-size: 15.5px; font-weight: 500; letter-spacing: -0.01em; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.brand-x { color: var(--ink-3); font-family: var(--sans); font-size: 12px; margin: 0 3px; font-weight: 400; }
.brand-sub { font-size: 11px; color: var(--ink-3); margin-top: 2px; letter-spacing: 0.02em; }

.quota-card {
  margin: 0 12px 10px; padding: 10px 12px; border-radius: 11px;
  background: var(--surface); border: 1px solid var(--border-soft);
  box-shadow: var(--shadow-sm); display: flex; flex-direction: column; gap: 8px;
  font-family: "Inter", "PingFang SC", "Microsoft YaHei UI", "Segoe UI Variable", system-ui, sans-serif;
  font-variant-numeric: tabular-nums;
}
.quota-head { display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; color: var(--ink-2); font-weight: 600; letter-spacing: 0.01em; }
.plan-pill { padding: 1.5px 7px; border-radius: 999px; font-size: 10px; font-weight: 600; letter-spacing: 0.04em; background: var(--clay-soft); color: var(--clay); text-transform: uppercase; }
.quota-row { display: flex; flex-direction: column; gap: 4px; }
.quota-label { display: flex; justify-content: space-between; align-items: baseline; font-size: 11.5px; color: var(--ink-2); }
.quota-val { font-size: 11.5px; color: var(--ink); font-weight: 600; }
.quota-track { height: 5px; border-radius: 999px; background: var(--surface-warm); overflow: hidden; }
.quota-fill { height: 100%; border-radius: 999px; background: var(--sage); transition: width .25s ease; }
.quota-fill.warn { background: var(--amber); }
.quota-fill.crit { background: var(--crimson); }
.quota-reset { font-size: 10.5px; color: var(--ink-3); }

.side-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; padding: 0 12px 9px; }
.mini-act-btn {
  border: 1px solid var(--border);
  background: linear-gradient(180deg, var(--surface) 0%, var(--surface-subtle) 100%);
  color: var(--ink); border-radius: 9px; padding: 6px 8px; font-size: 11.5px; font-weight: 500;
  cursor: pointer; box-shadow: var(--shadow-sm);
  display: inline-flex; align-items: center; justify-content: center; gap: 5px; white-space: nowrap;
  transition: border-color .16s ease, background .16s ease, transform .14s ease, color .16s ease;
}
.mini-act-btn svg { width: 13px; height: 13px; color: var(--clay); flex-shrink: 0; }
.mini-act-btn:hover { border-color: color-mix(in srgb, var(--clay) 50%, var(--border)); background: var(--surface); color: var(--clay); transform: translateY(-0.5px); }

.side-head { padding: 2px 12px 10px; }
.search-field { position: relative; display: flex; align-items: center; }
.search-icon { position: absolute; left: 10px; width: 13px; height: 13px; color: var(--ink-3); pointer-events: none; }
.ctrl-input {
  width: 100%; background: var(--surface-warm); color: var(--ink);
  border: 1px solid transparent; border-radius: 9px;
  padding: 6px 10px 6px 30px; font-size: 12.5px; font-family: inherit;
  transition: background .15s, border-color .15s, box-shadow .15s;
}
.ctrl-input::placeholder { color: var(--ink-3); }
.ctrl-input:focus { outline: none; background: var(--surface); border-color: var(--border); box-shadow: var(--shadow-sm); }
.ctrl-select { width: 100%; background: var(--surface-warm); color: var(--ink); border: 1px solid transparent; border-radius: 9px; padding: 6px 10px; font-size: 12.5px; font-family: inherit; }

.side-list { flex: 1; overflow-y: auto; padding: 2px 8px 14px; display: flex; flex-direction: column; gap: 6px; }
.proj-group { display: flex; flex-direction: column; }
.proj-head { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-radius: 8px; cursor: pointer; list-style: none; user-select: none; color: var(--ink-2); font-size: 12px; font-weight: 600; transition: background .14s, color .14s; }
.proj-head::-webkit-details-marker { display: none; }
.proj-head:hover { background: var(--surface-warm); color: var(--ink); }
.proj-chevron { width: 12px; height: 12px; color: var(--ink-3); flex-shrink: 0; transition: transform .15s ease; }
.proj-group[open] > .proj-head .proj-chevron { transform: rotate(90deg); }
.proj-folder { width: 13px; height: 13px; color: var(--clay); opacity: 0.85; flex-shrink: 0; }
.proj-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.proj-count { font-size: 10.5px; font-family: var(--mono); color: var(--ink-3); padding: 0 5px; border-radius: 999px; background: var(--surface-warm); }
.proj-items { display: flex; flex-direction: column; gap: 2px; padding: 3px 0 2px 12px; margin-left: 11px; border-left: 1px solid var(--border-soft); }
.side-item { width: 100%; text-align: left; cursor: pointer; padding: 7px 9px; border-radius: 9px; border: 1px solid transparent; background: transparent; color: var(--ink); transition: background .14s; }
.side-item:hover { background: var(--surface-warm); }
.side-item.active { background: var(--surface); border-color: var(--border-soft); box-shadow: var(--shadow-sm); }
.side-item.is-bound { border-color: var(--clay); background: color-mix(in srgb, var(--clay-soft) 55%, var(--surface)); }
.side-item-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.side-title { font-size: 12.5px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bound-tag { padding: 0 5px; border-radius: 999px; font-size: 9.5px; font-weight: 600; background: var(--clay-soft); color: var(--clay); flex-shrink: 0; }
.row-acts { display: none; align-items: center; gap: 2px; flex-shrink: 0; margin-left: auto; }
.proj-head:hover .row-acts, .side-item:hover .row-acts { display: inline-flex; }
.row-icon-btn { border: 0; background: transparent; color: var(--ink-3); cursor: pointer; padding: 1px 4px; border-radius: 4px; font-size: 11px; line-height: 1.2; }
.row-icon-btn:hover { background: var(--surface-warm); color: var(--ink); }
.row-icon-btn.danger:hover { color: var(--crimson); }
.status-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
.status-dot.running { background: var(--clay); animation: pulse 1.3s ease-in-out infinite; }
.status-dot.done { background: var(--sage); opacity: 0.55; }
.side-meta { display: flex; align-items: center; gap: 6px; font-size: 10.5px; color: var(--ink-3); margin-top: 3px; min-width: 0; }
.side-meta-txt { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; min-width: 0; }
.dir-icons { display: inline-flex; align-items: center; padding: 2px 4px; border-radius: 6px; background: var(--surface-warm); color: var(--ink-2); flex-shrink: 0; }
.mini-icon { width: 11px; height: 11px; display: block; flex-shrink: 0; }
.empty-side { padding: 24px 10px; text-align: center; font-size: 12px; color: var(--ink-3); }

.chat-pane { display: flex; flex-direction: column; overflow: hidden; min-width: 0; background: var(--canvas); position: relative; }
.chat-header {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 11px 20px; background: color-mix(in srgb, var(--canvas) 88%, transparent);
  backdrop-filter: blur(10px); border-bottom: 1px solid var(--border-soft); flex-shrink: 0;
}
.thread-meta { min-width: 0; flex: 1; }
.thread-title-group { min-width: 0; }
.thread-title-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; row-gap: 4px; }
.thread-name { font-family: var(--serif); font-size: 15.5px; font-weight: 500; color: var(--ink); letter-spacing: 0.01em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.header-run-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--clay); animation: pulse 1.2s ease-in-out infinite; flex-shrink: 0; }
.thread-sub { font-size: 11.5px; color: var(--ink-3); margin-top: 1px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bind-pill {
  display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; font-size: 11px;
  background: var(--clay-soft); color: var(--clay); font-weight: 500; white-space: nowrap; flex-shrink: 0;
  border: 1px solid color-mix(in srgb, var(--clay) 28%, transparent); cursor: pointer; transition: background .15s, color .15s;
}
.bind-pill:hover { background: var(--clay); color: #fff; border-color: var(--clay); }
.bind-pill.is-unbound { background: var(--surface-warm); color: var(--ink-2); border-color: var(--border-soft); }
.bind-pill.is-unbound:hover { background: var(--surface); color: var(--ink); border-color: var(--border); }
.stop-task-btn {
  padding: 2px 9px; border-radius: 999px; font-size: 11px; font-weight: 600;
  border: 1px solid var(--crimson); background: var(--crimson-soft); color: var(--crimson);
  cursor: pointer; white-space: nowrap; flex-shrink: 0;
}
.stop-task-btn:hover { background: var(--crimson); color: #fff; }
.header-controls { display: flex; align-items: center; gap: 7px; flex-shrink: 0; }
.follow-toggle {
  display: inline-flex; align-items: center; gap: 7px; padding: 4px 10px 4px 7px; border-radius: 999px;
  background: transparent; border: 1px solid transparent; color: var(--ink-2); font-size: 12px; font-family: inherit;
  cursor: pointer; transition: background .15s, color .15s;
}
.follow-toggle:hover { background: var(--surface-warm); color: var(--ink); }
.toggle-track { width: 24px; height: 14px; border-radius: 999px; background: var(--border); position: relative; transition: background .18s; flex-shrink: 0; }
.toggle-thumb { position: absolute; top: 2px; left: 2px; width: 10px; height: 10px; border-radius: 50%; background: var(--surface); box-shadow: 0 1px 2px rgba(0,0,0,0.18); transition: transform .18s; }
.follow-toggle.is-on .toggle-track { background: var(--clay); }
.follow-toggle.is-on .toggle-thumb { transform: translateX(10px); }
.follow-toggle.is-on { color: var(--ink); }
.theme-pill, .update-pill {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 4px 10px 4px 8px; border-radius: 999px;
  border: 1px solid var(--border); background: var(--surface);
  color: var(--ink-2); font-size: 11.5px; font-weight: 500; font-family: inherit;
  cursor: pointer; box-shadow: var(--shadow-sm);
  transition: background .16s ease, color .16s ease, border-color .16s ease, transform .14s ease;
}
.theme-pill:hover, .update-pill:hover { background: var(--surface-warm); color: var(--ink); border-color: color-mix(in srgb, var(--clay) 45%, var(--border)); transform: translateY(-0.5px); }
.theme-pill svg, .update-pill svg { width: 13.5px; height: 13.5px; color: var(--clay); flex-shrink: 0; }
.update-pill.has-update { background: var(--clay-soft); border-color: var(--clay); color: var(--clay); font-weight: 600; }

/* Sticky warm Codex spark progress bar */
.sticky-progress {
  position: sticky; top: 0; z-index: 12;
  margin: -10px auto 12px; max-width: 740px; width: 100%;
  padding: 7px 12px; border-radius: 11px;
  background: color-mix(in srgb, var(--surface) 92%, transparent);
  backdrop-filter: blur(8px); border: 1px solid var(--border);
  box-shadow: 0 4px 14px rgba(0,0,0,0.07);
  display: flex; flex-direction: column; gap: 5px;
}
.sticky-progress.is-done { border-color: color-mix(in srgb, var(--sage) 45%, var(--border)); }
.prog-head { display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; color: var(--ink-2); font-weight: 500; }
.prog-track { height: 5px; border-radius: 999px; background: var(--surface-warm); overflow: hidden; position: relative; }
.prog-fill {
  height: 100%; border-radius: 999px;
  background: linear-gradient(90deg, var(--clay) 0%, #f59e0b 65%, #fbbf24 100%);
  transition: width .45s ease; position: relative;
}
.sticky-progress.is-done .prog-fill { background: linear-gradient(90deg, var(--sage) 0%, #34d399 100%); }
.prog-fill::after {
  content: ""; position: absolute; inset: 0;
  background: linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.45) 50%, transparent 100%);
  animation: sparkSweep 1.6s linear infinite;
}
.sticky-progress.is-done .prog-fill::after { animation: none; opacity: 0; }
@keyframes sparkSweep { from { transform: translateX(-100%); } to { transform: translateX(100%); } }

.chat-scroll { flex: 1; overflow-y: auto; padding: 18px 16px 76px; }
.chat-feed { max-width: 740px; margin: 0 auto; display: flex; flex-direction: column; gap: 24px; }
.round-pair { display: flex; flex-direction: column; gap: 16px; }
.msg-row { display: flex; width: 100%; }
.msg-row.from-right { justify-content: flex-end; }
.msg-row.from-left { justify-content: flex-start; }
.msg-col { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.ag-col { max-width: 86%; align-items: flex-end; }
.codex-col { width: 100%; max-width: 94%; align-items: flex-start; }
.speaker-line { display: flex; align-items: center; gap: 7px; font-size: 11.5px; color: var(--ink-3); flex-wrap: wrap; }
.speaker-line.right { justify-content: flex-end; }
.avatar { width: 32px; height: 32px; border-radius: 999px; display: grid; place-items: center; flex-shrink: 0; border: 1px solid var(--border); box-shadow: var(--shadow-sm); background: var(--surface); color: var(--ink); }
.avatar-svg { width: 20px; height: 20px; display: block; }
.speaker-name { font-weight: 600; color: var(--ink-2); }
.round-tag { padding: 1px 7px; border-radius: 999px; font-size: 10.5px; background: var(--ag-soft); color: var(--ag-accent); font-weight: 500; }
.model-tag { font-family: var(--mono); font-size: 11px; color: var(--ink-3); }
.speaker-time { font-family: var(--mono); font-size: 10.5px; color: var(--ink-3); }
.live-chip { display: inline-flex; align-items: center; gap: 5px; padding: 1px 8px; border-radius: 999px; font-size: 10.5px; font-weight: 600; background: var(--clay-soft); color: var(--clay); }
.pulse-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; animation: pulse 1.2s ease-in-out infinite; }
@keyframes pulse { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.3; transform: scale(1.4); } }

.bubble-dispatch { background: var(--bubble-ag); border: 1px solid var(--bubble-ag-border); padding: 11px 15px; color: var(--ink); width: 100%; box-shadow: var(--shadow-sm); border-radius: 16px 4px 16px 16px; }
.more-prompt { margin-top: 8px; border-top: 1px solid var(--border); padding-top: 7px; }
.more-prompt summary { cursor: pointer; font-size: 11.5px; color: var(--ag-accent); font-weight: 500; list-style: none; user-select: none; }
.more-prompt summary::-webkit-details-marker { display: none; }
.prompt-full { margin: 8px 0 0; padding: 10px 12px; border-radius: 9px; background: var(--surface); border: 1px solid var(--border); font-family: var(--mono); font-size: 11.5px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; color: var(--ink-2); max-height: 300px; overflow-y: auto; }

.exec-content { width: 100%; display: flex; flex-direction: column; gap: 9px; padding-left: 40px; }
.trace-drawer { border: 1px solid var(--border); border-radius: 12px; background: var(--surface-subtle); overflow: hidden; transition: border-color .2s; }
.trace-drawer.is-running { border-color: var(--clay); background: var(--surface); }
.trace-summary { padding: 8px 12px; cursor: pointer; list-style: none; display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--ink-2); user-select: none; }
.trace-summary::-webkit-details-marker { display: none; }
.trace-icon { color: var(--clay); display: inline-flex; align-items: center; font-size: 12px; }
.trace-label { flex: 1; font-weight: 500; }
.trace-chevron { font-size: 11px; color: var(--ink-3); transition: transform .15s; }
.trace-drawer[open] .trace-chevron { transform: rotate(180deg); }
.trace-body { padding: 6px 12px 11px; border-top: 1px solid var(--border-soft); display: flex; flex-direction: column; gap: 7px; }

.step { display: flex; flex-direction: column; }
.step-note { flex-direction: row; align-items: flex-start; gap: 7px; padding: 6px 9px; border-radius: 8px; background: var(--surface); border: 1px solid var(--border-soft); font-size: 12px; color: var(--ink-2); }
.step-icon { color: var(--ink-3); flex-shrink: 0; font-size: 12px; }
.step-text { flex: 1; min-width: 0; }
.step-wait { font-size: 12px; color: var(--ink-3); padding: 4px 2px; }
.step-box { border: 1px solid var(--border-soft); border-radius: 8px; background: var(--surface); overflow: hidden; }
.step-box summary { padding: 6px 10px; cursor: pointer; list-style: none; display: flex; align-items: center; gap: 7px; font-size: 11.5px; }
.step-box summary::-webkit-details-marker { display: none; }
.cmd-preview, .file-name { flex: 1; font-family: var(--mono); font-size: 11.5px; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.step-pill { padding: 1px 6px; border-radius: 999px; font-size: 10.5px; font-family: var(--mono); flex-shrink: 0; }
.st-ok { background: var(--sage-soft); color: var(--sage); }
.st-err { background: var(--crimson-soft); color: var(--crimson); }
.st-run { background: var(--amber-soft); color: var(--amber); }
.step-out { margin: 0; padding: 8px 10px; border-top: 1px solid var(--border-soft); background: var(--code-bg); font-family: var(--mono); font-size: 11px; white-space: pre-wrap; word-break: break-word; color: var(--ink-2); max-height: 260px; overflow-y: auto; }
.expand-full-btn {
  align-self: flex-start; margin: 5px 10px 8px; padding: 3px 10px; border-radius: 999px;
  border: 1px solid var(--border); background: var(--surface); color: var(--ag-accent);
  font-size: 11px; font-weight: 500; cursor: pointer;
}
.expand-full-btn:hover { background: var(--surface-warm); border-color: var(--ag-accent); }

.hl-kw { color: var(--hl-kw); font-weight: 600; }
.hl-str { color: var(--hl-str); }
.hl-num { color: var(--hl-num); }
.hl-com { color: var(--hl-com); font-style: italic; }
.hl-var { color: var(--hl-var); }
.hl-flag { color: var(--hl-flag); }

.file-kind { padding: 1px 6px; border-radius: 5px; font-size: 10.5px; font-weight: 600; flex-shrink: 0; }
.k-add { background: var(--sage-soft); color: var(--sage); }
.k-upd { background: var(--ag-soft); color: var(--ag-accent); }
.k-del { background: var(--crimson-soft); color: var(--crimson); }
.diff-hint { font-size: 10.5px; color: var(--ink-3); flex-shrink: 0; }
.diff-view { padding: 6px 0; border-top: 1px solid var(--border-soft); background: var(--code-bg); font-family: var(--mono); font-size: 11px; max-height: 260px; overflow: auto; }
.diff-line { padding: 0 10px; white-space: pre; }
.diff-marker { display: inline-block; width: 12px; opacity: 0.7; user-select: none; }
.diff-add { background: var(--sage-soft); color: var(--sage); }
.diff-del { background: var(--crimson-soft); color: var(--crimson); }
.diff-hunk { color: var(--ag-accent); font-weight: 600; }
.diff-meta { color: var(--ink-3); }

.reply-card { background: var(--surface); border: 1px solid var(--border); border-radius: 4px 16px 16px 16px; padding: 12px 16px; box-shadow: var(--shadow-sm); }
.rich-body { font-family: var(--serif); font-size: 14.5px; line-height: 1.76; letter-spacing: 0.01em; }
.rich-body p { margin: 0 0 8px; }
.rich-body p:last-child { margin-bottom: 0; }
.rich-list { margin: 5px 0 9px; padding-left: 20px; }
.rich-list li { margin: 4px 0; }
.rich-list li.nested-li { margin-left: 16px; list-style-type: circle; font-size: 0.95em; color: var(--ink-2); }
.inline-code { font-family: var(--mono); font-size: 11.5px; padding: 1.5px 5.5px; border-radius: 5px; background: var(--code-bg); border: 1px solid var(--border-soft); color: var(--ink); overflow-wrap: anywhere; }
.md-h { font-family: var(--serif); margin: 10px 0 6px; color: var(--ink); font-weight: 600; }
.md-h1 { font-size: 16px; } .md-h2 { font-size: 15px; } .md-h3, .md-h4 { font-size: 14px; }
.md-hr { border: 0; border-top: 1px solid var(--border); margin: 10px 0; }
.md-quote { margin: 8px 0; padding: 6px 12px; border-left: 3px solid var(--clay); background: var(--surface-subtle); color: var(--ink-2); border-radius: 0 8px 8px 0; }
.md-code { margin: 8px 0; padding: 10px 12px; border-radius: 9px; background: var(--code-bg); border: 1px solid var(--border); font-family: var(--mono); font-size: 11.5px; line-height: 1.55; overflow-x: auto; color: var(--ink); }
.table-wrap { margin: 10px 0; border-radius: 10px; border: 1px solid var(--border); overflow-x: auto; background: var(--surface); }
.md-table { width: 100%; border-collapse: collapse; font-family: var(--sans); font-size: 12.5px; line-height: 1.58; }
.md-table th { text-align: left; font-weight: 600; color: var(--ink-2); background: var(--surface-subtle); padding: 8px 11px; border-bottom: 1px solid var(--border); white-space: nowrap; }
.md-table td { padding: 8px 11px; border-bottom: 1px solid var(--border-soft); vertical-align: top; color: var(--ink); }
.md-table tr:last-child td { border-bottom: 0; }
.touched-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; padding-top: 9px; border-top: 1px solid var(--border-soft); }
.touched-chip { display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 8px; background: var(--surface-subtle); border: 1px solid var(--border); color: var(--ink-2); font-family: var(--mono); font-size: 11px; }
.chip-mark { font-weight: 700; padding: 0 3px; border-radius: 4px; }
.live-whisper { font-size: 12px; color: var(--ink-2); font-style: italic; padding-left: 2px; font-family: var(--serif); }
.thinking-line { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--ink-3); padding: 4px 2px; }
.typing-dots { display: inline-flex; gap: 3px; }
.typing-dots span { width: 5px; height: 5px; border-radius: 50%; background: var(--clay); animation: bounce 1.1s infinite ease-in-out; }
.typing-dots span:nth-child(2) { animation-delay: 0.16s; }
.typing-dots span:nth-child(3) { animation-delay: 0.32s; }
@keyframes bounce { 0%,80%,100% { opacity: 0.25; transform: scale(0.8); } 40% { opacity: 1; transform: scale(1.1); } }
.spinner { width: 11px; height: 11px; border-radius: 50%; border: 1.8px solid currentColor; border-top-color: transparent; display: inline-block; animation: spin .75s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.empty-chat { text-align: center; padding: 64px 20px; color: var(--ink-2); }
.empty-emblem { font-size: 26px; color: var(--clay); margin-bottom: 10px; }
.empty-title { font-family: var(--serif); font-size: 16px; color: var(--ink); font-weight: 600; }
.empty-sub { font-size: 12.5px; color: var(--ink-3); max-width: 340px; margin: 6px auto 0; }
.mono { font-family: var(--mono); }
.muted { color: var(--ink-3); }

/* Native GPT-style bottom-right model/effort slider dock */
.model-dock { position: fixed; bottom: 16px; right: 18px; z-index: 45; font-family: "Inter", "PingFang SC", "Microsoft YaHei UI", "Segoe UI Variable", system-ui, sans-serif; }
.model-dock.is-embedded { right: 244px; }
.dock-pill-wrap { position: relative; }
.dock-pill {
  height: 36px; padding: 0 15px; border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--border) 65%, transparent);
  background: var(--surface-warm); color: var(--ink); font-size: 13px; font-weight: 500; font-family: inherit;
  display: inline-flex; align-items: center; gap: 6px; cursor: pointer; white-space: nowrap;
  box-shadow: 0 2px 10px rgba(0,0,0,0.06); transition: background .15s ease;
}
.dock-pill:hover { background: color-mix(in srgb, var(--surface-warm) 75%, var(--border)); }
.dock-pill-bolt { width: 13px; height: 13px; color: var(--amber); display: none; flex-shrink: 0; }
.dock-pill.is-fast .dock-pill-bolt { display: block; }
.dock-pill-model { font-weight: 500; color: var(--ink); }
.dock-pill-effort { color: var(--ink-3); font-weight: 400; }
.dock-pill-open-txt { display: none; color: var(--ink-2); font-weight: 400; }
.model-dock.is-open:not(.show-models) .dock-pill-bolt,
.model-dock.is-open:not(.show-models) .dock-pill-model,
.model-dock.is-open:not(.show-models) .dock-pill-effort { display: none; }
.model-dock.is-open:not(.show-models) .dock-pill-open-txt { display: inline; }
.dock-pill-tip {
  position: absolute; right: 0; bottom: calc(100% + 8px); background: #18181b; color: #ffffff;
  border-radius: 10px; padding: 5px 10px; font-size: 11.5px; font-weight: 500; white-space: nowrap; pointer-events: none;
  box-shadow: 0 6px 18px rgba(0,0,0,0.26); opacity: 0; visibility: hidden; transform: translateY(3px);
  transition: opacity .15s ease, transform .15s ease, visibility .15s ease;
}
.dock-pill-wrap:hover .dock-pill-tip { opacity: 1; visibility: visible; transform: translateY(0); }
.model-dock.is-open .dock-pill-tip { opacity: 0 !important; visibility: hidden !important; }

.model-popover {
  position: absolute; right: 0; bottom: calc(100% + 10px); width: 286px; border-radius: 20px;
  background: var(--surface); border: 1px solid var(--border-soft);
  box-shadow: 0 12px 34px rgba(0,0,0,0.14), 0 2px 8px rgba(0,0,0,0.05);
  padding: 12px 16px 16px; display: none; flex-direction: column; gap: 14px; animation: dockPop .14s ease-out;
}
.model-dock.is-open .model-popover { display: flex; }
.model-dock.show-models .model-popover { width: 256px; padding: 10px 8px; gap: 0; border-radius: 18px; }
@keyframes dockPop { from { opacity: 0; transform: translateY(6px) scale(0.98); } to { opacity: 1; transform: translateY(0) scale(1); } }
.pop-effort-view { display: flex; flex-direction: column; gap: 14px; }
.model-dock.show-models .pop-effort-view { display: none; }
.pop-top { display: grid; grid-template-columns: 32px 1fr 32px; align-items: start; gap: 6px; }
.pop-center-card {
  border: 0; background: var(--surface-subtle); color: var(--ink); border-radius: 12px; padding: 6px 12px 7px;
  display: flex; flex-direction: column; align-items: center; gap: 3px; cursor: pointer; font-family: inherit; transition: background .14s ease;
}
.pop-center-card:hover { background: var(--surface-warm); }
.effort-big { font-size: 16px; font-weight: 600; color: #2b7fff; line-height: 1.25; }
[data-theme="dark"] .effort-big { color: #60a5fa; }
.pop-model-sub { font-size: 13px; font-weight: 400; color: var(--ink-2); display: inline-flex; align-items: center; gap: 4px; }
.pop-reset-btn { width: 30px; height: 30px; border-radius: 9px; justify-self: end; border: 0; background: transparent; color: var(--ink-3); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
.pop-reset-btn:hover { background: var(--surface-warm); color: var(--ink); }
.pop-reset-btn svg { width: 16px; height: 16px; }
.fast-wrap { position: relative; flex-shrink: 0; }
.fast-btn { width: 30px; height: 30px; border-radius: 9px; border: 0; background: transparent; color: var(--ink-3); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; }
.fast-btn svg { width: 16px; height: 16px; display: block; }
.fast-btn:hover { background: var(--surface-warm); color: var(--ink); }
.fast-btn.is-on { background: var(--amber-soft); color: var(--amber); }
.fast-btn.is-on svg path { fill: currentColor; }
.fast-tip {
  position: absolute; left: 0; bottom: calc(100% + 9px); background: #18181b; color: #fafafa;
  border-radius: 11px; padding: 7px 11px; box-shadow: 0 8px 22px rgba(0,0,0,0.32); white-space: nowrap; pointer-events: none;
  opacity: 0; visibility: hidden; z-index: 50; transform: translateY(3px); transition: opacity .15s ease, transform .15s ease, visibility .15s ease; text-align: left; line-height: 1.38;
}
.fast-tip-title { font-size: 12px; font-weight: 600; color: #ffffff; display: block; }
.fast-tip-sub { font-size: 11px; color: #a1a1aa; display: block; }
.fast-wrap:hover .fast-tip, .fast-btn:focus-visible + .fast-tip { opacity: 1; visibility: visible; transform: translateY(0); }
.effort-slider { position: relative; height: 30px; border-radius: 999px; background: #e5e5e7; cursor: pointer; user-select: none; touch-action: none; }
[data-theme="dark"] .effort-slider { background: var(--surface-warm); }
.effort-slider-fill { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 999px; background: #2b7fff; transition: width .12s ease; pointer-events: none; }
.effort-slider.is-dragging .effort-slider-fill, .effort-slider.is-dragging .effort-slider-thumb { transition: none; }
.effort-slider-dots { position: absolute; inset: 0; display: flex; align-items: center; justify-content: space-between; padding: 0 14px; pointer-events: none; }
.effort-dot { width: 4.5px; height: 4.5px; border-radius: 999px; background: rgba(110,110,115,0.48); }
.effort-dot.is-passed { background: rgba(255,255,255,0.52); }
.effort-slider-thumb { position: absolute; top: 50%; width: 28px; height: 28px; border-radius: 999px; background: #ffffff; box-shadow: 0 2px 8px rgba(0,0,0,0.18), 0 0 0 1px rgba(0,0,0,0.05); transform: translate(-50%, -50%); transition: left .12s ease; pointer-events: none; }

.model-picker-view { display: none; flex-direction: column; }
.model-dock.show-models .model-picker-view { display: flex; }
.mp-head-row { display: flex; align-items: center; justify-content: space-between; padding: 4px 10px 8px; }
.mp-heading { font-size: 12px; font-weight: 500; color: var(--ink-3); }
.mp-policy-btn { border: 1px solid var(--border); background: var(--surface-subtle); color: var(--ink-2); font-size: 10.5px; padding: 2px 7px; border-radius: 999px; cursor: pointer; }
.mp-policy-btn.is-locked { background: var(--clay-soft); border-color: var(--clay); color: var(--clay); font-weight: 600; }
.mp-list { display: flex; flex-direction: column; gap: 2px; max-height: 290px; overflow-y: auto; }
.model-opt { width: 100%; border: 0; background: transparent; color: var(--ink); padding: 8px 10px; border-radius: 10px; font-size: 13.5px; font-weight: 400; font-family: inherit; display: flex; align-items: center; justify-content: space-between; gap: 8px; cursor: pointer; text-align: left; }
.model-opt:hover { background: var(--surface-subtle); }
.model-opt.is-active { background: var(--surface-warm); color: var(--ink); font-weight: 500; }
.model-opt-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.model-opt-sub { font-size: 12px; color: var(--ink-3); font-weight: 400; }
.model-opt-chk { width: 15px; height: 15px; color: var(--ink); flex-shrink: 0; }

.modal-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.38); z-index: 99; display: none; align-items: center; justify-content: center; padding: 16px; }
.modal-backdrop.open { display: flex; }
.modal-card { width: 100%; max-width: 360px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; box-shadow: 0 12px 32px rgba(0,0,0,0.22); display: flex; flex-direction: column; gap: 10px; }
.modal-title { font-weight: 600; font-size: 13.5px; color: var(--ink); }
.modal-field { display: flex; flex-direction: column; gap: 4px; font-size: 11.5px; color: var(--ink-2); }
.modal-field input { width: 100%; padding: 6px 9px; border-radius: 7px; border: 1px solid var(--border); background: var(--canvas); color: var(--ink); font-size: 12px; font-family: inherit; }
.modal-foot { display: flex; justify-content: flex-end; gap: 8px; margin-top: 2px; }
.btn-sec, .btn-pri { padding: 5px 12px; border-radius: 7px; font-size: 12px; cursor: pointer; border: 1px solid var(--border); }
.btn-sec { background: var(--surface-warm); color: var(--ink); }
.btn-pri { background: var(--clay); color: #fff; border-color: var(--clay); }
`;

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>antigravity × codex</title>
<style>${css}</style>
</head>
<body>
<svg width="0" height="0" style="position:absolute" aria-hidden="true">
  <defs>
    <clipPath id="gemStarClip"><path d="M12 1.2C12 7.18 7.18 12 1.2 12C7.18 12 12 16.82 12 22.8C12 16.82 16.82 12 22.8 12C16.82 12 12 7.18 12 1.2Z"/></clipPath>
    <radialGradient id="gemRed" cx="50%" cy="50%" r="55%"><stop offset="0%" stop-color="#EA4335"/><stop offset="58%" stop-color="#EA4335" stop-opacity="0.9"/><stop offset="100%" stop-color="#EA4335" stop-opacity="0"/></radialGradient>
    <radialGradient id="gemYellow" cx="50%" cy="50%" r="55%"><stop offset="0%" stop-color="#FBBC04"/><stop offset="56%" stop-color="#FBBC04" stop-opacity="0.92"/><stop offset="100%" stop-color="#FBBC04" stop-opacity="0"/></radialGradient>
    <radialGradient id="gemGreen" cx="50%" cy="50%" r="55%"><stop offset="0%" stop-color="#34A853"/><stop offset="54%" stop-color="#34A853" stop-opacity="0.88"/><stop offset="100%" stop-color="#34A853" stop-opacity="0"/></radialGradient>
    <radialGradient id="gemBlue" cx="50%" cy="50%" r="58%"><stop offset="0%" stop-color="#4285F4"/><stop offset="60%" stop-color="#4285F4" stop-opacity="0.95"/><stop offset="100%" stop-color="#4285F4" stop-opacity="0"/></radialGradient>
  </defs>
</svg>
<div class="shell">
  <aside class="sidebar">
    <div class="side-brand">
      <div class="brand-medallions" aria-hidden="true">
        <span class="medal">
          <svg viewBox="0 0 64 64" style="width:30px;height:30px;display:block;" aria-hidden="true">
            <g clip-path="url(#gemStarClip)" transform="translate(8,8) scale(2)">
              <rect width="24" height="24" fill="#4285F4"/>
              <circle cx="4" cy="4" r="14" fill="url(#gemRed)"/>
              <circle cx="4" cy="20" r="14" fill="url(#gemYellow)"/>
              <circle cx="20" cy="20" r="13.5" fill="url(#gemGreen)"/>
              <circle cx="20" cy="4" r="14" fill="url(#gemBlue)"/>
            </g>
            <circle cx="32" cy="32" r="24" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="2" stroke-dasharray="10 6"/>
            <circle cx="50" cy="50" r="11" fill="#22C55E" stroke="#0F172A" stroke-width="2.5"/>
            <path d="M45.5 50.2 L48.8 53.4 L54.8 46.8" fill="none" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </span>
      </div>
      <div class="brand-copy">
        <span class="brand-title">Antigravity<span class="brand-x">×</span>Codex</span>
        <span class="brand-sub">实时监控 · 问题追踪</span>
      </div>
    </div>
    <div id="quota-bar" class="quota-card"></div>
    <div class="side-actions">
      <button id="new-proj-btn" class="mini-act-btn" type="button">
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6.2A1.7 1.7 0 0 1 4.2 4.5h3.5l1.6 1.8h6.5a1.7 1.7 0 0 1 1.7 1.7v6.3a1.7 1.7 0 0 1-1.7 1.7H4.2a1.7 1.7 0 0 1-1.7-1.7V6.2z"/><path d="M10 9.2v4M8 11.2h4"/></svg>
        <span>新建项目</span>
      </button>
      <button id="new-thread-btn" class="mini-act-btn" type="button">
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2 2 0 0 1 6 3.5h8a2 2 0 0 1 2 2v6.5a2 2 0 0 1-2 2H8.5L5 16.8V14H6a2 2 0 0 1-2-2V5.5z"/><path d="M10 6.8v4M8 8.8h4"/></svg>
        <span>新建对话</span>
      </button>
    </div>
    <div class="side-head">
      <div class="search-field">
        <svg class="search-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="9" cy="9" r="5.5"/><path d="M13.5 13.5L17 17" stroke-linecap="round"/></svg>
        <input id="side-search" class="ctrl-input" type="search" placeholder="搜索对话..." />
      </div>
    </div>
    <div id="side-list" class="side-list"></div>
  </aside>

  <section class="chat-pane">
    <header class="chat-header">
      <div id="thread-meta" class="thread-meta"></div>
      <div class="header-controls">
        <button id="follow-btn" class="follow-toggle is-on" type="button" aria-pressed="true" title="新派单出现时自动切换并滚动到底部">
          <span class="toggle-track"><span class="toggle-thumb"></span></span>
          <span>自动跟随</span>
        </button>
        <button id="update-btn" class="update-pill" type="button" title="检查 GitHub 新版本">
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5v9M6.5 9l3.5 3.5L13.5 9"/><path d="M4 15.5h12"/></svg>
          <span id="update-btn-text">更新</span>
        </button>
        <button id="theme-btn" class="theme-pill" type="button" title="切换浅色 / 深色主题">
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16.2 12.1A6.5 6.5 0 0 1 7.9 3.8a6.5 6.5 0 1 0 8.3 8.3z"/></svg>
          <span>深色</span>
        </button>
      </div>
    </header>
    <div class="compact-switcher"><select id="sess-select" class="ctrl-select"></select></div>
    <div id="chat-scroll" class="chat-scroll">
      <div id="sticky-progress" class="sticky-progress" style="display:none"></div>
      <div id="chat-feed" class="chat-feed"></div>
    </div>
  </section>
</div>

<div id="codex-model-dock" class="model-dock">
  <div id="model-popover" class="model-popover" role="dialog" aria-label="选择模型与推理强度">
    <div class="pop-effort-view">
      <div class="pop-top">
        <div class="fast-wrap">
          <button id="fast-mode-btn" class="fast-btn" type="button" aria-pressed="false" aria-label="闪电加速模式">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M13 2L4.5 13.5H11.5L10.5 22L19.5 10.5H12.5L13 2Z"/>
            </svg>
          </button>
          <div class="fast-tip" role="tooltip">
            <span class="fast-tip-title" id="fast-tip-title">1.5 倍速度（关闭）</span>
            <span class="fast-tip-sub">用量更多 · 仅手动开启</span>
          </div>
        </div>
        <button id="model-switch-btn" class="pop-center-card" type="button" title="点击切换模型">
          <span id="effort-big-label" class="effort-big">中</span>
          <span class="pop-model-sub"><span id="pop-model-name">GPT-6.2 Astra</span><span aria-hidden="true">›</span></span>
        </button>
        <button id="effort-reset-btn" class="pop-reset-btn" type="button" title="重置为默认（中 · 关闭加速）" aria-label="重置默认">
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M16.5 10a6.5 6.5 0 1 1-1.6-4.25"/><path d="M16.5 3.5v3.2h-3.2"/>
          </svg>
        </button>
      </div>
      <div id="effort-slider" class="effort-slider" role="slider" aria-label="推理强度" tabindex="0">
        <div id="effort-slider-fill" class="effort-slider-fill"></div>
        <div id="effort-slider-dots" class="effort-slider-dots"></div>
        <div id="effort-slider-thumb" class="effort-slider-thumb"></div>
      </div>
    </div>
    <div class="model-picker-view">
      <div class="mp-head-row">
        <span class="mp-heading">选择模型</span>
        <button id="mp-policy-btn" class="mp-policy-btn" type="button" title="切换模型控制策略">允许按单指定</button>
      </div>
      <div id="model-picker" class="mp-list"></div>
    </div>
  </div>
  <div class="dock-pill-wrap">
    <button id="model-dock-pill" class="dock-pill" type="button" aria-expanded="false" aria-controls="model-popover">
      <svg class="dock-pill-bolt" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13 2L4.5 13.5H11.5L10.5 22L19.5 10.5H12.5L13 2Z"/></svg>
      <span id="dock-pill-model" class="dock-pill-model">GPT-6.2 Astra</span>
      <span id="dock-pill-effort" class="dock-pill-effort">中</span>
      <span class="dock-pill-open-txt">选择推理强度</span>
    </button>
    <div class="dock-pill-tip" role="tooltip">选择推理强度</div>
  </div>
</div>

<div id="action-modal" class="modal-backdrop" role="dialog" aria-modal="true">
  <div class="modal-card">
    <div id="modal-title" class="modal-title"></div>
    <div id="modal-body"></div>
    <div class="modal-foot">
      <button id="modal-cancel" class="btn-sec" type="button">取消</button>
      <button id="modal-ok" class="btn-pri" type="button">确定</button>
    </div>
  </div>
</div>
<script>${js}</script>
</body>
</html>`;

const outPath = path.join(outDir, 'app.html');
fs.writeFileSync(outPath, html, 'utf8');
console.log(`Built ${outPath} (${Buffer.byteLength(html, 'utf8')} bytes)`);
