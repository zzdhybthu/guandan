/**
 * Universal lazy model asset loader for browser (main thread & Web Worker) and Node.js.
 * - Caches loaded ArrayBuffers & parsed JSON objects in memory per runtime.
 * - Deduplicates concurrent in-flight loads.
 * - Never triggers Vite Node-module bundling errors in browser builds.
 */

const bufferCache = new Map<string, ArrayBuffer>();
const jsonCache = new Map<string, unknown>();
const inflightBuffers = new Map<string, Promise<ArrayBuffer>>();

function normalizeModelPath(relativePath: string): string {
  return relativePath.replace(/^\/+/, '');
}

function resolveBrowserUrl(relativePath: string): string {
  const clean = normalizeModelPath(relativePath);
  const env = (import.meta as unknown as { env?: { BASE_URL?: string } }).env;
  const base = env?.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return `${normalizedBase}${clean}`;
}

function isNodeRuntime(): boolean {
  return (
    typeof process !== 'undefined' &&
    typeof process.versions === 'object' &&
    typeof process.versions?.node === 'string' &&
    typeof window === 'undefined' &&
    typeof (globalThis as unknown as { WorkerGlobalScope?: unknown }).WorkerGlobalScope === 'undefined'
  );
}

/** Pre-populate cache (e.g. when main thread transfers a buffer to a worker). */
export function registerModelBuffer(relativePath: string, buffer: ArrayBuffer): void {
  bufferCache.set(normalizeModelPath(relativePath), buffer);
}

export async function loadModelBuffer(relativePath: string): Promise<ArrayBuffer> {
  const key = normalizeModelPath(relativePath);
  const cached = bufferCache.get(key);
  if (cached) return cached;

  const existing = inflightBuffers.get(key);
  if (existing) return existing;

  const promise = (async () => {
    if (isNodeRuntime()) {
      const fsName = 'node:fs';
      const pathName = 'node:path';
      const fs = (await import(/* @vite-ignore */ fsName)) as typeof import('node:fs');
      const path = (await import(/* @vite-ignore */ pathName)) as typeof import('node:path');
      const fullPath = path.resolve(process.cwd(), 'public', key);
      const buf = fs.readFileSync(fullPath);
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      bufferCache.set(key, ab);
      return ab;
    }

    const url = resolveBrowserUrl(key);
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`Failed to fetch model asset ${url}: HTTP ${resp.status}`);
    }
    const ab = await resp.arrayBuffer();
    bufferCache.set(key, ab);
    return ab;
  })().finally(() => {
    inflightBuffers.delete(key);
  });

  inflightBuffers.set(key, promise);
  return promise;
}

export async function loadModelJson<T = unknown>(relativePath: string): Promise<T> {
  const key = normalizeModelPath(relativePath);
  if (jsonCache.has(key)) return jsonCache.get(key) as T;
  const ab = await loadModelBuffer(key);
  const text = new TextDecoder().decode(ab);
  const parsed = JSON.parse(text) as T;
  jsonCache.set(key, parsed);
  return parsed;
}

export function getCachedModelBuffer(relativePath: string): ArrayBuffer | undefined {
  return bufferCache.get(normalizeModelPath(relativePath));
}

export function getCachedModelJson<T = unknown>(relativePath: string): T | undefined {
  return jsonCache.get(normalizeModelPath(relativePath)) as T | undefined;
}
