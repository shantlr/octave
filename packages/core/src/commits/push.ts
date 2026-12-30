import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import type { CommitsCommand, CommitsResults } from "@octave/contracts";
import { gitText, type GitOptions } from "../review/git.ts";

type Request = Extract<CommitsCommand, { type: "commits.push" }>;
const stop = (message: string) => ({ status: "blocked", message }) as const;
const stale = stop("The branch or destination changed. Fetch and review again.");

async function preview(path: string, request: Request, options: GitOptions) {
  const { branch, tip, repositoryId, projectId } = request;
  const read = (...args: string[]) => gitText(path, args, options);
  const local = "refs/heads/" + branch;
  const format = "%(refname)%00%(objectname)%00%(symref)%00%(upstream)";
  const row = await read("for-each-ref", "--format=" + format, local);
  const [ref, head, symbolic, upstream] = row?.split("\0") ?? [];
  if (ref !== local || head !== tip || symbolic) return stale;

  const remotes = (await read("remote"))?.split("\n").filter(Boolean) ?? [];
  if (!remotes.length) return stop("No remote available. Add a remote to publish or push.");
  const tracked = await read("config", "--get-all", "branch." + branch + ".remote");
  const merge = await read("config", "--get-all", "branch." + branch + ".merge");
  const publish = merge === undefined;
  const remote = publish ? request.remote ?? remotes[0]! : tracked ?? "origin";
  if (!remotes.includes(remote) || remote.startsWith("-") || (!publish && (!merge.startsWith("refs/heads/") || merge.includes("\n") || !upstream?.startsWith("refs/remotes/")))) {
    return stop("The configured upstream is unavailable. Check branch tracking and fetch again.");
  }
  const target = publish ? local : merge;
  const destination = remote + "/" + target.slice("refs/heads/".length);
  const tracking = publish ? "refs/remotes/" + destination : upstream!;
  const base = await read("rev-parse", "--verify", "--quiet", tracking);
  const url = await read("remote", "get-url", "--push", "--all", remote);
  if (!url || url.includes("\n") || url !== await read("remote", "get-url", remote)) {
    return stop("This remote has multiple or separate push destinations. Check its configuration.");
  }
  let blocked: string | null = null;
  const commits: { hash: string; subject: string }[] = [];
  if (publish && base) blocked = destination + " already exists. Choose a different remote.";
  if (!publish) {
    if (!base) blocked = "Upstream unavailable. Fetch and review again.";
    else if (base === tip) blocked = "Up to date";
    else {
      const counts = await read("rev-list", "--left-right", "--count", base + "..." + tip);
      const [behind, ahead] = counts!.split(/\s+/).map(Number);
      if (behind) blocked = ahead ? "Branches have diverged. Integrate remote changes first." : "Behind upstream. Update the local branch first.";
      else {
        const log = await read("log", "--format=%H%x00%s", base + ".." + tip);
        for (const line of log!.split("\n")) {
          const [hash, subject] = line.split("\0");
          commits.push({ hash: hash!, subject: subject || "(No subject)" });
        }
        if (!ahead || commits.length !== ahead) return stale;
      }
    }
  }
  const folder = await stat((await read("rev-parse", "--absolute-git-dir"))!);
  const snapshot = { path, projectId, repositoryId, inode: folder.ino, device: folder.dev, branch, tip, tracked, tracking, target, remote, url, base, commits, publish };
  const review = createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
  return { status: "preview" as const, publish, destination, remote, remotes, commits, review, blocked, target, base };
}

export async function pushBranch(path: string, request: Request, network: GitOptions): Promise<CommitsResults["commits.push"]> {
  const options = { ...network, variables: { ...network.variables, GIT_NO_REPLACE_OBJECTS: "1" } };
  const plan = await preview(path, request, options);
  if (plan.status === "blocked" || !request.review) return plan;
  const { publish, remote, target, base, destination } = plan;
  if (plan.blocked) return stop(plan.blocked);
  if (plan.review !== request.review) return stale;

  const advertised = await gitText(path, ["ls-remote", "--refs", remote, target], options);
  if (advertised === undefined) return stop("Could not check the remote. Check access and review again.");
  const currentTip = advertised.split("\n").find((line) => line.endsWith("\t" + target))?.split("\t")[0];
  if (publish && currentTip) return stop(destination + " already exists. Nothing was published.");
  if (currentTip !== base) return stale;

  // Network discovery can take minutes. Recheck the local state after it.
  const latest = await preview(path, request, options);
  if (latest.status !== "preview" || latest.blocked || latest.review !== request.review) return stale;

  // Require the exact reviewed fast-forward (or an absent ref) even if another
  // writer updates the remote between discovery and receive-pack.
  const result = await gitText(path, [
    "push", "--porcelain", "--no-follow-tags", "--no-recurse-submodules",
    "--force-with-lease=" + target + ":" + (base ?? ""), remote, request.tip + ":" + target,
  ], { ...options, config: [...(network.config ?? []), ["remote." + remote + ".mirror", "false"]] });
  if (!result || !result.split("\n").some((line) => line.startsWith(publish ? "*\t" : " \t"))) {
    return stop(publish ? "Could not create " + destination + ". It may already exist. Check access and fetch again." : "Push rejected or destination changed. Fetch and review again. Local commits are safe.");
  }
  if (publish) {
    const current = await gitText(path, ["rev-parse", "--verify", "--quiet", "refs/heads/" + request.branch], options);
    if (current !== request.tip || await gitText(path, ["branch", "--set-upstream-to=refs/remotes/" + destination, request.branch], options).catch(() => undefined) === undefined) {
      return stop("Published to " + destination + ", but could not set the upstream. Check local tracking.");
    }
  }
  return { status: "sent" };
}
