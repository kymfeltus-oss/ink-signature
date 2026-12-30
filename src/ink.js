import { getStrokeOutlinePoints } from 'perfect-freehand';

// A stroke is { points: [x, y, pressure, time][], color, size, nib, look, simulate }, or
// { outline: polygons, color } for a signature saved as traced shapes.
// Coordinates and size are in page units (the page at 100%), so ink stays put
// at any zoom and maps exactly onto the PDF.
//
// The screen and the PDF both draw the layers built here, with the same opacity
// and blending, so the download matches what was signed.

const OUTLINE_OPACITY = 0.92; // for traced shapes, which have a single layer

/**
 * width: line width relative to the chosen size
 * thinning: how much pressure or speed changes the line width
 * endPool, cornerPool: extra pressure where the pen lands or lifts, and in sharp turns
 * calligraphy: how much heavier downstrokes are than upstrokes
 * rough: edge irregularity from paper fibers
 * shade: how much lighter fast parts are than the places where ink pools
 * dry: small gaps where the ball skips over the paper
 */
export const NIBS = {
  ballpoint: { label: 'Ballpoint', width: 0.72, thinning: 0.3, endPool: 0.08, cornerPool: 0.06, calligraphy: 0, rough: 0.4, shade: 0.45, dry: true },
  gel: { label: 'Gel Rollerball', width: 1, thinning: 0.6, endPool: 0.2, cornerPool: 0.22, calligraphy: 0, rough: 1, shade: 0.75, dry: false },
  fountain: { label: 'Fountain Nib', width: 1.05, thinning: 0.84, endPool: 0.1, cornerPool: 0.08, calligraphy: 0.3, rough: 0.8, shade: 1, dry: false },
};

/**
 * How the ink behaves, each from 0 to 1; 0.5 is the nib's own character.
 * wet: light and dark within the line, and dark edges
 * vary: thick and thin
 * bleed: ink creeping into the paper
 * dark: overall strength
 */
export const LOOKS = {
  natural: { label: 'Natural', wet: 0.5, vary: 0.5, bleed: 0.5, dark: 0.5 },
  fresh: { label: 'Fresh and wet', wet: 0.95, vary: 0.65, bleed: 0.7, dark: 0.6 },
  crisp: { label: 'Clean and crisp', wet: 0.25, vary: 0.4, bleed: 0.1, dark: 0.7 },
  dry: { label: 'Dry pen', wet: 0.1, vary: 0.5, bleed: 0.4, dark: 0.3 },
};

const SLOW = 0.5; // page units per ms; ink starts to pool below about this speed

/** Starts a stroke. It keeps this ink even if the toolbar changes later. */
export const createStroke = ({ color, size, nib, look }) => ({ points: [], color, size, nib, look, simulate: true });

/** Fills a stroke in the context's current units. Pass cache for strokes that won't change. */
export function drawStroke(ctx, stroke, { cache = false } = {}) {
  const shapes = stroke.shapes ?? strokeLayers(stroke).map((layer) => ({ ...layer, path: new Path2D(layer.path) }));
  if (cache) stroke.shapes = shapes;
  ctx.save();
  ctx.fillStyle = stroke.color;
  for (const { path, opacity, blend } of shapes) {
    ctx.globalCompositeOperation = blend;
    ctx.globalAlpha = opacity;
    ctx.fill(path);
  }
  ctx.restore();
}

/**
 * The stroke as { path, opacity, blend } layers to fill in order; `path` is an SVG
 * path. 'multiply' makes ink over ink darker. 'darken' only builds up to the ink's
 * own color, for the light and dark within one coat. `toTarget` optionally maps
 * each [x, y] into another coordinate system (used for PDF export).
 */
