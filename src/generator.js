import { CAPITALS, LOWERCASE } from './letters.js';

// Builds a signature the way a hand would: a pen path through each letter, bent
// by random slant, loop height, spacing and baseline drift, then "written" over
// time so speed and pressure vary. The result is ordinary stroke points, which
// ink.js turns into wet ink just like a hand-drawn signature.

const X_HEIGHT = 12; // page units; capitals come out about a third of an inch
const MAX_WIDTH = 260; // page units
const SAMPLE_MS = 8; // about how often a touch screen reports

// Ranges are [low, high]; each signature picks its own value from every range.
export const STYLES = {
  executive: {
    label: 'Executive Flow',
    slant: [14, 28], capital: [1.25, 1.6], loops: [1, 1.35], width: [0.95, 1.25], wave: [0.03, 0.1],
    rise: [0, 0.07], wobble: 0.035, legible: [4, 8], lift: 0.04, wordGap: [0.25, 0.7], linkWords: 0.15,
    speed: [0.55, 0.8], pressure: [0.3, 0.42], tails: ['sweep', 'sweep', 'underline'], tail: [1.8, 4.5],
  },
  rush: {
    label: 'Quick Rush Scrawl',
    slant: [6, 32], capital: [1.2, 1.8], loops: [0.8, 1.3], width: [0.95, 1.5], wave: [0.06, 0.18],
    rise: [-0.03, 0.12], wobble: 0.07, legible: [0, 2], lift: 0.02, wordGap: [-0.1, 0.4], linkWords: 0.55,
    speed: [1, 1.5], pressure: [0.22, 0.36], tails: ['sweep', 'flick', 'drop'], tail: [1.2, 5],
  },
  formal: {
    label: 'Formal Upright',
    slant: [-2, 7], capital: [1, 1.2], loops: [0.85, 1.05], width: [0.95, 1.12], wave: [0.01, 0.04],
    rise: [-0.01, 0.02], wobble: 0.022, legible: [99, 99], lift: 0.12, wordGap: [0.6, 0.95], linkWords: 0,
    speed: [0.32, 0.45], pressure: [0.34, 0.46], tails: ['flick', 'none'], tail: [0.3, 0.9],
  },
  initials: {
    label: 'Initials + Flourish',
    slant: [8, 24], capital: [1.7, 2.2], loops: [1, 1.2], width: [0.9, 1.15], wave: [0.02, 0.08],
    rise: [0, 0.08], wobble: 0.035, legible: [0, 0], lift: 0, wordGap: [-0.55, -0.15], linkWords: 0,
    speed: [0.7, 1], pressure: [0.32, 0.46], tails: ['flourish'], tail: [1.2, 3],
  },
};

/** True if the name has at least one letter this alphabet can write. */
export const canSign = (name) => toWords(name).length > 0;

/**
 * Returns { strokes, width, height }: each stroke is a list of
 * [x, y, pressure, time] points inside a width x height box, in page units.
 */
export function generateSignature(name, styleId, random = freshRandom()) {
  const style = STYLES[styleId];
  const pen = writeName(toWords(name), style, random, styleId === 'initials');
  const paths = pen.map((points) => curveThrough(points)).filter((path) => path.length > 1);

  const speed = random.range(style.speed);
  const pressure = random.range(style.pressure);
  const tailStroke = pen.findIndex((points) => points.flick);
  const strokes = paths.map((path, i) => performStroke(path, { speed, pressure, flick: i === tailStroke, random }));
  return fitToBox(strokes);
}

// ---------- Randomness ----------

/** Random source seeded with 128 bits, so two signatures never come out alike. */
export function freshRandom() {
  return randomFrom(crypto.getRandomValues(new Uint32Array(4)));
}

export function randomFrom([a, b, c, d]) {
  const next = () => {
    // sfc32
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let i = 0; i < 12; i++) next();
  return {
    next,
    chance: (p) => next() < p,
    range: ([low, high]) => low + (high - low) * next(),
    pick: (list) => list[Math.floor(next() * list.length)],
    // Bell-shaped, about -1 to 1: small deviations are common, large ones rare.
    spread: () => ((next() + next() + next()) / 3 - 0.5) * 2,
  };
}

// ---------- Letters to pen path ----------

