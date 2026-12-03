import argparse
import json
import os
import pathlib
import re
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
from contextlib import closing
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import dispatch_log
import rollout_compat
import updates as monitor_updates

_LAST_ORPHAN_CHECK = 0.0


CODEX_HOME = pathlib.Path(os.path.abspath(os.path.expanduser(os.environ.get("CODEX_HOME") or "~/.codex")))
STATE_DB = max(CODEX_HOME.glob("state_*.sqlite"), key=lambda p: p.stat().st_mtime, default=CODEX_HOME / "state_missing.sqlite")
SESSIONS_DIR = CODEX_HOME / "sessions"
DISPATCH_LOG = CODEX_HOME / "codex-worker-dispatches.json"
ACTIVE_THREAD_FILE = CODEX_HOME / "antigravity-active-thread.json"
CODEX_CONFIG_FILE = CODEX_HOME / "antigravity-codex-config.json"
HIDDEN_THREADS_FILE = CODEX_HOME / "antigravity-hidden-threads.json"
RATE_LIMITS_CACHE_FILE = CODEX_HOME / "antigravity-rate-limits-cache.json"
MODELS_CACHE_FILE = CODEX_HOME / "models_cache.json"
GLOBAL_STATE_FILE = CODEX_HOME / ".codex-global-state.json"
SESSION_INDEX_FILE = CODEX_HOME / "session_index.jsonl"
DEFAULT_PORT = 18423

_CLIENTS_LOCK = threading.Lock()
_ACTIVE_CLIENTS = 0
_SERVER_REF = None


def clean_path(p):
    if not p:
        return ""
    s = str(p)
    if os.name == "nt":
        if s[:8].upper() == "\\\\?\\UNC\\":
            s = "\\\\" + s[8:]
        elif s.startswith("\\\\?\\"):
            s = s[4:]
        if "~" in s and os.path.isabs(s) and os.path.exists(s):
            try:
                s = os.path.realpath(s)
            except OSError:
                pass
    elif s.startswith("\\\\?\\"):
        s = s[4:]
    return s


def path_key(p):
    value = os.path.normpath(clean_path(p)) if p else ""
    return value.lower() if os.name == "nt" else value


def parse_dt(value):
    if not value:
        return None
    try:
        if isinstance(value, (int, float)):
            if value > 1e12:
                value /= 1000.0
            return datetime.fromtimestamp(value, tz=timezone.utc)
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except Exception:
        return None


def fmt_ts(value):
    dt = parse_dt(value)
    if not dt:
        return "-"
    return dt.astimezone().strftime("%Y-%m-%d %H:%M:%S")


def to_epoch_ms(value):
    dt = parse_dt(value)
    return int(dt.timestamp() * 1000) if dt else None


def strip_discipline_footer(text):
    marker = "[EXECUTION DISCIPLINE]"
    idx = text.find(marker)
    return text[:idx].strip() if idx != -1 else text.strip()


def read_session_header(path):
    try:
        with path.open("r", encoding="utf-8", errors="replace") as f:
            line = f.readline()
        if not line:
            return None
        obj = json.loads(line)
        if obj.get("type") != "session_meta":
            return None
        pl = obj.get("payload") or {}
        return {
            "session_id": pl.get("id") or pl.get("session_id") or "",
            "source": pl.get("source") or "",
            "cwd": clean_path(pl.get("cwd") or ""),
            "created_at": obj.get("timestamp"),
        }
    except Exception:
        return None


def collect_exec_threads(limit=30, include_session_ids=(), scan_sessions=True):
    include_session_ids = set(include_session_ids)
    by_sid = {}

    if STATE_DB.is_file():
        try:
            uri = STATE_DB.as_uri()
            if uri.startswith("file://") and not uri.startswith("file:///"):
                uri = "file:////" + uri.removeprefix("file://")
            with closing(sqlite3.connect(f"{uri}?mode=ro", uri=True)) as con:
                query = """
                    SELECT id, rollout_path, cwd, created_at, updated_at, model, reasoning_effort, tokens_used
                    FROM threads
                    WHERE source = 'exec'
                """
                rows = con.execute(query + " ORDER BY updated_at DESC LIMIT ?", (limit,)).fetchall()
                if include_session_ids:
                    placeholders = ",".join("?" for _ in include_session_ids)
                    rows += con.execute(query + f" AND id IN ({placeholders})", tuple(include_session_ids)).fetchall()
            for r in rows:
                rp = clean_path(r[1])
                mtime = pathlib.Path(rp).stat().st_mtime if rp and pathlib.Path(rp).is_file() else (r[4] or 0)
                by_sid[r[0]] = {
                    "session_id": r[0],
                    "rollout_path": rp,
                    "cwd": clean_path(r[2]),
                    "created_at": r[3],
                    "updated_at": mtime,
                    "model": r[5] or "",
                    "effort": r[6] or "",
                    "tokens_used": r[7] or 0,
                }
        except sqlite3.OperationalError as exc:
            if "no such table" not in str(exc) and "no such column" not in str(exc):
                raise

    # Scan recent sessions alongside the database; scan all dates when it is absent.
    now = datetime.now()
    if not scan_sessions:
        day_dirs = []
    elif STATE_DB.is_file():
        day_dirs = [SESSIONS_DIR / f"{day.year:04d}" / f"{day.month:02d}" / f"{day.day:02d}" for day in (now - timedelta(days=delta) for delta in range(3))]
    else:
        day_dirs = [p for p in SESSIONS_DIR.glob("*/*/*") if p.is_dir()]
    for day_dir in day_dirs:
        if not day_dir.is_dir():
            continue
        for fp in day_dir.glob("rollout-*.jsonl"):
            try:
                st = fp.stat()
            except OSError:
                continue
            hdr = read_session_header(fp)
            if not hdr or hdr.get("source") != "exec":
                continue
            sid = hdr["session_id"]
            if not sid:
                continue
            if sid in by_sid:
                by_sid[sid]["updated_at"] = max(by_sid[sid]["updated_at"], st.st_mtime)
                if not by_sid[sid]["rollout_path"]:
                    by_sid[sid]["rollout_path"] = str(fp)
            else:
                by_sid[sid] = {
                    "session_id": sid,
                    "rollout_path": str(fp),
                    "cwd": hdr["cwd"],
                    "created_at": hdr["created_at"],
                    "updated_at": st.st_mtime,
                    "model": "",
                    "effort": "",
                    "tokens_used": 0,
                }

    ordered = sorted(by_sid.values(), key=lambda x: float(x.get("updated_at") or 0), reverse=True)
    return ordered[:limit] + [th for th in ordered[limit:] if th["session_id"] in include_session_ids]


def _is_pid_alive(pid):
    try:
        pid_int = int(pid)
    except (TypeError, ValueError):
        return False
    if pid_int <= 0:
        return False
    if os.name == "nt":
        try:
            import ctypes
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            STILL_ACTIVE = 259
            handle = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid_int)
            if not handle:
                return ctypes.windll.kernel32.GetLastError() == 5  # ERROR_ACCESS_DENIED means process exists
            try:
                code = ctypes.c_ulong(0)
                ok = ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
                return bool(ok and code.value == STILL_ACTIVE)
            finally:
                ctypes.windll.kernel32.CloseHandle(handle)
        except Exception:
            return False
    try:
        os.kill(pid_int, 0)
        return True
    except OSError:
        return False


def _kill_pid_tree(pid):
    try:
        pid_int = int(pid)
    except (TypeError, ValueError):
        return
    if pid_int <= 0:
        return
    if os.name == "nt":
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(pid_int)], stdin=subprocess.DEVNULL, capture_output=True, check=False)
    else:
        import signal
        try:
            os.kill(pid_int, signal.SIGTERM)
        except OSError:
            pass


