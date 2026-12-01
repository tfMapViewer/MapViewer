export function renderSiteContact(html: string, operator = '', email = ''): string {
  const escapeText = (value: string) => value.replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]!);
  const contact: string[] = [];
  if (operator.trim()) contact.push(escapeText(operator.trim()));
  if (/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(email)) {
    contact.push(`<a href="mailto:${escapeText(email)}">${escapeText(email)}</a>`);
  }
  return html.replace('<!-- site-contact -->', () => contact.length ? `<p>${contact.join(' · ')}</p>` : '');
}
