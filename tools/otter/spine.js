import * as T from "three";
import { acting, duration, pivot, tailBend } from "./acting.js";

// Dorsal and ventral landmarks in painting coordinates. Each pair defines
// the diameter of an elliptical bone section, including the hidden half.
const curled = [
  [1201,372,1201,373],[1186,321,1184,428],[1124,271,1119,490],
  [1046,212,1086,563],[958,192,1039,639],[850,226,956,722],
  [759,291,861,776],[721,454,748,810],[681,491,654,797],
  [580,436,555,743],[468,408,462,708],[337,447,389,724],
  [242,541,344,766],[204,664,332,800],[244,770,343,834],[355,848,355,847]
];
const rings = 120, sides = 48;
function profile(landmarks) {
  function edge(offset) {
    return new T.CatmullRomCurve3(landmarks.map(row =>
      new T.Vector3(row[offset]-768,512-row[offset+1],0)),false,"catmullrom",.38);
  }
  const back = edge(0), belly = edge(2);
  return Array.from({length:rings+1},(_,i) => {
    const a = back.getPoint(i/rings), b = belly.getPoint(i/rings);
    const center = a.clone().lerp(b,.5);
    return {center,axis:a.sub(center)};
  });
}

export function spine(parent, material, bleed) {
  const rest = profile(curled);
  const neck = 40;
  const links = rest.map(({center},i) => center.clone().sub(rest[Math.max(0,i-1)].center));
  const geometry = new T.BufferGeometry();
  const points = new T.BufferAttribute(new Float32Array((rings+1)*sides*3),3);
  const earlier = points.clone();
  const indices = [], uv = [], inner = [], stroke = [];
  for (const [i,{center,axis}] of rest.entries()) {
    for (let j=0; j<sides; j++) {
      const k = Math.cos(j*2*Math.PI/sides);
      stroke.push(i/rings,k);
      uv.push((768+center.x+axis.x*k)/1536,(512+center.y+axis.y*k)/1024);
      inner.push(768+center.x+axis.x*k*.78,512-center.y-axis.y*k*.78);
      const left = i*sides+j, right = i*sides+(j+1)%sides;
      if (i<rings) indices.push(left,left+sides,right,right,left+sides,right+sides);
    }
  }
  geometry.setIndex(indices);
  geometry.setAttribute("position",points);
  geometry.setAttribute("earlier",earlier);
  geometry.setAttribute("stroke",new T.Float32BufferAttribute(stroke,2));
  geometry.setAttribute("uv",new T.Float32BufferAttribute(uv,2));
  geometry.setAttribute("inner",new T.Float32BufferAttribute(inner,2));
  for (const layer of [bleed,material]) {
    const body = new T.Mesh(geometry,layer);
    body.frustumCulled = false;
    body.renderOrder = layer===bleed ? 1 : 2;
    parent.add(body);
  }

  const vertex = new T.Vector3(), radial = new T.Vector3(), depth = new T.Vector3();
  const chain = new T.Vector3();
  const center = new T.Vector3(), rotation = new T.Quaternion();
  const bend = new T.Quaternion();
  const angles = new T.Euler();
  function sample({t,swim,offset,rotation:head},vertices) {
    rest.forEach((joint,i) => {
      const s = Math.max(0,(i-neck)/(rings-neck));
      const release = T.MathUtils.smoothstep(s,0,.49);
      const tail = T.MathUtils.smoothstep(s,.42,1);
      const lag = 3.8*s;
      const curl = swim*tailBend(t,s);
      const drift = (1-swim)*tail*.084*Math.sin(2*t);
      bend.setFromEuler(angles.set(0,.12*swim*tail*(1-T.MathUtils.smoothstep(s,.67,.85))*Math.sin(3*t-lag),curl+drift));
      if (i<=neck) chain.copy(joint.center);
      else chain.add(vertex.copy(links[i]).applyQuaternion(bend));

      rotation.identity().slerp(head,1-release);
      center.copy(chain).sub(pivot).applyQuaternion(rotation).add(pivot).add(offset);
      const breath = .02*Math.sin(3*t)*T.MathUtils.smoothstep(i,30,45)*(1-tail);
      const taper = 1-.1*swim*T.MathUtils.smoothstep(s,.58,.96);
      radial.copy(joint.axis).multiplyScalar((1+breath)*taper);
      depth.set(0,0,radial.length()*(.94-.32*s));
      rotation.multiply(bend);
      radial.applyQuaternion(rotation);
      depth.applyQuaternion(rotation);
      for (let j=0; j<sides; j++) {
        const a = j*2*Math.PI/sides;
        vertex.copy(center).addScaledVector(radial,Math.cos(a)).addScaledVector(depth,Math.sin(a));
        vertices.setXYZ(i*sides+j,vertex.x,vertex.y,vertex.z);
      }
    });
    vertices.needsUpdate = true;
  }
  return motion => {
    // Sample 100 ms earlier directly, independent of scrubbing and FPS.
    sample(acting(motion.t-.1*2*Math.PI/duration,motion.swim),earlier);
    sample(motion,points);
    geometry.computeVertexNormals();
  };
}
