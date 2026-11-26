import { pageVisit } from './traffic.ts';
import {
  $,
  $$,
  api,
  fmtDate,
  h,
  mine,
  overlay,
  ownerControls,
  statLine,
  toast,
  voteButtons,
} from './api.ts';
import type { ApiError } from './api.ts';
import type { SaveInput, SaveLoadCallbacks, SaveLoadTask } from './save-loader.ts';
import type { LeaderboardResponse, PublicMapRecord } from '../shared/types.ts';
import type { ViewerController } from '../viewer/viewer-page.ts';

let viewing = 0;
let openRequest = 0;
let viewerModulePromise: Promise<ViewerController> | null = null;
let viewerInstance: ViewerController | null = null;
type SaveLoaderModule = typeof import('./save-loader.ts');
let saveLoaderPromise: Promise<SaveLoaderModule> | null = null;
let saveLoaderModule: SaveLoaderModule | null = null;

function loadSaveLoader(): Promise<SaveLoaderModule> {
  if (saveLoaderModule) return Promise.resolve(saveLoaderModule);
  return (saveLoaderPromise ??= import('./save-loader.ts').then(mod => {
    saveLoaderModule = mod;
    return mod;
  }).catch(err => {
    saveLoaderPromise = null;
    throw err;
  }));
}

function openSave(input: SaveInput, callbacks: SaveLoadCallbacks): SaveLoadTask {
  if (saveLoaderModule) return saveLoaderModule.startSaveWorker(input, callbacks);
  let cancelled = false;
  let task: SaveLoadTask | null = null;
  let pendingChoice: number | null = null;
  void loadSaveLoader()
    .then(mod => {
      if (cancelled) return;
      task = mod.startSaveWorker(input, callbacks);
      if (pendingChoice !== null) {
        task.choose(pendingChoice);
        pendingChoice = null;
      }
    })
    .catch(() => {
      if (!cancelled) {
        overlay(undefined, '加载失败：存档解析组件未能加载，请刷新页面重试。', null, true, chunkFailOpts);
      }
    });
  return {
    choose(index: number): void {
      if (cancelled) return;
      if (task) task.choose(index);
      else pendingChoice = index;
    },
    cancel(): void {
      cancelled = true;
      task?.cancel();
      task = null;
    },
  };
}

function loadViewer(): Promise<ViewerController> {
  if (viewerInstance) return Promise.resolve(viewerInstance);
  return (viewerModulePromise ??= import('../viewer/viewer-page.ts').then(mod => {
    viewerInstance = mod.createViewerController({
      showPage,
      showError,
      navigate,
      route,
      getViewingTicket: () => viewing,
      openSave,
    });
    return viewerInstance;
  }).catch(err => {
    viewerModulePromise = null;
    throw err;
  }));
}

for (const input of $$<HTMLInputElement>('input[name=title]')) {
  input.addEventListener('input', () => input.setCustomValidity(''));
}

$('#ov-retry').onclick = () => {
  if ($('#ov-retry').dataset.action === 'reload') {
    location.reload();
    return;
  }
  if (location.pathname === '/local' && viewerInstance?.retryLocal()) return;
  route();
};
$('#cancel-edit').onclick = () => $<HTMLDialogElement>('#edit-dialog').close();
$('#edit-dialog').addEventListener('cancel', e => {
  if ($<HTMLButtonElement>('#cancel-edit').disabled) e.preventDefault();
});
$('#meta-toggle').onclick = e => {
  const button = e.currentTarget as HTMLButtonElement;
  const expanded = button.getAttribute('aria-expanded') !== 'true';
  button.setAttribute('aria-expanded', String(expanded));
  button.textContent = expanded ? '收起' : '详情';
};

// ---- leaderboard
const boardPageSize = 24;

