import type { AgentCatalog } from "@octave/contracts";
import type { AgentConnection, AgentConnector, AgentMessage, AgentRun } from "@octave/core";

/** Keeps sample data and real agents apart. */
export class RoutedConnector implements AgentConnector {
  readonly #sample: AgentConnector;
  readonly #live: AgentConnector;

  constructor(sample: AgentConnector, live: AgentConnector) {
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

  refreshCatalog() {
    for (const connector of [this.#sample, this.#live]) connector.refreshCatalog();
  }

  /** Only a message of a person that names a real agent gets to one. Everything else is played from a script. */
  connect(run: AgentRun, onMessage: (message: AgentMessage) => void): AgentConnection {
    const isLive = run.origin === "user" && this.#live.catalog.backends.some(({ id }) => id === run.selection.backendId);
    return (isLive ? this.#live : this.#sample).connect(run, onMessage);
  }
}
