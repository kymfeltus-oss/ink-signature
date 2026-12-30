import { canSign, fitToBox, generateSignature, STYLES, transformStrokes } from './generator.js';
import { drawStroke } from './ink.js';
import { getSession, request } from './api.js';
import { readSignature, readSource } from './photoSignature.js';
import { writeSignature } from './redraw.js';

// The "Add signature" dialog and the "Saved" menu.
//
// A signature is { width, height } plus either `strokes` (pen points, with
// `simulate` flags if drawn by hand) or `outline` (traced shapes, saved by an earlier
// version). It takes the ink color, nib and size chosen when it's placed.

const STORAGE_KEY = 'ink-signature.saved';
// Signatures are smaller than most writing on the page, so they need a finer line.
export const LINE_SCALE = 0.6;

const $ = (id) => document.getElementById(id);

/**
 * getInk() returns { color, size, nib, look }; setColor, setNib and setSize change the
 * toolbar. look is the ink look dialog.
 * onUse(signature) starts placing one on the page. canPlace() tells whether a PDF
 * is open, draw(onDone) opens the Zoom Pad, and showMessage(text) reports problems.
 */
export function setUpSignatures({ getInk, setColor, setNib, setSize, look, onUse, draw, canPlace, showMessage }) {
  const dialog = $('signature-dialog');
  const nameInput = $('signature-name');
  let tab = 'type';
  let signature = null;
  let isSaved = false;

  // ---------- Dialog ----------

  $('signature-styles').append(
    ...Object.entries(STYLES).map(([id, { label }], i) => {
      const option = document.createElement('label');
      const radio = Object.assign(document.createElement('input'), {
        type: 'radio', name: 'signature-style', value: id, checked: i === 0,
      });
      option.append(radio, label);
      return option;
    }),
  );

  function regenerate() {
    const style = dialog.querySelector('input[name="signature-style"]:checked').value;
    signature = canSign(nameInput.value) ? generateSignature(nameInput.value, style) : null;
    isSaved = false;
    showSignature();
  }

  function hint() {
    if (tab === 'draw') return 'Your drawn signature will appear here.';
    if (tab === 'photo') {
      if (!photo) return 'Choose a photo of your signature, or a PDF you signed.';
      return crop ? 'No ink found. Try less cleanup or a closer box.' : 'Drag a box around your signature.';
    }
    return nameInput.value.trim() ? 'Use letters A to Z (accents are left out).' : 'Type a name to see a signature.';
  }

  function refresh() {
    if (tab === 'type') regenerate();
    else if (tab === 'photo') extract();
    else {
      signature = null;
      isSaved = false;
      showSignature();
    }
  }

  function showSignature() {
    $('signature-hint').hidden = Boolean(signature);
    $('signature-hint').textContent = hint();
    paint($('signature-preview'), signature, getInk());
    $('signature-again').hidden = tab === 'draw'; // a drawing has no other versions
    $('signature-again').disabled = !signature;
    $('signature-draw').textContent = signature ? 'Draw it again' : 'Open the Zoom Pad';
    $('signature-save').disabled = !signature || isSaved;
    $('signature-save').textContent = isSaved ? 'Saved' : 'Save Signature';
    $('signature-use').disabled = !signature || !canPlace();
    $('signature-use').title = canPlace() ? '' : 'Upload a PDF first';
  }

  function open() {
    const { color } = getInk();
    for (const radio of dialog.querySelectorAll('input[name="signature-color"]')) radio.checked = radio.value === color;
    dialog.showModal();
    if (signature) showSignature();
    else refresh();
    if (tab === 'type') nameInput.focus();
  }

  $('signature-open').addEventListener('click', open);
  nameInput.addEventListener('input', regenerate);
  $('signature-styles').addEventListener('change', regenerate);
  $('signature-again').addEventListener('click', () => (tab === 'type' ? regenerate() : rewrite()));
  $('signature-colors').addEventListener('change', (event) => {
    setColor(event.target.value);
    showSignature();
  });
  $('signature-look').addEventListener('click', () => look.open(signature));
  $('signature-tabs').addEventListener('change', (event) => switchTab(event.target.value));

  function switchTab(next) {
    tab = next;
    for (const name of ['type', 'draw', 'photo']) $(`${name}-tab`).hidden = tab !== name;
    for (const radio of dialog.querySelectorAll('input[name="signature-tab"]')) radio.checked = radio.value === tab;
    refresh();
  }

  $('signature-draw').addEventListener('click', () => {
    draw((drawn) => {
      signature = drawn;
      isSaved = false;
      showSignature();
    });
  });

  // ---------- Photo ----------

  const WHOLE = { x: 0, y: 0, width: 1, height: 1 };
  let source = null; // the open photo or document
  let photo = null; // the page being shown, as a picture
  let crop = null; // the box, in fractions of the photo; null until drawn on a document
  let view = WHOLE; // the part of the photo on screen
  let paths = null; // the pen's path, read from the box
  let cropStart = null;
  const photoCanvas = $('photo');

  function extract() {
    paths = photo && crop ? readSignature(photo, crop, Number($('photo-cleanup').value)) : null;
    rewrite();
  }

  /** Writes the uploaded signature again, a little differently each time. */
  function rewrite() {
    signature = paths && writeSignature(paths);
    isSaved = false;
    showSignature();
  }

  const samePart = (a, b) => ['x', 'y', 'width', 'height'].every((side) => a[side] === b[side]);

  function drawPhoto() {
    const [w, h] = [view.width * photo.width, view.height * photo.height];
    const scale = Math.min(photo.width / w, 1180 / w, 1400 / h);
    const width = (photoCanvas.width = Math.round(w * scale));
    const height = (photoCanvas.height = Math.round(h * scale));
    const ctx = photoCanvas.getContext('2d');
    ctx.drawImage(photo, view.x * photo.width, view.y * photo.height, w, h, 0, 0, width, height);
    const zoomed = view !== WHOLE;
    $('photo-zoom').textContent = zoomed ? 'Show everything' : 'Zoom in on the box';
    $('photo-zoom').disabled = !zoomed && (!crop || samePart(crop, WHOLE));
    if (!crop) return;
    const box = [
      ((crop.x - view.x) / view.width) * width,
      ((crop.y - view.y) / view.height) * height,
      (crop.width / view.width) * width,
      (crop.height / view.height) * height,
    ];
    ctx.fillStyle = '#1d212999';
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.rect(...box);
    ctx.fill('evenodd');
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 3;
    ctx.strokeRect(...box);
  }

  $('photo-file').addEventListener('change', async (event) => {
    const [file] = event.target.files;
    event.target.value = '';
    if (!file) return;
    const load = ++loading;
    let next, page;
    try {
      next = await readSource(file);
      page = await next.getPage(1);
    } catch (error) {
      console.error(error);
      next?.close();
      if (load === loading) {
        showPhotoError(
          error.name === 'PasswordException'
            ? 'This PDF is password-protected. Save an unlocked copy and choose that.'
            : 'That file could not be opened. Use a PDF, JPG, PNG or WebP. Save Word documents as PDF first.',
        );
      }
      return;
    }
    if (load !== loading) return next.close(); // another file was chosen meanwhile
    source?.close();
    source = next;
    $('photo-page').hidden = source.pages < 2;
    $('photo-page').replaceChildren(
      ...Array.from({ length: source.pages }, (_, i) => new Option(`Page ${i + 1} of ${source.pages}`, i + 1)),
    );
    showPage(page);
  });

  let loading = 0; // counts loads, so only the latest one is shown

  function showPhotoError(message) {
    $('photo-error').textContent = message;
    $('photo-error').hidden = !message;
  }

  function showPage(page) {
    showPhotoError('');
    photo = page;
    // A photo is usually just the signature; a document page never is.
    crop = source.isDocument ? null : WHOLE;
    view = WHOLE;
    $('photo-tools').hidden = false;
    drawPhoto();
    extract();
  }

  $('photo-page').addEventListener('change', async (event) => {
    const load = ++loading;
    try {
      const page = await source.getPage(Number(event.target.value));
      if (load === loading) showPage(page);
    } catch (error) {
      console.error(error);
      if (load === loading) showPhotoError('That page could not be shown.');
    }
  });

  $('photo-zoom').addEventListener('click', () => {
    if (view === WHOLE) {
      // Some room around the box, so it can still be made larger.
      const [mx, my] = [crop.width * 0.15, crop.height * 0.15];
      const [x, y] = [Math.max(0, crop.x - mx), Math.max(0, crop.y - my)];
      view = {
        x,
        y,
        width: Math.min(1, crop.x + crop.width + mx) - x,
        height: Math.min(1, crop.y + crop.height + my) - y,
      };
    } else view = WHOLE;
    drawPhoto();
  });
  $('photo-cleanup').addEventListener('input', extract);

  const photoPoint = (event) => {
    const rect = photoCanvas.getBoundingClientRect();
    const clamp = (n) => Math.max(0, Math.min(1, n));
    return [
      view.x + clamp((event.clientX - rect.left) / rect.width) * view.width,
      view.y + clamp((event.clientY - rect.top) / rect.height) * view.height,
    ];
  };
  photoCanvas.addEventListener('pointerdown', (event) => {
    if (cropStart || event.button !== 0) return;
    event.preventDefault();
    photoCanvas.setPointerCapture(event.pointerId);
    cropStart = { id: event.pointerId, at: photoPoint(event), before: crop };
  });
  photoCanvas.addEventListener('pointermove', (event) => {
    if (cropStart?.id !== event.pointerId) return;
    const [[x0, y0], [x1, y1]] = [cropStart.at, photoPoint(event)];
    crop = { x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) };
    drawPhoto();
  });
  const endCrop = (event) => {
    if (cropStart?.id !== event.pointerId) return;
    // A tap or a sliver isn't a crop.
    const tooSmall = crop && (crop.width < view.width * 0.02 || crop.height < view.height * 0.01);
    if (event.type === 'pointercancel' || tooSmall) crop = cropStart.before;
    cropStart = null;
    drawPhoto();
    extract();
  };
  photoCanvas.addEventListener('pointerup', endCrop);
  photoCanvas.addEventListener('pointercancel', endCrop);

  // ---------- Dialog buttons ----------

  $('signature-close').addEventListener('click', () => dialog.close());
  $('signature-use').addEventListener('click', () => {
    dialog.close();
    onUse(signature);
    signature = null; // used once: the next visit starts with a new one
  });
  $('signature-save').addEventListener('click', async () => {
    const name = { type: nameInput.value.trim(), draw: 'Drawn signature', photo: 'Uploaded signature' }[tab];
    const entry = { ...signature, id: crypto.randomUUID(), name, nib: getInk().nib, size: getInk().size, look: look.get() };
    for (const part of ['strokes', 'outline']) {
      entry[part] &&= entry[part].map((points) => points.map((p) => p.map((n) => Math.round(n * 100) / 100)));
    }
    const saving = signature;
    $('signature-save').disabled = true;
    try {
      await saved.add(entry);
      isSaved = signature === saving;
    } catch (error) {
      showMessage(`The signature could not be saved. ${error.message}`);
    }
    showSignature();
  });

  // ---------- Saved signatures ----------

  // Kept in the account when signed in, otherwise in this browser.

  const PATH = '/api/signature/signatures';
  const upload = ({ id, name, nib, ...stroke_data }) => request('POST', PATH, { label: name, nib: nib ?? 'gel', stroke_data });

  const saved = {
    async list() {
      if (!getSession()) return load();
      const { signatures } = await request('GET', PATH);
      return signatures.map(({ id, label, nib, stroke_data }) => ({ ...stroke_data, id, name: label, nib }));
    },
    async add(entry) {
      if (getSession()) await upload(entry);
      else store([entry, ...load()]);
    },
    async remove(id) {
      if (getSession()) await request('DELETE', `${PATH}/${id}`);
      else store(load().filter((entry) => entry.id !== id));
    },
  };

  /** Moves signatures saved before signing in; each leaves the browser once the account has it. */
  async function moveToAccount() {
    for (const entry of load().reverse()) {
      await upload(entry);
      store(load().filter(({ id }) => id !== entry.id));
    }
  }

  function load() {
    try {
      const list = JSON.parse(localStorage.getItem(STORAGE_KEY));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function store(list) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    } catch {
      throw new Error('Browser storage is full or blocked.');
    }
  }

  const text = (textContent) => Object.assign(document.createElement('p'), { textContent });

  /** Runs a change to the saved list, then shows the result. */
  async function change(action) {
    try {
      await action();
    } catch (error) {
      showMessage(error.message);
    }
    await showSaved();
  }

  let listing = 0;
  async function showSaved() {
    const id = ++listing;
    const session = getSession();
    let list;
    try {
      list = await saved.list();
    } catch (error) {
      if (id === listing) $('saved-menu').replaceChildren(text(error.message));
      return;
    }
    if (id !== listing) return; // a newer list is on its way
    const rows = list.map((entry) => {
      const use = Object.assign(document.createElement('button'), { className: 'saved-use' });
      use.setAttribute('aria-label', `Place saved signature: ${entry.name}`);
      const picture = Object.assign(document.createElement('canvas'), { width: 440, height: 120 });
      paint(picture, entry, { ...getInk(), ...inkOf(entry) });
      use.append(picture);
      use.addEventListener('click', () => {
        $('saved-menu').hidePopover();
        if (canPlace()) {
          // The pen it was saved with, so it comes out the same every time.
          const { nib, size, look: savedLook } = inkOf(entry);
          setNib(nib);
          if (size) setSize(size);
          if (savedLook) look.set(savedLook);
          onUse(entry);
        } else showMessage('Upload a PDF first, then place your signature.');
      });

      const remove = Object.assign(document.createElement('button'), { textContent: '×', title: 'Delete' });
      remove.setAttribute('aria-label', `Delete saved signature: ${entry.name}`);
      remove.addEventListener('click', () => {
        if (!confirm(`Delete this saved signature for "${entry.name}"?`)) return;
        change(() => saved.remove(entry.id));
      });

      const row = Object.assign(document.createElement('div'), { className: 'saved-row' });
      row.append(use, remove);
      return row;
    });
    if (!rows.length) rows.push(text('No saved signatures yet.'));
    const local = session ? load().length : 0;
    if (local) {
      const move = Object.assign(document.createElement('button'), {
        className: 'saved-move',
        textContent: `Move ${local} from this browser to your account`,
      });
      move.addEventListener('click', () => {
        move.disabled = true;
        change(moveToAccount);
      });
      rows.push(move);
    }
    $('saved-menu').replaceChildren(...rows);
  }

  $('saved-menu').addEventListener('beforetoggle', (event) => {
    if (event.newState !== 'open') return;
    $('saved-menu').replaceChildren(text('Loading…'));
    showSaved();
    const button = $('saved-open').getBoundingClientRect();
    $('saved-menu').style.top = `${button.bottom + 8}px`;
    $('saved-menu').style.left = `${Math.max(12, Math.min(button.left, innerWidth - 332))}px`;
  });

  return {
    /** Shows the open dialog's signature again after the ink changed. */
    repaint: () => dialog.open && showSignature(),
    /** Opens the dialog on 'type', 'draw' or 'photo'. */
    open(next) {
      if (tab !== next) switchTab(next);
      open();
    },
  };
}

