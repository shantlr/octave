import { randomUUID } from "node:crypto";
import { nextOctieTime, type AgentSelection, type RunUsage, type Discussion, type OctieRun, type WorkspaceChange } from "@octave/contracts";
import { Store } from "./store.ts";
import type { DiscussionRunners } from "./runners/discussions.ts";
import { runIdFor } from "./ids.ts";

type Scheduled = ReturnType<Store["dueOcties"]>[number];
type Session = Discussion & { octie: OctieRun };

export const finishedOctie = (run: OctieRun) => ["completed","failed","ended"].includes(run.status);
export const capped = (run: OctieRun) => (run.cap !== undefined && run.tokens >= run.cap) ||
  !!(run.reflection && (run.reflection.input >= run.reflection.inputLimit || run.reflection.output >= run.reflection.outputLimit));

// Desktop holds an exclusive lock for its lifetime. Only local workers can
// acquire this short transaction in its absence. Replay uses the same ledger.
export function offlineOctieCheck(path:string, request:{discussionId:string;runId:string;submissionId:string}, usage?:RunUsage) {
  let store:Store | undefined;
  try {
    const db = store = new Store(path,undefined,false,undefined,true);
    return db.transaction(()=>{
      const {discussionId,runId,submissionId} = request;
      const session = db.findDiscussion(discussionId);
      if (!session?.octie || session.octie.submission !== submissionId || db.findRun(runId)?.submissionId !== submissionId) return false;
      if (usage) db.chargeOctie(discussionId,runId,usage.totalTokens ?? (usage.inputTokens??0)+(usage.outputTokens??0),usage.inputTokens,usage.outputTokens);
      const run = db.octieRun(discussionId)!;
      return !session.closedAt && run.status==="running" && !capped(run) && db.octieBalance().remaining>0;
    });
  } catch {
    return undefined;
  } finally { store?.close(); }
}

export class OctieRuns {
  readonly problems = new Map<string,string>();
  readonly preparing = new Set<string>();
  private retries=new Map<string,number>();
  private timer?: ReturnType<typeof setInterval>;
  private closed = false;

  private readonly store:Store;
  private readonly remote:DiscussionRunners | undefined;
  private readonly change:(work:()=>WorkspaceChange[])=>void;
  private readonly submit:(id:string, submission:string, text:string, model:AgentSelection)=>boolean;
  private readonly answer:(run:string, request:string, decision:"allow"|"deny")=>boolean;
  private readonly failed:()=>void;

  constructor(store:Store,
    remote:DiscussionRunners | undefined,
    change:(work:()=>WorkspaceChange[])=>void,
    submit:(id:string, submission:string, text:string, model:AgentSelection)=>boolean,
    answer:(run:string, request:string, decision:"allow"|"deny")=>boolean,
    failed:()=>void) {
    this.store = store;
    this.remote = remote;
    this.change = change;
    this.submit = submit;
    this.answer = answer;
    this.failed = failed;
  }

  start() {
    this.timer = setInterval(()=>this.tick(),5000);
    this.timer.unref();
    this.tick();
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
  }

  private due() {
    const {remaining} = this.store.octieBalance();
    const open = this.store.openOcties();
    const active = open.filter(d=>d.octie.catchUp && ["running","starting"].includes(d.octie.status)).length;
    return this.store.dueOcties(Date.now(),(runner,projects,key)=>(this.retries.get(key)??0)<=Date.now() && projects.every(p=>!!this.store.findProject(p)) &&
      (runner==="local" || (!!this.remote && this.store.launches.machines().some(m=>m.id===runner && m.enabled))),
      new Set(open.map(d=>d.octie.scope)),active,remaining);
  }

