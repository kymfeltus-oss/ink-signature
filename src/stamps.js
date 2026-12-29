import { curveThrough, fitToBox, freshRandom, performStroke } from './generator.js';
import { DIGITS } from './letters.js';

// Small handwritten marks, returned in the same form as a generated signature so
// they can be placed, resized and inked the same way.

/** The date as MM/DD/YYYY in handwriting. */
export function handwrittenDate(date = new Date(), random = freshRandom()) {
  const two = (n) => String(n).padStart(2, '0');
  const text = `${two(date.getMonth() + 1)}/${two(date.getDate())}/${date.getFullYear()}`;

  const slant = random.range([0.02, 0.22]);
  const rise = random.range([-0.015, 0.03]);
  const strokes = [];
  let x = 0;
  for (const character of text) {
    const [wide, high] = [1 + random.spread() * 0.14, 1 + random.spread() * 0.12];
    const drop = random.spread() * 0.06;
    for (const stroke of DIGITS[character]) {
      strokes.push(
        stroke.map(([px, py]) => {
          const y = py * high + drop + random.spread() * 0.03;
          const across = x + px * wide + random.spread() * 0.03;
          return [across + y * slant, y + rise * across];
        }),
      );
    }
    const width = Math.max(...DIGITS[character].flat().map((p) => p[0]));
    x += width * wide + random.range([0.14, 0.26]);
  }
  return write(strokes, random, { speed: 0.3, pressure: 0.3 });
}

/** A check mark. */
export function checkmark(random = freshRandom()) {
  const r = random.range;
  const stroke = [
    [0, r([0.42, 0.58])],
    [0.15, r([0.26, 0.36])],
    [r([0.27, 0.34]), 0],
    [r([0.5, 0.6]), r([0.5, 0.66])],
    [r([0.9, 1.1]), r([1.1, 1.35])],
  ];
  return write([stroke], random, { speed: 0.35, pressure: 0.45, flick: true });
}

const write = (strokes, random, hand) =>
  fitToBox(strokes.map((stroke) => performStroke(curveThrough(stroke), { flick: false, ...hand, random })));
