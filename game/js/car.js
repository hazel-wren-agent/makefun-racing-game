// car.js — one racing car: arcade physics and its own drawing.
//
// Physics is the classic split-velocity model: the velocity vector is split
// into forward and lateral parts each step; the tyres kill most of the
// lateral part (grip), unless the handbrake is held, which is what makes the
// car drift and lay skid marks. Grass beyond the road edge drags hard.

import { CENTERLINE, ROAD_HALF_WIDTH, nearestOnTrack } from './track.js';

const ENGINE_FORCE = 265;
const BRAKE_FORCE = 330;
const REVERSE_FORCE = 110;
const TOP_SPEED = 302;          // px per second, on tarmac
const GRASS_TOP_SPEED = 96;
const DRAG = 0.55;              // proportional speed loss per second
const GRIP = 11.5;              // lateral velocity kill rate, per second
const DRIFT_GRIP = 2.1;         // ... while the handbrake is held
const STEER_RATE = 2.45;        // radians per second at full lock

export class Car {
  constructor(spec, gridIndex) {
    this.name = spec.name;
    this.bodyColor = spec.body;
    this.trimColor = spec.trim;
    this.shape = spec.shape;            // 'wedge' | 'bug' | 'fin' | 'box'
    this.isPlayer = Boolean(spec.player);
    this.topSpeedFactor = spec.topSpeedFactor ?? 1;
    this.reset(gridIndex);
  }

  // Place the car on the start grid, two columns behind the start line,
  // with a full car length between rows so the field does not start stacked.
  reset(gridIndex) {
    const back = 6 + Math.floor(gridIndex / 2) * 7;
    const sideOffset = (gridIndex % 2 === 0 ? -1 : 1) * (ROAD_HALF_WIDTH * 0.45);
    const start = CENTERLINE[(CENTERLINE.length - back) % CENTERLINE.length];
    this.x = start.x + -start.dirY * sideOffset;
    this.y = start.y + start.dirX * sideOffset;
    this.angle = Math.atan2(start.dirY, start.dirX);
    this.vx = 0;
    this.vy = 0;
    this.trackIndex = (CENTERLINE.length - back) % CENTERLINE.length;
    this.lastIndex = this.trackIndex;
    this.crossedStart = false;
    this.lap = 1;
    this.lapProgress = 0;               // arc length into the current lap
    this.totalProgress = -back * (TRACK_LENSAMPLE());
    this.finished = false;
    this.finishTime = null;
    this.offRoad = false;
    this.drifting = false;
    this.bestLapMs = null;
    this.lapStartMs = 0;
  }

  forwardSpeed() {
    return this.vx * Math.cos(this.angle) + this.vy * Math.sin(this.angle);
  }

  speedPx() {
    return Math.hypot(this.vx, this.vy);
  }

  speedKmh() {
    return Math.round(this.speedPx() * 0.62);
  }

  // Advance one fixed step. input = { throttle, brake, steer, handbrake }.
  update(dt, input, nowMs) {
    const near = nearestOnTrack(this.x, this.y, this.trackIndex);
    this.trackIndex = near.index;
    this.offRoad = near.distance > ROAD_HALF_WIDTH - 6;
    this.updateProgress(near, nowMs);

    const fx = Math.cos(this.angle);
    const fy = Math.sin(this.angle);
    let forward = this.vx * fx + this.vy * fy;
    let lateralX = this.vx - forward * fx;
    let lateralY = this.vy - forward * fy;

    // Steering bites harder at speed, but never spins a parked car.
    const steerAuthority = Math.min(1, Math.abs(forward) / 60) * (forward < 0 ? -1 : 1);
    this.angle += input.steer * STEER_RATE * steerAuthority * dt * (input.handbrake ? 1.35 : 1);

    const nfx = Math.cos(this.angle);
    const nfy = Math.sin(this.angle);
    // Re-split the old velocity onto the new heading so a turn scrubs speed.
    const keptForward = this.vx * nfx + this.vy * nfy;
    lateralX = this.vx - keptForward * nfx;
    lateralY = this.vy - keptForward * nfy;
    forward = keptForward;

    const grip = input.handbrake ? DRIFT_GRIP : GRIP;
    const gripKeep = Math.exp(-grip * dt);
    lateralX *= gripKeep;
    lateralY *= gripKeep;
    this.drifting = input.handbrake && Math.abs(forward) > 90
      || Math.hypot(lateralX, lateralY) > 30;

    if (input.throttle) forward += ENGINE_FORCE * dt;
    if (input.brake) forward -= (forward > 4 ? BRAKE_FORCE : REVERSE_FORCE) * dt;
    forward -= forward * DRAG * dt;
    if (this.offRoad) forward -= forward * 2.6 * dt;

    const cap = (this.offRoad ? GRASS_TOP_SPEED : TOP_SPEED) * this.topSpeedFactor;
    if (forward > cap) forward = Math.max(cap, forward - 260 * dt);
    if (forward < -70) forward = -70;

    this.vx = forward * nfx + lateralX;
    this.vy = forward * nfy + lateralY;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
  }

