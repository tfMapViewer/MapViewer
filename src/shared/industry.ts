import { industryIds } from './industry-ids.ts';

// Resolve canonical industry type ID for both base and campaign constructions.
export function industryType(path: string): string | null {
  const key = path.replace(/^(?:base::|::)\/?|^\//, '').replace(/::\/?/, '::/').replace(/\.con\.lua$/, '.con');
  if (Object.hasOwn(industryIds, key)) return industryIds[key];
  // Uncatalogued industries still get a type ID from their folder name.
  return path.match(/^(?:[\w-]*::\/?)?\/?industries\/([^/]+)/)?.[1] || null;
}
