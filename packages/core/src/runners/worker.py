"""One SSH request or one detached command supervisor. Python 3, Linux."""
import fcntl
import json
import os
from pathlib import Path
import re
import selectors
import shutil
import signal
import sqlite3
import subprocess
import sys
import codecs
import base64
import tempfile
import time
import uuid
import hashlib
import pwd
from contextlib import contextmanager
from urllib.parse import quote

os.umask(0o077)
# The worker and the agents stay here. Everything of a session is in its storage folder, which is this one by default.
home = Path(__file__).resolve().parent
version = Path(__file__).stem
root = home
db = None

schema = """
CREATE TABLE IF NOT EXISTS repositories(id TEXT PRIMARY KEY, path TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS worktrees(session TEXT PRIMARY KEY, repo TEXT, base TEXT);
CREATE TABLE IF NOT EXISTS implementations(session TEXT PRIMARY KEY REFERENCES worktrees(session));
CREATE TABLE IF NOT EXISTS removed(session TEXT PRIMARY KEY, source TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS handoff_files(session TEXT PRIMARY KEY, manifest TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS setup_results(run TEXT PRIMARY KEY, exit_code INTEGER);
CREATE TABLE IF NOT EXISTS run_usage(run TEXT PRIMARY KEY, tokens INTEGER);
CREATE TABLE IF NOT EXISTS provider_sessions(
 session TEXT, agent TEXT, thread TEXT NOT NULL, PRIMARY KEY(session, agent)
);
CREATE TABLE IF NOT EXISTS runs(
 id TEXT PRIMARY KEY, session TEXT, version TEXT, state TEXT, stopping INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS events(
 run TEXT, sequence INTEGER, text TEXT, PRIMARY KEY(run, sequence)
);
CREATE TABLE IF NOT EXISTS requests(
 run TEXT PRIMARY KEY, title TEXT NOT NULL, command TEXT NOT NULL, decision INTEGER
);
CREATE TABLE IF NOT EXISTS tool_sets(run TEXT PRIMARY KEY, definitions TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tool_calls(
 run TEXT, id TEXT, name TEXT, arguments TEXT, sequence INTEGER, response TEXT,
 PRIMARY KEY(run,id)
);
CREATE TABLE IF NOT EXISTS removals(
 session TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL, bare TEXT NOT NULL, head TEXT
);
"""


class StorageMissing(Exception):
    pass


def open_storage(folder):
    # Only choosing a folder creates one. A disk that is not mounted must never be replaced by the folder below it.
    global root, db
    if folder is None:
        db = sqlite3.connect(root / "worker.sqlite", timeout=15)
    else:
        root = Path(folder)
        try:
            db = sqlite3.connect("file:" + quote(str(root / "worker.sqlite")) + "?mode=rw", uri=True, timeout=15)
        except sqlite3.OperationalError:
            raise StorageMissing from None
    db.executescript(schema)


def own_storage():
    return [] if root == home else ["--storage", str(root)]


def journal(key, text):
    # Callers hold the writer lock so the provider and its MCP subprocess share one cursor.
    n, = db.execute("SELECT coalesce(max(sequence),0)+1 FROM events WHERE run=?", (key,)).fetchone()
    db.execute("INSERT INTO events VALUES(?,?,?)", (key, n, text))
    return n


def desktop_call(key, name, arguments, progress):
    token = str(uuid.uuid4())
    with db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT state,stopping FROM runs WHERE id=?", (key,)).fetchone() != ("running", 0):
            raise ValueError()
        sequence = None
        if name == "request_decision":
            detail = arguments.get("question")
            if not isinstance(detail, str) or not detail.strip() or len(detail) > 4000:
                raise ValueError()
            sequence = journal(key, detail)
        db.execute("INSERT INTO tool_calls VALUES(?,?,?,?,?,NULL)",
                   (key, token, name, json.dumps(arguments), sequence))
    tick = 0
    while True:
        row = db.execute("""SELECT response,state,stopping FROM tool_calls JOIN runs ON runs.id=run
                            WHERE run=? AND tool_calls.id=?""", (key, token)).fetchone()
        if not row or row[1:] != ("running", 0):
            raise ValueError()
        if row[0] is not None:
            answer = json.loads(row[0])
            return {"content": [{"type": "text", "text": answer["text"]}], "isError": answer["isError"]}
        tick += 1
        if progress is not None and tick % 40 == 0:
            print(json.dumps({"jsonrpc": "2.0", "method": "notifications/progress",
                              "params": {"progressToken": progress, "progress": tick // 40,
                                         "message": "Waiting for Octave"}}), flush=True)
        time.sleep(.25)


def serve_tools(key):
    definitions, = db.execute("SELECT definitions FROM tool_sets WHERE run=?", (key,)).fetchone()
    tools = json.loads(definitions)
    tools.append({"name": "request_decision",
                  "description": "When user approval is required, ask a yes/no question here. Wait for the answer. A denial must be respected. This does not change sandbox permissions.",
                  "inputSchema": {"type": "object", "properties": {"question": {"type": "string"}},
                                  "required": ["question"], "additionalProperties": False}})
    for line in sys.stdin:
        message = json.loads(line)
        if "id" not in message:
            continue
        reply = {"jsonrpc": "2.0", "id": message["id"]}
        method = message.get("method")
        params = message.get("params", {})
        try:
            if method == "initialize":
                result = {"protocolVersion": params["protocolVersion"], "capabilities": {"tools": {}},
                          "serverInfo": {"name": "octave", "version": version}}
            elif method == "ping":
                result = {}
            elif method == "tools/list":
                result = {"tools": tools}
            elif method == "tools/call" and any(t["name"] == params.get("name") for t in tools):
                result = desktop_call(key, params["name"], params.get("arguments", {}),
                                      params.get("_meta", {}).get("progressToken"))
            else:
                raise ValueError()
            reply["result"] = result
        except (ValueError, KeyError, TypeError, AttributeError):
            reply["error"] = {"code": -32602, "message": "Invalid or inactive Octave request"}
        print(json.dumps(reply), flush=True)


def claude_pattern(folder):
    """Everything in a folder, in the form of the permission rules. They read a path as in .gitignore, and // starts at the root."""
    return "/" + re.sub(r"([\\*?\[\]])", r"\\\1", str(folder)) + "/**"


