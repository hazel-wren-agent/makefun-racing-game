// race.js — the race itself: entry point, game loop, states and HUD.
//
// States: title -> countdown -> race -> finish. Physics runs on a fixed
// 1/60 step so the game plays the same at any refresh rate, and so the
// screenshot scenes (?shot=play / ?shot=end) can be staged by simulating
// the exact same steps with AI drivers in every seat.

import { CENTERLINE, TRACK_LENGTH, VIEW_WIDTH, VIEW_HEIGHT, drawTrack } from './track.js';
import { Car } from './car.js';
import { RivalDriver } from './ai.js';
import { SoundEngine } from './audio.js';

const TOTAL_LAPS = 3;
const STEP = 1 / 60;

const canvas = document.getElementById('game-canvas');
const ctx = canvas.getContext('2d');
const hud = document.getElementById('hud');
const hudLap = document.getElementById('hud-lap');
const hudPos = document.getElementById('hud-pos');
const hudSpeed = document.getElementById('hud-speed');
const hudTime = document.getElementById('hud-time');
const hudMessage = document.getElementById('hud-message');
const titleCard = document.getElementById('title-card');
const resultsCard = document.getElementById('results-card');
const resultsTitle = document.getElementById('results-title');
const resultsTable = document.getElementById('results-table');

const sound = new SoundEngine();
const keys = new Set();

// Small seeded RNG so staged scenes and AI temperaments are reproducible.
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let rng = mulberry32(1);
let cars = [];
let player = null;
let playerStandIn = null;   // an AI that drives the player's car in staged scenes
let skidMarks = [];
let state = 'title';
let raceMs = 0;
let countdownLeft = 0;
let lastCountdownBeat = 4;
let messageUntil = 0;
let playerPlace = 4;
let accumulator = 0;
let lastFrameAt = performance.now();

// The four-car field: distinct silhouettes and colours, player at the back
// of the grid so there is a race to fight through.
function buildField(seed) {
  rng = mulberry32(seed);
  const specs = [
    { name: 'VERDE', body: '#3f9e4d', trim: '#eaf5ea', shape: 'bug', topSpeedFactor: 0.985 },
    { name: 'AZUL', body: '#2f6fd0', trim: '#e8f0fc', shape: 'fin', topSpeedFactor: 0.995 },
    { name: 'VIOLA', body: '#7d4fc9', trim: '#f1eafc', shape: 'box', topSpeedFactor: 0.975 },
    { name: 'YOU', body: '#d64541', trim: '#fdf3e3', shape: 'wedge', player: true, topSpeedFactor: 1 },
  ];
  cars = specs.map((spec, i) => {
    const car = new Car(spec, i);
    car.driver = spec.player ? null : new RivalDriver(car, temperaments[i], rng);
    return car;
  });
  player = cars[3];
  playerStandIn = new RivalDriver(player, { lineOffset: 0.1, brakeCaution: 1.02 }, rng);
  skidMarks = [];
}

const temperaments = [
  { lineOffset: -0.45, brakeCaution: 0.94 },
  { lineOffset: 0.3, brakeCaution: 1.05 },
  { lineOffset: 0.55, brakeCaution: 0.88 },
  { lineOffset: 0, brakeCaution: 1 },
];

function resetRace(seed) {
  buildField(seed);
  raceMs = 0;
  playerPlace = 4;
  messageUntil = 0;
  hudMessage.textContent = '';
}

function startCountdown() {
  titleCard.classList.add('hidden');
  resultsCard.classList.add('hidden');
  hud.classList.remove('hidden');
  state = 'countdown';
  countdownLeft = 3.999;
  lastCountdownBeat = 4;
}

