import { createStroke } from './ink.js';

/**
 * Turns finger, pen and mouse input on a canvas into ink strokes. Used by the
 * page and by the zoom pad.
 *
 * getWidth() is the canvas width in page units (0 while it can't be drawn on),
 * getInk() returns { color, size, nib }, onChange() asks for a redraw,
 * onStroke(stroke) receives each finished stroke, and onScroll(dx, dy), if given,
 * is called when two fingers drag.
 */
export function createPen({ canvas, getWidth, getInk, canDraw = () => true, onChange, onStroke, onScroll }) {
  let active = null; // { id, type, stroke } while drawing
  const touches = new Map(); // touch pointer id -> last { x, y }

  function addPoints(event) {
    const rect = canvas.getBoundingClientRect();
    const scale = getWidth() / rect.width;
    const samples = event.getCoalescedEvents?.() ?? [];
    for (const e of samples.length ? samples : [event]) {
      // 0 and 0.5 are what devices without a pressure sensor report.
      if (e.pointerType === 'pen' && e.pressure !== 0 && e.pressure !== 0.5) active.stroke.simulate = false;
      active.stroke.points.push([(e.clientX - rect.left) * scale, (e.clientY - rect.top) * scale, e.pressure, e.timeStamp]);
    }
    onChange();
  }

  function cancel() {
    if (!active) return;
    active = null;
    onChange();
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (!getWidth() || event.button !== 0) return;
    event.preventDefault();

    if (event.pointerType === 'touch') {
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (active?.type === 'pen') return; // a palm resting while the pen writes
      if (touches.size > 1) return cancel(); // two fingers scroll
    } else if (event.pointerType === 'pen') {
      cancel(); // the pen takes over from a palm that landed first
    }
    if (active || !canDraw()) return;

    canvas.setPointerCapture(event.pointerId);
    active = { id: event.pointerId, type: event.pointerType, stroke: createStroke(getInk()) };
    addPoints(event);
  });

  canvas.addEventListener('pointermove', (event) => {
    if (active?.id === event.pointerId) return addPoints(event);

    const last = touches.get(event.pointerId);
    if (!last) return;
    if (!active && touches.size > 1) {
      onScroll?.((last.x - event.clientX) / touches.size, (last.y - event.clientY) / touches.size);
    }
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
  });

  canvas.addEventListener('pointerup', (event) => {
    touches.delete(event.pointerId);
    if (active?.id !== event.pointerId) return;
    const { stroke } = active;
    active = null;
    onStroke(stroke);
  });

  canvas.addEventListener('pointercancel', (event) => {
    touches.delete(event.pointerId);
    if (active?.id === event.pointerId) cancel();
  });

  canvas.addEventListener('contextmenu', (event) => event.preventDefault());

  return { cancel, current: () => active?.stroke ?? null };
}