export function strokeLayers(stroke, toTarget = (p) => p) {
  const straight = (polygons) => polygons.map((p) => straightPath(p.map(toTarget))).join(' ');
  if (stroke.outline) return [{ path: straight(stroke.outline), opacity: OUTLINE_OPACITY, blend: 'multiply' }];

  const look = stroke.look ?? LOOKS.natural;
  const nib = tune(NIBS[stroke.nib] ?? NIBS.gel, look);
  const size = stroke.size * nib.width;
  const smooth = (polygon) => smoothPath(polygon.map(toTarget));

  // Shading shows more in a wide line, where there is room for ink to move.
  const shade = Math.min(1, nib.shade * between(0.25, 1, (size - 0.8) / 4));
  const strength = look.dark < 0.5 ? 0.7 + 0.44 * look.dark : 0.86 + 0.12 * look.dark;
  const base = strength * (1 - 0.5 * shade);
  const rim = Math.min(size * 0.12, 0.55); // width of the dark edge
  const layers = [];
  const add = (path, opacity, blend = 'darken') => opacity > 0.004 && layers.push({ path, opacity, blend });

  const line = centerLine(stroke, size, nib);
  const tap = line.length < 2;
  /** The stroke's outline, made wider or narrower by `grow` on each side. */
  const shape = (grow) =>
    tap ? spot(stroke.points[0], size * 0.6 + grow) : outlineOf(line, size, Math.max(0.1, size + grow * 2), nib);

  // Ink that crept into the paper around the line.
  const halo = look.bleed * (0.12 + size * 0.05);
  for (const reach of [1, 0.5]) add(smooth(roughen(shape(halo * reach), size, nib, 1 + reach * 2)), 0.22 * look.bleed);

  let body = smooth(roughen(shape(0), size, nib));
  if (nib.dry && !tap) body += ` ${straight(drySkips(line, size, nib))}`;
  add(body, base, 'multiply');

  // Ink dries darkest along the edge: rings that fade inward.
  for (const depth of [0.5, 1, 1.7]) {
    const inner = roughen(shape(-rim * depth), size, nib).reverse(); // reversed, it cuts a hole
    add(`${smooth(roughen(shape(0), size, nib))} ${smooth(inner)}`, 0.3 * shade);
  }

  if (!tap) {
    // Pools: each layer covers a little less of the line than the one before.
    const full = Math.min(0.985, strength + 0.05);
    const pooled = Math.max(0, 1 - (1 - full) / (1 - base));
    const opacity = 1 - (1 - pooled) ** (1 / POOL_LAYERS);
    for (let n = 0; n < POOL_LAYERS; n++) {
      const pools = findPools(line, (n + 0.7) / POOL_LAYERS, size, nib);
      if (pools.length) add(pools.map((pool) => smooth(roughen(pool, size, nib))).join(' '), opacity);
    }
    // Where the stroke crosses itself there are two coats of ink. In a wide line
    // the first is still wet, so they mostly run together.
    const crossings = findCrossings(line, size, nib);
    if (crossings.length) add(straight(crossings), strength * between(0.2, 1, 1.35 - size * 0.18), 'multiply');
  }
  return layers;
}

const POOL_LAYERS = 10; // enough that no single step can be seen
const between = (low, high, n) => Math.max(low, Math.min(high, n));

/** The nib as it behaves with these look settings. */
function tune(nib, look) {
  return {
    ...nib,
    thinning: Math.min(0.94, nib.thinning * look.vary * 2),
    calligraphy: nib.calligraphy * look.vary * 2,
    endPool: nib.endPool * (0.5 + look.wet),
    cornerPool: nib.cornerPool * (0.5 + look.wet),
    rough: nib.rough * (0.4 + look.bleed * 1.2),
    shade: nib.shade * look.wet * 2,
    dry: nib.dry ? look.wet < 0.8 : look.wet < 0.2,
  };
}

function outlineOf(line, size, width, nib) {
  return getStrokeOutlinePoints(line, {
    size: width,
    thinning: nib.thinning,
    smoothing: Math.min(0.5, 0.9 / size), // a vertex about every page unit
    simulatePressure: false, // centerLine has already worked it out
    last: true,
  });
}

