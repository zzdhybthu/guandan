"""Distil relative action values from DanZero into a small CPU/browser MLP.

Usage: fit-guandan-expert.py OUTPUT.json TEACHER_ROWS.jsonl [...]
All positions from a deal belong to one split. Pairs of actions in the same
hand share its unknown difficulty, so the fit targets their value difference.
"""
import hashlib
import json
import sys
import numpy as np
import torch
from torch import nn

torch.set_num_threads(2)
torch.manual_seed(63911)
rng = np.random.default_rng(63911)
rows = []
for path in sys.argv[2:]:
    with open(path) as src:
        rows.extend(json.loads(s) for s in src)
fold = {r['deal']:hashlib.sha256(str(r['deal']).encode()).digest()[0]%10 for r in rows}
sizes = np.array([len(r['q']) for r in rows])
starts = np.r_[0,np.cumsum(sizes)[:-1]]
x = torch.from_numpy(np.concatenate([np.array(r['x'],dtype='float32') for r in rows]))
q = torch.from_numpy(np.concatenate([np.array(r['q'],dtype='float32') for r in rows]))
best = np.array([np.argmax(r['q']) for r in rows])
bucket = np.array([fold[r['deal']] for r in rows])
model = nn.Sequential(nn.Linear(x.shape[1],32),nn.ReLU(),nn.Linear(32,16),nn.ReLU(),nn.Linear(16,1))
optimizer = torch.optim.AdamW(model.parameters(),lr=.002,weight_decay=.001)

def metrics(indices):
    with torch.no_grad():
        score = model(x).reshape(-1).numpy()
    regret, correct, chance = [], [], []
    for i in indices:
        label = q[starts[i]:starts[i]+sizes[i]].numpy()
        choice = np.argmax(score[starts[i]:starts[i]+sizes[i]])
        regret.append(label.max()-label[choice])
        correct.append(regret[-1]<1e-6)
        chance.append(label.max()-label.mean())
    return {'decisions':len(indices),'deals':len({rows[i]['deal'] for i in indices}),'regret':float(np.mean(regret)),
        'top1':float(np.mean(correct)),'uniformRegret':float(np.mean(chance))}

dev = np.flatnonzero(bucket==1)
best_regret = float('inf')
for epoch in range(55):
    # Compare both random pairs and pairs involving the teacher's best move.
    train = np.tile(np.flatnonzero(bucket>=2),4)
    rng.shuffle(train)
    for ids in np.array_split(train,max(1,len(train)//512)):
        a = starts[ids]+np.where(rng.random(len(ids))<.5,best[ids],rng.integers(sizes[ids]))
        b = starts[ids]+rng.integers(sizes[ids])
        gap = model(x[a]).flatten()-model(x[b]).flatten()
        loss = nn.functional.smooth_l1_loss(gap,q[a]-q[b],beta=.4)
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
    result = metrics(dev)
    if result['regret'] < best_regret:
        best_regret = result['regret']
        best_epoch = epoch
        weights = {k:v.detach().clone() for k,v in model.state_dict().items()}
    if epoch-best_epoch >= 8:
        break
model.load_state_dict(weights)
for name,ids in [('dev',dev),('test',np.flatnonzero(bucket==0))]:
    print(json.dumps({'name':name,'epoch':best_epoch,**metrics(ids)}))
with open(sys.argv[1],'w') as dest:
    json.dump([{'weights':layer.weight.detach().numpy().astype(float).round(6).tolist(),
        'bias':layer.bias.detach().numpy().astype(float).round(6).tolist()} for layer in model if isinstance(layer,nn.Linear)],dest,separators=(',',':'))
