import { fitToBox, freshRandom, performStroke, transformStrokes } from './generator.js';

// Rewrites a signature found in a picture. Only the path the pen took is read from
// the picture; the ink itself comes from this app's pen, with its own speed, pressure
// and small natural differences, so the result is fresh wet ink and not a copy.

const PLACED_WIDTH = 180; // page units
// Strokes are performed this much larger, so small letters keep their shape.
const DETAIL = 3;

// ---------- Ink to pen paths ----------

/**
 * alpha is how much each pixel is ink. Returns the lines the pen followed, in
 * writing order, as lists of [x, y] in pixels, plus the pen's width in pixels.
 */
export function findPenPaths(alpha, width, height) {
  // A border of empty pixels, so neighbors always exist.
  const [w, h] = [width + 2, height + 2];
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) ink[(y + 1) * w + x + 1] = alpha[y * width + x] >= 0.5 ? 1 : 0;
  }
  const depth = depthInside(ink, w, h);
  const line = thin(ink, w, h);
  const depths = [];
  line.forEach((on, i) => on && depths.push(depth[i]));
  if (!depths.length) return { paths: [], pen: 1 };
  const pen = Math.max(2, 2 * depths.sort((a, b) => a - b)[depths.length >> 1]);

  const graph = buildGraph(line, w, h);
  pruneSpurs(graph, (at) => depth[Math.round(at[1]) * w + Math.round(at[0])], pen);
  mergeCrossings(graph, pen);
  const chains = bridgeGaps(followThrough(graph, pen), pen);
  const paths = chains.map((chain) => smooth(chain, pen)).filter((path) => path.length);
  return { paths: writingOrder(paths), pen };
}

/** Distance from each ink pixel to the nearest edge, roughly in pixels. */
function depthInside(ink, w, h) {
  const depth = new Float32Array(ink.length);
  const D = Math.SQRT2;
  for (let i = w + 1; i < ink.length - w - 1; i++) {
    if (ink[i]) depth[i] = Math.min(depth[i - 1] + 1, depth[i - w] + 1, depth[i - w - 1] + D, depth[i - w + 1] + D);
  }
  for (let i = ink.length - w - 2; i > w; i--) {
    if (ink[i]) depth[i] = Math.min(depth[i], depth[i + 1] + 1, depth[i + w] + 1, depth[i + w + 1] + D, depth[i + w - 1] + D);
  }
  return depth;
}

/** Wears the ink down to lines one pixel wide (Zhang-Suen thinning). */
function thin(ink, w) {
  const on = ink.slice();
  const around = [-w, -w + 1, 1, w + 1, w, w - 1, -1, -w - 1]; // clockwise from the top
  let live = [];
  on.forEach((value, i) => value && live.push(i));
  for (let changed = true; changed; ) {
    changed = false;
    for (const second of [false, true]) {
      const remove = [];
      for (const i of live) {
        const n = around.map((step) => on[i + step]);
        const count = n.reduce((sum, v) => sum + v, 0);
        if (count < 2 || count > 6) continue;
        let turns = 0;
        for (let k = 0; k < 8; k++) if (!n[k] && n[(k + 1) % 8]) turns++;
        if (turns !== 1) continue;
        const [top, right, bottom, left] = [n[0], n[2], n[4], n[6]];
        if (second ? top && left && (right || bottom) : right && bottom && (top || left)) continue;
        remove.push(i);
      }
      if (!remove.length) continue;
      changed = true;
      for (const i of remove) on[i] = 0;
      live = live.filter((i) => on[i]);
    }
  }
  return on;
}

/**
 * The lines as a graph: { nodes: Set of { at }, edges: Set of { a, b, points } }.
 * Nodes are ends and crossings; an edge's points run from node a to node b.
 */
