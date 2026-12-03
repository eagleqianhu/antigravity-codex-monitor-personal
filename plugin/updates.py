"""Check and safely install releases from eagleqianhu/antigravity-codex-monitor-personal."""
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
import time
from urllib import request
from urllib.error import HTTPError
from urllib.parse import urlsplit
import zipfile

NAME = "antigravity-codex-monitor"
REPO = "eagleqianhu/antigravity-codex-monitor-personal"
LATEST_API = f"https://api.github.com/repos/{REPO}/releases/latest"
TAGS_API = f"https://api.github.com/repos/{REPO}/tags?per_page=10"
MAX_ZIP = 32 * 1024 * 1024
_CACHE = {"checked_at": 0.0, "data": None}


def version_tuple(v):
    s = str(v or "").strip().lstrip("vV")
    if re.fullmatch(r"\d+(?:\.\d+){1,2}", s):
        parts = [int(x) for x in s.split(".")]
        while len(parts) < 3:
            parts.append(0)
        return tuple(parts)
    return ()


def installed_version(root):
    try:
        data = json.loads((Path(root) / "plugin.json").read_text(encoding="utf-8-sig"))
        return str(data.get("version") or "1.4.0")
    except Exception:
        return "1.4.0"


class _SafeRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        dest = urlsplit(newurl)
        if dest.scheme != "https" or dest.netloc not in {
            "api.github.com",
            "github.com",
            "codeload.github.com",
            "release-assets.githubusercontent.com",
            "objects.githubusercontent.com",
        }:
            raise ValueError("Unsupported GitHub redirect host")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _open_https(url, accept="application/vnd.github+json"):
    req = request.Request(url, headers={"Accept": accept, "User-Agent": NAME})
    return request.build_opener(_SafeRedirect()).open(req, timeout=10)


def _parse_highlights(body):
    if not isinstance(body, str):
        return []
    out = []
    for raw in body.splitlines():
        line = raw.strip()
        m = re.match(r"^(?:[-*+]\s+|\d+[.)、]\s*)(.+)", line)
        if m:
            txt = re.sub(r"\*\*([^*]+)\*\*", r"\1", m.group(1)).strip()
            if txt:
                out.append(txt[:140])
            if len(out) >= 4:
                break
    return out


def check_for_update(root, force=False):
    now = time.time()
    cur = installed_version(root)
    if not force and _CACHE["data"] and (now - _CACHE["checked_at"]) < 1800:
        return {**_CACHE["data"], "current_version": cur}
    latest_tag = ""
    html_url = f"https://github.com/{REPO}"
    zip_url = ""
    highlights = []
    try:
        with _open_https(LATEST_API) as resp:
            rel = json.loads(resp.read().decode("utf-8"))
        latest_tag = str(rel.get("tag_name") or "").strip()
        html_url = str(rel.get("html_url") or html_url)
        zip_url = str(rel.get("zipball_url") or "")
        highlights = _parse_highlights(rel.get("body") or "")
    except HTTPError as exc:
        if exc.code != 404:
            return {"ok": False, "current_version": cur, "error": f"GitHub API HTTP {exc.code}"}
        # Fallback to tags if no formal GitHub Release has been published yet
        try:
            with _open_https(TAGS_API) as resp:
                tags = json.loads(resp.read().decode("utf-8"))
            valid = [(version_tuple(t.get("name")), t) for t in tags if version_tuple(t.get("name"))]
            if valid:
                valid.sort(key=lambda x: x[0], reverse=True)
                best = valid[0][1]
                latest_tag = str(best.get("name") or "")
                html_url = f"https://github.com/{REPO}/tree/{latest_tag}"
                zip_url = str(best.get("zipball_url") or "")
        except Exception as inner:
            return {"ok": False, "current_version": cur, "error": str(inner)}
    except Exception as exc:
        return {"ok": False, "current_version": cur, "error": str(exc)}

    latest_ver = latest_tag.lstrip("vV") if latest_tag else cur
    has_update = bool(version_tuple(latest_ver) > version_tuple(cur))
    res = {
        "ok": True,
        "repo": REPO,
        "current_version": cur,
        "latest_version": latest_ver,
        "latest_tag": latest_tag or f"v{cur}",
        "has_update": has_update,
        "release_url": html_url,
        "zip_url": zip_url,
        "highlights": highlights,
        "checked_fmt": time.strftime("%H:%M:%S"),
    }
    _CACHE["checked_at"] = now
    _CACHE["data"] = res
    return res


def install_update(root, zip_url=""):
    root = Path(root).resolve()
    info = check_for_update(root, force=True)
    target_zip = zip_url or info.get("zip_url") or ""
    if not target_zip:
        raise ValueError("未找到可用的更新包下载地址")
    with tempfile.TemporaryDirectory(prefix="ag-cx-upd-") as tmpdir:
        zpath = Path(tmpdir) / "release.zip"
        with _open_https(target_zip, accept="application/octet-stream") as resp:
            data = resp.read(MAX_ZIP + 1)
            if len(data) > MAX_ZIP:
                raise ValueError("更新包超过安全大小限制")
            zpath.write_bytes(data)
        unpack = Path(tmpdir) / "unpack"
        with zipfile.ZipFile(zpath, "r") as zf:
            zf.extractall(unpack)
        plugin_src = None
        for cand in unpack.rglob("plugin.json"):
            if cand.parent.name == "plugin":
                plugin_src = cand.parent
                break
        if not plugin_src:
            raise ValueError("更新包内未找到 plugin/ 目录")
        # Copy updated files while strictly preserving user's mcp_config.json
        for item in plugin_src.rglob("*"):
            rel = item.relative_to(plugin_src)
            if rel.name == "mcp_config.json" or "__pycache__" in rel.parts:
                continue
            dst = root / rel
            if item.is_dir():
                dst.mkdir(parents=True, exist_ok=True)
            else:
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(item, dst)
    _CACHE["checked_at"] = 0.0
    return {
        "ok": True,
        "installed_version": installed_version(root),
        "message": "更新已安装完成，请重启 Monitor MCP 或刷新面板生效。",
    }
