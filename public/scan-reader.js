const assets = '/scan-assets/';

async function openPdf(bytes) {
  const { getDocument, GlobalWorkerOptions } = await import('/scan-assets/pdf.mjs');
  GlobalWorkerOptions.workerSrc = assets + 'pdf.worker.mjs';
  const task = getDocument({ data: bytes.slice(), wasmUrl: assets, isEvalSupported: false, useSystemFonts: true });
  const pdf = await task.promise;
  return {
    async image(number) {
      const page = await pdf.getPage(number);
      const size = page.getViewport({ scale: 1 });
      const scale = Math.min(3, 3000 / Math.max(size.width, size.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      try {
        await page.render({ canvas, viewport }).promise;
        return await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(Error('Не удалось прочитать страницу.')), 'image/png'));
      } finally { canvas.width = canvas.height = 0; page.cleanup(); }
    },
    close: () => task.destroy(),
  };
}

async function openDocx(bytes, items) {
  const { unzipSync } = await import('/scan-assets/zip.mjs');
  const required = new Set(items);
  const images = unzipSync(bytes, { filter: entry => required.has(entry.name) });
  return {
    image(path) {
      if (!images[path]?.length) throw Error('В DOCX отсутствует изображение страницы.');
      return images[path];
    },
    close() {},
  };
}

export async function recognizeScans(bytes, filename, items, progress) {
  progress('Подготавливаем распознавание…');
  const pdf = /\.pdf$/i.test(filename);
  const source = pdf ? await openPdf(bytes) : await openDocx(bytes, items);
  let worker;
  try {
    const { default: Tesseract } = await import('/scan-assets/tesseract.mjs');
    let rejectWorker;
    const failure = new Promise((_, reject) => { rejectWorker = reject; });
    const initializing = Tesseract.createWorker(['rus','eng'], Tesseract.OEM.LSTM_ONLY, {
      workerPath: assets + 'worker.min.js', workerBlobURL: false, corePath: assets, langPath: assets,
      errorHandler: rejectWorker,
    });
    try { worker = await Promise.race([initializing, failure]); }
    catch { throw Error('Не удалось загрузить распознавание текста. Проверьте соединение и выберите файл ещё раз.'); }
    worker.worker.addEventListener('error', () => rejectWorker(Error('Распознавание прервалось.')));
    const texts = [];
    for (const [index, item] of items.entries()) {
      progress('Распознаём ' + (pdf ? 'страницу ' + item : 'изображение ' + (index + 1)) + ' (' + (index + 1) + ' из ' + items.length + ')…');
      try {
        const { data } = await Promise.race([worker.recognize(await source.image(item)), failure]);
        texts.push(data.text.trim());
      } catch {
        throw Error('Не удалось распознать ' + (pdf ? 'страницу ' + item : 'изображение ' + (index + 1)) + '. Проверьте качество и формат скана.');
      }
    }
    return texts;
  } finally { try { await worker?.terminate(); } finally { await source.close(); } }
}
