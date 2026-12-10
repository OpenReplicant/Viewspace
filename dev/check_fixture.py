"""In-process check of the fixture server (no socket): run with a Python that has `mcp` 2.x.
Starlette's TestClient talks to the Streamable HTTP ASGI app directly. Prints 'fixture: ok'."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from starlette.testclient import TestClient

from fixture_server import VIEW_URI, build

HDR = {"accept": "application/json, text/event-stream", "content-type": "application/json"}
UI = "io.modelcontextprotocol/ui"
MIME = "text/html;profile=mcp-app"


def rpc(c, sid, i, method, params=None):
    h = dict(HDR, **({"mcp-session-id": sid, "mcp-protocol-version": "2025-06-18"} if sid else {}))
    body = {"jsonrpc": "2.0", "id": i, "method": method, **({"params": params} if params is not None else {})}
    r = c.post("/mcp", json=body, headers=h)
    assert r.status_code == 200, (method, r.status_code, r.text)
    data = [l[5:].strip() for l in r.text.splitlines() if l.startswith("data:")]
    msg = json.loads(data[-1]) if data else r.json()
    return r, msg


with TestClient(build().streamable_http_app(), base_url="http://127.0.0.1:8101") as c:
    r, m = rpc(c, None, 1, "initialize", {"protocolVersion": "2025-06-18", "clientInfo": {"name": "t", "version": "0"},
                                         "capabilities": {"extensions": {UI: {"mimeTypes": [MIME]}}}})
    sid = r.headers["mcp-session-id"]
    c.post("/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"},
           headers=dict(HDR, **{"mcp-session-id": sid, "mcp-protocol-version": "2025-06-18"}))
    res = rpc(c, sid, 2, "resources/list")[1]["result"]["resources"]
    assert [(x["uri"], x["mimeType"]) for x in res] == [(VIEW_URI, MIME)], res
    tools = {t["name"]: t for t in rpc(c, sid, 3, "tools/list")[1]["result"]["tools"]}
    assert tools["hello"]["_meta"]["ui"]["resourceUri"] == VIEW_URI
    assert tools["shout"]["_meta"]["ui"]["visibility"] == ["app"]
    assert tools["model_only"]["_meta"]["ui"]["visibility"] == ["model"]
    assert "ui" not in tools["plain"].get("_meta", {})
    page = rpc(c, sid, 4, "resources/read", {"uri": VIEW_URI})[1]["result"]["contents"][0]
    assert page["mimeType"] == MIME and "ui/initialize" in page["text"] and "tools/call" in page["text"]
    out = rpc(c, sid, 5, "tools/call", {"name": "shout", "arguments": {"text": "hi"}})[1]["result"]
    assert out["content"][0]["text"] == "HI!", out
print("fixture: ok")
