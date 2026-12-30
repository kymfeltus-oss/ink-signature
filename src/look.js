import { LOOKS, NIBS } from './ink.js';
import { generateSignature } from './generator.js';
import { paint } from './signature.js';

// The "Ink look" dialog: how wet, varied, soaked-in and dark the ink is, with a live
// preview. The choice is remembered in this browser and saved with each signature.

const STORAGE_KEY = 'ink-signature.look';
const PARTS = ['wet', 'vary', 'bleed', 'dark'];
// Prints about as wide as a real gel pen, once a signature is at its usual size.
const RECOMMENDED = { nib: 'gel', size: 2.5, look: LOOKS.fresh };
const $ = (id) => document.getElementById(id);

/**
 * getInk() returns { color, size, nib, look }; setNib and setSize change the toolbar.
 * onChange() runs after every change. canApply() tells whether the page has ink that
 * onApply({ nib, look }) can change.
 */
export function setUpLook({ getInk, setNib, setSize, onChange, canApply, onApply }) {
  const dialog = $('look-dialog');
  let look = load();
  let sample = null; // the signature in the preview

  $('look-nib').append(...Object.entries(NIBS).map(([id, { label }]) => new Option(label, id)));
  $('look-presets').append(
    ...Object.entries(LOOKS).map(([id, { label }]) => Object.assign(document.createElement('button'), { value: id, textContent: label })),
  );

  function load() {
    try {
      return clean(JSON.parse(localStorage.getItem(STORAGE_KEY)));
    } catch {
      return clean(null);
    }
  }

  function set(next) {
    look = clean(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(look));
    } catch {
      // Storage is blocked: the look lasts until the page closes.
    }
    onChange();
    if (dialog.open) show();
  }

  function show() {
    const { nib, size } = getInk();
    $('look-nib').value = nib;
    $('look-size').value = size;
    $('look-size-number').textContent = size;
    for (const part of PARTS) $(`look-${part}`).value = look[part];
    for (const button of $('look-presets').children) {
      button.setAttribute('aria-pressed', String(PARTS.every((part) => LOOKS[button.value][part] === look[part])));
    }
    $('look-apply').hidden = !canApply();
    paint($('look-preview'), sample, getInk());
  }

  $('look-presets').addEventListener('click', (event) => {
    const preset = LOOKS[event.target.closest('button')?.value];
    if (preset) set(preset);
  });
  for (const part of PARTS) {
    $(`look-${part}`).addEventListener('input', (event) => set({ ...look, [part]: Number(event.target.value) }));
  }
  $('look-nib').addEventListener('change', (event) => {
    setNib(event.target.value);
    onChange();
    show();
  });
  $('look-size').addEventListener('input', (event) => {
    setSize(event.target.value);
    onChange();
    show();
  });
  $('look-apply').addEventListener('click', () => {
    onApply({ nib: getInk().nib, look });
    dialog.close();
  });
  // ---------- Tips ----------

  const tips = $('tips-dialog');
  for (const button of document.querySelectorAll('.tips-open')) button.addEventListener('click', () => tips.showModal());
  $('tips-close').addEventListener('click', () => tips.close());
  $('tips-recommended').addEventListener('click', () => {
    setNib(RECOMMENDED.nib);
    setSize(RECOMMENDED.size);
    set(RECOMMENDED.look);
    tips.close();
  });

  for (const id of ['look-close', 'look-done']) $(id).addEventListener('click', () => dialog.close());

  return {
    get: () => look,
    /** Uses the look a signature was saved with. */
    set,
    /** Opens the dialog with this signature in the preview, or a sample. */
    open(signature) {
      sample = signature ?? generateSignature('Your Name', 'executive');
      dialog.showModal();
      show();
    },
  };
}

/** A complete look, whatever was stored. */
function clean(look) {
  const part = (name) => {
    const value = look?.[name];
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : LOOKS.natural[name];
  };
  return Object.fromEntries(PARTS.map((name) => [name, part(name)]));
}
