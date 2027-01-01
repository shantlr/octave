import type { DatabaseSync } from "node:sqlite";

const project = "(SELECT home_project_id FROM discussions WHERE id=:current)";
export const scope = `d.id<>:current AND (d.home_project_id=${project} OR d.home_project_id IN
  (SELECT value FROM discussions current, json_each(current.octie,'$.projects') WHERE current.id=:current))`;
export const metadata = `d.id AS session, d.title, d.closed_at IS NOT NULL AS closed, '#session-' || d.id AS href`;
export const summary = `r.source,r.id AS runId, r.status, r.failure, r.started_ms AS startedMs, r.finished_ms AS finishedMs,
  r.finished_ms-r.started_ms AS durationMs, json_extract(r.agent,'$.backendId') AS agent,
  coalesce(json_extract(r.effective_agent,'$.modelId'),json_extract(r.agent,'$.modelId')) AS model,
  json_extract(r.usage,'$.totalTokens') AS totalTokens, json_extract(r.usage,'$.costUsd') AS costUsd`;

export interface Filters {
  offset?: number;
  query?: string;
  from?: string;
  until?: string;
  status?: string;
  agent?: string;
  type?: string;
  runStatus?: string;
  sort?: string;
  topic?: string;
  session?: string;
  kind?: string;
}

function dates({ from, until }: Filters) {
  function parse(value?: string) {
    if (!value) return null;
    const time = Date.parse(value);
    if (!/^\d{4}-\d\d-\d\d(T|$)/.test(value) || !Number.isFinite(time)) throw new Error();
    return time;
  }
  const start = parse(from);
  const end = parse(until);
  if (start !== null && end !== null && start >= end) throw new Error();
  return { start, end };
}

function page(matches: unknown[], offset: number) {
  return { matches: matches.slice(0, 10), next: matches.length > 10 ? offset + 10 : null };
}

export function sessions(db: DatabaseSync, current: string, filters: Filters) {
  const { query, status, type, agent, runStatus, sort = query ? "relevance" : "recency", offset = 0 } = filters;
  const words = query?.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  if (query && (!words.length || words.length > 32)) throw new Error();
  // A message match always describes its own run. For title hits and browsing, pick one matching run per discussion.
  const messages = query ? `UNION ALL
    SELECT d.id, e.run_id, e.position, e.role, substr(snippet(session_text,0,'[',']','…',32),
      max(1,instr(snippet(session_text,0,char(1),']','…',32),char(1))-200),600), rank
    FROM session_text JOIN entries e ON e.position=session_text.rowid JOIN discussions d ON d.id=e.discussion_id
    WHERE ${scope} AND session_text MATCH :terms` : "";
  const matches = db.prepare(`
    WITH hits(session,run,position,role,excerpt,score) AS (
      SELECT d.id,NULL,NULL,NULL,d.title,NULL FROM discussions d WHERE ${scope}
        AND NOT EXISTS (SELECT 1 FROM json_each(:words) WHERE instr(lower(d.title),lower(value))=0)
      ${messages}
    ), candidates AS (
      SELECT ${metadata}, ${summary}, json_extract(coalesce(i.agent,d.agent),'$.backendId') AS selectedAgent,h.position,h.role,h.excerpt,h.score,
        CASE WHEN i.id IS NULL THEN 'brainstorm' ELSE 'implementation' END AS type,
        coalesce(r.started_ms,CAST(unixepoch(i.created_at,'subsec')*1000 AS INTEGER)) AS recentMs,
        r.rowid AS sequence, row_number() OVER (PARTITION BY d.id,h.position ORDER BY
          CASE WHEN :sort='duration' THEN r.finished_ms-r.started_ms END DESC,r.started_ms DESC,r.rowid DESC) AS choice
      FROM hits h JOIN discussions d ON d.id=h.session LEFT JOIN implementations i ON i.discussion_id=d.id
      LEFT JOIN runs r ON r.discussion_id=d.id AND (h.run IS NULL OR r.id=h.run)
      WHERE (:closed IS NULL OR (d.closed_at IS NOT NULL)=:closed)
        AND (:type IS NULL OR (i.id IS NOT NULL)=(:type='implementation'))
        AND (:agent IS NULL OR json_extract(coalesce(r.agent,i.agent,d.agent),'$.backendId')=:agent)
        AND (:runStatus IS NULL OR r.status=:runStatus)
        AND (:start IS NULL OR recentMs>=:start) AND (:end IS NULL OR recentMs<:end)
    )
    SELECT * FROM candidates WHERE choice=1 ORDER BY
      CASE WHEN :sort='relevance' THEN score END,
      CASE WHEN :sort='duration' THEN durationMs END DESC,
      recentMs DESC,sequence DESC,position DESC,session LIMIT 11 OFFSET :offset
  `).all({ current, words: JSON.stringify(words), ...(query && { terms: words.map(word => `"${word}"`).join(" AND ") }),
    closed: status === undefined ? null : Number(status === "closed"), type: type ?? null, agent: agent ?? null,
    runStatus: runStatus ?? null, sort, offset, ...dates(filters) });
  const related = db.prepare(`SELECT ${metadata} FROM implementations i JOIN discussions d ON
    (i.planning_discussion_id=:id AND d.id=i.discussion_id) OR (i.discussion_id=:id AND d.id=i.planning_discussion_id)
    WHERE d.home_project_id=${project} ORDER BY i.created_at DESC LIMIT 10`);
  return page(matches.map(({ choice: _choice, sequence: _sequence, score: _score, selectedAgent, ...hit }) =>
    ({ ...hit, agent: hit["agent"] ?? selectedAgent, related: related.all({ current, id: hit["session"]! }) })), offset);
}