/** The ink a signature was saved with; older ones only have a nib. */
const inkOf = ({ nib = 'gel', size, look }) => ({ nib, ...(size && { size }), ...(look && { look }) });

/** Draws a signature centered on a canvas, in the real ink. */
export function paint(canvas, signature, ink) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!signature) return;
  const margin = 24;
  const scale = Math.min(
    (canvas.width - margin * 2) / signature.width,
    (canvas.height - margin * 2) / signature.height,
    4,
  );
  ctx.save();
  ctx.translate((canvas.width - signature.width * scale) / 2, (canvas.height - signature.height * scale) / 2);
  ctx.scale(scale, scale);
  for (const stroke of toInkStrokes(signature, ink)) drawStroke(ctx, stroke);
  ctx.restore();
}

/** Turns a signature into strokes for ink.js, at a position and scale on the page. */
export function toInkStrokes(signature, { color, size, nib, look }, x = 0, y = 0, scale = 1) {
  if (signature.outline) {
    return [{ outline: signature.outline.map((loop) => loop.map((p) => [p[0] * scale + x, p[1] * scale + y])), color }];
  }
  return transformStrokes(signature.strokes, x, y, scale).map((points, i) => ({
    points,
    color,
    nib,
    look,
    // The line thins a little as the signature shrinks, to stay readable.
    size: size * LINE_SCALE * Math.sqrt(scale),
    simulate: signature.simulate?.[i] ?? false, // generated strokes bring their own pressure
  }));
}

/** Turns strokes drawn by hand into a signature that can be placed. */
export const signatureFromStrokes = (strokes) => ({
  ...fitToBox(strokes.map((stroke) => stroke.points)),
  simulate: strokes.map((stroke) => stroke.simulate),
});
