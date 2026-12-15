"""In-process check of the agent's environment server in its stub mode (no socket, no agent, no login): run with a
Python that has `mcp` 2.x. The environments, the chat view and its tools, the gate (a message to a sub-agent is refused
and recorded), a sub-agent appearing as an environment of its own, a denied tool, the stream kept on disk and read
back. Prints 'agent env: ok'."""
import json
import sys
import tempfile
import time
from pathlib import Path

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here))
sys.path.insert(0, str(here.parent / "env"))
from starlette.testclient import TestClient

from agent_server import VIEW_URI, AgentRunner, Environments, StubRunner, build, terminal_messages

HDR = {"accept": "application/json, text/event-stream", "content-type": "application/json"}
UI = "io.modelcontextprotocol/ui"
MIME = "text/html;profile=mcp-app"


def rpc(c, sid, i, method, params=None):   # as check_fixture.py's
    h = dict(HDR, **({"mcp-session-id": sid, "mcp-protocol-version": "2025-06-18"} if sid else {}))
    body = {"jsonrpc": "2.0", "id": i, "method": method, **({"params": params} if params is not None else {})}
    r = c.post("/mcp", json=body, headers=h)
    assert r.status_code == 200, (method, r.status_code, r.text)
    data = [l[5:].strip() for l in r.text.splitlines() if l.startswith("data:")]
    return r, (json.loads(data[-1]) if data else r.json())


def call(c, sid, i, name, args=None):
    out = rpc(c, sid, i, "tools/call", {"name": name, "arguments": args or {}})[1]["result"]
    assert not out.get("isError"), out
    return json.loads(out["content"][0]["text"])


def wait_idle(envs):
    for _ in range(100):
        if not envs.busy:
            return
        time.sleep(0.05)
    raise AssertionError("the stub's turn did not end")


state = Path(tempfile.mkdtemp(prefix="agent-env-"))
envs = Environments(state, StubRunner(delay=0))
with TestClient(build(envs).streamable_http_app(), base_url="http://127.0.0.1:8805") as c:
    r, m = rpc(c, None, 1, "initialize", {"protocolVersion": "2025-06-18", "clientInfo": {"name": "t", "version": "0"},
                                         "capabilities": {"extensions": {UI: {"mimeTypes": [MIME]}}}})
    sid = r.headers["mcp-session-id"]
    c.post("/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"},
           headers=dict(HDR, **{"mcp-session-id": sid, "mcp-protocol-version": "2025-06-18"}))
    tools = {t["name"]: t for t in rpc(c, sid, 2, "tools/list")[1]["result"]["tools"]}
    # the launcher's contract: a read-only `environments` tool with no view; the view opens on a read-only tool
    assert tools["environments"]["annotations"]["readOnlyHint"] is True and "ui" not in tools["environments"].get("_meta", {})
    assert tools["open_environment"]["_meta"]["ui"]["resourceUri"] == VIEW_URI
    assert tools["open_environment"]["annotations"]["readOnlyHint"] is True
    assert "environment" not in (tools["open_environment"]["inputSchema"].get("required") or [])
    # what a person does goes through the view only
    for name in ("send", "stop", "events"):
        assert tools[name]["_meta"]["ui"]["visibility"] == ["app"], name
    page = rpc(c, sid, 3, "resources/read", {"uri": VIEW_URI})[1]["result"]["contents"][0]
    assert page["mimeType"] == MIME and "ui/initialize" in page["text"] and "<script src" not in page["text"]

    [main] = call(c, sid, 4, "environments")["environments"]
    assert main["id"] == "agent" and main["kind"] == "agent" and main["can"]["message"] and main["stub"] is True
    assert call(c, sid, 5, "send", {"environment": "agent", "text": "   "}) == {"accepted": False, "reason": "nothing to send"}

    assert call(c, sid, 6, "send", {"environment": "agent", "text": "start a sub-agent, then write a note"})["accepted"]
    wait_idle(envs)
    listing = {e["id"]: e for e in call(c, sid, 7, "environments")["environments"]}
    [child] = [e for e in listing.values() if e["kind"] == "subagent"]
    assert child["parent"] == "agent" and child["status"] == "done" and not child["can"]["message"], child
    kinds = [e["kind"] for e in call(c, sid, 8, "events", {"environment": "agent"})["events"]]
    for k in ("message", "subagent_started", "subagent_finished", "denied", "turn_end"):
        assert k in kinds, (k, kinds)
    sub = call(c, sid, 9, "events", {"environment": child["id"]})["events"]
    assert [e["kind"] for e in sub] == ["message", "message", "tool_call", "tool_result", "result"], sub
    # the gate: a sub-agent takes no message, and the refusal is in the stream
    refused = call(c, sid, 10, "send", {"environment": child["id"], "text": "hello"})
    assert refused["accepted"] is False and "sub-agent" in refused["reason"]
    assert call(c, sid, 11, "events", {"environment": child["id"], "after": sub[-1]["seq"]})["events"][-1]["kind"] == "refused"
    seen = call(c, sid, 12, "events", {"environment": "agent"})["events"]
    assert all(e["schema"] == "event.v1" and e["stub"] is True for e in seen)
    after = call(c, sid, 13, "events", {"environment": "agent", "after": seen[-1]["seq"]})["events"]
    assert after == [], after

# the stream outlives the server: a new one reads it back, with the sub-agent
again = Environments(state, StubRunner(delay=0))
assert {e["kind"] for e in again.listing()} == {"agent", "subagent"} and again.seq == envs.seq
# the terminal's conversation (S-270): its newest interactive session is found by entrypoint, its words shown once
sessions = Path(tempfile.mkdtemp(prefix="agent-sessions-"))
line = lambda **d: json.dumps(d) + "\n"
term = sessions / "term.jsonl"
term.write_text(line(type="user", entrypoint="cli", message={"content": "hello from the terminal"})
                + line(type="user", entrypoint="cli", message={"content": "<bash-input>ls</bash-input>"})
                + line(type="user", entrypoint="cli", isMeta=True, message={"content": "caveat"})
                + line(type="assistant", entrypoint="cli", message={"content": [{"type": "text", "text": "hi"},
                                                                                {"type": "tool_use", "name": "Read"}]})
                + line(type="assistant", entrypoint="cli", isSidechain=True, message={"content": [{"type": "text", "text": "sub"}]}))
time.sleep(0.01)
(sessions / "desk.jsonl").write_text(line(type="user", entrypoint="sdk-cli", message={"content": "from the desktop"}))
runner = AgentRunner(Path("/nonexistent"), Path("/nonexistent"), None)
runner.sessions = lambda: sessions
assert runner.terminal_session() == term, "the desktop's own (sdk-cli) session is not the terminal's"
assert terminal_messages(term.read_text().splitlines()[0]) == [("person", "hello from the terminal")]
tstate = Path(tempfile.mkdtemp(prefix="agent-term-"))
tenvs = Environments(tstate, StubRunner(delay=0))
tenvs.runner.terminal_session = runner.terminal_session
assert tenvs.sync() == term
said = [(e["who"], e["text"], e["note"]) for e in tenvs.since("agent", 0) if e["kind"] == "message"]
assert said == [("person", "hello from the terminal", "in the terminal"), ("agent", "hi", "in the terminal")], said
n = tenvs.seq
tenvs.sync()
assert tenvs.seq == n, "a line is shown once"
with open(term, "a") as f:
    f.write(line(type="assistant", entrypoint="cli", message={"content": [{"type": "text", "text": "later"}]}))
tenvs.sync()
assert [e["text"] for e in tenvs.since("agent", n)] == ["later"]
print("agent env: ok")
