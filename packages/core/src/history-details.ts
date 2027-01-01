import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { metadata, scope, summary } from "./history-search.ts";

const unavailable = { unavailable: true };

// Offset counts records. Skip continues within a long revision or handoff without losing Unicode characters.
function records(db: DatabaseSync, query: string, params: SQLInputValue[], offset: number, skip: number) {
  const rows = db.prepare(`${query} LIMIT 11 OFFSET ?`).iterate(...params, offset);
  const items = [];
  let remaining = 8000;
  for (const row of rows) {
    if (items.length === 10 || !remaining) return { items, next: { offset: offset + items.length, skip: 0 } };
    if (typeof row["content"] === "string") {
      const chars = Array.from(row["content"]);
      const start = items.length ? 0 : skip;
      row["content"] = chars.slice(start, start + remaining).join("");
      if (chars.length > start + remaining) {
        return { items: [...items, row], next: { offset: offset + items.length, skip: start + remaining } };
      }
      remaining -= Math.max(0, chars.length - start);
    }
    items.push(row);
  }
  return { items, next: null };
}

export function sessionDetails(db: DatabaseSync, session: string, section: string, revision: string | undefined, offset: number, skip: number) {
  const page = (sql: string, ...args: SQLInputValue[]) => records(db, sql, [session, ...args], offset, skip);
  switch (section) {
    case "runs":
      return page(`SELECT ${summary} FROM runs r WHERE r.discussion_id=? ORDER BY r.rowid DESC`);
    case "brief":
    case "design": {
      const sql = section === "brief"
        ? "SELECT id,number,title,approved_at AS date,markdown AS content FROM brief_revisions WHERE discussion_id=? AND (? IS NULL OR id=?) ORDER BY number DESC"
        : `SELECT r.id,r.direction_id,r.number,r.title,r.created_at AS date,r.html AS content FROM design_revisions r
           JOIN design_directions d ON d.id=r.direction_id WHERE d.discussion_id=? AND (? IS NULL OR r.id=?) ORDER BY r.rowid DESC`;
      const result = page(sql, revision ?? null, revision ?? null);
      return revision && !result.items.length ? unavailable : result;
    }
    case "handoff": {
      return page(`SELECT 'implementation' AS kind,revision_id AS id,scope AS content,0 AS unavailable FROM implementations WHERE discussion_id=?1
        UNION ALL SELECT 'ready brief',id,markdown,0 FROM brief_revisions WHERE discussion_id=?1
        UNION ALL SELECT 'artifacts',id,artifacts,0 FROM brief_revisions WHERE discussion_id=?1 AND artifacts<>'[]'
        UNION ALL SELECT 'mockup',id,mockup_html,0 FROM brief_revisions WHERE discussion_id=?1 AND mockup_html IS NOT NULL
        UNION ALL SELECT 'prompt',id,context_prefix,context_prefix IS NULL FROM runs
          WHERE discussion_id=?1 AND context_prefix IS NOT '' ORDER BY kind,id`);
    }
    case "outcomes":
      return page(`SELECT 'implementation' AS kind,i.id,i.status,i.setup_state,i.setup_exit_code,i.issue,i.branch,i.base,i.created_at AS at,
          NULL AS result,NULL AS cleanup,NULL AS witness,NULL AS content FROM implementations i WHERE i.discussion_id=?1
        UNION ALL SELECT 'completion',c.id,c.status,NULL,NULL,c.issue,c.source_ref,c.target,coalesce(c.merged_at,c.created_at),
          c.result,c.cleanup,NULL,c.cleanup_issue FROM implementation_completions c JOIN implementations i ON c.implementation_id=i.id
          WHERE i.discussion_id=?1
        UNION ALL SELECT e.kind,e.id,NULL,NULL,NULL,NULL,NULL,NULL,e.at,NULL,NULL,e.witness,e.detail
          FROM memory_lifecycle_events e JOIN implementations i ON e.implementation_id=i.id WHERE i.discussion_id=?1
        ORDER BY at DESC,id DESC`);
    case "reviews":
      return page(`SELECT 'comment' AS kind,path,start_line,end_line,text AS content,run_id FROM code_comments
        WHERE discussion_id=?1 AND (run_id IS NOT NULL OR steer_id IS NOT NULL)
        UNION ALL SELECT 'design',path,NULL,NULL,text,run_id FROM design_comments
          WHERE discussion_id=?1 AND (run_id IS NOT NULL OR steer_id IS NOT NULL)
        UNION ALL SELECT 'passage',NULL,start_offset,end_offset,text,run_id FROM passage_comments
          WHERE discussion_id=?1 AND (run_id IS NOT NULL OR steer_id IS NOT NULL)
        UNION ALL SELECT 'viewed',path,NULL,NULL,NULL,NULL FROM viewed_files WHERE discussion_id=?1
        UNION ALL SELECT 'viewed',path,NULL,NULL,NULL,run_id FROM viewed_turn_files WHERE run_id IN
          (SELECT id FROM runs WHERE discussion_id=?1) ORDER BY kind,path,run_id`);
    default: throw new Error();
  }
}