function buildGraph(line, w) {
  const steps = [-1, 1, -w, w, -w - 1, -w + 1, w - 1, w + 1];
  // A diagonal step is skipped when a straight one leads the same way.
  const next = (i) =>
    steps.filter((step, k) => {
      if (!line[i + step]) return false;
      if (k < 4) return true;
      const across = step === -w - 1 || step === w - 1 ? -1 : 1;
      return !line[i + across] && !line[i + step - across];
    }).map((step) => i + step);
  const place = (i) => [i % w, Math.floor(i / w)];

  const nodes = new Map();
  const pixels = [];
  line.forEach((on, i) => on && pixels.push(i));
  for (const i of pixels) if (next(i).length !== 2) nodes.set(i, { at: place(i) });

  const edges = new Set();
  const used = new Set();
  const walk = (start, first) => {
    const points = [place(start)];
    let [from, at] = [start, first];
    while (!nodes.has(at)) {
      used.add(at);
      points.push(place(at));
      const onward = next(at).find((i) => i !== from);
      [from, at] = [at, onward];
    }
    points.push(place(at));
    used.add(`${start}>${first}`).add(`${at}>${from}`);
    edges.add({ a: nodes.get(start), b: nodes.get(at), points });
  };
  for (const start of [...nodes.keys()]) {
    for (const first of next(start)) if (!used.has(`${start}>${first}`)) walk(start, first);
  }
  // Closed loops have no node of their own.
  for (const i of pixels) {
    if (nodes.has(i) || used.has(i)) continue;
    nodes.set(i, { at: place(i) });
    walk(i, next(i)[0]);
  }
  return { nodes: new Set(nodes.values()), edges };
}

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lengthOf = (points) => points.reduce((sum, p, i) => (i ? sum + distance(p, points[i - 1]) : 0), 0);
const edgesAt = (graph, node) => [...graph.edges].filter((edge) => edge.a === node || edge.b === node);

/** Drops the short hairs that thinning leaves on the sides of a thick line. */
function pruneSpurs(graph, depthAt, pen) {
  for (let changed = true; changed; ) {
    changed = false;
    const count = new Map();
    for (const { a, b } of graph.edges) for (const node of [a, b]) count.set(node, (count.get(node) ?? 0) + 1);
    const spurs = [...graph.edges]
      .filter(({ a, b }) => (count.get(a) === 1) !== (count.get(b) === 1))
      .map((edge) => ({ edge, root: count.get(edge.a) === 1 ? edge.b : edge.a, length: lengthOf(edge.points) }))
      .filter(({ root, length }) => length < Math.max(pen * 0.7, depthAt(root.at) * 1.4))
      .sort((a, b) => a.length - b.length);
    for (const { edge, root } of spurs) {
      if (count.get(root) < 3) continue; // the line would lose its end
      graph.edges.delete(edge);
      count.set(root, count.get(root) - 1);
      changed = true;
    }
  }
}

/** Two lines crossing leave two nodes close together; makes them one again. */
function mergeCrossings(graph, pen) {
  for (const edge of [...graph.edges]) {
    if (edge.a === edge.b || lengthOf(edge.points) > pen * 0.7) continue;
    if (edgesAt(graph, edge.a).length < 3 || edgesAt(graph, edge.b).length < 3) continue;
    graph.edges.delete(edge);
    const { a, b } = edge;
    a.at = [(a.at[0] + b.at[0]) / 2, (a.at[1] + b.at[1]) / 2];
    for (const other of edgesAt(graph, b)) {
      if (other.a === b) other.a = a;
      if (other.b === b) other.b = a;
    }
    graph.nodes.delete(b);
  }
}

/** Unit direction of travel leaving the end of a path, looking back about `reach`. */
function heading(points, atStart, reach) {
  const list = atStart ? points : points.toReversed();
  let i = 0;
  while (i < list.length - 1 && distance(list[i], list[0]) < reach) i++;
  const length = distance(list[0], list[i]) || 1;
  return [(list[0][0] - list[i][0]) / length, (list[0][1] - list[i][1]) / length];
}