export function knowledge(db: DatabaseSync, current: string, filters: Filters) {
  const { query, topic, kind, status, session, offset = 0 } = filters;
  // Even when an item is shared, its source belongs only to its home project.
  const rows = db.prepare(`
    WITH visible AS (
      SELECT m.* FROM memory_current m WHERE
        (m.scope='discussion' AND m.discussion_id IN (SELECT id FROM discussions WHERE home_project_id=${project}))
        OR EXISTS (SELECT 1 FROM memory_item_projects p WHERE p.item_id=m.id AND p.project_id=${project})
    ), origins(id) AS (
      SELECT id FROM discussions WHERE id=:session OR json_extract(focus,'$.mainId')=:session
    ), family(id) AS (
      SELECT id FROM origins UNION SELECT discussion_id FROM implementations WHERE planning_discussion_id IN (SELECT id FROM origins)
    )
    SELECT m.id,m.revision,m.text,m.topic,m.kind,m.state AS status,m.scope,
      replacement.id AS replacedBy, replacement.text AS replacement,
      d.id AS session,d.title,'#session-'||d.id AS href,s.excerpt,e.position,
      k.at_ms AS recordedMs,r.started_ms AS sourceMs,coalesce(k.at_ms,r.started_ms) AS dateMs
    FROM visible m LEFT JOIN visible replacement ON replacement.id=m.replaced_by
    LEFT JOIN knowledge_dates k ON k.item_id=m.id AND k.revision=m.revision
    LEFT JOIN memory_sources s ON s.id=m.source_id AND s.discussion_id IN (SELECT id FROM discussions WHERE home_project_id=${project})
    LEFT JOIN discussions d ON d.id=s.discussion_id LEFT JOIN entries e ON e.id=s.entry_id AND e.discussion_id=d.id
    LEFT JOIN runs r ON r.id=coalesce(e.run_id,s.reported_by_run_id) AND r.discussion_id=d.id
    WHERE (:query IS NULL OR instr(lower(m.text||' '||m.topic),lower(:query)))
      AND (:topic IS NULL OR instr(lower(m.topic),lower(:topic)))
      AND (:session IS NULL OR (SELECT discussion_id FROM memory_sources WHERE item_id=m.id ORDER BY rowid LIMIT 1) IN (SELECT id FROM family))
      AND (:kind IS NULL OR m.kind=:kind) AND (:status IS NULL OR m.state=:status)
      AND (:start IS NULL OR dateMs>=:start) AND (:end IS NULL OR dateMs<:end)
    ORDER BY m.position DESC,m.id LIMIT 11 OFFSET :offset
  `).all({ current, query: query ?? null, topic: topic ?? null, session: session ?? null, kind: kind ?? null, status: status ?? null, offset, ...dates(filters) });
  return page(rows, offset);
}