// One fixed physics step of the whole field.
function stepRace(dt, staged) {
  raceMs += dt * 1000;
  for (const car of cars) {
    let input;
    if (state === 'countdown') {
      input = { throttle: false, brake: true, steer: 0, handbrake: false };
    } else if (car.isPlayer && !staged) {
      input = playerInput();
    } else if (car.isPlayer && staged) {
      input = playerStandIn.drive(raceMs, secondPlaceProgress());
    } else {
      input = car.driver.drive(raceMs, player.totalProgress);
    }
    const before = car.rearWheelPositions();
    car.update(dt, input, raceMs);
    if (car.drifting && car.speedPx() > 60) laySkidMarks(before, car.rearWheelPositions());
    if (!car.finished && car.crossedStart && car.lap > TOTAL_LAPS) {
      car.finished = true;
      car.finishTime = raceMs;
      if (car.isPlayer) onPlayerFinish();
    }
  }
  for (let i = 0; i < cars.length; i++) {
    for (let j = i + 1; j < cars.length; j++) cars[i].collideWith(cars[j]);
  }
  for (const mark of skidMarks) mark.life -= dt * 0.008;
  skidMarks = skidMarks.filter((m) => m.life > 0.05);
  playerPlace = standings().indexOf(player) + 1;
}

function secondPlaceProgress() {
  const sorted = standings();
  return sorted.length > 1 ? sorted[1].totalProgress : 0;
}

// Race order: finishers by time, then everyone else by progress made.
function standings() {
  return [...cars].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.totalProgress - a.totalProgress;
  });
}

function laySkidMarks(before, after) {
  for (let w = 0; w < 2; w++) {
    skidMarks.push({ x1: before[w].x, y1: before[w].y, x2: after[w].x, y2: after[w].y, life: 0.85 });
  }
  if (skidMarks.length > 1400) skidMarks.splice(0, skidMarks.length - 1400);
}

function playerInput() {
  return {
    throttle: keys.has('arrowup') || keys.has('w'),
    brake: keys.has('arrowdown') || keys.has('s'),
    steer: (keys.has('arrowleft') || keys.has('a') ? -1 : 0) + (keys.has('arrowright') || keys.has('d') ? 1 : 0),
    handbrake: keys.has(' '),
  };
}

function onPlayerFinish() {
  flashMessage('FINISH!');
  sound.finishJingle();
  setTimeout(showResults, 900);
}

function showResults() {
  if (state !== 'race') return;
  state = 'finish';
  sound.setEngine(0, false);
  const order = standings();
  resultsTitle.textContent = playerPlace === 1 ? 'YOU WIN!' : `FINISH — ${ordinal(playerPlace)}`;
  resultsTable.innerHTML = order.map((car, i) => {
    const time = car.finished ? formatTime(car.finishTime) : `lap ${Math.min(car.lap, TOTAL_LAPS)} — running`;
    const cls = car.isPlayer ? ' class="player-row"' : '';
    return `<tr${cls}><td>${i + 1}.</td><td>${car.name}</td><td class="time">${time}</td></tr>`;
  }).join('');
  resultsCard.classList.remove('hidden');
}

function flashMessage(text, holdMs = 1400) {
  hudMessage.textContent = text;
  messageUntil = raceMs + holdMs;
}

// --- Lap message watch: announce LAP 2 / FINAL LAP as the player crosses ---
let lastPlayerLap = 1;
function watchPlayerLap() {
  if (player.lap !== lastPlayerLap) {
    lastPlayerLap = player.lap;
    if (player.lap === TOTAL_LAPS) flashMessage('FINAL LAP');
    else if (player.lap <= TOTAL_LAPS) flashMessage(`LAP ${player.lap}`);
  }
}

// --- Rendering ---
function render() {
  drawTrack(ctx, skidMarks);
  for (const car of cars) car.draw(ctx);
  if (state === 'title') drawGridGhost();
}

function drawGridGhost() {
  // A faint chequered flag motif behind the title card.
  ctx.save();
  ctx.globalAlpha = 0.16;
  ctx.fillStyle = '#16181a';
  const s = 26;
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 8; x++) {
      if ((x + y) % 2 === 0) ctx.fillRect(VIEW_WIDTH / 2 - 4 * s + x * s, 96 + y * s, s, s);
    }
  }
  ctx.restore();
}

function updateHud() {
  hudLap.textContent = `LAP ${Math.min(player.lap, TOTAL_LAPS)}/${TOTAL_LAPS}`;
  hudPos.textContent = `POS ${playerPlace}/${cars.length}`;
  hudSpeed.textContent = `${player.speedKmh()} km/h`;
  hudTime.textContent = formatTime(raceMs);
  if (raceMs > messageUntil && state === 'race') hudMessage.textContent = '';
}

