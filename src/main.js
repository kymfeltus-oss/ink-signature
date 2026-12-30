import { PDFDocument } from 'pdf-lib';
import { credits, setUpAccount } from './account.js';
import { sha256 } from './api.js';
import { drawStroke, NIBS } from './ink.js';
import { buildSignedPdf } from './export.js';
import { createPlacement } from './placement.js';
import { openPdf } from './pdf.js';
import { setUpLook } from './look.js';
import { createPen } from './pen.js';
import { setUpSignatures } from './signature.js';
import { setUpSignPad } from './signPad.js';
import { setUpSite } from './site.js';
import { checkmark, handwrittenDate } from './stamps.js';

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const sheet = $('sheet');
const ink = $('ink');
const inkCtx = ink.getContext('2d');
// Finished strokes, kept as a picture so only the live stroke is redrawn per frame.
const dry = document.createElement('canvas');
const dryCtx = dry.getContext('2d');

const MAX_PAGE_WIDTH = 1100; // CSS pixels
const MAX_CANVAS_PIXELS = 32e6; // keeps very large pages within browser limits

let pdf = null; // the open pdf.js document
let originalBytes = null;
let fileName = '';
let pageNumber = 1;
let viewport = null; // current page at 100%; null while a page is loading
let pages = new Map(); // page number -> { strokes, past, viewport }
let unsaved = false;

// ---------- Messages ----------

let messageTimer;
function showMessage(text, kind = 'error') {
  $('message').className = kind;
  $('message').textContent = text;
  // Shown again each time, so it sits above any open dialog.
  $('message').hidePopover();
  $('message').showPopover();
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => $('message').hidePopover(), 8000);
}

// ---------- Opening a PDF ----------

async function openFile(file) {
  if (unsaved && !confirm('Open another PDF? Ink you have not downloaded will be lost.')) return;

  let bytes, nextPdf;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
    // Check now that the file can be saved later, before anyone signs it.
    await PDFDocument.load(bytes);
    nextPdf = await openPdf(bytes);
  } catch (error) {
    console.error(error);
    showMessage(
      /encrypted/i.test(error.message)
        ? 'This PDF is password-protected or locked against changes. Save an unlocked copy and upload that.'
        : 'This file could not be opened as a PDF.',
    );
    return;
  }

  placement.cancel();
  pdf?.loadingTask.destroy();
  pdf = nextPdf;
  originalBytes = bytes;
  fileName = file.name.replace(/\.pdf$/i, '');
  pages = new Map();
  unsaved = false;
  $('page').replaceChildren(
    ...Array.from({ length: pdf.numPages }, (_, i) => new Option(`Page ${i + 1} of ${pdf.numPages}`, i + 1)),
  );
  site.showDocument();
  await showPage(1);
}

// ---------- Showing a page ----------

let renderId = 0;
let renderTask = null;

async function showPage(number) {
  pen.cancel();
  pageNumber = number;
  viewport = null;
  stage.scrollTop = 0;
  updateToolbar();
  await renderPage();
}

async function renderPage() {
  const id = ++renderId;
  renderTask?.cancel();
  try {
    const page = await pdf.getPage(pageNumber);
    if (id !== renderId) return;

    const base = page.getViewport({ scale: 1 });
    const style = getComputedStyle(stage);
    const room = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const width = Math.max(200, Math.min(room, MAX_PAGE_WIDTH));
    const height = (width * base.height) / base.width;

    // Render at the screen's real pixel density so text is sharp.
    const density = Math.min(devicePixelRatio || 1, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));

    // Draw off screen and swap, so resizing never flashes a blank page.
    const canvas = document.createElement('canvas');
    canvas.id = 'pdf';
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    renderTask = page.render({
      canvas,
      viewport: page.getViewport({ scale: canvas.width / base.width }),
    });
    await renderTask.promise;
    if (id !== renderId) return;

    sheet.style.width = `${width}px`;
    sheet.style.height = `${height}px`;
    $('pdf').replaceWith(canvas);
    ink.width = dry.width = canvas.width;
    ink.height = dry.height = canvas.height;
    sheet.hidden = false;
    viewport = base;
    redrawInk();
    placement.update();
  } catch (error) {
    if (error.name === 'RenderingCancelledException' || id !== renderId) return;
    console.error(error);
    showMessage(`Page ${pageNumber} could not be displayed.`);
  }
}

