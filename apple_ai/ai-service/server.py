#!/usr/bin/env python3
"""Mini Apple AI service: model switching, upstream LLM proxy, SQLite call logs, and web UI."""

from datetime import datetime, timedelta, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlparse
from urllib.request import Request, urlopen

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("AI_DATA_DIR", BASE_DIR / "data"))
DB_PATH = Path(os.environ.get("AI_DB", DATA_DIR / "ai_usage.sqlite3"))
CONFIG_PATH = Path(os.environ.get("AI_CONFIG", DATA_DIR / "config.json"))
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "18747"))
VERSION = "20261216-mini-1"
BJT = timezone(timedelta(hours=8))
ANTHROPIC_VERSION = "2023-06-01"
USER_AGENT = "AppleAI-Mini/1.0"

PROVIDERS = {
    "grok": {
        "label": "Grok",
        "format": "openai",
        "base_url": "https://api.x.ai/v1",
        "default_model": "grok-4.7",
        "vision": True,
        "max_tokens_field": "max_completion_tokens",
    },
    "claude": {
        "label": "Claude",
        "format": "anthropic",
        "base_url": "https://api.anthropic.com/v1",
        "default_model": "claude-sonnet-5-5",
        "vision": True,
        "max_tokens_field": "max_tokens",
    },
    "openai": {
        "label": "GPT",
        "format": "openai",
        "base_url": "https://api.openai.com/v1",
        "default_model": "gpt-6-luna",
        "vision": True,
        "max_tokens_field": "max_completion_tokens",
    },
    "gemini": {
        "label": "Gemini",
        "format": "openai",
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "default_model": "gemini-3.5-flash-lite",
        "vision": True,
        "max_tokens_field": "max_tokens",
    },
    "deepseek": {
        "label": "DeepSeek",
        "format": "openai",
        "base_url": "https://api.deepseek.com/v1",
        "default_model": "deepseek-flash",
        "vision": True,
        "max_tokens_field": "max_tokens",
    },
    "relay": {
        "label": "中转",
        "format": "openai",
        "base_url": "",
        "default_model": "",
        "vision": True,
        "max_tokens_field": "max_tokens",
        "third_party": True,
    },
    "agy": {
        "label": "AGY CLI",
        "format": "cli",
        "base_url": "local://agy",
        "default_model": "gemini-4-neon-medium",
        "vision": False,
        "max_tokens_field": "max_tokens",
    },
}

DEFAULT_CONFIG = {
    "provider": "grok",
    "models": {
        "grok": "grok-4.7",
        "claude": "claude-sonnet-5-5",
        "openai": "gpt-6-luna",
        "gemini": "gemini-3.5-flash-lite",
        "deepseek": "deepseek-flash",
        "relay": "",
        "agy": "gemini-4-neon-medium",
    },
    "keys": {
        "grok": "",
        "claude": "",
        "openai": "",
        "gemini": "",
        "deepseek": "",
        "relay": "",
        "agy": "",
    },
    "relay_url": "",
    "relay_format": "openai",
    "max_tokens": 0,
    "timeout": 60,
    "account_text": "{provider} · {model}",
    "enable_chat": True,
    "enable_compose": True,
    "enable_vision": True,
    "enable_account": True,
    "system_prompt": "",
    "compose_prompt": "",
    "vision_prompt": "",
}

_DB_LOCK = threading.Lock()
_CFG_LOCK = threading.Lock()


def now_bjt():
    return datetime.now(BJT)


def bjt_iso():
    return now_bjt().isoformat(timespec="seconds")


def bjt_month():
    return now_bjt().strftime("%Y-%m")


def ensure_dirs():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(DATA_DIR, 0o700)
    except OSError:
        pass


