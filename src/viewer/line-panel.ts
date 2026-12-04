import {
  LINE_MODE_KEYS,
  contrastInk,
  lineCategories,
  lineEndpoints,
  lineLengthMetres,
  lineModeKeys,
  stopPosition,
} from './route-presentation.ts';
import type { LineModeKey } from './route-presentation.ts';
import { englishSite, ui } from './site-language.ts';
import type { RouteDocument, RouteLine, RouteStop } from '../shared/types.ts';
import type { LineHoverResult, LineOverlapMode, LinePickResult, MapView, StationHub } from './map-view.ts';

type Child = Node | string | false | null | undefined;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, unknown> = {},
  ...kids: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') node.className = String(v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) {
    if (kid != null && kid !== false) node.append(kid);
  }
  return node;
}

const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

type CardState =
  | { kind: 'hub'; hub: StationHub; lines: RouteLine[]; wx: number; wy: number }
  | { kind: 'lines'; title: string; lines: RouteLine[]; wx: number; wy: number };

export interface StationLookupTarget {
  id?: number | string;
  name?: string;
  pos?: [number, number];
}

export interface LinePanelController {
  setRoutes(doc: RouteDocument | undefined): void;
  handlePick(hit: LinePickResult): void;
  handleHover(hover: LineHoverResult | null): void;
  repositionCard(): void;
  openForStation(stationIdOrName: number | string, fallbackName?: string, pos?: [number, number]): boolean;
  openForPlace(placeName: string, stations: StationLookupTarget[]): boolean;
  linesForStation(stationIdOrName: number | string, fallbackName?: string, pos?: [number, number]): RouteLine[];
  linesForStations(stations: StationLookupTarget[]): RouteLine[];
  collapse(): void;
  handleEscape(): boolean;
  clearTransient(): void;
}