let resizeTimer;
new ResizeObserver(() => {
  stage.style.setProperty('--toolbar-space', `${$('toolbar').offsetHeight + 32}px`);
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => pdf && stage.clientWidth && renderPage(), 150);
}).observe(stage);

// ---------- Ink ----------

const currentInk = () => pages.get(pageNumber) ?? { strokes: [], past: [] };

// Every change keeps the previous list, so Undo also brings back a cleared page.
function setStrokes(strokes) {
  const { strokes: before, past } = currentInk();
  pages.set(pageNumber, { strokes, past: [...past, before], viewport });
  afterInkChange();
}

function undo() {
  const { past } = currentInk();
  if (!past.length) return;
  pages.set(pageNumber, { strokes: past.at(-1), past: past.slice(0, -1), viewport });
  afterInkChange();
}

function afterInkChange() {
  unsaved = hasInk();
  redrawInk();
  updateToolbar();
}

const hasInk = () => [...pages.values()].some((page) => page.strokes.length);

/** Runs draw() with the canvas set to page units. */
function inPageUnits(ctx, draw) {
  ctx.save();
  ctx.scale(ctx.canvas.width / viewport.width, ctx.canvas.width / viewport.width);
  draw();
  ctx.restore();
}

/** Redraws everything; needed when the finished strokes or the page change. */
function redrawInk() {
  dryCtx.clearRect(0, 0, dry.width, dry.height);
  if (viewport) {
    inPageUnits(dryCtx, () => {
      for (const stroke of currentInk().strokes) drawStroke(dryCtx, stroke, { cache: true });
    });
  }
  drawInk();
}

/** Shows the finished strokes plus whatever is being drawn or placed. */
function drawInk() {
  inkCtx.clearRect(0, 0, ink.width, ink.height);
  if (!viewport) return;
  inkCtx.drawImage(dry, 0, 0);
  inPageUnits(inkCtx, () => {
    for (const stroke of placement.strokes()) drawStroke(inkCtx, stroke, { cache: true });
    if (pen.current()) drawStroke(inkCtx, pen.current());
  });
}

// ---------- Signatures and stamps ----------

const getInk = () => ({
  color: document.querySelector('input[name="color"]:checked').value,
  size: Number($('size').value),
  nib: $('nib').value,
  look: look.get(),
});
const canPlace = () => Boolean(viewport);

$('nib').append(...Object.entries(NIBS).map(([id, { label }]) => new Option(label, id, id === 'gel', id === 'gel')));

const site = setUpSite({ hasDocument: () => Boolean(pdf) });

const setNib = (nib) => ($('nib').value = nib);
const setSize = (size) => ($('size').value = size);

const look = setUpLook({
  getInk,
  setNib,
  setSize,
  onChange: () => {
    if (placement.isActive()) placement.update();
    signatures.repaint();
    signPad.repaint();
  },
  canApply: () => currentInk().strokes.length > 0 && !document.querySelector('#signature-dialog[open]'),
  // Traced shapes have no pen line to change.
  onApply: (ink) => setStrokes(currentInk().strokes.map(({ shapes, ...stroke }) => (stroke.outline ? stroke : { ...stroke, ...ink }))),
});
$('look-open').addEventListener('click', () => look.open(placement.signature()));

const placement = createPlacement({
  sheet,
  stage,
  getViewport: () => viewport,
  getInk,
  onChange: () => {
    updateToolbar();
    drawSoon();
  },
  // Added in one step, so a single Undo removes the whole signature.
  onPlace: (strokes) => setStrokes([...currentInk().strokes, ...strokes]),
});

/** Starts placing a signature, from whichever page it was made on. */
function useSignature(signature) {
  site.showDocument();
  placement.start(signature);
}

const signPad = setUpSignPad({ getInk, canPlace, onUse: useSignature, showMessage });

const signatures = setUpSignatures({
  getInk,
  setColor: (color) => (document.querySelector(`input[name="color"][value="${color}"]`).checked = true),
  setNib,
  setSize,
  look,
  onUse: useSignature,
  draw: signPad.open,
  canPlace,
  showMessage,
});

