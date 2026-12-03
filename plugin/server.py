import hashlib
import json
import os
import pathlib
import sys
import threading
import time

import dashboard_server as dashboard_server_loader
from mcp.server.fastmcp import FastMCP  # noqa: E402
from mcp.types import CallToolResult, TextContent  # noqa: E402

PLUGIN_ROOT = pathlib.Path(__file__).resolve().parent
APP_HTML_PATH = PLUGIN_ROOT / "ui" / "app.html"
APP_URI = "ui://antigravity-codex-monitor/app.html"
HTTP_PORT = 18423
MAX_PAYLOAD_BYTES = 750_000


def _start_embedded_http_server() -> None:
    """Keep http://127.0.0.1:18423 alive for Codex Desktop Web Preview as long as this MCP server runs."""
    try:
        server = dashboard_server_loader.ThreadingHTTPServer(
            ("127.0.0.1", HTTP_PORT), dashboard_server_loader.DashboardHandler
        )
        t = threading.Thread(target=server.serve_forever, daemon=True, name="codex-monitor-http")
        t.start()
    except OSError:
        # Port already served by another instance (e.g. Codex or Antigravity MCP server)
        pass

PANE_META = {
    "ui": {"resourceUri": APP_URI},
    "com.google.antigravity/ui": {
        "entrypoints": [
            {"type": "aux_pane", "title": "antigravity × codex"},
            {"type": "global", "title": "antigravity × codex"},
        ]
    },
}
APP_ONLY_META = {"ui": {"visibility": ["app"]}}

mcp = FastMCP("antigravity-codex-monitor")


def _fingerprint(limit, session_id, dispatch_id):
    args = (session_id, dispatch_id) if session_id or dispatch_id else ()
    files = dashboard_server_loader.compute_fingerprint(*args)
    return hashlib.sha256(json.dumps([limit, session_id, dispatch_id, files]).encode("ascii")).hexdigest()


def _dispatch_matches(session, dispatch_id):
    return bool(dispatch_id and (
        session.get("session_id") == dispatch_id or dispatch_id in session.get("dispatch_ids", [])
        or any(t.get("dispatch_id") == dispatch_id for t in session.get("turns", []))
    ))


def _session_priority(session, session_id, dispatch_id):
    if _dispatch_matches(session, dispatch_id):
        return 3
    if session_id and session.get("session_id") == session_id:
        return 2
    return int(session.get("status") == "running")


def _payload_size(payload):
    return len(json.dumps(payload, ensure_ascii=False).encode("utf-8"))


def _fit_state(state, max_bytes, session_id="", dispatch_id=""):
    try:
        size = _payload_size(state)
    except UnicodeEncodeError:
        state = json.loads(json.dumps(state, ensure_ascii=False).encode("utf-8", errors="replace"))
        size = _payload_size(state)
    if size <= max_bytes:
        return state

    sessions = state.get("sessions", [])
    minimum = _payload_size({**state, "sessions": []})
    if minimum > max_bytes:
        state = {k: v for k, v in state.items() if k not in ("rate_limits", "active_thread", "model_config", "available_models", "projects")}
        minimum = _payload_size({**state, "sessions": []})
    if minimum > max_bytes:
        raise ValueError("Dashboard payload exceeds its byte budget")
    for sess in sessions:
        for turn in sess.get("turns", []):
            for ev in turn.get("events", []):
                if ev.get("kind") == "command" and len(ev.get("output", "")) > 800:
                    ev["output"] = ev["output"][:800] + "\n... (trimmed)"
                elif ev.get("kind") == "file_change":
                    for ch in ev.get("changes", []):
                        if len(ch.get("diff", "")) > 2000:
                            ch["diff"] = ch["diff"][:2000] + "\n... (trimmed)"
    if _payload_size(state) <= max_bytes:
        return state
    # Trim older turns' events/diffs on heavy sessions first so sidebar sessions are not dropped
    for sess in sessions:
        turns = sess.get("turns", [])
        if len(turns) > 1:
            for turn in turns[:-2]:
                turn["events"] = []
                if len(turn.get("final_message", "")) > 1200:
                    turn["final_message"] = turn["final_message"][:1200] + "\n... (trimmed)"
    if _payload_size(state) <= max_bytes:
        return state
    sizes = [_payload_size(s) + 2 for s in sessions]
    size = minimum + sum(sizes) - 2
    kept = set(range(len(sessions)))
    for index in sorted(kept, key=lambda i: (_session_priority(sessions[i], session_id, dispatch_id), -i)):
        if size <= max_bytes or len(kept) == 1:
            break
        kept.remove(index)
        size -= sizes[index]
    state["sessions"] = [s for i, s in enumerate(sessions) if i in kept]
    if _payload_size(state) <= max_bytes:
        return state

    session = state["sessions"][0]
    turns = session.get("turns", [])
    for turn in turns:
        for key in ("prompt", "final_message"):
            if key in turn:
                turn[key] = turn[key][:4000]
        turn["events"] = []
        if "files" in turn:
            turn["files"] = []
    if _payload_size(state) <= max_bytes:
        return state

    if turns:
        target_turn = next((t for t in turns if dispatch_id and t.get("dispatch_id") == dispatch_id), turns[-1])
        session["turns"] = [target_turn]
        if _payload_size(state) <= max_bytes:
            return state
        for key in ("prompt", "final_message", "cwd", "model", "effort", "dispatcher_model", "started_fmt", "ended_fmt"):
            if key in target_turn:
                target_turn[key] = ""
    for key in ("cwd", "project", "model", "effort", "updated_fmt", "dispatcher_model", "source", "title", "project_id"):
        if key in session:
            session[key] = ""
    if _payload_size(state) <= max_bytes:
        return state
    for extra in ("rate_limits", "active_thread", "model_config", "available_models", "projects"):
        state.pop(extra, None)
    if _payload_size(state) <= max_bytes:
        return state
    raise ValueError("Dashboard session exceeds its byte budget")


