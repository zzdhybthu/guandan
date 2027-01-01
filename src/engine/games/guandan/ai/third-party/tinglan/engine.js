// Extracted from JolinChenxx/tinglan-guandan (GD + GDFeat + GDNet + GDHyper + Coach v3.1)
// Two physical decks. Seats run counterclockwise from the local player.
const GD = (()=>{
const range=n=>Array.from({length:n},(_,i)=>i), deck=range(108), seats=range(4)
const rank=c=>c%54>=52?c%54-37:2+Math.floor(c%54/4)
const suit=c=>c%54>=52?-1:(c%54)%4
const face=r=>['','','2','3','4','5','6','7','8','9','10','J','Q','K','A','小王','大王'][r]
const symbols='♠♥♣♦'
const tag=c=>(symbols[suit(c)]||'')+face(rank(c))
const wild=(c,L)=>rank(c)===L&&suit(c)===1
const power=(r,L)=>r===L?15:r>14?r+1:r
const sort=(hand,L,bySuit=false)=>hand.slice().sort((a,b)=>
 Number(wild(b,L))-Number(wild(a,L))||(bySuit?suit(b)-suit(a):0)||
 power(rank(b),L)-power(rank(a),L)||suit(a)-suit(b)||a-b)
const names={single:'单张',pair:'对子',triple:'三张',boat:'三带对',run:'顺子',pairs:'三连对',steel:'钢板',bomb:'炸弹',flush:'同花顺',rocket:'四大天王'}
const isBomb=m=>m&&m.tier>0
function beats(m,prev){
 if(!prev)return true
 if(m.tier!==prev.tier)return m.tier>prev.tier
 return m.type===prev.type&&m.value>prev.value
}
function describe(m){
 if(!m)return '过'
 const f=face(m.main)
 switch(m.type){
 case 'single':return f
 case 'pair':return '对'+f
 case 'triple':return '三张'+f
 case 'boat':return '三张'+f+'带对'+face(m.extra)
 case 'bomb':return ['','','','','四','五','六','七','八','九','十'][m.ids.length]+'炸 · '+f
 case 'rocket':return names.rocket
 default:return names[m.type]+' '+(m.type==='flush'?symbols[m.extra]:'')+face(m.low)+'–'+f
 }
}
function shortKey(m){return m?[m.type,m.main,m.extra??'-',m.ids.length].join('/'):''}
// Pattern slots store natural ranks. A wildcard may fill a missing non-joker
// slot, including a suit-constrained one. Validate a human selection by
// generating on the selected subset only, never by matching canonical IDs.
const sequences=[]
for(const [type,len,count] of [['run',5,1],['pairs',3,2],['steel',2,3]]){
 for(let end=len;end<=14;end++){
  const slots=range(len).map(j=>[end-len+1+j===1?14:end-len+1+j,count])
  sequences.push({type,end,slots})
 }
}
function generate(hand,L,prev=null,exact=false){
 const n=hand.length, out=[], groups=Array.from({length:17},()=>[]), ws=[]
 for(const c of hand){if(wild(c,L))ws.push(c);else groups[rank(c)].push(c)}
 const wants=(t,k)=>k<=n&&(!exact||n===k)&&(!prev||prev.type===t)
 const add=(type,main,ids,extra,as=[],low)=>{
  const seq=low!=null
  const tier=type==='rocket'?99:type==='flush'?5.5:type==='bomb'?ids.length:0
  const m={type,main,ids,extra,as,low,tier,value:seq?main:power(main,L)}
  if(beats(m,prev))out.push(m)
 }
 function shape(t,main,slots,extra,low,flushSuit=-1){
  let needed=0
  for(const [r,k] of slots){
   const cnt=flushSuit<0?groups[r].length:Number(groups[r].some(c=>suit(c)===flushSuit))
   if(cnt<k){if(r>14)return;needed+=k-cnt;if(needed>ws.length)return}
  }
  const ids=[],as=[]
  for(const [r,k] of slots){
   const cards=groups[r]
   for(let j=0;j<k;j++){
    const c=flushSuit<0?cards[j]:cards.find(x=>suit(x)===flushSuit)
    if(c!=null)ids.push(c)
    else{const id=ws[as.length];ids.push(id);as.push([id,r,flushSuit])}
   }
  }
  add(t,main,ids,extra,as,low)
 }
 if(wants('single',1)){
  const shown=new Set()
  for(const c of hand){if(!shown.has(rank(c))||wild(c,L)){shown.add(rank(c));add('single',rank(c),[c])}}
 }
 for(let r=2;r<=16;r++){
  const count=groups[r].length
  if(!count&&r!==L)continue
  const max=count+(r<=14?ws.length:0)
  if(max>=2&&wants('pair',2))shape('pair',r,[[r,2]])
  if(max>=3&&wants('triple',3))shape('triple',r,[[r,3]])
  if(max>=4){
   for(let k=4;k<=max;k++)if(!exact||k===n)shape('bomb',r,[[r,k]])
  }
  if(max>=3&&wants('boat',5)){
   for(let p=2;p<=16;p++)if(p!==r&&groups[p].length+(p<15?ws.length:0)>=2)
    shape('boat',r,[[r,3],[p,2]],p)
  }
 }
 if(groups[15].length===2&&groups[16].length===2&&(!exact||n===4))add('rocket',16,[...groups[15],...groups[16]])
 for(const {type,end,slots} of sequences){
  const k=type==='run'?5:6
  if(wants(type,k))shape(type,end,slots,undefined,slots[0][0])
  if(type==='run'&&n>=5&&(!exact||n===5)&&(!prev||prev.tier<=5.5)){
   for(let s=0;s<4;s++)shape('flush',end,slots,s,slots[0][0],s)
  }
 }
 return out
}
function identify(ids,L,prev=null){
 if(!ids.length||ids.length>10||new Set(ids).size!==ids.length)return []
 return generate(ids,L,prev,true).filter(m=>m.ids.length===ids.length)
}
function shuffle(rng=Math.random){
 const cards=deck.slice()
 for(let j=107;j>0;j--){let k=Math.floor(rng()*(j+1));[cards[k],cards[j]]=[cards[j],cards[k]]}
 return cards
}
const clone=x=>JSON.parse(JSON.stringify(x))
function start(levels=[2,2],last=null,rng=Math.random){
 const L=last?levels[last[0]%2]:2, cards=shuffle(rng)
 const hands=seats.map(()=>[])
 let i=0
 while(rank(cards[i])>14||wild(cards[i],L))i++
 const first=last?(last[0]%2===last[1]%2?(last[0]+1)%4:last[3]):(rank(cards[i])-1)%4
 for(let j=0;j<108;j++)hands[(first+j)%4].push(cards[j])
 const turn=(first+i)%4
 const s={L,levels:levels.slice(),hands,turn,phase:'play',order:[],target:null,owner:null,passed:[],log:[],trick:1,exchange:[],initial:null,opening:last?null:cards[i],last,anti:false}
 if(last){
  const double=last[0]%2===last[1]%2
  const donors=double?last.slice(2):[last[3]]
  if(donors.flatMap(p=>hands[p]).filter(c=>rank(c)===16).length===2){
   s.anti=true;s.turn=last[0]
  }else{
   s.phase='give';s.exchange=donors.map(p=>({from:p,to:null,gift:null,back:null}))
   s.turn=donors[0];return s
  }
 }
 open(s);return s
}
function open(s){
 s.phase='play';s.initial={hands:clone(s.hands),turn:s.turn}
}
function options(s){
 const h=s.hands[s.turn], L=s.L
 if(s.phase==='give'){
  const valid=h.filter(c=>!wild(c,L))
  const v=Math.max(...valid.map(c=>power(rank(c),L)))
  return valid.filter(c=>power(rank(c),L)===v)
 }
 if(s.phase==='return'){
  const low=h.filter(c=>power(rank(c),L)<=10)
  const v=Math.min(...h.map(c=>power(rank(c),L)))
  return low.length?low:h.filter(c=>power(rank(c),L)===v)
 }
 return []
}
function trade(s,id){
 if(!options(s).includes(id))throw Error('不符合贡还规则')
 const giving=s.phase==='give',field=giving?'gift':'back',e=s.exchange
 const item=e.find(x=>x[field]===null)
 item[field]=id
 const pending=e.find(x=>x[field]===null)
 if(pending){s.turn=giving?pending.from:pending.to;return}
 if(giving){
  e.sort((a,b)=>power(rank(b.gift),s.L)-power(rank(a.gift),s.L))
  const same=e.length===2&&rank(e[0].gift)===rank(e[1].gift)
  e.forEach((x,i)=>{
   x.to=same?(x.from+3)%4:s.last[i]
   s.hands[x.from].splice(s.hands[x.from].indexOf(x.gift),1)
   s.hands[x.to].push(x.gift)
  })
  s.phase='return';s.turn=e[0].to
 }else{
  for(const x of e){
   s.hands[x.to].splice(s.hands[x.to].indexOf(x.back),1)
   s.hands[x.from].push(x.back)
  }
  s.turn=e.find(x=>x.to===s.last[0]).from
  open(s)
 }
}
function result(s){
 const order=s.order,team=order[0]%2,levels=s.levels.slice(),partner=(order[0]+2)%4
 const place=order.indexOf(partner)+1,step=5-place
 const won=s.L===14&&levels[team]===14&&place<4
 levels[team]=Math.min(14,levels[team]+step)
 return {team,levels,won,place,step,gain:levels[team]-s.levels[team],double:place===2}
}
function act(s,move){
 if(s.phase!=='play')throw Error('当前不能出牌')
 const p=s.turn, hand=s.hands[p]
 let m=null
 if(move){
  if(!move.ids.every(id=>hand.includes(id)))throw Error('牌不在手中')
  m=identify(move.ids,s.L,s.target).find(x=>shortKey(x)===shortKey(move))
  if(!m)throw Error('出牌不合法')
 }else if(!s.target)throw Error('领出必须出牌')
 const e={p,m,k:s.trick}
 s.log.push(e)
 if(m){
  s.hands[p]=hand.filter(c=>!m.ids.includes(c))
  s.owner=p;s.target=m;s.passed=[]
  if(!s.hands[p].length)s.order.push(p)
  if(s.order.length===3||s.order.length===2&&s.order[0]%2===s.order[1]%2){
   s.order.push(...seats.filter(i=>!s.order.includes(i)))
   s.phase='done';s.result=result(s);return e
  }
 }else s.passed.push(p)
 if(seats.every(i=>i===s.owner||!s.hands[i].length||s.passed.includes(i))){
  const old=s.owner
  s.turn=s.hands[old].length?old:(old+2)%4
  e.leader=s.turn
  s.owner=null;s.target=null;s.passed=[];s.trick++
 }else{
  do{s.turn=(s.turn+1)%4}while(!s.hands[s.turn].length)
 }
 return e
}
function rewind(s,index){
 if(!s.initial||index<0||index>s.log.length)throw Error('牌谱位置无效')
 const a={...s,hands:clone(s.initial.hands),turn:s.initial.turn,order:[],phase:'play',trick:1,owner:null,target:null,passed:[],log:[]}
 delete a.result
 for(let i=0;i<index;i++)act(a,s.log[i].m)
 return a
}
// This is the only view passed into a playing strategy. No unplayed opponent IDs.
function observe(s,p=s.turn){
 return {p,hand:s.hands[p].slice(),L:s.L,levels:s.levels.slice(),sizes:s.hands.map(h=>h.length),
  order:s.order.slice(),target:s.target,owner:s.owner,passed:s.passed.slice(),log:s.log,
  exchange:s.exchange.map(x=>({...x,back:x.to===p||x.from===p?x.back:null})),anti:s.anti,opening:s.opening,starter:s.initial?.turn}
}
return {range,deck,seats,rank,suit,face,symbols,tag,wild,power,sort,names,beats,isBomb,describe,shortKey,generate,identify,shuffle,clone,start,options,trade,result,act,rewind,observe}
})()
// ESM export at bottom of file




;

