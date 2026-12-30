import { toInkStrokes } from './signature.js';

// Lets the user drag and resize a signature on the page before it becomes ink.
// The box is an HTML overlay; the ink inside it is drawn by the page itself, so
// it looks exactly as it will once placed.

const MIN_WIDTH = 8; // page units; small enough for a checkbox

/**
 * getViewport() gives the current page at 100% (null while loading), getInk()
 * returns { color, size, nib }, onChange() asks for a redraw, and onPlace(strokes)
 * adds the finished strokes to the page.
 */
export function createPlacement({ sheet, stage, getViewport, getInk, onChange, onPlace }) {
  const box = document.getElementById('placement');
  let item = null; // { signature, x, y, scale } in page units
  let drag = null;
  let cache = null;

  function start(signature) {
    const page = getViewport();
    if (!page) return;
    const scale = Math.min(1, (page.width * 0.5) / signature.width);
    // Begin in the middle of the part of the page that is on screen.
    const sheetRect = sheet.getBoundingClientRect();
    const toolbarBottom = document.getElementById('toolbar').getBoundingClientRect().bottom;
    const top = Math.max(sheetRect.top, toolbarBottom);
    const bottom = Math.min(sheetRect.bottom, stage.getBoundingClientRect().bottom);
    const middle = (((top + bottom) / 2 - sheetRect.top) / sheetRect.height) * page.height;
    item = {
      signature,
      scale,
      x: (page.width - signature.width * scale) / 2,
      y: middle - (signature.height * scale) / 2,
    };
    update();
    box.focus({ preventScroll: true });
  }

  /** Keeps the box on the page and moves it to match. */
  function update() {
    cache = null;
    box.hidden = !item;
    const page = getViewport();
    if (item && page) {
      const { signature } = item;
      item.scale = Math.min(item.scale, page.width / signature.width, page.height / signature.height);
      const [width, height] = [signature.width * item.scale, signature.height * item.scale];
      item.x = Math.max(0, Math.min(page.width - width, item.x));
      item.y = Math.max(0, Math.min(page.height - height, item.y));
      box.style.left = `${(item.x / page.width) * 100}%`;
      box.style.top = `${(item.y / page.height) * 100}%`;
      box.style.width = `${(width / page.width) * 100}%`;
      box.style.height = `${(height / page.height) * 100}%`;
      box.classList.toggle('near-bottom', item.y + height > page.height * 0.85);
    }
    onChange();
  }

  function strokes() {
    if (!item) return [];
    cache ??= toInkStrokes(item.signature, getInk(), item.x, item.y, item.scale);
    return cache;
  }

  function place() {
    if (!item || !getViewport()) return;
    const placed = strokes();
    cancel();
    onPlace(placed);
  }

  function cancel() {
    if (!item) return;
    item = drag = null;
    update();
  }

  // ---------- Dragging and resizing ----------

  box.addEventListener('pointerdown', (event) => {
    if (drag || event.button !== 0 || event.target.closest('button') || !getViewport()) return;
    event.preventDefault();
    box.focus({ preventScroll: true });
    box.setPointerCapture(event.pointerId);
    drag = {
      id: event.pointerId,
      corner: event.target.dataset.corner, // undefined when moving the whole box
      startX: event.clientX,
      startY: event.clientY,
      from: { ...item },
    };
  });

  box.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    const page = getViewport();
    if (!page) return;
    const unit = page.width / sheet.getBoundingClientRect().width;
    const dx = (event.clientX - drag.startX) * unit;
    const dy = (event.clientY - drag.startY) * unit;
    const { from, corner } = drag;
    if (!corner) {
      item.x = from.x + dx;
      item.y = from.y + dy;
    } else {
      // The opposite corner stays put and the proportions are kept.
      const { signature } = item;
      const [west, north] = [corner.includes('w'), corner.includes('n')];
      const [w, h] = [signature.width * from.scale, signature.height * from.scale];
      const [anchorX, anchorY] = [west ? from.x + w : from.x, north ? from.y + h : from.y];
      const growth = ((west ? -dx : dx) * w + (north ? -dy : dy) * h) / (w * w + h * h);
      const roomX = west ? anchorX : page.width - anchorX;
      const roomY = north ? anchorY : page.height - anchorY;
      item.scale = Math.max(
        MIN_WIDTH / signature.width,
        Math.min(from.scale * (1 + growth), roomX / signature.width, roomY / signature.height),
      );
      item.x = west ? anchorX - signature.width * item.scale : anchorX;
      item.y = north ? anchorY - signature.height * item.scale : anchorY;
    }
    update();
  });

  const endDrag = (event) => {
    if (drag?.id === event.pointerId) drag = null;
  };
  box.addEventListener('pointerup', endDrag);
  box.addEventListener('pointercancel', endDrag);

  box.addEventListener('keydown', (event) => {
    if (event.target !== box) return; // leave the buttons alone
    const step = event.shiftKey ? 10 : 1;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (event.key === 'Enter') place();
    else if (event.key === 'Escape') cancel();
    else if (moves[event.key]) {
      item.x += moves[event.key][0];
      item.y += moves[event.key][1];
      update();
    } else return;
    event.preventDefault();
  });

  document.getElementById('placement-place').addEventListener('click', place);
  document.getElementById('placement-cancel').addEventListener('click', cancel);

  return { start, update, strokes, place, cancel, signature: () => item?.signature ?? null, isActive: () => Boolean(item) };
}
