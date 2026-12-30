import * as T from "three";

// One channel of wet pigment in brush coordinates. Cache a periodic
// solution once, so the user can jump to any pose without replaying it.
const width = 96, height = 32, columns = 9, rows = 18;
const frames = columns*rows;
let cache;

function simulate() {
  const size = width*height;
  const atlas = new Uint8Array(size*frames);
  let dye = new Float32Array(size), next = dye.slice();
  const stream = dye.slice();
  const clamp = T.MathUtils.clamp;
  // Run a cycle before recording. Even at minimum downstream velocity
  // a parcel crosses the whole sheet in less than a cycle.
  for (let frame=-frames;frame<frames;frame++) {
    const t = frame*2*Math.PI/frames;
    for (let y=0;y<height;y++) {
      const cross = Math.sin(Math.PI*y/(height-1));
      for (let x=0;x<width;x++) {
        // The perpendicular gradient of a stream function gives small
        // counter-rotating currents with no flux through the long edges.
        stream[y*width+x] = cross*(2.1*Math.sin(.23*x-5*t)*Math.sin(.36*y+2*t)
          +.76*Math.cos(.38*x-7*t+.28*y));
      }
    }
    const offset = (frame%columns)*width+Math.floor(frame/columns)*height*width*columns;
    for (let y=0;y<height;y++) {
      const up = Math.min(height-1,y+1), down = Math.max(0,y-1);
      const pulse = .5+.5*Math.cos(3*t-.42*y+.95*Math.sin(2*t+.3*y));
      for (let x=0;x<width;x++) {
        const i = y*width+x;
        const vx = 2+.5*(stream[up*width+x]-stream[down*width+x]);
        const vy = .5*(stream[i-(x>0?1:0)]-stream[i+(x<width-1?1:0)]);
        // Semi-Lagrangian backtrace, bilinear sampling and a small
        // four-neighbour diffusion step. The shoulder stays loaded.
        const sx = Math.max(0,x-vx), sy = clamp(y-vy,0,height-1.001);
        const j = Math.floor(sy)*width+Math.floor(sx);
        const fx = sx%1, fy = sy%1;
        const a = dye[j]*(1-fx)+dye[j+1]*fx;
        const b = dye[j+width]*(1-fx)+dye[j+width+1]*fx;
        const carried = a*(1-fy)+b*fy;
        const blurred = (dye[j]+dye[j+1]+dye[j+width]+dye[j+width+1])*.25;
        next[i] = x<4 ? .12+.88*pulse : (.88*carried+.12*blurred)*(1-.026*(x/width)**3);
        if (frame>=0) atlas[offset+y*columns*width+x] = Math.round(next[i]*255);
      }
    }
    [dye,next] = [next,dye];
  }
  const map = new T.DataTexture(atlas,columns*width,rows*height,T.RedFormat);
  map.minFilter = map.magFilter = T.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export function pigmentMap() {
  return cache ??= simulate();
}

export const transport = `
  uniform sampler2D flow;
  float deposit(float frame, vec2 p) {
    vec2 tile = vec2(mod(frame,${columns}.),floor(frame/${columns}.));
    vec2 size = vec2(${width}.,${height}.);
    vec2 uv = (tile+(.5+p*(size-1.))/size)/vec2(${columns}.,${rows}.);
    return texture2D(flow,uv).r;
  }
  float loadAt(float time,vec2 p) {
    float f = fract(time/6.28318530718)*${frames}.;
    return mix(deposit(floor(f),p),deposit(mod(floor(f)+1.,${frames}.),p),fract(f));
  }
`;
