import { useEffect, useState } from "react";
import { defaultBudget, nextOctieReset, type Discussion, type Library } from "@octave/contracts";
import { Button } from "./ui/button.tsx";

export function OctieStatus({ discussion, settings }: { discussion: Discussion; settings: ((cap:boolean)=>void)|undefined }) {
  const run = discussion.octie!;
  const [library,set] = useState<Library>();
  const [problem,report] = useState("");
  const paused = run.status==="pending" || run.status==="paused";
  const finished = ["completed","failed","ended"].includes(run.status);
  useEffect(()=>{
    if (finished && !run.read) void window.octave.readOctie(discussion.id).catch(()=>{});
  },[discussion.id,finished,run.read]);
  useEffect(()=>{
    if (!paused) return;
    let current=true;
    const load=()=>void window.octave.octies().then(value=>{if(current)set(value);},()=>{if(current)report("Couldn’t load the budget.");});
    load();
    const timer=setInterval(load,5000);
    return ()=>{current=false;clearInterval(timer);};
  },[paused,run.cap]);
  const budget=library?.budget??defaultBudget;
  const weekly=!!library && (library.used??0)>=budget.tokens;
  const atCap=run.cap!==undefined && run.tokens>=run.cap;
  return <section className="oct-status" aria-label="Octie run">
    <strong>{{starting:"Starting",running:"Running",waiting:"Waiting for your answer",completed:"Completed",failed:"Failed",
      pending:"Pending",paused:"Paused by the weekly budget",ended:"Ended by you"}[run.status]}</strong>
    <span>{run.tokens.toLocaleString()} tokens used{run.cap!==undefined && " of "+run.cap.toLocaleString()}</span>
    {paused && weekly && <p>Weekly budget used. Resets {new Date(nextOctieReset(budget,Date.now())).toLocaleString()}.
      {run.status==="paused" && " This run will resume automatically."} <button onClick={()=>settings?.(false)}>Change budget</button></p>}
    {run.status==="pending" && <p>{atCap ? "Run cap reached. Raise or remove the cap to continue." : "Progress saved. Continue when ready."}
      <button onClick={()=>settings?.(true)}>Change cap</button>
      <Button disabled={!library || weekly || atCap || !!run.continued} onClick={async()=>{
        if (!await window.octave.continueOctie(discussion.id).catch(()=>false)) report("Couldn’t continue. Check the budget and run cap.");
      }}>{run.continued?"Queued":"Continue"}</Button></p>}
    {!discussion.closedAt && <p>{run.skipped} scheduled {run.skipped===1?"time":"times"} skipped. Close this run to allow the next one.
      <Button onClick={async()=>{
        const result=await window.octave.closeDiscussion(discussion.id).catch(()=>undefined);
        if (result?.status!=="accepted") report("Couldn’t close this run.");
      }}>{finished?"Close run":"End and close"}</Button></p>}
    {problem && <span role="alert">{problem}</span>}
  </section>;
}