function card(m: PublicMapRecord, rank?: number): HTMLElement {
  const size = `${m.stats.widthKm}×${m.stats.heightKm} km`;
  const thumb = h('img', { src: `/api/maps/${m.id}/thumb?v=2`, alt: '', loading: 'lazy' });
  return h(
    'article',
    { class: 'card' },
    h(
      'a',
      { class: 'thumb', href: '/m/' + m.id, 'data-link': true, 'aria-label': '查看 ' + m.title },
      thumb,
      rank ? h('span', { class: 'rank' }, '#' + rank) : null,
      h('span', { class: 'size' }, size),
    ),
    h(
      'div',
      { class: 'body' },
      h('h3', {}, h('a', { href: '/m/' + m.id, 'data-link': true }, m.title)),
      h('div', { class: 'muted stats' }, (m.author ? m.author + ' · ' : '') + fmtDate(m.createdAt)),
      h('div', { class: 'stats' }, statLine(m.stats)),
      h('div', { class: 'row' }, voteButtons(m)),
    ),
  );
}

function communityRoute() {
  const query = new URLSearchParams(location.search);
  const requested = query.get('sort');
  const sort = requested === 'hot' || requested === 'top' ? requested : 'new';
  return { page: Number(query.get('page') ?? 1), sort };
}

function communityPath(page: number, sort: string): string {
  const query = new URLSearchParams();
  if (sort !== 'new') query.set('sort', sort);
  if (page > 1) query.set('page', String(page));
  return '/community' + (query.size ? '?' + query : '');
}

let boardObserver: IntersectionObserver | undefined;
function loadBoard(): void {
  const ticket = viewing;
  const { page, sort } = communityRoute();
  const start = (page - 1) * boardPageSize;
  let offset = start, loading = false, finished = false;
  const seen = new Set<string>();
  const board = $('#board'), pages = $('#board-pages'), more = $('#board-more');
  const scroller = $('#community');
  board.replaceChildren();
  pages.replaceChildren();
  if (page > 1) {
    pages.append(h('a', { class: 'btn', href: communityPath(page - 1, sort), 'data-link': true }, '上一页'));
  }
  scroller.scrollTop = 0;
  $$('.tabs button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.sort === sort)));

  async function append(): Promise<void> {
    if (loading || finished || viewing !== ticket) return;
    loading = true;
    boardObserver?.unobserve(more);
    more.hidden = true;
    $('#board-status').hidden = false;
    $('#board-error').hidden = $('#board-empty').hidden = true;
    try {
      const { total, maps } = await api<LeaderboardResponse>(`/api/maps?sort=${sort}&offset=${offset}&limit=${boardPageSize}`);
      if (ticket !== viewing) return;
      if (offset === start && page > 1 && offset >= total) {
        showError('页面不存在', '这个社区地图分页已不存在。');
        return;
      }
      for (const [index, map] of maps.entries()) {
        if (seen.has(map.id)) continue;
        seen.add(map.id);
        board.append(card(map, sort === 'new' ? 0 : offset + index + 1));
      }
      offset += maps.length;
      finished = maps.length === 0 || offset >= total;
      $('#board-empty').hidden = seen.size > 0;
      more.hidden = finished;
      if (!finished) boardObserver?.observe(more);
    } catch {
      if (ticket === viewing) $('#board-error').hidden = false;
    } finally {
      loading = false;
      if (ticket === viewing) $('#board-status').hidden = true;
    }
  }
  more.onclick = append;
  $('#board-retry').onclick = append;
  if ('IntersectionObserver' in window) {
    boardObserver = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting) && !more.hidden) void append();
    }, { root: scroller, rootMargin: '0px 0px 160px 0px' });
  }
  void append();
}

$('.tabs').onkeydown = e => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  const buttons = $$<HTMLButtonElement>('.tabs button'), i = buttons.indexOf(e.target as HTMLButtonElement);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next].focus();
  buttons[next].click();
};
$$<HTMLButtonElement>('.tabs button').forEach(b => {
  b.onclick = () => navigate(communityPath(1, b.dataset.sort || 'new'));
});

