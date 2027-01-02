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
import stat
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
# The worker, its locks and its notes about programs stay here. Everything of a session is in its storage folder, and everything
# large that Octave installs is in the one of the current setting. Both are this one by default.
home = Path(__file__).resolve().parent
version = Path(__file__).stem
root = home
programs = home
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
CREATE TABLE IF NOT EXISTS agents(id TEXT PRIMARY KEY, session TEXT, runtime TEXT, state TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS session_tools(session TEXT PRIMARY KEY, paths TEXT NOT NULL);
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


def available(folder):
    """Every chosen folder has these records. Without them, its disk is not mounted, and what is there belongs to the disk below."""
    return folder == home or (folder / "worker.sqlite").is_file()


def own_storage():
    return [] if root == home else ["--storage", str(root)]


def journal(key, text):
    # Callers hold the writer lock so the provider and its MCP subprocess share one cursor.
    n, = db.execute("SELECT coalesce(max(sequence),0)+1 FROM events WHERE run=?", (key,)).fetchone()
    db.execute("INSERT INTO events VALUES(?,?,?)", (key, n, text))
    return n


def run_environment(session, source=None):
    """For the setup command and the agent of a session. Both find the tools of its project before those of the machine."""
    env = cache_environment(root / ("session-" + session), os.environ if source is None else source)
    return first_in_path(env, tool_paths(session))


def first_in_path(env, folders):
    return dict(env, PATH=":".join([*folders, env.get("PATH", "/usr/local/bin:/usr/bin:/bin")])) if folders else env


def cache_environment(folder, source):
    # Package caches fill a disk as well. Name each one, because all of XDG_CACHE_HOME would also hide
    # what the person has installed there, such as browsers. Octave never empties this folder.
    cache = root / "cache"
    cache.mkdir(exist_ok=True)
    places = {
        "npm_config_cache": "npm", "npm_config_store_dir": "pnpm", "pnpm_config_store_dir": "pnpm",
        "YARN_GLOBAL_FOLDER": "yarn-berry", "BUN_INSTALL_CACHE_DIR": "bun", "PIP_CACHE_DIR": "pip",
        "UV_CACHE_DIR": "uv", "POETRY_CACHE_DIR": "poetry", "GOMODCACHE": "go",
        # What a package compiles against, and what Electron downloads after its package.
        "npm_config_devdir": "node-gyp", "electron_config_cache": "electron",
    }
    # Later versions of Yarn use this for a cache that belongs to the repository.
    if not (Path(folder) / ".yarnrc.yml").exists():
        places["YARN_CACHE_FOLDER"] = "yarn"
    names = {name.lower() for name in places}
    env = {name: value for name, value in source.items() if name.lower() not in names}
    return dict(env, **{name: str(cache / place) for name, place in places.items()})


def private_place(session):
    """What only the sandbox of this session writes, besides its checkout. Short, because the path of a socket has at most 107 characters."""
    return root / "private" / hashlib.sha256(session.encode()).hexdigest()[:12]


# Claude Code and Codex both start the first bwrap in PATH for each command, and this takes its place. It gives the command its own
# /tmp and package caches, and hides the sockets of the machine and of other sessions. Only that makes it safe to allow sockets at
# all, because neither sandbox can tell one from another. So whatever it does not understand does not start.
sandbox_program = r"""
import json, os, stat, sys
real, own, private, cache, checkout, kept = json.loads(PLACES)
args = sys.argv[1:]
end = args.index("--") if "--" in args else len(args)
command = args[end + 1:]
# Both agents look first whether it works. These commands do nothing, and see nothing that matters.
if args in (["--version"], ["--help"]) or command in ([os.path.abspath(__file__), "--version"], ["/usr/bin/true"], ["/bin/true"]):
    os.execv(real, ["bwrap", *args])
start = next((at + 3 for at in range(end - 2) if args[at] in ("--ro-bind", "--bind") and args[at + 1:at + 3] == ["/", "/"]), None)
if start is None or "--unshare-net" not in args[:end]:
    sys.exit("Octave does not know this sandbox, so it did not start the command.")
inside = lambda path, folder: path == folder or path.startswith(folder + "/")
hidden = ["/run", "/tmp", private]
mounts = ["--tmpfs", "/run", "--ro-bind-try", "/run/current-system", "/run/current-system", "--bind", own + "/tmp", "/tmp"]
for folder in kept:
    if any(inside(folder, place) for place in hidden[:2]):
        mounts += ["--ro-bind", folder, folder]
mounts += ["--tmpfs", private, "--ro-bind", own, own, "--ro-bind", cache, own + "/shared", "--bind", own + "/cache", cache]
# The others, such as in a home folder. Abstract ones belong to the network of the machine, which the command does not have.
with open("/proc/net/unix", errors="surrogateescape") as sockets:
    paths = {line.rstrip("\n").split(None, 7)[7] for line in sockets if "/" in line and len(line.split(None, 7)) == 8}
for path in sorted({os.path.realpath(path) for path in paths if path.startswith("/")}):
    try:
        if not stat.S_ISSOCK(os.lstat(path).st_mode) or any(inside(path, folder) for folder in [*hidden, checkout]):
            continue
    except OSError:
        continue
    mounts += ["--ro-bind", "/dev/null", path]
# These name sockets that are hidden now. Chromium cannot make its own sandbox inside of another one.
for name in ("XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "SSH_AUTH_SOCK"):
    mounts += ["--unsetenv", name]
mounts += ["--setenv", "ELECTRON_DISABLE_SANDBOX", "1"]
# The proxy of Codex ends a whole command when one program in it asks for any address, also for its own port. It allows none, so
# programs get along without it as they always did, and find no network. Codex itself needs these names until the command starts.
if os.environ.get("CODEX_NETWORK_PROXY_ACTIVE") and "--" in command:
    at = end + 1 + command.index("--") + 1
    names = [name for name in os.environ if "proxy" in name.lower() and not name.startswith("CODEX_")]
    args[at:at] = ["/usr/bin/env", *(part for name in names for part in ("-u", name))]
# What the sandbox itself mounts comes after these, and counts.
os.execv(real, ["bwrap", *args[:start], *mounts, *args[start:]])
"""


def prepare_private(session):
    """Before an agent starts in an implementation. What its commands left in there stays from one message to the next."""
    place = private_place(session)
    real = shutil.which("bwrap")
    if not real:
        # Codex then brings its own. It works as before, without sockets.
        (place / "bin/bwrap").unlink(missing_ok=True)
        return
    cache = root / "cache"
    with open(root / "private-lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        for name in ("run", "tmp", "bin", "shared"):
            (place / name).mkdir(parents=True, exist_ok=True)
        cache.mkdir(exist_ok=True)
        separate(cache)
        if not (place / "cache").exists():
            delete_tree(place / "cache.new")
            fill_cache(cache, place / "cache.new", place / "shared")
            (place / "cache.new").rename(place / "cache")
        places = [str(path) for path in (real, place, place.parent, cache, root / ("session-" + session))] + [[str(path) for path in {root, home, programs, Path.home()}]]
        write_file(place / "bin/bwrap", ("#!" + sys.executable + " -I\n" + sandbox_program.replace("PLACES", repr(json.dumps(places)))).encode())
        (place / "bin/bwrap").chmod(0o500)


def is_private(session):
    return (private_place(session) / "bin/bwrap").exists()


def separate(cache):
    """
    Package managers link files of the cache into a checkout. An agent writes there, and would change the cache and every other
    checkout with it. So the cache gets a file of its own for each of them.
    """
    copy = root / "cache-copy"
    for folder, _, names in os.walk(cache):
        for name in names:
            path = Path(folder) / name
            try:
                status = path.lstat()
                if stat.S_ISREG(status.st_mode) and status.st_nlink > 1:
                    shutil.copy2(path, copy)
                    os.replace(copy, path)
            except FileNotFoundError:
                # A setup command of another session removed it meanwhile.
                continue


def fill_cache(cache, target, view):
    """
    What setup commands downloaded, so that the agent can install it again without a network. Large files that never change are only
    links to where its sandbox shows the shared cache. Others start empty, because their package managers write into what is there.
    """
    target.mkdir()
    fixed = re.compile(r"pnpm/[^/]+/files/|npm/_cacache/content-v2/|electron/|node-gyp/")
    for start in ("pnpm", "npm/_cacache", "electron", "node-gyp"):
        # A record names files, so it comes before them. Files that come later are then only unknown.
        for path in (cache / start).glob("*/*.db"):
            copy = target / path.relative_to(cache)
            copy.parent.mkdir(parents=True, exist_ok=True)
            source, result = sqlite3.connect(path), sqlite3.connect(copy)
            source.backup(result)
            source.close()
            result.close()
        for folder, _, names in os.walk(cache / start):
            place = target / Path(folder).relative_to(cache)
            place.mkdir(parents=True, exist_ok=True)
            for name in names:
                path = Path(folder) / name
                relative = str(path.relative_to(cache))
                if fixed.match(relative):
                    (place / name).symlink_to(view / relative)
                elif not re.search(r"\.db(-wal|-shm|-journal)?$", name):
                    try:
                        shutil.copy2(path, place / name, follow_symlinks=False)
                    except FileNotFoundError:
                        continue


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


def supervise(key, folder, launch):
    # The parent starts us inside its transaction. Wait for the commit before
    # touching the checkout. If SSH died and SQLite rolled back, do nothing.
    with db:
        db.execute("BEGIN IMMEDIATE")
        saved = db.execute("SELECT state,session,version FROM runs WHERE id=?", (key,)).fetchone()
        if saved != ("running", launch["session"], version):
            return
    state, child = run_process(key, folder, launch)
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
    try:
        shell = "/bin/bash" if launch.get("setup") and Path("/bin/bash").exists() else "/bin/sh"
        child = start_child(key, [shell, "-c", launch["command"]], cwd=folder,
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                 start_new_session=True, env=run_environment(launch["session"]))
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
                    append(text)
                    if not data:
                        selector.unregister(child.stdout)
                if not selector.get_map() and child.poll() is not None:
                    break
        if child.returncode == 0:
            state = "completed"
    except Exception as error:
        append(str(error))
        if child and child.poll() is None:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            child.wait()
    return state, child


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
            for table in ("handoff_files", "session_tools", "implementations", "worktrees"):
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
    delete_tree(private_place(session))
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
                try:
                    place.chmod(0o700)
                except PermissionError:
                    # It belongs to somebody else. The first error says more.
                    raise error[1] from None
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
    if db.execute("SELECT 1 FROM runs WHERE session=? AND state IN ('running','waiting')", (session,)).fetchone():
        return False
    return not any(agent_works(key, state) for key, state in db.execute(
        "SELECT id,state FROM agents WHERE session=? AND state IN ('starting','started')", (session,)).fetchall())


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


def serving_transport(process):
    # Octave keeps one connection open for everything it does here, also while it does nothing, and another Octave can have its own.
    # Their privileged end keeps its descriptors private, and does nothing but carry them. Its children can be inspected like all
    # others. Without a child it uses no files at all. Never exempt a connection with an unrelated session.
    try:
        if (process / "comm").read_text().strip() not in ("sshd", "sshd-session"):
            return False
        children = []
        for other in process.parent.iterdir():
            try:
                if other.name.isdigit() and f"PPid:\t{process.name}" in (other / "status").read_text().splitlines():
                    children.append((other / "cmdline").read_bytes().decode().split("\0")[:-1])
            except (FileNotFoundError, ProcessLookupError):
                continue
        return all(serves(command) for command in children)
    except (OSError, UnicodeError):
        return False


def serves(command):
    if len(command) == 2 or (len(command) == 3 and command[2] == "--serve"):
        worker = Path(command[1])
        return worker.suffix == ".py" and worker.resolve().parent == home
    program = next((index for index, part in enumerate(command) if part.endswith(".mjs")), 0)
    return (program > 0 and Path(command[program]).resolve().parent in program_folders() and Path(command[program]).name.startswith("runner-")
            and command[program + 1:program + 2] == ["serve"])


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
    if denied and not user_manager_pam(process) and not serving_transport(process):
        raise ProcessInspectionDenied
    return False


# Shorter than the time for which another worker waits for the records.
inspection_seconds = 3


def unused(folder):
    # The program of a session that starts or ends cannot be named for a moment, so nothing says whose it is. That passes soon.
    # Everything is checked again then, because its program can have started since.
    end = time.monotonic() + inspection_seconds
    while True:
        try:
            return unused_now(folder)
        except ProcessInspectionDenied:
            if time.monotonic() > end:
                raise
        time.sleep(0.1)


def unused_now(folder):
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
    for path in (*(folder / ("cli-" + agent) / "bin" / agent for folder in program_folders()), Path.home() / ".local/bin" / agent):
        if path.is_file() and os.access(path, os.X_OK):
            return str(path)
    return shutil.which(agent)


@contextmanager
def install_lock(agent, wait=True):
    with open(home / ("install-" + agent), "a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
        except BlockingIOError:
            yield False
            return
        yield True


def install_agent(agent):
    # One installer per agent. A disconnected installer cannot expose partial files.
    with install_lock(agent):
        if executable(agent):
            return None
        if not shutil.which("npm"):
            return "needs-npm"
        try:
            remember_programs()
            with staging("cli-" + agent) as stage:
                prefix = stage / "new"
                # The agents themselves are optional packages, and the person can have turned those off.
                args = ["npm", "install", "--cache", str(stage / "cache"), "--no-audit", "--no-fund", "--include=optional", "--prefix", str(prefix), "-g"]
                if agent == "codex":
                    args.append("--ignore-scripts")
                for command in [args + [packages[agent]], [str(prefix / "bin" / agent), "--version"]]:
                    result = subprocess.run(command, cwd=stage, stdin=subprocess.DEVNULL,
                                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=150)
                    if result.returncode:
                        return "install-failed"
                prefix.rename(programs / ("cli-" + agent))
        except OSError:
            return "install-failed"
    return None


def bring_agents():
    """Copies what Octave installed for an earlier setting. The old copy goes once that one works and nobody runs the old one."""
    for agent in packages:
        name = "cli-" + agent
        with install_lock(agent, wait=False) as free:
            if not free:
                continue
            try:
                folders = [folder for folder in program_folders() if available(folder)]
                for folder in folders:
                    try:
                        delete_tree(folder / ("installing-" + name))
                    except OSError:
                        continue
                old = [folder / name for folder in folders if folder != programs and (folder / name).is_dir()]
                problem = provide_agent(agent, old) if old else None
                for path in old:
                    settle(path, problem or retire(path))
                for path in (folder / ("removing-" + name) for folder in folders):
                    if path.exists() or path.is_symlink():
                        settle(path, retire(path))
            except OSError:
                # Nothing waits for this. The next start tries again.
                continue


def provide_agent(agent, sources):
    """Returns what is in the way of a working copy in the current folder."""
    target = programs / ("cli-" + agent)
    if not failure_of([str(target / "bin" / agent), "--version"], programs):
        return None
    said = ""
    for source in sources:
        try:
            said = copy_agent(agent, source, target)
        except shutil.Error:
            said = "Some files could not be copied"
        except OSError as error:
            said = error.strerror or type(error).__name__
        if not said:
            return None
    return "copy", said


def copy_agent(agent, source, target):
    needed = size_of(source) + 100 * spare_space
    if free_space(programs) < needed:
        return room(needed)
    remember_programs()
    with staging("cli-" + agent) as stage:
        new = stage / "new"
        shutil.copytree(source, new, symlinks=True)
        cli = new / "bin" / agent
        if new not in cli.resolve().parents:
            return "It leads to the old folder"
        problem = failure_of([str(cli), "--version"], stage)
        if problem:
            return "The copy does not run: " + problem
        if target.exists() and retire(target):
            return "The damaged copy in the new folder could not be replaced"
        new.rename(target)
    return ""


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
    if not available(programs):
        return "storage-missing"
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


class FileRefused(Exception):
    """Its text is the reason, as one word that Octave explains."""


def readable_places(session):
    """Where a person may look: only the folders of this session. The one in which its agent works comes first."""
    if not db.execute("SELECT 1 FROM worktrees WHERE session=?", (session,)).fetchone():
        raise FileRefused("no-checkout")
    writing = db.execute("SELECT 1 FROM implementations WHERE session=?", (session,)).fetchone()
    places = places_of(session)
    found = [places[name] for name in (["session"] if writing else ["brainstorm", "session"])
             if places[name].is_dir() and not places[name].is_symlink()]
    if not found:
        raise FileRefused("no-checkout")
    return found


def holder(places, full):
    """The place that has this path, and the path from there. It can name the storage folder as it was chosen, or as the disk has it."""
    for place in places:
        for top in (str(place), os.path.realpath(place)):
            if full == top or full.startswith(top + "/"):
                return place, full[len(top):].strip("/")
    return None


def is_there(hit):
    try:
        os.lstat(os.path.join(str(hit[0]), hit[1]))
    except (FileNotFoundError, NotADirectoryError):
        return False
    except OSError:
        pass
    return True


def named_file(data, places):
    """What a path in a message means. `names` has those of the project, because an agent can begin a path with one."""
    written = data["path"]
    if written == "~" or written.startswith("~/"):
        written = str(Path.home()) + written[1:]
    if written.startswith("/"):
        full = "/" + os.path.normpath(written).lstrip("/")
        hit = holder(places, full) or holder(places, os.path.realpath(full))
        if not hit:
            raise FileRefused("outside")
        return hit
    if os.path.normpath(written) == ".":
        return places[0], ""

    def below(tops, name):
        hits = [holder(places, os.path.normpath(os.path.join(str(top), name))) for top in tops]
        return list(dict.fromkeys(hit for hit in hits if hit))

    hits = below(places, written)
    if not hits:
        raise FileRefused("outside")
    found = [hit for hit in hits if is_there(hit)]
    if not found and not written.startswith("./"):
        for name in data.get("names", []):
            if written == name or written.startswith(name + "/"):
                found += [hit for hit in below(places[-1:], written[len(name) + 1:] or ".") if is_there(hit)]
    if len(set(found)) > 1:
        raise FileRefused("ambiguous")
    if not found:
        raise FileRefused("missing")
    return found[0]


@contextmanager
def opened_file(data):
    """
    Opens a file or a folder for reading. A link counts as what it leads to, and only within the same session. From there on every
    folder is opened from the one before without links, so nothing that changes meanwhile leads elsewhere.
    """
    import errno
    session = identifier(data["session"])
    places = readable_places(session)
    place, name = named_file(data, places)
    real = os.path.realpath(os.path.join(str(place), name))
    hit = holder(places, real)
    if not hit or ".git" in (name + "/" + hit[1]).lower().split("/"):
        raise FileRefused("outside")
    handle = None
    try:
        handle = os.open(os.path.realpath(hit[0]), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        for part in hit[1].split("/") if hit[1] else []:
            kind = os.stat(part, dir_fd=handle, follow_symlinks=False).st_mode
            if stat.S_ISLNK(kind):
                raise FileRefused("changing")
            if not stat.S_ISDIR(kind) and not stat.S_ISREG(kind):
                raise FileRefused("special-file")
            # A pipe that takes its place now must not make this wait forever.
            inner = os.open(part, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=handle)
            os.close(handle)
            handle = inner
        info = os.fstat(handle)
        # The agent of a discussion writes there, and a second name could belong to a file of another session.
        if stat.S_ISREG(info.st_mode) and info.st_nlink != 1 and hit[0] == places_of(session)["brainstorm"]:
            raise FileRefused("outside")
        yield handle, info, os.path.join(str(place), name) if name else str(place)
    except (FileNotFoundError, NotADirectoryError):
        raise FileRefused("missing") from None
    except PermissionError:
        raise FileRefused("no-permission") from None
    except OSError as error:
        if error.errno != errno.ELOOP:
            raise
        raise FileRefused("changing") from None
    finally:
        if handle is not None:
            os.close(handle)


def version_of(info):
    return "%d:%d:%d:%d" % (info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def look(data):
    """Where a path leads, what is directly in a folder, a piece of a file, or all of it up to a limit. Reads and never changes anything."""
    with opened_file(data) as (handle, info, path):
        is_folder = stat.S_ISDIR(info.st_mode)
        if data["look"] == "place":
            return {"kind": "folder" if is_folder else "file", "path": path, "home": str(Path.home())}
        if data["look"] == "folder":
            if not is_folder:
                raise FileRefused("missing")
            return folder_entries(handle, path, readable_places(data["session"]), data["limit"])
        if is_folder:
            raise FileRefused("folder")
        size = info.st_size
        version = version_of(info)
        if data.get("version", version) != version:
            raise FileRefused("changing")
        if data["look"] == "part":
            return {"size": size, "version": version, "bytes": base64.b64encode(os.pread(handle, data["limit"], data["offset"])).decode()}
        answer = {"size": size, "version": version, "head": base64.b64encode(os.pread(handle, 16, 0)).decode()}
        if size <= data["limit"]:
            with os.fdopen(os.dup(handle), "rb") as file:
                body = file.read(size)
            if "version" in data and version_of(os.fstat(handle)) != version:
                raise FileRefused("changing")
            answer.update(size=len(body), bytes=base64.b64encode(body).decode())
        return answer


def folder_entries(handle, path, places, limit):
    files, folders = [], []
    with os.scandir(handle) as entries:
        for entry in entries:
            if entry.name in (".git", ".DS_Store"):
                continue
            is_folder = entry.is_dir(follow_symlinks=False)
            if entry.is_symlink():
                target = os.path.realpath(os.path.join(path, entry.name))
                is_folder = holder(places, target) is not None and os.path.isdir(target)
            (folders if is_folder else files).append(entry.name)
    shown = sorted(folders)[:limit]
    room = limit - len(shown)
    return {"files": sorted(files)[:room], "folders": shown, "omitted": len(files) + len(folders) - len(shown) - min(len(files), room)}


def send_file(data):
    """One line about the file, all of its bytes, and a line that says whether they are what the file has."""
    out = sys.stdout.buffer

    def say(value):
        out.write(json.dumps(value).encode() + b"\n")
        out.flush()

    try:
        with opened_file(data) as (handle, info, _), os.fdopen(os.dup(handle), "rb") as file:
            if stat.S_ISDIR(info.st_mode):
                raise FileRefused("folder")
            say({"size": info.st_size})
            digest = hashlib.sha256()
            left = info.st_size
            while left:
                # A file that got shorter is filled up, so that the last line still arrives and refuses it.
                chunk = file.read(min(left, 1024 * 1024)) or bytes(min(left, 1024 * 1024))
                digest.update(chunk)
                out.write(chunk)
                left -= len(chunk)
            after = os.fstat(handle)
            same = (after.st_size, after.st_mtime_ns, after.st_ctime_ns) == (info.st_size, info.st_mtime_ns, info.st_ctime_ns)
            say({"digest": digest.hexdigest()} if same else {"problem": "changing"})
    except FileRefused as refusal:
        say({"problem": str(refusal)})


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


# Agents run in a program of Octave, which is the same one as on the Mac. It needs its own version of Node and of the adapters.
# Each version has a folder of its own that never changes, so an update leaves every agent that works alone:
# node-<version>, adapters-<digest> and runner-<digest>.mjs in the folder of the current setting.
runtime_names = re.compile(r"(node|adapters|runner)-[a-zA-Z0-9.]{1,80}")
adapters_cache = "adapters-cache"
# In a folder of adapters whose agents ran once. Without it, nobody knows whether they are complete.
complete_mark = ".octave-complete"


class RuntimeProblem(Exception):
    def __init__(self, problem, detail=""):
        super().__init__(problem)
        self.problem = problem
        self.detail = detail


def remember_programs():
    """Another setting can come later, and somebody has to find what is in this folder then."""
    notes = home / "program-folders"
    note = notes / hashlib.sha256(str(programs).encode()).hexdigest()
    if programs != home and not note.exists():
        notes.mkdir(exist_ok=True)
        write_file(note, str(programs).encode())


def program_folders():
    """Everywhere that Octave installed something, with the current folder first."""
    notes = home / "program-folders"
    known = [Path(note.read_text()) for note in notes.iterdir() if re.fullmatch("[a-f0-9]{64}", note.name)] if notes.exists() else []
    return list(dict.fromkeys([programs, home, *known]))


def runtime_paths(manifest, folder):
    names = {"node": "node-" + manifest["node"]["version"], "adapters": "adapters-" + manifest["adapters"],
             "runner": "runner-" + manifest["runner"] + ".mjs"}
    if not all(runtime_names.fullmatch(name) for name in names.values()):
        raise ValueError("Invalid runtime")
    return {part: folder / name for part, name in names.items()}


def recorded_paths(record):
    # A run from before the programs had a folder of their own used the one of the worker.
    return {part: Path(path) for part, path in record["paths"].items()} if "paths" in record else runtime_paths(record, home)


def copies_of(adapters):
    """An agent can work with an incomplete copy, so a new one gets another name."""
    return [path for path in (adapters, *sorted(adapters.parent.glob(adapters.name + ".*"))) if path.exists()]


def is_complete(adapters):
    try:
        sizes = json.loads((adapters / complete_mark).read_text())
        return bool(sizes) and all((adapters / name).stat().st_size == size for name, size in sizes.items())
    except (OSError, ValueError):
        return False


def installed_runtime(manifest):
    """None when something is missing. Never installs or checks anything."""
    paths = runtime_paths(manifest, programs)
    paths["adapters"] = next(filter(is_complete, copies_of(paths["adapters"])), None)
    return paths if paths["adapters"] and paths["node"].exists() and paths["runner"].exists() else None


def usable_runtime(record, manifest):
    """
    The programs of a run, or others when those were removed after it ended. All of them read the same journal, and its adapters go
    along each time, because a lost connection can come before the journal knows about others.
    """
    recorded = recorded_paths(record)
    if all(path.exists() for path in recorded.values()):
        return recorded
    others = installed_runtime(manifest) if manifest else None
    for folder in program_folders() if not others else ():
        found = {"node": sorted(folder.glob("node-*")), "runner": sorted(folder.glob("runner-*.mjs")),
                 "adapters": [path for path in sorted(folder.glob("adapters-*")) if is_complete(path)]}
        if all(found.values()):
            others = {part: paths[-1] for part, paths in found.items()}
            break
    if not others:
        raise ValueError("No program for this run")
    return others


@contextmanager
def runtime_lock(exclusive=True, wait=True):
    with open(home / "runtime-lock", "a") as lock:
        try:
            fcntl.flock(lock, (fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH) | (0 if wait else fcntl.LOCK_NB))
        except BlockingIOError:
            yield False
            return
        yield True


def machine():
    import platform
    arch = {"x86_64": "x64", "amd64": "x64", "aarch64": "arm64", "arm64": "arm64"}.get(platform.machine().lower())
    if sys.platform != "linux" or not arch:
        raise RuntimeProblem("unsupported", platform.system() + " on " + platform.machine())
    # Node is built for the C library of most distributions, and says nothing useful with another one.
    library, release = platform.libc_ver()
    if library != "glibc" or tuple(int(n) for n in release.split(".")[:2]) < (2, 28):
        raise RuntimeProblem("unsupported", "Needs glibc 2.28 or later")
    return arch


def ensure_runtime(data):
    """Installs what is missing. Returns the names of files that only the Mac has, and None when everything is here."""
    import errno
    if not available(programs):
        raise RuntimeProblem("not-mounted", str(programs))
    arch = machine()
    try:
        with runtime_lock():
            remember_programs()
            wanted = install_missing(data["runtime"], data.get("files", {}), arch)
            if wanted:
                return wanted
            # Only now. Until everything new is there, what was there before may still be needed.
            remove_runtimes(installed_runtime(data["runtime"]).values())
        bring_agents()
    except OSError as error:
        if error.errno in (errno.ENOSPC, errno.EDQUOT):
            raise RuntimeProblem("full", room()) from None
        if error.errno in (errno.EACCES, errno.EPERM, errno.EROFS):
            raise RuntimeProblem("not-writable") from None
        raise
    return None


def install_missing(manifest, files, arch):
    paths = runtime_paths(manifest, programs)
    copies = copies_of(paths["adapters"])
    # One from before there was a mark can be complete as well. That takes a second, and a download takes minutes.
    has_adapters = any(is_complete(copy) for copy in copies) or (
        paths["node"].exists() and any(not missing_agents(copy, paths["node"], arch) for copy in copies))
    wanted = [name for name, is_here in (("lock", has_adapters), ("patches", has_adapters), ("runner", paths["runner"].exists())) if not is_here and name not in files]
    if wanted:
        return wanted
    if not has_adapters:
        # Nothing can go on with these, and their space may be needed.
        used = agent_programs(forget=True)
        for copy in copies:
            if copy not in used and paths["node"].exists():
                settle(copy, retire(copy))
    needed = sum(manifest.get("space", {}).get(part, 0) for part, is_here in (("node", paths["node"].exists()), ("adapters", has_adapters)) if not is_here)
    if free_space(programs) < needed:
        raise RuntimeProblem("full", room(needed))
    if not paths["runner"].exists():
        source = files["runner"].encode()
        if hashlib.sha256(source).hexdigest() != manifest["runner"]:
            raise ValueError("Incomplete runner")
        write_file(paths["runner"], source)
    if not paths["node"].exists():
        install_node(manifest["node"], arch, paths["node"])
    # Without Node, nobody could tell before whether these are complete.
    if not has_adapters and all(missing_agents(copy, paths["node"], arch) for copy in copies_of(paths["adapters"])):
        if hashlib.sha256((files["lock"] + "\0" + files["patches"]).encode()).hexdigest() != manifest["adapters"]:
            raise ValueError("Incomplete lock file or patches")
        target = paths["adapters"]
        number = 1
        while target.exists():
            number += 1
            target = paths["adapters"].with_name(paths["adapters"].name + "." + str(number))
        install_adapters(files["lock"], files["patches"], arch, paths["node"], target)
    return None


def room(needed=0):
    """How full the disk is, in words for the person."""
    folder = home if free_space(home) < spare_space else programs
    name = "~/" + str(folder.relative_to(Path.home())) if Path.home() in folder.parents else str(folder)
    text = name + " has " + str(free_space(folder) // 1000000) + " MB free"
    return text + " and needs about " + str(needed // 1000000) + " MB" if needed else text


def write_file(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        file.write(content)
        file.flush()
        os.fsync(file.fileno())
    os.replace(file.name, path)


@contextmanager
def staging(name):
    # Whatever an interrupted installation left is of no use.
    stage = programs / ("installing-" + name)
    delete_tree(stage)
    stage.mkdir()
    try:
        yield stage
    finally:
        delete_tree(stage)


def download(site, address, digest, archive):
    import http.client
    import urllib.error
    import urllib.request
    found = hashlib.sha256()
    try:
        with urllib.request.urlopen(address, timeout=30) as response, open(archive, "wb") as file:
            for chunk in iter(lambda: response.read(1024 * 1024), b""):
                found.update(chunk)
                file.write(chunk)
    except urllib.error.URLError as error:
        raise RuntimeProblem("no-download", site + ": " + str(error.reason)[:200]) from None
    except (TimeoutError, ConnectionError, http.client.HTTPException) as error:
        raise RuntimeProblem("no-download", site + ": " + type(error).__name__) from None
    if found.hexdigest() != digest:
        raise RuntimeProblem("no-download", site + " sent an incomplete or changed file")


def install_node(wanted, arch, target):
    import tarfile
    name = "node-v" + wanted["version"] + "-linux-" + arch
    with staging("node") as stage:
        archive = stage / "archive"
        download("nodejs.org", wanted.get("from", "https://nodejs.org/dist") + "/v" + wanted["version"] + "/" + name + ".tar.gz",
                 wanted["sha256"][arch], archive)
        # Only what is needed, and nothing that could lead out of the folder.
        root_name = name + "/"
        with tarfile.open(archive) as tar:
            for member in tar:
                inside = member.name[len(root_name):] if member.name.startswith(root_name) else ""
                if not member.isfile() or ".." in inside.split("/") or not (inside == "bin/node" or inside == "LICENSE" or inside.startswith("lib/node_modules/npm/")):
                    continue
                path = stage / "new" / inside
                path.parent.mkdir(parents=True, exist_ok=True)
                with tar.extractfile(member) as source, open(path, "wb") as file:
                    shutil.copyfileobj(source, file)
                path.chmod(0o700 if member.mode & 0o100 else 0o600)
        check = subprocess.run([str(stage / "new/bin/node"), "--version"], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if check.stdout.decode().strip() != "v" + wanted["version"]:
            raise RuntimeProblem("unsupported", "Node does not run here: " + check.stderr.decode(errors="replace").strip()[:200])
        (stage / "new").rename(target)


# The adapters start these. npm counts them as optional, because each system has its own.
agent_packages = {"Claude Code": ("@anthropic-ai/claude-agent-sdk", "claude"), "Codex": ("@openai/codex", "vendor/*/bin/codex")}


def require_agents(lock, arch):
    """
    npm leaves out an optional package that it cannot install, or that a setting of the person excludes, and still reports success.
    For a required one it fails, and says why.
    """
    for name, _ in agent_packages.values():
        build = name + "-linux-" + arch
        lock["packages"][""]["dependencies"][build] = lock["packages"]["node_modules/" + name]["optionalDependencies"][build]
        lock["packages"]["node_modules/" + build].pop("optional", None)


def missing_agents(adapters, node, arch):
    """Runs both agents once. Marks the folder as complete, or returns what is wrong with it."""
    problems = []
    sizes = {}
    for agent, (name, place) in agent_packages.items():
        modules = adapters / "node_modules"
        found = sorted((modules / (name + "-linux-" + arch)).glob(place))
        if not found:
            problems.append(agent + " for linux-" + arch + " is missing")
            continue
        # As the adapter starts it.
        command = [str(found[0])] if agent == "Claude Code" else [str(node / "bin/node"), str(modules / name / "bin/codex.js")]
        problem = failure_of([*command, "--version"], adapters)
        if problem:
            problems.append(agent + " does not run: " + problem)
        else:
            sizes[str(found[0].relative_to(adapters))] = found[0].stat().st_size
    if not problems:
        write_file(adapters / complete_mark, json.dumps(sizes).encode())
    return problems


def failure_of(command, folder, env=None):
    try:
        result = subprocess.run(command, cwd=folder, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=60)
    except subprocess.TimeoutExpired:
        return "no answer within a minute"
    except OSError as error:
        return error.strerror or type(error).__name__
    if result.returncode < 0:
        return "ended by signal " + str(-result.returncode)
    lines = [line.strip() for line in result.stderr.decode(errors="replace").splitlines() if line.strip()]
    said = next((line for line in lines if "rror" in line), lines[-1] if lines else "")
    return (said[:200] or "exit code " + str(result.returncode)) if result.returncode else ""


def patch_adapters(folder, patches):
    """Changes the adapters as pnpm does on the Mac. Only the exact result counts. Anything else ends the run with
    a setup problem, because an unknown error looks like a lost connection, and Octave would install everything again and again."""
    for name, patch in json.loads(patches).items():
        package, _, wanted = name.rpartition("@")
        place = folder / "node_modules" / package
        if json.loads((place / "package.json").read_text())["version"] != wanted:
            raise RuntimeProblem("unsupported", "The patch is for another version of " + package)
        # Git writes down the content of each file before and after.
        changes = re.findall(r"^diff --git a/.* b/(.*)\nindex [0-9a-f]{40}\.\.([0-9a-f]{40})", patch, re.M)
        if not changes or len(changes) != len(re.findall("^diff --git ", patch, re.M)):
            raise RuntimeProblem("unsupported", "The patch does not name the result for " + package)
        # A repository around this folder, or settings of the person, would change what Git does.
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": os.devnull, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CEILING_DIRECTORIES": str(place.parent)}
        try:
            git(place, "apply", "-", content=patch.encode(), env=env)
        except subprocess.CalledProcessError:
            if min(free_space(home), free_space(programs)) < spare_space:
                raise RuntimeProblem("full", room()) from None
            raise RuntimeProblem("unsupported", "The patch does not fit " + package) from None
        for file, digest in changes:
            content = (place / file).read_bytes()
            if hashlib.sha1(b"blob %d\0" % len(content) + content).hexdigest() != digest:
                raise RuntimeProblem("unsupported", "The patch does not fit " + package)


def install_adapters(lock, patches, arch, node, target):
    with staging("adapters") as stage:
        new = stage / "new"
        new.mkdir()
        wanted = json.loads(lock)
        require_agents(wanted, arch)
        (new / "package.json").write_text(json.dumps({"private": True, "dependencies": wanted["packages"][""]["dependencies"]}))
        (new / "package-lock.json").write_text(json.dumps(wanted))
        # What was downloaded before an interruption stays here for the next try.
        cache = programs / adapters_cache
        env = {name: value for name, value in os.environ.items() if not name.lower().startswith("npm_config_")}
        env["PATH"] = str(node / "bin") + ":" + env.get("PATH", "/usr/bin:/bin")
        # The person can have named a registry of their own, and that is the one that works here.
        result = subprocess.run([str(node / "bin/node"), str(node / "lib/node_modules/npm/bin/npm-cli.js"), "ci", "--ignore-scripts", "--no-audit",
                                 "--no-fund", "--no-update-notifier", "--include=optional", "--cache", str(cache)], cwd=new, env=env,
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        if result.returncode:
            text = result.stderr.decode(errors="replace")
            code = re.search(r"npm (?:error|ERR!) code (\w+)", text)
            if "ENOSPC" in text or "EDQUOT" in text:
                # npm has deleted what it unpacked. The rest is of less use than its space.
                free = room()
                delete_tree(cache)
                raise RuntimeProblem("full", free)
            missing = [agent for agent, (name, _) in agent_packages.items() if name + "-linux-" + arch in text or name + "/-/" in text]
            raise RuntimeProblem("no-download", " and ".join(missing) + (" from " if missing else "") + "npm: " + (code[1] if code else "failed"))
        # Only complete adapters get their name, so none ever runs without its patch.
        patch_adapters(new, patches)
        problems = missing_agents(new, node, arch)
        if problems:
            raise RuntimeProblem("incomplete", "; ".join(problems))
        new.rename(target)
        delete_tree(cache)


# The Node and the package manager that a repository asks for come from mise, apart from everything that the machine or Octave itself
# uses. This folder is in the one of the current setting, and Octave only adds to it:
# mise-<version>   the program itself
# data, state      what mise installed, and what it knows about that
# ready            one file for each tool that was installed and ran once
# cache, downloads what mise looked up, and what it is installing at the moment
# A package manager comes before Node, because Node brings an npm of its own.
project_tools = ("pnpm", "yarn", "npm", "bun", "node")
tool_seconds = 600


class ToolProblem(Exception):
    """Keeps the agent from its tools, until the person tries again or goes on without this one. Only the same thing has the same key."""
    def __init__(self, name, version, problem, detail, key=None):
        super().__init__(problem)
        self.told = {"key": key or name + "@" + version, "name": name, "version": version, "problem": problem, "detail": detail[:300]}


def tool_paths(session):
    row = db.execute("SELECT paths FROM session_tools WHERE session=?", (session,)).fetchone()
    return json.loads(row[0]) if row else []


def prepare_tools(data):
    """
    Installs what is missing of the tools that the checkout asks for, and keeps them for the setup command and the agent. `without`
    has the keys of those that the person goes on without. Changes nothing for the session when one of the others is not there.
    """
    session = identifier(data["session"])
    folder = root / ("session-" + session)
    if not folder.is_dir() or not db.execute("SELECT 1 FROM implementations WHERE session=?", (session,)).fetchone():
        raise ValueError("Missing implementation")
    try:
        if not available(programs):
            raise RuntimeProblem("not-mounted", str(programs))
        arch = machine()
    except RuntimeProblem as error:
        # No agent can start here either.
        return {"problem": error.problem, "detail": error.detail}
    without = set(data.get("without", []))
    wanted = data["runtime"]["mise"]
    tools, skipped, failed, paths, entries = [], [], [], {}, {}

    @contextmanager
    def noted():
        try:
            yield
        except ToolProblem as error:
            (skipped if error.told["key"] in without else failed).append(error.told)

    if may_name_versions(folder):
        with noted():
            if "mise" in without:
                raise ToolProblem("mise", wanted["version"], "skipped", "", "mise")
            mise = ensure_mise(wanted, arch)
            entries, problems = read_versions(mise, folder)
            for problem in problems:
                with noted():
                    raise problem
    # Node first, because npm and Yarn need it to run.
    for name in reversed(project_tools):
        if name in ("npm", "yarn") and any(one["name"] == "node" for one in failed):
            continue
        for entry in entries.get(name, []):
            with noted():
                asked = entry["requested_version"]
                if name + "@" + asked in without:
                    raise ToolProblem(name, asked, "skipped", "")
                paths.setdefault(name, []).extend(ensure_tool(mise, name, entry, paths.get("node", [])))
                tools.append({"name": name, "version": entry["version"], "source": source_name(folder, entry)})
    if failed:
        return {"failed": failed}
    with db:
        db.execute("INSERT OR REPLACE INTO session_tools VALUES(?,?)", (session, json.dumps([path for name in project_tools for path in paths.get(name, [])])))
    return {"tools": tools, "skipped": [{"name": one["name"], "version": one["version"]} for one in skipped], "machineNode": machine_node()}


def machine_node():
    try:
        result = subprocess.run(["node", "--version"], cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20)
        return result.stdout.decode(errors="replace").strip().lstrip("v")[:40] or None
    except (OSError, subprocess.SubprocessError):
        return None


def may_name_versions(folder):
    """Without one of these, mise has nothing to read, and does not have to be downloaded for that. It decides about everything else."""
    for entry in folder.iterdir():
        if "mise" in entry.name or re.fullmatch(r"\.(.+-versions?|config|nvmrc|yvmrc)", entry.name):
            return True
    try:
        return any(word in (folder / "package.json").read_bytes() for word in (b"packageManager", b"devEngines"))
    except OSError:
        return False


def source_name(folder, entry):
    source = entry.get("source") or {}
    path = Path(source.get("path", ""))
    return str(path.relative_to(folder)) if folder in path.parents else str(source.get("type", "mise"))


@contextmanager
def tools_lock():
    # Whoever needs the same tool waits here, and then finds it complete.
    with open(home / "tools-lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


@contextmanager
def explained(name, version, key=None):
    """Turns what keeps something from being installed into words for the person."""
    import errno
    try:
        yield
    except RuntimeProblem as error:
        raise ToolProblem(name, version, error.problem, error.detail, key) from None
    except subprocess.TimeoutExpired:
        raise ToolProblem(name, version, "no-download", "It was not done after " + str(tool_seconds // 60) + " minutes", key) from None
    except OSError as error:
        is_full = error.errno in (errno.ENOSPC, errno.EDQUOT)
        is_closed = error.errno in (errno.EACCES, errno.EPERM, errno.EROFS)
        raise ToolProblem(name, version, "full" if is_full else "not-writable" if is_closed else "failed",
                          room() if is_full else error.strerror or type(error).__name__, key) from None
    except subprocess.SubprocessError as error:
        raise ToolProblem(name, version, "failed", type(error).__name__, key) from None


def ensure_mise(wanted, arch):
    import tarfile
    version = wanted["version"]
    if not re.fullmatch(r"[0-9.]{1,40}", version):
        raise ValueError("Invalid version")
    place = programs / "tools"
    target = place / ("mise-" + version)
    if target.exists():
        return target
    with explained("mise", version, "mise"), tools_lock():
        if target.exists():
            return target
        remember_programs()
        if free_space(programs) < wanted.get("space", 0):
            raise RuntimeProblem("full", room(wanted["space"]))
        place.mkdir(exist_ok=True)
        with staging("mise") as stage:
            name = "mise-v" + version + "-linux-" + arch + ".tar.gz"
            download("github.com", wanted.get("from", "https://github.com/jdx/mise/releases/download") + "/v" + version + "/" + name, wanted["sha256"][arch], stage / "archive")
            # One program is all that is needed of it.
            with tarfile.open(stage / "archive") as tar, tar.extractfile("mise/bin/mise") as source, open(stage / "mise", "wb") as file:
                shutil.copyfileobj(source, file)
            (stage / "mise").chmod(0o700)
            problem = failure_of([str(stage / "mise"), "--version"], stage, mise_environment())
            if problem:
                raise RuntimeProblem("failed", problem)
            (stage / "mise").rename(target)
        for old in place.glob("mise-*"):
            if old != target:
                old.unlink()
    return target


def mise_environment(cache="cache"):
    """Settings of the person for their own mise do not count here, and nothing of it changes. Nor does it run anything of a project."""
    place = programs / "tools"
    env = {name: value for name, value in os.environ.items() if not name.upper().startswith(("MISE_", "__MISE_"))}
    settings = {
        "SAFE": "1", "DATA_DIR": place / "data", "STATE_DIR": place / "state", "CACHE_DIR": place / cache, "CONFIG_DIR": place / "config",
        "SYSTEM_CONFIG_DIR": place / "config", "IDIOMATIC_VERSION_FILE_ENABLE_TOOLS": ",".join(project_tools),
        # Only the checkout counts, and nothing around it.
        "CEILING_PATHS": root,
        # Compiling takes an hour, and needs what most machines do not have.
        "NODE_COMPILE": "0", "ALL_COMPILE": "0",
    }
    # Parts of it only know these.
    folders = {"XDG_CACHE_HOME": place / cache, "XDG_STATE_HOME": place / "state", "XDG_DATA_HOME": place / "data", "XDG_CONFIG_HOME": place / "config",
               "npm_config_cache": place / cache / "npm"}
    return dict(env, NO_COLOR="1", **{name: str(value) for name, value in folders.items()}, **{"MISE_" + name: str(value) for name, value in settings.items()})


def read_versions(mise, folder):
    """What the checkout asks for, by tool, and the problems with single tools."""
    def unreadable(text):
        # Another content is another question.
        return ToolProblem("", "", "unreadable", text, "files-" + hashlib.sha256(text.encode()).hexdigest())
    try:
        result = subprocess.run([str(mise), "ls", "--current", "--json"], cwd=folder, env=mise_environment(), stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
    except subprocess.TimeoutExpired:
        raise unreadable("mise gave no answer within two minutes") from None
    lines = [plain(line, folder) for line in result.stderr.decode(errors="replace").splitlines()]
    if result.returncode:
        said = [re.sub(r"^(mise )?(ERROR|error(\[.*?\])?:?)\s*", "", line) for line in lines if line and not re.search("Run with --verbose|^(mise ERROR )?Version: ", line)]
        raise unreadable(". ".join(said[:2]) or "mise ended with exit code " + str(result.returncode))
    # It leaves out a range that it cannot look up, and still reports success.
    problems = []
    for line in lines:
        if "Failed to resolve" in line:
            match = re.search(r"list for (\S+): \[.*?\] \S+?@(\S+?): (.*)", line)
            if match and match[1] not in project_tools:
                continue
            problems.append(ToolProblem(match[1], match[2], "no-download", match[3]) if match else unreadable(line))
    return json.loads(result.stdout), problems


def plain(line, folder):
    for path in (folder, programs, Path.home()):
        for form in (str(path), "~/" + str(path.relative_to(Path.home())) if Path.home() in path.parents else None):
            line = line.replace(form + "/", "") if form else line
    return line.strip()


def ensure_tool(mise, name, entry, node):
    """Returns the folders with its programs. An installation that was interrupted never counts."""
    version = entry["version"]
    if not re.fullmatch(r"[0-9a-zA-Z][0-9a-zA-Z.+_-]{0,80}", version):
        raise ToolProblem(name, entry["requested_version"], "failed", "Octave only installs published versions")
    place = programs / "tools"
    note = place / "ready" / (name + "-" + version)
    paths = ready_paths(note)
    if paths:
        return paths
    with explained(name, entry["requested_version"]), tools_lock():
        paths = ready_paths(note)
        if paths:
            return paths
        for folder in (note.parent, place / "empty"):
            folder.mkdir(exist_ok=True)
        try:
            paths = install_tool(mise, name, name + "@" + version, node)
        except RuntimeProblem as error:
            # The one that brings its own Node needs a library that small machines do not have, and not each version has it.
            if name != "pnpm" or error.problem not in ("failed", "unknown-version"):
                raise
            try:
                paths = install_tool(mise, name, "npm:pnpm@" + version, node)
            except RuntimeProblem:
                raise error from None
        write_file(note, json.dumps(paths).encode())
        return paths


def install_tool(mise, name, tool, node):
    # In an empty folder, so that nothing of a repository takes part. `--force` takes the place of what is there and not ready.
    place = programs / "tools"
    env = mise_environment("downloads")
    env["PATH"] = ":".join([*node, env.get("PATH", "/usr/local/bin:/usr/bin:/bin")])
    try:
        result = subprocess.run([str(mise), "install", "--force", tool], cwd=place / "empty", env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=tool_seconds)
        if result.returncode:
            raise install_problem(result.stderr.decode(errors="replace"))
        paths = subprocess.run([str(mise), "bin-paths", tool], cwd=place / "empty", env=env, stdin=subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60, check=True).stdout.decode().splitlines()
    finally:
        # What was downloaded is as large as what was installed.
        delete_tree(place / "downloads")
    program = next((Path(path) / name for path in paths if (Path(path) / name).exists()), None)
    if not program:
        raise RuntimeProblem("failed", "Its program is missing")
    problem = failure_of([str(program), "--version"], place / "empty", dict(env, PATH=":".join([*paths, env["PATH"]])))
    if problem:
        library = re.search(r"loading shared libraries: (\S+):", problem)
        raise RuntimeProblem("failed", "This machine has no " + library[1] if library else "It does not run here: " + problem)
    return paths


def ready_paths(note):
    try:
        paths = json.loads(note.read_text())
        return paths if all(Path(path).is_dir() for path in paths) else []
    except (OSError, ValueError):
        return []


def install_problem(text):
    lines = [match[1].strip() for match in re.finditer(r"^mise ERROR (.*)$", text, re.M) if not re.match("Version: |Run with ", match[1])]
    said = plain(re.sub(r"^Failed to install \S+: ", "", lines[0]), root) if lines else "mise gave no reason"
    if re.search(r"os error (28|122)\b|No space left|quota exceeded", text, re.I):
        return RuntimeProblem("full", room())
    if re.search(r"\b404\b|not found", said, re.I):
        return RuntimeProblem("unknown-version", said)
    if re.search(r"sending request|connect|timed out|dns|HTTP status|\b(403|429|5\d\d)\b", said, re.I):
        return RuntimeProblem("no-download", said)
    return RuntimeProblem("failed", said)


def login_environment():
    """
    What the profile of the person sets. Codex reads it before each command and would put the tools of the machine first again, so
    with tools of a project it does not, and gets this instead.
    """
    shell = pwd.getpwuid(os.getuid()).pw_shell
    shell = shell if Path(shell).name in ("bash", "zsh", "sh", "dash") else "/bin/sh"
    try:
        output = subprocess.run([shell, "-lc", "printf '\\0octave\\0'; env -0"], cwd=Path.home(), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=10, start_new_session=True).stdout
    except (OSError, subprocess.SubprocessError):
        return os.environ
    _, mark, listed = output.partition(b"\0octave\0")
    found = dict(entry.split("=", 1) for entry in listed.decode(errors="surrogateescape").split("\0") if "=" in entry)
    if not mark or not found.get("PATH"):
        return os.environ
    # These belong to that shell, or would change the program of Octave and the agent themselves.
    own = re.compile("_|SHLVL|PWD|OLDPWD|NODE_OPTIONS|(CODEX|CLAUDE|OCTAVE)_.*")
    return {**os.environ, **{name: value for name, value in found.items() if not own.fullmatch(name)}}


def agent_environment(session, record):
    env = run_environment(session, login_environment() if record.get("login") else None)
    if not record.get("private"):
        return env
    place = private_place(session)
    return dict(first_in_path(env, [str(place / "bin")]), TMPDIR=str(place / "run"), CLAUDE_CODE_TMPDIR=str(place / "run"))


def agent_programs(forget=False):
    """
    The programs of all agents that work, start or wait for an answer. The record of a run says nothing about that, because it
    stays until Octave has read it. With `forget`, which needs the lock, the notes of all others go.
    """
    used = set()
    seen = processes()
    uses = home / "uses"
    for use in uses.glob("*") if uses.exists() else ():
        try:
            note = json.loads(use.read_text())
        except (ValueError, FileNotFoundError):
            continue
        paths = {Path(note.get("programs", home)) / name for name in note["runtime"]}
        journal_file = str(Path(note["storage"]) / "agents" / use.name / "run.db")
        # An agent can also work on a disk that is not mounted any more, or not hold its lock yet.
        if any(is_locked(journal_file + suffix) for suffix in (".lease", ".worker")) or any(user_of(path, seen) for path in paths):
            used.update(paths)
        elif forget:
            use.unlink()
    return used


def is_locked(path):
    try:
        return held(Path(path), "locked")
    except (OSError, sqlite3.Error):
        return False


def processes():
    """What everything runs and has open that belongs to this account."""
    found = []
    for process in Path("/proc").iterdir():
        try:
            if process.name.isdigit() and process.stat().st_uid == os.getuid():
                name, places, is_open = look_at(process)
                found.append((name + " (" + process.name + ")", places, is_open or user_manager_pam(process) or carries_connection(process)))
        except (FileNotFoundError, ProcessLookupError):
            continue
        except PermissionError:
            found.append(("unknown (" + process.name + ")", [], False))
    return found


def user_of(path, seen=None):
    """
    Which process uses a program, as a reason for the person. One that keeps everything to itself could be an agent that the
    person started, so it counts for those. For the rest, the locks of the agents say enough.
    """
    is_agent = any(path.name.endswith("cli-" + name) for name in packages)
    hidden = None
    for who, places, is_open in processes() if seen is None else seen:
        if any(place == path or path in place.parents for place in places):
            return "process", who
        if is_agent and not is_open:
            hidden = "hidden", who
    return hidden


def look_at(process):
    """The name of a process, where it is and what it has open, and whether that is everything."""
    is_open = True
    places = []
    try:
        links = [process / "cwd", process / "exe", *(process / "fd").iterdir()]
    except PermissionError:
        links = [process / "cwd", process / "exe"]
        is_open = False
    for link in links:
        try:
            places.append(Path(os.readlink(link)))
        except FileNotFoundError:
            continue
        except PermissionError:
            is_open = False
    # The program of a script is the one that runs it, and only the command names the script.
    command = (process / "cmdline").read_bytes().decode(errors="surrogateescape").split("\0")
    for word in command:
        for part in {word, word.partition("=")[2]}:
            if "/" in part and len(part) < 4096:
                place = os.path.normpath(os.path.join(str(places[0]) if places else "/", part))
                places += [Path(place), Path(os.path.realpath(place))]
    name = (process / "comm").read_text(errors="replace").strip()
    if command[0] in packages and any(place.name in ("node", "nodejs") for place in places):
        # A script that gave itself another name does not say where it is.
        is_open = False
    # Node calls itself after its thread.
    return (Path(command[0]).name[:40] or name if name == "MainThread" else name), places, is_open


def carries_connection(process):
    """
    An SSH login. Its privileged end keeps its descriptors private, but it runs nothing by itself: the shell and everything that is
    started there are processes of their own. Enough for programs. A checkout needs `serving_transport`.
    """
    try:
        if (process / "comm").read_text().strip() not in ("sshd", "sshd-session"):
            return False
        parent = re.search(r"^PPid:\t(\d+)$", (process / "status").read_text(), re.M)[1]
        # Everybody can take this name, but only the system starts one for a login.
        return (process.parent / parent).stat().st_uid == 0
    except FileNotFoundError:
        return True
    except OSError:
        return False


def delete_program(path):
    # A link leads to something that is not from Octave.
    if path.is_symlink() or path.is_file():
        path.unlink()
    else:
        delete_tree(path)


def retire(path):
    """Removes a program that nobody uses. Returns why it stays, or None."""
    user = user_of(path)
    if user:
        return user
    try:
        if path.name.startswith("removing-"):
            delete_program(path)
            return None
        # Renamed first. Half of a program must never look like a whole one.
        aside = path.with_name("removing-" + path.name)
        delete_program(aside)
        path.rename(aside)
        # Nobody can start it any more, so this look is the last one.
        user = user_of(aside)
        if user:
            aside.rename(path)
            return user
        delete_program(aside)
        return None
    except OSError as error:
        return "delete", error.strerror or type(error).__name__


def problem_note(path):
    return home / "program-problems" / hashlib.sha256(re.sub("^removing-", "", path.name).encode() + b"\0" + str(path.parent).encode()).hexdigest()


def settle(path, problem):
    """Everything else can be seen at any time, but a failure has to be written down for the person."""
    note = problem_note(path)
    if problem and problem[0] in ("copy", "delete"):
        note.parent.mkdir(exist_ok=True)
        write_file(note, json.dumps(problem).encode())
    elif note.exists():
        note.unlink()


def remove_runtimes(current):
    """Removes everything that no agent uses, also where an earlier setting put it. Callers hold the lock."""
    keep = agent_programs(forget=True) | set(current)
    for folder in program_folders():
        try:
            found = list(folder.iterdir()) if available(folder) else []
        except OSError:
            # A disk with problems must not keep agents from starting on another one.
            continue
        for path in found:
            try:
                if re.fullmatch(r"installing-(node|adapters|runner)[a-zA-Z0-9.-]*", path.name):
                    delete_program(path)
                elif runtime_names.fullmatch(re.sub("^removing-", "", path.name)) and path not in keep:
                    settle(path, retire(path))
            except OSError:
                continue


def remove_leftovers():
    """What is left of a record without its journal, because some of it could not be deleted. Callers hold the lock."""
    for folder in program_folders():
        try:
            for record in list((folder / "agents").iterdir()) if available(folder) and (folder / "agents").exists() else ():
                if not (record / "run.db").exists() and not user_of(record):
                    delete_program(record)
        except OSError:
            continue


def size_of(path):
    """What it takes on the disk."""
    total = 0
    for place in [path, *(Path(folder) / name for folder, folders, files in os.walk(path) for name in folders + files)]:
        try:
            total += place.lstat().st_blocks * 512
        except OSError:
            continue
    return total


def old_programs(manifest):
    """What an earlier setting or version of Octave left, and why it is still here. Changes nothing."""
    current = installed_runtime(manifest) if manifest else None
    # What is not complete yet is not old.
    wanted = set(current.values()) if current else {path for part in runtime_paths(manifest, programs).values() for path in copies_of(part)} if manifest else set()
    agents = agent_programs()
    left = []
    for folder in program_folders():
        try:
            found = sorted(folder.iterdir()) if available(folder) else []
        except OSError:
            continue
        for path in found:
            name = re.sub("^removing-", "", path.name)
            is_aside = name != path.name
            is_agent = name in ["cli-" + agent for agent in packages]
            if is_agent:
                is_old = folder != programs or is_aside
            else:
                is_old = manifest and runtime_names.fullmatch(name) and name != adapters_cache and path not in wanted
            if is_old:
                reason, detail = why_kept(path, agents, (programs / name).exists() if is_agent else current)
                left.append((path, {"name": name, "folder": str(folder), "reason": reason, **({"detail": detail} if detail else {})}))
    return left


def why_kept(path, agents, has_new):
    if path in agents:
        return "agent", None
    user = user_of(path)
    if user:
        return user
    try:
        reason, detail = json.loads(problem_note(path).read_text())
        return reason, detail
    except (OSError, ValueError):
        # Until the next agent starts, these are the only ones, and the record of a run may still need them.
        return ("soon" if has_new else "next-start"), None


def tidy(data):
    """
    After a run, after a session was closed, and from time to time. Returns why something is still here. Whoever just ended may need
    a moment for it.
    """
    end = time.monotonic() + inspection_seconds
    while True:
        is_busy = False
        if available(programs):
            with runtime_lock(wait=False) as free:
                is_busy = not free
                current = installed_runtime(data["runtime"]) if free else None
                if free:
                    remove_leftovers()
                if current:
                    remove_runtimes(current.values())
            bring_agents()
        reasons = {program["reason"] for _, program in old_programs(data["runtime"])}
        if is_busy:
            reasons.add("busy")
        if not reasons & {"process", "hidden", "busy"} or time.monotonic() > end:
            return sorted(reasons)
        time.sleep(0.3)


def agent_journal(key):
    return root / "agents" / key / "run.db"


def held(path, only=""):
    """
    Whether a process has this lock of the runner program. Never waits and never changes anything. An error counts as a lock, because
    a checkout may only go when that is certain. With `only`, it has to say so.
    """
    if not path.exists():
        return False
    lock = sqlite3.connect(path, timeout=0, isolation_level=None)
    try:
        lock.execute("BEGIN IMMEDIATE")
        lock.execute("ROLLBACK")
        return False
    except sqlite3.OperationalError as error:
        return only in str(error)
    finally:
        lock.close()


def agent_works(key, state):
    if state == "starting":
        return True
    journal_file = str(agent_journal(key))
    return any(held(Path(journal_file + suffix)) for suffix in (".lease", ".worker"))


@contextmanager
def agent_lock(key):
    with open(root / ("agent-lock-" + key), "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def agent_state(key):
    row = db.execute("SELECT state FROM agents WHERE id=?", (key,)).fetchone()
    return row[0] if row else None


def prepare_agent(data):
    session = identifier(data["session"])
    try:
        wanted = ensure_runtime(data)
    except RuntimeProblem as error:
        return {"problem": error.problem, "detail": error.detail}
    if wanted:
        return {"wanted": wanted}
    if db.execute("SELECT 1 FROM implementations WHERE session=?", (session,)).fetchone():
        import errno
        try:
            prepare_private(session)
        except OSError as error:
            if error.errno not in (errno.ENOSPC, errno.EDQUOT):
                raise
            return {"problem": "full", "detail": str(root) + " has " + str(free_space(root) // 1000000) + " MB free"}
    # The text for the agent names folders of this machine.
    return {"project": str(root / ("session-" + session)), "workspace": str(root / ("brainstorm-" + session))}


def start_agent(data):
    key, session = identifier(data["id"]), identifier(data["session"])
    kind = data["kind"]
    with agent_lock(key), runtime_lock(exclusive=False):
        with db:
            db.execute("BEGIN IMMEDIATE")
            state = agent_state(key)
            if state in ("started", "cancelled"):
                return state
            if db.execute("SELECT 1 FROM removals WHERE session=? AND state='moving'", (session,)).fetchone():
                raise ValueError("Checkout is being removed")
            project = root / ("session-" + session)
            if not project.is_dir() or not db.execute("SELECT 1 FROM worktrees WHERE session=?", (session,)).fetchone():
                raise ValueError("Missing managed checkout")
            writing = db.execute("SELECT 1 FROM implementations WHERE session=?", (session,)).fetchone()
            if bool(writing) != (kind == "implementation"):
                raise ValueError("Unexpected checkout")
            if state and agent_journal(key).exists():
                # An answer was lost, and the agent may work already.
                paths = usable_runtime(json.loads(db.execute("SELECT runtime FROM agents WHERE id=?", (key,)).fetchone()[0]), data["runtime"])
            else:
                paths = installed_runtime(data["runtime"])
                if not paths:
                    raise ValueError("The programs changed. Prepare again.")
            has_tools = bool(writing and tool_paths(session))
            details = dict(data["runtime"], paths={part: str(path) for part, path in paths.items()}, login=has_tools and data["run"]["selection"]["backendId"] == "codex",
                           private=bool(writing and is_private(session)))
            record = json.dumps(details)
            if not state:
                if writing and not inactive(session):
                    raise ValueError("Implementation busy")
                db.execute("INSERT INTO agents VALUES(?,?,?,'starting')", (key, session, record))
            else:
                db.execute("UPDATE agents SET runtime=? WHERE id=?", (record, key))
            folder = discussion_folder(session) if kind == "brainstorm" else project
        run = data["run"]
        thread = run["session"]["providerSessionId"]
        if thread and thread.startswith("remote:"):
            # The session began with an earlier version of Octave, which left its ID here.
            agent = "claude" if run["selection"]["backendId"] == "claude-code" else "codex"
            row = db.execute("SELECT thread FROM provider_sessions WHERE session=? AND agent=?",
                             (session + ":" + run["session"]["id"], agent)).fetchone()
            if not row:
                forget_agent(key)
                return "session-lost"
            run["session"]["providerSessionId"] = row[0]
        journal_file = agent_journal(key)
        journal_file.parent.mkdir(parents=True, exist_ok=True)
        note_use(key, paths)
        launch = {"run": run, "place": {"kind": kind, "folder": str(folder), "project": str(project), "adapters": str(paths["adapters"]), **({"hasTools": True} if has_tools else {}), **({"isPrivate": True} if details["private"] else {})}}
        if "agents" in data:
            launch["agents"] = data["agents"]
        try:
            subprocess.run([str(paths["node"] / "bin/node"), str(paths["runner"]), "create", str(journal_file), str(paths["adapters"])], input=json.dumps(launch).encode(),
                           cwd=journal_file.parent, env=agent_environment(session, details), check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
        except (subprocess.SubprocessError, OSError):
            # With a journal, an agent can have started. The next request finds out.
            if not journal_file.exists():
                forget_agent(key)
            raise
        with db:
            db.execute("UPDATE agents SET state='started' WHERE id=?", (key,))
        return "started"


def note_use(key, paths):
    uses = home / "uses"
    uses.mkdir(exist_ok=True)
    write_file(uses / key, json.dumps({"storage": str(root), "programs": str(paths["node"].parent), "runtime": [path.name for path in paths.values()]}).encode())


def forget_agent(key):
    with db:
        db.execute("DELETE FROM agents WHERE id=? AND state='starting'", (key,))
    delete_tree(agent_journal(key).parent)
    (home / "uses" / key).unlink(missing_ok=True)


def cancel_agent(key):
    """Before Octave knows whether the run began. A run that did not can never begin after this."""
    with agent_lock(key), db:
        db.execute("BEGIN IMMEDIATE")
        if agent_journal(key).exists():
            db.execute("UPDATE agents SET state='started' WHERE id=? AND state='starting'", (key,))
        else:
            db.execute("INSERT INTO agents VALUES(?,NULL,NULL,'cancelled') ON CONFLICT(id) DO UPDATE SET state='cancelled' WHERE state='starting'", (key,))
        return agent_state(key)


def serve_agent():
    """Becomes the program of one run. Everything after the first line is for that."""
    line = b""
    while not line.endswith(b"\n"):
        byte = os.read(0, 1)
        if not byte:
            return
        line += byte
    data = json.loads(line)
    open_storage(data.get("storage"))
    key = identifier(data["id"])
    row = db.execute("SELECT session,runtime FROM agents WHERE id=? AND state!='cancelled'", (key,)).fetchone()
    journal_file = agent_journal(key)
    if not row or not journal_file.exists():
        (home / "uses" / key).unlink(missing_ok=True)
        print(json.dumps({"type": "removed"}))
        return
    record = json.loads(row[1])
    env = agent_environment(row[0], record)
    # Held until Node has taken over, so nobody removes the programs in between. An installation can take minutes, and then the
    # processes alone have to be enough.
    for _ in range(20):
        with runtime_lock(exclusive=False, wait=False) as free:
            if free:
                become_agent(key, record, data.get("runtime"), journal_file, env)
        time.sleep(0.1)
    become_agent(key, record, data.get("runtime"), journal_file, env)


def become_agent(key, record, manifest, journal_file, env):
    paths = usable_runtime(record, manifest)
    if paths != recorded_paths(record):
        with db:
            db.execute("UPDATE agents SET runtime=? WHERE id=?", (json.dumps(dict(record, paths={part: str(path) for part, path in paths.items()})), key))
    # It starts the agent again when that is gone and has not finished.
    note_use(key, paths)
    db.close()
    os.chdir(journal_file.parent)
    node = str(paths["node"] / "bin/node")
    os.execve(node, [node, str(paths["runner"]), "serve", str(journal_file), str(paths["adapters"])], env)


def request(data):
    if data["action"] == "prepare-agent":
        return prepare_agent(data)
    if data["action"] == "prepare-tools":
        return prepare_tools(data)
    if data["action"] == "tidy":
        return tidy(data)
    if data["action"] == "start-agent":
        return start_agent(data)
    if data["action"] == "agent-state":
        return agent_state(identifier(data["id"]))
    if data["action"] == "cancel-agent":
        return cancel_agent(identifier(data["id"]))
    if data["action"] == "handoff":
        return handoff(data)
    if data["action"] == "brainstorm":
        return brainstorm(data)
    if data["action"] == "attach":
        return attach(data)
    if data["action"] == "look":
        try:
            return look(data)
        except FileRefused as refusal:
            return {"problem": str(refusal)}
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
            if data.get("setup"):
                if not folder.is_dir() or not db.execute("SELECT 1 FROM implementations WHERE session=?", (session,)).fetchone():
                    raise ValueError("Missing implementation")
                if not inactive(session):
                    raise ValueError("Implementation busy")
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
if arguments[:1] == ["--programs"]:
    programs, arguments = Path(arguments[1]), arguments[2:]
if len(arguments) == 1 and arguments[0] in packages:
    agent = arguments[0]
    cli = executable(agent)
    if not cli or not sys.stdin.isatty():
        sys.exit(1)
    # The provider owns this short-lived PTY. Never send its output to run journals.
    os.execv(cli, [cli, "auth", "login"] if agent == "claude" else [cli, "login"])
elif arguments == ["--serve"]:
    try:
        serve_agent()
    except StorageMissing:
        sys.exit(1)
elif len(arguments) == 2:
    open_storage(chosen)
    supervise(arguments[0], arguments[1], json.load(sys.stdin))
else:
    data = json.load(sys.stdin)
    programs = Path(data["programs"]) if data.get("programs") else home
    try:
        if data["action"] != "storage":
            open_storage(data.get("storage"))
    except StorageMissing:
        print(json.dumps({"runnerSetupError": "folder"}))
        sys.exit()
    if data["action"] == "send-file":
        send_file(data)
        sys.exit()
    if data["action"] == "storage":
        if "folder" in data:
            result = choose_storage(data["folder"])
        else:
            result = storage_state(data.get("current"))
            result["oldPrograms"] = [dict(program, size=size_of(path)) for path, program in old_programs(data.get("runtime"))]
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