function toWords(name) {
  const plain = name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ß/g, 'ss').replace(/[æÆ]/g, 'ae').replace(/[øØ]/g, 'o').replace(/[łŁ]/g, 'l').replace(/[đĐ]/g, 'd');
  const words = plain.split(/[^A-Za-z]+/).filter(Boolean);
  // Keep deliberate lowercase, as in "Ana de la Cruz".
  const typedCase = words.some((word) => /^[A-Z]/.test(word));
  return words.map((word) => {
    const first = typedCase ? word[0] : word[0].toUpperCase();
    return first + word.slice(1).toLowerCase();
  });
}

/** Writes the words along a baseline; returns the control points of each stroke. */
function writeName(words, style, random, initialsOnly) {
  const strokes = [];
  const slant = random.range(style.slant);
  const width = random.range(style.width);
  const loops = random.range(style.loops);
  const wave = random.range(style.wave);
  const waveLength = random.range([5, 11]);
  const wavePhase = random.range([0, 6.28]);
  const rise = random.range(style.rise);
  let x = 0;
  let open = null; // the stroke still being written, if the pen is down

  const toPage = (px, py, lean) => [
    px + py * Math.tan(lean),
    py + rise * px + wave * Math.sin((px / waveLength) * 6.28 + wavePhase),
  ];
  // Each letter gets its own size, lean and loop height, and every point a nudge.
  const letterHand = () => {
    const lean = ((slant + random.spread() * 4) * Math.PI) / 180;
    const tall = loops * (1 + random.spread() * 0.22);
    const deep = loops * (1 + random.spread() * 0.3);
    const wide = width * (1 + random.spread() * 0.18);
    const high = 1 + random.spread() * 0.14;
    return {
      wide,
      place: ([px, py], scale = 1) => {
        const stretched = py > 1.2 ? 1.2 + (py - 1.2) * tall : py < 0 ? py * deep : py;
        return toPage(
          x + (px * wide + random.spread() * style.wobble) * scale,
          (stretched * high + random.spread() * style.wobble) * scale,
          lean,
        );
      },
    };
  };
  const begin = (points) => {
    strokes.push(points);
    return points;
  };

  words.forEach((word, wordIndex) => {
    if (wordIndex) {
      x += random.range(style.wordGap);
      if (!random.chance(style.linkWords)) open = null;
    }
    const marks = [];
    const legible = Math.round(random.range(style.legible));

    [...(initialsOnly ? word[0].toUpperCase() : word)].forEach((letter, i) => {
      const hand = letterHand();

      if (CAPITALS[letter]) {
        const scale = random.range(style.capital) * (wordIndex ? 0.95 : 1);
        const glyph = CAPITALS[letter];
        for (const stroke of glyph.strokes) {
          open = begin(stroke.map((p) => hand.place(p, scale)));
        }
        if (!glyph.joins) open = null;
        const last = glyph.strokes.at(-1).at(-1)[0];
        const right = glyph.joins ? last : Math.max(...glyph.strokes.flat().map((p) => p[0]));
        x += (right * hand.wide + (glyph.joins ? 0 : random.range([-0.15, 0.1]))) * scale;
        return;
      }

      const glyph = i > legible ? scrawl(letter, random) : LOWERCASE[letter];
      open ??= begin([hand.place([random.range([-0.1, 0.05]), random.range([0.1, 0.35])])]);
      open.push(...glyph.path.map((p) => hand.place(p)));
      for (const mark of glyph.marks) {
        // Crossbars run on or fall short; dots land a little off.
        const reach = mark.length > 2 ? random.range([0.8, 1.7]) : 1;
        const [dx, dy] = [random.spread() * 0.15, random.spread() * 0.14];
        marks.push(mark.map(([mx, my]) => hand.place([mx * reach + dx, my + dy])));
      }
      x += glyph.path.at(-1)[0] * hand.wide * random.range([0.94, 1.08]);
      if (random.chance(style.lift)) open = null;
    });

    if (wordIndex === words.length - 1) addTail(strokes, open, x, style, random, toPage);
    strokes.push(...marks);
  });
  return strokes;
}

