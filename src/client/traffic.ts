// One random identifier per browser and Hong Kong calendar day.
type VisitEventType = 'page_view' | 'community_open' | 'shared_open' | 'local_open';
interface VisitEventFields {
  map?: string;
  sourceSha256?: string;
}

let memoryToken = '';
let lastPath = '', countedMap = '';

export function statisticsChoice(): string | undefined {
  return document.cookie.match(/(?:^|;\s*)tf3_stats=(allow|deny)(?:;|$)/)?.[1];
}

export function setStatisticsChoice(allow: boolean): void {
  document.cookie = `tf3_stats=${allow ? 'allow' : 'deny'}; Path=/; Max-Age=15552000; SameSite=Lax`;
  if (!allow) {
    memoryToken = '';
    try { localStorage.removeItem('tf3.daily-visit'); } catch {}
  }
}

function sendEvent(type: VisitEventType, fields?: VisitEventFields): void {
  if (statisticsChoice() !== 'allow') return;
  const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  try {
    const stored = localStorage.getItem('tf3.daily-visit');
    if (stored?.startsWith(day + '/')) memoryToken = stored;
  } catch { /* Storage can be disabled. */ }
  if (!memoryToken.startsWith(day + '/')) {
    const random = crypto.getRandomValues(new Uint8Array(16));
    memoryToken = day + '/' + Array.from(random, b => b.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem('tf3.daily-visit', memoryToken); } catch {}
  }
  fetch('/api/visit', {
    method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ visitor: memoryToken.slice(11), type, ...fields }),
  }).catch(() => {});
}

export function pageVisit(path: string): void {
  if (lastPath === path) return;
  lastPath = path;
  countedMap = '';
  if (path === '/community') sendEvent('community_open');
  else if (['/', '/local', '/mine'].includes(path) || /^\/m\/[a-z0-9]{10}$/i.test(path)) sendEvent('page_view');
}

export function viewedMap(id: string): void {
  if (lastPath === '/m/' + id && countedMap !== id) {
    countedMap = id;
    sendEvent('shared_open', { map: id });
  }
}

export function openedLocalSave(sourceSha256?: string): void {
  sendEvent('local_open', { sourceSha256 });
}
