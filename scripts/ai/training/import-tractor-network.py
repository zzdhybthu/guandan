"""Import the pinned 80fen play network and its feature encoder.

Usage: python3 scripts/ai/training/import-tractor-network.py /path/to/80fen
The actor receives only public play, its own hand and the banker's own kitty.
Weight rows use symmetric 8-bit quantization. Biases retain float32 precision.
"""
import base64
import hashlib
import json
import re
import sys
from pathlib import Path
import numpy as np

upstream = Path(sys.argv[1])
out = Path(__file__).resolve().parents[3]/'src/engine/games/bashifen/models/third-party'
out.mkdir(exist_ok=True)
def checked(name, digest):
    data = (upstream/'engines'/name).read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError('Unexpected 80fen release file '+name)
    return data
source = checked('nn-rl2.js','a4d0b0656cbbb3d04a0b8ce5556b6451ee6a5c0a1b5cc584b0a12d7c65b75e5e').decode()
weights = np.frombuffer(checked('nn-rl2.f32','7f0619a2d2074ebe89014b21fc1f4ce7d9f058681ea6a4b4c79bc9c135d9dd6b'),dtype='<f4')
manifest = json.loads(re.search(r'var MAN=(.*?);\n',source)[1])
modules = source[source.index('var __defs='):source.index('__defs["view-state"]')]+source[source.index('__defs["view-state"]'):source.index('__defs["cand-net"]')]
header = ('/* Adapted from ChannonTian/80fen, Apache-2.0. Revision bcc4f2239d2b31f4c74971dbe8acb9a442bc9ad8.\n'
          ' * The original play kernel, actor feature extraction and dense inference are retained.\n'
          ' * This module omits the upstream browser UI and exposes scoring of supplied legal actions. */\n')
(out/'tractor-runtime.js').write_text(header+modules+
    "export const kernel = __req('kernel'), features = __req('feat'), Network = __req('net'), Actor = __req('policy'), viewState = __req('view-state');\n")
(out/'LICENSE-80fen').write_bytes((upstream/'LICENSE').read_bytes())
parts = []
for t in manifest['tensors']:
    w = weights[t['offset']:t['offset']+t['n']].reshape(t['shape'])
    if w.ndim == 1:
        parts.append(dict(bias=w.tolist()))
    else:
        scale = np.maximum(np.max(np.abs(w),axis=1)/127, 1e-12)
        data = np.rint(w/scale[:,None]).astype('int8')
        parts.append(dict(scale=scale.tolist(),data=base64.b64encode(data.tobytes()).decode()))
(out/'tractor-model.json').write_text(json.dumps(dict(manifest=manifest,parts=parts),separators=(',',':'))+'\n')
