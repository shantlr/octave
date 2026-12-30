import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { LaunchError, parseLaunch } from "../src/main/launch.ts";
import { developmentProfileId, isProfileName, launchEnvironment } from "../../../tools/launch.ts";
import { packagedLaunch, personalLaunch, prepareProfile } from "../src/main/profile.ts";

let parent: string;
beforeEach(() => {
  parent = realpathSync(mkdtempSync(join(tmpdir(), "octave-profile-")));
});
afterEach(() => rmSync(parent, { recursive: true }));

const profile = (id: string, root = join(parent, id)) => ({ id, root, kind: "test" as const });

test("a new profile keeps all its folders below its own root and opens again", () => {
  const paths = prepareProfile(profile("a"));
  expect(Object.values(paths).every((path) => path.startsWith(join(parent, "a/")) && existsSync(path))).toBe(true);
  expect(prepareProfile(profile("a"))).toEqual(paths);
  expect(readdirSync(parent)).toEqual(["a"]);
});

test("unclear profile folders are refused and stay as they are", () => {
  prepareProfile(profile("a"));
  mkdirSync(join(parent, "other"));
  writeFileSync(join(parent, "other", "notes.txt"), "mine");
  writeFileSync(join(parent, "file"), "");
  symlinkSync(join(parent, "a"), join(parent, "link"));
  symlinkSync(parent, join(parent, "linked-parent"));

  const refused = [
    { ...profile("a"), root: "relative/a" },
    { ...profile("a"), root: `${parent}/x/../a` },
    { ...profile("b"), root: join(parent, "a") },
    { ...profile("a"), kind: "development" as const },
    profile("other"),
    profile("file"),
    profile("link"),
    profile("a", join(parent, "linked-parent", "a")),
    profile("a", join(parent, "missing", "a")),
  ];
  for (const candidate of refused) expect(() => prepareProfile(candidate), candidate.root).toThrow(LaunchError);
  expect(readdirSync(join(parent, "other"))).toEqual(["notes.txt"]);
});

test("a data folder that leads elsewhere is refused", () => {
  const { data } = prepareProfile(profile("a"));
  rmSync(data, { recursive: true });
  symlinkSync(tmpdir(), data);
  expect(() => prepareProfile(profile("a"))).toThrow(LaunchError);
});

test("folders that hold nothing to miss are made again, and a file in place of the logs stops nobody", () => {
  const { logs, tmp, crashes } = prepareProfile(profile("a"));
  for (const path of [logs, tmp, crashes]) rmSync(path, { recursive: true });
  prepareProfile(profile("a"));
  expect([logs, tmp, crashes].every(existsSync)).toBe(true);
  rmSync(logs, { recursive: true });
  writeFileSync(logs, "");
  expect(() => prepareProfile(profile("a"))).not.toThrow();
  rmSync(logs);
  symlinkSync(tmpdir(), logs);
  expect(() => prepareProfile(profile("a"))).toThrow(LaunchError);
});

test("the folder with the work is never made again in place of a lost one", () => {
  const { data } = prepareProfile(profile("a"));
  rmSync(data, { recursive: true });
  expect(() => prepareProfile(profile("a"))).toThrow(LaunchError);
  expect(existsSync(data)).toBe(false);
});

test("profile names are used in full or refused", () => {
  const names = ["b", "checkout-passenger-types-a", "checkout-passenger-types-b", "x".repeat(28)];
  expect(names.every(isProfileName)).toBe(true);
  expect(new Set(names.map((name) => developmentProfileId(parent, name))).size).toBe(names.length);
  for (const name of ["", "a_b", "A", "-a", "../a", "日本", "x".repeat(29)]) expect(isProfileName(name), name).toBe(false);
});

