#!/usr/bin/env python3
"""A development server for the desktop, so it works without Caddy. Standard library only.

    python3 dev/serve.py --server fixture=8101 [--server cascode=8102 ...] [--port 8080] [--sandbox-port 8081]

  http://127.0.0.1:8080/                 the desktop (web/), with the strict Content-Security-Policy
  http://127.0.0.1:8080/mcp/<name>/...   proxied to http://127.0.0.1:<port>/... (streams Server-Sent Events)
  http://127.0.0.1:8081/                 the sandbox origin: only sandbox.html, sandbox.js, sandbox.css, js/bridge-core.js
  /config.json                           the file's, with sandboxOrigin filled in as the sandbox port when it is empty
                                         (and agentRoot from --root)
  /servers.json                          the file's, or, when --server is given, one entry per --server (with the
                                         file's words for a name it has)
  /apps.json                             one entry per --app NAME=URL (a web UI the desktop opens as a window),
                                         each URL's origin allowed in the page's frame-src

Two ports are two origins, which is what the MCP Apps sandbox proxy needs. The Caddyfile does the same with Caddy. Binds to loopback only.
"""
from __future__ import annotations

import argparse
import http.client
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

WEB = Path(__file__).resolve().parent.parent / "web"
SANDBOX_FILES = {"/sandbox.html", "/sandbox.js", "/sandbox.css", "/js/bridge-core.js"}
HOP = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailers", "transfer-encoding",
       "upgrade", "content-length", "host"}
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
         ".json": "application/json", ".svg": "image/svg+xml", ".md": "text/plain; charset=utf-8"}


def csp(sandbox_origin: str, frames: str = "") -> str:
    return ("default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; "
            f"frame-src {sandbox_origin}{' ' + frames if frames else ''}; object-src 'none'; base-uri 'none'; form-action 'none'")


def make_handler(role: str, ctx: dict):
    class Handler(BaseHTTPRequestHandler):
        server_version = "viewspace-dev"

        def log_message(self, fmt, *args):   # one quiet line per request
            print(f"[{role}] {self.address_string()} {fmt % args}", flush=True)

        def sandbox_origin(self) -> str:
            host = (self.headers.get("Host") or "127.0.0.1").rsplit(":", 1)[0]
            return f"http://{host}:{ctx['sandbox_port']}"

        def send_bytes(self, status: int, body: bytes, ctype: str, extra: dict | None = None):
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Cache-Control", "no-store")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def static(self, path: str):
            path = urlsplit(path).path
            if path == "/":
                path = "/index.html" if role == "desktop" else "/sandbox.html"
            if role == "desktop" and path == "/apps.json":
                return self.send_bytes(200, json.dumps([{"name": n, "url": u} for n, u in ctx["apps"].items()]).encode(), TYPES[".json"])
            if role == "sandbox" and path not in SANDBOX_FILES:
                return self.send_bytes(404, b"not found", "text/plain")
            f = (WEB / path.lstrip("/")).resolve()
            if WEB not in f.parents or not f.is_file():
                return self.send_bytes(404, b"not found", "text/plain")
            body = f.read_bytes()
            if role == "desktop" and path == "/config.json":
                cfg = json.loads(body)
                if not cfg.get("sandboxOrigin"):
                    cfg["sandboxOrigin"] = self.sandbox_origin()
                if ctx.get("root"):
                    cfg["agentRoot"] = ctx["root"]
                body = json.dumps(cfg).encode()
            if role == "desktop" and path == "/servers.json" and ctx["servers"]:
                words = {s["name"]: s for s in json.loads(body)}
                body = json.dumps([{**words.get(n, {}), "name": n, "url": f"/mcp/{n}/mcp"} for n in ctx["servers"]]).encode()
            frames = " ".join(f"{urlsplit(u).scheme}://{urlsplit(u).netloc}" for u in ctx["apps"].values())
            extra = {"Content-Security-Policy": csp(self.sandbox_origin(), frames)} if role == "desktop" and f.suffix == ".html" else {}
            self.send_bytes(200, body, TYPES.get(f.suffix, "application/octet-stream"), extra)

        def proxy(self):
            parts = urlsplit(self.path)
            segs = parts.path.split("/", 3)   # ['', 'mcp', name, rest]
            name = segs[2] if len(segs) > 2 else ""
            port = ctx["servers"].get(name)
            if port is None:
                return self.send_bytes(404, f"no server {name!r}".encode(), "text/plain")
            rest = "/" + (segs[3] if len(segs) > 3 else "")
            if parts.query:
                rest += "?" + parts.query
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length) if length else None
            headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP}
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=120)
            try:
                conn.request(self.command, rest, body=body, headers={**headers, "Host": f"127.0.0.1:{port}"})
                r = conn.getresponse()
            except OSError as e:
                return self.send_bytes(502, f"upstream {name} unreachable: {e}".encode(), "text/plain")
            self.send_response(r.status)
            for k, v in r.getheaders():
                if k.lower() not in HOP:
                    self.send_header(k, v)
            self.send_header("Connection", "close")   # HTTP/1.0 style: the body ends when the stream does (SSE)
            self.end_headers()
            try:
                while True:
                    chunk = r.read1(8192)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                conn.close()
            self.close_connection = True

        def do_GET(self):
            if role == "desktop" and self.path.startswith("/mcp/"):
                return self.proxy()
            self.static(self.path)

        def do_POST(self):
            if role == "desktop" and self.path.startswith("/mcp/"):
                return self.proxy()
            self.send_bytes(405, b"method not allowed", "text/plain")

        do_DELETE = do_POST

    return Handler


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--port", type=int, default=8080)
    ap.add_argument("--sandbox-port", type=int, default=8081)
    ap.add_argument("--server", action="append", default=[], metavar="NAME=PORT", help="an MCP server on 127.0.0.1:PORT, reached at /mcp/NAME/")
    ap.add_argument("--app", action="append", default=[], metavar="NAME=URL", help="a web UI shown as a window (apps.json)")
    ap.add_argument("--root", default="", help="the agent's folder, shown on the desktop's Home (config.json agentRoot)")
    a = ap.parse_args()
    servers = {}
    for s in a.server:
        n, _, p = s.partition("=")
        servers[n] = int(p)
    apps = dict(x.partition("=")[::2] for x in a.app)
    ctx = {"sandbox_port": a.sandbox_port, "servers": servers, "root": a.root, "apps": apps}
    desktop = ThreadingHTTPServer(("127.0.0.1", a.port), make_handler("desktop", ctx))
    sandbox = ThreadingHTTPServer(("127.0.0.1", a.sandbox_port), make_handler("sandbox", ctx))
    for s in (desktop, sandbox):
        s.daemon_threads = True
    threading.Thread(target=sandbox.serve_forever, daemon=True).start()
    print(f"desktop http://127.0.0.1:{a.port}/  sandbox http://127.0.0.1:{a.sandbox_port}/  servers {servers}", flush=True)
    try:
        desktop.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