// Canonical, Zero-Drift Feature Extractor for Guandan Deep RL (MR-Net + Belief-Net + PR-Critic)
// Inspired by DanZero (513+54), PerfectDou (card-matrix + combo channels), and PerfectDan (D3MC + PGSP).
// Compatible with both Browser <script> (global GDFeat) and Node require('./features.js').
const GDFeat = ((G) => {
  const { seats, rank, suit, wild, power, isBomb, identify } = G;

  const MOVE_TYPES = ['single', 'pair', 'triple', 'boat', 'run', 'pairs', 'steel', 'bomb', 'flush', 'rocket'];
  const TYPE_IDX = Object.create(null);
  for (let i = 0; i < MOVE_TYPES.length; i++) TYPE_IDX[MOVE_TYPES[i]] = i;

  // Canonical exported feature dimensions (zero-drift across browser JS, Node actors, and Python learner)
  // State layout (434 dims):
  //   [0..59]    My hand rank thermometer (2..16 x >=1,>=2,>=3,>=4)          = 60
  //   [60..74]   My hand rank continuous counts (2..16, cnt/8)               = 15
  //   [75..126]  My hand suit presence (4 suits x ranks 2..14)               = 52
  //   [127..128] My wildcards thermometer (>=1, >=2)                         =  2
  //   [129..144] My hand global combinatorial & decomposition summary        = 16
  //   [145..175] Unseen cards per rank (cnt/8 + bomb-risk) + otherWild/2     = 31
  //   [176..180] Dynamic Boss indicators (topS/P/T, maxBombTier, bombProb)   =  5
  //   [181..224] Seat-relative status [me,next,mate,prev] x 11               = 44
  //   [225..246] Current table target state                                  = 22
  //   [247..267] Match/Level context (L one-hot 13 + 8 scalars)              = 21
  //   [268..403] Recent play history (last 8 log entries x 17)               = 136
  //   [404..421] Per-seat pass-voids & lead-shape affinity [next,mate,prev]  = 18
  //   [422..433] Known cards (opening/tribute) per seat [next,mate,prev] x 4 = 12
  const STATE_DIM = 434;

  // Action + Post-Move Residual layout (104 dims):
  //   [0..10]    Action type one-hot (pass + 10 move types)                  = 11
  //   [11..24]   Action properties & tactical flags                          = 14
  //   [25..39]   Action rank participation mask (ranks 2..16)                = 15
  //   [40..54]   Residual rank counts (remCnt[2..16] / 8)                    = 15
  //   [55..69]   Residual lonely singleton mask (remCnt[2..16] === 1)        = 15
  //   [70..84]   Residual multi-card mask (remCnt[2..16] >= 2)               = 15
  //   [85..86]   Residual wilds/2, residual card count/27                    =  2
  //   [87..103]  Exact decomposition deltas, residual stats & team synergies = 17
  const ACT_DIM = 104;

  // Global Perfect-Info Extra layout for PR-Critic (108 dims, training only):
  //   [0..89]    Exact rank counts (cnt/8 + bomb flag) for [next,mate,prev]  = 90
  //   [90..92]   Exact wild counts/2 for [next,mate,prev]                    =  3
  //   [93..95]   Flush potential/3 for [next,mate,prev]                      =  3
  //   [96..107]  Exact turns/controls/surplus/bombs for [next,mate,prev] x 4 = 12
  const GLOBAL_EXTRA_DIM = 108;

  // Belief Head target layout (54 dims):
  //   For each seat in [next, mate, prev] (3 x 17 = 51):
  //     [0..14]  Non-wild rank count / 8 (ranks 2..16)
  //     [15]     Wildcard count / 2
  //     [16]     Flush potential flag (0 or 1)
  //   [51..53]   Has-bomb binary flag (4+ bomb, flush, or rocket) for [next, mate, prev]
  const BELIEF_DIM = 54;

  const ZERO_DEC = Object.freeze({
    score: 0, turns: 0, controls: 0, bombCount: 0, bombPower: 0,
    weak: 0, singles: 0, pairs: 0, triples: 0
  });

  // Precomputed sequence & flush templates (matching Coach in strategy.js 100%)
  const SEQ_LIST = [];
  for (let start = 1; start <= 13; start++) {
    const r0 = start === 1 ? 14 : start, r1 = start + 1;
    SEQ_LIST.push({ type: 'steel', w: 3, end: r1, ranks: [r0, r1] });
  }
  for (let start = 1; start <= 12; start++) {
    const rs = [0, 1, 2].map(j => start + j === 1 ? 14 : start + j);
    SEQ_LIST.push({ type: 'pairs', w: 2, end: rs[2], ranks: rs });
  }
  for (let start = 1; start <= 10; start++) {
    const rs = [0, 1, 2, 3, 4].map(j => start + j === 1 ? 14 : start + j);
    SEQ_LIST.push({ type: 'run', w: 1, end: rs[4], ranks: rs });
  }
  const FLUSH_WINDOWS = [];
  for (let start = 1; start <= 10; start++) {
    const rs = [0, 1, 2, 3, 4].map(j => start + j === 1 ? 14 : start + j);
    FLUSH_WINDOWS.push({ end: rs[4], ranks: rs });
  }

  // Reusable scratch buffers to minimize GC allocations in tight loops
  const _playedMask = new Uint8Array(108);
  const _remCnt = new Uint8Array(17);
  const _usedRank = new Uint8Array(17);
  const _remSc = [new Uint8Array(15), new Uint8Array(15), new Uint8Array(15), new Uint8Array(15)];
  const _tmpSc = [new Uint8Array(15), new Uint8Array(15), new Uint8Array(15), new Uint8Array(15)];
  const _tmpCnt = new Uint8Array(17);

  function clamp(x, lo, hi) {
    return x < lo ? lo : x > hi ? hi : x;
  }

  // Strictly monotonic tier normalization in [0, 1]:
  // 0->0, 4->0.364, 5->0.455, 5.5(flush)->0.500, 6->0.545, ..., 10->0.909, 99(rocket)->1.0
  function normTier(t) {
    if (!t || t <= 0) return 0;
    if (t >= 99) return 1.0;
    return (t > 10 ? 10 : t) / 11;
  }

  function fillCountsAndSuits(h, L, cntOut, scOut) {
    cntOut.fill(0);
    if (scOut) {
      scOut[0].fill(0); scOut[1].fill(0); scOut[2].fill(0); scOut[3].fill(0);
    }
    let w = 0;
    for (let i = 0; i < h.length; i++) {
      const c = h[i];
      if (wild(c, L)) {
        w++;
      } else {
        const r = rank(c);
        cntOut[r]++;
        if (scOut && r <= 14) scOut[suit(c)][r]++;
      }
    }
    return w;
  }

  function countFlushes(sc, wilds) {
    let natFlushes = 0, wildFlushes = 0;
    for (let su = 0; su < 4; su++) {
      const row = sc[su];
      for (let f = 0; f < FLUSH_WINDOWS.length; f++) {
        const rs = FLUSH_WINDOWS[f].ranks;
        let miss = 0;
        if (!row[rs[0]]) miss++;
        if (!row[rs[1]]) miss++;
        if (!row[rs[2]]) miss++;
        if (!row[rs[3]]) miss++;
        if (!row[rs[4]]) miss++;
        if (miss === 0) natFlushes++;
        else if (miss <= wilds) wildFlushes++;
      }
    }
    return { natFlushes, wildFlushes };
  }

  function hasAnyFlush(sc, wilds) {
    for (let su = 0; su < 4; su++) {
      const row = sc[su];
      for (let f = 0; f < FLUSH_WINDOWS.length; f++) {
        const rs = FLUSH_WINDOWS[f].ranks;
        let miss = 0;
        if (!row[rs[0]]) miss++;
        if (!row[rs[1]]) miss++;
        if (!row[rs[2]]) miss++;
        if (!row[rs[3]]) miss++;
        if (!row[rs[4]]) miss++;
        if (miss <= wilds) return true;
      }
    }
    return false;
  }

  function buildIntactFlushMask(h, L, sc) {
    const mask = new Uint8Array(108);
    // Mark suits & ranks belonging to any 0-wild flush
    const flushRankSuit = [new Uint8Array(15), new Uint8Array(15), new Uint8Array(15), new Uint8Array(15)];
    let any = false;
    for (let su = 0; su < 4; su++) {
      const row = sc[su];
      for (let f = 0; f < FLUSH_WINDOWS.length; f++) {
        const rs = FLUSH_WINDOWS[f].ranks;
        if (row[rs[0]] && row[rs[1]] && row[rs[2]] && row[rs[3]] && row[rs[4]]) {
          any = true;
          flushRankSuit[su][rs[0]] = 1;
          flushRankSuit[su][rs[1]] = 1;
          flushRankSuit[su][rs[2]] = 1;
          flushRankSuit[su][rs[3]] = 1;
          flushRankSuit[su][rs[4]] = 1;
        }
      }
    }
    if (any) {
      for (let i = 0; i < h.length; i++) {
        const c = h[i];
        if (wild(c, L)) continue;
        const r = rank(c);
        if (r <= 14 && flushRankSuit[suit(c)][r]) mask[c] = 1;
      }
    }
    return mask;
  }

  function isBossRank(type, val, ctx) {
    if (!ctx) return val >= 15;
    if (type === 'single') return val >= ctx.topSingle;
    if (type === 'pair') return val >= ctx.topPair;
    if (type === 'triple') return val >= ctx.topTriple;
    return false;
  }

  function guaranteed(m, ctx) {
    if (!m) return false;
    const { maxEnemy, unseen, otherWild, L, maxEnemyBombTier } = ctx;
    if (m.type === 'rocket') return true;
    if (m.tier > 0) return m.tier > maxEnemyBombTier;
    if (maxEnemy >= 4 && maxEnemyBombTier >= 4) return false;
    if (m.ids.length > maxEnemy) return true;
    if (m.type === 'single') {
      for (let r = 2; r <= 16; r++) {
        if (power(r, L) > m.value && (unseen[r] + (r === L ? otherWild : 0)) >= 1) return false;
      }
      return true;
    }
    if (m.type === 'pair') {
      for (let r = 2; r <= 16; r++) {
        if (power(r, L) > m.value && (unseen[r] + (r <= 14 ? otherWild : 0)) >= 2) return false;
      }
      return true;
    }
    if (m.type === 'triple') {
      for (let r = 2; r <= 16; r++) {
        if (power(r, L) > m.value && (unseen[r] + (r <= 14 ? otherWild : 0)) >= 3) return false;
      }
      return true;
    }
    return false;
  }

  // ---------- Exact Bit-Packed Hand Decomposition (100% aligned with Coach.decompose) ----------
  function atomEval(a, L, ctx) {
    const triples = [], pairs = [], singles = [];
    for (let r = 2; r <= 16; r++) {
      const c = a[r];
      if (!c) continue;
      const pw = power(r, L);
      if (c === 3) triples.push(pw);
      else if (c === 2) pairs.push(pw);
      else if (c === 1) singles.push(pw);
    }
    pairs.sort((x, y) => x - y);
    triples.sort((x, y) => x - y);
    let usedPairs = 0;
    let cost = 0, turns = 0, controls = 0, weak = 0;

    for (let i = 0; i < triples.length; i++) {
      const tpw = triples[i];
      if (usedPairs < pairs.length && (pairs[usedPairs] <= 13 || (pairs[usedPairs] === 14 && !isBossRank('pair', 14, ctx)))) {
        const ppw = pairs[usedPairs++];
        const boatCost = 0.89 - Math.max(0, tpw - 4) * 0.029 + (ppw >= 12 ? 0.065 : 0);
        cost += boatCost; turns++;
        if (ctx && tpw >= ctx.topTriple && ctx.topTriple > 0) controls += 0.72;
        else if (tpw >= 14) controls += 0.38;
        else if (tpw <= 7) weak++;
      } else {
        const boss = isBossRank('triple', tpw, ctx);
        const tCost = boss ? 0.48 : tpw >= 15 ? 0.58 : tpw >= 13 ? 0.83 : 1.09 + (10 - Math.min(10, tpw)) * 0.026;
        cost += tCost; turns++;
        if (boss || tpw >= 15) controls += 0.8;
        else if (tpw <= 8) weak++;
      }
    }
    for (let i = usedPairs; i < pairs.length; i++) {
      const ppw = pairs[i];
      const boss = isBossRank('pair', ppw, ctx);
      let pCost;
      if (ppw >= 17) { pCost = 0.14; controls += 1.0; }
      else if (boss) { pCost = 0.28; controls += 0.94; }
      else if (ppw >= 15) { pCost = 0.43; controls += 0.78; }
      else if (ppw >= 14) { pCost = 0.70; controls += 0.42; }
      else if (ppw >= 12) { pCost = 0.94; }
      else { pCost = 1.14 + (11 - ppw) * 0.034; weak++; }
      cost += pCost; turns++;
    }
    for (let i = 0; i < singles.length; i++) {
      const spw = singles[i];
      const boss = isBossRank('single', spw, ctx);
      let sCost;
      if (spw >= 17) { sCost = 0.08; controls += 1.0; }
      else if (boss) { sCost = 0.18; controls += 0.96; }
      else if (spw >= 16) { sCost = 0.33; controls += 0.86; }
      else if (spw >= 15) { sCost = 0.50; controls += 0.66; }
      else if (spw >= 14) { sCost = 0.80; controls += 0.32; }
      else if (spw >= 12) { sCost = 1.04; }
      else { sCost = 1.24 + (11 - spw) * 0.038; weak++; }
      cost += sCost; turns++;
    }
    return { cost, turns, controls, weak, singles: singles.length, pairs: pairs.length - usedPairs, triples: triples.length };
  }

  function packState(a, idx) {
    let bits = idx;
    for (let r = 2; r <= 14; r++) bits = (bits * 4) + (a[r] & 3);
    return bits;
  }

  function solveResidue(a, L, ctx) {
    const cand = [];
    for (let i = 0; i < SEQ_LIST.length; i++) {
      const q = SEQ_LIST[i];
      let ok = true;
      for (let j = 0; j < q.ranks.length; j++) {
        if (a[q.ranks[j]] < q.w) { ok = false; break; }
      }
      if (ok) cand.push(q);
    }
    let best = atomEval(a, L, ctx);
    if (!cand.length) return best;

    const memo = new Map();
    function dfs(idx, seqCost, seqTurns, seqCtrl, seqWeak) {
      if (seqCost - 2.5 >= best.cost) return;
      const atom = atomEval(a, L, ctx);
      const totalCost = seqCost + atom.cost;
      if (totalCost < best.cost) {
        best = {
          cost: totalCost,
          turns: seqTurns + atom.turns,
          controls: seqCtrl + atom.controls,
          weak: seqWeak + atom.weak,
          singles: atom.singles,
          pairs: atom.pairs,
          triples: atom.triples
        };
      }
      if (idx >= cand.length) return;
      const key = packState(a, idx);
      const prev = memo.get(key);
      if (prev !== undefined && prev <= seqCost) return;
      memo.set(key, seqCost);

      for (let i = idx; i < cand.length; i++) {
        const q = cand[i];
        let ok = true;
        for (let j = 0; j < q.ranks.length; j++) {
          if (a[q.ranks[j]] < q.w) { ok = false; break; }
        }
        if (!ok) continue;
        for (let j = 0; j < q.ranks.length; j++) a[q.ranks[j]] -= q.w;
        const sc = q.type === 'steel' ? (0.65 - (q.end - 2) * 0.023)
          : q.type === 'pairs' ? (0.75 - (q.end - 3) * 0.023)
            : (0.85 - (q.end - 5) * 0.023);
        const ctrl = (q.type === 'steel' && q.end >= 12) ? 0.48
          : (q.type === 'pairs' && q.end >= 13) ? 0.36
            : (q.type === 'run' && q.end === 14) ? 0.36 : 0;
        const wk = (q.type === 'run' && q.end <= 8) ? 1 : 0;
        dfs(i, seqCost + sc, seqTurns + 1, seqCtrl + ctrl, seqWeak + wk);
        for (let j = 0; j < q.ranks.length; j++) a[q.ranks[j]] += q.w;
      }
    }
    dfs(0, 0, 0, 0, 0);
    return best;
  }

  function bombScore(len, r, L) {
    const pw = power(r, L);
    if (len === 4) return -0.40 - (pw - 2) * 0.017;
    if (len === 5) return -0.85 - (pw - 2) * 0.017;
    if (len === 6) return -1.44 - (pw - 2) * 0.015;
    if (len === 7) return -1.82 - (pw - 2) * 0.012;
    return -2.18 - (len - 8) * 0.22 - (pw - 2) * 0.01;
  }

  function handKey(h) {
    if (!h.length) return '';
    const s = h.slice().sort((a, b) => a - b);
    return s.join(',');
  }

  function decompose(h, L, ctx) {
    if (!h.length) return ZERO_DEC;
    const cache = ctx && ctx.decCache;
    let hk = '';
    if (cache) {
      hk = handKey(h);
      const hit = cache.get(hk);
      if (hit) return hit;
    }
    const baseCnt = new Uint8Array(17);
    const sc = [new Uint8Array(15), new Uint8Array(15), new Uint8Array(15), new Uint8Array(15)];
    const totalW = fillCountsAndSuits(h, L, baseCnt, sc);

    const flushCands = [];
    for (let su = 0; su < 4; su++) {
      const row = sc[su];
      for (let f = 0; f < FLUSH_WINDOWS.length; f++) {
        const fw = FLUSH_WINDOWS[f];
        let miss = 0;
        for (let j = 0; j < 5; j++) if (!row[fw.ranks[j]]) miss++;
        if (miss <= totalW) flushCands.push({ su, end: fw.end, ranks: fw.ranks, miss });
      }
    }

    let best = null;
    function consider(cnt, wLeft, preCost, preTurns, preCtrl, bombCount, bombPower) {
      const a = cnt.slice();
      let c0 = preCost, t0 = preTurns, ctrl0 = preCtrl, bc = bombCount, bp = bombPower;
      if (a[15] === 2 && a[16] === 2) {
        a[15] = 0; a[16] = 0;
        c0 += -2.30; t0++; ctrl0 += 1.7; bc++; bp += 10;
      }
      const natBombs = [];
      for (let r = 2; r <= 14; r++) {
        if (a[r] >= 4) { natBombs.push([r, a[r]]); a[r] = 0; }
      }
      function evalWithWilds(w, nb, arr, costAcc, turnsAcc, ctrlAcc, bcAcc, bpAcc) {
        let bCost = costAcc, bTurns = turnsAcc, bCtrl = ctrlAcc, bCnt = bcAcc, bPow = bpAcc;
        for (let i = 0; i < nb.length; i++) {
          const [r, len] = nb[i];
          bCost += bombScore(len, r, L);
          bTurns++;
          bCtrl += len >= 6 ? 1.52 : len === 5 ? 1.26 : 1.0;
          bCnt++;
          bPow += len;
        }
        if (w === 0) {
          const res = solveResidue(arr, L, ctx);
          const turns = bTurns + res.turns;
          const controls = bCtrl + res.controls;
          let ctrlAdj = 0;
          if (turns >= 2 && controls >= turns - 1) ctrlAdj = -0.42;
          else if (turns >= 3 && controls < 0.6) ctrlAdj = 0.28;
          const totalScore = bCost + res.cost + ctrlAdj;
          if (!best || totalScore < best.score) {
            best = {
              score: totalScore, turns, controls, bombCount: bCnt, bombPower: bPow,
              weak: res.weak, singles: res.singles, pairs: res.pairs, triples: res.triples
            };
          }
          return;
        }
        const tried = new Set();
        {
          const a2 = arr.slice(), nb2 = nb.map(x => x.slice());
          const li = nb2.findIndex(x => x[0] === L);
          if (li >= 0) nb2[li][1]++;
          else if (a2[L] === 3) { a2[L] = 0; nb2.push([L, 4]); }
          else a2[L]++;
          evalWithWilds(w - 1, nb2, a2, costAcc, turnsAcc, ctrlAcc, bcAcc, bpAcc);
          tried.add('L');
        }
        let up3 = 0;
        for (let r = 14; r >= 2 && up3 < 3; r--) {
          if (r === L || arr[r] !== 3) continue;
          up3++;
          const a2 = arr.slice(); a2[r] = 0;
          const nb2 = nb.map(x => x.slice()); nb2.push([r, 4]);
          evalWithWilds(w - 1, nb2, a2, costAcc, turnsAcc, ctrlAcc, bcAcc, bpAcc);
        }
        for (let i = 0; i < nb.length; i++) {
          if (nb[i][0] === L) continue;
          const nb2 = nb.map(x => x.slice()); nb2[i][1]++;
          evalWithWilds(w - 1, nb2, arr.slice(), costAcc, turnsAcc, ctrlAcc, bcAcc, bpAcc);
        }
        if (w >= 2) {
          let up2 = 0;
          for (let r = 14; r >= 2 && up2 < 2; r--) {
            if (r === L || arr[r] !== 2) continue;
            up2++;
            const a2 = arr.slice(); a2[r] = 0;
            const nb2 = nb.map(x => x.slice()); nb2.push([r, 4]);
            evalWithWilds(w - 2, nb2, a2, costAcc, turnsAcc, ctrlAcc, bcAcc, bpAcc);
          }
        }
        for (let i = 0; i < SEQ_LIST.length; i++) {
          const q = SEQ_LIST[i];
          let miss = 0, missR = -1;
          for (let j = 0; j < q.ranks.length; j++) {
            const r = q.ranks[j];
            if (arr[r] < q.w) { miss += q.w - arr[r]; missR = r; }
          }
          const tagK = (q.w === 1 ? 'S' : 'M') + missR;
          if (miss === 1 && missR !== L && !tried.has(tagK)) {
            tried.add(tagK);
            const a2 = arr.slice(); a2[missR]++;
            evalWithWilds(w - 1, nb.map(x => x.slice()), a2, costAcc, turnsAcc, ctrlAcc, bcAcc, bpAcc);
          }
        }
        for (let r = 14; r >= 2; r--) {
          if (r !== L && arr[r] === 2 && !tried.has('M' + r)) {
            const a2 = arr.slice(); a2[r]++;
            evalWithWilds(w - 1, nb.map(x => x.slice()), a2, costAcc, turnsAcc, ctrlAcc, bcAcc, bpAcc);
            break;
          }
        }
      }
      evalWithWilds(wLeft, natBombs, a, c0, t0, ctrl0, bc, bp);
    }

    consider(baseCnt, totalW, 0, 0, 0, 0, 0);
    if (flushCands.length) {
      flushCands.sort((a, b) => a.miss - b.miss || b.end - a.end);
      const cap = Math.min(flushCands.length, 5);
      for (let i = 0; i < cap; i++) {
        const f = flushCands[i];
        const c1 = baseCnt.slice();
        let ok = true;
        for (let k = 0; k < 5; k++) {
          const r = f.ranks[k];
          if (sc[f.su][r]) { if (c1[r] < 1) { ok = false; break; } c1[r]--; }
        }
        if (!ok) continue;
        const fc = -1.20 - (f.end - 5) * 0.025;
        consider(c1, totalW - f.miss, fc, 1, 1.38, 1, 5.5);
        for (let j = i + 1; j < cap; j++) {
          const f2 = flushCands[j];
          if (f.miss + f2.miss > totalW) continue;
          const c2 = c1.slice();
          let ok2 = true;
          for (let k = 0; k < 5; k++) {
            const r = f2.ranks[k];
            if (sc[f2.su][r]) {
              const need = (f2.su === f.su && f.ranks.includes(r)) ? 2 : 1;
              if (sc[f2.su][r] < need || c2[r] < 1) { ok2 = false; break; }
              c2[r]--;
            }
          }
          if (!ok2) continue;
          const fc2 = fc - 1.20 - (f2.end - 5) * 0.025;
          consider(c2, totalW - f.miss - f2.miss, fc2, 2, 2.76, 2, 11);
        }
      }
    }
    if (cache) cache.set(hk, best);
    return best;
  }

  // ---------- Fast Context Builder (100% compatible with Coach.context(v)) ----------
  function buildContext(v) {
    const { hand: h, p, sizes, L, owner, target } = v;
    const mate = (p + 2) & 3, next = (p + 1) & 3, prev = (p + 3) & 3;
    const enemy = [];
    let danger = 27, maxEnemy = 0;
    for (let i = 0; i < 4; i++) {
      if ((i & 1) !== (p & 1) && sizes[i] > 0) {
        enemy.push(i);
        if (sizes[i] < danger) danger = sizes[i];
        if (sizes[i] > maxEnemy) maxEnemy = sizes[i];
      }
    }
    const totalLeft = sizes[0] + sizes[1] + sizes[2] + sizes[3];

    const countsLeft = new Uint8Array(17);
    const mySc = [new Uint8Array(15), new Uint8Array(15), new Uint8Array(15), new Uint8Array(15)];
    const myWilds = fillCountsAndSuits(h, L, countsLeft, mySc);
    const hasFlushPotential = hasAnyFlush(mySc, myWilds);
    const intactFlushCardMask = buildIntactFlushMask(h, L, mySc);

    _playedMask.fill(0);
    for (let i = 0; i < h.length; i++) _playedMask[h[i]] = 1;
    const log = v.log;
    for (let i = 0; i < log.length; i++) {
      const m = log[i].m;
      if (m) {
        const ids = m.ids;
        for (let j = 0; j < ids.length; j++) _playedMask[ids[j]] = 1;
      }
    }

    const unseen = new Uint8Array(17);
    _tmpSc[0].fill(0); _tmpSc[1].fill(0); _tmpSc[2].fill(0); _tmpSc[3].fill(0);
    let otherWild = 0, outsideLen = 0;
    for (let c = 0; c < 108; c++) {
      if (_playedMask[c]) continue;
      outsideLen++;
      if (wild(c, L)) {
        otherWild++;
      } else {
        const r = rank(c);
        unseen[r]++;
        if (r <= 14) _tmpSc[suit(c)][r]++;
      }
    }

    let topSingle = 0, topPair = 0, topTriple = 0, maxEnemyBombTier = 0, possibleBombRanks = 0;
    for (let r = 2; r <= 16; r++) {
      const pw = power(r, L);
      const avail = unseen[r] + (r === L ? otherWild : 0);
      const availW = unseen[r] + (r <= 14 ? otherWild : 0);
      if (avail >= 1 && pw > topSingle) topSingle = pw;
      if (maxEnemy >= 2 && availW >= 2 && pw > topPair) topPair = pw;
      if (maxEnemy >= 3 && availW >= 3 && pw > topTriple) topTriple = pw;
      if (maxEnemy >= 4 && r <= 14 && availW >= 4) {
        possibleBombRanks += (availW >= 6 ? 1.4 : availW === 5 ? 1.1 : 0.7);
        const tier = maxEnemy < availW ? maxEnemy : availW;
        if (tier > maxEnemyBombTier) maxEnemyBombTier = tier;
      }
    }
    let canFlushUnseen = false;
    if (maxEnemy >= 5) canFlushUnseen = hasAnyFlush(_tmpSc, otherWild);
    if (maxEnemy >= 4 && unseen[15] === 2 && unseen[16] === 2) {
      maxEnemyBombTier = 99; possibleBombRanks += 1.2;
    } else if (canFlushUnseen && maxEnemyBombTier < 5.5) {
      maxEnemyBombTier = 5.5; possibleBombRanks += 0.7;
    }

    let enemyBombProb = 0;
    if (maxEnemy >= 4 && maxEnemyBombTier >= 4) {
      let enemyCards = 0;
      for (let i = 0; i < enemy.length; i++) enemyCards += sizes[enemy[i]];
      const share = outsideLen ? enemyCards / outsideLen : 0;
      const sizeFactor = Math.min(1, (maxEnemy - 3) / 10);
      enemyBombProb = Math.min(0.96, possibleBombRanks * 0.14 * share * sizeFactor + (otherWild > 0 && maxEnemy >= 6 ? 0.22 : 0));
    }

    const passedSingle = [99, 99, 99, 99], passedPair = [99, 99, 99, 99], passedTriple = [99, 99, 99, 99];
    const passedCritical = [0, 0, 0, 0];
    const ledTypes = [{}, {}, {}, {}];
    const bombCountSeen = [0, 0, 0, 0], tricksWon = [0, 0, 0, 0];
    const simSizes = [27, 27, 27, 27];
    let curTarget = null, curOwner = null;
    for (let i = 0; i < log.length; i++) {
      const e = log[i];
      if (e.m) {
        if (!curTarget) ledTypes[e.p][e.m.type] = (ledTypes[e.p][e.m.type] || 0) + 1;
        if (isBomb(e.m)) bombCountSeen[e.p]++;
        simSizes[e.p] -= e.m.ids.length;
        curTarget = e.m; curOwner = e.p;
      } else if (curTarget && curOwner != null && (curOwner & 1) !== (e.p & 1)) {
        if (curTarget.type === 'single' && curTarget.value < passedSingle[e.p]) passedSingle[e.p] = curTarget.value;
        else if (curTarget.type === 'pair' && curTarget.value < passedPair[e.p]) passedPair[e.p] = curTarget.value;
        else if (curTarget.type === 'triple' && curTarget.value < passedTriple[e.p]) passedTriple[e.p] = curTarget.value;
        if (simSizes[curOwner] <= 2) passedCritical[e.p] = 1;
      }
      if (e.leader != null) {
        if (curOwner != null) tricksWon[curOwner]++;
        curTarget = null; curOwner = null;
      }
    }

    const knownCards = [[], [], [], []];
    if (v.opening != null && !_playedMask[v.opening] && v.starter != null && v.starter !== p) {
      knownCards[v.starter].push(v.opening);
    }
    const ex = v.exchange || [];
    for (let i = 0; i < ex.length; i++) {
      const x = ex[i];
      if (x.gift != null && !_playedMask[x.gift] && x.to != null && x.to !== p) knownCards[x.to].push(x.gift);
      if (x.back != null && !_playedMask[x.back] && x.from != null && x.from !== p) knownCards[x.from].push(x.back);
    }

    const firstOut = v.order.length ? v.order[0] : -1;
    const enemyTookFirst = firstOut >= 0 && (firstOut & 1) !== (p & 1);
    const mateTookFirst = firstOut === mate;
    const weOnA = L === 14 && v.levels[p & 1] === 14;
    const enemyOnA = L === 14 && v.levels[1 - (p & 1)] === 14;
    const own = owner === mate && !!target;
    const lastDefense = !!target && !own && (owner === next || sizes[mate] === 0 || v.passed.includes(mate));
    const mateAggression = tricksWon[mate] + bombCountSeen[mate] * 2;

    return {
      h, p, L, sizes, enemy, mate, next, prev, danger, maxEnemy, totalLeft,
      countsLeft, myWilds, mySc, hasFlushPotential, intactFlushCardMask,
      unseen, otherWild, outsideLen,
      topSingle, topPair, topTriple, maxEnemyBombTier, enemyBombProb,
      passedSingle, passedPair, passedTriple, passedCritical, ledTypes, bombCountSeen, tricksWon, knownCards,
      enemyTookFirst, mateTookFirst, weOnA, enemyOnA, own, lastDefense, mateAggression,
      decCache: new Map(), baseDec: null
    };
  }

  // Ensure ctx has mySc and intactFlushCardMask when ctx came from Coach.context(v)
  function ensureCtxExtras(v, ctx) {
    if (!ctx.mySc) {
      const sc = [new Uint8Array(15), new Uint8Array(15), new Uint8Array(15), new Uint8Array(15)];
      const h = v.hand, L = v.L;
      for (let i = 0; i < h.length; i++) {
        const c = h[i];
        if (!wild(c, L)) {
          const r = rank(c);
          if (r <= 14) sc[suit(c)][r]++;
        }
      }
      ctx.mySc = sc;
    }
    if (!ctx.intactFlushCardMask) {
      ctx.intactFlushCardMask = buildIntactFlushMask(v.hand, v.L, ctx.mySc);
    }
  }

  // Fast O(15) checks whether player can beat v.target with a non-bomb or bomb
  function canBeatTarget(t, cnt, myWilds, sc, L) {
    if (!t) return { nonBomb: 0, bomb: 0 };
    // 1. Check bomb beat
    let bomb = 0;
    if (cnt[15] === 2 && cnt[16] === 2) {
      bomb = 1;
    } else {
      for (let r = 2; r <= 14; r++) {
        const maxK = cnt[r] + myWilds;
        if (maxK >= 4) {
          if (maxK > t.tier || (maxK === t.tier && t.type === 'bomb' && power(r, L) > t.value)) {
            bomb = 1; break;
          }
        }
      }
      if (!bomb && t.tier <= 5.5) {
        for (let su = 0; su < 4 && !bomb; su++) {
          const row = sc[su];
          for (let f = 0; f < FLUSH_WINDOWS.length; f++) {
            const fw = FLUSH_WINDOWS[f];
            if (t.type === 'flush' && fw.end <= t.value) continue;
            const rs = fw.ranks;
            let miss = 0;
            if (!row[rs[0]]) miss++;
            if (!row[rs[1]]) miss++;
            if (!row[rs[2]]) miss++;
            if (!row[rs[3]]) miss++;
            if (!row[rs[4]]) miss++;
            if (miss <= myWilds) { bomb = 1; break; }
          }
        }
      }
    }

    // 2. Check non-bomb beat
    let nonBomb = 0;
    if (t.tier === 0) {
      const ty = t.type, tv = t.value;
      if (ty === 'single') {
        for (let r = 2; r <= 16; r++) {
          if (power(r, L) > tv && (cnt[r] + (r === L ? myWilds : 0)) >= 1) { nonBomb = 1; break; }
        }
      } else if (ty === 'pair') {
        for (let r = 2; r <= 16; r++) {
          if (power(r, L) > tv && (cnt[r] + (r <= 14 ? myWilds : 0)) >= 2) { nonBomb = 1; break; }
        }
      } else if (ty === 'triple') {
        for (let r = 2; r <= 16; r++) {
          if (power(r, L) > tv && (cnt[r] + (r <= 14 ? myWilds : 0)) >= 3) { nonBomb = 1; break; }
        }
      } else if (ty === 'boat') {
        for (let r = 2; r <= 16 && !nonBomb; r++) {
          if (power(r, L) <= tv) continue;
          const need3 = cnt[r] >= 3 ? 0 : 3 - cnt[r];
          if (need3 > (r <= 14 ? myWilds : 0)) continue;
          const wRem = myWilds - need3;
          for (let p = 2; p <= 16; p++) {
            if (p === r) continue;
            if (cnt[p] + (p <= 14 ? wRem : 0) >= 2) { nonBomb = 1; break; }
          }
        }
      } else {
        // run, pairs, steel
        for (let i = 0; i < SEQ_LIST.length; i++) {
          const q = SEQ_LIST[i];
          if (q.type !== ty || q.end <= tv) continue;
          let miss = 0;
          for (let j = 0; j < q.ranks.length; j++) {
            const c = cnt[q.ranks[j]];
            if (c < q.w) miss += q.w - c;
          }
          if (miss <= myWilds) { nonBomb = 1; break; }
        }
      }
    }
    return { nonBomb, bomb };
  }

  // ---------- 1. Canonical State Feature Extractor (434 dims) ----------
  function extractState(v, ctx, out) {
    if (!ctx) ctx = buildContext(v);
    ensureCtxExtras(v, ctx);
    const f = out || new Float32Array(STATE_DIM);
    if (out) f.fill(0);

    const { p, L, sizes, target, log, levels, order, passed } = v;
    const { countsLeft: cnt, myWilds, mySc, unseen, otherWild } = ctx;
    const baseDec = ctx.baseDec || (ctx.baseDec = decompose(v.hand, L, ctx));

    let off = 0;

    // [0..59] My hand rank counts thermometer (15 ranks x 4)
    for (let r = 2; r <= 16; r++) {
      const c = cnt[r];
      f[off]     = c >= 1 ? 1 : 0;
      f[off + 1] = c >= 2 ? 1 : 0;
      f[off + 2] = c >= 3 ? 1 : 0;
      f[off + 3] = c >= 4 ? 1 : 0;
      off += 4;
    }

    // [60..74] My hand rank continuous counts (cnt / 8)
    for (let r = 2; r <= 16; r++) f[off++] = cnt[r] * 0.125;

    // [75..126] My hand suit presence (4 suits x ranks 2..14)
    for (let su = 0; su < 4; su++) {
      const row = mySc[su];
      for (let r = 2; r <= 14; r++) f[off++] = row[r] > 0 ? 1 : 0;
    }

    // [127..128] My wildcards thermometer (>=1, >=2)
    f[off++] = myWilds >= 1 ? 1 : 0;
    f[off++] = myWilds >= 2 ? 1 : 0;

    // [129..144] My hand global combinatorial & decomposition summary (16 dims)
    const hasRocket = (cnt[15] === 2 && cnt[16] === 2) ? 1 : 0;
    let natBombCount = hasRocket;
    let maxBombTier = hasRocket ? 99 : 0;
    for (let r = 2; r <= 14; r++) {
      if (cnt[r] >= 4) natBombCount++;
      const maxK = cnt[r] + myWilds;
      if (maxK >= 4 && maxK > maxBombTier) maxBombTier = maxK;
    }
    const { natFlushes, wildFlushes } = countFlushes(mySc, myWilds);
    if ((natFlushes > 0 || wildFlushes > 0) && maxBombTier < 5.5) maxBombTier = 5.5;

    let steelCount = 0, tubeCount = 0, straightCount = 0;
    for (let i = 0; i < SEQ_LIST.length; i++) {
      const q = SEQ_LIST[i];
      let ok = true;
      for (let j = 0; j < q.ranks.length; j++) {
        if (cnt[q.ranks[j]] < q.w) { ok = false; break; }
      }
      if (ok) {
        if (q.w === 3) steelCount++;
        else if (q.w === 2) tubeCount++;
        else straightCount++;
      }
    }

    f[off++] = clamp(natBombCount / 4, 0, 1);
    f[off++] = normTier(maxBombTier);
    f[off++] = clamp(natFlushes / 3, 0, 1);
    f[off++] = clamp(wildFlushes / 3, 0, 1);
    f[off++] = hasRocket;
    f[off++] = clamp(steelCount / 3, 0, 1);
    f[off++] = clamp(tubeCount / 3, 0, 1);
    f[off++] = clamp(straightCount / 4, 0, 1);
    f[off++] = clamp(baseDec.turns / 12, 0, 1);
    f[off++] = clamp(baseDec.controls / 6, 0, 1);
    f[off++] = clamp(baseDec.weak / 8, 0, 1);
    f[off++] = clamp((baseDec.controls - (baseDec.turns - 1)) / 6, -1, 1);
    f[off++] = clamp(baseDec.bombCount / 5, 0, 1);
    f[off++] = clamp(baseDec.singles / 8, 0, 1);
    f[off++] = clamp(baseDec.pairs / 6, 0, 1);
    f[off++] = clamp(baseDec.triples / 4, 0, 1);

    // [145..175] Unseen cards per rank (15*2 + 1 = 31 dims)
    for (let r = 2; r <= 16; r++) f[off++] = unseen[r] * 0.125;
    for (let r = 2; r <= 14; r++) f[off++] = unseen[r] >= 4 ? 1 : 0;
    f[off++] = unseen[15] === 2 ? 1 : 0;
    f[off++] = (unseen[15] === 2 && unseen[16] === 2) ? 1 : 0;
    f[off++] = otherWild * 0.5;

    // [176..180] Dynamic Boss indicators (5 dims)
    f[off++] = ctx.topSingle / 17;
    f[off++] = ctx.topPair / 17;
    f[off++] = ctx.topTriple / 17;
    f[off++] = normTier(ctx.maxEnemyBombTier);
    f[off++] = clamp(ctx.enemyBombProb, 0, 1);

    // [181..224] Seat-relative status for [me, next, mate, prev] (4 x 11 = 44 dims)
    const relSeats = [p, ctx.next, ctx.mate, ctx.prev];
    for (let si = 0; si < 4; si++) {
      const sIdx = relSeats[si];
      const sz = sizes[sIdx];
      const ordIdx = order.indexOf(sIdx);
      f[off++] = sz / 27;
      f[off++] = (sz > 0 && sz <= 10) ? 1 : 0;
      f[off++] = (sz > 0 && sz <= 2) ? 1 : 0;
      f[off++] = sz === 1 ? 1 : 0;
      f[off++] = sz === 0 ? 1 : 0;
      f[off++] = ordIdx >= 0 ? (4 - ordIdx) * 0.25 : 0;
      f[off++] = passed.includes(sIdx) ? 1 : 0;
      f[off++] = (v.owner === sIdx && target) ? 1 : 0;
      f[off++] = Math.min(ctx.tricksWon[sIdx], 10) * 0.1;
      f[off++] = Math.min(ctx.bombCountSeen[sIdx], 4) * 0.25;
      f[off++] = (sz > 0 && sz <= 5) ? 1 : 0;
    }

    // [225..246] Current table target state (22 dims)
    f[off++] = target ? 0 : 1;
    f[off++] = ctx.own ? 1 : 0;
    f[off++] = ctx.lastDefense ? 1 : 0;
    if (target) {
      const ti = TYPE_IDX[target.type];
      if (ti !== undefined) f[off + ti] = 1;
    }
    off += 10;
    f[off++] = target ? target.value / 17 : 0;
    f[off++] = target ? normTier(target.tier) : 0;
    f[off++] = target ? Math.min(target.ids.length, 10) * 0.1 : 0;
    const beatCap = canBeatTarget(target, cnt, myWilds, mySc, L);
    f[off++] = beatCap.nonBomb;
    f[off++] = beatCap.bomb;
    f[off++] = (target && (target.tier > 0 || isBossRank(target.type, target.value, ctx))) ? 1 : 0;
    f[off++] = (target && target.as && target.as.length > 0) ? 1 : 0;
    f[off++] = (target && target.type === 'boat') ? power(target.extra, L) / 17 : 0;
    f[off++] = ctx.enemy.length * 0.5;

    // [247..267] Match/Level context (21 dims)
    if (L >= 2 && L <= 14) f[off + (L - 2)] = 1;
    off += 13;
    f[off++] = levels[p & 1] / 14;
    f[off++] = levels[1 - (p & 1)] / 14;
    f[off++] = ctx.weOnA ? 1 : 0;
    f[off++] = ctx.enemyOnA ? 1 : 0;
    f[off++] = ctx.enemyTookFirst ? 1 : 0;
    f[off++] = ctx.mateTookFirst ? 1 : 0;
    const lastEntry = log.length ? log[log.length - 1] : null;
    const curTrick = lastEntry ? (lastEntry.k + (lastEntry.leader != null ? 1 : 0)) : 1;
    f[off++] = Math.min(curTrick, 30) / 30;
    f[off++] = v.anti ? 1 : 0;

    // [268..403] Recent play history summary (last 8 actions x 17 dims = 136 dims)
    const logLen = log.length;
    for (let k = 0; k < 8; k++) {
      const idx = logLen - 1 - k;
      if (idx >= 0) {
        const e = log[idx];
        const rel = (e.p - p + 4) & 3;
        f[off + rel] = 1;
        if (!e.m) {
          f[off + 4] = 1;
        } else {
          const ti = TYPE_IDX[e.m.type];
          if (ti !== undefined) f[off + 5 + ti] = 1;
          f[off + 15] = e.m.value / 17;
          f[off + 16] = Math.min(e.m.ids.length, 10) * 0.1;
        }
      }
      off += 17;
    }

    // [404..421] Per-seat pass-voids & lead-shape affinity for [next, mate, prev] (3 x 6 = 18 dims)
    const others = [ctx.next, ctx.mate, ctx.prev];
    for (let i = 0; i < 3; i++) {
      const sIdx = others[i];
      const ps = ctx.passedSingle[sIdx];
      const pp = ctx.passedPair[sIdx];
      const lt = ctx.ledTypes[sIdx];
      const ledMulti = (lt.triple || 0) + (lt.boat || 0) + (lt.run || 0) + (lt.pairs || 0) + (lt.steel || 0);
      f[off++] = ps < 99 ? ps / 17 : 1.0;
      f[off++] = pp < 99 ? pp / 17 : 1.0;
      f[off++] = ctx.passedCritical[sIdx] ? 1 : 0;
      f[off++] = Math.min(lt.single || 0, 5) * 0.2;
      f[off++] = Math.min(lt.pair || 0, 5) * 0.2;
      f[off++] = Math.min(ledMulti, 5) * 0.2;
    }

    // [422..433] Known cards (opening/tribute) indicators for [next, mate, prev] (3 x 4 = 12 dims)
    for (let i = 0; i < 3; i++) {
      const kc = ctx.knownCards[others[i]];
      let hasJoker = 0, hasLevel = 0, maxPw = 0;
      for (let j = 0; j < kc.length; j++) {
        const r = rank(kc[j]);
        if (r >= 15) hasJoker = 1;
        if (r === L) hasLevel = 1;
        const pw = power(r, L);
        if (pw > maxPw) maxPw = pw;
      }
      f[off++] = Math.min(kc.length, 3) / 3;
      f[off++] = hasJoker;
      f[off++] = hasLevel;
      f[off++] = maxPw / 17;
    }

    return f;
  }

  // ---------- 2. Global Perfect-Info Extra Features for PR-Critic (108 dims) ----------
  function extractGlobalExtra(s, p, out) {
    const f = out || new Float32Array(GLOBAL_EXTRA_DIM);
    if (out) f.fill(0);
    const L = s.L;
    const others = [(p + 1) & 3, (p + 2) & 3, (p + 3) & 3];
    const wildsArr = [0, 0, 0];
    const flushPotArr = [0, 0, 0];
    const decs = [null, null, null];

    let off = 0;
    // [0..89] Exact rank counts (cnt/8 + bomb flag) for [next, mate, prev]
    for (let i = 0; i < 3; i++) {
      const sh = s.hands[others[i]];
      const w = fillCountsAndSuits(sh, L, _tmpCnt, _tmpSc);
      wildsArr[i] = w;
      const fl = countFlushes(_tmpSc, w);
      flushPotArr[i] = clamp((fl.natFlushes + fl.wildFlushes) / 3, 0, 1);
      decs[i] = decompose(sh, L, null);

      for (let r = 2; r <= 16; r++) f[off++] = _tmpCnt[r] * 0.125;
      for (let r = 2; r <= 14; r++) f[off++] = _tmpCnt[r] >= 4 ? 1 : 0;
      f[off++] = _tmpCnt[15] === 2 ? 1 : 0;
      f[off++] = (_tmpCnt[15] === 2 && _tmpCnt[16] === 2) ? 1 : 0;
    }

    // [90..92] Wild counts / 2
    for (let i = 0; i < 3; i++) f[off++] = wildsArr[i] * 0.5;

    // [93..95] Suit flush potential per seat
    for (let i = 0; i < 3; i++) f[off++] = flushPotArr[i];

    // [96..107] Each seat's exact turns/controls summary (3 x 4 = 12 dims)
    for (let i = 0; i < 3; i++) {
      const d = decs[i];
      f[off++] = clamp(d.turns / 12, 0, 1);
      f[off++] = clamp(d.controls / 6, 0, 1);
      f[off++] = clamp((d.controls - (d.turns - 1)) / 6, -1, 1);
      f[off++] = clamp(d.bombCount / 5, 0, 1);
    }

    return f;
  }

  // ---------- 2b. Belief Target Extractor for Training Supervision (54 dims) ----------
  function extractBeliefTarget(s, p, out) {
    const f = out || new Float32Array(BELIEF_DIM);
    if (out) f.fill(0);
    const L = s.L;
    const others = [(p + 1) & 3, (p + 2) & 3, (p + 3) & 3];
    const hasBombArr = [0, 0, 0];

    let off = 0;
    for (let i = 0; i < 3; i++) {
      const sh = s.hands[others[i]];
      const w = fillCountsAndSuits(sh, L, _tmpCnt, _tmpSc);
      const hasFlush = hasAnyFlush(_tmpSc, w) ? 1 : 0;
      let hasBomb = hasFlush || (_tmpCnt[15] === 2 && _tmpCnt[16] === 2) ? 1 : 0;
      if (!hasBomb) {
        for (let r = 2; r <= 14; r++) {
          if (_tmpCnt[r] + w >= 4) { hasBomb = 1; break; }
        }
      }
      hasBombArr[i] = hasBomb;

      for (let r = 2; r <= 16; r++) f[off++] = _tmpCnt[r] * 0.125;
      f[off++] = w * 0.5;
      f[off++] = hasFlush;
    }
    f[off++] = hasBombArr[0];
    f[off++] = hasBombArr[1];
    f[off++] = hasBombArr[2];
    return f;
  }

  // ---------- 3. Canonical Action + Residual Feature Extractor (104 dims) ----------
  function extractAction(v, ctx, baseDec, m, remDec, out) {
    if (!ctx) ctx = buildContext(v);
    ensureCtxExtras(v, ctx);
    const f = out || new Float32Array(ACT_DIM);
    if (out) f.fill(0);

    const { hand: h, L, sizes, target } = v;
    const { countsLeft: cnt, myWilds, mate, next, prev, intactFlushCardMask } = ctx;
    if (!baseDec) baseDec = ctx.baseDec || (ctx.baseDec = decompose(h, L, ctx));

    const directToMate = (sizes[next] === 0 && sizes[mate] > 0) ? 1 : 0;

    if (!m) {
      // Pass action: residual hand is identical to current hand
      f[0] = 1; // pass one-hot
      for (let r = 2; r <= 16; r++) {
        const c = cnt[r];
        f[40 + (r - 2)] = c * 0.125;
        f[55 + (r - 2)] = c === 1 ? 1 : 0;
        f[70 + (r - 2)] = c >= 2 ? 1 : 0;
      }
      f[85] = myWilds * 0.5;
      f[86] = h.length / 27;
      f[87] = 0; // turnDrop
      f[88] = clamp(baseDec.turns / 12, 0, 1);
      f[89] = clamp(baseDec.controls / 6, 0, 1);
      f[90] = clamp((baseDec.controls - (baseDec.turns - 1)) / 6, -1, 1);
      f[91] = clamp(baseDec.weak / 8, 0, 1);
      f[92] = clamp(baseDec.bombCount / 5, 0, 1);
      f[93] = 0; // scoreGain
      f[94] = clamp(baseDec.singles / 8, 0, 1);
      f[95] = clamp(baseDec.pairs / 6, 0, 1);
      f[96] = clamp(baseDec.triples / 4, 0, 1);
      f[97] = 0; // weakDrop
      f[98] = 0; // ctrlSpent
      f[99] = ctx.hasFlushPotential ? 1 : 0;
      f[100] = 0;
      f[101] = 0;
      f[102] = directToMate;
      f[103] = 0;
      return f;
    }

    const ids = m.ids;
    const n = ids.length;
    const remLen = h.length - n;
    const big = isBomb(m);

    // Compute residual counts & wilds in O(n) without copying hand unless needed
    _remCnt.set(cnt);
    _usedRank.fill(0);
    let spend = 0, breaksFlush = 0;
    for (let i = 0; i < n; i++) {
      const id = ids[i];
      const r = rank(id);
      _usedRank[r] = 1;
      if (wild(id, L)) {
        spend++;
      } else {
        _remCnt[r]--;
        if (!big && intactFlushCardMask[id]) breaksFlush = 1;
      }
    }
    const remWilds = myWilds - spend;

    // Build rem array only if we need decompose or identify
    let rem = null;
    if (remLen === 0) {
      remDec = ZERO_DEC;
    } else if (!remDec) {
      rem = [];
      for (let i = 0; i < h.length; i++) {
        const c = h[i];
        let used = false;
        for (let j = 0; j < n; j++) if (ids[j] === c) { used = true; break; }
        if (!used) rem.push(c);
      }
      remDec = decompose(rem, L, ctx);
    }

    // Check breaksBomb & splitsPairOrTriple
    let breaksBomb = 0, split = 0;
    if (!big) {
      if (cnt[15] === 2 && cnt[16] === 2 && (_remCnt[15] < 2 || _remCnt[16] < 2)) breaksBomb = 1;
    }
    for (let r = 2; r <= 16; r++) {
      const rc = _remCnt[r], bc = cnt[r];
      if (rc < bc) {
        if (!big && r <= 14 && bc >= 4 && rc < 4) breaksBomb = 1;
        if (rc > 0 && bc < 4) {
          if (rc === 1) split += (bc === 2 ? 1.0 : 0.65);
          else if (bc === 3 && rc === 2) split += 0.35;
        }
      }
    }

    // Check isOneLeft (fast guarded identify)
    let isOneLeft = 0;
    if (remLen > 0 && remLen <= 10 && remDec.turns <= 2) {
      if (!rem) {
        rem = [];
        for (let i = 0; i < h.length; i++) {
          const c = h[i];
          let used = false;
          for (let j = 0; j < n; j++) if (ids[j] === c) { used = true; break; }
          if (!used) rem.push(c);
        }
      }
      if (identify(rem, L).length > 0) isOneLeft = 1;
    }

    // Check remHasFlushPotential (zero cost when hand had no flush potential!)
    let remHasFlush = 0;
    if (ctx.hasFlushPotential && remLen >= 5) {
      const mySc = ctx.mySc;
      _remSc[0].set(mySc[0]); _remSc[1].set(mySc[1]); _remSc[2].set(mySc[2]); _remSc[3].set(mySc[3]);
      for (let i = 0; i < n; i++) {
        const id = ids[i];
        if (!wild(id, L)) {
          const r = rank(id);
          if (r <= 14) _remSc[suit(id)][r]--;
        }
      }
      if (hasAnyFlush(_remSc, remWilds)) remHasFlush = 1;
    }

    // [0..10] Action type one-hot
    const ti = TYPE_IDX[m.type];
    if (ti !== undefined) f[1 + ti] = 1;

    // [11..24] Action properties & tactical flags
    f[11] = m.value / 17;
    f[12] = m.type === 'boat' ? power(m.extra, L) / 17 : (m.type === 'flush' ? (m.extra + 1) * 0.25 : 0);
    f[13] = normTier(m.tier);
    f[14] = Math.min(n, 10) * 0.1;
    f[15] = spend * 0.5;
    f[16] = guaranteed(m, ctx) ? 1 : 0;
    f[17] = isBossRank(m.type, m.value, ctx) ? 1 : 0;
    f[18] = remLen === 0 ? 1 : 0;
    f[19] = isOneLeft;
    f[20] = breaksBomb;
    f[21] = breaksFlush;
    f[22] = clamp(split, 0, 1);
    f[23] = big ? 1 : 0;
    f[24] = (target && !big) ? clamp((m.value - target.value) / 15, 0, 1) : 0;

    // [25..39] Action rank participation mask (ranks 2..16)
    for (let r = 2; r <= 16; r++) f[25 + (r - 2)] = _usedRank[r];

    // [40..84] Residual rank counts / 8, lonely mask, multi-card mask
    for (let r = 2; r <= 16; r++) {
      const rc = _remCnt[r];
      f[40 + (r - 2)] = rc * 0.125;
      f[55 + (r - 2)] = rc === 1 ? 1 : 0;
      f[70 + (r - 2)] = rc >= 2 ? 1 : 0;
    }

    // [85..86] Residual wilds / 2, residual card count / 27
    f[85] = remWilds * 0.5;
    f[86] = remLen / 27;

    // [87..103] Exact decomposition deltas, residual stats & team synergies
    f[87] = clamp((baseDec.turns - remDec.turns) * 0.25, -1, 1);
    f[88] = clamp(remDec.turns / 12, 0, 1);
    f[89] = clamp(remDec.controls / 6, 0, 1);
    f[90] = clamp((remDec.controls - (remDec.turns - 1)) / 6, -1, 1);
    f[91] = clamp(remDec.weak / 8, 0, 1);
    f[92] = clamp(remDec.bombCount / 5, 0, 1);
    f[93] = clamp((baseDec.score - remDec.score) * 0.2, -1, 1);
    f[94] = clamp(remDec.singles / 8, 0, 1);
    f[95] = clamp(remDec.pairs / 6, 0, 1);
    f[96] = clamp(remDec.triples / 4, 0, 1);
    f[97] = clamp((baseDec.weak - remDec.weak) * 0.25, -1, 1);
    f[98] = clamp((baseDec.controls - remDec.controls) / 3, -1, 1);
    f[99] = remHasFlush;
    f[100] = (sizes[mate] > 0 && n === sizes[mate]) ? 1 : 0;
    f[101] = (sizes[next] > 0 && n === sizes[next]) ? 1 : 0;
    f[102] = directToMate;
    f[103] = (sizes[prev] > 0 && n === sizes[prev]) ? 1 : 0;

    return f;
  }

  // Batch helper: packs K actions into a single contiguous Float32Array(K * ACT_DIM)
  function extractActionsFlat(v, ctx, baseDec, moves, remDecs, flatOut) {
    if (!ctx) ctx = buildContext(v);
    ensureCtxExtras(v, ctx);
    if (!baseDec) baseDec = ctx.baseDec || (ctx.baseDec = decompose(v.hand, v.L, ctx));
    const K = moves.length;
    const flat = flatOut || new Float32Array(K * ACT_DIM);
    for (let i = 0; i < K; i++) {
      const slice = flat.subarray(i * ACT_DIM, (i + 1) * ACT_DIM);
      extractAction(v, ctx, baseDec, moves[i], remDecs ? remDecs[i] : null, slice);
    }
    return flat;
  }

  return {
    STATE_DIM,
    ACT_DIM,
    GLOBAL_EXTRA_DIM,
    BELIEF_DIM,
    MOVE_TYPES,
    ZERO_DEC,
    normTier,
    buildContext,
    decompose,
    guaranteed,
    isBossRank,
    extractState,
    extractAction,
    extractActionsFlat,
    extractGlobalExtra,
    extractBeliefTarget
  };
})(GD);