test("a launch needs complete and valid settings", () => {
  const valid = { profile: profile("a"), launchId: "l", branch: "main", scenario: "empty", hidden: true };
  expect(parseLaunch(JSON.stringify(valid))).toEqual(valid);
  for (const memory of [{}, { isCapturing: false, backgroundTokens: 100_000 }]) expect(parseLaunch(JSON.stringify({ ...valid, memory }))).toEqual({ ...valid, memory });
  const terminalShell = { file: "/bin/bash", args: ["-i"] };
  expect(parseLaunch(JSON.stringify({ ...valid, terminalShell }))).toEqual({ ...valid, terminalShell });
  const editors = { folders: ["/tmp/apps"], opener: "/tmp/open" };
  expect(parseLaunch(JSON.stringify({ ...valid, editors }))).toEqual({ ...valid, editors });
  expect(parseLaunch(JSON.stringify({ ...valid, startupPatience: 500 }))).toEqual({ ...valid, startupPatience: 500 });
  const invalid = [
    undefined,
    "{",
    "null",
    "{}",
    ...[
      { ...valid, profile: { ...valid.profile, id: "../a" } },
      { ...valid, profile: { ...valid.profile, kind: "daily" } },
      { ...valid, scenario: "unknown" },
      { ...valid, memory: "capture" },
      { ...valid, memory: { backgroundTokens: -1 } },
      { ...valid, memory: { isCapturing: "all" } },
      { ...valid, terminalShell: "/bin/bash" },
      { ...valid, profile: { ...valid.profile, kind: "development" }, terminalShell },
      { ...valid, editors: { folders: "/tmp/apps", opener: "/tmp/open" } },
      { ...valid, profile: { ...valid.profile, kind: "development" }, editors },
      { ...valid, startupPatience: 0 },
      { ...valid, profile: { ...valid.profile, kind: "development" }, startupPatience: 500 },
      { ...valid, rendererUrl: "http://127.0.0.1:1234/" },
      { ...valid, profile: { ...valid.profile, kind: "development" }, rendererUrl: "https://example.com/" },
      { ...valid, profile: { ...valid.profile, kind: "personal" } },
    ].map((value) => JSON.stringify(value)),
  ];
  for (const json of invalid) expect(() => parseLaunch(json)).toThrow(LaunchError);
});

test("the installed app has one persistent profile that development launchers cannot select", () => {
  const daily = personalLaunch(parent);
  expect(daily).toMatchObject({ agents: { mode: "live" }, scenario: "empty", hidden: false });
  // So it has the defaults, until the person changes them in Settings.
  expect(daily.memory).toBeUndefined();
  expect(daily.profile.root).toBe(join(parent, "Octave", "personal"));
  const paths = prepareProfile(daily.profile);
  expect(prepareProfile(personalLaunch(parent).profile)).toEqual(paths);
  expect(() => prepareProfile({ ...daily.profile, kind: "development" })).toThrow(LaunchError);
  expect(() => parseLaunch(JSON.stringify({ ...daily, agents: undefined }))).toThrow(LaunchError);
});

test("a packaged build opens the personal profile only from Applications", () => {
  const checkout = join(parent, "Feature Branch");
  mkdirSync(checkout);
  const launch = (executable: string) => packagedLaunch(parent, executable, checkout).profile;
  expect(launch("/Applications/Octave.app/Contents/MacOS/Octave")).toEqual(personalLaunch(parent).profile);
  for (const app of [join(checkout, "out/Octave.app"), "/Applications/Octave.app.old", "/Applications/Copies/Octave.app"]) {
    const own = launch(join(app, "Contents/MacOS/Octave"));
    const id = developmentProfileId(checkout, "packaged");
    expect(own).toEqual({ id, kind: "development", root: join(parent, "Octave Development", "profiles", id) });
    expect(prepareProfile(own).data).toBe(join(own.root, "data"));
  }
  // Not the one of `pnpm dev`, which can be open at the same time.
  expect(launch("/tmp/Octave").id).not.toBe(developmentProfileId(checkout));
});

test("a hidden dev launcher owns its window but only a temporary launch owns its agents", () => {
  const launch = { profile: profile("a"), launchId: "test", scenario: "empty" as const, branch: "", hidden: true };
  const persistent = launchEnvironment(launch, "persistent");
  expect(persistent["OCTAVE_RUNNER_PID"]).toBe(String(process.pid));
  expect(persistent["OCTAVE_TEST_OWNER"]).toBeUndefined();
  expect(launchEnvironment(launch)["OCTAVE_TEST_OWNER"]).toBe(String(process.pid));
});
