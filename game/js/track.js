// track.js — the Paper Circuit: one closed circuit drawn on a single screen.
//
// The course is a hand-placed ring of control points (a long bottom straight,
// a fast right sweeper, a tight top hairpin and an S-bend back down) smoothed
// with a Catmull-Rom spline into a dense centreline. Everything else — lap
// timing, checkpoints, AI steering, off-road detection — reads this centreline.

export const VIEW_WIDTH = 1200;
export const VIEW_HEIGHT = 750;
export const ROAD_HALF_WIDTH = 47;

// Control points of the circuit, in driving order (clockwise on screen).
const CONTROL_POINTS = [
  [250, 598], [470, 622], [700, 618], [905, 596],
  [1063, 505], [1078, 372], [985, 252], [852, 196],
  [712, 268], [585, 178], [438, 196], [292, 238],
  [168, 322], [150, 452], [172, 548],
];

// One full sample of the centreline: { x, y, dirX, dirY, length } per point,
// where length is the arc length from the start line to that point.
export const CENTERLINE = buildCenterline();
export const TRACK_LENGTH = CENTERLINE[CENTERLINE.length - 1].length + segmentLength(
  CENTERLINE[CENTERLINE.length - 1], CENTERLINE[0],
);

// Catmull-Rom through the control points, 26 samples per span.
function buildCenterline() {
  const pts = [];
  const n = CONTROL_POINTS.length;
  for (let i = 0; i < n; i++) {
    const p0 = CONTROL_POINTS[(i + n - 1) % n];
    const p1 = CONTROL_POINTS[i];
    const p2 = CONTROL_POINTS[(i + 1) % n];
    const p3 = CONTROL_POINTS[(i + 2) % n];
    for (let j = 0; j < 26; j++) {
      const t = j / 26;
      pts.push({
        x: catmullRom(p0[0], p1[0], p2[0], p3[0], t),
        y: catmullRom(p0[1], p1[1], p2[1], p3[1], t),
      });
    }
  }
  let length = 0;
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[(i + pts.length - 1) % pts.length];
    length += Math.hypot(pts[i].x - prev.x, pts[i].y - prev.y);
    const next = pts[(i + 1) % pts.length];
    const dx = next.x - pts[i].x;
    const dy = next.y - pts[i].y;
    const d = Math.hypot(dx, dy) || 1;
    pts[i].dirX = dx / d;
    pts[i].dirY = dy / d;
    pts[i].length = length;
  }
  return pts;
}

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

