"""The agent's environments as an MCP server: the main agent and each of its sub-agents, with a chat view (proposal (d),
"Environment views": docs/environment-views.md).

    PY=".../Dual-Process Harness/.venv/bin/python"              # any Python with mcp 2.x and PyYAML
    $PY desktop/env/agent_server.py --root ~/substrate-agent --graphboard ../graphboard --state .state/desktop/agent --port 8805
    $PY desktop/env/agent_server.py --stub --state /tmp/agent-stub --port 8805      # a local stub, no agent, no login

The main agent is graphboard's agent as scripts/start.sh starts it (graphboard agent.py `command`: the memory and self
boards, the root's agent-servers.json, its plugins, its permission mode and deny rules). Each message a person sends runs
one headless turn of that same launch (`claude -p`, prompt on stdin, `--output-format stream-json`), carrying on the
latest conversation: this server's own session, or the terminal's when that was used last (S-270). A terminal session is
forked (`--fork-session`), never written to, and its messages are shown in the stream as said in the terminal; the
terminal does not see what is said here until it resumes. Its output becomes the environment's event stream:
what the person said, what the agent said, each tool call and result, each denied permission; a sub-agent started by
the Task tool becomes an environment of its own (observe only: Claude Code has no way to message a running sub-agent).

A person is one more observer and actor: the view reads the stream with `events` and acts with `send` and `stop`, which
the server checks (what the environment allows, one turn at a time) and records like any other event. Permission
prompts are not answered here (`--permission-prompts none`): a tool the agent's settings would ask about is denied and
the denial is shown. The stream is kept as JSON Lines (event.v1-shaped) in --state; the view renders it and holds nothing.

--stub runs a labelled stand-in that echoes, so the desktop and its tests work with no agent; every one of its events
says it is the stub.
"""
from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

from mcp.server.apps import Apps, ResourceCsp
from mcp.server.mcpserver import MCPServer

HERE = Path(__file__).resolve().parent
VIEW_URI = "ui://agent/chat.html"
MAIN = "agent"
SUBAGENT_TOOLS = ("Task", "Agent")   # the tool that starts a sub-agent (Task; Agent in newer Claude Code builds)
KEEP = 5000                          # events kept in memory (the file keeps all)


def now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def clip(text, n=4000) -> str:
    text = text if isinstance(text, str) else json.dumps(text, ensure_ascii=False)
    return text if len(text) <= n else text[:n] + f"… ({len(text) - n} more characters)"


