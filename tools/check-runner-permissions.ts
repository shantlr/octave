import assert from "node:assert/strict";
import { octave } from "./runner-octave.ts";
import { scriptedRunner, type Use } from "./scripted-model.ts";
import { withVps } from "./vps-fixture.ts";

// Which commands of the installed Claude Code run by themselves on a Linux runner, which ones ask, and what an answer does. Its
// checks and its sandbox are its own, so neither a simulated CLI nor a Mac can answer that.
await withVps(async (fixture) => {
  const { admin } = fixture;
  const { runtime, client } = await scriptedRunner(fixture);
  const app = await octave(fixture, { runtime, client: (more) => client(more) });
  try {
    const id = app.implement("Change the sample", "claude-code");
    const isOver = () => !["streaming", "waiting", "stopping"].includes(app.lastRun(id)?.status ?? "streaming");
    await app.until(isOver, "the first reply", 180);
    const requests = () => app.view().requests.filter(({ runId }) => runId === app.lastRun(id).id);
    const asked = requests;
    const send = (...uses: Use[]) => app.submit(id, `PLAN:${JSON.stringify(uses)}`);
    const answer = (decision: "allow" | "deny") => app.core().handle({ type: "request.answer", runId: app.lastRun(id).id, requestId: asked().at(-1)!.id, decision }).status;
    const isAsked = () => app.until(() => app.lastRun(id).status === "waiting", "a question", 60);
    const results = async () => {
      await app.until(isOver, "the reply", 90);
      assert.equal(app.lastRun(id).status, "completed", JSON.stringify(app.lastRun(id)));
      const reply = app.view().entries.filter(({ runId, role }) => runId === app.lastRun(id).id && role === "agent").map(({ text }) => text).join("");
      if (process.argv[2] === "--show") console.log(reply);
      return (JSON.parse(/\{"told".*\}/.exec(reply)![0]) as { told: [boolean, string][] }).told.map(([isError, text]) => ({ isError, text }));
    };
    const bash = (command: string): Use => ["Bash", { command }];

    // The first two asked before, because a variable names a file. Each of them only changes the checkout.
    const edits = [
      bash("mkdir -p \"$TMPDIR/s\"; cat > \"$TMPDIR/s/edit.py\" <<'EOF'\nopen('sample.txt', 'w').write('script\\n')\nEOF\npython3 \"$TMPDIR/s/edit.py\""),
      bash("mkdir -p parts && touch parts/a.txt parts/b.txt && for file in parts/*.txt; do echo loop >> \"$file\"; done"),
      bash("sed -i s/script/changed/ sample.txt"),
    ];
    const leaves: Use = ["Bash", { command: "echo no > ~/outside.txt", dangerouslyDisableSandbox: true }];
    send(...edits, bash("echo no > ~/outside.txt"), leaves, ["Write", { file_path: ".claude/settings.json", content: "no" }]);
    for (const [index, title] of [/^echo no > ~\/outside\.txt$/, /^Edit .*\/\.claude\/settings\.json$/].entries()) {
      await app.until(() => asked().length === index + 1, String(title), 60);
      assert.match(asked()[index]!.title, title);
      assert.equal(asked()[index]!.outsideSandbox === true, index === 0);
      assert.equal(answer("deny"), "accepted");
    }
    assert.deepEqual((await results()).map(({ isError }) => isError), [...edits.map(() => false), true, true, true]);
    assert.deepEqual(requests().map(({ status }) => status), ["denied", "denied"]);
    assert.equal(admin("ls /home/runner/outside.txt 2>/dev/null || true"), "");
    assert.equal(admin("cat $(ls -d /home/runner/.octave-runner/session-*)/sample.txt"), "changed");
    assert.equal(admin("cat $(ls -d /home/runner/.octave-runner/session-*)/parts/*.txt | sort -u"), "loop");
    console.log("Scripts and shell edits in the checkout ran without a question. A command outside the sandbox and the edit of a protected file asked, and after a denial neither happened.");

    send(["Bash", { command: "echo yes > ~/allowed.txt", dangerouslyDisableSandbox: true }]);
    await isAsked();
    assert.equal(answer("allow"), "accepted");
    assert.deepEqual((await results()).map(({ isError }) => isError), [false]);
    assert.equal(admin("cat /home/runner/allowed.txt"), "yes");
    console.log("The person let one command out of the sandbox.");

    // Each of them asks, also the second edit of the same file.
    const write = (content: string): Use => ["Write", { file_path: "/home/runner/outside.txt", content }];
    send(write("first"), ["Read", { file_path: "/home/runner/outside.txt" }], write("second"), ["Read", { file_path: "/etc/hostname" }]);
    const decisions = [["Edit /home/runner/outside.txt", "allow"], ["Read /home/runner/outside.txt", "allow"], ["Edit /home/runner/outside.txt", "deny"], ["Read /etc/hostname", "deny"]] as const;
    for (const [index, [title, decision]] of decisions.entries()) {
      await app.until(() => asked().length === index + 1, title, 60);
      assert.equal(asked()[index]!.title, title);
      assert.equal(answer(decision), "accepted");
    }
    assert.deepEqual((await results()).map(({ isError }) => isError), [false, false, true, true]);
    assert.equal(admin("cat /home/runner/outside.txt"), "first");
    console.log("Each read and edit of the file tools outside the checkout asked, and only the allowed ones happened.");

    // The sandbox lets no name lead to the machine itself, so this has to be a real address.
    const fetch = "python3 -c \"import urllib.request as web; print(web.urlopen('http://example.com').read().decode())\"";
    send(bash(fetch), bash(fetch));
    await isAsked();
    app.disconnect();
    await app.until(() => app.lastRun(id).outage !== undefined && app.lastRun(id).outage !== null, "the lost connection");
    app.reopen();
    assert.deepEqual(asked().map(({ title, status }) => [title, status]), [["Network access to example.com", "pending"]]);
    // Without a connection, and once more after another restart.
    assert.equal(answer("allow"), "accepted");
    app.reopen();
    assert.equal(answer("deny"), "rejected");
    app.connect();
    for (const { isError, text } of await results()) assert.ok(!isError && text.includes("Example Domain"), text);
    assert.equal(asked().length, 1);
    console.log("A question about an address outlived a lost connection and two restarts, and one answer opened it.");

    send(bash(fetch), bash("rm -rf ~"));
    for (const title of ["Network access to example.com", "rm -rf ~"]) {
      await app.until(() => asked().at(-1)?.title === title, title, 60);
      assert.equal(answer("deny"), "accepted");
    }
    assert.deepEqual((await results()).map(({ isError }) => isError), [true, true]);
    assert.deepEqual(asked().map(({ status }) => status), ["denied", "denied"]);
    console.log("The next run asked about the address again, and both denials were respected.");

    send(bash(fetch));
    await isAsked();
    app.core().handle({ type: "run.cancel", runId: app.lastRun(id).id });
    await app.until(isOver, "the stop", 60);
    assert.deepEqual(asked().map(({ status }) => status), ["expired"]);
    assert.equal(answer("allow"), "rejected");
    console.log("Stop ended an open question.");
  } finally {
    app.close();
  }
}, "sandbox");
