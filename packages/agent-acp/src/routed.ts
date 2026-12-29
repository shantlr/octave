import type { AgentCatalog } from "@octave/contracts";
import type { AgentConnection, AgentConnector, AgentMessage, AgentRun, SteerableConnection, SteerableMessage } from "@octave/core";

type SteerableConnector = AgentConnector & Required<Pick<AgentConnector, "connectSteerable" | "canIsolate" | "connectIsolated">>;

/** Keeps sample data and real agents apart. */
export class RoutedConnector implements AgentConnector {
  readonly #sample: SteerableConnector;
  readonly #live: SteerableConnector;

  constructor(sample: SteerableConnector, live: SteerableConnector) {
    this.#sample = sample;
    this.#live = live;
  }

  get catalog(): AgentCatalog {
    return { backends: [...this.#live.catalog.backends, ...this.#sample.catalog.backends] };
  }

  onCatalogChange(listener: (catalog: AgentCatalog) => void) {
    for (const connector of [this.#sample, this.#live]) connector.onCatalogChange(() => listener(this.catalog));
  }

  restoreCatalog(cached: AgentCatalog) {
    for (const connector of [this.#sample, this.#live]) connector.restoreCatalog(cached);
  }

  async refreshCatalog(force?: boolean) {
    await Promise.all([this.#sample, this.#live].map((connector) => connector.refreshCatalog(force)));
  }

  /** Only a message of a person that names a real agent gets to one. Everything else is played from a script. */
  connect(run: AgentRun, onMessage: (message: AgentMessage) => void): AgentConnection {
    return this.#for(run).connect(run, onMessage);
  }

  connectSteerable(run: AgentRun, onMessage: (message: SteerableMessage) => void): SteerableConnection {
    return this.#for(run).connectSteerable(run, onMessage);
  }

  offersTool(backendId: string) {
    return this.#owning(backendId).offersTool?.(backendId) === true;
  }

  canResearchDraft(backendId: string) {
    const owner = this.#owning(backendId);
    return !!owner.connectDraft && owner.canResearchDraft?.(backendId) === true;
  }

  connectDraft(run: AgentRun, onMessage: (message: AgentMessage) => void) {
    const owner = this.#for(run);
    if (!owner.connectDraft || !owner.canResearchDraft?.(run.selection.backendId)) throw new Error("Research unavailable");
    return owner.connectDraft(run, onMessage);
  }

  canIsolate(backendId: string) {
    return this.#owning(backendId).canIsolate(backendId);
  }

  connectIsolated(run: AgentRun, onMessage: (message: AgentMessage) => void): AgentConnection {
    return this.#for(run).connectIsolated(run, onMessage);
  }

  #owning(backendId: string) {
    return this.#live.catalog.backends.some(({ id }) => id === backendId) ? this.#live : this.#sample;
  }

  #for(run: AgentRun) {
    const isLive = run.origin === "user" && this.#live.catalog.backends.some(({ id }) => id === run.selection.backendId);
    return isLive ? this.#live : this.#sample;
  }
}
