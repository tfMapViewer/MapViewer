import { openedLocalSave, pageVisit, viewedMap } from '../client/traffic.ts';
import {
  $,
  $$,
  api,
  fmtBytes,
  fmtDate,
  h,
  locale,
  mine,
  overlay,
  ownerControls,
  statLine,
  toast,
  validTitle,
  voteButtons,
} from '../client/api.ts';
import type { ApiError } from '../client/api.ts';
import type { SaveInput, SaveLoadCallbacks, SaveLoadTask } from '../client/save-loader.ts';
import { photoCover } from './map-cover.ts';
import { readSnapshot } from '../shared/local-preview.ts';
import { loadCatalog } from './assets.ts';
import { menuAssets, infrastructureLabel } from './infrastructure.ts';
import { climates } from './climates.ts';
import { loadResourceLanguage } from './resource-names.ts';
import { MapView, facilityKind, normalizeAngle, wholeMapSize } from './map-view.ts';
import type { MapFraming, MapPoint, MarkerDisplayMode } from './map-view.ts';
import { decodeMap, encodeMap, summarize, PAYLOAD_FORMAT } from '../shared/mapdata.ts';
import type {
  MapData,
  MapSnapshot,
  PublicMapRecord,
  PublishedMapRecord,
} from '../shared/types.ts';
import type { ResourceDictionary } from './types.ts';

declare global {
  interface Window {
    __tf3EnableBench?: boolean;
    __tf3Viewer?: {
      view: MapView;
      MapView: typeof MapView;
      decodeMap: typeof decodeMap;
    };
  }
}

export interface ViewerHost {
  showPage(id: string): void;
  showError(title: string, text: string): void;
  navigate(path: string, replace?: boolean, state?: unknown): void;
  route(): void;
  getViewingTicket(): number;
  openSave(input: SaveInput, callbacks: SaveLoadCallbacks): SaveLoadTask;
}

export interface ViewerController {
  confirmReplaceLocal(): boolean;
  startPreview(input: SaveInput, name: string, options?: { confirmed?: boolean }): void;
  renderLocal(): void;
  renderShared(id: string, ticket: number, metaPromise: Promise<PublicMapRecord>): Promise<void>;
  onRouteChange(path: string): void;
  canResumeLocal(): boolean;
  resumeLocal(): void;
  retryLocal(): boolean;
  isCoverDropTarget(): boolean;
  handleCoverDrop(file: File): void;
}

interface LocalDraftState {
  angle?: number;
  turns?: number; // Earlier local drafts stored quarter turns.
  camera: MapFraming | [number, number, number];
  title: string;
  author: string;
  listed: boolean;
  coverSource: string;
}

interface LocalHistoryState {
  id: string;
  name?: string;
  modhubUrl?: string;
  snapshot?: MapSnapshot;
  payload?: Blob;
  uploadCover?: Blob | null;
}

interface CancelTarget {
  back: boolean;
  path: string;
  entry: unknown;
  preview: LocalSession | null;
}

interface LocalSession {
  id: string;
  input: SaveInput | null;
  name: string;
  remote: boolean;
  cancelTarget: CancelTarget | null;
  map: MapData | null;
  published: PublishedMapRecord | null;
  status: [string, number | null, boolean?];
  choices?: string[] | null;
  snapshot?: MapSnapshot | null;
  payload?: Blob;
  uploadCover?: Blob | null;
  saved?: boolean;
  draft?: LocalDraftState;
  publishing?: boolean;
}