;

// Pure-JS Zero-Dependency Neural Inference Kernel for Guandan Deep RL (MR-Net + Belief-Net)
// Architecture (exact PyTorch equivalent documented below):
//   StateEncoder:
//     x0 = SiLU(LayerNorm(Linear(STATE_DIM -> 256)(s)))
//     h  = SiLU(LayerNorm(Linear(256 -> 256)(x0)))
//     stateEmb = LayerNorm(Linear(256 -> 256)(h) + x0)   // Post-LN ResBlock
//   ValueHead:
//     V(s) = Linear(128 -> 1)(SiLU(Linear(256 -> 128)(stateEmb)))
//   BeliefHead:
//     belief = Linear(128 -> BELIEF_DIM)(SiLU(Linear(256 -> 128)(stateEmb)))
//   ActionEncoder:
//     actEmb = SiLU(LayerNorm(Linear(ACT_DIM -> 128)(a)))
//   FusionHead (with state-stream pre-projection for 3x faster K-action scoring):
//     h1 = SiLU(Linear(256 + 128 -> 192)(concat(stateEmb, actEmb)))
//     h2 = SiLU(Linear(192 -> 128)(h1))
//     [A(s,a), logit(s,a)] = Linear(128 -> 2)(h2)
//   Dueling Centering:
//     Q(s,a) = V(s) + A(s,a) - mean_k(A(s,a_k))
// Compatible with both Browser <script> (global GDNet) and Node require('./nn.js').
const GDNet = ((F) => {
  const DEFAULT_STATE_DIM = F ? F.STATE_DIM : 434;
  const DEFAULT_ACT_DIM = F ? F.ACT_DIM : 104;
  const DEFAULT_BELIEF_DIM = F ? F.BELIEF_DIM : 54;

  const H_S = 256;
  const H_A = 128;
  const H_V = 128;
  const H_F1 = 192;
  const H_F2 = 128;
  const LN_EPS = 1e-5;
  const MAGIC = 0x4E444447; // 'GDDN' little-endian
  const BIN_VERSION = 1;
  const HEADER_BYTES = 32;

  function buildLayerSpec(stateDim, actDim, beliefDim) {
    return [
      { name: 'state_in.weight', shape: [H_S, stateDim], isMatrix: true },
      { name: 'state_in.bias',   shape: [H_S],           isMatrix: false },
      { name: 'state_ln.weight', shape: [H_S],           isMatrix: false },
      { name: 'state_ln.bias',   shape: [H_S],           isMatrix: false },
      { name: 'res_fc1.weight',  shape: [H_S, H_S],      isMatrix: true },
      { name: 'res_fc1.bias',    shape: [H_S],           isMatrix: false },
      { name: 'res_ln1.weight',  shape: [H_S],           isMatrix: false },
      { name: 'res_ln1.bias',    shape: [H_S],           isMatrix: false },
      { name: 'res_fc2.weight',  shape: [H_S, H_S],      isMatrix: true },
      { name: 'res_fc2.bias',    shape: [H_S],           isMatrix: false },
      { name: 'res_ln2.weight',  shape: [H_S],           isMatrix: false },
      { name: 'res_ln2.bias',    shape: [H_S],           isMatrix: false },
      { name: 'val_fc1.weight',  shape: [H_V, H_S],      isMatrix: true },
      { name: 'val_fc1.bias',    shape: [H_V],           isMatrix: false },
      { name: 'val_fc2.weight',  shape: [1, H_V],        isMatrix: true },
      { name: 'val_fc2.bias',    shape: [1],             isMatrix: false },
      { name: 'bel_fc1.weight',  shape: [H_V, H_S],      isMatrix: true },
      { name: 'bel_fc1.bias',    shape: [H_V],           isMatrix: false },
      { name: 'bel_fc2.weight',  shape: [beliefDim, H_V],isMatrix: true },
      { name: 'bel_fc2.bias',    shape: [beliefDim],     isMatrix: false },
      { name: 'act_in.weight',   shape: [H_A, actDim],   isMatrix: true },
      { name: 'act_in.bias',     shape: [H_A],           isMatrix: false },
      { name: 'act_ln.weight',   shape: [H_A],           isMatrix: false },
      { name: 'act_ln.bias',     shape: [H_A],           isMatrix: false },
      { name: 'fus_fc1.weight',  shape: [H_F1, H_S + H_A], isMatrix: true },
      { name: 'fus_fc1.bias',    shape: [H_F1],          isMatrix: false },
      { name: 'fus_fc2.weight',  shape: [H_F2, H_F1],    isMatrix: true },
      { name: 'fus_fc2.bias',    shape: [H_F2],          isMatrix: false },
      { name: 'fus_fc3.weight',  shape: [2, H_F2],       isMatrix: true },
      { name: 'fus_fc3.bias',    shape: [2],             isMatrix: false }
    ];
  }

  function specTotalParams(spec) {
    let n = 0;
    for (let i = 0; i < spec.length; i++) {
      const sh = spec[i].shape;
      n += sh.length === 2 ? sh[0] * sh[1] : sh[0];
    }
    return n;
  }

  // ---------- Pure-JS Float16 & Base64 helpers (Browser + Node) ----------
  const _f32Buf = new ArrayBuffer(4);
  const _f32View = new Float32Array(_f32Buf);
  const _u32View = new Uint32Array(_f32Buf);

  function floatToHalf(val) {
    _f32View[0] = val;
    const x = _u32View[0];
    const sign = (x >> 16) & 0x8000;
    let exp = ((x >> 23) & 0xff) - 127 + 15;
    let mant = x & 0x7fffff;
    if (exp <= 0) {
      if (exp < -10) return sign;
      mant = (mant | 0x800000) >> (1 - exp);
      return sign | ((mant + 0x1000) >> 13);
    }
    if (exp >= 31) {
      if (exp === 143 && mant !== 0) return sign | 0x7e00; // NaN
      return sign | 0x7c00; // Inf
    }
    return sign | ((exp << 10) + ((mant + 0x1000) >> 13));
  }

  function halfToFloat(h) {
    const sign = (h & 0x8000) << 16;
    const exp = (h >> 10) & 0x1f;
    const mant = h & 0x03ff;
    let bits;
    if (exp === 0) {
      if (mant === 0) {
        bits = sign;
      } else {
        let m = mant, e = 0;
        while ((m & 0x0400) === 0) { m <<= 1; e--; }
        m &= 0x03ff;
        bits = sign | ((127 - 14 + e) << 23) | (m << 13);
      }
    } else if (exp === 31) {
      bits = sign | 0x7f800000 | (mant << 13);
    } else {
      bits = sign | ((exp + (127 - 15)) << 23) | (mant << 13);
    }
    _u32View[0] = bits;
    return _f32View[0];
  }

  function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    }
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunk, bytes.length)));
    }
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(b64, 'base64');
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  // ---------- High-Speed Unrolled Float32Array Math Kernels ----------
  // out[r] = bias[r] + dot(W[r], x) with 8x unrolled inner loop
  function linear(W, b, x, out, rows, cols) {
    const cols8 = cols - (cols & 7);
    for (let r = 0; r < rows; r++) {
      let sum0 = 0, sum1 = 0, sum2 = 0, sum3 = 0;
      const base = r * cols;
      let c = 0;
      for (; c < cols8; c += 8) {
        const i = base + c;
        sum0 += W[i]     * x[c]     + W[i + 4] * x[c + 4];
        sum1 += W[i + 1] * x[c + 1] + W[i + 5] * x[c + 5];
        sum2 += W[i + 2] * x[c + 2] + W[i + 6] * x[c + 6];
        sum3 += W[i + 3] * x[c + 3] + W[i + 7] * x[c + 7];
      }
      let sum = (sum0 + sum1) + (sum2 + sum3) + b[r];
      for (; c < cols; c++) sum += W[base + c] * x[c];
      out[r] = sum;
    }
  }

  // out[r] = bias[r] + dot(W[r], x[xOff..xOff+cols]) with 8x unrolled inner loop
  function linearOffset(W, b, x, xOff, out, rows, cols) {
    const cols8 = cols - (cols & 7);
    for (let r = 0; r < rows; r++) {
      let sum0 = 0, sum1 = 0, sum2 = 0, sum3 = 0;
      const base = r * cols;
      let c = 0;
      for (; c < cols8; c += 8) {
        const i = base + c;
        const j = xOff + c;
        sum0 += W[i]     * x[j]     + W[i + 4] * x[j + 4];
        sum1 += W[i + 1] * x[j + 1] + W[i + 5] * x[j + 5];
        sum2 += W[i + 2] * x[j + 2] + W[i + 6] * x[j + 6];
        sum3 += W[i + 3] * x[j + 3] + W[i + 7] * x[j + 7];
      }
      let sum = (sum0 + sum1) + (sum2 + sum3) + b[r];
      for (; c < cols; c++) sum += W[base + c] * x[xOff + c];
      out[r] = sum;
    }
  }

  // Fused Linear + SiLU (used in ValueHead, BeliefHead, FusionHead)
  function linearSiLU(W, b, x, out, rows, cols) {
    const cols8 = cols - (cols & 7);
    for (let r = 0; r < rows; r++) {
      let sum0 = 0, sum1 = 0, sum2 = 0, sum3 = 0;
      const base = r * cols;
      let c = 0;
      for (; c < cols8; c += 8) {
        const i = base + c;
        sum0 += W[i]     * x[c]     + W[i + 4] * x[c + 4];
        sum1 += W[i + 1] * x[c + 1] + W[i + 5] * x[c + 5];
        sum2 += W[i + 2] * x[c + 2] + W[i + 6] * x[c + 6];
        sum3 += W[i + 3] * x[c + 3] + W[i + 7] * x[c + 7];
      }
      const v = (sum0 + sum1) + (sum2 + sum3) + b[r];
      let z = v;
      for (; c < cols; c++) z += W[base + c] * x[c];
      out[r] = z / (1 + Math.exp(-z));
    }
  }

  // 4-action batched Fused Linear + SiLU: reuses each W[r, c] 4x from registers/L1!
  // y0..y3[r] = SiLU(b[r] + dot(W[r], x0..x3))
  function linearSiLU4(W, b, x0, x1, x2, x3, y0, y1, y2, y3, rows, cols) {
    const cols4 = cols - (cols & 3);
    for (let r = 0; r < rows; r++) {
      const br = b[r];
      let s0 = br, s1 = br, s2 = br, s3 = br;
      const base = r * cols;
      let c = 0;
      for (; c < cols4; c += 4) {
        const w0 = W[base + c], w1 = W[base + c + 1], w2 = W[base + c + 2], w3 = W[base + c + 3];
        s0 += w0 * x0[c] + w1 * x0[c + 1] + w2 * x0[c + 2] + w3 * x0[c + 3];
        s1 += w0 * x1[c] + w1 * x1[c + 1] + w2 * x1[c + 2] + w3 * x1[c + 3];
        s2 += w0 * x2[c] + w1 * x2[c + 1] + w2 * x2[c + 2] + w3 * x2[c + 3];
        s3 += w0 * x3[c] + w1 * x3[c + 1] + w2 * x3[c + 2] + w3 * x3[c + 3];
      }
      for (; c < cols; c++) {
        const w = W[base + c];
        s0 += w * x0[c]; s1 += w * x1[c]; s2 += w * x2[c]; s3 += w * x3[c];
      }
      y0[r] = s0 / (1 + Math.exp(-s0));
      y1[r] = s1 / (1 + Math.exp(-s1));
      y2[r] = s2 / (1 + Math.exp(-s2));
      y3[r] = s3 / (1 + Math.exp(-s3));
    }
  }

  // 4-action batched Linear (for act_in and fus_fc3)
  function linear4Flat(W, b, x, o0, o1, o2, o3, y0, y1, y2, y3, rows, cols) {
    const cols4 = cols - (cols & 3);
    for (let r = 0; r < rows; r++) {
      const br = b[r];
      let s0 = br, s1 = br, s2 = br, s3 = br;
      const base = r * cols;
      let c = 0;
      for (; c < cols4; c += 4) {
        const w0 = W[base + c], w1 = W[base + c + 1], w2 = W[base + c + 2], w3 = W[base + c + 3];
        s0 += w0 * x[o0 + c] + w1 * x[o0 + c + 1] + w2 * x[o0 + c + 2] + w3 * x[o0 + c + 3];
        s1 += w0 * x[o1 + c] + w1 * x[o1 + c + 1] + w2 * x[o1 + c + 2] + w3 * x[o1 + c + 3];
        s2 += w0 * x[o2 + c] + w1 * x[o2 + c + 1] + w2 * x[o2 + c + 2] + w3 * x[o2 + c + 3];
        s3 += w0 * x[o3 + c] + w1 * x[o3 + c + 1] + w2 * x[o3 + c + 2] + w3 * x[o3 + c + 3];
      }
      for (; c < cols; c++) {
        const w = W[base + c];
        s0 += w * x[o0 + c]; s1 += w * x[o1 + c]; s2 += w * x[o2 + c]; s3 += w * x[o3 + c];
      }
      y0[r] = s0; y1[r] = s1; y2[r] = s2; y3[r] = s3;
    }
  }

  function linear4Arr(W, b, x0, x1, x2, x3, y0, y1, y2, y3, rows, cols) {
    const cols4 = cols - (cols & 3);
    for (let r = 0; r < rows; r++) {
      const br = b[r];
      let s0 = br, s1 = br, s2 = br, s3 = br;
      const base = r * cols;
      let c = 0;
      for (; c < cols4; c += 4) {
        const w0 = W[base + c], w1 = W[base + c + 1], w2 = W[base + c + 2], w3 = W[base + c + 3];
        s0 += w0 * x0[c] + w1 * x0[c + 1] + w2 * x0[c + 2] + w3 * x0[c + 3];
        s1 += w0 * x1[c] + w1 * x1[c + 1] + w2 * x1[c + 2] + w3 * x1[c + 3];
        s2 += w0 * x2[c] + w1 * x2[c + 1] + w2 * x2[c + 2] + w3 * x2[c + 3];
        s3 += w0 * x3[c] + w1 * x3[c + 1] + w2 * x3[c + 2] + w3 * x3[c + 3];
      }
      for (; c < cols; c++) {
        const w = W[base + c];
        s0 += w * x0[c]; s1 += w * x1[c]; s2 += w * x2[c]; s3 += w * x3[c];
      }
      y0[r] = s0; y1[r] = s1; y2[r] = s2; y3[r] = s3;
    }
  }

  // In-place LayerNorm + SiLU
  function layerNormSiLU(x, gamma, beta, n) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += x[i];
    const mean = sum / n;
    let varSum = 0;
    for (let i = 0; i < n; i++) {
      const d = x[i] - mean;
      varSum += d * d;
    }
    const invStd = 1 / Math.sqrt(varSum / n + LN_EPS);
    for (let i = 0; i < n; i++) {
      const v = (x[i] - mean) * invStd * gamma[i] + beta[i];
      x[i] = v / (1 + Math.exp(-v));
    }
  }

  // In-place Residual Add + LayerNorm: x = LayerNorm(x + residual)
  function addLayerNorm(x, residual, gamma, beta, n) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const v = x[i] + residual[i];
      x[i] = v;
      sum += v;
    }
    const mean = sum / n;
    let varSum = 0;
    for (let i = 0; i < n; i++) {
      const d = x[i] - mean;
      varSum += d * d;
    }
    const invStd = 1 / Math.sqrt(varSum / n + LN_EPS);
    for (let i = 0; i < n; i++) {
      x[i] = (x[i] - mean) * invStd * gamma[i] + beta[i];
    }
  }

  // ---------- Net Instance ----------
  class Net {
    constructor(params, stateDim, actDim, beliefDim) {
      this.stateDim = stateDim;
      this.actDim = actDim;
      this.beliefDim = beliefDim;
      this.spec = buildLayerSpec(stateDim, actDim, beliefDim);
      this.p = params;

      // Split fus_fc1.weight [192, 256+128] into contiguous [192, 256] (state) and [192, 128] (action)
      // for 3x faster K-action scoring with exact mathematical equivalence!
      const fusW = params['fus_fc1.weight'];
      const fusWs = new Float32Array(H_F1 * H_S);
      const fusWa = new Float32Array(H_F1 * H_A);
      const totalIn = H_S + H_A;
      for (let r = 0; r < H_F1; r++) {
        const srcRow = r * totalIn;
        fusWs.set(fusW.subarray(srcRow, srcRow + H_S), r * H_S);
        fusWa.set(fusW.subarray(srcRow + H_S, srcRow + totalIn), r * H_A);
      }
      this.fusWs = fusWs;
      this.fusWa = fusWa;

      // Pre-allocated scratch buffers (zero GC pressure per call)
      this._x0 = new Float32Array(H_S);
      this._hS = new Float32Array(H_S);
      this._hV = new Float32Array(H_V);
      this._hB = new Float32Array(H_V);
      this._vOut = new Float32Array(1);
      this._stateProj = new Float32Array(H_F1);
      this._actEmb = [new Float32Array(H_A), new Float32Array(H_A), new Float32Array(H_A), new Float32Array(H_A)];
      this._hF1 = [new Float32Array(H_F1), new Float32Array(H_F1), new Float32Array(H_F1), new Float32Array(H_F1)];
      this._hF2 = [new Float32Array(H_F2), new Float32Array(H_F2), new Float32Array(H_F2), new Float32Array(H_F2)];
      this._fOut = [new Float32Array(2), new Float32Array(2), new Float32Array(2), new Float32Array(2)];
    }

    // Runs ONCE per turn! Returns { stateEmb: Float32Array(256), value: number, belief: Float32Array(BELIEF_DIM) }
    forwardState(stateVec) {
      if (stateVec.length !== this.stateDim) {
        throw new Error(`GDNet.forwardState: expected ${this.stateDim} dims, got ${stateVec.length}`);
      }
      const p = this.p;
      const x0 = this._x0;
      const hS = this._hS;
      const stateEmb = new Float32Array(H_S);

      // StateEncoder: Linear -> LN -> SiLU
      linear(p['state_in.weight'], p['state_in.bias'], stateVec, x0, H_S, this.stateDim);
      layerNormSiLU(x0, p['state_ln.weight'], p['state_ln.bias'], H_S);

      // ResBlock (Post-LN): x0 -> FC1 -> LN1 -> SiLU -> FC2 -> (+ x0) -> LN2
      linear(p['res_fc1.weight'], p['res_fc1.bias'], x0, hS, H_S, H_S);
      layerNormSiLU(hS, p['res_ln1.weight'], p['res_ln1.bias'], H_S);
      linear(p['res_fc2.weight'], p['res_fc2.bias'], hS, stateEmb, H_S, H_S);
      addLayerNorm(stateEmb, x0, p['res_ln2.weight'], p['res_ln2.bias'], H_S);

      // ValueHead: 256 -> 128 (SiLU) -> 1
      linearSiLU(p['val_fc1.weight'], p['val_fc1.bias'], stateEmb, this._hV, H_V, H_S);
      linear(p['val_fc2.weight'], p['val_fc2.bias'], this._hV, this._vOut, 1, H_V);
      const value = this._vOut[0];

      // BeliefHead: 256 -> 128 (SiLU) -> BELIEF_DIM
      const belief = new Float32Array(this.beliefDim);
      linearSiLU(p['bel_fc1.weight'], p['bel_fc1.bias'], stateEmb, this._hB, H_V, H_S);
      linear(p['bel_fc2.weight'], p['bel_fc2.bias'], this._hB, belief, this.beliefDim, H_V);

      return { stateEmb, value, belief };
    }

    // Evaluates all K legal actions cleanly with Dueling centering: Q(s,a) = V(s) + A(s,a) - mean(A)
    // actionVecs may be Array<Float32Array(ACT_DIM)> OR a single flat Float32Array(K * ACT_DIM).
    scoreActions(stateEmb, value, actionVecs, temperature = 1.0) {
      const p = this.p;
      const isFlat = actionVecs instanceof Float32Array;
      const actDim = this.actDim;
      const K = isFlat ? (actionVecs.length / actDim) | 0 : actionVecs.length;

      const qValues = new Float32Array(K);
      const logits = new Float32Array(K);
      const probs = new Float32Array(K);
      const advantages = new Float32Array(K);
      if (K === 0) return { qValues, logits, probs, advantages };

      // Pre-project state stream ONCE for all K actions: stateProj = fusWs * stateEmb + fus_fc1.bias
      const stateProj = this._stateProj;
      linear(this.fusWs, p['fus_fc1.bias'], stateEmb, stateProj, H_F1, H_S);

      const actW = p['act_in.weight'], actB = p['act_in.bias'];
      const actLnW = p['act_ln.weight'], actLnB = p['act_ln.bias'];
      const fusWa = this.fusWa;
      const fus2W = p['fus_fc2.weight'], fus2B = p['fus_fc2.bias'];
      const fus3W = p['fus_fc3.weight'], fus3B = p['fus_fc3.bias'];
      const actEmb0 = this._actEmb[0], actEmb1 = this._actEmb[1], actEmb2 = this._actEmb[2], actEmb3 = this._actEmb[3];
      const hF1_0 = this._hF1[0], hF1_1 = this._hF1[1], hF1_2 = this._hF1[2], hF1_3 = this._hF1[3];
      const hF2_0 = this._hF2[0], hF2_1 = this._hF2[1], hF2_2 = this._hF2[2], hF2_3 = this._hF2[3];
      const fOut0 = this._fOut[0], fOut1 = this._fOut[1], fOut2 = this._fOut[2], fOut3 = this._fOut[3];

      let advSum = 0;
      let maxLogit = -Infinity;
      const invTemp = temperature > 0 ? 1 / temperature : 1;

      // Process 4 actions at a time to reuse weight matrices 4x in L1/registers
      let k = 0;
      const k4 = K - (K & 3);
      for (; k < k4; k += 4) {
        if (isFlat) {
          linear4Flat(actW, actB, actionVecs, k * actDim, (k + 1) * actDim, (k + 2) * actDim, (k + 3) * actDim, actEmb0, actEmb1, actEmb2, actEmb3, H_A, actDim);
        } else {
          linear4Arr(actW, actB, actionVecs[k], actionVecs[k + 1], actionVecs[k + 2], actionVecs[k + 3], actEmb0, actEmb1, actEmb2, actEmb3, H_A, actDim);
        }
        layerNormSiLU(actEmb0, actLnW, actLnB, H_A);
        layerNormSiLU(actEmb1, actLnW, actLnB, H_A);
        layerNormSiLU(actEmb2, actLnW, actLnB, H_A);
        layerNormSiLU(actEmb3, actLnW, actLnB, H_A);

        linearSiLU4(fusWa, stateProj, actEmb0, actEmb1, actEmb2, actEmb3, hF1_0, hF1_1, hF1_2, hF1_3, H_F1, H_A);
        linearSiLU4(fus2W, fus2B, hF1_0, hF1_1, hF1_2, hF1_3, hF2_0, hF2_1, hF2_2, hF2_3, H_F2, H_F1);
        linear4Arr(fus3W, fus3B, hF2_0, hF2_1, hF2_2, hF2_3, fOut0, fOut1, fOut2, fOut3, 2, H_F2);

        const a0 = fOut0[0], l0 = fOut0[1];
        const a1 = fOut1[0], l1 = fOut1[1];
        const a2 = fOut2[0], l2 = fOut2[1];
        const a3 = fOut3[0], l3 = fOut3[1];
        advantages[k]     = a0; logits[k]     = l0;
        advantages[k + 1] = a1; logits[k + 1] = l1;
        advantages[k + 2] = a2; logits[k + 2] = l2;
        advantages[k + 3] = a3; logits[k + 3] = l3;
        advSum += a0 + a1 + a2 + a3;
        if (l0 > maxLogit) maxLogit = l0;
        if (l1 > maxLogit) maxLogit = l1;
        if (l2 > maxLogit) maxLogit = l2;
        if (l3 > maxLogit) maxLogit = l3;
      }

      // Tail loop for remaining K % 4 actions
      for (; k < K; k++) {
        if (isFlat) {
          linearOffset(actW, actB, actionVecs, k * actDim, actEmb0, H_A, actDim);
        } else {
          linear(actW, actB, actionVecs[k], actEmb0, H_A, actDim);
        }
        layerNormSiLU(actEmb0, actLnW, actLnB, H_A);
        linearSiLU(fusWa, stateProj, actEmb0, hF1_0, H_F1, H_A);
        linearSiLU(fus2W, fus2B, hF1_0, hF2_0, H_F2, H_F1);
        linear(fus3W, fus3B, hF2_0, fOut0, 2, H_F2);

        const adv = fOut0[0];
        const lg = fOut0[1];
        advantages[k] = adv;
        logits[k] = lg;
        advSum += adv;
        if (lg > maxLogit) maxLogit = lg;
      }

      // Dueling centering + numerically stable Softmax
      const meanAdv = advSum / K;
      let expSum = 0;
      for (let k = 0; k < K; k++) {
        qValues[k] = value + advantages[k] - meanAdv;
        const e = Math.exp((logits[k] - maxLogit) * invTemp);
        probs[k] = e;
        expSum += e;
      }
      const invSum = expSum > 0 ? 1 / expSum : (1 / K);
      for (let k = 0; k < K; k++) probs[k] *= invSum;

      return { qValues, logits, probs, advantages };
    }
  }

  // ---------- Weight Loaders & Exporters ----------
  let _activeNet = null;

  function loadBinary(buffer) {
    let bytes;
    if (buffer instanceof ArrayBuffer) {
      bytes = new Uint8Array(buffer);
    } else if (ArrayBuffer.isView(buffer)) {
      bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    } else {
      throw new Error('GDNet.loadBinary: expected ArrayBuffer or TypedArray/Buffer');
    }
    if (bytes.byteLength < HEADER_BYTES) throw new Error('GDNet.loadBinary: buffer too short');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = dv.getUint32(0, true);
    if (magic !== MAGIC) throw new Error(`GDNet.loadBinary: bad magic 0x${magic.toString(16)}`);
    const version = dv.getUint32(4, true);
    if (version !== BIN_VERSION) throw new Error(`GDNet.loadBinary: unsupported version ${version}`);
    const stateDim = dv.getUint32(8, true);
    const actDim = dv.getUint32(12, true);
    const beliefDim = dv.getUint32(16, true);
    const totalFloats = dv.getUint32(24, true);

    const spec = buildLayerSpec(stateDim, actDim, beliefDim);
    const expected = specTotalParams(spec);
    if (totalFloats !== expected) {
      throw new Error(`GDNet.loadBinary: param count mismatch (${totalFloats} vs ${expected})`);
    }
    if (bytes.byteLength < HEADER_BYTES + expected * 4) {
      throw new Error('GDNet.loadBinary: truncated payload');
    }

    // Copy to aligned Float32Array (handles arbitrary byteOffset safely)
    const payloadBytes = bytes.slice(HEADER_BYTES, HEADER_BYTES + expected * 4);
    const allFloats = new Float32Array(payloadBytes.buffer);
    const params = Object.create(null);
    let off = 0;
    for (let i = 0; i < spec.length; i++) {
      const sh = spec[i].shape;
      const len = sh.length === 2 ? sh[0] * sh[1] : sh[0];
      params[spec[i].name] = allFloats.subarray(off, off + len);
      off += len;
    }

    const net = new Net(params, stateDim, actDim, beliefDim);
    _activeNet = net;
    return net;
  }

  function exportBinary(net) {
    const spec = net.spec;
    const total = specTotalParams(spec);
    const buf = new ArrayBuffer(HEADER_BYTES + total * 4);
    const dv = new DataView(buf);
    dv.setUint32(0, MAGIC, true);
    dv.setUint32(4, BIN_VERSION, true);
    dv.setUint32(8, net.stateDim, true);
    dv.setUint32(12, net.actDim, true);
    dv.setUint32(16, net.beliefDim, true);
    dv.setUint32(20, 0, true); // flags = raw f32
    dv.setUint32(24, total, true);
    dv.setUint32(28, 0, true);

    const f32 = new Float32Array(buf, HEADER_BYTES, total);
    let off = 0;
    for (let i = 0; i < spec.length; i++) {
      const arr = net.p[spec[i].name];
      f32.set(arr, off);
      off += arr.length;
    }
    return new Uint8Array(buf);
  }

  // Int8 per-row (or per-row blockwise) symmetric quantization + Float16 or Float32 scales & 1D params
  // opts.groupSize: 0 (default) = 1 scale per full row, >0 (e.g. 64) = 1 scale per groupSize weights along each row
  function exportQuantized(net, opts = {}) {
    const scaleDtype = opts.scaleDtype === 'f16' ? 'f16' : 'f32';
    const groupSize = opts.groupSize === undefined ? 0 : (opts.groupSize | 0);
    const spec = net.spec;
    let totalQ8 = 0, totalF = 0;
    for (let i = 0; i < spec.length; i++) {
      const sh = spec[i].shape;
      if (spec[i].isMatrix) {
        const gs = groupSize > 0 ? groupSize : sh[1];
        const blocksPerRow = Math.ceil(sh[1] / gs);
        totalQ8 += sh[0] * sh[1];
        totalF += sh[0] * blocksPerRow;
      } else {
        totalF += sh[0];
      }
    }

    const q8 = new Int8Array(totalQ8);
    const fArr = new Float32Array(totalF);
    let qOff = 0, fOff = 0;

    for (let i = 0; i < spec.length; i++) {
      const item = spec[i];
      const src = net.p[item.name];
      if (item.isMatrix) {
        const rows = item.shape[0], cols = item.shape[1];
        const gs = groupSize > 0 ? groupSize : cols;
        for (let r = 0; r < rows; r++) {
          const base = r * cols;
          for (let c0 = 0; c0 < cols; c0 += gs) {
            const c1 = c0 + gs < cols ? c0 + gs : cols;
            let maxAbs = 0;
            for (let c = c0; c < c1; c++) {
              const a = Math.abs(src[base + c]);
              if (a > maxAbs) maxAbs = a;
            }
            const scale = maxAbs > 1e-12 ? maxAbs / 127 : 1.0;
            const storedScale = scaleDtype === 'f16' ? halfToFloat(floatToHalf(scale)) : scale;
            const effScale = storedScale > 0 ? storedScale : scale;
            fArr[fOff++] = effScale;
            const inv = maxAbs > 1e-12 ? 1 / effScale : 0;
            for (let c = c0; c < c1; c++) {
              let v = Math.round(src[base + c] * inv);
              if (v > 127) v = 127;
              else if (v < -127) v = -127;
              q8[qOff++] = v;
            }
          }
        }
      } else {
        fArr.set(src, fOff);
        fOff += src.length;
      }
    }

    let fBytes;
    if (scaleDtype === 'f16') {
      const u16 = new Uint16Array(totalF);
      for (let i = 0; i < totalF; i++) u16[i] = floatToHalf(fArr[i]);
      fBytes = new Uint8Array(u16.buffer);
    } else {
      fBytes = new Uint8Array(fArr.buffer);
    }

    return {
      format: 'gddn-q8-v1',
      stateDim: net.stateDim,
      actDim: net.actDim,
      beliefDim: net.beliefDim,
      scaleDtype,
      groupSize,
      q8: bytesToBase64(new Uint8Array(q8.buffer)),
      f: bytesToBase64(fBytes)
    };
  }

  function loadQuantized(obj) {
    if (!obj || obj.format !== 'gddn-q8-v1') {
      throw new Error(`GDNet.loadQuantized: unsupported format ${obj && obj.format}`);
    }
    const { stateDim, actDim, beliefDim, scaleDtype } = obj;
    const groupSize = obj.groupSize ? (obj.groupSize | 0) : 0;
    const spec = buildLayerSpec(stateDim, actDim, beliefDim);

    const qBytes = base64ToBytes(obj.q8);
    const q8 = new Int8Array(qBytes.buffer, qBytes.byteOffset, qBytes.byteLength);
    const fBytes = base64ToBytes(obj.f);
    let fArr;
    if (scaleDtype === 'f16') {
      const aligned = fBytes.slice();
      const u16 = new Uint16Array(aligned.buffer);
      fArr = new Float32Array(u16.length);
      for (let i = 0; i < u16.length; i++) fArr[i] = halfToFloat(u16[i]);
    } else {
      const aligned = fBytes.slice();
      fArr = new Float32Array(aligned.buffer);
    }

    const params = Object.create(null);
    let qOff = 0, fOff = 0;
    for (let i = 0; i < spec.length; i++) {
      const item = spec[i];
      if (item.isMatrix) {
        const rows = item.shape[0], cols = item.shape[1];
        const gs = groupSize > 0 ? groupSize : cols;
        const w = new Float32Array(rows * cols);
        for (let r = 0; r < rows; r++) {
          const base = r * cols;
          for (let c0 = 0; c0 < cols; c0 += gs) {
            const c1 = c0 + gs < cols ? c0 + gs : cols;
            const scale = fArr[fOff++];
            for (let c = c0; c < c1; c++) w[base + c] = q8[qOff++] * scale;
          }
        }
        params[item.name] = w;
      } else {
        const len = item.shape[0];
        params[item.name] = fArr.slice(fOff, fOff + len);
        fOff += len;
      }
    }

    const net = new Net(params, stateDim, actDim, beliefDim);
    _activeNet = net;
    return net;
  }

  // Deterministic Kaiming Uniform initialization (matches PyTorch nn.Linear default!)
  function createRandom(seed = 42, dims = {}) {
    const stateDim = dims.stateDim || DEFAULT_STATE_DIM;
    const actDim = dims.actDim || DEFAULT_ACT_DIM;
    const beliefDim = dims.beliefDim || DEFAULT_BELIEF_DIM;
    const spec = buildLayerSpec(stateDim, actDim, beliefDim);

    // Mulberry32 PRNG
    let s = seed >>> 0;
    const rand = () => {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const params = Object.create(null);
    for (let i = 0; i < spec.length; i++) {
      const item = spec[i];
      if (item.isMatrix) {
        const [rows, cols] = item.shape;
        const w = new Float32Array(rows * cols);
        const bound = Math.sqrt(1 / cols); // PyTorch nn.Linear default Kaiming Uniform bound
        for (let k = 0; k < w.length; k++) w[k] = (rand() * 2 - 1) * bound;
        params[item.name] = w;
      } else {
        const arr = new Float32Array(item.shape[0]);
        if (item.name.endsWith('_ln.weight') || item.name.endsWith('_ln1.weight') || item.name.endsWith('_ln2.weight')) {
          arr.fill(1.0);
        } else {
          arr.fill(0.0);
        }
        params[item.name] = arr;
      }
    }

    const net = new Net(params, stateDim, actDim, beliefDim);
    _activeNet = net;
    return net;
  }

  // Convenience singleton delegators (also works via instance methods net.forwardState / net.scoreActions)
  function forwardState(stateVec) {
    if (!_activeNet) throw new Error('GDNet.forwardState: no model loaded (call loadBinary/loadQuantized first)');
    return _activeNet.forwardState(stateVec);
  }

  function scoreActions(stateEmb, value, actionVecs, temperature = 1.0) {
    if (!_activeNet) throw new Error('GDNet.scoreActions: no model loaded (call loadBinary/loadQuantized first)');
    return _activeNet.scoreActions(stateEmb, value, actionVecs, temperature);
  }

  // ---------- Deployable 4-Hand Perfect-Information Leaf Value Network (PRNet) ----------
  const PR_MAGIC = 0x56525047; // 'GPRV' little-endian
  const PR_VERSION = 1;

  function buildPRSpec(inDim = 542, h1 = 256, h2 = 192, h3 = 128) {
    return [
      { name: 'fc1.weight', shape: [h1, inDim], isMatrix: true },
      { name: 'fc1.bias',   shape: [h1],        isMatrix: false },
      { name: 'ln1.weight', shape: [h1],        isMatrix: false },
      { name: 'ln1.bias',   shape: [h1],        isMatrix: false },
      { name: 'fc2.weight', shape: [h2, h1],    isMatrix: true },
      { name: 'fc2.bias',   shape: [h2],        isMatrix: false },
      { name: 'ln2.weight', shape: [h2],        isMatrix: false },
      { name: 'ln2.bias',   shape: [h2],        isMatrix: false },
      { name: 'fc3.weight', shape: [h3, h2],    isMatrix: true },
      { name: 'fc3.bias',   shape: [h3],        isMatrix: false },
      { name: 'fc4.weight', shape: [1, h3],     isMatrix: true },
      { name: 'fc4.bias',   shape: [1],         isMatrix: false }
    ];
  }

  class PRNet {
    constructor(params, inDim = 542, h1 = 256, h2 = 192, h3 = 128) {
      this.inDim = inDim;
      this.h1 = h1; this.h2 = h2; this.h3 = h3;
      this.p = params;
      this._h1 = new Float32Array(h1);
      this._h2 = new Float32Array(h2);
      this._h3 = new Float32Array(h3);
      this._out = new Float32Array(1);
    }

    forward(vec542) {
      const p = this.p;
      linear(p['fc1.weight'], p['fc1.bias'], vec542, this._h1, this.h1, this.inDim);
      layerNormSiLU(this._h1, p['ln1.weight'], p['ln1.bias'], this.h1);
      linear(p['fc2.weight'], p['fc2.bias'], this._h1, this._h2, this.h2, this.h1);
      layerNormSiLU(this._h2, p['ln2.weight'], p['ln2.bias'], this.h2);
      linearSiLU(p['fc3.weight'], p['fc3.bias'], this._h2, this._h3, this.h3, this.h2);
      linear(p['fc4.weight'], p['fc4.bias'], this._h3, this._out, 1, this.h3);
      return this._out[0];
    }
  }

  function loadPRBinary(buffer) {
    let bytes;
    if (buffer instanceof ArrayBuffer) bytes = new Uint8Array(buffer);
    else if (ArrayBuffer.isView(buffer)) bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    else throw new Error('GDNet.loadPRBinary: expected ArrayBuffer or TypedArray/Buffer');
    if (bytes.byteLength < HEADER_BYTES) throw new Error('GDNet.loadPRBinary: buffer too short');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = dv.getUint32(0, true);
    if (magic !== PR_MAGIC) throw new Error(`GDNet.loadPRBinary: bad magic 0x${magic.toString(16)}`);
    const version = dv.getUint32(4, true);
    if (version !== PR_VERSION) throw new Error(`GDNet.loadPRBinary: unsupported version ${version}`);
    const inDim = dv.getUint32(8, true);
    const h1 = dv.getUint32(12, true);
    const h2 = dv.getUint32(16, true);
    const h3 = dv.getUint32(20, true);
    const totalFloats = dv.getUint32(24, true);
    const spec = buildPRSpec(inDim, h1, h2, h3);
    const expected = specTotalParams(spec);
    if (totalFloats !== expected) throw new Error(`GDNet.loadPRBinary: param count mismatch (${totalFloats} vs ${expected})`);
    const payloadBytes = bytes.slice(HEADER_BYTES, HEADER_BYTES + expected * 4);
    const allFloats = new Float32Array(payloadBytes.buffer);
    const params = Object.create(null);
    let off = 0;
    for (let i = 0; i < spec.length; i++) {
      const sh = spec[i].shape;
      const len = sh.length === 2 ? sh[0] * sh[1] : sh[0];
      params[spec[i].name] = allFloats.subarray(off, off + len);
      off += len;
    }
    return new PRNet(params, inDim, h1, h2, h3);
  }

  function loadPRQuantized(obj) {
    if (!obj || obj.kind !== 'gprv' || obj.v !== 1) {
      throw new Error(`GDNet.loadPRQuantized: unsupported format (${obj && obj.kind})`);
    }
    const inDim = obj.inDim || 542, h1 = obj.h1 || 256, h2 = obj.h2 || 192, h3 = obj.h3 || 128;
    const spec = buildPRSpec(inDim, h1, h2, h3);
    const qBytes = base64ToBytes(obj.q);
    const q8 = new Int8Array(qBytes.buffer, qBytes.byteOffset, qBytes.byteLength);
    const sBytes = base64ToBytes(obj.s).slice();
    let scales;
    if (obj.scaleDtype === 'f16') {
      const u16 = new Uint16Array(sBytes.buffer);
      scales = new Float32Array(u16.length);
      for (let i = 0; i < u16.length; i++) scales[i] = halfToFloat(u16[i]);
    } else {
      scales = new Float32Array(sBytes.buffer);
    }
    const bBytes = base64ToBytes(obj.b).slice();
    const biases = new Float32Array(bBytes.buffer);
    const params = Object.create(null);
    let qOff = 0, sOff = 0, bOff = 0;
    for (let i = 0; i < spec.length; i++) {
      const item = spec[i];
      if (item.isMatrix) {
        const rows = item.shape[0], cols = item.shape[1];
        const w = new Float32Array(rows * cols);
        for (let r = 0; r < rows; r++) {
          const sc = scales[sOff++];
          const base = r * cols;
          for (let c = 0; c < cols; c++) w[base + c] = q8[qOff++] * sc;
        }
        params[item.name] = w;
      } else {
        const len = item.shape[0];
        params[item.name] = biases.slice(bOff, bOff + len);
        bOff += len;
      }
    }
    return new PRNet(params, inDim, h1, h2, h3);
  }

  const DEFAULT_SPEC = buildLayerSpec(DEFAULT_STATE_DIM, DEFAULT_ACT_DIM, DEFAULT_BELIEF_DIM);

  return {
    Net,
    PRNet,
    DIMS: { stateDim: DEFAULT_STATE_DIM, actDim: DEFAULT_ACT_DIM, beliefDim: DEFAULT_BELIEF_DIM, H_S, H_A, H_V, H_F1, H_F2 },
    LAYER_SPEC: DEFAULT_SPEC,
    PARAM_COUNT: specTotalParams(DEFAULT_SPEC),
    buildLayerSpec,
    buildPRSpec,
    specTotalParams,
    createRandom,
    loadBinary,
    exportBinary,
    loadQuantized,
    exportQuantized,
    loadPRBinary,
    loadPRQuantized,
    forwardState,
    scoreActions,
    floatToHalf,
    halfToFloat
  };
})(GDFeat);



