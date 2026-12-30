import { _electron } from "@playwright/test";
import { createServer } from "vite";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import executablePath from "../../apps/desktop/node_modules/electron/index.js";

const profile = await mkdtemp(join(tmpdir(),"otter-"));
const server = await createServer({root:"tools/otter",server:{host:"127.0.0.1"}});
let app;
try {
  await mkdir("test-reports/screenshots",{recursive:true});
  await server.listen();
  app = await _electron.launch({ executablePath, args:["--user-data-dir="+profile,"tools/otter/preview.cjs"] });
  const page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("console", msg => {
    if (msg.type()==="error") errors.push(msg.text());
  });
  page.on("pageerror", error => errors.push(error.message));
  const shot = name => page.screenshot({scale:"css",path:"test-reports/screenshots/"+name+".png"});
  const frame = () => page.locator("output").textContent();
  const scrub = value => page.locator("input").evaluate(async (el,n) => {
    el.value = n;
    el.dispatchEvent(new Event("input"));
    // Let the compositor present the newly submitted WebGL frame before capture.
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  },value);
  const mockup = resolve(".octave/mockups/approved.html");
  if (existsSync(mockup)) {
    await page.goto(pathToFileURL(mockup).href);
    await scrub(45);
    await shot("studio");
  }
  await page.goto(server.resolvedUrls.local[0]);

  await page.waitForSelector("output");
  if (await page.textContent("#play") === "Play") await page.click("#play");
  await page.waitForFunction(() => document.querySelector("output").value !== "000 / 810");
  await page.waitForFunction(() => document.querySelector("#fps").textContent);
  const normalSpeed = await page.textContent("#fps");
  console.log("Normal speed",normalSpeed);
  assert.ok(parseInt(normalSpeed)<=60,"First FPS sample exceeded the selected rate");
  const stageShot = name => page.locator(".stage canvas").screenshot({
    scale:"css", path:"test-reports/screenshots/"+name+".png"
  });
  assert.equal(await page.getAttribute("#swim","aria-pressed"),"true");
  await page.click("#ribbons");
  assert.equal(await page.getAttribute("#wet","aria-pressed"),"false");
  assert.equal(await page.getAttribute("#ribbons","aria-pressed"),"true");
  for (const index of [0,45,75,90,105,120,135,150,180,270,360,450,540,630,720]) {
    await scrub(index);
    await stageShot("ribbons-"+index);
  }
  await shot("ribbons");
  assert.equal(await page.textContent("#trail"),"Show face");
  const frozen = await frame();
  await page.click("#trail");
  assert.equal(await page.textContent("#trail"),"Hide face");
  assert.equal(await frame(),frozen);
  for (const index of [0,90,180,360,630]) {
    await scrub(index);
    await stageShot("face-"+index);
  }
  await scrub(90);
  const study = page.locator(".stage canvas");
  const capture = () => study.screenshot({scale:"css"});
  const original = await capture();
  await shot("washes");
  await page.click("#wet");
  assert.notDeepEqual(await capture(),original);
  await stageShot("wet-brush");
  await page.click("#wet");
  assert.equal(await frame(),"090 / 810");
  assert.deepEqual(await capture(),original);
  await page.click("#swim");
  assert.ok(await page.isHidden("#wet"));
  const strip = await page.evaluate(async () => {
    const {createOtter} = await import("/otter.js");
    const canvas = document.createElement("canvas");
    canvas.width = 420;
    canvas.height = 300;
    const draw = await createOtter(canvas);
    // The paper pass must preserve clear paper and partial pigment coverage.
    const probe = document.createElement("canvas");
    probe.width = canvas.width;
    probe.height = canvas.height;
    const pixels = probe.getContext("2d",{willReadFrequently:true});
    // Check geometry directly: motion must come from the paths, with
    // fixed UVs and a rigid head, even when the tail strokes fan apart.
    // The tail must change curvature. A single rotation would give
    // the same angle everywhere and a simultaneous reversal.
    const {tailBend,acting} = await import("/acting.js");
    const bends = [.62,.81,1].map(s=>Array.from({length:270},
      (_,frame)=>tailBend(frame*Math.PI/405,s)));
    const [base,mid,tip] = bends;
    const trough = values => values.indexOf(Math.min(...values));
    if (trough(base) >= trough(mid) || trough(mid) >= trough(tip) || trough(tip)-trough(base)<10 ||
        !tip.some((angle,i)=>angle-base[i]<-1.1) ||
        !tip.some((angle,i)=>angle-base[i]>.25))
      throw new Error("Missing tail recoil or delayed tip flick");
    // The extra flick belongs to the first glide. Compare tip rotation
    // relative to the hips at the same beat of the other two strokes.
    const hook = frame => {
      const t = frame*Math.PI/405;
      return tailBend(t,1)-tailBend(t,.62);
    };
    if (base[150]<-.05 || tip[150]>-1 || tip[180]<0)
      throw new Error("Tip should keep sweeping as the hips settle, then curl back");
    if (hook(225)+.6 >= Math.min(hook(495),hook(765)) || hook(258)-hook(225)<1)
      throw new Error("Missing independent tail flick during the first glide");
    const {ribbons} = await import("/study.js");
    const {paint} = await import("/wash.js");
    const source = new Image();
    source.src = "/watercolor.png";
    await source.decode();
    const layers = paint(source,{});
    const {spine} = await import("/spine.js");
    const meshes = [];
    const swimPose = spine({add:mesh=>meshes.push(mesh)},layers.fur,layers.bleed);
    const vertices = meshes[0].geometry.attributes.position;
    for (let frame=0;frame<810;frame++) {
      swimPose(acting(frame*Math.PI/405,1));
      for (let j=0;j<vertices.count;j++) {
        if (!(Math.abs(vertices.getX(j))<735 && Math.abs(vertices.getY(j))<525))
          throw new Error("Swim clipped at "+frame);
      }
    }
    const pose = ribbons(layers);
    const body = pose(0,true).children.find(item=>item.isGroup);
    const paths = body.children.filter(item=>item.geometry.hasAttribute("across"));
    const fixed = paths.map(mesh=>mesh.geometry.attributes.uv.array.slice());
    const head = body.children.find(mesh=>!paths.includes(mesh));
    const face = head.geometry.attributes.position.array.slice();
    pose(0,false);
    if (head.visible || paths.some(mesh=>!mesh.visible))
      throw new Error("Body isolation failed");
    pose(0,true);
    if (!head.visible) throw new Error("Missing face");
    // A pigment parcel should match the next downstream sample more
    // closely than the upstream one. Check the wraparound step as well.
    const {pigmentMap} = await import("/transport.js");
    const {data,width} = pigmentMap().image;
    const density = (x,y,k) => data[(Math.floor(k/9)*32+y)*width+k%9*96+x];
    let forward = 0, reverse = 0, fresh = 0, faded = 0;
    for (let k=0;k<162;k++) {
      for (let y=0;y<32;y++) {
        const d = density(50,y,k);
        forward += Math.abs(d-density(52,y,(k+1)%162));
        reverse += Math.abs(d-density(48,y,(k+1)%162));
        fresh += density(10,y,k);
        faded += density(90,y,k);
      }
    }
    if (forward>=reverse || fresh<=faded) throw new Error("Missing downstream transport or drying");
    const spans = [];
    const shoulders = [];
    for (let frame=0;frame<1620;frame++) {
      pose((frame%810)*Math.PI/405,true,frame>=810);
      if (!head.geometry.attributes.position.array.every((v,k)=>v===face[k]))
        throw new Error("Head geometry deformed");
      // Bound the deformed strips including the gentle root tilt.
      const cos = Math.cos(body.rotation.z), sin = Math.sin(body.rotation.z);
      paths.forEach((mesh,j)=>{
        const positions = mesh.geometry.attributes.position.array;
        for (let i=0;i<positions.length;i+=3) {
          const x = positions[i]*cos-positions[i+1]*sin+body.position.x;
          const y = positions[i]*sin+positions[i+1]*cos+body.position.y;
          if (!(Math.abs(x)<735 && Math.abs(y)<525)) throw new Error(`Ribbon clipped at ${frame} (${x}, ${y})`);
        }
        if (frame%15===0 && !mesh.geometry.attributes.uv.array.every((v,k)=>v===fixed[j][k]))
          throw new Error("Paint slipped across a ribbon");
      });
      const tip = mesh => mesh.geometry.attributes.position.array.slice(-3);
      const a = tip(paths[0]), b = tip(paths.at(-1));
      shoulders.push(paths[0].geometry.attributes.position.getY(13*32+6));
      spans.push(Math.hypot(a[0]-b[0],a[1]-b[1]));
    }
    if (Math.max(...shoulders)-Math.min(...shoulders)<16) throw new Error("Shoulder is rigid");
    if (paths.length!==6 || Math.max(...spans)-Math.min(...spans)<20)
      throw new Error("Tail strokes no longer open and close");
    // The stroke positions repeat, even across a mode change.
    function ribbonFrame(t) {
      draw(t,0,false,true);
      pixels.clearRect(0,0,canvas.width,canvas.height);
      pixels.drawImage(canvas,0,0);
      return pixels.getImageData(0,0,canvas.width,canvas.height).data;
    }
    const start = ribbonFrame(0), middle = ribbonFrame(1.7);
    draw(2,1,true);
    const replay = ribbonFrame(0), end = ribbonFrame(2*Math.PI);
    let pigment = 0, split = 0;
    for (let i=0;i<start.length;i+=4) {
      const x = (i/4)%canvas.width, y = Math.floor(i/4/canvas.width);
      for (let c=i;c<i+4;c++) {
        if (start[c]!==replay[c] || Math.abs(start[c]-end[c])>3)
          throw new Error("Ribbons changed across replay or loop seam");
      }
      if (x<180 && y>126) {
        if (start[i+3]>160 && middle[i+3]>160 && Math.abs(start[i]-middle[i])>18) pigment++;
        if (Math.abs(start[i+3]-middle[i+3])>60) split++;
      }
    }
    if (pigment<400 || split<100) throw new Error("Missing brush motion");
    pixels.clearRect(0,0,canvas.width,canvas.height);
    draw(1,1,false);
    pixels.drawImage(canvas,0,0);
    const rgba = pixels.getImageData(0,0,canvas.width,canvas.height).data;
    if (rgba[3] || !rgba.some((v,i) => i%4===3 && v>16 && v<225))
      throw new Error("Expected a transparent canvas with translucent edges");
    // The trailing wash must sample the timeline even after an unrelated
    // transition. Compare the alpha channel before compositing on the stage.
    draw(4,.3,true);
    draw(1,1,false);
    pixels.clearRect(0,0,canvas.width,canvas.height);
    pixels.drawImage(canvas,0,0);
    const repeated = pixels.getImageData(0,0,canvas.width,canvas.height).data;
    for (let i=3;i<rgba.length;i+=4) {
      if (Math.abs(repeated[i]-rgba[i])>2)
        throw new Error("Stroke coverage depended on the preceding pose");
    }
    // The droplets toggle leaves the underlying current intact.
    function waterAt(frame,swim=1) {
      const capture = visible => {
        draw(frame*Math.PI/405,swim,visible);
        pixels.clearRect(0,0,canvas.width,canvas.height);
        pixels.drawImage(canvas,0,0);
        return pixels.getImageData(0,0,canvas.width,canvas.height).data;
      };
      const off = capture(false), on = capture(true);
      const coverage = {current:0,spray:0,total:0};
      for (let i=3;i<on.length;i+=4) {
        const x = (i>>2)%canvas.width, y = Math.floor(i/4/canvas.width);
        if (x>115 && x<238 && y>252 && off[i]>40) coverage.current++;
        if (on[i]-off[i]<40) continue;
        if (y<120) coverage.spray++;
        coverage.total++;
      }
      return coverage;
    }
    for (let frame=0;frame<810;frame+=45) {
      const idle = waterAt(frame,0), swim = waterAt(frame);
      if (idle.total || idle.current) throw new Error("Visible water during Idle at "+frame);
      if (!swim.spray || !swim.current) throw new Error("Missing Swim pigment at "+frame);
    }
    for (const swim of [0,1]) {
      const sample = t => {
        draw(t,swim,true);
        pixels.clearRect(0,0,canvas.width,canvas.height);
        pixels.drawImage(canvas,0,0);
        return pixels.getImageData(0,0,canvas.width,canvas.height).data;
      };
      const a = sample(0), b = sample(2*Math.PI);
      const error = a.reduce((sum,v,i) => sum+Math.abs(v-b[i]),0);
      if (error/a.length>.1) throw new Error("Loop endpoints disagree");
    }
    const sheet = document.createElement("canvas");
    sheet.width = 1400;
    sheet.height = 1000;
    const ctx = sheet.getContext("2d");
    ctx.fillStyle = "#282338";
    ctx.fillRect(0,0,1400,1000);
    for (let i=0;i<25;i++){
      draw(i/25*Math.PI*2,1,true);
      ctx.drawImage(canvas,i%5*280,Math.floor(i/5)*200,280,200);
    }
    return sheet.toDataURL().split(",")[1];
  });
  await writeFile("test-reports/screenshots/stroke.png",Buffer.from(strip,"base64"));
  for (const index of [0,45,70,90,105,120,135,150,165,186,205,225,258,270,420,630,750]) {
    await scrub(index);
    await stageShot("stroke-"+index);
  }
  await scrub(45);
  await shot("swim");
  const stage = page.locator(".stage");
  const first = await stage.screenshot();
  await scrub(93);
  await scrub(45);
  const second = await stage.screenshot();
  if (!first.equals(second)) {
    // Allow subpixel rounding at antialiased edges in composited screenshots.
    const maxDelta = await app.evaluate(({nativeImage}, pair) => {
      const [a,b] = pair.map(s=>nativeImage.createFromBuffer(Buffer.from(s,"base64")).toBitmap());
      if (a.length !== b.length) return Infinity;
      return a.reduce((m,v,i)=>Math.max(m,Math.abs(v-b[i])),0);
    },[first,second].map(s=>s.toString("base64")));
    assert.ok(maxDelta <= 3);
  }
  await page.click("#next");
  assert.equal(await frame(),"046 / 810");
  await page.selectOption("#rate","24");
  assert.equal(await frame(),"018 / 324");
  await page.click("#next");
  assert.equal(await frame(),"019 / 324");
  await page.selectOption("#rate","60");
  assert.equal(await frame(),"048 / 810");
  await scrub(90);
  for (const fps of [12,24,30,60]) {
    await page.selectOption("#rate",String(fps));
    assert.equal(parseInt(await frame()),fps*1.5);
    assert.equal(await page.locator("input").getAttribute("max"),String(13.5*fps));
  }
  await scrub(46);
  await page.hover("#prev");
  await page.mouse.down();
  await page.waitForTimeout(540);
  await page.mouse.up();
  const released = await frame();
  assert.ok(parseInt(released)<45);
  await page.waitForTimeout(180);
  assert.equal(await frame(),released);
  await scrub(809);
  await page.focus("#next");
  await page.keyboard.down("Space");
  await page.waitForTimeout(420);
  await page.keyboard.up("Space");
  assert.equal(await frame(),"810 / 810");
  await page.selectOption("#speed",".5");
  await page.click("#restart");
  await page.waitForTimeout(600);
  console.log(await page.textContent("#fps"));
  assert.ok(parseInt(await frame())>0 && parseInt(await frame())<45);
  await page.click("#idle");
  const before = parseInt(await frame());
  await page.waitForTimeout(100);
  await page.click("#swim");
  assert.ok(parseInt(await frame()) >= before);
  await page.click("#idle");
  await scrub(0);
  await shot("rest");
  const pose = await stageShot("pose");
  // Compare the rig and the source coat at the same camera scale.
  const preview = page.locator(".stage canvas");
  await preview.evaluate(async canvas => {
    const ref = new Image();
    ref.src = "/watercolor.png";
    await ref.decode();
    const paper = document.createElement("canvas");
    paper.width = canvas.width;
    paper.height = canvas.height;
    const ctx = paper.getContext("2d");
    ctx.translate(420,300);
    ctx.scale(840/1470,600/1050);
    const {coatCanvas} = await import("/wash.js");
    ctx.drawImage(coatCanvas(ref),-768,-512);
    canvas.replaceWith(paper);
    paper.original = canvas;
  });
  const painting = await stageShot("painting");
  await preview.evaluate(paper => paper.replaceWith(paper.original));
  const difference = await app.evaluate(({nativeImage}, pair) => {
    const [a,b] = pair.map(s => nativeImage.createFromBuffer(Buffer.from(s,"base64")).toBitmap());
    if (a.length !== b.length) return Infinity;
    return a.reduce((sum,v,i) => sum + Math.abs(v-b[i]),0) / (a.length*.75);
  },[pose,painting].map(s => s.toString("base64")));
  console.log("Resting pose mean absolute RGB difference (0–255)",difference);
  assert.ok(difference < 3, "Resting pose diverged from the watercolor reference");
  await scrub(186);
  await stageShot("blink");
  await scrub(0);
  assert.ok(await page.isDisabled("#trail"));
  await page.click("#swim");
  await scrub(45);
  await page.click("#trail");
  await stageShot("isolated");
  assert.equal(await page.textContent("#trail"),"Show droplets");
  assert.deepEqual(errors,[]);
} finally {
  await app?.close();
  await server.close();
  await rm(profile,{recursive:true,force:true});
}