async function renderMine(): Promise<void> {
  showPage('mine');
  const list = mine.all(), box = $('#mine-list');
  const ticket = viewing;
  $('#mine-empty').hidden = list.length > 0;
  $('#mine-status').hidden = !list.length;
  const cards = await Promise.all(list.map(async entry => {
    try {
      const m = await api<PublicMapRecord>('/api/maps/' + entry.id);
      const makeCard = (): HTMLElement => {
        const c = card(m);
        c.querySelector('.row')!.append(...ownerControls(m, () => c.replaceWith(makeCard()), navigate));
        return c;
      };
      return makeCard();
    } catch (e: unknown) {
      if ((e as ApiError)?.status === 404) { mine.remove(entry.id); return null; }
      return h('article', { class: 'card' }, h('div', { class: 'body' }, h('h3', {}, entry.title), h('div', { class: 'muted' }, e instanceof Error ? e.message : '加载失败')));
    }
  }));
  if (ticket !== viewing) return;
  $('#mine-status').hidden = true;
  box.replaceChildren(...cards.filter((c): c is HTMLElement => c !== null));
  $('#mine-empty').hidden = box.children.length > 0;
}

// ---- routing
const resumeHosts: Record<string, string> = {
  home: '#home .secondary',
  mine: '#mine .board-head',
  community: '#community .board-head',
};