;

// Superhuman Neural + Belief-Guided 3-Trick CRN + Exact Endgame TT Alpha-Beta Engine ("牌圣" v4.0)
// Compatible with both Browser <script> (global GDHyper) and Node require('./hyper_engine.js').
const GDHyper = ((G, GDFeat, GDNet, EMBEDDED_WEIGHTS) => {
const nowMs = () => 0;
const {
  seats, rank, suit, face, wild, power, isBomb, beats,
  describe, shortKey, generate, identify
} = G;
const {
  STATE_DIM, ACT_DIM, GLOBAL_EXTRA_DIM, BELIEF_DIM,
  buildContext, decompose, guaranteed, isBossRank,
  extractState, extractActionsFlat, extractGlobalExtra
} = GDFeat;

const partner = p => (p + 2) & 3;

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

function sigmoid(x) {
  if (x >= 18) return 1;
  if (x <= -18) return 0;
  return 1 / (1 + Math.exp(-x));
}

// ---------- Pre-allocated Scratch Buffers (minimal GC pressure) ----------
const _stateBuf = new Float32Array(STATE_DIM);
const _leafStateBuf = new Float32Array(STATE_DIM);
const _giftStateBuf = new Float32Array(STATE_DIM);
const _prInBuf = new Float32Array(STATE_DIM + GLOBAL_EXTRA_DIM);
const _prStateView = _prInBuf.subarray(0, STATE_DIM);
const _prExtraView = _prInBuf.subarray(STATE_DIM, STATE_DIM + GLOBAL_EXTRA_DIM);
let _actBuf = new Float32Array(64 * ACT_DIM);
const _samplePlayed = new Uint8Array(108);
const _samplePlaced = new Uint8Array(108);
const _seatRankCnt = [new Uint8Array(17), new Uint8Array(17), new Uint8Array(17)];
const _poCnt = new Uint8Array(17);
const _poOutCnt = new Uint8Array(17);
const _poSeqMask = new Uint8Array(17);
const _chkCnt = new Uint8Array(17);
const _chkSc = [new Uint8Array(15), new Uint8Array(15), new Uint8Array(15), new Uint8Array(15)];

const SEQ_LIST = [];
for (let start = 1; start <= 13; start++) {
  const r0 = start === 1 ? 14 : start, r1 = start + 1;
  SEQ_LIST.push({ type: 'steel', w: 3, end: r1, ranks: [r0, r1] });
}
for (let start = 1; start <= 12; start++) {
  const rs = [0, 1, 2].map(j => start + j === 1 ? 14 : start + j);
  SEQ_LIST.push({ type: 'pairs', w: 2, end: rs[2], ranks: rs });
}
for (let start = 1; start <= 10; start++) {
  const rs = [0, 1, 2, 3, 4].map(j => start + j === 1 ? 14 : start + j);
  SEQ_LIST.push({ type: 'run', w: 1, end: rs[4], ranks: rs });
}
const FLUSH_WINDOWS = [];
for (let start = 1; start <= 10; start++) {
  const rs = [0, 1, 2, 3, 4].map(j => start + j === 1 ? 14 : start + j);
  FLUSH_WINDOWS.push({ end: rs[4], ranks: rs });
}

function getActBuf(K) {
  const need = K * ACT_DIM;
  if (_actBuf.length < need) {
    let cap = _actBuf.length || (64 * ACT_DIM);
    while (cap < need) cap *= 2;
    _actBuf = new Float32Array(cap);
  }
  return _actBuf.subarray(0, need);
}

// ---------- Section 1: Lazy Quantized Weight Loader (Zero-FS Browser + Node) ----------
let _net = null;

function base64ToBytes(b64) {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function loadQuantizedCompat(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('GDHyper: invalid quantized weights');
  if (obj.format === 'gddn-q8-v1') return GDNet.loadQuantized(obj);
  if (obj.v === 1 && typeof obj.q === 'string' && typeof obj.s === 'string' && typeof obj.b === 'string') {
    const stateDim = obj.stateDim || STATE_DIM;
    const actDim = obj.actDim || ACT_DIM;
    const beliefDim = obj.beliefDim || BELIEF_DIM;
    const spec = GDNet.buildLayerSpec(stateDim, actDim, beliefDim);

    const qBytes = base64ToBytes(obj.q);
    const q8 = new Int8Array(qBytes.buffer, qBytes.byteOffset, qBytes.byteLength);

    const sBytes = base64ToBytes(obj.s).slice();
    let scales;
    if (obj.scaleDtype === 'f16') {
      const u16 = new Uint16Array(sBytes.buffer);
      scales = new Float32Array(u16.length);
      for (let i = 0; i < u16.length; i++) scales[i] = GDNet.halfToFloat(u16[i]);
    } else {
      scales = new Float32Array(sBytes.buffer);
    }

    const bBytes = base64ToBytes(obj.b).slice();
    const biases = new Float32Array(bBytes.buffer);

    const params = Object.create(null);
    let qOff = 0, sOff = 0, bOff = 0;
    for (let i = 0; i < spec.length; i++) {
      const item = spec[i];
      if (item.isMatrix) {
        const rows = item.shape[0], cols = item.shape[1];
        const w = new Float32Array(rows * cols);
        for (let r = 0; r < rows; r++) {
          const sc = scales[sOff++];
          const base = r * cols;
          for (let c = 0; c < cols; c++) w[base + c] = q8[qOff++] * sc;
        }
        params[item.name] = w;
      } else {
        const len = item.shape[0];
        params[item.name] = biases.slice(bOff, bOff + len);
        bOff += len;
      }
    }
    return new GDNet.Net(params, stateDim, actDim, beliefDim);
  }
  throw new Error('GDHyper: unsupported quantized format');
}

function setWeights(objOrNet) {
  if (objOrNet == null) { _net = null; return null; }
  if (objOrNet instanceof GDNet.Net) { _net = objOrNet; return _net; }
  if (objOrNet instanceof ArrayBuffer || ArrayBuffer.isView(objOrNet)) {
    _net = GDNet.loadBinary(objOrNet);
    return _net;
  }
  _net = loadQuantizedCompat(objOrNet);
  return _net;
}

function ensureNet() {
  if (_net) return _net;
  if (EMBEDDED_WEIGHTS) return setWeights(EMBEDDED_WEIGHTS);
  throw new Error('GDHyper: embedded weights not loaded');
}

function getNet() { return _net; }
function isReady() { return !!(_net || EMBEDDED_WEIGHTS); }
function ensurePRNet() { return null; }
function getPolicyWeight() { return 0.45; }
function getTemperature() { return 1.0; }
function getNnWeight() { return 0.70; }

// ---------- Section 2: Utility & Move Pruning Helpers ----------
function left(h, m) {
  if (!m) return h;
  const ids = m.ids;
  const n = ids.length;
  const out = [];
  if (n <= 6) {
    for (let i = 0; i < h.length; i++) {
      const c = h[i];
      let used = false;
      for (let j = 0; j < n; j++) {
        if (ids[j] === c) { used = true; break; }
      }
      if (!used) out.push(c);
    }
    return out;
  }
  const usedSet = new Set(ids);
  for (let i = 0; i < h.length; i++) {
    if (!usedSet.has(h[i])) out.push(h[i]);
  }
  return out;
}

function countWildsUsed(m, L) {
  if (!m) return 0;
  let w = 0;
  const ids = m.ids;
  for (let i = 0; i < ids.length; i++) if (wild(ids[i], L)) w++;
  return w;
}

function countRanks(h, L) {
  const cnt = new Uint8Array(17);
  for (let i = 0; i < h.length; i++) {
    const c = h[i];
    if (!wild(c, L)) cnt[rank(c)]++;
  }
  return cnt;
}

function suitCounts(h, L) {
  const sc = [new Uint8Array(15), new Uint8Array(15), new Uint8Array(15), new Uint8Array(15)];
  for (let i = 0; i < h.length; i++) {
    const c = h[i];
    if (wild(c, L)) continue;
    const r = rank(c);
    if (r <= 14) sc[suit(c)][r]++;
  }
  return sc;
}

function countNaturalFlushes(h, L) {
  const sc = suitCounts(h, L);
  let total = 0;
  for (let su = 0; su < 4; su++) {
    const row = sc[su];
    for (let f = 0; f < FLUSH_WINDOWS.length; f++) {
      const rs = FLUSH_WINDOWS[f].ranks;
      if (row[rs[0]] && row[rs[1]] && row[rs[2]] && row[rs[3]] && row[rs[4]]) {
        total++;
      }
    }
  }
  return total;
}

function pruneMoves(moves, h, L, ctx) {
  if (moves.length <= 10) return moves;
  const groups = new Map();
  const natCleanKeys = new Set();
  const flushMask = ctx.intactFlushCardMask;

  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const wUsed = countWildsUsed(m, L);
    const sk = shortKey(m);
    if (wUsed === 0 && !isBomb(m)) {
      let touchesFlush = false;
      if (flushMask && ctx.hasFlushPotential) {
        for (let j = 0; j < m.ids.length; j++) {
          if (flushMask[m.ids[j]]) { touchesFlush = true; break; }
        }
      }
      if (!touchesFlush) natCleanKeys.add(sk);
    }
    const k = sk + '#' + wUsed;
    const arr = groups.get(k);
    if (arr) arr.push(m);
    else groups.set(k, [m]);
  }

  const deduped = [];
  for (const arr of groups.values()) {
    const m0 = arr[0];
    const wUsed = countWildsUsed(m0, L);
    if (wUsed > 0 && !isBomb(m0) && m0.ids.length < h.length && natCleanKeys.has(shortKey(m0))) {
      continue;
    }
    if (arr.length === 1 || !ctx.hasFlushPotential) {
      deduped.push(m0);
      continue;
    }
    // Fast O(n) path: prefer any variant that does not touch intact natural flush cards
    let cleanPick = null;
    if (flushMask) {
      for (let i = 0; i < arr.length; i++) {
        const ids = arr[i].ids;
        let touches = false;
        for (let j = 0; j < ids.length; j++) {
          if (flushMask[ids[j]]) { touches = true; break; }
        }
        if (!touches) { cleanPick = arr[i]; break; }
      }
    }
    if (cleanPick) {
      deduped.push(cleanPick);
      continue;
    }
    let best = m0, bestS = 1e9;
    const lim = arr.length > 3 ? 3 : arr.length;
    for (let i = 0; i < lim; i++) {
      const d = decompose(left(h, arr[i]), L, ctx);
      if (d.score < bestS) { bestS = d.score; best = arr[i]; }
    }
    deduped.push(best);
  }

  if (h.length > 10 && deduped.length > 28) {
    const cnt = ctx.countsLeft;
    const boatBuckets = new Map();
    const out = [];
    for (let i = 0; i < deduped.length; i++) {
      const m = deduped[i];
      if (m.type !== 'boat' || m.ids.length === h.length) {
        out.push(m);
        continue;
      }
      const wUsed = countWildsUsed(m, L);
      const bk = m.main * 4 + wUsed;
      let arr = boatBuckets.get(bk);
      if (!arr) { arr = []; boatBuckets.set(bk, arr); }
      arr.push(m);
    }
    const kickerPenalty = m => {
      const ex = m.extra;
      const pw = power(ex, L);
      const c = cnt[ex];
      let pen = pw;
      if (c === 2) pen -= 8;
      else if (c >= 4) pen += 25;
      else if (c === 3) pen += 6;
      if (flushMask && ctx.hasFlushPotential) {
        for (let j = 0; j < m.ids.length; j++) {
          if (rank(m.ids[j]) === ex && flushMask[m.ids[j]]) { pen += 18; break; }
        }
      }
      return pen;
    };
    for (const arr of boatBuckets.values()) {
      const cap = countWildsUsed(arr[0], L) > 0 ? 1 : 2;
      if (arr.length <= cap) {
        for (let i = 0; i < arr.length; i++) out.push(arr[i]);
      } else {
        arr.sort((a, b) => kickerPenalty(a) - kickerPenalty(b));
        for (let i = 0; i < cap; i++) out.push(arr[i]);
      }
    }
    return out;
  }

  return deduped;
}

function getPrunedActions(v, ctx) {
  let moves = generate(v.hand, v.L, v.target);
  moves = pruneMoves(moves, v.hand, v.L, ctx);
  if (v.target) moves.push(null);
  return moves;
}

// ---------- Section 3: Deterministic Safety Layer (1/2/3-Move Guaranteed Wins) ----------
function findForcedWin(v, ctx, moves) {
  const h = v.hand;
  const L = v.L;
  const hLen = h.length;

  // 1. 1-move instant win
  let best1 = null, best1Idx = -1, best1Score = -1e9;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (m && m.ids.length === hLen) {
      const sc = 3000 - m.tier * 2 - countWildsUsed(m, L);
      if (sc > best1Score) { best1Score = sc; best1 = m; best1Idx = i; }
    }
  }
  if (best1) {
    return {
      m: best1,
      idx: best1Idx,
      score: best1Score,
      why: { win: true, one: false, safe: true, chainWin: false }
    };
  }

  // Exact Direct-Feed Theorem: leading with next enemy ALREADY OUT and partner on 1 card -> feed lowest single!
  if (!v.target && ctx.sizes[ctx.next] === 0 && ctx.sizes[ctx.mate] === 1 && hLen >= 3) {
    let lowS = null, lowIdx = -1, lowVal = 99;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      if (m && m.type === 'single' && m.value < lowVal) {
        lowVal = m.value; lowS = m; lowIdx = i;
      }
    }
    if (lowS && lowVal <= 10) {
      return {
        m: lowS,
        idx: lowIdx,
        score: 2550,
        why: { win: false, one: false, safe: true, chainWin: false }
      };
    }
  }

  // Exact Dominance Theorem: partner owns trick AND next opponent is ALREADY OUT -> PASS is 100% optimal!
  if (ctx.own && ctx.sizes[ctx.next] === 0) {
    const passIdx = moves.indexOf(null);
    if (passIdx >= 0) {
      return {
        m: null,
        idx: passIdx,
        score: 2600,
        why: { win: false, one: false, safe: true, chainWin: false }
      };
    }
  }

  // 2. 2-move guaranteed forced win
  let best2 = null, best2Idx = -1, best2Score = -1e9;
  const guaranteedMoves = [];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (!m || !guaranteed(m, ctx)) continue;
    guaranteedMoves.push({ m, idx: i });
    const remLen = hLen - m.ids.length;
    if (remLen >= 1 && remLen <= 10) {
      const rem = left(h, m);
      if (identify(rem, L).length > 0) {
        const sc = 2200 - m.tier * 3 - countWildsUsed(m, L) * 5;
        if (sc > best2Score) { best2Score = sc; best2 = m; best2Idx = i; }
      }
    }
  }
  if (best2) {
    return {
      m: best2,
      idx: best2Idx,
      score: best2Score,
      why: { win: false, one: true, safe: true, chainWin: false }
    };
  }

  // 3. 3-move guaranteed forced win chain
  let best3 = null, best3Idx = -1, best3Score = -1e9;
  for (let i = 0; i < guaranteedMoves.length; i++) {
    const { m, idx } = guaranteedMoves[i];
    const remLen = hLen - m.ids.length;
    if (remLen < 2 || remLen > 14) continue;
    const rem = left(h, m);
    const dec = decompose(rem, L, ctx);
    if (dec.turns > 2) continue;

    const nextMoves = generate(rem, L, null);
    let chainOk = false;
    for (let j = 0; j < nextMoves.length; j++) {
      const nm = nextMoves[j];
      if (!guaranteed(nm, ctx)) continue;
      const rem2Len = remLen - nm.ids.length;
      if (rem2Len >= 1 && rem2Len <= 10) {
        const rem2 = left(rem, nm);
        if (identify(rem2, L).length > 0) {
          chainOk = true;
          break;
        }
      }
    }
    if (chainOk) {
      const sc = 1900 - m.tier * 3 - countWildsUsed(m, L) * 4;
      if (sc > best3Score) { best3Score = sc; best3 = m; best3Idx = idx; }
    }
  }
  if (best3) {
    return {
      m: best3,
      idx: best3Idx,
      score: best3Score,
      why: { win: false, one: false, safe: true, chainWin: true }
    };
  }

  return null;
}

// ---------- Section 4: Oracle-Fixed Structural Prior (46/46 Puzzles, Zero Duplicate Decompose) ----------
function moveFeatures(ctx, m) {
  if (!m) return { breakBomb: 0, split: 0, lonely: 0, spend: 0, win: false, one: false, safe: false };
  const { h, L, countsLeft, intactFlushCardMask } = ctx;
  const rem = left(h, m);
  const nc = countRanks(rem, L);
  const hasRocket = countsLeft[15] === 2 && countsLeft[16] === 2;
  let breakBomb = 0, split = 0, lonely = 0;
  for (let r = 2; r <= 16; r++) {
    if (nc[r] === 1 && power(r, L) < 12) lonely++;
    if (nc[r] && nc[r] < countsLeft[r]) {
      if (countsLeft[r] >= 4 && nc[r] < 4) breakBomb++;
      if (nc[r] === 1) split += countsLeft[r] === 2 ? 1 : 0.65;
    }
  }
  if (!isBomb(m)) {
    let brokeFlush = false;
    let brokeRocket = false;
    for (let i = 0; i < m.ids.length; i++) {
      const id = m.ids[i];
      if (!brokeFlush && intactFlushCardMask && intactFlushCardMask[id]) {
        breakBomb++;
        brokeFlush = true;
      }
      if (!brokeRocket && hasRocket) {
        const r = rank(id);
        if (r === 15 || r === 16) {
          breakBomb++;
          brokeRocket = true;
        }
      }
    }
  }
  const spend = countWildsUsed(m, L);
  const win = rem.length === 0;
  const safe = guaranteed(m, ctx);
  const one = rem.length > 0 && rem.length <= 10 && identify(rem, L).length > 0;
  return { breakBomb, split, lonely, spend, win, one, safe, rem };
}

function scoreStructuralMove(v, ctx, baseDec, m, hasCheapFollow) {
  const {
    h, L, sizes, mate, next, prev, danger, own, lastDefense,
    enemyTookFirst, mateTookFirst, weOnA, enemyOnA,
    passedSingle, passedPair, ledTypes, enemyBombProb, mateAggression
  } = ctx;
  const lead = !v.target;
  const why = moveFeatures(ctx, m);

  const clutchAttack = (mateTookFirst && weOnA) ? 1.58 : (mateTookFirst ? 1.24 : 1.0);
  const clutchDef = (enemyTookFirst && enemyOnA) ? 1.62 : (enemyTookFirst ? 1.30 : 1.0);
  const antiDoubleBodyguard = enemyTookFirst && sizes[mate] > 0 && sizes[mate] <= 6 && sizes[mate] < h.length - 2;

  if (!m) {
    let ps = 0;
    if (own) {
      ps = 22;
      if (sizes[next] === 0) ps = 76;
      else if (sizes[mate] === 0) {
        const safeExit = v.target.value >= 11 || isBomb(v.target) || v.target.ids.length >= 5 || isBossRank(v.target.type, v.target.value, ctx);
        ps = safeExit ? 46 : 13;
      } else {
        if (sizes[mate] <= 5) ps += 22;
        if (antiDoubleBodyguard) ps += 18;
        if (mateAggression >= 3 && sizes[mate] <= 10) ps += 7;
        if (v.target.value >= 11 || isBomb(v.target)) ps += 16;
        if (v.target.ids.length >= 5) ps += 11;
        if (sizes[next] <= 2 && v.target.value < 11 && v.target.ids.length <= 2) ps -= 16;
      }
    } else {
      ps = lastDefense ? -6 : 2;
      const who = v.owner;
      if (sizes[who] === 0) ps -= Math.round((sizes[partner(who)] <= 6 ? 28 : 14) * clutchDef);
      else if (sizes[who] === 1) ps -= Math.round(40 * clutchDef);
      else if (sizes[who] === 2) ps -= Math.round(31 * clutchDef);
      else if (sizes[who] <= 5) ps -= Math.round(19 * clutchDef);
      else if (sizes[who] <= 8 && lastDefense) ps -= 8.5;
      if (enemyTookFirst && danger <= 6) ps -= 15;
      if (mateTookFirst && baseDec.turns <= 3) ps -= Math.round(11 * clutchAttack);
      if (sizes[mate] <= 2 && sizes[mate] > 0 && lastDefense) ps -= 13;
    }
    return { score: ps, why };
  }

  const { win, one, safe, breakBomb, spend, rem } = why;
  const big = isBomb(m), n = m.ids.length;
  if (win) return { score: 3000 - m.tier * 2, why };
  if (safe && one) return { score: 2200 - m.tier * 3 - spend * 5, why };

  // Hits ctx.decCache populated by extractActionsFlat -> O(1) cache hit!
  const dec = decompose(rem, L, ctx);
  const gain = baseDec.score - dec.score;
  const turnDrop = baseDec.turns - dec.turns;
  const bossPlay = isBossRank(m.type, m.value, ctx);
  const directToMate = sizes[next] === 0 && sizes[mate] > 0;

  const cardWeight = (lead && !big && h.length >= 10 && !(directToMate && sizes[mate] <= 2)) ? 1.05 : 0.75;
  let score = gain * 19.5 + turnDrop * 5.0 + Math.min(n, 6) * cardWeight - m.value * 0.24;

  // Endgame Control-Surplus & Lockout Bonus
  if (one) {
    const lowBombRisk = 1 - enemyBombProb;
    const lockBonus = safe ? 56 : (big ? 36 + lowBombRisk * 18 : (bossPlay ? 28 + lowBombRisk * 24 : 13));
    score += 38 + lockBonus + m.value * 0.5;
  } else if (dec.turns === 2 && dec.controls >= 1.5) {
    score += 15 + (safe ? 18 : bossPlay ? 11 * (1 - enemyBombProb) : 0);
  } else if (dec.turns <= 3 && dec.controls >= dec.turns - 0.4) {
    score += 6.5;
  }

  // Strict Bomb / Flush / Wildcard Discipline
  if (breakBomb) score -= 34;
  if (spend && !big && m.type !== 'flush') {
    const wildPenalty = dec.turns <= 2 ? 3.5 : h.length >= 12 ? 15.5 : 8.5;
    score -= spend * wildPenalty;
    if (!lead && !own && v.owner != null && sizes[v.owner] >= 10 && !one) {
      score -= spend * 8.0;
    }
  }
  if (m.type === 'boat' && power(m.extra, L) >= 14) score -= 7.5;

  const ourPace = baseDec.turns - baseDec.controls * 0.72;
  const mateLow = sizes[mate] > 0 && sizes[mate] <= 5;
  const supportMode = antiDoubleBodyguard || (sizes[mate] > 0 && (sizes[mate] <= 5 && ourPace > 1.8 || (mateAggression >= 3 && sizes[mate] < h.length - 3 && ourPace > 2.5)));

  if (lead) {
    if (big) {
      if (one) score += 11;
      else if (dec.turns === 2 && dec.controls >= 1.8) score -= 1;
      else score -= 32 + Math.min(m.tier, 10) * 2.5;
    } else {
      const feedUrgent = directToMate && sizes[mate] <= 2;
      if (!breakBomb && turnDrop >= 1 && !feedUrgent) {
        if (h.length >= 10) {
          if (m.type === 'steel') score += 9.5 + (m.value <= 10 ? 2.5 : 0);
          else if (m.type === 'pairs') score += 8.5 + (m.value <= 10 ? 2.5 : 0);
          else if (m.type === 'run') score += 7.8 + (m.value <= 10 ? 2.8 : 0);
          else if (m.type === 'boat') score += 7.2 + (m.value <= 10 ? 2.4 : 0);
        } else if (h.length >= 8) {
          if (m.type === 'steel' || m.type === 'pairs') score += 6.6;
          else if (m.type === 'run') score += 5.8 + (m.value <= 10 ? 2.4 : 0);
          else if (m.type === 'boat') score += 5.4 + (m.value <= 10 ? 2.2 : 0);
        } else {
          if (m.type === 'steel' || m.type === 'pairs') score += 3.2;
          else if (m.type === 'run') score += 2.6;
          else if (m.type === 'boat') score += 2.2;
        }
      } else if (m.type === 'steel' || m.type === 'pairs') {
        score += 3.0;
      }
      if (m.type === 'triple' && baseDec.pairs >= 1 && h.length >= 8) score -= 5.0;

      if (m.value <= 10) score += 3.5;
      else if (m.value >= 15 && dec.turns >= 2 && !one && !(sizes[next] === 1 && n === 1)) score -= 6.6;
      else if (m.value === 14 && dec.turns >= 3 && !(sizes[next] === 1 && n === 1)) score -= 2.8;
      if (bossPlay && dec.turns >= 2 && danger > 2 && !one) score -= 5.6;

      if (baseDec.turns === 2 && one && (bossPlay || m.value >= 14) && sizes[mate] > 2) {
        score += 16 * (1 - enemyBombProb * 0.55);
      }

      // Match & Feed Partner (including breaking low pair to feed 1-card mate when next enemy is out)
      if (sizes[mate] === 1) {
        if (ourPace > 1.15 || mateTookFirst || enemyTookFirst || directToMate) {
          if (n === 1) {
            if (directToMate) {
              score += 55 + (15 - m.value) * 2.8 + (m.value <= 6 ? 22 : m.value <= 9 ? 8 : -14);
            } else {
              score += 22 + (15 - m.value) * 1.1;
            }
          } else if (directToMate && !one) {
            score -= 18;
          }
        }
      } else if (sizes[mate] === 2) {
        if (ourPace > 1.45 || antiDoubleBodyguard || directToMate) {
          if (n === 2) {
            if (directToMate) {
              score += 46 + (14 - m.value) * 2.2 + (m.value <= 7 ? 14 : m.value <= 10 ? 5 : -10);
            } else {
              score += 18 + (14 - m.value) * 0.9;
            }
          } else if (directToMate && !one) {
            score -= 12;
          }
        }
      } else if (sizes[mate] === 3 && (directToMate || antiDoubleBodyguard) && ourPace > 1.8) {
        if (n === 3) score += (directToMate ? 30 : 15) + (14 - m.value) * 0.7;
      } else if (sizes[mate] === 5 && (directToMate || antiDoubleBodyguard) && ourPace > 2.0) {
        if (n === 5) score += (directToMate ? 24 : 12) + (13 - m.value) * 0.6;
      } else if (supportMode && ledTypes[mate][m.type] >= 1 && m.value <= 11) {
        score += 4.0;
      }

      // Top-down blocking against Right-Hand Opponent (下家)
      if (sizes[next] === 1) {
        if (n === 1) score += m.value >= 15 ? 24 : m.value >= 13 ? 14 : (m.value * 2.1 - 32);
        else score += 9.0;
      } else if (sizes[next] === 2) {
        if (n === 2) score += m.value >= 14 ? 7.5 : (m.value * 1.6 - 23);
        else if (n !== 1 || danger > 1) score += 6.0;
      } else if (sizes[next] === 3 && n === 3 && m.value < 12) score -= 12.5;
      else if (sizes[next] === 5 && n === 5 && m.value < 10) score -= 7.5;

      if (sizes[prev] === 1 && n === 1 && m.value < 12) score -= 9.5;
      if (sizes[prev] === 2 && n === 2 && m.value < 11) score -= 6.0;

      if (n === 1 && passedSingle[next] <= 10 && m.value >= passedSingle[next] && sizes[next] > 2) score += 3.0;
      if (n === 2 && passedPair[next] <= 10 && m.value >= passedPair[next] && sizes[next] > 2) score += 3.0;
    }
  } else {
    if (own) {
      if (big) {
        score -= one && sizes[mate] > 6 ? 10 : 80;
      } else if (sizes[next] === 0) {
        score -= 70;
      } else if (sizes[mate] === 0) {
        if (v.target.value <= 10 && n <= 2 && sizes[next] <= 5 && m.value >= 13 && gain > -0.2) score += 8;
        else score -= 32;
      } else {
        score -= 17;
        if (mateLow || antiDoubleBodyguard) score -= 24;
        if (v.target.value >= 11) score -= 16;
        if (n >= 5 && v.target.value < 10 && sizes[mate] > 7 && gain > 0.95) score += 14;
        if (sizes[next] <= 3 && sizes[next] === n && v.target.value < 11 && m.value >= 13) score += 21;
        if (sizes[next] === 1 && n === 1 && v.target.value < 13 && m.value >= 14) score += 25;
      }
    } else {
      const who = v.owner;
      const whoLeft = sizes[who];
      const mateCanHelp = !lastDefense && sizes[mate] > 0;

      if (!big) {
        score += lastDefense ? 8.5 : 3.8;
        if (whoLeft === 0) score += Math.round((sizes[partner(who)] <= 6 ? 28 : 15) * clutchDef);
        else if (whoLeft === 1) score += Math.round(35 * clutchDef);
        else if (whoLeft === 2) score += Math.round(28 * clutchDef);
        else if (whoLeft <= 5) score += Math.round(16 * clutchDef);
        else if (whoLeft <= 8 && lastDefense) score += 7;

        if (enemyTookFirst && danger <= 6) score += 14;
        if (mateTookFirst && dec.turns <= 3) score += Math.round(10 * clutchAttack);

        if (sizes[next] === 1 && n === 1) {
          if (m.value >= 15) score += 17;
          else if (m.value >= 13) score += 8.5;
          else score -= 15;
        } else if (sizes[next] === 2 && n === 2 && m.value < 12) {
          score -= 9.5;
        }

        if (hasCheapFollow && m.value >= 15 && v.target.value <= 10 && whoLeft >= 6 && sizes[next] >= 3 && !one) {
          score -= m.value >= 17 ? 13 : 8.5;
        }
        if (hasCheapFollow && m.type === 'pair' && m.value >= 14 && v.target.value <= 7 && whoLeft >= 7 && sizes[next] >= 4 && !one) {
          score -= 6;
        }
        if (mateCanHelp && gain < 0.12 && whoLeft > 5) score -= 4.5;
      } else {
        let bombCost = 24 + Math.min(m.tier, 10) * 2.6;
        if (m.type === 'rocket') bombCost += 12;
        if (m.type === 'flush') bombCost += 3;
        if (baseDec.bombCount >= 2) bombCost -= 10;
        if (h.length <= 9) bombCost -= 6.5;

        if (whoLeft >= 10 && h.length >= 10 && !one && !enemyTookFirst) {
          bombCost += 18;
        }

        let bombReward = 0;
        if (whoLeft === 0) bombReward += Math.round((sizes[partner(who)] <= 5 ? 40 : 20) * clutchDef);
        else if (whoLeft === 1) bombReward += Math.round(47 * clutchDef);
        else if (whoLeft === 2) bombReward += Math.round(40 * clutchDef);
        else if (whoLeft <= 4) bombReward += Math.round(29 * clutchDef);
        else if (whoLeft <= 6 && lastDefense) bombReward += Math.round(18 * clutchDef);
        else if (whoLeft <= 8 && isBomb(v.target) && lastDefense) bombReward += 14;

        if (enemyTookFirst && danger <= 6) bombReward += Math.round(22 * clutchDef);
        if (mateTookFirst && dec.turns <= 2) bombReward += Math.round(28 * clutchAttack);
        if (antiDoubleBodyguard && whoLeft <= 6) bombReward += 14;

        if (one) bombReward += 42;
        else if (dec.turns === 2 && dec.controls >= 1.2) bombReward += 25;
        else if (dec.turns <= 3 && dec.controls >= 2) bombReward += 14;

        if (sizes[mate] === 1 && rem.some(c => power(rank(c), L) <= 11) && (whoLeft <= 6 || lastDefense)) bombReward += directToMate ? 38 : 26;
        if (sizes[mate] === 2 && dec.pairs >= 1 && (whoLeft <= 5 || lastDefense)) bombReward += directToMate ? 28 : 18;

        if (isBomb(v.target) && dec.turns <= 4) bombReward += 12;
        if (mateCanHelp && whoLeft > 4 && !one) bombReward -= 11;
        if (hasCheapFollow && whoLeft >= 5 && !one) bombReward -= 10;

        score += bombReward - bombCost;
      }
    }
  }

  return { score, why };
}

