import { client, methods, PROTOCOL_VERSION, type ClientContext } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { AccountProblem } from "@octave/contracts";
import { SessionError } from "./events.ts";

/** How one account check went. Only codes and milliseconds, because everything else about an account is private. */
export interface AccountCheck {
  /** `null` when the agent reported a subscription. */
  problem: AccountProblem | null;
  /** From the start of the adapter until it could be asked. */
  adapterMs: number;
  /** Until it answered the request, or until Octave gave up on that. */
  requestMs: number;
  /** From that answer until the status arrived, or until Octave gave up. Missing when the request got no answer. */
  statusMs?: number;
}

/** How long an agent may take to say who is signed in, from the question on. */
export const accountLimit = 20_000;

const clientInfo = { name: "octave", version: "0.0.0" };
export const signInCode = -32000;
/** What the adapters call an account that is no subscription. */
const otherKinds = ["api_key", "gateway", "external"];

/** Never passes on the kind itself, because an adapter could put anything there. */
function judge(status: unknown): AccountProblem | null {
  const kind = (status as { kind?: unknown } | null | undefined)?.kind;
  if (kind === undefined || kind === null || kind === "") return "account-empty";
  if (kind === "account") return null;
  if (kind === "none") return "account-signed-out";
  return otherKinds.includes(kind as string) ? "account-not-subscription" : "account-unknown-kind";
}

interface ClientOptions {
  /** When the start of the adapter began, on the clock of `performance`. */
  startedAt?: number;
  /** Hears the result of the first check, before it takes effect. */
  onAccount?: ((check: AccountCheck) => void) | undefined;
}

export function connectClient(capabilities: { _meta?: Record<string, unknown> } = {}, { startedAt = performance.now(), onAccount }: ClientOptions = {}) {
  let status: { value: unknown } | undefined;
  let readyAt: number | undefined;
  let askedAt: number | undefined;
  let answeredAt: number | undefined;
  let isReported = false;
  const known = Promise.withResolvers<void>();
  const app = client(clientInfo).onNotification("_auth/status_update", (params) => params as { authStatus?: unknown } | undefined, ({ params }) => {
    status = { value: params?.authStatus };
    known.resolve();
  });

  const report = (problem: AccountProblem | null) => {
    if (isReported) return;
    isReported = true;
    const now = performance.now();
    const asked = askedAt ?? now;
    onAccount?.({
      problem,
      adapterMs: Math.round((readyAt ?? now) - startedAt),
      requestMs: Math.round((answeredAt ?? now) - asked),
      ...(answeredAt !== undefined && { statusMs: Math.round(now - answeredAt) }),
    });
  };
  const refuse = (problem: AccountProblem, cause?: unknown) => {
    report(problem);
    const reason = problem === "account-signed-out" ? "signed-out" : problem === "account-request-failed" ? "start-failed" : "billing-unclear";
    return new SessionError(reason, cause, problem);
  };

  return {
    app,
    initialize: async (agent: ClientContext) => {
      const answer = await agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, info: clientInfo, capabilities });
      readyAt = performance.now();
      return answer;
    },
    /** For a refusal that came with the answer to another request, before the account status. */
    refusedSignIn: (cause: unknown) => refuse("account-signed-out", cause),
    /** Refuses everything that is not clearly a subscription. Asked again right before a message is sent. */
    async requireSubscription(agent: ClientContext, limit = accountLimit) {
      askedAt = performance.now();
      answeredAt = undefined;
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, limit)));
      // The answer itself does not tell a key from a subscription. Asking makes the adapter look, and the notification does.
      const reported = agent.request(methods.agent.auth.status, {}).then(() => {
        answeredAt = performance.now();
        return known.promise;
      });
      try {
        await Promise.race([reported, late]);
      } catch (error) {
        throw refuse((error as { code?: unknown }).code === signInCode ? "account-signed-out" : "account-request-failed", error);
      } finally {
        clearTimeout(timer);
      }
      const problem = status ? judge(status.value) : "account-no-status";
      if (problem) throw refuse(problem);
      // A status from before the question may be out of date, so it does not count without an answer.
      if (answeredAt === undefined) throw refuse("account-no-status");
      report(null);
    },
  };
}
