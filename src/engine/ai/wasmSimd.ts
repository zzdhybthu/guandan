/**
 * Tiny 506-byte inline WebAssembly SIMD128 dense matrix-vector accelerator (`matvec`).
 * Supports arbitrary (rows, cols) with 16-float (4x f32x4) unrolled main loop + scalar tail:
 *  - mode 0: out[r] = b[r] + dot(w[r], x)
 *  - mode 1: out[r] = max(0, b[r] + dot(w[r], x))
 *  - mode 2: out[r] = out[r] + dot(w[r], x)  (b ignored)
 *
 * Gracefully returns `undefined` if WebAssembly SIMD128 is unavailable, allowing callers
 * to fall back transparently to pure TypeScript Float32Array loops.
 */

const MATVEC_WASM_B64 =
  'AGFzbQEAAAABCwFgB39/f39/f38AAg8BA2VudgZtZW1vcnkCAAEDAgEABwoBBm1hdHZlYwAACsEDAb4DBAV/BHsBfQF/IAVBAnQhCyALQQZ2QQZ0IRFBACEHAkADQCAHIARPDQEgACAHIAtsaiEJ/QwAAAAAAAAAAAAAAAAAAAAAIQz9DAAAAAAAAAAAAAAAAAAAAAAhDf0MAAAAAAAAAAAAAAAAAAAAACEO/QwAAAAAAAAAAAAAAAAAAAAAIQ9BACEIAkADQCAIIBFPDQEgAiAIaiEKIAwgCf0AAgAgCv0AAgD95gH95AEhDCANIAn9AAIQIAr9AAIQ/eYB/eQBIQ0gDiAJ/QACICAK/QACIP3mAf3kASEOIA8gCf0AAjAgCv0AAjD95gH95AEhDyAJQcAAaiEJIAhBwABqIQgMAAsLIAwgDf3kASAOIA/95AH95AEhDCAM/R8AIAz9HwGSIAz9HwIgDP0fA5KSIRACQANAIAggC08NASAQIAkqAgAgAiAIaioCAJSSIRAgCUEEaiEJIAhBBGohCAwACwsgBkECRgRAIAMgB0ECdGogAyAHQQJ0aioCACAQkjgCAAUgECABIAdBAnRqKgIAkiEQIAZBAUYEQCAQQwAAAACXIRALIAMgB0ECdGogEDgCAAsgB0EBaiEHDAALCws=';

let compiledModule: WebAssembly.Module | null | undefined;

function getMatvecModule(): WebAssembly.Module | null {
  if (compiledModule !== undefined) return compiledModule;
  if (typeof WebAssembly === 'undefined') {
    compiledModule = null;
    return null;
  }
  try {
    const bin = atob(MATVEC_WASM_B64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    compiledModule = new WebAssembly.Module(bytes);
    return compiledModule;
  } catch {
    compiledModule = null;
    return null;
  }
}

export interface WasmMatvecArena {
  readonly heap: Float32Array;
  alloc(len: number): number; // returns float index; byte offset = index * 4
  allocCopy(src: Float32Array): number;
  matvec(wIdx: number, bIdx: number, xIdx: number, outIdx: number, rows: number, cols: number, mode: 0 | 1 | 2): void;
}

/**
 * Create a self-contained WebAssembly SIMD128 linear-memory arena of `totalFloats` f32 elements.
 * Returns `null` if SIMD128 is unsupported on the current runtime.
 */
export function createWasmMatvecArena(totalFloats: number): WasmMatvecArena | null {
  const mod = getMatvecModule();
  if (!mod) return null;
  try {
    // Align to 64KB WASM pages (+1 page safety margin)
    const pages = Math.ceil((totalFloats * 4) / 65536) + 1;
    const memory = new WebAssembly.Memory({ initial: pages });
    const inst = new WebAssembly.Instance(mod, { env: { memory } });
    const fn = inst.exports.matvec as (
      wPtr: number,
      bPtr: number,
      xPtr: number,
      outPtr: number,
      rows: number,
      cols: number,
      mode: number,
    ) => void;
    const heap = new Float32Array(memory.buffer);
    let cursor = 0;

    return {
      heap,
      alloc(len: number): number {
        // Align to 4 floats (16 bytes) for optimal v128 loads
        const aligned = (cursor + 3) & ~3;
        if (aligned + len > heap.length) {
          throw new Error(`WasmMatvecArena overflow: need ${aligned + len}, have ${heap.length}`);
        }
        cursor = aligned + len;
        return aligned;
      },
      allocCopy(src: Float32Array): number {
        const idx = this.alloc(src.length);
        heap.set(src, idx);
        return idx;
      },
      matvec(wIdx, bIdx, xIdx, outIdx, rows, cols, mode) {
        fn(wIdx << 2, bIdx << 2, xIdx << 2, outIdx << 2, rows, cols, mode);
      },
    };
  } catch {
    return null;
  }
}