// ---------- Section 5: Root Evaluation (MR-Net + Oracle-Fixed Structural Prior) ----------
function rootEvaluate(v, ctx, moves, net) {
  const K = moves.length;
  const policyW = getPolicyWeight();
  const temp = getTemperature();
  const nnW = getNnWeight();

  // 1. Single forward pass of MR-Net StateEncoder + ValueHead + BeliefHead
  const stateVec = extractState(v, ctx, _stateBuf);
  const { stateEmb, value, belief } = net.forwardState(stateVec);

  // 2. Single batched K-action pass (also populates ctx.decCache for all K actions!)
  const actionsFlat = extractActionsFlat(v, ctx, ctx.baseDec, moves, null, getActBuf(K));
  const { qValues, logits, probs, advantages } = net.scoreActions(stateEmb, value, actionsFlat, temp);

  // 3. Oracle-Fixed Structural Prior (skipped only in GD_PURE_NN=1 mode)
  const rawPrior = new Float32Array(K);
  const whys = new Array(K);
  const structAdv = new Float32Array(K);
  const baseV = clamp(value, -3.5, 3.5);

  if (nnW < 1.0) {
    let hasCheapFollow = false;
    if (v.target) {
      for (let k = 0; k < K; k++) {
        const m = moves[k];
        if (m && !isBomb(m) && m.value < 15) { hasCheapFollow = true; break; }
      }
    }
    const baseDec = ctx.baseDec || (ctx.baseDec = decompose(v.hand, v.L, ctx));
    for (let k = 0; k < K; k++) {
      const r = scoreStructuralMove(v, ctx, baseDec, moves[k], hasCheapFollow);
      rawPrior[k] = r.score;
      whys[k] = r.why;
    }

    // Normalize structural advantage cleanly to [-3.5, +3.5] anchored around top-5 mean
    // (No outer clamp with value so action separation is NEVER flattened in winning/losing positions!)
    const topBuf = Array.from(rawPrior).sort((a, b) => b - a);
    const refN = Math.min(5, K);
    let refSum = 0;
    for (let i = 0; i < refN; i++) refSum += topBuf[i];
    const refRaw = refSum / refN;
    for (let k = 0; k < K; k++) {
      structAdv[k] = 3.5 * Math.tanh((rawPrior[k] - refRaw) / 36.0);
    }
  } else {
    for (let k = 0; k < K; k++) {
      whys[k] = {};
      structAdv[k] = 0;
    }
  }

  // 4. Clean unclamped fusion aligned on [-3.5, +3.5] equity scale
  let maxLogP = -Infinity;
  for (let k = 0; k < K; k++) {
    const lp = Math.log(probs[k] > 1e-8 ? probs[k] : 1e-8);
    if (lp > maxLogP) maxLogP = lp;
  }

  const list = new Array(K);
  for (let k = 0; k < K; k++) {
    const q = qValues[k];
    const p = probs[k];
    const logP = Math.log(p > 1e-8 ? p : 1e-8);
    const relLogP = Math.max(logP - maxLogP, -3.2);
    const nnScore = policyW > 0 ? (q + policyW * relLogP) : q;
    const priorScore = baseV + structAdv[k];
    const rootScore = nnW * nnScore + (1 - nnW) * priorScore;
    list[k] = {
      idx: k,
      m: moves[k],
      score: rootScore,
      rootScore,
      nnScore,
      priorScore,
      rawPrior: rawPrior[k],
      q,
      prob: p,
      logit: logits[k],
      adv: advantages[k],
      why: whys[k],
      rollSum: 0,
      trials: 0,
      qCRN: 0,
      evaluated: false
    };
  }
  list.sort((a, b) => b.score - a.score);

  return { list, value, belief, nnW };
}

// ---------- Section 6: Belief-Weighted Determinized World Sampler ----------
function sampleBeliefWorld(v, ctx, belief, rng = Math.random) {
  const { hand: h, p, L, sizes, log } = v;
  const others = [ctx.next, ctx.mate, ctx.prev];
  const hands = [[], [], [], []];
  hands[p] = h.slice();

  _samplePlayed.fill(0);
  _samplePlaced.fill(0);
  for (let i = 0; i < h.length; i++) _samplePlayed[h[i]] = 1;
  for (let i = 0; i < log.length; i++) {
    const m = log[i].m;
    if (m) {
      const ids = m.ids;
      for (let j = 0; j < ids.length; j++) _samplePlayed[ids[j]] = 1;
    }
  }

  const remCap = [sizes[others[0]], sizes[others[1]], sizes[others[2]]];
  _seatRankCnt[0].fill(0);
  _seatRankCnt[1].fill(0);
  _seatRankCnt[2].fill(0);

  // 1. Strictly respect known opening & tribute cards
  for (let si = 0; si < 3; si++) {
    const seat = others[si];
    const kc = ctx.knownCards[seat];
    for (let j = 0; j < kc.length; j++) {
      const id = kc[j];
      if (!_samplePlayed[id] && !_samplePlaced[id] && remCap[si] > 0) {
        hands[seat].push(id);
        _samplePlaced[id] = 1;
        remCap[si]--;
        if (!wild(id, L)) _seatRankCnt[si][rank(id)]++;
      }
    }
  }

  // 2. Priority buckets with rank-grouped shuffling so bombs materialize at true ~65% prevalence
  const bucketHi = [];
  const rankGroups = Array.from({ length: 15 }, () => []);
  for (let c = 0; c < 108; c++) {
    if (_samplePlayed[c] || _samplePlaced[c]) continue;
    const r = rank(c);
    if (wild(c, L) || r >= 15) bucketHi.push(c);
    else rankGroups[r].push(c);
  }
  const shuffleInPlace = arr => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = (rng() * (i + 1)) | 0;
      const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
  };
  shuffleInPlace(bucketHi);
  const rankOrder = [];
  for (let r = 2; r <= 14; r++) {
    if (rankGroups[r].length > 0) {
      shuffleInPlace(rankGroups[r]);
      rankOrder.push(r);
    }
  }
  // Assign high-count ranks (4+ unseen cards = bomb candidates) in random order before scattered ranks
  const bombRanks = [], otherRanks = [];
  for (let i = 0; i < rankOrder.length; i++) {
    const r = rankOrder[i];
    if (rankGroups[r].length >= 4 || r === L || r >= 13) bombRanks.push(r);
    else otherRanks.push(r);
  }
  shuffleInPlace(bombRanks);
  shuffleInPlace(otherRanks);
  const bucketMid = [], bucketLo = [];
  for (let i = 0; i < bombRanks.length; i++) {
    const grp = rankGroups[bombRanks[i]];
    for (let j = 0; j < grp.length; j++) bucketMid.push(grp[j]);
  }
  for (let i = 0; i < otherRanks.length; i++) {
    const grp = rankGroups[otherRanks[i]];
    for (let j = 0; j < grp.length; j++) bucketLo.push(grp[j]);
  }

  // Precompute Belief-Net bomb posteriors per seat [next, mate, prev]
  const hasBel = belief && belief.length >= 54;
  const bombProbs = [
    hasBel ? sigmoid(belief[51]) : 0.45,
    hasBel ? sigmoid(belief[52]) : 0.45,
    hasBel ? sigmoid(belief[53]) : 0.45
  ];

  const openIdx = [0, 0, 0];
  const openLogits = [0, 0, 0];
  const openWeights = [0, 0, 0];

  const assignBucket = bucket => {
    for (let bi = 0; bi < bucket.length; bi++) {
      const c = bucket[bi];
      let nOpen = 0;
      for (let si = 0; si < 3; si++) {
        if (remCap[si] > 0) openIdx[nOpen++] = si;
      }
      if (nOpen === 0) break;
      if (nOpen === 1) {
        const si = openIdx[0];
        hands[others[si]].push(c);
        remCap[si]--;
        if (!wild(c, L)) _seatRankCnt[si][rank(c)]++;
        continue;
      }

      const isW = wild(c, L);
      const r = rank(c);
      const pw = power(r, L);
      const featIdx = isW ? 15 : (r - 2);

      let maxA = -1e9;
      for (let k = 0; k < nOpen; k++) {
        const si = openIdx[k];
        const seat = others[si];
        // Belief-Net outputs logits whose sigmoid predicts cnt/8 (or wilds/2)
        let a = 0;
        if (hasBel) {
          const pHat = sigmoid(belief[si * 17 + featIdx]);
          a = Math.log(pHat + 0.03) * 1.15;
        }

        // Strict public Bayesian pass-void consistency adjustments
        if (r >= 15 && ctx.passedSingle[seat] <= 11 && sizes[seat] <= 7) {
          a -= 2.2;
        }
        if (!isW && r <= 14) {
          const rc = _seatRankCnt[si][r];
          if (rc === 1 && pw >= 14 && ctx.passedPair[seat] <= 10 && sizes[seat] <= 7) {
            a -= 1.4;
          }
          if (rc >= 3 && ctx.passedCritical[seat]) {
            a -= 2.8;
          } else if (rc === 1) {
            a += bombProbs[si] * 0.52;
          } else if (rc === 2) {
            a += bombProbs[si] * 0.92;
          } else if (rc >= 3) {
            a += bombProbs[si] * 1.25;
          }
        }
        openLogits[k] = a;
        if (a > maxA) maxA = a;
      }

      let wSum = 0;
      for (let k = 0; k < nOpen; k++) {
        const si = openIdx[k];
        const w = Math.exp(openLogits[k] - maxA) * remCap[si];
        openWeights[k] = w;
        wSum += w;
      }

      let pick = openIdx[nOpen - 1];
      if (wSum > 0) {
        let u = rng() * wSum;
        for (let k = 0; k < nOpen; k++) {
          u -= openWeights[k];
          if (u <= 0) { pick = openIdx[k]; break; }
        }
      }
      hands[others[pick]].push(c);
      remCap[pick]--;
      if (!isW) _seatRankCnt[pick][r]++;
    }
  };

  assignBucket(bucketHi);
  assignBucket(bucketMid);
  assignBucket(bucketLo);

  const lastEntry = log.length ? log[log.length - 1] : null;
  const curTrick = lastEntry ? (lastEntry.k + (lastEntry.leader != null ? 1 : 0)) : 1;

  return {
    phase: 'play',
    hands,
    L,
    levels: v.levels.slice(),
    order: v.order.slice(),
    turn: p,
    target: v.target,
    owner: v.owner,
    passed: v.passed.slice(),
    log: v.log.slice(),
    trick: curTrick,
    exchange: v.exchange || [],
    initial: v.starter != null ? { turn: v.starter } : null,
    opening: v.opening ?? null,
    anti: !!v.anti
  };
}

// Ultra-fast exact mirror of G.act(s, m) without redundant identify()/generate() validation.
// Preserves 100% identical state transitions (turn, trick, owner, target, passed, order, result, log).
function fastAct(s, m, recordLog = false) {
  const p = s.turn;
  const e = recordLog ? { p, m: m || null, k: s.trick } : null;
  if (recordLog) s.log.push(e);

  if (m) {
    const h = s.hands[p];
    const ids = m.ids;
    const n = ids.length;
    if (n === h.length) {
      s.hands[p] = [];
    } else if (n <= 6) {
      const rem = [];
      for (let i = 0; i < h.length; i++) {
        const c = h[i];
        let used = false;
        for (let j = 0; j < n; j++) {
          if (ids[j] === c) { used = true; break; }
        }
        if (!used) rem.push(c);
      }
      s.hands[p] = rem;
    } else {
      const usedSet = new Set(ids);
      const rem = [];
      for (let i = 0; i < h.length; i++) {
        if (!usedSet.has(h[i])) rem.push(h[i]);
      }
      s.hands[p] = rem;
    }
    s.owner = p;
    s.target = m;
    s.passed = [];
    if (s.hands[p].length === 0) s.order.push(p);
    const ol = s.order.length;
    if (ol === 3 || (ol === 2 && (s.order[0] & 1) === (s.order[1] & 1))) {
      for (let i = 0; i < 4; i++) {
        if (!s.order.includes(i)) s.order.push(i);
      }
      s.phase = 'done';
      const winTeam = s.order[0] & 1;
      const mate = (s.order[0] + 2) & 3;
      const place = s.order.indexOf(mate) + 1;
      const step = 5 - place;
      const won = s.L === 14 && s.levels[winTeam] === 14 && place < 4;
      s.result = { team: winTeam, won, place, step, double: place === 2 };
      return e;
    }
  } else {
    s.passed.push(p);
  }

  // Check if trick ends (all other active seats passed)
  let trickDone = true;
  for (let i = 0; i < 4; i++) {
    if (i === s.owner || s.hands[i].length === 0) continue;
    let hasPassed = false;
    for (let j = 0; j < s.passed.length; j++) {
      if (s.passed[j] === i) { hasPassed = true; break; }
    }
    if (!hasPassed) { trickDone = false; break; }
  }

  if (trickDone) {
    const old = s.owner;
    s.turn = s.hands[old].length > 0 ? old : ((old + 2) & 3);
    if (recordLog) e.leader = s.turn;
    s.owner = null;
    s.target = null;
    s.passed = [];
    s.trick++;
  } else {
    let nxt = (p + 1) & 3;
    while (s.hands[nxt].length === 0) nxt = (nxt + 1) & 3;
    s.turn = nxt;
  }
  return e;
}

// ---------- Section 7: Terminal Equity ([-3.5, +3.5]) & Upgraded proPlayoutV4 ----------
function terminalValue(s, myTeam, matchClutch = false) {
  const r = s.result;
  const winTeam = r.team;
  const place = r.place;
  let mag;
  if (r.won) {
    mag = matchClutch ? (place === 2 ? 4.6 : 4.3) : (place === 2 ? 3.5 : 3.3);
  } else if (s.L === 14 && s.levels[winTeam] === 14 && place === 4) {
    mag = 0.25;
  } else if (place === 2) {
    mag = 3.0;
  } else if (place === 3) {
    mag = 1.8;
  } else {
    mag = 0.9;
  }
  return winTeam === myTeam ? mag : -mag;
}

// Upgraded proPlayoutV4:
//   - Opening multi-card clearance (steel +18, pairs +16.5, run +14.5, boat +14 on h.length >= 10)
//   - mate_07 fix (mateN===1 && nextN===0 -> +45 low single feed even splitting 33..66!)
//   - Strict early bomb & wildcard discipline (never bombs ownerN>=10 when h.length>=10 unless huge threat)
//   - Exact public card-counting boss awareness + intact straight/tube/steel/flush/bomb preservation
//   - Level-A clutch + anti-双下 bodyguard mode
function proPlayoutV4(s) {
  const p = s.turn, h = s.hands[p], L = s.L;
  const hLen = h.length;
  const mate = partner(p), next = (p + 1) & 3, prev = (p + 3) & 3;
  const ally = s.owner === mate && !!s.target;
  const moves = generate(h, L, s.target);
  if (!moves.length) return null;

  const mateN = s.hands[mate].length, nextN = s.hands[next].length, prevN = s.hands[prev].length;
  const ownerN = s.owner != null ? s.hands[s.owner].length : 27;
  const lastDef = !!s.target && !ally && (s.owner === next || mateN === 0 || s.passed.includes(mate));

  // Instant win shortcut & free partner pass when next enemy is already out
  if (ally && nextN === 0) {
    for (let i = 0; i < moves.length; i++) if (moves[i].ids.length === hLen) return moves[i];
    return null;
  }

  let flushMask = null, hasNonBombFollow = false;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (m.ids.length === hLen) return m;
    if (!isBomb(m)) hasNonBombFollow = true;
    if (m.type === 'flush' && !m.as.length) {
      if (!flushMask) flushMask = new Set();
      for (let j = 0; j < m.ids.length; j++) flushMask.add(m.ids[j]);
    }
  }

  // Own counts + Public card-counting outside counts (100% public info!)
  _poCnt.fill(0);
  for (let i = 0; i < hLen; i++) {
    const c = h[i];
    if (!wild(c, L)) _poCnt[rank(c)]++;
  }
  _poOutCnt.fill(0);
  let outWild = 0;
  for (let seat = 0; seat < 4; seat++) {
    if (seat === p) continue;
    const sh = s.hands[seat];
    for (let j = 0; j < sh.length; j++) {
      const c = sh[j];
      if (wild(c, L)) outWild++;
      else _poOutCnt[rank(c)]++;
    }
  }
  let topOutSingle = 0, topOutPair = 0, topOutTriple = 0;
  for (let r = 2; r <= 16; r++) {
    const pw = power(r, L);
    if (_poOutCnt[r] + (r === L ? outWild : 0) >= 1 && pw > topOutSingle) topOutSingle = pw;
    if (_poOutCnt[r] + (r <= 14 ? outWild : 0) >= 2 && pw > topOutPair) topOutPair = pw;
    if (_poOutCnt[r] + (r <= 14 ? outWild : 0) >= 3 && pw > topOutTriple) topOutTriple = pw;
  }

  // Mark intact natural straights, tubes, and steel plates
  _poSeqMask.fill(0);
  for (let start = 1; start <= 10; start++) {
    let ok = true;
    for (let j = 0; j < 5; j++) {
      const r = start + j === 1 ? 14 : start + j;
      if (_poCnt[r] < 1 || _poCnt[r] >= 4) { ok = false; break; }
    }
    if (ok) for (let j = 0; j < 5; j++) _poSeqMask[start + j === 1 ? 14 : start + j] |= 1;
  }
  for (let start = 1; start <= 12; start++) {
    let ok = true;
    for (let j = 0; j < 3; j++) {
      const r = start + j === 1 ? 14 : start + j;
      if (_poCnt[r] < 2 || _poCnt[r] >= 4) { ok = false; break; }
    }
    if (ok) for (let j = 0; j < 3; j++) _poSeqMask[start + j === 1 ? 14 : start + j] |= 2;
  }
  for (let start = 1; start <= 13; start++) {
    const r0 = start === 1 ? 14 : start, r1 = start + 1;
    if (_poCnt[r0] === 3 && _poCnt[r1] === 3) { _poSeqMask[r0] |= 4; _poSeqMask[r1] |= 4; }
  }

  const hasRocket = _poCnt[15] === 2 && _poCnt[16] === 2;
  const enemyTookFirst = s.order.length > 0 && (s.order[0] & 1) !== (p & 1);
  const mateTookFirst = s.order.length > 0 && s.order[0] === mate;
  const weOnA = L === 14 && s.levels[p & 1] === 14;
  const enemyOnA = L === 14 && s.levels[1 - (p & 1)] === 14;
  const clutchDef = (enemyTookFirst && enemyOnA) ? 1.55 : (enemyTookFirst ? 1.25 : 1.0);
  const clutchAttack = (mateTookFirst && weOnA) ? 1.50 : (mateTookFirst ? 1.20 : 1.0);
  const antiDoubleBodyguard = enemyTookFirst && mateN > 0 && mateN <= 6 && mateN < hLen - 2;
  const directFeed1 = !s.target && mateN === 1 && nextN === 0;
  const directFeed2 = !s.target && mateN === 2 && nextN === 0;

  // Pass baseline
  let best = null;
  let top = ally
    ? (antiDoubleBodyguard ? 46 : (mateN <= 5 || s.target.value >= 11 || isBomb(s.target) || s.target.ids.length >= 5 ? 36 : 18))
    : (lastDef ? -6 : -1);
  if (s.target && !ally) {
    if (ownerN === 0) top -= Math.round((s.hands[partner(s.owner)].length <= 6 ? 26 : 12) * clutchDef);
    else if (ownerN === 1) top -= Math.round(36 * clutchDef);
    else if (ownerN === 2) top -= Math.round(28 * clutchDef);
    else if (ownerN <= 5) top -= Math.round(15 * clutchDef);
    if (enemyTookFirst && Math.min(nextN || 99, prevN || 99) <= 5) top -= Math.round(14 * clutchDef);
    if (mateTookFirst && hLen <= 5) top -= Math.round(9 * clutchAttack);
  }

  for (let i = 0; i < moves.length; i++) {
    const m = moves[i], n = m.ids.length;
    const big = isBomb(m);
    let sc = big
      ? (4 - m.tier * 2.6 - m.value * 0.22)
      : (n * (s.target ? 3.2 : 4.5) - m.value * (s.target ? 0.44 : 0.60));
    const isBoss = (m.type === 'single' && m.value >= topOutSingle)
      || (m.type === 'pair' && m.value >= topOutPair)
      || (m.type === 'triple' && m.value >= topOutTriple);

    let wildUsed = 0;
    let brokeMajor = false;
    if (!big) {
      let brk = 0;
      for (let j = 0; j < n; j++) {
        const id = m.ids[j];
        if (wild(id, L)) {
          wildUsed++;
          sc -= (hLen >= 10 ? 13.5 : 8.5);
          continue;
        }
        const r = rank(id);
        if (_poCnt[r] >= 4) { brk += 26; brokeMajor = true; }
        if (flushMask && flushMask.has(id)) { brk += 24; brokeMajor = true; }
        if (hasRocket && (r === 15 || r === 16)) { brk += 24; brokeMajor = true; }
        if (n <= 2 && (_poSeqMask[r] & 1) && _poCnt[r] === 1) brk += 4.5;
        else if (n <= 2 && (_poSeqMask[r] & 2) && _poCnt[r] === 2) brk += 4.8;
        else if (n <= 3 && (_poSeqMask[r] & 4) && _poCnt[r] === 3) brk += 5.2;
      }
      sc -= brk;
      if (n === 1 && !wild(m.ids[0], L)) {
        const c = _poCnt[rank(m.ids[0])];
        // Waive pair-splitting penalty when feeding 1-card mate directly with a low single (mate_07 fix!)
        if (c === 2) {
          if (!(directFeed1 && m.value <= 8)) sc -= 5.5;
        } else if (c === 3) {
          sc -= 6.5;
        }
      } else if (n === 2 && m.type === 'pair' && _poCnt[m.main] === 3) {
        sc -= 5.0;
      }
      if (m.type === 'boat' && power(m.extra, L) >= 14) sc -= 6.8;
    }

    const remLen = hLen - n;
    const isOneLeft = remLen > 0 && remLen <= 7 && identify(left(h, m), L).length > 0;
    if (isOneLeft) {
      sc += 34 + (big ? 28 : isBoss ? 27 : m.value >= 15 ? 18 : m.value * 0.5);
      if (wildUsed > 0 && !big) sc += wildUsed * 6.5;
    }

    if (!s.target) {
      if (big) {
        sc -= 30;
      } else {
        // Balanced opening multi-card clearance
        if (!brokeMajor && wildUsed === 0 && !directFeed1 && !directFeed2) {
          if (hLen >= 10) {
            if (m.type === 'steel') sc += 9.5 + (m.value <= 10 ? 2.5 : 0);
            else if (m.type === 'pairs') sc += 8.5 + (m.value <= 10 ? 2.5 : 0);
            else if (m.type === 'run') sc += 7.8 + (m.value <= 10 ? 2.8 : 0);
            else if (m.type === 'boat') sc += 7.2 + (m.value <= 10 ? 2.4 : 0);
          } else if (n >= 5) {
            sc += 5.5;
          }
        } else if (n >= 5 && !directFeed1 && !directFeed2) {
          sc += 4.0;
        }

        if (isBoss && hLen >= 6 && !isOneLeft) sc -= 6.5;
        else if (m.value >= 15 && hLen >= 6 && !isOneLeft) sc -= 5.5;

        // Top-down blocking against next enemy
        if (nextN === 1 && n === 1) sc += isBoss ? 16 : m.value >= 15 ? 13 : (m.value * 1.8 - 25);
        else if (nextN === 2 && n === 2) sc += isBoss ? 10 : m.value >= 14 ? 6.5 : (m.value * 1.35 - 19);
        else if (nextN <= 2 && n > nextN) sc += 6.5;

        // Partner feeding (exact mate_07 fix + anti-双下 bodyguard feeding)
        if (mateN === 1 && n === 1) {
          if (nextN === 0) {
            sc += 45 + (15 - m.value) * 2.2 + (m.value <= 6 ? 18 : m.value <= 9 ? 6 : -12);
          } else if (m.value <= 11) {
            sc += antiDoubleBodyguard ? 24 : 16;
          }
        } else if (mateN === 2 && n === 2) {
          if (nextN === 0) {
            sc += 40 + (14 - m.value) * 2.0 + (m.value <= 7 ? 12 : 0);
          } else if (m.value <= 11) {
            sc += antiDoubleBodyguard ? 20 : 12;
          }
        }
      }
    } else if (ally) {
      if (big) sc -= 76;
      if (antiDoubleBodyguard) sc -= 22;
      if (mateN === 0 && nextN > 0 && nextN <= 5 && s.target.value <= 10 && n <= 2 && m.value >= 13) sc += 22;
      if (nextN <= 2 && n === nextN && s.target.value < 11 && m.value >= 13) sc += 19;
    } else {
      if (big) {
        const critEnemy = ownerN <= 2
          || (ownerN === 0 && s.hands[partner(s.owner)].length <= 5)
          || (enemyTookFirst && ownerN <= 4);
        const modEnemy = (ownerN <= 4 && lastDef)
          || (mateTookFirst && hLen <= 9)
          || (antiDoubleBodyguard && ownerN <= 6);
        const hugeTarget = (isBomb(s.target) && s.target.tier >= 5) || s.target.ids.length >= 5;

        if (ownerN >= 10 && hLen >= 10 && !isOneLeft && !enemyTookFirst && !mateTookFirst && (hasNonBombFollow || !hugeTarget)) {
          sc -= 34;
        } else if (hasNonBombFollow && !critEnemy && !(mateTookFirst && hLen <= 8)) {
          sc -= 24;
        } else if (critEnemy) {
          sc += Math.round(19 * clutchDef);
        } else if (modEnemy) {
          sc += Math.round(9 * (mateTookFirst ? clutchAttack : clutchDef));
        } else {
          sc -= 20;
        }
        if (m.type === 'rocket') sc -= 10;
      } else {
        if (nextN === 1 && n === 1) sc += isBoss ? 14 : m.value >= 14 ? 10 : -12;
        if (m.value >= 16 && s.target.value <= 10 && ownerN >= 6 && nextN >= 3 && !isOneLeft) sc -= 6.5;
        if (wildUsed > 0 && ownerN >= 10 && !isOneLeft) sc -= wildUsed * 8.0;
      }
    }

    if ((best === null && !s.target) || sc > top) { top = sc; best = m; }
  }
  return best;
}