/** Shapes over the stretches holding more ink than `level` (0 to 1), fading to a point at each end. */
function findPools(line, level, size, nib) {
  const pools = [];
  const widthAt = (i) => {
    const over = (line[i]?.wet ?? 0) - level;
    return over > 0 ? radiusAt(line[i].pressure, size, nib) * Math.min(0.97, Math.sqrt(over / 0.22)) : 0;
  };
  const beside = ({ point, vector: [vx, vy] }, across, along) => [
    point[0] - vy * across + vx * along,
    point[1] + vx * across + vy * along,
  ];
  // A half circle, for a pool that reaches the end of the stroke.
  const cap = (i, half, way) =>
    [1, 2, 3, 4, 5].map((n) => beside(line[i], way * half * Math.cos((n * Math.PI) / 6), -way * half * Math.sin((n * Math.PI) / 6)));

  for (let i = 0; i < line.length; i++) {
    if (!widthAt(i)) continue;
    const first = i;
    while (widthAt(i + 1)) i++;
    if (i - first < 3) continue;
    const part = line.slice(first, i + 1);
    pools.push([
      ...part.map((s, n) => beside(s, widthAt(first + n), 0)),
      ...(i === line.length - 1 ? cap(i, widthAt(i), 1) : []),
      ...part.map((s, n) => beside(s, -widthAt(first + n), 0)).reverse(),
      ...(first === 0 ? cap(0, widthAt(0), -1) : []),
    ]);
    // Where the pen doubles back, its round tip reaches past the turn.
    part.forEach((s, n) => {
      if (s.corner < 0.15 || n % 2) return;
      const half = widthAt(first + n);
      const angles = Array.from({ length: 12 }, (_, k) => (k / 6) * Math.PI);
      pools.push(angles.map((angle) => beside(s, half * Math.cos(angle), -half * Math.sin(angle))));
    });
  }
  return pools;
}

// ---------- Center line: smoothing, speed and pooling ----------

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const radiusAt = (pressure, size, nib) => size * (0.5 - nib.thinning * (0.5 - pressure));

/** Smooth, evenly spaced points with the ink pressure at each. */
function centerLine({ points, simulate }, size, nib) {
  // Steady the hand slightly and measure speed.
  const knots = [];
  points.forEach(([x, y, pressure, time], i) => {
    const prev = knots.at(-1);
    if (!prev) return knots.push({ p: [x, y], pressure, time, speed: 0 });
    const t = i === points.length - 1 ? 1 : 0.66;
    const p = [prev.p[0] + (x - prev.p[0]) * t, prev.p[1] + (y - prev.p[1]) * t];
    const moved = distance(p, prev.p);
    if (moved < 0.05) return;
    const elapsed = Math.max(1, time - prev.time);
    const speed = prev.speed + (moved / elapsed - prev.speed) * (1 - Math.exp(-elapsed / 30));
    knots.push({ p, pressure, time, speed });
  });

  // Resample along a curve through the knots, so detail doesn't depend on how
  // often the device reports or how fast the hand moved.
  const step = Math.max(0.5, size / 6);
  const line = [];
  const add = (point, pressure, speed) => {
    const prev = line.at(-1);
    const gap = prev ? distance(point, prev.point) : 0;
    if (prev && gap < 0.01) return;
    line.push({
      point,
      pressure,
      speed,
      distance: gap,
      vector: prev ? [(prev.point[0] - point[0]) / gap, (prev.point[1] - point[1]) / gap] : [1, 1],
      runningLength: prev ? prev.runningLength + gap : 0,
    });
  };
  add(knots[0].p, knots[0].pressure, 0);
  for (let i = 1; i < knots.length; i++) {
    const [a, b] = [knots[i - 1], knots[i]];
    const [before, after] = [knots[i - 2] ?? a, knots[i + 1] ?? b];
    const count = Math.ceil(distance(a.p, b.p) / step);
    for (let k = 1; k <= count; k++) {
      const t = k / count;
      add(
        [0, 1].map((axis) => catmullRom(before.p[axis], a.p[axis], b.p[axis], after.p[axis], t)),
        a.pressure + (b.pressure - a.pressure) * t,
        a.speed + (b.speed - a.speed) * t,
      );
    }
  }
  if (line.length < 2 || line.at(-1).runningLength < size * 0.3) return [];
  line[0].vector = line[1].vector;

  const total = line.at(-1).runningLength;
  const reach = Math.max(1, Math.round((size * 0.6) / step));
  const settle = (d) => Math.exp(-((d / (size * 0.8)) ** 2));
  const [seedX, seedY] = line[0].point;
  const pressures = line.map((s, i) => {
    const slowness = 1 / (1 + (s.speed / SLOW) ** 2);
    // Pens report real pressure; for fingers and mice it comes from speed.
    let base = simulate ? 0.3 + 0.4 * slowness : s.pressure;
    if (nib.calligraphy) {
      // The nib spreads on the way down and barely touches on the way up.
      const [a, b] = [line[Math.max(0, i - reach)], line[Math.min(line.length - 1, i + reach)]];
      const down = (b.point[1] - a.point[1]) / (distance(a.point, b.point) || 1);
      base = Math.max(0.03, base * 0.6 + 0.05 + nib.calligraphy * down);
    }
    // Even a quick flick leaves a little ink at its ends.
    const ends = Math.max(settle(s.runningLength), settle(total - s.runningLength)) * (0.4 + 0.6 * slowness);
    const corner = sharpness(line[i - reach], s, line[i + reach]) * slowness;
    // Ink also gathers unevenly along the line, in long, slow changes.
    const along = s.runningLength / (size * 3 + 8);
    const drift = (Math.sin(along * 2.1 + seedX) + Math.sin(along * 3.7 + seedY)) / 4;
    s.corner = corner;
    s.wet = 0.1 + 0.55 * slowness + 0.4 * drift + 0.4 * ends + 0.45 * corner;
    return base + Math.max(nib.endPool * ends, nib.cornerPool * corner);
  });
  line.forEach((s, i) => (s.pressure = pressures[i]));
  // Ink flows, so its depth never changes abruptly.
  const spread = reach * 2;
  const wet = line.map((s, i) => {
    const near = line.slice(Math.max(0, i - spread), i + spread + 1);
    return near.reduce((sum, n) => sum + n.wet, 0) / near.length;
  });
  line.forEach((s, i) => (s.wet = wet[i]));
  return line;
}

