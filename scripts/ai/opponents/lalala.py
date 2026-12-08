"""Run the published lalala competition bot with its own public card counter."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import random
import sys

root = Path(os.environ['BENCH_LALALA']).resolve()
for name, expected in {
    'action.py':'496146e9d5bc5f0e6e9cc84ed71a5019394be9100494499033bc14f867041dcb',
    'state.py':'0bb082de73273f7542219f81c89781e9fc20d2045cdbb028eb2193f18ea55f5d',
    'utils.py':'1ba64759af81f71fc991f0bd24957eedebf3d1c2042c3b45df049aaf617fa718',
}.items():
    if hashlib.sha256((root/name).read_bytes()).hexdigest() != expected:
        raise ValueError('Unexpected competition source '+name)
sys.path.insert(0, str(root))
from action import Action
from state import State

pass_action = ['PASS', 'PASS', 'PASS']
families = ['PASS','Single','Pair','Trips','ThreePair','ThreeWithTwo','TwoTrips','Straight','Bomb','StraightFlush']
sequences = {'ThreePair','TwoTrips','Straight','StraightFlush'}

def decide(d):
    seat, hand, level = d['seat'], d['hand'], d['level']
    state = State('local')
    state._myPos = seat
    for actor, cards in d['history']:
        state._curPos = actor
        state._curAction = ['play', '', cards] if cards else pass_action
        state.notify_play()
    if [state.history[str(s)]['remain'] for s in range(4)] != d['sizes']:
        raise ValueError('Public card counter differs from the played cards')
    def order(i):
        kind, rank, cards = d['moves'][i]
        if kind == 'PASS': return (0, 0, 0)
        faces = 'A23456789TJQK' if kind in sequences else '23456789TJQKA'.replace(level,'')+level+'BR'
        return families.index(kind), len(cards), faces.index(rank)
    indices = sorted(range(len(d['moves'])), key=order)
    moves = [d['moves'][i] for i in indices]
    policy = Action('local')
    random.seed(d['seed'])
    fallback = False
    try:
        if d['target']:
            choice = policy.passive(moves, hand, level, d['target'], d['target'], seat, d['holder'],
                state.remain_cards, d['sizes'], state.pass_num, state.my_pass_num, state.remain_cards_classbynum)
        else:
            choice = policy.active(moves, hand, level, d['sizes'], seat, state.remain_cards)
        if not isinstance(choice, int) or not 0 <= choice < len(moves):
            raise IndexError('Bot returned an invalid action')
    except (KeyError, IndexError, ValueError, TypeError, UnboundLocalError):
        fallback = True
        choice = policy.random_parse({'indexRange':len(moves)-1, 'actionList':moves})
    return {'index':indices[choice], 'fallback':fallback}

with open(os.devnull, 'w') as quiet:
    for line in sys.stdin:
        with contextlib.redirect_stdout(quiet):
            reply = decide(json.loads(line))
        print(json.dumps(reply), flush=True)
