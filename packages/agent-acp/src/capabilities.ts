import type { AgentBackend, AgentOption, UnavailableReason } from "@octave/contracts";
import { methods, type SessionConfigOption } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import { accountLimit, connectClient, type AccountCheck } from "./account.ts";
import type { Adapter } from "./adapter.ts";
import { SessionError } from "./events.ts";
import type { Provider } from "./providers.ts";
import { currentValue, listValues } from "./session.ts";

/** An empty list means that this backend has no such control. */
export type Capabilities = Pick<AgentBackend, "models" | "thinkingLevels" | "defaults"> & { adapterVersion: string };

export type Discovery = { status: "available"; capabilities: Capabilities } | { status: "unavailable"; reason: UnavailableReason };

const reasons: UnavailableReason[] = ["not-installed", "signed-out", "billing-unclear", "start-failed", "start-timeout"];

/** With this, the adapters add to each model which thinking levels it has. Only used here, because it changes sessions in other ways too. */
const withThinkingPerModel = { _meta: { jetbrains: { air: {} } } };

export interface DiscoverOptions {
  timeout?: number;
  /** For the account status alone. */
  accountLimit?: number | undefined;
  startedAt?: number;
  onAccount?: (check: AccountCheck) => void;
}

/** Asks what a backend offers. No session is stored and no message is sent, so this uses none of the subscription. */
export async function discover(provider: Provider, adapter: Adapter, cwd: string, { timeout = 40_000, accountLimit: limit = accountLimit, startedAt, onAccount }: DiscoverOptions = {}): Promise<Discovery> {
  let isOver = false;
  const { app, initialize, requireSubscription } = connectClient(withThinkingPerModel, { ...(startedAt !== undefined && { startedAt }), onAccount: (check) => isOver || onAccount?.(check) });
  const connection = app.connect(adapter.stream);
  const { agent } = connection;
  let timer: NodeJS.Timeout | undefined;
  try {
    const ask = async (): Promise<Discovery> => {
      const { info } = await initialize(agent);
      const [{ configOptions = [] }] = await Promise.all([
        agent.request(methods.agent.session.options, { cwd, ...(provider.sessionMeta && { _meta: provider.sessionMeta }) }),
        requireSubscription(agent, limit),
      ]);
      return { status: "available", capabilities: readCapabilities(provider, info.version, configOptions) };
    };
    const lost = adapter.exited.then((how) => {
      throw new SessionError(how === "not-started" ? "not-installed" : "start-failed");
    });
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new SessionError("start-timeout")), timeout)));
    return await Promise.race([ask(), lost, late]);
  } catch (error) {
    const reason = error instanceof SessionError ? reasons.find((known) => known === error.reason) : (error as { code?: unknown }).code === -32000 ? "signed-out" : undefined;
    return { status: "unavailable", reason: reason ?? "start-failed" };
  } finally {
    isOver = true;
    clearTimeout(timer);
    connection.close();
    await adapter.stop();
  }
}

function readCapabilities(provider: Provider, version: string, options: SessionConfigOption[]): Capabilities {
  const model = options.find(({ configId }) => configId === provider.options.model);
  const thinking = options.find(({ configId }) => configId === provider.options.thinking);
  const levels = thinking ? listValues(thinking).map(toChoice) : [];
  const names = new Map(levels.map((level) => [level.id, level]));
  return {
    adapterVersion: version,
    models: (model ? listValues(model) : []).map((entry) => {
      const { reasoningEfforts } = ((entry._meta?.["jetbrains"] as { air?: { reasoningEfforts?: { values?: string[] } } } | undefined)?.air ?? {});
      return { ...toChoice(entry), thinkingLevels: (reasoningEfforts?.values ?? []).map((id) => names.get(id) ?? { id, name: id.charAt(0).toUpperCase() + id.slice(1) }) };
    }),
    thinkingLevels: levels,
    defaults: { modelId: currentValue(model), thinkingId: currentValue(thinking) },
  };
}

function toChoice({ value, name, description }: { value: string; name: string; description?: string | null }): AgentOption {
  return { id: value, name, ...(description && { description }) };
}
