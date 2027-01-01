import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import { Notification } from "electron";
import { notificationFor, parseSettings, readSettings } from "./notifications.ts";
import { join } from "node:path";
import { app, clipboard, dialog, protocol, ipcMain, Menu, session, shell, type BrowserWindow } from "electron";
import studioInspector from "virtual:studio-inspector";
import { designPolicy, attachment, channels, hasDesignPolicy, InvalidCommandError, maxAttachmentBytes, maxImageBytes, isLive, isPreparing, parseCommand, type BriefExportCommand, type BriefResults, type Command, type InstanceSummary, type RunStatus, type UpdateState, type WorkspaceEvent } from "@octave/contracts";
import { imageTypeOf } from "@octave/core/image";
import { localImage } from "@octave/core/local-image";
import { createDiagnostics } from "@octave/core/diagnostics";
import { attachmentMarker } from "@octave/agent-runner/attachments";
import type { AgentControl } from "../core/protocol.ts";
import { sessionFile, videoResponse } from "./session-files.ts";
import { CoreProcess } from "./core-process.ts";
import { mockupResource, readMockupResource } from "./mockup-pages.ts";
import { StudioPictures } from "./studio-pictures.ts";
import { Editors } from "./editors.ts";
import { writeHandoffFolder } from "./handoff-folder.ts";
import { launchVariable, parseLaunch, type Launch, type UpdateSource } from "./launch.ts";
import { macMenu, rebuildItem } from "./menu.ts";
import { packagedLaunch, prepareProfile, type ProfilePaths } from "./profile.ts";
import { CheckoutGuard, countPrograms, describePrograms, reportLeft } from "./terminal-host.ts";
import { registerTerminalIpc, Terminals, type RunningProgram } from "./terminal/index.ts";
import { installedApp, readUpdate } from "./update-record.ts";
import { explainFailure, LaunchWatch } from "./startup.ts";
import { Updates } from "./updates.ts";
import { createWindow, focusWindow, isTrustedSender, pageAddress } from "./window.ts";

/** What a crash left behind is ended before the core looks at the checkouts, but it must not keep Octave from starting. In milliseconds. */
const recoveryPatience = 2000;

/** A page that crashes again this soon would only keep crashing. */
const crashPause = 10_000;
/** For a window and a core that still answer to end in order after a failed launch. */
const giveUpLimit = 8000;

// No top-level await in this file. Electron only becomes ready after the file has finished, so it would wait forever under Playwright.

function start() {
  // Standard URL resolution lets Chromium resolve images created after the page loads.
  protocol.registerSchemesAsPrivileged([{ scheme: "octave-video", privileges: { standard: true, stream: true, secure: true } }, { scheme: "octave-studio", privileges: { standard: true } }]);
  const launch = app.isPackaged ? packagedLaunch(app.getPath("appData"), app.getPath("exe"), packagedCheckout() ?? app.getAppPath()) : parseLaunch(process.env[launchVariable]);
  const paths = prepareProfile(launch.profile);

  app.setName("Octave");
  app.setPath("userData", paths["user-data"]);
  app.setPath("sessionData", paths.session);
  try {
    app.setPath("logs", paths.logs);
  } catch {
    // Only Electron's own messages go there, and diagnostics do without a file.
  }
  app.setPath("temp", paths.tmp);
  app.setPath("downloads", paths.downloads);
  app.setPath("crashDumps", paths.crashes);
  // The real keychain is shared by every Electron app on this computer.
  if (launch.profile.kind !== "personal") app.commandLine.appendSwitch("use-mock-keychain");

  if (!app.requestSingleInstanceLock()) {
    console.error(`Octave is already open for profile ${launch.profile.id}. Its window has the focus now.`);
    app.exit(0);
    return;
  }
  run(launch, paths);
}

/** Where this build comes from. */
function packagedCheckout() {
  const { checkout } = JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8")) as { checkout?: unknown };
  return typeof checkout === "string" ? checkout : undefined;
}