function showPage(id: string): void {
  if (id === 'community' || id === 'mine') {
    const { page, sort } = communityRoute();
    const sortLabel = sort === 'hot' ? ' · 热门' : sort === 'top' ? ' · 净赞最多' : '';
    const label = id === 'mine' ? '我的发布' : '社区地图' + sortLabel + (page > 1 ? ' · 第' + page + '页' : '');
    document.title = label + ' · 狂热运输3存档查看器';
  }
  const resumeHost = resumeHosts[id];
  const resume = $('#resume-local');
  resume.hidden = !resumeHost || !(viewerInstance?.canResumeLocal() ?? false);
  if (resumeHost) $(resumeHost).after(resume);
  $$('.page').forEach(p => { p.hidden = p.id !== id; });
  for (const link of $$('.top a[data-link]')) {
    if (link.getAttribute('href') === location.pathname) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

function showError(title: string, text: string): void {
  showPage('error');
  $('#error-title').textContent = title;
  $('#error-text').textContent = text;
  document.title = title + ' · 狂热运输3存档查看器';
}

function navigate(path: string, replace = false, state: unknown = null): void {
  history[replace ? 'replaceState' : 'pushState'](state, '', path);
  route();
}

$('#resume-local').onclick = () => {
  viewerInstance?.resumeLocal();
};

function showViewerShell(title: string, source: string, status: string): void {
  showPage('viewer');
  $('#publish').hidden = true;
  $('#share').hidden = true;
  $('#v-actions').replaceChildren();
  $('#v-title').textContent = title;
  $('#v-meta').textContent = '';
  overlay(source, status, null);
}

const chunkFailOpts = { canChooseSave: false, retryLabel: '刷新页面', reload: true } as const;

function openFile(file: File | undefined): void {
  if (!file) return;
  if (!/\.(sav|zip)$/i.test(file.name)) {
    toast('请选择 .sav 存档或含存档的 .zip 文件');
    return;
  }
  const confirmed = Boolean(viewerInstance);
  if (viewerInstance && !viewerInstance.confirmReplaceLocal()) return;
  const request = ++openRequest;
  if (viewerInstance && saveLoaderModule) {
    viewerInstance.startPreview(file, file.name, { confirmed });
    return;
  }
  // Supersede any in-flight route load waiting on the same viewer module promise.
  viewing++;
  showViewerShell(file.name, file.name, '正在准备地图查看器');
  Promise.all([loadViewer(), loadSaveLoader()])
    .then(([viewer]) => {
      if (request !== openRequest) return;
      viewer.startPreview(file, file.name, { confirmed });
    })
    .catch(() => {
      if (request !== openRequest) return;
      const text = viewerInstance
        ? '加载失败：存档解析组件未能加载，请刷新页面重试。'
        : '加载失败：查看器组件未能加载，请刷新页面重试。';
      overlay(file.name, text, null, true, chunkFailOpts);
    });
}

let documentRoute = location.pathname + location.search;
function route(): void {
  boardObserver?.disconnect();
  if (location.pathname + location.search !== documentRoute) {
    document.querySelectorAll('link[rel="canonical"], meta[name="description"], meta[property^="og:"]').forEach(node => node.remove());
    delete $('main').dataset.status;
    documentRoute = location.pathname + location.search;
  }
  const path = location.pathname;
  pageVisit(path);
  document.title = '狂热运输3存档查看器';
  openRequest++;
  const ticket = ++viewing;
  viewerInstance?.onRouteChange(path);
  $('#meta-toggle').textContent = '详情';
  $('#meta-toggle').setAttribute('aria-expanded', 'false');
  saveHelp.open = false;
  let m: RegExpMatchArray | null;
  if (path === '/') showPage('home');
  else if (path === '/community') {
    const { page } = communityRoute();
    if ($('main').dataset.status === '404' || !Number.isSafeInteger(page) || page < 1) {
      showError('页面不存在', '请检查社区地图分页地址。');
    } else {
      showPage('community');
      loadBoard();
    }
  }
  else if (path === '/mine') renderMine();
  else if (path === '/local') {
    if (viewerInstance) {
      viewerInstance.renderLocal();
    } else {
      showViewerShell('本地预览', '本地预览', '正在准备地图查看器');
      loadViewer()
        .then(viewer => { if (ticket === viewing) viewer.renderLocal(); })
        .catch(() => {
          if (ticket === viewing) overlay('本地预览', '加载失败：查看器组件未能加载，请刷新页面重试。', null, true, chunkFailOpts);
        });
    }
  } else if ((m = path.match(/^\/m\/([A-Za-z0-9]+)$/))) {
    const id = m[1];
    showViewerShell('正在加载…', '分享地图', '正在获取地图信息');
    // Start metadata fetch and viewer bundle load concurrently to eliminate waterfall latency.
    const metaPromise = api<PublicMapRecord>('/api/maps/' + id);
    metaPromise.catch(() => {});
    loadViewer()
      .then(viewer => { if (ticket === viewing) viewer.renderShared(id, ticket, metaPromise); })
      .catch(() => {
        if (ticket === viewing) overlay('分享地图', '加载失败：查看器组件未能加载，请刷新页面重试。', null, true, chunkFailOpts);
      });
  } else {
    showError('页面不存在', '请检查链接是否完整。');
  }
}

document.addEventListener('click', e => {
  const a = (e.target as Element | null)?.closest('a[data-link]') as HTMLAnchorElement | null;
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  navigate(a.pathname + a.search + a.hash);
});
window.addEventListener('popstate', route);

for (const input of $$<HTMLInputElement>('[data-file]')) {
  input.onchange = e => {
    const el = e.target as HTMLInputElement;
    openFile(el.files?.[0]);
    el.value = '';
  };
}

const saveHelp = $<HTMLDetailsElement>('#save-help');
document.addEventListener('click', e => {
  if (!(e.target as Element | null)?.closest('#save-help')) saveHelp.open = false;
});
saveHelp.onkeydown = e => {
  if (e.key === 'Escape' && saveHelp.open) {
    saveHelp.open = false;
    $('#save-help summary').focus();
  }
};

for (const button of $$('[data-open-save]')) {
  button.onclick = () => $<HTMLInputElement>('[data-file]').click();
}

const coverDrop = (): boolean => viewerInstance?.isCoverDropTarget() ?? false;
const endDrag = (): void => document.body.classList.remove('dragging');
window.addEventListener('blur', endDrag);
document.addEventListener('dragend', endDrag);
document.addEventListener('dragover', e => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  $('.drag-veil').textContent = coverDrop() ? '松开即可设为地图封面' : '松开即可打开存档';
  document.body.classList.add('dragging');
});
document.addEventListener('dragleave', e => { if (!e.relatedTarget) endDrag(); });
document.addEventListener('drop', e => {
  endDrag();
  if (!e.dataTransfer?.files.length) return;
  e.preventDefault();
  if (coverDrop()) viewerInstance?.handleCoverDrop(e.dataTransfer.files[0]);
  else openFile(e.dataTransfer.files[0]);
});

route();