function segmentLength(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

// The centreline sample nearest to (x, y), searching a window around a hint
// index so a car's progress can be tracked cheaply every frame. Returns the
// sample index, the distance to the centreline and the signed side.
export function nearestOnTrack(x, y, hintIndex) {
  const count = CENTERLINE.length;
  let best = hintIndex;
  let bestDist = Infinity;
  for (let step = -30; step <= 60; step++) {
    const i = ((hintIndex + step) % count + count) % count;
    const p = CENTERLINE[i];
    const d = (x - p.x) * (x - p.x) + (y - p.y) * (y - p.y);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  const p = CENTERLINE[best];
  const side = (x - p.x) * -p.dirY + (y - p.y) * p.dirX;
  return { index: best, distance: Math.sqrt(bestDist), side };
}

// Arc-length progress (0..TRACK_LENGTH) of a centreline sample.
export function progressAt(index) {
  return CENTERLINE[index].length;
}

// Draw the whole scene's ground: grass, road, kerbs, start line, and the
// skid marks the cars have laid down (marks drawn under the cars, over road).
export function drawTrack(ctx, skidMarks) {
  drawGrass(ctx);
  // Save/restore around the wide road strokes: their lineWidth must not leak
  // into the cars drawn afterwards (a leaked 94px width once fattened the
  // player marker's outline into a dark disc).
  ctx.save();
  traceCenterlinePath(ctx);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // White edge, then red-white kerb hint, then asphalt.
  ctx.strokeStyle = '#e8e6df';
  ctx.lineWidth = ROAD_HALF_WIDTH * 2 + 10;
  ctx.stroke();
  ctx.strokeStyle = '#454a4f';
  ctx.lineWidth = ROAD_HALF_WIDTH * 2;
  ctx.stroke();
  ctx.restore();
  drawKerbs(ctx);
  drawCenterDashes(ctx);
  drawStartLine(ctx);
  drawSkidMarks(ctx, skidMarks);
}

function drawGrass(ctx) {
  ctx.fillStyle = '#5d9c4e';
  ctx.fillRect(0, 0, VIEW_WIDTH, VIEW_HEIGHT);
  // Mowing stripes: a quiet checkerboard so speed reads against the ground.
  ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
  const cell = 50;
  for (let y = 0; y < VIEW_HEIGHT / cell; y++) {
    for (let x = 0; x < VIEW_WIDTH / cell; x++) {
      if ((x + y) % 2 === 0) ctx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
  // Infield patch and a paper-ish border frame.
  ctx.strokeStyle = 'rgba(38, 77, 32, 0.35)';
  ctx.lineWidth = 3;
  ctx.strokeRect(14, 14, VIEW_WIDTH - 28, VIEW_HEIGHT - 28);
}

function traceCenterlinePath(ctx) {
  ctx.beginPath();
  const first = CENTERLINE[0];
  ctx.moveTo(first.x, first.y);
  for (let i = 1; i < CENTERLINE.length; i++) ctx.lineTo(CENTERLINE[i].x, CENTERLINE[i].y);
  ctx.closePath();
}

// Red and white kerb blocks on the inside of the three sharpest corners.
function drawKerbs(ctx) {
  const kerbCorners = findSharpCorners(3);
  ctx.save();
  for (const corner of kerbCorners) {
    for (let s = -4; s <= 4; s++) {
      const i = ((corner + s) % CENTERLINE.length + CENTERLINE.length) % CENTERLINE.length;
      const p = CENTERLINE[i];
      const nx = -p.dirY;
      const ny = p.dirX;
      const sign = cornerSide(i);
      ctx.fillStyle = (s % 2 === 0) ? '#d64541' : '#f2f0e9';
      ctx.beginPath();
      ctx.arc(p.x + nx * sign * (ROAD_HALF_WIDTH + 2), p.y + ny * sign * (ROAD_HALF_WIDTH + 2), 5.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

// Which side of the road a corner turns toward, from the spline's curvature.
function cornerSide(index) {
  const prev = CENTERLINE[(index + CENTERLINE.length - 6) % CENTERLINE.length];
  const next = CENTERLINE[(index + 6) % CENTERLINE.length];
  const cross = (CENTERLINE[index].x - prev.x) * (next.y - CENTERLINE[index].y)
    - (CENTERLINE[index].y - prev.y) * (next.x - CENTERLINE[index].x);
  return cross > 0 ? 1 : -1;
}

function findSharpCorners(howMany) {
  const scored = [];
  for (let i = 0; i < CENTERLINE.length; i += 6) {
    const prev = CENTERLINE[(i + CENTERLINE.length - 10) % CENTERLINE.length];
    const next = CENTERLINE[(i + 10) % CENTERLINE.length];
    const a1 = Math.atan2(CENTERLINE[i].y - prev.y, CENTERLINE[i].x - prev.x);
    const a2 = Math.atan2(next.y - CENTERLINE[i].y, next.x - CENTERLINE[i].x);
    let turn = Math.abs(a2 - a1);
    if (turn > Math.PI) turn = Math.PI * 2 - turn;
    scored.push({ index: i, turn });
  }
  scored.sort((a, b) => b.turn - a.turn);
  const picked = [];
  for (const s of scored) {
    if (picked.every((p) => Math.abs(p - s.index) > 60)) picked.push(s.index);
    if (picked.length === howMany) break;
  }
  return picked;
}

function drawCenterDashes(ctx) {
  ctx.save();
  ctx.strokeStyle = 'rgba(240, 238, 230, 0.5)';
  ctx.lineWidth = 3;
  ctx.setLineDash([26, 34]);
  traceCenterlinePath(ctx);
  ctx.stroke();
  ctx.restore();
}

// The chequered start/finish band across the road at sample 0.
function drawStartLine(ctx) {
  const p = CENTERLINE[0];
  const nx = -p.dirY;
  const ny = p.dirX;
  const rows = 3;
  const cols = 8;
  const cellW = (ROAD_HALF_WIDTH * 2) / cols;
  const cellL = 7;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const along = -ROAD_HALF_WIDTH + (c + 0.5) * cellW;
      const back = (r - (rows - 1) / 2) * cellL;
      const cx = p.x + nx * along - p.dirX * back;
      const cy = p.y + ny * along - p.dirY * back;
      ctx.fillStyle = (r + c) % 2 === 0 ? '#16181a' : '#f4f2ec';
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(Math.atan2(p.dirY, p.dirX));
      ctx.fillRect(-cellL / 2, -cellW / 2, cellL, cellW);
      ctx.restore();
    }
  }
}

function drawSkidMarks(ctx, skidMarks) {
  ctx.save();
  ctx.strokeStyle = 'rgba(20, 20, 20, 0.35)';
  ctx.lineWidth = 3.4;
  ctx.lineCap = 'round';
  for (const mark of skidMarks) {
    ctx.globalAlpha = mark.life;
    ctx.beginPath();
    ctx.moveTo(mark.x1, mark.y1);
    ctx.lineTo(mark.x2, mark.y2);
    ctx.stroke();
  }
  ctx.restore();
}