/** Joins edges through each crossing the way a pen would: as straight as possible. */
function followThrough(graph, pen) {
  const links = new Map(); // "edge end" object -> the end it continues into
  const ends = new Map(); // edge -> [start end, finish end]
  for (const edge of graph.edges) ends.set(edge, [{ edge, node: edge.a, atStart: true }, { edge, node: edge.b, atStart: false }]);
  const atNode = new Map();
  for (const end of [...ends.values()].flat()) atNode.set(end.node, [...(atNode.get(end.node) ?? []), end]);

  for (const group of atNode.values()) {
    const pairs = [];
    for (const end of group) end.heading = heading(end.edge.points, end.atStart, pen * 2);
    group.forEach((p, i) =>
      group.slice(i + 1).forEach((q) => {
        // 1 when q carries straight on from p, -1 when it doubles back.
        pairs.push({ p, q, straight: -(p.heading[0] * q.heading[0] + p.heading[1] * q.heading[1]) });
      }),
    );
    pairs.sort((a, b) => b.straight - a.straight);
    for (const { p, q, straight } of pairs) {
      if (links.has(p) || links.has(q) || (group.length > 2 && straight < 0.25)) continue;
      links.set(p, q).set(q, p);
    }
  }

  const chains = [];
  const done = new Set();
  const follow = (start) => {
    const chain = [];
    for (let end = start; end && !done.has(end.edge); ) {
      done.add(end.edge);
      const points = end.atStart ? end.edge.points : end.edge.points.toReversed();
      const [first, last] = [end.node.at, ends.get(end.edge)[end.atStart ? 1 : 0].node.at];
      chain.push(first, ...points.slice(1, -1), last);
      end = links.get(ends.get(end.edge)[end.atStart ? 1 : 0]);
    }
    return chain;
  };
  for (const end of [...ends.values()].flat()) if (!links.has(end) && !done.has(end.edge)) chains.push(follow(end));
  for (const [start] of ends.values()) if (!done.has(start.edge)) chains.push(follow(start));
  // A lone pixel is a dot.
  for (const node of graph.nodes) if (!atNode.has(node)) chains.push([node.at]);
  return chains;
}

/** Joins line ends that point at each other across a small gap, where ink was too faint. */
function bridgeGaps(chains, pen) {
  for (;;) {
    let best = null;
    chains.forEach((a, i) => {
      if (lengthOf(a) < pen) return;
      chains.forEach((b, j) => {
        if (j <= i || lengthOf(b) < pen) return;
        for (const aStart of [true, false]) {
          for (const bStart of [true, false]) {
            const [p, q] = [aStart ? a[0] : a.at(-1), bStart ? b[0] : b.at(-1)];
            const gap = distance(p, q);
            if (gap > pen * 4 || (best && gap >= best.gap)) continue;
            const across = gap < pen * 0.5 ? null : [(q[0] - p[0]) / gap, (q[1] - p[1]) / gap];
            const [from, to] = [heading(a, aStart, pen * 2.5), heading(b, bStart, pen * 2.5)];
            const dot = (u, v) => u[0] * v[0] + u[1] * v[1];
            const straight = across ? Math.min(dot(from, across), -dot(to, across)) : -dot(from, to);
            // The wider the gap, the better the ends must line up.
            if (straight < 0.55 + (gap / (pen * 4)) * 0.35) continue;
            best = { gap, i, j, aStart, bStart };
          }
        }
      });
    });
    if (!best) return chains;
    const a = best.aStart ? chains[best.i].toReversed() : chains[best.i];
    const b = best.bStart ? chains[best.j] : chains[best.j].toReversed();
    chains = chains.filter((_, k) => k !== best.i && k !== best.j);
    chains.push([...a, ...b]);
  }
}

