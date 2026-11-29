import { ui } from '../viewer/site-language.ts';
import type { MapSummary, PublicMapRecord } from '../shared/types.ts';

export const $ = <T extends HTMLElement = HTMLElement>(s: string): T => document.querySelector(s) as T;
export const $$ = <T extends HTMLElement = HTMLElement>(s: string): T[] =>
  [...document.querySelectorAll(s)] as T[];

export type ChildNodeInput = Node | string | number | false | null | undefined | ChildNodeInput[];

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, unknown> = {},
  ...kids: ChildNodeInput[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  const flat: (Node | string)[] = [];
  const push = (item: ChildNodeInput): void => {
    if (item == null || item === false) return;
    if (Array.isArray(item)) item.forEach(push);
    else flat.push(typeof item === 'number' ? String(item) : item);
  };
  kids.forEach(push);
  el.append(...flat);
  return el;
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(text: string, duration = 2600): void {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, duration);
}

export const fmtBytes = (n: number): string =>
  n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';

export const locale = document.documentElement.lang;

export const fmtDate = (ms: number | string): string =>
  new Date(ms).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });

const countLabel = (n: number, singular: string, plural: string): string =>
  `${n} ${n === 1 ? singular : plural}`;

export const statLine = (s: MapSummary): string =>
  ui(`${s.cities} 座城市 · ${s.industries} 处产业`, `${countLabel(s.cities, 'city', 'cities')} · ${countLabel(s.industries, 'industry', 'industries')}`)
  + (s.railStations ? ui(` · ${s.railStations} 座火车站`, ` · ${countLabel(s.railStations, 'train station', 'train stations')}`) : '')
  + (s.airports ? ui(` · ${s.airports} 座机场`, ` · ${countLabel(s.airports, 'airport', 'airports')}`) : '');

export interface ApiError extends Error {
  status: number;
}

export interface ApiRequestOptions extends Omit<RequestInit, 'body' | 'headers'> {
  json?: unknown;
  body?: BodyInit | null;
  headers?: Record<string, string>;
}

