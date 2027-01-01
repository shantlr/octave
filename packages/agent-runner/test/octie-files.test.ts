import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect,test } from "vitest";
import { OctieFiles } from "../src/octie-files.ts";

test("outside reads are bound to one target and one answer",async()=>{
  const base=realpathSync(mkdtempSync(join(tmpdir(),"octie-")));
  try {
    const root=join(base,"repo");
    mkdirSync(root);
    const inside=join(root,"notes");
    const outside=join(base,"other");
    const path=join(root,"link");
    writeFileSync(inside,"inside");
    writeFileSync(outside,"outside");
    symlinkSync(outside,path);
    const requests:string[]=[];
    const files=new OctieFiles([root],msg=>{ if(msg.type==="permission") requests.push(msg.requestId); });
    expect((await files.read({path:inside})).text).toBe("inside");
    expect((await files.read({path})).isError).toBe(true);
    expect(requests).toEqual([]);
    const ask=()=>files.read({path,required:true});
    const first=ask();
    expect(files.answer(requests[0]!,"allow")).toBe(true);
    expect((await first).text).toBe("outside");
    const next=ask();
    expect(files.answer(requests[0]!,"allow")).toBe(false);
    files.answer(requests[1]!,"deny");
    expect((await next).isError).toBe(true);
    const changed=ask();
    rmSync(path);
    symlinkSync(inside,path);
    files.answer(requests[2]!,"allow");
    expect((await changed).isError).toBe(true);
    const pending=files.read({path:outside,required:true});
    files.expireAll();
    expect((await pending).isError).toBe(true);
    expect(files.answer(requests[3]!,"allow")).toBe(false);
  } finally { rmSync(base,{recursive:true,force:true}); }
});
