type HeaderSource = Headers | { cookie?: string; host?: string };

function readHeader(headers: HeaderSource, name: 'cookie' | 'host'): string {
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name) || '';
  }
  return (headers as { cookie?: string; host?: string })[name] || '';
}

function hostFromRequest(req: { headers: HeaderSource; url?: string }): string {
  const headerHost = readHeader(req.headers, 'host');
  if (headerHost) return headerHost;
  if (req.url && /^https?:\/\//i.test(req.url)) {
    try { return new URL(req.url).host; } catch { return ''; }
  }
  return '';
}

export function siteLanguageResolver(config = '', options: { defaultEnglish?: boolean } = {}) {
  const englishHosts = new Set(config.toLowerCase().split(',').map(host => host.trim()).filter(Boolean));
  const defaultEnglish = !!options.defaultEnglish;
  return function englishRequest(req: { headers: HeaderSource; url?: string }): boolean {
    const selected = /(?:^|;\s*)tf3_lang=(en|zh-CN)(?:;|$)/.exec(readHeader(req.headers, 'cookie'));
    if (selected) return selected[1] === 'en';
    if (defaultEnglish) return true;
    return englishHosts.has(hostFromRequest(req).toLowerCase().replace(/:\d+$/, '').replace(/\.$/, ''));
  };
}
