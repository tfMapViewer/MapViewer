// Use the local path for resource categories. Artwork and model lookups need the full scoped ID.
export function localResourcePath(id: string): string {
  const scope = id.indexOf('::');
  return scope < 0 ? id : id.slice(scope + 2).replace(/^\//, '');
}
