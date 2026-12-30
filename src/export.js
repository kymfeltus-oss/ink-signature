import {
  BlendMode, concatTransformationMatrix, drawObject, PDFDocument, PDFName, popGraphicsState, pushGraphicsState, rgb,
} from 'pdf-lib';
import { drawStroke, strokeLayers } from './ink.js';

const FLAT_DPI = 300;
const MAX_FLAT_PIXELS = 24e6; // keeps very large pages within browser memory
const hexToRgb = (hex) => rgb(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255));

/**
 * Adds the ink to the original PDF. `pages` is a list of
 * [page number, { strokes, viewport }] and `pdf` is the open pdf.js document.
 *
 * mode 'vector' adds the ink as vector shapes: existing text and images are
 * untouched and the ink is sharp at any zoom. mode 'flat' replaces each signed
 * page with one high-resolution picture of the page and ink, so nothing on it can
 * be moved or edited.
 *
 * Returns { bytes, formKept }; formKept is true if form fields could not be
 * flattened and might cover the ink.
 */
export async function buildSignedPdf({ originalBytes, pdf, pages, mode }) {
  const { doc, formKept } = await loadFlattened(originalBytes);
  for (const [number, { strokes, viewport }] of pages) {
    const page = doc.getPage(number - 1);
    if (mode === 'flat') await replaceWithPicture(doc, page, await pdf.getPage(number), strokes, viewport);
    else drawVectorInk(page, strokes, viewport);
  }
  return { bytes: await doc.save({ updateFieldAppearances: false }), formKept: formKept && mode !== 'flat' };
}

/** Opens the PDF with form fields turned into page content, so ink goes on top. */
async function loadFlattened(bytes) {
  const doc = await PDFDocument.load(bytes);
  if (!doc.catalog.getAcroForm()) return { doc, formKept: false };
  try {
    doc.getForm().flatten();
    return { doc, formKept: false };
  } catch (error) {
    console.warn('Form fields could not be flattened', error);
    // Start over: the failed attempt may have changed some fields already.
    return { doc: await PDFDocument.load(bytes), formKept: true };
  }
}

function drawVectorInk(page, strokes, viewport) {
  // The pdf.js viewport accounts for page rotation and cropping. pdf-lib flips
  // the y axis of SVG paths, hence the minus sign.
  const toPdf = ([x, y]) => {
    const [px, py] = viewport.convertToPdfPoint(x, y);
    return [px, -py];
  };
  for (const stroke of strokes) {
    for (const { path, opacity, blend } of strokeLayers(stroke, toPdf)) {
      page.drawSvgPath(path, {
        x: 0,
        y: 0,
        color: hexToRgb(stroke.color),
        borderWidth: 0,
        opacity,
        blendMode: blend === 'multiply' ? BlendMode.Multiply : BlendMode.Darken,
      });
    }
  }
}

/** Swaps the page's content for a picture, keeping its size, rotation and cropping. */
async function replaceWithPicture(doc, page, source, strokes, viewport) {
  const scale = Math.min(FLAT_DPI / 72, Math.sqrt(MAX_FLAT_PIXELS / (viewport.width * viewport.height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width * scale);
  canvas.height = Math.round(viewport.height * scale);
  await source.render({ canvas, viewport: source.getViewport({ scale }), intent: 'print' }).promise;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(canvas.width / viewport.width, 0, 0, canvas.height / viewport.height, 0, 0);
  for (const stroke of strokes) drawStroke(ctx, stroke);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
  const image = await doc.embedJpg(await blob.arrayBuffer());
  canvas.width = canvas.height = 0; // free the memory now, not at garbage collection

  // An image fills the unit square; map its corners to the visible page corners.
  const [left, bottom] = viewport.convertToPdfPoint(0, viewport.height);
  const [rightX, rightY] = viewport.convertToPdfPoint(viewport.width, viewport.height);
  const [topX, topY] = viewport.convertToPdfPoint(0, 0);
  const content = doc.context.contentStream([
    pushGraphicsState(),
    concatTransformationMatrix(rightX - left, rightY - bottom, topX - left, topY - bottom, left, bottom),
    drawObject('Page'),
    popGraphicsState(),
  ]);
  page.node.delete(PDFName.of('Annots'));
  page.node.set(PDFName.of('Contents'), doc.context.register(content));
  page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Page: image.ref } }));
}
