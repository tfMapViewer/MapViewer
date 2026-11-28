// The server selects the document language before any client module executes.
export const englishSite = typeof document !== 'undefined' && document.documentElement.lang === 'en';
export function ui(chinese: string, english: string): string {
  return englishSite ? english : chinese;
}
