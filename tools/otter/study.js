import { tailBend } from "./acting.js";
import * as T from "three";
import { pigmentMap, transport } from "./transport.js";

// Cross-sections of the painted coat, from the cheek to the tail tip.
// All washes register to the same painting at rest. The pigment on each
// sheet determines its footprint, independently of these control edges.
const sections = [
  [1160,345,1160,700],[1030,320,1030,784],[885,326,885,843],
  [762,342,762,861],[684,392,684,841],[590,372,590,794],
  [488,373,506,760],[362,395,428,729],[255,478,367,744],
  [176,608,333,775],[193,747,331,807],[262,822,350,830],[344,866,369,851]
];
const brushes = [
  {name:"Lavender", lag:.16, swing:10},
  {name:"Deep violet", lag:.85, swing:14},
  {name:"Magenta", lag:.48, swing:24},
  {name:"Peach", lag:.27, swing:15},
  {name:"Gold", lag:0, swing:18},
  {name:"Pale pink", lag:1.04, swing:20}
];

// Interpolate the brush edges with cubic Bézier segments. Adjacent spans
// share a tangent, including as the animated control points change.
function edge(knots, column) {
  const count = knots.length-1;
  const curves = Array.from({length:count},()=>new T.CubicBezierCurve());
  function update() {
    curves.forEach((curve,i) => {
      const a = knots[i][column], b = knots[i+1][column];
      const prev = knots[Math.max(0,i-1)][column];
      const next = knots[Math.min(count,i+2)][column];
      curve.v0.copy(a);
      curve.v1.subVectors(b,prev).multiplyScalar(1/6).add(a);
      curve.v2.subVectors(a,next).multiplyScalar(1/6).add(b);
      curve.v3.copy(b);
    });
  }
  return {update, sample(i,out) {
    const span = Math.min(count-1,Math.floor(i));
    return curves[span].getPoint(i-span,out);
  }};
}

