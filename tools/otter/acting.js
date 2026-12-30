import * as T from "three";

export const duration = 13.5;
export const pivot = new T.Vector3(965-768,512-370,0);

// Each push occupies about a third of a stroke. Carry a little motion
// through the glide, and vary the strength across the three strokes.
export function stroke(t, lag=0) {
  const phase = 3*t-lag;
  const pulse = (.5+.5*Math.cos(phase-1.6))**5;
  return pulse*(.88+.12*Math.sin(t-lag/3))+.09*Math.sin(phase);
}

export function acting(t, swim) {
  const seconds = t*duration/(2*Math.PI);
  const push = stroke(t);
  const turn = -.045*(1-Math.cos(t))-.055*swim*(1+Math.sin(2*t+.45));
  const tilt = .042*Math.sin(t)+swim*.018*Math.sin(2*t-.65);
  const rotation = new T.Quaternion().setFromEuler(new T.Euler(
    -.018*swim*Math.sin(2*t),turn,tilt,"YXZ"));
  const offset = new T.Vector3(
    swim*(25*Math.sin(t-.36)+13*Math.sin(3*t-1.9)+11*push),
    (14+14*swim)*Math.sin(2*t)+swim*(7*Math.sin(t)+9*push),
    22*swim*Math.sin(t));
  return {t,seconds,swim,offset,rotation,turn,push};
}

// Angular offsets along the tail, in radians. A change at the hips
// arrives later at the tip. During recovery the tip keeps travelling
// while the thicker part of the tail already bends back.
function gesture(t) {
  const phase = 3*t-1.6;
  const pulse = (beat,sharpness) => (.5+.5*Math.cos(phase-beat))**sharpness;
  const strength = .78+.21*Math.sin(t+.62);
  const gather = pulse(-.77,9);
  const drive = pulse(.04,6);
  const extend = pulse(.83,6);
  const flick = pulse(1.27,10);
  const returnCurl = pulse(1.98,5);
  const hip = -.095*gather+.27*pulse(-.38,7)-.33*pulse(.32,8)+.12*returnCurl;
  const arch = .22*gather-1.08*extend+.19*returnCurl;
  const hook = .25*drive-1.23*flick+.29*pulse(2.49,8);
  // Accent the first sweep. Lift the arch while the tip still hooks
  // down, then let the tip whip up as the base starts to settle.
  const accent = (.5+.5*Math.cos(t-1.04))**5;
  const lift = -.14*pulse(.55,9);
  const reach = -.42*pulse(.89,10);
  const snap = .57*pulse(.40,13)-.49*pulse(1.34,14);
  // A smaller, tip-led swish breaks the long glide just once per loop.
  const swish = (.5+.5*Math.cos(t-1.65))**7;
  return [
    strength*hip+accent*lift,
    strength*arch+accent*reach+swish*(-.42*pulse(3.13,15)+.15*pulse(3.84,16)),
    strength*hook+accent*snap+swish*(-.86*pulse(3.46,21)+.36*pulse(4.09,19))
  ];
}

// Bake angular spring responses once. A warm-up lap makes velocity
// continuous at the seam, including when seeking backwards.
const hz = 60;
const count = duration*hz;
const tau = 2*Math.PI;
function settle(targets, joint, rate, damping) {
  const values = new Float32Array(count);
  let angle = 0, speed = 0;
  for (let i=-count;i<count;i++) {
    const frame = (i+count)%count;
    const t = frame*tau/count;
    // Relax the tail during recovery. The three glides have different
    // amounts of resistance, with the most give at the very end.
    const relax = (.5+.5*Math.cos(3*t-3.85))**2;
    const omega = rate*(1-relax*(.24+.12*Math.sin(t+.3)));
    const torque = omega*omega*(targets[frame][joint]-angle);
    speed += (torque-2*damping*omega*speed)/hz;
    angle += speed/hz;
    if (i>=0) values[i] = angle;
  }
  return values;
}

function bakeTail() {
  const targets = Array.from({length:count},(_,i)=>gesture(i*tau/count));
  return [settle(targets,0,22,.95),settle(targets,1,13,.83),settle(targets,2,9,.72)];
}
const [hips, arches, hooks] = bakeTail();

export function tailBend(t, s) {
  const root = T.MathUtils.smoothstep(s,.33,.62);
  const mid = T.MathUtils.smoothstep(s,.58,.88);
  const tip = T.MathUtils.smoothstep(s,.81,1);
  const phase = 3*t-1.6;
  const frame = (t/tau-Math.floor(t/tau))*count;
  const i = Math.min(count-1,Math.floor(frame));
  const sample = values => T.MathUtils.lerp(values[i],values[(i+1)%count],frame-i);
  return root*sample(hips)+mid*sample(arches)+tip*sample(hooks)
    +root*(.064*Math.sin(phase-4*s)+.045*Math.sin(2*t-5*s))
    +tip*.16*Math.sin(phase-2.6);
}
