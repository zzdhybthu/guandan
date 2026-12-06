/**
 * Resolve a public asset path relative to Vite's configured `base` URL
 * (works identically at `/` in local dev and `/poker/` in production subpath deployments).
 */
export function assetUrl(relativePath: string): string {
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return `${normalizedBase}${relativePath.replace(/^\/+/, '')}`;
}
