// Conservative support matrix: unknown models require explicit text extraction.
// Provider references and review procedure: docs/document-transfer.md.
export const transferTitle = mode => mode === 'original' ? 'Передать оригинал' : 'Извлечь текст перед проверкой';
export const openRouterDeepSeek = 'deepseek/deepseek-v4.1-flash';
export function openRouterPdf(connection, fileName) {
  return connection?.provider === 'openrouter' && connection.model === openRouterDeepSeek && /\.pdf$/i.test(fileName || '');
}
export function originalSupport(connection = {}, fileName = '') {
  if(openRouterPdf(connection,fileName))return {supported:true,message:'OpenRouter получит исходный PDF и распознает его для DeepSeek.'};
  const ext = fileName.split('.').at(-1).toLowerCase(), model = connection.model || '';
  const openai = /^(gpt-4o(?:-|$)|gpt-4\.1(?:-|$)|gpt-[56](?:[.-]|$))/.test(model) && !/audio|transcrib|tts|realtime|image|search|codex/.test(model);
  const claude = /^claude-(?:(?:sonnet|opus|haiku)-4|3-5-sonnet)/.test(model);
  const gemini = /^gemini-(?:2\.5|3(?:[.-]|$))/.test(model) && !/image|tts|audio|embedding/.test(model);
  let supported = false;
  if (connection.provider === 'openai' && connection.protocol === 'responses' && openai) supported = ['pdf','doc','docx','rtf','odt'].includes(ext);
  if (connection.provider === 'anthropic' && connection.protocol === 'anthropic' && claude) supported = ext === 'pdf';
  if (connection.provider === 'gemini' && connection.protocol === 'gemini' && gemini) supported = ext === 'pdf';
  if (connection.provider === 'polza' && connection.protocol === 'chat-completions') {
    supported = ext === 'pdf' && ['google/gemini-2.5-flash-lite','openai/gpt-4o'].includes(model);
  }
  return { supported, message: supported ? (ext === 'pdf' ? 'Модель получит исходный PDF с таблицами и оформлением.' : 'Модель получит исходный файл. Провайдер извлекает из этого формата текст; оформление таблиц может потеряться.') : `Передача оригинала ${ext.toUpperCase() || 'этого формата'} для текущей модели не подтверждена. Выберите «Извлечь текст перед проверкой» или поддерживаемую модель и формат.` };
}

export function pdfReading(pages) {
  if (!pages?.length) return '';
  const missing = pages.flatMap((page,index) => page.start === page.end ? [index+1] : []);
  if (!missing.length) return 'Текстовый слой найден на всех страницах ('+pages.length+').';
  if (missing.length === pages.length) return 'Текстовый слой отсутствует на всех страницах ('+pages.length+'). Для анализа нужен оригинал и модель с поддержкой изображений страниц.';
  return 'Смешанный PDF. Страницы без текстового слоя: '+missing.join(', ')+'. Всего страниц: '+pages.length+'.';
}
