"""Score this site's legal plays with the upstream rlcard-guandan DanZero model.

One line carries a public position; one response carries the unmodified
checkpoint's Q values. The upstream feature encoder and network are used as
published. See scripts/README.md for the pinned revision and invocation.
"""
import hashlib
import json
import os
from pathlib import Path
import sys

root = Path(os.environ['BENCH_DANZERO']).resolve()
sys.path.insert(0, str(root))
import numpy as np
import torch
from guandan_rlcard.baselines.danzero.danzero_agent import DanzeroAgent, card2num

torch.set_num_threads(1)
model_file = root / 'guandan_rlcard/baselines/danzero/q_network.ckpt'
if hashlib.sha256(model_file.read_bytes()).hexdigest() != 'a6f132e50e205709c0efdb1b550d935c5bfc313b21726b0e70e300b6cd7ea1a3':
    raise ValueError('Unexpected DanZero checkpoint')
os.environ['GUANDAN_DANZERO_CKPT'] = str(model_file)
model = DanzeroAgent(0,np.random.RandomState(0))
model.action.model_q.eval()
with torch.inference_mode():
    for line in sys.stdin:
        d = json.loads(line)
        model.mypos = d['seat']
        model.remaining = d['sizes']
        model.over = [s for s,n in enumerate(d['sizes']) if n == 0]
        model.action_seq = []
        model.history_action = {s:[] for s in range(4)}
        model.other_left_hands = [2]*54
        for c in card2num(d['hand']):
            model.other_left_hands[c] -= 1
        for seat, cards in d['history']:
            ids = card2num(cards)
            model.history_action[seat].append(ids or [-1])
            model.action_seq.append(ids or [-1])
            for c in ids:
                model.other_left_hands[c] -= 1
        if min(model.other_left_hands) < 0 or sum(model.other_left_hands) != sum(d['sizes'])-len(d['hand']):
            raise ValueError('Observation does not conserve cards')
        actions = [[None,None,cards] for cards in d['moves']]
        message = dict(indexRange=len(actions)-1,actionList=actions,handCards=d['hand'],curRank=d['level'],rank_list=d['levels'])
        obs = model.prepare(message)
        q = model.action.model_q.q(torch.tensor(obs['x_batch'],dtype=torch.float32))
        print(json.dumps(q.tolist()),flush=True)
