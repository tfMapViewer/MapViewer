// Runtime pack generated from the headquarters asset library by tools/sync-assets.js.
export const modules: Record<string, { id: string }>;
export const models: Record<string, { svg: string; z: number[] }>;
export const ground: Record<string, { svg: string; priority: number; matrix: number[] }[]>;
export function resolveLayout(records: [number, string][], definitions: typeof modules, catalog: { models: typeof models }): {
  objects: [string, number[]][];
  slots: { id: number; install: number[] }[];
  drawOrder: number[];
};
