import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
const asset = (dir) => new URL(`pdfjs/${dir}/`, document.baseURI).href;

/** Opens a PDF for display. The bytes stay usable by the caller. */
export const openPdf = (bytes) =>
  pdfjs.getDocument({
    data: bytes.slice(), // pdf.js takes ownership of its buffer
    cMapUrl: asset('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: asset('standard_fonts'),
    wasmUrl: asset('wasm'),
    iccUrl: asset('iccs'),
  }).promise;
