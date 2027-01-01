import { useShortcuts } from "./ui/keys.ts";
import type { AgentCatalog, AgentQuota } from "@octave/contracts";
import { useState } from "react";
import { summarizeQuota } from "./quota-text.ts";
import { trackedAgents, useQuotaTime } from "./subscriptions.tsx";
import { AgentLogo } from "./agent-logo.tsx";
import "./subscription-row.css";

export function SubscriptionRow({ catalog, quotas, active, onUsage }: { active: boolean; onUsage: () => void; catalog: AgentCatalog; quotas: AgentQuota[] }) {
  const [open, setOpen] = useState<string>();
  const now = useQuotaTime();
  useShortcuts("interaction", open ? [{ key: "Escape", editing: true, run: () => setOpen(undefined) }] : []);

  const providers = trackedAgents(catalog, quotas).sort((a, b) => a.id === "codex" ? -1 : b.id === "codex" ? 1 : 0);

  return (
    <section className="quota-row" aria-label="Subscription limits">
      {providers.map(({ id, name }) => {
        const { details, selected, left, percent, updated, pace, note } = summarizeQuota(quotas.find((quota) => quota.backendId === id), now);
        const label = [name, left === null ? note : `${percent} left`, selected?.label, pace?.title].filter(Boolean).join(", ");
        return (
          <div key={id} className="quota-provider" data-tone={pace?.tone} data-provider={id}
            role="group" tabIndex={0} aria-label={label} aria-describedby={open === id ? `quota-${id}` : undefined}
            onPointerEnter={() => setOpen(id)} onPointerLeave={() => setOpen(document.activeElement?.getAttribute("data-provider") ?? undefined)}
            onFocus={() => setOpen(id)} onBlur={() => setOpen(undefined)}>
            <div className="quota-summary" aria-hidden>
              <div><AgentLogo id={id} name="" size={15} /><span>{id === "claude-code" ? "Claude" : name}</span><b>{percent}</b></div>
              <div className="quota-track" data-unknown={left === null}>{left !== null && <i style={{ width: `${left}%` }} />}</div>
            </div>
            {open === id && (
              <div className="quota-tip" role="tooltip" id={`quota-${id}`}>
                <header><b>{name}</b><small>{updated}</small></header>
                {details.map((item) => (
                  <div className="quota-detail" key={item.id}>
                    <span>{item.label}</span>
                    {selected === item ? <strong>{item.value}</strong> : <span>{item.value}</span>}
                    <small>{item.reset}</small>
                  </div>
                ))}
                {pace && (pace.explanation || !selected) && <p><strong>{pace.title}.</strong> {pace.explanation}</p>}
                {note && <p>{note}</p>}
              </div>
            )}
          </div>
        );
      })}
      <button className="open-usage" aria-label="Usage" data-tip="Usage" aria-current={active ? "page" : undefined} onClick={onUsage}>
        <svg aria-hidden width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M3 13V9M8 13V3M13 13V6" /></svg>
      </button>
    </section>
  );
}