class Environments:
    """The environments and their one event stream. Thread-safe; a turn runs in a thread of its own."""

    def __init__(self, state: Path, runner):
        self.state = state
        state.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.events: list[dict] = []
        self.seq = 0
        self.envs: dict[str, dict] = {}
        self.runner = runner
        self.turn: subprocess.Popen | None = None
        self.busy = False
        self.session = self._read_session()
        self._add_env(MAIN, runner.title, "agent", None, runner.about, message=True)
        self._load()

    # -- state on disk
    def _read_session(self):
        try:
            return json.loads((self.state / "session.json").read_text()).get("session_id")
        except (OSError, ValueError):
            return None

    def _write_session(self, sid):
        self.session = sid
        (self.state / "session.json").write_text(json.dumps({"session_id": sid}))

    # -- the terminal's conversation (S-270): its messages, shown as said there; read only
    def sync(self):
        """Show what the terminal's latest session holds that the stream does not yet. Returns that session's file, or None."""
        with self.lock:   # one reader at a time: the view polls while a turn may start
            return self._sync()

    def _sync(self):
        found = self.runner.terminal_session() if hasattr(self.runner, "terminal_session") else None
        if not found:
            return None
        seen_path = self.state / "terminal.json"
        try:
            seen = json.loads(seen_path.read_text())
        except (OSError, ValueError):
            seen = {}
        lines = found.read_text(errors="replace").splitlines()
        start = int(seen.get(found.name, 0))
        for line in lines[start:]:
            for who, text in terminal_messages(line):
                self.emit(MAIN, "message", who, clip(text), note="in the terminal", terminal=found.stem)
        seen[found.name] = len(lines)
        seen_path.write_text(json.dumps(seen))
        return found

    def _load(self):
        path = self.state / "events.jsonl"
        if not path.exists():
            return
        for line in path.read_text().splitlines():
            try:
                e = json.loads(line)
            except ValueError:
                continue
            self.seq = max(self.seq, int(e.get("seq", 0)))
            if e.get("kind") == "subagent_started":
                self._add_env(e["child"], e.get("text") or "Sub-agent", "subagent", MAIN, e.get("detail", ""), message=False)
                self.envs[e["child"]]["status"] = "stopped"   # done, unless its end is in the file too
            if e.get("kind") == "subagent_finished" and e.get("child") in self.envs:
                self.envs[e["child"]]["status"] = "done"
            self.events.append(e)
        self.events = self.events[-KEEP:]

    # -- environments
    def _add_env(self, env_id, title, kind, parent, about, message):
        self.envs.setdefault(env_id, {
            "id": env_id, "title": title, "kind": kind, "parent": parent, "status": "idle", "about": about,
            "view": VIEW_URI, "stub": self.runner.stub,
            # what a person may do here: observe always; message and stop only where the environment takes them
            "can": {"observe": True, "message": message, "stop": kind == "agent"},
            "why_not": "" if message else "Claude Code has no way to message a running sub-agent: write to the main agent.",
        })

    def listing(self):
        with self.lock:
            return [dict(e) for e in self.envs.values()]

    def get(self, env_id):
        with self.lock:
            return dict(self.envs[env_id]) if env_id in self.envs else None

    # -- the stream
    def emit(self, env_id, kind, who, text="", **extra):
        with self.lock:
            self.seq += 1
            e = {"schema": "event.v1", "at": now(), "source": f"environment:{env_id}", "environment": env_id,
                 "seq": self.seq, "kind": kind, "who": who, "text": text, **extra}
            if self.runner.stub:
                e["stub"] = True
            self.events.append(e)
            del self.events[:-KEEP]
            with open(self.state / "events.jsonl", "a") as f:
                f.write(json.dumps(e, ensure_ascii=False) + "\n")
            return e

    def since(self, env_id, after):
        with self.lock:
            return [e for e in self.events if e["environment"] == env_id and e["seq"] > after]

    def set_status(self, env_id, status):
        with self.lock:
            if env_id in self.envs:
                self.envs[env_id]["status"] = status

    # -- what a person does (the gate: what the environment allows, one turn at a time; every act is recorded)
    def send(self, env_id, text):
        text = (text or "").strip()
        env = self.get(env_id)
        if env is None:
            reason = "no such environment"
        elif not text:
            reason = "nothing to send"
        elif not env["can"]["message"]:
            reason = env["why_not"] or "this environment takes no messages"
        elif self.busy:
            reason = "the agent is still on the last message: wait, or stop it"
        else:
            reason = ""
        if reason:
            self.emit(env_id if env else MAIN, "refused", "person", text, reason=reason)
            return {"accepted": False, "reason": reason}
        with self.lock:
            self.busy = True
            self.envs[env_id]["status"] = "working"
        try:
            self.sync()   # what was said in the terminal comes before this message
        except Exception as error:
            print(f"agent_server: could not read the terminal's session: {error}", file=sys.stderr)
        self.emit(env_id, "message", "person", text)
        threading.Thread(target=self._turn, args=(text,), daemon=True).start()
        return {"accepted": True}

    def stop(self, env_id):
        env = self.get(env_id)
        if env is None or not env["can"]["stop"]:
            return {"stopped": False, "reason": "this environment cannot be stopped from here"}
        proc = self.turn
        if not self.busy or proc is None:
            return {"stopped": False, "reason": "nothing is running"}
        proc.terminate()
        self.emit(env_id, "stopped", "person", "Stopped by the person.")
        return {"stopped": True}

    def _turn(self, text):
        try:
            self.runner.run(self, text)
        except Exception as error:   # the stream says what went wrong; the server stays up
            self.emit(MAIN, "error", "environment", f"The turn could not run: {error}")
        finally:
            with self.lock:
                self.busy = False
                self.turn = None
                for env in self.envs.values():
                    if env["status"] == "working":
                        env["status"] = "idle" if env["kind"] == "agent" else "stopped"

    # -- Claude Code's stream-json, one line at a time; returns the line's type
    def on_line(self, line, subs):
        try:
            m = json.loads(line)
        except ValueError:
            return None
        kind = m.get("type")
        parent_tool = m.get("parent_tool_use_id")
        env_id = subs.get(parent_tool, MAIN) if parent_tool else MAIN
        who = "agent" if env_id == MAIN else "subagent"
        if kind == "system" and m.get("subtype") == "init" and m.get("session_id") and not parent_tool:
            self._write_session(m["session_id"])
            self.emit(MAIN, "status", "environment", "Turn started", model=m.get("model", ""))
        elif kind == "assistant":
            for c in (m.get("message") or {}).get("content") or []:
                if c.get("type") == "text" and c.get("text", "").strip():
                    self.emit(env_id, "message", who, c["text"])
                elif c.get("type") == "tool_use":
                    name, args = c.get("name", ""), c.get("input") or {}
                    if name in SUBAGENT_TOOLS:
                        child = f"{MAIN}/{c.get('id')}"
                        title = str(args.get("description") or args.get("subagent_type") or "Sub-agent")
                        about = clip(str(args.get("prompt", "")), 600)
                        with self.lock:
                            self._add_env(child, title, "subagent", env_id, about, message=False)
                            self.envs[child]["status"] = "working"
                        subs[c.get("id")] = child
                        self.emit(env_id, "subagent_started", who, title, child=child, detail=about)
                        self.emit(child, "message", "agent", clip(str(args.get("prompt", ""))), note="the task it was given")
                    else:
                        self.emit(env_id, "tool_call", who, name, tool=name, input=clip(args, 1500), id=c.get("id"))
        elif kind == "user":
            content = (m.get("message") or {}).get("content")
            for c in content if isinstance(content, list) else []:
                if isinstance(c, dict) and c.get("type") == "tool_result":
                    tid = c.get("tool_use_id")
                    body = c.get("content")
                    if isinstance(body, list):
                        body = "\n".join(str(b.get("text", "")) for b in body if isinstance(b, dict))
                    if tid in subs:
                        child = subs[tid]
                        self.set_status(child, "done")
                        self.emit(child, "result", "subagent", clip(body or "", 2000))
                        self.emit(env_id, "subagent_finished", who, self.envs[child]["title"], child=child)
                    else:
                        self.emit(env_id, "tool_result", who, clip(body or "", 1500), id=tid, error=bool(c.get("is_error")))
        elif kind == "result":
            for d in m.get("permission_denials") or []:
                self.emit(MAIN, "denied", "environment", d.get("tool_name", ""), tool=d.get("tool_name", ""),
                          input=clip(d.get("tool_input") or {}, 600),
                          reason="it needs a person's approval, and the desktop does not answer permission prompts yet")
            self.emit(MAIN, "turn_end", "environment", clip(m.get("result") or "error", 600) if m.get("is_error") else "",
                      error=bool(m.get("is_error")), cost_usd=m.get("total_cost_usd"), turns=m.get("num_turns"))
        return kind


