import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createTerminals, createWorld, placeOf } from "./support.ts";
import { until } from "./terminals-setup.ts";

const flat = (text: string) => text.replaceAll(/\r|\n/g, "").normalize("NFC");
const pause = (time: number) => new Promise((resolve) => setTimeout(resolve, time));

describe("shells", () => {
  test("an implementation works in its checkout, and a discussion in the folder of the person", async () => {
    const { bindings, repository, resolve } = await createWorld("one");
    const { terminals, open } = createTerminals(resolve);
    const [one, own] = [await open("one"), await open("own")];
    expect(one.result).toEqual({ status: "started" });
    one.type('echo "AT=$(pwd -P)<" $((40+1))one\n');
    own.type('echo "AT=$(pwd -P)<" $((40+1))own\n');
    await until(() => one.text().includes("41one") && own.text().includes("41own"));
    expect(flat(one.text())).toContain(`AT=${bindings[0]!.path.normalize("NFC")}<`);
    expect(flat(own.text())).toContain(`AT=${repository.normalize("NFC")}<`);
    expect(await terminals.folderOf(placeOf("one"))).toEqual({ path: bindings[0]!.path, branch: bindings[0]!.branch });
    expect(await terminals.folderOf(placeOf("own"))).toEqual({ path: repository, branch: "main" });
  });

  test("a discussion has as many shells as wanted, in the order that the person gives them", async () => {
    const { resolve } = await createWorld();
    const { terminals, open, tabsOf } = createTerminals(resolve);
    const [first, second, third] = [await open("own"), await open("own"), await open("own")];
    await until(() => tabsOf("own").length === 3);
    terminals.order(placeOf("own"), [third.tabId, first.tabId]);
    await until(() => tabsOf("own")[0]!.id === third.tabId);
    expect(tabsOf("own").map(({ id }) => id)).toEqual([third.tabId, first.tabId, second.tabId]);
    first.type("echo first-$((1+1))\n");
    await until(() => first.text().includes("first-2"));
    expect(second.text()).not.toContain("first-2");
  });

  test("a shell gets nothing that belongs to Octave, and is the first shell", async () => {
    const { resolve } = await createWorld();
    const { open } = createTerminals(resolve);
    const one = await open("own");
    one.type('echo "<${OCTAVE_LAUNCH:-none}|${GIT_DIR:-none}|$TERM|$SHLVL>"\n');
    await until(() => one.text().includes("<none|none|xterm-256color|1>"));
  });

  test("the same shell is not started twice, and what is typed before it is there arrives", async () => {
    const { resolve } = await createWorld();
    const { terminals, open, tabsOf } = createTerminals(async (place) => {
      await pause(100);
      return resolve(place);
    });
    const tabId = "tab";
    const opening = open("own", { tabId });
    await pause(20);
    const [first] = await Promise.all([opening, open("own", { tabId })]);
    expect(first.result).toEqual({ status: "started" });
    await until(() => tabsOf("own").length === 1);
    const early = "early";
    const view = { owner: {}, send: () => {} };
    const shell = terminals.startShell({ ...placeOf("own"), tabId: "second", viewId: early, cols: 80, rows: 24 }, view);
    terminals.input(early, "touch typed-early\n");
    await shell;
    const { path } = (await terminals.folderOf(placeOf("own")))!;
    await until(() => existsSync(join(path, "typed-early")));
  });

  test("resizing reaches the program, and Ctrl+C interrupts it", async () => {
    const { resolve } = await createWorld();
    const { terminals, open, tab } = createTerminals(resolve);
    const one = await open("own");
    terminals.resize(one.viewId, { cols: 71, rows: 19 });
    one.type("stty size\n");
    await until(() => one.text().includes("19 71"));
    one.type("sleep 300\n");
    await until(() => tab(one.tabId)?.status === "running");
    expect(tab(one.tabId)!.programs).toEqual(["sleep"]);
    await terminals.stop(one.tabId);
    one.type("echo back-$((6*7))\n");
    await until(() => one.text().includes("back-42") && tab(one.tabId)?.status === "idle");
    expect(await terminals.running()).toEqual([]);
  });

  test("a job in the background counts, and a prompt that starts programs does not", async () => {
    const { resolve } = await createWorld();
    const { terminals, open, tab } = createTerminals(resolve);
    const one = await open("own");
    one.type("PROMPT_COMMAND='git status --short >/dev/null; sleep 0.1'\n");
    for (let count = 0; count < 8; count += 1) {
      one.type("\n");
      await pause(120);
      expect(tab(one.tabId)?.status ?? "idle").toBe("idle");
    }
    one.type("unset PROMPT_COMMAND\nsleep 300 | cat &\n");
    await until(() => tab(one.tabId)?.status === "running");
    expect(tab(one.tabId)!.programs.toSorted()).toEqual(["cat", "sleep"]);
    expect(await terminals.running("own")).toEqual([{ discussionId: "own", title: "Discussion own", name: expect.stringContaining("sleep"), port: null }]);
  });

  test("a program and half a command survive a switch, and the screen comes back", async () => {
    const { resolve, bindings } = await createWorld("one");
    const { terminals, open, show } = createTerminals(resolve);
    const first = await open("one");
    first.type("for i in 1 2; do echo tick-$i; done; until test -f hidden; do sleep 0.02; done; for i in 3 4 5 6; do echo tick-$i; done; touch finished\n");
    await until(() => first.text().includes("tick-2"));
    first.type("echo typed-early-$((1+1))");
    terminals.hide(first.viewId);
    const seen = first.text();
    writeFileSync(join(bindings[0]!.path, "hidden"), "");
    await until(() => existsSync(join(bindings[0]!.path, "finished")));
    expect(first.text()).toBe(seen);

    const second = show(first.tabId);
    await until(() => second.events.length > 0);
    expect(second.events[0]).toMatchObject({ type: "screen" });
    for (const line of ["tick-1", "tick-6", "echo typed-early-"]) expect(second.text()).toContain(line);
    second.type("\n");
    await until(() => second.text().includes("typed-early-2"));
    // The earlier view has no say any more.
    first.type("echo wrong-$((1+2))\n");
    await pause(200);
    expect(second.text()).not.toContain("wrong-3");
  });

  test("a program gets its answers also while nobody shows the terminal", async () => {
    const { resolve, bindings } = await createWorld("one");
    const { terminals, open, show } = createTerminals(resolve);
    const first = await open("one");
    first.type("until test -f hidden; do sleep 0.02; done; printf '\\033[c'; read -s -t 3 -d c answer && echo answered-$((1+1)) && touch answered\n");
    await until(() => first.text().includes("hidden"));
    terminals.hide(first.viewId);
    writeFileSync(join(bindings[0]!.path, "hidden"), "");
    await until(() => existsSync(join(bindings[0]!.path, "answered")));
    const second = show(first.tabId);
    await until(() => second.text().includes("answered-2"));
  });

  test("nothing is lost or repeated when a view comes in the middle of output", async () => {
    const { resolve } = await createWorld();
    const { terminals, open, show } = createTerminals(resolve);
    const first = await open("own");
    first.type("for i in $(seq 1 3000); do echo n$i.; done; echo all-$((1+1))\n");
    await until(() => first.text().includes("n50."));
    terminals.hide(first.viewId);
    const second = show(first.tabId);
    await until(() => second.text().includes("all-2"));
    const numbers = [...second.text().matchAll(/n(\d+)\./g)].map(([, number]) => Number(number));
    expect(numbers).toEqual(Array.from({ length: 3000 }, (_, index) => index + 1));
  });

  test("a fast program waits for a slow page, and Ctrl+C still ends it", async () => {
    const { resolve } = await createWorld();
    const { terminals, open } = createTerminals(resolve);
    const slow = await open("own", { isSlow: true });
    slow.type("yes octave\n");
    await until(() => slow.received() > 400_000);
    const before = slow.received();
    await pause(500);
    expect(slow.received() - before).toBeLessThan(200_000);
    expect(await terminals.running()).toMatchObject([{ name: "yes" }]);
    slow.type("\x03");
    await expect.poll(() => terminals.running(), { timeout: 20_000 }).toEqual([]);
  });

  test("a view that is hidden while it opens does not appear, and holds nothing back", async () => {
    const { resolve } = await createWorld();
    const { terminals, show } = createTerminals(resolve);
    const events: unknown[] = [];
    const opening = terminals.startShell({ ...placeOf("own"), tabId: "tab", viewId: "view", cols: 80, rows: 24 }, { owner: {}, send: (event) => events.push(event) });
    terminals.hide("view");
    expect(await opening).toEqual({ status: "started" });
    await pause(200);
    expect(events).toEqual([]);
    const second = show("tab");
    second.type("echo here-$((1+1))\n");
    await until(() => second.text().includes("here-2"));
  });

  test("a page that went away does not hold back a program", async () => {
    const { resolve, bindings } = await createWorld("one");
    const { terminals, open, show } = createTerminals(resolve);
    const owner = {};
    const slow = await open("one", { isSlow: true, owner });
    slow.type("head -c 3000000 /dev/zero | tr '\\0' x; echo; echo all-$((1+1)); touch finished\n");
    await until(() => slow.received() > 400_000);
    terminals.forget(owner);
    await until(() => existsSync(join(bindings[0]!.path, "finished")));
    const next = show(slow.tabId);
    await until(() => next.text().includes("all-2"));
  });
});
