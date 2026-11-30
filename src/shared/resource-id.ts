// Use the local path for resource categories. Artwork and model lookups need the full scoped ID.
export function localResourcePath(id: string): string {
  const scope = id.indexOf('::');
  return scope < 0 ? id : id.slice(scope + 2).replace(/^\//, '');
}

const cleaningPlant = 'game_mechanics/emission/pollution_cleanup_facility.con';

export function isCleaningPlant(id: string): boolean {
  return id === cleaningPlant || id === 'base::/' + cleaningPlant || id === '::/' + cleaningPlant;
}