def _compact_state(limit: int = 15, max_bytes: int | None = None, *, session_id="", dispatch_id="",
                   fingerprint="", opened_at_ms=None) -> dict:
    args = {"include_session_id": session_id, "include_dispatch_id": dispatch_id} if session_id or dispatch_id else {}
    state = dashboard_server_loader.build_state(limit=max(0, min(limit, 200)), **args)
    state.update(fingerprint=fingerprint or _fingerprint(limit, session_id, dispatch_id), changed=True)
    if opened_at_ms is not None:
        state["opened_at_ms"] = opened_at_ms
        if session_id:
            state["focus_session_id"] = session_id
        if dispatch_id:
            state["focus_dispatch_id"] = dispatch_id
    return _fit_state(state, MAX_PAYLOAD_BYTES if max_bytes is None else max_bytes, session_id, dispatch_id)


def _state_error(exc):
    message = f"Could not load Codex state ({type(exc).__name__})."
    if isinstance(exc, ValueError) and "byte budget" in str(exc):
        message = str(exc)
    return CallToolResult(content=[TextContent(type="text", text=message)],
                          structuredContent={"error": message}, isError=True)


@mcp.tool(
    name="open_codex_monitor",
    title="antigravity × codex",
    description="Open or refresh the live Codex Mission Control panel in Antigravity's side pane to watch Codex CLI (codex exec) tasks in real time.",
    meta=PANE_META,
)
def open_codex_monitor(session_id: str = "", dispatch_id: str = "") -> CallToolResult:
    try:
        state = _compact_state(session_id=session_id, dispatch_id=dispatch_id, opened_at_ms=int(time.time() * 1000))
    except Exception as exc:
        return _state_error(exc)
    sessions = state.get("sessions", [])
    running = sum(1 for s in sessions if s.get("status") == "running")
    latest_model = sessions[0].get("model", "-") if sessions else "-"
    summary = f"Codex Monitor ready ({len(sessions)} session(s), {running} running, latest model: {latest_model})."
    return CallToolResult(
        content=[TextContent(type="text", text=summary)],
        structuredContent=state,
    )


@mcp.tool(
    name="get_codex_state",
    title="Poll Codex State",
    description="App-only live polling tool returning updated Codex exec sessions when fingerprint changes.",
    meta=APP_ONLY_META,
)
def get_codex_state(last_fingerprint: str = "", limit: int = 15, session_id: str = "", dispatch_id: str = "") -> CallToolResult:
    try:
        fp = _fingerprint(limit, session_id, dispatch_id)
        if fp == last_fingerprint:
            payload = {"changed": False, "fingerprint": fp, "server_time_ms": int(time.time() * 1000)}
            if _payload_size(payload) > MAX_PAYLOAD_BYTES:
                raise ValueError("Dashboard payload exceeds its byte budget")
            return CallToolResult(content=[TextContent(type="text", text="unchanged")], structuredContent=payload)
        state = _compact_state(limit=limit, session_id=session_id, dispatch_id=dispatch_id, fingerprint=fp)
    except Exception as exc:
        return _state_error(exc)
    return CallToolResult(
        content=[TextContent(type="text", text="updated")],
        structuredContent=state,
    )