// Store light absorbed by the paint. Combining two washes gives
// A + B*(1-A) absorption per channel, equivalent to multiplying transmission.
function wash(texture,index,grain,clock) {
  return new T.ShaderMaterial({
    transparent:true, side:T.DoubleSide, forceSinglePass:true, depthWrite:false,
    blending:T.CustomBlending, blendSrc:T.OneFactor, blendDst:T.OneMinusSrcColorFactor,
    blendSrcAlpha:T.OneFactor, blendDstAlpha:T.OneMinusSrcAlphaFactor,
    uniforms:{grain,clock,flow:{value:pigmentMap()},band:{value:index},source:{value:texture}},
    vertexShader:`
      attribute float across, along;
      attribute vec2 drag;
      varying float pull;
      varying vec2 paper;
      varying vec2 mark;
      void main(){
        mark = vec2(along,across);
        paper = uv;
        pull = length(drag);
        gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader:`
      uniform sampler2D grain;
      uniform float band, clock;
      varying float pull;
      uniform sampler2D source;
      varying vec2 paper;
      varying vec2 mark;
      ${transport}
      void main(){
        float u = mark.x, v = mark.y;
        vec4 paint = texture2D(source,paper);
        if(paint.a < .002) discard;
        vec2 p = vec2(paper.x,1.-paper.y)*vec2(1536.,1024.);
        vec2 fibre = texture2D(grain,p/435.).rg-.5;
        vec2 pools = texture2D(grain,p/3700.+fibre*.002).rg-.5;
        float broken = pools.x+.46*fibre.x;
        // A feathered shoulder under the cheek. Keep ear, whiskers and
        // muzzle on the rigid face layer, even when the washes diverge.
        float beard = 68.*(1.-smoothstep(20.,138.,abs(p.x-880.)));
        float neck = p.y-458.-beard+broken*29.;
        float cap = mix(1.,smoothstep(-6.,48.,neck),smoothstep(598.,625.,p.x));
        cap *= 1.-smoothstep(978.,1140.,p.x+broken*57.);
        if(cap <= .001) discard;
        vec3 c = paint.rgb;
        float wet = loadAt(clock,vec2(u,(band+v)/6.));
        // Separate optical densities by hue and value. Broad blooms cross
        // colour boundaries so the washes can meet in irregular patches.
        float red = c.r+.22*broken;
        float warm = smoothstep(-.17,.23,c.r-c.b+.18*pools.y);
        float violet = 1.-smoothstep(.26,.65,red);
        float light = smoothstep(.49,.9,c.g+.28*broken);
        float rose = smoothstep(.58,.93,red)*(1.-warm);
        float depth = .44+.25*broken;
        if(band==1.) depth = .68*violet+.065;
        if(band==2.) depth = .63*rose*(1.-light)+.085*(1.-violet);
        if(band==3.) depth = .34*warm+.15*light;
        if(band==4.) depth = .30*warm+.05*(1.-violet);
        if(band==5.) depth = .46*light*(1.-warm)+.08*(1.-violet);
        float dry = smoothstep(.64,1.,u);
        float hairs = texture2D(grain,mark*vec2(.058,1.3)+band*.19).r-.5;
        depth *= .83+.38*wet+.19*pools.y+.13*fibre.y;
        depth *= 1.-dry*smoothstep(.08,.51,hairs+.35*broken-.16*wet);
        // Fast gestures run out of paint at the edge of the brush.
        // Leave irregular channels between tufts and a darker tide line
        // where the surrounding wet pigment collects.
        float lift = smoothstep(.01,.95,pull);
        float reserve = pools.y+.52*broken+.24*fibre.y+.39*hairs;
        float reach = lift*(.24+.76*dry);
        float pore = reserve+.44*reach-.27*wet;
        float fringe = smoothstep(.20,.49,pore);
        float tide = exp(-pow(abs(pore-.20)*10.,2.));
        depth *= 1.+lift*(.36*tide+.37*wet-.21);
        float gap = abs(v-.43-.19*sin(9.*u+band)+.047*reserve);
        float fork = smoothstep(.71,.95,u)*(1.-smoothstep(.012,.115,gap));
        float skip = reach*max(.54*fringe,.89*fork);
        // Water pushes pigment out of the centre of a bloom and
        // concentrates it at the rim. Anchor the perimeter to paper.
        float bed = texture2D(grain,p/12400.+.002*pools).b;
        float radius = .53*lift+.23*wet;
        float pool = bed+.22*pools.x+.07*fibre.y-radius;
        float rim = exp(-pow(abs(pool)*21.,2.));
        float bloom = smoothstep(.16,.42,u)*(1.-dry)*lift;
        depth *= 1.+bloom*(.31*rim-.39*(1.-smoothstep(-.17,.03,pool)));
        vec3 absorbed = 1.-pow(max(c,vec3(.012)),vec3(depth));
        float coverage = paint.a*cap*(1.-skip);
        gl_FragColor = vec4(absorbed*coverage,coverage*min(1.,depth*2.));
      }`
  });
}

function stroke(parent,brush,index,grain,texture) {
  const knots = sections.map(()=>[new T.Vector2(),new T.Vector2()]);
  const outer = edge(knots,0), inner = edge(knots,1);
  const a = new T.Vector2(), b = new T.Vector2();
  const segments = (knots.length-1)*16;
  const clock = {value:0};
  const tufts = 12, stride = tufts+1;
  const points = new T.BufferAttribute(new Float32Array((segments+1)*stride*3),3);
  const drag = new T.BufferAttribute(new Float32Array(points.count*2),2);
  const uv = new T.BufferAttribute(new Float32Array(points.count*2),2), along = [], across = [], indices = [];
  for (let i=0;i<=segments;i++) {
    for(let k=0;k<=tufts;k++) {
      const v = k/tufts, j = i*stride+k;
      across.push(v);
      along.push(i/segments);
      if (i && k) indices.push(j-stride-1,j-stride,j,j-stride-1,j,j-1);
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute("drag",drag);
  geometry.setIndex(indices);
  geometry.setAttribute("position",points);
  geometry.setAttribute("uv",uv);
  geometry.setAttribute("along",new T.Float32BufferAttribute(along,1));
  geometry.setAttribute("across",new T.Float32BufferAttribute(across,1));
  const mesh = new T.Mesh(geometry,wash(texture,index,grain,clock));
  mesh.name = brush.name;
  mesh.frustumCulled = false;
  parent.add(mesh);

  const {lag,swing} = brush;
  const previous = new T.Vector2(), chain = new T.Vector2();
  sections.forEach(([x,y,x2,y2],i)=>{
    knots[i][0].set(x,y);
    knots[i][1].set(x2,y2);
  });
  outer.update();
  inner.update();
  for(let i=0;i<=segments;i++){
    outer.sample(i/16,a);
    inner.sample(i/16,b);
    for(let k=0;k<=tufts;k++){
      const v = k/tufts;
      uv.setXY(i*stride+k,T.MathUtils.lerp(a.x,b.x,v)/1536,1-T.MathUtils.lerp(a.y,b.y,v)/1024);
    }
  }
  function trace(t,history) {
    sections.forEach(([x1,y1,x2,y2],i)=>{
      const x = (x1+x2)/2, y = (y1+y2)/2;
      const dx = x2-x, dy = y2-y;
      const u = i/(knots.length-1);
      const free = T.MathUtils.smoothstep(u,0,.33);
      const phase = 3*t-4.8*u;
      const follow = phase-lag;
      const angle = -.80*tailBend(t-.012*lag,u);
      const open = Math.max(0,angle)*.42;
      const sin = Math.sin(angle), cos = Math.cos(angle);
      const mx = x-previous.x, my = y-previous.y;
      if (i===0) chain.set(x,y);
      else {
        // Foreshorten the extended tip as it sweeps toward the viewer.
        const reach = 1-.20*T.MathUtils.smoothstep(angle,.45,1.8);
        chain.x += (mx*cos-my*sin)*reach;
        chain.y += mx*sin+my*cos;
      }
      previous.set(x,y);
      const spread = Math.sin(2*t-4*u+index*1.35);
      const cx = chain.x+free*(13*Math.cos(follow)+swing*spread*.68)+open*(index-2)*9;
      const cy = chain.y+free*(20*Math.sin(phase)+.61*swing*Math.sin(follow+index*1.24))
        +swing*.52*Math.sin(2*t-3*u+lag)+open*(index-2)*8;
      const pressure = 1+free*(.043*Math.sin(follow+.7*index)+.047*spread)-.11*open;
      const nx = (dx*cos-dy*sin)*pressure, ny = (dx*sin+dy*cos)*pressure;
      knots[i][0].set(cx-nx,cy-ny);
      knots[i][1].set(cx+nx,cy+ny);
    });
    outer.update();
    inner.update();
    for(let i=0;i<=segments;i++){
      outer.sample(i/16,a);
      inner.sample(i/16,b);
      const u = i/segments;
      for(let k=0;k<=tufts;k++){
        const v = k/tufts;
        const slip = (1+2*u)*Math.sin(3*t-6*u-k*.49-lag);
        const j = i*stride+k;
        const x = T.MathUtils.lerp(a.x,b.x,v)-768+slip;
        const y = 512-T.MathUtils.lerp(a.y,b.y,v)+slip*Math.cos(k*.4);
        if (history) drag.setXY(j,x,y);
        else points.setXYZ(j,x,y,0);
      }
    }
  }

  return (t,reactive) => {
    clock.value = t;
    // Sample an earlier gesture explicitly so reversing and seeking give
    // the same bristle positions as playing forward.
    if (reactive) trace(t-.15-.055*lag,true);
    trace(t,false);
    if (reactive) {
      for (let j=points.count-1;j>=0;j--) {
        const u = along[j], v = across[j];
        const tail = T.MathUtils.smoothstep(u,.53,.98);
        const dx = drag.getX(j)-points.getX(j), dy = drag.getY(j)-points.getY(j);
        const speed = Math.hypot(dx,dy);
        const free = T.MathUtils.smoothstep(u,.10,.39);
        const tuft = .5+.5*Math.sin(10*v+index*1.76+u*3);
        const tip = T.MathUtils.smoothstep(u,.74,1);
        const lagging = free*(.12+.19*tuft*(1-tip)+tail*(.25+.22*Math.sin(index*1.76)));
        const spread = tail*(v-.5)*Math.min(1,speed/36)*.33*(1-tip);
        // Follow the moving tangent into a fine point. The thin outer
        // layers travel farther than the loaded violet core.
        const back = Math.max(0,j-16*stride);
        const length = tip*(.14+.47*Math.min(speed/39,1))*(index===2 ? 1.45 : .53);
        const reachX = (points.getX(j)-points.getX(back))*length;
        const reachY = (points.getY(j)-points.getY(back))*length;
        points.setXYZ(j,points.getX(j)+dx*lagging-dy*spread+reachX,
          points.getY(j)+dy*lagging+dx*spread+reachY,0);
        const strength = free*1.5/(speed+16);
        drag.setXY(j,dx*strength,dy*strength);
      }
    } else drag.array.fill(0);
    drag.needsUpdate = true;
    points.needsUpdate = true;
  };
}

function face(texture) {
  const material = new T.ShaderMaterial({
    transparent:true,depthWrite:false,uniforms:{source:{value:texture}},
    vertexShader:`
      varying vec2 mark;
      void main(){
        mark = uv;
        gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader:`
      uniform sampler2D source;
      varying vec2 mark;
      void main(){
        vec4 ink = texture2D(source,mark);
        vec2 p = vec2(mark.x,1.-mark.y)*vec2(1536.,1024.);
        float cheek = 1.-smoothstep(153.,243.,length((p-vec2(974.,340.))*vec2(.82,1.)));
        float ear = 1.-smoothstep(67.,94.,length((p-vec2(727.,375.))*vec2(.72,1.)));
        float collar = smoothstep(626.,744.,p.x)*(1.-smoothstep(516.,616.,p.y));
        float nose = smoothstep(1010.,1130.,p.x)*(1.-smoothstep(448.,558.,p.y));
        gl_FragColor = vec4(1.-ink.rgb,ink.a*max(max(cheek,collar),max(ear,nose)));
      }`
  });
  const mesh = new T.Mesh(new T.PlaneGeometry(1536,1024),material);
  mesh.renderOrder = 1;
  return mesh;
}

export function ribbons({texture},grain) {
  const scene = new T.Scene();
  const body = new T.Group();
  scene.add(body);
  const strokes = brushes.map((brush,i)=>stroke(body,brush,i,grain,texture));
  const head = face(texture);
  body.add(head);
  return (t,showFace,reactive=false)=>{
    // The flat washes extend farther than the foreshortened rig.
    const surge = 50*(.5+.5*Math.cos(3*t-2.55))**3;
    body.position.set(surge+13*Math.sin(t),18*Math.sin(2*t),0);
    body.rotation.z = .022*Math.sin(t-.36);
    for (const move of strokes) move(t,reactive);
    head.visible = showFace;
    return scene;
  };
}