// ---------- Section 8: Exact Endgame Alpha-Beta Minimax (with 2-Move Forced-Win Cutoff) ----------
function fastHandCanBeat(h, L, m) {
  const len = h.length;
  if (len === 0) return false;
  if (m.type === 'rocket') return false;

  _chkCnt.fill(0);
  _chkSc[0].fill(0); _chkSc[1].fill(0); _chkSc[2].fill(0); _chkSc[3].fill(0);
  let w = 0;
  for (let i = 0; i < len; i++) {
    const c = h[i];
    if (wild(c, L)) w++;
    else {
      const r = rank(c);
      _chkCnt[r]++;
      if (r <= 14) _chkSc[suit(c)][r]++;
    }
  }

  // 1. Check bomb beat
  if (len >= 4) {
    if (_chkCnt[15] === 2 && _chkCnt[16] === 2) return true;
    const t = m.tier;
    for (let r = 2; r <= 14; r++) {
      const maxK = _chkCnt[r] + w;
      if (maxK >= 4) {
        if (maxK > t || (maxK === t && m.type === 'bomb' && power(r, L) > m.value)) return true;
      }
    }
    if (len >= 5 && t <= 5.5) {
      for (let su = 0; su < 4; su++) {
        const row = _chkSc[su];
        for (let f = 0; f < FLUSH_WINDOWS.length; f++) {
          const fw = FLUSH_WINDOWS[f];
          if (m.type === 'flush' && fw.end <= m.value) continue;
          const rs = fw.ranks;
          let miss = 0;
          if (!row[rs[0]]) miss++;
          if (!row[rs[1]]) miss++;
          if (!row[rs[2]]) miss++;
          if (!row[rs[3]]) miss++;
          if (!row[rs[4]]) miss++;
          if (miss <= w) return true;
        }
      }
    }
  }

  // 2. Check non-bomb beat
  if (m.tier > 0 || len < m.ids.length) return false;
  const ty = m.type, mv = m.value;
  if (ty === 'single') {
    for (let r = 2; r <= 16; r++) {
      if (power(r, L) > mv && (_chkCnt[r] + (r === L ? w : 0)) >= 1) return true;
    }
    return false;
  }
  if (ty === 'pair') {
    for (let r = 2; r <= 16; r++) {
      if (power(r, L) > mv && (_chkCnt[r] + (r <= 14 ? w : 0)) >= 2) return true;
    }
    return false;
  }
  if (ty === 'triple') {
    for (let r = 2; r <= 16; r++) {
      if (power(r, L) > mv && (_chkCnt[r] + (r <= 14 ? w : 0)) >= 3) return true;
    }
    return false;
  }
  if (ty === 'boat') {
    for (let r = 2; r <= 16; r++) {
      if (power(r, L) <= mv) continue;
      const need3 = _chkCnt[r] >= 3 ? 0 : 3 - _chkCnt[r];
      if (need3 > (r <= 14 ? w : 0)) continue;
      const wRem = w - need3;
      for (let q = 2; q <= 16; q++) {
        if (q === r) continue;
        if (_chkCnt[q] + (q <= 14 ? wRem : 0) >= 2) return true;
      }
    }
    return false;
  }
  // run, pairs, steel
  for (let i = 0; i < SEQ_LIST.length; i++) {
    const q = SEQ_LIST[i];
    if (q.type !== ty || q.end <= mv) continue;
    let miss = 0;
    for (let j = 0; j < q.ranks.length; j++) {
      const c = _chkCnt[q.ranks[j]];
      if (c < q.w) miss += q.w - c;
    }
    if (miss <= w) return true;
  }
  return false;
}

function worldUnbeatableByEnemies(s, p, m) {
  const e1 = (p + 1) & 3;
  const e2 = (p + 3) & 3;
  if (s.hands[e1].length > 0 && fastHandCanBeat(s.hands[e1], s.L, m)) return false;
  if (s.hands[e2].length > 0 && fastHandCanBeat(s.hands[e2], s.L, m)) return false;
  return true;
}

function cloneSim(s, keepLog = false) {
  return {
    phase: 'play',
    hands: [s.hands[0].slice(), s.hands[1].slice(), s.hands[2].slice(), s.hands[3].slice()],
    L: s.L,
    levels: s.levels,
    order: s.order.slice(),
    turn: s.turn,
    target: s.target,
    owner: s.owner,
    passed: s.passed.slice(),
    log: keepLog ? s.log.slice() : [],
    trick: s.trick,
    exchange: s.exchange || [],
    initial: s.initial || null,
    opening: s.opening ?? null,
    anti: !!s.anti
  };
}

function endgameKey(s) {
  // Fast collision-free state key for exact endgame transposition table (only used when totalLeft <= 22)
  let k = s.turn + '|' + (s.owner == null ? 9 : s.owner) + '|' + (s.target ? shortKey(s.target) : '') + '|' + s.passed.join(',') + '|' + s.order.join(',');
  for (let i = 0; i < 4; i++) {
    const h = s.hands[i];
    k += '#';
    for (let j = 0; j < h.length; j++) k += (j ? ',' : '') + h[j];
  }
  return k;
}

function endgameMinimax(s, myTeam, depth, alpha, beta, nodes, deadline, tt) {
  if (s.phase === 'done') return terminalValue(s, myTeam, true);
  if (depth <= 0 || nodes.n <= 0 || ((nodes.n & 63) === 0 && deadline && nowMs() >= deadline)) {
    const sim = cloneSim(s, false);
    let g = 0;
    while (sim.phase === 'play' && ++g < 80) fastAct(sim, proPlayoutV4(sim), false);
    return sim.phase === 'done' ? terminalValue(sim, myTeam, true) : 0;
  }
  const remCards = s.hands[0].length + s.hands[1].length + s.hands[2].length + s.hands[3].length;
  let ttKey = null;
  const origAlpha = alpha, origBeta = beta;
  if (tt && remCards <= 22 && depth >= 2) {
    ttKey = endgameKey(s);
    const hit = tt.get(ttKey);
    if (hit && hit.d >= depth) {
      if (hit.f === 0) return hit.v;
      if (hit.f === 1 && hit.v >= beta) return hit.v;
      if (hit.f === 2 && hit.v <= alpha) return hit.v;
    }
  }
  nodes.n--;
  const p = s.turn, h = s.hands[p], L = s.L, maxNode = (p & 1) === myTeam;
  const mate = partner(p), next = (p + 1) & 3;
  const ally = s.owner === mate && !!s.target;
  let moves = generate(h, L, s.target);

  // 1-move instant win cutoff
  for (let i = 0; i < moves.length; i++) {
    if (moves[i].ids.length === h.length) {
      const sim = cloneSim(s, false);
      fastAct(sim, moves[i], false);
      return endgameMinimax(sim, myTeam, depth - 1, alpha, beta, nodes, deadline, tt);
    }
  }

  // Exact Ally-Dominance cutoff: partner owns trick & next opponent is ALREADY OUT -> PASS is 100% optimal!
  if (ally && s.hands[next].length === 0) {
    const sim = cloneSim(s, false);
    fastAct(sim, null, false);
    return endgameMinimax(sim, myTeam, depth - 1, alpha, beta, nodes, deadline, tt);
  }

  // 2-move forced-win cutoff inside minimax (exact unbeatable m + 1-combo remainder)
  if (h.length <= 10 && moves.length > 1) {
    let forced2 = null;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const remLen = h.length - m.ids.length;
      if (remLen < 1 || remLen > 9) continue;
      if (!worldUnbeatableByEnemies(s, p, m)) continue;
      if (identify(left(h, m), L).length > 0) {
        forced2 = m;
        break;
      }
    }
    if (forced2) {
      // Instant 双上 or 1st-place / game-ending 3rd-place forced 2-move finish -> prune inferior branches!
      if (s.order.length === 0 || s.order[0] === mate || s.order.length === 2 || s.hands[mate].length === 0) {
        const sim = cloneSim(s, false);
        fastAct(sim, forced2, false);
        return endgameMinimax(sim, myTeam, depth - 1, alpha, beta, nodes, deadline, tt);
      }
    }
  }

  const mateN = s.hands[mate].length;
  const nextN = s.hands[next].length;

  // Shape-preserving pruning: keeps BOTH highest (boss/blocker) AND lowest (feeder) of each shape + smallest & largest bomb!
  if (moves.length > 7) {
    const kept = [], byType = new Map();
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i], t = isBomb(m) ? 'bomb' : m.type;
      let g = byType.get(t);
      if (!g) { g = []; byType.set(t, g); }
      g.push(m);
    }
    for (const [t, arr] of byType.entries()) {
      arr.sort((a, b) => a.tier - b.tier || a.value - b.value);
      if (t === 'bomb') {
        kept.push(arr[0]);
        if (arr.length > 1) kept.push(arr[arr.length - 1]);
      } else {
        kept.push(arr[arr.length - 1]); // Highest / Boss / Blocker
        if (arr.length > 1) kept.push(arr[0]); // Lowest / Feeder
      }
    }
    // Alpha-beta move ordering: prioritize partner feeders when mateN<=3 & nextN===0, high blockers when nextN<=2, else longest/highest combos
    const orderScore = m => {
      let os = m.ids.length * 4 + (isBomb(m) ? 12 - m.tier : m.value * 0.25);
      if (!s.target && nextN === 0 && mateN > 0 && mateN <= 3 && m.ids.length === mateN && !isBomb(m)) {
        os += 40 - m.value;
      }
      if (nextN > 0 && nextN <= 2 && m.ids.length === nextN && m.value >= 13) {
        os += 16;
      }
      return os;
    };
    kept.sort((a, b) => orderScore(b) - orderScore(a));
    moves = kept.slice(0, 8);
  }

  // Order PASS first when partner owns the trick for massive alpha-beta cutoffs!
  const actions = s.target ? (ally ? [null, ...moves] : [...moves, null]) : moves;
  let best = maxNode ? -1e9 : 1e9;
  for (let i = 0; i < actions.length; i++) {
    const sim = cloneSim(s, false);
    fastAct(sim, actions[i], false);
    const val = endgameMinimax(sim, myTeam, depth - 1, alpha, beta, nodes, deadline, tt);
    if (maxNode) {
      if (val > best) best = val;
      if (best > alpha) alpha = best;
      if (beta <= alpha) break;
    } else {
      if (val < best) best = val;
      if (best < beta) beta = best;
      if (beta <= alpha) break;
    }
  }
  if (ttKey && tt.size < 4096) {
    const flag = best <= origAlpha ? 2 : best >= origBeta ? 1 : 0;
    tt.set(ttKey, { d: depth, v: best, f: flag });
  }
  return best;
}

// ---------- Section 9: Belief-Guided Two-Stage Sequential-Halving CRN Search ----------
function selectSearchCandidates(list, maxM) {
  if (list.length <= maxM) return list.slice();

  const picks = [];
  const pickedSet = new Set();
  const seenTypes = new Set();
  const addPick = item => {
    if (!item || pickedSet.has(item) || picks.length >= maxM) return;
    pickedSet.add(item);
    picks.push(item);
    seenTypes.add(item.m ? item.m.type : 'pass');
  };

  // 1. Top 3 neural/prior moves
  const coreN = Math.min(3, list.length);
  for (let i = 0; i < coreN; i++) addPick(list[i]);

  // 2. Pass (if legal)
  for (let i = 0; i < list.length; i++) {
    if (list[i].m === null) { addPick(list[i]); break; }
  }

  // 3. Best bomb / flush / rocket (if legal)
  for (let i = 0; i < list.length; i++) {
    if (list[i].m && isBomb(list[i].m)) { addPick(list[i]); break; }
  }

  // 4. Best move of each unseen play type (single, pair, triple, boat, run, pairs, steel)
  for (let i = 0; i < list.length && picks.length < maxM; i++) {
    const item = list[i];
    if (pickedSet.has(item)) continue;
    const t = item.m ? item.m.type : 'pass';
    if (!seenTypes.has(t)) addPick(item);
  }

  // 5. Fill remaining slots up to min(5, maxM) by highest rootScore
  const fillTarget = Math.min(5, maxM);
  for (let i = 0; i < list.length && picks.length < fillTarget; i++) {
    addPick(list[i]);
  }

  return picks;
}

function evalSymmetricLeafV(sim, myTeam, net) {
  if (false) {
    const seat = sim.turn;
    const lv = G.observe(sim, seat);
    const lc = buildContext(lv);
    extractState(lv, lc, _leafStateBuf);
    const vRaw = clamp(net.forwardState(_leafStateBuf).value, -3.5, 3.5);
    return (seat & 1) === myTeam ? vRaw : -vRaw;
  }
  const quad = false;
  if (quad) {
    // 4-Perspective Quad-View Neural Leaf: evaluates EVERY active seat's MR-Net V(s)!
    // Sees ALL FOUR HANDS in the determinized world (partner's bombs + both enemies' bombs)
    // with ZERO distribution shift and 2x lower variance than 2-perspective!
    let wSum = 0, vSum = 0;
    const turnSeat = sim.turn;
    for (let seat = 0; seat < 4; seat++) {
      if (sim.hands[seat].length === 0) continue;
      const lv = G.observe(sim, seat);
      const lc = buildContext(lv);
      extractState(lv, lc, _leafStateBuf);
      const vRaw = clamp(net.forwardState(_leafStateBuf).value, -3.5, 3.5);
      const vMine = (seat & 1) === myTeam ? vRaw : -vRaw;
      const w = seat === turnSeat ? 1.35 : 1.0;
      vSum += vMine * w;
      wSum += w;
    }
    return wSum > 0 ? vSum / wSum : 0;
  }

  // Two-perspective symmetric neural value fallback
  let mySeat = -1, enSeat = -1;
  if ((sim.turn & 1) === myTeam && sim.hands[sim.turn].length > 0) mySeat = sim.turn;
  else if ((sim.turn & 1) !== myTeam && sim.hands[sim.turn].length > 0) enSeat = sim.turn;

  for (let i = 0; i < 4; i++) {
    if (sim.hands[i].length === 0) continue;
    if ((i & 1) === myTeam && mySeat < 0) mySeat = i;
    if ((i & 1) !== myTeam && enSeat < 0) enSeat = i;
  }

  let sum = 0, cnt = 0;
  if (mySeat >= 0) {
    const lv = G.observe(sim, mySeat);
    const lc = buildContext(lv);
    extractState(lv, lc, _leafStateBuf);
    sum += clamp(net.forwardState(_leafStateBuf).value, -3.5, 3.5);
    cnt++;
  }
  if (enSeat >= 0) {
    const lv = G.observe(sim, enSeat);
    const lc = buildContext(lv);
    extractState(lv, lc, _leafStateBuf);
    sum += clamp(-net.forwardState(_leafStateBuf).value, -3.5, 3.5);
    cnt++;
  }
  return cnt > 0 ? sum / cnt : 0;
}

function getLeafWeight() { return 1.0; }
function getLeafTricks() { return 3; }

function evalPRLeaf(sim, myTeam, prNet) {
  const p = sim.turn;
  const lv = G.observe(sim, p);
  const lc = buildContext(lv);
  extractState(lv, lc, _prStateView);
  extractGlobalExtra(sim, p, _prExtraView);
  const vTurn = clamp(prNet.forward(_prInBuf), -3.5, 3.5);
  return (p & 1) === myTeam ? vTurn : -vTurn;
}

function evalPlayoutWorld(sim, myTeam, net, prNet, useLeafV, leafW, baseTrick, leafTricks) {
  if (sim.phase === 'done') return terminalValue(sim, myTeam);

  if (useLeafV && (prNet || net) && leafW > 0) {
    const stopTrick = baseTrick + leafTricks;
    const maxPlies = leafTricks <= 1 ? 6 : leafTricks * 6;
    let plies = 0;
    while (sim.phase === 'play' && sim.trick < stopTrick && plies < maxPlies) {
      fastAct(sim, proPlayoutV4(sim), true);
      plies++;
    }
    if (sim.phase === 'done') return terminalValue(sim, myTeam);

    const vNet = prNet ? evalPRLeaf(sim, myTeam, prNet) : evalSymmetricLeafV(sim, myTeam, net);
    const remCards = sim.hands[0].length + sim.hands[1].length + sim.hands[2].length + sim.hands[3].length;
    if (leafW >= 0.99 && remCards > 24) {
      return vNet;
    }

    let guard = 0;
    while (sim.phase === 'play' && ++guard < 200) {
      fastAct(sim, proPlayoutV4(sim), false);
    }
    const tVal = sim.phase === 'done' ? terminalValue(sim, myTeam) : 0;
    return (1 - leafW) * tVal + leafW * vNet;
  }

  let guard = 0;
  while (sim.phase === 'play' && ++guard < 220) {
    fastAct(sim, proPlayoutV4(sim), false);
  }
  return sim.phase === 'done' ? terminalValue(sim, myTeam) : 0;
}

function runCRNTrials(v, ctx, belief, rng, picks, trials, exactMode, deadline, nodeCap, depthCap, net, prNet, useLeafV, leafW, leafTricks) {
  const myTeam = v.p & 1;
  const needLog = !exactMode && useLeafV && (prNet || net) && leafW > 0;
  for (let t = 0; t < trials; t++) {
    if (t >= 2 && deadline && nowMs() >= deadline) break;
    // 100% Common Random Numbers: sample ONE world w, evaluate ALL active candidates on w!
    const sample = sampleBeliefWorld(v, ctx, belief, rng);
    const baseTrick = sample.trick;
    const tt = exactMode ? new Map() : null;
    for (let k = 0; k < picks.length; k++) {
      const a = picks[k];
      const sim = cloneSim(sample, needLog);
      fastAct(sim, a.m, needLog);
      let val;
      if (exactMode) {
        const nodes = { n: nodeCap };
        val = endgameMinimax(sim, myTeam, depthCap, -10, 10, nodes, deadline, tt);
      } else {
        val = evalPlayoutWorld(sim, myTeam, net, prNet, useLeafV, leafW, baseTrick, leafTricks);
      }
      a.rollSum += val;
      a.trials++;
    }
  }
}

function searchCRN(v, ctx, evalRes, net, skill, rng, tMoveStart, forceFullSearch = false) {
  const { list, belief } = evalRes;
  if (list.length < 2) return { searched: false, picks: [] };

  const activeSeats = (v.sizes[0] > 0 ? 1 : 0) + (v.sizes[1] > 0 ? 1 : 0)
    + (v.sizes[2] > 0 ? 1 : 0) + (v.sizes[3] > 0 ? 1 : 0);
  const totalLeft = ctx.totalLeft;
  const exactMode = totalLeft <= 30 || (activeSeats <= 2 && totalLeft <= 38);
  const isDeepTeacher = skill >= 6 || forceFullSearch;

  const lowSWMode = skill === 4 ? 3 : 1;
  // In early opening (huge hidden-card entropy), skip noisy CRN when root has clear lead (or completely in lowSWMode>=3)
  if (!isDeepTeacher && lowSWMode >= 3 && totalLeft > 60) {
    return { searched: false, picks: [] };
  }
  if (!isDeepTeacher && totalLeft > 56) {
    const gap = list[0].rootScore - list[1].rootScore;
    const hasCloseBomb = list.some(x => x.m && isBomb(x.m) && x.rootScore >= list[0].rootScore - 1.35);
    const gapThresh = lowSWMode === 2 ? 0.35 : 0.72;
    if (gap > gapThresh && !hasCloseBomb) {
      return { searched: false, picks: [] };
    }
  }

  let stage1Trials, stage2Trials, defaultBudget, maxM, nodeCap, depthCap;
  if (isDeepTeacher) {
    stage1Trials = 24;
    stage2Trials = 36;
    defaultBudget = exactMode ? 220 : totalLeft <= 56 ? 200 : 180;
    maxM = 9;
    nodeCap = 880;
    depthCap = 16;
  } else {
    // skill === 4/5 (Runtime Superhuman: deterministic fixed CRN trial counts, ~20-30ms/move, zero wall-clock jitter)
    if (exactMode) {
      stage1Trials = 4;
      stage2Trials = 4;
      defaultBudget = 145;
      maxM = 5;
      nodeCap = 220;
      depthCap = 10;
    } else if (totalLeft <= 56) {
      stage1Trials = 3;
      stage2Trials = 3;
      defaultBudget = totalLeft <= 38 ? 135 : 115;
      maxM = 5;
      nodeCap = 220;
      depthCap = 10;
    } else {
      stage1Trials = 2;
      stage2Trials = 2;
      defaultBudget = 105;
      maxM = 4;
      nodeCap = 220;
      depthCap = 10;
    }
  }

  const envBudget = NaN;
  const hardCap = isDeepTeacher ? 240 : 158;
  const searchBudget = (Number.isFinite(envBudget) && envBudget > 0)
    ? Math.min(envBudget, hardCap)
    : defaultBudget;

  const tNow = nowMs();
  const hardDeadline = (tMoveStart || tNow) + hardCap;
  const deadline = Math.min(tNow + searchBudget, hardDeadline);
  if (tNow >= deadline) return { searched: false, picks: [] };

  const picks = selectSearchCandidates(list, maxM);
  if (picks.length < 2) return { searched: false, picks: [] };

  const useLeafV = !exactMode;
  const leafW = getLeafWeight();
  const leafTricks = getLeafTricks();
  const prNet = ensurePRNet();

  // Phase-dependent search fusion weight (both rootScore and qCRN live on [-3.5, +3.5])
  const envSW = NaN;
  const searchW = (Number.isFinite(envSW) && envSW >= 0 && envSW <= 1)
    ? envSW
    : lowSWMode >= 2
      ? (exactMode ? 0.90 : totalLeft <= 34 ? 0.56 : totalLeft <= 56 ? 0.40 : 0.22)
      : lowSWMode === 1
        ? (exactMode ? 0.88 : totalLeft <= 34 ? 0.62 : totalLeft <= 56 ? 0.48 : 0.32)
        : (exactMode ? 0.85 : totalLeft <= 34 ? 0.68 : totalLeft <= 56 ? 0.56 : 0.42);
  const priorW = 1 - searchW;

  for (let i = 0; i < picks.length; i++) {
    picks[i].rollSum = 0;
    picks[i].trials = 0;
    picks[i].evaluated = true;
  }

  // Stage 1: Evaluate ALL M candidates on identical CRN worlds
  runCRNTrials(v, ctx, belief, rng, picks, stage1Trials, exactMode, deadline, nodeCap, depthCap, net, prNet, useLeafV, leafW, leafTricks);

  const stage1Mean = new Float32Array(picks.length);
  for (let i = 0; i < picks.length; i++) {
    const a = picks[i];
    const q1 = a.trials > 0 ? clamp(a.rollSum / a.trials, -3.5, 3.5) : clamp(a.rootScore, -3.5, 3.5);
    stage1Mean[i] = q1;
    a.qCRN = q1;
    a.stage1Q = q1;
    a.score = priorW * a.rootScore + searchW * q1;
  }
  picks.sort((a, b) => b.score - a.score);

  // Stage 2: Sequential Halving -> concentrate remaining CRN worlds on Top 3 finalists (with adaptive early-stop!)
  if (stage2Trials > 0 && picks.length >= 2 && nowMs() < deadline) {
    const clearLead = !isDeepTeacher && (picks[0].score - picks[1].score > 0.55) && (picks[0].stage1Q - picks[1].stage1Q > 0.35);
    const s2 = clearLead ? Math.min(8, stage2Trials) : stage2Trials;
    const finalists = picks.slice(0, Math.min(3, picks.length));
    runCRNTrials(v, ctx, belief, rng, finalists, s2, exactMode, deadline, nodeCap, depthCap, net, prNet, useLeafV, leafW, leafTricks);

    // Control-variate deal-luck alignment between Stage-2 worlds and Stage-1 worlds
    let shiftSum = 0;
    for (let i = 0; i < finalists.length; i++) {
      const a = finalists[i];
      const qAll = a.trials > 0 ? clamp(a.rollSum / a.trials, -3.5, 3.5) : a.stage1Q;
      a.qCRN = qAll;
      shiftSum += (qAll - a.stage1Q);
    }
    const shift = shiftSum / finalists.length;
    const finSet = new Set(finalists);

    for (let i = 0; i < picks.length; i++) {
      const a = picks[i];
      if (!finSet.has(a)) {
        a.qCRN = clamp(a.stage1Q + shift, -3.5, 3.5);
      }
      a.score = priorW * a.rootScore + searchW * a.qCRN;
      // Keep finalists cleanly ranked among themselves if Stage 2 completed
      if (!finSet.has(a)) a.score -= 0.05;
    }
  }

  const pickSet = new Set(picks);
  for (let i = 0; i < list.length; i++) {
    if (!pickSet.has(list[i])) {
      list[i].score = list[i].rootScore - 50;
    }
  }
  list.sort((a, b) => b.score - a.score);
  return { searched: true, picks, exactMode };
}

// ---------- Section 10: Public API (ranked, choose, chooseWithTrace, gift, explain) ----------
function rankedInternal(v, skill = 5, rng = Math.random, forceFullSearch = false) {
  const tMoveStart = (skill >= 4 || forceFullSearch) ? nowMs() : 0;
  const ctx = buildContext(v);
  const moves = getPrunedActions(v, ctx);

  // Single legal action shortcut (e.g., forced pass)
  if (moves.length <= 1) {
    const m = moves.length ? moves[0] : null;
    const item = {
      idx: 0, m, score: 0, rootScore: 0, nnScore: 0, priorScore: 0,
      q: 0, prob: 1, logit: 0, why: {}, qCRN: 0, evaluated: true
    };
    return {
      ranked: [item],
      moves,
      ctx,
      baseDec: ctx.baseDec || decompose(v.hand, v.L, ctx),
      value: 0,
      belief: null,
      forcedWin: false,
      searched: false
    };
  }

  // Deterministic Safety Layer (1/2/3-move guaranteed wins — immediate return!)
  const forced = findForcedWin(v, ctx, moves);
  if (forced) {
    const rest = [];
    for (let i = 0; i < moves.length; i++) {
      if (i !== forced.idx) {
        rest.push({
          idx: i, m: moves[i], score: -100, rootScore: -100, nnScore: -100, priorScore: -100,
          q: -3.5, prob: 0, logit: -100, why: {}, qCRN: -3.5, evaluated: false
        });
      }
    }
    const winItem = {
      idx: forced.idx, m: forced.m, score: forced.score, rootScore: 3.5, nnScore: 3.5, priorScore: 3.5,
      q: 3.5, prob: 1, logit: 0, why: forced.why, qCRN: 3.5, evaluated: true
    };
    return {
      ranked: [winItem, ...rest],
      moves,
      ctx,
      baseDec: ctx.baseDec || decompose(v.hand, v.L, ctx),
      value: 3.5,
      belief: null,
      forcedWin: true,
      searched: false
    };
  }

  const net = ensureNet();
  const evalRes = rootEvaluate(v, ctx, moves, net);

  let searchInfo = { searched: false, picks: [] };
  if (skill >= 4 || forceFullSearch) {
    searchInfo = searchCRN(v, ctx, evalRes, net, skill, rng, tMoveStart, forceFullSearch);
  }

  return {
    ranked: evalRes.list,
    moves,
    ctx,
    baseDec: ctx.baseDec,
    value: evalRes.value,
    belief: evalRes.belief,
    forcedWin: false,
    searched: searchInfo.searched
  };
}

function ranked(v, skill = 5, rng = Math.random) {
  const res = rankedInternal(v, skill, rng, false);
  return {
    ranked: res.ranked,
    ctx: res.ctx,
    baseDec: res.baseDec,
    value: res.value,
    belief: res.belief
  };
}

function choose(v, skill = 5, rng = Math.random) {
  const res = rankedInternal(v, skill, rng, false);
  return res.ranked.length ? res.ranked[0].m : null;
}

// Counterfactual Expert-Iteration (ExIt) Teacher:
// Always evaluates search candidates with CRN when >= 2 non-forced moves exist,
// returning exact counterfactual Q targets for all evaluated actions!
function chooseWithTrace(v, skill = 6, rng = Math.random) {
  const forceFull = skill >= 5;
  const res = rankedInternal(v, skill, rng, forceFull);
  const moves = res.moves;
  const K = moves.length;
  const qTargets = new Float32Array(K);
  const evalMask = new Uint8Array(K);

  const bestItem = res.ranked[0];
  const chosen = bestItem ? bestItem.m : null;
  const chosenIdx = bestItem ? bestItem.idx : 0;

  for (let i = 0; i < res.ranked.length; i++) {
    const item = res.ranked[i];
    const k = item.idx;
    if (item.evaluated) {
      qTargets[k] = clamp(item.qCRN, -3.5, 3.5);
      evalMask[k] = 1;
    } else {
      qTargets[k] = clamp(item.q, -3.5, 3.5);
      evalMask[k] = 0;
    }
  }

  const vSearch = bestItem
    ? clamp(bestItem.evaluated ? bestItem.qCRN : res.value, -3.5, 3.5)
    : 0;

  return {
    chosen,
    chosenIdx,
    moves,
    qTargets,
    evalMask,
    vSearch,
    belief: res.belief,
    rootValue: res.value
  };
}

// ---------- Section 11: Tribute & Return-Tribute (4/4 Oracle Logic + MR-Net V(s) Tiebreaker) ----------
function gift(h, L, ids) {
  if (!ids || ids.length <= 1) return ids ? ids[0] : undefined;

  const cnt = countRanks(h, L);
  const isReturn = ids.some(c => power(rank(c), L) <= 10);
  const baseNatFlushes = countNaturalFlushes(h, L);

  const cands = new Array(ids.length);
  let bestBase = 1e9;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const rem = [];
    for (let j = 0; j < h.length; j++) if (h[j] !== id) rem.push(h[j]);
    const dec = decompose(rem, L, null);
    const r = rank(id), pw = power(r, L);
    let pen = pw * 0.022 + (wild(id, L) ? 4.0 : 0);

    // Explicitly preserve natural (0-wild) Straight Flushes!
    if (baseNatFlushes > 0) {
      const remNatFlushes = countNaturalFlushes(rem, L);
      if (remNatFlushes < baseNatFlushes) {
        pen += 3.0 * (baseNatFlushes - remNatFlushes);
      }
    }
    // Explicitly avoid breaking natural 4+ bombs when tied
    if (!wild(id, L) && r <= 14 && cnt[r] >= 4) {
      pen += 1.6;
    }
    if (isReturn) {
      if (r === 10) pen += 0.15;
      else if (r === 9) pen += 0.08;
      else if (r >= 4 && r <= 7) pen -= 0.045;
      if (cnt[r] >= 3) pen -= 0.05;
    }

    const total = dec.score + pen;
    if (total < bestBase) bestBase = total;
    cands[i] = { id, rem, total };
  }

  // Bounded MR-Net V(s) tiebreaker among near-tied candidates when weights are loaded
  if (_net) {
    let nearCount = 0;
    for (let i = 0; i < cands.length; i++) {
      if (cands[i].total <= bestBase + 0.10) nearCount++;
    }
    if (nearCount >= 2 && nearCount <= 4) {
      for (let i = 0; i < cands.length; i++) {
        if (cands[i].total > bestBase + 0.10) continue;
        const synthV = {
          p: 0,
          hand: cands[i].rem,
          L,
          levels: [L, L],
          sizes: [cands[i].rem.length, 27, 27, 27],
          order: [],
          target: null,
          owner: null,
          passed: [],
          log: [],
          exchange: [],
          anti: false,
          opening: null,
          starter: 0
        };
        const sCtx = buildContext(synthV);
        extractState(synthV, sCtx, _giftStateBuf);
        const vEst = _net.forwardState(_giftStateBuf).value;
        cands[i].total -= Math.tanh(vEst * 0.5) * 0.025;
      }
    }
  }

  let best = cands[0];
  for (let i = 1; i < cands.length; i++) {
    if (cands[i].total < best.total) best = cands[i];
  }
  return best.id;
}

// ---------- Section 12: Rich Explanations ----------
function explain(v, actual) {
  const { ranked: opts, ctx, value } = ranked(v, 5);
  const pick = opts[0];
  const m = pick ? pick.m : null;
  const w = (pick && pick.why) || {};
  const same = shortKey(actual) === shortKey(m);
  const { mate, own, danger, h, enemyTookFirst, mateTookFirst } = ctx;
  const av = actual ? moveFeatures(ctx, actual) : {};
  const prefix = own ? '搭档在上手' : v.target ? ('对手出了' + describe(v.target)) : '你有领出权';
  const foes = ctx.enemy.map(i => ['你', '下家', '对家', '上家'][i] + '剩 ' + v.sizes[i] + ' 张').join('，');
  const valNote = Number.isFinite(value) ? `（局面估值 ${value >= 0 ? '+' : ''}${value.toFixed(2)}）` : '';

  let title, reason, risk, weight = 1;
  if (w.win) {
    title = '一手走完';
    reason = `手里的 ${h.length} 张可以合成${describe(m)}，直接出完即可锁定游数。`;
    risk = '拆开打会把下一次领牌的机会让给对手。';
    weight = 2;
  } else if (w.one && w.safe) {
    const nextMove = identify(left(h, m), v.L)[0];
    title = '必胜锁局';
    reason = `${foes}。按已出牌和剩余张数，对手已无法压住${describe(m)}，下轮再领${describe(nextMove)}即可稳走。`;
    risk = '该判断基于当前全部公开记牌信息。';
    weight = 12;
  } else if (w.chainWin) {
    title = '三手必胜连走';
    reason = `${foes}。先出绝对大牌${describe(m)}锁死牌权，随后连续控牌即可直接出完。`;
    risk = '只需确认出牌顺序由强到弱，不给对手插手机会。';
    weight = 12;
  } else if (own && !m) {
    title = '把牌权留给搭档';
    reason = `搭档出了${describe(v.target)}，${v.sizes[mate] ? `手里还有 ${v.sizes[mate]} 张，让搭档继续控场。` : '已经走完，其余人过牌后你就能借风领出。'}${valNote}`;
    risk = `${foes}。留意下家是否能低成本接牌抢走牌权。`;
    weight = actual ? 9 : 4;
  } else if (!v.target && v.sizes[mate] > 0 && v.sizes[mate] <= 2 && m && m.ids.length === v.sizes[mate]) {
    title = '顺势送搭档走牌';
    reason = `搭档仅剩 ${v.sizes[mate]} 张，领出${describe(m)}能给搭档创造直接出完的机会${valNote}。`;
    risk = `${foes}。注意观察下家是否会用大牌顶死搭档。`;
    weight = 9;
  } else if (av.breakBomb || (av.spend && !w.spend)) {
    title = av.breakBomb ? '保住炸弹与同花顺' : '红桃级牌可以再等等';
    reason = `这手${describe(actual)}${av.breakBomb ? '拆动了完整的炸弹或同花顺。' : '提前消耗了红桃' + face(v.L) + '。'}建议改打${describe(m)}，把强牌留在关键抢权时刻。`;
    risk = '若对手濒临走完，提前拆牌或用配牌封堵则另当别论。';
    weight = 8;
  } else if (!m) {
    title = opts.length === 1 ? '这一手只能过' : '保留牌权与结构';
    reason = opts.length === 1
      ? `当前没有能压过${describe(v.target)}的合法牌型。`
      : `强接这手代价偏高，先过牌保留控制力更优${valNote}。`;
    risk = `${foes}。若对方剩牌不多，需要更果断地争回牌权。`;
    weight = opts.length === 1 ? 0 : 5;
  } else if (danger <= 2 || isBomb(m) || enemyTookFirst || mateTookFirst) {
    title = enemyTookFirst ? '严防对手双上' : mateTookFirst ? '乘胜冲击双上' : '关键控权';
    reason = `${foes}。建议打出${describe(m)}，打完自己剩 ${h.length - m.ids.length} 张${valNote}。`;
    risk = '残局阶段每张牌权都极其关键，需结合已出大牌评估对手暗炸。';
    weight = 8;
  } else {
    title = '信念搜索最优策略';
    reason = `${prefix}。结合神经网络评估与信念搜索，建议打出${describe(m)}，余下 ${h.length - m.ids.length} 张${valNote}。`;
    risk = `${foes}。注意顺子、钢板与三带对的衔接节奏。`;
    weight = same ? 1 : 4;
  }

  return {
    title,
    reason,
    risk,
    same,
    m,
    weight,
    proof: !!(w.win || (w.safe && w.one) || w.chainWin || (opts.length === 1 && !m))
  };
}

