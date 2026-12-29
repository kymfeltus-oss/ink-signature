import { cpSync } from 'node:fs';
import { defineConfig } from 'vite';

// pdf.js loads these at runtime: character maps and fonts for PDFs that don't
// embed their own, and image decoders used by many scanned documents.
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  cpSync(`node_modules/pdfjs-dist/${dir}`, `public/pdfjs/${dir}`, { recursive: true });
}

export default defineConfig({
  base: './',
  server: { port: 5180, strictPort: true },
  build: { chunkSizeWarningLimit: 1500 },
});