@mcp.tool(
    name="select_codex_thread",
    title="Select Active Codex Thread",
    description="Bind or clear the active Codex conversation so Antigravity dispatches run inside that selected thread.",
    meta=APP_ONLY_META,
)
def select_codex_thread(session_id: str = "", cwd: str = "", title: str = "", project: str = "", model: str = "", effort: str = "") -> CallToolResult:
    try:
        active = dashboard_server_loader.save_active_thread(
            session_id=session_id,
            cwd=cwd,
            title=title,
            project=project,
        )
        if session_id and model and model not in ("unknown", "config default", "codex"):
            dashboard_server_loader.save_codex_model_config(model=model, effort=effort)
        fp = _fingerprint(15, session_id, "")
        state = _compact_state(limit=15, session_id=session_id, fingerprint=fp)
    except Exception as exc:
        return _state_error(exc)
    msg = f"Active thread bound to {active['session_id']}" if active else "Active thread cleared"
    return CallToolResult(
        content=[TextContent(type="text", text=msg)],
        structuredContent=state,
    )


@mcp.tool(
    name="set_codex_model",
    title="Set Default Codex Model",
    description="Set default model and reasoning effort used when Antigravity dispatches to Codex (overridden if user explicitly specifies a model in their command).",
    meta=APP_ONLY_META,
)
def set_codex_model(model: str = "", effort: str = "", session_id: str = "", fast_mode: bool | None = None, model_policy: str | None = None) -> CallToolResult:
    try:
        cfg = dashboard_server_loader.save_codex_model_config(model=model, effort=effort, fast_mode=fast_mode, model_policy=model_policy)
        fp = _fingerprint(15, session_id, "")
        state = _compact_state(limit=15, session_id=session_id, fingerprint=fp)
    except Exception as exc:
        return _state_error(exc)
    return CallToolResult(
        content=[TextContent(type="text", text=f"Codex model set to {cfg['model'] or 'auto'} ({cfg['effort'] or 'auto'}, fast={cfg['fast_mode']}, policy={cfg['model_policy']})")],
        structuredContent=state,
    )


@mcp.tool(
    name="manage_codex_project",
    title="Manage Codex Projects",
    description="Create, rename, delete, or open in Explorer a Codex Desktop project.",
    meta=APP_ONLY_META,
)
def manage_codex_project(action: str, project_id: str = "", name: str = "", root_path: str = "") -> CallToolResult:
    try:
        act = (action or "").strip().lower()
        if act == "create":
            dashboard_server_loader.create_codex_project(name=name, root_path=root_path)
        elif act == "rename":
            dashboard_server_loader.rename_codex_project(project_id=project_id, new_name=name)
        elif act == "delete":
            dashboard_server_loader.delete_codex_project(project_id=project_id)
        elif act == "open":
            dashboard_server_loader.open_in_explorer(root_path)
        else:
            raise ValueError(f"Unsupported project action: {action}")
        fp = _fingerprint(15, "", "")
        state = _compact_state(limit=15, fingerprint=fp)
    except Exception as exc:
        return _state_error(exc)
    return CallToolResult(
        content=[TextContent(type="text", text=f"Project {act} ok")],
        structuredContent=state,
    )


@mcp.tool(
    name="manage_codex_thread",
    title="Manage Codex Threads",
    description="Create, rename, archive/delete, or open in Explorer a Codex thread.",
    meta=APP_ONLY_META,
)
def manage_codex_thread(action: str, session_id: str = "", project_id: str = "", cwd: str = "", title: str = "") -> CallToolResult:
    try:
        act = (action or "").strip().lower()
        target_sid = session_id
        if act == "create":
            target_sid = dashboard_server_loader.create_codex_thread(project_id=project_id, cwd=cwd, title=title)
        elif act == "rename":
            dashboard_server_loader.rename_codex_thread(session_id=session_id, new_title=title)
        elif act == "delete":
            dashboard_server_loader.delete_codex_thread(session_id=session_id)
            target_sid = ""
        elif act == "open":
            dashboard_server_loader.open_in_explorer(cwd)
        else:
            raise ValueError(f"Unsupported thread action: {action}")
        fp = _fingerprint(15, target_sid, "")
        state = _compact_state(limit=15, session_id=target_sid, fingerprint=fp)
    except Exception as exc:
        return _state_error(exc)
    return CallToolResult(
        content=[TextContent(type="text", text=f"Thread {act} ok")],
        structuredContent=state,
    )