def stop_codex_dispatches(dispatch_id="", session_id="", reason="停止工作"):
    reason_text = (reason or "").strip() or "停止工作"
    entries = load_dispatches()
    changed = False
    stopped = []
    target_sid = (session_id or "").strip()
    target_cwd = ""

    for d in entries:
        if not isinstance(d, dict) or d.get("direction", "ag_to_codex") != "ag_to_codex":
            continue
        if d.get("status") != "running":
            continue
        match = False
        if dispatch_id and d.get("dispatch_id") == dispatch_id:
            match = True
        elif target_sid and d.get("session_id") == target_sid:
            match = True
        elif not dispatch_id and not target_sid:
            match = True
        if match:
            if d.get("pid"):
                _kill_pid_tree(d["pid"])
            d["status"] = "aborted"
            d["ended_at"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
            if not target_sid and d.get("session_id"):
                target_sid = str(d["session_id"])
            if not target_cwd and d.get("target_root"):
                target_cwd = str(d["target_root"])
            stopped.append(d.get("dispatch_id") or "")
            changed = True

    if not target_sid:
        active = load_active_thread()
        if active:
            target_sid = active.get("session_id") or ""
            target_cwd = target_cwd or active.get("cwd") or ""

    if target_sid or stopped:
        now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        entries.append({
            "dispatch_id": f"stop-{uuid.uuid4().hex[:12]}",
            "direction": "ag_to_codex",
            "session_id": target_sid,
            "target_root": target_cwd,
            "mode": "control",
            "sandbox": "",
            "model": "",
            "effort": "",
            "started_at": now_iso,
            "ended_at": now_iso,
            "prompt_preview": reason_text,
            "stop_reply": "已收到停止指令，任务已中止。",
            "is_stop_command": True,
            "status": "aborted",
        })
        changed = True

    if changed:
        CODEX_HOME.mkdir(parents=True, exist_ok=True)
        tmp = DISPATCH_LOG.with_name(f".dispatch-{uuid.uuid4().hex[:8]}.tmp")
        tmp.write_text(json.dumps(entries[-200:], ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, DISPATCH_LOG)
    return {"stopped_dispatches": stopped, "session_id": target_sid, "reason": reason_text}


def load_hidden_threads():
    if not HIDDEN_THREADS_FILE.is_file():
        return set()
    try:
        data = json.loads(HIDDEN_THREADS_FILE.read_text(encoding="utf-8-sig"))
        return {str(x) for x in data if x} if isinstance(data, list) else set()
    except Exception:
        return set()


def _add_hidden_thread(sid):
    hidden = load_hidden_threads()
    hidden.add(sid)
    CODEX_HOME.mkdir(parents=True, exist_ok=True)
    tmp = HIDDEN_THREADS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(sorted(hidden), ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, HIDDEN_THREADS_FILE)


def load_active_thread():
    if not ACTIVE_THREAD_FILE.is_file():
        return None
    try:
        data = json.loads(ACTIVE_THREAD_FILE.read_text(encoding="utf-8-sig"))
        if isinstance(data, dict) and data.get("session_id"):
            return data
    except Exception:
        pass
    return None


def save_active_thread(session_id="", cwd="", title="", project=""):
    sid = (session_id or "").strip()
    if not sid:
        try:
            ACTIVE_THREAD_FILE.unlink()
        except FileNotFoundError:
            pass
        return None
    payload = {
        "session_id": sid,
        "cwd": clean_path(cwd),
        "title": (title or "").strip(),
        "project": (project or "").strip(),
        "selected_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    CODEX_HOME.mkdir(parents=True, exist_ok=True)
    tmp = ACTIVE_THREAD_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, ACTIVE_THREAD_FILE)
    return payload


def _fmt_window_info(win):
    if not isinstance(win, dict):
        return None
    used = float(win.get("used_percent") if win.get("used_percent") is not None else (win.get("usedPercent") or 0.0))
    resets_at = win.get("resets_at") if win.get("resets_at") is not None else win.get("resetsAt")
    window_mins = win.get("window_minutes") if win.get("window_minutes") is not None else (win.get("windowDurationMins") or 0)
    return {
        "used_percent": round(used, 1),
        "remaining_percent": round(max(0.0, 100.0 - used), 1),
        "window_minutes": int(window_mins or 0),
        "resets_at": resets_at,
        "resets_fmt": fmt_ts(resets_at) if resets_at else "-",
    }


def _save_rate_limits_cache(payload):
    try:
        CODEX_HOME.mkdir(parents=True, exist_ok=True)
        tmp = RATE_LIMITS_CACHE_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False) + "\n", encoding="utf-8")
        os.replace(tmp, RATE_LIMITS_CACHE_FILE)
    except OSError:
        pass


def _spawn_codex_app_server(codex_exe):
    env = dict(os.environ, CODEX_INTERNAL_ORIGINATOR_OVERRIDE="Codex Desktop")
    cmd = [codex_exe, "app-server", "--stdio"]
    if os.name == "nt":
        wj = pathlib.Path(__file__).with_name("windows_job.py")
        if wj.is_file():
            py_exe = getattr(sys, "_base_executable", None) or sys.executable
            cmd = [py_exe, "-I", str(wj), *cmd]
    kwargs = {}
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    return subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        env=env,
        **kwargs,
    )


def fetch_live_rate_limits(timeout_s=10.0):
    codex_exe = _find_codex_exe()
    if not codex_exe:
        return None
    proc = None
    try:
        proc = _spawn_codex_app_server(codex_exe)
        def send(obj):
            proc.stdin.write(json.dumps(obj) + "\n")
            proc.stdin.flush()

        send({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"clientInfo": {"name": "codex_vscode", "title": "Codex Desktop", "version": "0.1.0"}},
        })
        deadline = time.time() + timeout_s
        rl_raw = None
        while time.time() < deadline:
            line = proc.stdout.readline()
            if not line:
                break
            try:
                msg = json.loads(line)
            except Exception:
                continue
            if msg.get("id") == 1:
                send({"jsonrpc": "2.0", "method": "initialized"})
                send({"jsonrpc": "2.0", "id": 2, "method": "account/rateLimits/read", "params": {}})
            elif msg.get("id") == 2:
                res = msg.get("result") or {}
                by_id = res.get("rateLimitsByLimitId") or {}
                cand = by_id.get("codex") or res.get("rateLimits")
                if not isinstance(cand, dict) or (not cand.get("primary") and not cand.get("secondary")):
                    for v in by_id.values():
                        if isinstance(v, dict) and (v.get("primary") or v.get("secondary")):
                            cand = v
                            break
                if isinstance(cand, dict):
                    rl_raw = cand
                break
        if not rl_raw:
            return None
        primary_info = _fmt_window_info(rl_raw.get("primary"))
        secondary_info = _fmt_window_info(rl_raw.get("secondary"))
        if not primary_info and not secondary_info:
            return None
        now_ts = time.time()
        live = {
            "plan_type": rl_raw.get("planType") or rl_raw.get("plan_type") or "",
            "limit_id": rl_raw.get("limitId") or rl_raw.get("limit_id") or "codex",
            "primary": primary_info,
            "secondary": secondary_info,
            "credits": rl_raw.get("credits") if isinstance(rl_raw.get("credits"), dict) else None,
            "updated_ts": now_ts,
            "updated_fmt": fmt_ts(now_ts),
            "source": "live",
        }
        _save_rate_limits_cache(live)
        return live
    except Exception:
        return None
    finally:
        if proc is not None:
            try:
                proc.terminate()
            except Exception:
                pass


def read_latest_rate_limits(force_live=False):
    if force_live:
        live = fetch_live_rate_limits()
        if live:
            return live

    cached = None
    cached_ts = 0.0
    if RATE_LIMITS_CACHE_FILE.is_file():
        try:
            obj = json.loads(RATE_LIMITS_CACHE_FILE.read_text(encoding="utf-8-sig"))
            if isinstance(obj, dict) and (obj.get("primary") or obj.get("secondary")):
                cached = obj
                cached_ts = float(obj.get("updated_ts") or 0.0)
                if not cached_ts and obj.get("updated_fmt"):
                    dt = parse_dt(obj.get("updated_fmt"))
                    cached_ts = dt.timestamp() if dt else RATE_LIMITS_CACHE_FILE.stat().st_mtime
        except Exception:
            pass

    best = None
    best_ts = 0.0
    if SESSIONS_DIR.is_dir():
        rollouts = []
        for fp in SESSIONS_DIR.glob("*/*/*/rollout-*.jsonl"):
            try:
                rollouts.append((fp.stat().st_mtime, fp))
            except OSError:
                continue
        rollouts.sort(key=lambda x: x[0], reverse=True)
        for _, fp in rollouts[:100]:
            try:
                lines = fp.read_text(encoding="utf-8", errors="replace").splitlines()
            except OSError:
                continue
            for raw in reversed(lines):
                if "rate_limits" not in raw:
                    continue
                try:
                    obj = json.loads(raw)
                except Exception:
                    continue
                if obj.get("type") != "event_msg":
                    continue
                pl = obj.get("payload") or {}
                if pl.get("type") != "token_count":
                    continue
                rl = pl.get("rate_limits")
                if not isinstance(rl, dict):
                    continue
                primary_info = _fmt_window_info(rl.get("primary"))
                secondary_info = _fmt_window_info(rl.get("secondary"))
                if not primary_info and not secondary_info:
                    continue
                dt = parse_dt(obj.get("timestamp"))
                ts_val = dt.timestamp() if dt else fp.stat().st_mtime
                if ts_val >= best_ts:
                    best_ts = ts_val
                    best = {
                        "plan_type": rl.get("plan_type") or "",
                        "limit_id": rl.get("limit_id") or "codex",
                        "primary": primary_info,
                        "secondary": secondary_info,
                        "credits": rl.get("credits") if isinstance(rl.get("credits"), dict) else None,
                        "updated_ts": ts_val,
                        "updated_fmt": fmt_ts(obj.get("timestamp")),
                        "source": "rollout",
                    }
                break

    if cached and cached_ts >= best_ts:
        return cached
    if best:
        _save_rate_limits_cache(best)
        return best
    if cached:
        return cached
    return None


