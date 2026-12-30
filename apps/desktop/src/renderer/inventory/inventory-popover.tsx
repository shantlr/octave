import type { AgentCatalog, AgentDefault, Discussion, InventoryItem, Run, SessionInventory } from "@octave/contracts";
import { useId, useRef, useState } from "react";
import { Icon } from "../controls.tsx";
import { RepositoryChoice } from "../repository-choice.tsx";
import { Popover } from "../ui/popover.tsx";
import "./inventory.css";
import { useInventory } from "./use-inventory.ts";
import { categories, countOf, describeMatches, explainEmpty, explainGap, explainMissing, groupsOf, names, search, type Category, type Group } from "./words.ts";

interface InventoryButtonProps {
  discussion: Discussion;
  /** The agent that gets the next message. */
  agent: AgentDefault;
  catalog: AgentCatalog;
  lastRun: Run | undefined;
  disabled: boolean;
}

/** Shows which tools and skills the agent has in its session, whether it used them or not. */
export function InventoryButton({ discussion, agent, catalog, lastRun, disabled }: InventoryButtonProps) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const name = catalog.backends.find((backend) => backend.id === agent?.backendId)?.name ?? agent?.backendId;
  return (
    <>
      <button type="button" className="quiet inventory-button" aria-label="Tools & skills" title="Tools & skills" popoverTarget={id} disabled={disabled}>
        <Icon name="skill" />
        <span>Tools &amp; skills</span>
      </button>
      <Popover
        ref={popover}
        id={id}
        role="dialog"
        aria-label="Tools & skills"
        className="popover inventory"
        // The first Escape clears the search, the next one closes.
        shortcuts={query ? [{ key: "Escape", editing: true, run: () => setQuery("") }] : []}
        onToggle={(event) => {
          if (event.target !== event.currentTarget) return;
          setIsOpen(event.newState === "open");
          setQuery("");
        }}
      >
        <header>
          <h2>Tools &amp; skills</h2>
          <button type="button" className="quiet" aria-label="Close tools and skills" onClick={() => popover.current?.hidePopover()}>
            <Icon name="close" />
          </button>
        </header>
        {isOpen && (agent && name
          ? <Contents discussion={discussion} backendId={agent.backendId} agent={name} lastRun={lastRun} query={query} onQuery={setQuery} />
          : <p className="missing">Choose an agent first. Its tools and skills depend on it.</p>)}
      </Popover>
    </>
  );
}

interface ContentsProps extends Pick<InventoryButtonProps, "discussion" | "lastRun"> {
  backendId: string;
  agent: string;
  query: string;
  onQuery: (query: string) => void;
}

function Contents({ discussion, backendId, agent, lastRun, query, onQuery }: ContentsProps) {
  const answer = useInventory(discussion.id, backendId, lastRun);
  return (
    <>
      <small className="session" title={discussion.title}>{answer?.status === "loaded" ? "Available to " : ""}{agent} in “{discussion.title}”</small>
      {answer?.status === "loaded" && <Lists inventory={answer.inventory} agent={agent} query={query} onQuery={onQuery} />}
      {answer && answer.status !== "loaded" && <p className="missing" role="status">{explainMissing(answer.status, agent)}</p>}
    </>
  );
}

function Lists({ inventory, agent, query, onQuery }: Pick<ContentsProps, "agent" | "query" | "onQuery"> & { inventory: SessionInventory }) {
  const [shown, setShown] = useState<Category>("tools");
  const isSearching = query.trim() !== "";
  return (
    <>
      <input type="search" autoFocus placeholder="Search tools and skills" aria-label="Search tools and skills" value={query} onChange={(event) => onQuery(event.target.value)} />
      {!isSearching && <RepositoryChoice isEven label="Category" options={categories.map((category) => ({ id: category, name: countOf(category, inventory[category]) }))} chosen={shown} onChoose={(id) => setShown(id as Category)} />}
      <div className="results">
        {isSearching ? <Matches inventory={inventory} query={query} /> : categories.map((category) => {
          const list = inventory[category];
          return (
            // Both stay, so that one fades in while the other fades out, and each keeps its place. The keyboard can scroll them.
            <section key={category} className="page" tabIndex={0} aria-label={names[category]} inert={category !== shown}>
              {list.gaps.map((gap) => <small key={gap} role="note">{explainGap(gap, agent)}</small>)}
              <Items groups={groupsOf(list.items)} />
              {list.items.length === 0 && <p className="missing">{explainEmpty(category, list, agent)}</p>}
            </section>
          );
        })}
      </div>
    </>
  );
}

function Matches({ inventory, query }: { inventory: SessionInventory; query: string }) {
  const found = search(inventory, query);
  return (
    <section className="page" tabIndex={0} aria-label="Search results">
      <small role="status">{describeMatches(found.tools.length + found.skills.length, inventory)}</small>
      <Items isOpen groups={categories.flatMap((category) => groupsOf(found[category], `${names[category]} · `))} />
    </section>
  );
}

function Items({ groups, isOpen = false }: { groups: Group[]; isOpen?: boolean }) {
  return groups.map(({ heading, items }) => (
    <section key={heading} aria-label={heading}>
      <h3>{heading}</h3>
      <ul>{items.map((item) => <li key={item.name}><Item item={item} isOpen={isOpen} /></li>)}</ul>
    </section>
  ));
}

function Item({ item: { name, description }, isOpen }: { item: InventoryItem; isOpen: boolean }) {
  if (!description) return <span className="name">{name}</span>;
  return (
    <details open={isOpen}>
      <summary className="name">{name}</summary>
      <p>{description}</p>
    </details>
  );
}