def init_db():
    ensure_dirs()
    with _DB_LOCK:
        conn = sqlite3.connect(DB_PATH)
        try:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS calls (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_at TEXT NOT NULL,
                    month TEXT NOT NULL,
                    feature TEXT NOT NULL,
                    mode TEXT NOT NULL,
                    provider TEXT NOT NULL,
                    model TEXT NOT NULL,
                    session_id TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL,
                    http_status INTEGER NOT NULL DEFAULT 0,
                    latency_ms INTEGER NOT NULL DEFAULT 0,
                    prompt_tokens INTEGER NOT NULL DEFAULT 0,
                    completion_tokens INTEGER NOT NULL DEFAULT 0,
                    total_tokens INTEGER NOT NULL DEFAULT 0,
                    request_summary TEXT NOT NULL DEFAULT '',
                    request_messages TEXT NOT NULL DEFAULT '[]',
                    response_text TEXT NOT NULL DEFAULT '',
                    error_message TEXT NOT NULL DEFAULT ''
                )
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_calls_month ON calls(month)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_calls_created ON calls(created_at DESC)")
            conn.commit()
        finally:
            conn.close()


def read_config():
    ensure_dirs()
    with _CFG_LOCK:
        if not CONFIG_PATH.exists():
            return json.loads(json.dumps(DEFAULT_CONFIG))
        try:
            raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return json.loads(json.dumps(DEFAULT_CONFIG))
        cfg = json.loads(json.dumps(DEFAULT_CONFIG))
        if isinstance(raw, dict):
            for k in ("provider", "relay_url", "relay_format", "account_text", "system_prompt", "compose_prompt", "vision_prompt"):
                if isinstance(raw.get(k), str):
                    cfg[k] = raw[k]
            for k in ("max_tokens", "timeout"):
                if isinstance(raw.get(k), int):
                    cfg[k] = raw[k]
            for k in ("enable_chat", "enable_compose", "enable_vision", "enable_account"):
                if isinstance(raw.get(k), bool):
                    cfg[k] = raw[k]
            for sec in ("models", "keys"):
                if isinstance(raw.get(sec), dict):
                    for pk in PROVIDERS:
                        if isinstance(raw[sec].get(pk), str):
                            cfg[sec][pk] = raw[sec][pk]
        return cfg


def write_config(cfg):
    ensure_dirs()
    with _CFG_LOCK:
        CONFIG_PATH.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
        try:
            os.chmod(CONFIG_PATH, 0o600)
        except OSError:
            pass


def mask_key(key):
    key = str(key or "").strip()
    if not key:
        return ""
    if len(key) > 12:
        return f"{key[:4]}…{key[-4:]}"
    return "已填写"


def normalize_relay_url(raw):
    url = str(raw or "").strip().rstrip("/")
    if not url:
        return ""
    if not url.lower().startswith(("http://", "https://")):
        url = "https://" + url
    lower = url.lower()
    if "/v1" in lower or "/v2" in lower or "/v3" in lower or lower.endswith(("/chat/completions", "/messages")):
        return url
    return url + "/v1"


def find_agy_bin():
    found = shutil.which("agy")
    if found:
        return found
    for candidate in (Path.home() / ".local" / "bin" / "agy", Path("/opt/homebrew/bin/agy"), Path("/usr/local/bin/agy")):
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return ""


