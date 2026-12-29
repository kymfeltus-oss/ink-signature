// Turns a photo of a signature on paper into ink. The pen marks are separated from
// the paper, then traced into outlines, so a photographed signature is recolored,
// resized and exported as sharp vector shapes like any other ink.

const WORK_SIZE = 1000; // longest side processed, in pixels
const PLACED_WIDTH = 180; // page units

/** Reads an image file; throws if the browser can't decode it. */
export const readPhoto = (file) => createImageBitmap(file);

/**
 * crop is { x, y, width, height } as fractions of the photo. cleanup runs from 0
 * (keep faint marks) to 1 (keep only strong ink). Returns a signature
 * { outline, width, height }, or null if no ink was found.
 */
export function inkFromPhoto(photo, crop, cleanup) {
  const [cw, ch] = [crop.width * photo.width, crop.height * photo.height];
  const scale = Math.min(1, WORK_SIZE / Math.max(cw, ch));
  const width = Math.max(1, Math.round(cw * scale));
  const height = Math.max(1, Math.round(ch * scale));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; // for transparent PNGs
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(photo, crop.x * photo.width, crop.y * photo.height, cw, ch, 0, 0, width, height);

  const alpha = inkAlpha(ctx.getImageData(0, 0, width, height).data, width, height, cleanup);
  removeSpecks(alpha, width, height, 8 + cleanup * 60);
  const outline = trace(alpha, width, height).map((loop) => simplify(loop, 0.3)).filter((loop) => loop.length > 2);
  if (!outline.length) return null;

  // Trim to the ink and bring it to signature size.
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const [x, y] of outline.flat()) {
    bounds.left = Math.min(bounds.left, x);
    bounds.right = Math.max(bounds.right, x);
    bounds.top = Math.min(bounds.top, y);
    bounds.bottom = Math.max(bounds.bottom, y);
  }
  const unit = PLACED_WIDTH / (bounds.right - bounds.left);
  return {
    outline: outline.map((loop) => loop.map(([x, y]) => [(x - bounds.left) * unit, (y - bounds.top) * unit])),
    width: PLACED_WIDTH,
    height: (bounds.bottom - bounds.top) * unit,
  };
}

/**
 * How much each pixel is ink, 0 to 1. Every pixel is compared with the average
 * brightness around it, so shadows and off-white paper drop out.
 */
function inkAlpha(rgba, width, height, cleanup) {
  const light = new Float32Array(width * height);
  for (let i = 0; i < light.length; i++) {
    light[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  }
  const smooth = boxAverage(light, width, height, 1); // evens out camera noise
  const around = boxAverage(light, width, height, Math.max(8, Math.round(Math.max(width, height) / 14)));
  const darker = 0.06 + cleanup * 0.4; // how much darker than its surroundings ink must be
  return smooth.map((value, i) => {
    const paper = Math.max(1, around[i]);
    return Math.max(0, Math.min(1, (paper * (1 - darker) - value) / (paper * 0.12) + 0.5));
  });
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

/** Clears connected marks smaller than minArea pixels. */
function removeSpecks(alpha, width, height, minArea) {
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
    if (mark.length < minArea) for (const i of mark) alpha[i] = 0;
  }
}

/**
 * Closed outlines where alpha crosses 0.5 (marching squares). Ink is always on the
 * same side of the line, so holes wind the opposite way and stay empty when filled.
 */
function trace(alpha, width, height) {
  const at = (x, y) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : alpha[y * width + x]);
  // Edges are keyed by their upper or left corner: horizontal even, vertical odd.
  const key = (x, y, vertical) => ((y + 1) * (width + 2) + x + 1) * 2 + vertical;
  const next = new Map(); // edge where a segment starts -> { point, to }

  for (let y = -1; y < height; y++) {
    for (let x = -1; x < width; x++) {
      const [a, b, c, d] = [at(x, y), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1)];
      const shape = (a >= 0.5) * 8 + (b >= 0.5) * 4 + (c >= 0.5) * 2 + (d >= 0.5);
      if (shape === 0 || shape === 15) continue;
      const cross = (from, to) => (0.5 - from) / (to - from);
      const edges = {
        top: () => [key(x, y, 0), [x + cross(a, b), y]],
        right: () => [key(x + 1, y, 1), [x + 1, y + cross(b, c)]],
        bottom: () => [key(x, y + 1, 0), [x + cross(d, c), y + 1]],
        left: () => [key(x, y, 1), [x, y + cross(a, d)]],
      };
      for (const [from, to] of SEGMENTS[shape]) {
        const [start, point] = edges[from]();
        next.set(start, { point, to: edges[to]()[0] });
      }
    }
  }

  const loops = [];
  for (const first of next.keys()) {
    const loop = [];
    for (let edge = first; next.has(edge); ) {
      const { point, to } = next.get(edge);
      next.delete(edge);
      loop.push(point);
      edge = to;
    }
    if (loop.length > 2) loops.push(loop);
  }
  return loops;
}

// Corners are weighted top-left 8, top-right 4, bottom-right 2, bottom-left 1.
// Segments run with the ink on their right.
const SEGMENTS = {
  1: [['bottom', 'left']],
  2: [['right', 'bottom']],
  3: [['right', 'left']],
  4: [['top', 'right']],
  5: [['top', 'right'], ['bottom', 'left']],
  6: [['top', 'bottom']],
  7: [['top', 'left']],
  8: [['left', 'top']],
  9: [['bottom', 'top']],
  10: [['left', 'top'], ['right', 'bottom']],
  11: [['right', 'top']],
  12: [['left', 'right']],
  13: [['bottom', 'right']],
  14: [['left', 'bottom']],
};

/** Drops points that lie within `tolerance` of a straight line (Douglas-Peucker). */
function simplify(loop, tolerance) {
  const keep = new Uint8Array(loop.length);
  const half = Math.floor(loop.length / 2);
  keep[0] = keep[half] = keep[loop.length - 1] = 1;
  const spans = [[0, half], [half, loop.length - 1]];
  while (spans.length) {
    const [from, to] = spans.pop();
    const [a, b] = [loop[from], loop[to]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    let [far, index] = [tolerance, -1];
    for (let i = from + 1; i < to; i++) {
      const off = Math.abs((b[0] - a[0]) * (loop[i][1] - a[1]) - (b[1] - a[1]) * (loop[i][0] - a[0])) / length;
      if (off > far) [far, index] = [off, i];
    }
    if (index < 0) continue;
    keep[index] = 1;
    spans.push([from, index], [index, to]);
  }
  return loop.filter((_, i) => keep[i]);
}