/** A letter written too fast to read: a bump, keeping any tall or deep loop. */
function scrawl(letter, random) {
  const r = random.range;
  if ('bdfhkl'.includes(letter)) {
    const top = r([1.3, 2.1]);
    return lowerPath([[0.28, top * 0.6], [0.42, top], [0.26, top * 0.8], [0.25, r([0.05, 0.25])], [r([0.5, 0.75]), r([0.15, 0.35])]]);
  }
  if ('gjpqyz'.includes(letter)) {
    const depth = r([-1.2, -0.6]);
    return lowerPath([[0.3, r([0.5, 0.85])], [0.32, 0], [0.2, depth], [0.02, depth * 0.8], [0.3, -0.1], [r([0.6, 0.85]), r([0.15, 0.35])]]);
  }
  const top = r([0.3, 0.8]);
  const marks = letter === 't' || letter === 'i' ? LOWERCASE[letter].marks : [];
  return lowerPath([[r([0.18, 0.3]), top], [r([0.32, 0.42]), r([0.02, 0.2])], [r([0.5, 0.8]), r([0.12, 0.35])]], marks);
}
const lowerPath = (path, marks = []) => ({ path, marks });

/** Finishes the signature with the last stroke's trailing line. */
function addTail(strokes, open, x, style, random, toPage) {
  const kind = random.pick(style.tails);
  if (kind === 'none') return;
  const length = random.range(style.tail);
  const r = random.range;
  const at = (px, py) => toPage(px, py, 0.2);
  // A capital such as F or T leaves the pen up, so its tail is a new stroke.
  let stroke = open;
  if (!stroke) strokes.push((stroke = []));

  if (kind === 'sweep') {
    stroke.push(at(x + length * 0.35, r([-0.1, 0.12])), at(x + length * 0.7, r([0.05, 0.4])), at(x + length, r([0.2, 0.9])));
  } else if (kind === 'flick') {
    stroke.push(at(x + length * 0.4, r([0.1, 0.3])), at(x + length * 0.7, r([0.4, 0.9])));
  } else if (kind === 'drop') {
    stroke.push(at(x + 0.3, r([-0.1, 0.2])), at(x + length * 0.3, r([-0.9, -0.5])), at(x + length * 0.6, r([-1.8, -1.1])));
  } else {
    // Swing out, come back under the name and finish to the right.
    const low = r([-1.1, -0.65]);
    const left = x * r([0.02, 0.35]);
    if (open) stroke.push(at(x + r([0.4, 0.9]), r([0.1, 0.4])), at(x + r([0.7, 1.2]), r([-0.35, -0.05])));
    else stroke.push(at(x * r([0.85, 1.05]), r([-0.35, -0.1])));
    stroke.push(at((x + left) / 2, low * r([0.75, 0.95])), at(left, low));
    if (kind === 'flourish' && random.chance(0.6)) {
      // A small loop at the turn.
      stroke.push(at(left - r([0.3, 0.6]), low - r([0.15, 0.4])), at(left + r([0, 0.3]), low - r([0.5, 0.8])));
    } else {
      stroke.push(at(left - r([0.1, 0.3]), low - r([0.15, 0.3])));
    }
    stroke.push(at((x + left) / 2, low - r([0.25, 0.5])), at(x + length * 0.5, low + r([0, 0.25])), at(x + length, low + r([0.2, 0.7])));
  }
  if (stroke.length > 1) stroke.flick = true;
}

// ---------- Pen path to timed points ----------

/** Smooth curve through the points (centripetal Catmull-Rom, which never kinks). */
export function curveThrough(points) {
  const path = [];
  const last = points.length - 1;
  const mirror = (p, q) => [2 * p[0] - q[0], 2 * p[1] - q[1]];
  for (let i = 0; i < last; i++) {
    const [p1, p2] = [points[i], points[i + 1]];
    const p0 = points[i - 1] ?? mirror(p1, p2);
    const p3 = points[i + 2] ?? mirror(p2, p1);
    const knot = (p, q) => Math.max(1e-3, Math.sqrt(Math.hypot(q[0] - p[0], q[1] - p[1])));
    const t1 = knot(p0, p1);
    const t2 = t1 + knot(p1, p2);
    const t3 = t2 + knot(p2, p3);
    const steps = Math.max(6, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 0.06));
    for (let k = 0; k < steps; k++) {
      const t = t1 + ((t2 - t1) * k) / steps;
      const mix = (a, b, ta, tb) => [0, 1].map((n) => (a[n] * (tb - t) + b[n] * (t - ta)) / (tb - ta));
      const a1 = mix(p0, p1, 0, t1);
      const a2 = mix(p1, p2, t1, t2);
      const a3 = mix(p2, p3, t2, t3);
      path.push(mix(mix(a1, a2, 0, t2), mix(a2, a3, t1, t3), t1, t2));
    }
  }
  path.push(points[last]);
  return path.map(([x, y]) => [x * X_HEIGHT, -y * X_HEIGHT]); // page y points down
}