/** Evenly spaced points with the pixel steps ironed out. Marks smaller than the pen become dots. */
function smooth(points, pen) {
  const total = lengthOf(points);
  if (total < pen * 0.8) return [points[points.length >> 1]];
  const even = resample(points, 1);
  const sigma = pen * 0.45;
  const reach = Math.ceil(sigma * 2.5);
  const weights = Array.from({ length: reach * 2 + 1 }, (_, k) => Math.exp(-(((k - reach) / sigma) ** 2) / 2));
  const closed = distance(points[0], points.at(-1)) < 1.5 && total > pen * 4;
  const last = even.length - 1;
  const averaged = even.map((p, i) => {
    let [x, y, sum] = [0, 0, 0];
    // Near an end the window narrows evenly, so the end stays where it is.
    const most = closed ? reach : Math.min(reach, i, last - i);
    for (let k = -most; k <= most; k++) {
      const q = even[closed ? (i + k + last) % last : i + k];
      const weight = weights[k + reach];
      x += q[0] * weight;
      y += q[1] * weight;
      sum += weight;
    }
    return [x / sum, y / sum];
  });
  return resample(averaged, Math.max(1, pen / 6));
}

function resample(points, step) {
  const result = [points[0]];
  let next = step; // distance from the current point to the next one wanted
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const length = distance(a, b);
    for (; next <= length; next += step) {
      result.push([a[0] + ((b[0] - a[0]) * next) / length, a[1] + ((b[1] - a[1]) * next) / length]);
    }
    next -= length;
  }
  if (distance(result.at(-1), points.at(-1)) > step / 4) result.push(points.at(-1));
  return result;
}

/** Left to right, each stroke started from its left end, or from the top if it's upright. */
function writingOrder(paths) {
  const left = (path) => Math.min(...path.map((p) => p[0]));
  return paths
    .map((path) => {
      const [a, b] = [path[0], path.at(-1)];
      const upright = Math.abs(b[1] - a[1]) > Math.abs(b[0] - a[0]) * 1.5;
      return (upright ? b[1] < a[1] : b[0] < a[0]) ? path.toReversed() : path;
    })
    .sort((a, b) => left(a) - left(b));
}

// ---------- Pen paths to fresh ink ----------

/** Writes the paths once more. Each call comes out slightly different, as a hand would. */
export function writeSignature(paths, random = freshRandom()) {
  const all = paths.flat();
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  // Very tall marks, such as a single initial, are held to a sensible height.
  const unit = Math.min(PLACED_WIDTH / Math.max(1, Math.max(...xs) - left), 90 / Math.max(1, Math.max(...ys) - top));

  // Slow drifts shared by every stroke, so letters shift a little but stay joined.
  const slant = random.spread() * 0.05;
  const stretch = 1 + random.spread() * 0.04;
  const waves = Array.from({ length: 4 }, () => ({
    size: random.range([0.35, 0.8]),
    x: 1 / random.range([9, 22]),
    y: 1 / random.range([9, 22]),
    phase: random.range([0, 6.28]),
  }));
  const drift = (a, b, from) =>
    waves.slice(from, from + 2).reduce((sum, wave) => sum + wave.size * Math.sin(a * wave.x + b * wave.y + wave.phase), 0);
  const place = ([px, py]) => {
    const [x, y] = [(px - left) * unit * stretch, (py - top) * unit];
    return [x - slant * y + drift(x, y, 0), y + drift(x, y, 2)];
  };

  const speed = random.range([0.55, 0.85]);
  const pressure = random.range([0.34, 0.44]);
  const strokes = paths.map((path) => {
    const placed = path.map(place).map(([x, y]) => [x * DETAIL, y * DETAIL]);
    if (placed.length < 2) return [[...placed[0], pressure, 0]];
    return performStroke(placed, { speed, pressure, flick: lengthOf(placed) > 30 * DETAIL, random });
  });
  return fitToBox(transformStrokes(strokes, 0, 0, 1 / DETAIL));
}
