import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { createTerminals, createWorld } from "./support.ts";
import { until } from "./terminals-setup.ts";

describe("shells", () => {
  test("two implementations have their own shell, in their own checkout", async () => {
    const { bindings, resolve } = await createWorld("one", "two");
    const { show } = createTerminals(resolve);
    const [one, two] = [await show("one"), await show("two")];
    expect(one.result).toEqual({ status: "open", branch: bindings[0]!.branch, notice: null });
    one.type('echo "AT=$(pwd -P)<" $((40+1))one\n');
    two.type('echo "AT=$(pwd -P)<" $((40+1))two\n');
    await until(() => one.text().includes("41one") && two.text().includes("41two"));
    const flat = (text: string) => text.replaceAll(/\r|\n/g, "").normalize("NFC");
    expect(flat(one.text())).toContain(bindings[0]!.path.normalize("NFC"));
    expect(flat(two.text())).toContain(bindings[1]!.path.normalize("NFC"));
    expect(one.text()).not.toContain("41two");
    expect(two.text()).not.toContain("41one");
  });

  test("a shell gets nothing that belongs to Octave", async () => {
    const { resolve } = await createWorld("one");
    const { show } = createTerminals(resolve);
    const one = await show("one");
    one.type('echo "<${OCTAVE_LAUNCH:-none}|${GIT_DIR:-none}|$TERM>"\n');
    await until(() => one.text().includes("<none|none|xterm-256color>"));
  });

  test("two requests at once start one shell", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    await Promise.all([show("one"), show("one"), show("one")]);
    expect(await terminals.inUse()).toHaveLength(1);
  });

  test("resizing reaches the program, and Ctrl+C interrupts it", async () => {
    const { resolve, keyOf } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const one = await show("one");
    terminals.resize(one.viewId, { cols: 71, rows: 19 });
    one.type("stty size\n");
    await until(() => one.text().includes("19 71"));
    one.type("sleep 300\n");
    await vi.waitFor(async () => expect(await terminals.useOf(keyOf("one"))).toMatchObject({ foreground: "sleep" }), { timeout: 20_000 });
    one.type("\x03");
    one.type("echo back-$((6*7))\n");
    await until(() => one.text().includes("back-42"));
    expect(await terminals.useOf(keyOf("one"))).toMatchObject({ foreground: null, background: 0 });
  });

  test("a program and half a command survive a switch, and the screen comes back", async () => {
    const { resolve, bindings } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const first = await show("one");
    first.type("for i in 1 2; do echo tick-$i; done; until test -f hidden; do sleep 0.02; done; for i in 3 4 5 6; do echo tick-$i; done; touch finished\n");
    await until(() => first.text().includes("tick-2"));
    first.type("echo typed-early-$((1+1))");
    terminals.hide(first.viewId);
    const seen = first.text();
    writeFileSync(join(bindings[0]!.path, "hidden"), "");
    await until(() => existsSync(join(bindings[0]!.path, "finished")));
    expect(first.text()).toBe(seen);

    const second = await show("one");
    await until(() => second.events.length > 0);
    expect(second.events[0]).toMatchObject({ type: "screen" });
    for (const line of ["tick-1", "tick-6", "echo typed-early-"]) expect(second.text()).toContain(line);
    second.type("\n");
    await until(() => second.text().includes("typed-early-2"));
    // The earlier view has no say any more.
    first.type("echo wrong-$((1+2))\n");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(second.text()).not.toContain("wrong-3");
  });

  test("a program gets its answers also while nobody shows the terminal", async () => {
    const { resolve, bindings } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const first = await show("one");
    first.type("until test -f hidden; do sleep 0.02; done; printf '\\033[c'; read -s -t 3 -d c answer && echo answered-$((1+1)) && touch answered\n");
    await until(() => first.text().includes("hidden"));
    terminals.hide(first.viewId);
    writeFileSync(join(bindings[0]!.path, "hidden"), "");
    await until(() => existsSync(join(bindings[0]!.path, "answered")));
    const second = await show("one");
    await until(() => second.text().includes("answered-2"));
  });

  test("nothing is lost or repeated when a view comes in the middle of output", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const first = await show("one");
    first.type("for i in $(seq 1 3000); do echo n$i.; done; echo all-$((1+1))\n");
    await until(() => first.text().includes("n50."));
    terminals.hide(first.viewId);
    const second = await show("one");
    await until(() => second.text().includes("all-2"));
    const numbers = [...second.text().matchAll(/n(\d+)\./g)].map(([, number]) => Number(number));
    expect(numbers).toEqual(Array.from({ length: 3000 }, (_, index) => index + 1));
  });

  test("a fast program waits for a slow page, and Ctrl+C still ends it", async () => {
    const { resolve, keyOf } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const slow = await show("one", { isSlow: true });
    slow.type("yes octave\n");
    await until(() => slow.received() > 400_000);
    const before = slow.received();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(slow.received() - before).toBeLessThan(200_000);
    slow.type("\x03");
    await vi.waitFor(async () => expect(await terminals.useOf(keyOf("one"))).toMatchObject({ foreground: null }), { timeout: 20_000 });
  });

  test("a view that is hidden while it opens does not appear, and holds nothing back", async () => {
    const { resolve } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const opening = show("one", { isSlow: true });
    terminals.hide("view-1");
    const first = await opening;
    expect(first.result).toMatchObject({ status: "open" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(first.events).toEqual([]);
    const second = await show("one");
    second.type("echo here-$((1+1))\n");
    await until(() => second.text().includes("here-2"));
  });

  test("a page that went away does not hold back a program", async () => {
    const { resolve, bindings } = await createWorld("one");
    const { terminals, show } = createTerminals(resolve);
    const owner = {};
    const slow = await show("one", { isSlow: true, owner });
    slow.type("head -c 3000000 /dev/zero | tr '\\0' x; echo; echo all-$((1+1)); touch finished\n");
    await until(() => slow.received() > 400_000);
    terminals.hideAllOf(owner);
    await until(() => existsSync(join(bindings[0]!.path, "finished")));
    const next = await show("one");
    await until(() => next.text().includes("all-2"));
  });
});
