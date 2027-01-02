import { expect, test, type Instance } from "../support/lab.ts";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { emptyBrief, mainRef, type OctaveBridge, type Outcome } from "@octave/contracts";

test("scheduled Octies stay in the sidebar until closed and history opens the same transcript", async ({lab})=>{
  let app = await lab.open("octie-runs");
  let page=app.page;
  await page.setViewportSize({width:1047,height:600});
  await page.evaluate(async()=>{
    const api=(globalThis as unknown as {octave:OctaveBridge}).octave;
    const workspace=await api.getWorkspace();
    const model=workspace.runs[0]!.agent;
    await api.saveOctie({id:"scout",name:"Scout",role:"Issue finder",read:"Recent notes",instructions:"Review recurring issues",result:"Short report",
      model,schedule:{days:[0,1,2,3,4,5,6],start:"00:00",end:"23:59",interval:60}});
    await api.assignOctie(workspace.projects[0]!.id,"scout",{});
    await api.configureGlobal({templateId:"scout",projects:workspace.projects.map(p=>p.id),runner:"local",combined:true,overrides:{}});
  });
  await app.app.close();
  const db=new DatabaseSync(join(app.launch.profile.root,"data","octave.db"));
  try {db.prepare("UPDATE octie_schedule SET cursor=?").run(Date.now()-7200000);} finally {db.close();}
  app=await lab.open("octie-runs");
  page=app.page;
  await page.setViewportSize({width:1047,height:600});
  await page.evaluate(async()=>{
    const api=(globalThis as unknown as {octave:OctaveBridge}).octave;
    await api.setOctieBudget({tokens:100000,day:1,time:"00:00",zone:"local",concurrency:3});
  });
  const rows=page.locator(".oct-run-open");
  await expect(rows).toHaveCount(2);
  const runs=await page.evaluate(async()=>{
    const w=await (globalThis as unknown as {octave:OctaveBridge}).octave.getWorkspace();
    return w.runs.filter(r=>w.discussions.some(d=>d.octie && d.id===r.discussionId));
  });
  const first=runs[0]!;
  await app.controlAgent({type:"octie-steps",runId:first.id,steps:[
    {type:"text",text:"I reviewed the recent discussions. One detail needs your notes."},
    {type:"permission",title:"Read this file once?",detail:"~/Notes/design.txt",allowed:[{type:"completed"}],denied:[{type:"completed"}]}
  ]});
  await app.controlAgent({type:"deliver",runId:first.id});
  await app.controlAgent({type:"deliver",runId:first.id});
  await page.locator(".oct-run-row .quick-badge").first().hover();
  await expect(page.getByText("Allow once",{exact:true}).first()).toBeVisible();
  await expect(page.locator(".recent-sessions").getByText("Scout")).toHaveCount(0);
  await page.screenshot({path:"test-reports/screenshots/octies-waiting.png",animations:"disabled",scale:"css"});
  await page.getByText("Deny",{exact:true}).first().click();
  await app.controlAgent({type:"deliver",runId:first.id});
  const second=runs[1]!;
  await app.controlAgent({type:"octie-steps",runId:second.id,steps:[
    {type:"text",text:"Two discussions mention the same issue. I’m checking the examples."},
    {type:"usage",usage:{totalTokens:100000,inputTokens:99000,outputTokens:1000,models:null,costUsd:null,cachedTokens:null,leftOut:null}},
    {type:"failed",code:"token-limit"}
  ]});
  for(let i=0;i<3;i++) await app.controlAgent({type:"deliver",runId:second.id});
  await page.locator(".oct-run-open").filter({has:page.getByLabel("Paused")}).click();
  await expect(page.getByText("Change budget",{exact:true})).toBeVisible();
  await page.screenshot({path:"test-reports/screenshots/octies-paused.png",animations:"disabled",scale:"css"});
  await expect(page.locator(".oct-run-title")).toContainText("Issue finder");
  await page.setViewportSize({width:860,height:660});
  await page.screenshot({path:"test-reports/screenshots/octies-paused-resized.png",animations:"disabled",scale:"css"});
  await page.setViewportSize({width:1047,height:600});
  await page.getByText("Change budget",{exact:true}).click();
  await page.getByLabel("Tokens per week").fill("200000");
  await page.getByRole("button",{name:"Save settings"}).click();
  await expect(page.getByText("Saved",{exact:true})).toBeVisible();
  await app.finishLatest(4);
  await expect(page.locator(".oct-new")).toHaveCount(2);
  await page.locator(".oct-combined .oct-run-open").click();
  await expect(page.getByLabel("Octie run")).toContainText("Completed");
  await page.screenshot({path:"test-reports/screenshots/octies-result.png",animations:"disabled",scale:"css"});
  await page.getByLabel("Octie run").getByText("Close run").click();
  await expect(rows).toHaveCount(1);
  await page.locator(".oct-shortcut").click();
  await page.getByRole("button",{name:"Run history",exact:true}).click();
  await expect(page.locator(".oct-item")).toHaveCount(2);
  await page.screenshot({path:"test-reports/screenshots/octies-history.png",animations:"disabled",scale:"css"});
  await page.locator(".oct-item").filter({hasText:"OES, Octave"}).click();
  await expect(page.getByLabel("Octie run")).toContainText("Completed");
  await expect(rows).toHaveCount(1);
  const beforeFollowUp = app.startedRuns().length;
  await page.getByLabel("Message",{exact:true}).fill("Which notes did you review?");
  await page.getByRole("button",{name:"Send",exact:true}).click();
  await expect(page.getByText("Which notes did you review?",{exact:true})).toBeVisible();
  // Closed transcripts load on demand, so the workspace's open runs omit this reply.
  await expect.poll(() => app.startedRuns().length).toBe(beforeFollowUp + 1);
  const followUp = app.startedRuns().at(-1)!;
  for (let i=0; i<4; i++) await app.controlAgent({type:"deliver",runId:followUp});
  await expect(page.getByText(/This reply comes from a script/).last()).toBeVisible();
  await expect(rows).toHaveCount(1);
  await page.screenshot({path:"test-reports/screenshots/octies-followup.png",animations:"disabled",scale:"css"});

  // A follow-up can lead to briefs. Their count belongs on this row too.
  const discussionId=await page.evaluate(async()=>{
    const w=await (globalThis as unknown as {octave:OctaveBridge}).octave.getWorkspace();
    return w.discussions.find(d=>d.octie && !d.closedAt)!.id;
  });
  await app.app.close();
  const profile=new DatabaseSync(join(app.launch.profile.root,"data","octave.db"));
  const outcome=(id:string,title:string):Outcome=>({id,title,document:`# ${title}`,requires:[],mockups:[]});
  const plan={branch:mainRef,outcomes:[outcome("one","Group the notes"),outcome("two","Sort the notes")]};
  try {
    profile.prepare("INSERT INTO briefs (discussion_id, content) VALUES (?, ?)").run(discussionId,JSON.stringify({...emptyBrief,plan}));
  } finally {profile.close();}
  app=await lab.open("octie-runs");
  page=app.page;
  await expect(page.locator(".oct-run-open .brief-count")).toHaveText("0/2");
  await expect(page.locator(".oct-run-open .brief-count")).toHaveAccessibleName("0 of 2 briefs done");
  await page.screenshot({path:"test-reports/screenshots/octies-briefs.png",animations:"disabled",scale:"css"});
});