def resolve_effective(cfg):
    provider = str(cfg.get("provider") or "grok").strip().lower()
    if provider not in PROVIDERS:
        return {"ok": False, "error": f"不支持的服务商：{provider}", "provider": provider, "label": provider, "model": ""}
    preset = PROVIDERS[provider]
    model = str(cfg.get("models", {}).get(provider) or preset["default_model"]).strip()
    key = str(cfg.get("keys", {}).get(provider) or "").strip()
    if key.lower().startswith("bearer "):
        key = key[7:].strip()
    cli_bin = ""
    if provider == "agy":
        cli_bin = find_agy_bin()
        if not cli_bin:
            return {"ok": False, "error": "本机未找到 agy CLI（~/.local/bin/agy）", "provider": provider, "label": preset["label"], "model": model}
    base_url = normalize_relay_url(cfg.get("relay_url")) if provider == "relay" else preset["base_url"]
    fmt = preset["format"]
    if provider == "relay":
        rf = str(cfg.get("relay_format") or "openai").strip().lower()
        fmt = "anthropic" if rf in ("anthropic", "claude") else "openai"
    if not base_url:
        return {"ok": False, "error": "中转地址（relay_url）未配置", "provider": provider, "label": preset["label"], "model": model}
    if not model:
        return {"ok": False, "error": f"{preset['label']} 模型名称未配置", "provider": provider, "label": preset["label"], "model": ""}
    if not key and provider not in ("relay", "agy"):
        return {"ok": False, "error": f"{preset['label']} API Key 未配置", "provider": provider, "label": preset["label"], "model": model}
    vision = preset["vision"] and not (provider == "deepseek" and model.lower().startswith("deepseek-v4-pro"))
    timeout = max(10, min(110, int(cfg.get("timeout") or 60)))
    max_tokens = int(cfg.get("max_tokens") or 0)
    return {
        "ok": True,
        "provider": provider,
        "label": preset["label"],
        "format": fmt,
        "base_url": base_url,
        "key": key,
        "cli_bin": cli_bin,
        "model": model,
        "vision": vision,
        "third_party": bool(preset.get("third_party")),
        "max_tokens_field": preset["max_tokens_field"],
        "max_tokens": max_tokens if max_tokens > 0 else None,
        "timeout": timeout,
    }


def auth_headers(eff):
    headers = {"Content-Type": "application/json", "User-Agent": USER_AGENT}
    if eff["format"] == "anthropic":
        headers["anthropic-version"] = ANTHROPIC_VERSION
        if eff["key"]:
            headers["x-api-key"] = eff["key"]
            if eff.get("third_party"):
                headers["Authorization"] = f"Bearer {eff['key']}"
    elif eff["key"]:
        headers["Authorization"] = f"Bearer {eff['key']}"
    return headers


def endpoint(base_url, path):
    base = base_url.rstrip("/")
    return base if base.endswith(path) else f"{base}{path}"


def to_openai_messages(system_prompt, messages):
    out = []
    if system_prompt:
        out.append({"role": "system", "content": system_prompt})
    for m in messages:
        role = "assistant" if m.get("role") == "assistant" else "user"
        parts = m.get("parts") or []
        if all(p.get("type") == "text" for p in parts):
            out.append({"role": role, "content": "\n".join(str(p.get("text") or "") for p in parts)})
        else:
            content = []
            for p in parts:
                if p.get("type") == "image":
                    content.append({"type": "image_url", "image_url": {"url": f"data:{p.get('mime', 'image/jpeg')};base64,{p.get('data', '')}"}})
                else:
                    content.append({"type": "text", "text": str(p.get("text") or "")})
            out.append({"role": role, "content": content})
    return out


def to_anthropic_messages(messages):
    out = []
    for m in messages:
        role = "assistant" if m.get("role") == "assistant" else "user"
        content = []
        for p in m.get("parts") or []:
            if p.get("type") == "image":
                content.append({"type": "image", "source": {"type": "base64", "media_type": p.get("mime", "image/jpeg"), "data": p.get("data", "")}})
            else:
                content.append({"type": "text", "text": str(p.get("text") or "")})
        out.append({"role": role, "content": content})
    return out


def http_json(method, url, headers, payload=None, timeout=60):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = Request(url, data=data, headers=headers, method=method)
    try:
        with urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return resp.status, json.loads(raw) if raw else {}
    except HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            err_json = json.loads(raw)
        except json.JSONDecodeError:
            err_json = {"raw": raw[:300]}
        return exc.code, err_json
    except URLError as exc:
        raise RuntimeError(f"连接上游失败：{exc.reason}") from exc