const stamp = (make) => () => {
  if (canPlace()) placement.start(make());
  else showMessage('Upload a PDF first, then add a stamp.');
};
$('stamp-date').addEventListener('click', stamp(() => handwrittenDate()));
$('stamp-check').addEventListener('click', stamp(() => checkmark()));

// ---------- Drawing on the page ----------

const pen = createPen({
  canvas: ink,
  getWidth: () => viewport?.width ?? 0,
  getInk,
  canDraw: () => !placement.isActive(),
  onChange: drawSoon,
  onStroke: (stroke) => setStrokes([...currentInk().strokes, stroke]),
  onScroll: (dx, dy) => stage.scrollBy(dx, dy),
});

let framePending = false;
function drawSoon() {
  if (framePending) return;
  framePending = true;
  requestAnimationFrame(() => {
    framePending = false;
    drawInk();
  });
}

// ---------- Download ----------

const account = setUpAccount({ showMessage });

const RECEIPTS = {
  free_trial: () => 'Downloaded with your free export.',
  credit_used: (left) => `Downloaded for 1 credit. You have ${credits(left)} left.`,
  already_paid: () => 'Downloaded again at no charge.',
};

async function download() {
  placement.place(); // a signature still being positioned counts too
  showMessage('Quick check: make sure your date and all checkboxes are filled.', 'info');
  const button = $('download');
  button.disabled = true;
  try {
    if (!(await account.signedIn())) return;
    // The PDF is made first, so a file that can't be made is never charged.
    const { bytes, formKept } = await buildSignedPdf({
      originalBytes,
      pdf,
      pages: [...pages].filter(([, page]) => page.strokes.length),
      mode: $('export-mode').value,
    });
    let payment;
    try {
      payment = await account.payForExport(await sha256(originalBytes));
    } catch (error) {
      showMessage(`${error.message} Your ink is still here.`);
      return;
    }
    if (!payment) return;

    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    link.download = `${fileName}-signed.pdf`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    unsaved = false;
    if (formKept) {
      showMessage('The form fields in this PDF could not be flattened. Check that no field covers your ink, or use the Flattened export.');
    } else {
      showMessage(RECEIPTS[payment.reason](payment.remaining_credits), 'info');
    }
  } catch (error) {
    console.error(error);
    showMessage('The signed PDF could not be created. Your ink is still here.');
  } finally {
    updateToolbar();
  }
}

// ---------- Toolbar ----------

function updateToolbar() {
  const { strokes, past } = currentInk();
  $('page').disabled = !pdf;
  $('page').value = pageNumber;
  $('prev').disabled = !pdf || pageNumber <= 1;
  $('next').disabled = !pdf || pageNumber >= pdf.numPages;
  $('undo').disabled = !past.length;
  $('clear').disabled = !strokes.length;
  $('download').disabled = !hasInk() && !placement.isActive();
}

$('file').addEventListener('change', (event) => {
  const [file] = event.target.files;
  if (file) openFile(file);
  event.target.value = ''; // lets the same file be chosen again
});
$('prev').addEventListener('click', () => showPage(pageNumber - 1));
$('next').addEventListener('click', () => showPage(pageNumber + 1));
$('page').addEventListener('change', (event) => showPage(Number(event.target.value)));
$('undo').addEventListener('click', undo);
$('clear').addEventListener('click', () => setStrokes([]));
$('download').addEventListener('click', download);
// Color, nib and size also apply to a signature that is still being positioned.
$('toolbar').addEventListener('input', () => placement.isActive() && placement.update());

// ---------- Buttons on the other pages ----------

$('home-create').addEventListener('click', () => signatures.open('type'));
$('home-upload').addEventListener('click', () => signatures.open('photo'));
$('home-pdf').addEventListener('click', () => $('file').click());
$('plan-free').addEventListener('click', account.create);
for (const button of document.querySelectorAll('[data-buy]')) {
  button.addEventListener('click', () => account.buy(button.dataset.buy));
}

// The payment page comes back to this address in its own tab.
const payment = new URLSearchParams(location.search).get('checkout');
if (payment) {
  history.replaceState(null, '', location.pathname);
  $('notice').hidden = false;
  $('notice').textContent = `${payment === 'success' ? 'Thank you! Your payment went through.' : 'The payment was cancelled and nothing was charged.'} You can close this tab and go back to your document.`;
}

addEventListener('beforeunload', (event) => {
  if (unsaved) event.preventDefault();
});
