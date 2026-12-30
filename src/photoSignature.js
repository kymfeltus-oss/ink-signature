import { openPdf } from './pdf.js';
import { findPenPaths } from './redraw.js';

// Finds a signature on paper, in a photo or a PDF document. The pen marks are
// separated from the paper and from printed lines and edges; redraw.js then follows
// them and writes the signature again.

const WORK_SIZE = 1000; // longest side processed, in pixels; smaller boxes are enlarged to it
const MAX_ENLARGE = 6;

const PAGE_SIZE = 3300; // longest side of a document page, in pixels: 300 dpi for US Letter

/**
 * Reads an image or PDF; throws if it can't be opened. Returns the number of pages,
 * whether it's a document, getPage(number), which gives a page as a picture, and close().
 */
export async function readSource(file) {
  if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
    const image = await createImageBitmap(file);
    return { isDocument: false, pages: 1, getPage: async () => image, close: () => image.close() };
  }
  const pdf = await openPdf(new Uint8Array(await file.arrayBuffer()));
  return {
    isDocument: true,
    pages: pdf.numPages,
    async getPage(number) {
      const page = await pdf.getPage(number);
      const { width, height } = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: PAGE_SIZE / Math.max(width, height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvas, viewport }).promise;
      return canvas;
    },
    close: () => pdf.loadingTask.destroy(),
  };
}

/**
 * crop is { x, y, width, height } as fractions of the photo. cleanup runs from 0
 * (keep faint marks) to 1 (keep only strong ink). Returns the paths the pen took,
 * for writeSignature in redraw.js, or null if no ink was found.
 */