function catmullRom(p0, p1, p2, p3, t) {
  const [m1, m2] = [(p2 - p0) / 2, (p3 - p1) / 2];
  return (
    (2 * t ** 3 - 3 * t ** 2 + 1) * p1 + (t ** 3 - 2 * t ** 2 + t) * m1 +
    (3 * t ** 2 - 2 * t ** 3) * p2 + (t ** 3 - t ** 2) * m2
  );
}

/** 0 for turns under about 45 degrees, rising to 1 for a full reversal. */
function sharpness(before, at, after) {
  if (!before || !after) return 0;
  const [ax, ay] = [at.point[0] - before.point[0], at.point[1] - before.point[1]];
  const [bx, by] = [after.point[0] - at.point[0], after.point[1] - at.point[1]];
  const turn = Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by));
  return Math.max(0, (turn - Math.PI / 4) / (Math.PI * 0.75));
}

/** A tap leaves a round spot. */
function spot([x, y], radius) {
  return Array.from({ length: 20 }, (_, i) => {
    const angle = (i / 20) * Math.PI * 2;
    return [x + Math.cos(angle) * Math.max(0.05, radius), y + Math.sin(angle) * Math.max(0.05, radius)];
  });
}

// ---------- Paper texture ----------

/**
 * Moves each outline point a fraction of a page unit, as if ink crept into paper
 * fibers. The amount depends only on position, so the edge doesn't shimmer while
 * drawing and is identical in the PDF.
 */
function roughen(outline, size, nib, times = 1) {
  const amount = Math.min(0.14 + Math.max(0, size - 3) * 0.01, size * 0.045) * nib.rough * times;
  const noise = (a, b) => (Math.sin(a * 2.3 + Math.sin(b * 1.9) * 2) + Math.sin(b * 3.1 + a * 1.3)) / 2;
  return outline.map(([x, y]) => [x + amount * noise(x, y), y + amount * noise(y + 17, x + 5)]);
}

/**
 * Thin slivers along the line where a ballpoint leaves no ink. They wind against
 * the stroke's outline, which makes them holes in the filled shape.
 */