  tick() {
    if (this.closed) return;
    try {
      if (!this.store.hasOcties()) return;
      const library = this.store.octies({type:"octies.get"});
      const {remaining,budget} = this.store.octieBalance();
      const open = this.store.openOcties().sort((a,b)=>a.octie.due-b.octie.due);
      let active = open.filter(d=>d.octie.catchUp && d.octie.status==="running").length;
      for (const session of open) {
        const {octie:run,id} = session;
        const config = run.global ? library.globals?.find(g=>g.templateId===run.templateId) :
          library.assignments.find(a=>a.projectId===session.homeProjectId && a.templateId===run.templateId);
        const template = library.templates.find(t=>t.id===run.templateId);
        const schedule = config?.overrides.schedule ?? template?.schedule;
        let changed = false;
        if (schedule && config && !config.overrides.paused) {
          let cursor = run.checked ?? run.started;
          for (let at=nextOctieTime(schedule,cursor);at<=Date.now();at=nextOctieTime(schedule,cursor)) {
            run.skipped++;
            cursor = at;
            run.checked = at;
            changed = true;
          }
        }
        if (run.reflection && !finishedOctie(run) && config) {
          const inputLimit = config.overrides.inputLimit ?? 20000;
          const outputLimit = config.overrides.outputLimit ?? 2000;
          if (inputLimit !== run.reflection.inputLimit || outputLimit !== run.reflection.outputLimit) {
            Object.assign(run.reflection, { inputLimit, outputLimit });
            changed = true;
          }
        }
        if (!finishedOctie(run) && config && config.overrides.cap !== run.cap) {
          if (config.overrides.cap === undefined) delete run.cap;
          else run.cap = config.overrides.cap;
          changed = true;
        }
        if (capped(run) && (run.status==="paused" || (run.status==="pending" && run.continued))) {
          run.status="pending";
          delete run.continued;
          changed = true;
        }
        if (changed) this.change(()=>[this.store.saveOctieRun(id,run)]);
        if (finishedOctie(run) || run.status==="running" || (run.status==="waiting" && !run.answer)) continue;
        if (remaining<=0 || capped(run) || (run.status==="pending" && !run.continued)) continue;
        if (run.catchUp) {
          if (active >= budget.concurrency) continue;
          // A returning run keeps its missed time alongside unstarted catch-ups.
          const earlier = this.due().filter(item => item.catchUp && item.due < run.due);
          if (active + earlier.length >= budget.concurrency) continue;
        }
        if (run.answer) {
          const {request,decision} = run.answer;
          if (this.answer(runIdFor(run.submission),request,decision) && run.catchUp) active++;
        } else if (session.agent && !this.store.hasLiveRun(id)) {
          if (run.status!=="starting") {
            run.submission=randomUUID();
            if (run.reflection) {
              run.reflection.baseInput = run.reflection.input;
              run.reflection.baseOutput = run.reflection.output;
            }
            run.status="starting";
            delete run.continued;
            this.change(()=>[this.store.saveOctieRun(id,run)]);
          }
          this.send(session,session.agent);
          if (run.catchUp) active++;
        }
      }
      const groups=new Map<string,Scheduled[]>();
      for (const scope of this.due()) {
        const key=scope.global ? JSON.stringify(["global",scope.template.id]) : scope.key;
        const group=groups.get(key)??[];
        group.push(scope);
        groups.set(key,group);
      }
      for (const [key,group] of groups) {
        if (this.preparing.has(key)) continue;
        this.preparing.add(key);
        void this.prepare(key,group).catch(this.failed).finally(()=>this.preparing.delete(key));
      }
    } catch { this.failed(); }
  }

  private async prepare(key:string,group:Scheduled[]) {
    const scope=group[0]!;
    const {runner,template} = scope;
    const sessions=new Map<string,string>();
    const folders=new Map<string,string>();
    let step = "";
    try {
      for (const project of scope.prepare) {
        const name = this.store.findProject(project)!.name;
        step = name+" · Preparing repository";
        const paths = this.store.review.repositories(project).map(r=>r.path);
        if (runner==="local") continue;
        const machine = this.store.launches.machines().find(m=>m.id===runner && m.enabled);
        if (!machine || !this.remote) return;
        const source = this.remote.pin?.(paths);
        if (paths.length && !source) throw new Error();
        step = name+" · Transferring committed history";
        const place={runner,session:randomUUID(),storage:machine.storage??null};
        sessions.set(project,place.session);
        await this.remote.prepare(place,template.model,source);
        if (this.closed) return;
        const host=await this.remote.resolve(place);
        if (!host.prepareAgent) throw new Error();
        const folder=await host.prepareAgent(place.session);
        folders.set(project,folder.project);
        if (this.closed) return;
      }
    } catch {
      this.problems.set(key,step+" failed");
      this.retries.set(key,Date.now()+15000);
      if (!this.closed) this.tick();
      return;
    }
    this.problems.delete(key);
    this.retries.delete(key);
    for (const item of group) {
      this.launch(item,sessions,folders);
    }
  }

  private launch(scope:Scheduled,sessions:Map<string,string>,folders:Map<string,string>) {
    const {key,runner,projects,template}=scope;
    const session=sessions.get(projects[0]!);
    const current = this.due().find(candidate=>candidate.key===key);
    if (!current || current.due!==scope.due || current.runner!==runner || JSON.stringify(current.prepare)!==JSON.stringify(scope.prepare) ||
        JSON.stringify(current.template)!==JSON.stringify(template)) return;
    const id = randomUUID();
    const prompt = [template.read,template.instructions,template.result].join("\n\n");
    const now = Date.now();
    const run:OctieRun = { scope:key, projects, templateId:template.id, combined:scope.combined, global:scope.global,
      ...(template.reflection && { reflection: { input: 0, output: 0, baseInput: 0, baseOutput: 0,
        inputLimit: template.inputLimit ?? 20000, outputLimit: template.outputLimit ?? 2000 } }),
      started:now,due:scope.due,catchUp:current.catchUp,role:template.role,tokens:0,skipped:0,status:"starting",
      ...(runner!=="local" && {remoteRoots:projects.map(id=>folders.get(id)!)}),
      submission:randomUUID(),prompt,...(template.cap!==undefined && {cap:template.cap}) };
    const discussion:Session = { id, title:template.name, isTitleProvisional:false, homeProjectId:projects[0]!,
      linkedProjectIds:projects.slice(1),researchProjectIds:projects.slice(1),closedAt:null,agent:template.model,octie:run };
    this.change(()=>{
      this.store.createDiscussion(discussion);
      this.store.setDiscussionAgent(id,template.model);
      if (runner!=="local") this.store.launches.bind(id,runner,session);
      this.store.coverOctieThrough(key,now);
      return [this.store.saveOctieRun(id,run)];
    });
    this.send(discussion,template.model);
  }

  private send({id,octie}:Session,model:AgentSelection) {
    const submitted = this.submit(id,octie.submission,octie.prompt ?? "Continue the unfinished scheduled review from the saved progress.",model);
    if (!submitted) this.change(()=>[this.store.saveOctieRun(id,{...octie,status:"failed"})]);
  }
}