export function readSignature(photo, crop, cleanup) {
  const [cw, ch] = [crop.width * photo.width, crop.height * photo.height];
  const scale = Math.min(MAX_ENLARGE, WORK_SIZE / Math.max(cw, ch));
  const width = Math.max(1, Math.round(cw * scale));
  const height = Math.max(1, Math.round(ch * scale));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; // for transparent PNGs
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(photo, crop.x * photo.width, crop.y * photo.height, cw, ch, 0, 0, width, height);

  const rgba = ctx.getImageData(0, 0, width, height).data;
  const light = new Float32Array(width * height);
  for (let i = 0; i < light.length; i++) {
    light[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  }
  const bars = findBars(light, width, height, scale);
  const { alpha, sure } = findInk(light, bars, width, height, cleanup, scale);
  removeRules(alpha, width, height);
  removeSpecks(alpha, sure, bars, width, height, 8 + cleanup * 60);
  const { paths } = findPenPaths(alpha, width, height);
  return paths.length ? paths : null;
}

/**
 * Marks thick straight bars along the sides of the box: the edge of a card, a
 * picture's frame, a printed bar. They would show up as ink, and being darker than
 * the pen they would make the signature look faint. Returns 1 for each such pixel.
 */
function findBars(light, width, height, scale) {
  const bars = new Uint8Array(light.length);
  const sorted = light.slice().sort();
  const paper = sorted[Math.floor(sorted.length * 0.6)];
  const isDark = (value) => value < paper * 0.72;
  const soft = Math.ceil(scale) + 2; // how far an enlarged edge is blurred

  // The pen's width, from how long dark runs along the rows are.
  const runs = [];
  for (let y = 0; y < height; y += 2) {
    let run = 0;
    for (let x = 0; x <= width; x++) {
      if (x < width && isDark(light[y * width + x])) run++;
      else if (run) run = (runs.push(run), 0);
    }
  }
  if (!runs.length) return bars;
  const pen = Math.max(3, runs.sort((a, b) => a - b)[runs.length >> 1]);

  // u runs along a side, v inward from it.
  const sides = [
    [width, height, (u, v) => v * width + u],
    [width, height, (u, v) => (height - 1 - v) * width + u],
    [height, width, (u, v) => u * width + v],
    [height, width, (u, v) => u * width + width - 1 - v],
  ];
  for (const [long, deep, at] of sides) {
    // Where the first dark stretch begins and ends, looking inward.
    const spans = Array.from({ length: long }, (_, u) => {
      let start = 0;
      while (start < deep * 0.3 && !isDark(light[at(u, start)])) start++;
      if (start >= deep * 0.3) return null;
      let end = start;
      while (end < deep && isDark(light[at(u, end)])) end++;
      if (end >= deep * 0.6) return null; // a shadow or dark picture, not a bar
      // A bar ends sharply; a shadow fades.
      const [inside, outside] = [light[at(u, Math.max(0, end - soft))], light[at(u, Math.min(deep - 1, end + soft))]];
      return { u, start, end, sharp: outside - inside > paper * 0.15 };
    });

    let run = [];
    const finish = () => {
      if (run.length < 2) return;
      const touching = run.filter((s) => s.start <= 2).length > run.length * 0.7;
      const reach = run.at(-1).u - run[0].u;
      const thickness = run.map((s) => s.end - s.start).sort((a, b) => a - b)[run.length >> 1];
      const sharp = run.filter((s) => s.sharp).length > run.length * 0.6;
      const margin = Math.max(3, pen * 0.4);
      const outer = fitLine(run.map((s) => [s.u, s.start]), margin);
      const inner = fitLine(run.map((s) => [s.u, s.end]), margin);
      // Pen strokes can be long and straight too, but they aren't this thick, and
      // they don't run along most of the box's very edge.
      const isBar = touching
        ? reach > long * 0.6 || (reach > long * 0.2 && thickness > pen * 1.3)
        : reach > long * 0.3 && thickness > pen * 1.8;
      if (!sharp || !isBar) return;
      const ruled = run.filter((s) => Math.abs(s.start - outer(s.u)) <= soft / 2).length > run.length * 0.9;
      // Along the fitted lines, so strokes hanging from the bar are cut off, not lost.
      const matching = run.filter((s) => Math.abs(s.end - inner(s.u)) < margin * 2).length;
      if (!ruled && matching < run.length * 0.5) return; // not straight: handwriting
      // A tilted bar thins out where it leaves the box, so follow it past the run.
      const columns = touching ? Array.from({ length: long }, (_, u) => u) : run.map((s) => s.u);
      const most = inner(run[run.length >> 1].u) + thickness;
      for (const u of columns) {
        if (inner(u) < -margin) continue;
        const from = touching ? 0 : Math.max(0, Math.floor(outer(u) - margin));
        // A ragged bar can be deeper in places than its fitted edge.
        const end = spans[u] && spans[u].end < most ? Math.max(inner(u), spans[u].end) : inner(u);
        const to = Math.min(deep - 1, Math.ceil(end + margin + soft / 2));
        for (let v = from; v <= to; v++) bars[at(u, v)] = 1;
      }
    };
    for (const span of [...spans, null]) {
      const prev = run.at(-1);
      if (span && (!prev || (span.u - prev.u <= long * 0.01 + 1 && Math.abs(span.start - prev.start) <= 3 + (span.u - prev.u)))) {
        run.push(span);
      } else if (!span && prev && spans.slice(prev.u + 1, prev.u + 2 + Math.floor(long * 0.01)).some(Boolean)) {
        continue; // a small break
      } else {
        finish();
        run = span ? [span] : [];
      }
    }
    finish();
  }
  return bars;
}

/** The straight line most of the points lie on, as a function of the first coordinate. */
function fitLine(points, tolerance) {
  let best = { count: -1 };
  const picks = Array.from({ length: 24 }, (_, i) => points[Math.floor((i / 23) * (points.length - 1))]);
  picks.forEach((p, i) => {
    for (const q of picks.slice(i + 1)) {
      if (q[0] === p[0]) continue;
      const slope = (q[1] - p[1]) / (q[0] - p[0]);
      const line = (u) => p[1] + slope * (u - p[0]);
      const count = Math.abs(slope) > 0.15 ? -1 : points.filter(([u, v]) => Math.abs(v - line(u)) < tolerance).length;
      if (count > best.count) best = { count, line };
    }
  });
  return best.line ?? (() => points[0][1]);
}

/**
 * Finds the ink. Returns `alpha`, how much each pixel is ink (0 to 1), and `sure`,
 * which marks the pixels dark enough to be ink on their own. Paler ones count only
 * when joined to those, so a faint stroke stays whole while faint background doesn't.
 *
 * Darkness is measured against the paper nearby, so shadows and tinted paper drop
 * out, and judged against the darkest ink in the box, so pale ink works like black.
 * Pixels marked in `bars` are left out of all of it.
 */
function findInk(light, bars, width, height, cleanup, scale) {
  // Evens out camera noise, over about one pixel of the original.
  const smooth = boxAverage(light, width, height, Math.max(1, Math.round(scale / 2)));

  // The paper is the average nearby, leaving out what's darker than that average.
  const radius = Math.max(8, Math.round(Math.max(width, height) / 14));
  const around = boxAverage(smooth, width, height, radius);
  const isPaper = smooth.map((value, i) => (!bars[i] && value >= around[i] * 0.98 ? 1 : 0));
  const paperLight = boxAverage(smooth.map((value, i) => value * isPaper[i]), width, height, radius);
  const paperShare = boxAverage(isPaper, width, height, radius);
  const dark = smooth.map((value, i) => {
    if (bars[i]) return 0;
    const paper = paperShare[i] > 0.05 ? paperLight[i] / paperShare[i] : around[i];
    return 1 - value / Math.max(1, paper);
  });

  const sorted = dark.filter((_, i) => !bars[i]).sort();
  if (!sorted.length) return { alpha: dark, sure: dark };
  const inkDark = Math.max(0.1, sorted[Math.floor(sorted.length * 0.995)]);
  // The paper's own unevenness: how far its lighter side strays from the middle.
  const middle = sorted[sorted.length >> 1];
  const noise = middle - sorted[Math.floor(sorted.length * 0.16)];

  const pale = Math.max(inkDark * (0.12 + cleanup * 0.5), middle + noise * 2.5);
  const certain = Math.max(inkDark * (0.3 + cleanup * 0.5), pale * 1.3);
  return {
    alpha: dark.map((value) => Math.max(0, Math.min(1, (value - pale) / (inkDark * 0.2) + 0.5))),
    sure: dark.map((value) => (value >= certain ? 1 : 0)),
  };
}

/** Average over a square around each pixel, using running sums. */
function boxAverage(values, width, height, radius) {
  const sums = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += values[y * width + x];
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row;
    }
  }
  const result = new Float32Array(values.length);
  for (let y = 0; y < height; y++) {
    const [y0, y1] = [Math.max(0, y - radius), Math.min(height, y + radius + 1)];
    for (let x = 0; x < width; x++) {
      const [x0, x1] = [Math.max(0, x - radius), Math.min(width, x + radius + 1)];
      const at = (px, py) => sums[py * (width + 1) + px];
      result[y * width + x] = (at(x1, y1) - at(x0, y1) - at(x1, y0) + at(x0, y0)) / ((x1 - x0) * (y1 - y0));
    }
  }
  return result;
}