@mcp.tool(
    name="stop_codex_task",
    title="Stop Running Codex Task",
    description="Stop a running Codex task and record the stop command (e.g. '停止工作') in Codex Monitor so the thread transitions immediately to aborted.",
    meta={"ui": {"resourceUri": APP_URI}},
)
def stop_codex_task(dispatch_id: str = "", session_id: str = "", reason: str = "停止工作") -> CallToolResult:
    try:
        res = dashboard_server_loader.stop_codex_dispatches(
            dispatch_id=dispatch_id,
            session_id=session_id,
            reason=reason,
        )
        sid = res.get("session_id") or session_id
        fp = _fingerprint(15, sid, dispatch_id)
        state = _compact_state(limit=15, session_id=sid, dispatch_id=dispatch_id, fingerprint=fp)
    except Exception as exc:
        return _state_error(exc)
    return CallToolResult(
        content=[TextContent(type="text", text=f"Stopped Codex task ({res.get('reason', reason)})")],
        structuredContent=state,
    )


@mcp.tool(
    name="refresh_codex_quota",
    title="Refresh Live Codex Quota",
    description="Query live Codex rate limits via codex app-server and return refreshed monitor state.",
    meta=APP_ONLY_META,
)
def refresh_codex_quota(session_id: str = "") -> CallToolResult:
    try:
        dashboard_server_loader.read_latest_rate_limits(force_live=True)
        fp = _fingerprint(15, session_id, "")
        state = _compact_state(limit=15, session_id=session_id, fingerprint=fp)
    except Exception as exc:
        return _state_error(exc)
    return CallToolResult(
        content=[TextContent(type="text", text="Quota refreshed")],
        structuredContent=state,
    )


@mcp.tool(
    name="get_full_turn",
    title="Get Full Turn Details",
    description="Return untruncated command outputs and diffs for a specific session turn.",
    meta=APP_ONLY_META,
)
def get_full_turn(session_id: str, turn_id: str = "") -> CallToolResult:
    try:
        data = dashboard_server_loader.get_full_turn(session_id=session_id, turn_id=turn_id)
    except Exception as exc:
        return _state_error(exc)
    return CallToolResult(content=[TextContent(type="text", text="OK")], structuredContent=data)


@mcp.tool(
    name="check_update",
    title="Check Monitor Update",
    description="Check GitHub for a newer release of antigravity-codex-monitor-personal.",
    meta=APP_ONLY_META,
)
def check_update(force: bool = False) -> CallToolResult:
    try:
        data = dashboard_server_loader.monitor_updates.check_for_update(PLUGIN_ROOT, force=force)
    except Exception as exc:
        return _state_error(exc)
    return CallToolResult(content=[TextContent(type="text", text="OK")], structuredContent=data)


@mcp.tool(
    name="install_update",
    title="Install Monitor Update",
    description="Download and safely install the latest release while preserving mcp_config.json.",
    meta=APP_ONLY_META,
)
def install_update(zip_url: str = "") -> CallToolResult:
    try:
        data = dashboard_server_loader.monitor_updates.install_update(PLUGIN_ROOT, zip_url=zip_url)
    except Exception as exc:
        return _state_error(exc)
    return CallToolResult(content=[TextContent(type="text", text=data.get("message", "Updated"))], structuredContent=data)


@mcp.resource(
    APP_URI,
    name="Codex Monitor UI",
    mime_type="text/html;profile=mcp-app",
    meta={"ui": {"prefersBorder": False}},
)
def codex_monitor_html() -> str:
    return APP_HTML_PATH.read_text(encoding="utf-8")


if __name__ == "__main__":
    if "--enable-http" in sys.argv or os.environ.get("CODEX_MONITOR_ENABLE_HTTP") == "1":
        _start_embedded_http_server()
    mcp.run()