function formatTime(ms) {
  if (ms === null || ms === undefined) return '—';
  const total = Math.max(0, ms);
  const minutes = Math.floor(total / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const tenths = Math.floor((total % 1000) / 100);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

function ordinal(n) {
  return ['1st', '2nd', '3rd', '4th'][n - 1] ?? `${n}th`;
}

// --- Main loop ---
function frame(now) {
  requestAnimationFrame(frame);
  let elapsed = (now - lastFrameAt) / 1000;
  lastFrameAt = now;
  if (elapsed > 0.25) elapsed = 0.25;

  if (state === 'countdown') {
    countdownLeft -= elapsed;
    const beat = Math.ceil(countdownLeft);
    if (beat !== lastCountdownBeat && beat >= 0) {
      lastCountdownBeat = beat;
      hudMessage.textContent = beat === 0 ? 'GO!' : String(beat);
      sound.countdownBeep(beat === 0);
      if (beat === 0) {
        state = 'race';
        raceMs = 0;
        for (const car of cars) car.lapStartMs = 0;
        messageUntil = 700;
      }
    }
    render();
    return;
  }
  if (state === 'race') {
    accumulator += elapsed;
    while (accumulator >= STEP) {
      stepRace(STEP, false);
      accumulator -= STEP;
    }
    watchPlayerLap();
    updateHud();
    sound.setEngine(player.speedPx(), true);
  }
  render();
}

// --- Input ---
window.addEventListener('keydown', (e) => {
  const key = e.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) e.preventDefault();
  sound.unlock();
  if (key === 'm') {
    const muted = sound.toggleMute();
    flashMessage(muted ? 'SOUND OFF' : 'SOUND ON', 700);
    return;
  }
  if (state === 'title' && (key === 'enter' || key === ' ')) {
    resetRace((Math.random() * 1e9) | 0);
    startCountdown();
    return;
  }
  if (state === 'finish' && key === 'r') {
    resetRace((Math.random() * 1e9) | 0);
    startCountdown();
    return;
  }
  keys.add(key);
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
canvas.addEventListener('pointerdown', () => {
  sound.unlock();
  if (state === 'title') {
    resetRace((Math.random() * 1e9) | 0);
    startCountdown();
  }
});

// --- Staged scenes for the maker's screenshots (?shot=...) ---
// The same fixed steps as a real race, with an AI in the player's seat, run
// ahead before the first frame so each shot opens on a truthful mid-race
// moment of the game's own simulation.
function stageScene() {
  const params = new URLSearchParams(location.search);
  const shot = params.get('shot');
  if (!shot) return false;
  const seed = Number(params.get('seed') ?? 1) || 1;
  resetRace(seed);
  hud.classList.remove('hidden');
  titleCard.classList.add('hidden');
  state = 'race';
  for (const car of cars) car.lapStartMs = 0;

  if (shot === 'start') {
    // Freeze on the grid at "3": a live countdown would have run on to GO!
    // by the time the capture polls, so this scene holds still instead.
    hudMessage.textContent = '3';
    updateHud();
    state = 'staged';
    return true;
  }
  const runFor = shot === 'play' ? 34 : shot === 'drift' ? 63 : 0;
  if (shot === 'end') {
    let guard = 0;
    while (!cars.every((car) => car.finished) && guard < 60 * 300) {
      stepRace(STEP, true);
      guard++;
    }
    state = 'race';
    // Refresh the HUD with the final numbers (the synchronous sim never
    // painted it) and keep the FINISH! banner up for the shot.
    flashMessage('FINISH!', 100000);
    updateHud();
    showResults();
    return true;
  }
  for (let t = 0; t < runFor / STEP; t++) stepRace(STEP, true);
  if (shot === 'drift') flashMessage('LAP 2');
  updateHud();
  state = 'staged';
  return true;
}

// --- Boot ---
resetRace(1);
if (!stageScene()) {
  state = 'title';
}
// The maker's screenshot harness polls this flag before capturing a scene.
window.__shotReady = true;
requestAnimationFrame(frame);