def format_cli_prompt(system_prompt, messages):
    sections = []
    if system_prompt:
        sections.append(f"[System Instructions]\n{system_prompt.strip()}")
    if len(messages) == 1 and messages[0].get("role") != "assistant":
        text = "\n".join(str(p.get("text") or "[图片]") if p.get("type") == "text" else "[图片]" for p in (messages[0].get("parts") or []))
        sections.append(text.strip())
    else:
        turns = []
        for m in messages:
            role = "Assistant" if m.get("role") == "assistant" else "User"
            text = "\n".join(str(p.get("text") or "") if p.get("type") == "text" else "[图片]" for p in (m.get("parts") or []))
            if text.strip():
                turns.append(f"{role}: {text.strip()}")
        sections.append("\n\n".join(turns))
    return "\n\n".join(s for s in sections if s)


def call_agy(eff, system_prompt, messages):
    prompt = format_cli_prompt(system_prompt, messages)
    env = dict(os.environ)
    env["PATH"] = f"{Path(eff['cli_bin']).parent}:{env.get('PATH', '/usr/bin:/bin')}"
    cmd = [
        eff["cli_bin"],
        "--model",
        eff["model"],
        "--output-format",
        "json",
        "--disable-slash-commands",
        "--print-timeout",
        f"{eff['timeout']}s",
        "-p",
        prompt,
    ]
    started = time.monotonic()
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=eff["timeout"] + 5)
    except subprocess.TimeoutExpired:
        latency_ms = int((time.monotonic() - started) * 1000)
        return {"ok": False, "http_status": 504, "latency_ms": latency_ms, "error": f"agy CLI 超时（>{eff['timeout']}s）"}
    except OSError as exc:
        latency_ms = int((time.monotonic() - started) * 1000)
        return {"ok": False, "http_status": 500, "latency_ms": latency_ms, "error": f"启动 agy CLI 失败：{exc}"}

    latency_ms = int((time.monotonic() - started) * 1000)
    stdout = (proc.stdout or "").strip()
    stderr = (proc.stderr or "").strip()
    if proc.returncode != 0:
        return {"ok": False, "http_status": 502, "latency_ms": latency_ms, "error": f"agy CLI 退出码 {proc.returncode}: {(stderr or stdout)[:200]}"}

    data = None
    for line in reversed(stdout.splitlines()):
        line = line.strip()
        if line.startswith("{"):
            try:
                data = json.loads(line)
                break
            except json.JSONDecodeError:
                pass
    if not isinstance(data, dict):
        return {"ok": False, "http_status": 502, "latency_ms": latency_ms, "error": f"agy CLI 返回非 JSON：{stdout[:160]}"}
    if data.get("status") not in ("SUCCESS", "success", None) or not str(data.get("response") or "").strip():
        return {"ok": False, "http_status": 502, "latency_ms": latency_ms, "error": str(data.get("error") or "agy CLI 返回内容为空")}

    usage = data.get("usage") or {}
    pt = int(usage.get("input_tokens") or 0)
    ct = int(usage.get("output_tokens") or 0)
    tt = int(usage.get("total_tokens") or (pt + ct))
    return {
        "ok": True,
        "http_status": 200,
        "latency_ms": latency_ms,
        "text": str(data["response"]).strip(),
        "prompt_tokens": pt,
        "completion_tokens": ct,
        "total_tokens": tt,
    }