/**
 * Clears printed signature lines: straight, thin, almost level and at least half as
 * wide as the picture. Ink that crosses a line is kept.
 */
function removeRules(alpha, width, height) {
  const isInk = (x, y) => y >= 0 && y < height && alpha[y * width + x] >= 0.5;
  const most = Math.max(4, Math.round(height / 25)); // thickest line, in pixels
  /** Top and bottom of the ink touching (x, y), or null if there's none or it's too tall for a line. */
  const across = (x, y) => {
    if (!isInk(x, y)) return null;
    let [top, bottom] = [y, y];
    while (isInk(x, top - 1) && bottom - top <= most) top--;
    while (isInk(x, bottom + 1) && bottom - top <= most) bottom++;
    return bottom - top < most ? [top, bottom] : null;
  };

  const rules = [];
  for (let tilt = -0.03; tilt <= 0.031; tilt += 0.003) {
    const drop = (x) => Math.round(tilt * (x - width / 2));
    for (let y = 0; y < height; y++) {
      let [ink, start, last] = [0, -1, -1];
      const finish = () => {
        if (last - start >= width / 2 && ink >= (last - start) * 0.9) rules.push({ y, drop, start, last, ink });
      };
      for (let x = 0; x < width; x++) {
        if (!isInk(x, y + drop(x))) continue;
        if (start < 0 || x - last > 6) {
          if (start >= 0) finish();
          [ink, start] = [0, x];
        }
        ink++;
        last = x;
      }
      if (start >= 0) finish();
    }
  }

  // The best match first; the rest of the same line is then already gone.
  rules.sort((a, b) => b.ink - a.ink);
  for (const { y, drop, start, last } of rules) {
    const columns = [];
    for (let x = start; x <= last; x++) {
      const span = across(x, y + drop(x));
      if (span) columns.push([x, ...span]);
    }
    if (columns.length < width * 0.35) continue; // mostly taller marks, so not a line
    const thickness = columns.map(([, top, bottom]) => bottom - top + 1).sort((a, b) => a - b)[columns.length >> 1];
    // Thicker columns are pen strokes crossing the line. A short piece of line between two
    // of them is kept, because a stroke running along the line would break there.
    const plain = columns.filter(([, top, bottom]) => bottom - top + 1 <= thickness + 2);
    const pieces = [];
    for (const column of plain) {
      if (pieces.length && column[0] - pieces.at(-1).at(-1)[0] === 1) pieces.at(-1).push(column);
      else pieces.push([column]);
    }
    pieces.forEach((piece, i) => {
      const between = i > 0 && i < pieces.length - 1;
      if (between && piece.length < width * 0.025) return;
      for (const [x, top, bottom] of piece) {
        // One more pixel each way takes the line's soft edge.
        for (let at = Math.max(0, top - 1); at <= Math.min(height - 1, bottom + 1); at++) alpha[at * width + x] = 0;
      }
    });
  }
}

/**
 * Clears connected marks that are smaller than minArea pixels or nowhere surely ink,
 * and the scraps left hanging where a bar was taken out.
 */
function removeSpecks(alpha, sure, bars, width, height, minArea) {
  const seen = new Uint8Array(alpha.length);
  for (let start = 0; start < alpha.length; start++) {
    if (seen[start] || alpha[start] < 0.5) continue;
    const mark = [start];
    seen[start] = 1;
    for (let n = 0; n < mark.length; n++) {
      const [x, y] = [mark[n] % width, Math.floor(mark[n] / width)];
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const next = ny * width + nx;
          if (seen[next] || alpha[next] < 0.5) continue;
          seen[next] = 1;
          mark.push(next);
        }
      }
    }
    const besideBar = (i) => [-4, 4, -4 * width, 4 * width].some((step) => bars[i + step]);
    const scrap = mark.length < alpha.length / 500 && mark.some(besideBar);
    if (scrap || mark.length < minArea || !mark.some((i) => sure[i])) for (const i of mark) alpha[i] = 0;
  }
}
