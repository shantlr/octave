import type { AgentCatalog, AgentQuota } from "@octave/contracts";
import { useEffect, useState } from "react";
import { summarizeQuota } from "./quota-text.ts";
import { useQuotaTime } from "./subscriptions.tsx";
import codexIcon from "./codex.svg";
import "./subscription-row.css";

function ProviderIcon({ id }: { id: string }) {
  if (id === "codex") return <img src={codexIcon} width="15" height="15" alt="" />;
  return (
    <svg aria-hidden width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.55">
      <path stroke="#cf6442" d="M12 2v20M2 12h20M7 3l10 18M3 7l18 10M17 3 7 21M21 7 3 17" />
    </svg>
  );
}

export function SubscriptionRow({ catalog, quotas }: { catalog: AgentCatalog; quotas: AgentQuota[] }) {
  const [open, setOpen] = useState<string>();
  const now = useQuotaTime();
  useEffect(() => {
    if (!open) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(undefined);
    }
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [open]);

  const providers = catalog.backends.filter(({ kind }) => kind === "live").sort((a, b) => a.id === "codex" ? -1 : b.id === "codex" ? 1 : 0);
  if (!providers.length) return null;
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
              <div><ProviderIcon id={id} /><span>{id === "claude-code" ? "Claude" : name}</span><b>{percent}</b></div>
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
    </section>
  );
}