/** Moves the pen along the path: slower in tight turns, heavier on downstrokes. */
export function performStroke(path, { speed, pressure, flick, random }) {
  const along = [0];
  for (let i = 1; i < path.length; i++) {
    along.push(along[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  }
  const total = along.at(-1);
  const [phaseA, phaseB] = [random.range([0, 6.28]), random.range([0, 6.28])];
  const drift = (d) => Math.sin(d / 23 + phaseA) * 0.6 + Math.sin(d / 9 + phaseB) * 0.4;

  let speeds = path.map((p, i) => {
    const [a, b] = [path[Math.max(0, i - 3)], path[Math.min(path.length - 1, i + 3)]];
    const turn = Math.abs(angleBetween(p[0] - a[0], p[1] - a[1], b[0] - p[0], b[1] - p[1]));
    const radius = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2 / Math.max(0.02, turn);
    // Hands slow down with the cube root of how tight the curve is.
    const curve = Math.min(1.7, Math.max(0.35, Math.cbrt(radius / (X_HEIGHT * 0.5))));
    const start = 0.3 + 0.7 * Math.min(1, along[i] / X_HEIGHT);
    const end = flick ? 1 : 0.3 + 0.7 * Math.min(1, (total - along[i]) / X_HEIGHT);
    return speed * curve * start * end * (1 + 0.15 * drift(along[i]));
  });
  // A hand can't change speed instantly.
  speeds = speeds.map((_, i) => {
    const near = speeds.slice(Math.max(0, i - 4), i + 5);
    return near.reduce((sum, v) => sum + v, 0) / near.length;
  });

  const points = [];
  let time = 0;
  let nextSample = 0;
  path.forEach((p, i) => {
    if (i) time += (along[i] - along[i - 1]) / speeds[i];
    if (time < nextSample && i < path.length - 1) return;
    nextSample = time + SAMPLE_MS;
    const q = path[Math.max(0, i - 2)];
    const moved = Math.hypot(p[0] - q[0], p[1] - q[1]) || 1;
    const down = (p[1] - q[1]) / moved; // 1 straight down, -1 straight up
    let force = pressure + 0.13 * down - 0.14 * (speeds[i] / speed - 1) + 0.05 * drift(along[i] + 50);
    if (flick) force *= 0.25 + 0.75 * Math.min(1, (total - along[i]) / (X_HEIGHT * 2.5)); // lifting off
    points.push([p[0], p[1], Math.min(0.85, Math.max(0.05, force)), time]);
  });
  return points;
}

const angleBetween = (ax, ay, bx, by) => Math.atan2(ax * by - ay * bx, ax * bx + ay * by);

// ---------- Size and position ----------

export function fitToBox(strokes) {
  const xs = strokes.flatMap((points) => points.map((p) => p[0]));
  const ys = strokes.flatMap((points) => points.map((p) => p[1]));
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  const [width, height] = [Math.max(...xs) - left, Math.max(...ys) - top];
  const scale = width > MAX_WIDTH ? MAX_WIDTH / width : 1;
  return {
    strokes: transformStrokes(strokes, -left * scale, -top * scale, scale),
    // Never zero, so a single dot or a flat line can still be scaled.
    width: Math.max(1, width * scale),
    height: Math.max(1, height * scale),
  };
}

/** Moves and scales stroke points. Time scales too, so pen speed stays the same. */
export const transformStrokes = (strokes, dx, dy, scale) =>
  strokes.map((points) => points.map(([x, y, pressure, time]) => [x * scale + dx, y * scale + dy, pressure, time * scale]));
