import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";
import type { AgentTool, SteerableMessage, ToolReply } from "@octave/core";
import type { Decision } from "@octave/contracts";

const refused = {text:"File not read.",isError:true};

export class OctieFiles {
  readonly #roots: string[];
  readonly #send: (message:SteerableMessage)=>void;
  readonly #pending = new Map<string,(approved:boolean)=>void>();
  #ended = false;

  constructor(roots:string[],send:(message:SteerableMessage)=>void) {
    this.#roots = roots.flatMap(root=>{
      try { return realpathSync.native(root)===root && statSync(root).isDirectory() ? [root] : []; }
      catch { return []; }
    });
    this.#send = send;
  }

  get tool():AgentTool {
    const tool:AgentTool = {
      name:"read_octie_file",title:"Read one file",readOnly:true,
      description:"Read one text file by absolute path. Outside the assigned projects, set required only after finishing independent work and only when this file is necessary. It waits for permission for this read.",
      inputSchema:{type:"object",properties:{path:{type:"string"},required:{type:"boolean"}},required:["path"],additionalProperties:false},
      onOffered(){},
      call:()=>refused
    };
    return Object.assign(tool,{call:(input:unknown)=>this.read(input)});
  }

  async read(input:unknown):Promise<ToolReply> {
    if (this.#ended || !input || typeof input!=="object" || !("path" in input) ||
        typeof input.path!=="string" || !isAbsolute(input.path)) return refused;
    try {
      const file = realpathSync.native(input.path);
      const info = statSync(file,{bigint:true});
      if (!info.isFile()) return refused;
      if (!this.#roots.some(root=>{
        const path=relative(root,file);
        return !isAbsolute(path) && path!==".." && !path.startsWith(".."+sep);
      })) {
        if (!("required" in input) || input.required!==true) return refused;
        const requestId=randomUUID();
        const allowed = await new Promise<boolean>(resolve=>{
          this.#pending.set(requestId,resolve);
          this.#send({type:"permission",sequence:0,requestId,title:"Read this file once?",detail:file});
        });
        if (!allowed || this.#ended) return refused;
      }
      // A replacement while the question was open must not inherit the answer.
      const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      try {
        const actual=fstatSync(fd,{bigint:true});
        if (!actual.isFile() || actual.dev!==info.dev || actual.ino!==info.ino || realpathSync.native(input.path)!==file) return refused;
        const buffer=Buffer.alloc(256*1024);
        const size=readSync(fd,buffer);
        return {text:buffer.toString("utf8",0,size)+(actual.size>size?"\n[File truncated]":""),isError:false};
      } finally { closeSync(fd); }
    } catch {return refused;}
  }

  answer(request:string,decision:Decision) {
    const resolve=this.#pending.get(request);
    if (!resolve) return false;
    this.#pending.delete(request);
    resolve(decision==="allow");
    return true;
  }

  expireAll() {
    this.#ended=true;
    for (const [requestId,resolve] of this.#pending) {
      this.#send({type:"request-expired",sequence:0,requestId});
      resolve(false);
    }
    this.#pending.clear();
  }
}