async function answer(app: Instance, send: () => Promise<void>, changes: Record<string,string>) {
  const prior = await app.controlAgent({ type: "set-next-draft", steps: [
    { type: "text", text: JSON.stringify({ reply: "Which issues should I include?", choices: ["Only unresolved issues", "All issues"], changes }) }, { type: "completed" },
  ] });
  await send();
  const stats = () => app.controlAgent({ type: "stats" });
  await expect.poll(async () => (await stats()).lastDraftRun).not.toBe(prior.lastDraftRun);
  const { lastDraftRun, lastDraftPrompt } = await stats();
  for (let i = 0; i < 2; i++) await app.controlAgent({ type: "deliver", runId: lastDraftRun! });
  return lastDraftPrompt;
}

test("Octie templates retry a long discussion without duplicating a turn", async ({ lab }) => {
  const seed = await lab.open("octies");
  await seed.app.close();
  const path = join(seed.launch.profile.root, "data", "octave.db");
  const db = new DatabaseSync(path);
  const source = "Only unresolved issues. " + "x".repeat(55000) + " Link reports. " + "y".repeat(55000);
  try {
    expect(db.prepare("UPDATE entries SET text=? WHERE discussion_id='discussion-oes-checkout' AND role='user'").run(source).changes).toBe(1);
  } finally { db.close(); }
  const app = await lab.open("octies");
  const { page } = app;
  await page.setViewportSize({ width: 1047, height: 600 });
  const row = page.getByRole("region", { name: "Octave", exact: true }).locator(".session-row").filter({ hasText: "Passenger types" }).first();
  await row.hover();
  await row.locator(".session-more").click();
  await page.getByRole("button", { name: "Create Octie template", exact: true }).click();
  const input = page.getByLabel("Template message");
  const request = "Review recent issues";
  await input.fill(request);
  const send = () => input.press("Meta+Enter");
  // A draft response in place of notes must fail without applying changes.
  await answer(app, send, { name: "Partial" });
  await expect(page.getByRole("alert")).toContainText("try again");
  await expect(input).toHaveValue(request);
  await expect(page.getByLabel("Octie name", { exact: true })).toHaveValue("");
  await page.screenshot({path:"test-reports/screenshots/octies-retry.png",animations:"disabled",scale:"css"});
  let advance = send;
  for (const notes of ["Only unresolved issues", "Link reports", "No more decisions"]) {
    const prior = await app.controlAgent({ type: "set-next-draft", steps: [
      { type: "text", text: JSON.stringify({ notes }) }, { type: "completed" },
    ] });
    await advance();
    await expect.poll(async () => (await app.controlAgent({ type: "stats" })).lastDraftRun).not.toBe(prior.lastDraftRun);
    const { lastDraftRun } = await app.controlAgent({ type: "stats" });
    advance = async () => {
      for (let i=0; i<2; i++) await app.controlAgent({ type:"deliver", runId:lastDraftRun! });
    };
  }
  const prompt = await answer(app, advance, { name: "Scout", instructions: "Link unresolved issues." });
  expect(prompt).toContain("Only unresolved issues");
  expect(prompt).toContain("Link reports");
  await expect(page.locator(".oct-user")).toHaveText([request]);
  await page.getByRole("button", { name: "Save template" }).click();
  await expect(page.locator(".oct-item")).toContainText("Unassigned");
  await app.app.close();
  const check = new DatabaseSync(path);
  try {
    expect(check.prepare("SELECT count(*) AS n FROM entries WHERE text=?").get(source)?.["n"]).toBe(1);
  } finally { check.close(); }
});

