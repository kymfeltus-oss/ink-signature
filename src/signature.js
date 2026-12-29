import { canSign, fitToBox, generateSignature, STYLES, transformStrokes } from './generator.js';
import { drawStroke } from './ink.js';
import { getSession, request } from './api.js';
import { inkFromPhoto, readPhoto } from './photoSignature.js';

// The "Add signature" dialog and the "Saved" menu.
//
// A signature is { width, height } plus either `strokes` (pen points, with
// `simulate` flags if drawn by hand) or `outline` (traced from a photo). It takes
// the ink color, nib and size chosen when it's placed.

const STORAGE_KEY = 'ink-signature.saved';
// Signatures are smaller than most writing on the page, so they need a finer line.
export const LINE_SCALE = 0.6;

const $ = (id) => document.getElementById(id);

/**
 * getInk() returns { color, size, nib }; setColor and setNib change the toolbar.
 * onUse(signature) starts placing one on the page. canPlace() tells whether a PDF
 * is open, and showMessage(text) reports problems.
 */
export function setUpSignatures({ getInk, setColor, setNib, onUse, canPlace, showMessage }) {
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
    if (tab === 'photo') return photo ? 'No ink found. Try less cleanup or a closer crop.' : 'Choose a photo of your signature on plain paper.';
    return nameInput.value.trim() ? 'Use letters A to Z (accents are left out).' : 'Type a name to see a signature.';
  }

  function refresh() {
    if (tab === 'type') regenerate();
    else extract();
  }

  function showSignature() {
    $('signature-hint').hidden = Boolean(signature);
    $('signature-hint').textContent = hint();
    paint($('signature-preview'), signature, getInk());
    $('signature-again').disabled = !signature;
    $('signature-save').disabled = !signature || isSaved;
    $('signature-save').textContent = isSaved ? 'Saved' : 'Save Signature';
    $('signature-use').disabled = !signature || !canPlace();
    $('signature-use').title = canPlace() ? '' : 'Upload a PDF first';
  }

  $('signature-open').addEventListener('click', () => {
    const { color } = getInk();
    for (const radio of dialog.querySelectorAll('input[name="signature-color"]')) radio.checked = radio.value === color;
    dialog.showModal();
    if (signature) showSignature();
    else refresh();
    if (tab === 'type') nameInput.focus();
  });
  nameInput.addEventListener('input', regenerate);
  $('signature-styles').addEventListener('change', regenerate);
  $('signature-again').addEventListener('click', regenerate);
  $('signature-colors').addEventListener('change', (event) => {
    setColor(event.target.value);
    showSignature();
  });
  $('signature-tabs').addEventListener('change', (event) => {
    tab = event.target.value;
    $('type-tab').hidden = $('signature-again').hidden = tab !== 'type';
    $('photo-tab').hidden = tab !== 'photo';
    refresh();
  });

  // ---------- Photo ----------

  let photo = null;
  let crop = null; // fractions of the photo
  let cropStart = null;
  const photoCanvas = $('photo');

  function extract() {
    signature = photo ? inkFromPhoto(photo, crop, Number($('photo-cleanup').value)) : null;
    isSaved = false;
    showSignature();
  }

  function drawPhoto() {
    const ctx = photoCanvas.getContext('2d');
    const { width, height } = photoCanvas;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(photo, 0, 0, width, height);
    const box = [crop.x * width, crop.y * height, crop.width * width, crop.height * height];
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
    try {
      const next = await readPhoto(file);
      photo?.close();
      photo = next;
    } catch {
      $('photo-error').hidden = false;
      return;
    }
    $('photo-error').hidden = true;
    crop = { x: 0, y: 0, width: 1, height: 1 };
    const scale = Math.min(1, 1180 / photo.width, 700 / photo.height);
    photoCanvas.width = Math.round(photo.width * scale);
    photoCanvas.height = Math.round(photo.height * scale);
    $('photo-tools').hidden = false;
    drawPhoto();
    extract();
  });
  $('photo-cleanup').addEventListener('input', extract);

  const photoPoint = (event) => {
    const rect = photoCanvas.getBoundingClientRect();
    const clamp = (n) => Math.max(0, Math.min(1, n));
    return [clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height)];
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
    if (event.type === 'pointercancel' || crop.width < 0.02 || crop.height < 0.02) crop = cropStart.before;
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
    const name = tab === 'type' ? nameInput.value.trim() : 'Photo signature';
    const entry = { ...signature, id: crypto.randomUUID(), name, nib: getInk().nib };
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
      paint(picture, entry, { ...getInk(), nib: entry.nib ?? 'gel' });
      use.append(picture);
      use.addEventListener('click', () => {
        $('saved-menu').hidePopover();
        if (canPlace()) {
          setNib(entry.nib ?? 'gel'); // the nib it was saved with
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
}

/** Draws a signature centered on a canvas, in the real ink. */
function paint(canvas, signature, ink) {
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
export function toInkStrokes(signature, { color, size, nib }, x = 0, y = 0, scale = 1) {
  if (signature.outline) {
    return [{ outline: signature.outline.map((loop) => loop.map((p) => [p[0] * scale + x, p[1] * scale + y])), color }];
  }
  return transformStrokes(signature.strokes, x, y, scale).map((points, i) => ({
    points,
    color,
    nib,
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
