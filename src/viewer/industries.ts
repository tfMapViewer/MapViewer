import { definitions } from './industry-definitions.ts';
import type { IndustryDefinition } from './types.ts';

// Campaign resources can have the same relative definition as the base game.
export function industryDefinition(path: string): IndustryDefinition | null {
  const key = path.replace(/^(?:base::|::)\/?|^\//, '').replace(/::\/?/, '::/').replace(/\.con\.lua$/, '.con');
  return Object.hasOwn(definitions, key) ? definitions[key] : null;
}