test("Octie templates use isolated source context and independent project settings", async ({ lab }) => {
  const app = await lab.open("octies");
  const { page } = app;
  await page.setViewportSize({ width: 1047, height: 600 });
  const shot = (state: string) => page.screenshot({ path: "test-reports/screenshots/octies-" + state + ".png", animations: "disabled", scale: "css" });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const row = page.getByRole("region", { name: "Octave", exact: true }).locator(".session-row").filter({ hasText: "Passenger types" }).first();
  await row.hover();
  await row.locator(".session-more").click();
  await shot("menu");
  await button("Create Octie template").click();
  const prompt = await answer(app, () => button("Skip").click(), { name: "Scout", role: "Issue finder", instructions: "Find recurring issues.", read: "Recent discussions", result: "A short report with links" });
  expect(prompt).toContain("Some fares depend");
  expect(prompt).toContain("Use the source session alone");
  await expect(page.getByLabel("Octie name", { exact: true })).toHaveValue("Scout");
  const field = page.getByLabel("Instructions", { exact: true });
  await shot("conversation");
  await field.fill("Only unresolved issues.");
  await page.locator(".oct-row").filter({ hasText: "Instructions" }).getByText("Ask Octave").click();
  await page.getByLabel("Template message").fill("Focus on navigation");
  await answer(app, () => button("Send ⌘↵").click(), { instructions: "Find navigation issues.", name: "Wrong" });
  await expect(button("Accept replacement")).toBeVisible();
  await expect(field).toHaveValue("Only unresolved issues.");
  await shot("draft");
  await button("Accept replacement").click();
  await expect(field).toHaveValue("Find navigation issues.");
  await button("Weekends").click();
  await shot("schedule");
  await button("Save template").click();
  await expect(page.locator(".oct-item")).toBeVisible();
  await shot("templates");
  await page.setViewportSize({ width:800, height:600 });
  await shot("sidebar");
  await page.setViewportSize({ width:1047, height:600 });
  await page.locator(".oct-item").filter({ hasText: "Unassigned" }).click();
  await expect(button("Weekends")).toHaveAttribute("aria-pressed","true");
  await shot("library");
  await button("Assign to project").click();
  await expect(page.getByLabel("Tokens per run")).toBeVisible();
  await button("Octave menu").click();
  await page.getByRole("region", { name: "Octave", exact: true }).getByText("Octies", { exact: true }).click();
  await page.locator(".oct-item").filter({ hasText: "Scout" }).click();
  await shot("project");
  await page.getByLabel("Reflect on discussions for Ideas").check();
  await expect(page.getByLabel("Input tokens")).toHaveValue("20000");
  await expect(page.getByLabel("Output tokens")).toHaveValue("2000");
  await shot("reflection");
  await button("Assign to project").click();
  await expect(page.locator(".oct-item").filter({ hasText: "Scout" })).toContainText("Edit");
  await button("Selected days").click();
  await button("Mon").click();
  await page.getByLabel("Tokens per run").fill("10000");
  await page.getByLabel("Tokens per run").fill("-1");
  await button("Enabled").click();
  await expect(page.getByLabel("Tokens per run")).toHaveValue("-1");
  await expect(page.locator(".oct-item").filter({ hasText: "Scout" })).toContainText("Paused");
  await expect(page.getByLabel("Tokens per run")).toBeVisible();
  await page.locator(".oct-shortcut").click();
  await button("Global Octies").click();
  await page.locator(".oct-item").filter({ hasText: "Scout" }).click();
  await page.locator(".oct-pane").getByRole("button", { name: "Octave", exact: true }).click();
  await button("Set up global Octie").click();
  await expect(page.locator(".oct-item").filter({ hasText: "Scout" })).toContainText("Edit");
  await page.locator(".oct-pane").evaluate(el => el.scrollTop = 0);
  await shot("global");
  await page.locator(".oct-card textarea").fill("");
  await button("Enabled").click();
  await expect(button("Paused")).toBeVisible();
  await expect(page.locator(".oct-card textarea")).toHaveValue("");
  await page.locator(".octies nav").getByText("Settings").click();
  await page.getByLabel("Simultaneous catch-up runs").fill("4");
  await button("Save settings").click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await shot("budget");
  await page.setViewportSize({width:860,height:660});
  await shot("budget-resized");
  await page.setViewportSize({width:1047,height:600});
  await button("Templates").click();
  await button("New template").click();
  await page.getByLabel("Template message").fill("Summarize new ideas");
  await answer(app, () => button("Send ⌘↵").click(), { name: "Fern", instructions: "Summarize new ideas." });
  await expect(field).toHaveValue("Summarize new ideas.");
  await row.locator(".discussion").click();
  await button("Discussion menu").click();
  await button("Create Octie template").click();
  await page.getByLabel("Template message").fill("Focus on missing passenger types");
  const focused = await answer(app, () => button("Send ⌘↵").click(), { instructions: "Flag bookings with missing passenger types." });
  expect(focused).toContain("Some fares depend");
  expect(focused).toContain("Focus on missing passenger types");
  await expect(field).toHaveValue("Flag bookings with missing passenger types.");
});
