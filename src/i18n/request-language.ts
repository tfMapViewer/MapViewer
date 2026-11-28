export function siteLanguageResolver(config = '') {
  const englishHosts = new Set(config.toLowerCase().split(',').map(host => host.trim()).filter(Boolean));
  return function englishRequest(req: { headers: { cookie?: string; host?: string } }): boolean {
    const selected = /(?:^|;\s*)tf3_lang=(en|zh-CN)(?:;|$)/.exec(req.headers.cookie || '');
    if (selected) return selected[1] === 'en';
    return englishHosts.has((req.headers.host || '').toLowerCase().replace(/:\d+$/, '').replace(/\.$/, ''));
  };
}
