"""Fit the Shanghai four-seat endgame residual to independently solved physical boards.

Usage: python3 fit-landlord-short.py /path/to/128-shards /tmp/models
"""
import json, sys
from collections import Counter
from pathlib import Path
import numpy as np, torch
from torch import nn
from torch.nn import functional as F
b=Path(sys.argv[1]); outdir=Path(sys.argv[2]); outdir.mkdir(parents=True,exist_ok=True)
torch.set_num_threads(2);torch.manual_seed(497661);np.random.seed(803)
rows=[];attempts=timeouts=0
for i in range(128):
 p=b/f'short-boards-{i}.json'
 if not p.exists():raise FileNotFoundError(p)
 d=json.loads(p.read_bytes());rows+=d['rows'];attempts+=d['attempts'];timeouts+=d['timeouts']
ids=np.array([r['i'] for r in rows]);synth=np.array([r['synthetic'] for r in rows]);style=np.array([r['style'] for r in rows])
base=torch.tensor([r['base'] for r in rows]).clamp(-.99,.99);logits=torch.logit((base+1)/2)
y=torch.tensor([r['y'] for r in rows],dtype=torch.float32)
x=torch.tensor([r['x'] for r in rows],dtype=torch.float32)
counts=Counter(ids);w=torch.tensor([1/counts[i] for i in ids],dtype=torch.float32)
# Hash the full deal before splitting; all afterstates remain together.
fold=((ids.astype('int64')*2654435761 & 0xffffffff)>>16)%10
train=np.flatnonzero((fold<7)&(synth|(style!=3)));dev=np.flatnonzero((fold==7)&(~synth)&(style!=3))
model=nn.Sequential(nn.Linear(x.shape[1],40),nn.ReLU(),nn.Linear(40,16),nn.ReLU(),nn.Linear(16,1))
opt=torch.optim.AdamW(model.parameters(),lr=.002,weight_decay=.001)
def metrics(index):
 with torch.no_grad():
  z=logits[index]; v=(w[index]/w[index].sum());pred=z+model(x[index]).ravel();t=y[index]
  def assess(q):return [float(v@F.binary_cross_entropy_with_logits(q,t,reduction='none')),float(v@((q.sigmoid()-t)**2)),float(v@((q>0)==(t>0)).float())]
  return dict(deals=len(set(ids[index])),states=len(index),old=assess(z),model=assess(pred))
best=99
for epoch in range(70):
 for idx in np.array_split(np.random.permutation(train),max(1,len(train)//512)):
  z=logits[idx]+model(x[idx]).ravel();loss=F.binary_cross_entropy_with_logits(z,y[idx],weight=w[idx],reduction='sum')/w[idx].sum()
  opt.zero_grad();loss.backward();opt.step()
 val=metrics(dev)['model'][0]
 if val<best-.0001:
  best=val;bestepoch=epoch;state={k:v.detach().clone() for k,v in model.state_dict().items()}
 if epoch-bestepoch>=10:break
model.load_state_dict(state)
layers=[dict(weights=m.weight.detach().numpy().astype(float).round(6).tolist(),bias=m.bias.detach().numpy().astype(float).round(6).tolist()) for m in model if isinstance(m,nn.Linear)]
(outdir/'short-table-model.json').write_text(json.dumps(layers,separators=(',',':')))
groups={'train':train,'development':dev,'unseenDeals':np.flatnonzero((fold>=8)&(~synth)&(style!=3)),'unseenStyle':np.flatnonzero((~synth)&(style==3)),'unseenSynthetic':np.flatnonzero((fold>=8)&synth)}
out=dict(seeds=65536,oracleAttempts=attempts,oracleTimeouts=timeouts,epoch=bestepoch,groups={k:metrics(ix) for k,ix in groups.items()})
(outdir/'short-leaf-fit.json').write_text(json.dumps(out));print(out,flush=True)
