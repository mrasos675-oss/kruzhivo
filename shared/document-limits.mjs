export const MAX_DOCUMENT_CHARACTERS = 1_000_000;
export function documentLengthError(text) {
  return typeof text !== 'string' || !text.trim() || text.length > MAX_DOCUMENT_CHARACTERS
    ? 'Текст документа: допустимо от 1 до 1 000 000 символов. Текст не обрезан. Размер файла учитывается отдельно.' : '';
}