  // Lap and progress bookkeeping from the nearest centreline sample.
  updateProgress(near, nowMs) {
    const count = CENTERLINE.length;
    let delta = near.index - (this.lastIndex ?? near.index);
    if (delta > count / 2) delta -= count;
    if (delta < -count / 2) delta += count;
    this.lastIndex = near.index;
    const sampleLen = TRACK_SAMPLE_LEN();
    this.totalProgress += delta * sampleLen;
    const newLapProgress = ((this.totalProgress % TRACK_LEN()) + TRACK_LEN()) % TRACK_LEN();
    if (newLapProgress < this.lapProgress - TRACK_LEN() / 2) {
      // Crossed the start line. The grid sits behind it, so the first
      // crossing only opens lap 1; later crossings close a timed lap.
      if (!this.crossedStart) {
        this.crossedStart = true;
        this.lapStartMs = nowMs;
      } else if (this.lapStartMs > 0) {
        const lapMs = nowMs - this.lapStartMs;
        if (this.bestLapMs === null || lapMs < this.bestLapMs) this.bestLapMs = lapMs;
        this.lap += 1;
        this.lapStartMs = nowMs;
      }
    }
    this.lapProgress = newLapProgress;
  }

  // Simple circle push-apart so cars cannot overlap; called by the race loop.
  collideWith(other) {
    const dx = other.x - this.x;
    const dy = other.y - this.y;
    const dist = Math.hypot(dx, dy);
    const minDist = 30;
    if (dist === 0 || dist >= minDist) return;
    const push = (minDist - dist) / 2;
    const nx = dx / dist;
    const ny = dy / dist;
    this.x -= nx * push;
    this.y -= ny * push;
    other.x += nx * push;
    other.y += ny * push;
    // Trade a little velocity along the contact normal: a soft shunt.
    const shunt = 14;
    this.vx -= nx * shunt * 0.4;
    this.vy -= ny * shunt * 0.4;
    other.vx += nx * shunt * 0.4;
    other.vy += ny * shunt * 0.4;
  }

  rearWheelPositions() {
    const fx = Math.cos(this.angle);
    const fy = Math.sin(this.angle);
    const nx = -fy;
    const ny = fx;
    const back = 11;
    const half = 8.4;
    return [
      { x: this.x - fx * back + nx * half, y: this.y - fy * back + ny * half },
      { x: this.x - fx * back - nx * half, y: this.y - fy * back - ny * half },
    ];
  }

  draw(ctx) {
    ctx.save();
    ctx.translate(this.x, this.y);
    ctx.rotate(this.angle);
    // Shadow.
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.beginPath();
    ctx.ellipse(1.5, 3, 17, 10.5, 0, 0, Math.PI * 2);
    ctx.fill();
    drawWheels(ctx);
    drawBody(ctx, this);
    ctx.restore();
    if (this.isPlayer) drawPlayerMarker(ctx, this);
  }
}

// The centreline sample spacing and lap length, read off the track module
// lazily so this file has no import cycle with itself.
import { TRACK_LENGTH } from './track.js';
function TRACK_LEN() { return TRACK_LENGTH; }
function TRACK_LENSAMPLE() { return TRACK_LENGTH / CENTERLINE.length; }
function TRACK_SAMPLE_LEN() { return TRACK_LENGTH / CENTERLINE.length; }

function drawWheels(ctx) {
  ctx.fillStyle = '#17181a';
  for (const [wx, wy] of [[10, -10.6], [10, 10.6], [-10, -10.6], [-10, 10.6]]) {
    ctx.fillRect(wx - 4.4, wy - 2.6, 8.8, 5.2);
  }
}

// Four silhouettes so the field reads at a glance: wedge, bug, fin and box.
function drawBody(ctx, car) {
  ctx.fillStyle = car.bodyColor;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  if (car.shape === 'wedge') {
    ctx.moveTo(18, 0); ctx.lineTo(6, -9.4); ctx.lineTo(-14, -9.8); ctx.lineTo(-16.5, 0); ctx.lineTo(-14, 9.8); ctx.lineTo(6, 9.4);
  } else if (car.shape === 'bug') {
    ctx.ellipse(0, 0, 16.5, 10.4, 0, 0, Math.PI * 2);
  } else if (car.shape === 'fin') {
    ctx.moveTo(17, 0); ctx.lineTo(4, -9); ctx.lineTo(-8, -9.4); ctx.lineTo(-17, -15); ctx.lineTo(-13.5, 0); ctx.lineTo(-17, 15); ctx.lineTo(-8, 9.4); ctx.lineTo(4, 9);
  } else {
    ctx.rect(-16, -10, 33, 20);
  }
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // Cockpit and a trim stripe in the car's second colour.
  ctx.fillStyle = car.trimColor;
  if (car.shape === 'bug') {
    ctx.beginPath();
    ctx.ellipse(-1, 0, 8.6, 6.4, 0, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.fillRect(-7.5, -5.6, 11, 11.2);
  }
  ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
  ctx.fillRect(11.5, -1.6, 5.5, 3.2);
}

function drawPlayerMarker(ctx, car) {
  ctx.save();
  ctx.translate(car.x, car.y - 30);
  ctx.fillStyle = '#ffd83d';
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.4)';
  ctx.lineWidth = 1.4; // never inherit the road stroke's width from drawTrack
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(0, 7);
  ctx.lineTo(-6.5, -4);
  ctx.lineTo(6.5, -4);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}