function toolPage(db: DatabaseSync, id: string, offset: number, skip: number, failed: boolean, recorded: unknown) {
  const run = db.prepare("SELECT legacy_runner,activity_count FROM runs WHERE id=?").get(id);
  const missing = { unavailable: true, reason: "Tool calls not recorded" };
  if (run?.["legacy_runner"]) return missing;
  const rows = db.prepare(`
    WITH events AS (
      SELECT json_extract(detail,'$.id') AS id, min(at_ms) OVER (PARTITION BY json_extract(detail,'$.id')) AS start,
        at_ms, detail, row_number() OVER (PARTITION BY json_extract(detail,'$.id') ORDER BY rowid DESC) AS last
      FROM run_events WHERE run_id=?1 AND kind='tool'
    ), calls AS (
      SELECT a.call_id id,a.title,a.tool,a.status,a.started_ms at_ms,a.ended_ms endedMs,a.input,
        CASE WHEN a.started_ms IS NULL THEN nullif(a.detail,'') ELSE a.output END result
      FROM run_activity a WHERE a.run_id=?1
      UNION ALL
      SELECT id,json_extract(detail,'$.title'),json_extract(detail,'$.tool'),json_extract(detail,'$.status'),start,
        CASE WHEN json_extract(detail,'$.status')!='running' THEN at_ms END,NULL,NULL FROM events e
      WHERE last=1 AND NOT EXISTS (SELECT 1 FROM run_activity WHERE run_id=?1 AND call_id=e.id)
    ), decisions AS (
      SELECT coalesce(p.call_id,'permission:'||p.id) id,p.title,p.status,p.detail,min(e.at_ms) start,max(e.at_ms) finish
      FROM permission_requests p LEFT JOIN run_events e ON e.run_id=p.run_id AND e.kind='permission' AND json_extract(e.detail,'$.id')=p.id
      WHERE p.run_id=?1 AND p.status IN ('blocked','denied') GROUP BY coalesce(p.call_id,'permission:'||p.id)
    ), final AS (
      SELECT coalesce(c.id,d.id) id,coalesce(c.title,d.title) title,c.tool,coalesce(d.status,c.status) status,
        coalesce(c.at_ms,d.start) at_ms,coalesce(c.at_ms,d.start) startedMs,coalesce(c.endedMs,d.finish) endedMs,
        coalesce(c.input,nullif(d.detail,''),'not recorded') input,
        coalesce(c.result,CASE d.status WHEN 'blocked' THEN 'Blocked by Octave' WHEN 'denied' THEN 'Denied by user' ELSE 'not recorded' END) result
      FROM calls c FULL JOIN decisions d ON d.id=c.id
    )
    SELECT * FROM final WHERE ?2=0 OR status IN ('failed','denied','blocked') ORDER BY startedMs,id LIMIT 11 OFFSET ?3
  `).all(id, Number(failed), offset);
  if (!recorded && !rows.length && !offset && !run?.["activity_count"] && !db.prepare("SELECT 1 FROM run_activity WHERE run_id=?").get(id)) return missing;
  const items = [];
  let remaining = 8000;
  for (const row of rows) {
    if (items.length === 10 || !remaining) return { items, next: { offset: offset + items.length, skip: 0 } };
    const consumed = 8000 - remaining;
    let cursor = items.length ? 0 : skip;
    for (const key of ["input", "result"]) {
      const value = String(row[key]);
      const chars = Array.from(value);
      const start = Math.min(cursor, chars.length);
      cursor -= start;
      const slice = chars.slice(start, start + remaining);
      row[key] = slice.join("");
      remaining -= slice.length;
      if (value.endsWith("…")) row[key + "Shortened"] = 1;
      if (start + slice.length < chars.length) {
        if (key === "input") delete row["result"];
        return { items: [...items, row], next: { offset: offset + items.length, skip: (items.length ? 0 : skip) + 8000 - consumed } };
      }
    }
    items.push(row);
  }
  return { items, next: null };
}

export function inspect(db: DatabaseSync, current: string, ids: string[], section: string, offset: number, skip: number, failed = false) {
  const lookup = db.prepare(`SELECT ${metadata},${summary},r.recorded FROM runs r JOIN discussions d ON d.id=r.discussion_id
    WHERE ${scope} AND r.id=:id`);
  return ids.map(id => {
    const row = lookup.get({ current, id });
    if (!row) return { runId: id, ...unavailable };
    const { recorded, ...run } = row;
    const page = (sql: string) => records(db, sql, [id], offset, skip);
    const detail = () => {
      switch (section) {
        case "tools": return toolPage(db, id, offset, skip, failed, recorded);
        case "timeline":
          return { ...page(`SELECT started_ms AS at_ms,'start' AS kind,NULL AS detail FROM runs WHERE id=?1
            UNION ALL SELECT at_ms,kind,detail FROM run_events WHERE run_id=?1
            UNION ALL SELECT finished_ms,'finish',status FROM runs WHERE id=?1 AND finished_ms IS NOT NULL ORDER BY at_ms`), activityRecorded: Boolean(recorded) };
        case "context": {
          const result = page(`SELECT r.context_prefix AS content,r.context_prefix IS NULL AS prefixUnavailable,
            m.injected AS knowledgeRefs,m.delivered_at AS deliveredMs FROM runs r LEFT JOIN memory_manifests m ON m.run_id=r.id
            WHERE r.id=? AND (r.context_prefix IS NOT NULL OR m.run_id IS NOT NULL)`);
          return result.items.length ? result : unavailable;
        }
        case "permissions":
          return page(`SELECT p.id,p.title,p.detail AS content,p.status,p.session_approval,p.after_entry_id,
            e.at_ms,json_extract(e.detail,'$.status') AS event FROM permission_requests p LEFT JOIN run_events e
            ON e.run_id=p.run_id AND e.kind='permission' AND json_extract(e.detail,'$.id')=p.id
            WHERE p.run_id=? ORDER BY e.rowid,p.rowid`);
        case "usage": {
          const usage = db.prepare("SELECT usage FROM runs WHERE id=?").get(id)?.["usage"];
          return usage ? JSON.parse(String(usage)) : unavailable;
        }
        case "errors":
          return db.prepare("SELECT failure,account_problem AS cause,pause,outage,background_checks FROM runs WHERE id=?").get(id);
        default: throw new Error();
      }
    };
    return section === "summary" ? run : { ...run, [section]: detail() };
  });
}
