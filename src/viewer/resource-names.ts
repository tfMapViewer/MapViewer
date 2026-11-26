import type { LocaleCode, ResourceDictionary } from './types.ts';
export { missionEntities, resourceKey } from '../shared/resource-keys.ts';

export const languages: Record<LocaleCode, string> = {
  zh_CN: '简体中文', zh_TW: '繁體中文', en: 'English', de: 'Deutsch', es: 'Español',
  fr: 'Français', it: 'Italiano', ja: '日本語', ko: '한국어', nl: 'Nederlands',
  pl: 'Polski', pt_BR: 'Português (Brasil)', ru: 'Русский',
};

const localeLoaders: Record<LocaleCode, () => Promise<{ default: ResourceDictionary }>> = {
  zh_CN: () => import('./locales/zh_CN.ts'),
  zh_TW: () => import('./locales/zh_TW.ts'),
  en: () => import('./locales/en.ts'),
  de: () => import('./locales/de.ts'),
  es: () => import('./locales/es.ts'),
  fr: () => import('./locales/fr.ts'),
  it: () => import('./locales/it.ts'),
  ja: () => import('./locales/ja.ts'),
  ko: () => import('./locales/ko.ts'),
  nl: () => import('./locales/nl.ts'),
  pl: () => import('./locales/pl.ts'),
  pt_BR: () => import('./locales/pt_BR.ts'),
  ru: () => import('./locales/ru.ts'),
};

export async function loadResourceLanguage(code: string): Promise<ResourceDictionary> {
  if (!Object.hasOwn(localeLoaders, code)) throw new Error('未知语言');
  return (await localeLoaders[code as LocaleCode]()).default;
}

export function labelText(
  dictionary: ResourceDictionary | null | undefined,
  key: string | null | undefined,
  values?: Record<string, string | null | undefined>,
): string | null {
  if (!dictionary || !key) return null;
  let text = Object.hasOwn(dictionary.messages, key) ? dictionary.messages[key] : null;
  if (!text) return null;
  if (values) {
    for (const [name, value] of Object.entries(values)) {
      if (!value) continue;
      text = text.replaceAll('{' + name + '}', value);
    }
  }
  return /\{[^}]+\}/.test(text) ? null : text;
}