return {
  choose,
  gift,
  ranked,
  explain,
  decompose,
  setWeights,
  getNet,
  isReady,
  sampleBeliefWorld
};
})(
  GD,
  GDFeat,
  GDNet,
  null
);


;

// Grandmaster Guandan AI v3.1 ("宗师"级引擎)
// - Bit-packed exact global hand decomposition (flushes, wildcards, bombs, steel, tubes, straights, boats)
// - Non-linear Control-Surplus economics ("控牌比 / 留牌权") & exact 1/2/3-move forced-win chains
// - Full card counting, probabilistic bomb threat, pass-void inference & Level-A clutch awareness
// - Anti-双下 / 冲双上 / 借风护航 / 顶下家 / 喂搭档 2v2 team coordination
// - Flush/bomb/sequence-aware proPlayout + belief-consistent sampling + diverse-candidate
//   two-stage sequential-halving CRN search + time-budgeted exact Alpha-Beta endgame minimax
const Coach=((G,H)=>{
const {seats,deck,rank,suit,face,wild,power,isBomb,describe,generate,identify,shortKey}=G
const partner=p=>(p+2)%4
const left=(h,m)=>{
 if(!m)return h
 const used=new Set(m.ids)
 return h.filter(c=>!used.has(c))
}
function counts(h,L){
 const nums=new Uint8Array(17)
 for(let i=0;i<h.length;i++){
  const c=h[i]
  if(!wild(c,L))nums[rank(c)]++
 }
 return nums
}
function countWilds(h,L){
 let w=0
 for(let i=0;i<h.length;i++)if(wild(h[i],L))w++
 return w
}
function suitCounts(h,L){
 const sc=[new Uint8Array(15),new Uint8Array(15),new Uint8Array(15),new Uint8Array(15)]
 for(let i=0;i<h.length;i++){
  const c=h[i]
  if(wild(c,L))continue
  const r=rank(c)
  if(r<=14)sc[suit(c)][r]++
 }
 return sc
}

// Precompute sequence templates for ultra-fast decomposition
const SEQ_LIST=[]
for(let start=1;start<=13;start++){
 const r0=start===1?14:start, r1=start+1
 SEQ_LIST.push({type:'steel',w:3,end:r1,ranks:[r0,r1]})
}
for(let start=1;start<=12;start++){
 const rs=[0,1,2].map(j=>start+j===1?14:start+j)
 SEQ_LIST.push({type:'pairs',w:2,end:rs[2],ranks:rs})
}
for(let start=1;start<=10;start++){
 const rs=[0,1,2,3,4].map(j=>start+j===1?14:start+j)
 SEQ_LIST.push({type:'run',w:1,end:rs[4],ranks:rs})
}
const FLUSH_WINDOWS=[]
for(let start=1;start<=10;start++){
 const rs=[0,1,2,3,4].map(j=>start+j===1?14:start+j)
 FLUSH_WINDOWS.push({end:rs[4],ranks:rs})
}

// ---------- Layer 1: Card Counting, Boss Ranks, Bomb Threat & Opponent Modeling ----------
function context(v){
 const {hand:h,p,sizes,L,owner,target}=v
 const mate=partner(p), next=(p+1)%4, prev=(p+3)%4
 const enemy=seats.filter(i=>i%2!==p%2&&sizes[i]>0)
 const danger=enemy.length?Math.min(...enemy.map(i=>sizes[i])):27
 const maxEnemy=enemy.length?Math.max(...enemy.map(i=>sizes[i])):0
 const totalLeft=sizes[0]+sizes[1]+sizes[2]+sizes[3]
 const countsLeft=counts(h,L), myWilds=countWilds(h,L)
 const intact=generate(h,L).filter(m=>(m.type==='flush'||m.type==='rocket')&&!m.as.length)

 // Check if our own hand even has a potential flush (fast skip for pruneMoves when false!)
 const mySc=suitCounts(h,L)
 let hasFlushPotential=false
 for(let su=0;su<4&&!hasFlushPotential;su++){
  for(let f=0;f<FLUSH_WINDOWS.length;f++){
   let miss=0
   const rs=FLUSH_WINDOWS[f].ranks
   for(let j=0;j<5;j++)if(!mySc[su][rs[j]])miss++
   if(miss<=myWilds){hasFlushPotential=true;break}
  }
 }

 const playedMask=new Uint8Array(108)
 for(let i=0;i<h.length;i++)playedMask[h[i]]=1
 for(let i=0;i<v.log.length;i++){
  const m=v.log[i].m
  if(m)for(let j=0;j<m.ids.length;j++)playedMask[m.ids[j]]=1
 }
 const outside=[]
 for(let c=0;c<108;c++)if(!playedMask[c])outside.push(c)
 const unseen=counts(outside,L)
 const otherWild=countWilds(outside,L)

 // Compute exact highest unseen single / pair / triple / bomb tier & probabilistic bomb threat
 let topSingle=0, topPair=0, topTriple=0, maxEnemyBombTier=0
 let possibleBombRanks=0
 for(let r=2;r<=16;r++){
  const pw=power(r,L)
  const avail=unseen[r]+(r===L?otherWild:0)
  const availW=unseen[r]+(r<=14?otherWild:0)
  if(avail>=1&&pw>topSingle)topSingle=pw
  if(maxEnemy>=2&&availW>=2&&pw>topPair)topPair=pw
  if(maxEnemy>=3&&availW>=3&&pw>topTriple)topTriple=pw
  if(maxEnemy>=4&&r<=14&&availW>=4){
   possibleBombRanks+=(availW>=6?1.4:availW===5?1.1:0.7)
   const tier=Math.min(maxEnemy,availW)
   if(tier>maxEnemyBombTier)maxEnemyBombTier=tier
  }
 }
 let canFlushUnseen=false
 if(maxEnemy>=5){
  const usc=suitCounts(outside,L)
  for(let su=0;su<4&&!canFlushUnseen;su++){
   for(let f=0;f<FLUSH_WINDOWS.length;f++){
    let miss=0
    const rs=FLUSH_WINDOWS[f].ranks
    for(let j=0;j<5;j++)if(!usc[su][rs[j]])miss++
    if(miss<=otherWild){canFlushUnseen=true;break}
   }
  }
 }
 if(maxEnemy>=4&&unseen[15]===2&&unseen[16]===2){
  maxEnemyBombTier=99; possibleBombRanks+=1.2
 }else if(canFlushUnseen&&maxEnemyBombTier<5.5){
  maxEnemyBombTier=5.5; possibleBombRanks+=0.7
 }

 let enemyBombProb=0
 if(maxEnemy>=4&&maxEnemyBombTier>=4){
  const enemyCards=enemy.reduce((a,i)=>a+sizes[i],0)
  const share=outside.length?enemyCards/outside.length:0
  const sizeFactor=Math.min(1,(maxEnemy-3)/10)
  enemyBombProb=Math.min(0.96,possibleBombRanks*0.14*share*sizeFactor+(otherWild>0&&maxEnemy>=6?0.22:0))
 }

 // Parse public play log for pass voids, critical bomb passes, rhythm & aggression
 const passedSingle=[99,99,99,99], passedPair=[99,99,99,99], passedTriple=[99,99,99,99]
 const passedCritical=[0,0,0,0] // Passed when enemy owner had <= 3 cards (unlikely to hold bomb!)
 const ledTypes=[{},{},{},{}], bombCountSeen=[0,0,0,0], tricksWon=[0,0,0,0]
 const simSizes=[27,27,27,27]
 let curTarget=null, curOwner=null
 for(let i=0;i<v.log.length;i++){
  const e=v.log[i]
  if(e.m){
   if(!curTarget)ledTypes[e.p][e.m.type]=(ledTypes[e.p][e.m.type]||0)+1
   if(isBomb(e.m))bombCountSeen[e.p]++
   simSizes[e.p]-=e.m.ids.length
   curTarget=e.m; curOwner=e.p
  }else if(curTarget&&curOwner!=null&&curOwner%2!==e.p%2){
   if(curTarget.type==='single'&&curTarget.value<passedSingle[e.p])passedSingle[e.p]=curTarget.value
   else if(curTarget.type==='pair'&&curTarget.value<passedPair[e.p])passedPair[e.p]=curTarget.value
   else if(curTarget.type==='triple'&&curTarget.value<passedTriple[e.p])passedTriple[e.p]=curTarget.value
   if(simSizes[curOwner]<=2)passedCritical[e.p]=1
  }
  if(e.leader!=null){
   if(curOwner!=null)tricksWon[curOwner]++
   curTarget=null; curOwner=null
  }
 }

 const knownCards=[[],[],[],[]]
 if(v.opening!=null&&!playedMask[v.opening]&&v.starter!=null&&v.starter!==p)knownCards[v.starter].push(v.opening)
 for(let i=0;i<v.exchange.length;i++){
  const x=v.exchange[i]
  if(x.gift!=null&&!playedMask[x.gift]&&x.to!=null&&x.to!==p)knownCards[x.to].push(x.gift)
  if(x.back!=null&&!playedMask[x.back]&&x.from!=null&&x.from!==p)knownCards[x.from].push(x.back)
 }

 const firstOut=v.order.length?v.order[0]:-1
 const enemyTookFirst=firstOut>=0&&firstOut%2!==p%2
 const mateTookFirst=firstOut===mate
 const weOnA=L===14&&v.levels[p%2]===14
 const enemyOnA=L===14&&v.levels[1-(p%2)]===14
 const own=owner===mate&&!!target
 const lastDefense=!!target&&!own&&(owner===next||sizes[mate]===0||v.passed.includes(mate))
 const mateAggression=tricksWon[mate]+bombCountSeen[mate]*2

 return {
  h,p,L,sizes,enemy,mate,next,prev,danger,maxEnemy,totalLeft,
  countsLeft,myWilds,intact,hasFlushPotential,unseen,otherWild,outside,
  topSingle,topPair,topTriple,maxEnemyBombTier,enemyBombProb,
  passedSingle,passedPair,passedTriple,passedCritical,ledTypes,bombCountSeen,tricksWon,knownCards,
  enemyTookFirst,mateTookFirst,weOnA,enemyOnA,own,lastDefense,mateAggression,
  decCache:new Map()
 }
}

function guaranteed(m,ctx){
 if(!m)return false
 const {maxEnemy,unseen,otherWild,L,maxEnemyBombTier}=ctx
 if(m.type==='rocket')return true
 if(m.tier>0)return m.tier>maxEnemyBombTier
 if(maxEnemy>=4&&maxEnemyBombTier>=4)return false
 if(m.ids.length>maxEnemy)return true
 if(m.type==='single'){
  for(let r=2;r<=16;r++)if(power(r,L)>m.value&&(unseen[r]+(r===L?otherWild:0))>=1)return false
  return true
 }
 if(m.type==='pair'){
  for(let r=2;r<=16;r++)if(power(r,L)>m.value&&(unseen[r]+(r<=14?otherWild:0))>=2)return false
  return true
 }
 if(m.type==='triple'){
  for(let r=2;r<=16;r++)if(power(r,L)>m.value&&(unseen[r]+(r<=14?otherWild:0))>=3)return false
  return true
 }
 return false
}

function isBossRank(type,val,ctx){
 if(!ctx)return val>=15
 if(type==='single')return val>=ctx.topSingle
 if(type==='pair')return val>=ctx.topPair
 if(type==='triple')return val>=ctx.topTriple
 return false
}

// ---------- Layer 2: Ultra-Fast Bit-Packed Exact Hand Decomposition + Control Economics ----------
function atomEval(a,L,ctx){
 const triples=[], pairs=[], singles=[]
 for(let r=2;r<=16;r++){
  const c=a[r]
  if(!c)continue
  const pw=power(r,L)
  if(c===3)triples.push(pw)
  else if(c===2)pairs.push(pw)
  else if(c===1)singles.push(pw)
 }
 pairs.sort((x,y)=>x-y)
 triples.sort((x,y)=>x-y)
 let usedPairs=0
 let cost=0, turns=0, controls=0, weak=0

 for(let i=0;i<triples.length;i++){
  const tpw=triples[i]
  if(usedPairs<pairs.length&&(pairs[usedPairs]<=13||(pairs[usedPairs]===14&&!isBossRank('pair',14,ctx)))){
   const ppw=pairs[usedPairs++]
   const boatCost=0.89-Math.max(0,tpw-4)*0.029+(ppw>=12?0.065:0)
   cost+=boatCost; turns++
   if(ctx&&tpw>=ctx.topTriple&&ctx.topTriple>0)controls+=0.72
   else if(tpw>=14)controls+=0.38
   else if(tpw<=7)weak++
  }else{
   const boss=isBossRank('triple',tpw,ctx)
   const tCost=boss?0.48:tpw>=15?0.58:tpw>=13?0.83:1.09+(10-Math.min(10,tpw))*0.026
   cost+=tCost; turns++
   if(boss||tpw>=15)controls+=0.8
   else if(tpw<=8)weak++
  }
 }
 for(let i=usedPairs;i<pairs.length;i++){
  const ppw=pairs[i]
  const boss=isBossRank('pair',ppw,ctx)
  let pCost
  if(ppw>=17){pCost=0.14;controls+=1.0}
  else if(boss){pCost=0.28;controls+=0.94}
  else if(ppw>=15){pCost=0.43;controls+=0.78}
  else if(ppw>=14){pCost=0.70;controls+=0.42}
  else if(ppw>=12){pCost=0.94}
  else{pCost=1.14+(11-ppw)*0.034;weak++}
  cost+=pCost; turns++
 }
 for(let i=0;i<singles.length;i++){
  const spw=singles[i]
  const boss=isBossRank('single',spw,ctx)
  let sCost
  if(spw>=17){sCost=0.08;controls+=1.0}
  else if(boss){sCost=0.18;controls+=0.96}
  else if(spw>=16){sCost=0.33;controls+=0.86}
  else if(spw>=15){sCost=0.50;controls+=0.66}
  else if(spw>=14){sCost=0.80;controls+=0.32}
  else if(spw>=12){sCost=1.04}
  else{sCost=1.24+(11-spw)*0.038;weak++}
  cost+=sCost; turns++
 }
 return {cost,turns,controls,weak,singles:singles.length,pairs:pairs.length-usedPairs,triples:triples.length}
}

function packState(a,idx){
 let bits=idx
 for(let r=2;r<=14;r++)bits=(bits*4)+(a[r]&3)
 return bits
}

function solveResidue(a,L,ctx){
 const cand=[]
 for(let i=0;i<SEQ_LIST.length;i++){
  const q=SEQ_LIST[i]
  let ok=true
  for(let j=0;j<q.ranks.length;j++){if(a[q.ranks[j]]<q.w){ok=false;break}}
  if(ok)cand.push(q)
 }
 let best=atomEval(a,L,ctx)
 if(!cand.length)return best

 const memo=new Map()
 function dfs(idx,seqCost,seqTurns,seqCtrl,seqWeak){
  if(seqCost-2.5>=best.cost)return
  const atom=atomEval(a,L,ctx)
  const totalCost=seqCost+atom.cost
  if(totalCost<best.cost){
   best={
    cost:totalCost,
    turns:seqTurns+atom.turns,
    controls:seqCtrl+atom.controls,
    weak:seqWeak+atom.weak,
    singles:atom.singles,
    pairs:atom.pairs,
    triples:atom.triples
   }
  }
  if(idx>=cand.length)return
  const key=packState(a,idx)
  const prev=memo.get(key)
  if(prev!==undefined&&prev<=seqCost)return
  memo.set(key,seqCost)

  for(let i=idx;i<cand.length;i++){
   const q=cand[i]
   let ok=true
   for(let j=0;j<q.ranks.length;j++){if(a[q.ranks[j]]<q.w){ok=false;break}}
   if(!ok)continue
   for(let j=0;j<q.ranks.length;j++)a[q.ranks[j]]-=q.w
   const sc=q.type==='steel'?(0.65-(q.end-2)*0.023):q.type==='pairs'?(0.75-(q.end-3)*0.023):(0.85-(q.end-5)*0.023)
   const ctrl=(q.type==='steel'&&q.end>=12)?0.48:(q.type==='pairs'&&q.end>=13)?0.36:(q.type==='run'&&q.end===14)?0.36:0
   const wk=(q.type==='run'&&q.end<=8)?1:0
   dfs(i,seqCost+sc,seqTurns+1,seqCtrl+ctrl,seqWeak+wk)
   for(let j=0;j<q.ranks.length;j++)a[q.ranks[j]]+=q.w
  }
 }
 dfs(0,0,0,0,0)
 return best
}

function bombScore(len,r,L){
 const pw=power(r,L)
 if(len===4)return -0.40-(pw-2)*0.017
 if(len===5)return -0.85-(pw-2)*0.017
 if(len===6)return -1.44-(pw-2)*0.015
 if(len===7)return -1.82-(pw-2)*0.012
 return -2.18-(len-8)*0.22-(pw-2)*0.01
}

function handKey(h){
 if(!h.length)return ''
 const s=h.slice().sort((a,b)=>a-b)
 return s.join(',')
}

function decompose(h,L,ctx){
 if(!h.length)return {score:0,turns:0,controls:0,bombCount:0,bombPower:0,weak:0,singles:0,pairs:0,triples:0}
 const cache=ctx&&ctx.decCache
 let hk=''
 if(cache){
  hk=handKey(h)
  const hit=cache.get(hk)
  if(hit)return hit
 }
 const baseCnt=counts(h,L)
 const totalW=countWilds(h,L)
 const sc=suitCounts(h,L)

 const flushCands=[]
 for(let su=0;su<4;su++){
  for(let f=0;f<FLUSH_WINDOWS.length;f++){
   const fw=FLUSH_WINDOWS[f]
   let miss=0
   for(let j=0;j<5;j++)if(!sc[su][fw.ranks[j]])miss++
   if(miss<=totalW)flushCands.push({su,end:fw.end,ranks:fw.ranks,miss})
  }
 }

 let best=null
 function consider(cnt,wLeft,preCost,preTurns,preCtrl,bombCount,bombPower){
  const a=cnt.slice()
  let c0=preCost, t0=preTurns, ctrl0=preCtrl, bc=bombCount, bp=bombPower
  if(a[15]===2&&a[16]===2){
   a[15]=0;a[16]=0
   c0+=-2.30; t0++; ctrl0+=1.7; bc++; bp+=10
  }
  const natBombs=[]
  for(let r=2;r<=14;r++){
   if(a[r]>=4){natBombs.push([r,a[r]]);a[r]=0}
  }
  function evalWithWilds(w,nb,arr,costAcc,turnsAcc,ctrlAcc,bcAcc,bpAcc){
   let bCost=costAcc, bTurns=turnsAcc, bCtrl=ctrlAcc, bCnt=bcAcc, bPow=bpAcc
   for(let i=0;i<nb.length;i++){
    const [r,len]=nb[i]
    bCost+=bombScore(len,r,L)
    bTurns++
    bCtrl+=len>=6?1.52:len===5?1.26:1.0
    bCnt++
    bPow+=len
   }
   if(w===0){
    const res=solveResidue(arr,L,ctx)
    const turns=bTurns+res.turns
    const controls=bCtrl+res.controls
    // Non-linear Control-Surplus Economics ("控牌比"):
    // Having controls >= turns-1 means unstoppable runout; having ZERO controls with 3+ turns is helpless!
    let ctrlAdj=0
    if(turns>=2&&controls>=turns-1)ctrlAdj=-0.42
    else if(turns>=3&&controls<0.6)ctrlAdj=0.28
    const totalScore=bCost+res.cost+ctrlAdj
    if(!best||totalScore<best.score){
     best={
      score:totalScore,
      turns,
      controls,
      bombCount:bCnt,
      bombPower:bPow,
      weak:res.weak,
      singles:res.singles,
      pairs:res.pairs,
      triples:res.triples
     }
    }
    return
   }
   const tried=new Set()
   // Option 1: Keep wild as natural level card (power 15!)
   {
    const a2=arr.slice(), nb2=nb.map(x=>x.slice())
    const li=nb2.findIndex(x=>x[0]===L)
    if(li>=0)nb2[li][1]++
    else if(a2[L]===3){a2[L]=0;nb2.push([L,4])}
    else a2[L]++
    evalWithWilds(w-1,nb2,a2,costAcc,turnsAcc,ctrlAcc,bcAcc,bpAcc)
    tried.add('L')
   }
   // Option 2: Upgrade 3-of-a-kind -> 4-bomb (top 3 highest ranks)
   let up3=0
   for(let r=14;r>=2&&up3<3;r--){
    if(r===L||arr[r]!==3)continue
    up3++
    const a2=arr.slice(); a2[r]=0
    const nb2=nb.map(x=>x.slice()); nb2.push([r,4])
    evalWithWilds(w-1,nb2,a2,costAcc,turnsAcc,ctrlAcc,bcAcc,bpAcc)
   }
   // Option 3: Upgrade existing bomb (+1)
   for(let i=0;i<nb.length;i++){
    if(nb[i][0]===L)continue
    const nb2=nb.map(x=>x.slice()); nb2[i][1]++
    evalWithWilds(w-1,nb2,arr.slice(),costAcc,turnsAcc,ctrlAcc,bcAcc,bpAcc)
   }
   // Option 4: Pair + 2 wilds -> 4-bomb (top 2 highest pairs)
   if(w>=2){
    let up2=0
    for(let r=14;r>=2&&up2<2;r--){
     if(r===L||arr[r]!==2)continue
     up2++
     const a2=arr.slice(); a2[r]=0
     const nb2=nb.map(x=>x.slice()); nb2.push([r,4])
     evalWithWilds(w-2,nb2,a2,costAcc,turnsAcc,ctrlAcc,bcAcc,bpAcc)
    }
   }
   // Option 5: Complete missing slot in Steel Plate, Tube, or Straight
   for(let i=0;i<SEQ_LIST.length;i++){
    const q=SEQ_LIST[i]
    let miss=0, missR=-1
    for(let j=0;j<q.ranks.length;j++){
     const r=q.ranks[j]
     if(arr[r]<q.w){miss+=q.w-arr[r];missR=r}
    }
    const tagK=(q.w===1?'S':'M')+missR
    if(miss===1&&missR!==L&&!tried.has(tagK)){
     tried.add(tagK)
     const a2=arr.slice(); a2[missR]++
     evalWithWilds(w-1,nb.map(x=>x.slice()),a2,costAcc,turnsAcc,ctrlAcc,bcAcc,bpAcc)
    }
   }
   // Option 6: Complete Pair -> Triple (for boats!)
   for(let r=14;r>=2;r--){
    if(r!==L&&arr[r]===2&&!tried.has('M'+r)){
     const a2=arr.slice(); a2[r]++
     evalWithWilds(w-1,nb.map(x=>x.slice()),a2,costAcc,turnsAcc,ctrlAcc,bcAcc,bpAcc)
     break
    }
   }
  }
  evalWithWilds(wLeft,natBombs,a,c0,t0,ctrl0,bc,bp)
 }

 consider(baseCnt,totalW,0,0,0,0,0)
 if(flushCands.length){
  flushCands.sort((a,b)=>a.miss-b.miss||b.end-a.end)
  const cap=Math.min(flushCands.length,5)
  for(let i=0;i<cap;i++){
   const f=flushCands[i]
   const c1=baseCnt.slice()
   let ok=true
   for(let k=0;k<5;k++){
    const r=f.ranks[k]
    if(sc[f.su][r]){if(c1[r]<1){ok=false;break}c1[r]--}
   }
   if(!ok)continue
   const fc=-1.20-(f.end-5)*0.025
   consider(c1,totalW-f.miss,fc,1,1.38,1,5.5)
   for(let j=i+1;j<cap;j++){
    const f2=flushCands[j]
    if(f.miss+f2.miss>totalW)continue
    const c2=c1.slice()
    let ok2=true
    for(let k=0;k<5;k++){
     const r=f2.ranks[k]
     if(sc[f2.su][r]){
      const need=(f2.su===f.su&&f.ranks.includes(r))?2:1
      if(sc[f2.su][r]<need||c2[r]<1){ok2=false;break}
      c2[r]--
     }
    }
    if(!ok2)continue
    const fc2=fc-1.20-(f2.end-5)*0.025
    consider(c2,totalW-f.miss-f2.miss,fc2,2,2.76,2,11)
   }
  }
 }
 if(cache)cache.set(hk,best)
 return best
}

// ---------- Layer 3: Pro Tribute & Anti-Bomb Return-Tribute ----------
function gift(h,L,ids){
 if(ids.length<=1)return ids[0]
 const cnt=counts(h,L)
 const isReturn=ids.some(c=>power(rank(c),L)<=10)
 let bestId=ids[0], bestScore=1e9
 for(const id of ids){
  const rem=h.filter(c=>c!==id)
  const dec=decompose(rem,L,null)
  const r=rank(id), pw=power(r,L)
  let tie=pw*0.022+(wild(id,L)?4:0)
  if(isReturn){
   if(r===10)tie+=0.15
   else if(r===9)tie+=0.08
   else if(r>=4&&r<=7)tie-=0.045
   if(cnt[r]>=3)tie-=0.05
  }
  const score=dec.score+tie
  if(score<bestScore){bestScore=score;bestId=id}
 }
 return bestId
}

// ---------- Layer 4: Feature Extraction & Pro Tactical Move Evaluator ----------
function features(ctx,m,deep){
 if(!m)return {}
 const {h,L,countsLeft,intact}=ctx
 const rem=left(h,m), nc=counts(rem,L)
 let breakBomb=0, split=0, lonely=0
 for(let r=2;r<=16;r++){
  if(nc[r]===1&&power(r,L)<12)lonely++
  if(nc[r]&&nc[r]<countsLeft[r]){
   if(countsLeft[r]>=4&&nc[r]<4)breakBomb++
   if(nc[r]===1)split+=countsLeft[r]===2?1:0.65
  }
 }
 if(!isBomb(m)&&intact.some(f=>f.ids.some(c=>m.ids.includes(c))))breakBomb++
 const spend=m.ids.filter(c=>wild(c,L)).length
 const win=!rem.length
 const safe=guaranteed(m,ctx)
 const one=rem.length>0&&rem.length<=10&&(deep||rem.length<=6)&&identify(rem,L).length>0
 return {breakBomb,split,lonely,spend,win,one,safe}
}

function pruneMoves(moves,h,L,ctx){
 if(moves.length<=10)return moves
 const groups=new Map()
 for(let i=0;i<moves.length;i++){
  const m=moves[i]
  const wUsed=m.ids.filter(c=>wild(c,L)).length
  const k=shortKey(m)+'#'+wUsed
  const arr=groups.get(k)
  if(arr)arr.push(m)
  else groups.set(k,[m])
 }
 const out=[]
 for(const arr of groups.values()){
  if(arr.length===1||!ctx.hasFlushPotential){out.push(arr[0]);continue}
  let best=arr[0], bestS=1e9
  for(let i=0;i<arr.length;i++){
   const d=decompose(left(h,arr[i]),L,ctx)
   if(d.score<bestS){bestS=d.score;best=arr[i]}
  }
  out.push(best)
 }
 return out
}

function scoreMove(v,ctx,baseDec,m,skill,hasCheapFollow){
 const {
  h,L,sizes,mate,next,prev,danger,own,lastDefense,
  enemyTookFirst,mateTookFirst,weOnA,enemyOnA,
  passedSingle,passedPair,ledTypes,enemyBombProb,mateAggression
 }=ctx
 const lead=!v.target
 const why=features(ctx,m,skill>=1)

 const clutchAttack=(mateTookFirst&&weOnA)?1.58:(mateTookFirst?1.24:1.0)
 const clutchDef=(enemyTookFirst&&enemyOnA)?1.62:(enemyTookFirst?1.30:1.0)
 const antiDoubleBodyguard=enemyTookFirst&&sizes[mate]>0&&sizes[mate]<=6&&sizes[mate]<h.length-2

 if(!m){
  let ps=0
  if(own){
   ps=22
   if(sizes[next]===0)ps=76
   else if(sizes[mate]===0){
    const safeExit=v.target.value>=11||isBomb(v.target)||v.target.ids.length>=5||isBossRank(v.target.type,v.target.value,ctx)
    ps=safeExit?46:13
   }else{
    if(sizes[mate]<=5)ps+=22
    if(antiDoubleBodyguard)ps+=18
    if(mateAggression>=3&&sizes[mate]<=10)ps+=7
    if(v.target.value>=11||isBomb(v.target))ps+=16
    if(v.target.ids.length>=5)ps+=11
    if(sizes[next]<=2&&v.target.value<11&&v.target.ids.length<=2)ps-=16
   }
  }else{
   ps=lastDefense?-6:2
   const who=v.owner
   if(sizes[who]===0)ps-=Math.round((sizes[partner(who)]<=6?28:14)*clutchDef)
   else if(sizes[who]===1)ps-=Math.round(40*clutchDef)
   else if(sizes[who]===2)ps-=Math.round(31*clutchDef)
   else if(sizes[who]<=5)ps-=Math.round(19*clutchDef)
   else if(sizes[who]<=8&&lastDefense)ps-=8.5
   if(enemyTookFirst&&danger<=6)ps-=15
   if(mateTookFirst&&baseDec.turns<=3)ps-=Math.round(11*clutchAttack)
   if(sizes[mate]<=2&&sizes[mate]>0&&lastDefense)ps-=13
  }
  return {m:null,score:ps,why,dec:baseDec}
 }

 const {win,one,safe,breakBomb,spend}=why
 const big=isBomb(m), n=m.ids.length
 if(win)return {m,score:3000-m.tier*2,why,dec:{score:0,turns:0,controls:0,bombCount:0,bombPower:0,weak:0,singles:0,pairs:0,triples:0}}
 if(safe&&one&&skill>=1)return {m,score:2200-m.tier*3-spend*5,why,dec:null}

 const rem=left(h,m)
 const dec=decompose(rem,L,ctx)
 if(safe&&skill>=2&&rem.length>0&&rem.length<=13&&dec.turns===2){
  const nextMoves=generate(rem,L,null)
  for(let i=0;i<nextMoves.length;i++){
   const nm=nextMoves[i]
   if(guaranteed(nm,ctx)){
    const rem2=left(rem,nm)
    if(rem2.length>0&&rem2.length<=10&&identify(rem2,L).length>0){
     return {m,score:1900-m.tier*3-spend*4,why:{...why,chainWin:true},dec}
    }
   }
  }
 }

 const gain=baseDec.score-dec.score
 const turnDrop=baseDec.turns-dec.turns
 const bossPlay=isBossRank(m.type,m.value,ctx)

 let score=gain*19.5+turnDrop*5.0+Math.min(n,6)*0.75-m.value*0.24

 // Endgame Control-Surplus & Lockout Bonus!
 if(one){
  const lowBombRisk=1-enemyBombProb
  const lockBonus=safe?56:(big?36+lowBombRisk*18:(bossPlay?28+lowBombRisk*24:13))
  score+=38+lockBonus+m.value*0.5
 }else if(dec.turns===2&&dec.controls>=1.5){
  score+=15+(safe?18:bossPlay?11*(1-enemyBombProb):0)
 }else if(dec.turns<=3&&dec.controls>=dec.turns-0.4){
  score+=6.5
 }

 // Strict bomb/flush/wildcard discipline
 if(breakBomb)score-=skill>=2?32:18
 if(spend&&!big&&m.type!=='flush'){
  const wildPenalty=dec.turns<=2?3:h.length>=14?11.5:7.5
  score-=spend*wildPenalty
 }
 if(m.type==='boat'&&power(m.extra,L)>=14)score-=7.5

 const ourPace=baseDec.turns-baseDec.controls*0.72
 const mateLow=sizes[mate]>0&&sizes[mate]<=5
 const directToMate=sizes[next]===0&&sizes[mate]>0
 const supportMode=antiDoubleBodyguard||(sizes[mate]>0&&(sizes[mate]<=5&&ourPace>1.8||(mateAggression>=3&&sizes[mate]<h.length-3&&ourPace>2.5)))

 if(lead){
  if(big){
   if(one)score+=11
   else if(dec.turns===2&&dec.controls>=1.8)score-=1
   else score-=30+Math.min(m.tier,10)*2.5
  }else{
   // Strongly prioritize shedding hard-to-follow multi-card combos on lead!
   if(m.type==='steel'||m.type==='pairs')score+=h.length>=8?6.6:3.2
   else if(m.type==='run')score+=h.length>=8?(5.8+(m.value<=10?2.6:0)):2.6
   else if(m.type==='boat')score+=h.length>=8?(5.4+(m.value<=10?2.4:0)):2.2
   else if(m.type==='triple'&&baseDec.pairs>=1&&h.length>=8)score-=5.0

   if(m.value<=10)score+=3.5
   else if(m.value>=15&&dec.turns>=2&&!one)score-=6.6
   else if(m.value===14&&dec.turns>=3)score-=2.8
   if(bossPlay&&dec.turns>=2&&danger>2&&!one)score-=5.6

   // 2-Turn Control Ordering: lead the BOSS/stronger turn FIRST when going out!
   if(baseDec.turns===2&&one&&(bossPlay||m.value>=14)&&sizes[mate]>2){
    score+=16*(1-enemyBombProb*0.55)
   }

   // Match & Feed Partner!
   if(sizes[mate]===1){
    if(ourPace>1.15||mateTookFirst||enemyTookFirst){
     if(n===1)score+=(directToMate?46:22)+(15-m.value)*0.95
     else if(directToMate&&!one)score-=14
    }
   }else if(sizes[mate]===2){
    if(ourPace>1.45||antiDoubleBodyguard){
     if(n===2)score+=(directToMate?40:18)+(14-m.value)*0.85
     else if(directToMate&&!one)score-=10
    }
   }else if(sizes[mate]===3&&(directToMate||antiDoubleBodyguard)&&ourPace>1.8){
    if(n===3)score+=(directToMate?28:15)+(14-m.value)*0.65
   }else if(sizes[mate]===5&&(directToMate||antiDoubleBodyguard)&&ourPace>2.0){
    if(n===5)score+=(directToMate?22:12)+(13-m.value)*0.55
   }else if(supportMode&&ledTypes[mate][m.type]>=1&&m.value<=11){
    score+=4.0
   }

   // Top-down blocking against Right-Hand Opponent (下家)
   if(sizes[next]===1){
    if(n===1)score+=m.value>=15?15:(m.value*2.1-30)
    else score+=9.0
   }else if(sizes[next]===2){
    if(n===2)score+=m.value>=14?7.5:(m.value*1.6-23)
    else if(n!==1||danger>1)score+=6.0
   }else if(sizes[next]===3&&n===3&&m.value<12)score-=12.5
   else if(sizes[next]===5&&n===5&&m.value<10)score-=7.5

   if(sizes[prev]===1&&n===1&&m.value<12)score-=9.5
   if(sizes[prev]===2&&n===2&&m.value<11)score-=6.0

   if(n===1&&passedSingle[next]<=10&&m.value>=passedSingle[next]&&sizes[next]>2)score+=3.0
   if(n===2&&passedPair[next]<=10&&m.value>=passedPair[next]&&sizes[next]>2)score+=3.0
  }
 }else{
  if(own){
   if(big){
    score-=one&&sizes[mate]>6?10:80
   }else if(sizes[next]===0){
    score-=70
   }else if(sizes[mate]===0){
    if(v.target.value<=10&&n<=2&&sizes[next]<=5&&m.value>=13&&gain>-0.2)score+=8
    else score-=32
   }else{
    score-=17
    if(mateLow||antiDoubleBodyguard)score-=24
    if(v.target.value>=11)score-=16
    if(n>=5&&v.target.value<10&&sizes[mate]>7&&gain>0.95)score+=14
    if(sizes[next]<=3&&sizes[next]===n&&v.target.value<11&&m.value>=13)score+=21
    if(sizes[next]===1&&n===1&&v.target.value<13&&m.value>=14)score+=25
   }
  }else{
   const who=v.owner
   const whoLeft=sizes[who]
   const mateCanHelp=!lastDefense&&sizes[mate]>0

   if(!big){
    score+=lastDefense?8.5:3.8
    if(whoLeft===0)score+=Math.round((sizes[partner(who)]<=6?28:15)*clutchDef)
    else if(whoLeft===1)score+=Math.round(35*clutchDef)
    else if(whoLeft===2)score+=Math.round(28*clutchDef)
    else if(whoLeft<=5)score+=Math.round(16*clutchDef)
    else if(whoLeft<=8&&lastDefense)score+=7

    if(enemyTookFirst&&danger<=6)score+=14
    if(mateTookFirst&&dec.turns<=3)score+=Math.round(10*clutchAttack)

    if(sizes[next]===1&&n===1){
     if(m.value>=15)score+=17
     else if(m.value>=13)score+=8.5
     else score-=15
    }else if(sizes[next]===2&&n===2&&m.value<12){
     score-=9.5
    }

    // Overkill discipline: don't burn Jokers/Level on cheap early singles/pairs when a clean cheaper beat exists!
    if(hasCheapFollow&&m.value>=15&&v.target.value<=10&&whoLeft>=6&&sizes[next]>=3&&!one){
     score-=m.value>=17?13:8.5
    }
    if(hasCheapFollow&&m.type==='pair'&&m.value>=14&&v.target.value<=7&&whoLeft>=7&&sizes[next]>=4&&!one){
     score-=6
    }
    if(mateCanHelp&&gain<0.12&&whoLeft>5)score-=4.5
   }else{
    // BOMBING AN OPPONENT!
    let bombCost=24+Math.min(m.tier,10)*2.6
    if(m.type==='rocket')bombCost+=12
    if(m.type==='flush')bombCost+=3
    if(baseDec.bombCount>=2)bombCost-=10
    if(h.length<=9)bombCost-=6.5

    let bombReward=0
    if(whoLeft===0)bombReward+=Math.round((sizes[partner(who)]<=5?40:20)*clutchDef)
    else if(whoLeft===1)bombReward+=Math.round(47*clutchDef)
    else if(whoLeft===2)bombReward+=Math.round(40*clutchDef)
    else if(whoLeft<=4)bombReward+=Math.round(29*clutchDef)
    else if(whoLeft<=6&&lastDefense)bombReward+=Math.round(18*clutchDef)
    else if(whoLeft<=8&&isBomb(v.target)&&lastDefense)bombReward+=14

    if(enemyTookFirst&&danger<=6)bombReward+=Math.round(22*clutchDef)
    if(mateTookFirst&&dec.turns<=2)bombReward+=Math.round(28*clutchAttack)
    if(antiDoubleBodyguard&&whoLeft<=6)bombReward+=14

    if(one)bombReward+=42
    else if(dec.turns===2&&dec.controls>=1.2)bombReward+=25
    else if(dec.turns<=3&&dec.controls>=2)bombReward+=14

    if(sizes[mate]===1&&rem.some(c=>power(rank(c),L)<=11)&&(whoLeft<=6||lastDefense))bombReward+=directToMate?38:26
    if(sizes[mate]===2&&dec.pairs>=1&&(whoLeft<=5||lastDefense))bombReward+=directToMate?28:18

    if(isBomb(v.target)&&dec.turns<=4)bombReward+=12
    if(mateCanHelp&&whoLeft>4&&!one)bombReward-=11
    // If a cheap non-bomb follow exists and enemy isn't critical, strongly discourage burning a bomb!
    if(hasCheapFollow&&whoLeft>=5&&!one)bombReward-=8

    score+=bombReward-bombCost
   }
  }
 }

 return {m,score,why,dec}
}

function ranked(v,skill=2){
 const ctx=context(v)
 let all=generate(v.hand,v.L,v.target)
 if(skill>=1)all=pruneMoves(all,v.hand,v.L,ctx)
 if(v.target)all.push(null)

 if(skill===0){
  const list=all.map(m=>{
   if(!m)return {m:null,score:ctx.own?16:-3,why:{}}
   const why=features(ctx,m,false)
   if(why.win)return {m,score:2000-m.tier,why}
   let sc=m.ids.length*3.2-m.value*0.55+5
   if(isBomb(m))sc-=20
   if(ctx.own)sc-=12
   if(why.breakBomb)sc-=12
   return {m,score:sc,why}
  }).sort((a,b)=>b.score-a.score)
  return {ranked:list,ctx}
 }

 const baseDec=decompose(v.hand,v.L,ctx)
 const hasCheapFollow=!!v.target&&all.some(m=>m&&!isBomb(m)&&m.value<15)
 const list=all.map(m=>scoreMove(v,ctx,baseDec,m,skill,hasCheapFollow)).sort((a,b)=>b.score-a.score)
 return {ranked:list,ctx,baseDec}
}

// ---------- Layer 5: Bayesian World Sampling, Fixed Pro Playout & Sequential-Halving CRN Search ----------
function sampleWorld(v,ctx,rng){
 const hands=seats.map(i=>i===v.p?v.hand.slice():[])
 const locked=seats.map(()=>new Set())
 const pool=ctx.outside.slice()
 for(let seat=0;seat<4;seat++){
  if(seat===v.p)continue
  for(const id of ctx.knownCards[seat]){
   const k=pool.indexOf(id)
   if(k>=0&&hands[seat].length<v.sizes[seat]){
    hands[seat].push(pool.splice(k,1)[0])
    locked[seat].add(id)
   }
  }
 }
 for(let i=pool.length-1;i>0;i--){
  const j=Math.floor(rng()*(i+1))
  const tmp=pool[i];pool[i]=pool[j];pool[j]=tmp
 }
 for(let i=0;i<4;i++)while(hands[i].length<v.sizes[i])hands[i].push(pool.pop())

 // Bayesian consistency swaps: conservative high-confidence voids only (avoids biasing midgame samples!)
 const otherSeats=seats.filter(i=>i!==v.p&&hands[i].length>0)
 if(otherSeats.length>=2){
  for(let qi=0;qi<otherSeats.length;qi++){
   const q=otherSeats[qi]
   // 1. Passed low/mid single with <= 7 cards -> unlikely to hold loose Jokers
   if(ctx.passedSingle[q]<=11&&hands[q].length<=7){
    const ji=hands[q].findIndex(c=>rank(c)>=15&&!locked[q].has(c))
    if(ji>=0){
     const alt=otherSeats.find(o=>o!==q&&ctx.passedSingle[o]>ctx.passedSingle[q]&&hands[o].some(c=>rank(c)<14&&!locked[o].has(c)))
     if(alt!=null){
      const si=hands[alt].findIndex(c=>rank(c)<14&&!locked[alt].has(c))
      if(si>=0){const tmp=hands[q][ji];hands[q][ji]=hands[alt][si];hands[alt][si]=tmp}
     }
    }
   }
   // 2. Passed critical 1-2 card enemy threat -> unlikely to hold a natural 4+ bomb or Rocket!
   if(ctx.passedCritical[q]&&hands[q].length>=4){
    const qCnt=counts(hands[q],v.L)
    let bombR=-1
    for(let r=2;r<=14;r++)if(qCnt[r]>=4){bombR=r;break}
    if(bombR>0){
     const bi=hands[q].findIndex(c=>rank(c)===bombR&&!wild(c,v.L)&&!locked[q].has(c))
     const alt=otherSeats.find(o=>o!==q&&!ctx.passedCritical[o]&&hands[o].some(c=>rank(c)!==bombR&&!locked[o].has(c)))
     if(bi>=0&&alt!=null){
      const si=hands[alt].findIndex(c=>rank(c)!==bombR&&!locked[alt].has(c))
      if(si>=0){const tmp=hands[q][bi];hands[q][bi]=hands[alt][si];hands[alt][si]=tmp}
     }
    }
   }
  }
 }
 return {phase:'play',hands,L:v.L,levels:v.levels,order:v.order.slice(),turn:v.p,target:v.target,owner:v.owner,passed:v.passed.slice(),log:[],trick:1}
}

// FIXED & UPGRADED Pro Playout Policy (v3.2):
// - Public card-counting boss awareness (knows exact highest unplayed single/pair outside p's hand!)
// - Preserves natural bombs, intact straight flushes, AND intact straights/tubes/steel plates!
// - Prefers clean non-bomb follows over burning bombs/rockets, feeds low partner, blocks 1-2 card next enemy!
function proPlayout(s){
 const p=s.turn, h=s.hands[p], L=s.L
 const mate=partner(p), next=(p+1)%4, ally=s.owner===mate&&!!s.target
 const moves=generate(h,L,s.target)
 if(!moves.length)return null

 const mateN=s.hands[mate].length, nextN=s.hands[next].length
 const ownerN=s.owner!=null?s.hands[s.owner].length:27
 const lastDef=!!s.target&&!ally&&(s.owner===next||mateN===0||s.passed.includes(mate))

 // Free pass when partner owns & next enemy is finished (unless instant win!)
 if(ally&&nextN===0){
  for(let i=0;i<moves.length;i++)if(moves[i].ids.length===h.length)return moves[i]
  return null
 }

 const cnt=counts(h,L)
 // Public card counting: compute highest unplayed single & pair outside p's hand (100% public info!)
 const outCnt=new Uint8Array(17)
 let outWild=0
 for(let seat=0;seat<4;seat++){
  if(seat===p)continue
  const sh=s.hands[seat]
  for(let j=0;j<sh.length;j++){
   const c=sh[j]
   if(wild(c,L))outWild++
   else outCnt[rank(c)]++
  }
 }
 let topOutSingle=0, topOutPair=0
 for(let r=2;r<=16;r++){
  const pw=power(r,L)
  if(outCnt[r]+(r===L?outWild:0)>=1&&pw>topOutSingle)topOutSingle=pw
  if(outCnt[r]+(r<=14?outWild:0)>=2&&pw>topOutPair)topOutPair=pw
 }

 // Mark ranks participating in natural straights (5 in a row), tubes (3 pairs), or steel plates (2 triples)
 const seqMask=new Uint8Array(17)
 for(let start=1;start<=10;start++){
  let ok=true
  for(let j=0;j<5;j++){const r=(start+j===1?14:start+j);if(cnt[r]<1||cnt[r]>=4){ok=false;break}}
  if(ok)for(let j=0;j<5;j++)seqMask[start+j===1?14:start+j]|=1
 }
 for(let start=1;start<=12;start++){
  let ok=true
  for(let j=0;j<3;j++){const r=(start+j===1?14:start+j);if(cnt[r]<2||cnt[r]>=4){ok=false;break}}
  if(ok)for(let j=0;j<3;j++)seqMask[start+j===1?14:start+j]|=2
 }
 for(let start=1;start<=13;start++){
  const r0=start===1?14:start, r1=start+1
  if(cnt[r0]===3&&cnt[r1]===3){seqMask[r0]|=4;seqMask[r1]|=4}
 }

 let flushMask=null, hasNonBombFollow=false
 for(let i=0;i<moves.length;i++){
  const m=moves[i]
  if(m.ids.length===h.length)return m // Instant win!
  if(!isBomb(m))hasNonBombFollow=true
  if(m.type==='flush'&&!m.as.length){
   if(!flushMask)flushMask=new Set()
   for(let j=0;j<m.ids.length;j++)flushMask.add(m.ids[j])
  }
 }
 const enemyTookFirst=s.order.length>0&&s.order[0]%2!==p%2
 const mateTookFirst=s.order.length>0&&s.order[0]===mate

 let best=null
 let top=ally?(mateN<=5||s.target.value>=11||isBomb(s.target)||s.target.ids.length>=5?36:18):(lastDef?-6:-1)
 if(s.target&&!ally){
  if(ownerN===0)top-=s.hands[partner(s.owner)].length<=6?25:12
  else if(ownerN===1)top-=35
  else if(ownerN===2)top-=27
  else if(ownerN<=5)top-=14
  if(enemyTookFirst&&Math.min(nextN||99,s.hands[(p+3)%4].length||99)<=5)top-=13
 }

 for(let i=0;i<moves.length;i++){
  const m=moves[i], n=m.ids.length
  const big=isBomb(m)
  let sc=big?(4-m.tier*2.6-m.value*0.22):(n*(s.target?3.2:4.3)-m.value*(s.target?0.44:0.62))
  const isBoss=(m.type==='single'&&m.value>=topOutSingle)||(m.type==='pair'&&m.value>=topOutPair)

  if(!big){
   let brk=0
   for(let j=0;j<n;j++){
    const id=m.ids[j]
    if(wild(id,L)){sc-=7.5;continue}
    const r=rank(id)
    if(cnt[r]>=4)brk+=24
    if(flushMask&&flushMask.has(id))brk+=22
    // Avoid breaking intact straights/tubes/steel plates with tiny singles/pairs!
    if(n<=2&&(seqMask[r]&1)&&cnt[r]===1)brk+=4.2
    else if(n<=2&&(seqMask[r]&2)&&cnt[r]===2)brk+=4.5
    else if(n<=3&&(seqMask[r]&4)&&cnt[r]===3)brk+=5.0
   }
   sc-=brk
   if(n===1&&!wild(m.ids[0],L)){
    const c=cnt[rank(m.ids[0])]
    if(c===2)sc-=5.5
    else if(c===3)sc-=6.5
   }else if(n===2&&m.type==='pair'&&cnt[m.main]===3)sc-=5
   if(m.type==='boat'&&power(m.extra,L)>=14)sc-=6.5
  }

  // 2-move finish awareness with EXACT public boss recognition!
  if(h.length-n<=7&&identify(left(h,m),L).length){
   sc+=32+(big?28:isBoss?26:m.value>=15?18:m.value*0.5)
  }

  if(!s.target){
   if(big)sc-=28
   else{
    if(n>=5)sc+=7.2
    if(isBoss&&h.length>=6)sc-=6.2 // Hold public boss cards as lead-recovery controls!
    else if(m.value>=15&&h.length>=6)sc-=5.5
    if(nextN===1&&n===1)sc+=isBoss?16:m.value>=15?13:(m.value*1.8-25)
    else if(nextN===2&&n===2)sc+=isBoss?10:m.value>=14?6.5:(m.value*1.35-19)
    else if(nextN<=2&&n>nextN)sc+=6.5
    if(mateN===1&&n===1&&m.value<=11)sc+=nextN===0?38:16
    if(mateN===2&&n===2&&m.value<=11)sc+=nextN===0?32:12
   }
  }else if(ally){
   if(big)sc-=72
   if(nextN<=2&&n===nextN&&s.target.value<11&&m.value>=13)sc+=19
  }else{
   if(big){
    const critEnemy=ownerN<=2||(ownerN===0&&s.hands[partner(s.owner)].length<=5)||(enemyTookFirst&&ownerN<=4)
    const modEnemy=(ownerN<=4&&lastDef)||(mateTookFirst&&h.length<=7)
    if(hasNonBombFollow&&!critEnemy)sc-=24
    else if(critEnemy)sc+=18
    else if(modEnemy)sc+=4
    else sc-=22
    if(m.type==='rocket')sc-=10
   }else{
    if(nextN===1&&n===1)sc+=isBoss?14:m.value>=14?10:-12
    if(m.value>=16&&s.target.value<=10&&ownerN>=6&&nextN>=3)sc-=6.5
   }
  }

  if((best===null&&!s.target)||sc>top){top=sc;best=m}
 }
 return best
}

function terminalValue(s,team){
 const r=s.result
 // True Guandan match-equity scoring: exact Level-A clutch + real level gain + double-tribute bonus!
 let val
 if(r.won){
  val=8.5
 }else if(s.L===14&&s.levels[r.team]===14&&r.place===4){
  // Failed to pass A (1st + 4th on A): tiny value, still stays on A with single tribute
  val=0.45
 }else{
  // Real gain (capped at A) + tribute/banker advantage (double-up gives 2 tributes next round!)
  val=0.65+r.gain*0.85+(r.double?1.15:0.25)
 }
 return r.team===team?val:-val
}

function endgameMinimax(s,myTeam,depth,alpha,beta,nodes){
 if(s.phase==='done')return terminalValue(s,myTeam)
 if(depth<=0||nodes.n<=0){
  const sim={
   phase:'play',hands:s.hands.map(x=>x.slice()),L:s.L,levels:s.levels,
   order:s.order.slice(),turn:s.turn,target:s.target,owner:s.owner,
   passed:s.passed.slice(),log:[],trick:1
  }
  let g=0
  while(sim.phase==='play'&&++g<80)G.act(sim,proPlayout(sim))
  return sim.phase==='done'?terminalValue(sim,myTeam):0
 }
 nodes.n--
 const p=s.turn, h=s.hands[p], L=s.L, maxNode=p%2===myTeam
 let moves=generate(h,L,s.target)
 for(let i=0;i<moves.length;i++){
  if(moves[i].ids.length===h.length){
   const sim={
    phase:'play',hands:s.hands.map(x=>x.slice()),L:s.L,levels:s.levels,
    order:s.order.slice(),turn:s.turn,target:s.target,owner:s.owner,
    passed:s.passed.slice(),log:[],trick:1
   }
   G.act(sim,moves[i])
   return endgameMinimax(sim,myTeam,depth-1,alpha,beta,nodes)
  }
 }
 // CRITICAL FIX: Keep BOTH highest (boss/blocker!) AND lowest (feeder/cheap!) moves of each shape + smallest & largest bomb!
 if(moves.length>7){
  const kept=[], byType=new Map()
  for(let i=0;i<moves.length;i++){
   const m=moves[i], t=isBomb(m)?'bomb':m.type
   let g=byType.get(t)
   if(!g){g=[];byType.set(t,g)}
   g.push(m)
  }
  // Multi-card shapes first (best move), then highest & lowest of pair/single, then smallest & largest bomb!
  for(const [t,arr] of byType.entries()){
   arr.sort((a,b)=>a.tier-b.tier||a.value-b.value)
   if(t==='bomb'){
    kept.push(arr[0])
    if(arr.length>1)kept.push(arr[arr.length-1])
   }else{
    kept.push(arr[arr.length-1]) // Highest / Boss / Blocker!
    if(arr.length>1)kept.push(arr[0]) // Lowest / Cheap shed / Feeder!
   }
  }
  // Prioritize multi-card sheds & high moves first for better alpha-beta cutoffs
  kept.sort((a,b)=>b.ids.length-a.ids.length||b.value-a.value)
  moves=kept.slice(0,8)
 }
 const actions=s.target?[...moves,null]:moves
 let best=maxNode?-1e9:1e9
 for(let i=0;i<actions.length;i++){
  const sim={
   phase:'play',hands:s.hands.map(x=>x.slice()),L:s.L,levels:s.levels,
   order:s.order.slice(),turn:s.turn,target:s.target,owner:s.owner,
   passed:s.passed.slice(),log:[],trick:1
  }
  G.act(sim,actions[i])
  const val=endgameMinimax(sim,myTeam,depth-1,alpha,beta,nodes)
  if(maxNode){
   if(val>best)best=val
   if(best>alpha)alpha=best
   if(beta<=alpha)break
  }else{
   if(val<best)best=val
   if(best<beta)beta=best
   if(beta<=alpha)break
  }
 }
 return best
}

function selectCandidates(opts,maxPicks,margin){
 const topPrior=opts[0].score
 const picks=[], seenTypes=new Set()
 for(let i=0;i<opts.length&&picks.length<3;i++){
  if(i===0||opts[i].score>=topPrior-margin){
   picks.push(opts[i])
   seenTypes.add(opts[i].m?opts[i].m.type:'pass')
  }
 }
 const pass=opts.find(x=>!x.m)
 if(pass&&!picks.includes(pass)&&pass.score>=topPrior-(margin+8)){
  picks.push(pass); seenTypes.add('pass')
 }
 const bomb=opts.find(x=>x.m&&isBomb(x.m))
 if(bomb&&!picks.includes(bomb)&&bomb.score>=topPrior-(margin+12)){
  picks.push(bomb); seenTypes.add(bomb.m.type)
 }
 for(let i=0;i<opts.length&&picks.length<maxPicks;i++){
  const x=opts[i]
  if(picks.includes(x)||x.score<topPrior-margin)continue
  const t=x.m?x.m.type:'pass'
  if(!seenTypes.has(t)){picks.push(x);seenTypes.add(t)}
 }
 for(let i=0;i<opts.length&&picks.length<Math.min(5,maxPicks);i++){
  if(!picks.includes(opts[i])&&opts[i].score>=topPrior-margin*0.75)picks.push(opts[i])
 }
 return picks
}

function runTrials(v,ctx,rng,picks,trials,exactMode,deadline,nodeCap=340,depthCap=12){
 const myTeam=v.p%2
 for(let t=0;t<trials;t++){
  if(t>=4&&deadline&&performance.now()>deadline)break
  const sample=sampleWorld(v,ctx,rng)
  for(let k=0;k<picks.length;k++){
   const a=picks[k]
   const sim={
    phase:'play',
    hands:sample.hands.map(x=>x.slice()),
    L:sample.L,levels:sample.levels,
    order:sample.order.slice(),turn:sample.turn,
    target:sample.target,owner:sample.owner,
    passed:sample.passed.slice(),log:[],trick:1
   }
   G.act(sim,a.m)
   if(exactMode){
    const nodes={n:nodeCap}
    a.rollSum+=endgameMinimax(sim,myTeam,depthCap,-100,100,nodes)
   }else{
    let guard=0
    while(sim.phase==='play'&&++guard<220)G.act(sim,proPlayout(sim))
    a.rollSum+=sim.phase==='done'?terminalValue(sim,myTeam):0
   }
   a.trials++
  }
 }
}

function search(v,opts,ctx,rng,stage1Trials,stage2Trials,useExact=false,budgetMs=120,nodeCap=340,depthCap=12){
 if(opts.length<2||opts[0].score>=1850)return
 const margin=ctx.totalLeft<=30?26:21
 const picks=selectCandidates(opts,ctx.totalLeft<=38?8:7,margin)
 if(picks.length<2)return

 const deadline=0
 const topPrior=opts[0].score
 for(let i=0;i<picks.length;i++){picks[i].rollSum=0;picks[i].trials=0;picks[i].prior=picks[i].score}
 const activeCnt=seats.filter(i=>v.sizes[i]>0).length
 const exactMode=useExact&&(ctx.totalLeft<=20||(activeCnt<=2&&ctx.totalLeft<=26))

 const rollWeight=exactMode?21:ctx.totalLeft<=28?14.5:ctx.totalLeft<=44?10.5:7.2
 const priorWeight=exactMode?0.26:ctx.totalLeft<=28?0.48:ctx.totalLeft<=44?0.64:0.80

 runTrials(v,ctx,rng,picks,stage1Trials,exactMode,deadline,nodeCap,depthCap)
 for(let i=0;i<picks.length;i++){
  const a=picks[i]
  const relPrior=Math.max(-36,a.prior-topPrior)
  a.score=relPrior*priorWeight+(a.trials?a.rollSum/a.trials:0)*rollWeight
 }
 picks.sort((a,b)=>b.score-a.score)

 if(stage2Trials>0&&picks.length>=2&&(!deadline||performance.now()<deadline)){
  const finalists=picks.slice(0,Math.min(3,picks.length))
  runTrials(v,ctx,rng,finalists,stage2Trials,exactMode,deadline,nodeCap,depthCap)
  for(let i=0;i<finalists.length;i++){
   const a=finalists[i]
   const relPrior=Math.max(-36,a.prior-topPrior)
   a.score=relPrior*priorWeight+(a.trials?a.rollSum/a.trials:0)*rollWeight
  }
 }

 const pickSet=new Set(picks)
 for(let i=0;i<opts.length;i++)if(!pickSet.has(opts[i]))opts[i].score=-2000
 opts.sort((a,b)=>b.score-a.score)
}

function choose(v,skill=5,rng=Math.random){
 if(skill>=4&&H&&H.isReady&&H.isReady())return H.choose(v,skill,rng)
 const {ranked:opts,ctx}=ranked(v,skill)
 if(!opts.length)return null
 if(opts.length===1||opts[0].score>=1850)return opts[0].m

 const activeCnt=seats.filter(i=>v.sizes[i]>0).length
 if(skill>=4){
  // 宗师 (Grandmaster): Concentrates deep compute where signal is highest — deep Alpha-Beta endgame
  // + 60-trial sequential-halving CRN in mid-endgame + razor-close opening verification!
  if(ctx.totalLeft<=20||(activeCnt<=2&&ctx.totalLeft<=26)){
   search(v,opts,ctx,rng,24,34,true,200,500,14)
  }else if(ctx.totalLeft<=44){
   search(v,opts,ctx,rng,22,36,false,165)
  }else if(ctx.totalLeft<=62){
   const close=opts.length>=2&&(opts[0].score-opts[1].score)<14
   const hasBombFork=opts.some(x=>x.m&&isBomb(x.m)&&x.score>=opts[0].score-24)
   if(close||hasBombFork)search(v,opts,ctx,rng,16,24,false,130)
  }else{
   const close=opts.length>=2&&(opts[0].score-opts[1].score)<8
   if(close)search(v,opts,ctx,rng,12,16,false,100)
  }
 }else if(skill===3){
  // 深算 (Master): Fast full-game sequential-halving CRN + Alpha-Beta endgame
  if(ctx.totalLeft<=18||(activeCnt<=2&&ctx.totalLeft<=24)){
   search(v,opts,ctx,rng,18,22,true,110,340,12)
  }else if(ctx.totalLeft<=42){
   search(v,opts,ctx,rng,18,28,false,105)
  }else if(ctx.totalLeft<=60){
   const close=opts.length>=2&&(opts[0].score-opts[1].score)<12
   if(close)search(v,opts,ctx,rng,12,18,false,85)
  }
 }else if(skill===2){
  if(ctx.totalLeft<=22)search(v,opts,ctx,rng,12,12,true,50,240,10)
  else if(ctx.totalLeft<=36&&(opts[0].score-opts[1].score)<12)search(v,opts,ctx,rng,10,10,false,45)
 }else if(skill===0&&opts.length>1&&opts[0].score<1000&&rng()<0.28){
  return opts[1].m
 }
 return opts[0].m
}

// ---------- Layer 6: Rich Review Explanations ----------
function explain(v,actual){
 const {ranked:opts,ctx}=ranked(v,2)
 const pick=opts[0], m=pick.m, w=pick.why||{}
 const same=shortKey(actual)===shortKey(m)
 const {mate,own,danger,h,enemyTookFirst,mateTookFirst}=ctx
 const av=actual?features(ctx,actual,true):{}
 const prefix=own?'搭档在上手':v.target?'对手出了'+describe(v.target):'你有领出权'
 let title,reason,risk,weight=1
 const foes=ctx.enemy.map(i=>['你','下家','对家','上家'][i]+'剩 '+v.sizes[i]+' 张').join('，')
 if(w.win){
  title='一手走完';reason='手里的 '+h.length+' 张可以合成'+describe(m)+'，直接出完即可锁定游数。';risk='拆开打会把下一次领牌的机会让给对手。';weight=2
 }else if(w.one&&w.safe){
  const nextMove=identify(left(h,m),v.L)[0]
  title='必胜锁局';reason=foes+'。按已出牌和剩余张数，对手已无法压住'+describe(m)+'。'+(v.sizes[mate]?'若搭档让行，':'')+'下轮再领'+describe(nextMove)+'即可稳走。';risk='该判断基于当前全部公开记牌信息。';weight=12
 }else if(w.chainWin){
  title='三手必胜连走';reason=foes+'。先出绝对大牌'+describe(m)+'锁死牌权，随后连续控牌即可直接出完。';risk='只需确认出牌顺序由强到弱，不给对手插手机会。';weight=12
 }else if(own&&!m){
  title='把牌权留给搭档';reason='林舟出了'+describe(v.target)+'，'+(v.sizes[mate]?'手里还有 '+v.sizes[mate]+' 张，让搭档继续控场。':'已经走完，其余人过牌后你就能借风领出。')
  risk=foes+'。留意下家是否能低成本接牌抢走牌权。';weight=actual?9:4
 }else if(!v.target&&v.sizes[mate]>0&&v.sizes[mate]<=2&&m&&m.ids.length===v.sizes[mate]){
  title='顺势送搭档走牌';reason='搭档仅剩 '+v.sizes[mate]+' 张，领出'+describe(m)+'能给搭档创造直接出完的机会。'
  risk=foes+'。注意观察下家是否会用大牌顶死搭档。';weight=9
 }else if(av.breakBomb||av.spend&&!w.spend){
  title=av.breakBomb?'保住炸弹与同花顺':'红桃级牌可以再等等'
  reason='这手'+describe(actual)+(av.breakBomb?'拆动了完整的炸弹或同花顺。':'提前消耗了红桃'+face(v.L)+'。')+'建议改打'+describe(m)+'，把强牌留在关键抢权时刻。'
  risk=foes+'。若对手濒临走完，提前拆牌或用配牌封堵则另当别论。';weight=8
 }else if(w.one){
  title='给最后一手留出路';reason='打出'+describe(m)+'后，余牌正好是'+describe(identify(left(h,m),v.L)[0])+'，再拿到一次牌权就能出完。';risk='要评估能否重新拿回牌权。'+foes+'。';weight=7
 }else if(!m){
  title=opts.length===1?'这一手只能过':'保留牌权与结构'
  reason=opts.length===1?'当前没有能压过'+describe(v.target)+'的合法牌型。':'强接这手需要拆牌或过早交炸，先过牌保留控制力更划算。'
  risk=foes+'。若对方剩牌不多，需要更果断地争回牌权。';weight=opts.length===1?0:5
 }else if(danger<=2||isBomb(m)||enemyTookFirst||mateTookFirst){
  title=enemyTookFirst?'严防对手双上':mateTookFirst?'乘胜冲击双上':'看紧残局剩牌'
  reason=foes+'。'+describe(m)+(isBomb(m)?'果断抢回领出权，打断对手节奏。':'能压制对手并改变接牌门槛。')+'打完自己剩 '+(h.length-m.ids.length)+' 张。'
  risk='残局阶段每张牌权都极其关键，注意结合已出大牌判断对手暗炸。';weight=8
 }else{
  title='减少总手数，保留控制牌'
  reason=prefix+'。打出'+describe(m)+'可一次消化 '+m.ids.length+' 张，'+(w.split?'虽略有拆牌但整体更顺。':'同时保留大牌与炸弹结构，余下 '+(h.length-m.ids.length)+' 张。')
  risk=foes+'。理清顺子、钢板与三带对的组合，尽量先出难走的中小牌型。';weight=same?1:3
 }
 return {title,reason,risk,same,m,weight,proof:!!(w.win||w.safe&&w.one||w.chainWin||opts.length===1&&!m)}
}

return {
 choose,
 gift:(h,L,ids)=>H&&H.isReady&&H.isReady()?H.gift(h,L,ids):gift(h,L,ids),
 ranked:(v,skill=5)=>skill>=4&&H&&H.isReady&&H.isReady()?H.ranked(v,skill):ranked(v,skill),
 explain:(v,actual)=>H&&H.isReady&&H.isReady()?H.explain(v,actual):explain(v,actual),
 decompose
}
})(
 GD,
 null
)


;

export { GD, GDFeat, GDNet, GDHyper, Coach };
