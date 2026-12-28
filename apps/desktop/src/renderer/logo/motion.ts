export type Mode = "standard" | "thought" | "skeptical" | "eureka" | "overheating";
export type Pose =
  | "idle"
  | "working"
  | "finished"
  | "curious"
  | "calm"
  | "sleep-moon"
  | "waking"
  | "stretching"
  | "blinking"
  | "waiting"
  | "interrupted"
  | "reading"
  | "waving";

// CSS transitions carry the visible pose across interruptions. Only the changing
// outline, gaze and timed gestures need to share a frame clock.
export function animateLogo(root: HTMLElement, motion: MediaQueryList) {
  const fin = root.querySelector(".manta")!;
  const lid = root.querySelector(".pressed-eyes")!;
  const gradient = root.querySelector("#octave-warm")!;
  let current: Pose = "idle",
    mode: Mode = "standard",
    started = 0,
    fl = 0,
    fr = 0,
    energy = 0;
  let cooling = false,
    releaseCurl = 0,
    lastPose = [0, 0, 0, 0, 0, 0],
    releasePose = lastPose;
  function expression(t: number, ease: number) {
    const live = current === "working" && !motion.matches;
    if (!live && !energy) return;
    energy += ((live ? 1 : 0) - energy) * ease;
    if (energy < 0.001 && !live) energy = 0;
    const sec = Math.max(0, t - started) / 1000,
      pi = Math.PI;
    const clamp = (x: number) => Math.min(1, Math.max(0, x));
    const smooth = (x: number) => 0.5 - 0.5 * Math.cos(pi * clamp(x));
    const bump = (x: number, w: number) => Math.exp(-((x / w) ** 2));

    let gaze = 0,
      chin = 0,
      bank = 0,
      bob = 0,
      squint = 1,
      flash = 0,
      size = 0.1;
    const scan = Math.sin((sec * 2 * pi) / 3.2 - pi / 2);
    gaze = scan * 49;
    bank = scan * 3.1;
    bob = 9 * Math.cos((sec * 2 * pi) / 1.6);
    let fins = scan * 34,
      press = 0;
    if (mode === "thought") {
      const moment = sec % 6.6;
      const rest = smooth((moment - 0.48) / 0.34) - smooth((moment - 2.05) / 0.32);
      const dip = smooth(moment / 0.95) - smooth((moment - 1.82) / 0.86);
      const rise = smooth((moment - 2.18) / 0.57) - smooth((moment - 4.85) / 1.21);
      const follow = smooth((moment - 2.34) / 0.86) - smooth((moment - 5.06) / 1.27);
      root.style.setProperty("--rest", String(live ? rest : 0));
      gaze = 30 * rise;
      chin = 26 * dip - 61 * rise;
      bank = 3 * dip - 1.8 * follow;
      bob = 31 * dip - 19 * follow;
      fins = -11 * follow;
      press = -32 * dip + 28 * follow;
    } else if (mode === "eureka") {
      const prep = bump(sec - 0.42, 0.16),
        pop = bump(sec - 0.79, 0.18),
        back = bump(sec - 1.11, 0.22);
      bob += 64 * prep - 78 * pop + 27 * back;
      chin += 38 * prep - 36 * pop;
      squint = 1 - 0.91 * prep;
      press = 80 * prep - 142 * pop + 63 * back;
      flash = smooth((sec - 0.49) / 0.14) * (1 - smooth((sec - 0.82) / 0.51));
      size = 0.12 + 1.01 * (1 - Math.exp(-5 * Math.max(0, sec - 0.48)));
    } else if (mode === "skeptical") {
      const beat = sec % 6.4;
      const hold = (start: number, rise: number, end: number, fall: number) =>
        smooth((beat - start) / rise) - smooth((beat - end) / fall);
      const glance = hold(0.14, 0.41, 0.8, 0.42);
      const check = hold(1.48, 0.33, 3.55, 0.8);
      const recoil = hold(1.63, 0.37, 3.25, 0.84);
      gaze = 49 * glance + 70 * check;
      bank = 3 * glance - 7 * recoil;
      chin = 13 * glance - 11 * check;
      bob = 10 * glance - 26 * recoil;
      fins = -35 * recoil;
      press = 19 * recoil;
      const leftLid = 31 * check,
        rightLid = 31 * check;
      const css = root.style;
      css.setProperty("--lid1", leftLid + "%");
      css.setProperty("--lid2", rightLid + "%");
      css.setProperty("--eye1", -leftLid * 0.17 + "px");
      css.setProperty("--eye2", -rightLid * 0.17 + "px");
    } else if (mode === "overheating") {
      const breath = Math.sin((sec * pi) / 2.25);
      bob = 12 * breath;
      bank = 0;
      press = 14 * breath;
      fins = 0;
      gaze = 0;
      chin = 8 * breath;
    }
    if (cooling) {
      const settle = smooth(sec / 0.9),
        focus = smooth((sec - 0.44) / 0.91);
      const blendFrom = (i: number, v: number, f: number) => releasePose[i]! + (v - releasePose[i]!) * f;
      gaze = blendFrom(0, gaze, focus);
      chin = blendFrom(1, chin, settle);
      bank = blendFrom(2, bank, focus);
      bob = blendFrom(3, bob, settle) + 13 * Math.sin(settle * pi);
      fins = blendFrom(4, fins, focus);
      press = blendFrom(5, press, settle);
      if (sec >= 1.36) {
        cooling = false;
        root.classList.remove("cooling");
      }
    }
    if (!cooling) {
      const mix = live ? smooth(sec / 0.32) : 0;
      const blend = (v: number, i: number) => releasePose[i]! * (1 - mix) + v * mix;
      [gaze, chin, bank, bob, fins, press] = [
        blend(gaze, 0),
        blend(chin, 1),
        blend(bank, 2),
        blend(bob, 3),
        blend(fins, 4),
        blend(press, 5),
      ];
    }
    lastPose = [gaze, chin, bank, bob, fins, press];
    fl = energy * (fins + press);
    fr = energy * (press - fins);
    const style = root.style;
    for (const [key, value] of Object.entries({ bank, gaze, chin, bob }))
      style.setProperty("--" + key, (energy * value).toFixed(2) + (key === "bank" ? "deg" : "px"));
    for (const [key, value] of Object.entries({ flash: live ? flash : 0, sizeofburst: size, squint: live ? squint : 1 }))
      style.setProperty("--" + key, String(value));
    const sweep = mode === "thought" ? Math.cos((sec * 2 * pi) / 3.8) : scan;
    ["a", "b", "c"].forEach((key, i) => {
      const strength = bump(sweep - (i - 1), 0.59);
      style.setProperty("--" + key, -43 * strength * energy + "px");
      style.setProperty("--o" + key, String(0.48 + 0.52 * strength));
    });
  }
  const outline = fin.getAttribute("d")!,
    coords = outline.match(/\d+/g)!.map(Number);
  const tucked =
    "M249 315C217 217 287 148 331 212C371 270 417 276 470 240C541 196 559 78 704 78C827 78 861 177 913 229C964 276 1027 220 996 159C964 96 1044 72 1080 157C1131 277 1055 392 941 454C832 517 767 659 626 659C468 659 434 541 331 458C283 419 262 361 249 315Z";
  const curled = tucked.match(/\d+/g)!.map(Number);
  function squeeze(value: number) {
    const outer = (-6 - 9 * value).toFixed(1),
      inner = (2 + 5 * value).toFixed(1);
    const bend = (10 - 4 * value).toFixed(1),
      edge = (83 - 3 * value).toFixed(1);
    const shape =
      "M-" + edge + " " + outer + " Q-58 " + bend + " -32 " + inner + " M32 " + inner + " Q58 " + bend + " " + edge + " " + outer;
    lid.setAttribute("d", shape);
  }
  let curl = 0;
  let heatRadius = 446;
  function setHeat(value: number) {
    heatRadius = value;
    gradient.setAttribute("r", value.toFixed(2));
  }
  function staticFins() {
    setHeat(446);
    squeeze(0);
    curl = current === "working" && mode === "overheating" ? 1 : 0;
    root.style.setProperty("--shiver", "0px");
    fin.setAttribute("d", curl ? tucked : outline);
  }
  let left = 0,
    right = 0,
    targetL = 0,
    targetR = 0,
    frame = 0,
    previous = 0;
  let waveStart = 0,
    lift = 0,
    swing = 0;
  let dip = 0,
    turn = 0;
  function balance() {
    const style = root.style;
    style.setProperty("--greet-x", -20 * turn + 6 * dip - 8 * swing + "px");
    style.setProperty("--greet-y", 25 * dip - 27 * turn + "px");
    style.setProperty("--greet-roll", 1.7 * dip - 3 * turn + 0.95 * swing + "deg");
  }
  function swim(t: number) {
    if (t - previous < 31) {
      frame = requestAnimationFrame(swim);
      return;
    }
    const lastFrame = previous;
    const ease = 1 - Math.exp(-Math.min(50, t - previous) / 150);
    previous = t;
    expression(t, ease);
    const drift = Math.sin(t * 0.00175);
    const elapsed = Math.max(0, t - waveStart);
    const phase = Math.min(1, Math.max(0, elapsed - 320) / 1320);
    const ramp = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, x)));
    const hold = current === "waving" ? ramp((elapsed - 125) / 305) * ramp((1910 - elapsed) / 335) : 0;
    const beat = Math.sin(6 * Math.PI * phase) * (1 - 0.18 * phase);
    const blend = 1 - Math.exp(-Math.min(50, Math.max(0, t - (lastFrame || t - 16))) / 64);

    if (current === "waving" || dip + turn > 0) {
      const arc = (start: number, duration: number) =>
        current === "waving" && elapsed > start && elapsed < start + duration
          ? Math.sin(((elapsed - start) * Math.PI) / duration) ** 2
          : 0;
      dip += (arc(0, 285) - dip) * blend;
      turn += (hold - turn) * blend;
      if (current !== "waving" && dip + turn < 0.001) dip = turn = 0;
      balance();
    }
    lift += (hold - lift) * blend;
    swing += (hold * beat - swing) * blend;
    left += ((current === "curious" ? targetL : 0) + fl + drift * 21 + 28 * turn - 22 * dip - 20 * swing - left) * ease;
    right += ((current === "curious" ? targetR : 0) + fr - drift * 23 - right) * ease;
    const hot = current === "working" && mode === "overheating";
    const seconds = Math.max(0, t - started) * 0.001;
    const strain = hot ? Math.exp(-((((seconds % 4.5) - 1.08) / 0.37) ** 2)) : 0;
    if (hot || curl > 0.001) {
      squeeze(strain);
      const target = hot ? 446 + 24 * Math.sin((seconds * Math.PI) / 2.25) + 9 * strain : 446;
      setHeat(heatRadius + (target - heatRadius) * ease);
    }
    if (cooling) curl = releaseCurl * (1 - ramp(seconds / 0.88));
    else curl += ((hot ? 0.74 + 0.26 * strain : 0) - curl) * ease;
    root.style.setProperty("--shiver", 15 * strain * Math.sin(seconds * 36) + "px");
    let i = 0;
    // Control points 13 through 21 trace the waving fin. Weight its tip most.
    const moving = outline.replace(/\d+/g, (n) => {
      const k = i++;
      if (k >= 26 && k < 44) {
        const j = k - 26;
        const base = +n + (k % 2 ? right * ((coords[k - 1]! - 913) / 228) ** 2 : 0);
        const tip = [0, 0.18, 0.78, 1, 1, 0.95, 0.36, 0, 0][Math.floor(j / 2)]!;
        return (base + tip * (k % 2 ? -52 * lift + 16 * dip + 26 * swing : 47 * swing)).toFixed(1);
      }
      if (k % 2 === 0) return n;
      const x = coords[k - 1]!,
        weight = x < 470 ? left * ((470 - x) / 282) ** 2 : x > 913 ? right * ((x - 913) / 228) ** 2 : 0;
      return (+n + weight).toFixed(1);
    });
    i = 0;
    const d =
      curl < 0.001 ? moving : moving.replace(/-?\d+(?:\.\d+)?/g, (n) => (+n * (1 - curl) + curled[i++]! * curl).toFixed(1));
    fin.setAttribute("d", d);
    if (!motion.matches) frame = requestAnimationFrame(swim);
  }
  function pose(x: number, y: number, a: number, look: number, down: number, l: number, r: number) {
    targetL = l;
    targetR = r;
    const s = root.style;
    for (const [key, val] of Object.entries({ angle: a + "deg", look: look + "px", down: down + "px", x: x + "px", y: y + "px" }))
      s.setProperty("--" + key, val);
  }

  return {
    show(next: Pose, expression: Mode = "standard") {
      cooling = !motion.matches && mode === "overheating" && next === "working" && expression === "standard";
      releasePose = lastPose;
      releaseCurl = curl;
      root.classList.toggle("cooling", cooling);
      current = next;
      mode = expression;
      root.dataset.pose = next;
      root.dataset.mode = mode;
      root.classList.toggle("reduced", motion.matches);
      started = performance.now();
      if (next === "waving") waveStart = started;
      if (motion.matches) {
        cancelAnimationFrame(frame);
        frame = 0;
        root.removeAttribute("style");
        dip = turn = lift = swing = left = right = energy = fl = fr = 0;
        staticFins();
      } else if (!frame) frame = requestAnimationFrame(swim);
    },
    pose,
    stop() {
      cancelAnimationFrame(frame);
    },
  };
}
