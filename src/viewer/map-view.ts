import { interpolateCamera, type CameraPose } from './camera-motion.ts';
import { ui } from './site-language.ts';
import { COVER_EDGE, encodeCover } from './map-cover.ts';
import { labelText, missionEntities, resourceKey } from './resource-names.ts';
import { plotSurfaces } from './plot-surfaces.ts';
import { industrialSurface } from '../shared/plot-surfaces.ts';
import { localResourcePath } from '../shared/resource-id.ts';
import { roadJunctions } from './road-junctions.ts';
import type { JunctionPatch, RoadJunctionsResult } from './road-junctions.ts';
import { buildTownAreas } from './town-areas.ts';
import type { HouseTile, TownAreaTile } from './town-areas.ts';
import { headquartersShape } from './headquarters.ts';
import { landmarkConstruction, placedLandmarks } from './landmarks.ts';
import { contourInterval, displayedInterval, drawContours, drawGrid } from './topography.ts';
import type { ContourTile } from './topography.ts';
// Canvas map renderer: climate palettes, north up by default. Ported from tf3-experiments/industry4-analysis/save-map.html.
// Close up, station and depot buildings are drawn from the asset pack's top-view plans using the world matrices
// read from the save; anything without a plan keeps the simplified drawing.
import {
  indexInfrastructure,
  drawInfraParts,
  drawBuoys,
  drawBuoyMarkers,
  drawSpanLines,
  infrastructureVisible,
  NEAR_INFRA,
  ROUTE_PLAN_ZOOM,
  RAIL_DETAIL_ZOOM,
} from './infrastructure.ts';
import type { IndexedInfrastructure, WarehouseSite } from './infrastructure.ts';
import { climates } from './climates.ts';
import {
  elevationScale,
  depthScale,
  drawFineShore,
  drawShoreline,
  fadeBetween,
  makeBase,
  terrainColors,
} from './terrain.ts';
import type {
  ClimateColors,
  CoarseShoreTile,
  DepthScaleResult,
  ElevationScaleResult,
  FineShoreTile,
} from './terrain.ts';
import { iconCatalog } from './icons.ts';
import { indexShoreTiles } from '../shared/shore4.ts';
import { industryDefinition } from './industries.ts';
import { industryType } from '../shared/industry.ts';
import { loadCatalog, loadShape, indexInstances, sampleEdge, offsetPath } from './assets.ts';
import type {
  AssetCatalog,
  IndexedInstance,
  IndexedInstances,
  InfrastructureCatalogAsset,
  ModelKind,
  ParsedShape,
  RoutePlan,
} from './assets.ts';
import type {
  CityRecord,
  FacilityRecord,
  FacilitySlot,
  MapData,
  NetworkEdge,
  PlotRing,
  PlotSurfaceId,
  ShoreTile,
  TerrainBounds,
  TownBlock,
} from '../shared/types.ts';
import type { LandmarkDefinition, LandmarkPlan, ResourceDictionary } from './types.ts';

export type MarkerDisplayMode = 'auto' | 'overview' | 'hidden';
export type MapFraming = 'initial' | 'cover' | 'contain';

export interface MapPoint {
  x: number;
  y: number;
  name: string;
  path?: string;
  axes?: number[];
  slots?: FacilitySlot[];
  plots?: PlotRing[];
  plotSurfaces?: Record<number, PlotSurfaceId>;
  entityId?: number;
  baseResource?: true;
  city?: boolean;
  buildings?: number;
  population?: number;
  station?: boolean;
  warehouse?: FacilityRecord | null;
  warehouseSite?: WarehouseSite | null;
  industry?: string | null;
  planId?: string;
  icon?: string;
  waterSite?: boolean;
  landmark?: LandmarkDefinition;
  plan?: LandmarkPlan | null;
  level?: number;
  shape?: ParsedShape | null;
  shapeReady?: Promise<void>;
  hqSite?: FacilityRecord;
  hqWorldRadius?: number;
  savedName?: string;
  resourceKey?: string | null;
  missionKey?: string;
  missionName?: string | null;
  typeName?: string | null;
  resourceId?: string;
  depth?: number;
  asset?: InfrastructureCatalogAsset;
}

export interface MapViewOptions {
  isEnabled: (layer: string) => boolean;
  markerModes: Record<string, MarkerDisplayMode>;
  industryFilter: () => string;
  onInfo: (point: MapPoint | null) => void;
  onCameraChange: (reason?: 'animation' | 'resize') => void;
  onZoom: (zoom: number, interval: number) => void;
}

export interface MarkerStyleGroup {
  icon: number;
  name: number;
}

export interface MarkerStylesResult {
  city: MarkerStyleGroup;
  industry: MarkerStyleGroup;
  station: MarkerStyleGroup;
  landmark: MarkerStyleGroup;
  infra: MarkerStyleGroup;
  other: MarkerStyleGroup;
}

interface SitePlot {
  path: Path2D;
  bounds: [number, number, number, number];
  layer: 'industry' | 'infra' | 'fac';
  point: MapPoint;
  industry: string | null | undefined;
  fill: string;
  stroke: string | undefined;
  underlay: boolean;
}

interface EdgePath extends Path2D {
  any?: boolean;
}

interface EdgeCell {
  edges: NetworkEdge[];
  paths: Map<string, EdgePath>;
  box: [number, number, number, number];
  overviewRoads?: Map<number, Path2D>;
  junctions?: JunctionPatch[];
}

interface EdgeIndex {
  cells: EdgeCell[];
  all: EdgeCell;
}

interface ExtendedInfrastructure extends IndexedInfrastructure {
  surfaceIndex: EdgeIndex;
  bridgeIndex: EdgeIndex;
  unstyledTunnels: EdgeIndex;
  unstyledTunnelsBeforeRailDetail: EdgeIndex;
}

interface MapArt {
  catalog: AssetCatalog;
  instances: IndexedInstances;
  aprons: HouseTile[];
  facilityFootprints: HouseTile[];
  plans: RoutePlan[];
  infra: ExtendedInfrastructure;
  junctions: RoadJunctionsResult;
  shapes: Map<string, ParsedShape | null>;
  industryShapes: Map<string, ParsedShape | null>;
  industryBases: Map<string, ParsedShape | null>;
}

interface PanRasterCache {
  canvas: HTMLCanvasElement;
  valid: boolean;
  cx: number;
  cy: number;
  scale: number;
  dpr: number;
  originX: number;
  originY: number;
}

interface LabelHit {
  x: number;
  y: number;
  right: number;
  p: MapPoint;
}

interface IconHit {
  x: number;
  y: number;
  p: MapPoint;
}

interface PinchState {
  d: number;
  x: number;
  y: number;
}

interface FallbackOp {
  kind: ModelKind;
  x: number;
  y: number;
  under?: boolean;
  draw(ctx: CanvasRenderingContext2D, h: PainterHelper): void;
}

interface PainterHelper {
  box(x: number, y: number, w: number, hh: number, color: string): void;
  roof(x: number, y: number, w: number, hh: number): void;
}

interface AirLaneSurface {
  path: Path2D;
  width: number;
  color: string;
}

interface AirLaneMarking {
  path: Path2D;
  width: number;
  color: string;
  dash: number[];
}

interface AirLaneTile {
  bounds: [number, number, number, number];
  surfaces: AirLaneSurface[];
  markings: AirLaneMarking[];
}

type Bounds4 = [number, number, number, number];

const CELL = 384, MAX_CELLS = 48; // edge grid for culling and cached paths

const RAIL_INK = '#211f29';
function networkWidth(kind: number, z: number): number {
  return kind ? Math.hypot(2.65, 1.5 / z) : Math.hypot(1.6, .9 / z);
}

// Five schematic line weights. A 16 m, 50 km/h street keeps the default stroke.
export function roadWeight(plan?: { width?: number; speedKmh?: number }): number {
  if (!plan?.width) return 1;
  const steps = Math.round((plan.width - 16) / 8 + ((plan.speedKmh ?? 50) - 50) / 20);
  return 1 + .22 * Math.min(3, Math.max(-1, steps));
}

const KINDS: Record<string, string> = { rail: ui('火车站', 'Train station'), air: ui('机场', 'Airport'), street: ui('汽车站', 'Bus station'), water: ui('港口', 'Port') };
const BUILDING_ZOOM = .16, FACILITY_LABEL_ZOOM = .45;
// CSS pixels per world metre. Leave an icon-only range between names and the network overview.
const labelOpacity = (z: number): number => fadeBetween(z, .06, .08);

const iconImages = new Map<string, HTMLImageElement>();
const iconWaiters = new Set<() => void>();
let iconsRequested = false;
function loadIcons(): void {
  if (iconsRequested) return;
  iconsRequested = true;
  for (const [id, { svg }] of Object.entries({ ...iconCatalog, warehouse: { svg: '/warehouse-marker.svg' } })) {
    const img = new Image(96, 96);
    img.onload = () => { iconImages.set(id, img); iconWaiters.forEach(f => f()); };
    img.src = svg;
  }
}

const ASSET_GROUP_LABELS: Record<string, string> = {
  warehouse: ui('仓库', 'Warehouse'), bridge: ui('桥梁', 'Bridge'), tunnel: ui('隧道', 'Tunnel'), crossing: ui('平交道口', 'Level crossing'), buoy: ui('航道浮标', 'Navigation buoy'),
};

export function facilityKind(p: MapPoint): string {
  if (p.landmark) {
    if (p.landmark.main) return ui('地标', 'Landmark');
    if (p.level === 4) return ui('地标 · 已完工', 'Landmark · Complete');
    if (p.level !== undefined && p.level >= 1 && p.level <= 3) return ui(`地标 · 施工阶段 ${p.level}`, `Landmark · Construction stage ${p.level}`);
    return p.level === 0 ? ui('地标 · 待施工', 'Landmark · Awaiting construction') : ui('地标 · 施工进度未知', 'Landmark · Construction progress unknown');
  }
  if (p.typeName) return p.typeName;
  const a = localResourcePath(p.path || '').split('/');
  if (p.asset) return ASSET_GROUP_LABELS[p.asset.group] || ui('设施', 'Facility');
  if (a[0] === 'stations') return KINDS[a[1]] || ui('车站', 'Station');
  if (a[0] === 'depots') return ui('维护设施', 'Depot');
  if (a[0] === 'warehouses') return ui('仓库', 'Warehouse');
  if (p.industry) return ui('产业', 'Industry');
  return ui('设施', 'Facility');
}

function prepareLabel(p: MapPoint, packages?: string[], mission?: Record<string, string> | null): void {
  let id = p.path || '';
  if (p.landmark) {
    const path = p.landmark.construction;
    id = p.landmark.scope + '::/' + (path.startsWith('landmarks/') ? path : 'landmarks/' + path);
  } else if (p.baseResource) id = 'base::/' + id;
  p.savedName = p.name;
  p.resourceId = (localResourcePath(id).split('/').pop() || '').replace(/\.[^.]+$/, '');
  p.resourceKey = resourceKey(id, packages);
  p.missionKey = p.entityId !== undefined ? mission?.[String(p.entityId)] : undefined;
}