class AgentTurn:
    def __init__(self, launch):
        self.agent = launch["agent"]
        # A renewed Octave conversation must not inherit history from the old thread.
        self.session = launch["session"]
        if launch.get("conversation"):
            self.session += ":" + identifier(launch["conversation"])
        row = db.execute("SELECT thread FROM provider_sessions WHERE session=? AND agent=?",
                         (self.session, self.agent)).fetchone()
        self.thread = row[0] if row else None
        if launch.get("resume") and not self.thread:
            raise ValueError("Missing provider session")
        self.confirmed = False
        self.finished = False
        self.tokens = None
        self.pending = ""

    def arguments(self, cli, launch):
        brainstorming = launch.get("brainstorm") is True
        writing = launch.get("implementation") is True or brainstorming
        if self.agent == "claude":
            tools = "Read,Glob,Grep,Edit,Write" if brainstorming else (
                "Read,Glob,Grep,Edit,Write,Bash" if writing else "Read,Glob,Grep")
            args = [cli, "-p", "--tools", tools, "--setting-sources", "user",
                    "--output-format", "json", "--strict-mcp-config"]
            if writing:
                settings = {"sandbox": {"enabled": True, "failIfUnavailable": True,
                                        "allowUnsandboxedCommands": False, "autoAllowBashIfSandboxed": True}}
                if brainstorming:
                    # A rule and not --add-dir, because acceptEdits would also cover an added folder.
                    project = claude_pattern(root / ("session-" + identifier(launch["session"])))
                    settings["permissions"] = {"allow": ["Read(" + project + ")"], "deny": ["Edit(" + project + ")"]}
                args.extend(["--permission-mode", "acceptEdits", "--settings", json.dumps(settings)])
            if self.thread:
                args.extend(["--resume", self.thread])
        else:
            args = [cli, "exec", "--json", "--sandbox", "workspace-write" if writing else "read-only",
                    "-c", 'forced_login_method="chatgpt"', "-c", 'model_provider="openai"']
            if brainstorming:
                args.append("--skip-git-repo-check")
        if "tools" in launch:
            server = {"command": sys.executable, "args": [str(Path(__file__).resolve()), *own_storage(), "--tools", launch["id"]]}
            if self.agent == "claude":
                args.extend(["--mcp-config", json.dumps({"mcpServers": {"octave": server}}),
                             "--allowedTools", "mcp__octave"])
            else:
                for field, value in server.items():
                    args.extend(["-c", "mcp_servers.octave." + field + "=" + json.dumps(value)])
                args.extend(["-c", "mcp_servers.octave.tool_timeout_sec=2147483"])
        if launch.get("model"):
            args.extend(["--model", launch["model"]])
        effort = launch.get("effort")
        if effort:
            if self.agent == "claude":
                args.extend(["--effort", effort])
            else:
                args.extend(["-c", "model_reasoning_effort=" + json.dumps(effort)])
        if self.agent == "codex":
            if self.thread:
                args.extend(["resume", self.thread])
            args.append("-")
        return args

    def bind(self, thread):
        if not isinstance(thread, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}", thread):
            raise ValueError("Invalid provider session")
        if self.thread and self.thread != thread:
            raise ValueError("Provider changed session")
        if not self.thread:
            with db:
                db.execute("INSERT INTO provider_sessions VALUES(?,?,?)", (self.session, self.agent, thread))
            self.thread = thread
        self.confirmed = True

    def usage(self, data):
        if not isinstance(data, dict):
            return
        counts = [data.get("input_tokens"), data.get("output_tokens")]
        # Codex already includes cached input in input_tokens.
        if self.agent == "claude":
            counts.extend([data.get("cache_creation_input_tokens", 0), data.get("cache_read_input_tokens", 0)])
        if all(type(n) is int and n >= 0 for n in counts) and 0 < sum(counts) < 2**53:
            self.tokens = sum(counts)

    def consume(self, chunk, final, append):
        # Keep raw provider events and session IDs on this host.
        self.pending += chunk
        if self.agent == "claude":
            if final:
                result = json.loads(self.pending)
                self.usage(result.get("usage"))
                if result.get("is_error") is False and result.get("subtype") == "success":
                    self.bind(result.get("session_id"))
                    if isinstance(result.get("result"), str):
                        append(result["result"])
                        self.finished = True
            return
        lines = self.pending.split("\n")
        self.pending = "" if final else lines.pop()
        for line in lines:
            if not line.strip():
                continue
            event = json.loads(line)
            if event.get("type") == "thread.started":
                self.bind(event.get("thread_id"))
            elif self.confirmed and event.get("type") == "item.completed":
                item = event.get("item", {})
                if item.get("type") == "agent_message" and isinstance(item.get("text"), str):
                    append(item["text"])
            elif self.confirmed and event.get("type") == "turn.completed":
                self.usage(event.get("usage"))
                self.finished = True


def run_environment(folder):
    # Package caches fill a disk as well. Name each one, because all of XDG_CACHE_HOME would also hide
    # what the person has installed there, such as browsers. Octave never empties this folder.
    cache = root / "cache"
    cache.mkdir(exist_ok=True)
    places = {
        "npm_config_cache": "npm", "npm_config_store_dir": "pnpm", "pnpm_config_store_dir": "pnpm",
        "YARN_GLOBAL_FOLDER": "yarn-berry", "BUN_INSTALL_CACHE_DIR": "bun", "PIP_CACHE_DIR": "pip",
        "UV_CACHE_DIR": "uv", "POETRY_CACHE_DIR": "poetry", "GOMODCACHE": "go",
    }
    # Later versions of Yarn use this for a cache that belongs to the repository.
    if not (Path(folder) / ".yarnrc.yml").exists():
        places["YARN_CACHE_FOLDER"] = "yarn"
    names = {name.lower() for name in places}
    env = {name: value for name, value in os.environ.items() if name.lower() not in names}
    return dict(env, **{name: str(cache / place) for name, place in places.items()})


def start_child(key, args, **options):
    # A temporary process limit can clear without the desktop. Only retry
    # failures before exec. A child exit is never evidence that replay is safe.
    while True:
        if db.execute("SELECT stopping FROM runs WHERE id=?", (key,)).fetchone()[0]:
            raise ValueError("Cancelled before starting.")
        if "stdin" in options:
            options["stdin"].seek(0)
        try:
            return subprocess.Popen(args, **options)
        except BlockingIOError:
            time.sleep(0.25)


def deferred_answers(key):
    # A provider may end its turn while its MCP request is still in the
    # journal. Keep the supervisor alive without repeating the original task.
    pending = db.execute("""SELECT id,name,arguments FROM tool_calls
                            WHERE run=? AND response IS NULL ORDER BY rowid""", (key,)).fetchall()
    if not pending:
        return None
    answers = []
    for token, name, arguments in pending:
        while True:
            response, stopping = db.execute("""SELECT response,stopping FROM tool_calls
                JOIN runs ON runs.id=tool_calls.run WHERE run=? AND tool_calls.id=?""", (key, token)).fetchone()
            if stopping:
                return None
            if response is not None:
                break
            time.sleep(.25)
        answers.append({"tool": name, "input": json.loads(arguments), "result": json.loads(response)})
    return ("Continue the same turn using these delayed Octave tool results. Respect denials. "
            "Do not repeat completed actions or ask the same question again.\n" + json.dumps(answers))


def supervise(key, folder, launch):
    # The parent starts us inside its transaction. Wait for the commit before
    # touching the checkout. If SSH died and SQLite rolled back, do nothing.
    with db:
        db.execute("BEGIN IMMEDIATE")
        saved = db.execute("SELECT state,session,version FROM runs WHERE id=?", (key,)).fetchone()
        if saved != ("running", launch["session"], version):
            return
    while True:
        state, child, turn = run_process(key, folder, launch)
        if turn and turn.tokens:
            with db:
                db.execute("""INSERT INTO run_usage VALUES(?,?) ON CONFLICT(run)
                              DO UPDATE SET tokens=tokens+excluded.tokens""", (key, turn.tokens))
        if state != "completed" or not turn:
            break
        prompt = deferred_answers(key)
        if not prompt:
            break
        # AgentTurn requires a saved provider session for this continuation.
        # run_process checks the subscription again before sending anything.
        launch = dict(launch, resume=True, prompt=prompt)
    with db:
        if launch.get("setup") and child:
            db.execute("INSERT INTO setup_results VALUES(?,?)", (key, child.returncode))
        db.execute("""UPDATE runs SET state=CASE WHEN stopping THEN 'cancelled' ELSE ? END
                      WHERE id=?""", (state, key))


