import { Opal } from "./ui/opal.tsx";
import { Popover } from "./ui/popover.tsx";
import type { ReplyUsage, Run, UsageResult } from "@octave/contracts";
import { useEffect, useId, useLayoutEffect, useState } from "react";
import { Icon } from "./controls.tsx";
import { describeModel, describeTotal, formatCount, formatDate, formatPrice, formatUsd } from "./usage-text.ts";

/** What a finished reply used. Asked for when it opens, so nothing counts along while an agent works. */
export function ReplyDetails({ run, backendName, onHold, label = "Reply details" }: { run: Pick<Run, "id" | "usage">; /** Something else than a reply can have used an agent. */ label?: string; backendName: string; /** Keeps the thread where it is. */ onHold: (isHeld: boolean, holder: string) => void }) {
  const id = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [result, setResult] = useState<UsageResult | "failed">();

  // Text that arrives below would otherwise take the button away, and the details with it.
  useLayoutEffect(() => {
    if (!isOpen) return;
    onHold(true, id);
    return () => onHold(false, id);
  }, [isOpen, onHold, id]);

  useEffect(() => {
    if (!isOpen) return;
    let isCurrent = true;
    window.octave.getUsage(run.id).then(
      (loaded) => isCurrent && setResult(loaded),
      () => isCurrent && setResult("failed"),
    );
    return () => {
      isCurrent = false;
    };
  }, [isOpen, run]);

  return (
    <>
      <button type="button" className="quiet" aria-label={label} title={label} popoverTarget={id}>
        <Icon name="details" />
      </button>
      <Popover id={id} className={`popover details ${result ? "" : "loading"}`} role="dialog" aria-label={label} onBeforeToggle={({ newState }) => setIsOpen(newState === "open")}>
        <Opal waiting={isOpen && !result} label="Loading reply details" />
        {result && (result !== "failed" && result.status === "loaded" ? <Usage usage={result.usage} run={run} backendName={backendName} /> : <span role="alert">The details could not be read. Close this and try again.</span>)}
      </Popover>
    </>
  );
}

/** Why a reply that never reached a provider now has no price. */
const unpriced = {
  replay: "Played from a recording. It used nothing now, so it has no price.",
  sample: "A sample reply from a script. No model was used.",
  unknown: "This reply is from before Octave kept prices.",
};

const leftOut: Record<ReplyUsage["leftOut"][number], string> = {
  "other-models": "Subagents and helper calls may be missing. Claude Code does not report them when a message continues a discussion.",
  "earlier-answers": "The agent answered several times, and only the last answer was reported.",
};

function Usage({ usage, run, backendName }: { usage: ReplyUsage; run: Pick<Run, "id" | "usage">; backendName: string }) {
  const { report, source, apiEquivalent } = usage;
  const isMissing = report === "missing";
  const totals = run.usage;
  // Older runs have no breakdown, but their sums are still known.
  const models: (ReplyUsage["models"][number] & { name?: string })[] =
    usage.models.length > 0 || isMissing || !totals
      ? usage.models
      : [{ name: "All models", usage: { modelId: null, inputTokens: totals.inputTokens, cachedTokens: totals.cachedTokens, cacheWriteTokens: null, outputTokens: totals.outputTokens, reasoningTokens: null, totalTokens: totals.totalTokens }, unclassifiedTokens: null, apiEquivalent: null }];
  const notes = [
    ...(isMissing && source !== "sample" ? ["The agent did not report what this reply used."] : []),
    ...(models !== usage.models ? ["There is no breakdown by model."] : []),
    ...usage.leftOut.map((reason) => leftOut[reason]),
  ];

  return (
    <>
      <div className="line">
        <h3>{isMissing ? "No tokens reported" : describeTotal(usage)}</h3>
        {report === "partial" && <small>Partial report</small>}
      </div>
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
      {models.map((model, index) => (
        <section key={index}>
          <div className="line">
            <h4>{model.name ?? model.usage.modelId ?? "Unnamed model"}</h4>
            {model.apiEquivalent && <span className="amount">{model.apiEquivalent.price ? formatPrice(model.apiEquivalent.price) : "Price unknown"}</span>}
          </div>
          <dl>
            {(
              [
                ["Input", model.usage.inputTokens],
                ["Cache read", model.usage.cachedTokens],
                ["Cache write", model.usage.cacheWriteTokens],
                ["Output", model.usage.outputTokens],
              ] as const
            ).map(([name, count]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{formatCount(count)}</dd>
              </div>
            ))}
          </dl>
          {describeModel(model).map((note) => (
            <p key={note}>{note}</p>
          ))}
        </section>
      ))}
      {apiEquivalent ? (
        <>
          <ApiEquivalent usage={usage} apiEquivalent={apiEquivalent} />
          <Quote usage={usage} backendName={backendName} />
        </>
      ) : (
        <p>{unpriced[source === "replay" || source === "sample" ? source : "unknown"]}</p>
      )}
    </>
  );
}

function ApiEquivalent({ usage, apiEquivalent }: { usage: ReplyUsage; apiEquivalent: NonNullable<ReplyUsage["apiEquivalent"]> }) {
  const price = apiEquivalent.status === "unknown" ? undefined : formatPrice(apiEquivalent.price);
  const dates = [...new Set(usage.models.flatMap(({ apiEquivalent: model }) => (model?.ratesObservedAt && !model.isRetrospective ? [formatDate(model.ratesObservedAt)] : [])))];
  return (
    <section aria-label="API equivalent">
      <div className="line">
        <h4>API equivalent, estimated</h4>
        <span className="amount">{price ?? "Unknown"}</span>
      </div>
      <p>
        {apiEquivalent.status === "partial" && "Covers only the part that has a price. "}
        What these tokens would cost at public API rates{dates.length > 0 && ` from ${dates.join(" and ")}`}. Not a bill.
        {price?.includes("–") && " It is a range because the report does not say which rates apply."}
      </p>
    </section>
  );
}

/** Stays apart from the estimate. The two measure different things and are never added up. */
function Quote({ usage: { providerQuote }, backendName }: { usage: ReplyUsage; backendName: string }) {
  if (!providerQuote) return null;
  const { sessionUsd, replyUsd } = providerQuote;
  return (
    <section aria-label="Provider quote">
      <div className="line">
        <h4>Quoted by {backendName}</h4>
        <span className="amount">{replyUsd === null ? "Unknown" : formatUsd(replyUsd)}</span>
      </div>
      <p>
        {replyUsd === null ? "The share of this reply is not known. " : ""}
        {formatUsd(sessionUsd)} for the whole session so far. A separate figure, not part of the estimate.
      </p>
    </section>
  );
}
