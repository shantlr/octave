import { ribbons } from "./study.js";
import { splashes } from "./splashes.js";
import { acting } from "./acting.js";
import { character } from "./character.js";
import * as T from "three";
import { spine } from "./spine.js";
import { paint } from "./wash.js";
import { watercolor } from "./paper.js";

export async function createOtter(canvas) {
  const image = new Image();
  image.src = new URL("./watercolor.png",import.meta.url).href;
  await image.decode();
  const renderer = new T.WebGLRenderer({canvas,alpha:true});
  const camera = new T.OrthographicCamera(-735,735,525,-525,1,1600);
  camera.position.z = 800;
  const scene = new T.Scene();
  const paper = watercolor(renderer);
  const layers = paint(image,paper);
  const {fur,bleed,time,swimming} = layers;
  const pose = spine(scene,fur,bleed);
  const act = character(scene,layers);
  const water = splashes(scene,layers,paper);
  const gesture = ribbons(layers,paper.grain);
  return (t, swim, visible, brushes=false, reactive=false) => {
    time.value = t;
    if (brushes) {
      paper.draw(gesture(t,visible,reactive),camera,{swim:0,t:0,push:0,absorption:true});
      return;
    }
    swimming.value = swim;
    const motion = acting(t,swim);
    pose(motion);
    act(motion);
    water(motion,visible);
    paper.draw(scene,camera,motion);
  };
}