export async function api<T>(path: string, opts: ApiRequestOptions = {}): Promise<T> {
  const res = await fetch(path, {
    ...opts,
    headers: { ...(opts.json ? { 'Content-Type': 'application/json' } : {}), ...opts.headers },
    body: opts.json ? JSON.stringify(opts.json) : opts.body,
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) {
    throw Object.assign(
      new Error((data as { error?: string } | null)?.error || ui(`请求失败（${res.status}）`, `Request failed (${res.status})`)),
      { status: res.status },
    ) as ApiError;
  }
  return data as T;
}

export interface MineEntry {
  id: string;
  title: string;
  ownerToken: string;
  createdAt: number;
  previewId?: string;
}

// ---- "my maps": owner tokens are kept only in this browser
const MINE = 'tf3.myMaps';
export const mine = {
  all(): MineEntry[] {
    try { return (JSON.parse(localStorage.getItem(MINE) || 'null') as MineEntry[] | null) || []; }
    catch { return []; }
  },
  get(id: string): MineEntry | undefined { return mine.all().find(m => m.id === id); },
  save(list: MineEntry[]): void { localStorage.setItem(MINE, JSON.stringify(list)); },
  add(m: MineEntry): void { mine.save([m, ...mine.all().filter(x => x.id !== m.id)]); },
  remove(id: string): void { mine.save(mine.all().filter(x => x.id !== id)); },
};

export const ownerHeaders = (id: string): Record<string, string> => ({
  Authorization: 'Bearer ' + mine.get(id)?.ownerToken,
});

export function validTitle(input: HTMLInputElement): boolean {
  input.setCustomValidity(input.value.trim() ? '' : ui('请输入地图标题。', 'Enter a map title.'));
  return input.reportValidity();
}

export interface OverlayErrorOptions {
  canChooseSave?: boolean;
  retryLabel?: string;
  reload?: boolean;
}

export function overlay(
  source?: string,
  text?: string | null,
  fraction?: number | null,
  error?: boolean,
  errorOpts?: OverlayErrorOptions,
): void {
  $('#ov-actions').hidden = !error;
  const retry = $('#ov-retry');
  retry.dataset.action = error && errorOpts?.reload ? 'reload' : 'retry';
  if (error) {
    $('#ov-actions [data-open-save]').hidden = errorOpts?.canChooseSave === false;
    retry.textContent = errorOpts?.retryLabel || ui('重试', 'Retry');
  }
  $('#ov-choices').hidden = $('#ov-cancel').hidden = true;
  $('#overlay').hidden = text == null;
  $('#viewer-controls').inert = text != null;
  if (text == null) return;
  const name = $('#ov-source');
  if (source !== undefined && name.textContent !== source) name.textContent = name.title = source;
  $('#ov-text').textContent = text;
  $('.ovbox').classList.toggle('err', !!error);
  const bar = $<HTMLProgressElement>('#ov-bar');
  bar.hidden = !!error;
  if (fraction == null) bar.removeAttribute('value'); else bar.value = fraction;
}

// The first successful vote sets an HttpOnly cookie shared by every card on this page.
let pendingVotes = Promise.resolve();

export function voteButtons(m: PublicMapRecord, onChange?: (m: PublicMapRecord) => void): HTMLElement {
  if (!m.listed) return h('span', { class: 'muted' }, ui('仅链接可见', 'Unlisted'));
  const box = h('span', { class: 'votes' });
  const draw = () => box.replaceChildren(
    h('button', { class: 'vote up' + (m.myVote === 1 ? ' on' : ''), title: ui('赞', 'Upvote'), onclick: () => cast(1) }, '▲ ' + m.up),
    h('button', { class: 'vote down' + (m.myVote === -1 ? ' on' : ''), title: ui('踩', 'Downvote'), onclick: () => cast(-1) }, '▼ ' + m.down),
  );
  function cast(v: 1 | -1): void {
    pendingVotes = pendingVotes.then(async () => {
      const value = m.myVote === v ? 0 : v;
      Object.assign(m, await api<PublicMapRecord>(`/api/maps/${m.id}/vote`, { method: 'POST', json: { value } }));
      draw();
      onChange?.(m);
    }).catch((e: unknown) => {
      toast(e instanceof Error ? e.message : ui('操作失败', 'Action failed'));
    });
  }
  draw();
  return box;
}

export function ownerControls(
  m: PublicMapRecord,
  refresh: () => void,
  navigate: (path: string, replace?: boolean, state?: unknown) => void,
): HTMLButtonElement[] {
  async function patch(changes: { title?: string; author?: string; listed?: boolean }): Promise<boolean> {
    try {
      Object.assign(m, await api<PublicMapRecord>('/api/maps/' + m.id, { method: 'PATCH', json: changes, headers: ownerHeaders(m.id) }));
      refresh();
      toast(ui('已保存', 'Saved'));
      return true;
    } catch (err: unknown) {
      toast(err instanceof Error ? err.message : ui('保存失败', 'Could not save changes'));
      return false;
    }
  }
  return [
    h('button', {
      class: 'btn',
      onclick: () => {
        const form = $<HTMLFormElement>('#edit-map');
        const titleInput = form.elements.namedItem('title') as HTMLInputElement;
        const authorInput = form.elements.namedItem('author') as HTMLInputElement;
        titleInput.setCustomValidity('');
        titleInput.value = m.title;
        authorInput.value = m.author || '';
        form.onsubmit = async (e: SubmitEvent) => {
          e.preventDefault();
          const save = form.querySelector('button') as HTMLButtonElement;
          const cancel = $<HTMLButtonElement>('#cancel-edit');
          if (save.disabled || !validTitle(titleInput)) return;
          save.disabled = cancel.disabled = true;
          save.textContent = ui('正在保存…', 'Saving…');
          try {
            if (await patch({ title: titleInput.value.trim(), author: authorInput.value.trim() })) {
              (form.closest('dialog') as HTMLDialogElement).close();
            }
          } finally {
            save.disabled = cancel.disabled = false;
            save.textContent = ui('保存', 'Save');
          }
        };
        (form.closest('dialog') as HTMLDialogElement).showModal();
      },
    }, ui('编辑', 'Edit')),
    h('button', { class: 'btn', onclick: () => patch({ listed: !m.listed }) }, m.listed ? ui('从社区撤下', 'Unlist') : ui('在社区展示', 'List in community')),
    h('button', {
      class: 'btn danger',
      onclick: async () => {
        if (!confirm(ui(`确定删除“${m.title}”？分享链接将失效，且无法恢复。`, `Delete “${m.title}”? Its share link will stop working. This cannot be undone.`))) return;
        try {
          await api('/api/maps/' + m.id, { method: 'DELETE', headers: ownerHeaders(m.id) });
        } catch (e: unknown) {
          if ((e as ApiError)?.status !== 404) {
            toast(e instanceof Error ? e.message : ui('删除失败', 'Could not delete map'));
            return;
          }
        }
        mine.remove(m.id);
        toast(ui('已删除', 'Map deleted'));
        navigate('/mine');
      },
    }, ui('删除', 'Delete')),
  ];
}