def run_process(key, folder, launch):
    def append(text):
        if text:
            with db:
                db.execute("BEGIN IMMEDIATE")
                journal(key, text)

    state = "failed"
    child = None
    turn = None
    try:
        agent = launch.get("agent")
        if agent:
            # Recheck after detaching, before the provider receives any prompt.
            account = setup_agent(agent, False)
            if account != "verified":
                raise ValueError("Subscription check: " + account + ". Nothing was sent.")
            if db.execute("SELECT stopping FROM runs WHERE id=?", (key,)).fetchone()[0]:
                raise ValueError("Cancelled before sending.")
            cli = executable(agent)
            turn = AgentTurn(launch)
            args = turn.arguments(cli, launch)
            env = run_environment(folder)
            with tempfile.TemporaryFile(dir=root) as prompt:
                prompt.write(launch["prompt"].encode())
                prompt.seek(0)
                child = start_child(key, args, cwd=folder, stdin=prompt, stdout=subprocess.PIPE,
                                         stderr=subprocess.DEVNULL, start_new_session=True, env=env)
        else:
            shell = "/bin/bash" if launch.get("setup") and Path("/bin/bash").exists() else "/bin/sh"
            child = start_child(key, [shell, "-c", launch["command"]], cwd=folder,
                                     stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                     start_new_session=True, env=run_environment(folder))
        decoder = codecs.getincrementaldecoder("utf8")("replace")
        with selectors.DefaultSelector() as selector:
            selector.register(child.stdout, selectors.EVENT_READ)
            while True:
                # Do not let a setup process left in the background write during an agent turn.
                if launch.get("setup") and child.poll() is not None:
                    try:
                        os.killpg(child.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                if db.execute("SELECT stopping FROM runs WHERE id=?", (key,)).fetchone()[0]:
                    try:
                        os.killpg(child.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                if selector.select(0.2):
                    data = os.read(child.stdout.fileno(), 16384)
                    text = decoder.decode(data, final=not data)
                    if agent:
                        turn.consume(text, not data, append)
                    else:
                        append(text)
                    if not data:
                        selector.unregister(child.stdout)
                if not selector.get_map() and child.poll() is not None:
                    break
        if child.returncode == 0 and (not agent or turn.finished):
            state = "completed"
    except Exception as error:
        if not agent or str(error).startswith("Subscription check:"):
            append(str(error))
        if child and child.poll() is None:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            child.wait()
    return state, child, turn


def identifier(value):
    if not re.fullmatch("[a-zA-Z0-9_-]{1,128}", value):
        raise ValueError("Invalid identifier")
    return value


def git(folder, *args, content=None, env=None):
    return subprocess.run(["git", *args], cwd=folder, input=content, check=True,
                          stdout=subprocess.PIPE, env=env).stdout


@contextmanager
def session_lock(session, wait=True):
    # Making and deleting the checkout of a session exclude each other, also across interrupted requests.
    with open(root / ("checkout-" + session), "a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
        except BlockingIOError:
            yield False
            return
        try:
            settle_removal(session)
        except OSError:
            # Files of another account, for example. They are aside, so they do not keep a new checkout from being made.
            if not wait:
                raise RemovalFailed from None
        yield True


class RemovalFailed(Exception):
    pass


def checkout_base(data):
    session = identifier(data["session"])
    with session_lock(session):
        row = db.execute("SELECT repo,base FROM worktrees WHERE session=?", (session,)).fetchone()
        if not row:
            return None
        writing = db.execute("SELECT 1 FROM implementations WHERE session=?", (session,)).fetchone()
        if bool(writing) != bool(data.get("implementation")):
            return ""
        return row[1] if row[0] == data["repository"] and (root / ("session-" + session)).is_dir() else ""


def checkout(data):
    session = identifier(data["session"])
    repo = identifier(data["repository"])
    commit = data["commit"]
    if not re.fullmatch("[a-f0-9]{40}", commit):
        raise ValueError("Expected a commit ID")
    bare = root / ("repo-" + repo)
    folder = root / ("session-" + session)
    with session_lock(session):
        if db.execute("SELECT 1 FROM removed WHERE session=?", (session,)).fetchone():
            raise ValueError("Session already removed")
        row = db.execute("SELECT repo,base FROM worktrees WHERE session=?", (session,)).fetchone()
        if row:
            if row != (repo, commit) or not folder.is_dir():
                raise ValueError("Session already bound or missing")
            return commit
        with repository_lock(bare):
            bare.mkdir(exist_ok=True)
            git(bare, "init", "--bare", "-q")
            git(bare, "index-pack", "--stdin", "--strict",
                content=base64.b64decode(data["pack"], validate=True))
            if git(bare, "cat-file", "-t", commit) != b"commit\n":
                raise ValueError("Invalid commit")
            if folder.exists():
                raise ValueError("Existing session requires inspection")
            writing = data.get("implementation") is True
            mode = ["-b", "octave/" + session] if writing else ["--detach"]
            git(bare, "worktree", "add", *mode, str(folder), commit)
            with db:
                db.execute("INSERT OR IGNORE INTO repositories VALUES(?,?)", (repo, str(bare)))
                db.execute("INSERT INTO worktrees VALUES(?,?,?)", (session, repo, commit))
                if writing:
                    db.execute("INSERT INTO implementations VALUES(?)", (session,))
    return commit


@contextmanager
def repository_lock(bare):
    with open(root / bare.name.replace("repo-", "repo-lock-", 1), "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


# Deleting a checkout takes three steps, and a lost connection or a reboot can end each one:
# "moving"    The folders are set aside, and somebody may still be inside. Undone when interrupted.
# "deleting"  Nothing leads to the session any more. Repeated until everything is gone.
# no row      Done.


def places_of(session):
    return {name: root / (name + "-" + session) for name in ("session", "brainstorm")}


def aside_of(session):
    return root / ("removed-" + session)


def put_back(session):
    for name, place in places_of(session).items():
        kept = aside_of(session) / name
        if kept.exists() and not place.exists():
            kept.rename(place)
    db.execute("DELETE FROM removals WHERE session=?", (session,))


def settle_removal(session):
    row = db.execute("SELECT state FROM removals WHERE session=?", (session,)).fetchone()
    if row and row[0] == "moving":
        with db:
            db.execute("BEGIN IMMEDIATE")
            put_back(session)
        if aside_of(session).exists():
            aside_of(session).rmdir()
    elif row:
        finish_removal(session)


def set_aside(session):
    aside = aside_of(session)
    aside.mkdir(exist_ok=True)
    denied = False
    with db:
        # Holds off new runs. Whoever is inside already follows the folder to its new place.
        db.execute("BEGIN IMMEDIATE")
        for name, place in places_of(session).items():
            if place.exists():
                place.rename(aside / name)
        try:
            free = inactive(session) and unused(aside)
        except ProcessInspectionDenied:
            free = False
            denied = True
        if free:
            kind, head = db.execute("SELECT kind,head FROM removals WHERE session=?", (session,)).fetchone()
            for table in ("handoff_files", "implementations", "worktrees"):
                db.execute("DELETE FROM " + table + " WHERE session=?", (session,))
            # A discussion can get its checkout again.
            if kind != "brainstorm":
                db.execute("INSERT INTO removed VALUES(?,?)", (session, head))
            db.execute("UPDATE removals SET state='deleting' WHERE session=?", (session,))
        else:
            put_back(session)
    if not free:
        aside.rmdir()
        if denied:
            raise ProcessInspectionDenied
        return False
    try:
        finish_removal(session)
    except OSError:
        raise RemovalFailed from None
    return True


def finish_removal(session):
    kind, bare, head = db.execute("SELECT kind,bare,head FROM removals WHERE session=?", (session,)).fetchone()
    bare = Path(bare)
    with repository_lock(bare):
        admin = admin_folder(bare, session)
        if admin:
            delete_tree(admin)
        if kind != "brainstorm":
            ref = "refs/heads/octave/" + session
            found = git(bare, "for-each-ref", "--format=%(objectname)", ref).decode().strip()
            # Dropped work goes with whatever its branch has. A merged branch that moved on is new work.
            if found and (kind == "dropped" or found == head):
                git(bare, "update-ref", "-d", ref, found)
    delete_tree(aside_of(session))
    with db:
        db.execute("DELETE FROM removals WHERE session=?", (session,))


def admin_folder(bare, session):
    link = str(places_of(session)["session"] / ".git")
    for entry in (bare / "worktrees").glob("*"):
        try:
            if (entry / "gitdir").read_text().strip() == link:
                return entry
        except (FileNotFoundError, NotADirectoryError):
            continue
    return None


def delete_tree(folder):
    def retry(remove, path, error):
        # Some package managers leave folders without write permission.
        if isinstance(error[1], FileNotFoundError):
            return
        for place in (Path(path).parent, Path(path)):
            if not place.is_symlink() and place.is_dir():
                place.chmod(0o700)
        if remove in (os.unlink, os.rmdir):
            remove(path)
        else:
            shutil.rmtree(path)
    if folder.exists():
        shutil.rmtree(folder, onerror=retry)


def settle_runs(session):
    # A reboot can leave runs behind that nobody has asked about since.
    for key, in db.execute("SELECT id FROM runs WHERE session=? AND state='running'", (session,)).fetchall():
        with open(root / ("lock-" + key), "a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                continue
            db.execute("UPDATE runs SET state='interrupted' WHERE id=?", (key,))


def discard(data):
    """Deletes the checkout of a dropped implementation or a closed discussion, whatever is in it."""
    session = identifier(data["session"])
    kind = data["kind"]
    if kind not in ("dropped", "brainstorm"):
        raise ValueError("Invalid removal")
    with session_lock(session, wait=False) as free:
        if not free:
            return "removal-running"
        answer = may_discard(session, kind, data.get("expected"))
        return set_aside(session) if answer is removing else answer


removing = object()


def may_discard(session, kind, expected):
    try:
        with db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("""SELECT path FROM worktrees JOIN repositories ON repo=repositories.id
                                WHERE session=?""", (session,)).fetchone()
            if not row:
                return True
            writing = db.execute("SELECT 1 FROM implementations WHERE session=?", (session,)).fetchone()
            settle_runs(session)
            if bool(writing) != (kind == "dropped") or not inactive(session):
                return False
            places = [place for place in places_of(session).values() if place.exists() or place.is_symlink()]
            admin = admin_folder(Path(row[0]), session)
            if any(place.is_symlink() or not place.is_dir() for place in places) or (admin and (admin / "locked").exists()):
                return False
            if kind == "brainstorm":
                workspace = places_of(session)["brainstorm"]
                if (shared_files(workspace) if workspace.exists() else {}) != expected:
                    return "changed"
            if not all(unused(place) for place in places):
                return False
            head = git(Path(row[0]), "for-each-ref", "--format=%(objectname)", "refs/heads/octave/" + session)
            db.execute("INSERT INTO removals VALUES(?,?,'moving',?,?)", (session, kind, row[0], head.decode().strip()))
            return removing
    except (ValueError, OSError, subprocess.CalledProcessError):
        # What cannot be read is a reason to keep it.
        return False


def review_side(folder, mode, oid):
    if mode == "000000":
        return None
    if mode == "160000":
        return {"mode": mode, "oid": oid, "size": 0}
    size = int(git(folder, "cat-file", "-s", oid))
    side = {"mode": mode, "oid": oid, "size": size}
    if size <= 8 * 1024 * 1024:
        side["bytes"] = base64.b64encode(git(folder, "cat-file", "blob", oid)).decode()
    return side


def snapshot_files(folder, tree):
    # Read the immutable tree in one batch, never chase links in the checkout.
    entries = []
    size = 0
    for row in git(folder, "ls-tree", "-rlz", tree).split(b"\0"):
        if not row:
            continue
        meta, name = row.split(b"\t", 1)
        mode, kind, oid, length = meta.split()
        if kind != b"blob" or mode not in (b"100644", b"100755", b"120000"):
            return "unsupported"
        size += int(length)
        if size > 128 * 1024 * 1024 or len(entries) >= 100000:
            return "too-large"
        entries.append((name.decode(), mode.decode(), oid, int(length)))
    raw = git(folder, "cat-file", "--batch", content=b"".join(row[2] + b"\n" for row in entries))
    offset = 0
    files = []
    for name, mode, oid, length in entries:
        start = raw.index(b"\n", offset) + 1
        if raw[offset:start-1].split() != [oid, b"blob", str(length).encode()]:
            raise ValueError("Incomplete snapshot")
        offset = start + length + 1
        files.append([name, mode, base64.b64encode(raw[start:offset-1]).decode()])
    return files


def review(data):
    session = identifier(data["session"])
    base, = db.execute("SELECT base FROM worktrees WHERE session=?", (session,)).fetchone()
    folder = root / ("session-" + session)
    # Keep the agent's real index intact, including partial staging.
    with tempfile.TemporaryDirectory(dir=root) as temporary:
        env = dict(os.environ, GIT_INDEX_FILE=str(Path(temporary) / "index"))
        head = git(folder, "rev-parse", "HEAD").decode().strip()
        git(folder, "read-tree", head, env=env)
        git(folder, "add", "-A", env=env)
        tree = git(folder, "write-tree", env=env).decode().strip()
        if data.get("action") == "snapshot":
            return snapshot_files(folder, tree)
        if data.get("action") == "delivery":
            return {"head": head, "tree": tree, "base": base}
        if data.get("listing"):
            raw = git(folder, "diff", "--no-ext-diff", "--no-renames", "--raw", "--no-abbrev", "-z", base, tree)
            parts = raw.split(b"\0")
            files = []
            for meta, name in zip(parts[::2], parts[1::2]):
                path = name.decode()
                old_mode, mode, old, current, change = meta[1:].decode().split()
                entry = {"path": path, "version": "-".join([old_mode, mode, old, current]),
                         "status": {"A": "new", "D": "deleted"}.get(change, "changed")}
                if path == data.get("path"):
                    entry["original"] = review_side(folder, old_mode, old)
                    entry["current"] = review_side(folder, mode, current)
                files.append(entry)
            return {"head": head, "tree": tree, "base": base, "files": files}
        return {"head": head,
                "tree": tree, "patch": git(folder, "diff", "--no-ext-diff", base, tree).decode(errors="replace")}


def inactive(session):
    return not db.execute("SELECT 1 FROM runs WHERE session=? AND state IN ('running','waiting')",
                          (session,)).fetchone()


class ProcessInspectionDenied(Exception):
    pass


def user_manager_pam(process):
    # A process can set its own name. Require the system manager to identify
    # its parent independently, in the same user's exact cgroup v2 init scope.
    uid = os.getuid()
    unit = f"user@{uid}.service"
    scope = f"0::/user.slice/user-{uid}.slice/{unit}/init.scope\n"
    try:
        if (process / "comm").read_text() != "(sd-pam)\n" or (process / "cgroup").read_text() != scope:
            return False
        manager = subprocess.check_output(
            ["/usr/bin/systemctl", "--system", "show", unit, "--property=MainPID", "--value"],
            stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=2, env={"LC_ALL": "C"})
        if not re.fullmatch(rb"[1-9][0-9]*\n", manager):
            return False
        pid = manager.decode().strip()
        parent = process.parent / pid
        return (parent.stat().st_uid == uid and (parent / "comm").read_text() == "systemd\n"
                and (parent / "cgroup").read_text() == scope
                and "PPid:\t1" in (parent / "status").read_text().splitlines()
                and f"PPid:\t{pid}" in (process / "status").read_text().splitlines())
    except (OSError, UnicodeError, subprocess.SubprocessError):
        return False


def uses_folder(process, folder):
    denied = False
    try:
        descriptors = list((process / "fd").iterdir())
    except PermissionError:
        descriptors = []
        denied = True
    for link in [process / "cwd", process / "exe", *descriptors]:
        try:
            path = Path(os.readlink(link))
        except FileNotFoundError:
            continue
        except PermissionError:
            denied = True
            continue
        if path == folder or folder in path.parents:
            return True
    if denied and not user_manager_pam(process):
        raise ProcessInspectionDenied
    return False


def unused(folder):
    # Fail closed on unreadable processes of this worker account.
    for process in Path("/proc").iterdir():
        if not process.name.isdigit():
            continue
        try:
            if process.stat().st_uid != os.getuid():
                continue
            # The privileged SSH transport for this very request drops uid
            # but keeps its descriptors private. It predates the worker and
            # starts us in the account home. Never exempt unrelated sessions.
            if (process.name == str(os.getppid()) and Path.cwd() == Path.home()
                    and (process / "comm").read_text().strip() in ("sshd", "sshd-session")):
                continue
            if uses_folder(process, folder):
                return False
        except PermissionError:
            # Never assume that an inaccessible process is harmless based on its name.
            raise ProcessInspectionDenied from None
        except FileNotFoundError:
            continue
    return True


def handoff(data):
    session = identifier(data["session"])
    folder = root / ("session-" + session)
    pages = data["pages"]
    if not pages or not all(isinstance(page, str) and page for page in pages):
        return False
    files = {("approved.html" if i == 1 else f"approved-{i}.html"): page.encode()
             for i, page in enumerate(pages, 1)}
    files[".gitignore"] = ("\n".join(files) + "\n.gitignore\n").encode()
    manifest = json.dumps({name: hashlib.sha256(body).hexdigest() for name, body in files.items()})
    with db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM implementations WHERE session=?", (session,)).fetchone():
            return False
        if not inactive(session) or folder.is_symlink() or not folder.is_dir():
            return False
        parent = folder / ".octave"
        target = parent / "mockups"
        if parent.is_symlink() or target.is_symlink() or git(folder, "ls-files", "--", ".octave/mockups"):
            return False
        if target.exists():
            return (db.execute("SELECT manifest FROM handoff_files WHERE session=?", (session,)).fetchone()
                    == (manifest,) and intact(target, manifest))
        if parent.exists() and not parent.is_dir():
            return False
        parent.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root) as scratch:
            stage = Path(scratch) / "mockups"
            stage.mkdir()
            for name, body in files.items():
                (stage / name).write_bytes(body)
            stage.rename(target)
        db.execute("INSERT INTO handoff_files VALUES(?,?)", (session, manifest))
        return True


def intact(target, manifest):
    if target.parent.is_symlink() or target.is_symlink() or not target.is_dir():
        return False
    files = json.loads(manifest)
    return (set(files) == {p.name for p in target.iterdir()} and
            all(not (target / name).is_symlink() and (target / name).is_file() and
                hashlib.sha256((target / name).read_bytes()).hexdigest() == digest
                for name, digest in files.items()))


def delivery(data):
    if data["operation"] != "remove":
        return deliver(data)
    session = identifier(data["session"])
    with session_lock(session, wait=False) as free:
        if not free:
            return "removal-running"
        with db:
            db.execute("BEGIN IMMEDIATE")
            settle_runs(session)
        try:
            answer = deliver(data)
        except (ValueError, OSError, subprocess.CalledProcessError):
            return False
        return set_aside(session) if answer is removing else answer


def deliver(data):
    session = identifier(data["session"])
    folder = root / ("session-" + session)
    action = data["operation"]
    # Serialize the last checks with worker starts, including resumed commands.
    with db:
        db.execute("BEGIN IMMEDIATE")
        removed = db.execute("SELECT source FROM removed WHERE session=?", (session,)).fetchone()
        if removed:
            return action == "remove" and removed[0] == data.get("head")
        row = db.execute("""SELECT path FROM implementations JOIN worktrees USING(session)
                            JOIN repositories ON repo=repositories.id WHERE session=?""", (session,)).fetchone()
        if not row or not inactive(session) or not folder.is_dir() or folder.is_symlink():
            return None
        common = git(folder, "rev-parse", "--path-format=absolute", "--git-common-dir").decode().strip()
        if common != row[0] or not (folder / ".git").is_file() or (folder / ".git").is_symlink():
            return None
        ref = "refs/heads/octave/" + session
        if git(folder, "symbolic-ref", "HEAD").decode().strip() != ref:
            return None
        admin = Path(git(folder, "rev-parse", "--absolute-git-dir").decode().strip())
        if any((admin / name).exists() for name in ("MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD",
                                                     "rebase-apply", "rebase-merge", "sequencer", "index.lock")):
            return None
        if any(entry and entry[:1] != b"H" for entry in git(folder, "ls-files", "-v", "-z").split(b"\0")):
            return None
        snapshot = review(data)
        head, tree, base = snapshot["head"], snapshot["tree"], snapshot["base"]
        git(folder, "merge-base", "--is-ancestor", base, head)
        if action == "remove":
            if head != data["head"] or not unused(folder):
                return False
            if (admin / "locked").exists() or (admin / "modules").exists():
                return False
            # Ignored files go with the worktree, as they do on the Mac.
            if git(folder, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"):
                return False
            if git(folder, "rev-parse", "HEAD").decode().strip() != head or not inactive(session) or not unused(folder):
                return False
            db.execute("INSERT INTO removals VALUES(?,'merged','moving',?,?)", (session, row[0], head))
            return removing
        index = git(folder, "write-tree").decode().strip()
        committed = git(folder, "rev-parse", head + "^{tree}").decode().strip()
        if action == "commit":
            if (head, tree, index) != (data["head"], data["tree"], data["index"]) or tree == committed:
                return None
            if index not in (tree, committed):
                return None
            author = data["author"]
            env = dict(os.environ, GIT_AUTHOR_NAME=author["name"], GIT_AUTHOR_EMAIL=author["email"],
                       GIT_COMMITTER_NAME=author["name"], GIT_COMMITTER_EMAIL=author["email"])
            result = git(folder, "commit-tree", tree, "-p", head, "-F", "-",
                         content=(data["message"] + "\n").encode(), env=env).decode().strip()
            # Lock the index while checking both it and the working files again.
            lock = admin / "index.lock"
            with tempfile.TemporaryDirectory(dir=admin) as temp:
                new_index = str(Path(temp) / "index")
                git(folder, "read-tree", tree, env=dict(os.environ, GIT_INDEX_FILE=new_index))
                os.link(new_index, lock)
                try:
                    # write-tree itself can refresh the cache and acquire index.lock.
                    original = Path(temp) / "original"
                    original.write_bytes((admin / "index").read_bytes())
                    checked = git(folder, "write-tree", env=dict(os.environ, GIT_INDEX_FILE=str(original)))
                    if checked.decode().strip() != index or review(data) != snapshot:
                        return None
                    git(folder, "update-ref", ref, result, head)
                    os.replace(lock, admin / "index")
                finally:
                    if lock.exists() and os.path.samefile(new_index, lock):
                        lock.unlink(missing_ok=True)
            return result
        if action == "target":
            target = data["target"]
            if not re.fullmatch("[a-f0-9]{40}", target) or data["head"] != head or tree != committed or index != tree:
                return False
            git(folder, "index-pack", "--stdin", "--strict", content=base64.b64decode(data["pack"], validate=True))
            return git(folder, "cat-file", "-t", target) == b"commit\n"
        changed = git(folder, "diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", head, tree)
        snapshot.update(index=index, mixed=index not in (tree, committed),
                        files=[name.decode() for name in changed.split(b"\0") if name])
        if action == "export":
            # Packing immutable objects must not stall other supervisors' journals.
            db.commit()
            pack = git(folder, "pack-objects", "--stdout", "--revs",
                       content=(head + "\n" + tree + "\n^" + base + "\n").encode())
            snapshot["pack"] = base64.b64encode(pack).decode()
        return snapshot


packages = {"codex": "@openai/codex", "claude": "@anthropic-ai/claude-code"}


def executable(agent):
    if agent not in packages:
        raise ValueError("Unknown agent")
    for path in (home / ("cli-" + agent) / "bin" / agent, Path.home() / ".local/bin" / agent):
        if path.is_file() and os.access(path, os.X_OK):
            return str(path)
    return shutil.which(agent)


def install_agent(agent):
    # One installer per agent. A disconnected installer cannot expose partial files.
    with open(home / ("install-" + agent), "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if executable(agent):
            return None
        if not shutil.which("npm"):
            return "needs-npm"
        with tempfile.TemporaryDirectory(dir=home) as stage:
            prefix = Path(stage) / "new"
            args = ["npm", "install", "--cache", str(Path(stage) / "cache"), "--no-audit", "--no-fund", "--prefix", str(prefix), "-g"]
            if agent == "codex":
                args.append("--ignore-scripts")
            for command in [args + [packages[agent]], [str(prefix / "bin" / agent), "--version"]]:
                result = subprocess.run(command, cwd=stage, stdin=subprocess.DEVNULL,
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=150)
                if result.returncode:
                    return "install-failed"
            prefix.rename(home / ("cli-" + agent))
    return None


def codex_subscription(cli):
    # Keep account JSON inside this process. No prompts or thread creation.
    deadline = time.monotonic() + 20
    with subprocess.Popen([cli, "app-server"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, start_new_session=True) as child:
        try:
            def send(message):
                child.stdin.write(json.dumps(message).encode() + b"\n")
                child.stdin.flush()

            send({"id": 1, "method": "initialize",
                  "params": {"clientInfo": {"name": "octave", "version": "0.0.0"}}})
            expected = 1
            buffer = b""
            with selectors.DefaultSelector() as selector:
                selector.register(child.stdout, selectors.EVENT_READ)
                while time.monotonic() < deadline and selector.select(deadline - time.monotonic()):
                    chunk = os.read(child.stdout.fileno(), 16384)
                    if not chunk or len(buffer) > 1048576:
                        return "check-failed"
                    lines = (buffer + chunk).split(b"\n")
                    buffer = lines.pop()
                    for line in lines:
                        reply = json.loads(line)
                        if not isinstance(reply, dict) or reply.get("id") != expected or "method" in reply:
                            continue
                        result = reply.get("result")
                        if "error" in reply or not isinstance(result, dict):
                            return "check-failed"
                        if expected == 1:
                            send({"method": "initialized", "params": {}})
                            send({"id": 2, "method": "account/read", "params": {"refreshToken": True}})
                            expected = 2
                            continue
                        account = result.get("account")
                        if "account" in result and account is None and result.get("requiresOpenaiAuth") is True:
                            return "signed-out"
                        if not isinstance(account, dict):
                            return "check-failed"
                        if account.get("type") != "chatgpt" or result.get("requiresOpenaiAuth") is not True:
                            return "other-account"
                        # Explicit app-server PlanType values. Usage-based variants share
                        # prefixes with subscriptions, so never match by prefix.
                        if account.get("planType") in ("go", "plus", "pro", "prolite", "promax", "team",
                                                       "business", "self_serve_business_prolite", "enterprise",
                                                       "edu", "edu_plus", "edu_pro"):
                            return "verified"
                        return "signed-in"
            return "timeout"
        finally:
            if child.poll() is None:
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass


def setup_agent(agent, install):
    try:
        cli = executable(agent)
        if not cli and install:
            problem = install_agent(agent)
            if problem:
                return problem
            cli = executable(agent)
        if not cli:
            return "missing"
        if agent == "codex":
            if any(os.getenv(name) for name in ("OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL")):
                return "other-account"
            return codex_subscription(cli)
        if any(os.getenv(name) for name in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL",
                                             "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY")):
            return "other-account"
        result = subprocess.run([cli, "auth", "status"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=20)
        # Never send provider diagnostics or account JSON over the worker protocol.
        account = json.loads(result.stdout)
        if not isinstance(account, dict):
            return "check-failed"
        if result.returncode == 1 and account.get("loggedIn") is False:
            return "signed-out"
        if result.returncode != 0 or account.get("loggedIn") is not True:
            return "check-failed"
        if account.get("authMethod") != "claude.ai" or account.get("apiProvider") != "firstParty":
            return "other-account"
        if account.get("apiKeySource") not in (None, "", "none"):
            return "other-account"
        if account.get("subscriptionType") in ("pro", "max", "team", "enterprise"):
            return "verified"
        return "signed-in"
    except subprocess.TimeoutExpired:
        return "timeout"
    except (OSError, ValueError):
        return "check-failed"


def discussion_folder(session):
    if not db.execute("SELECT 1 FROM worktrees WHERE session=?", (session,)).fetchone() or db.execute(
            "SELECT 1 FROM implementations WHERE session=?", (session,)).fetchone():
        raise ValueError("Missing discussion checkout")
    if db.execute("SELECT 1 FROM removals WHERE session=? AND state='moving'", (session,)).fetchone():
        raise ValueError("Discussion checkout is being removed")
    workspace = root / ("brainstorm-" + session)
    workspace.mkdir(exist_ok=True)
    if workspace.is_symlink():
        raise ValueError("Unexpected workspace link")
    return workspace


def shared_name(name):
    parts = name.split("/")
    if not 2 <= len(parts) <= 12 or any(not part or part.startswith(".") or part == "node_modules" for part in parts):
        return False
    return parts[0] == "studio" or bool(re.fullmatch(r"brief/(brief|thread-[\w-]+)\.md", name))


def shared_files(workspace):
    files = {}
    remaining = 32000000
    for sub in ("brief", "studio"):
        folder = workspace / sub
        if folder.is_symlink():
            raise ValueError("Unexpected link")
        if not folder.exists():
            continue
        if not folder.is_dir():
            raise ValueError("Invalid discussion directory")
        for directory, dirs, names in os.walk(folder, onerror=raise_scan_error):
            dirs[:] = [d for d in dirs if not d.startswith(".") and d != "node_modules"]
            if any((Path(directory) / d).is_symlink() for d in dirs):
                raise ValueError("Unexpected directory link")
            for name in names:
                path = Path(directory) / name
                relative = str(path.relative_to(workspace))
                if not shared_name(relative):
                    continue
                if path.is_symlink() or not path.is_file() or path.stat().st_nlink != 1:
                    raise ValueError("Unexpected file")
                remaining -= path.stat().st_size
                if remaining < 0 or len(files) >= 2048:
                    raise ValueError("Discussion file limit")
                files[relative] = base64.b64encode(path.read_bytes()).decode()
    return files


def raise_scan_error(error):
    raise error


def brainstorm(data):
    session = identifier(data["session"])
    folder = discussion_folder(session)
    with open(root / ("sync-" + session), "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        current = shared_files(folder)
        change = data.get("change")
        if not change:
            return current
        if not inactive(session) or current != change["expected"]:
            return False
        next_files = change["next"]
        for name in current.keys() | next_files.keys():
            if current.get(name) == next_files.get(name):
                continue
            if not shared_name(name):
                raise ValueError("Unexpected name")
            dest = folder / name
            if dest.resolve() != dest:
                raise ValueError("Unexpected link")
            if name not in next_files:
                dest.unlink()
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(dir=root) as temp:
                source = Path(temp) / "file"
                source.write_bytes(base64.b64decode(next_files[name], validate=True))
                os.replace(source, dest)
        return shared_files(folder)


# The records of the run that follows need some room as well.
spare_space = 1024 * 1024


class AttachmentRefused(Exception):
    pass


def attach(data):
    """
    Takes one attachment of a message in parts, for the folder in which the agent works. Without a part, it only says how much is
    here, so whoever lost the connection goes on from there. The agent sees the file once it is complete.
    """
    import errno
    session = identifier(data["session"])
    try:
        with session_lock(session):
            return receive_attachment(session, data)
    except OSError as error:
        return {"problem": "full" if error.errno in (errno.ENOSPC, errno.EDQUOT) else "refused"}
    except (AttachmentRefused, UnicodeError):
        return {"problem": "refused"}


def receive_attachment(session, data):
    token, name, size, digest = identifier(data["attachment"]), data["name"], data["size"], data["digest"]
    if not re.fullmatch("[a-f0-9]{64}", digest):
        raise ValueError("Expected a digest")
    if name.lower() in ("", ".", "..", ".gitignore") or "/" in name or "\0" in name:
        raise AttachmentRefused
    if not db.execute("SELECT 1 FROM worktrees WHERE session=?", (session,)).fetchone():
        raise ValueError("Missing managed checkout")
    place = discussion_folder(session) if data.get("brainstorm") is True else root / ("session-" + session)
    folder = attachment_folder(place, token)
    target = folder / name
    if target.is_symlink() or (target.exists() and not target.is_file()):
        raise AttachmentRefused
    if target.exists() and target.stat().st_size == size and digest_of(target) == digest:
        return {"received": size, "complete": True}
    part = folder / (".part-" + digest)
    if part.is_symlink():
        raise AttachmentRefused
    try:
        with open(part, "ab") as file:
            received = file.tell()
            if "bytes" in data:
                # A part that comes twice, or late, changes nothing.
                if data["offset"] == received:
                    file.write(base64.b64decode(data["bytes"], validate=True))
            elif free_space(folder) < size - received + spare_space:
                part.unlink()
                return {"problem": "full"}
        received = part.stat().st_size
        if received < size:
            return {"received": received, "complete": False}
        if received > size or digest_of(part) != digest:
            part.unlink()
            return {"received": 0, "complete": False}
        os.replace(part, target)
        return {"received": size, "complete": True}
    except OSError:
        # What cannot be finished must not keep the disk full.
        part.unlink(missing_ok=True)
        raise


def attachment_folder(place, token):
    """The same folder as on the Mac. Its .gitignore keeps the files out of Review and commits."""
    marker = "# Octave attachment " + token + "\n*\n"
    parent = place
    for name in (".octave", "attachments"):
        parent = parent / name
        # A repository can bring its own .octave, also as a link that leads elsewhere.
        if parent.is_symlink() or (parent.exists() and not parent.is_dir()):
            raise AttachmentRefused
        parent.mkdir(exist_ok=True)
    folder = parent / token
    ignore = folder / ".gitignore"
    if folder.is_symlink():
        raise AttachmentRefused
    if not folder.exists():
        with tempfile.TemporaryDirectory(dir=root) as scratch:
            stage = Path(scratch) / token
            stage.mkdir()
            (stage / ".gitignore").write_text(marker)
            stage.rename(folder)
    elif ignore.is_symlink() or not ignore.is_file() or ignore.read_text(errors="replace") != marker:
        raise AttachmentRefused
    return folder


def digest_of(path):
    with open(path, "rb") as file:
        found = hashlib.sha256()
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            found.update(chunk)
    return found.hexdigest()


default_storage = "~/.octave-runner"
local_filesystems = {"ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "f2fs", "jfs", "bcachefs"}
system_places = {"/boot", "/efi", "/etc", "/run", "/snap", "/tmp", "/usr", "/var", "/var/log",
                 "/var/lib/docker", "/var/lib/containers", "/var/snap"}


def mount_table():
    """By mount point. A later mount hides an earlier one at the same place."""
    table = {}
    for line in Path("/proc/self/mountinfo").read_text(errors="surrogateescape").splitlines():
        fields, _, source = line.partition(" - ")
        kind, device = source.split(" ")[:2]
        table[Path(unescape_mount(fields.split(" ")[4]))] = (kind, device)
    return table


def unescape_mount(text):
    return re.sub(r"\\([0-7]{3})", lambda code: chr(int(code[1], 8)), text)


def mount_of(path, table):
    while path not in table and path != path.parent:
        path = path.parent
    return path


def free_space(path):
    disk = os.statvfs(path)
    return disk.f_bavail * disk.f_frsize


def storage_state(current):
    table = mount_table()
    own = mount_of(home, table)
    used = mount_of(Path(current), table) if current else own
    label = lambda mount: None if mount == Path("/") else str(mount)
    disks = [{"mount": label(own), "folder": default_storage, "free": free_space(home)}]
    devices = {table.get(own, (None, None))[1]}
    for mount, (kind, device) in sorted(table.items(), key=lambda item: len(str(item[0]))):
        inside = [str(place) for place in (mount, *mount.parents)]
        if (kind not in local_filesystems or device in devices or mount == Path("/")
                or mount == Path("/var") or any(place in system_places - {"/var"} for place in inside)):
            continue
        try:
            if not mount.is_dir() or os.statvfs(mount).f_flag & os.ST_RDONLY:
                continue
            free = free_space(mount)
        except OSError:
            continue
        devices.add(device)
        disks.append({"mount": str(mount), "folder": current if current and used == mount else str(mount / "octave"),
                      "free": free})
    try:
        free = free_space(current or home) if not current or (Path(current) / "worker.sqlite").is_file() else None
    except OSError:
        free = None
    return {"folder": current or default_storage, "mount": label(used), "free": free,
            "disks": sorted(disks, key=lambda disk: -disk["free"])}


def unmounted(path):
    try:
        lines = Path("/etc/fstab").read_text(errors="surrogateescape").splitlines()
    except OSError:
        return None
    for line in lines:
        fields = line.split()
        if len(fields) < 2 or line.lstrip().startswith("#") or not fields[1].startswith("/"):
            continue
        place = Path(unescape_mount(fields[1]))
        if place in (path, *path.parents) and not os.path.ismount(place):
            return str(place)
    return None


def choose_storage(name):
    """Returns the chosen folder, or what is in the way. Nothing uses the folder before all checks have passed."""
    import errno
    path = Path(name).expanduser()
    if not path.is_absolute() or ".." in path.parts:
        return {"problem": "invalid"}
    try:
        # Reaching for it lets the system mount a disk on demand.
        path.exists()
        missing = unmounted(path) or unmounted(path.resolve())
        path = path.resolve()
        if path == home:
            return {"storage": storage_state(None)}
        if missing:
            return {"problem": "not-mounted", "detail": missing}
        path.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=path) as probe:
            script = Path(probe) / "run"
            script.write_text("#!/bin/sh\nexit 0\n")
            script.chmod(0o700)
            # A checkout needs links and programs, and some disks allow neither.
            try:
                (Path(probe) / "link").symlink_to("run")
                subprocess.run([str(script)], check=True, timeout=10)
            except (OSError, subprocess.SubprocessError):
                return {"problem": "unsupported"}
        try:
            with sqlite3.connect(path / "worker.sqlite", timeout=15) as records:
                records.executescript(schema)
        except sqlite3.Error:
            return {"problem": "unsupported"}
        return {"storage": storage_state(str(path))}
    except (FileExistsError, NotADirectoryError):
        return {"problem": "not-folder"}
    except PermissionError:
        return {"problem": "not-writable", "detail": pwd.getpwuid(os.getuid()).pw_name}
    except OSError as error:
        if error.errno in (errno.ENOSPC, errno.EDQUOT):
            return {"problem": "full"}
        return {"problem": "read-only" if error.errno == errno.EROFS else "unsupported"}


def request(data):
    if data["action"] == "handoff":
        return handoff(data)
    if data["action"] == "brainstorm":
        return brainstorm(data)
    if data["action"] == "attach":
        return attach(data)
    if data["action"] == "delivery":
        try:
            return delivery(data)
        except ProcessInspectionDenied:
            return "process-inspection-denied"
        except RemovalFailed:
            return "removal-failed"
    if data["action"] == "discard":
        try:
            return discard(data)
        except ProcessInspectionDenied:
            return "process-inspection-denied"
        except RemovalFailed:
            return "removal-failed"
    if data["action"] == "probe":
        return {name: executable(name) is not None for name in packages}
    if data["action"] == "setup":
        return setup_agent(data["agent"], data.get("install") is True)
    if data["action"] == "checkout":
        return checkout(data)
    if data["action"] == "base":
        return checkout_base(data)
    if data["action"] == "snapshot":
        session = identifier(data["session"])
        if not db.execute("SELECT 1 FROM implementations WHERE session=?", (session,)).fetchone():
            raise ValueError("Missing implementation")
        return review(data)
    if data["action"] == "review":
        return review(data)
    key = identifier(data["id"])
    action = data["action"]
    with db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT state, version FROM runs WHERE id=?", (key,)).fetchone()
        if action == "reply":
            db.execute("UPDATE tool_calls SET response=? WHERE run=? AND id=? AND response IS NULL",
                       (json.dumps(data["response"]), key, identifier(data["call"])))
            return True
        if not row and action in ("start", "ask") and db.execute(
                "SELECT 1 FROM removed WHERE session=?", (identifier(data["session"]),)).fetchone():
            raise ValueError("Session already removed")
        if not row and action == "ask":
            session = identifier(data["session"])
            db.execute("INSERT INTO runs VALUES(?,?,?,'waiting',0)", (key, session, version))
            db.execute("INSERT INTO requests VALUES(?,?,?,NULL)", (key, data["title"], data["command"]))
            row = ("waiting", version)
        if row and row[0] == "waiting":
            title, command = db.execute("SELECT title,command FROM requests WHERE run=?", (key,)).fetchone()
            if action not in ("answer", "cancel"):
                return {"state": "waiting", "request": title, "version": row[1], "events": []}
            allow = action == "answer" and data.get("allow") is True
            db.execute("UPDATE requests SET decision=? WHERE run=?", (allow, key))
            if not allow:
                db.execute("UPDATE runs SET state='cancelled' WHERE id=?", (key,))
                return {"state": "cancelled", "version": row[1], "events": []}
            session, = db.execute("SELECT session FROM runs WHERE id=?", (key,)).fetchone()
            data = {"session": session, "command": command}
            if row[1] != version:
                raise ValueError("Answer on original worker version")
        if not row and action == "cancel":
            db.execute("INSERT INTO runs VALUES(?,NULL,?,'cancelled',1)", (key, version))
            row = ("cancelled", version)
        if (not row and action == "start") or (row and row[0] == "waiting" and action == "answer"):
            session = identifier(data["session"])
            folder = root / ("session-" + session)
            if db.execute("SELECT 1 FROM removals WHERE session=? AND state='moving'", (session,)).fetchone():
                raise ValueError("Checkout is being removed")
            if data.get("setup") or data.get("implementation"):
                if not folder.is_dir() or not db.execute("SELECT 1 FROM implementations WHERE session=?", (session,)).fetchone():
                    raise ValueError("Missing implementation")
                if db.execute("SELECT 1 FROM runs WHERE session=? AND state IN ('running','waiting')", (session,)).fetchone():
                    raise ValueError("Implementation busy")
            if "agent" in data:
                if data["agent"] not in packages or not isinstance(data.get("prompt"), str):
                    raise ValueError("Invalid agent request")
                if "tools" in data:
                    db.execute("INSERT INTO tool_sets VALUES(?,?)", (key, json.dumps(data["tools"])))
                if not folder.is_dir() or not db.execute("SELECT 1 FROM worktrees WHERE session=?", (session,)).fetchone():
                    raise ValueError("Missing managed checkout")
                if data.get("brainstorm") is True:
                    project = folder
                    folder = discussion_folder(session)
                    data["prompt"] = ("Work in this discussion folder only. The project is read-only at " +
                                      str(project) + ". Never edit it.\n" + data["prompt"])
            else:
                folder.mkdir(exist_ok=True)
            lock = open(root / ("lock-" + key), "a")
            # A rolled-back supervisor may still be checking its record.
            # Never wait for its lease while holding SQLite's writer lock.
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if row:
                db.execute("UPDATE runs SET state='running' WHERE id=?", (key,))
            else:
                db.execute("INSERT INTO runs VALUES(?,?,?,'running',0)", (key, session, version))
            # Inherit the lock across exec. Losing SSH cannot release the supervisor's lease.
            command_file = tempfile.TemporaryFile(dir=root)
            command_file.write(json.dumps(data).encode())
            command_file.seek(0)
            subprocess.Popen([sys.executable, __file__, *own_storage(), key, str(folder)],
                             stdin=command_file, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True,
                             pass_fds=(lock.fileno(),))
            return {"state": "running", "version": version, "events": []}
        if not row:
            return None
        state, installed = row
        if state == "running":
            with open(root / ("lock-" + key), "a") as lock:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    if action == "cancel":
                        db.execute("UPDATE runs SET stopping=1 WHERE id=?", (key,))
                else:
                    state = "interrupted"
                    db.execute("UPDATE runs SET state=? WHERE id=?", (state, key))
        events = db.execute("""SELECT e.sequence,e.text,c.id FROM events e LEFT JOIN tool_calls c
                            ON e.run=c.run AND e.sequence=c.sequence
                            WHERE e.run=? AND e.sequence>? ORDER BY e.sequence""",
                            (key, data.get("after", 0)))
        calls = [{"id": token, "name": name, "input": json.loads(args)}
                 for token, name, args in db.execute("""SELECT id,name,arguments FROM tool_calls WHERE run=?
                 AND sequence IS NULL AND response IS NULL ORDER BY rowid""", (key,))] if state == "running" else []
        result = db.execute("SELECT exit_code FROM setup_results WHERE run=?", (key,)).fetchone()
        usage = db.execute("SELECT tokens FROM run_usage WHERE run=?", (key,)).fetchone()
        missing = state == "cancelled" and db.execute("SELECT session FROM runs WHERE id=?", (key,)).fetchone()[0] is None
        return {"state": state, "version": installed, **({"exitCode": result[0]} if result else {}),
                **({"neverStarted": True} if missing else {}),
                **({"tokens": usage[0]} if usage else {}),
                **({"calls": calls} if calls else {}),
                "events": [{"sequence": n, "text": text, **({"decision": token} if token else {})}
                           for n, text, token in events]}


arguments = sys.argv[1:]
chosen = None
if arguments[:1] == ["--storage"]:
    chosen, arguments = arguments[1], arguments[2:]
if len(arguments) == 1 and arguments[0] in packages:
    agent = arguments[0]
    cli = executable(agent)
    if not cli or not sys.stdin.isatty():
        sys.exit(1)
    # The provider owns this short-lived PTY. Never send its output to run journals.
    os.execv(cli, [cli, "auth", "login"] if agent == "claude" else [cli, "login"])
elif len(arguments) == 2 and arguments[0] == "--tools":
    open_storage(chosen)
    serve_tools(identifier(arguments[1]))
elif len(arguments) == 2:
    open_storage(chosen)
    supervise(arguments[0], arguments[1], json.load(sys.stdin))
else:
    data = json.load(sys.stdin)
    try:
        if data["action"] != "storage":
            open_storage(data.get("storage"))
    except StorageMissing:
        print(json.dumps({"runnerSetupError": "folder"}))
        sys.exit()
    if data["action"] == "storage":
        result = choose_storage(data["folder"]) if "folder" in data else storage_state(data.get("current"))
    elif data["action"] in ("checkout", "base", "handoff"):
        try:
            result = request(data) if shutil.which("git") else {"runnerSetupError": "git"}
        except (ValueError, subprocess.CalledProcessError, sqlite3.OperationalError) as error:
            # Neither Git nor SQLite says in a stable way that the disk was full.
            is_full = not isinstance(error, ValueError) and free_space(root) < spare_space
            if isinstance(error, sqlite3.OperationalError) and not is_full:
                raise
            result = {"runnerSetupError": "storage" if is_full else "checkout"}
        except (PermissionError, NotADirectoryError):
            result = {"runnerSetupError": "storage"}
        except OSError as error:
            import errno
            if error.errno not in (errno.ENOSPC, errno.EDQUOT, errno.EROFS):
                raise
            result = {"runnerSetupError": "storage"}
    else:
        result = request(data)
    print(json.dumps(result))