def load_codex_model_config():
    env_policy = str(os.environ.get("ANTIGRAVITY_MONITOR_CODEX_MODEL_POLICY") or "").strip().lower()
    if CODEX_CONFIG_FILE.is_file():
        try:
            data = json.loads(CODEX_CONFIG_FILE.read_text(encoding="utf-8-sig"))
            if isinstance(data, dict):
                pol = env_policy if env_policy in ("allow_override", "inherit_only") else str(data.get("model_policy") or "allow_override")
                if pol not in ("allow_override", "inherit_only"):
                    pol = "allow_override"
                return {
                    "model": str(data.get("model") or ""),
                    "effort": str(data.get("effort") or ""),
                    "fast_mode": bool(data.get("fast_mode") is True),
                    "model_policy": pol,
                }
        except Exception:
            pass
    pol = env_policy if env_policy in ("allow_override", "inherit_only") else "allow_override"
    return {"model": "", "effort": "", "fast_mode": False, "model_policy": pol}


def save_codex_model_config(model="", effort="", fast_mode=None, model_policy=None):
    prev = load_codex_model_config()
    # fast_mode is strictly manual-only: preserve previous state unless explicitly toggled
    next_fast = bool(fast_mode) if isinstance(fast_mode, bool) else bool(prev.get("fast_mode") is True)
    next_pol = str(model_policy) if model_policy in ("allow_override", "inherit_only") else str(prev.get("model_policy") or "allow_override")
    payload = {
        "model": (model or "").strip(),
        "effort": (effort or "").strip(),
        "fast_mode": next_fast,
        "model_policy": next_pol,
    }
    CODEX_HOME.mkdir(parents=True, exist_ok=True)
    tmp = CODEX_CONFIG_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, CODEX_CONFIG_FILE)
    return payload


def _is_pro_plan(plan_type):
    pt = str(plan_type or "").strip().lower()
    return pt in ("pro", "enterprise", "edu", "business")


def load_available_models(plan_type=""):
    is_pro = _is_pro_plan(plan_type)
    if MODELS_CACHE_FILE.is_file():
        try:
            data = json.loads(MODELS_CACHE_FILE.read_text(encoding="utf-8", errors="replace"))
            models = []
            for m in (data.get("models") or []):
                slug = m.get("slug")
                if not slug or m.get("visibility") == "hide":
                    continue
                efforts = [r.get("effort") for r in (m.get("supported_reasoning_levels") or []) if r.get("effort")]
                if not is_pro:
                    efforts = [e for e in efforts if e != "max"]
                supports_fast = bool(m.get("additional_speed_tiers") or m.get("service_tiers"))
                models.append({
                    "slug": slug,
                    "name": m.get("display_name") or slug,
                    "efforts": efforts or ["low", "medium", "high", "xhigh"],
                    "supports_fast": supports_fast,
                })
            if models:
                return models
        except Exception:
            pass
    fallback_efforts = ["low", "medium", "high", "xhigh", "max", "ultra"] if is_pro else ["low", "medium", "high", "xhigh", "ultra"]
    return [
        {"slug": "gpt-6.2-astra", "name": "GPT-6.2-Astra", "efforts": fallback_efforts, "supports_fast": True},
        {"slug": "gpt-6.2-sol", "name": "GPT-6.2-Sol", "efforts": fallback_efforts, "supports_fast": True},
        {"slug": "gpt-6.1-sol", "name": "GPT-6.1-Sol", "efforts": fallback_efforts, "supports_fast": True},
    ]


def _load_global_state_raw():
    if GLOBAL_STATE_FILE.is_file():
        try:
            data = json.loads(GLOBAL_STATE_FILE.read_text(encoding="utf-8", errors="replace"))
            if isinstance(data, dict):
                return data
        except Exception:
            pass
    return {}


def _save_global_state_raw(gs):
    CODEX_HOME.mkdir(parents=True, exist_ok=True)
    tmp = GLOBAL_STATE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(gs, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, GLOBAL_STATE_FILE)


def create_codex_project(name, root_path):
    pname = (name or "").strip()
    rpath = clean_path(root_path).strip().strip('"').strip("'")
    if not rpath:
        if not pname:
            raise ValueError("Project name or path is required")
        rpath = str((pathlib.Path.home() / "Desktop" / pname))
    p = pathlib.Path(rpath).expanduser()
    if p.exists() and not p.is_dir():
        raise ValueError(f"Path exists and is not a directory: {rpath}")
    if not p.exists():
        p.mkdir(parents=True, exist_ok=True)
    resolved = str(p.resolve())
    if not pname:
        pname = p.name or resolved
    gs = _load_global_state_raw()
    lp = gs.setdefault("local-projects", {})
    po = gs.setdefault("project-order", [])
    now_ms = int(time.time() * 1000)
    for pid, pdata in lp.items():
        if any(path_key(rp) == path_key(resolved) for rp in (pdata.get("rootPaths") or [])):
            pdata["name"] = pname
            pdata["updatedAt"] = now_ms
            _save_global_state_raw(gs)
            return pid
    pid = str(uuid.uuid4())
    lp[pid] = {"id": pid, "name": pname, "rootPaths": [resolved], "createdAt": now_ms, "updatedAt": now_ms}
    if pid not in po:
        po.insert(0, pid)
    _save_global_state_raw(gs)
    return pid


def rename_codex_project(project_id, new_name):
    pid = (project_id or "").strip()
    name = (new_name or "").strip()
    if not pid or not name:
        raise ValueError("project_id and new_name are required")
    gs = _load_global_state_raw()
    lp = gs.get("local-projects") or {}
    if pid not in lp:
        raise ValueError(f"Project not found: {pid}")
    lp[pid]["name"] = name
    lp[pid]["updatedAt"] = int(time.time() * 1000)
    _save_global_state_raw(gs)


def delete_codex_project(project_id):
    pid = (project_id or "").strip()
    if not pid:
        raise ValueError("project_id is required")
    gs = _load_global_state_raw()
    lp = gs.get("local-projects") or {}
    lp.pop(pid, None)
    if isinstance(gs.get("project-order"), list):
        gs["project-order"] = [x for x in gs["project-order"] if x != pid]
    assigns = gs.get("thread-project-assignments") or {}
    pless = gs.setdefault("projectless-thread-ids", [])
    for sid in [k for k, v in assigns.items() if isinstance(v, dict) and v.get("projectId") == pid]:
        assigns.pop(sid, None)
        if sid not in pless:
            pless.append(sid)
    _save_global_state_raw(gs)


def rename_codex_thread(session_id, new_title):
    sid = (session_id or "").strip()
    title = (new_title or "").strip()
    if not sid or not title:
        raise ValueError("session_id and new_title are required")
    now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    CODEX_HOME.mkdir(parents=True, exist_ok=True)
    with SESSION_INDEX_FILE.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"id": sid, "thread_name": title, "updated_at": now_iso}, ensure_ascii=False) + "\n")
    if STATE_DB.is_file():
        try:
            with closing(sqlite3.connect(str(STATE_DB), timeout=5.0)) as con:
                con.execute("UPDATE threads SET name = ? WHERE id = ?", (title, sid))
                con.commit()
        except sqlite3.OperationalError:
            pass
    active = load_active_thread()
    if active and active.get("session_id") == sid:
        save_active_thread(sid, active.get("cwd", ""), title, active.get("project", ""))