def call_upstream(eff, system_prompt, messages):
    if eff.get("format") == "cli" or eff.get("provider") == "agy":
        return call_agy(eff, system_prompt, messages)
    is_anthropic = eff["format"] == "anthropic"
    url = endpoint(eff["base_url"], "/messages" if is_anthropic else "/chat/completions")
    headers = auth_headers(eff)
    if is_anthropic:
        payload = {
            "model": eff["model"],
            "system": system_prompt,
            "messages": to_anthropic_messages(messages),
            "max_tokens": eff["max_tokens"] or 16000,
        }
    else:
        payload = {
            "model": eff["model"],
            "messages": to_openai_messages(system_prompt, messages),
        }
        if eff["max_tokens"]:
            payload[eff["max_tokens_field"]] = eff["max_tokens"]
        if eff["provider"] == "deepseek":
            payload["thinking"] = {"type": "disabled"}

    started = time.monotonic()
    status, body = http_json("POST", url, headers, payload, timeout=eff["timeout"])
    latency_ms = int((time.monotonic() - started) * 1000)
    if status < 200 or status >= 300:
        msg = (body.get("error", {}).get("message") if isinstance(body.get("error"), dict) else None) or body.get("message") or json.dumps(body, ensure_ascii=False)[:200]
        return {"ok": False, "http_status": status, "latency_ms": latency_ms, "error": f"HTTP {status}: {msg}"}

    if is_anthropic:
        text = "".join(c.get("text", "") for c in (body.get("content") or []) if isinstance(c, dict) and c.get("type") == "text")
        usage = body.get("usage") or {}
        pt = int(usage.get("input_tokens") or 0)
        ct = int(usage.get("output_tokens") or 0)
        tt = pt + ct
    else:
        choices = body.get("choices") or []
        text = (choices[0].get("message", {}).get("content") or "") if choices else ""
        usage = body.get("usage") or {}
        pt = int(usage.get("prompt_tokens") or 0)
        ct = int(usage.get("completion_tokens") or 0)
        tt = int(usage.get("total_tokens") or (pt + ct))

    if not str(text).strip():
        return {"ok": False, "http_status": status, "latency_ms": latency_ms, "error": "模型返回内容为空"}

    return {
        "ok": True,
        "http_status": status,
        "latency_ms": latency_ms,
        "text": str(text).strip(),
        "prompt_tokens": pt,
        "completion_tokens": ct,
        "total_tokens": tt,
    }


def summarize_messages(messages):
    for m in reversed(messages):
        if m.get("role") == "user":
            for p in m.get("parts") or []:
                if p.get("type") == "text" and p.get("text"):
                    return str(p["text"]).strip().replace("\n", " ")[:120]
    return ""


def record_call(entry):
    with _DB_LOCK:
        conn = sqlite3.connect(DB_PATH)
        try:
            conn.execute(
                """
                INSERT INTO calls (
                    created_at, month, feature, mode, provider, model, session_id,
                    status, http_status, latency_ms, prompt_tokens, completion_tokens, total_tokens,
                    request_summary, request_messages, response_text, error_message
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    bjt_iso(),
                    bjt_month(),
                    entry.get("feature", "chat"),
                    entry.get("mode", "chat"),
                    entry.get("provider", ""),
                    entry.get("model", ""),
                    entry.get("session_id", ""),
                    entry.get("status", "success"),
                    int(entry.get("http_status") or 0),
                    int(entry.get("latency_ms") or 0),
                    int(entry.get("prompt_tokens") or 0),
                    int(entry.get("completion_tokens") or 0),
                    int(entry.get("total_tokens") or 0),
                    entry.get("request_summary", ""),
                    json.dumps(entry.get("request_messages", []), ensure_ascii=False),
                    entry.get("response_text", ""),
                    entry.get("error_message", ""),
                ),
            )
            conn.commit()
        finally:
            conn.close()


def fetch_stats(month=None):
    target_month = month or bjt_month()
    with _DB_LOCK:
        conn = sqlite3.connect(DB_PATH)
        conn.row_factory = sqlite3.Row
        try:
            summary = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_calls,
                    SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS success_calls,
                    COALESCE(SUM(total_tokens), 0) AS total_tokens,
                    COALESCE(AVG(CASE WHEN status = 'success' THEN latency_ms END), 0) AS avg_latency_ms
                FROM calls WHERE month = ?
                """,
                (target_month,),
            ).fetchone()
            by_model = conn.execute(
                """
                SELECT provider, model, COUNT(*) AS count,
                       SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS ok_count,
                       COALESCE(SUM(total_tokens), 0) AS tokens,
                       COALESCE(AVG(CASE WHEN status = 'success' THEN latency_ms END), 0) AS avg_ms
                FROM calls WHERE month = ?
                GROUP BY provider, model
                ORDER BY count DESC
                """,
                (target_month,),
            ).fetchall()
            recent = conn.execute(
                """
                SELECT id, created_at, feature, mode, provider, model, status, http_status,
                       latency_ms, prompt_tokens, completion_tokens, total_tokens,
                       request_summary, error_message
                FROM calls
                ORDER BY id DESC
                LIMIT 50
                """
            ).fetchall()
            return {
                "month": target_month,
                "summary": dict(summary) if summary else {},
                "by_model": [dict(r) for r in by_model],
                "recent": [dict(r) for r in recent],
            }
        finally:
            conn.close()


