import { drawStroke } from './ink.js';
import { createPen } from './pen.js';
import { LINE_SCALE, signatureFromStrokes } from './signature.js';

// A large signing area for fingers and trackpads. The strokes come out at normal
// signature size and go to the placement box.

const PAD_WIDTH = 260; // page units across the pad, however big it is on screen

export function setUpSignPad({ getInk, canPlace, onUse, showMessage }) {
  const dialog = document.getElementById('pad-dialog');
  const canvas = document.getElementById('pad');
  const ctx = canvas.getContext('2d');
  const button = (id) => document.getElementById(id);
  let strokes = [];
  let onDone = onUse;
  let framePending = false;

  const padInk = () => ({ ...getInk(), size: getInk().size * LINE_SCALE });

  const pen = createPen({
    canvas,
    getWidth: () => PAD_WIDTH,
    getInk: padInk,
    onChange: drawSoon,
    onStroke: (stroke) => change([...strokes, stroke]),
  });

  function change(next) {
    strokes = next;
    for (const id of ['pad-undo', 'pad-clear', 'pad-done']) button(id).disabled = !strokes.length;
    drawSoon();
  }

  function drawSoon() {
    if (framePending) return;
    framePending = true;
    requestAnimationFrame(() => {
      framePending = false;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      ctx.scale(canvas.width / PAD_WIDTH, canvas.width / PAD_WIDTH);
      const live = pen.current();
      for (const stroke of live ? [...strokes, live] : strokes) drawStroke(ctx, stroke, { cache: stroke !== live });
      ctx.restore();
    });
  }

  new ResizeObserver(() => {
    if (!canvas.clientWidth) return;
    canvas.width = Math.round(canvas.clientWidth * (devicePixelRatio || 1));
    canvas.height = Math.round(canvas.clientHeight * (devicePixelRatio || 1));
    drawSoon();
  }).observe(canvas);

  /** Opens an empty pad. onDone(signature) is called unless it's closed without finishing. */
  function open(whenDone) {
    onDone = whenDone;
    change([]);
    dialog.showModal();
  }

  button('pad-open').addEventListener('click', () => {
    if (!canPlace()) return showMessage('Upload a PDF first, then sign in the zoom pad.');
    open(onUse);
  });
  button('pad-undo').addEventListener('click', () => change(strokes.slice(0, -1)));
  button('pad-clear').addEventListener('click', () => change([]));
  button('pad-close').addEventListener('click', () => dialog.close());
  button('pad-done').addEventListener('click', () => {
    dialog.close();
    onDone(signatureFromStrokes(strokes));
  });

  return {
    open,
    /** Shows what's been signed so far in the current ink. */
    repaint() {
      if (dialog.open) change(strokes.map(({ shapes, ...stroke }) => ({ ...stroke, ...padInk() })));
    },
  };
}