export function createLinePanel(view: MapView, { closePopovers }: { closePopovers: () => void }): LinePanelController {
  const toggleBtn = byId<HTMLButtonElement>('line-toggle');
  const drawer = byId<HTMLElement>('line-drawer');
  const countBadge = byId('line-count');
  const closeDrawerBtn = byId<HTMLButtonElement>('line-drawer-close');
  const searchInput = byId<HTMLInputElement>('line-search');
  const searchClearBtn = byId<HTMLButtonElement>('line-search-clear');
  const stationFilterBar = byId('line-station-filter');
  const stationFilterText = byId('line-station-filter-text');
  const stationFilterClear = byId<HTMLButtonElement>('line-station-filter-clear');
  const modeBar = byId('line-mode-bar');
  const showAllBtn = byId<HTMLButtonElement>('line-show-all-btn');
  const sortSelect = byId<HTMLSelectElement>('line-sort-select');
  const pinnedBar = byId('line-pinned-bar');
  const pinnedLabel = byId('line-pinned-label');
  const pinnedPills = byId('line-pinned-pills');
  const clearPinsBtn = byId<HTMLButtonElement>('line-clear-pins');
  const listEl = byId('line-list');
  const optDim = byId<HTMLInputElement>('line-opt-dim');
  const optFoldBus = byId<HTMLInputElement>('line-opt-fold-bus');
  const optHubs = byId<HTMLInputElement>('line-opt-hubs');

  const routeStrip = byId('route-strip');
  const stripDot = byId('strip-dot');
  const stripTitle = byId('strip-title');
  const stripMode = byId('strip-mode');
  const stripMeta = byId('strip-meta');
  const stripFitBtn = byId<HTMLButtonElement>('strip-fit');
  const stripCloseBtn = byId<HTMLButtonElement>('strip-close');
  const stripStops = byId('strip-stops');

  const mapCard = byId('line-map-card');
  const cardTitle = byId('line-card-title');
  const cardSub = byId('line-card-sub');
  const cardList = byId('line-card-list');
  const cardFoot = byId('line-card-foot');
  const cardClose = byId<HTMLButtonElement>('line-card-close');
  const hoverTip = byId('line-hover-tip');

  type SortKey = 'default' | 'name' | 'length-desc' | 'length-asc' | 'stops-desc' | 'mode';
  type ModeGroupId = 'road' | 'tram' | 'rail' | 'water' | 'air';
  const MODE_GROUPS: Record<ModeGroupId, { zh: string; en: string; keys: readonly LineModeKey[] }> = {
    road: { zh: '道路（公交/货车）', en: 'Road (bus / truck)', keys: ['bus', 'truck', 'road'] },
    tram: { zh: '有轨电车', en: 'Tram', keys: ['tram'] },
    rail: { zh: '铁路', en: 'Rail', keys: ['rail'] },
    water: { zh: '水运', en: 'Water', keys: ['water'] },
    air: { zh: '航空（飞机/直升机）', en: 'Air (plane / helicopter)', keys: ['air', 'heli'] },
  };
  const modeButtons = [...modeBar.querySelectorAll<HTMLButtonElement>('[data-mode-group]')];
  const nameCollator = new Intl.Collator(englishSite ? 'en' : 'zh-CN', { numeric: true, sensitivity: 'base' });
  const modeOrder = new Map<LineModeKey, number>([
    ...LINE_MODE_KEYS.map(([key], i): [LineModeKey, number] => [key, i]),
    ['road', 2.5],
  ]);
  const enCount = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
  const unnamedLine = (): string => ui('未命名线路', 'Unnamed line');
  const unnamedStop = (): string => ui('未命名站点', 'Unnamed stop');

  let allLines: RouteLine[] = [];
  let cachedFiltered: RouteLine[] = [];
  let filterDirty = true;
  let activeModeGroups = new Set<ModeGroupId>();
  let sortBy: SortKey = 'default';
  let drawerOpen = false;
  let search = '';
  let stationFilterIds: Set<number> | null = null;
  let stationFilterLabel = '';
  let overlapMode: LineOverlapMode = 'focus';
  let selectedLineId: number | null = null;
  let pinnedLineIds = new Set<number>();
  let hoverLineId: number | null = null;
  let activeStopIndex: number | null = null;
  let card: CardState | null = null;

  const stopCountsById = new Map<number, RouteLine[]>();
  const stopGroupAnchorById = new Map<number, { stop: RouteStop; pos: [number, number] | null }>();
  const lineLengthById = new Map<number, number>();
  const linePrimaryModeById = new Map<number, LineModeKey>();

  function rebuildStationIndex(): void {
    stopCountsById.clear();
    stopGroupAnchorById.clear();
    lineLengthById.clear();
    linePrimaryModeById.clear();
    for (const line of allLines) {
      lineLengthById.set(line.id, lineLengthMetres(line));
      linePrimaryModeById.set(line.id, lineModeKeys(line)[0] || 'unknown');
      const seenStop = new Set<number>();
      for (const stop of line.stops) {
        const existingAnchor = stopGroupAnchorById.get(stop.id);
        if (!existingAnchor || !existingAnchor.pos) {
          const pos: [number, number] | null =
            stop.x !== undefined && stop.y !== undefined && Number.isFinite(stop.x) && Number.isFinite(stop.y)
              ? [stop.x, stop.y]
              : stopPosition(stop);
          if (!existingAnchor || pos) stopGroupAnchorById.set(stop.id, { stop, pos });
        }
        if (!seenStop.has(stop.id)) {
          seenStop.add(stop.id);
          let bucket = stopCountsById.get(stop.id);
          if (!bucket) { bucket = []; stopCountsById.set(stop.id, bucket); }
          bucket.push(line);
        }
      }
    }
  }

  function lineMatchesModeGroup(line: RouteLine, group: ModeGroupId): boolean {
    const allowed = MODE_GROUPS[group].keys;
    return lineModeKeys(line).some(key => allowed.includes(key));
  }

  function filteredLines(): RouteLine[] {
    if (!filterDirty) return cachedFiltered;
    const q = search.trim().toLowerCase();
    const list = allLines.filter(line => {
      if (activeModeGroups.size > 0) {
        let matched = false;
        for (const group of activeModeGroups) {
          if (lineMatchesModeGroup(line, group)) { matched = true; break; }
        }
        if (!matched) return false;
      }
      if (stationFilterIds !== null && !line.stops.some(s => stationFilterIds!.has(s.id))) return false;
      if (q) {
        const hitName = (line.name || '').toLowerCase().includes(q) || String(line.id).includes(q);
        const hitStop = line.stops.some(s => (s.name || '').toLowerCase().includes(q));
        if (!hitName && !hitStop) return false;
      }
      return true;
    });
    if (sortBy !== 'default') {
      list.sort((a, b) => {
        if (sortBy === 'name') {
          return nameCollator.compare(a.name || '', b.name || '') || a.id - b.id;
        }
        if (sortBy === 'length-desc') {
          return (lineLengthById.get(b.id) ?? 0) - (lineLengthById.get(a.id) ?? 0)
            || nameCollator.compare(a.name || '', b.name || '');
        }
        if (sortBy === 'length-asc') {
          return (lineLengthById.get(a.id) ?? 0) - (lineLengthById.get(b.id) ?? 0)
            || nameCollator.compare(a.name || '', b.name || '');
        }
        if (sortBy === 'stops-desc') {
          return b.stops.length - a.stops.length || nameCollator.compare(a.name || '', b.name || '');
        }
        const ma = modeOrder.get(linePrimaryModeById.get(a.id) ?? 'unknown') ?? 99;
        const mb = modeOrder.get(linePrimaryModeById.get(b.id) ?? 'unknown') ?? 99;
        return ma - mb || nameCollator.compare(a.name || '', b.name || '');
      });
    }
    cachedFiltered = list;
    filterDirty = false;
    return cachedFiltered;
  }

  function isOverlayActive(): boolean {
    return allLines.length > 0 && (
      drawerOpen
      || selectedLineId !== null
      || pinnedLineIds.size > 0
      || overlapMode !== 'focus'
      || card !== null
    );
  }

  function syncViewState(): void {
    const filtered = filteredLines();
    view.setLineState({
      active: isOverlayActive(),
      overlapMode,
      filteredLines: filtered,
      selectedLineId,
      pinnedLineIds: new Set(pinnedLineIds),
      hoverLineId,
      activeStopIndex,
      stationFilterId: stationFilterIds?.size === 1 ? [...stationFilterIds][0] : null,
      dimMap: optDim.checked,
      foldLocalBus: optFoldBus.checked,
      showHubCounts: optHubs.checked,
    });
  }

  function renderDockButton(): void {
    toggleBtn.hidden = allLines.length === 0;
    if (allLines.length === 0) return;
    const active = drawerOpen || isOverlayActive();
    toggleBtn.classList.toggle('active', active);
    toggleBtn.setAttribute('aria-expanded', String(drawerOpen));
    if (drawerOpen) {
      toggleBtn.textContent = ui('线路', 'Lines');
    } else if (pinnedLineIds.size > 0) {
      toggleBtn.textContent = ui(`线路 · ${pinnedLineIds.size}`, `Lines · ${pinnedLineIds.size}`);
    } else {
      toggleBtn.textContent = ui(`线路 · ${allLines.length}`, `Lines · ${allLines.length}`);
    }
  }

  function renderModeBar(): void {
    for (const btn of modeButtons) {
      const group = btn.dataset.modeGroup as ModeGroupId;
      const meta = MODE_GROUPS[group];
      if (!meta) continue;
      const count = allLines.filter(l => lineMatchesModeGroup(l, group)).length;
      btn.setAttribute('aria-pressed', String(activeModeGroups.has(group)));
      btn.dataset.empty = count === 0 ? 'true' : 'false';
      btn.title = ui(`${meta.zh} · ${count} 条`, `${meta.en} · ${enCount(count, 'line', 'lines')}`);
    }
    const showingAll = overlapMode === 'parallel';
    showAllBtn.setAttribute('aria-pressed', String(showingAll));
    showAllBtn.title = showingAll
      ? ui('在地图上显示全部已筛选线路（点击切回仅显示选中与钉选）', 'Showing all filtered lines on the map (click to show only selected and pinned)')
      : ui('仅显示选中与钉选线路（点击在地图上显示全部已筛选线路）', 'Showing only selected and pinned lines (click to show all filtered lines)');
  }

  function renderPinnedBar(): void {
    const ids = [...pinnedLineIds].filter(id => allLines.some(l => l.id === id));
    pinnedBar.hidden = overlapMode !== 'focus' || ids.length === 0;
    if (pinnedBar.hidden) return;
    pinnedLabel.textContent = ui(`已钉选（${ids.length}）`, `Pinned (${ids.length})`);
    pinnedPills.replaceChildren(
      ...ids.map(id => {
        const line = allLines.find(l => l.id === id)!;
        const lineName = line.name || unnamedLine();
        const dot = el('span', { class: 'line-dot', 'aria-hidden': 'true' });
        dot.style.cssText = `width:7px;height:7px;box-shadow:none;background:${line.color}`;
        return el(
          'span',
          {
            class: 'pinned-pill',
            onclick: () => selectLine(line, true),
          },
          dot,
          el('span', { class: 'name' }, lineName),
          el(
            'button',
            {
              type: 'button',
              class: 'x',
              'aria-label': ui(`取消钉选 ${lineName}`, `Unpin ${lineName}`),
              onclick: (e: Event) => {
                e.stopPropagation();
                pinnedLineIds.delete(id);
                renderAll();
              },
            },
            '✕',
          ),
        );
      }),
    );
  }

  function renderLineList(): void {
    const lines = filteredLines();
    countBadge.textContent = String(lines.length);
    if (!lines.length) {
      listEl.replaceChildren(el('div', { class: 'drawer-empty' }, ui('没有符合条件的线路', 'No matching lines')));
      return;
    }
    const nameCounts = new Map<string, number>();
    for (const line of lines) nameCounts.set(line.name, (nameCounts.get(line.name) || 0) + 1);

    listEl.replaceChildren(
      ...lines.map(line => {
        const isSelected = selectedLineId === line.id;
        const isPinned = pinnedLineIds.has(line.id);
        const lineName = line.name || unnamedLine();
        const ends = lineEndpoints(line);
        let routeText = ui('尚无停靠站', 'No stops yet');
        if (ends.length > 1) {
          routeText = `${ends[0].stop.name || unnamedStop()} → ${ends[1].stop.name || unnamedStop()}`;
        } else if (ends.length === 1) {
          routeText = (line.stops.length > 1 ? ui('环线 · ', 'Loop · ') : ui('单站 · ', 'Single stop · ')) + (ends[0].stop.name || unnamedStop());
        }
        const suffix = (nameCounts.get(line.name) || 0) > 1 ? ` · #${line.id}` : '';
        const metres = lineLengthById.get(line.id) ?? 0;
        const distText = metres >= 1000 ? `${(metres / 1000).toFixed(1)} km` : metres > 0 ? `${Math.round(metres)} m` : '';
        const metaParts = [routeText, ui(`${line.stops.length}站`, enCount(line.stops.length, 'stop', 'stops')), distText].filter(Boolean);

        const bar = el('span', { class: 'line-bar', 'aria-hidden': 'true' });
        bar.style.backgroundColor = line.color;

        const row = el(
          'div',
          {
            class: 'line-row',
            role: 'option',
            tabindex: '0',
            'aria-selected': String(isSelected),
            onclick: () => selectLine(line, true),
            onkeydown: (e: KeyboardEvent) => {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectLine(line, true); }
            },
            onpointerenter: () => {
              if (hoverLineId !== line.id) { hoverLineId = line.id; syncViewState(); }
            },
            onpointerleave: () => {
              if (hoverLineId === line.id) { hoverLineId = null; syncViewState(); }
            },
          },
          bar,
          el(
            'div',
            { class: 'line-main' },
            el(
              'div',
              { class: 'line-name-row' },
              el('span', { class: 'line-name' }, lineName + suffix),
              el('span', { class: 'mode-tag' }, lineCategories(line)[0]),
            ),
            el('div', { class: 'line-sub' }, metaParts.join(' · ')),
          ),
          (() => {
            const btn = el(
              'button',
              {
                type: 'button',
                class: 'pin-toggle',
                'aria-pressed': String(isPinned),
                'aria-label': isPinned ? ui(`取消钉选 ${lineName}`, `Unpin ${lineName}`) : ui(`钉选 ${lineName}`, `Pin ${lineName}`),
                title: isPinned ? ui('取消钉选', 'Unpin') : ui('钉选到地图', 'Pin to map'),
                onclick: (e: Event) => {
                  e.stopPropagation();
                  if (pinnedLineIds.has(line.id)) pinnedLineIds.delete(line.id);
                  else pinnedLineIds.add(line.id);
                  if (overlapMode !== 'focus') overlapMode = 'focus';
                  renderAll();
                },
              },
            );
            btn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 1-1V4a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v1a1 1 0 0 0 1 1 1 1 0 0 1 1 1z"/></svg>';
            return btn;
          })(),
        );
        return row;
      }),
    );
  }

  function renderRouteStrip(): void {
    const line = selectedLineId !== null ? allLines.find(l => l.id === selectedLineId) : undefined;
    routeStrip.hidden = !line;
    if (!line) return;

    stripDot.style.backgroundColor = line.color;
    stripTitle.textContent = line.name || unnamedLine();
    stripMode.textContent = lineCategories(line).join(ui('、', ', '));
    const metres = lineLengthById.get(line.id) ?? lineLengthMetres(line);
    const dist = metres >= 1000
      ? ui(`约 ${(metres / 1000).toFixed(1)} km`, `~${(metres / 1000).toFixed(1)} km`)
      : metres > 0
        ? ui(`约 ${Math.round(metres)} m`, `~${Math.round(metres)} m`)
        : '';
    stripMeta.textContent = [ui(`${line.stops.length} 站`, enCount(line.stops.length, 'stop', 'stops')), dist].filter(Boolean).join(' · ');

    stripStops.style.color = line.color;
    const nodes: HTMLElement[] = [];
    line.stops.forEach((stop, i) => {
      if (i > 0) {
        nodes.push(
          el(
            'span',
            { class: 'leg-connector', 'aria-hidden': 'true' },
            el('span', { class: 'leg-line' }),
            el('span', { class: 'leg-arrow' }),
          ),
        );
      }
      const seqBadge = el('span', { class: 'stop-seq' }, String(i + 1));
      seqBadge.style.backgroundColor = line.color;
      seqBadge.style.color = contrastInk(line.color);
      const hubLines = stopCountsById.get(stop.id) ?? [];
      const pos = stopPosition(stop);
      const pill = el(
        'button',
        {
          type: 'button',
          class: 'stop-pill',
          disabled: !pos && hubLines.length <= 1,
          'aria-current': activeStopIndex === i ? 'location' : null,
          onclick: () => {
            activeStopIndex = i;
            if (pos) view.focusStop(stop);
            renderRouteStrip();
            syncViewState();
          },
        },
        seqBadge,
        el('span', {}, stop.name || unnamedStop()),
        hubLines.length > 1
          ? el(
              'span',
              {
                class: 'stop-hub-cnt',
                title: ui(`查看经停此站的 ${hubLines.length} 条线路`, `View ${enCount(hubLines.length, 'line', 'lines')} stopping here`),
                onclick: (e: Event) => {
                  e.stopPropagation();
                  activeStopIndex = i;
                  openHubCardForStop(stop, hubLines);
                },
              },
              ui(`${hubLines.length}线`, `${hubLines.length} lines`),
            )
          : null,
      );
      nodes.push(pill);
    });
    stripStops.replaceChildren(...nodes);
  }

  function openHubCardForStop(stop: RouteStop, lines: RouteLine[]): void {
    const pos = stopPosition(stop);
    const wx = pos ? pos[0] : (stop.x ?? view.cx);
    const wy = pos ? pos[1] : (stop.y ?? view.cy);
    card = {
      kind: 'hub',
      hub: { id: stop.id, name: stop.name || unnamedStop(), x: wx, y: wy, lines },
      lines,
      wx,
      wy,
    };
    renderMapCard();
    syncViewState();
  }

  function renderMapCard(): void {
    mapCard.hidden = !card;
    if (!card) return;
    const currentCard = card;

    if (currentCard.kind === 'hub') {
      cardTitle.textContent = ui(`站点 · ${currentCard.hub.name}`, `Stop · ${currentCard.hub.name}`);
      cardSub.textContent = ui(
        `共 ${currentCard.lines.length} 条线路经停此站`,
        `${enCount(currentCard.lines.length, 'line', 'lines')} stop here`,
      );
      cardFoot.replaceChildren(
        el(
          'button',
          {
            type: 'button',
            class: 'btn sm active',
            onclick: () => {
              stationFilterIds = new Set([currentCard.hub.id]);
              stationFilterLabel = ui(`仅看经停：${currentCard.hub.name}`, `Stopping at: ${currentCard.hub.name}`);
              filterDirty = true;
              openDrawer();
              card = null;
              renderAll();
            },
          },
          ui('左侧按站筛选', 'Filter by stop'),
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'btn sm',
            onclick: () => {
              for (const l of currentCard.lines) pinnedLineIds.add(l.id);
              overlapMode = 'focus';
              openDrawer();
              renderAll();
            },
          },
          ui('全部钉选', 'Pin all'),
        ),
      );
    } else {
      cardTitle.textContent = currentCard.title;
      cardSub.textContent = ui(
        `共 ${currentCard.lines.length} 条线路共用此区段`,
        `${enCount(currentCard.lines.length, 'line', 'lines')} share this segment`,
      );
      cardFoot.replaceChildren(
        el(
          'button',
          {
            type: 'button',
            class: 'btn sm',
            onclick: () => {
              pinnedLineIds = new Set(currentCard.lines.map(l => l.id));
              overlapMode = 'focus';
              card = null;
              openDrawer();
              renderAll();
            },
          },
          ui(`钉选这 ${currentCard.lines.length} 条`, `Pin all ${currentCard.lines.length}`),
        ),
      );
    }

    cardList.replaceChildren(
      ...currentCard.lines.map(line => {
        const dot = el('span', { class: 'line-dot', 'aria-hidden': 'true' });
        dot.style.cssText = `width:8px;height:8px;box-shadow:none;background:${line.color}`;
        return el(
          'button',
          {
            type: 'button',
            class: 'map-card-row',
            'aria-selected': String(selectedLineId === line.id),
            onpointerenter: () => { hoverLineId = line.id; syncViewState(); },
            onpointerleave: () => { if (hoverLineId === line.id) { hoverLineId = null; syncViewState(); } },
            onclick: () => selectLine(line, false),
          },
          dot,
          el('span', { class: 'name' }, line.name || unnamedLine()),
          el('span', { class: 'mode-tag' }, lineCategories(line)[0]),
        );
      }),
    );

    repositionCard();
  }

  function repositionCard(): void {
    if (!card || mapCard.hidden) return;
    const { width, height } = view.bounds();
    if (!width || !height) return;
    const [sx, sy] = view.worldToClient(card.wx, card.wy);
    const minLeft = drawerOpen && width > 820 ? 350 : 12;
    const x = Math.max(minLeft, Math.min(width - 274, sx + 18));
    const y = Math.max(76, Math.min(height - 310, sy - 42));
    mapCard.style.left = `${x}px`;
    mapCard.style.top = `${y}px`;
  }

  function selectLine(line: RouteLine | null, frame: boolean): void {
    selectedLineId = line ? line.id : null;
    activeStopIndex = line && line.stops.length ? 0 : null;
    if (line && frame) {
      const { width } = view.bounds();
      const padLeft = drawerOpen && width > 820 ? 336 : 0;
      const padBottom = width > 760 ? 90 : 0;
      view.focusLine(line, padLeft, padBottom);
    }
    renderAll();
  }

  function renderAll(): void {
    drawer.hidden = !drawerOpen || allLines.length === 0;
    drawer.inert = drawer.hidden;
    searchClearBtn.hidden = !search;
    stationFilterBar.hidden = stationFilterIds === null;
    if (stationFilterIds !== null) {
      stationFilterText.textContent = stationFilterLabel;
    }

    renderDockButton();
    renderModeBar();
    sortSelect.value = sortBy;
    renderPinnedBar();
    renderLineList();
    renderRouteStrip();
    renderMapCard();
    syncViewState();
  }

  // ---- Event Wiring ----
  function openDrawer(): void {
    closePopovers();
    drawerOpen = true;
  }

  function collapse(): void {
    if (!drawerOpen) return;
    drawerOpen = false;
    renderAll();
  }

  toggleBtn.onclick = () => {
    if (!allLines.length) return;
    if (drawerOpen) return collapse();
    openDrawer();
    renderAll();
  };
  closeDrawerBtn.onclick = () => {
    collapse();
  };
  searchInput.oninput = () => {
    search = searchInput.value;
    filterDirty = true;
    renderAll();
  };
  searchClearBtn.onclick = () => {
    search = '';
    searchInput.value = '';
    filterDirty = true;
    renderAll();
    searchInput.focus();
  };
  for (const btn of modeButtons) {
    btn.onclick = () => {
      const group = btn.dataset.modeGroup as ModeGroupId;
      if (!MODE_GROUPS[group]) return;
      if (activeModeGroups.has(group)) activeModeGroups.delete(group);
      else activeModeGroups.add(group);
      filterDirty = true;
      renderAll();
    };
  }
  showAllBtn.onclick = () => {
    overlapMode = overlapMode === 'parallel' ? 'focus' : 'parallel';
    card = null;
    renderAll();
  };
  sortSelect.onchange = () => {
    sortBy = (sortSelect.value as SortKey) || 'default';
    filterDirty = true;
    renderAll();
  };
  stationFilterClear.onclick = () => {
    stationFilterIds = null;
    stationFilterLabel = '';
    filterDirty = true;
    renderAll();
  };
  clearPinsBtn.onclick = () => {
    pinnedLineIds.clear();
    renderAll();
  };
  for (const box of [optDim, optFoldBus, optHubs]) {
    box.onchange = () => {
      renderRouteStrip();
      syncViewState();
    };
  }
  stripFitBtn.onclick = () => {
    const line = selectedLineId !== null ? allLines.find(l => l.id === selectedLineId) : undefined;
    if (line) selectLine(line, true);
  };
  stripCloseBtn.onclick = () => selectLine(null, false);
  const enableHorizontalWheel = (target: HTMLElement, scroller: HTMLElement): void => {
    target.addEventListener('wheel', (e: WheelEvent) => {
      if (scroller.scrollWidth <= scroller.clientWidth) return;
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? scroller.clientWidth : 1;
      const delta = e.deltaY * unit;
      if (!delta) return;
      e.preventDefault();
      scroller.scrollLeft += delta;
    }, { passive: false });
  };
  enableHorizontalWheel(routeStrip, stripStops);
  enableHorizontalWheel(pinnedPills, pinnedPills);
  cardClose.onclick = () => {
    card = null;
    renderMapCard();
    syncViewState();
  };

  function findStationMatch(
    stationIdOrName: number | string,
    fallbackName?: string,
    pos?: [number, number],
  ): { stop: RouteStop; lines: RouteLine[] } | null {
    if (typeof stationIdOrName === 'number') {
      const byIdLines = stopCountsById.get(stationIdOrName);
      const anchor = stopGroupAnchorById.get(stationIdOrName);
      if (byIdLines?.length && anchor) return { stop: anchor.stop, lines: byIdLines };
    }
    const target = (typeof stationIdOrName === 'string' ? stationIdOrName : fallbackName ?? '').trim();
    if (!target) return null;
    const candidates: { stop: RouteStop; pos: [number, number] | null; lines: RouteLine[] }[] = [];
    for (const [groupId, anchor] of stopGroupAnchorById) {
      if (anchor.stop.name !== target) continue;
      const lines = stopCountsById.get(groupId);
      if (lines?.length) candidates.push({ stop: anchor.stop, pos: anchor.pos, lines });
    }
    if (!candidates.length) return null;
    if (candidates.length === 1) {
      const only = candidates[0];
      if (pos && only.pos && Math.hypot(only.pos[0] - pos[0], only.pos[1] - pos[1]) > 250) return null;
      return { stop: only.stop, lines: only.lines };
    }
    if (!pos) return null;
    let best: (typeof candidates)[number] | null = null;
    let bestDist = Infinity;
    let secondDist = Infinity;
    for (const c of candidates) {
      if (!c.pos) continue;
      const d = Math.hypot(c.pos[0] - pos[0], c.pos[1] - pos[1]);
      if (d < bestDist) {
        secondDist = bestDist;
        bestDist = d;
        best = c;
      } else if (d < secondDist) {
        secondDist = d;
      }
    }
    if (!best || bestDist === secondDist || bestDist > 250) return null;
    return { stop: best.stop, lines: best.lines };
  }

  function linesForStation(stationIdOrName: number | string, fallbackName?: string, pos?: [number, number]): RouteLine[] {
    return findStationMatch(stationIdOrName, fallbackName, pos)?.lines ?? [];
  }

  function matchStations(stations: StationLookupTarget[]): { stopIds: Set<number>; lines: RouteLine[] } {
    const stopIds = new Set<number>();
    const seenLine = new Set<number>();
    const lines: RouteLine[] = [];
    for (const s of stations) {
      const key = s.id ?? s.name;
      if (key === undefined || key === '') continue;
      const match = findStationMatch(key, s.name, s.pos);
      if (!match) continue;
      stopIds.add(match.stop.id);
      for (const line of match.lines) {
        if (!seenLine.has(line.id)) {
          seenLine.add(line.id);
          lines.push(line);
        }
      }
    }
    return { stopIds, lines };
  }

  function linesForStations(stations: StationLookupTarget[]): RouteLine[] {
    return matchStations(stations).lines;
  }

  return {
    setRoutes(doc: RouteDocument | undefined) {
      allLines = doc?.lines ?? [];
      filterDirty = true;
      activeModeGroups = new Set();
      sortBy = 'default';
      drawerOpen = false;
      search = '';
      searchInput.value = '';
      stationFilterIds = null;
      stationFilterLabel = '';
      overlapMode = 'focus';
      selectedLineId = null;
      pinnedLineIds = new Set();
      hoverLineId = null;
      activeStopIndex = null;
      card = null;
      hoverTip.hidden = true;
      rebuildStationIndex();
      renderAll();
    },

    handlePick(hit: LinePickResult) {
      if (hit.kind === 'hub') {
        card = { kind: 'hub', hub: hit.hub, lines: hit.lines, wx: hit.x, wy: hit.y };
        renderMapCard();
        syncViewState();
      } else if (hit.lines.length === 1) {
        card = null;
        selectLine(hit.lines[0], false);
      } else {
        card = { kind: 'lines', title: ui('途经此处的线路', 'Lines along this corridor'), lines: hit.lines, wx: hit.x, wy: hit.y };
        renderMapCard();
        syncViewState();
      }
    },

    handleHover(hover: LineHoverResult | null) {
      hoverTip.hidden = !hover;
      if (!hover) return;
      const { width } = view.bounds();
      hoverTip.textContent = hover.text;
      hoverTip.style.left = `${Math.min(Math.max(8, width - 220), hover.sx + 14)}px`;
      hoverTip.style.top = `${Math.max(10, hover.sy - 30)}px`;
    },

    repositionCard,

    openForStation(stationIdOrName: number | string, fallbackName?: string, pos?: [number, number]): boolean {
      const match = findStationMatch(stationIdOrName, fallbackName, pos);
      if (!match) return false;
      const name = match.stop.name || unnamedStop();
      stationFilterIds = new Set([match.stop.id]);
      stationFilterLabel = ui(`仅看经停：${name}`, `Stopping at: ${name}`);
      filterDirty = true;
      openDrawer();
      renderAll();
      return true;
    },

    openForPlace(placeName: string, stations: StationLookupTarget[]): boolean {
      const { stopIds, lines } = matchStations(stations);
      if (!stopIds.size || !lines.length) return false;
      stationFilterIds = stopIds;
      stationFilterLabel = ui(`相关线路：${placeName}`, `Lines for: ${placeName}`);
      filterDirty = true;
      openDrawer();
      renderAll();
      return true;
    },

    linesForStation,
    linesForStations,

    collapse,

    handleEscape(): boolean {
      if (card) {
        card = null;
        renderMapCard();
        syncViewState();
        return true;
      }
      if (selectedLineId !== null) {
        selectLine(null, false);
        return true;
      }
      return false;
    },

    clearTransient() {
      card = null;
      hoverLineId = null;
      hoverTip.hidden = true;
      renderMapCard();
      syncViewState();
    },
  };
}