def fetch_call_detail(call_id):
    with _DB_LOCK:
        conn = sqlite3.connect(DB_PATH)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute("SELECT * FROM calls WHERE id = ?", (call_id,)).fetchone()
            if not row:
                return None
            item = dict(row)
            try:
                item["request_messages"] = json.loads(item["request_messages"] or "[]")
            except json.JSONDecodeError:
                item["request_messages"] = []
            return item
        finally:
            conn.close()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        return

    def send_json(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path, content_type):
        if not path.exists():
            self.send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Not Found"})
            return
        body = path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0 or length > 16 * 1024 * 1024:
            return {}
        raw = self.rfile.read(length).decode("utf-8", errors="replace")
        return json.loads(raw)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path == "/":
            return self.send_file(BASE_DIR / "index.html", "text/html; charset=utf-8")
        if path == "/app.js":
            return self.send_file(BASE_DIR / "app.js", "application/javascript; charset=utf-8")
        if path == "/style.css":
            return self.send_file(BASE_DIR / "style.css", "text/css; charset=utf-8")

        if path == "/health":
            return self.send_json(HTTPStatus.OK, {"ok": True, "version": VERSION, "month": bjt_month()})

        if path == "/api/status":
            cfg = read_config()
            eff = resolve_effective(cfg)
            stats = fetch_stats()
            return self.send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "configured": eff["ok"],
                    "error": eff.get("error", ""),
                    "provider": eff.get("provider", ""),
                    "label": eff.get("label", ""),
                    "model": eff.get("model", ""),
                    "vision": eff.get("vision", False),
                    "account_text": cfg.get("account_text", "{provider} · {model}"),
                    "switches": {
                        "chat": cfg.get("enable_chat", True),
                        "compose": cfg.get("enable_compose", True),
                        "vision": cfg.get("enable_vision", True),
                        "account": cfg.get("enable_account", True),
                    },
                    "month_calls": stats["summary"].get("total_calls", 0),
                    "month_tokens": stats["summary"].get("total_tokens", 0),
                },
            )

        if path == "/api/config":
            cfg = read_config()
            return self.send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "providers": {k: {"label": v["label"], "default_model": v["default_model"], "format": v["format"]} for k, v in PROVIDERS.items()},
                    "config": {
                        "provider": cfg["provider"],
                        "models": cfg["models"],
                        "key_masks": {k: mask_key(v) for k, v in cfg["keys"].items()},
                        "relay_url": cfg["relay_url"],
                        "relay_format": cfg["relay_format"],
                        "max_tokens": cfg["max_tokens"],
                        "timeout": cfg["timeout"],
                        "account_text": cfg["account_text"],
                        "enable_chat": cfg["enable_chat"],
                        "enable_compose": cfg["enable_compose"],
                        "enable_vision": cfg["enable_vision"],
                        "enable_account": cfg["enable_account"],
                        "system_prompt": cfg["system_prompt"],
                        "compose_prompt": cfg["compose_prompt"],
                        "vision_prompt": cfg["vision_prompt"],
                    },
                },
            )

        if path == "/api/stats":
            month = qs.get("month", [None])[0]
            return self.send_json(HTTPStatus.OK, {"ok": True, **fetch_stats(month)})

        if path.startswith("/api/logs/"):
            try:
                call_id = int(path.split("/")[-1])
            except ValueError:
                return self.send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Invalid ID"})
            detail = fetch_call_detail(call_id)
            if not detail:
                return self.send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Not Found"})
            return self.send_json(HTTPStatus.OK, {"ok": True, "item": detail})

        self.send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Not Found"})

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        try:
            body = self.read_json()
        except json.JSONDecodeError:
            return self.send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Invalid JSON"})

        if path == "/api/config":
            cfg = read_config()
            for k in ("provider", "relay_url", "relay_format", "account_text", "system_prompt", "compose_prompt", "vision_prompt"):
                if k in body and isinstance(body[k], str):
                    cfg[k] = body[k].strip()
            for k in ("max_tokens", "timeout"):
                if k in body:
                    try:
                        cfg[k] = int(body[k] or 0)
                    except (TypeError, ValueError):
                        pass
            for k in ("enable_chat", "enable_compose", "enable_vision", "enable_account"):
                if k in body:
                    cfg[k] = bool(body[k])
            if isinstance(body.get("models"), dict):
                for pk, val in body["models"].items():
                    if pk in PROVIDERS and isinstance(val, str):
                        cfg["models"][pk] = val.strip()
            if isinstance(body.get("keys"), dict):
                for pk, val in body["keys"].items():
                    if pk in PROVIDERS and isinstance(val, str) and val.strip():
                        cfg["keys"][pk] = val.strip()
            if isinstance(body.get("clear_keys"), list):
                for pk in body["clear_keys"]:
                    if pk in PROVIDERS:
                        cfg["keys"][pk] = ""
            write_config(cfg)
            return self.send_json(HTTPStatus.OK, {"ok": True})

        if path == "/api/models":
            cfg = read_config()
            if isinstance(body.get("draft"), dict):
                draft = body["draft"]
                for k in ("provider", "relay_url", "relay_format"):
                    if isinstance(draft.get(k), str):
                        cfg[k] = draft[k].strip()
                p = cfg["provider"]
                if p in PROVIDERS and isinstance(draft.get("key"), str) and draft["key"].strip():
                    cfg["keys"][p] = draft["key"].strip()
            eff = resolve_effective(cfg)
            if not eff["ok"]:
                return self.send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": eff["error"]})
            if eff["provider"] == "agy":
                try:
                    proc = subprocess.run([eff["cli_bin"], "models"], capture_output=True, text=True, timeout=15)
                except (OSError, subprocess.TimeoutExpired) as exc:
                    return self.send_json(HTTPStatus.BAD_GATEWAY, {"ok": False, "error": f"agy models 失败：{exc}"})
                models = []
                for line in (proc.stdout or "").splitlines():
                    line = line.strip()
                    if not line or line.startswith("Fetching"):
                        continue
                    models.append(line.split()[0])
                return self.send_json(HTTPStatus.OK, {"ok": True, "models": models})
            root = eff["base_url"].rstrip("/")
            url = f"{root}/models?limit=1000" if eff["format"] == "anthropic" else f"{root}/models"
            try:
                status, res = http_json("GET", url, auth_headers(eff), timeout=15)
            except RuntimeError as exc:
                return self.send_json(HTTPStatus.BAD_GATEWAY, {"ok": False, "error": str(exc)})
            if status < 200 or status >= 300:
                return self.send_json(HTTPStatus.BAD_GATEWAY, {"ok": False, "error": f"HTTP {status}: {json.dumps(res, ensure_ascii=False)[:150]}"})
            items = res if isinstance(res, list) else (res.get("data") or res.get("models") or [])
            models = sorted({(x if isinstance(x, str) else (x.get("id") or x.get("name") or "")).removeprefix("models/") for x in items if (x if isinstance(x, str) else (x.get("id") or x.get("name")))})
            return self.send_json(HTTPStatus.OK, {"ok": True, "models": models})

        if path == "/api/test":
            cfg = read_config()
            eff = resolve_effective(cfg)
            if not eff["ok"]:
                return self.send_json(HTTPStatus.OK, {"ok": False, "configured": False, "error": eff["error"]})
            res = call_upstream(eff, "Reply concisely.", [{"role": "user", "parts": [{"type": "text", "text": "Reply with OK"}]}])
            record_call(
                {
                    "feature": "test",
                    "mode": "chat",
                    "provider": eff["provider"],
                    "model": eff["model"],
                    "status": "success" if res["ok"] else "error",
                    "http_status": res.get("http_status", 0),
                    "latency_ms": res.get("latency_ms", 0),
                    "prompt_tokens": res.get("prompt_tokens", 0),
                    "completion_tokens": res.get("completion_tokens", 0),
                    "total_tokens": res.get("total_tokens", 0),
                    "request_summary": "[连通性测试] Reply with OK",
                    "request_messages": [{"role": "user", "parts": [{"type": "text", "text": "Reply with OK"}]}],
                    "response_text": res.get("text", ""),
                    "error_message": res.get("error", ""),
                }
            )
            return self.send_json(HTTPStatus.OK, {"ok": res["ok"], "configured": True, "provider": eff["label"], "model": eff["model"], "latency_ms": res.get("latency_ms", 0), "error": res.get("error", "")})

        if path == "/api/chat":
            cfg = read_config()
            feature = str(body.get("feature") or "chat")
            mode = str(body.get("mode") or "chat")
            switch_map = {"chat": "enable_chat", "compose": "enable_compose", "vision": "enable_vision"}
            if not cfg.get(switch_map.get(feature, "enable_chat"), True):
                return self.send_json(HTTPStatus.OK, {"ok": False, "passthrough": True, "reason": "feature_disabled"})
            eff = resolve_effective(cfg)
            if not eff["ok"]:
                return self.send_json(HTTPStatus.OK, {"ok": False, "passthrough": True, "configured": False, "reason": eff["error"]})
            messages = body.get("messages") or []
            if not isinstance(messages, list) or not messages:
                return self.send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "messages 不能为空"})

            system_prompt = str(body.get("systemPrompt") or "")
            if not system_prompt:
                if mode == "compose":
                    system_prompt = cfg.get("compose_prompt") or ""
                elif feature == "vision":
                    system_prompt = cfg.get("vision_prompt") or ""
                else:
                    system_prompt = cfg.get("system_prompt") or ""

            try:
                res = call_upstream(eff, system_prompt, messages)
            except RuntimeError as exc:
                res = {"ok": False, "http_status": 0, "latency_ms": 0, "error": str(exc)}

            record_call(
                {
                    "feature": feature,
                    "mode": mode,
                    "provider": eff["provider"],
                    "model": eff["model"],
                    "session_id": str(body.get("sessionId") or ""),
                    "status": "success" if res["ok"] else "error",
                    "http_status": res.get("http_status", 0),
                    "latency_ms": res.get("latency_ms", 0),
                    "prompt_tokens": res.get("prompt_tokens", 0),
                    "completion_tokens": res.get("completion_tokens", 0),
                    "total_tokens": res.get("total_tokens", 0),
                    "request_summary": summarize_messages(messages),
                    "request_messages": messages,
                    "response_text": res.get("text", ""),
                    "error_message": res.get("error", ""),
                }
            )
            if not res["ok"]:
                return self.send_json(HTTPStatus.OK, {"ok": False, "passthrough": False, "provider": eff["label"], "model": eff["model"], "error": res.get("error", "请求失败")})
            return self.send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "provider": eff["label"],
                    "model": eff["model"],
                    "vision": eff["vision"],
                    "text": res["text"],
                    "latency_ms": res["latency_ms"],
                    "total_tokens": res["total_tokens"],
                },
            )

        self.send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Not Found"})


def main():
    init_db()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Apple AI mini service v{VERSION} listening on http://{HOST}:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
