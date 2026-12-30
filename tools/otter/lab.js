import { duration } from "./acting.js";
import { createOtter } from "./otter.js";

const get = id => document.getElementById(id);
const canvas = document.querySelector("canvas");
const mini = get("mini").getContext("2d");
mini.imageSmoothingQuality = "high";
const render = await createOtter(canvas);
const slider = get("frame");
const rate = get("rate");
let end = duration * Number(rate.value);
let frame = 0;
let brushes = false;
let swim = 1;
let target = 1;
let droplets = true;
let face = false;
let reactive = false;
let playing = false;
let last, sample, request;
let count = 0;

function draw() {
  const index = Math.floor(frame);
  render(index / end * Math.PI * 2, swim, brushes ? face : droplets, brushes, reactive);
  mini.clearRect(0, 0, 96, 68);
  mini.drawImage(canvas, 0, 0, 96, 68);
  slider.value = index;
  document.querySelector("output").value = String(index).padStart(3, "0") + " / " + end;
}

function tick(now) {
  // The callback timestamp can predate play() on the first frame after
  // shader compilation. Never count that time toward the FPS sample.
  now = Math.max(last,now);
  const dt = Math.min(60, now - last) * Number(get("speed").value);
  last = now;
  const previous = Math.floor(frame);
  frame = (frame + dt * Number(rate.value) / 1000) % end;
  swim += (target - swim) * (1 - Math.exp(-dt / 110));
  if (Math.abs(target - swim) < .001) swim = target;
  if (Math.floor(frame) !== previous) {
    draw();
    count++;
  }
  if (now - sample >= 500) {
    get("fps").textContent = Math.round(count * 1000 / (now - sample)) + " fps · WebGL preview";
    sample = now;
    count = 0;
  }
  request = requestAnimationFrame(tick);
}

function run(value) {
  playing = value;
  get("play").textContent = playing ? "Pause" : "Play";
  cancelAnimationFrame(request);
  if (playing) {
    sample = last = performance.now();
    count = 0;
    request = requestAnimationFrame(tick);
  }
}

function seek(index) {
  run(false);
  frame = Math.max(0, Math.min(end, index));
  swim = target;
  draw();
}

function stepButton(button, direction) {
  let timer, source;
  function stop() {
    clearTimeout(timer);
    source = undefined;
  }
  function step(delay) {
    seek(Math.floor(frame) + direction);
    if (frame > 0 && frame < end && source !== undefined)
      timer = setTimeout(() => step(80), delay);
  }
  button.onpointerdown = event => {
    if (!event.isPrimary || event.button || source !== undefined) return;
    button.setPointerCapture(event.pointerId);
    source = event.pointerId;
    step(350);
  };
  button.onpointerup = button.onpointercancel = button.onlostpointercapture = event => {
    if (event.pointerId === source) stop();
  };
  button.onkeydown = event => {
    if (!["Enter", " "].includes(event.key)) return;
    event.preventDefault();
    if (event.repeat || source !== undefined) return;
    source = event.key;
    step(350);
  };
  button.onkeyup = event => {
    if (source === event.key) {
      event.preventDefault();
      stop();
    }
  };
  button.onclick = event => {
    if (!event.detail && source === undefined) step();
  };
  button.oncontextmenu = event => event.preventDefault();
  button.onblur = stop;
  window.addEventListener("blur", stop);
  document.addEventListener("visibilitychange", stop);
}

stepButton(get("prev"), -1);
stepButton(get("next"), 1);
slider.oninput = () => seek(Number(slider.value));
rate.onchange = () => {
  const phase = frame / end;
  end = duration * Number(rate.value);
  slider.max = end;
  frame = playing ? phase * end : Math.round(phase * end);
  count = 0;
  sample = performance.now();
  get("fps").textContent = "";
  draw();
};
get("play").onclick = () => run(!playing);
get("restart").onclick = () => {
  seek(0);
  run(true);
};
get("wet").onclick = () => {
  reactive = !reactive;
  get("wet").setAttribute("aria-pressed",String(reactive));
  draw();
};
function updateToggle() {
  get("wet").hidden = !brushes;
  get("trail").disabled = !brushes && !target;
  get("trail").textContent = brushes ? (face ? "Hide face" : "Show face")
    : !target ? "No droplets in Idle" : droplets ? "Hide droplets" : "Show droplets";
}
get("trail").onclick = () => {
  if (brushes) face = !face;
  else droplets = !droplets;
  updateToggle();
  draw();
};
const modes = [get("ribbons"),get("idle"),get("swim")];
for (const button of modes) {
  button.onclick = () => {
    const leavingStudy = brushes;
    brushes = button.id === "ribbons";
    target = Number(button.id === "swim");
    if (leavingStudy) swim = target;
    updateToggle();
    for (const mode of modes) mode.setAttribute("aria-pressed",String(mode===button));
    if (!playing) run(true);
  };
}
updateToggle();
draw();
run(!matchMedia("(prefers-reduced-motion: reduce)").matches);
