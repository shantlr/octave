import type { AgentCatalog, AgentQuota } from "@octave/contracts";
import { useEffect, useState } from "react";
import { describeQuota } from "./quota-text.ts";

/** Only the words get older. Nobody is asked for new numbers. */
const redrawTime = 30_000;

export function useQuotaTime() {
  const [, redraw] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => redraw((count) => count + 1), redrawTime);
    return () => clearInterval(timer);
  }, []);
  return Date.now();
}

/** What the agents last said about their subscriptions, next to the choice between them. It never changes the choice. */
export function Subscriptions({ catalog, quotas, backendId }: { catalog: AgentCatalog; quotas: AgentQuota[]; backendId: string | undefined }) {
  const now = useQuotaTime();
  const chosen = catalog.backends.find(({ id }) => id === backendId);

  return (
    <section className="subscriptions" aria-label="Subscriptions">
      {chosen?.kind === "sample" && (
        <div className="subscription">
          <div className="line">
            <h4>{chosen.name}</h4>
            <span>No subscription</span>
          </div>
        </div>
      )}
      {catalog.backends
        .filter(({ kind }) => kind === "live")
        .map(({ id, name }) => {
          const { state, limits, note } = describeQuota(quotas.find((quota) => quota.backendId === id), now);
          return (
            <div key={id} className="subscription" role="group" aria-label={`${name} subscription`}>
              <div className="line">
                <h4>{name}</h4>
                <span>{state}</span>
              </div>
              {limits.map((limit) => (
                <div key={limit.id} className={`limit ${limit.isOld ? "old" : ""}`}>
                  <span>{limit.label}</span>
                  <span className="amount">{limit.value}</span>
                  <i aria-hidden>{limit.left !== null && <b style={{ width: `${limit.left}%` }} />}</i>
                  <small>{limit.reset}</small>
                </div>
              ))}
              <small>{note}</small>
            </div>
          );
        })}
    </section>
  );
}