export function localizePoint(p: MapPoint, dictionary?: ResourceDictionary | null): void {
  if (p.city) return;
  p.typeName = labelText(dictionary, p.resourceKey);
  p.missionName = labelText(dictionary, p.missionKey);
  // A town-name template cannot be expanded without a verified town association.
  const transport = Boolean(p.station || p.warehouse || localResourcePath(p.path || '').startsWith('depots/'));
  p.name = p.savedName || p.missionName || p.typeName || (transport ? facilityKind(p) : (p.resourceId || ''));
}

function largestCity(cities: CityRecord[]): CityRecord | null {
  const byPop = cities.every(c => Number.isFinite(c.population));
  return cities.reduce((best: CityRecord | null, city) => {
    if (!best) return city;
    return (byPop ? (city.population ?? 0) > (best.population ?? 0) : city.buildings > best.buildings) ? city : best;
  }, null);
}

// Move only as far as needed to put the city in the central two thirds,
// stopping at the map edge so the initial view still fills the canvas.
function includeCity(center: number, city: number, visible: number, extent: number): number {
  const delta = city - center;
  const shift = Math.max(0, Math.abs(delta) - visible / 3);
  const available = Math.max(0, (extent - visible) / 2);
  return center + Math.sign(delta) * Math.min(shift, available);
}

// Put the fixed-size industry badge beside the footprint. Its hit target uses the same offset.
function industryBadgeOffset(p: MapPoint, v: MapView): number {
  if (!p.industry || v.z >= INDUSTRY_ZOOM) return 0;
  const base = p.planId ? v.art?.industryBases.get(p.planId) : undefined;
  if (!base) return p.plots?.length ? 10 : 0;
  return 10 + v.z * footprintRight(p.axes!, base.bounds, v);
}

// Right edge in screen-axis metres for a plan whose SVG Y points down.
function footprintRight([ax, ay, bx, by]: NonNullable<MapPoint['axes']>, [left, top, right, bottom]: Bounds4, v: MapView): number {
  const [a, b] = v.basis;
  const u = a * ax + b * ay, w = -(a * bx + b * by);
  return Math.max(u * left, u * right) + Math.max(w * top, w * bottom);
}

function sitePaint(
  point: MapPoint,
  surface: PlotSurfaceId | false | undefined,
  field: boolean,
  airport: boolean,
): [string, string?] {
  const color = surface ? plotSurfaces[surface] : undefined;
  if (point.industry) {
    if (point.waterSite) return ['rgba(124,213,202,.30)', 'rgba(183,236,222,.92)'];
    if (color) return [color, surface === 'forest' ? 'rgba(78,101,48,.70)' : 'rgba(100,83,66,.70)'];
    return field ? ['rgba(111,144,68,.42)', 'rgba(78,101,48,.70)'] : ['rgba(155,132,107,.48)', 'rgba(100,83,66,.70)'];
  }
  if (color) return [color];
  if (airport) return [field ? 'rgba(95,138,72,.38)' : '#b6b2a3'];
  if (localResourcePath(point.path || '').startsWith('stations/street/')) return [plotSurfaces.asphalt];
  return ['#a8a59b', '#726f63'];
}

export function buildPoints(map: MapData, dictionary?: ResourceDictionary | null): MapPoint[] {
  const points: MapPoint[] = map.fac.filter(p => !landmarkConstruction(p.path)).map(p => {
    const t = industryType(p.path);
    const entry = industryDefinition(p.path);
    const local = localResourcePath(p.path);
    const warehouse = local.startsWith('warehouses/') ? p : null;
    const icon = warehouse ? 'warehouse' : entry?.icon || (t && Object.hasOwn(iconCatalog, t) ? t : 'unknown');
    return {
      ...p,
      name: p.name || '',
      warehouse,
      station: local.startsWith('stations/'),
      industry: t,
      planId: entry?.id,
      icon,
    };
  });
  for (const lm of placedLandmarks(map)) {
    const point: MapPoint = { ...lm, name: lm.name || '' };
    if (lm.hqSite) {
      const site = lm.hqSite;
      // Before art loads, bound the occupied 8 m grid by the largest module and its fence.
      const [a, b, c, d] = site.axes;
      let radius = 0;
      for (const [id] of site.slots) {
        const cell = Math.floor(id / 320);
        const x = (cell % 200 - 100) * 8, y = (Math.floor(cell / 200) - 100) * 8;
        radius = Math.max(radius, Math.hypot(site.x + a * x + c*y - lm.x, site.y + b * x + d*y - lm.y));
      }
      point.hqWorldRadius = radius + 64 * Math.hypot(...site.axes);
    }
    points.push(point);
  }
  const mission = missionEntities(map.packages);
  for (const p of points) {
    prepareLabel(p, map.packages, mission);
    localizePoint(p, dictionary);
  }
  points.push(...map.cities.map(c => ({ ...c, name: c.name || ui('未命名城市', 'Unnamed city'), city: true })));
  return points;
}

// The camera reflects world Y, then rotates clockwise. The resulting matrix
// is its own inverse, so projection and picking use the same basis.
const cardinalBases = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;
function rotationBasis(angle: number): readonly [number, number] {
  if (angle % 90 === 0) return cardinalBases[angle / 90];
  const radians = angle * Math.PI / 180;
  return [Math.cos(radians), Math.sin(radians)];
}

export function normalizeAngle(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  const remainder = angle % 360;
  return remainder < 0 ? (remainder + 360) % 360 : remainder;
}

function orientedSize(width: number, height: number, angle = 0) {
  const [a, b] = rotationBasis(angle);
  return { width: Math.abs(a) * width + Math.abs(b) * height, height: Math.abs(b) * width + Math.abs(a) * height };
}

export function wholeMapSize(terrain: TerrainBounds, metresPerPixel: number, angle = 0): { width: number; height: number } {
  const size = orientedSize(terrain.w * 8, terrain.h * 8, angle);
  return { width: Math.ceil(size.width / metresPerPixel), height: Math.ceil(size.height / metresPerPixel) };
}

// Zoom is measured in CSS pixels per metre. Use the opening crop as the overview
// reference so a small map on a wide screen also starts with just city annotations.
export function markerStyles(
  v: Pick<MapView, 'z' | 'openingZoom' | 'markerModes' | 'isEnabled' | 'industryFilter'>,
  labels = true,
): MarkerStylesResult {
  const opening = v.openingZoom;
  const overview = Math.min(.08, opening);
  const icons = fadeBetween(v.z, .44 * overview, .56 * overview);
  const names = labels ? fadeBetween(v.z, .75 * overview, overview) : 0;
  const detail = fadeBetween(v.z, Math.max(.1, opening * 1.25), Math.max(.14, opening * 1.75));
  function facility(group: string, layer: string): MarkerStyleGroup {
    const mode = v.markerModes[group] || 'auto';
    if (!labels || !v.isEnabled(layer) || mode === 'hidden') return { icon: 0, name: 0 };
    const icon = mode === 'overview' ? icons : detail;
    const nameZoom = group === 'industry' ? .13 : FACILITY_LABEL_ZOOM;
    return { icon, name: v.z >= nameZoom || (group === 'industry' && v.industryFilter()) ? Math.min(names, icon) : 0 };
  }
  return {
    city: { icon: v.isEnabled('city') ? icons : 0, name: v.isEnabled('cityNames') ? names : 0 },
    industry: facility('industry', 'industry'),
    station: facility('station', 'fac'),
    infra: facility('other', 'infra'),
    landmark: facility('other', 'landmarks'),
    other: facility('other', 'fac'),
  };
}

export class MapView {
  cv: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  onInfo: (point: MapPoint | null) => void;
  onZoom: (zoom: number, interval: number) => void;
  onCameraChange: (reason?: 'animation' | 'resize') => void;
  isEnabled: (layer: string) => boolean;
  industryFilter: () => string;
  markerModes: Record<string, MarkerDisplayMode>;
  map: MapData | null = null;
  points: MapPoint[] = [];
  industries: MapPoint[] = [];
  landmarks: MapPoint[] = [];
  sitePlots: SitePlot[] = [];
  airLanes: AirLaneTile[] = [];
  cx = 0;
  cy = 0;
  z = 1;
  angle = 0;
  get basis() { return rotationBasis(this.angle); }
  projectDelta(x: number, y: number): [number, number] {
    const [a, b] = this.basis;
    return [a * x + b * y, b * x - a * y];
  }
  openingZoom = 1;
  framing: MapFraming | null = null;
  drag: [number, number, number, number] | null = null;
  pinch: PinchState | null = null;
  art: MapArt | null = null;
  climate = 'temperate';
  industryStyle = 'middle';
  dictionary: ResourceDictionary | null | undefined = undefined;
  contourInterval = 20;
  contourTiles = new Map<string, ContourTile>();
  scaleZoom: number | null = null;
  shoreTiles = new Map<number, CoarseShoreTile | FineShoreTile | null>();
  fineShore: Map<number, ShoreTile> | undefined = undefined;
  terrainColors!: ClimateColors;
  bathymetry: DepthScaleResult | null = null;
  elevation!: ElevationScaleResult;
  base!: HTMLCanvasElement;
  overviews: HTMLCanvasElement[] = [];
  edges!: EdgeIndex;
  townBlockTiles: HouseTile[] = [];
  townAreas: TownAreaTile[] = [];
  catalogReady: Promise<void> = Promise.resolve();
  panRaster: PanRasterCache | null = null;
  private motion: {
    from: CameraPose;
    to: CameraPose;
    start: number;
    duration: number;
    framing: MapFraming | null;
    repeat?: 'rotate' | 'zoom';
  } | null = null;
  frame = 0;
  finishShore = false;
  labelHits: LabelHit[] = [];
  iconHits: IconHit[] = [];
  infraMarkersVisible = false;
  fallbacks = new WeakMap<FacilityRecord, { ops: FallbackOp[]; art: MapArt | null }>();
  redraw: () => void;
  resizeObserver: ResizeObserver;