def _find_codex_exe():
    env_exe = clean_path(os.environ.get("ANTIGRAVITY_MONITOR_CODEX_PATH") or "").strip().strip('"').strip("'")
    if env_exe and pathlib.Path(env_exe).is_file():
        return env_exe
    try:
        r = subprocess.run(
            ["powershell", "-NoProfile", "-Command", "(Get-AppxPackage OpenAI.Codex | Select-Object -First 1).InstallLocation"],
            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=8, check=False
        )
        loc = r.stdout.strip()
        if loc and (pathlib.Path(loc) / "app/resources/codex.exe").is_file():
            return str(pathlib.Path(loc) / "app/resources/codex.exe")
    except Exception:
        pass
    import shutil
    found = shutil.which("codex")
    if found:
        return found
    sandbox_bin = CODEX_HOME / ".sandbox-bin" / ("codex.exe" if os.name == "nt" else "codex")
    return str(sandbox_bin) if sandbox_bin.is_file() else None


def delete_codex_thread(session_id):
    sid = (session_id or "").strip()
    if not sid:
        raise ValueError("session_id is required")
    _add_hidden_thread(sid)
    is_uuid = False
    try:
        uuid.UUID(sid)
        is_uuid = True
    except ValueError:
        pass
    if is_uuid:
        codex_exe = _find_codex_exe()
        if codex_exe:
            try:
                subprocess.run(
                    [codex_exe, "delete", "--force", sid],
                    stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=15, check=False
                )
            except Exception:
                pass
    if STATE_DB.is_file():
        try:
            with closing(sqlite3.connect(str(STATE_DB), timeout=5.0)) as con:
                con.execute("UPDATE threads SET archived = 1 WHERE id = ?", (sid,))
                con.commit()
        except sqlite3.OperationalError:
            pass
    gs = _load_global_state_raw()
    if isinstance(gs.get("pinned-thread-ids"), list):
        gs["pinned-thread-ids"] = [x for x in gs["pinned-thread-ids"] if x != sid]
    if isinstance(gs.get("projectless-thread-ids"), list):
        gs["projectless-thread-ids"] = [x for x in gs["projectless-thread-ids"] if x != sid]
    if isinstance(gs.get("thread-project-assignments"), dict):
        gs["thread-project-assignments"].pop(sid, None)
    _save_global_state_raw(gs)
    active = load_active_thread()
    if active and active.get("session_id") == sid:
        save_active_thread("")


def create_codex_thread(project_id="", cwd="", title="新对话"):
    tname = (title or "").strip() or "新对话"
    gs = _load_global_state_raw()
    lp = gs.get("local-projects") or {}
    target_cwd = clean_path(cwd).strip()
    pname = ""
    if project_id and project_id in lp:
        pdata = lp[project_id]
        pname = pdata.get("name") or ""
        if not target_cwd and pdata.get("rootPaths"):
            target_cwd = clean_path(pdata["rootPaths"][0])
    if not target_cwd:
        target_cwd = os.getcwd()
    if not pname:
        pname = pathlib.Path(target_cwd).name or "Codex"

    codex_exe = _find_codex_exe()
    if not codex_exe:
        raise RuntimeError("Codex CLI executable not found")

    proc = _spawn_codex_app_server(codex_exe)
    sid = ""
    try:
        def send(obj):
            proc.stdin.write(json.dumps(obj) + "\n")
            proc.stdin.flush()

        send({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"clientInfo": {"name": "codex_vscode", "title": "Codex Desktop", "version": "0.1.0"}}})
        deadline = time.time() + 25
        while time.time() < deadline:
            line = proc.stdout.readline()
            if not line:
                break
            try:
                msg = json.loads(line)
            except Exception:
                continue
            if msg.get("id") == 1:
                send({"jsonrpc": "2.0", "method": "initialized"})
                send({"jsonrpc": "2.0", "id": 2, "method": "thread/start", "params": {"cwd": target_cwd, "approvalPolicy": "never", "sandbox": "workspace-write"}})
            elif msg.get("id") == 2:
                sid = (msg.get("result") or {}).get("thread", {}).get("id", "")
                if sid:
                    send({"jsonrpc": "2.0", "id": 3, "method": "thread/name/set", "params": {"threadId": sid, "name": tname}})
                else:
                    break
            elif msg.get("id") == 3:
                break
    finally:
        proc.terminate()
    if not sid:
        raise RuntimeError("Failed to create Codex thread via app-server")

    if project_id and project_id in lp:
        assigns = gs.setdefault("thread-project-assignments", {})
        assigns[sid] = {"projectKind": "local", "projectId": project_id}
    else:
        pless = gs.setdefault("projectless-thread-ids", [])
        if sid not in pless:
            pless.append(sid)
    _save_global_state_raw(gs)
    save_active_thread(sid, target_cwd, tname, pname)
    return sid


def open_in_explorer(target_path):
    tp = clean_path(target_path).strip()
    if not tp:
        raise ValueError("Path is empty")
    p = pathlib.Path(tp)
    if not p.exists():
        raise ValueError(f"Path does not exist: {tp}")
    if os.name == "nt":
        subprocess.Popen(["explorer", str(p.resolve())])
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(p.resolve())])
    else:
        subprocess.Popen(["xdg-open", str(p.resolve())])


def load_codex_desktop_meta():
    meta = {
        "local_projects": {},
        "project_order": [],
        "thread_assignments": {},
        "sidebar_thread_orders": {},
        "pinned_ids": [],
        "projectless_ids": set(),
        "thread_names": {},
    }
    if GLOBAL_STATE_FILE.is_file():
        try:
            gs = json.loads(GLOBAL_STATE_FILE.read_text(encoding="utf-8", errors="replace"))
            if isinstance(gs, dict):
                meta["local_projects"] = gs.get("local-projects") or {}
                meta["project_order"] = gs.get("project-order") or []
                meta["thread_assignments"] = gs.get("thread-project-assignments") or {}
                meta["sidebar_thread_orders"] = gs.get("sidebar-project-thread-orders") or {}
                meta["pinned_ids"] = gs.get("pinned-thread-ids") or []
                meta["projectless_ids"] = set(gs.get("projectless-thread-ids") or [])
        except Exception:
            pass
    if SESSION_INDEX_FILE.is_file():
        try:
            for line in SESSION_INDEX_FILE.read_text(encoding="utf-8", errors="replace").splitlines():
                if not line.strip():
                    continue
                obj = json.loads(line)
                if isinstance(obj, dict) and obj.get("id") and obj.get("thread_name"):
                    meta["thread_names"][obj["id"]] = str(obj["thread_name"])
        except Exception:
            pass
    return meta


def collect_desktop_threads(limit=120, include_session_ids=()):
    if not STATE_DB.is_file():
        return []
    include_session_ids = set(include_session_ids)
    by_sid = {}
    try:
        uri = STATE_DB.as_uri()
        if uri.startswith("file://") and not uri.startswith("file:///"):
            uri = "file:////" + uri.removeprefix("file://")
        with closing(sqlite3.connect(f"{uri}?mode=ro", uri=True)) as con:
            query = """
                SELECT id, rollout_path, cwd, title, created_at, updated_at, model, reasoning_effort, tokens_used, source, name, COALESCE(is_pinned, 0)
                FROM threads
                WHERE COALESCE(archived, 0) = 0 AND source IN ('vscode', 'cli', 'appServer') AND attached_thread_parent_id IS NULL
            """
            rows = con.execute(query + " ORDER BY updated_at DESC LIMIT ?", (limit,)).fetchall()
            if include_session_ids:
                placeholders = ",".join("?" for _ in include_session_ids)
                rows += con.execute(query + f" AND id IN ({placeholders})", tuple(include_session_ids)).fetchall()
        for r in rows:
            rp = clean_path(r[1])
            mtime = pathlib.Path(rp).stat().st_mtime if rp and pathlib.Path(rp).is_file() else (r[5] or 0)
            by_sid[r[0]] = {
                "session_id": r[0],
                "rollout_path": rp,
                "cwd": clean_path(r[2]),
                "db_title": (r[10] or r[3] or "").strip(),
                "created_at": r[4],
                "updated_at": mtime,
                "model": r[6] or "",
                "effort": r[7] or "",
                "tokens_used": r[8] or 0,
                "source": r[9] or "vscode",
                "is_pinned": bool(r[11]),
            }
    except sqlite3.OperationalError:
        return []
    return list(by_sid.values())


