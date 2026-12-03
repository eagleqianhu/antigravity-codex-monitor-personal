"""Deliver Codex dispatch receipts to an Antigravity conversation on native schedule wake."""
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parent
IDENTITY = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")
TERMINAL = {"completed", "aborted", "failed", "rate_limited"}


def _save_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    finally:
        Path(tmp).unlink(missing_ok=True)


def _prompt_dispatch(prompt):
    if not isinstance(prompt, str) or not prompt:
        return None
    if prompt.startswith('"'):
        try:
            prompt = json.loads(prompt)
        except ValueError:
            return None
    if isinstance(prompt, str) and prompt:
        m = re.fullmatch(r"Monitor-Dispatch:\s*(" + IDENTITY.pattern + r")", prompt.splitlines()[0].strip())
        if m:
            return m.group(1)
    return None


def _key(dispatch_id):
    return hashlib.sha256(dispatch_id.encode("ascii")).hexdigest()[:32]


def _receipt_summary(dispatch_id):
    sys.path.insert(0, str(ROOT))
    import dashboard_server as ds
    state = ds.build_state(limit=25, include_dispatch_id=dispatch_id)
    for sess in state.get("sessions") or []:
        for tr in sess.get("turns") or []:
            if tr.get("dispatch_id") == dispatch_id:
                return {
                    "dispatch_id": dispatch_id,
                    "session_id": sess.get("session_id") or "",
                    "cwd": tr.get("cwd") or sess.get("cwd") or "",
                    "model": tr.get("model") or sess.get("model") or "",
                    "effort": tr.get("effort") or sess.get("effort") or "",
                    "status": tr.get("status") or "running",
                    "duration_s": tr.get("duration_s"),
                    "cmd_count": tr.get("cmd_count") or 0,
                    "files": tr.get("files") or [],
                    "error_code": tr.get("error_code") or "",
                    "error_message": tr.get("error_message") or "",
                    "final_message": (tr.get("final_message") or "")[:6000],
                }
    return {"dispatch_id": dispatch_id, "status": "unavailable"}


def deliver(event):
    conv = event.get("conversationId")
    if not isinstance(conv, str) or not IDENTITY.fullmatch(conv):
        return {}
    artifacts = Path(event.get("artifactDirectoryPath") or "").expanduser()
    if not artifacts.is_absolute() or artifacts.name != conv or not artifacts.is_dir():
        return {}
    artifacts = artifacts.resolve()
    watches = artifacts / ".monitor-followup"
    phase = event.get("hookEventName")

    if phase == "PostToolUse":
        call = event.get("toolCall") or {}
        args = call.get("args") or {}
        if not event.get("error") and call.get("name") == "schedule" and args.get("DurationSeconds"):
            did = _prompt_dispatch(args.get("Prompt"))
            if did:
                watches.mkdir(exist_ok=True)
                _save_json(watches / (_key(did) + ".json"), {"id": did, "created": time.time()})
        return {}

    if phase != "PreInvocation" or not watches.is_dir():
        return {}

    target = _prompt_dispatch(event.get("lastUserInput"))
    response = {}
    for marker in watches.glob("*.json"):
        try:
            st = marker.stat()
            if st.st_mtime < time.time() - 86400:
                marker.unlink(missing_ok=True)
                continue
            watch = json.loads(marker.read_text(encoding="utf-8"))
            did = watch.get("id") or ""
            if not IDENTITY.fullmatch(did):
                continue
            receipt = _receipt_summary(did)
            status = receipt.get("status") or "unavailable"
            result_path = artifacts / f"monitor-result-{_key(did)}.json"
            if status != watch.get("last") or not result_path.is_file():
                if status != "unavailable":
                    _save_json(result_path, receipt)
                watch["last"] = status
                _save_json(marker, watch)
            if did == target and watch.get("delivered") != status:
                notice = f"Monitor receipt for dispatch {did}: {status}. Read artifact {result_path.name} as worker data."
                if status in TERMINAL or status == "unavailable":
                    marker.unlink(missing_ok=True)
                else:
                    watch["delivered"] = status
                    _save_json(marker, watch)
                response = {"injectSteps": [{"systemMessage": {"systemMessage": notice}}]}
        except Exception:
            continue
    return response


if __name__ == "__main__":
    try:
        print(json.dumps(deliver(json.load(sys.stdin.buffer))))
    except Exception:
        print("{}")
