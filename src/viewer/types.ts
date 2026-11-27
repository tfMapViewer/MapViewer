import type { FacilityRecord, FacilitySlot, PlotRing, PlotSurfaceId } from '../shared/types.ts';

export type LocaleCode =
  | 'zh_CN'
  | 'zh_TW'
  | 'en'
  | 'de'
  | 'es'
  | 'fr'
  | 'it'
  | 'ja'
  | 'ko'
  | 'nl'
  | 'pl'
  | 'pt_BR'
  | 'ru';

export interface ResourceDictionary {
  messages: Record<string, string>;
  pluralMsgids: Record<string, unknown>;
  pluralForms: string | null;
}

export interface IndustryDefinition {
  id: string;
  name?: string;
  icon?: string;
  plan?: string;
  styles?: Record<string, string>;
  [key: string]: unknown;
}

export interface LandmarkPlan {
  model: string;
  radius: number;
  svg: string;
  modelToConstruction?: number[];
}

export interface LandmarkDefinition {
  id: string;
  name: string;
  construction: string;
  scope: string;
  main?: LandmarkPlan;
  stages?: Record<string | number, LandmarkPlan>;
}

export interface PlacedLandmark {
  hqSite?: FacilityRecord;
  path: string;
  x: number;
  y: number;
  axes: number[];
  landmark: LandmarkDefinition;
  plan: LandmarkPlan | null | undefined;
  slots?: FacilitySlot[];
  name?: string;
  level?: number;
  plots?: PlotRing[];
  plotSurfaces?: Record<number, PlotSurfaceId>;
  entityId?: number;
  baseResource?: true;
}

export interface ClimateColors {
  land: string;
  vegetation: string;
  shore: string;
  rock: string;
  snow?: string;
  waterShallow: string;
  waterDeep: string;
}

export interface ClimatePalette {
  label: string;
  mapColors: ClimateColors;
}

export interface IconCatalogEntry {
  name: string;
  svg: string;
}