def load_dispatches():
    if not DISPATCH_LOG.is_file():
        return []
    try:
        data = json.loads(DISPATCH_LOG.read_text(encoding="utf-8-sig"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def format_cmd(item):
    parsed = item.get("parsed_cmd")
    if isinstance(parsed, list) and parsed:
        parts = [p.get("cmd", "") for p in parsed if isinstance(p, dict) and p.get("cmd")]
        if parts:
            return " && ".join(parts)
    cmd = item.get("command")
    if isinstance(cmd, list):
        if len(cmd) >= 3 and cmd[1] in ("-Command", "-c"):
            return str(cmd[2])
        return " ".join(str(x) for x in cmd)
    return str(cmd or "")


def parse_rollout(path_str, full=False):
    p = pathlib.Path(path_str)
    if not p.is_file():
        return []

    turns = []
    current = None
    last_model = ""
    last_effort = ""
    last_cwd = ""
    shell_calls = {}

    def ensure_turn(turn_id, ts):
        nonlocal current
        if current is None or (turn_id and current.get("turn_id") != turn_id):
            current = {
                "turn_id": turn_id or f"turn-{len(turns) + 1}",
                "started_at": ts,
                "ended_at": None,
                "status": "running",
                "model": last_model,
                "effort": last_effort,
                "cwd": last_cwd,
                "prompt": "",
                "final_message": "",
                "events": [],
                "files": [],
                "cmd_count": 0,
                "tokens": None,
            }
            turns.append(current)
        return current

    try:
        lines = p.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return []

    for raw in lines:
        if not raw.strip():
            continue
        try:
            obj = json.loads(raw)
        except Exception:
            continue
        t = obj.get("type")
        ts = obj.get("timestamp")
        pl = obj.get("payload") or {}

        if t == "turn_context":
            last_model = pl.get("model") or last_model
            last_effort = pl.get("effort") or last_effort
            last_cwd = clean_path(pl.get("cwd") or last_cwd)
            tr = ensure_turn(pl.get("turn_id"), ts)
            tr["model"] = last_model
            tr["effort"] = last_effort
            tr["cwd"] = last_cwd

        else:
            sub = pl.get("type") if t == "event_msg" else None
            if t != "event_msg" or sub not in ("task_started", "thread_settings_applied", "item_completed", "token_count", "task_complete", "turn_aborted"):
                compat = rollout_compat.legacy_item(t, pl, shell_calls, summary_only=False)
                if compat and compat.get("type") == "item_completed":
                    t = "event_msg"
                    pl = compat
                    sub = "item_completed"
                else:
                    continue
            if sub == "task_started":
                tid = (pl.get("turn_attribution") or {}).get("turn_id") or pl.get("turn_id")
                tr = ensure_turn(tid, ts)
                tr["started_at"] = ts
            elif sub == "thread_settings_applied":
                ts_obj = pl.get("thread_settings") or {}
                last_model = ts_obj.get("model") or last_model
                if current:
                    current["model"] = last_model
            elif sub == "item_completed":
                tr = ensure_turn(pl.get("turn_id"), ts)
                item = pl.get("item") or {}
                itype = item.get("type")
                if itype == "UserMessage":
                    texts = [c.get("text", "") for c in (item.get("content") or []) if isinstance(c, dict)]
                    full = "\n".join(x for x in texts if x).strip()
                    if full and not tr["prompt"]:
                        tr["prompt"] = strip_discipline_footer(full)
                elif itype == "AgentMessage":
                    texts = [c.get("text", "") or c.get("Text", "") for c in (item.get("content") or []) if isinstance(c, dict)]
                    msg = "\n".join(x for x in texts if x).strip()
                    if msg:
                        if item.get("phase") == "commentary":
                            tr["events"].append({
                                "kind": "commentary",
                                "ts": fmt_ts(ts),
                                "text": msg,
                            })
                        else:
                            tr["final_message"] = msg
                elif itype == "CommandExecution":
                    cmd_str = format_cmd(item)
                    dur_obj = item.get("duration") or {}
                    dur_s = None
                    if isinstance(dur_obj, dict) and "secs" in dur_obj:
                        dur_s = round(dur_obj.get("secs", 0) + dur_obj.get("nanos", 0) / 1e9, 2)
                    out = str(item.get("aggregated_output") or "")
                    out_trunc = False
                    if not full and len(out) > 4000:
                        out = out[:4000] + "\n... (truncated)"
                        out_trunc = True
                    tr["cmd_count"] += 1
                    tr["events"].append({
                        "kind": "command",
                        "ts": fmt_ts(ts),
                        "cmd": cmd_str,
                        "exit_code": item.get("exit_code"),
                        "duration_s": dur_s,
                        "output": out,
                        "truncated": out_trunc,
                    })
                elif itype == "FileChange":
                    changes = item.get("changes") or {}
                    file_items = []
                    for fpath, meta in changes.items():
                        cpath = clean_path(fpath)
                        kind = meta.get("type", "edit") if isinstance(meta, dict) else "edit"
                        diff = ""
                        diff_trunc = False
                        if isinstance(meta, dict):
                            if meta.get("unified_diff"):
                                diff = str(meta["unified_diff"])
                            elif meta.get("content"):
                                raw_lines = str(meta["content"]).splitlines()
                                if not full and len(raw_lines) > 180:
                                    diff = "\n".join("+" + ln for ln in raw_lines[:180]) + f"\n... (+{len(raw_lines) - 180} more lines)"
                                    diff_trunc = True
                                else:
                                    diff = "\n".join("+" + ln for ln in raw_lines)
                        if not full and len(diff) > 10000:
                            diff = diff[:10000] + "\n... (truncated)"
                            diff_trunc = True
                        f_entry = {"path": cpath, "kind": kind, "diff": diff, "truncated": diff_trunc}
                        file_items.append(f_entry)
                        existing = next((x for x in tr["files"] if path_key(x["path"]) == path_key(cpath)), None)
                        if existing is None:
                            tr["files"].append({"path": cpath, "kind": kind})
                        elif kind == "delete":
                            existing["kind"] = "delete"
                        elif existing["kind"] != "add":
                            existing["kind"] = kind
                    if file_items:
                        tr["events"].append({
                            "kind": "file_change",
                            "ts": fmt_ts(ts),
                            "changes": file_items,
                        })
            elif sub == "token_count":
                info = pl.get("info") or {}
                usage = info.get("last_token_usage") or info.get("total_token_usage") or {}
                if current and usage:
                    inp = usage.get("input_tokens", 0) or 0
                    cached = usage.get("cached_input_tokens", 0) or 0
                    out = usage.get("output_tokens", 0) or 0
                    reas = usage.get("reasoning_output_tokens", 0) or 0
                    tot = usage.get("total_tokens", inp + out) or 0
                    current["tokens"] = {
                        "input": inp,
                        "cached": cached,
                        "output": out,
                        "reasoning": reas,
                        "total": tot,
                    }
            elif sub in ("task_complete", "turn_aborted"):
                tid = (pl.get("turn_attribution") or {}).get("turn_id") or pl.get("turn_id")
                tr = ensure_turn(tid, ts)
                tr["ended_at"] = ts
                err_obj = pl.get("error")
                if isinstance(err_obj, dict):
                    err_code = str(err_obj.get("codex_error_info") or err_obj.get("code") or "")
                    err_msg = str(err_obj.get("message") or "")
                elif err_obj:
                    err_code = ""
                    err_msg = str(err_obj)
                else:
                    err_code = ""
                    err_msg = ""
                if err_code:
                    tr["error_code"] = err_code
                if err_msg:
                    tr["error_message"] = err_msg
                if sub == "turn_aborted" or pl.get("status") == "aborted":
                    tr["status"] = "aborted"
                elif tr["status"] != "aborted":
                    if err_code == "usage_limit_exceeded" or "usage limit" in err_msg.lower():
                        tr["status"] = "rate_limited"
                    elif err_obj or pl.get("status") in ("error", "failed"):
                        tr["status"] = "failed"
                    elif tr["status"] == "running":
                        tr["status"] = "completed"
                if pl.get("last_agent_message"):
                    tr["final_message"] = pl["last_agent_message"]

    cleaned_turns = []
    try:
        file_age_s = max(0.0, time.time() - p.stat().st_mtime)
    except OSError:
        file_age_s = 0.0
    for idx, tr in enumerate(turns):
        if file_age_s > 600:
            if not tr["prompt"] and not tr["events"] and not tr["final_message"]:
                continue
            if tr["status"] == "running":
                tr["status"] = "aborted" if not tr["final_message"] and not tr["events"] else "completed"
        s_dt = parse_dt(tr["started_at"])
        e_dt = parse_dt(tr["ended_at"])
        tr["duration_s"] = round((e_dt - s_dt).total_seconds(), 1) if (s_dt and e_dt) else None
        tr["started_ms"] = to_epoch_ms(tr["started_at"])
        tr["started_fmt"] = fmt_ts(tr["started_at"])
        tr["ended_fmt"] = fmt_ts(tr["ended_at"])
        cleaned_turns.append(tr)
    return cleaned_turns


def dispatch_session_ids(dispatches, session_id, dispatch_id):
    ids = {session_id} if session_id else set()
    if dispatch_id:
        ids.add(dispatch_id)
        ids.update(d["session_id"] for d in dispatches if d.get("dispatch_id") == dispatch_id and d.get("session_id"))
    return ids


def _resolve_project_meta(sid, cwd, desktop_meta, is_desktop=False):
    local_projects = desktop_meta["local_projects"]
    project_order = desktop_meta["project_order"]
    order_map = {pid: idx for idx, pid in enumerate(project_order)}
    assign = desktop_meta["thread_assignments"].get(sid)
    pid = assign.get("projectId") if isinstance(assign, dict) else None
    is_projectless = sid in desktop_meta.get("projectless_ids", set())

    if not pid and not is_projectless and cwd:
        ck = path_key(cwd)
        for cand_pid, pdata in local_projects.items():
            for rp in (pdata.get("rootPaths") or []):
                if path_key(rp) == ck:
                    pid = cand_pid
                    break
            if pid:
                break

    proj_data = local_projects.get(pid) if pid else None
    if isinstance(proj_data, dict) and proj_data.get("name"):
        pname = proj_data["name"]
        porder = order_map.get(pid, 9990)
    elif is_desktop:
        pid = "__projectless__"
        pname = "未归类对话"
        porder = 9998
    else:
        pname = pathlib.Path(cwd).name if cwd else "unknown"
        porder = 9999

    custom_orders = desktop_meta["sidebar_thread_orders"].get(pid) if pid and pid != "__projectless__" else None
    torder = custom_orders.index(sid) if isinstance(custom_orders, list) and sid in custom_orders else 9999
    return {
        "project_id": pid or "",
        "project": pname,
        "project_order": porder,
        "thread_order": torder,
        "pinned": sid in desktop_meta["pinned_ids"],
        "title": desktop_meta["thread_names"].get(sid, ""),
    }


def get_full_turn(session_id, turn_id):
    sid = str(session_id or "").strip()
    tid = str(turn_id or "").strip()
    if not sid:
        raise ValueError("session_id is required")
    rollout_path = ""
    for th in collect_exec_threads(limit=0, include_session_ids={sid}, scan_sessions=False):
        if th.get("session_id") == sid and th.get("rollout_path"):
            rollout_path = th["rollout_path"]
            break
    if not rollout_path:
        for dt in collect_desktop_threads(limit=0, include_session_ids={sid}):
            if dt.get("session_id") == sid and dt.get("rollout_path"):
                rollout_path = dt["rollout_path"]
                break
    if not rollout_path and SESSIONS_DIR.is_dir():
        for fp in SESSIONS_DIR.glob(f"*/*/*{sid}*.jsonl"):
            rollout_path = str(fp)
            break
    if not rollout_path:
        raise ValueError("未找到该会话的本地日志文件")
    turns = parse_rollout(rollout_path, full=True)
    target = next((t for t in turns if t.get("turn_id") == tid), None) or (turns[-1] if turns else None)
    if not target:
        raise ValueError("未找到对应轮次的完整记录")
    return {"session_id": sid, "turn": target}


def build_state(limit=25, include_session_id="", include_dispatch_id=""):
    global _LAST_ORPHAN_CHECK
    now_t = time.time()
    if now_t - _LAST_ORPHAN_CHECK > 15.0:
        _LAST_ORPHAN_CHECK = now_t
        dispatch_log.reconcile_orphans(_is_pid_alive)
    hidden_ids = load_hidden_threads()
    dispatches = [
        d for d in load_dispatches()
        if isinstance(d, dict) and d.get("direction", "ag_to_codex") == "ag_to_codex"
        and d.get("session_id") not in hidden_ids
    ]
    active_thread = load_active_thread()
    active_sid = active_thread["session_id"] if active_thread else ""
    target_sids = dispatch_session_ids(dispatches, include_session_id, include_dispatch_id)
    if active_sid:
        target_sids.add(active_sid)
    dispatched_sids = {d.get("session_id") for d in dispatches if d.get("session_id")}
    desktop_meta = load_codex_desktop_meta()
    threads = [th for th in collect_exec_threads(limit=limit + 1, include_session_ids=target_sids) if th["session_id"] not in hidden_ids]
    can_match_pending = len(threads) <= limit
    threads = threads[:limit] + [th for th in threads[limit:] if th["session_id"] in target_sids]

    sessions = []
    by_sid = {}

    def _build_session_item(th, turns, direction="ag_to_codex", is_desktop=False, db_title="", is_pinned=False):
        model = th["model"] or next((t["model"] for t in reversed(turns) if t.get("model")), "unknown")
        effort = th["effort"] or next((t["effort"] for t in reversed(turns) if t.get("effort")), "")
        pmeta = _resolve_project_meta(th["session_id"], th["cwd"], desktop_meta, is_desktop=is_desktop)
        title = pmeta["title"] or (db_title.splitlines()[0].strip() if db_title else "")
        item = {
            "session_id": th["session_id"],
            "dispatch_ids": [],
            "direction": direction,
            "cwd": th["cwd"],
            "project": pmeta["project"],
            "model": model,
            "effort": effort,
            "updated_fmt": fmt_ts(th["updated_at"]),
            "updated_ms": to_epoch_ms(th["updated_at"]),
            "tokens_used": th["tokens_used"],
            "status": turns[-1]["status"],
            "turns": turns,
        }
        if title:
            item["title"] = title
        elif is_desktop:
            item["title"] = "Codex 对话"
        if pmeta["project_id"]:
            item["project_id"] = pmeta["project_id"]
        if pmeta["project_order"] != 9999:
            item["project_order"] = pmeta["project_order"]
        if pmeta["thread_order"] != 9999:
            item["thread_order"] = pmeta["thread_order"]
        if pmeta["pinned"] or is_pinned:
            item["pinned"] = True
        return item

    for th in threads:
        turns = parse_rollout(th["rollout_path"])
        if not turns:
            continue
        for tr in turns:
            tr["dispatcher_model"] = ""
        item = _build_session_item(th, turns, direction="ag_to_codex", is_desktop=False)
        sessions.append(item)
        by_sid[th["session_id"]] = item

    # Load Codex Desktop threads before dispatch matching so dispatches targeting a Desktop thread attach cleanly to it.
    desktop_threads = collect_desktop_threads(limit=120, include_session_ids=target_sids | dispatched_sids)
    full_parse_sids = set(target_sids) | dispatched_sids
    deferred_desktop = []
    for dt in desktop_threads:
        sid = dt["session_id"]
        if sid in by_sid or sid in hidden_ids:
            continue
        if sid in full_parse_sids:
            pmeta = _resolve_project_meta(sid, dt["cwd"], desktop_meta, is_desktop=True)
            title = pmeta["title"] or (dt["db_title"].splitlines()[0].strip() if dt["db_title"] else "") or "Codex 对话"
            turns = parse_rollout(dt["rollout_path"]) if dt["rollout_path"] else []
            if not turns:
                turns = [{
                    "turn_id": "summary",
                    "started_ms": to_epoch_ms(dt["created_at"]),
                    "started_fmt": fmt_ts(dt["created_at"]),
                    "ended_fmt": fmt_ts(dt["updated_at"]),
                    "duration_s": None,
                    "status": "completed",
                    "model": dt["model"] or "codex",
                    "dispatcher_model": "",
                    "effort": dt["effort"] or "",
                    "cwd": dt["cwd"],
                    "prompt": title,
                    "final_message": "",
                    "events": [],
                    "files": [],
                    "cmd_count": 0,
                    "tokens": None,
                    "is_summary": True,
                }]
            for tr in turns:
                tr.setdefault("dispatcher_model", "")
            item = _build_session_item(
                dt,
                turns,
                direction="ag_to_codex" if sid in dispatched_sids else "codex_local",
                is_desktop=True,
                db_title=dt["db_title"],
                is_pinned=dt.get("is_pinned", False),
            )
            item["source"] = dt["source"]
            sessions.append(item)
            by_sid[sid] = item
        else:
            deferred_desktop.append(dt)

    matched_turns = set()
    pending = []

    def attach(session, turn, dispatch, status):
        dispatch_id = dispatch.get("dispatch_id") or ""
        turn["dispatch_id"] = dispatch_id
        turn["dispatcher_model"] = dispatch.get("dispatcher_model") or ""
        if dispatch_id and dispatch_id not in session["dispatch_ids"]:
            session["dispatch_ids"].append(dispatch_id)
        if status == "failed" and turn["status"] not in ("aborted", "rate_limited"):
            # Do not overwrite a cleanly completed rollout turn (with final_message and no error)
            clean_completed = (
                turn["status"] == "completed"
                and bool(turn.get("ended_at"))
                and not turn.get("error_message")
                and bool(turn.get("final_message"))
            )
            if not clean_completed:
                turn["status"] = "failed"
        elif status == "aborted" and turn["status"] == "running":
            turn["status"] = "aborted"

    dispatches.sort(key=lambda d: to_epoch_ms(d.get("started_at")) or 0, reverse=True)
    for d in dispatches:
        status = d.get("status")
        if status == "running" and d.get("pid") and not _is_pid_alive(d.get("pid")):
            status = "aborted"
        try:
            if int(d.get("exit_code") or 0) != 0 and status != "aborted":
                status = "failed"
        except (TypeError, ValueError):
            pass
        sid = d.get("session_id") or ""
        d_ms = to_epoch_ms(d.get("started_at")) or 0
        if d.get("is_stop_command"):
            pending.append((d, "aborted", sid, d_ms))
            continue
        session = by_sid.get(sid)
        if session:
            rollout_turns = session["turns"]
            if d_ms:
                candidates = [
                    t for t in rollout_turns
                    if t["started_ms"] is not None and -5000 <= t["started_ms"] - d_ms < 120_000
                    and (to_epoch_ms(t["ended_at"]) or d_ms) >= d_ms
                    and (sid, t["turn_id"]) not in matched_turns
                ]
                turn = min(candidates, key=lambda t: (abs(t["started_ms"] - d_ms), t["started_ms"] < d_ms), default=None)
            else:
                turn = rollout_turns[-1] if rollout_turns else None
            if turn is not None and (sid, turn["turn_id"]) not in matched_turns:
                matched_turns.add((sid, turn["turn_id"]))
                attach(session, turn, d, status)
                session["status"] = rollout_turns[-1]["status"]
                continue
        if status in ("running", "failed"):
            pending.append((d, status, sid, d_ms))

    # Before thread.started, require a unique new rollout with the dispatch's prompt and cwd.
    known_sids = {d.get("session_id") for d in dispatches if d.get("session_id")}
    pending_matches = {}
    match_counts = {}
    for index, (d, status, sid, d_ms) in enumerate(pending):
        root = path_key(d.get("target_root"))
        preview = strip_discipline_footer(d.get("prompt_preview") or "")
        if not can_match_pending or sid or status != "running" or not (d_ms and root and preview):
            continue
        candidates = []
        for session in sessions:
            turn = session["turns"][0]
            if (session["session_id"] not in known_sids and path_key(session["cwd"]) == root
                    and 0 <= (turn["started_ms"] or 0) - d_ms < 120_000
                    and (turn["prompt"] == preview or (len(preview) == 4000 and turn["prompt"].startswith(preview)))):
                candidates.append(session)
                candidate_sid = session["session_id"]
                match_counts[candidate_sid] = match_counts.get(candidate_sid, 0) + 1
        if len(candidates) == 1:
            pending_matches[index] = candidates[0]

    for index, (d, status, sid, d_ms) in enumerate(pending):
        match = pending_matches.get(index)
        if match and match_counts[match["session_id"]] == 1:
            attach(match, match["turns"][0], d, status)
            continue
        session = by_sid.get(sid)
        cwd = clean_path(d.get("target_root", ""))
        is_stop = bool(d.get("is_stop_command"))
        turn = {
            "turn_id": "pending-" + d["dispatch_id"] if session and d.get("dispatch_id") else "pending",
            "dispatch_id": d.get("dispatch_id") or "",
            "started_ms": d_ms,
            "started_fmt": fmt_ts(d.get("started_at")),
            "ended_fmt": fmt_ts(d.get("ended_at")) if is_stop else "-",
            "duration_s": 0 if is_stop else None,
            "status": status,
            "model": d.get("model") or (session.get("model") if session else "") or "config default",
            "dispatcher_model": d.get("dispatcher_model") or "",
            "effort": d.get("effort") or (session.get("effort") if session else "") or "medium",
            "cwd": cwd,
            "prompt": strip_discipline_footer(d.get("prompt_preview") or ""),
            "final_message": str(d.get("stop_reply") or "") if is_stop else "",
            "events": [{"kind": "commentary", "ts": fmt_ts(d.get("started_at")), "text": "任务已派发，等待 Codex 启动并写入事件流..."}] if status == "running" else [],
            "files": [],
            "cmd_count": 0,
            "tokens": None,
        }
        if session:
            turns = session["turns"]
            if is_stop:
                for prev_t in turns:
                    if prev_t.get("status") == "running" and (prev_t.get("started_ms") or 0) <= d_ms:
                        prev_t["status"] = "aborted"
            turns.append(turn)
            turns.sort(key=lambda t: t.get("started_ms") or 0)
            attach(session, turn, d, status)
            if turns[-1] is turn:
                session.update(status=status, updated_fmt=turn["started_fmt"], updated_ms=d_ms)
            continue
        pmeta = _resolve_project_meta(sid, cwd, desktop_meta)
        session = {
            "session_id": sid or d.get("dispatch_id") or "pending",
            "dispatch_ids": [d["dispatch_id"]] if d.get("dispatch_id") else [],
            "direction": "ag_to_codex",
            "cwd": cwd,
            "project": pmeta["project"],
            "model": turn["model"],
            "effort": turn["effort"],
            "updated_fmt": turn["started_fmt"],
            "updated_ms": d_ms,
            "tokens_used": 0,
            "status": status,
            "turns": [turn],
        }
        if pmeta["project_id"]:
            session["project_id"] = pmeta["project_id"]
        if pmeta["project_order"] != 9999:
            session["project_order"] = pmeta["project_order"]
        sessions.insert(0, session)
        if sid:
            by_sid[sid] = session

    # Ensure if a session's last turn is aborted (e.g. after stop command), no earlier turn stays running
    for session in sessions:
        turns = session.get("turns") or []
        if turns and turns[-1].get("status") == "aborted":
            for t in turns:
                if t.get("status") == "running":
                    t["status"] = "aborted"
            session["status"] = "aborted"

    sessions.sort(key=lambda s: (s.get("status") == "running", int(s.get("updated_ms") or 0)), reverse=True)
    visible = sessions[:limit]
    for session in sessions[limit:]:
        if ((include_session_id and session["session_id"] == include_session_id) or
                (include_dispatch_id and (session["session_id"] == include_dispatch_id or
                                          include_dispatch_id in session["dispatch_ids"]))):
            visible.append(session)

    # Append remaining unselected Codex Desktop threads as lightweight summaries.
    for dt in deferred_desktop:
        sid = dt["session_id"]
        if sid in by_sid or sid in hidden_ids:
            continue
        pmeta = _resolve_project_meta(sid, dt["cwd"], desktop_meta, is_desktop=True)
        title = pmeta["title"] or (dt["db_title"].splitlines()[0].strip() if dt["db_title"] else "") or "Codex 对话"
        turns = [{
            "turn_id": "summary",
            "started_ms": to_epoch_ms(dt["created_at"]),
            "started_fmt": fmt_ts(dt["created_at"]),
            "ended_fmt": fmt_ts(dt["updated_at"]),
            "duration_s": None,
            "status": "completed",
            "model": dt["model"] or "codex",
            "dispatcher_model": "",
            "effort": dt["effort"] or "",
            "cwd": dt["cwd"],
            "prompt": title,
            "final_message": "",
            "events": [],
            "files": [],
            "cmd_count": 0,
            "tokens": None,
            "is_summary": True,
        }]
        item = _build_session_item(dt, turns, direction="codex_local", is_desktop=True, db_title=dt["db_title"], is_pinned=dt.get("is_pinned", False))
        item["source"] = dt["source"]
        visible.append(item)

    order_map = {pid: idx for idx, pid in enumerate(desktop_meta["project_order"])}
    projects = []
    for pid, pdata in (desktop_meta["local_projects"] or {}).items():
        if not isinstance(pdata, dict):
            continue
        projects.append({
            "project_id": pid,
            "name": pdata.get("name") or pid,
            "cwd": clean_path((pdata.get("rootPaths") or [""])[0]),
            "order": order_map.get(pid, 9990),
        })
    projects.sort(key=lambda x: x["order"])

    rate_limits = read_latest_rate_limits()
    plan_type = (rate_limits or {}).get("plan_type") or ""
    return {
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "server_time_ms": int(time.time() * 1000),
        "plan_type": plan_type,
        "rate_limits": rate_limits,
        "active_thread": active_thread,
        "model_config": load_codex_model_config(),
        "available_models": load_available_models(plan_type=plan_type),
        "projects": projects,
        "sessions": visible,
    }


def compute_fingerprint(include_session_id="", include_dispatch_id=""):
    parts = []
    for label, fpath in (("d", DISPATCH_LOG), ("a", ACTIVE_THREAD_FILE), ("c", CODEX_CONFIG_FILE), ("h", HIDDEN_THREADS_FILE), ("g", GLOBAL_STATE_FILE), ("i", SESSION_INDEX_FILE), ("r", RATE_LIMITS_CACHE_FILE)):
        if fpath.is_file():
            try:
                st = fpath.stat()
                parts.append(f"{label}:{st.st_mtime_ns}:{st.st_size}")
            except OSError:
                pass
    if STATE_DB.is_file():
        for path in (STATE_DB, STATE_DB.with_name(STATE_DB.name + "-wal")):
            try:
                st = path.stat()
                parts.append(f"{path.name}:{st.st_mtime_ns}:{st.st_size}")
            except OSError:
                pass
        if include_session_id or include_dispatch_id:
            dispatches = (d for d in load_dispatches() if isinstance(d, dict) and d.get("direction", "ag_to_codex") == "ag_to_codex")
            target_sids = dispatch_session_ids(dispatches, include_session_id, include_dispatch_id)
            for thread in collect_exec_threads(limit=0, include_session_ids=target_sids, scan_sessions=False):
                if not thread["rollout_path"]:
                    continue
                path = pathlib.Path(thread["rollout_path"])
                try:
                    st = path.stat()
                    parts.append(f"{path.name}:{st.st_mtime_ns}:{st.st_size}")
                except OSError:
                    pass
    now = datetime.now()
    if STATE_DB.is_file():
        day_dirs = [SESSIONS_DIR / f"{day.year:04d}" / f"{day.month:02d}" / f"{day.day:02d}" for day in (now - timedelta(days=delta) for delta in range(2))]
    else:
        day_dirs = [p for p in SESSIONS_DIR.glob("*/*/*") if p.is_dir()]
    for day_dir in day_dirs:
        if not day_dir.is_dir():
            continue
        for fp in sorted(day_dir.glob("rollout-*.jsonl")):
            try:
                st = fp.stat()
                parts.append(f"{fp.name}:{st.st_mtime_ns}:{st.st_size}")
            except OSError:
                pass
    return "|".join(parts)



class DashboardHandler(BaseHTTPRequestHandler):
    def parse_request(self):
        if not super().parse_request():
            return False
        port = self.server.server_address[1]
        hosts = self.headers.get_all("Host", [])
        if len(hosts) != 1 or hosts[0].lower() not in (f"127.0.0.1:{port}", f"localhost:{port}"):
            self.send_error(403)
            return False
        return True

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _send_json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        from urllib.parse import urlparse, parse_qs
        import hashlib
        parsed = urlparse(self.path)
        if parsed.path == "/api/state":
            qs = parse_qs(parsed.query)
            sid = (qs.get("session_id") or [""])[0]
            did = (qs.get("dispatch_id") or [""])[0]
            last_fp = (qs.get("last_fingerprint") or [""])[0]
            raw_fp = compute_fingerprint(sid, did)
            fp = hashlib.sha256(json.dumps([25, sid, did, raw_fp]).encode("ascii")).hexdigest()
            if last_fp and fp == last_fp:
                self._send_json({"changed": False, "fingerprint": fp, "server_time_ms": int(time.time() * 1000)})
                return
            state = build_state(include_session_id=sid, include_dispatch_id=did)
            state["fingerprint"] = fp
            state["changed"] = True
            self._send_json(state)
            return
        elif parsed.path == "/":
            body = (pathlib.Path(__file__).parent / "ui" / "app.html").read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        else:
            self.send_error(404)
            return

    def do_POST(self):
        from urllib.parse import urlparse
        parsed = urlparse(self.path)
        if parsed.path != "/api/action":
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length > 0 else b"{}"
            req_data = json.loads(raw.decode("utf-8")) if raw else {}
            tool = str(req_data.get("tool") or "").strip()
            args = req_data.get("arguments") or {}
            target_sid = str(args.get("session_id") or "").strip()

            if tool == "select_codex_thread":
                save_active_thread(
                    session_id=target_sid,
                    cwd=str(args.get("cwd") or ""),
                    title=str(args.get("title") or ""),
                    project=str(args.get("project") or ""),
                )
                model = str(args.get("model") or "")
                effort = str(args.get("effort") or "")
                if target_sid and model and model not in ("unknown", "config default", "codex"):
                    save_codex_model_config(model=model, effort=effort)
            elif tool == "set_codex_model":
                fm_arg = args.get("fast_mode") if "fast_mode" in args else None
                pol_arg = args.get("model_policy") if "model_policy" in args else None
                save_codex_model_config(
                    model=str(args.get("model") or ""),
                    effort=str(args.get("effort") or ""),
                    fast_mode=fm_arg,
                    model_policy=pol_arg,
                )
            elif tool == "manage_codex_project":
                act = str(args.get("action") or "").strip().lower()
                if act == "create":
                    create_codex_project(name=str(args.get("name") or ""), root_path=str(args.get("root_path") or ""))
                elif act == "rename":
                    rename_codex_project(project_id=str(args.get("project_id") or ""), new_name=str(args.get("name") or ""))
                elif act == "delete":
                    delete_codex_project(project_id=str(args.get("project_id") or ""))
                elif act == "open":
                    open_in_explorer(str(args.get("root_path") or ""))
                else:
                    raise ValueError(f"Unsupported project action: {act}")
            elif tool == "manage_codex_thread":
                act = str(args.get("action") or "").strip().lower()
                if act == "create":
                    target_sid = create_codex_thread(
                        project_id=str(args.get("project_id") or ""),
                        cwd=str(args.get("cwd") or ""),
                        title=str(args.get("title") or ""),
                    )
                elif act == "rename":
                    rename_codex_thread(session_id=target_sid, new_title=str(args.get("title") or ""))
                elif act == "delete":
                    delete_codex_thread(session_id=target_sid)
                    target_sid = ""
                elif act == "open":
                    open_in_explorer(str(args.get("cwd") or ""))
                else:
                    raise ValueError(f"Unsupported thread action: {act}")
            elif tool == "stop_codex_task":
                res = stop_codex_dispatches(
                    dispatch_id=str(args.get("dispatch_id") or ""),
                    session_id=target_sid,
                    reason=str(args.get("reason") or "停止工作"),
                )
                target_sid = res.get("session_id") or target_sid
            elif tool == "refresh_codex_quota":
                read_latest_rate_limits(force_live=True)
            elif tool == "get_full_turn":
                self._send_json(get_full_turn(args.get("session_id"), args.get("turn_id")))
                return
            elif tool == "check_update":
                self._send_json(monitor_updates.check_for_update(pathlib.Path(__file__).parent, force=bool(args.get("force"))))
                return
            elif tool == "install_update":
                self._send_json(monitor_updates.install_update(pathlib.Path(__file__).parent, zip_url=str(args.get("zip_url") or "")))
                return
            else:
                self._send_json({"error": f"Unsupported tool: {tool}"}, status=400)
                return

            import hashlib
            raw_fp = compute_fingerprint(target_sid, "")
            fp = hashlib.sha256(json.dumps([25, target_sid, "", raw_fp]).encode("ascii")).hexdigest()
            state = build_state(include_session_id=target_sid)
            state["fingerprint"] = fp
            state["changed"] = True
            self._send_json(state)
        except Exception as exc:
            self._send_json({"error": str(exc)}, status=500)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    args = parser.parse_args()
    ThreadingHTTPServer(("127.0.0.1", args.port), DashboardHandler).serve_forever()
