export function renderKofiLink(shell: string, enabled: boolean, english: boolean, handle = ''): string {
  const label = english ? 'Like it? Support with a coffee' : '喜欢的话，请我喝杯咖啡吧';
  const title = english ? 'Buy me a coffee on Ko-fi' : '在 Ko-fi 请我喝杯咖啡';
  const description = english
    ? "Hi, I'm a solo developer and a fellow Transport Fever player. I pay for the servers and tokens myself. Your support lets me keep improving the site and adding features."
    : '你好，我是一名独立开发者，也是《狂热运输》玩家。网站服务器和开发 token 都由我自己承担。您的支持能让我持续更新，加入更多功能。';
  const link = enabled && /^[a-z0-9_-]+$/i.test(handle) ? `<a class="btn kofi-link" href="https://ko-fi.com/${handle}" target="_blank" rel="noopener noreferrer" aria-label="${title}" aria-describedby="kofi-tooltip">
    <svg class="coffee-cup" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z" fill="#f0b46a" stroke="#f0b46a"/><path d="M17 11h1.5a2.5 2.5 0 0 1 0 5H17"/><path d="M8 3c-.7 1 .7 2 0 3M12 3c-.7 1 .7 2 0 3"/></svg><span class="kofi-label">${label}</span>
    <span id="kofi-tooltip" role="tooltip">${description}</span>
  </a>` : '';
  return shell.replace('<!-- kofi-link -->', link);
}
