const files = {
  'tesseract.mjs': 'tesseract.js/dist/tesseract.esm.min.js',
  'worker.min.js': 'tesseract.js/dist/worker.min.js',
  'tesseract.min.js.LICENSE.txt': 'tesseract.js/dist/tesseract.min.js.LICENSE.txt',
  'worker.min.js.LICENSE.txt': 'tesseract.js/dist/worker.min.js.LICENSE.txt',
  'zip.mjs': 'fflate/esm/browser.js',
  'pdf.mjs': 'pdfjs-dist/legacy/build/pdf.min.mjs',
  'pdf.worker.mjs': 'pdfjs-dist/legacy/build/pdf.worker.min.mjs',
};
for (const name of ['tesseract-core-lstm','tesseract-core-simd-lstm','tesseract-core-relaxedsimd-lstm']) {
  files[name + '.wasm.js'] = 'tesseract.js-core/' + name + '.wasm.js';
}
for (const lang of ['rus','eng']) files[lang + '.traineddata.gz'] = '@tesseract.js-data/' + lang + '/4.0.0_best_int/' + lang + '.traineddata.gz';
for (const name of ['jbig2.wasm','openjpeg.wasm','qcms_bg.wasm','jbig2_nowasm_fallback.js','openjpeg_nowasm_fallback.js']) files[name] = 'pdfjs-dist/wasm/' + name;
export const scanAssets = Object.entries(files).map(([name, dependency]) => ({
  url: '/scan-assets/' + name, dependency,
  type: /\.m?js$/.test(name) ? 'text/javascript' : name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream',
}));
