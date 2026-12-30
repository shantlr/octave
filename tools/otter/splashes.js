import * as T from "three";
import { acting, duration } from "./acting.js";
import { wake } from "./wake.js";

// Each cutout keeps the source's broken edges. Release times and lifetimes
// are in seconds. Bottom flecks separate from the current and drift down.
const paths = [
  // start, life, travel, rise, scale
  [1.2,4.9,-80,68,.76], [9.4,6.6,-95,94,.85], [4.3,4.3,-53,47,.83],
  [2.4,7.8,-118,82,.82], [10.5,7.4,68,71,.87], [4.8,6.2,78,59,.89],
  [8.2,3.8,-75,-66,.86], [.6,4.7,-88,-72,.8], [5.4,3.3,-53,-55,.82]
];

export function splashes(scene,layers,{grain}) {
  const water = new T.Group();
  scene.add(water);
  const orbit = wake(layers,grain);
  orbit.position.y = -12;
  water.add(orbit);
  const drops = layers.spray.map(({map,width,height}) => {
    const mesh = new T.Mesh(new T.PlaneGeometry(width,height),
      new T.MeshBasicMaterial({map,transparent:true,depthWrite:false}));
    water.add(mesh);
    return mesh;
  });
  return ({swim,t,seconds},visible) => {
    water.visible = swim>0;
    if (!water.visible) return;
    water.position.copy(acting(t-.16,swim).offset);
    water.position.z = -350;
    drops.forEach((mesh,i) => {
      const [start,life,dx,dy,size] = paths[i];
      const u = ((seconds-start+duration)%duration)/life;
      mesh.visible = visible && u<1;
      if (!mesh.visible) return;
      const {x,y,width,height} = layers.spray[i];
      const arc = dy>0 ? (1-4*(u-.5)**2) : u*u;
      const fade = T.MathUtils.smoothstep(u,0,.26)*(1-T.MathUtils.smoothstep(u,.68,1));
      mesh.position.set(x+width/2-768+dx*(u-.5),
        512-y-height/2+dy*(arc-1),0);
      mesh.scale.setScalar(size*(.6+.4*fade));
      mesh.material.opacity = swim*fade;
    });
  };
}