function drySkips(line, size, nib) {
  const spacing = 1.6;
  const chance = (n) => Math.abs(Math.sin(n * 127.1 + line[0].point[0] * 3.7 + line[0].point[1] * 1.3) * 43758.5) % 1;
  const skips = [];
  let slot = 1;
  for (const s of line) {
    if (s.runningLength < slot * spacing) continue;
    slot++;
    if (line.at(-1).runningLength - s.runningLength < size || chance(slot) < 0.45) continue;
    const radius = radiusAt(s.pressure, size, nib);
    const [long, thin] = [0.5 + chance(slot + 0.3) * 0.9, radius * (0.07 + chance(slot + 0.5) * 0.09)];
    const side = (chance(slot + 0.7) - 0.5) * 1.3 * radius;
    const [vx, vy] = s.vector;
    const at = (along, across) => [
      s.point[0] + vx * along - vy * (side + across),
      s.point[1] + vy * along + vx * (side + across),
    ];
    skips.push([at(-long, 0), at(0, thin), at(long, 0), at(0, -thin)]);
  }
  return skips;
}

// ---------- Self-crossings ----------

/** Areas where the stroke passes over itself, as polygons. */
function findCrossings(line, size, nib) {
  const cell = Math.max(2, size);
  const grid = new Map(); // cell -> indexes of earlier segments touching it
  const patches = [];

  for (let j = 1; j < line.length; j++) {
    const [c, d] = [line[j - 1].point, line[j].point];
    const seen = new Set();
    const [x0, x1] = [c[0], d[0]].sort((a, b) => a - b).map((v) => Math.floor(v / cell));
    const [y0, y1] = [c[1], d[1]].sort((a, b) => a - b).map((v) => Math.floor(v / cell));
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const key = x * 100003 + y;
        const bucket = grid.get(key);
        if (!bucket) {
          grid.set(key, [j]);
          continue;
        }
        for (const i of bucket) {
          // Neighboring segments always touch; that isn't a crossing.
          if (seen.has(i) || line[j].runningLength - line[i].runningLength < size * 2) continue;
          seen.add(i);
          const patch = crossingPatch(line, i, j, size, nib);
          if (patch) patches.push(patch);
        }
        bucket.push(j);
      }
    }
  }
  return patches;
}

function crossingPatch(line, i, j, size, nib) {
  const [a, b, c, d] = [line[i - 1].point, line[i].point, line[j - 1].point, line[j].point];
  const [rx, ry, sx, sy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
  const cross = rx * sy - ry * sx;
  // Lines that merely graze each other have no clear crossing area.
  if (Math.abs(cross) < 0.25 * Math.hypot(rx, ry) * Math.hypot(sx, sy)) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / cross;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / cross;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;

  const at = [a[0] + rx * t, a[1] + ry * t];
  const band = (s) => {
    const half = radiusAt(s.pressure, size, nib) * 0.96; // stay inside the rough edge
    const [vx, vy] = s.vector;
    const corner = (along, side) => [
      at[0] + (vx * along * 2.5 - vy * side) * half,
      at[1] + (vy * along * 2.5 + vx * side) * half,
    ];
    return [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
  };
  const patch = clip(band(line[i]), band(line[j]));
  return patch.length > 2 ? patch : null;
}

/** Intersection of two convex polygons with the same winding. */
function clip(subject, by) {
  let result = subject;
  for (let k = 0; k < by.length; k++) {
    const [a, b] = [by[k], by[(k + 1) % by.length]];
    const side = (p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const input = result;
    result = [];
    input.forEach((p, i) => {
      const q = input[(i + 1) % input.length];
      const [sp, sq] = [side(p), side(q)];
      if (sp >= 0) result.push(p);
      if (sp >= 0 !== sq >= 0) {
        const t = sp / (sp - sq);
        result.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    });
  }
  return result;
}

// ---------- SVG paths ----------

const f = (n) => n.toFixed(2);
const xy = (p) => `${f(p[0])} ${f(p[1])}`;
const straightPath = (polygon) => `M ${polygon.map(xy).join(' L ')} Z`;

/** Closed curve through the midpoint of each edge. */
function smoothPath(polygon) {
  const mid = (a, b) => `${f((a[0] + b[0]) / 2)} ${f((a[1] + b[1]) / 2)}`;
  let d = `M ${mid(polygon.at(-1), polygon[0])}`;
  polygon.forEach((p, i) => (d += ` Q ${xy(p)} ${mid(p, polygon[(i + 1) % polygon.length])}`));
  return `${d} Z`;
}
