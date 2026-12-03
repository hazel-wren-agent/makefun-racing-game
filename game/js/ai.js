// ai.js — the rival drivers. Each one steers for a look-ahead point on the
// centreline, brakes for the curvature it can see coming, and carries its own
// line offset and temperament, so the field feels different car to car. A
// gentle rubber-band keeps the pack close: a driver far behind the player
// finds a little pace, one far ahead eases off a touch.

import { CENTERLINE, TRACK_LENGTH } from './track.js';

export class RivalDriver {
  constructor(car, temperament, rng) {
    this.car = car;
    this.lineOffset = temperament.lineOffset;       // -1..1 across the road
    this.brakeCaution = temperament.brakeCaution;   // 0.8 timid .. 1.2 brave
    this.wanderPhase = rng() * Math.PI * 2;
    this.wanderSpeed = 0.25 + rng() * 0.3;
  }

  // Produce a car input for this step, given the race clock and the gap to
  // the player's progress (for the rubber-band).
  drive(nowMs, playerProgress) {
    const car = this.car;
    const count = CENTERLINE.length;
    const lookAheadSamples = Math.round(6 + car.speedPx() * 0.16);
    const targetIndex = (car.trackIndex + lookAheadSamples) % count;
    const base = CENTERLINE[targetIndex];
    // Drift the racing line slowly side to side so rivals do not parade in
    // single file on the exact centreline.
    const wander = Math.sin(nowMs / 1000 * this.wanderSpeed + this.wanderPhase) * 0.35;
    const offset = (this.lineOffset + wander) * 24;
    const tx = base.x + -base.dirY * offset;
    const ty = base.y + base.dirX * offset;

    const desired = Math.atan2(ty - car.y, tx - car.x);
    let diff = desired - car.angle;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    const steer = clamp(diff * 1.9, -1, 1);

    const curvature = upcomingCurvature(car.trackIndex, Math.round(10 + car.speedPx() * 0.22));
    const cornerSpeed = 305 / (1 + curvature * 5.2) * this.brakeCaution;
    const gapSamples = (playerProgress - car.totalProgress) / (TRACK_LENGTH / count);
    const rubberBand = clamp(gapSamples * 0.004, -0.05, 0.06);

    let throttle = false;
    let brake = false;
    const speed = car.forwardSpeed();
    if (car.finished) {
      throttle = speed < 90;
    } else if (speed < cornerSpeed * (1 + rubberBand)) {
      throttle = true;
    } else if (speed > cornerSpeed * 1.12) {
      brake = true;
    }
    // Handbrake through the very tightest corners when arriving too hot,
    // like a player would: it swings the tail and lays the visible drift.
    const handbrake = curvature > 0.15 && speed > cornerSpeed * 1.04;
    return { throttle, brake, steer, handbrake };
  }
}

// Total heading change (radians per sample) over the road ahead: the number
// the drivers brake for.
function upcomingCurvature(fromIndex, samplesAhead) {
  const count = CENTERLINE.length;
  let total = 0;
  let prev = CENTERLINE[fromIndex];
  for (let s = 4; s <= samplesAhead; s += 4) {
    const p = CENTERLINE[(fromIndex + s) % count];
    const a1 = Math.atan2(p.y - prev.y, p.x - prev.x);
    const ahead = CENTERLINE[(fromIndex + s + 4) % count];
    const a2 = Math.atan2(ahead.y - p.y, ahead.x - p.x);
    let d = Math.abs(a2 - a1);
    if (d > Math.PI) d = Math.PI * 2 - d;
    total += d;
    prev = p;
  }
  // Average heading change per 4-sample hop: ~0 on a straight, ~0.05 in the
  // fast sweeper, ~0.26 in the hairpin — the scale cornerSpeed is tuned to.
  return total / Math.max(1, samplesAhead / 4);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