def terminal_messages(line):
    """(who, text) for each thing a person or the agent said in one line of a Claude Code session file; nothing for tool
    calls, results, sub-agents, commands or notices Claude Code adds."""
    try:
        d = json.loads(line)
    except ValueError:
        return []
    if d.get("isSidechain") or d.get("isMeta") or d.get("type") not in ("user", "assistant"):
        return []
    content = (d.get("message") or {}).get("content")
    if isinstance(content, str):
        texts = [content]
    else:
        texts = [c.get("text", "") for c in content or [] if isinstance(c, dict) and c.get("type") == "text"]
    who = "person" if d["type"] == "user" else "agent"
    return [(who, t.strip()) for t in texts if t.strip() and not (who == "person" and t.lstrip().startswith("<"))]


class AgentRunner:
    """One headless turn of the manager (graphboard's agent launch, as start.sh configures it)."""
    stub = False
    title = "Main agent"
    about = "The manager you talk to: Claude Code over its memory board, with Cascode's skills and Morphogen's judge."

    def __init__(self, root: Path, graphboard: Path, model: str | None):
        self.root, self.graphboard, self.model = root, graphboard, model
        self.prepared = None

    def prepare(self):
        if self.prepared:
            return self.prepared
        sys.path.insert(0, str(self.graphboard))
        import agent   # graphboard's agent.py: the launch start.sh uses (memory, self, workspace, servers, plugins, rules)
        import local
        claude = shutil.which("claude")
        if not claude:
            raise RuntimeError("the claude command is not on the PATH")
        cfg = local.config(self.root)
        args, work = agent.command(self.root, claude, self.model or (str(cfg["name"]) if cfg else None))
        env = local.environment(self.root, cfg) if cfg else {
            k: v for k, v in os.environ.items() if not k.startswith(("CLAUDECODE", "CLAUDE_CODE_"))}
        self.prepared = (args, work, env)
        return self.prepared

    def sessions(self):
        """The folder where Claude Code keeps this launch's sessions (its config dir, by the folder it starts in)."""
        args, work, env = self.prepare()
        config = Path(env.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
        return config / "projects" / re.sub(r"[^A-Za-z0-9]", "-", str(work))

    def terminal_session(self):
        """The newest session a person had in the terminal (Claude Code's entrypoint "cli"; this server's are "sdk-cli")."""
        folder = self.sessions()
        files = sorted(folder.glob("*.jsonl"), key=lambda f: f.stat().st_mtime, reverse=True) if folder.is_dir() else []
        for f in files:
            with open(f, errors="replace") as fh:
                for line in fh:
                    if '"entrypoint"' in line:
                        try:
                            point = json.loads(line).get("entrypoint")
                        except ValueError:
                            continue
                        if point == "cli":
                            return f
                        break
        return None

    def run(self, envs: Environments, text: str):
        args, work, env = self.prepare()
        resume = ["--resume", envs.session] if envs.session else []
        terminal = envs.sync()
        own = self.sessions() / f"{envs.session}.jsonl" if envs.session else None
        if terminal and not (own and own.exists() and own.stat().st_mtime >= terminal.stat().st_mtime):
            resume = ["--resume", terminal.stem, "--fork-session"]   # the terminal was used last: carry on from it
            envs.emit(MAIN, "status", "environment", "Carrying on the terminal's conversation", terminal=terminal.stem)
        cmd = [*args, "-p", "--output-format", "stream-json", "--verbose", "--permission-prompts", "none", *resume]
        proc = subprocess.Popen(cmd, cwd=work, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True)
        envs.turn = proc
        proc.stdin.write(text)
        proc.stdin.close()
        subs: dict = {}
        ended = False
        for line in proc.stdout:
            ended = envs.on_line(line, subs) == "result" or ended
        code = proc.wait()
        if code > 0 and not ended:
            envs.emit(MAIN, "error", "environment", f"claude exited with {code}: {clip(proc.stderr.read().strip(), 800)}")


class StubRunner:
    """A labelled stand-in for the agent: no model, no login. It answers in the stream-json Claude Code writes, so the
    same parser runs; a message that mentions a sub-agent makes one, and one that mentions writing is denied."""
    stub = True
    title = "Main agent (stub)"
    about = "A local stub that echoes, standing in for the agent (desktop/env/agent_server.py --stub). No model runs."

    def __init__(self, delay=0.2):
        self.delay = delay

    def run(self, envs: Environments, text: str):
        lines = [{"type": "system", "subtype": "init", "session_id": envs.session or "stub-session", "model": "stub"}]
        if "sub-agent" in text.lower() or "subagent" in text.lower():
            tid = f"toolu_stub_{envs.seq}"
            lines += [
                {"type": "assistant", "parent_tool_use_id": None, "message": {"content": [
                    {"type": "text", "text": "[stub] Starting a sub-agent for that."},
                    {"type": "tool_use", "id": tid, "name": "Task", "input": {"description": "Stub research", "prompt": text}}]}},
                {"type": "assistant", "parent_tool_use_id": tid, "message": {"content": [
                    {"type": "text", "text": "[stub] Sub-agent here, looking around."},
                    {"type": "tool_use", "id": f"{tid}_ls", "name": "Glob", "input": {"pattern": "*.md"}}]}},
                {"type": "user", "parent_tool_use_id": tid, "message": {"content": [
                    {"type": "tool_result", "tool_use_id": f"{tid}_ls", "content": "README.md"}]}},
                {"type": "user", "parent_tool_use_id": None, "message": {"content": [
                    {"type": "tool_result", "tool_use_id": tid, "content": [{"type": "text", "text": "[stub] Found README.md."}]}]}},
            ]
        denied = [{"tool_name": "Write", "tool_input": {"file_path": "notes.md"}}] if "write" in text.lower() else []
        lines += [{"type": "assistant", "parent_tool_use_id": None, "message": {"content": [
                      {"type": "text", "text": f"[stub] You said: {text}"}]}},
                  {"type": "result", "subtype": "success", "is_error": False, "num_turns": 1, "total_cost_usd": 0,
                   "permission_denials": denied}]
        subs: dict = {}
        for m in lines:
            time.sleep(self.delay)
            envs.on_line(json.dumps(m), subs)


def build(envs: Environments) -> MCPServer:
    apps = Apps()
    as_text = lambda v: json.dumps(v, ensure_ascii=False)

    @apps.tool(resource_uri=VIEW_URI, annotations={"readOnlyHint": True},
               description="Open an environment's chat view: what it is and what a person may do there.")
    def open_environment(environment: str = MAIN) -> str:
        return as_text(envs.get(environment) or {"error": f"no environment {environment}"})

    @apps.tool(resource_uri=VIEW_URI, visibility=["app"], annotations={"readOnlyHint": True},
               description="The environment's events after sequence number `after` (the view polls this).")
    def events(environment: str = MAIN, after: int = 0) -> str:
        if not envs.busy and environment == MAIN:
            try:
                envs.sync()
            except Exception as error:   # the view keeps working without the terminal's messages
                print(f"agent_server: could not read the terminal's session: {error}", file=sys.stderr)
        return as_text({"environment": envs.get(environment), "busy": envs.busy,
                        "events": envs.since(environment, int(after))[:500]})

    @apps.tool(resource_uri=VIEW_URI, visibility=["app"],
               description="A person's message to the environment, checked by its gate and recorded in its stream.")
    def send(environment: str, text: str) -> str:
        return as_text(envs.send(environment, text))

    @apps.tool(resource_uri=VIEW_URI, visibility=["app"], description="Stop the environment's running turn.")
    def stop(environment: str = MAIN) -> str:
        return as_text(envs.stop(environment))

    apps.add_html_resource(VIEW_URI, (HERE / "chat.html").read_text(), name="agent-chat", title="Chat",
                           description="Talk to the agent, and watch its sub-agents, through its event stream.",
                           csp=ResourceCsp(connect_domains=[]))
    mcp = MCPServer("agent", extensions=[apps])

    @mcp.tool(description="The environments this server offers (the main agent and its sub-agents), each with the view "
                          "that opens it and what a person may do there. The desktop's launcher lists these.",
              annotations={"readOnlyHint": True})
    def environments() -> str:
        return as_text({"environments": envs.listing()})

    return mcp


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--root", type=Path, help="the agent's folder (as start.sh's ROOT)")
    ap.add_argument("--graphboard", type=Path, help="the graphboard checkout the agent runs from")
    ap.add_argument("--state", type=Path, required=True, help="where the stream and the session id are kept")
    ap.add_argument("--model", default=os.environ.get("AGENT_ENV_MODEL") or None, help="override the agent's model")
    ap.add_argument("--stub", action="store_true", help="a labelled local stub instead of the agent")
    ap.add_argument("--port", type=int, default=8805)
    ap.add_argument("--host", default="127.0.0.1")
    a = ap.parse_args()
    if a.stub:
        runner = StubRunner()
    else:
        if not (a.root and a.graphboard):
            ap.error("--root and --graphboard are needed (or --stub)")
        runner = AgentRunner(a.root.expanduser().resolve(), a.graphboard.resolve(), a.model)
    build(Environments(a.state, runner)).run("streamable-http", host=a.host, port=a.port)


if __name__ == "__main__":
    main()