const packagedRevision = () => app.getVersion().split("+").at(-1)!;

/** A copy elsewhere, as in a test, must never replace the installed app. */
function updateSource(launch: Launch): UpdateSource | undefined {
  if (!app.isPackaged) return launch.updates;
  if (process.platform !== "darwin" || !app.getPath("exe").startsWith(`${installedApp}/`)) return undefined;
  const checkout = packagedCheckout();
  return checkout === undefined ? undefined : { checkout, revision: packagedRevision() };
}

function run(launch: Launch, paths: ProfilePaths) {
  const { profile, launchId } = launch;
  const record = createDiagnostics(join(paths.logs, "main.jsonl"), { profileId: profile.id, launchId });
  let window: BrowserWindow | undefined;
  /** Only when it takes commands. */
  let core: CoreProcess | undefined;
  /** Also while it starts. */
  let coreProcess: CoreProcess | undefined;
  /** Known here as well, so quitting can ask without waiting for the core. */
  const background = new Set<string>();
  const liveRuns = new Map<string, RunStatus>();
  let isStopping = false;
  let isAsking = false;
  let hasStopped = false;
  let isShown = false;
  let hasBeenReady = false;
  let lastCrash = -Infinity;
  /** A signal, a hidden test or a rebuild gets no questions. */
  let isQuiet = !(launch.askBeforeQuit ?? !launch.hidden);
  record("app.started");
  let launchWatch: LaunchWatch | undefined;

  /** For good. Another try is up to the person, because a restart by itself could go wrong the same way again and again. */
  const giveUp = async (failure: Parameters<typeof explainFailure>[0], message: string) => {
    record("startup.failed", { reason: "stalled" in failure ? failure.stalled : failure.code, durationMs: launchWatch?.durationMs ?? 0 });
    console.error(message);
    isStopping = true;
    isQuiet = true;
    // A core that is stuck cannot say goodbye. Agents run in processes of their own, and keep their checkouts.
    if (core) await Promise.race([stopCore(), new Promise((resolve) => setTimeout(resolve, giveUpLimit))]);
    await coreProcess?.kill();
    if (!launch.hidden) dialog.showErrorBox("Octave could not start", explainFailure(failure));
    app.exit(1);
  };

  const updateFile = join(paths.data, "update.json");
  const terminals = new Terminals({
    resolve: ({ discussionId, repositoryId }) => {
      if (!core) throw new Error("The core has not started");
      return core.handle({ type: "terminal.place", discussionId, repositoryId });
    },
    folder: paths.data,
    record: ({ operation, outcome, reason }) => record(operation, { reason: reason ?? outcome }),
    // While Octave quits, this has to be read first.
    onLeft: (names) => {
      if (!isQuiet && !isStopping) void reportLeft(names, window);
    },
    ...(launch.terminalShell && { shell: launch.terminalShell }),
  });
  const guard = new CheckoutGuard(terminals, !isQuiet);
  registerTerminalIpc({ ipcMain, terminals, isTrusted: (event) => isTrustedSender(event, window, pageAddress(launch)) });

  const askCore = () => {
    if (!core) throw new Error("The core has not started");
    return core;
  };
  const editors = new Editors({
    file: join(paths.data, "editor.json"),
    findRepository: async (projectId, repositoryId) => askCore().handle({ type: "repository.place", projectId, repositoryId }),
    findWorktree: async (discussionId, repositoryId) => askCore().handle({ type: "terminal.place", discussionId, repositoryId }),
    record: (reason) => record("open-in", { reason }),
    // A test must never open an app of whoever runs it.
    ...(profile.kind === "test" && (launch.editors ?? { folders: [] })),
  });

  const openWindow = () => {
    if (window) return focusWindow(window, launch);
    const opened = createWindow(launch, () => {
      record("window.load-failed");
      const message = "Octave could not load its window. Build it again with pnpm build, or restart pnpm dev.";
      opened.destroy();
      // Later windows may fail while a run continues. The next attempt to open one tries again.
      if (launchWatch?.fail()) void giveUp({ code: "window-not-loaded" }, message);
      else console.error(message);
    });
    window = opened;
    isShown = false;
    launchWatch?.progress("window");
    record("window.opened");
    opened.webContents.on("render-process-gone", (_event, { reason }) => {
      record("window.crashed", { reason });
      if (isStopping || window !== opened) return;
      const isRepeated = Date.now() - lastCrash < crashPause;
      lastCrash = Date.now();
      window = undefined;
      // The replacement comes first, because the app quits without a window on some systems.
      const message = "The window crashed twice in a row. Open Octave again to retry.";
      if (!isRepeated) openWindow();
      else if (launchWatch?.fail()) void giveUp({ code: "window-crashed" }, message);
      else console.error(message);
      setImmediate(() => opened.destroy());
    });
    opened.on("closed", () => {
      if (window === opened) window = undefined;
      record("window.closed");
    });
  };

  const showUpdate = (state: UpdateState) => {
    if (state.status === "failed") record("update.failed");
    const item = Menu.getApplicationMenu()?.getMenuItemById(rebuildItem);
    if (item) item.enabled = state.status !== "running";
    window?.webContents.send(channels.updateChanged, state);
  };
  const source = updateSource(launch);
  const updates = source && new Updates({ ...source, file: updateFile, logPath: join(paths.logs, "update.log"), onChange: showUpdate });
  if (updates?.state.status === "restarted") record("update.restarted");
  const rebuild = async () => {
    record("update.started");
    await updates?.start();
    return null;
  };

  let isSettingsPending = false;
  const openSettings = () => {
    if (isStopping || !core) return;
    openWindow();
    if (isShown) window?.webContents.send(channels.openSettings);
    else isSettingsPending = true;
  };

  const settingsPath = join(paths.data, "notifications.json");
  let notifications = readSettings(settingsPath);
  let pendingDiscussion: string | undefined;

  ipcMain.handle(channels.notifications, (event, input: unknown) => {
    if (!isTrustedSender(event, window, pageAddress(launch))) throw new Error("Untrusted sender");
    if (!Notification.isSupported()) return null;
    if (input !== undefined) {
      const next = parseSettings(input);
      writeFileSync(settingsPath, JSON.stringify(next));
      notifications = next;
    }
    return notifications;
  });

  const receive = (event: WorkspaceEvent) => {
    const alert = notificationFor(event, notifications, liveRuns);
    if (alert && !isStopping && !window?.isFocused() && Notification.isSupported()) {
      try {
        const notice = new Notification({ title: "Octave", body: alert.body });
        notice.once("click", () => {
          if (isStopping) return;
          openWindow();
          if (isShown) window?.webContents.send(channels.notificationClicked, alert.discussionId);
          else pendingDiscussion = alert.discussionId;
        });
        notice.show();
      } catch {
        console.warn("Octave could not show a notification.");
      }
    }
    if (event.type === "run.changed") {
      if (isLive(event.run.status) && (launch.agents?.mode === "live" || launch.agents?.mode === "stand-in") && ["claude-code", "codex"].includes(event.run.agent.backendId)) background.add(event.run.id);
      else background.delete(event.run.id);
      if (isLive(event.run.status)) liveRuns.set(event.run.id, event.run.status);
      else liveRuns.delete(event.run.id);
    }
    // A draft of a brief also ends with the app, and it may have used something already.
    if (event.type === "brief.draft-changed") {
      const { id, status } = event.draft;
      if (status === "running" || status === "stopping") liveRuns.set(id, "streaming");
      else liveRuns.delete(id);
    }
    // A command that is cut off has to be decided about later.
    if (event.type === "implementation.changed") {
      const { id } = event.implementation;
      if (isPreparing(event.implementation) || event.implementation.completion?.status === "merging") liveRuns.set(id, "streaming");
      else liveRuns.delete(id);
    }
    if (event.type === "discussion.changed" && event.discussion.closedAt !== null) void terminals.endDiscussion(event.discussion.id);
    // While an agent draws, so most pictures are there before anyone looks.
    if (event.type === "design.synced") {
      const drawn = new Set(event.designs.replyDesigns?.filter(({ runId }) => liveRuns.has(runId)).map(({ revisionId }) => revisionId));
      for (const { id, studio, about } of event.designs.revisions) if (studio && drawn.has(id)) void pictures.get({ revisionId: id, digest: studio.digest, device: about?.device ?? "desktop" });
    }
    guard.receive(event);
    window?.webContents.send(channels.workspaceEvent, event);
  };

  /** A page of a mockup or an image in it. Scripts run in an opaque sandbox, and nothing outside of the page can be reached. */
  const studioResponse = async (url: string) => {
    const wanted = mockupResource(url);
    if (!core || !wanted) return new Response(null, { status: 404 });
    const result = await readMockupResource(core, wanted).catch(() => null);
    if (result == null) return new Response(null, { status: 404 });
    if (typeof result !== "string") {
      return new Response(result.data, { headers: {
        "Content-Type": `image/${result.type}`,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cache-Control": "no-store",
      } });
    }
    const policy = wanted.type === "design"
      ? designPolicy.replace("img-src data:", `img-src data: octave-studio://preview/${wanted.revisionId}/${wanted.digest}/`)
      : designPolicy;
    // At the end, so the page has the same structure as without it. The script removes its own element.
    const page = `${result}<script>${studioInspector.replaceAll("</script", "<\\/script")}</script>`;
    return new Response(page, { headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": policy + "; sandbox allow-scripts; script-src 'unsafe-inline' data:; worker-src 'none'; frame-src 'none'",
      "Cache-Control": "no-store",
      "X-DNS-Prefetch-Control": "off",
    } });
  };

  /** A page without files never had scripts in the preview. Here, too, none of its own may run. */
  const staticResponse = async (revisionId: string) => {
    const result = await core?.handle({ type: "design.get", revisionId }).catch(() => undefined);
    if (result?.status !== "loaded") return new Response(null, { status: 404 });
    return new Response(result.design.html.replace(/<\/?noscript[^>]*>/gi, ""), { headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": `${designPolicy}; sandbox allow-scripts; script-src 'none'; frame-src 'none'`,
      "Cache-Control": "no-store",
      "X-DNS-Prefetch-Control": "off",
    } });
  };

  const pictures = new StudioPictures({
    folder: join(paths.data, "studio-pictures"),
    respond: async (url) => {
      const page = /^octave-studio:\/\/static\/([\w-]+)$/.exec(url);
      return page ? staticResponse(page[1]!) : studioResponse(url);
    },
    addressOf: async ({ revisionId, digest }) => {
      const result = await core?.handle({ type: "design.get", revisionId }).catch(() => undefined);
      if (result?.status !== "loaded") return undefined;
      const { studio } = result.design;
      if (!studio) return digest === null ? `octave-studio://static/${revisionId}` : undefined;
      const path = `${studio.path}/index.html`;
      // The page can also be the one that was last reviewed.
      return digest !== null && (await core?.studioPreview(revisionId, digest, path)) != null ? `octave-studio://preview/${revisionId}/${digest}/${path}` : undefined;
    },
    onFailed: () => record("studio.picture-failed"),
  });

  /** This and the folder below are the only writes outside the profile. The person picks the file in a system dialog. */
  const exportFile = async (fileName: string, data: string | Buffer, filter = { name: "Markdown", extensions: ["md"] }) => {
    const options = { defaultPath: fileName, filters: [filter] };
    const { canceled, filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    if (canceled || !filePath) return { status: "cancelled" } as const;
    return writeFile(filePath, data).then(
      () => ({ status: "saved" }) as const,
      () => ({ status: "failed" }) as const,
    );
  };

  /** The window only makes the page of the design. Which design it is, and the text of the brief, come from the core. */
  const exportHandoff = async ({ revisionId, design }: BriefExportCommand): Promise<BriefResults["brief.export-folder"]> => {
    if (!core) throw new Error("The core has not started");
    const read = await core.handle({ type: "brief.bundle", revisionId });
    if (read.status === "rejected") return read;
    const { bundle } = read;
    const pages = Array.isArray(design) ? design : design ? [design] : [];
    const expected = bundle.designs ?? (bundle.design ? [bundle.design] : []);
    if (expected.length !== pages.length || expected.some((page, index) => page.id !== pages[index]?.revisionId)) return { status: "rejected", reason: "missing-design" };
    if (pages.some(page => !hasDesignPolicy(page.html))) throw new InvalidCommandError("Not a page of the Studio");
    const options = { properties: ["openDirectory" as const, "createDirectory" as const], buttonLabel: "Export here", message: "Octave makes a new folder for the brief here" };
    const { canceled, filePaths } = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    const parent = filePaths[0];
    if (canceled || parent === undefined) return { status: "cancelled" };
    const result = await writeHandoffFolder(parent, bundle, pages.map(page => page.html));
    record("brief.folder-exported", { discussionId: bundle.brief.discussionId, reason: result.status });
    return result;
  };

  /** The only way a folder of code gets into Octave: the person picks it in a system dialog. */
  const chooseRepository = async (initial?: string) => {
    const defaultPath = initial?.startsWith("~/") ? join(app.getPath("home"), initial.slice(2)) : initial;
    const options = { ...(defaultPath && { defaultPath }), properties: ["openDirectory" as const], buttonLabel: "Add", message: "Choose the folder of a Git repository" };
    const { canceled, filePaths } = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    const path = filePaths[0];
    return canceled || path === undefined || !core ? ({ status: "cancelled" } as const) : core.handle({ type: "repository.inspect", path });
  };

  const stopAndQuit = () => {
    if (isStopping) return;
    record("app.stopping");
    void stopCore().then(() => app.quit());
  };

  const askToQuit = async () => {
    isAsking = true;
    const agents = [...liveRuns.keys()].filter(id => !background.has(id)).length;
    // A rebuild was asked for in the window, which says what it does.
    const isRebuilding = readUpdate(updateFile)?.phase === "restarting";
    const programs = isRebuilding ? [] : await terminals.running();
    const isConfirmed = (agents === 0 && programs.length === 0) || (await confirmQuit(agents, programs));
    isAsking = false;
    if (isConfirmed) stopAndQuit();
    // Without a window there would be nothing left to show that Octave stayed.
    else if (!window && !isStopping) openWindow();
  };

  const confirmQuit = async (agents: number, programs: RunningProgram[]) => {
    const waiting = [...liveRuns].filter(([id, status]) => !background.has(id) && status === "waiting").length;
    const aboutAgents = `${waiting > 0 ? `${waiting === 1 ? "1 is" : `${waiting} are`} waiting for your answer. ` : ""}Stopped work shows as interrupted next time, and nothing is sent again. To keep agents running, close the window instead.`;
    const active = agents === 1 ? "1 agent is still active" : `${agents} agents are still active`;
    const running = countPrograms(programs.length);
    const { response } = await dialog.showMessageBox({
      type: "warning",
      message: agents > 0 ? active : running,
      detail: [...(agents > 0 ? [aboutAgents] : []), ...(programs.length > 0 ? [`${agents > 0 ? `${running}, and quitting ends ${programs.length === 1 ? "it" : "them"}:` : `Quitting ends ${programs.length === 1 ? "it" : "them"}:`}\n${describePrograms(programs)}`] : [])].join("\n\n"),
      buttons: ["Stay open", "Stop and quit"],
      defaultId: 0,
      cancelId: 0,
    });
    record("app.quit-answered", { reason: response === 1 ? "stop" : "stay" });
    return response === 1;
  };

  const stopCore = async () => {
    isStopping = true;
    launchWatch?.close();
    pictures.close();
    // Give pagehide a chance to save the last edit before the core stops.
    // A renderer that hangs must not block quitting.
    const opened = window;
    if (opened && !opened.isDestroyed()) {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 1000);
        opened.once("closed", () => {
          clearTimeout(timeout);
          resolve();
        });
        opened.close();
      });
    }
    const left = await terminals.close();
    if (left.length > 0 && !isQuiet) await reportLeft(left);
    await coreProcess?.stop();
    hasStopped = true;
  };

  const handle = (command: Command) => {
    if (command.type === "instance.summary") {
      return {
        profileId: profile.id,
        profileKind: profile.kind,
        ...(app.isPackaged ? { buildRevision: packagedRevision() } : source && { buildRevision: source.revision }),
        canUpdate: updates !== undefined,
        branch: launch.branch,
        launchId,
        scenario: launch.scenario,
        electronVersion: process.versions.electron,
      } satisfies InstanceSummary;
    }
    if (command.type === "window.ready") {
      const isUsable = command.shows === "workspace";
      // Too late. The launch was given up, and its end is under way.
      if (isStopping) return null;
      record(isUsable ? "window.ready" : "window.failed");
      if (isUsable && launchWatch?.succeed()) {
        record("startup.usable", { durationMs: launchWatch.durationMs });
        core?.startBackground();
      }
      // The page says so itself, and the person can read it there. It is no start, so nothing else begins.
      if (!isUsable && launchWatch?.fail()) record("startup.failed", { reason: "workspace-unavailable", durationMs: launchWatch.durationMs });
      // A page that reloads during development must not take the focus from the editor.
      if (window && !isShown) {
        if (launch.keepFocus && !launch.hidden && !hasBeenReady) window.showInactive();
        else focusWindow(window, launch);
      }
      if (pendingDiscussion) {
        window?.webContents.send(channels.notificationClicked, pendingDiscussion);
        pendingDiscussion = undefined;
      }
      if (isSettingsPending) {
        window?.webContents.send(channels.openSettings);
        isSettingsPending = false;
      }
      isShown = true;
      hasBeenReady = true;
      return null;
    }
    if (command.type === "attachment.save") {
      const id = randomUUID();
      const folder = join(paths.data, "attachments", id);
      // Reserve the working copy's .gitignore for Octave.
      const name = command.name.toLowerCase() === ".gitignore" ? "attached.gitignore" : command.name;
      const file = join(folder, name);
      return mkdir(folder, { recursive: true, mode: 0o700 })
        .then(() => writeFile(join(folder, ".gitignore"), attachmentMarker(id), { flag: "wx" }))
        .then(() => writeFile(file, command.bytes, { flag: "wx", mode: 0o600 }))
        .then(() => attachment(id, name));
    }
    if (command.type === "attachment.load") return localImage(join(paths.data, "attachments", command.attachmentId, command.name), maxAttachmentBytes);
    if (command.type === "text.copy") {
      return Promise.resolve(clipboard.writeText(command.text)).then(() => null);
    }
    if (command.type === "link.open") {
      return shell.openExternal(command.address).then(
        () => ({ status: "opened" as const }),
        () => ({ status: "failed" as const }),
      );
    }
    if (command.type === "editor.look") return editors.look();
    if (command.type === "editor.choose") return editors.choose(command.editorId);
    if (command.type === "editor.open") return editors.open(command.target, command.editorId);
    if (command.type === "update.look") return updates ? updates.look() : null;
    if (command.type === "update.start") return rebuild();
    if (command.type === "update.open-log") return shell.openPath(join(paths.logs, "update.log")).then((problem) => ({ status: problem ? ("failed" as const) : ("opened" as const) }));
    if (command.type === "brief.export") return exportFile(command.fileName, command.text);
    if (command.type === "brief.export-folder") return exportHandoff(command);
    if (command.type === "design.picture") return pictures.get(command.wanted);
    if (command.type === "design.export") return exportFile(command.fileName, command.html, { name: "HTML", extensions: ["html"] });
    if (command.type === "repository.choose") return chooseRepository(command.defaultPath);
    if (!core) throw new Error("The core has not started");
    if (command.type === "workspace.get") launchWatch?.progress("workspace");
    if (command.type === "session.file") return sessionFile(core, paths.data, command.file, command.action, {
      pick: async (name) => {
        const options = { defaultPath: join(app.getPath("downloads"), name) };
        const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
        return result.canceled ? undefined : result.filePath;
      },
      reveal: (path) => shell.showItemInFolder(path),
    });
    if (command.type === "image.export") {
      // Save the bytes being displayed, even if the agent has replaced the file.
      const bytes = Buffer.from(command.data, "base64");
      const mediaType = imageTypeOf(bytes);
      if (!mediaType || bytes.length > maxImageBytes || bytes.toString("base64") !== command.data) return { status: "failed" as const };
      const extension = mediaType === "image/x-icon" ? "ico" : mediaType.slice(6);
      const stem = command.fileName.replace(/\.[^.]*$/, "").replace(/[^\p{L}\p{N}_-]/gu, "-").slice(0, 80);
      return exportFile(`${stem || "image"}.${extension}`, bytes, { name: "Image", extensions: [extension] });
    }
    if (command.type === "completion.clean-up" || command.type === "completion.merge") {
      const running = core;
      return guard.handle(command, window, () => running.handle(command));
    }
    return core.handle(command);
  };

  ipcMain.handle(channels.command, (event, input: unknown) => {
    if (!isTrustedSender(event, window, pageAddress(launch))) {
      record("command.rejected", { reason: "sender" });
      throw new Error("This page may not send commands");
    }
    try {
      return handle(parseCommand(input));
    } catch (error) {
      if (error instanceof InvalidCommandError) record("command.rejected", { reason: "payload" });
      throw error;
    }
  });

  app.on("second-instance", () => {
    record("app.second-launch");
    if (core && !isStopping) openWindow();
  });
  app.on("activate", () => {
    if (core && !isStopping) openWindow();
  });
  app.on("window-all-closed", () => {
    // On macOS the app and its runs stay alive without a window.
    if (process.platform !== "darwin") app.quit();
  });
  app.on("before-quit", (event) => {
    if (hasStopped) return;
    // Also for a second quit, which would otherwise overtake the core while it closes the database.
    event.preventDefault();
    if (isStopping || isAsking) return;
    if (!isQuiet && ([...liveRuns.keys()].some(id => !background.has(id)) || terminals.hasOpen())) void askToQuit();
    else stopAndQuit();
  });

  void app.whenReady().then(async () => {
    // A launcher or terminal that ends Octave cannot answer a question. Chromium installs its own handlers while it
    // starts and turns these signals into a normal quit, so handlers from before this point would be replaced.
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => {
      isQuiet = true;
      stopAndQuit();
    });
    // A killed test runner cannot close its hidden window. Leave personal and visible sessions alone.
    const runner = Number(process.env["OCTAVE_RUNNER_PID"]);
    if (launch.hidden && profile.kind !== "personal" && Number.isSafeInteger(runner) && runner > 0) {
      setInterval(() => {
        try {
          process.kill(runner, 0);
        } catch (error) {
          // A permission error does not mean the launcher has exited.
          if ((error as NodeJS.ErrnoException).code === "ESRCH") stopAndQuit();
        }
      }, 2_000).unref();
    }
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(permission === "fullscreen" && details.isMainFrame && contents === window?.webContents && details.requestingUrl === pageAddress(launch));
    });
    session.defaultSession.setPermissionCheckHandler(() => false);
    protocol.handle("octave-video", request => core
      ? videoResponse(core, paths.data, request).catch(() => new Response(null, { status: 404 }))
      : new Response(null, { status: 503 }));
    // A separate response policy allows scripts in an opaque sandbox without relaxing the app's script policy.
    protocol.handle("octave-studio", async ({ url }) => {
      const picture = /^octave-studio:\/\/picture\/([a-f0-9]{64})$/.exec(url);
      if (!picture) return studioResponse(url);
      const data = await pictures.read(picture[1]!);
      return new Response(data ? new Uint8Array(data) : null, { status: data ? 200 : 404, headers: { "Content-Type": "image/jpeg", "X-Content-Type-Options": "nosniff", "Cache-Control": "max-age=31536000, immutable" } });
    });
    if (process.platform === "darwin") {
      Menu.setApplicationMenu(macMenu({
        onSettings: openSettings,
        ...(updates && {
          onRebuild: () => {
            if (isStopping || !core) return;
            // Without a window, nobody would see how it goes.
            if (!window) openWindow();
            void rebuild();
          },
        }),
      }));
      if (updates) showUpdate(updates.state);
    }
    if (!launch.hidden) app.dock?.setIcon(join(import.meta.dirname, "icon.png"));

    launchWatch = new LaunchWatch({
      patience: launch.startupPatience,
      onStage: (stage, durationMs) => record("startup.stage", { reason: stage, durationMs }),
      onStalled: (stage) => void giveUp({ stalled: stage }, `Octave did not get ready. It made no more progress at this stage: ${stage}.`),
    });
    await Promise.race([terminals.recover(), new Promise((resolve) => setTimeout(resolve, recoveryPatience))]);

    // A hidden development launcher may exit while its supervised agents keep working.
    const testOwner = Number(process.env["OCTAVE_TEST_OWNER"]);
    const starting = new CoreProcess(
      {
        profileId: profile.id,
        launchId,
        scenario: launch.scenario,
        backupBeforeMigration: profile.kind === "personal",
        databasePath: join(paths.data, "octave.db"),
        logPath: join(paths.logs, "core.jsonl"),
        ...(launch.stepDelay !== undefined && { stepDelay: launch.stepDelay }),
        allowAgentControl: profile.kind === "test",
        ...(profile.kind !== "personal" && Number.isSafeInteger(testOwner) && testOwner > 0 && { testOwner }),
        agentFolder: join(paths.data, "agent-folders"),
        implementationFolder: join(paths.data, "implementations"),
        ...(launch.agents && { agents: launch.agents }),
        ...(launch.memory && { memory: launch.memory }),
      },
      {
        temporaryFolder: paths.tmp,
        onProgress: (stage, step) => launchWatch?.progress(stage, step),
        onEvent: receive,
        onExit: () => {
          record("core.stopped");
          background.clear();
          liveRuns.clear();
          if (isStopping) return;
          window?.webContents.send(channels.coreStopped);
        },
      },
    );
    coreProcess = starting;
    try {
      await starting.ready;
    } catch (error) {
      const code = (error as Error).message;
      // Otherwise it was given up before, or the person quits.
      if (launchWatch.fail()) await giveUp({ code }, `Octave could not open profile ${profile.id}: ${code}`);
      return;
    }
    // A late answer opens nothing any more.
    if (isStopping) return;
    core = starting;
    if (profile.kind === "test") {
      Object.assign(globalThis, { octaveTest: { controlAgent: (control: AgentControl) => starting.controlAgent(control) } });
    }
    openWindow();
  });
}

try {
  start();
} catch (error) {
  // Every message here is written by Octave and has no path in it.
  console.error(`Octave did not start: ${error instanceof Error ? error.message : "unknown error"}`);
  app.exit(1);
}
