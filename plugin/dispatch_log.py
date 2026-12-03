"""File-locked dispatch log management: orphan reconciliation, per-dispatch cancel, and archive CLI."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import time
import uuid


CODEX_HOME = Path(os.path.abspath(os.path.expanduser(os.environ.get("CODEX_HOME") or "~/.codex")))
DISPATCH_LOG = CODEX_HOME / "codex-worker-dispatches.json"


@contextmanager
def locked(lock_path, timeout_s=10.0):
    lock_path = Path(lock_path)
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    deadline = time.time() + timeout_s
    fd = None
    while True:
        try:
            fd = os.open(str(lock_path), os.O_CREAT | os.O_EXCL | os.O_RDWR)
            break
        except FileExistsError:
            try:
                if lock_path.is_file() and (time.time() - lock_path.stat().st_mtime) > 30:
                    lock_path.unlink(missing_ok=True)
                    continue
            except OSError:
                pass
            if time.time() >= deadline:
                raise TimeoutError(f"Timed out waiting for lock: {lock_path}")
            time.sleep(0.025)
    try:
        yield
    finally:
        if fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            lock_path.unlink(missing_ok=True)
        except OSError:
            pass


def _read_entries():
    if not DISPATCH_LOG.is_file():
        return []
    try:
        data = json.loads(DISPATCH_LOG.read_text(encoding="utf-8-sig"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _write_entries(entries):
    CODEX_HOME.mkdir(parents=True, exist_ok=True)
    tmp = DISPATCH_LOG.with_name(f".dispatch-{uuid.uuid4().hex[:8]}.tmp")
    tmp.write_text(json.dumps(entries[-200:], ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, DISPATCH_LOG)


def reconcile_orphans(is_pid_alive_fn):
    """Mark stale 'running' dispatches whose PID is dead as 'aborted'."""
    if not DISPATCH_LOG.is_file():
        return 0
    changed = 0
    now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    try:
        with locked(str(DISPATCH_LOG) + ".lock", timeout_s=2.0):
            entries = _read_entries()
            for d in entries:
                if not isinstance(d, dict) or d.get("status") != "running":
                    continue
                pid = d.get("pid")
                if pid and not is_pid_alive_fn(pid):
                    d["status"] = "aborted"
                    d["ended_at"] = d.get("ended_at") or now_iso
                    d["reconciled_orphan"] = True
                    changed += 1
            if changed:
                _write_entries(entries)
    except Exception:
        pass
    return changed


def mark_ended(dispatch_id, status="aborted"):
    now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    with locked(str(DISPATCH_LOG) + ".lock"):
        entries = _read_entries()
        found = False
        for d in entries:
            if isinstance(d, dict) and d.get("dispatch_id") == dispatch_id:
                d["status"] = status
                d["ended_at"] = d.get("ended_at") or now_iso
                found = True
        if found:
            _write_entries(entries)
    return found


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Manage Codex Monitor dispatch records.")
    parser.add_argument("--cancel", help="Cancel a running dispatch by ID")
    parser.add_argument("--mark-ended", help="Mark a stale dispatch as aborted")
    args = parser.parse_args()
    if args.cancel:
        import dashboard_server as ds
        res = ds.stop_codex_dispatches(dispatch_id=args.cancel, reason="命令行中止本单")
        print(json.dumps(res, ensure_ascii=False))
    elif args.mark_ended:
        ok = mark_ended(args.mark_ended, status="aborted")
        print(json.dumps({"dispatch_id": args.mark_ended, "updated": ok}, ensure_ascii=False))
    else:
        parser.print_help()