  constructor(
    canvas: HTMLCanvasElement,
    {
      onInfo = () => {},
      onZoom = () => {},
      onCameraChange = () => {},
      isEnabled = () => true,
      industryFilter = () => '',
      markerModes = {},
    }: Partial<MapViewOptions> = {},
  ) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.onInfo = onInfo;
    this.onZoom = onZoom;
    this.isEnabled = isEnabled;
    this.industryFilter = industryFilter;
    this.onCameraChange = onCameraChange;
    this.markerModes = markerModes;
    this.redraw = () => this.draw();
    iconWaiters.add(this.redraw);
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      this.zoom(Math.exp(-.0015 * e.deltaY), e.offsetX, e.offsetY);
    }, { passive: false });
    canvas.addEventListener('dblclick', e => {
      if (e.button === 0) { e.preventDefault(); this.zoom(1.6, e.offsetX, e.offsetY); }
    });
    const pointers = new Map<number, [number, number]>();
    let rotation: { pointer: number; x: number; angle: number } | null = null;
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    canvas.addEventListener('auxclick', e => { if (e.button === 1) e.preventDefault(); });
    canvas.addEventListener('pointerdown', e => {
      if (rotation) return;
      const rightPan = e.pointerType === 'mouse' && e.button === 2;
      if (e.button === 0 || e.button === 1 || rightPan) this.stopCameraMotion();
      if (e.pointerType === 'mouse' && e.button === 1 && this.map && !pointers.size) {
        e.preventDefault();
        rotation = { pointer: e.pointerId, x: e.clientX, angle: this.angle };
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      if (e.button !== 0 && !rightPan) return;
      pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
      canvas.setPointerCapture(e.pointerId);
      if (pointers.size === 1) this.drag = [e.clientX, e.clientY, this.cx, this.cy];
      else { this.endDrag(); this.pinch = this.pinchState(pointers); }
    });
    canvas.addEventListener('pointermove', e => {
      if (rotation?.pointer === e.pointerId) {
        if (!(e.buttons & 4)) { rotation = null; return; }
        const angle = rotation.angle + (e.clientX - rotation.x) / 2;
        this.setCamera(this.cx, this.cy, this.z, angle);
        return;
      }
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
      if (pointers.size === 2 && this.pinch) {
        const now = this.pinchState(pointers);
        if (this.pinch.d && now.d) this.zoom(now.d / this.pinch.d, this.pinch.x, this.pinch.y, now.x, now.y);
        this.pinch = now;
      } else if (this.drag) {
        const dx = e.clientX - this.drag[0], dy = e.clientY - this.drag[1];
        if (dx || dy) this.framing = null;
        const [wx, wy] = this.projectDelta(dx, dy);
        this.cx = this.drag[2] - wx / this.z;
        this.cy = this.drag[3] - wy / this.z;
        this.draw(true);
      }
    });
    const up = (e: PointerEvent) => {
      if (rotation?.pointer === e.pointerId) { rotation = null; return; }
      if (!pointers.has(e.pointerId)) return;
      if (e.button === 0 && this.drag && Math.hypot(e.clientX - this.drag[0], e.clientY - this.drag[1]) < 4 && this.map) {
        this.pick(e.offsetX, e.offsetY);
      }
      if (this.drag && (this.cx !== this.drag[2] || this.cy !== this.drag[3])) this.onCameraChange();
      pointers.delete(e.pointerId);
      this.endDrag(); this.pinch = null;
    };
    canvas.addEventListener('pointerup', up);
    const cancel = (e: PointerEvent) => {
      if (rotation?.pointer === e.pointerId) rotation = null;
      if (!pointers.delete(e.pointerId)) return;
      this.endDrag(); this.pinch = null;
    };
    canvas.addEventListener('pointercancel', cancel);
    canvas.addEventListener('lostpointercapture', cancel);
    this.resizeObserver = new ResizeObserver(() => {
      const framing = this.motion?.framing ?? this.framing;
      if (framing) {
        const { cx, cy, z, motion } = this;
        this.fit(framing);
        if ((motion && !this.motion) || cx !== this.cx || cy !== this.cy || z !== this.z) this.onCameraChange('resize');
      }
      else this.draw();
    });
    this.resizeObserver.observe(canvas);
  }

  destroy(): void {
    this.motion = null;
    cancelAnimationFrame(this.frame);
    iconWaiters.delete(this.redraw);
    this.resizeObserver.disconnect();
  }

  pinchState(pointers: Map<number, [number, number]>): PinchState {
    const [[x1, y1], [x2, y2]] = [...pointers.values()];
    return { d: Math.hypot(x2 - x1, y2 - y1) || 1, x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
  }

  setDictionary(dictionary: ResourceDictionary | null | undefined): void {
    this.dictionary = dictionary;
    for (const p of this.points) localizePoint(p, dictionary);
    if (this.map) this.draw();
  }

  setMap(map: MapData): void {
    this.motion = null;
    loadIcons();
    this.angle = 0;
    this.map = map;
    const airportEdges = map.edges.filter(e => e[9]);
    this.airLanes = indexAirLanes(airportEdges);
    this.points = buildPoints(map, this.dictionary);
    const t = map.terrain;
    this.industries = this.points.filter(p => p.industry);
    for (const p of this.industries) {
      const col = Math.floor((p.x - t.left) / 8), row = Math.floor((t.top - p.y) / 8);
      p.waterSite = col >= 0 && col < t.w && row >= 0 && row < t.h && t.pixels[row * t.w + col] === 0;
    }
    this.sitePlots = [];
    for (const point of this.points) {
      for (const [index, ring] of (point.plots || []).entries()) {
        const path = new Path2D(), bounds: Bounds4 = [Infinity, Infinity, -Infinity, -Infinity];
        for (let i = 1; i < ring.length; i += 2) {
          const x = ring[i], y = ring[i + 1];
          if (i === 1) path.moveTo(x, y); else path.lineTo(x, y);
          bounds[0] = Math.min(bounds[0], x); bounds[1] = Math.min(bounds[1], y);
          bounds[2] = Math.max(bounds[2], x); bounds[3] = Math.max(bounds[3], y);
        }
        path.closePath();
        const airport = Boolean(point.station && localResourcePath(point.path || '').startsWith('stations/air/'));
        const field = ring[0] === 1;
        const surface = point.plotSurfaces?.[index] || (point.industry && field ? industrialSurface(point.industry) : undefined);
        const [fill, stroke] = sitePaint(point, surface, field, airport);
        const layer = point.industry ? 'industry' : point.warehouse ? 'infra' : 'fac';
        this.sitePlots.push({ path, bounds, layer, point, industry: point.industry, fill, stroke, underlay: airport && field });
      }
    }
    // Airport grass can precede or follow the individual module plots in the save.
    this.sitePlots.sort((a, b) => Number(b.underlay) - Number(a.underlay));
    this.landmarks = this.points.filter(p => p.landmark);
    this.contourInterval = contourInterval(map.terrain.pixels);
    this.contourTiles = new Map();
    this.scaleZoom = null;
    this.shoreTiles = new Map();
    this.fineShore = map.terrain.shore4 ? indexShoreTiles(map.terrain.shore4, map.terrain) : undefined;
    this.refreshTerrain();
    this.edges = edgeIndex(map.edges);
    this.townBlockTiles = indexBlockTiles(map.townBlocks);
    this.townAreas = buildTownAreas(this.townBlockTiles, map.terrain, map.edges);
    this.art = null;
    this.fallbacks = new WeakMap();
    this.fit('initial');
    this.catalogReady = loadCatalog().then(catalog => {
      if (this.map !== map) return;
      const instances = indexInstances(map, catalog);
      this.airLanes = indexAirLanes(airportEdges, catalog.routes);
      const aprons = indexBlockTiles(instances.list.filter(s => s.style === 'apron').map(instanceBlock));
      const facilityFootprints = indexBlockTiles(instances.list.filter(s => s.style !== 'apron').map(instanceBlock));
      const plans = [...new Set(
        map.edges.filter(e => !e[9]).map(e => (e[10] ? catalog.routes[e[10]] : undefined)).filter((p): p is RoutePlan => Boolean(p)),
      )].sort((a, b) => b.width - a.width);
      const rawInfra = indexInfrastructure(map, catalog);
      for (const point of this.points) if (point.warehouse) point.warehouseSite = rawInfra.warehouses.get(point.warehouse) ?? null;
      const tunnels = rawInfra.spans.filter(span => span.asset.group === 'tunnel');
      const infra: ExtendedInfrastructure = {
        ...rawInfra,
        surfaceIndex: rawInfra.spans.length ? edgeIndex(rawInfra.surfaceEdges) : this.edges,
        bridgeIndex: edgeIndex(rawInfra.bridgeEdges),
        unstyledTunnels: edgeIndex(tunnels.filter(span => span.detailZoom > RAIL_DETAIL_ZOOM).map(span => span.e)),
        unstyledTunnelsBeforeRailDetail: edgeIndex(tunnels.filter(span => span.detailZoom > ROUTE_PLAN_ZOOM).map(span => span.e)),
      };
      this.art = {
        catalog,
        instances,
        aprons,
        facilityFootprints,
        plans,
        infra,
        junctions: roadJunctions(map, catalog.routes),
        shapes: new Map(),
        industryShapes: new Map(),
        industryBases: new Map(),
      };
      this.fallbacks = new WeakMap();
      this.draw();
    });
  }

  get landmarkArtReady(): Promise<void[]> {
    return Promise.all(this.landmarks.filter(p => p.plan || p.hqSite).map(p => loadLandmark(this, p)));
  }

  get mapArtReady(): Promise<(ParsedShape | null)[] | undefined> {
    const map = this.map;
    return this.catalogReady.then(() => {
      if (this.map !== map || !this.art) return undefined;
      const { catalog, instances, shapes, industryBases } = this.art;
      const models = new Set(instances.list.filter(s => s.plan).map(s => s.model));
      const ids = new Set(
        this.industries.map(p => p.planId).filter((id): id is string => Boolean(id && catalog.industries?.[id]?.middle)),
      );
      return Promise.all([
        ...Array.from(models, id => loadInto(shapes, id, catalog.buildings[id].svg, this.redraw)),
        ...Array.from(ids, id => loadInto(industryBases, id, catalog.industries![id].middle!, this.redraw)),
      ]);
    });
  }

  setClimate(id: string): void {
    if (id === this.climate || !Object.hasOwn(climates, id)) return;
    this.climate = id;
    this.refreshTerrain();
    this.draw();
  }

  refreshTerrain(): void {
    if (!this.map) return;
    this.shoreTiles.clear();
    const colors = terrainColors(climates[this.climate].mapColors);
    this.terrainColors = colors;
    const terrain = this.map.terrain;
    this.bathymetry = terrain.depthDm && this.isEnabled('depth') ? depthScale(colors) : null;
    this.elevation = elevationScale(colors, this.contourInterval);
    this.base = makeBase(terrain, colors, this.elevation.palette, this.bathymetry);
    this.overviews = [this.base];
  }

  setIndustryStyle(style: string): void {
    this.industryStyle = style;
    if (this.art) this.art.industryShapes = new Map();
    this.draw();
  }

  bounds(): DOMRect { return this.cv.getBoundingClientRect(); }

  fit(framing: MapFraming = 'contain', animate = false): void {
    if (!this.map) return;
    const t = this.map.terrain, rect = this.bounds();
    const { width, height } = orientedSize(rect.width, rect.height, this.angle);
    if (!width || !height) return;
    let cx = t.left + t.w * 4, cy = t.top - t.h * 4;
    const horizontal = width / (t.w * 8), vertical = height / (t.h * 8);
    this.openingZoom = Math.max(horizontal, vertical);
    const mapSize = orientedSize(t.w * 8, t.h * 8, this.angle);
    const z = framing === 'contain' ? Math.min(rect.width / mapSize.width, rect.height / mapSize.height) : this.openingZoom;
    if (framing === 'initial' && t.w !== t.h) {
      const city = largestCity(this.map.cities.filter(c =>
        c.x >= t.left && c.x <= t.left + t.w * 8 && c.y <= t.top && c.y >= t.top - t.h * 8));
      if (city) {
        cx = includeCity(cx, city.x, width / z, t.w * 8);
        cy = includeCity(cy, city.y, height / z, t.h * 8);
      }
    }
    const target = { cx, cy, z, angle: this.angle };
    if (animate) this.animateCamera(target, { duration: 460, framing });
    else {
      this.motion = null;
      Object.assign(this, target);
      this.framing = framing;
      this.draw();
    }
  }

  setCamera(x: number, y: number, zoom: number, angle = this.angle): void {
    if (![x, y, zoom].every(Number.isFinite) || zoom <= 0) return;
    this.motion = null;
    this.framing = null;
    this.angle = normalizeAngle(angle);
    this.cx = x; this.cy = y; this.z = zoom;
    this.onCameraChange();
    this.draw();
  }

  stopCameraMotion(): void {
    if (!this.motion) return;
    this.motion = null;
    this.onCameraChange();
  }

  animateCamera(target: CameraPose, {
    duration = 450, framing = null, repeat,
  }: { duration?: number; framing?: MapFraming | null; repeat?: 'rotate' | 'zoom' } = {}): void {
    if (![target.cx, target.cy, target.z, target.angle, duration].every(Number.isFinite) || target.z <= 0) return;
    // Rotation clicks accumulate clockwise. Other moves take the shortest arc.
    const delta = normalizeAngle(target.angle - this.angle + 180) - 180;
    const to = repeat === 'rotate' ? target : { ...target, angle: this.angle + delta };
    const from = { cx: this.cx, cy: this.cy, z: this.z, angle: this.angle };
    this.framing = null;
    const stationary = from.cx === to.cx && from.cy === to.cy && from.z === to.z && from.angle === to.angle;
    if (duration <= 0 || stationary || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.motion = null;
      Object.assign(this, to);
      this.angle = normalizeAngle(to.angle);
      this.framing = framing;
      this.onCameraChange();
    } else {
      this.motion = { from, to, start: performance.now(), duration, framing, repeat };
    }
    this.draw();
  }

  rotateCamera(reset = false): void {
    if (!this.map) return;
    const remaining = this.motion?.repeat === 'rotate' ? normalizeAngle(this.motion.to.angle - this.angle) : 0;
    const arc = reset ? ((540 - this.angle) % 360) - 180 : remaining + 90;
    this.animateCamera({ cx: this.cx, cy: this.cy, z: this.z, angle: this.angle + arc }, {
      duration: Math.min(600, 200 + Math.abs(arc) * 1.4), repeat: reset ? undefined : 'rotate',
    });
  }

  zoomByButton(factor: number): void {
    if (!this.map) return;
    const z = this.limitedZoom((this.motion?.repeat === 'zoom' ? this.motion.to.z : this.z) * factor);
    this.animateCamera({ cx: this.cx, cy: this.cy, z, angle: this.angle }, { duration: 250, repeat: 'zoom' });
  }

  private limitedZoom(target: number): number {
    const r = this.bounds(), t = this.map!.terrain;
    const mapSize = orientedSize(t.w * 8, t.h * 8, this.angle);
    const overview = Math.min(r.width / mapSize.width, r.height / mapSize.height);
    return Math.max(Math.min(.002, overview), Math.min(Math.max(12, this.z), target));
  }

  zoom(k: number, x = this.bounds().width / 2, y = this.bounds().height / 2, toX = x, toY = y): void {
    if (!this.map) return;
    const old = this.z, r = this.bounds();
    const zoom = this.limitedZoom(old * k);
    const delta = 1 / old - 1 / zoom;
    const [dx, dy] = this.projectDelta((x - r.width / 2) * delta + (x - toX) / zoom,
      (y - r.height / 2) * delta + (y - toY) / zoom);
    this.setCamera(this.cx + dx, this.cy + dy, zoom);
  }

  focus(p: MapPoint): void {
    const local = p.city ? '' : localResourcePath(p.path || '');
    const zoom = p.city ? .24 : local.startsWith('stations/rail/') ? 1.65 : local.startsWith('stations/air/') ? 1.1 : .65;
    const { x, y } = p.warehouseSite || p;
    this.animateCamera({ cx: x, cy: y, z: zoom, angle: this.angle }, { duration: 550 });
  }

  pick(ox: number, oy: number): void {
    if (!this.map) return;
    const r = this.bounds(), [dx, dy] = this.projectDelta(ox - r.width / 2, oy - r.height / 2);
    const x = this.cx + dx / this.z, y = this.cy + dy / this.z;
    let best: MapPoint | null = null, bd = Infinity;
    const annotations = this.isEnabled('annotations');
    if (annotations) {
      for (const hit of this.labelHits || []) {
        if (ox >= hit.x && ox <= hit.right && oy >= hit.y - 12 && oy <= hit.y + 3) {
          this.onInfo(hit.p);
          return;
        }
      }
      for (const hit of this.iconHits || []) {
        const d = Math.hypot(hit.x - ox, hit.y - oy) / this.z;
        if (d < bd) { bd = d; best = hit.p; }
      }
    }
    const infra = this.isEnabled('infra') ? this.art?.infra : null;
    if (infra) {
      if (annotations && this.infraMarkersVisible) {
        for (const spot of infra.markers) {
          if (!infrastructureVisible(this, spot)) continue;
          const d = Math.hypot(spot.x - x, spot.y - y);
          if (d < bd) { bd = d; best = { x: spot.x, y: spot.y, asset: spot.asset, path: spot.asset.id, name: '' }; }
        }
      }
      for (const span of infra.spans) {
        if (!infrastructureVisible(this, span)) continue;
        const points = span.points;
        for (let i = 4; i < points.length; i += 4) {
          const ax = points[i - 4], ay = points[i - 3];
          const dx = points[i] - ax, dy = points[i + 1] - ay;
          const length2 = dx * dx + dy * dy;
          if (!length2) continue;
          const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / length2));
          const px = ax + t * dx, py = ay + t * dy;
          const d = Math.hypot(px - x, py - y);
          if (d < bd && d <= Math.max(6 / this.z, span.width / 2)) {
            bd = d;
            best = { x: px, y: py, asset: span.asset, path: span.asset.id, name: '' };
          }
        }
      }
    }
    if (best && bd * this.z < 14) {
      if (best.asset) {
        prepareLabel(best, this.map.packages);
        localizePoint(best, this.dictionary);
      }
      this.onInfo(best);
      return;
    }
    const filter = this.industryFilter();
    for (const p of this.points) {
      const shape = p.shape || (p.planId ? (this.art?.industryBases.get(p.planId) || this.art?.industryShapes.get(p.planId)) : null);
      if (!shape || !this.isEnabled(p.landmark ? 'landmarks' : 'industry') || !p.axes) continue;
      if (p.industry && filter && filter !== p.industry) continue;
      const [a, b, c, d] = p.axes, det = a * d - b * c;
      const dx = x - p.x, dy = y - p.y;
      const u = (d * dx - c * dy) / det, svgY = (b * dx - a * dy) / det;
      const [left, top, right, bottom] = shape.bounds;
      if (u >= left && u <= right && svgY >= top && svgY <= bottom) { this.onInfo(p); return; }
    }
    this.ctx.save();
    this.ctx.resetTransform();
    const plot = this.sitePlots.find(s => this.isEnabled(s.layer) && (!s.industry || !filter || s.industry === filter) &&
      x >= s.bounds[0] && x <= s.bounds[2] && y >= s.bounds[1] && y <= s.bounds[3] && this.ctx.isPointInPath(s.path, x, y));
    this.ctx.restore();
    if (plot) { this.onInfo(plot.point); return; }
    const depthDm = this.map.terrain.depthDm;
    if (this.bathymetry && depthDm) {
      const t = this.map.terrain, col = Math.floor((x - t.left) / 8), row = Math.floor((t.top - y) / 8);
      if (col >= 0 && col < t.w && row >= 0 && row < t.h && !t.pixels[row * t.w + col]) {
        this.onInfo({ x, y, name: '', depth: depthDm[row * t.w + col] / 10 });
        return;
      }
    }
    this.onInfo(null);
  }

  endDrag(): void {
    this.drag = null;
    if (this.panRaster) {
      this.panRaster.canvas.width = 0;
      this.panRaster = null;
      this.draw();
    }
  }

  // Coalesce pointer, wheel, resize and asset updates into a single frame.
  draw(panOnly = false): void {
    // New art, shoreline detail and layer changes invalidate a captured frame.
    if (!panOnly && this.panRaster) this.panRaster.valid = false;
    if (this.frame) return;
    this.frame = requestAnimationFrame(now => {
      this.frame = 0;
      const motion = this.motion;
      if (motion) {
        const progress = (now - motion.start) / motion.duration;
        const pose = interpolateCamera(motion.from, motion.to, progress);
        Object.assign(this, pose);
        this.angle = normalizeAngle(pose.angle);
        if (progress >= 1) {
          this.framing = motion.framing;
          this.motion = null;
        }
        this.onCameraChange(this.motion ? 'animation' : undefined);
      }
      this.paint();
      if (this.motion) this.draw();
    });
  }

  paint(): void {
    const r = this.bounds(), d = devicePixelRatio || 1;
    if (!r.width || !r.height) return;
    if (this.map) {
      const { width, height } = orientedSize(r.width, r.height, this.angle);
      this.openingZoom = Math.max(width / (8 * this.map.terrain.w), height / (8 * this.map.terrain.h));
    }
    if (this.map && this.scaleZoom !== this.z) {
      this.scaleZoom = this.z;
      this.onZoom(this.z, displayedInterval(this.contourInterval, this.z));
    }
    if (this.cv.width !== Math.round(r.width * d) || this.cv.height !== Math.round(r.height * d)) {
      this.cv.width = Math.round(r.width * d);
      this.cv.height = Math.round(r.height * d);
    }
    if (this.drag && this.map &&
        (this.cx !== this.drag[2] || this.cy !== this.drag[3] || this.panRaster)) {
      this.paintPan(r.width, r.height, d);
    } else {
      render(this.ctx, this, r.width, r.height, d, true);
    }
  }

  // All cache rectangles below are in device pixels. Snap only the drag
  // preview; endDrag requests an exact vector render at the final camera.
  paintPan(width: number, height: number, dpr: number): void {
    const W = this.cv.width, H = this.cv.height;
    if (!W || !H) return;
    const pad = Math.round(64 * dpr), scale = this.z * dpr;
    const cache = (this.panRaster ??= {
      canvas: document.createElement('canvas'),
      valid: false,
      cx: 0,
      cy: 0,
      scale: 0,
      dpr: 0,
      originX: 0,
      originY: 0,
    });
    const buffer = cache.canvas, bw = W + 2 * pad, bh = H + 2 * pad;
    const ctx = buffer.getContext('2d')!;
    // The bitmap wraps at its edges. Move its origin instead of copying all
    // retained pixels. Each requested rectangle splits into at most four pieces.
    const pieces = (
      x: number,
      y: number,
      w: number,
      h: number,
      visit: (px: number, py: number, cols: number, rows: number, i: number, j: number) => void,
    ): void => {
      if (!w || !h) return;
      for (let j = 0; j < h;) {
        const py = (cache.originY + y + j) % bh;
        const rows = Math.min(h - j, bh - py);
        for (let i = 0; i < w;) {
          const px = (cache.originX + x + i) % bw;
          const cols = Math.min(w - i, bw - px);
          visit(px, py, cols, rows, i, j);
          i += cols;
        }
        j += rows;
      }
    };
    const patch = (x: number, y: number, w: number, h: number): void => pieces(x, y, w, h, (px, py, cols, rows, i, j) => {
      const [wx, wy] = this.projectDelta(x + i + cols / 2 - bw / 2, y + j + rows / 2 - bh / 2);
      const cx = cache.cx + wx / scale, cy = cache.cy + wy / scale;
      renderWorld(ctx, this, cols / dpr, rows / dpr, dpr, true, cx, cy, px, py);
    });
    let dx = 0, dy = 0;
    if (cache.valid && cache.scale === scale && cache.dpr === dpr && buffer.width === bw && buffer.height === bh) {
      const [sx, sy] = this.projectDelta(this.cx - cache.cx, this.cy - cache.cy);
      dx = Math.round(sx * scale); dy = Math.round(sy * scale);
    } else {
      if (buffer.width !== bw) buffer.width = bw;
      if (buffer.height !== bh) buffer.height = bh;
      Object.assign(cache, { cx: this.cx, cy: this.cy, scale, dpr, originX: 0, originY: 0, valid: true });
      patch(0, 0, bw, bh);
    }
    const shiftX = Math.abs(dx) > pad ? dx : 0, shiftY = Math.abs(dy) > pad ? dy : 0;
    if (shiftX || shiftY) {
      const [wx, wy] = this.projectDelta(shiftX, shiftY);
      cache.cx += wx / scale; cache.cy += wy / scale;
      if (Math.abs(shiftX) >= bw || Math.abs(shiftY) >= bh) {
        cache.originX = cache.originY = 0;
        patch(0, 0, bw, bh);
      } else {
        cache.originX = (cache.originX + shiftX + bw) % bw;
        cache.originY = (cache.originY + shiftY + bh) % bh;
        patch(shiftX > 0 ? bw - shiftX : 0, 0, Math.abs(shiftX), bh);
        patch(Math.max(0, -shiftX), shiftY > 0 ? bh - shiftY : 0, bw - Math.abs(shiftX), Math.abs(shiftY));
      }
    }
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.globalCompositeOperation = 'copy';
    pieces(pad + dx - shiftX, pad + dy - shiftY, W, H, (px, py, w, h, x, y) => {
      this.ctx.drawImage(buffer, px, py, w, h, x, y, w, h);
      this.ctx.globalCompositeOperation = 'source-over';
    });
    drawMarkers(this.ctx, this, width, height, dpr, true);
  }

  async exportImage(format: string, whole: boolean, metresPerPixel = 8): Promise<Blob> {
    if (format === 'svg') {
      const map = this.map!, t = map.terrain;
      const z = whole ? 1 / metresPerPixel : this.z;
      const { width, height } = whole ? wholeMapSize(t, metresPerPixel, this.angle) : this.bounds();
      const cx = whole ? t.left + t.w * 4 : this.cx;
      const cy = whole ? t.top - t.h * 4 : this.cy;
      const [a, b] = this.basis, [sx, sy] = this.projectDelta(cx, cy);
      await this.catalogReady;
      if (this.map !== map) throw new Error(ui('地图已切换，请重新导出。', 'The map changed. Export it again.'));
      const groups: string[] = [];
      for (const [kind, layer, color] of [[0, 'road', '#937953'], [1, 'rail', RAIL_INK]] as const) {
        if (!this.isEnabled(layer)) continue;
        const strokes = new Map<number, (string | number)[]>();
        let parts: (string | number)[] = [];
        const path: CurveTarget = {
          moveTo: (x, y) => parts.push('M', x, y),
          bezierCurveTo: (...coords) => parts.push('C', ...coords),
        };
        for (const edge of map.edges) {
          if (edge[0] !== kind) continue;
          const weight = kind || edge[9] ? 1 : roadWeight(edge[10] ? this.art?.catalog.routes[edge[10]] : undefined);
          let bucket = strokes.get(weight);
          if (!bucket) { bucket = []; strokes.set(weight, bucket); }
          parts = bucket;
          curve(path, edge);
        }
        const paths: string[] = [];
        for (const [weight, segmentParts] of strokes) {
          paths.push(`<path d="${segmentParts.join(' ')}" stroke-width="${networkWidth(kind, z) * weight}"/>`);
        }
        if (paths.length) groups.push(`<g id="${layer}" stroke="${color}">${paths.join('')}</g>`);
      }
      if (!groups.length) throw new Error(ui('当前没有可导出的道路或铁路，请检查图层。', 'No visible roads or railways to export. Check your layers.'));
      return new Blob([
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><g fill="none" transform="matrix(${a * z} ${b * z} ${b * z} ${-a * z} ${width / 2 - sx * z} ${height / 2 - sy * z})">${groups.join('')}</g></svg>`,
      ], { type: 'image/svg+xml' });
    }
    const canvas = await this.rasterImage(whole, metresPerPixel);
    const mime = 'image/' + format;
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mime, .94));
    canvas.width = canvas.height = 0;
    if (blob?.type !== mime) throw new Error(ui('无法生成图片，请降低分辨率或选择 PNG 后重试。', 'Could not generate the image. Lower the resolution or try PNG.'));
    return blob;
  }

  async rasterImage(whole: boolean, metresPerPixel: number, maxEdge = Infinity): Promise<HTMLCanvasElement> {
    const map = this.map!, t = map.terrain;
    const { width, height } = wholeMapSize(t, metresPerPixel, this.angle);
    const z = 1 / metresPerPixel, cx = t.left + t.w * 4, cy = t.top - t.h * 4;
    const angle = this.angle;
    const ratio = Math.min(1, maxEdge / Math.max(this.cv.width, this.cv.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, whole ? width : Math.round(this.cv.width * ratio));
    canvas.height = Math.max(1, whole ? height : Math.round(this.cv.height * ratio));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(ui('无法创建图片，请降低分辨率后重试。', 'Could not create the image. Lower the resolution and try again.'));
    const background = getComputedStyle(this.cv.parentElement!).backgroundColor;
    if (whole) {
      await Promise.all([this.landmarkArtReady, this.mapArtReady]);
      if (this.map !== map) throw new Error(ui('地图已切换，请重新导出。', 'The map changed. Export it again.'));
      const camera = Object.assign(Object.create(this), { cx, cy, z, angle, finishShore: true }) as MapView;
      render(ctx, camera, canvas.width, canvas.height, 1, true);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    } else {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(this.cv, 0, 0, canvas.width, canvas.height);
    }
    return canvas;
  }

  async thumbnail(whole = true): Promise<Blob> {
    const t = this.map!.terrain;
    const size = orientedSize(t.w * 8, t.h * 8, this.angle);
    const metresPerPixel = Math.max(size.width, size.height) / COVER_EDGE;
    return encodeCover(await this.rasterImage(whole, metresPerPixel, COVER_EDGE));
  }
}

function instanceBlock({ bounds, m }: IndexedInstance): TownBlock {
  const [left, bottom, right, top] = bounds, [a, b, c, d, x, y] = m;
  const u = (left + right) / 2, v = (bottom + top) / 2;
  const hw = (right - left) / 2, hh = (top - bottom) / 2;
  // Preserve winding in the batched path even for mirrored modules.
  const side = a * d - b * c < 0 ? -hh : hh;
  return [x + a * u + c * v, y + b * u + d * v, a * hw, b * hw, c * side, d * side];
}

// Batch solid footprints by area so a neighbourhood is one canvas fill.
function indexBlockTiles(blocks: TownBlock[] = []): HouseTile[] {
  const tiles = new Map<string, HouseTile>();
  for (const [x, y, ax, ay, bx, by] of blocks) {
    const key = Math.floor(x / 256) + ',' + Math.floor(y / 256);
    let tile = tiles.get(key);
    if (!tile) {
      tile = { path: new Path2D(), bounds: [Infinity, Infinity, -Infinity, -Infinity] };
      tiles.set(key, tile);
    }
    const { path, bounds } = tile, rx = Math.abs(ax) + Math.abs(bx), ry = Math.abs(ay) + Math.abs(by);
    bounds[0] = Math.min(bounds[0], x - rx); bounds[1] = Math.min(bounds[1], y - ry);
    bounds[2] = Math.max(bounds[2], x + rx); bounds[3] = Math.max(bounds[3], y + ry);
    path.moveTo(x - ax - bx, y - ay - by); path.lineTo(x + ax - bx, y + ay - by);
    path.lineTo(x + ax + bx, y + ay + by); path.lineTo(x - ax + bx, y - ay + by); path.closePath();
  }
  return [...tiles.values()];
}

// Edges bucketed into CELL-sized squares by midpoint; each cell caches the Path2D objects built from it
// (world coordinates, so they stay valid at every zoom). Zoomed out, one whole-map bucket is used instead.
function edgeIndex(edges: NetworkEdge[]): EdgeIndex {
  const cells = new Map<string, EdgeCell>();
  const all: EdgeCell = { edges, paths: new Map(), box: [-Infinity, -Infinity, Infinity, Infinity] };
  for (const e of edges) {
    const [, x, y, X, Y, a, b, c, d] = e;
    const xs = [x, x + a / 3, X - c / 3, X], ys = [y, y + b / 3, Y - d / 3, Y];
    const key = Math.floor((x + X) / 2 / CELL) + ',' + Math.floor((y + Y) / 2 / CELL);
    let cell = cells.get(key);
    if (!cell) {
      cell = { edges: [], paths: new Map(), box: [Infinity, Infinity, -Infinity, -Infinity] };
      cells.set(key, cell);
    }
    cell.edges.push(e);
    const bx = cell.box;
    bx[0] = Math.min(bx[0], ...xs); bx[1] = Math.min(bx[1], ...ys); bx[2] = Math.max(bx[2], ...xs); bx[3] = Math.max(bx[3], ...ys);
  }
  return { cells: [...cells.values()], all };
}

function cellPath(cell: EdgeCell, key: string, build: (p: EdgePath, list: NetworkEdge[]) => void): EdgePath {
  let p = cell.paths.get(key);
  if (!p) { p = new Path2D() as EdgePath; build(p, cell.edges); cell.paths.set(key, p); }
  return p;
}

const samples = new WeakMap<NetworkEdge, Float32Array>();
const sampled = (e: NetworkEdge): Float32Array => {
  let p = samples.get(e);
  if (!p) { p = sampleEdge(e); samples.set(e, p); }
  return p;
};

interface CurveTarget {
  moveTo(x: number, y: number): void;
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
}

const curve = (p: CurveTarget, [, x, y, X, Y, a, b, c, e]: NetworkEdge): void => {
  p.moveTo(x, y);
  p.bezierCurveTo(x + a / 3, y + b / 3, X - c / 3, Y - e / 3, X, Y);
};

function render(ctx: CanvasRenderingContext2D, v: MapView, W: number, H: number, dpr: number, labels: boolean): void {
  renderWorld(ctx, v, W, H, dpr, labels);
  if (v.map) drawMarkers(ctx, v, W, H, dpr, labels);
}

function loadInto(
  cache: Map<string, ParsedShape | null>,
  id: string,
  url: string,
  redraw: () => void,
): Promise<ParsedShape | null> {
  const promise = loadShape(url);
  if (!cache.has(id)) {
    cache.set(id, null);
    void promise.then(shape => {
      if (shape) { cache.set(id, shape); redraw(); }
    });
  }
  return promise;
}

function loadLandmark(view: MapView, point: MapPoint): Promise<void> {
  return (point.shapeReady ??= (async () => {
    const assembled = point.hqSite && point.axes
      ? await headquartersShape(point.hqSite, { x: point.x, y: point.y, axes: point.axes }).catch(() => null)
      : null;
    return assembled || (point.plan ? await loadShape(point.plan.svg) : null);
  })().then(shape => {
    point.shape = shape;
    if (shape) view.redraw();
  }));
}

function renderWorld(
  ctx: CanvasRenderingContext2D,
  v: MapView,
  W: number,
  H: number,
  dpr: number,
  detail: boolean,
  cx = v.cx,
  cy = v.cy,
  px = 0,
  py = 0,
): void {
  const { map, z } = v;
  ctx.setTransform(dpr, 0, 0, dpr, px, py);
  ctx.clearRect(0, 0, W, H);
  if (!map) return;
  const [a, b] = v.basis, [sx0, sy0] = v.projectDelta(cx, cy);
  const ox = W / 2 - sx0 * z, oy = H / 2 - sy0 * z;
  const { width, height } = orientedSize(W, H, v.angle);
  // visible world rectangle, with a margin for wide objects
  const view: Bounds4 = [cx - width / 2 / z - 80, cy - height / 2 / z - 80, cx + width / 2 / z + 80, cy + height / 2 / z + 80];
  const inView = (b: Bounds4) => b[2] >= view[0] && b[0] <= view[2] && b[3] >= view[1] && b[1] <= view[3];
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, H);
  ctx.clip();
  ctx.setTransform(dpr * z * a, dpr * z * b, dpr * z * b, -dpr * z * a, px + dpr * ox, py + dpr * oy);
  const t = map.terrain;
  // terrain: only the visible part of the 8 m/px base image
  const sx = Math.max(0, Math.floor((view[0] - t.left) / 8)), sy = Math.max(0, Math.floor((t.top - view[3]) / 8));
  const sw = Math.min(t.w, Math.ceil((view[2] - t.left) / 8)) - sx, sh = Math.min(t.h, Math.ceil((t.top - view[1]) / 8)) - sy;
  if (sw > 0 && sh > 0) {
    ctx.save();
    ctx.translate(t.left, t.top);
    ctx.scale(8, -8);
    const colors = v.terrainColors;
    // Filter each overview level once instead of minifying a large raster on every frame.
    let level = 0, overview = v.base;
    while (8 * z * dpr * 2 ** level < .5 && overview.width > 1 && overview.height > 1) {
      level++;
      if (!v.overviews[level]) {
        const smaller = document.createElement('canvas');
        smaller.width = Math.ceil(overview.width / 2);
        smaller.height = Math.ceil(overview.height / 2);
        smaller.getContext('2d')!.drawImage(overview, 0, 0, smaller.width, smaller.height);
        v.overviews[level] = smaller;
      }
      overview = v.overviews[level];
    }
    const rx = overview.width / t.w, ry = overview.height / t.h;
    ctx.drawImage(overview, sx * rx, sy * ry, sw * rx, sh * ry, sx, sy, sw, sh);
    if (detail) {
      if (v.fineShore) {
        const refining = drawFineShore(
          ctx, t, v.fineShore, v.shoreTiles as Map<number, FineShoreTile>, colors, z, sx, sy, sw, sh,
          v.elevation.palette, v.bathymetry, v.finishShore,
        );
        // Keep the captured world stable during a drag. On release endDrag()
        // renders the exact view and resumes any unfinished tile refinements.
        if (refining && !v.panRaster) v.redraw();
      } else {
        drawShoreline(
          ctx, t, v.shoreTiles as Map<number, CoarseShoreTile | null>, colors, z, sx, sy, sw, sh,
          v.elevation.palette, v.bathymetry,
        );
      }
    }
    if (v.isEnabled('contours')) drawContours(ctx, t, v.contourTiles, v.contourInterval, z, sx, sy, sw, sh);
    ctx.restore();
  }
  if (v.isEnabled('houses')) {
    const houses = fadeBetween(z, .09, .16);
    ctx.save();
    if (houses < 1) {
      ctx.globalAlpha = 1 - houses;
      ctx.save();
      ctx.scale(1, -1); // raster rows run south, while world y runs north
      for (const { canvas, bounds } of v.townAreas) {
        if (inView(bounds)) ctx.drawImage(canvas, bounds[0], -bounds[3], bounds[2] - bounds[0], bounds[3] - bounds[1]);
      }
      ctx.restore();
    }
    if (houses > 0) {
      ctx.globalAlpha = houses;
      ctx.fillStyle = '#958c7e';
      for (const tile of v.townBlockTiles) if (inView(tile.bounds)) ctx.fill(tile.path);
    }
    ctx.restore();
  }
  if (v.sitePlots.length) {
    const filter = v.industryFilter();
    const enabled = { industry: v.isEnabled('industry'), fac: v.isEnabled('fac'), infra: v.isEnabled('infra') };
    ctx.save();
    ctx.lineWidth = Math.min(3, .9 / z);
    ctx.lineJoin = 'round';
    for (const plot of v.sitePlots) {
      if (!enabled[plot.layer] || !inView(plot.bounds) || (plot.industry && filter && plot.industry !== filter)) continue;
      ctx.fillStyle = plot.fill;
      ctx.fill(plot.path);
      if (plot.stroke) {
        ctx.strokeStyle = plot.stroke;
        ctx.stroke(plot.path);
      }
    }
    ctx.restore();
  }
  if (v.isEnabled('landmarks')) {
    for (const p of v.landmarks) {
      if ((!p.plan && !p.hqSite) || !p.axes) continue;
      const [a, b, c, d] = p.axes;
      const radius = p.shape?.radius ?? p.plan?.radius ?? Infinity;
      const provisional = p.shape ? undefined : p.hqWorldRadius;
      const rx = provisional ?? radius * Math.hypot(a, c), ry = provisional ?? radius * Math.hypot(b, d);
      if (p.x + rx < view[0] || p.x - rx > view[2] || p.y + ry < view[1] || p.y - ry > view[3]) continue;
      if (!p.shape) { void loadLandmark(v, p); continue; }
      ctx.save();
      ctx.transform(a, b, c, d, p.x, p.y);
      const lighthouse = p.landmark?.id === 'lighthouse';
      drawPlan(ctx, p.shape, !lighthouse || v.isEnabled('islandTerrain'), !lighthouse || v.isEnabled('islandStructure'));
      ctx.restore();
    }
  }
  drawIndustries(ctx, v, view);
  if (v.isEnabled('fac')) {
    if (v.art) {
      ctx.fillStyle = FOOT.apron;
      for (const tile of v.art.aprons) if (inView(tile.bounds)) ctx.fill(tile.path);
      if (z < BUILDING_ZOOM) {
        ctx.fillStyle = '#998e7d';
        for (const tile of v.art.facilityFootprints) if (inView(tile.bounds)) ctx.fill(tile.path);
      }
    }
    drawAirLanes(ctx, v, inView);
  }
  const infra = v.isEnabled('infra') ? v.art?.infra : null;
  if (infra) drawInfraParts(ctx, v, view, true, drawPlan);
  if (infra && z >= ROUTE_PLAN_ZOOM && infra.spans.length) {
    drawSpanLines(ctx, v, view, 'tunnel', curve);
    const unstyled = z < RAIL_DETAIL_ZOOM ? infra.unstyledTunnelsBeforeRailDetail : infra.unstyledTunnels;
    if (unstyled.cells.length) drawNetwork(ctx, v, unstyled, inView);
    drawNetwork(ctx, v, infra.surfaceIndex, inView);
    if (infra.bridgeEdges.length) {
      drawSpanLines(ctx, v, view, 'bridge', curve);
      drawNetwork(ctx, v, infra.bridgeIndex, inView);
    }
  } else drawNetwork(ctx, v, v.edges, inView);
  const h = painter(ctx);
  drawFacilities(ctx, v, view, h);
  drawBuildings(ctx, v, inView, h);
  if (infra) {
    drawBuoys(ctx, v, view, drawPlan);
    drawInfraParts(ctx, v, view, false, drawPlan);
  }
  ctx.restore();
}

function drawNetwork(ctx: CanvasRenderingContext2D, v: MapView, index: EdgeIndex, inView: (b: Bounds4) => boolean): void {
  const z = v.z;
  let cells = index.cells.filter(c => inView(c.box));
  const planned = Boolean(v.art && z >= ROUTE_PLAN_ZOOM);
  if (!planned && cells.length > MAX_CELLS && cells.length >= index.cells.length / 2) cells = [index.all];
  if (planned) drawRoutePlans(ctx, v, cells);
  const routes = v.art?.catalog.routes;
  for (const kind of [0, 1] as const) {
    if (!v.isEnabled(kind ? 'rail' : 'road')) continue;
    if (!kind && !planned && routes) {
      ctx.strokeStyle = '#937953';
      const width = networkWidth(0, z);
      for (const cell of cells) {
        if (!cell.overviewRoads) {
          cell.overviewRoads = new Map();
          for (const e of cell.edges) {
            if (e[0] || e[9]) continue;
            const weight = roadWeight(e[10] ? routes[e[10]] : undefined);
            let path = cell.overviewRoads.get(weight);
            if (!path) { path = new Path2D(); cell.overviewRoads.set(weight, path); }
            curve(path, e);
          }
        }
        for (const [weight, path] of cell.overviewRoads) {
          ctx.lineWidth = width * weight;
          ctx.stroke(path);
        }
      }
      continue;
    }
    const key = kind ? 'rail' : 'road' + (planned ? 1 : 0);
    const paths = cells.map(c => cellPath(c, key, (p, list) => {
      for (const e of list) if (e[0] === kind && !e[9] && !(planned && !kind && e[10] && routes?.[e[10]])) curve(p, e);
    }));
    const stroke = () => { for (const p of paths) ctx.stroke(p); };
    if (kind && z >= RAIL_DETAIL_ZOOM) {
      if (!planned) { ctx.lineWidth = 3.3; ctx.strokeStyle = '#aa9d86'; stroke(); }
      ctx.lineWidth = 2.8; ctx.setLineDash([.42, .95]); ctx.strokeStyle = '#6a6055'; stroke(); ctx.setLineDash([]);
      ctx.lineWidth = 1.95; ctx.strokeStyle = '#343238'; stroke();
      ctx.lineWidth = 1.05; ctx.strokeStyle = '#88847c'; stroke();
    } else {
      // Combine a schematic width in metres with a CSS-pixel minimum. The
      // network stays traceable at overview scale and widens smoothly on zoom.
      ctx.lineWidth = networkWidth(kind, z);
      ctx.strokeStyle = kind ? RAIL_INK : '#937953';
      stroke();
    }
  }
}

function drawMarkers(ctx: CanvasRenderingContext2D, v: MapView, W: number, H: number, dpr: number, labels: boolean): void {
  v.iconHits = [];
  v.labelHits = [];
  v.infraMarkersVisible = false;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const z = v.z, [a, b] = v.basis, [sx, sy] = v.projectDelta(v.cx, v.cy);
  const ox = W / 2 - sx * z, oy = H / 2 - sy * z;
  const project = (x: number, y: number): [number, number] => [ox + (a * x + b * y) * z, oy + (b * x - a * y) * z];
  const annotations = v.isEnabled('annotations');
  if (labels && v.isEnabled('grid')) {
    drawGrid(ctx, v.map!.terrain, z, ox, oy, W, H, annotations && labelOpacity(z) > 0, a, b);
  }
  if (!annotations) { ctx.restore(); return; }
  const styles = markerStyles(v, labels);
  if (styles.infra.icon) {
    ctx.globalAlpha = styles.infra.icon;
    drawBuoyMarkers(ctx, v, project, W, H);
    v.infraMarkersVisible = true;
  }
  const placed: { x: number; y: number; p: MapPoint; alpha: number }[] = [], filter = v.industryFilter();
  for (const p of v.points) {
    const style = p.city ? styles.city : p.industry ? styles.industry : p.station ? styles.station
      : p.landmark ? styles.landmark : p.warehouse ? styles.infra : styles.other;
    if (!(style.icon || style.name) || (p.industry && filter && p.industry !== filter)) continue;
    const position = p.warehouseSite || p;
    const [anchorX, y] = project(position.x, position.y);
    const x = anchorX + industryBadgeOffset(p, v);
    if (x < 0 || x > W || y < 0 || y > H) continue;
    const size = p.city ? 18 : 16; // screen-space markers, in CSS pixels
    const hasPlan = Boolean(
      p.shape || (z >= INDUSTRY_ZOOM && p.planId && (v.art?.industryBases.get(p.planId) || v.art?.industryShapes.get(p.planId))),
    );
    const warehousePlan = Boolean(z >= NEAR_INFRA && p.warehouseSite?.hasPlan);
    const badge = Boolean(style.icon && !warehousePlan && !hasPlan);
    const iconKey = p.city ? 'city' : p.icon;
    const icon = badge && iconKey ? iconImages.get(iconKey) : undefined;
    if (badge) {
      ctx.globalAlpha = style.icon;
      if (p.landmark) {
        // A small flag locates a site whose appearance is not confirmed.
        ctx.beginPath(); ctx.moveTo(x - 3, y + 6); ctx.lineTo(x - 3, y - 6);
        ctx.lineTo(x + 6, y - 4); ctx.lineTo(x - 3, y);
        ctx.fillStyle = '#635346'; ctx.strokeStyle = '#fff7df'; ctx.lineWidth = 2;
        ctx.stroke(); ctx.fill();
      } else if (icon) {
        ctx.drawImage(icon, x - size / 2, y - size / 2, size, size);
      } else {
        ctx.fillStyle = '#236b69'; ctx.fillRect(x - 2, y - 2, 5, 5);
      }
      v.iconHits.push({ x, y, p });
    }
    if (style.name && y >= 18) { // Leave room above the anchor for a complete label.
      let offset = icon ? size / 2 + 2 : p.city && !style.icon ? 0 : 5;
      if (p.shape && p.axes) {
        offset = z * footprintRight(p.axes, p.shape.bounds, v) + 3;
      }
      placed.push({ x: x + offset, y: y - 3, p, alpha: style.name });
    }
  }
  const used = v.labelHits;
  placed.sort((a, b) => Number(!!b.p.city) - Number(!!a.p.city));
  for (const { x, y, p, alpha } of placed) {
    ctx.font = p.city ? 'bold 13px system-ui, "Microsoft YaHei", sans-serif' : '12px system-ui, "Microsoft YaHei", sans-serif';
    const width = ctx.measureText(p.name).width;
    if (used.some(q => Math.abs(q.y - y) < 14 && x < q.right && x + width > q.x)) continue;
    used.push({ x, y, right: x + width, p });
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 3; ctx.strokeStyle = '#f4f2e8'; ctx.fillStyle = p.city ? '#243c52' : '#37443b';
    ctx.strokeText(p.name, x, y); ctx.fillText(p.name, x, y);
  }
  ctx.restore();
}

function drawPlan(ctx: CanvasRenderingContext2D, shape: ParsedShape, terrain = true, structure = true): void {
  ctx.scale(1, -1); // SVG y = -model y; paths already include the SVG group transforms.
  for (const { path, fill, rule, stroke, width, join, group } of shape.layers) {
    if ((!terrain && group === 'terrain') || (!structure && group === 'structure')) continue;
    if (fill !== 'none') { ctx.fillStyle = fill; ctx.fill(path, rule); }
    if (stroke && stroke !== 'none') {
      ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.lineJoin = join; ctx.stroke(path);
    }
  }
}

const INDUSTRY_ZOOM = .45;
// Metric entities. The marker pass has its own visibility and screen-space sizes.
export function drawIndustries(
  ctx: CanvasRenderingContext2D,
  v: Pick<MapView, 'isEnabled' | 'art' | 'z' | 'industryFilter' | 'industries' | 'industryStyle' | 'redraw'>,
  view: Bounds4,
): void {
  if (!v.isEnabled('industry') || !v.art?.catalog.industries) return;
  const detail = v.z >= INDUSTRY_ZOOM, filter = v.industryFilter();
  for (const p of v.industries) {
    const planId = p.planId;
    const entry = planId ? v.art.catalog.industries[planId] : undefined;
    if (!planId || !entry || !p.axes || (filter && p.industry !== filter)) continue;
    const [a, b, c, d] = p.axes;
    const radius = entry.radius ?? Infinity;
    const rx = radius * Math.hypot(a, c), ry = radius * Math.hypot(b, d);
    if (p.x + rx < view[0] || p.x - rx > view[2] || p.y + ry < view[1] || p.y - ry > view[3]) continue;
    if (!v.art.industryBases.has(planId) && entry.middle) {
      void loadInto(v.art.industryBases, planId, entry.middle, v.redraw);
    }
    const base = v.art.industryBases.get(planId);
    const shapes = v.art.industryShapes;
    const styleUrl = entry[v.industryStyle];
    if (detail && v.industryStyle !== 'middle' && !shapes.has(planId) && typeof styleUrl === 'string') {
      shapes.set(planId, null);
      void loadShape(styleUrl).then(shape => {
        if (shape && v.art?.industryShapes === shapes) {
          shapes.set(planId, shape);
          v.redraw();
        }
      });
    }
    const shape = detail ? (v.industryStyle === 'middle' ? base : shapes.get(planId)) : null;
    if (!shape && !base) continue;
    ctx.save();
    ctx.transform(a, b, c, d, p.x, p.y);
    if (shape) {
      drawPlan(ctx, shape);
    } else if (base) {
      ctx.scale(1, -1);
      const outline = base.layers[0];
      ctx.fillStyle = p.waterSite ? '#87b4b1' : '#958675';
      ctx.fill(outline.path, outline.rule);
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.min(2.5, .9 / v.z);
      ctx.strokeStyle = p.waterSite ? '#c2eada' : '#766b5d';
      ctx.stroke(outline.path);
    }
    ctx.restore();
  }
}

// Use the same warm grey surfaces on road segments and junction polygons.
const roadPalette = new Map<string, string>([
  ['#2a2a2c', '#626260'], // asphalt
  ['#55514c', '#807b72'], // pavement
  ['#6b6660', '#888075'], // older streets
]);
const roadColor = (fill: string): string => roadPalette.get(fill) ?? fill;

// Roads (and track ballast) drawn from each template's cross-section along the saved curves.
function drawRoutePlans(ctx: CanvasRenderingContext2D, v: MapView, cells: EdgeCell[]): void {
  const art = v.art!;
  const routes = art.catalog.routes;
  ctx.lineCap = 'butt'; ctx.lineJoin = 'round';
  const { curves, patches } = art.junctions;
  if (v.isEnabled('road')) {
    for (const cell of cells) {
      cell.junctions ??= cell.edges.flatMap(e => patches.get(e) || []);
      for (const patch of cell.junctions) {
        ctx.fillStyle = roadColor(patch.border); ctx.fill(patch.outer);
        ctx.fillStyle = roadColor(patch.surface); ctx.fill(patch.inner);
        for (const line of patch.lines) {
          ctx.strokeStyle = line.color; ctx.lineWidth = line.width;
          ctx.setLineDash(line.dash); ctx.stroke(line.path);
        }
      }
    }
  }
  ctx.setLineDash([]);
  art.plans.forEach((plan, pi) => {
    const rail = plan.track;
    if (!v.isEnabled(rail ? 'rail' : 'road')) return;
    const mine = cells.filter(c => cellPath(c, 'has' + pi, (p, list) => {
      p.any = list.some(e => !e[9] && (e[10] ? routes[e[10]] === plan : false));
    }).any);
    if (!mine.length) return;
    const W = plan.width;
    const offsetPaths = (key: string, off: number) => mine.map(c => cellPath(c, key, (p, list) => {
      for (const e of list) if (!e[9] && e[10] && routes[e[10]] === plan) offsetPath(p, sampled(curves.get(e) || e), off);
    }));
    plan.bands.forEach(([x, w, fill], bi) => {
      ctx.lineWidth = w + (rail ? 1 : .05); ctx.strokeStyle = rail ? fill : roadColor(fill); // ballast shoulders merge parallel tracks
      for (const p of offsetPaths(`b${pi}:${bi}`, W / 2 - (x + w / 2))) ctx.stroke(p);
    });
    if (rail) return; // sleepers and rails are drawn on top by the track pass
    plan.lines.forEach(([x, color, width, dash], li) => {
      ctx.lineWidth = width; ctx.strokeStyle = color; ctx.setLineDash(dash ? dash.split(' ').map(Number) : []);
      for (const p of offsetPaths(`l${pi}:${li}`, W / 2 - x)) ctx.stroke(p);
    });
    ctx.setLineDash([]);
  });
  ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
}

// Asset-pack buildings at the exact placement stored in the save; models without a plan are drawn as
// simplified footprints (the viewer's existing palette) from their bounding boxes, under the plans.
const FOOT: Record<string, string> = { apron: '#c7c3b3', dock: '#b4ae9b', cargo: '#b9a589', platform: '#c6bdaa' };
function drawBuildings(ctx: CanvasRenderingContext2D, v: MapView, inView: (b: Bounds4) => boolean, h: PainterHelper): void {
  if (!v.art || v.z < BUILDING_ZOOM || !v.isEnabled('fac')) return;
  for (const s of v.art.instances.list) {
    if (s.style === 'apron' || !inView(s.box)) continue;
    if (s.plan && !v.art.shapes.has(s.model)) {
      void loadInto(v.art.shapes, s.model, v.art.catalog.buildings[s.model].svg, v.redraw);
    }
    const shape = s.plan ? v.art.shapes.get(s.model) : null;

    ctx.save();
    ctx.transform(...s.m);
    if (shape) {
      drawPlan(ctx, shape);
    } else {
      const [x0, y0, x1, y1] = s.bounds, w = x1 - x0, hh = y1 - y0;
      if ((s.style || s.kind) === 'building') h.roof((x0 + x1) / 2, (y0 + y1) / 2, w, hh);
      else {
        h.box(x0, y0, w, hh, FOOT[s.style || s.kind] || '#998e7d');
        if (s.style === 'platform' || s.style === 'cargo') {
          h.box(x0, y0 + .2, w, .5, '#f8eacd');
          h.box(x0, y1 - .7, w, .5, '#f8eacd');
        }
      }
    }
    ctx.restore();
  }
}

// Simplified station drawing, kept for modules the asset pack has no plan for.
function stationFallback(p: FacilityRecord, art: MapArt | null): FallbackOp[] {
  const ops: FallbackOp[] = [];
  const grid = (id: number, base: number): [number, number] => {
    const delta = id - base, i = Math.round(delta / 1000);
    return [5 * i, 4 * (delta - 1000 * i)];
  };
  if (p.path.endsWith('/modular_station.con')) {
    for (const [id, name] of p.slots) {
      if (name.includes('roof')) {
        const [x, y] = grid(id, 10400000);
        ops.push({ kind: 'roof', x, y, draw: (_c, h) => h.roof(x, y, 3.5, 36) });
        continue;
      }
      const base = name.startsWith('platform_passenger') ? 7400000 : name.startsWith('platform_cargo') ? 6400000 : 0;
      if (base) {
        const [x, y] = grid(id, base), width = base === 6400000 ? 9.6 : 4.8;
        ops.push({
          kind: 'platform',
          x,
          y,
          under: true,
          draw: (_c, h) => {
            h.box(x - width / 2, y - 20, width, 40, base === 6400000 ? '#b9a589' : '#c6bdaa');
            h.box(x - width / 2 + .2, y - 20, .5, 40, '#f8eacd');
            h.box(x + width / 2 - .7, y - 20, .5, 40, '#f8eacd');
            if (base === 7400000) { h.box(x - .55, y - 9, 1.1, 2.6, '#897b68'); h.box(x - .55, y + 7, 1.1, 2.6, '#897b68'); }
          },
        });
      }
      if (!name.includes('building')) continue;
      const b = [3400000, 3600000, 3700000, 3800000].reduce((a, q) => (Math.abs(id - a) < Math.abs(id - q) ? a : q));
      const delta = id - b;
      let tx: number, ty: number, rot = 0;
      if (b >= 3700000) {
        const i = Math.round(delta / 1000), j = Math.round((delta - i * 1000) / 20);
        tx = 5 * i + 2.5; ty = j * 40 + (b === 3700000 ? -32.5 : 32.5); rot = Math.PI / 2;
      } else {
        const i = Math.round(delta / 3000), t = delta - 3000 * i;
        tx = 5 * i + (b === 3400000 ? -10 : 10); ty = Math.round(t / 10) * 10;
      }
      ops.push({
        kind: 'building',
        x: tx,
        y: ty,
        draw: (c, h) => { c.save(); c.translate(tx, ty); c.rotate(rot); h.roof(0, 0, 13, 28); h.roof(0, 0, 16, 9); c.restore(); },
      });
    }
  } else if (p.path.endsWith('/airfield.con')) {
    for (const [id, name] of p.slots) {
      const x = -120 + 30 * (id - 10001000);
      if (Math.abs(x) > 350) continue;
      ops.push({
        kind: 'building',
        x,
        y: -90,
        draw: (_c, h) => {
          h.box(x - 28, -120, 56, 32, '#c7c3b3');
          if (name.includes('hangar') || name.includes('terminal')) {
            h.box(x - 19, -90, 38, 50, '#bebcb0');
            h.box(x - 0.45, -76, .9, 35, '#f3e0ac');
          }
          if (name.includes('hangar')) {
            for (let i = 0; i < 4; i++) {
              for (let j = 0; j < 3; j++) h.box(x - 19 + i * 9.5, -112 + j * 9, 9.5, 9, (i + j) % 2 ? '#e7e1d1' : '#b66b60');
            }
          } else if (name.includes('main')) { h.roof(x, -103, 36, 15); h.roof(x, -104, 13, 21); }
          else if (name.includes('terminal')) h.roof(x, -104, 20, 11);
        },
      });
    }
  }
  // Drop what an asset-pack instance of the same kind already covers. Airfields are matched as a whole:
  // their module grid is approximate, so any airport plan within the airfield replaces all of its blocks.
  const [a, b, c, d] = p.axes, world = (x: number, y: number): [number, number] => [p.x + a * x + c * y, p.y + b * x + d * y];
  if (p.path.endsWith('/airfield.con')) {
    const covered = art?.instances.list.some(s => s.model.startsWith('stations/air/') && Math.hypot(s.m[4] - p.x, s.m[5] - p.y) < 400); // includes apron footprints
    return covered ? [] : ops;
  }
  return ops.filter(o => !art?.instances.covers(o.kind, ...world(o.x, o.y)));
}

function painter(ctx: CanvasRenderingContext2D): PainterHelper {
  const h: PainterHelper = {
    box(x, y, w, hh, color) { ctx.fillStyle = color; ctx.fillRect(x, y, w, hh); },
    roof(x, y, w, hh) {
      h.box(x - w / 2 + .9, y - hh / 2 - .9, w, hh, '#a39476'); h.box(x - w / 2, y - hh / 2, w, hh, '#525e64');
      h.box(x - w / 2 + 1, y - hh / 2 + 1, w / 2 - 1, hh - 2, '#879399'); h.box(x, y - hh / 2 + 1, w / 2 - 1, hh - 2, '#6d7b81');
    },
  };
  return h;
}

function drawFacilities(ctx: CanvasRenderingContext2D, v: MapView, view: Bounds4, h: PainterHelper): void {
  if (!v.isEnabled('fac')) return;
  for (const p of v.map!.fac) {
    if (!p.slots.length || landmarkConstruction(p.path) || p.x < view[0] - 600 || p.y < view[1] - 600 || p.x > view[2] + 600 || p.y > view[3] + 600) continue;
    let cached = v.fallbacks.get(p);
    if (!cached || cached.art !== v.art) {
      cached = { ops: stationFallback(p, v.art), art: v.art };
      v.fallbacks.set(p, cached);
    }
    if (!cached.ops.length) continue;
    ctx.save(); ctx.translate(p.x, p.y); ctx.transform(p.axes[0], p.axes[1], p.axes[2], p.axes[3], 0, 0);
    for (const o of cached.ops) if (o.under) o.draw(ctx, h);
    for (const o of cached.ops) if (!o.under) o.draw(ctx, h);
    ctx.restore();
  }
}

// Legacy shares can have an airport surface kind without a route resource ID.
const fallbackAirPlans: Record<number, RoutePlan> = {
  1: { width: 29, bands: [[0, 29, '#878e8a']], lines: [[14.5, '#eeece2', .8, '6 9']] },
  2: { width: 10, bands: [[0, 10, '#b8b9aa']], lines: [[5, '#f5e6af', .65, null]] },
};

function indexAirLanes(edges: NetworkEdge[], routes: Record<string, RoutePlan> = {}): AirLaneTile[] {
  const groups = new Map<RoutePlan, { kind: number; edges: NetworkEdge[] }>();
  for (const e of edges) {
    const template = e[10] ? routes[e[10]] : undefined;
    const surface = e[9] ?? 0;
    const plan = template?.bands?.length ? template : fallbackAirPlans[surface];
    if (!plan) continue;
    let group = groups.get(plan);
    if (!group) { group = { kind: surface, edges: [] }; groups.set(plan, group); }
    group.edges.push(e);
  }
  const tiles: AirLaneTile[] = [];
  // Lay taxiways first and runways on top at their intersections.
  for (const [plan, group] of [...groups].sort((a, b) => b[1].kind - a[1].kind)) {
    for (const cell of edgeIndex(group.edges).cells) {
      const pathAt = (x: number): Path2D => {
        const path = new Path2D(), offset = plan.width / 2 - x;
        for (const e of cell.edges) {
          if (offset) offsetPath(path, sampled(e), offset);
          else curve(path, e);
        }
        return path;
      };
      // Adjacent bands of one material form a single continuous paved surface.
      const bands: RoutePlan['bands'] = plan.bands.every(b => b[2] === plan.bands[0][2])
        ? [[0, plan.width, plan.bands[0][2]]] : plan.bands;
      const surfaces = bands.map(([x, width, color]): AirLaneSurface => ({ path: pathAt(x + width / 2), width, color }));
      const markings = plan.lines.map(([x, color, width, dash]): AirLaneMarking => ({
        path: pathAt(x), width, color, dash: dash ? dash.split(' ').map(Number) : [],
      }));
      tiles.push({ bounds: cell.box, surfaces, markings });
    }
  }
  return tiles;
}

function drawAirLanes(ctx: CanvasRenderingContext2D, v: MapView, inView: (b: Bounds4) => boolean): void {
  const visible = v.airLanes.filter(tile => inView(tile.bounds));
  ctx.save();
  ctx.lineCap = 'butt'; ctx.lineJoin = 'round';
  for (const tile of visible) {
    for (const band of tile.surfaces) {
      ctx.strokeStyle = band.color; ctx.lineWidth = band.width; ctx.stroke(band.path);
    }
  }
  if (v.z >= BUILDING_ZOOM) {
    for (const tile of visible) {
      for (const line of tile.markings) {
        ctx.strokeStyle = line.color; ctx.lineWidth = line.width; ctx.setLineDash(line.dash); ctx.stroke(line.path);
      }
    }
  }
  ctx.restore();
}
