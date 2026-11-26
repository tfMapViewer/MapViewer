import resources from './tables/resources.ts';
import missions from './tables/missions.ts';

const resourceTable: Record<string, string | null> = resources;
const missionTable: Record<string, Record<string, string>> = missions;

const scopes = new Map<string, string[]>();
for (const id of Object.keys(resourceTable)) {
  const [scope, path] = id.split('::/');
  let list = scopes.get(path);
  if (!list) { list = []; scopes.set(path, list); }
  list.push(scope);
}

export function resourceKey(id: string, packages?: string[]): string | null {
  const [prefix, local] = id.replace(/\.con\.lua$/, '.con').split('::');
  const path = (local ?? prefix).replace(/^\/+/, '');
  const candidates = scopes.get(path);
  if (!candidates) return null;
  let scope: string | false = local != null && prefix;
  if (!scope) {
    // Older shares have no package list. A shared key is safe even if its scope is unknown.
    if (!packages) {
      const keys = new Set(candidates.map(s => resourceTable[s + '::/' + path]));
      return keys.size === 1 ? (keys.values().next().value ?? null) : null;
    }
    const active = candidates.filter(s => s !== 'base' && packages.includes(s));
    if (active.length > 1) return null;
    scope = active[0] || 'base';
  }
  return resourceTable[scope + '::/' + path] ?? null;
}

export function missionEntities(packages?: string[]): Record<string, string> | null {
  const active = (packages || []).filter(p => Object.hasOwn(missionTable, p));
  return active.length === 1 ? missionTable[active[0]] : null;
}