export function createViewerController(host: ViewerHost): ViewerController {
  const layerBox = (k: string): HTMLInputElement => $<HTMLInputElement>('input[data-layer=' + k + ']');
  let sharedMapId: string | null = null;
  let cameraTimer: ReturnType<typeof setTimeout> | undefined;
  let infoTimer: ReturnType<typeof setTimeout> | undefined;
  const markerModes: Record<string, MarkerDisplayMode> = {};

  for (const select of $$<HTMLSelectElement>('[data-markers]')) {
    for (const [label, value] of [['放大后显示', 'auto'], ['总览显示图标', 'overview'], ['隐藏', 'hidden']] as const) {
      select.add(new Option(label, value));
    }
    const key = select.dataset.markers!;
    markerModes[key] = select.value as MarkerDisplayMode;
    select.onchange = () => {
      markerModes[key] = select.value as MarkerDisplayMode;
      view.draw();
    };
  }

  const dictionaryReady: Promise<ResourceDictionary | null> = loadResourceLanguage(locale.replace('-', '_')).catch(() => {
    toast('地图译名加载失败，可刷新页面重试');
    return null;
  });

  const view = new MapView($<HTMLCanvasElement>('#map'), {
    isEnabled: k => layerBox(k).checked,
    markerModes,
    industryFilter: () => $<HTMLSelectElement>('#industryKind').value,
    onInfo: p => showInfo(p),
    onCameraChange: reason => {
      if (reason === 'animation') {
        $('#north-arrow').style.transform = `rotate(${view.angle}deg)`;
        return;
      }
      const orientationChanged = updateOrientation();
      if (location.pathname === '/local') {
        rememberLocalView();
        if ($<HTMLDetailsElement>('#publish').open && (coverSource.value === 'view' || (orientationChanged && coverSource.value === 'whole')) && !local?.publishing) {
          clearCover();
          publishButton.disabled = true;
          coverTimer = setTimeout(() => { void prepareCover(); }, 150);
        }
      } else if (sharedMapId && location.pathname === '/m/' + sharedMapId) {
        clearTimeout(cameraTimer);
        if (reason === 'resize') updateViewLink();
        else cameraTimer = setTimeout(updateViewLink, 120);
      }
    },
    onZoom: (zoom, interval) => {
      $('#contour-key').textContent = `相对水面 · 等高距 ${interval} 米 · 每 ${interval * 5} 米加粗`;
      const maxMetres = 90 / zoom;
      const unit = 10 ** Math.floor(Math.log10(maxMetres));
      const metres = ([5, 2, 1].find(n => n * unit <= maxMetres) || 1) * unit;
      const line = h('span', { 'aria-hidden': 'true' });
      line.style.width = metres * zoom + 'px';
      $('#map-scale').replaceChildren(metres >= 1000 ? `${metres / 1000} km` : `${metres} m`, line);
    },
  });

  void dictionaryReady.then(dictionary => {
    if (dictionary) view.setDictionary(dictionary);
  });

  if (window.__tf3EnableBench === true) {
    window.__tf3Viewer = { view, MapView, decodeMap };
  }

  function showInfo(p: MapPoint | null): void {
    const info = $('#info');
    clearTimeout(infoTimer);
    if (!p) { info.textContent = ''; return; }
    const coordinates = `坐标 (${Math.round(p.x)}, ${Math.round(p.y)}) 米`;
    if (p.depth != null) {
      info.textContent = `水深约 ${p.depth.toFixed(1)} 米 · ${coordinates}`;
      return;
    }
    const kind = p.city ? '城市' + (p.buildings ? ` · ${p.buildings} 栋建筑` : '') : facilityKind(p);
    info.textContent = [...new Set([p.name, p.missionName, p.typeName, kind, coordinates].filter(Boolean))].join(' · ');
  }

  const climateSelect = $<HTMLSelectElement>('#climate');
  for (const [id, { label }] of Object.entries(climates)) climateSelect.add(new Option(label, id));
  climateSelect.value = view.climate;
  climateSelect.onchange = e => { view.setClimate((e.target as HTMLSelectElement).value); updateTerrainKeys(); };
  $<HTMLSelectElement>('#industry-style').onchange = e => view.setIndustryStyle((e.target as HTMLSelectElement).value);

  const exportForm = $<HTMLFormElement>('#export-form');
  const exportArea = () => exportForm.elements.namedItem('area') as HTMLSelectElement;
  const exportMetresPerPixel = () => exportForm.elements.namedItem('metresPerPixel') as HTMLSelectElement;
  const exportFormat = () => exportForm.elements.namedItem('format') as HTMLSelectElement;
  exportForm.onchange = () => {
    $('#export-resolution').hidden = exportArea().value !== 'whole';
  };
  exportForm.onsubmit = async event => {
    event.preventDefault();
    if (!view.map) return;
    view.stopCameraMotion();
    const button = (event.submitter || exportForm.querySelector('button')) as HTMLButtonElement;
    if (exportForm.getAttribute('aria-busy') === 'true') return;
    exportForm.setAttribute('aria-busy', 'true');
    const buttons = [...exportForm.querySelectorAll('button')];
    buttons.forEach(b => { b.disabled = true; });
    const caption = button.textContent;
    const whole = exportArea().value === 'whole', resolution = Number(exportMetresPerPixel().value);
    button.textContent = '正在导出…';
    const format = button.value || exportFormat().value;
    const name = ($('#v-title').textContent || '').replace(/\.sav$/i, '').replace(/[\/:*?"<>|\\]/g, '_').trim() || '狂热运输3地图';
    try {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const blob = await view.exportImage(format, whole, resolution);
      const url = URL.createObjectURL(blob);
      const link = h('a', { href: url, download: name + '.' + format });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      $<HTMLDetailsElement>('#export').open = false;
    } catch (err: unknown) {
      toast((err instanceof Error && err.message) || '图片导出失败，请重试。');
    } finally {
      button.textContent = caption;
      buttons.forEach(b => { b.disabled = false; });
      exportForm.removeAttribute('aria-busy');
    }
  };

  let displayedAngle = -1;
  function updateOrientation(force = false): boolean {
    if (!view.map) return false;
    $('#north-arrow').style.transform = `rotate(${view.angle}deg)`;
    if (!force && displayedAngle === view.angle) return false;
    displayedAngle = view.angle;
    for (const option of exportMetresPerPixel().options) {
      const { width, height } = wholeMapSize(view.map!.terrain, Number(option.value), view.angle);
      option.textContent = option.value + ' 米/像素 · ' + width + ' × ' + height;
    }
    return true;
  }
  $('#rotate').onclick = () => view.rotateCamera();
  $('#north').onclick = () => view.rotateCamera(true);
  $('#fill').onclick = () => view.fit('cover', true);
  $('#fit').onclick = () => view.fit('contain', true);
  const zoomTools = $('.zoom-tools');
  new ResizeObserver(() => {
    $('#viewer-controls').style.setProperty('--zoom-tools-width', zoomTools.offsetWidth + 'px');
  }).observe(zoomTools);
  $('#plus').onclick = () => view.zoomByButton(1.6);
  $('#minus').onclick = () => view.zoomByButton(1 / 1.6);
  $$<HTMLInputElement>('[data-layer]').forEach(a => { a.onchange = () => view.draw(); });
  layerBox('annotations').onchange = () => {
    $<HTMLFieldSetElement>('#marker-options').disabled = !layerBox('annotations').checked;
    view.draw();
  };
  layerBox('depth').onchange = () => {
    view.refreshTerrain(); updateTerrainKeys(); view.draw();
    showInfo(null);
  };

  function paintKey(key: HTMLElement, title: string, stops: [number, string][]): void {
    key.replaceChildren(h('span', {}, title), ...stops.map(([metres, color], i) => {
      const swatch = h('i', { 'aria-hidden': 'true' });
      swatch.style.backgroundColor = color;
      return h('span', {}, swatch, metres + (i === stops.length - 1 ? '+ 米' : ' 米'));
    }));
  }

  function updateTerrainKeys(): void {
    if (!view.map) return;
    paintKey($('#elevation-key'), '陆地 · 高出水面', view.elevation.stops);
    const key = $('#depth-key'), input = layerBox('depth');
    input.disabled = !view.map.terrain.depthDm;
    key.hidden = !input.disabled && !view.bathymetry;
    if (input.disabled) key.textContent = '此地图未保存水深数据';
    else if (view.bathymetry) paintKey(key, '水深', view.bathymetry.stops);
  }

  const industryKindSelect = $<HTMLSelectElement>('#industryKind');
  industryKindSelect.onchange = () => { if (industryKindSelect.value) layerBox('industry').checked = true; view.draw(); };

  const placesSelect = $<HTMLSelectElement>('#places');
  placesSelect.onchange = () => {
    if (!placesSelect.value) return;
    const p = view.points[+placesSelect.value];
    if (!p) return;
    if (p.industry) {
      industryKindSelect.value = '';
      layerBox('industry').checked = true;
    } else if (!p.city) {
      const layer = p.landmark ? 'landmarks' : p.warehouse ? 'infra' : 'fac';
      layerBox(layer).checked = true;
    }
    view.focus(p); showInfo(p);
    placesSelect.selectedIndex = 0;
  };

  const popovers = $$<HTMLDetailsElement>('.map-popover');
  function closePopovers(): void {
    for (const panel of popovers) panel.open = false;
  }
  document.addEventListener('pointerdown', e => {
    if (!(e.target as Element | null)?.closest('.map-popover')) closePopovers();
  });
  $('#viewer').addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const panel = popovers.find(p => p.open);
    closePopovers();
    panel?.querySelector('summary')?.focus();
  });

  const infraMenu = $<HTMLDetailsElement>('#infra-menu');
  async function updateInfraMenu(): Promise<void> {
    if (!infraMenu.open) return;
    const { infrastructure = {} } = await loadCatalog();
    const filters = Object.fromEntries(
      [...infraMenu.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name]')].map(input => [input.name, input.value]),
    );
    const cards = menuAssets(infrastructure, filters).map(asset => {
      const period = [
        asset.yearFrom && asset.yearFrom > 0 && `${asset.yearFrom} 年起`,
        asset.yearTo && asset.yearTo > 0 && `至 ${asset.yearTo} 年前`,
      ].filter(Boolean).join('，');
      const initialLabel = asset.initialModule ? infrastructure[asset.initialModule]?.label : undefined;
      return h(
        'div',
        {},
        h('img', { src: asset.plan, alt: '', loading: 'lazy' }),
        h('span', {}, infrastructureLabel(asset), h('small', {}, period)),
        initialLabel ? h('small', { class: 'initial-module' }, '初始模块 · ' + initialLabel) : null,
      );
    });
    infraMenu.querySelector('.infra-list')!.replaceChildren(...(cards.length ? cards : ['没有符合条件的设施']));
  }
  infraMenu.addEventListener('toggle', () => { void updateInfraMenu(); });
  infraMenu.addEventListener('input', () => { void updateInfraMenu(); });

  function showMap(map: MapData): void {
    view.setMap(map);
    updateOrientation(true);
    updateTerrainKeys();
    layerBox('houses').disabled = !map.townBlocks?.length;
    const hasIsland = view.landmarks.some(p => p.landmark?.id === 'lighthouse' && p.plan);
    for (const layer of ['islandTerrain', 'islandStructure']) {
      (layerBox(layer).closest('label') as HTMLElement).hidden = !hasIsland;
    }
    const at = location.hash.match(/^#@(-?[\d.]+),(-?[\d.]+),([\d.]+)(?:,(-?\d+(?:\.\d+)?))?$/);
    if (at) view.setCamera(+at[1], +at[2], +at[3], Number(at[4] || 0));
    updatePlaceMenus('');
    const info = $('#info');
    info.textContent = '点选城市、设施或水域可查看信息，放大可看建筑细节';
    clearTimeout(infoTimer);
    infoTimer = setTimeout(() => {
      if (info.textContent === '点选城市、设施或水域可查看信息，放大可看建筑细节') info.textContent = '';
    }, 5000);
  }

  function updatePlaceMenus(industry: string): void {
    placesSelect.replaceChildren(new Option(view.map!.cities.length ? '定位城市或设施' : '定位设施', ''));
    const groups: [string, (p: MapPoint) => unknown][] = [
      ['城市', p => p.city],
      ['车站、港口与机场', p => p.station],
      ['产业', p => p.industry],
      ['地标', p => p.landmark],
      ['其他设施', p => !p.landmark && !p.city && !p.industry && !p.station],
    ];
    const coll = new Intl.Collator(locale);
    for (const [label, test] of groups) {
      const items = view.points
        .map((p, i): [MapPoint, number] => [p, i])
        .filter(([p]) => test(p))
        .sort((a, b) => coll.compare(a[0].name, b[0].name));
      if (!items.length) continue;
      const options = items.map(([p, i]) => {
        const name = p.missionName && p.missionName !== p.name ? p.name + ' · ' + p.missionName : p.name;
        return new Option(name, String(i));
      });
      placesSelect.append(h('optgroup', { label: `${label}（${items.length}）` }, options));
    }
    industryKindSelect.replaceChildren(new Option('全部产业', ''));
    const types = new Map(
      view.points
        .filter((p): p is MapPoint & { industry: string } => !!p.industry)
        .map(p => [p.industry, p.typeName || p.resourceId || p.industry]),
    );
    for (const [id, label] of [...types].sort((a, b) => coll.compare(a[1], b[1]))) {
      industryKindSelect.add(new Option(label, id));
    }
    industryKindSelect.value = industry;
  }

  // ---- local save: delegate extraction through host adapter, preview, publish
  let local: LocalSession | null = null;
  let activeLoad: SaveLoadTask | null = null;

  function confirmReplaceLocal(): boolean {
    if (local && !local.remote && !local.published) {
      if (local.map && !confirm('打开其他存档会替换当前未发布的预览。继续吗？')) return false;
      if (activeLoad && !local.choices && !confirm('正在读取当前存档。停止读取并打开其他存档吗？')) return false;
    }
    return true;
  }

  function warnBeforeUnload(e: BeforeUnloadEvent): void {
    e.preventDefault();
    e.returnValue = '';
  }

  const publishDetails = $<HTMLDetailsElement>('#publish');
  const publishForm = $<HTMLFormElement>('#publish-form');
  const publishTitle = publishForm.elements.namedItem('title') as HTMLInputElement;
  const publishAuthor = publishForm.elements.namedItem('author') as HTMLInputElement;
  const publishListed = publishForm.elements.namedItem('listed') as HTMLInputElement;
  const coverSource = publishForm.elements.namedItem('coverSource') as HTMLSelectElement;
  const publishButton = publishForm.querySelector('[type=submit]') as HTMLButtonElement;
  const coverFileInput = $<HTMLInputElement>('#cover-file');

  function startPreview(input: SaveInput, name: string, options?: { confirmed?: boolean }): void {
    if (!options?.confirmed && !confirmReplaceLocal()) return;
    let cancelTarget: CancelTarget | null = null;
    if (location.pathname === '/local' && local?.cancelTarget) cancelTarget = local.cancelTarget;
    else {
      const preview = local?.map && !local.published ? local : null;
      const here = location.pathname + location.search + location.hash;
      rememberLocalView();
      cancelTarget = {
        back: location.pathname !== '/local',
        path: location.pathname === '/local' && !preview ? '/' : here,
        entry: history.state,
        preview,
      };
    }
    window.removeEventListener('beforeunload', warnBeforeUnload);
    activeLoad?.cancel();
    activeLoad = null;
    publishForm.reset();
    publishTitle.setCustomValidity('');
    const remote = !!(input as { modhubUrl?: string }).modhubUrl;
    const id = Array.from(crypto.getRandomValues(new Uint32Array(2))).join('-');
    const session: LocalSession = local = {
      id,
      input,
      name,
      remote,
      cancelTarget,
      map: null,
      published: null,
      status: [remote ? '正在获取 Mod Hub 存档' : '正在打开存档', null],
    };
    if (!remote) window.addEventListener('beforeunload', warnBeforeUnload);
    host.navigate('/local', location.pathname === '/local', { id });
    const report = (text: string, fraction: number | null = null, error?: boolean): void => {
      if (local !== session) return;
      local.status = [text, fraction, error];
      if (error) {
        local.cancelTarget = null;
        window.removeEventListener('beforeunload', warnBeforeUnload);
      }
      if (location.pathname === '/local') {
        overlay(local.name, text, fraction, error);
        $('#ov-cancel').hidden = !local.cancelTarget;
      }
    };
    const task: SaveLoadTask = host.openSave(input, {
      onSourceName(sourceName: string) {
        if (activeLoad !== task || local !== session) return;
        local.name = sourceName;
        if (location.pathname === '/local') renderLocal();
      },
      onChoices(choices: string[]) {
        if (activeLoad !== task || local !== session) return;
        window.removeEventListener('beforeunload', warnBeforeUnload);
        local.choices = choices;
        report('请选择要预览的存档', null);
        if (location.pathname === '/local') renderLocal();
      },
      onProgress(progress: string, fraction: number | null) {
        if (activeLoad !== task || local !== session) return;
        report(progress, fraction);
      },
      onError(error: string) {
        if (activeLoad !== task || local !== session) return;
        activeLoad = null;
        local.cancelTarget = null;
        report('读取失败：' + error, null, true);
      },
      onResult(map: MapData, snapshot?: MapSnapshot) {
        if (activeLoad !== task || local !== session) return;
        activeLoad = null;
        local.cancelTarget = null;
        local.map = map;
        if (!remote) openedLocalSave(local.map.sourceSha256);
        local.snapshot = snapshot;
        if (location.pathname === '/local') {
          $('#ov-cancel').hidden = true;
          void dictionaryReady.then(() => {
            if (location.pathname === '/local') renderLocal();
          });
        } else if (['/', '/mine', '/community'].includes(location.pathname)) {
          $('#resume-local').hidden = false;
        }
      },
    });
    activeLoad = task;
  }

  // The preview Blob belongs to this browser history entry, including across reloads.
  // Keep frequent camera and form edits separate from the map-sized snapshot.
  function rememberLocalView(): void {
    if (!local?.map || local.map !== view.map || location.pathname !== '/local') return;
    const state: LocalDraftState = {
      angle: view.angle,
      camera: view.framing || [view.cx, view.cy, view.z],
      title: publishTitle.value,
      author: publishAuthor.value,
      listed: publishListed.checked,
      coverSource: coverSource.value,
    };
    local.draft = state;
    if (local.saved) try { sessionStorage.setItem('tf3.view.' + local.id, JSON.stringify(state)); } catch {}
  }
  publishForm.addEventListener('input', rememberLocalView);

  function saveLocalEntry(): void {
    if (!local) return;
    const { id, name, input, snapshot } = local;
    const modhubUrl = input && 'modhubUrl' in input ? input.modhubUrl : undefined;
    if (snapshot) {
      try {
        history.replaceState({ id, name, modhubUrl, snapshot }, '');
        local.saved = true;
        window.removeEventListener('beforeunload', warnBeforeUnload);
        return;
      } catch { /* The current browser may limit session history storage. */ }
    }
    toast('浏览器未能保存预览，刷新后需要重新选择存档。');
  }

  async function restoreLocal(entry: LocalHistoryState | null): Promise<void> {
    activeLoad?.cancel(); activeLoad = null;
    window.removeEventListener('beforeunload', warnBeforeUnload);
    local = null;
    if (!entry?.snapshot && !(entry?.payload instanceof Blob)) {
      host.navigate('/', true);
      toast('没有可恢复的本地预览，请重新选择存档。', 6000);
      return;
    }
    const { id, name = '本地预览', modhubUrl } = entry;
    const current: LocalSession = local = {
      id,
      name,
      snapshot: entry.snapshot,
      payload: entry.payload,
      uploadCover: entry.uploadCover,
      saved: true,
      remote: !!modhubUrl,
      cancelTarget: null,
      input: { modhubUrl },
      map: null,
      published: null,
      status: ['正在恢复本地预览', null],
    };
    publishForm.reset();
    publishTitle.setCustomValidity('');
    renderLocal();
    try {
      const [map] = await Promise.all([
        entry.snapshot
          ? readSnapshot(entry.snapshot)
          : decodeMap(new Uint8Array(await entry.payload!.arrayBuffer())),
        dictionaryReady,
      ]);
      current.map = map;
    } catch {
      if (local === current) {
        local = null;
        if (location.pathname === '/local') {
          host.navigate('/', true);
          toast('本地预览无法恢复，请重新选择存档。', 6000);
        }
      }
      return;
    }
    if (local === current && location.pathname === '/local') renderLocal();
  }

  function readingNotes(map: MapData | null): HTMLElement[] {
    return map?.warnings?.length
      ? [h('details', {}, h('summary', {}, '地图读取提示'), map.warnings.map(w => h('p', { class: 'warn' }, w)))]
      : [];
  }

  function renderLocal(): void {
    const entry = history.state as LocalHistoryState | null;
    if (!local || local.id !== entry?.id) {
      void restoreLocal(entry);
      return;
    }
    if (local.published) {
      host.navigate('/m/' + local.published.id, true);
      return;
    }
    host.showPage('viewer');
    document.title = local.name.replace(/\.sav$/i, '') + ' · 本地预览 · 狂热运输3存档查看器';
    $('#v-title').textContent = local.name;
    $('#share').hidden = true;
    $('#v-actions').replaceChildren();
    if (!local.map) {
      $('#v-meta').textContent = local.remote ? 'Mod Hub 预览' : '本地预览 · 尚未发布';
      publishDetails.hidden = true;
      view.map = null;
      view.draw();
      overlay(local.name, ...local.status);
      $('#ov-cancel').hidden = !local.cancelTarget;
      if (local.choices) {
        const picker = $<HTMLSelectElement>('#ov-choices');
        picker.replaceChildren(new Option('选择存档…', ''), ...local.choices.map((name, i) => new Option(name, String(i))));
        picker.hidden = $('#ov-cancel').hidden = false;
        $('#ov-bar').hidden = true;
      }
      return;
    }
    overlay();
    const s = summarize(local.map);
    $('#v-meta').replaceChildren(
      (local.remote ? 'Mod Hub 预览' : '本地预览')
        + (s.date ? ` · 游戏日期 ${fmtDate(s.date + 'T12:00:00')}` : '')
        + ` · ${statLine(s)} · ${s.widthKm}×${s.heightKm} km`,
      ...readingNotes(local.map),
    );
    if (view.map !== local.map) {
      const largest = local.map.cities.reduce((best, city) => !best || city.buildings > best.buildings ? city : best, null as (typeof local.map.cities)[number] | null);
      publishTitle.value ||= [largest?.name || '交通地图', s.date?.slice(0, 4)].filter(Boolean).join(' · ');
      let state = local.draft;
      try {
        publishAuthor.value ||= localStorage.getItem('tf3.author') || '';
        state ||= JSON.parse(sessionStorage.getItem('tf3.view.' + local.id) || 'null') as LocalDraftState | undefined;
      } catch { /* The map remains usable if browser storage is disabled. */ }
      showMap(local.map);
      if (state) {
        publishTitle.value = state.title;
        publishAuthor.value = state.author;
        publishListed.checked = state.listed;
        coverSource.value = state.coverSource === 'view' || (state.coverSource === 'upload' && local.uploadCover)
          ? state.coverSource : 'whole';
        view.angle = normalizeAngle(state.angle ?? (state.turns ?? 0) * 90);
        updateOrientation();
        if (Array.isArray(state.camera)) view.setCamera(...state.camera);
        else if (state.camera === 'cover' || state.camera === 'contain') view.fit(state.camera);
      }
      if (!local.saved) saveLocalEntry();
    }
    publishDetails.hidden = local.remote;
    if (local.remote) {
      const modhubUrl = local.input && 'modhubUrl' in local.input ? local.input.modhubUrl : undefined;
      if (modhubUrl) {
        $('#v-actions').append(h('a', { class: 'btn modhub-source', href: modhubUrl, target: '_blank', rel: 'noopener' }, '前往 Mod Hub 原页分享'));
      }
      return;
    }
    $('#publish-note').textContent = '只上传解析后的地图数据，不上传原始存档。';
  }

  let coverTimer: ReturnType<typeof setTimeout> | undefined;
  let coverVersion = 0;
  let coverUrl: string | null = null;
  let readyCover: Blob | null = null;

  function clearCover(): void {
    clearTimeout(coverTimer);
    coverVersion++;
    readyCover = null;
    const preview = $<HTMLImageElement>('#cover-preview');
    preview.hidden = true;
    preview.removeAttribute('src');
    if (coverUrl) URL.revokeObjectURL(coverUrl);
    coverUrl = null;
  }

  async function prepareCover(file?: File): Promise<void> {
    clearCover();
    const current = local, version = coverVersion, source = coverSource.value;
    const uploading = source === 'upload', status = $('#cover-status');
    $('#cover-upload').hidden = !uploading;
    publishButton.disabled = true;
    status.hidden = false;
    status.textContent = '正在生成封面…';
    if (!current?.map || current.map !== view.map) return;
    if (uploading && file) {
      current.uploadCover = null;
      if (current.saved && (history.state as LocalHistoryState | null)?.id === current.id) {
        try { history.replaceState({ ...(history.state as Record<string, unknown>), uploadCover: null }, ''); } catch {}
      }
    }
    if (uploading && !file && !current.uploadCover) {
      status.textContent = '请选择一张 PNG、JPEG 或 WebP 图片。';
      return;
    }
    try {
      let blob = current.uploadCover ?? null;
      if (!uploading) blob = await view.thumbnail(source === 'whole');
      else if (file) blob = await photoCover(file);
      if (version !== coverVersion || local !== current || view.map !== current.map || !blob) return;
      if (uploading && file) {
        current.uploadCover = blob;
        if (current.saved && (history.state as LocalHistoryState | null)?.id === current.id) {
          try { history.replaceState({ ...(history.state as Record<string, unknown>), uploadCover: blob }, ''); } catch { /* Keep the cover in memory. */ }
        }
      }
      readyCover = blob;
      coverUrl = URL.createObjectURL(blob);
      const preview = $<HTMLImageElement>('#cover-preview');
      preview.src = coverUrl;
      preview.hidden = false;
      status.hidden = true;
      publishButton.disabled = !!current.publishing;
      rememberLocalView();
    } catch (err: unknown) {
      if (version === coverVersion) status.textContent = (err instanceof Error && err.message) || '无法生成封面，请重新选择。';
    }
  }

  publishDetails.addEventListener('toggle', () => {
    if (publishDetails.open) void prepareCover();
    else clearCover();
  });
  coverSource.onchange = () => { void prepareCover(); };
  coverFileInput.onchange = e => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) void prepareCover(file);
    input.value = '';
  };

  publishForm.onsubmit = async e => {
    e.preventDefault();
    const current = local, btn = publishButton;
    if (btn.disabled || current?.publishing || !current?.map || !readyCover || !validTitle(publishTitle)) return;
    const thumb = readyCover;
    const sourceName = current.name, authorName = publishAuthor.value;
    const meta = new TextEncoder().encode(JSON.stringify({
      title: publishTitle.value.trim(),
      author: authorName,
      listed: publishListed.checked,
      sourceName,
    }));
    const note = (text: string) => { if (local === current) $('#publish-note').textContent = text; };
    current.publishing = true;
    btn.disabled = coverSource.disabled = coverFileInput.disabled = true;
    try {
      note('正在打包地图数据…');
      const payload = await encodeMap(current.map, { sourceName });
      const head = new DataView(new ArrayBuffer(4));
      const parts: BlobPart[] = [];
      head.setUint32(0, meta.length, true); parts.push(new Uint8Array(head.buffer.slice(0)), meta);
      const payloadCopy = new Uint8Array(payload.byteLength);
      payloadCopy.set(payload);
      head.setUint32(0, thumb.size, true); parts.push(new Uint8Array(head.buffer.slice(0)), thumb, payloadCopy);
      const body = new Blob(parts);
      note(`正在上传 ${fmtBytes(body.size)}…`);
      const m = await api<PublishedMapRecord>('/api/maps', { method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream' } });
      localStorage.setItem('tf3.author', authorName);
      mine.add({ id: m.id, title: m.title, ownerToken: m.ownerToken, createdAt: m.createdAt });
      current.published = m;
      current.snapshot = current.input = current.map = current.uploadCover = null;
      try { sessionStorage.removeItem('tf3.view.' + current.id); } catch {}
      if (local === current) window.removeEventListener('beforeunload', warnBeforeUnload);
      if (local === current && location.pathname === '/local') {
        publishDetails.open = false;
        publishDetails.hidden = true;
        sharedMapId = m.id;
        history.replaceState(null, '', '/m/' + m.id + selectedCameraHash());
        renderSharedHeader(m, true);
        pageVisit(location.pathname);
        viewedMap(m.id);
        toast('发布成功');
      }
    } catch (err: unknown) {
      note('发布失败：' + (err instanceof Error ? err.message : '未知错误'));
    } finally {
      current.publishing = false;
      coverSource.disabled = coverFileInput.disabled = !!local?.publishing;
      btn.disabled = !readyCover || !!local?.publishing;
    }
  };

  const shareDetails = $<HTMLDetailsElement>('#share');
  const shareCamera = $<HTMLInputElement>('#share-camera');
  const shareUrlInput = $<HTMLInputElement>('#share-url');

  function showShare(id: string, open = false): void {
    const url = shareUrl(id);
    shareDetails.hidden = false;
    shareDetails.open = open;
    $('#owner-note').hidden = !mine.get(id);
    shareUrlInput.value = url;
  }

  function cameraHash(): string {
    return '#@' + [view.cx.toFixed(1), view.cy.toFixed(1), view.z.toFixed(6)].join(',') + (view.angle ? ',' + Number(view.angle.toFixed(6)) : '');
  }

  function selectedCameraHash(): string {
    return view.framing === 'initial' ? '' : cameraHash();
  }

  function shareUrl(id = location.pathname.slice(3)): string {
    const hash = view.map ? cameraHash() : location.hash;
    return location.origin + '/m/' + id + (shareCamera.checked ? hash : '');
  }

  function updateViewLink(): void {
    if (!view.map || !sharedMapId || location.pathname !== '/m/' + sharedMapId) return;
    const hash = selectedCameraHash();
    if (location.hash !== hash) history.replaceState(history.state, '', location.pathname + location.search + hash);
    shareUrlInput.value = shareUrl();
  }

  shareCamera.onchange = () => { shareUrlInput.value = shareUrl(); };
  shareDetails.ontoggle = () => { if (shareDetails.open) shareUrlInput.value = shareUrl(); };
  $('#copy').onclick = async () => {
    const url = shareUrlInput.value = shareUrl();
    try { await navigator.clipboard.writeText(url); toast('已复制分享链接'); }
    catch { shareUrlInput.focus(); shareUrlInput.select(); toast('请选择并复制链接'); }
  };
  $('#system-share').hidden = !navigator.share;
  $('#system-share').onclick = async () => {
    try { await navigator.share({ title: $('#v-title').textContent || '', url: shareUrl() }); }
    catch (err: unknown) { if (!(err instanceof Error) || err.name !== 'AbortError') toast('系统分享未能打开，请复制链接。'); }
  };

  // ---- ZIP member picker & cancel
  const choicesSelect = $<HTMLSelectElement>('#ov-choices');
  choicesSelect.onchange = e => {
    const el = e.target as HTMLSelectElement;
    if (!activeLoad || !local?.choices || el.value === '') return;
    const index = Number(el.value);
    local.name = local.choices[index];
    local.choices = null;
    local.status = ['正在解压所选存档', null];
    if (!local.remote) window.addEventListener('beforeunload', warnBeforeUnload);
    activeLoad.choose(index);
    overlay(local.name, ...local.status);
    $('#ov-cancel').hidden = !local.cancelTarget;
  };
  $('#ov-cancel').onclick = () => {
    if (!local?.cancelTarget || !activeLoad) return;
    const target = local.cancelTarget;
    activeLoad?.cancel(); activeLoad = null;
    window.removeEventListener('beforeunload', warnBeforeUnload);
    local = target?.preview || null;
    if (local && !local.saved) window.addEventListener('beforeunload', warnBeforeUnload);
    if (target?.back) history.back();
    else host.navigate(target?.path || '/', true, target?.entry);
  };

  // ---- shared map page
  function renderSharedHeader(m: PublicMapRecord, openShare = false): void {
    if (location.pathname !== '/m/' + m.id) return;
    document.title = m.title + ' · 狂热运输3存档查看器';
    $('#v-title').textContent = m.title;
    $('#v-meta').textContent = [
      m.author && '作者 ' + m.author,
      fmtDate(m.createdAt) + ' 发布',
      m.stats.date && '游戏日期 ' + fmtDate(m.stats.date + 'T12:00:00'),
      statLine(m.stats),
      `${m.stats.widthKm}×${m.stats.heightKm} km`,
    ].filter(Boolean).join(' · ');
    $('#v-meta').append(...readingNotes(view.map));
    $('#v-actions').replaceChildren(
      voteButtons(m),
      ...(mine.get(m.id) ? ownerControls(m, () => renderSharedHeader(m), host.navigate) : []),
    );
    showShare(m.id, openShare);
  }

  async function renderShared(id: string, ticket: number, metaPromise: Promise<PublicMapRecord>): Promise<void> {
    host.showPage('viewer');
    publishDetails.hidden = true;
    shareDetails.hidden = true;
    $('#v-actions').replaceChildren();
    $('#v-title').textContent = '正在加载…';
    $('#v-meta').textContent = '';
    view.map = null;
    view.draw();
    let source = '分享地图';
    overlay(source, '正在获取地图信息', null);
    try {
      const m = await metaPromise;
      if (ticket !== host.getViewingTicket()) return;
      source = m.sourceName || m.title;
      renderSharedHeader(m);
      overlay(source, `正在下载地图数据（${fmtBytes(m.bytes)}）`, 0);
      const query = new URLSearchParams({ v: String(PAYLOAD_FORMAT) });
      if (m.stats.payloadRevision) query.set('rev', String(m.stats.payloadRevision));
      const res = await fetch(`/api/maps/${id}/data?${query}`);
      if (!res.ok) throw new Error(res.status === 404 ? '找不到这张地图的数据。' : '地图数据下载失败，请稍后重试。');
      const reader = res.body!.getReader(), chunks: Uint8Array[] = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (ticket !== host.getViewingTicket()) { await reader.cancel(); return; }
        if (done) break;
        chunks.push(value); got += value.length;
        overlay(source, `正在下载地图数据（${fmtBytes(m.bytes)}）`, got / m.bytes);
      }
      const bytes = new Uint8Array(got); let o = 0;
      for (const c of chunks) { bytes.set(c, o); o += c.length; }
      overlay(source, '正在绘制地图', null);
      const [map] = await Promise.all([decodeMap(bytes), dictionaryReady]);
      if (ticket !== host.getViewingTicket()) return;
      overlay();
      sharedMapId = id;
      showMap(map);
      shareUrlInput.value = shareUrl(id);
      viewedMap(id);
      $('#v-meta').append(...readingNotes(map));
    } catch (err: unknown) {
      if (ticket !== host.getViewingTicket()) return;
      if ((err as ApiError)?.status === 404) {
        host.showError('链接无效或地图已删除', '找不到这张地图。它可能已被发布者删除，或者链接不完整。');
        return;
      }
      overlay(source, '加载失败：' + (err instanceof Error ? err.message : '未知错误'), null, true, { canChooseSave: false });
    }
  }

  return {
    confirmReplaceLocal,
    startPreview,
    renderLocal,
    renderShared,
    onRouteChange(path: string) {
      sharedMapId = null;
      view.stopCameraMotion();
      clearTimeout(cameraTimer);
      if (path !== '/local' && local?.remote && activeLoad) {
        activeLoad.cancel(); activeLoad = null; local = null;
      }
      closePopovers();
    },
    canResumeLocal(): boolean {
      return !!local?.map && !local.published;
    },
    resumeLocal(): void {
      if (!local?.map) return;
      try {
        host.navigate('/local', false, {
          id: local.id,
          name: local.name,
          snapshot: local.snapshot,
          payload: local.payload,
          uploadCover: local.uploadCover,
        });
      } catch (err: unknown) {
        if (!(err instanceof Error) || (err.name !== 'QuotaExceededError' && err.name !== 'DataCloneError')) throw err;
        local.saved = false;
        host.navigate('/local', false, { id: local.id });
        toast('当前预览可以继续浏览，刷新后需要重新选择存档。', 6000);
      }
    },
    retryLocal(): boolean {
      if (!local?.input) return false;
      startPreview(local.input, local.name);
      return true;
    },
    isCoverDropTarget(): boolean {
      return !publishDetails.hidden && publishDetails.open && coverSource.value === 'upload';
    },
    handleCoverDrop(file: File): void {
      if (!coverSource.disabled) void prepareCover(file);
    },
  };
}
