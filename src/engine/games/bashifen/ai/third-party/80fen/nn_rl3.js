/* 80分 策略网络引擎 nn-rl3(权重 ai3/out/rl4p/ckpt/c0807,迭代 807,自对弈 3300150 局)(出牌 + 亮主 + 扣底三个网络,14.7 MB)。
 * 由 engines/build-nn.js 生成,不要手改。权重在同目录 nn-rl3.f32,首次加载约 15 MB。收官搜索的读牌网络权重在 nn-rl3-bel.f32(约 4 MB)。 */
export function createNnRl3Engine(triBuf, belBuf, baseEngine, defaultEgMode){
'use strict';
  if (defaultEgMode === undefined) defaultEgMode = 0;
// ---- 极小的 CommonJS 垫片:ai3 下的模块原样打进来;fs / path 只有 Net.load 用,浏览器里不走它 ----
var __defs={}, __mods={};
function __req(n){
  n=String(n).replace(/^\.\//,'').replace(/\.js$/,'');
  if(n==='fs'||n==='path') return {};
  var m=__mods[n]; if(m) return m.exports;
  if(!__defs[n]) throw new Error('nn 引擎:缺模块 '+n);
  m=__mods[n]={exports:{}}; __defs[n](m,m.exports,__req); return m.exports;
}
__defs["kernel"]=function(module,exports,require){
/* ai3/kernel.js —— 「80分 / 升级」上海规则的打牌阶段快速内核。
 * 纯 JS、无依赖、TypedArray。规则以 80fen-test.html 889~1162 行为准,
 * 与现引擎逐位一致由 ai3/difftest.js 保证。表示法与口径见 ai3/README.md。
 *
 * 牌种 t=0..53:suitIdx*13+(rank-2),花色序 S,H,D,C;52 小王,53 大王。
 * 手牌 = 54 长计数数组(0..2)。候选 = 扁平缓冲 [len,t1..tlen,len,...](牌种升序),
 * 候选起点写进 K80.pos[i]。模块内用了全局 scratch,非可重入(单线程顺序调用即可)。
 */
(function(root, factory){
  if(typeof module==='object' && module.exports) module.exports=factory();
  else root.K80=factory();
})(typeof self!=='undefined'?self:this, function(){
'use strict';

/* ================= 主牌表 ================= */
const TB=new Array(65).fill(null);
function tbl(ts,tr){
  const k=ts*13+tr-2; let T=TB[k];
  if(!T) T=TB[k]=buildTbl(ts,tr);
  return T;
}
function buildTbl(ts,tr){
  const eff=new Uint8Array(54), ord=new Uint8Array(54), pts=new Uint8Array(54);
  for(let t=0;t<54;t++){
    if(t>=52){ eff[t]=4; ord[t]=t===52?14:15; continue; }
    const s=(t/13)|0, r=t%13+2;
    pts[t]=r===5?5:(r===10||r===13)?10:0;
    if(r===tr){ eff[t]=4; ord[t]=(ts===4||s===ts)?13:12; }
    else{
      ord[t]=r-2-(r>tr?1:0);
      eff[t]=s===ts?4:s;
    }
  }
  const sl=[],slT=[],sn=new Uint8Array(5);
  for(let s=0;s<5;s++){
    const L=[]; for(let t=0;t<54;t++) if(eff[t]===s) L.push(t);
    slT.push(Uint8Array.from(L));
    L.sort((a,b)=>ord[a]-ord[b]||a-b);
    sl.push(Uint8Array.from(L)); sn[s]=L.length;
  }
  return {ts,tr,eff,ord,pts,sl,slT,sn};
}
const PTS=tbl(4,2).pts;           // 分值与主无关

/* ================= 状态 ================= */
function newState(){
  return {
    hand:new Uint8Array(216), hn:new Uint8Array(4), kitty:new Uint8Array(54),
    tbl:tbl(4,2), ts:4, tr:2, declarer:0, leader:0, cur:0, nPlays:0,
    trickSeat:new Uint8Array(4), trickLen:new Uint8Array(4), trickBuf:new Uint8Array(128),
    defPts:0, tricks:0, lastLeadSize:1, lastWinner:0, kittyPts:0, trickPts:0,
    leadSuit:0, leadN:0, leadKind:0, leadLen:0, leadNeed:0, leadTop:0, leadNRuns:0,
    leadRuns:new Uint8Array(16),
    log:new Uint8Array(512), logLen:0,
    res:{total:0,mult:0,kittyPts:0,defendersWin:false,ups:0,declarerWins:false}
  };
}
function setTrump(st,ts,tr){ st.ts=ts; st.tr=tr; st.tbl=tbl(ts,tr); }
function copy(d,s){
  d.hand.set(s.hand); d.hn.set(s.hn); d.kitty.set(s.kitty);
  d.tbl=s.tbl; d.ts=s.ts; d.tr=s.tr; d.declarer=s.declarer; d.leader=s.leader; d.cur=s.cur; d.nPlays=s.nPlays;
  d.trickSeat.set(s.trickSeat); d.trickLen.set(s.trickLen); d.trickBuf.set(s.trickBuf);
  d.defPts=s.defPts; d.tricks=s.tricks; d.lastLeadSize=s.lastLeadSize; d.lastWinner=s.lastWinner;
  d.kittyPts=s.kittyPts; d.trickPts=s.trickPts;
  d.leadSuit=s.leadSuit; d.leadN=s.leadN; d.leadKind=s.leadKind; d.leadLen=s.leadLen;
  d.leadNeed=s.leadNeed; d.leadTop=s.leadTop; d.leadNRuns=s.leadNRuns; d.leadRuns.set(s.leadRuns);
  d.log.set(s.log); d.logLen=s.logLen;
  return d;
}
/* hands:4 个牌种数组;kitty:被埋的 8 张牌种数组 */
function reset(st,hands,kitty,ts,tr,declarer){
  setTrump(st,ts,tr); st.declarer=declarer; st.leader=declarer; st.cur=declarer; st.nPlays=0;
  st.hand.fill(0); st.kitty.fill(0); st.kittyPts=0;
  for(let p=0;p<4;p++){ const h=hands[p]; st.hn[p]=h.length; for(let i=0;i<h.length;i++) st.hand[p*54+h[i]]++; }
  for(let i=0;i<kitty.length;i++){ st.kitty[kitty[i]]++; st.kittyPts+=PTS[kitty[i]]; }
  st.defPts=0; st.tricks=0; st.lastLeadSize=1; st.lastWinner=declarer; st.trickPts=0;
  st.leadSuit=0; st.leadN=0; st.leadKind=0; st.leadLen=0; st.leadNeed=0; st.leadTop=0; st.leadNRuns=0;
  st.logLen=0;
  return st;
}
function makeRng(seed){ let a=seed>>>0; return function(){ a|=0; a=(a+0x6D2B79F5)|0;
  let t=Math.imul(a^(a>>>15),1|a); t=(t+Math.imul(t^(t>>>7),61|t))^t;
  return ((t^(t>>>14))>>>0)/4294967296; }; }

const DECK=new Uint8Array(108), HB=[[],[],[],[]];
/* mode 0:正常洗牌;1:按「对子单元」洗牌(手里对子 / 拖拉机多,压测用);
 * 2:同 1,且把级牌四门 + 主花色级牌邻张 + 王放到最前(同序号多对、分层压测)。 */
function dealRandom(st,rng,ts,tr,declarer,mode){
  if(ts===undefined) ts=(rng()*5)|0;
  if(tr===undefined) tr=2+((rng()*13)|0);
  if(declarer===undefined) declarer=(rng()*4)|0;
  if(!mode){
    for(let i=0;i<108;i++) DECK[i]=i%54;
    for(let i=107;i>0;i--){ const j=(rng()*(i+1))|0; const x=DECK[i]; DECK[i]=DECK[j]; DECK[j]=x; }
  } else {
    const U=UNITS; for(let i=0;i<54;i++) U[i]=i;
    let front=0;
    if(mode===2){
      const want=[]; for(let s=0;s<4;s++) want.push(s*13+tr-2);
      if(ts<4){ if(tr>2) want.push(ts*13+tr-3); if(tr<14) want.push(ts*13+tr-1); }
      want.push(52,53);
      for(const t of want){ const j=U.indexOf(t,front); if(j>=0){ U[j]=U[front]; U[front]=t; front++; } }
    }
    for(let i=53;i>front;i--){ const j=front+((rng()*(i-front+1))|0); const x=U[i]; U[i]=U[j]; U[j]=x; }
    for(let i=0;i<54;i++){ DECK[2*i]=U[i]; DECK[2*i+1]=U[i]; }
  }
  const seats=[declarer,(declarer+1)&3,(declarer+2)&3,(declarer+3)&3];
  for(let i=0;i<4;i++){ const h=HB[seats[i]]; h.length=0; for(let k=0;k<25;k++) h.push(DECK[i*25+k]); }
  const dh=HB[declarer]; for(let k=100;k<108;k++) dh.push(DECK[k]);
  for(let i=32;i>24;i--){ const j=(rng()*(i+1))|0; const x=dh[i]; dh[i]=dh[j]; dh[j]=x; }
  const kit=dh.splice(25,8);
  return reset(st,HB,kit,ts,tr,declarer);
}
const UNITS=new Uint8Array(54);

/* ================= 分解 ================= */
const PC=new Uint8Array(16), PT=new Uint8Array(64), SG=new Uint8Array(32);
const SC=new Uint8Array(54), SC2=new Uint8Array(54);
function mkDec(){ return {nc:0,ncards:0,kind:new Uint8Array(40),len:new Uint8Array(40),top:new Uint8Array(40),
  off:new Uint8Array(40),cn:new Uint8Array(40),cards:new Uint8Array(64)}; }
const DEC=mkDec(), DEC2=mkDec(), DEC3=mkDec();
/* 把计数数组 a[b..b+54) 里有效花色 s 的牌分解成组件。分层语义同现引擎:
 * 同序号的第 i 对(牌种升序)落第 i 层,逐层扫连对。组件顺序:第 0 层(序号升序)、第 1 层…、再单张。
 * kind:0 单 1 对 2 拖拉机;len=对数;top=ordIdx;cards 为牌种(对子写两次)。 */
function decomp(a,b,s,T,D){
  const sl=T.sl[s], n=T.sn[s], ord=T.ord;
  PC.fill(0);
  let ns=0, maxL=0;
  for(let i=0;i<n;i++){
    const t=sl[i], c=a[b+t];
    if(c===2){ const o=ord[t], L=PC[o]++; PT[L*16+o]=t; if(L+1>maxL) maxL=L+1; }
    else if(c===1) SG[ns++]=t;
  }
  let nc=0, cp=0;
  for(let L=0;L<maxL;L++){
    let o=0;
    while(o<16){
      if(PC[o]>L){
        let e=o; while(e+1<16 && PC[e+1]>L) e++;
        const len=e-o+1;
        D.kind[nc]=len>1?2:1; D.len[nc]=len; D.top[nc]=e; D.off[nc]=cp; D.cn[nc]=2*len;
        for(let q=o;q<=e;q++){ const t=PT[L*16+q]; D.cards[cp++]=t; D.cards[cp++]=t; }
        nc++; o=e+1;
      } else o++;
    }
  }
  for(let i=0;i<ns;i++){ const t=SG[i];
    D.kind[nc]=0; D.len[nc]=1; D.top[nc]=ord[t]; D.off[nc]=cp; D.cn[nc]=1; D.cards[cp++]=t; nc++; }
  D.nc=nc; D.ncards=cp;
}
/* 有效花色 s 里最长拖拉机(对数),0 = 没有 */
function maxTractor(a,b,s,T){
  const sl=T.sl[s], n=T.sn[s], ord=T.ord;
  PC.fill(0); let maxL=0;
  for(let i=0;i<n;i++){ const t=sl[i]; if(a[b+t]===2){ const L=++PC[ord[t]]; if(L>maxL) maxL=L; } }
  let best=0;
  for(let L=0;L<maxL;L++){
    let run=0;
    for(let o=0;o<16;o++){ if(PC[o]>L){ run++; if(run>1&&run>best) best=run; } else run=0; }
  }
  return best;
}
/* 一串牌(a[off..off+n))的连对段长度,降序写进 out;返回段数。 */
const RUNTMP=new Uint8Array(16);
function runsOf(a,off,n,T,out){
  if(n===1) return 0;
  if(n===2) { if(a[off]===a[off+1]){ out[0]=1; return 1; } return 0; }
  const ord=T.ord; PC.fill(0); let maxL=0;
  for(let i=0;i<n;i++) SC[a[off+i]]++;
  for(let i=0;i<n;i++){ const t=a[off+i]; if(SC[t]===2){ SC[t]=0; const L=++PC[ord[t]]; if(L>maxL) maxL=L; } }
  for(let i=0;i<n;i++) SC[a[off+i]]=0;
  let nr=0;
  for(let L=0;L<maxL;L++){
    let run=0;
    for(let o=0;o<16;o++){
      if(PC[o]>L) run++;
      else if(run){ out[nr++]=run; run=0; }
    }
    if(run) out[nr++]=run;
  }
  // 降序(段数很少,插入排序)
  for(let i=1;i<nr;i++){ const v=out[i]; let j=i-1; while(j>=0&&out[j]<v){ out[j+1]=out[j]; j--; } out[j+1]=v; }
  return nr;
}

/* 设置领出描述(来自实际领出的牌)。要求同一有效花色。 */
function describeLead(st,a,off,n){
  const T=st.tbl, ord=T.ord;
  st.leadN=n; st.leadSuit=T.eff[a[off]];
  let top=0; for(let i=0;i<n;i++){ const o=ord[a[off+i]]; if(o>top) top=o; }
  st.leadTop=top;
  const nr=runsOf(a,off,n,T,st.leadRuns);
  st.leadNRuns=nr;
  let need=0; for(let i=0;i<nr;i++) need+=st.leadRuns[i];
  st.leadNeed=need;
  const ncomp=nr+(n-2*need);
  if(ncomp>=2){ st.leadKind=3; st.leadLen=0; }
  else if(n===1){ st.leadKind=0; st.leadLen=0; }
  else if(need===1){ st.leadKind=1; st.leadLen=0; }
  else { st.leadKind=2; st.leadLen=need; }
}

/* ================= 甩牌校验 ================= */
const SM_MAX=new Int8Array(4), SM_PAIR=new Int8Array(4), SM_TR=new Int8Array(64), SPC=new Uint8Array(16);
/* 座位 p 在有效花色 s 里:最大牌序 / 最大对序 / 各长度 (>=L) 拖拉机的最大 top */
function summ(st,p,s){ TBL_CUR=st.tbl; summA(st.hand,p*54,p,s); }
function summA(h,b,p,s){
  const T=TBL_CUR, sl=T.sl[s], n=T.sn[s], ord=T.ord;
  let mx=-1, mp=-1, maxL=0; SPC.fill(0);
  for(let i=0;i<n;i++){ const t=sl[i], c=h[b+t];
    if(c){ const o=ord[t]; if(o>mx) mx=o;
      if(c===2){ if(o>mp) mp=o; const L=++SPC[o]; if(L>maxL) maxL=L; } } }
  SM_MAX[p]=mx; SM_PAIR[p]=mp;
  const q=p*16; for(let l=0;l<16;l++) SM_TR[q+l]=-1;
  for(let L=0;L<maxL;L++){
    let run=0;
    for(let o=0;o<16;o++){
      if(SPC[o]>L){ run++; for(let l=2;l<=run;l++) if(o>SM_TR[q+l]) SM_TR[q+l]=o; } else run=0;
    }
  }
}
let TBL_CUR=null;

/* 座位 seat 的视角:没见过的牌(108 − 自己手牌 − 已打出 − 自己是庄时的底)与各家各有效花色的「已知断门」。
 * 断门 = 该门被领出时,这家出的该门牌数不足张数(只能是出完了)。outUnseen: Uint8Array(54);outVoid: Uint8Array(20)(座位*5+有效花色)。
 * 只读自己的手牌、出牌日志和(庄家的)底,不读别家手牌。 */
function viewInfo(st,seat,outUnseen,outVoid){
  const T=st.tbl, eff=T.eff, h=st.hand, b=seat*54, lg=st.log;
  for(let t=0;t<54;t++) outUnseen[t]=2-h[b+t]-(seat===st.declarer?st.kitty[t]:0);
  outVoid.fill(0);
  let p=0, i=0, ls=0;
  while(p<st.logLen){
    const sd=lg[p], n=lg[p+1];
    for(let k=0;k<n;k++) outUnseen[lg[p+2+k]]--;
    if((i&3)===0) ls=eff[lg[p+2]];
    else { let c=0; for(let k=0;k<n;k++) if(eff[lg[p+2+k]]===ls) c++; if(c<n) outVoid[sd*5+ls]=1; }
    p+=2+n; i++;
  }
}
const VU=new Uint8Array(54), VV=new Uint8Array(20), VPH=new Uint8Array(54);
/* 甩牌模式 2:假想对手 = 该门全部没见过的牌;另三家都已知断这门则没有对手 */
function summPhantom(st,seat,s){
  const T=st.tbl; TBL_CUR=T;
  let opp=false;
  for(let p=0;p<4;p++) if(p!==seat && !VV[p*5+s]) opp=true;
  const ph=(seat+1)&3;
  for(let p=0;p<4;p++){ if(p===seat) continue;
    if(p===ph && opp){ summA(VPH,0,p,s); }
    else { SM_MAX[p]=-1; SM_PAIR[p]=-1; for(let l=0;l<16;l++) SM_TR[p*16+l]=-1; }
  }
}
function beaten(kind,len,top,seat){
  for(let p=0;p<4;p++){
    if(p===seat) continue;
    if(kind===0){ if(SM_MAX[p]>top) return true; }
    else if(kind===1){ if(SM_PAIR[p]>top) return true; }
    else if(SM_TR[p*16+len]>top) return true;
  }
  return false;
}
/* 对 DEC 里的甩牌做校验。需先 summ 过其他三家。返回 -1 = 通过,否则 = 被强制出的组件下标 */
function forcedComp(D,seat){
  let low=-1;
  for(let i=0;i<D.nc;i++){
    if(!beaten(D.kind[i],D.len[i],D.top[i],seat)) continue;
    if(low<0 || D.cn[i]<D.cn[low] || (D.cn[i]===D.cn[low] && D.top[i]<D.top[low])) low=i;
  }
  return low;
}

/* ================= 出牌推进 ================= */
function logPlay(st,seat,a,off,n){
  let p=st.logLen; st.log[p++]=seat; st.log[p++]=n;
  for(let i=0;i<n;i++) st.log[p++]=a[off+i];
  st.logLen=p;
}
function putPlay(st,seat,a,off,n){
  const h=st.hand, b=seat*54, i=st.nPlays, q=i*32;
  for(let k=0;k<n;k++){ const t=a[off+k]; h[b+t]--; st.trickBuf[q+k]=t; }
  st.hn[seat]-=n; st.trickSeat[i]=seat; st.trickLen[i]=n;
  logPlay(st,seat,a,off,n);
  st.nPlays=i+1;
}
const FB=new Uint8Array(32);
/* 领出。cards = buf[pos]=len,后接牌种。允许任意同一有效花色的非空牌集;
 * 多组件时走 checkThrow,不过改出 forced。返回 0=原样,1=被强制改出,-1=非法(不改状态) */
function playLead(st,buf,pos){
  const seat=st.cur, n=buf[pos], T=st.tbl, eff=T.eff, h=st.hand, b=seat*54;
  if(n<1||st.nPlays!==0) return -1;
  const s=eff[buf[pos+1]];
  for(let i=0;i<n;i++){ if(eff[buf[pos+1+i]]!==s) return -1; }
  for(let i=0;i<n;i++) SC[buf[pos+1+i]]++;
  let bad=false;
  for(let i=0;i<n;i++){ const t=buf[pos+1+i]; if(SC[t]>h[b+t]) bad=true; }
  let forced=0, a=buf, off=pos+1, m=n;
  if(!bad && n>=2){
    decomp(SC,0,s,T,DEC);
    if(DEC.nc>=2){
      for(let p=0;p<4;p++) if(p!==seat) summ(st,p,s);
      const f=forcedComp(DEC,seat);
      if(f>=0){ m=DEC.cn[f]; for(let i=0;i<m;i++) FB[i]=DEC.cards[DEC.off[f]+i]; a=FB; off=0; forced=1; }
    }
  }
  for(let i=0;i<n;i++) SC[buf[pos+1+i]]=0;
  if(bad) return -1;
  describeLead(st,a,off,m);
  putPlay(st,seat,a,off,m);
  st.cur=(seat+1)&3;
  return forced;
}
/* 领出,不做甩牌校验:原样放进去(a=buf, off=pos+1, m=buf[pos])。
 * 给「重放真实历史」用 —— 别家手牌是补出来的,真实历史里成功的甩牌对着补的牌 playLead 可能判不成立而改出。 */
function playLeadRaw(st,buf,pos){
  const seat=st.cur, m=buf[pos];
  describeLead(st,buf,pos+1,m);
  putPlay(st,seat,buf,pos+1,m);
  st.cur=(seat+1)&3;
  return 0;
}
function isLegalFollow(st,seat,buf,pos){
  const n=buf[pos], T=st.tbl, eff=T.eff, h=st.hand, b=seat*54, s=st.leadSuit;
  if(n!==st.leadN) return false;
  let ok=true, inS=0;
  for(let i=0;i<n;i++){ const t=buf[pos+1+i]; if(++SC[t]>h[b+t]) ok=false; if(eff[t]===s) inS++; }
  let res=false;
  if(ok){
    const sl=T.sl[s], sn=T.sn[s];
    let k=0, pairsS=0;
    for(let i=0;i<sn;i++){ const c=h[b+sl[i]]; k+=c; if(c===2) pairsS++; }
    if(inS===(n<k?n:k)){
      res=true;
      const need=st.leadNeed;
      if(need>0){
        const must=need<pairsS?need:pairsS;
        if(must>0){ let cp=0; for(let i=0;i<sn;i++) if(SC[sl[i]]===2) cp++; if(cp<must) res=false; }
      }
      if(res && st.leadKind===2){
        const m=maxTractor(h,b,s,T), L=st.leadLen;
        if(m>=2){
          const cm=maxTractor(SC,0,s,T);
          if(m>=L ? cm<L : cm<m) res=false;
        }
      }
    }
  }
  for(let i=0;i<n;i++) SC[buf[pos+1+i]]=0;
  return res;
}
/* 跟牌。不检查合法性(合法性请用 isLegalFollow / 枚举);超 4 家时结算一墩。返回 1=本墩已结算 */
function playFollow(st,buf,pos){
  const seat=st.cur;
  putPlay(st,seat,buf,pos+1,buf[pos]);
  if(st.nPlays===4){ resolveTrick(st); return 1; }
  st.cur=(seat+1)&3; return 0;
}
const CR=new Uint8Array(16), CAPA=new Uint8Array(16);
function fitR(i,nn,nc){
  if(i===nn) return true;
  const need=CRN[i];
  for(let j=0;j<nc;j++){
    if(CAPA[j]<need) continue;
    CAPA[j]-=need;
    if(fitR(i+1,nn,nc)) { CAPA[j]+=need; return true; }
    CAPA[j]+=need;
  }
  return false;
}
let CRN=null;
/* 结算 st 里已有的 4 手:赢家/分数。更新 leader/cur/defPts/... 并清空本墩。 */
function resolveTrick(st){
  const T=st.tbl, eff=T.eff, ord=T.ord, tb=st.trickBuf, n=st.leadN;
  let win=0, bestSuit=st.leadSuit, bestTop=st.leadTop, pts=0;
  const pt=T.pts;
  for(let k=0;k<n;k++) pts+=pt[tb[k]];
  const nr=st.leadNRuns;
  for(let i=1;i<4;i++){
    const q=i*32;
    if(st.trickLen[i]!==n) { continue; }
    const s=eff[tb[q]];
    let same=true, top=ord[tb[q]];
    for(let k=0;k<n;k++){ const t=tb[q+k]; pts+=pt[t]; if(eff[t]!==s) same=false; const o=ord[t]; if(o>top) top=o; }
    if(!same) continue;
    if(s!==bestSuit && s!==4) continue;
    if(nr>0){
      const cn=runsOf(tb,q,n,T,CR);
      for(let k=0;k<cn;k++) CAPA[k]=CR[k];
      CRN=st.leadRuns;
      if(!fitR(0,nr,cn)) continue;
    }
    if(s===bestSuit){ if(top>bestTop){ win=i; bestTop=top; } }
    else { win=i; bestSuit=4; bestTop=top; }
  }
  const w=st.trickSeat[win];
  st.trickPts=pts;
  if(((w^st.declarer)&1)===1) st.defPts+=pts;
  st.lastLeadSize=n; st.lastWinner=w; st.leader=w; st.cur=w; st.tricks++; st.nPlays=0;
  return w;
}
/* 假设当前座位把 buf[pos..](len,牌种…)跟在本墩已有的出牌后面,此刻本墩暂时最大的是谁(座位号)。不改状态
 * (只写本墩尚未使用的下一个槽)。要求 nPlays>=1 且领出描述已设;逻辑与 resolveTrick 一致,只是不要求 4 手到齐。 */
function peekWinner(st,buf,pos){
  const i0=st.nPlays, q0=i0*32, n0=buf[pos];
  for(let k=0;k<n0;k++) st.trickBuf[q0+k]=buf[pos+1+k];
  st.trickLen[i0]=n0; st.trickSeat[i0]=st.cur;
  const T=st.tbl, eff=T.eff, ord=T.ord, tb=st.trickBuf, n=st.leadN, nr=st.leadNRuns;
  let win=0, bestSuit=st.leadSuit, bestTop=st.leadTop;
  for(let i=1;i<=i0;i++){
    const q=i*32;
    if(st.trickLen[i]!==n) continue;
    const s=eff[tb[q]];
    let same=true, top=ord[tb[q]];
    for(let k=0;k<n;k++){ const t=tb[q+k]; if(eff[t]!==s) same=false; const o=ord[t]; if(o>top) top=o; }
    if(!same) continue;
    if(s!==bestSuit && s!==4) continue;
    if(nr>0){
      const cn=runsOf(tb,q,n,T,CR);
      for(let k=0;k<cn;k++) CAPA[k]=CR[k];
      CRN=st.leadRuns;
      if(!fitR(0,nr,cn)) continue;
    }
    if(s===bestSuit){ if(top>bestTop){ win=i; bestTop=top; } }
    else { win=i; bestSuit=4; bestTop=top; }
  }
  return st.trickSeat[win];
}
const done=st=>st.nPlays===0 && (st.hn[0]+st.hn[1]+st.hn[2]+st.hn[3])===0;
function score(st){
  const r=st.res, mult=2*(st.lastLeadSize||1);
  const defWon=((st.lastWinner^st.declarer)&1)===1;
  const total=st.defPts+(defWon?st.kittyPts*mult:0);
  r.total=total; r.mult=mult; r.kittyPts=st.kittyPts;
  r.defendersWin=total>=80; r.declarerWins=total<80;
  r.ups = total<80 ? (total===0?3:total<40?2:1) : Math.floor((total-80)/40);
  return r;
}

/* ================= 候选枚举 ================= */
const POS=new Int32Array(8192);
let OB=null, OP=0, OC=0, OVER=0;
function emit(arr,n){
  if(OC>=POS.length || OP+n+1>OB.length){ OVER=1; return; }
  POS[OC++]=OP; OB[OP++]=n;
  for(let i=0;i<n;i++) OB[OP++]=arr[i];
}
function emitSorted(arr,n){
  for(let i=1;i<n;i++){ const v=arr[i]; let j=i-1; while(j>=0&&arr[j]>v){ arr[j+1]=arr[j]; j--; } arr[j+1]=v; }
  emit(arr,n);
}
const EPC=new Uint8Array(16), EPT=new Uint8Array(64), TS=new Uint8Array(32), TMP=new Uint8Array(64), UI=new Uint8Array(40);
function tracDfs(o,d){
  const c=EPC[o];
  for(let L=0;L<c;L++){
    TS[d]=EPT[L*16+o];
    if(d>=1){ for(let i=0;i<=d;i++){ TMP[2*i]=TS[i]; TMP[2*i+1]=TS[i]; } emitSorted(TMP,2*(d+1)); }
    if(o<15 && EPC[o+1]>0) tracDfs(o+1,d+1);
  }
}
function enumLeads(st,buf,throwMode){
  const seat=st.cur, T=st.tbl, h=st.hand, b=seat*54, ord=T.ord;
  OB=buf; OP=0; OC=0; OVER=0;
  if(throwMode===2) viewInfo(st,seat,VU,VV);
  for(let s=0;s<5;s++){
    const sl=T.sl[s], sn=T.sn[s];
    EPC.fill(0); let any=false, anyPair=false, risky=false;
    for(let i=0;i<sn;i++){
      const t=sl[i], c=h[b+t];
      if(!c) continue;
      any=true;
      TMP[0]=t; emit(TMP,1);
      if(c===2){ TMP[0]=t; TMP[1]=t; emit(TMP,2); anyPair=true;
        const o=ord[t], L=EPC[o]++; EPT[L*16+o]=t; if(L>0) risky=true; }
    }
    if(!any) continue;
    if(anyPair){
      for(let o=0;o<15;o++) if(EPC[o]>0 && EPC[o+1]>0){
        // 从 o 起点出发的所有连续子段(起点 o,长度>=2)
        tracStart(o);
      }
    }
    if(throwMode && !(sn<2)){
      decomp(h,b,s,T,DEC2);
      if(DEC2.nc>=2){
        if(throwMode===2){
          for(let t=0;t<54;t++) VPH[t]=T.eff[t]===s?VU[t]:0;
          summPhantom(st,seat,s);
        } else for(let p=0;p<4;p++) if(p!==seat) summ(st,p,s);
        let nu=0;
        for(let i=0;i<DEC2.nc;i++) if(!beaten(DEC2.kind[i],DEC2.len[i],DEC2.top[i],seat)) UI[nu++]=i;
        if(nu>=2){
          if(nu<=6){
            for(let mask=3;mask<(1<<nu);mask++){
              if((mask&(mask-1))===0) continue;
              unionEmit(mask,0,0,nu,seat,s,T,risky);
            }
          } else {
            unionEmit((1<<nu)-1,0,0,nu,seat,s,T,risky,true);
            for(let i=0;i<nu;i++) for(let j=i+1;j<nu;j++) unionEmit((1<<i)|(1<<j),0,0,nu,seat,s,T,risky,true);
          }
        }
      }
    }
  }
  return OVER?-1:OC;
}
function tracStart(o){ // 以序号 o 为起点,在 o..o+k 上枚举每种选法(k>=1)
  const c=EPC[o];
  for(let L=0;L<c;L++){ TS[0]=EPT[L*16+o]; if(o<15 && EPC[o+1]>0) tracDfs(o+1,1); }
}
function unionEmit(mask,_a,_b,nu,seat,s,T,risky,wide){
  let n=0;
  for(let i=0;i<nu;i++) if(mask&(1<<i)){ const c=UI[i]; for(let k=0;k<DEC2.cn[c];k++) TMP[n++]=DEC2.cards[DEC2.off[c]+k]; }
  if(risky){
    // 同序号多对:合并后分解可能和整手分解不同,完整复核
    for(let i=0;i<n;i++) SC2[TMP[i]]++;
    decomp(SC2,0,s,T,DEC3);
    let okk=DEC3.nc>=2;
    if(okk) for(let i=0;i<DEC3.nc;i++) if(beaten(DEC3.kind[i],DEC3.len[i],DEC3.top[i],seat)){ okk=false; break; }
    for(let i=0;i<n;i++) SC2[TMP[i]]=0;
    if(!okk) return;
  }
  emitSorted(TMP,n);
}

/* 跟牌枚举 */
let CAP=0, ABORT=0, NODES=0, LN=0, R=0, FS=0;
const LT=new Uint8Array(64), LL=new Uint8Array(64), LH=new Uint8Array(64);
const SLO=new Int16Array(65), SHI=new Int16Array(65), PS=new Int16Array(65);
const STK=new Uint8Array(32), CH=new Uint8Array(54);
let FN=0, FT=null;
function fdfs(i,m,pn,sp){
  if(ABORT) return;
  if(m===0){
    if(SLO[i]>0||pn>0) return;
    if(R>=2 && maxTractor(CH,0,FS,FT)<R) return;
    if(OC>=CAP){ ABORT=1; return; }
    if(OC>=POS.length || OP+FN+1>OB.length){ ABORT=1; return; }
    POS[OC++]=OP; OB[OP++]=FN; for(let k=0;k<FN;k++) OB[OP++]=STK[k];
    return;
  }
  if(i>=LN) return;
  if(++NODES>20000){ ABORT=1; return; }
  if(m>SHI[i]||m<SLO[i]) return;
  if(pn>0 && (PS[i]<pn || 2*pn>m)) return;
  const t=LT[i], hi=LH[i]<m?LH[i]:m;
  for(let c=LL[i];c<=hi;c++){
    if(c){ STK[sp]=t; if(c===2) STK[sp+1]=t; CH[t]=c; }
    fdfs(i+1,m-c,c===2?pn-1:pn,sp+c);
    if(ABORT){ CH[t]=0; return; }
  }
  CH[t]=0;
}
/* 枚举当前座位所有合法跟法。个数 > cap 返回 -1。 */
function enumFollows(st,buf,cap){
  const seat=st.cur, T=st.tbl, h=st.hand, b=seat*54, s=st.leadSuit, n=st.leadN, eff=T.eff;
  if(cap>POS.length-1) cap=POS.length-1;
  OB=buf; OP=0; OC=0;
  const sl=T.sl[s], sn=T.sn[s];
  let k=0, pairsS=0;
  for(let i=0;i<sn;i++){ const c=h[b+sl[i]]; k+=c; if(c===2) pairsS++; }
  if(n===1){
    if(k>0){ for(let i=0;i<sn;i++){ const t=sl[i]; if(h[b+t]){ if(OC>=cap) return -1; POS[OC++]=OP; OB[OP++]=1; OB[OP++]=t; } } }
    else { for(let t=0;t<54;t++) if(h[b+t]){ if(OC>=cap) return -1; POS[OC++]=OP; OB[OP++]=1; OB[OP++]=t; } }
    return OC;
  }
  if(k>0 && k<=n && n===k){ // 全出本门
    POS[OC++]=OP; OB[OP++]=n;
    const slT=T.slT[s]; for(let i=0;i<slT.length;i++){ const t=slT[i], c=h[b+t]; for(let q=0;q<c;q++) OB[OP++]=t; }
    return 1;
  }
  CAP=cap; ABORT=0; NODES=0; FN=n; FS=s; FT=T; R=0;
  let LNn=0, need=0, mustP=0;
  if(k>n){
    const slT=T.slT[s];
    for(let i=0;i<slT.length;i++){ const t=slT[i], c=h[b+t]; if(c){ LT[LNn]=t; LL[LNn]=0; LH[LNn]=c; LNn++; } }
    need=st.leadNeed; mustP=need<pairsS?need:pairsS;
    if(st.leadKind===2){
      const m=maxTractor(h,b,s,T), L=st.leadLen;
      R= m>=L ? L : (m>=2 ? m : 0);
    }
  } else {
    for(let t=0;t<54;t++){ const c=h[b+t]; if(c){ LT[LNn]=t; if(eff[t]===s){ LL[LNn]=c; } else LL[LNn]=0; LH[LNn]=c; LNn++; } }
  }
  LN=LNn;
  SLO[LN]=0; SHI[LN]=0; PS[LN]=0;
  for(let i=LN-1;i>=0;i--){ SLO[i]=SLO[i+1]+LL[i]; SHI[i]=SHI[i+1]+LH[i]; PS[i]=PS[i+1]+(LH[i]===2?1:0); }
  fdfs(0,n,mustP,0);
  for(let i=0;i<LN;i++) CH[LT[i]]=0;
  return ABORT?-1:OC;
}
/* 随机一手合法跟法,写进 buf[pos..],返回占用长度 n+1 */
const POOL=new Uint8Array(32), SEL=new Uint8Array(54);
function sampleFollow(st,rng,buf,pos){
  const seat=st.cur, T=st.tbl, h=st.hand, b=seat*54, s=st.leadSuit, n=st.leadN, eff=T.eff, ord=T.ord;
  const sl=T.sl[s], sn=T.sn[s];
  let k=0, pairsS=0;
  for(let i=0;i<sn;i++){ const c=h[b+sl[i]]; k+=c; if(c===2) pairsS++; }
  SEL.fill(0);
  let used=0;
  if(k<=n){
    for(let i=0;i<sn;i++){ const t=sl[i]; SEL[t]=h[b+t]; }
    used=k;
  } else {
    const mustP=Math.min(st.leadNeed,pairsS);
    let r=0;
    if(st.leadKind===2){ const m=maxTractor(h,b,s,T), L=st.leadLen; r= m>=L?L:(m>=2?m:0); }
    let pairsHave=0;
    if(r>=2){
      EPC.fill(0);
      for(let i=0;i<sn;i++){ const t=sl[i]; if(h[b+t]===2){ const o=ord[t], L=EPC[o]++; EPT[L*16+o]=t; } }
      let ns=0;
      for(let o=0;o+r<=16;o++){ let ok=true; for(let q=0;q<r;q++) if(!EPC[o+q]){ ok=false; break; } if(ok) UI[ns++]=o; }
      if(ns){ const o0=UI[(rng()*ns)|0];
        for(let q=0;q<r;q++){ const o=o0+q, t=EPT[((rng()*EPC[o])|0)*16+o]; SEL[t]=2; } pairsHave=r; used=2*r; }
    }
    while(pairsHave<mustP){
      let cntP=0; for(let i=0;i<sn;i++){ const t=sl[i]; if(h[b+t]===2&&SEL[t]===0) cntP++; }
      let x=(rng()*cntP)|0;
      for(let i=0;i<sn;i++){ const t=sl[i]; if(h[b+t]===2&&SEL[t]===0){ if(x--===0){ SEL[t]=2; break; } } }
      pairsHave++; used+=2;
    }
  }
  // 补足:从可用牌里随机抽
  let rem=n-used;
  if(rem>0){
    let np=0;
    for(let t=0;t<54;t++){
      const c=h[b+t]-SEL[t];
      if(c<=0) continue;
      if(k>n && eff[t]!==s) continue;
      if(k<=n && eff[t]===s) continue;
      for(let q=0;q<c;q++) POOL[np++]=t;
    }
    for(let i=0;i<rem;i++){ const j=i+((rng()*(np-i))|0); const x=POOL[i]; POOL[i]=POOL[j]; POOL[j]=x; SEL[POOL[i]]++; }
  }
  let w=pos+1;
  for(let t=0;t<54;t++){ const c=SEL[t]; if(c){ buf[w++]=t; if(c===2) buf[w++]=t; } }
  buf[pos]=n;
  return n+1;
}

/* ---- 跟牌候选的降级(全枚举超 cap / 预算时用)----
 * 门内必出的部分(本门全出;或必出的拖拉机 / 对子)照规则穷举,太多就抽样;自由张取几族(贪心最小垫法及邻近变体、
 * 每门「从小到大」「整门垫空」、断门时能毙的主牌组合)并去重;再用 sampleFollow 随机补到约 128 个。每个候选都过 isLegalFollow。
 * 返回候选数(>=1);候选写进 buf / K80.pos,与 enumFollows 同格式。 */
const RTB=new Uint8Array(64), RTB2=new Uint8Array(64), RMC=new Uint8Array(54);
function enumFollowsReduced(st,buf,cap,rng){
  const seat=st.cur, T=st.tbl, h=st.hand, b=seat*54, s=st.leadSuit, n=st.leadN, eff=T.eff, ord=T.ord, pt=T.pts;
  if(cap>POS.length-1) cap=POS.length-1;
  const target=Math.min(cap,128);
  OB=buf; OP=0; OC=0;
  const seen=new Set();
  const add=(c)=>{
    if(OC>=cap) return false;
    let m=0, key='';
    for(let t=0;t<54;t++){ const x=c[t]; if(x){ m+=x; key+=t+(x===2?'x':','); } }
    if(m!==n||seen.has(key)) return false;
    let w=1; for(let t=0;t<54;t++){ const x=c[t]; for(let q=0;q<x;q++) RTB[w++]=t; }
    RTB[0]=n;
    if(!isLegalFollow(st,seat,RTB,0)) return false;
    if(OP+n+1>OB.length) return false;
    seen.add(key);
    POS[OC++]=OP; OB[OP++]=n; for(let i=0;i<n;i++) OB[OP++]=RTB[1+i];
    return true;
  };
  const sl=T.sl[s], sn=T.sn[s];
  let k=0, pairsS=0;
  for(let i=0;i<sn;i++){ const c=h[b+sl[i]]; k+=c; if(c===2) pairsS++; }
  const shuf=(arr)=>{ for(let i=arr.length-1;i>0;i--){ const j=(rng()*(i+1))|0; const x=arr[i]; arr[i]=arr[j]; arr[j]=x; } return arr; };
  const key1=(a,c)=>(pt[a]-pt[c])||((eff[a]===4?1:0)-(eff[c]===4?1:0))||(ord[a]-ord[c])||(a-c);   // 分值小、非主、序号小
  const key3=(a,c)=>(pt[c]-pt[a])||((eff[a]===4?1:0)-(eff[c]===4?1:0))||(ord[a]-ord[c])||(a-c);
  const key2=(a,c)=>((eff[a]===4?1:0)-(eff[c]===4?1:0))||(ord[a]-ord[c])||(pt[a]-pt[c])||(a-c);
  /* 自由张:在池 P(计数)里取 f 张,与必出部分 M 合并后 add */
  const C=new Uint8Array(54);
  const withM=(M,pick)=>{ C.set(M); for(let i=0;i<pick.length;i++) C[pick[i]]++; const r=add(C); return r; };
  const fills=(M,P,f,rich)=>{
    if(f===0){ withM(M,[]); return; }
    const types=[]; for(let t=0;t<54;t++) if(P[t]) types.push(t);
    const expand=(cmp)=>{ const L=types.slice().sort(cmp), X=[]; for(const t of L) for(let q=0;q<P[t];q++) X.push(t); return X; };
    for(const cmp of [key1,key2,key3]){
      const X=expand(cmp);
      withM(M,X.slice(0,f));
      if(rich){
        for(let j=0;j<f;j++) for(let r=0;r<3;r++){
          const e=f+r; if(e>=X.length) break;
          const pk=X.slice(0,f); pk[j]=X[e]; withM(M,pk);
        }
      }
    }
    if(rich){
      const bySuit={}; for(const t of types){ (bySuit[eff[t]]=bySuit[eff[t]]||[]).push(t); }
      for(const g in bySuit){
        const L=bySuit[g].slice().sort((x,y)=>(ord[x]-ord[y])||(x-y)), X=[];
        for(const t of L) for(let q=0;q<P[t];q++) X.push(t);
        if(X.length>=f) withM(M,X.slice(0,f));
        else if(X.length>0){                                  // 整门垫空,其余按贪心补
          const rest=P.slice(); for(const t of X) rest[t]--;
          const tl=[]; for(let t=0;t<54;t++) if(rest[t]) tl.push(t);
          tl.sort(key1); const Y=[]; for(const t of tl) for(let q=0;q<rest[t];q++) Y.push(t);
          withM(M,X.concat(Y.slice(0,f-X.length)));
        }
      }
      /* 分门取小:每门各取若干张「分少、序号小」的牌,门间张数的各种组合(超 80 个随机抽) */
      const gl=[]; for(const g in bySuit){
        const L=bySuit[g].slice().sort(key1), X=[]; for(const t of L) for(let q=0;q<P[t];q++) X.push(t); gl.push(X); }
      if(gl.length>=2){
        const combos=[], cnt=new Array(gl.length).fill(0);
        const dfs=(gi,left)=>{
          if(combos.length>=3000) return;
          if(gi===gl.length-1){ if(left<=gl[gi].length){ cnt[gi]=left; combos.push(cnt.slice()); } return; }
          for(let c=0;c<=Math.min(left,gl[gi].length);c++){ cnt[gi]=c; dfs(gi+1,left-c); }
        };
        dfs(0,f);
        let pick=combos; if(combos.length>80) pick=shuf(combos.slice()).slice(0,80);
        for(const cb of pick){ const sel=[]; for(let i=0;i<gl.length;i++) for(let q=0;q<cb[i];q++) sel.push(gl[i][q]); withM(M,sel); }
      }
    }
  };
  const zero=new Uint8Array(54);
  if(k<=n){
    const M=new Uint8Array(54), P=new Uint8Array(54);
    for(let t=0;t<54;t++){ if(eff[t]===s) M[t]=h[b+t]; else P[t]=h[b+t]; }
    fills(M,P,n-k,true);
    if(k===0){
      /* 断门:能毙的主牌组合(structMatches 领出的) */
      const tp=new Uint8Array(54); let tn=0; for(let t=0;t<54;t++) if(eff[t]===4){ tp[t]=h[b+t]; tn+=tp[t]; }
      if(tn>=n){
        const runs=[]; for(let i=0;i<st.leadNRuns;i++) runs.push(st.leadRuns[i]);
        const found=[];
        const construct=(mode)=>{   // mode 0 最小 1 最大 2 随机
          const rem=tp.slice(), pick=new Uint8Array(54);
          for(const r of runs){
            const starts=[];
            for(let o=0;o+r<=16;o++){ let ok=true; for(let q=0;q<r;q++){ if(!ocnt(rem,o+q,2)){ ok=false; break; } } if(ok) starts.push(o); }
            if(!starts.length) return null;
            const o0=mode===0?starts[0]:mode===1?starts[starts.length-1]:starts[(rng()*starts.length)|0];
            for(let q=0;q<r;q++){ const ts=typesAtOrd(rem,o0+q,2); const t=mode===2?ts[(rng()*ts.length)|0]:ts[0]; rem[t]-=2; pick[t]+=2; }
          }
          let need=n-2*runs.reduce((x,y)=>x+y,0);
          const sg=[]; for(let t=0;t<54;t++) for(let q=0;q<rem[t];q++) sg.push(t);
          sg.sort((x,y)=>(ord[x]-ord[y])||(x-y));
          if(mode===1) sg.reverse(); else if(mode===2) shuf(sg);
          if(sg.length<need) return null;
          for(let i=0;i<need;i++) pick[sg[i]]++;
          return pick;
        };
        const ocnt=(rem,o,c)=>{ for(let t=0;t<54;t++) if(eff[t]===4&&ord[t]===o&&rem[t]>=c) return true; return false; };
        const typesAtOrd=(rem,o,c)=>{ const r=[]; for(let t=0;t<54;t++) if(eff[t]===4&&ord[t]===o&&rem[t]>=c) r.push(t); return r; };
        const okStruct=(pick)=>{ for(let t=0;t<54;t++) if(pick[t]>tp[t]) return false;
          const q=[]; for(let t=0;t<54;t++) for(let c=0;c<pick[t];c++) q.push(t);
          if(!runs.length) return true;
          const cn=runsOf(Uint8Array.from(q),0,q.length,T,CR);
          for(let i=0;i<cn;i++) CAPA[i]=CR[i];
          CRN=st.leadRuns; return fitR(0,runs.length,cn); };
        const seenR=new Set();
        for(let it=0;it<48;it++){
          const pk=construct(it<2?it:2); if(!pk) { if(it<2) continue; else break; }
          if(!okStruct(pk)) continue;
          const kk=pk.join(''); if(seenR.has(kk)) continue; seenR.add(kk); found.push(pk);
        }
        const sc=(pk)=>{ let v=0; for(let t=0;t<54;t++) v+=pk[t]*(ord[t]*4+pt[t]); return v; };
        found.sort((x,y)=>sc(x)-sc(y));
        const keep=found.length>32?found.slice(0,16).concat(found.slice(-16)):found;
        for(const pk of keep){ C.set(pk); add(C); }
      }
    }
  } else {
    /* k>n:全在本门;必出的拖拉机 / 对子穷举(超 48 抽样),其余自由张按贪心族取 */
    const need=st.leadNeed, mustP=need<pairsS?need:pairsS;
    let R=0; if(st.leadKind===2){ const m=maxTractor(h,b,s,T), L=st.leadLen; R=m>=L?L:(m>=2?m:0); }
    const pairT=[]; // 本门所有对子牌种,按序号
    for(let i=0;i<sn;i++){ const t=sl[i]; if(h[b+t]===2) pairT.push(t); }
    let Ms=[new Uint8Array(54)];
    if(R>=2){
      const byOrd=[]; for(let o=0;o<16;o++) byOrd.push([]);
      for(const t of pairT) byOrd[ord[t]].push(t);
      const out=[];
      const dfs=(o,left,cur)=>{
        if(left===0){ out.push(cur.slice()); return; }
        if(o>=16||!byOrd[o].length) return;
        for(const t of byOrd[o]){ cur.push(t); dfs(o+1,left-1,cur); cur.pop(); }
      };
      for(let o0=0;o0+R<=16;o0++) dfs(o0,R,[]);
      let sel=out; if(sel.length>40) sel=shuf(out.slice()).slice(0,40);
      Ms=sel.map(ts=>{ const m=new Uint8Array(54); for(const t of ts) m[t]=2; return m; });
    }
    const extra=mustP-(R>=2?R:0);
    if(extra>0){
      const Ms2=[];
      for(const m0 of Ms){
        const avail=pairT.filter(t=>m0[t]===0);
        if(avail.length<extra) continue;
        const combos=[];
        const dfs=(i,left,cur)=>{ if(combos.length>=400) return; if(left===0){ combos.push(cur.slice()); return; }
          for(let j=i;j<=avail.length-left;j++){ cur.push(avail[j]); dfs(j+1,left-1,cur); cur.pop(); } };
        dfs(0,extra,[]);
        let pickc=combos;
        if(combos.length>12){ pickc=[combos[0],combos[combos.length-1]].concat(shuf(combos.slice(1,-1)).slice(0,10)); }
        for(const cb of pickc){ const m=m0.slice(); for(const t of cb) m[t]=2; Ms2.push(m); }
      }
      Ms=Ms2;
    }
    if(Ms.length>60) Ms=Ms.slice(0,2).concat(shuf(Ms.slice(2)).slice(0,58));
    const f=n-2*mustP;
    let first=true;
    for(const M of Ms){
      const P=new Uint8Array(54); for(let t=0;t<54;t++) P[t]=eff[t]===s?h[b+t]-M[t]:0;
      fills(M,P,f,first||Ms.length<=6); first=false;
      if(OC>=target) break;
    }
  }
  /* 随机补足 */
  for(let tries=0; OC<target && tries<4*target; tries++){
    sampleFollow(st,rng,RTB2,0);
    C.fill(0); for(let i=0;i<n;i++) C[RTB2[1+i]]++;
    add(C);
  }
  if(OC===0){ sampleFollow(st,rng,RTB2,0); POS[OC++]=OP; for(let i=0;i<=n;i++) OB[OP++]=RTB2[i]; }
  return OC;
}

/* ================= 无状态辅助(给向量 / 对拍用) ================= */
function typesToCnt(arr,cnt){ for(let i=0;i<arr.length;i++) cnt[arr[i]]++; }
function effSuitT(t,ts,tr){ return tbl(ts,tr).eff[t]; }
function ordIdxT(t,ts,tr){ return tbl(ts,tr).ord[t]; }
/* 把牌种数组分解成 [{kind,len,top,cards:[...]}] ;要求同一有效花色 */
function decomposeT(types,ts,tr,s){
  const T=tbl(ts,tr); const cnt=new Uint8Array(54); typesToCnt(types,cnt);
  if(s===undefined) s=T.eff[types[0]];
  decomp(cnt,0,s,T,DEC);
  const out=[];
  for(let i=0;i<DEC.nc;i++) out.push({kind:DEC.kind[i],len:DEC.len[i],top:DEC.top[i],
    cards:Array.from(DEC.cards.subarray(DEC.off[i],DEC.off[i]+DEC.cn[i]))});
  return out;
}
/* classify:null=空或混门;否则 {kind:0单1对2拖拉机3甩,len,suit,top,comps} */
function classifyT(types,ts,tr){
  if(!types.length) return null;
  const T=tbl(ts,tr), s=T.eff[types[0]];
  for(let i=0;i<types.length;i++) if(T.eff[types[i]]!==s) return null;
  const comps=decomposeT(types,ts,tr,s);
  if(types.length===1) return {kind:0,len:undefined,suit:s,top:T.ord[types[0]],comps};
  if(comps.length===1){ const c=comps[0]; return {kind:c.kind,len:c.kind===2?c.len:undefined,suit:s,top:c.top,comps}; }
  let top=0; for(const c of comps) if(c.top>top) top=c.top;
  return {kind:3,len:undefined,suit:s,top,comps};
}
const SX=newState();
function loadHands(handsT,ts,tr){
  setTrump(SX,ts,tr); SX.hand.fill(0);
  for(let p=0;p<handsT.length;p++){ const h=handsT[p]; SX.hn[p]=h.length; for(const t of h){ SX.hand[p*54+t]++; if(SX.hand[p*54+t]>2) throw new Error('count>2'); } }
  return SX;
}
const UB=new Uint8Array(64);
function packBuf(types){ UB[0]=types.length; for(let i=0;i<types.length;i++) UB[1+i]=types[i]; return 0; }
function isLegalFollowT(handT,leadT,chosenT,ts,tr){
  const st=loadHands([handT],ts,tr);
  const lb=new Uint8Array(64); lb[0]=leadT.length; leadT.forEach((t,i)=>lb[1+i]=t);
  describeLead(st,lb,1,leadT.length);
  packBuf(chosenT); return isLegalFollow(st,0,UB,0);
}
function structMatchesT(candT,leadT,ts,tr){
  if(candT.length!==leadT.length) return false;
  const T=tbl(ts,tr); const nr=runsOf(Uint8Array.from(leadT),0,leadT.length,T,CRN2);
  const need=Array.from(CRN2.subarray(0,nr));
  const cn=runsOf(Uint8Array.from(candT),0,candT.length,T,CR);
  for(let k=0;k<cn;k++) CAPA[k]=CR[k];
  CRN=need; return fitR(0,nr,cn);
}
const CRN2=new Uint8Array(16);
/* plays:[{seat,types}] 按出牌顺序;返回 {winner,points} */
function resolveTrickT(plays,ts,tr){
  const st=loadHands([[],[],[],[]],ts,tr);
  st.declarer=0; st.defPts=0; st.nPlays=0;
  const lb=Uint8Array.from(plays[0].types);
  describeLead(st,lb,0,lb.length);
  for(let i=0;i<4;i++){ st.trickSeat[i]=plays[i].seat; st.trickLen[i]=plays[i].types.length;
    for(let k=0;k<plays[i].types.length;k++) st.trickBuf[i*32+k]=plays[i].types[k]; }
  // resolveTrick 里点数求和只加领出和长度匹配的候选;这里单独算全部 4 手
  const w=resolveTrick(st);
  let pts=0; for(const p of plays) for(const t of p.types) pts+=PTS[t];
  return {winner:w,points:pts};
}
function checkThrowT(handsT,seat,cardsT,ts,tr){
  const T=tbl(ts,tr), cl=classifyT(cardsT,ts,tr);
  if(!cl||cl.kind!==3) return {ok:true};
  const st=loadHands(handsT,ts,tr);
  for(let p=0;p<4;p++) if(p!==seat) summ(st,p,cl.suit);
  const cnt=new Uint8Array(54); typesToCnt(cardsT,cnt);
  decomp(cnt,0,cl.suit,T,DEC);
  const f=forcedComp(DEC,seat);
  if(f<0) return {ok:true};
  return {ok:false,forced:Array.from(DEC.cards.subarray(DEC.off[f],DEC.off[f]+DEC.cn[f]))};
}
function countPairsInT(types){
  const cnt=new Uint8Array(54); typesToCnt(types,cnt); let n=0; for(let t=0;t<54;t++) if(cnt[t]===2) n++; return n;
}
function maxTractorLenT(types,ts,tr){
  const T=tbl(ts,tr); const cnt=new Uint8Array(54); typesToCnt(types,cnt);
  // 引擎对给定牌整体 decompose(不分花色);这里按有效花色分别取最大
  let best=0; for(let s=0;s<5;s++){ const m=maxTractor(cnt,0,s,T); if(m>best) best=m; } return best;
}
function scoreRoundT(defPoints,kittyPts,defWonLast,lastLeadSize){
  const mult=2*(lastLeadSize||1);
  const total=defPoints+(defWonLast?kittyPts*mult:0);
  if(total<80) return {defendersWin:false,total,kittyPts,mult,declarerLevelsUp:total===0?3:total<40?2:1};
  return {defendersWin:true,total,kittyPts,mult,defenderLevelsUp:Math.floor((total-80)/40)};
}

return {tbl,newState,setTrump,copy,reset,dealRandom,makeRng,
  decomp,maxTractor,runsOf,describeLead,
  playLead,playLeadRaw,playFollow,isLegalFollow,resolveTrick,done,score,
  enumLeads,enumFollows,enumFollowsReduced,sampleFollow,viewInfo,peekWinner,pos:POS,PTS,
  util:{effSuitT,ordIdxT,decomposeT,classifyT,isLegalFollowT,structMatchesT,resolveTrickT,checkThrowT,
        countPairsInT,maxTractorLenT,scoreRoundT,loadHands}};
});

};
__defs["feat"]=function(module,exports,require){
/* ai3/feat.js —— 演员(只看自己视角)/ 全知(评论家)/ 候选 特征。训练(featurize.js)和推理(net.js、h2h)共用这一份。
 * 全部写进 Uint8Array 行;标量量化成 round(x*250),每维的反量化系数在 SSCALE / CSCALE 里(网络输入 = 行 × 系数)。
 *
 * 规范化:
 *   · 座位相对自己:0 我、1 下家、2 对家、3 上家;
 *   · 花色置换:有主时主花色排第一,其余按 S,H,D,C;无主不置换。牌槽 54 = 4 门 × 12(非级牌序号,序号升序)
 *     + 4 个级牌槽(按规范花色,48..51)+ 小王 52 + 大王 53。
 * 演员特征只用:自己的手牌、出牌日志(含本墩)、自己是庄时的底。全知特征另存,和演员特征同下标。 */
'use strict';
const K=require('./kernel.js');

/* ---- 槽表 ---- */
const SLOTS=new Map();
function slotTab(ts,level){
  const key=ts*16+level; let t=SLOTS.get(key);
  if(t) return t;
  const order=ts<4?[ts,...[0,1,2,3].filter(s=>s!==ts)]:[0,1,2,3];
  const cs=[0,0,0,0]; for(let i=0;i<4;i++) cs[order[i]]=i;
  const slot=new Uint8Array(54), pts=new Uint8Array(54);
  for(let t0=0;t0<52;t0++){
    const s=(t0/13)|0, r=t0%13+2;
    slot[t0]= r===level ? 48+cs[s] : cs[s]*12+(r-2-(r>level?1:0));
  }
  slot[52]=52; slot[53]=53;
  for(let t0=0;t0<52;t0++){ const r=t0%13+2; pts[slot[t0]]= r===5?5:(r===10||r===13)?10:0; }
  t={slot,pts,cs}; SLOTS.set(key,t); return t;
}

/* ---- 布局 ---- */
const O_HAND=0, O_PLAYED=54, O_TRICK=270, O_UNSEEN=432, O_KITTY=486, O_VOID=540, O_PTS=560, O_SC=614;
const NSC=42, SD=O_SC+NSC;                       // 656
const OD=216;                                    // 全知:3×54 手牌 + 54 底
const CD=66;                                     // 候选
const SSCALE=new Float32Array(SD), CSCALE=new Float32Array(CD);
for(let i=0;i<SD;i++) SSCALE[i]=1;
for(let i=O_PTS;i<O_PTS+54;i++) SSCALE[i]=0.1;
for(let i=O_SC;i<SD;i++) SSCALE[i]=1/250;
for(let i=0;i<CD;i++) CSCALE[i]=1;
CSCALE[59]=1/250; CSCALE[60]=1/250; CSCALE[62]=1/240;
const q=x=>{ x=Math.round(x*250); return x<0?0:x>250?250:x; };

const VU=new Uint8Array(54), VV=new Uint8Array(20);
const DUMMY0=new Uint8Array(2);                  // 长度 0 的假候选:peekWinner 用它取「当前谁大」
const LOGP=new Int32Array(128);

/* 演员特征。st:内核状态(只读 seat 的手牌 / 日志 / 庄家的底),seat = 要出牌的座位。out 从 off 起写 SD 字节(先清零)。 */
function stateFeat(st,seat,out,off){
  out.fill(0,off,off+SD);
  const ts=st.ts, level=st.tr, T=st.tbl, eff=T.eff, pts=T.pts;
  const tab=slotTab(ts,level), slot=tab.slot, cs=tab.cs;
  const h=st.hand, b=seat*54;
  for(let t=0;t<54;t++){ const c=h[b+t]; if(c) out[off+O_HAND+slot[t]]=c; }
  K.viewInfo(st,seat,VU,VV);
  let unseenPts=0;
  for(let t=0;t<54;t++){ const c=VU[t]; if(c>0){ out[off+O_UNSEEN+slot[t]]=c; unseenPts+=c*pts[t]; } }
  if(seat===st.declarer) for(let t=0;t<54;t++){ const c=st.kitty[t]; if(c) out[off+O_KITTY+slot[t]]=c; }
  // 断门(规范花色;主 = 4)
  for(let p=0;p<4;p++){ const rp=(p-seat)&3;
    for(let s=0;s<5;s++) if(VV[p*5+s]) out[off+O_VOID+rp*5+(s===4?4:cs[s])]=1; }   // 此处 s 已是有效花色:非主 0..3 对应真实花色
  // 日志:已完成墩的出牌(按相对座位)与本墩出牌
  const lg=st.log, np=st.nPlays, total=st.tricks*4+np;
  let p=0, i=0;
  while(p<st.logLen){
    const sd=lg[p], n=lg[p+1], rp=(sd-seat)&3;
    if(i<total-np){ for(let k=0;k<n;k++) out[off+O_PLAYED+rp*54+slot[lg[p+2+k]]]++; }
    else if(rp>0){ for(let k=0;k<n;k++) out[off+O_TRICK+(rp-1)*54+slot[lg[p+2+k]]]++; }
    p+=2+n; i++;
  }
  for(let s=0;s<54;s++) out[off+O_PTS+s]=tab.pts[s];
  // 标量
  let o=off+O_SC;
  out[o++]=ts===4?250:0;                                   // 0 无主
  out[o+((st.declarer-seat)&3)]=250; o+=4;                 // 1..4 庄的相对位置
  out[o+np]=250; o+=4;                                     // 5..8 我是本墩第几个出
  out[o++]=np?q(Math.min(st.leadN,12)/12):0;               // 9 领出张数
  { const kd=np?st.leadKind:4; out[o+kd]=250; o+=5; }      // 10..14 领出牌型(单 对 拖 甩 无)
  { if(np){ const es=st.leadSuit; out[o+(es===4?4:cs[es])]=250; } o+=5; }   // 15..19 领出有效花色(规范)
  let tp=0; for(let k=0;k<np;k++) for(let q2=0;q2<st.trickLen[k];q2++) tp+=pts[st.trickBuf[k*32+q2]];
  out[o++]=q(Math.min(tp,100)/100);                        // 20 本墩桌面分
  if(np){ const w=K.peekWinner(st,DUMMY0,0); out[o+((w-seat)&3)]=250; } o+=4;   // 21..24 当前谁大
  out[o++]=q(st.defPts/200);                               // 25 闲家已得分
  out[o++]=q(unseenPts/200);                               // 26 没见过的分
  out[o++]=q(st.tricks/25);                                // 27 已打墩数
  out[o++]=q(st.hn[seat]/25);                              // 28 手牌张数
  out[o+level-2]=250; o+=13;                               // 29..41 级数 one-hot
}
/* 全知特征:另三家手牌(相对座位 1..3)+ 埋的底 */
function omniFeat(st,seat,out,off){
  out.fill(0,off,off+OD);
  const slot=slotTab(st.ts,st.tr).slot, h=st.hand;
  for(let r=1;r<4;r++){ const b=((seat+r)&3)*54;
    for(let t=0;t<54;t++){ const c=h[b+t]; if(c) out[off+(r-1)*54+slot[t]]=c; } }
  for(let t=0;t<54;t++){ const c=st.kitty[t]; if(c) out[off+162+slot[t]]=c; }
}

/* 候选特征(一个决策里所有候选共用 ctx)。ctx = decisionCtx(st,seat) */
function decisionCtx(st,seat){
  K.viewInfo(st,seat,VU,VV);
  const tab=slotTab(st.ts,st.tr);
  return {st,seat,tab,unseen:Uint8Array.from(VU),isLead:st.nPlays===0};
}
const TMPA=[];
function candFeat(ctx,buf,pos,out,off){
  out.fill(0,off,off+CD);
  const st=ctx.st, T=st.tbl, eff=T.eff, ord=T.ord, pts=T.pts, slot=ctx.tab.slot, n=buf[pos];
  TMPA.length=0; let pp=0, maxo=0, allT=true, same=true;
  const e0=eff[buf[pos+1]];
  for(let i=0;i<n;i++){ const t=buf[pos+1+i]; TMPA.push(t); out[off+slot[t]]++; pp+=pts[t]; if(ord[t]>maxo) maxo=ord[t];
    if(eff[t]!==4) allT=false; if(eff[t]!==e0) same=false; }
  let type=4;
  if(ctx.isLead){
    const cl=K.util.classifyT(TMPA,st.ts,st.tr); type=cl?cl.kind:4;
  } else if(same && (e0===st.leadSuit||e0===4)){
    const lead=[]; for(let i=0;i<st.leadN;i++) lead.push(st.trickBuf[i]);
    type=K.util.structMatchesT(TMPA,lead,st.ts,st.tr)?st.leadKind:4;
  }
  out[off+54+type]=1;
  out[off+59]=Math.min(n,25)*10;
  out[off+60]=Math.min(Math.round(pp*2.5),250);
  out[off+61]=allT?1:0;
  out[off+62]=maxo*16;
  if(ctx.isLead){
    out[off+63]=1;
    // 领出「必大」:没见过的牌里没有同花色更大的(单:任一张;对:成对的)
    if(same&&(type===0||type===1)){
      const t=TMPA[0], u=ctx.unseen; let m=1;
      for(let c=0;c<54;c++){ if(eff[c]===e0&&ord[c]>ord[t]&&u[c]>=(type===1?2:1)){ m=0; break; } }
      out[off+65]=m;
    }
  } else {
    out[off+63]=K.peekWinner(st,buf,pos)===ctx.seat?1:0;
    out[off+64]=(allT&&st.leadSuit!==4)?1:0;
  }
}

module.exports={SD,OD,CD,SSCALE,CSCALE,slotTab,stateFeat,omniFeat,decisionCtx,candFeat,
  O:{HAND:O_HAND,PLAYED:O_PLAYED,TRICK:O_TRICK,UNSEEN:O_UNSEEN,KITTY:O_KITTY,VOID:O_VOID,PTS:O_PTS,SC:O_SC}};

};
__defs["prior"]=function(module,exports,require){
/* ai3/prior.js —— 打牌网络的「公开信息先验」输入(2b-prior):只从演员特征行 S(feat.js stateFeat)算,和 ai3/rl/belief4.py prior_probs 同一套做法。
 *   每种牌(规范牌槽)「没见过的张数」U 分到 4 个位置:下家 / 对家 / 上家 / 底;位置容量 = 该家剩余手牌(25 − 已出完的墩里出的 − 本墩已出的)、底 8 张
 *   (自己是庄家时底已知 → 底不是位置、容量 0);某家已暴露断门(S 的 void 段,有效花色,主 = 4)→ 该家不可能有这门的牌。
 *   在「可能」格子上做 Sinkhorn(先列:位置容量,再行:U,共 ITERS 轮)得到期望张数 E[位置][牌槽](0..2)。
 *   输出量化成 Uint8:q = round(E × 125)(0..250),网络输入 = q × PSCALE(1/125)。顺序同全知 O:位置 × 54。
 *   fill(S, off):读 S[0..656),写 S[off..off+216)(网络带 prior 时 S 缓冲区是 656 + 216 长)。 */
'use strict';
const PD=216, PQ=125, PSCALE=1/PQ, ITERS=60;
const O_PLAYED=54, O_TRICK=270, O_UNSEEN=432, O_VOID=540, O_SC=614;
const E=new Float64Array(PD), U=new Float64Array(54), CAP=new Float64Array(4), EL=new Uint8Array(PD);
const EFF_T=new Uint8Array(54), EFF_N=new Uint8Array(54);       // 有主 / 无主时每个规范牌槽的有效花色
for(let t=0;t<54;t++){ EFF_N[t]=t<48?(t/12)|0:4; EFF_T[t]=t<12?4:EFF_N[t]; }
/* 期望张数(Float64,未量化)写进 E,返回 E。info(可选对象)回填 U / cap / elig 供自检。 */
function expect(S,info){
  const isDecl=S[O_SC+1]===250, eff=S[O_SC]===250?EFF_N:EFF_T;
  for(let t=0;t<54;t++) U[t]=S[O_UNSEEN+t];
  for(let r=1;r<4;r++){ let n=0; const p=O_PLAYED+r*54, q=O_TRICK+(r-1)*54; for(let t=0;t<54;t++) n+=S[p+t]+S[q+t]; CAP[r-1]=25-n; }
  CAP[3]=isDecl?0:8;
  for(let r=0;r<3;r++){ const vb=O_VOID+(r+1)*5, ok=CAP[r]>0;
    for(let t=0;t<54;t++) EL[r*54+t]=(ok&&!S[vb+eff[t]])?1:0; }
  for(let t=0;t<54;t++) EL[162+t]=isDecl?0:1;
  for(let l=0;l<4;l++){ const c=Math.max(CAP[l],0); for(let t=0;t<54;t++) E[l*54+t]=EL[l*54+t]?U[t]*c:0; }
  for(let it=0;it<ITERS;it++){
    for(let l=0;l<4;l++){ let s=0; for(let t=0;t<54;t++) s+=E[l*54+t]; const f=s>0?CAP[l]/Math.max(s,1e-12):0; for(let t=0;t<54;t++) E[l*54+t]*=f; }
    for(let t=0;t<54;t++){ const s=E[t]+E[54+t]+E[108+t]+E[162+t]; const f=s>0?U[t]/Math.max(s,1e-12):0; E[t]*=f; E[54+t]*=f; E[108+t]*=f; E[162+t]*=f; }
  }
  if(info){ info.U=Array.from(U); info.cap=Array.from(CAP); info.elig=Uint8Array.from(EL); info.isDecl=isDecl; }
  return E;
}
function fill(S,off){
  expect(S);
  for(let i=0;i<PD;i++){ let q=Math.round(E[i]*PQ); S[off+i]=q>250?250:q<0?0:q; }
  return S;
}
module.exports={PD,PQ,PSCALE,ITERS,expect,fill};

};
__defs["net"]=function(module,exports,require){
/* ai3/net.js —— 策略网络的无依赖前向(Float32)。权重目录:manifest.json + weights.f32(train.py 导出)。
 *   const net=Net.load('ai3/out/net-v1');
 *   net.scores(S,C,nc,out)   S:演员特征行 Uint8Array(SD);C:nc 个候选特征行拼接 Uint8Array(nc*CD);out:Float32Array(>=nc)
 * 结构:ctx=ReLU(e2·ReLU(e1·x));每个候选 h=ReLU(wa·ctx+wb·c);h=ReLU(c2·h);分=o·h。输入行按稀疏累加(行里大多是 0)。 */
'use strict';
const fs=require('fs'), path=require('path');
const F=require('./feat.js');
class Net{
  constructor(man,buf){
    const T={}; for(const t of man.tensors) T[t.name]=buf.subarray(t.offset,t.offset+t.n);
    this.SD=man.SD; this.CD=man.CD; this.h1=man.h1; this.h2=man.h2;
    const {SD,CD,h1,h2}=this;
    if(SD!==F.SD||CD!==F.CD) throw new Error('特征维数与 feat.js 不一致');
    // e1:torch (h1,SD) → 转成 (SD,h1) 方便按输入列累加;wb:(h2,CD) → (CD,h2)
    this.e1T=new Float32Array(SD*h1); for(let o=0;o<h1;o++) for(let i=0;i<SD;i++) this.e1T[i*h1+o]=T['e1.weight'][o*SD+i];
    this.e1b=T['e1.bias']; this.e2=T['e2.weight']; this.e2b=T['e2.bias'];
    this.wa=T['wa.weight']; this.wab=T['wa.bias'];
    this.wbT=new Float32Array(CD*h2); for(let o=0;o<h2;o++) for(let i=0;i<CD;i++) this.wbT[i*h2+o]=T['wb.weight'][o*CD+i];
    const tr=(W,o,i)=>{ const r=new Float32Array(o*i); for(let a=0;a<o;a++) for(let b=0;b<i;b++) r[b*o+a]=W[a*i+b]; return r; };
    this.e2T=tr(T['e2.weight'],h1,h1); this.waT=tr(T['wa.weight'],h2,h1); this.c2T=tr(T['c2.weight'],h2,h2);
    this.c2=T['c2.weight']; this.c2b=T['c2.bias']; this.ow=T['o.weight']; this.ob=T['o.bias'][0];
    this.a1=new Float32Array(h1); this.ctx=new Float32Array(h1); this.a=new Float32Array(h2);
    this.h=new Float32Array(h2); this.h3=new Float32Array(h2);
    this.ss=F.SSCALE; this.cs=F.CSCALE;
    /* 2b-prior(manifest 带 prior:1 + 张量 eP.weight (h1,PD) 时才有):ctx1 = ReLU(e1·x + eP·P + b),P = S[SD..SD+PD) × pscale(ai3/prior.js 量化的期望张数)。
     * 没有这个键 → this.prior=false,下面 scores 里的分支不执行,输出与原来逐位相同。 */
    this.prior=false;
    if(man.prior){ const W=T['eP.weight']; if(!W) throw new Error('manifest prior:1 但没有 eP.weight');
      this.PD=man.PD; this.ps=man.pscale; this.ePT=tr(W,h1,this.PD); this.prior=true; }
  }
  static load(dir){
    const man=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));
    const raw=fs.readFileSync(path.join(dir,'weights.f32'));
    const buf=new Float32Array(raw.buffer,raw.byteOffset,raw.length>>2);
    return new Net(man,buf);
  }
  /* 一个决策的 nc 个候选分数。全部「输入主序」:对每个非零输入把权重列(连续)累加进输出,ReLU 后为 0 的激活整列跳过。 */
  scores(S,C,nc,out){
    const {SD,CD,h1,h2,e1T,e1b,e2T,e2b,waT,wab,wbT,c2T,c2b,ow,ob,a1,ctx,a,h,h3,ss,cs}=this;
    a1.set(e1b);
    for(let i=0;i<SD;i++){ const v=S[i]; if(v===0) continue; const x=v*ss[i], o=i*h1; for(let k=0;k<h1;k++) a1[k]+=x*e1T[o+k]; }
    if(this.prior){ const PD=this.PD, ePT=this.ePT, ps=this.ps; for(let i=0;i<PD;i++){ const v=S[SD+i]; if(v===0) continue; const x=v*ps, o=i*h1; for(let k=0;k<h1;k++) a1[k]+=x*ePT[o+k]; } }
    ctx.set(e2b);
    for(let i=0;i<h1;i++){ const x=a1[i]; if(x<=0) continue; const o=i*h1; for(let k=0;k<h1;k++) ctx[k]+=x*e2T[o+k]; }
    a.set(wab);
    for(let i=0;i<h1;i++){ const x=ctx[i]; if(x<=0) continue; const o=i*h2; for(let k=0;k<h2;k++) a[k]+=x*waT[o+k]; }
    for(let j=0;j<nc;j++){
      h.set(a); const base=j*CD;
      for(let i=0;i<CD;i++){ const v=C[base+i]; if(v===0) continue; const x=v*cs[i], o=i*h2; for(let k=0;k<h2;k++) h[k]+=x*wbT[o+k]; }
      h3.set(c2b);
      for(let i=0;i<h2;i++){ const x=h[i]; if(x<=0) continue; const o=i*h2; for(let k=0;k<h2;k++) h3[k]+=x*c2T[o+k]; }
      let sc=ob; for(let k=0;k<h2;k++){ const y=h3[k]; if(y>0) sc+=ow[k]*y; }
      out[j]=sc;
    }
    return out;
  }
}
module.exports=Net;

};
__defs["policy"]=function(module,exports,require){
/* ai3/policy.js —— 用网络在内核状态上选一手。eval-net.js 与 test/ai-h2h.js(PNET=)共用。
 *   const P=new NetPolicy(net,rng);  const i=P.choose(st);   // st:内核状态,轮到 st.cur
 *   选中的候选在 P.buf / K.pos[i](len,牌种…),交给 K.playLead / K.playFollow。 */
'use strict';
const K=require('./kernel.js'), F=require('./feat.js'), Prior=require('./prior.js');
const NCMAX=1024;
class NetPolicy{
  constructor(net,rng){
    this.net=net; this.rng=rng||K.makeRng(1);
    this.buf=new Uint8Array(1<<16); this.S=new Uint8Array(F.SD+(net.prior?Prior.PD:0)); this.C=new Uint8Array(NCMAX*F.CD); this.sc=new Float32Array(NCMAX);   // 带 prior 的网络:S 后面接 216 个先验输入(ai3/prior.js)
    this.stat={lead:0,follow:0,over:0,trunc:0};
  }
  /* 返回候选下标(K.pos[i] 是它在 this.buf 里的起点);返回前已把候选集定好 */
  candidates(st){
    const lead=st.nPlays===0; let n;
    if(lead){ n=K.enumLeads(st,this.buf,2); if(n<0){ n=K.enumLeads(st,this.buf,0); this.stat.over++; } this.stat.lead++; }
    else { n=K.enumFollows(st,this.buf,256); if(n<0){ n=K.enumFollowsReduced(st,this.buf,256,this.rng); this.stat.over++; } this.stat.follow++; }
    if(n>NCMAX){   // 随机留 NCMAX 个(与 featurize 同口径:留随机子集)
      const P=K.pos; for(let i=n-1;i>0&&i>=n-NCMAX;i--){ const j=(this.rng()*(i+1))|0; const x=P[i]; P[i]=P[j]; P[j]=x; }
      for(let i=0;i<NCMAX;i++) P[i]=P[n-NCMAX+i]; n=NCMAX; this.stat.trunc++;
    }
    return n;
  }
  choose(st){
    const n=this.candidates(st); this.lastN=n;
    if(n<=1) return 0;
    const seat=st.cur;
    F.stateFeat(st,seat,this.S,0);
    if(this.net.prior) Prior.fill(this.S,F.SD);
    const ctx=F.decisionCtx(st,seat), K_=K.pos, C=this.C;
    for(let i=0;i<n;i++) F.candFeat(ctx,this.buf,K_[i],C,i*F.CD);
    this.net.scores(this.S,C,n,this.sc);
    let b=0; for(let i=1;i<n;i++) if(this.sc[i]>this.sc[b]) b=i;
    return b;
  }
}
module.exports=NetPolicy;

};
__defs["view-state"]=function(module,exports,require){
/* ai3/view-state.js —— 从引擎「view」(自己的手牌 + 平铺出牌历史 + 主 + 庄 + 已知底)重建 ai3 内核状态。
 * pnet-hook(验收尺子的场景类)和 engines/build-nn.js 生成的浏览器端 nn 引擎共用这一份。
 *
 *   const r=rebuildFromView(st,view,plays,opts);   // r={} 成功;r={skip:原因} 信息不全 / 内核表示不了
 *   view={seat,hand,trump,declSeat,history:[{seat,cards}],buriedKnown};plays=本墩已出的牌(空 = 领出)
 *   opts.rawLead:历史里的领出用 playLeadRaw 原样放进去,不过甩牌校验。
 *     别家手牌是补出来的,真实历史里成功的甩牌对着补的牌可能「不成立」被 playLead 改出;
 *     历史是已发生的事实,不该再判一遍。pnet-hook 保持 false(= 旧行为,逐字节一致)。
 * 别家手牌 = 他们在 history / plays 里出过的牌 + 从没见过的牌里确定性补满
 * (网络的演员 / 候选特征不看别家手牌,ai3/rl/check-actor-feat.js 验过,所以补什么不影响选牌)。
 * 牌种用花色 / 点数算,不依赖 id。 */
'use strict';
const KERN=require('./kernel.js');
const typeOf=c=>c.suit==='X'?(c.rank===15?52:53):'SHDC'.indexOf(c.suit)*13+c.rank-2;
const tsOf=trump=>trump.suit?'SHDC'.indexOf(trump.suit):4;
const KBUF=new Uint8Array(64);

function rebuildFromView(st,view,plays,opts){
  plays=plays||[]; const rawLead=!!(opts&&opts.rawLead);
  const hist=view.history||[], all=[...hist,...plays], seat=view.seat, tr=view.trump;
  if(view.declSeat==null||!tr||!view.hand||seat==null) return {skip:'缺 declSeat / trump / hand / seat'};
  const cnt=new Uint8Array(54), add=c=>{ cnt[typeOf(c)]++; };
  view.hand.forEach(add); all.forEach(p=>p.cards.forEach(add));
  const buried=(seat===view.declSeat&&view.buriedKnown)?view.buriedKnown:[]; buried.forEach(add);
  for(let t=0;t<54;t++) if(cnt[t]>2) return {skip:'某牌已知张数 >2(场景牌面不是一副真牌)'};
  const L=view.hand.length, need=[0,0,0,0], hs=[[],[],[],[]];
  for(let s=0;s<4;s++) need[s]=s===seat?0:L;
  for(const p of plays) if(p.seat!==seat) need[p.seat]=Math.max(0,L-p.cards.length);
  for(const p of all) for(const c of p.cards) hs[p.seat].push(typeOf(c));
  view.hand.forEach(c=>hs[seat].push(typeOf(c)));
  const pool=[]; for(let t=0;t<54;t++) for(let k=cnt[t];k<2;k++) pool.push(t);
  if(pool.length<need[0]+need[1]+need[2]+need[3]) return {skip:'没见过的牌不够补满别家手牌'};
  const rng=KERN.makeRng(12345); for(let i=pool.length-1;i>0;i--){ const j=(rng()*(i+1))|0; const x=pool[i]; pool[i]=pool[j]; pool[j]=x; }
  let q=0; for(let s=0;s<4;s++) for(let k=0;k<need[s];k++) hs[s].push(pool[q++]);
  KERN.reset(st,hs,buried.map(typeOf),tsOf(tr),tr.rank,view.declSeat);
  const first=all.length?all[0].seat:seat; st.leader=st.cur=first;
  for(const p of all){
    if(st.cur!==p.seat) return {skip:'历史出牌顺序对不上(轮到的座位与场景不符)'};
    const ts=p.cards.map(typeOf).sort((a,b)=>a-b); KBUF[0]=ts.length; for(let k=0;k<ts.length;k++) KBUF[1+k]=ts[k];
    if(st.nPlays===0){
      if(rawLead) KERN.playLeadRaw(st,KBUF,0);
      else if(KERN.playLead(st,KBUF,0)!==0) return {skip:'历史里的领出内核不认(甩牌不成立)'};
    } else KERN.playFollow(st,KBUF,0);
  }
  if(st.cur!==seat) return {skip:'重放后轮到的不是被问的座位'};
  if((st.nPlays===0)!==(plays.length===0)) return {skip:'重放后本墩状态与场景不符'};
  return {};
}
module.exports={rebuildFromView,typeOf,tsOf};

};
__defs["cand-net"]=function(module,exports,require){
/* ai3/cand-net.js —— 「局面 + 一组候选 → 每个候选的分」网络的无依赖前向(Float32),扣底 / 亮主两个网络共用(结构同 net.js,维数 / 缩放 / 输出个数来自 manifest)。
 *   const net=CandNet.load('ai3/out/bury-v1');
 *   net.scores(S,C,nc,out,out2)   S:Uint8Array(SD) 局面行;C:nc 个候选行拼接 Uint8Array(nc*CD);out:Float32Array(>=nc);out2(可选):第二个输出头(亮主:边际分)
 * 结构:ctx=ReLU(e2·ReLU(e1·x));每个候选 h=ReLU(wa·ctx+wb·c);h=ReLU(c2·h);分=o·h(o 有 nout 行)。输入行按稀疏累加。 */
'use strict';
const fs=require('fs'), path=require('path');
class CandNet{
  constructor(man,buf){
    const T={}; for(const t of man.tensors) T[t.name]=buf.subarray(t.offset,t.offset+t.n);
    this.man=man; this.SD=man.SD; this.CD=man.CD; this.h1=man.h1; this.h2=man.h2; this.nout=man.nout||1;
    const {SD,CD,h1,h2,nout}=this;
    this.e1T=new Float32Array(SD*h1); for(let o=0;o<h1;o++) for(let i=0;i<SD;i++) this.e1T[i*h1+o]=T['e1.weight'][o*SD+i];
    this.e1b=T['e1.bias'];
    this.wbT=new Float32Array(CD*h2); for(let o=0;o<h2;o++) for(let i=0;i<CD;i++) this.wbT[i*h2+o]=T['wb.weight'][o*CD+i];
    const tr=(W,o,i)=>{ const r=new Float32Array(o*i); for(let a=0;a<o;a++) for(let b=0;b<i;b++) r[b*o+a]=W[a*i+b]; return r; };
    this.e2T=tr(T['e2.weight'],h1,h1); this.e2b=T['e2.bias'];
    this.waT=tr(T['wa.weight'],h2,h1); this.wab=T['wa.bias'];
    this.c2T=tr(T['c2.weight'],h2,h2); this.c2b=T['c2.bias'];
    this.ow=T['o.weight']; this.ob=T['o.bias'];          // (nout,h2) / (nout)
    this.a1=new Float32Array(h1); this.ctx=new Float32Array(h1); this.a=new Float32Array(h2);
    this.h=new Float32Array(h2); this.h3=new Float32Array(h2);
    this.ss=Float32Array.from(man.sscale); this.cs=Float32Array.from(man.cscale);
  }
  static load(dir){
    const man=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));
    const raw=fs.readFileSync(path.join(dir,'weights.f32'));
    return new CandNet(man,new Float32Array(raw.buffer,raw.byteOffset,raw.length>>2));
  }
  scores(S,C,nc,out,out2){
    const {SD,CD,h1,h2,nout,e1T,e1b,e2T,e2b,waT,wab,wbT,c2T,c2b,ow,ob,a1,ctx,a,h,h3,ss,cs}=this;
    a1.set(e1b);
    for(let i=0;i<SD;i++){ const v=S[i]; if(v===0) continue; const x=v*ss[i], o=i*h1; for(let k=0;k<h1;k++) a1[k]+=x*e1T[o+k]; }
    ctx.set(e2b);
    for(let i=0;i<h1;i++){ const x=a1[i]; if(x<=0) continue; const o=i*h1; for(let k=0;k<h1;k++) ctx[k]+=x*e2T[o+k]; }
    a.set(wab);
    for(let i=0;i<h1;i++){ const x=ctx[i]; if(x<=0) continue; const o=i*h2; for(let k=0;k<h2;k++) a[k]+=x*waT[o+k]; }
    for(let j=0;j<nc;j++){
      h.set(a); const base=j*CD;
      for(let i=0;i<CD;i++){ const v=C[base+i]; if(v===0) continue; const x=v*cs[i], o=i*h2; for(let k=0;k<h2;k++) h[k]+=x*wbT[o+k]; }
      h3.set(c2b);
      for(let i=0;i<h2;i++){ const x=h[i]; if(x<=0) continue; const o=i*h2; for(let k=0;k<h2;k++) h3[k]+=x*c2T[o+k]; }
      let sc=ob[0]; for(let k=0;k<h2;k++){ const y=h3[k]; if(y>0) sc+=ow[k]*y; }
      out[j]=sc;
      if(nout>1&&out2){ let s2=ob[1]; for(let k=0;k<h2;k++){ const y=h3[k]; if(y>0) s2+=ow[h2+k]*y; } out2[j]=s2; }
    }
    return out;
  }
}
module.exports=CandNet;

};
__defs["bid-feat"]=function(module,exports,require){
/* ai3/bid-feat.js —— 亮主网络的特征(数据导出 / 训练导出 / 推理共用这一份)。
 * 一个决策 = 引擎 aiDeclDecide 在一个调用点上的「裸判断」(不含界面的骰子):不动 / 亮哪个 / 加固。
 *   局面 S:已发到手的牌(每门 17 维:13 个点数的张数 + 级牌张数 one-hot + 非级牌门长;大小王张数;级牌总数)、已发张数、此刻是否「到点复判」(now)、
 *     主牌级数、双方队伍级数、各自是否撞关卡、有没有定庄 / 庄家与先手相对我的座位、当前亮主(无 / 我 / 队友 / 对手 + 强度 + 花色)、是否发生过造反。
 *   候选:[不动] + 合法选项(D.legal():含加固项 re),每个候选:是否不动、花色 one-hot(S H D C 无主)、强度 one-hot、是否加固、是否压别人、花色是否同当前亮主、
 *     是否「有对却亮单张」、该花色那一门的 17 维拷贝、强度比当前高几档。
 * 花色置换增广:局面里 4 门的块、当前亮主花色 one-hot 的前 4 位、候选花色 one-hot 的前 4 位同步换位(layout() 给出下标),标签不变。
 * 全部整数行(Uint8),反量化系数在 SSCALE / CSCALE。 */
'use strict';
const SUITC='SHDC', PS=17, GATES=[2,5,10,13];
let SD=0; const SSCALE=[]; const OFF={};
const field=(name,len,scale)=>{ OFF[name]=SD; for(let i=0;i<len;i++) SSCALE.push(scale||1); SD+=len; };
{ OFF.suit=0; for(let s=0;s<4;s++) for(let j=0;j<PS;j++) SSCALE.push(j===16?1/12:1); SD=4*PS; }     // 4 门 × 17(最后一维是门长)
field('bj',3); field('sj',3); field('nLevel',1,1/8);
field('dealt',1,1/250); field('nvis',1,1/250); field('now',1);
field('rank',13); field('myLv',13); field('oppLv',13); field('myGate',1); field('oppGate',1);
field('dealerKnown',1); field('dealerRel',4); field('firstRel',4);
field('curKind',4); field('curStr',4); field('curSuit',5); field('rebel',1);
/* 候选特征版本:v2 = 32 维(纯局面);v3 = 40 维 = v2 + 引擎提示 8 维(见 ai3/bid-hints.js,rec.hints)。manifest 里 featVer 标版本,没有就是 v2。 */
const CD2=32, CD3=40, CD=CD3;
const CDV=ver=>ver>=3?CD3:CD2;
const mkCScale=ver=>{ const c=new Array(CDV(ver)).fill(1); c[31]=1/250; if(ver>=3) for(const i of [32,33,37,38]) c[i]=1/40; return c; };
const CSCALE=mkCScale(3), CSCALE2=mkCScale(2);
const qm=x=>Math.min(250,Math.round(4*x));
const q=x=>{ x=Math.round(x*250); return x<0?0:x>250?250:x; };

/* 一个合法选项 → (花色下标 0..4, 强度, re) */
const suitIdx=s=>s===null||s===undefined?4:SUITC.indexOf(s);

/* rec:{vis:[牌种],seat,trumpRank,dealt,now,dealerKnown,dealer,first,levels,rebel,cur:{seat,suit,strength}|null,legal:[{suit,strength,re?}],gates?}
 * 写 S(SD)和 C(nc*CD),返回候选数 nc(含「不动」,下标 0)。ver=3 时 rec.hints 必须有(见 bid-hints.js),CD=40:
 *   32/33 = 引擎边际 m 的正 / 负部分(min(250,round(4|m|)),缩放 1/40;「不动」候选上放引擎最高分选项的边际)、34 = 是引擎最高分选项、35 = 引擎会动它(最高分且过门槛)、
 *   36 = 引擎选这个加固、37/38 = 加固项上 asPair−asSingle 的正 / 负部分(同 32/33 口径)、39 = 引擎什么都不做(只在「不动」候选上)。 全是花色无关的维度。 */
const CNT=new Uint8Array(54);
function suitBlock(rec,tr,s,out,o){
  for(let r=2;r<=14;r++) out[o+r-2]=CNT[s*13+r-2];
  const nl=CNT[s*13+tr-2]; out[o+13+Math.min(nl,2)]=1;
  let len=0; for(let r=2;r<=14;r++) if(r!==tr) len+=CNT[s*13+r-2];
  out[o+16]=len;
}
function feat(rec,S,C,ver){
  ver=ver||2; const CD=CDV(ver), hn=ver>=3?rec.hints:null;
  if(ver>=3&&!hn) throw new Error('v3 特征需要 rec.hints');
  S.fill(0,0,SD);
  CNT.fill(0); for(const t of rec.vis) CNT[t]++;
  const tr=rec.trumpRank, seat=rec.seat;
  let nl=0;
  for(let s=0;s<4;s++){ suitBlock(rec,tr,s,S,s*PS); nl+=CNT[s*13+tr-2]; }
  S[OFF.bj+Math.min(CNT[53],2)]=1; S[OFF.sj+Math.min(CNT[52],2)]=1; S[OFF.nLevel]=nl;
  S[OFF.dealt]=q(rec.dealt/100); S[OFF.nvis]=q(rec.vis.length/25); S[OFF.now]=rec.now?1:0;
  S[OFF.rank+tr-2]=1;
  const lv=rec.levels, my=lv[seat&1], op=lv[1-(seat&1)], gates=rec.gates||GATES;
  S[OFF.myLv+my-2]=1; S[OFF.oppLv+op-2]=1; S[OFF.myGate]=gates.includes(my)?1:0; S[OFF.oppGate]=gates.includes(op)?1:0;
  S[OFF.dealerKnown]=rec.dealerKnown?1:0;
  if(rec.dealerKnown&&rec.dealer>=0) S[OFF.dealerRel+((rec.dealer-seat)&3)]=1;
  S[OFF.firstRel+((rec.first-seat)&3)]=1;
  const cur=rec.cur;
  if(!cur) S[OFF.curKind]=1;
  else{ S[OFF.curKind+(cur.seat===seat?1:cur.seat%2===seat%2?2:3)]=1; S[OFF.curStr+cur.strength-1]=1; S[OFF.curSuit+suitIdx(cur.suit)]=1; }
  S[OFF.rebel]=rec.rebel?1:0;
  // 候选:0 = 不动
  let nc=1; C.fill(0,0,CD); C[0]=1;
  if(hn){
    const mt=hn.top>=0?hn.m[hn.top]:0; C[32]=qm(Math.max(0,mt)); C[33]=qm(Math.max(0,-mt));
    C[39]=(hn.reIdx<0&&!(hn.top>=0&&hn.pass))?1:0;
  }
  for(const o of rec.legal){
    const b=nc*CD, si=suitIdx(o.suit); C.fill(0,b,b+CD);
    C[b+1+si]=1; C[b+6+o.strength-1]=1;
    const re=o.re?1:0; C[b+10]=re;
    C[b+11]=(cur&&!re&&cur.seat!==seat)?1:0;
    C[b+12]=(cur&&si===suitIdx(cur.suit))?1:0;
    const n=si<4?CNT[si*13+tr-2]:0;
    C[b+13]=(o.strength===1&&n>=2)?1:0;
    if(si<4) for(let j=0;j<PS;j++) C[b+14+j]=S[si*PS+j];
    C[b+31]=q(Math.max(0,o.strength-(cur?cur.strength:0))/4);
    if(hn){
      const li=nc-1;
      if(re){ C[b+36]=hn.reIdx===li?1:0; C[b+37]=qm(Math.max(0,hn.rm)); C[b+38]=qm(Math.max(0,-hn.rm)); }
      else{ const m=hn.m[li]; C[b+32]=qm(Math.max(0,m)); C[b+33]=qm(Math.max(0,-m)); C[b+34]=hn.top===li?1:0; C[b+35]=(hn.top===li&&hn.pass)?1:0; }
    }
    nc++;
  }
  return nc;
}
/* 增广用下标:SPERM[π] 把局面行换位(新[j]=旧[SIDX[π][j]]),CPERM[π] 同理。π = 花色置换(旧花色 s → 新花色 π[s]) */
function layout(ver){
  const CD=CDV(ver||3);
  const perms=[]; (function gen(a,rest){ if(!rest.length){ perms.push(a.slice()); return; } for(let i=0;i<rest.length;i++) gen(a.concat(rest[i]),rest.filter((_,k)=>k!==i)); })([],[0,1,2,3]);
  const sidx=perms.map(p=>{ const idx=[...Array(SD).keys()];
    for(let s=0;s<4;s++){ for(let j=0;j<PS;j++) idx[p[s]*PS+j]=s*PS+j; idx[OFF.curSuit+p[s]]=OFF.curSuit+s; } return idx; });
  const cidx=perms.map(p=>{ const idx=[...Array(CD).keys()]; for(let s=0;s<4;s++) idx[1+p[s]]=1+s; return idx; });
  return {SD,CD,perms,sidx,cidx};
}
module.exports={SD,CD,CD2,CD3,CDV,PS,OFF,SSCALE:Float32Array.from(SSCALE),CSCALE:Float32Array.from(CSCALE),CSCALE2:Float32Array.from(CSCALE2),mkCScale,feat,layout,GATES,suitIdx,SUITC};

};
__defs["bid-hints"]=function(module,exports,require){
/* ai3/bid-hints.js —— 引擎自己对每个合法选项的判断(亮主网络 v3 的候选特征)。
 *   const {pre,h}=BH.engineHints(E,D,legal);
 *   pre = 与 opening.js enginePre(E,D) 逐字相同的裸判断 {re,d:{opt,margin,pass}|null}(同一套引擎函数,没有重写公式);
 *   h   = {m:[每个 legal 选项的边际 m_o = scoreDeclOption(D,o).score − base − th(加固项为 0)],  量化到 1/16
 *          top:引擎最高分选项在 legal 里的下标(没有非加固选项 → -1),
 *          pass:top 的边际 ≥ 0(= aiDeclDecide 的 pass,用精确值判,不看量化后的数),
 *          reIdx:引擎选加固的那个 legal 下标(asPair>asSingle),否则 -1,
 *          hasRe:此刻能加固(canReinforce2),
 *          rm:asPair − asSingle(量化到 1/16;不能加固时 0)}
 * legal = D.legal()(opening.js:加固项在最前,其后是 declOptions(+王对)里压得过的,顺序与 aiDeclDecide 的 legal 一致)。
 * 引擎自己的 legal(含 hasPair 标记)用同样的函数重建,按顺序一一对应。base / th 取自 aiDeclDecide 的返回(baseline / threshold),不重算。 */
'use strict';
const Q=16, QMAX=32000;
const qz=x=>Math.max(-QMAX,Math.min(QMAX,Math.round(x*Q)))/Q;
function engineHints(E,D,legal){
  let re=null, hasRe=false, rm=0, reIdx=-1;
  if(E.canReinforce2(D.curDecl,D.seat,D.vis,D.trumpRank,D.rebelHappened)){
    hasRe=true;
    const asPair=E.scoreDeclOption(D,{suit:D.curDecl.suit,strength:2}).score;
    const asSingle=E.scoreDeclOption(D,{suit:D.curDecl.suit,strength:1,hasPair:true}).score;
    rm=qz(asPair-asSingle);
    if(asPair>asSingle) re={suit:D.curDecl.suit,strength:2};
  }
  const d=E.aiDeclDecide(D);
  const pre={re,d:d?{opt:d.opt,margin:d.score-d.threshold,pass:d.pass}:null};
  const m=new Array(legal.length).fill(0);
  let top=-1;
  const nre=legal.length&&legal[0].re?1:0;
  if(nre&&re) reIdx=0;
  if(d){
    const cands=[...E.declOptions(D.vis,D.trumpRank)], jp=E.jokerPairOf(D.vis); if(jp) cands.push(jp);
    const eo=cands.filter(o=>E.canOverride(D.curDecl,o,D.seat));
    if(eo.length!==legal.length-nre) throw new Error('bid-hints: 引擎选项数与 legal 不一致');
    const dm=d.score-d.threshold;
    for(let i=0;i<eo.length;i++){
      const o=eo[i], li=nre+i;
      if(o.suit!==legal[li].suit||o.strength!==legal[li].strength) throw new Error('bid-hints: 选项顺序与 legal 不一致');
      const isTop=o.suit===d.opt.suit&&o.strength===d.opt.strength&&!!o.hasPair===!!d.opt.hasPair;
      if(isTop) top=li;
      m[li]=isTop?dm:(eo.length===1?dm:E.scoreDeclOption(D,o).score-d.baseline-d.threshold);
    }
    for(let i=0;i<m.length;i++) if(!(nre&&i===0)) m[i]=qz(m[i]);
    if(top<0) throw new Error('bid-hints: 找不到引擎最高分选项');
  }
  const h={m,top,pass:!!(d&&d.pass),reIdx,hasRe,rm};
  return {pre,h};
}
/* 校验:hints 与 enginePre 逐项一致(给检查脚本用)。返回错误描述或 null。 */
function check(E,D,legal,enginePre){
  const A=enginePre(E,D), {pre,h}=engineHints(E,D,legal);
  const same=(a,b)=>(!a&&!b)||(a&&b&&a.suit===b.suit&&a.strength===b.strength);
  if(!same(A.re,pre.re)) return 're 不一致';
  if(!A.d!==!pre.d) return 'd 有无不一致';
  if(A.d){ if(!same(A.d.opt,pre.d.opt)||A.d.pass!==pre.d.pass||A.d.margin!==pre.d.margin) return 'd 不一致';
    if(h.top<0||!same(legal[h.top],A.d.opt)) return 'top 不是引擎选项';
    if(h.pass!==A.d.pass) return 'pass 不一致';
    // top 的量化边际必须是所有选项里最大的(并列允许),符号与 pass 一致
    const mt=h.m[h.top]; for(let i=0;i<h.m.length;i++) if(!(legal[i].re)&&h.m[i]>mt+1e-9) return '有选项边际高于 top';
    if(A.d.pass&&mt<-0.0625-1e-9) return 'pass 但边际为负'; if(!A.d.pass&&mt>0.0625+1e-9) return '不动但边际为正'; }
  if(h.reIdx>=0!==!!A.re) return 'reIdx 与 re 不一致';
  return null;
}
module.exports={engineHints,check,Q};

};
__defs["bid-policy"]=function(module,exports,require){
/* ai3/bid-policy.js —— 亮主策略:替换引擎 aiDeclDecide 的「裸判断」(不含界面的骰子;骰子由环境在决策器之后加,见 opening.js applyDice)。
 *   const P=new BidPolicy(CandNet.load(dir),rng);
 *   const r=P.decide(D,{sample:false});        // D = opening.js 给决策器的上下文(vis 牌对象、seat、trumpRank、curDecl、dealerKnown、dealer、firstTaker、levels、gates、rebelHappened、dealt、now、legal())
 *   r = {opt, pass, re, margin, score, threshold, logp, chosen, nc, feat}
 *     · opt:选中的选项 {suit,strength[,hasPair]}(不动时 = 分最高的非「不动」候选,同 aiDeclDecide 在 pass=false 时仍返回 opt;没有合法选项时 null);
 *     · pass:要不要动(= 选中的不是「不动」);re:选中的是加固项(此时 opt = {suit,strength:2});
 *     · margin:边际头预测的 score−threshold(≥0,环境用它算 0.45+margin/40 的骰子);score / threshold 为兼容 aiDeclDecide 的形状(score = margin,threshold = 0;不动时 margin = −1);
 *     · logp:选中候选的对数概率(softmax 在 [不动, ...合法选项] 上;没有合法选项时 0、不前向);feat = {S,C,nc,chosen}(PPO 学习器重算 logp 用;legal 为空时 null)。
 *   decideRec(rec,opts):同上,rec 是 bid-feat.js 的记录形状(评估 / 数据回放用)。
 * v3 另返回 hints(= rec.hints:引擎对每个合法选项的边际 m、top、pass …,见 bid-hints.js),RL 环境用它做骰子的边际(与权重无关)。
 * 特征版本取自 manifest.featVer(没有 = 2 = 纯局面候选特征,CD=32);v3(CD=40)的候选带引擎提示(ai3/bid-hints.js),
 * 所以 v3 的构造要给 E(块① 导出),decide(D) 里现算;decideRec(rec) 用 rec.hints(数据记录里带着)。
 *   const P=BidPolicy.load(dir,E,rng) */
'use strict';
const BF=require('./bid-feat.js'), BH=require('./bid-hints.js');
class BidPolicy{
  static load(dir,E,rng){ return new BidPolicy(require('./cand-net.js').load(dir),rng,E); }
  constructor(net,rng,E){
    const ver=(net.man&&net.man.featVer)||2, CD=BF.CDV(ver);
    if(net.SD!==BF.SD||net.CD!==CD) throw new Error('亮主网络维数与 bid-feat.js 不一致');
    if(ver>=3&&!E) throw new Error('亮主网络 v3 需要引擎 E(算引擎提示)');
    this.net=net; this.rng=rng||Math.random; this.ver=ver; this.CD=CD; this.E=E||null;
    this.S=new Uint8Array(BF.SD); this.C=new Uint8Array(32*CD); this.sc=new Float32Array(32); this.mg=new Float32Array(32);
  }
  decide(D,opts){
    const legal=D.legal();
    const hints=this.ver>=3&&legal.length?BH.engineHints(this.E,D,legal).h:undefined;
    return this.decideRec({hints,vis:D.vis.map(c=>c.id%54),seat:D.seat,trumpRank:D.trumpRank,dealt:D.dealt,now:D.now,dealerKnown:D.dealerKnown,dealer:D.dealer,
      first:D.firstTaker,levels:D.levels,rebel:D.rebelHappened,cur:D.curDecl,legal,gates:D.gates},opts);
  }
  decideRec(rec,opts){
    const legal=rec.legal, sample=!!(opts&&opts.sample);
    if(!legal.length) return {opt:null,pass:false,re:false,margin:-1,score:-1,threshold:0,logp:0,chosen:0,nc:1,feat:null};
    const {S,C,sc,mg}=this, nc=BF.feat(rec,S,C,this.ver);
    this.net.scores(S,C,nc,sc,mg);
    let m=-Infinity; for(let i=0;i<nc;i++) if(sc[i]>m) m=sc[i];
    let z=0; for(let i=0;i<nc;i++) z+=Math.exp(sc[i]-m);
    let ch=0;
    if(sample){ let r=this.rng()*z; ch=nc-1; for(let i=0;i<nc;i++){ r-=Math.exp(sc[i]-m); if(r<0){ ch=i; break; } } }
    else for(let i=1;i<nc;i++) if(sc[i]>sc[ch]) ch=i;
    const logp=sc[ch]-m-Math.log(z);
    let top=ch; if(top===0){ top=1; for(let i=2;i<nc;i++) if(sc[i]>sc[top]) top=i; }
    const o=legal[top-1], opt={suit:o.suit,strength:o.strength};
    if(o.strength===1&&!o.re){ let n=0; for(const t of rec.vis) if(t<52&&(t/13|0)===BF.suitIdx(o.suit)&&t%13+2===rec.trumpRank) n++; if(n>=2) opt.hasPair=true; }
    const pass=ch>0, margin=pass?Math.min(40,Math.max(0,mg[ch]*10)):-1;
    return {opt,pass,re:pass&&!!o.re,margin,score:margin,threshold:0,logp,chosen:ch,nc,hints:rec.hints,feat:{S:Uint8Array.from(S),C:Uint8Array.from(C.subarray(0,nc*this.CD)),nc,chosen:ch}};
  }
}
module.exports=BidPolicy;

};
__defs["bury-feat"]=function(module,exports,require){
/* ai3/bury-feat.js —— 扣底网络的特征(数据导出 / 训练导出 / 推理共用这一份)。
 * 一次扣底 = 庄家 33 张里逐张挑 8 张(自回归 8 步)。每一步:
 *   局面 S(SD 维):手里 33 张按「相对主」的牌槽(feat.js slotTab:有主时主花色排第一,其余按 S H D C;牌槽 54 = 4 门 × 12 + 4 个级牌槽 + 小王 + 大王)的张数 H、
 *     已挑的张数 X、级数 one-hot、无主标志、已挑几张 one-hot、5 个有效花色组(4 门 + 主)各自的剩余张数 / 剩余分 / 原始张数 / 原始分;
 *   候选 = 还剩的**不同牌种**(牌槽升序),每个 CD 维:牌槽 one-hot + 剩几张 + 原本是不是一对 + 是否已挑过 + 是否主 + 分 + 所在组的剩余 / 原始张数 + 组剩余分 +
 *     组内大小位置 + 组内比它大 / 小的剩余张数 + 是不是组内最大 + 「埋完它这门就断」+ 相邻对子数。
 * 全部整数行(Uint8),每维的反量化系数在 SSCALE / CSCALE。无主时 4 门平权(组 0..3),有主时组 0 空(主花色并进主组 4)。 */
'use strict';
const F=require('./feat.js');
const SUITC='SHDC';
const O_H=0, O_X=54, O_LV=108, O_NT=121, O_K=122, O_GL=130, O_GP=135, O_GL0=140, O_GP0=145, SD=150, CD=69;
const SSCALE=new Float32Array(SD).fill(1), CSCALE=new Float32Array(CD).fill(1);
for(let i=0;i<5;i++){ SSCALE[O_GL+i]=1/12; SSCALE[O_GL0+i]=1/12; SSCALE[O_GP+i]=1/30; SSCALE[O_GP0+i]=1/30; }
CSCALE[59]=1/10; CSCALE[60]=1/12; CSCALE[61]=1/12; CSCALE[62]=1/30; CSCALE[63]=1/15; CSCALE[64]=1/12; CSCALE[65]=1/12;

/* 牌槽 → 有效花色组(0..3 门,4 主)/ 组内大小位次。两种形状:有主(T)/ 无主(N) */
const SHAPE=[null,null];
function shape(nt){
  let s=SHAPE[nt?1:0]; if(s) return s;
  const gid=new Uint8Array(54), pw=new Uint8Array(54), grp=[[],[],[],[],[]];
  for(let sl=0;sl<54;sl++){
    let g, p;
    if(sl<48){ const c=(sl/12)|0; p=sl%12; g=(!nt&&c===0)?4:c; }
    else if(sl<52){ g=4; p=(!nt&&sl===48)?13:12; }
    else { g=4; p=sl===52?14:15; }
    gid[sl]=g; pw[sl]=p; grp[g].push(sl);
  }
  s={gid,pw,grp}; SHAPE[nt?1:0]=s; return s;
}
const INV=new Map();
function inverse(ts,level){
  const key=ts*16+level; let t=INV.get(key); if(t) return t;
  const slot=F.slotTab(ts,level).slot; t=new Uint8Array(54); for(let ty=0;ty<54;ty++) t[slot[ty]]=ty;
  INV.set(key,t); return t;
}

/* 一次扣底的上下文。types:33 张的牌种(id%54);ts:0..3 = SHDC,4 = 无主;level:主牌级数(2..14) */
function mkCtx(types,ts,level){
  const tab=F.slotTab(ts,level), nt=ts>=4, sh=shape(nt);
  const H=new Uint8Array(54), X=new Uint8Array(54);
  for(const t of types) H[tab.slot[t]]++;
  const c={ts,level,nt,tab,sh,pts:tab.pts,inv:inverse(ts,level),H,X,k:0,cslot:new Uint8Array(54),
    gl0:new Uint8Array(5),gp0:new Uint8Array(5)};
  for(let sl=0;sl<54;sl++) if(H[sl]){ const g=sh.gid[sl]; c.gl0[g]+=H[sl]; c.gp0[g]+=H[sl]*tab.pts[sl]; }
  return c;
}
/* 当前一步的局面行 S(SD)+ 候选行 C(nc*CD)。返回候选数 nc,候选的牌槽在 c.cslot[0..nc) */
function step(c,S,C){
  const {H,X,sh,pts,gl0,gp0}=c, gid=sh.gid, pw=sh.pw;
  S.fill(0,0,SD);
  const gl=[0,0,0,0,0], gp=[0,0,0,0,0], R=new Uint8Array(54);
  for(let sl=0;sl<54;sl++){ S[O_H+sl]=H[sl]; S[O_X+sl]=X[sl]; const r=H[sl]-X[sl]; R[sl]=r; if(r){ gl[gid[sl]]+=r; gp[gid[sl]]+=r*pts[sl]; } }
  S[O_LV+c.level-2]=1; S[O_NT]=c.nt?1:0; S[O_K+Math.min(c.k,7)]=1;
  for(let g=0;g<5;g++){ S[O_GL+g]=gl[g]; S[O_GP+g]=gp[g]; S[O_GL0+g]=gl0[g]; S[O_GP0+g]=gp0[g]; }
  let nc=0;
  for(let sl=0;sl<54;sl++){
    const r=R[sl]; if(!r) continue;
    const o=nc*CD, g=gid[sl], p=pw[sl];
    C.fill(0,o,o+CD);
    C[o+sl]=1; C[o+53+r]=1;                          // 54:r==1  55:r==2
    C[o+56]=H[sl]===2?1:0; C[o+57]=X[sl]; C[o+58]=g===4?1:0; C[o+59]=pts[sl];
    C[o+60]=gl[g]; C[o+61]=gl0[g]; C[o+62]=gp[g]; C[o+63]=p;
    let hi=0, lo=0;
    for(const u of sh.grp[g]){ const ru=R[u]; if(!ru||u===sl) continue; if(pw[u]>p) hi+=ru; else if(pw[u]<p) lo+=ru; }
    C[o+64]=hi; C[o+65]=lo; C[o+66]=hi===0?1:0; C[o+67]=gl[g]===r?1:0;
    if(g<4&&H[sl]===2){ let a=0; if(sl>0&&gid[sl-1]===g&&H[sl-1]===2) a++; if(sl<53&&gid[sl+1]===g&&H[sl+1]===2) a++; C[o+68]=a; }
    c.cslot[nc++]=sl;
  }
  return nc;
}
/* 选了第 i 个候选(牌槽 cslot[i]) */
function take(c,i){ c.X[c.cslot[i]]++; c.k++; }

module.exports={SD,CD,SSCALE,CSCALE,mkCtx,step,take,shape,inverse,SUITC};

};
__defs["bury-policy"]=function(module,exports,require){
/* ai3/bury-policy.js —— 扣底策略:33 张里逐张挑 8 张(自回归,每步在「还剩的不同牌种」上 softmax)。
 *   const P=new BuryPolicy(CandNet.load(dir),rng);
 *   const r=P.choose(hand33,trump,ctx,{sample:false});   // hand33:牌对象({id,...})33 张;trump:{suit|null,rank};ctx 目前不用(留给以后加级数 / 关卡)
 *   r = {cards: 8 张牌对象(都在 hand33 里、互不相同), logp: 8 步对数概率之和, types: 8 个牌种(按挑的先后),
 *        steps: [{S:Uint8Array(SD),C:Uint8Array(nc*CD),nc,chosen,logp}] —— 每步的特征行和选了第几个候选,PPO 学习器可据此重算 logp}
 * sample=false 取 argmax;sample=true 按 softmax 采样(用 P.rng)。record:false 不拷贝每步特征(省一点分配)。 */
'use strict';
const BF=require('./bury-feat.js');
const SUITC='SHDC', NMAX=64;
class BuryPolicy{
  constructor(net,rng){
    if(net.SD!==BF.SD||net.CD!==BF.CD) throw new Error('扣底网络维数与 bury-feat.js 不一致');
    this.net=net; this.rng=rng||Math.random;
    this.S=new Uint8Array(BF.SD); this.C=new Uint8Array(NMAX*BF.CD); this.sc=new Float32Array(NMAX);
  }
  choose(hand,trump,ctx,opts){
    const sample=!!(opts&&opts.sample), record=!(opts&&opts.record===false), n=8;
    const types=hand.map(c=>c.id%54), ts=trump.suit?SUITC.indexOf(trump.suit):4;
    const bc=BF.mkCtx(types,ts,trump.rank), S=this.S, C=this.C, sc=this.sc, steps=record?[]:null;
    let logp=0; const outTypes=[];
    for(let k=0;k<n;k++){
      const nc=BF.step(bc,S,C);
      this.net.scores(S,C,nc,sc);
      let m=-Infinity; for(let i=0;i<nc;i++) if(sc[i]>m) m=sc[i];
      let z=0; for(let i=0;i<nc;i++) z+=Math.exp(sc[i]-m);
      let ch=0;
      if(sample){ let r=this.rng()*z; ch=nc-1; for(let i=0;i<nc;i++){ r-=Math.exp(sc[i]-m); if(r<0){ ch=i; break; } } }
      else for(let i=1;i<nc;i++) if(sc[i]>sc[ch]) ch=i;
      const lp=sc[ch]-m-Math.log(z); logp+=lp;
      if(record) steps.push({S:Uint8Array.from(S),C:Uint8Array.from(C.subarray(0,nc*BF.CD)),nc,chosen:ch,logp:lp});
      outTypes.push(bc.inv[bc.cslot[ch]]);
      BF.take(bc,ch);
    }
    const used=new Set(), cards=[];
    for(const t of outTypes){ const c=hand.find(x=>x.id%54===t&&!used.has(x.id)); used.add(c.id); cards.push(c); }
    return {cards,logp,types:outTypes,steps};
  }
}
module.exports=BuryPolicy;

};
__defs["eg-worlds"]=function(module,exports,require){
/* ai3/eg-worlds.js —— 收官搜索的世界抽样:在内核状态 st 上,只用座位 me 合法知道的东西,给别家三家(+ me 不是庄家时的底)抽一副牌。
 *   const W=require('./eg-worlds.js').create();
 *   W.prep(st,me,pins)        // pins:可选,4 × Uint8Array(54)(开局里公开亮出的牌,见 bury-search.pinsFromLog;按座位、牌种计张数)
 *   W.sample(st,rng,WST)      // 把 st 拷进 WST,别家手牌(和底)换成抽出来的;返回 WST
 * 用到的公开信息:没见过的牌(K.viewInfo:2 − 自己手里 − 出过的 − 自己是庄家时的底)、已暴露的断门(有效花色,主 = 4)、
 *   各家剩余张数、亮主亮出的牌(没出掉的钉在亮牌者手里;亮牌者是庄家且已断这门 → 在底里)。
 * 可选(prep 的第 4 个参数 opt):
 *   opt.nopair —— 跟牌结构透露的「这门没对子了」:领出里有 need 对、某家这门跟满了却只跟了 cp < need 对 → 那一刻起这家这门没有对子(硬约束)。
 *   opt.kodds  —— 底牌是庄家挑的:牌类 → 进底几率比(ai3/kitty-odds.json 的 odds,牌类见 cat());先按几率比逐张挑满底,再把其余牌均匀分给三家。
 *   opt.bel    —— 读牌网络(ai3/bel-net.js):函数 (st,me,pins,W)→Float32Array(216),下标 牌种*4+位置(下家/对家/上家/底)= 一张该牌落在该位置的概率;有它时放牌权重 ∝ q·剩余容量/初始容量,底也走这条路(不用 kodds)。
 *   opt.leak   —— 只给量尺子用(偷看):把这个比例的没见过的牌钉到真实位置(opt.leakSeed 定挑哪些),看猜得更准能值多少。
 * 没用的:出牌习惯。
 * 抽法:钉住的牌先放;其余牌随机排序后逐张放,落到每个允许位置的概率 ∝ 该位置剩余容量,放之前用 Hall 条件(5 个有效花色 × 4 个位置)
 *   确认剩下的还放得下 —— 不会走进死路;分布接近、但不严格等于约束下的均匀分布。 */
'use strict';
const K=require('./kernel.js');

function create(){
  const U=new Uint8Array(54), V=new Uint8Array(20), PL=new Uint8Array(216), NP=new Uint8Array(20), KW=new Float64Array(54), CNT=new Uint8Array(216);
  const W={me:0,seats:[0,0,0],hasKit:false,cap:[0,0,0,0],allow:new Uint8Array(5),fixed:[[],[],[],[]],free:[],n0:new Int32Array(5),eff:null,usedPins:true,
    np:null,kw:null,npFail:0,q:null,cap0:null};
  /* Hall:每个有效花色子集 G,G 里剩下的牌数 ≤ G 能去的位置的剩余容量之和 */
  function feas(n,cap){
    for(let G=1;G<32;G++){
      let sn=0, sl=0;
      for(let g=0;g<5;g++) if(G>>g&1){ sn+=n[g]; sl|=W.allow[g]; }
      if(!sn) continue;
      let sc=0; for(let j=0;j<4;j++) if(sl>>j&1) sc+=cap[j];
      if(sn>sc) return false;
    }
    return true;
  }
  W.prep=function(st,me,pins,opt){
    opt=opt||{};
    K.viewInfo(st,me,U,V);
    W.np=opt.nopair?noPairs(st,NP):null;
    if(opt.kodds){ for(let t=0;t<54;t++){ const o=opt.kodds[cat(t,st.ts,st.tr)]; KW[t]=o>0?o:1e-3; } W.kw=KW; } else W.kw=null;
    PL.fill(0); for(let p=0;p<st.logLen;){ const sd=st.log[p], n=st.log[p+1]; for(let k=0;k<n;k++) PL[sd*54+st.log[p+2+k]]++; p+=2+n; }
    const eff=st.tbl.eff, decl=st.declarer, hasKit=me!==decl, seats=[1,2,3].map(k=>(me+k)&3);
    W.me=me; W.seats=seats; W.hasKit=hasKit; W.eff=eff;
    for(let g=0;g<5;g++){ let m=hasKit?8:0; for(let j=0;j<3;j++) if(!V[seats[j]*5+g]) m|=1<<j; W.allow[g]=m; }
    const build=(usePins)=>{
      const cap=[st.hn[seats[0]],st.hn[seats[1]],st.hn[seats[2]],hasKit?8:0], rem=Uint8Array.from(U), fixed=[[],[],[],[]];
      if(usePins&&pins) for(let j=0;j<3;j++){
        const s=seats[j];
        for(let t=0;t<54;t++){
          let n=pins[s][t]-PL[s*54+t]; if(n<=0) continue;
          let slot=j;
          if(V[s*5+eff[t]]){ if(s===decl&&hasKit) slot=3; else continue; }
          for(let k=0;k<n&&rem[t]>0&&cap[slot]>0;k++){ fixed[slot].push(t); rem[t]--; cap[slot]--; }
        }
      }
      const free=[], n0=new Int32Array(5);
      for(let t=0;t<54;t++) for(let k=0;k<rem[t];k++){ free.push(t); n0[eff[t]]++; }
      return {cap,fixed,free,n0};
    };
    let b=build(true); W.usedPins=true;
    const tot=b.cap[0]+b.cap[1]+b.cap[2]+b.cap[3];
    if(tot!==b.free.length) throw new Error(`eg-worlds: 没见过的牌 ${b.free.length} ≠ 容量 ${tot}`);
    if(!feas(b.n0,b.cap)){ b=build(false); W.usedPins=false; if(!feas(b.n0,b.cap)) throw new Error('eg-worlds: 约束无解'); }
    if(opt.leak>0){                                     // 量尺子用(偷看):随机把 leak 比例的没见过的牌钉到真实位置(st 须是真实状态)
      const tr=[]; for(let j=0;j<4;j++){ const c=new Int32Array(54);
        for(let t=0;t<54;t++) c[t]=j<3?st.hand[seats[j]*54+t]:(hasKit?st.kitty[t]:0);
        for(const t of b.fixed[j]) c[t]--; tr.push(c); }
      const cp=[]; for(const t of b.free){ let j=0; while(tr[j][t]<=0) j++; tr[j][t]--; cp.push([t,j]); }
      const lr=K.makeRng(((opt.leakSeed||1)*40503+17)>>>0);
      for(let i=cp.length-1;i>0;i--){ const k=(lr()*(i+1))|0; const x=cp[i]; cp[i]=cp[k]; cp[k]=x; }
      const nl=Math.round(opt.leak*cp.length), free=[], n0=new Int32Array(5), fixed=b.fixed.map(a=>a.slice()), cap=b.cap.slice();
      for(let i=0;i<cp.length;i++){ const [t,j]=cp[i]; if(i<nl){ fixed[j].push(t); cap[j]--; } else { free.push(t); n0[eff[t]]++; } }
      b={cap,fixed,free,n0};
    }
    W.cap=b.cap; W.fixed=b.fixed; W.free=b.free; W.n0=b.n0;
    W.q=null;
    if(opt.bel){ W.cap0=b.cap.slice(); W.q=opt.bel(st,me,pins,W); W.kw=null; }   // 读牌网络:q[牌种*4+位置] = 一张该牌落在该位置的概率(已按允许位置归一),放牌时权重 q·cap/cap0
    return W;
  };
  const OUT=[[],[],[],[]], BW=new Float64Array(4);
  /* 按容量逐张放(t 不能进的位置:断门、或「这门没对子」且这家已有一张 t);走进死路返回 false */
  function place(cards,n,cap,np){
    const eff=W.eff;
    for(const t of cards){
      const g=eff[t]; let m=W.allow[g];
      if(np) for(let j=0;j<3;j++) if(np[W.seats[j]*5+g]&&CNT[j*54+t]) m&=~(1<<j);
      for(;;){
        let tot=0;
        if(W.q){ for(let j=0;j<4;j++) if((m>>j&1)&&cap[j]>0){ BW[j]=(W.q[t*4+j]+1e-6)*cap[j]/W.cap0[j]; tot+=BW[j]; } else BW[j]=0; }
        else for(let j=0;j<4;j++) if(m>>j&1) tot+=cap[j];
        if(tot<=0){ if(np) return false; throw new Error('eg-worlds: 走进死路'); }
        let r=rng0()*tot, j=0, last=-1;
        if(W.q){ for(j=0;j<4;j++){ if(BW[j]<=0) continue; last=j; r-=BW[j]; if(r<0) break; } }
        else for(j=0;j<4;j++){ if(!(m>>j&1)||cap[j]<=0) continue; last=j; r-=cap[j]; if(r<0) break; }
        if(j===4) j=last;
        n[g]--; cap[j]--;
        if(feas(n,cap)){ OUT[j].push(t); CNT[j*54+t]++; break; }
        n[g]++; cap[j]++; m&=~(1<<j);
      }
    }
    return true;
  }
  let rng0=null;
  function once(rng,np){
    rng0=rng;
    const n=Int32Array.from(W.n0), cap=W.cap.slice(), eff=W.eff;
    let cards=W.free.slice();
    CNT.fill(0);
    for(let j=0;j<4;j++){ OUT[j].length=0; for(const t of W.fixed[j]){ OUT[j].push(t); CNT[j*54+t]++; } }
    if(W.kw&&cap[3]>0){                                  // 先按进底几率比挑满底(挑了会让剩下的放不下就换一张)
      const ok=new Uint8Array(cards.length); ok.fill(1);
      while(cap[3]>0){
        let tot=0; for(let i=0;i<cards.length;i++) if(ok[i]) tot+=W.kw[cards[i]];
        if(tot<=0) throw new Error('eg-worlds: 底挑不满');
        let r=rng()*tot, i=0, last=-1;
        for(i=0;i<cards.length;i++){ if(!ok[i]) continue; last=i; r-=W.kw[cards[i]]; if(r<0) break; }
        if(i===cards.length) i=last;
        const t=cards[i], g=eff[t];
        n[g]--; cap[3]--;
        if(feas(n,cap)){ OUT[3].push(t); CNT[3*54+t]++; cards.splice(i,1); ok.copyWithin(i,i+1); }
        else { n[g]++; cap[3]++; ok[i]=0; }
      }
      cards=cards.slice(0,cards.length);
    }
    for(let i=cards.length-1;i>0;i--){ const j=(rng()*(i+1))|0; const x=cards[i]; cards[i]=cards[j]; cards[j]=x; }
    return place(cards,n,cap,np);
  }
  W.sample=function(st,rng,WST){
    let ok=false;
    for(let k=0;k<30&&!ok;k++) ok=once(rng,W.np);
    if(!ok){ W.npFail++; once(rng,null); }
    K.copy(WST,st);
    for(let j=0;j<3;j++){ const s=W.seats[j], b=s*54; WST.hand.fill(0,b,b+54); for(const t of OUT[j]) WST.hand[b+t]++; }
    if(W.hasKit){ WST.kitty.fill(0); let kp=0; for(const t of OUT[3]){ WST.kitty[t]++; kp+=K.PTS[t]; } WST.kittyPts=kp; }
    return WST;
  };
  W.out=OUT;
  return W;
}
/* 牌类(相对主花色 ts、级牌 tr):J 大小王,L 级牌,T2..TA 主花色非级牌,N2..NA 副牌 */
const RK='23456789TJQKA';
function cat(t,ts,tr){
  if(t>=52) return 'J';
  const s=(t/13)|0, r=t%13+2;
  if(r===tr) return 'L';
  return (s===ts?'T':'N')+RK[r-2];
}
/* 跟牌透露的「没对子」:NP[座位*5+有效花色] = 1 */
function noPairs(st,NP){
  const eff=st.tbl.eff, lg=st.log, C=new Uint8Array(54);
  NP.fill(0);
  let p=0, i=0, ls=0, need=0;
  while(p<st.logLen){
    const sd=lg[p], n=lg[p+1];
    if((i&3)===0){
      ls=eff[lg[p+2]]; need=0;
      for(let k=0;k<n;k++) if(++C[lg[p+2+k]]===2) need++;
      for(let k=0;k<n;k++) C[lg[p+2+k]]=0;
    } else if(need>0){
      let inS=0, cp=0;
      for(let k=0;k<n;k++){ const t=lg[p+2+k]; if(eff[t]===ls){ inS++; if(++C[t]===2) cp++; } }
      for(let k=0;k<n;k++) C[lg[p+2+k]]=0;
      if(inS===n&&cp<need) NP[sd*5+ls]=1;
    }
    p+=2+n; i++;
  }
  return NP;
}
module.exports={create,cat,noPairs};

};
__defs["eg-lik"]=function(module,exports,require){
/* ai3/eg-lik.js —— 收官猜牌的「像不像」:一个抽出的世界,能多好地解释别家已经出过的牌(和庄家扣的底)。
 *   const LK=require('./eg-lik.js').create(L,K,playPol,buryNet);
 *   LK.play(WST,me,minHn)   // 从开打重放到现在:别家每次出牌(候选 > 1、出牌时手里 ≤ minHn 张)在打牌网络 softmax 下的对数概率之和
 *   LK.bury(WST)            // 底牌在扣底网络下的对数概率(8 步自回归;顺序取「每步在剩下的底牌里挑网络最想扣的」,是一个下界近似)
 * WST:抽出的世界(K 状态,别家手牌 + 底已换);开打时的手牌 = 现在的手牌 + 各自出过的牌。网络 = 我们自己的(对方真实是谁不知道)。 */
'use strict';
const BF=require('./bury-feat.js');
function create(L,K,pol,buryNet){
  const R=K.newState(), CB=new Uint8Array(64), H=[[],[],[],[]], KT=[], C=new Uint8Array(54);
  const BS=new Uint8Array(BF.SD), BC=new Uint8Array(64*BF.CD), BSC=new Float32Array(64);
  function start(W){
    for(let s=0;s<4;s++){ const h=H[s]; h.length=0; for(let t=0;t<54;t++) for(let k=0;k<W.hand[s*54+t];k++) h.push(t); }
    for(let p=0;p<W.logLen;){ const sd=W.log[p], n=W.log[p+1]; for(let k=0;k<n;k++) H[sd].push(W.log[p+2+k]); p+=2+n; }
    KT.length=0; for(let t=0;t<54;t++) for(let k=0;k<W.kitty[t];k++) KT.push(t);
  }
  function play(W,me,minHn){
    start(W);
    K.reset(R,H,KT,W.ts,W.tr,W.declarer);
    let ll=0;
    for(let p=0;p<W.logLen;){
      const sd=W.log[p], n=W.log[p+1];
      if(sd!==me&&R.hn[sd]<=minHn){
        const nc=L.evalPolicy(pol,R);
        if(nc>1){
          for(let k=0;k<n;k++) C[W.log[p+2+k]]++;
          let hit=-1;
          for(let i=0;i<nc&&hit<0;i++){ const q=K.pos[i]; if(pol.buf[q]!==n) continue;
            let ok=true; for(let k=1;k<=n;k++) if(--C[pol.buf[q+k]]<0) ok=false;
            for(let k=1;k<=n;k++) C[pol.buf[q+k]]++;
            if(ok) hit=i; }
          for(let k=0;k<n;k++) C[W.log[p+2+k]]=0;
          if(hit>=0){ let m=-Infinity; for(let i=0;i<nc;i++) if(pol.sc[i]>m) m=pol.sc[i];
            let z=0; for(let i=0;i<nc;i++) z+=Math.exp(pol.sc[i]-m); ll+=pol.sc[hit]-m-Math.log(z); }
        }
      }
      CB[0]=n; for(let k=0;k<n;k++) CB[1+k]=W.log[p+2+k];
      if(R.nPlays===0) K.playLeadRaw(R,CB,0); else K.playFollow(R,CB,0);
      p+=2+n;
    }
    return ll;
  }
  function bury(W){
    start(W);
    const d=W.declarer, types=H[d].concat(KT), bc=BF.mkCtx(types,W.ts,W.tr);
    for(const t of KT) C[t]++;
    let ll=0;
    for(let k=0;k<8;k++){
      const nc=BF.step(bc,BS,BC); buryNet.scores(BS,BC,nc,BSC);
      let m=-Infinity, ch=-1;
      for(let i=0;i<nc;i++){ if(BSC[i]>m) m=BSC[i]; const t=bc.inv[bc.cslot[i]]; if(C[t]>0&&(ch<0||BSC[i]>BSC[ch])) ch=i; }
      let z=0; for(let i=0;i<nc;i++) z+=Math.exp(BSC[i]-m);
      ll+=BSC[ch]-m-Math.log(z);
      C[bc.inv[bc.cslot[ch]]]--; BF.take(bc,ch);
    }
    return ll;
  }
  return {play,bury,R};
}
module.exports={create};

};
__defs["eg-pimc"]=function(module,exports,require){
/* ai3/eg-pimc.js —— 收官真搜索的选牌(eval-egsearch / eval-guess 共用;以后搬进浏览器也从这里搬)。
 *   const P=require('./eg-pimc.js').create({L,K,roll:<打牌网络>,buryNet:<扣底网络>,W:16,z:1,kodds:<ai3/kitty-odds.json 的 odds>});
 *   const opt=P.parse('npkw-P1');                 // 猜牌办法,见 parse
 *   const {b,gain}=P.choose(st,seat,cands,pins,opt,rs,stat,onWorld);   // cands:候选(各自 [len,牌…]),第 0 个 = 网络首选
 * 选法:抽 W 个世界(别家手牌 + 不是庄家时的底),每个候选在每个世界上用推演网络 argmax 打完,算本队效用 L.utility;
 *   候选 c 对首选的配对差均值 > z × 标准误且 > 0 才改判,取均值最大的。
 *   带似然(-P / -B)时先抽 M 个世界,按「像不像」加权,系统重抽 W 个(重复的世界只推演一次,按次数加权;标准误按有效样本数)。
 * stat(可选):ess(有效样本数 / M 之和)。onWorld(W,次数)(可选):每个用到的世界回调一次(量猜牌准头用)。noRoll:只抽世界不推演(只量准头)。 */
'use strict';
function create(o){
  const {L,K}=o, NW=o.W||16, Z=o.z===undefined?1:o.z;
  const WS=require('./eg-worlds.js').create(), LK=require('./eg-lik.js').create(L,K,o.roll,o.buryNet);
  const RST=K.newState(), WP=[], LW=new Float64Array(256), MU=new Int32Array(256);
  const P={WS,LK,lastPts:0,lastLv:0};
  /* 候选 cand 打下去,四家都 argmax 打完;返回本队效用,P.lastPts = 本队得分,P.lastLv = 净升级 */
  P.rollout=function(st,cand,seat,rseed){
    K.copy(RST,st); o.roll.rng=K.makeRng(rseed);
    if(RST.nPlays===0) K.playLead(RST,cand,0); else K.playFollow(RST,cand,0);
    while(!K.done(RST)){
      const n=L.evalPolicy(o.roll,RST), i=n>1?L.argmax(o.roll.sc,n):0, p=K.pos[i];
      if(RST.nPlays===0) K.playLead(RST,o.roll.buf,p); else K.playFollow(RST,o.roll.buf,p);
    }
    const sc=K.score(RST), team=seat&1, declTeam=RST.declarer&1, me=team===declTeam;
    P.lastPts=me?200-sc.total:sc.total;
    const defUp=sc.defendersWin?1+sc.ups:0, decUp=sc.defendersWin?0:sc.ups;
    P.lastLv=(me?decUp:defUp)-(me?defUp:decUp);
    return L.utility({total:sc.total,defendersWin:sc.defendersWin,ups:sc.ups},team,declTeam);
  };
  /* 猜牌办法 = 底子[-P β][-B β][-M m][-H h]:底子 base(均匀)/ np(+「没对子」)/ kw(+扣底几率比)/ npkw(两样);
   *   -P 按别家出牌在打牌网络下的似然加权(指数 β),-B 按底牌在扣底网络下的似然加权(有 kw 时除掉 kw 的偏置),
   *   -M 先抽 m 个世界(默认 4W),-H 只算出牌时手里 ≤ h 张的那些出牌(默认全算);
   *   bn = nopair + 读牌网络(create 的 o.bel,ai3/bel-net.js)出的每张牌落点概率;-T τ = 网络 logits 的温度(默认 1,>1 更分散)。
   *   -L f 只给量尺子用:偷看,把 f 比例的没见过的牌钉到真实位置 */
  P.parse=function(v){
    const a=v.split('-'), base={base:{},np:{nopair:true},kw:{kodds:o.kodds},npkw:{nopair:true,kodds:o.kodds},bn:{nopair:true,bel:true}}[a[0]];
    if(!base) throw new Error('未知猜牌办法 '+v);
    const r=Object.assign({},base);
    if(r.kodds===undefined&&(a[0]==='kw'||a[0]==='npkw')) throw new Error('kw 要 kodds');
    if(r.bel&&!o.bel) throw new Error('bn 要读牌网络(create 的 o.bel)');
    for(const x of a.slice(1)){ const k=x[0], val=+x.slice(1);
      if(k==='P') r.P=val; else if(k==='B') r.B=val; else if(k==='L') r.leak=val; else if(k==='M') r.M=val; else if(k==='H') r.H=val; else if(k==='T') r.T=val; else throw new Error('未知后缀 '+x); }
    if((r.P||r.B)&&!r.M) r.M=4*NW;
    if(r.H===undefined) r.H=99;
    return r;
  };
  P.choose=function(st,seat,cands,pins,opt,rs,stat,onWorld,noRoll){
    let po=opt.leak?Object.assign({},opt,{leakSeed:rs}):opt;
    if(opt.bel===true) po=Object.assign({},po,{bel:(s2,m2,p2,W2)=>o.bel.probs(s2,m2,p2,W2,opt.T||1)});
    WS.prep(st,seat,pins,po);
    const wr=K.makeRng((rs*2654435761)>>>0), M=opt.M||NW;
    while(WP.length<M) WP.push(K.newState());
    for(let m=0;m<M;m++) WS.sample(st,wr,WP[m]);
    if(opt.M){
      let mx=-Infinity;
      for(let m=0;m<M;m++){ let lw=0;
        if(opt.P) lw+=opt.P*LK.play(WP[m],seat,opt.H);
        if(opt.B&&WS.hasKit){ lw+=opt.B*LK.bury(WP[m]); if(WS.kw) for(let t=0;t<54;t++) for(let k=0;k<WP[m].kitty[t];k++) lw-=Math.log(WS.kw[t]); }
        LW[m]=lw; if(lw>mx) mx=lw; }
      let z=0, z2=0; for(let m=0;m<M;m++){ LW[m]=Math.exp(LW[m]-mx); z+=LW[m]; z2+=LW[m]*LW[m]; }
      if(stat) stat.ess=(stat.ess||0)+z*z/z2/M;
      MU.fill(0,0,M); const u0=wr()/NW; let c=0, m=0;
      for(let k=0;k<NW;k++){ const x=(u0+k/NW)*z; while(m<M-1&&c+LW[m]<x){ c+=LW[m]; m++; } MU[m]++; }
    } else MU.fill(1,0,M);
    const idx=[], mu=[]; for(let m=0;m<M;m++) if(MU[m]){ idx.push(m); mu.push(MU[m]); }
    const u=cands.map(()=>new Float64Array(idx.length));
    let sm=0, sm2=0;
    for(let i=0;i<idx.length;i++){
      const W=WP[idx[i]]; sm+=mu[i]; sm2+=mu[i]*mu[i];
      if(onWorld) onWorld(W,mu[i]);
      if(noRoll) continue;
      for(let c=0;c<cands.length;c++) u[c][i]=P.rollout(W,cands[c],seat,rs+idx[i]*17);
    }
    if(noRoll) return {b:0,gain:0};
    const neff=sm*sm/sm2;
    let b=0, gain=0;
    for(let c=1;c<cands.length;c++){
      let m=0; for(let i=0;i<idx.length;i++) m+=mu[i]*(u[c][i]-u[0][i]); m/=sm;
      let v=0; for(let i=0;i<idx.length;i++){ const d=u[c][i]-u[0][i]-m; v+=mu[i]*d*d; } v/=sm;
      const se=neff>1?Math.sqrt(v/(neff-1)):0;
      if(m>1e-9&&m>Z*se&&m>gain){ b=c; gain=m; }
    }
    return {b,gain};
  };
  return P;
}
module.exports={create};

};
__defs["eg-search"]=function(module,exports,require){
/* ai3/eg-search.js —— 收官搜索(PIMC)的一站式入口:测试版 nn 引擎(engines/build-nn.js 打包进浏览器)和验收尺子(test/ai-h2h.js 的 PNET …:eg=)共用。
 *   const ES=require('./eg-search.js');
 *   const S=ES.create({roll:<推演用 NetPolicy,独立实例>,kodds:<ai3/kitty-odds.json 的 odds>,mode:1|2|3|4,bel:<读牌网络,3 / 4 档要>});
 *   在内核状态 st 上(轮到 st.cur)刚用 pol 选完一手(pol.choose 之后 pol.sc / pol.buf / K.pos 还有效;i = 选中的下标,n = pol.lastN):
 *   const r=S.pick(st,pol,i,n,pins);   // null = 不搜(手里 > N 张 / 只有 1 个候选);否则 {ts:[牌种…],b,gain,ms}(b = 0 → 网络首选)
 *   pins=ES.pinsOf({declLog,trump,declSeat,levels,dealerKnown})   // 亮主亮出的牌,按座位钉(4 × Uint8Array(54));见 pinsOf
 * 档位(mode):1 = npkw(底牌按庄家扣法 + 「没对子」),2 = npkw-P0.1-H12(再按别家 ≤ 12 张时的出牌似然放软加权);
 *   3 = bn(猜牌改按读牌网络 ai3/bel-net.js 出的落点概率,create 要给 o.bel),4 = bn-T0.8(网络 logits 温度 0.8,更集中);没给 o.bel 直接抛错。
 *   5 = bn 且手里 ≤ 12 张就搜(v0.8.10 起;读牌 v2 让 9~12 张猜得够准,放宽才划算,见 docs/notes/ai-progress.md 12-23)。
 *   除 5 档外都是手里 ≤ 8 张;都是网络前 4 个候选、16 个世界、配对差 > 1 个标准误才改判(ai3/rl/eval-egsearch.js 量过的配置,数字见 docs/notes/ai-progress.md 12-15)。
 * 随机数种子按局面算(seedOf:出牌记录 + 座位),同一局面同一结果 —— 浏览器和 Node 逐手可对账。
 * 这里不引 ai3/rl/lib.js(它要 fs);L 垫片与它同口径:evalPolicy = pol.choose 的候选 / 特征 / 先验 / 前向,utility 同 EPS。 */
'use strict';
const K=require('./kernel.js');
const EPS=0.008;                                     // = ai3/rl/lib.js EPS = 80fen-test.html AIP.egPointsEps
const L={
  evalPolicy(pol,st){ pol.choose(st); return pol.lastN; },
  argmax(sc,n){ let b=0; for(let i=1;i<n;i++) if(sc[i]>sc[b]) b=i; return b; },
  utility(sc,myTeam,declTeam){
    const dw=sc.defendersWin, ups=sc.ups;
    const gain=dw?(declTeam===myTeam?0:1+ups):(declTeam===myTeam?ups:0);
    const lose=dw&&declTeam===myTeam?1:0;
    const myPts=declTeam===myTeam?(200-sc.total):sc.total;
    return gain-lose+EPS*myPts;
  },
};
const SPEC={1:'npkw',2:'npkw-P0.1-H12',3:'bn',4:'bn-T0.8',5:'bn'}, NOF={5:12};   // NOF:该档手里 ≤ 几张才搜(默认 8)
const now=()=>typeof performance!=='undefined'?performance.now():Date.now();

/* 局面 → 种子:出牌记录(座位、张数、牌种)+ 座位 + 庄家 + 主,FNV-1a */
function seedOf(st,seat){
  let h=2166136261;
  const mix=x=>{ h^=x&255; h=Math.imul(h,16777619); };
  mix(seat); mix(st.declarer); mix(st.ts); mix(st.tr);
  for(let p=0;p<st.logLen;p++) mix(st.log[p]);
  for(let t=0;t<54;t++) if(st.hand[seat*54+t]) mix(t*3+st.hand[seat*54+t]);
  return (h>>>0)&0x7fffffff;
}

/* 亮主亮出的牌(口径同 ai3/bury-search.js pinsFromLog,declSeat 不排除):
 *   级牌的点数 = dealerKnown ? 主的级数 : 亮牌者那队的级数(levels[座位 % 2]);
 *   没给 levels 且不是 dealerKnown 时,只钉与庄家同队的(他们的级数 = 主的级数),另一队跳过 —— 宁可不钉,不钉错。
 *   王:strength 3 = 小王对(52),4 = 大王对(53)。 */
function pinsOf(o){
  const pins=[0,1,2,3].map(()=>new Uint8Array(54));
  const tr=o.trump, lv=o.levels, dk=!!o.dealerKnown;
  for(const e of o.declLog||[]){
    if(!e||e.seat==null||e.seat<0||e.seat>3) continue;
    let t=-1, n=0;
    if(e.suit===null||e.suit===undefined||e.suit==='X'){ if(e.strength>=4){ t=53; n=2; } else if(e.strength===3){ t=52; n=2; } }
    else{
      let rank;
      if(dk) rank=tr.rank;
      else if(lv&&lv.length===2) rank=lv[e.seat%2];
      else if(o.declSeat!=null&&e.seat%2===o.declSeat%2) rank=tr.rank;
      else continue;
      const s='SHDC'.indexOf(e.suit); if(s<0||!(rank>=2&&rank<=14)) continue;
      t=s*13+rank-2; n=e.strength>=2?2:1;
    }
    if(t>=0&&pins[e.seat][t]<n) pins[e.seat][t]=n;
  }
  return pins;
}

function create(o){
  const mode=o.mode||1, N=o.N||NOF[mode]||8, KC=o.K||4;
  if(!SPEC[mode]) throw new Error('eg-search: 未知档位 '+mode);
  if(/^bn/.test(SPEC[mode])&&!o.bel) throw new Error('eg-search: 档位 '+mode+'('+SPEC[mode]+')要读牌网络 o.bel');
  const PS=require('./eg-pimc.js').create({L,K,roll:o.roll,buryNet:null,W:o.W||16,z:o.z===undefined?1:o.z,kodds:o.kodds,bel:o.bel});
  const OPT=PS.parse(SPEC[mode]);
  const S={mode,PS,stat:{n:0,chg:0,ms:0,skip:0,ess:0}};
  S.pick=function(st,pol,i,n,pins){
    const seat=st.cur;
    if(!(n>1)||st.hn[seat]>N) return null;
    const sc=pol.sc;
    const ord=[]; for(let j=0;j<n;j++) ord.push(j);
    ord.sort((a,b)=>sc[b]-sc[a]||a-b);
    if(ord[0]!==i&&sc[ord[0]]!==sc[i]){ S.stat.skip++; return null; }   // 首选不是 argmax(不该发生):不搜
    if(ord[0]!==i){ const k=ord.indexOf(i); ord[k]=ord[0]; ord[0]=i; }   // 同分时以网络实际选的那手为首选
    const cands=ord.slice(0,KC).map(j=>{ const p=K.pos[j], ln=pol.buf[p]; return pol.buf.slice(p,p+1+ln); });   // 先拷出来:推演会改 K.pos
    const t0=now(), rs=seedOf(st,seat);
    const r=PS.choose(st,seat,cands,pins,OPT,rs,S.stat);
    const ms=now()-t0;
    S.stat.n++; S.stat.ms+=ms; if(r.b) S.stat.chg++;
    return {ts:Array.from(cands[r.b].subarray(1)),b:r.b,gain:r.gain,ms};
  };
  return S;
}
module.exports={create,pinsOf,seedOf,L,SPEC,NOF};

};
__defs["bel-feat"]=function(module,exports,require){
/* ai3/bel-feat.js —— 读牌网络(belief net)的特征:唯一来源(训练数据生成、Node 推理、以后的浏览器都用这一份)。
 *   tokens(st,tk)                 —— 出牌 token:一手牌一个,与观察座位无关(整局只存一次);tk={meta:Uint8Array(TOKB*128),cards:Uint8Array(160),n,nc}
 *   position(st,me,pins,W,tk,out) —— 座位 me 的静态特征 + 掩码(+ 真实标签,st 是真实状态时);W = 已 prep(st,me,pins,{nopair:true}) 的 eg-worlds
 *   expandTokens / 常量:模型输入的展开规则(Python bel-train.py 与 bel-net.js 逐位一致)。
 * 所有量都是小整数(uint8 可存),缩放在模型里用固定常数。 */
'use strict';
const K=require('./kernel.js'), F=require('./feat.js');

/* ---- token 元数据布局(每手牌 TOKB 字节) ---- */
const TOKB=16;
const M={SEAT:0,ISLEAD:1,POS:2,LED:3,LEADN:4,LEADPAIRS:5,LEADKIND:6,WINB:7,PTSB:8,PTSIN:9,FOLLOW:10,BECOMES:11,TRICK:12,HANDB:13,DECL:14,NC:15};
/* DECL 字节:bit0 = 本人是庄家,bit1 = 本人在庄家队。WINB:0 无 / 1 = 当前最大的是本人的搭档 / 2 = 是本人的对手。
 * FOLLOW:0 领出 / 1 跟满领出花色 / 2 部分跟 / 3 完全没有领出花色且不全是主 / 4 完全没有领出花色且全是主(毙)。 */
const TD=91;                                          // 展开后的 token 维数

/* ---- 静态特征布局(uint8) ---- */
const S_HAND=0, S_FREE=54, S_SEAT=108, S_SEATSZ=65;   // 每个别家:hn(1) 断门(5) 没对子(5) 钉住(54)
const S_PINKIT=S_SEAT+3*S_SEATSZ;                     // 303
const S_HASKIT=S_PINKIT+54, S_MEDECL=S_HASKIT+1, S_DECLREL=S_MEDECL+1, S_TRICK=S_DECLREL+4, S_PTSMY=S_TRICK+1, S_PTSOPP=S_PTSMY+1, S_MYHN=S_PTSOPP+1;
const S_NOTR=S_MYHN+1, S_LEVEL=S_NOTR+1;               // 无主标志;级牌 one-hot(级−2,13 维;规范槽里级牌固定在 48..51,但牌面点数的位置要靠级知道)
const SD=S_LEVEL+13;                                  // 381
/* 静态特征进模型前的缩放(逐维常数) */
const SSCALE=new Float32Array(SD).fill(1);
for(let j=0;j<3;j++) SSCALE[S_SEAT+j*S_SEATSZ]=1/25;
SSCALE[S_TRICK]=1/25; SSCALE[S_PTSMY]=1/100; SSCALE[S_PTSOPP]=1/100; SSCALE[S_MYHN]=1/25;

const SX=K.newState(), BUF=new Uint8Array(64), CT=new Uint8Array(54);
const INV=new Map();
function invSlot(ts,tr){
  const key=ts*16+tr; let v=INV.get(key); if(v) return v;
  const slot=F.slotTab(ts,tr).slot; v=new Uint8Array(54); for(let t=0;t<54;t++) v[slot[t]]=t;
  INV.set(key,v); return v;
}
function newTokens(){ return {meta:new Uint8Array(TOKB*128),cards:new Uint8Array(160),n:0,nc:0}; }
function countPlays(st){ let n=0; for(let p=0;p<st.logLen;p+=2+st.log[p+1]) n++; return n; }

/* 把 st.log 里的每手牌变成 token(不看任何手牌:只用出牌日志、主花色 / 级、庄家) */
function tokens(st,tk){
  const T=st.tbl, eff=T.eff, pts=T.pts, tab=F.slotTab(st.ts,st.tr), slot=tab.slot, cs=tab.cs, decl=st.declarer, lg=st.log;
  K.setTrump(SX,st.ts,st.tr);
  const hc=[25,25,25,25], meta=tk.meta, cards=tk.cards;
  let p=0, i=0, nc=0, tpts=0, win=0, ledC=0, lN=0, lP=0, lK=0;
  while(p<st.logLen){
    const sd=lg[p], n=lg[p+1], pos=i&3, o=i*TOKB;
    BUF[0]=n; for(let k=0;k<n;k++) BUF[1+k]=lg[p+2+k];
    let pin=0;
    for(let k=0;k<n;k++){ if(++CT[lg[p+2+k]]===2) pin++; }
    for(let k=0;k<n;k++) CT[lg[p+2+k]]=0;
    let pp=0, inLed=0, nTr=0;
    for(let k=0;k<n;k++){ const t=lg[p+2+k]; pp+=pts[t]; cards[nc+k]=slot[t]; }
    let winB=0;
    if(pos===0){
      K.describeLead(SX,BUF,1,n); SX.trickBuf.set(BUF.subarray(1,1+n),0); SX.trickLen[0]=n; SX.trickSeat[0]=sd;
      ledC=SX.leadSuit===4?4:cs[SX.leadSuit]; lN=n; lP=pin; lK=SX.leadKind; tpts=0; win=sd;
    } else winB=((win^sd)&1)===0?1:2;
    SX.nPlays=pos; SX.cur=sd;
    const w=K.peekWinner(SX,BUF,0);
    let ft=0;
    if(pos>0){
      for(let k=0;k<n;k++){ const e=eff[lg[p+2+k]]; if(e===SX.leadSuit) inLed++; if(e===4) nTr++; }
      ft=inLed===n?1:inLed>0?2:(nTr===n?4:3);
    }
    meta[o+M.SEAT]=sd; meta[o+M.ISLEAD]=pos===0?1:0; meta[o+M.POS]=pos; meta[o+M.LED]=ledC; meta[o+M.LEADN]=lN; meta[o+M.LEADPAIRS]=lP; meta[o+M.LEADKIND]=lK;
    meta[o+M.WINB]=winB; meta[o+M.PTSB]=tpts; meta[o+M.PTSIN]=pp; meta[o+M.FOLLOW]=ft; meta[o+M.BECOMES]=w===sd?1:0;
    meta[o+M.TRICK]=i>>2; meta[o+M.HANDB]=hc[sd]; meta[o+M.DECL]=(sd===decl?1:0)|(((sd^decl)&1)===0?2:0); meta[o+M.NC]=n;
    hc[sd]-=n; tpts+=pp; win=w; nc+=n;
    p+=2+n; i++;
  }
  tk.n=i; tk.nc=nc;
  return tk;
}
/* 完整墩的得分:返回 [队0 得分, 队1 得分](队 = 座位 & 1),只数 tokens 前 nTok 手里已打完的墩;墩赢家 = 该墩最后一个「成为当前最大」的出牌 */
function teamPts(meta,nTok,out){
  out[0]=0; out[1]=0;
  for(let tr=0;(tr+1)*4<=nTok;tr++){
    let w=0, s=0;
    for(let k=0;k<4;k++){ const o=(tr*4+k)*TOKB; if(meta[o+M.BECOMES]) w=meta[o+M.SEAT]; s+=meta[o+M.PTSIN]; }
    out[w&1]+=s;
  }
  return out;
}

/* 静态特征 + 掩码(+ 标签)。st:内核状态(真实,或只要别家手牌无关:标签只在 out.label 非空时用到 st 的真实手牌),
 * tk:tokens() 的结果(前缀:nTok = 此刻日志里的出牌数,默认 countPlays(st)),W:已 prep 的 eg-worlds。
 * out:{stat:Uint8Array(SD),mask:Uint8Array(216),label?:Uint8Array(216)}(槽 = 规范牌槽*4 + 位置 0 下家 1 对家 2 上家 3 底) */
const TP=[0,0];
function position(st,me,pins,W,tk,out,nTok){
  if(nTok===undefined) nTok=countPlays(st);
  const tab=F.slotTab(st.ts,st.tr), slot=tab.slot, cs=tab.cs, eff=st.tbl.eff, decl=st.declarer, S=out.stat;
  S.fill(0); out.mask.fill(0);
  for(let t=0;t<54;t++) if(st.hand[me*54+t]) S[S_HAND+slot[t]]=st.hand[me*54+t];
  for(const t of W.free) S[S_FREE+slot[t]]++;
  for(let j=0;j<3;j++){
    const s=W.seats[j], b=S_SEAT+j*S_SEATSZ;
    S[b]=st.hn[s];
    for(let g=0;g<5;g++){ const cg=g===4?4:cs[g]; if(g===st.ts) continue; if(!(W.allow[g]>>j&1)) S[b+1+cg]=1; if(W.np&&W.np[s*5+g]) S[b+6+cg]=1; }
    for(const t of W.fixed[j]) S[b+11+slot[t]]++;
  }
  for(const t of W.fixed[3]) S[S_PINKIT+slot[t]]++;
  S[S_HASKIT]=W.hasKit?1:0; S[S_MEDECL]=me===decl?1:0; S[S_DECLREL+((decl-me)&3)]=1; S[S_TRICK]=nTok>>2;
  teamPts(tk.meta,nTok,TP);
  S[S_NOTR]=st.ts===4?1:0; S[S_LEVEL+st.tr-2]=1;
  S[S_PTSMY]=Math.min(255,TP[me&1]); S[S_PTSOPP]=Math.min(255,TP[(me&1)^1]); S[S_MYHN]=st.hn[me];
  // 掩码
  for(let t=0;t<54;t++){ const g=eff[t], c=slot[t];
    for(let j=0;j<4;j++) if((W.allow[g]>>j&1)&&W.cap[j]>0) out.mask[c*4+j]=1; }
  if(out.label){
    const L=out.label; L.fill(0);
    for(let j=0;j<4;j++){
      if(j===3&&!W.hasKit) break;
      const fx=new Uint8Array(54); for(const t of W.fixed[j]) fx[t]++;
      for(let t=0;t<54;t++){ const c=(j<3?st.hand[W.seats[j]*54+t]:st.kitty[t])-fx[t]; if(c>0) L[slot[t]*4+j]=c; }
    }
  }
  return out;
}
function newPosOut(withLabel){ return {stat:new Uint8Array(SD),mask:new Uint8Array(216),label:withLabel?new Uint8Array(216):null}; }

/* 展开一个 token(元数据 + 牌槽列表)成模型输入向量 x(TD 维,Float32Array,先清零)。me = 观察座位。
 * 布局:0..3 相对座位 one-hot((seat−me)&3)|4 在我方(相对座位偶数)|5..58 牌槽计数|59 领出|60..63 墩内位置|64..68 领出花色|69 领出张数/12|70 领出对数/6
 *  |71..74 领出牌型|75..77 当前最大(无 / 搭档 / 对手)|78 桌上分/100|79 本手分/50|80..84 跟牌类型|85 成为最大|86 墩序/25|87 出牌前手牌数/25|88 庄家|89 庄家队|90 本手张数/12 */
function expandToken(meta,o,cards,co,me,x,xo){
  const rel=(meta[o+M.SEAT]-me)&3;
  for(let k=0;k<TD;k++) x[xo+k]=0;
  x[xo+rel]=1; x[xo+4]=(rel&1)===0?1:0;
  const nc=meta[o+M.NC]; for(let k=0;k<nc;k++) x[xo+5+cards[co+k]]++;
  x[xo+59]=meta[o+M.ISLEAD]; x[xo+60+meta[o+M.POS]]=1; x[xo+64+meta[o+M.LED]]=1;
  x[xo+69]=meta[o+M.LEADN]/12; x[xo+70]=meta[o+M.LEADPAIRS]/6; x[xo+71+meta[o+M.LEADKIND]]=1;
  x[xo+75+meta[o+M.WINB]]=1; x[xo+78]=meta[o+M.PTSB]/100; x[xo+79]=meta[o+M.PTSIN]/50; x[xo+80+meta[o+M.FOLLOW]]=1; x[xo+85]=meta[o+M.BECOMES];
  x[xo+86]=meta[o+M.TRICK]/25; x[xo+87]=meta[o+M.HANDB]/25; const d=meta[o+M.DECL]; x[xo+88]=d&1; x[xo+89]=(d>>1)&1; x[xo+90]=nc/12;
}

module.exports={TOKB,M,TD,SD,SSCALE,S:{HAND:S_HAND,FREE:S_FREE,SEAT:S_SEAT,SEATSZ:S_SEATSZ,PINKIT:S_PINKIT,HASKIT:S_HASKIT,MEDECL:S_MEDECL,DECLREL:S_DECLREL,TRICK:S_TRICK,PTSMY:S_PTSMY,PTSOPP:S_PTSOPP,MYHN:S_MYHN,NOTR:S_NOTR,LEVEL:S_LEVEL},
  invSlot,newTokens,countPlays,tokens,teamPts,position,newPosOut,expandToken};

};
__defs["bel-net"]=function(module,exports,require){
/* ai3/bel-net.js —— 读牌网络的 JS 前向(权重由 ai3/rl/bel-train.py 导出:bel-v1.json + bel-v1.f32)。
 *   const net=require('./bel-net.js').load('ai3/out/bel/bel-v1.json');
 *   层宽从清单里读(v1:token 128→64,静态 512→256;v2 更宽也是同一套层名)
 *   net.probs(st,me,pins,W,tau)   // W = 已 prep(st,me,pins,{nopair:true}) 的 eg-worlds;返回 Float32Array(216),下标 牌种*4+位置(下家 / 对家 / 上家 / 底)
 *                                 // = 一张该牌落在该位置的概率(掩码 softmax,温度 tau);给 eg-worlds 的 opt.bel 用
 *   net.logits(stat,meta,cards,nTok,me) // 底层:已展平的特征 → 54×4 logits(规范牌槽),对拍用
 * 浏览器里同样可用:load 接受 {manifest,f32:ArrayBuffer} 或 node 路径。 */
'use strict';
const BF=require('./bel-feat.js'), F=require('./feat.js');

function load(src){
  let man, buf;
  if(typeof src==='string'){ const fs=require('fs'), path=require('path'); man=JSON.parse(fs.readFileSync(src,'utf8')); const b=fs.readFileSync(path.join(path.dirname(src),man.f32)); buf=b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength); }
  else { man=src.manifest; buf=src.f32; }
  const all=new Float32Array(buf), L={};
  for(const l of man.layers){ L[l.name]={in:l.in,out:l.out,w:all.subarray(l.w,l.w+l.in*l.out),b:all.subarray(l.b,l.b+l.out)}; }
  // 第一层 / 静态层按输入稀疏累加:存转置 [in][out]
  const tr=l=>{ const t=new Float32Array(l.in*l.out); for(let o=0;o<l.out;o++) for(let i=0;i<l.in;i++) t[i*l.out+o]=l.w[o*l.in+i]; return t; };
  L.t1.wt=tr(L.t1); L.m1.wt=tr(L.m1);
  if(man.SD!==BF.SD||man.TD!==BF.TD) throw new Error('bel-net: 权重与 bel-feat 布局不一致');
  const TD=BF.TD, SD=BF.SD, SS=Float32Array.from(man.SSCALE), PS=man.POOLSC;
  if(L.t1.in!==TD||L.m1.in!==4*L.t2.out+SD) throw new Error('bel-net: 层宽对不上');
  const x=new Float32Array(TD), h1=new Float32Array(L.t1.out), E2=L.t2.out, NP=4*E2, h2=new Float32Array(E2), pool=new Float32Array(NP), z=new Float32Array(NP+SD), a1=new Float32Array(L.m1.out), a2=new Float32Array(L.m2.out), lg=new Float32Array(216);
  function dense(l,inp,out){                                // out = relu?(W inp + b),W 行主 [out][in]
    const n=l.in, no=l.out, w=l.w;
    for(let o=0;o<no;o++){ let s=l.b[o]; const r=o*n; for(let i=0;i<n;i++) s+=w[r+i]*inp[i]; out[o]=s; }   // 求和顺序别改(要和 v1 逐位一致)
  }
  function sparse(l,inp,n,out){                              // 输入稀疏:只累加非零
    const no=l.out, wt=l.wt; for(let o=0;o<no;o++) out[o]=l.b[o];
    for(let i=0;i<n;i++){ const v=inp[i]; if(v===0) continue; const r=i*no; for(let o=0;o<no;o++) out[o]+=v*wt[r+o]; }
  }
  const relu=(a,n)=>{ for(let i=0;i<n;i++) if(a[i]<0) a[i]=0; };
  const net={man,L,
    /* stat:Uint8Array(SD) 未缩放;meta:Uint8Array(≥nTok*TOKB);cards:牌槽列表(按手牌顺序拼接);返回 Float32Array(216) logits(同一块缓冲,下次调用被覆盖) */
    logits(stat,meta,cards,nTok,me){
      pool.fill(0); let co=0;
      for(let i=0;i<nTok;i++){
        const o=i*BF.TOKB; BF.expandToken(meta,o,cards,co,me,x,0); co+=meta[o+BF.M.NC];
        sparse(L.t1,x,TD,h1); relu(h1,L.t1.out);
        dense(L.t2,h1,h2); relu(h2,E2);
        const rel=(meta[o+BF.M.SEAT]-me)&3, po=rel*E2; for(let k=0;k<E2;k++) pool[po+k]+=h2[k];
      }
      for(let k=0;k<SD;k++) z[k]=stat[k]*SS[k];
      for(let k=0;k<NP;k++) z[SD+k]=pool[k]*PS;
      sparse(L.m1,z,NP+SD,a1); relu(a1,L.m1.out);
      dense(L.m2,a1,a2); relu(a2,L.m2.out);
      dense(L.m3,a2,lg);
      return lg;
    }};
  const TK=BF.newTokens(), PO=BF.newPosOut(false), INVQ=new Float32Array(216);
  /* 掩码 softmax(规范牌槽 × 4):out[c*4+j] */
  function softmax(lg,mask,tau,out){
    for(let c=0;c<54;c++){
      let m=-Infinity; for(let j=0;j<4;j++) if(mask[c*4+j]){ const v=lg[c*4+j]/tau; if(v>m) m=v; }
      let s=0; for(let j=0;j<4;j++){ const e=mask[c*4+j]?Math.exp(lg[c*4+j]/tau-m):0; out[c*4+j]=e; s+=e; }
      if(s>0) for(let j=0;j<4;j++) out[c*4+j]/=s;
    }
  }
  net.softmax=softmax;
  net.probs=function(st,me,pins,W,tau){
    BF.tokens(st,TK); BF.position(st,me,pins,W,TK,PO,TK.n);
    const lg=net.logits(PO.stat,TK.meta,TK.cards,TK.n,me);
    softmax(lg,PO.mask,tau||1,INVQ);
    const slot=F.slotTab(st.ts,st.tr).slot, q=new Float32Array(216);
    for(let t=0;t<54;t++) for(let j=0;j<4;j++) q[t*4+j]=INVQ[slot[t]*4+j];
    return q;
  };
  return net;
}
module.exports={load};

};
var K=__req('kernel'), Net=__req('net'), NetPolicy=__req('policy'), VS=__req('view-state');
var CandNet=__req('cand-net'), BidPolicy=__req('bid-policy'), BuryPolicy=__req('bury-policy');
var BelNet=__req('bel-net');

// ---- 适配层 ----
var NAME="nn-rl3";
var MAN={"SD":656,"CD":66,"h1":1024,"h2":512,"tensors":[{"name":"e1.weight","shape":[1024,656],"offset":0,"n":671744},{"name":"e1.bias","shape":[1024],"offset":671744,"n":1024},{"name":"e2.weight","shape":[1024,1024],"offset":672768,"n":1048576},{"name":"e2.bias","shape":[1024],"offset":1721344,"n":1024},{"name":"wa.weight","shape":[512,1024],"offset":1722368,"n":524288},{"name":"wa.bias","shape":[512],"offset":2246656,"n":512},{"name":"wb.weight","shape":[512,66],"offset":2247168,"n":33792},{"name":"c2.weight","shape":[512,512],"offset":2280960,"n":262144},{"name":"c2.bias","shape":[512],"offset":2543104,"n":512},{"name":"o.weight","shape":[1,512],"offset":2543616,"n":512},{"name":"o.bias","shape":[1],"offset":2544128,"n":1},{"name":"eP.weight","shape":[1024,216],"offset":2544129,"n":221184}],"tau":1,"prior":1,"PD":216,"pscale":0.008};
var META={"iter":807,"games":3300150};
var EG_DEFAULT=5, KODDS={"J":0.0002,"L":0.0001,"N2":6.9847,"N3":5.86,"N4":4.5822,"N5":1.401,"N6":3.3296,"N7":2.3253,"N8":1.7111,"N9":1.2805,"NA":0.0009,"NJ":0.9509,"NK":0.3101,"NQ":0.834,"NT":0.664,"T2":0.0013,"T3":0.0004,"T4":0.0004,"T5":0.0004,"T6":0.0004,"T7":0.0004,"T8":0.0004,"T9":0.0004,"TA":0.0004,"TJ":0.0004,"TK":0.0004,"TQ":0.0004,"TT":0.0004};
var TRI={"play":{"off":0,"len":11061252},"bid":{"man":{"SD":142,"CD":40,"h1":512,"h2":256,"nout":2,"sscale":[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,0.0833333358168602,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,0.0833333358168602,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,0.0833333358168602,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,0.0833333358168602,1,1,1,1,1,1,0.125,0.004000000189989805,0.004000000189989805,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1],"cscale":[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,0.004000000189989805,0.02500000037252903,0.02500000037252903,1,1,1,0.02500000037252903,0.02500000037252903,1],"tensors":[{"name":"e1.weight","shape":[512,142],"offset":0,"n":72704},{"name":"e1.bias","shape":[512],"offset":72704,"n":512},{"name":"e2.weight","shape":[512,512],"offset":73216,"n":262144},{"name":"e2.bias","shape":[512],"offset":335360,"n":512},{"name":"wa.weight","shape":[256,512],"offset":335872,"n":131072},{"name":"wa.bias","shape":[256],"offset":466944,"n":256},{"name":"wb.weight","shape":[256,40],"offset":467200,"n":10240},{"name":"c2.weight","shape":[256,256],"offset":477440,"n":65536},{"name":"c2.bias","shape":[256],"offset":542976,"n":256},{"name":"o.weight","shape":[2,256],"offset":543232,"n":512},{"name":"o.bias","shape":[2],"offset":543744,"n":2}],"kind":"bid","featVer":3,"val":{"loss":0.0000014287614355107858,"acc":1,"recall":1,"prec":1,"optagree":1,"mae":0.05052895613293329},"epoch":5,"tau":0.2,"marginSrc":"hints"},"off":11061252,"len":2174984},"bury":{"man":{"SD":150,"CD":69,"h1":512,"h2":256,"nout":1,"sscale":[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,0.0833333358168602,0.0833333358168602,0.0833333358168602,0.0833333358168602,0.0833333358168602,0.03333333507180214,0.03333333507180214,0.03333333507180214,0.03333333507180214,0.03333333507180214,0.0833333358168602,0.0833333358168602,0.0833333358168602,0.0833333358168602,0.0833333358168602,0.03333333507180214,0.03333333507180214,0.03333333507180214,0.03333333507180214,0.03333333507180214],"cscale":[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,0.10000000149011612,0.0833333358168602,0.0833333358168602,0.03333333507180214,0.06666667014360428,0.0833333358168602,0.0833333358168602,1,1,1],"tensors":[{"name":"e1.weight","shape":[512,150],"offset":0,"n":76800},{"name":"e1.bias","shape":[512],"offset":76800,"n":512},{"name":"e2.weight","shape":[512,512],"offset":77312,"n":262144},{"name":"e2.bias","shape":[512],"offset":339456,"n":512},{"name":"wa.weight","shape":[256,512],"offset":339968,"n":131072},{"name":"wa.bias","shape":[256],"offset":471040,"n":256},{"name":"wb.weight","shape":[256,69],"offset":471296,"n":17664},{"name":"c2.weight","shape":[256,256],"offset":488960,"n":65536},{"name":"c2.bias","shape":[256],"offset":554496,"n":256},{"name":"o.weight","shape":[1,256],"offset":554752,"n":256},{"name":"o.bias","shape":[1],"offset":555008,"n":1}],"kind":"bury","val_loss":0.018331310324107057,"val_top1":0.9937299959991999,"epoch":4,"tau":1},"off":13236236,"len":2220036},"total":15456272};
var BELMAN={"layers":[{"name":"t1","in":91,"out":192,"w":0,"b":17472},{"name":"t2","in":192,"out":96,"w":17664,"b":36096},{"name":"m1","in":765,"out":768,"w":36192,"b":623712},{"name":"m2","in":768,"out":384,"w":624480,"b":919392},{"name":"m3","in":384,"out":216,"w":919776,"b":1002720}],"SD":381,"TD":91,"POOLSC":0.125,"SSCALE":[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,0.03999999910593033,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,0.03999999910593033,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,0.03999999910593033,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,0.03999999910593033,0.009999999776482582,0.009999999776482582,0.03999999910593033,1,1,1,1,1,1,1,1,1,1,1,1,1,1],"f32":"bel-v2.f32"}, BELBYTES=4011744;
var IN_WORKER=false;
var SRC=null;
var st=K.newState(), P=null, warned={};
var stat={lead:0,follow:0,fallback:0,skips:{},ms:0,policy:null,meta:META,coach:0,coachSkip:0,coachMs:0,bid:0,bidNet:0,bidMs:0,bury:0,buryMs:0,buryFallback:0,openFallback:0,openSkips:{},eg:0,egChg:0,egMs:0,egMaxMs:0,egFail:0,egWorker:0,egLate:0,egWorkerErr:null,bel:false,belErr:null,egBelMiss:0};
function now(){ return typeof performance!=='undefined'?performance.now():Date.now(); }
function base(){ return baseEngine; }
function fallback(reason){
  stat.fallback++; stat.skips[reason]=(stat.skips[reason]||0)+1;
  if(!warned[reason]){ warned[reason]=1; console.warn('[nn 引擎] 交还内置引擎:'+reason); }
}
// 牌种 → hand 里的牌对象(按花色 / 点数配,同一个对象不会给两次)
function cardsOf(hand,ts){
  var used=[], out=[];
  for(var k=0;k<ts.length;k++){
    var t=ts[k], c=null;
    for(var j=0;j<hand.length;j++) if(used.indexOf(j)<0&&VS.typeOf(hand[j])===t){ used.push(j); c=hand[j]; break; }
    if(!c) throw new Error('选出的牌手里没有');
    out.push(c);
  }
  return out;
}
function typeKey(ts){ return ts.slice().sort(function(a,b){ return a-b; }).join(','); }
// 网络在内核状态 s 上选一手(pol.choose,选牌与原来逐字同一条路),外加同一次前向的 softmax(温度 1,与 RL 采样同口径)。
// 返回 {cards, p, n, top:[{cards,p}](前 4,选中的在最前), probOf(cards) → p 或 null(不在候选里)}。只有一个候选时网络不前向,p = 1。
function netPick(pol,s,hand){
  var i=pol.choose(s), n=pol.lastN, p0=K.pos[i], L=pol.buf[p0];
  if(!(L>=1)) throw new Error('网络没给出候选');
  var chosen=[]; for(var k=0;k<L;k++) chosen.push(pol.buf[p0+1+k]);
  var cards=cardsOf(hand,chosen);
  if(!(n>1)) return {cards:cards,p:1,n:1,i:i,top:[{cards:cards,p:1}],probOf:function(cs){ return typeKey(cs.map(VS.typeOf))===typeKey(chosen)?1:null; }};
  // 快照:候选的牌种(之后别的决策会覆盖 pol.buf / K.pos)和概率
  var ts=[], pr=new Float64Array(n), m=-Infinity, z=0;
  for(k=0;k<n;k++){ var q=K.pos[k], t=[]; for(var j=0;j<pol.buf[q];j++) t.push(pol.buf[q+1+j]); ts.push(t); if(pol.sc[k]>m) m=pol.sc[k]; }
  for(k=0;k<n;k++){ pr[k]=Math.exp(pol.sc[k]-m); z+=pr[k]; }
  for(k=0;k<n;k++) pr[k]/=z;
  var top=[{cards:cards,p:pr[i]}], taken=[i];
  while(top.length<4&&taken.length<n){
    var b=-1; for(k=0;k<n;k++) if(taken.indexOf(k)<0&&(b<0||pr[k]>pr[b])) b=k;
    taken.push(b);
    try{ top.push({cards:cardsOf(hand,ts[b]),p:pr[b]}); }catch(e){}
  }
  var map=null;
  function probOf(cs){
    if(!map){ map={}; for(var k=0;k<n;k++){ var kk=typeKey(ts[k]); map[kk]=(map[kk]||0)+pr[k]; } }
    var v=map[typeKey(cs.map(VS.typeOf))]; return v===undefined?null:v;
  }
  return {cards:cards,p:pr[i],n:n,i:i,top:top,probOf:probOf};
}
// 页面的 viewFor 把本墩已出的牌也放进了 history(同时又单独传 plays);rebuildFromView 要的是「不含本墩」的历史,
// 否则本墩会被重放两遍。完整墩数的 history 长度是 4 的倍数,所以长度 % 4 === plays 张数就说明含本墩,剥掉。
function viewNoTrick(view,plays){
  var h=view.history||[], n=plays.length;
  if(n>0&&n<4&&h.length>=n&&h.length%4===n){
    var v={}; for(var k in view) v[k]=view[k]; v.history=h.slice(0,h.length-n); return v;
  }
  return view;
}
function decide(view,plays,isLead,fb){
  var t0=now();
  try{
    var r=VS.rebuildFromView(st,viewNoTrick(view,plays),plays,{rawLead:true});
    if(r.skip){ fallback(r.skip); return fb(); }
    var x=netPick(P,st,view.hand);
    x=egHook(view,plays,x);
    if(isLead) stat.lead++; else stat.follow++;
    return {cards:x.cards,reason:x.eg?'策略网络 + 收官搜索':'策略网络',p:x.p,n:x.n,top:x.top,probOf:x.probOf};
  }catch(e){
    fallback('异常:'+(e&&e.message||e)); return fb();
  }finally{ stat.ms+=now()-t0; }
}
function aiChooseLead(view){ return decide(view,[],true,function(){ return base().aiChooseLead(view); }); }
function aiChooseFollow(view,plays){ return decide(view,plays,false,function(){ return base().aiChooseFollow(view,plays); }); }
// 教练用(80fen-test.html 的 COACH_NET):在「你」的座位上问网络会出哪手、各手的概率(结果同 netPick)。
// 单独一份策略对象和内核状态:不动牌桌决策的随机数(候选超 cap 时才用到)、不记 stat.lead / follow / fallback。
// 重建不了或异常 → null(页面退回内置引擎的教练),不交还引擎。
var stC=K.newState(), PC=null;
function coachEval(view,plays){
  var t0=now(); plays=plays||[];
  try{
    if(!PC) return null;
    var r=VS.rebuildFromView(stC,viewNoTrick(view,plays),plays,{rawLead:true});
    if(r.skip){ stat.coachSkip++; return null; }
    var x=netPick(PC,stC,view.hand);
    stat.coach++;
    return x;
  }catch(e){
    stat.coachSkip++;
    if(!warned['coach']){ warned['coach']=1; console.warn('[nn 引擎] 教练评估失败:'+(e&&e.message||e)); }
    return null;
  }finally{ stat.coachMs+=now()-t0; }
}

// ---- 三件套:亮主网络 declPre / 扣底网络 aiDiscard(照 ai3/open-net.js;骰子由页面掷,见 80fen-test.html aiDeclThink)----
var bidPol=null, buryPol=null, hintMargin=false;
var EB={};   // 亮主网络要的引擎函数(bid-hints / bid-policy 用),每次现取页面当前的内置引擎
['canReinforce2','scoreDeclOption','aiDeclDecide','declOptions','jokerPairOf','canOverride'].forEach(function(k){
  EB[k]=function(){ var b=base(); return b[k].apply(b,arguments); };
});
function openFallback(reason){
  stat.openFallback++; stat.openSkips[reason]=(stat.openSkips[reason]||0)+1;
  if(!warned['o:'+reason]){ warned['o:'+reason]=1; console.warn('[nn 引擎] 亮主交还内置引擎:'+reason); }
}
// 此刻真拿得出且压得过的选项,加固项在最前(同 ai3/opening.js mkD.legal)
function mkLegal(D){
  var b=base(), out=[], cur=D.curDecl;
  if(b.canReinforce2(cur,D.seat,D.vis,D.trumpRank,D.rebelHappened)) out.push({suit:cur.suit,strength:2,re:1});
  var c=Array.from(b.declOptions(D.vis,D.trumpRank)), jp=b.jokerPairOf(D.vis); if(jp) c.push(jp);
  for(var i=0;i<c.length;i++) if(b.canOverride(cur,c[i],D.seat)) out.push({suit:c[i].suit,strength:c[i].strength});
  return out;
}
// 内置引擎对这一刻的「裸判断」(同 ai3/opening.js enginePre):亮主网络没就绪 / 出异常时用
function basePre(D){
  var b=base(), re=null;
  if(b.canReinforce2(D.curDecl,D.seat,D.vis,D.trumpRank,D.rebelHappened)){
    var asPair=b.scoreDeclOption(D,{suit:D.curDecl.suit,strength:2}).score;
    var asSingle=b.scoreDeclOption(D,{suit:D.curDecl.suit,strength:1,hasPair:true}).score;
    if(asPair>asSingle) re={suit:D.curDecl.suit,strength:2};
  }
  var d=b.aiDeclDecide(D);
  return {re:re,d:d?{opt:d.opt,margin:d.score-d.threshold,pass:d.pass}:null};
}
// 亮主:返回 {re,d}(还没掷骰子;页面按 ai3/opening.js applyDice 的语义掷)。没有合法选项 → {re:null,d:null}(不前向)
function declPre(ctx){
  var t0=now(); stat.bid++;
  try{
    if(!bidPol) throw new Error('亮主网络未就绪');
    var D=Object.assign({},ctx), legal=mkLegal(D);
    if(!legal.length) return {re:null,d:null};
    stat.bidNet++;
    D.legal=function(){ return legal; };
    var r=bidPol.decide(D,{sample:false}), pre={re:null,d:null};
    if(r.pass){
      if(r.re) pre.re={suit:r.opt.suit,strength:2};
      else pre.d={opt:r.opt,margin:hintMargin&&r.hints?Math.max(0,r.hints.m[r.chosen-1]):r.margin,pass:true};
    }
    return pre;
  }catch(e){
    openFallback('异常:'+(e&&e.message||e));
    return basePre(ctx);
  }finally{ stat.bidMs+=now()-t0; }
}
// 扣底:网络逐张挑 8 张;不是 hand 里 8 张互不相同的牌就交还内置引擎
function aiDiscard(hand,trump,opt){
  var t0=now(); stat.bury++;
  try{
    if(!buryPol) throw new Error('扣底网络未就绪');
    var r=buryPol.choose(hand,trump,null,{sample:false,record:false}), cs=r&&r.cards;
    if(!cs||cs.length!==8) throw new Error('没给出 8 张');
    for(var i=0;i<8;i++){ if(hand.indexOf(cs[i])<0||cs.indexOf(cs[i])!==i) throw new Error('牌不在手里或重复'); }
    return cs;
  }catch(e){
    stat.buryFallback++;
    if(!warned['b']){ warned['b']=1; console.warn('[nn 引擎] 扣底交还内置引擎:'+(e&&e.message||e)); }
    return base().aiDiscard(hand,trump,opt);
  }finally{ stat.buryMs+=now()-t0; }
}

// ---- 收官搜索(v0.8.8,ai3/eg-search.js):decide() 在 netPick 之后调 egHook;st / P / K.pos 仍是刚才那次选牌的 ----
// 不卡界面:页面排 AI 出牌时先调 prepare(view, plays),在 Web Worker 里(同一个文件、同一份出牌网络、同一个随机数种子)算好,
// 定时器到点后页面等它算完再调 aiChoose…,egHook 直接用缓存。Worker 起不来(file:// 等)→ 在 aiChoose… 里同步算。
// prepare 发出去还没回来就被问(页面等超时)→ 这一手不搜,用网络首选(不在主线程上再算一遍)。
var EGS=null, PR=null, egMode=EG_DEFAULT, egObj={}, egCache={}, egKeys=[], bel=null, belAb=null;
var wk=null, wkReady=false, wkSeq=0, wkPend={};
// 3~5 档要读牌网络;没载入(还没到 / 失败 / 没打包)就按 1 档
function egEff(mode){ return mode>=3&&!bel?1:mode; }
// 手里 ≤ 几张才搜(5 档 12 张,其余 8 张;按实际生效的档位)
function egN(mode){ return (EGS&&EGS.NOF&&EGS.NOF[egEff(mode)])||8; }
function egSearch(mode){ mode=egEff(mode); if(!egObj[mode]) egObj[mode]=EGS.create({roll:PR,kodds:KODDS,mode:mode,bel:bel,W:4,N:7}); return egObj[mode]; }
function egPinsOf(view){
  return EGS.pinsOf({declLog:view.declLog||(view.decl?[view.decl]:[]),trump:view.trump,declSeat:view.declSeat,
    levels:view.levels,dealerKnown:view.dealerKnown});
}
function egKey(view,plays){
  var h=(view.history||[]).concat(plays||[]), a=[egEff(egMode),view.seat,view.declSeat,view.hand.map(VS.typeOf).sort(function(x,y){ return x-y; }).join(',')];
  for(var k=0;k<h.length;k++) a.push(h[k].seat+':'+h[k].cards.map(VS.typeOf).sort(function(x,y){ return x-y; }).join(','));
  return a.join('|');
}
// 主线程 / Worker 共用:从 view 重建、网络选、搜索 → {ts,b,gain,ms} 或 null(不搜)
function egCompute(view,plays,mode){
  var r=VS.rebuildFromView(st,viewNoTrick(view,plays),plays,{rawLead:true});
  if(r.skip) return null;
  var i=P.choose(st), n=P.lastN;
  if(!(n>1)||view.hand.length>egN(mode)) return null;
  return egSearch(mode).pick(st,P,i,n,egPinsOf(view));
}
function egPut(key,ent){ egCache[key]=ent; egKeys.push(key); while(egKeys.length>24) delete egCache[egKeys.shift()]; }
function egHook(view,plays,x){
  if(!egMode||!PR||!(x.n>1)||view.hand.length>egN(egMode)) return x;
  try{
    if(egMode>=3&&!bel) stat.egBelMiss++;
    var key=egKey(view,plays), c=egCache[key], r;
    if(c){
      if(!c.done){ stat.egLate++; return x; }
      if(c.err) throw new Error('Worker:'+c.err);
      r=c.r; if(r) stat.egWorker++;
    }else r=egSearch(egMode).pick(st,P,x.i,x.n,egPinsOf(view));
    if(!r) return x;
    stat.eg++; stat.egMs+=r.ms; if(r.ms>stat.egMaxMs) stat.egMaxMs=r.ms;
    if(r.b===0) return x;
    stat.egChg++;
    var cards=cardsOf(view.hand,r.ts), p=x.probOf(cards), kc=typeKey(r.ts), top=[{cards:cards,p:p}];
    if(p==null) throw new Error('搜索给的牌不在候选里');
    for(var k=0;k<x.top.length&&top.length<4;k++) if(typeKey(x.top[k].cards.map(VS.typeOf))!==kc) top.push(x.top[k]);
    return {cards:cards,p:p,n:x.n,top:top,probOf:x.probOf,i:x.i,eg:1};
  }catch(e){
    stat.egFail++;
    if(!warned['eg']){ warned['eg']=1; console.warn('[nn 引擎] 收官搜索出错,用网络首选:'+(e&&e.message||e)); }
    return x;
  }
}
function slimCards(cs){ return (cs||[]).map(function(c){ return {suit:c.suit,rank:c.rank}; }); }
function slimView(v){
  return {seat:v.seat,declSeat:v.declSeat,trump:{suit:v.trump.suit,rank:v.trump.rank},hand:slimCards(v.hand),
    history:(v.history||[]).map(function(p){ return {seat:p.seat,cards:slimCards(p.cards)}; }),
    buriedKnown:slimCards(v.buriedKnown),decl:v.decl?{seat:v.decl.seat,suit:v.decl.suit,strength:v.decl.strength}:null,
    declLog:v.declLog?v.declLog.map(function(d){ return {seat:d.seat,suit:d.suit,strength:d.strength}; }):null,
    levels:v.levels?v.levels.slice():null,dealerKnown:v.dealerKnown};
}
function wkFail(msg){
  stat.egWorkerErr=String(msg); wk=null; wkReady=false;
  for(var id in wkPend) wkPend[id]({r:null,err:'Worker 停了'});
  wkPend={};
  if(!warned['wk']){ warned['wk']=1; console.warn('[nn 引擎] 收官搜索的 Worker 用不了,改在主线程算:'+msg); }
}
function startWorker(ab){
  if(typeof Worker==='undefined'||!SRC||/^file:/.test(SRC)) return;
  try{
    wk=new Worker(SRC);
    wk.onmessage=function(ev){ var m=ev.data;
      if(m.t==='ready'){ wkReady=true; return; }
      if(m.t==='err'){ wkFail('初始化:'+m.msg); return; }
      if(m.t==='belerr'){ wkFail('读牌网络:'+m.msg); return; }
      if(m.t==='res'){ var f=wkPend[m.id]; if(f){ delete wkPend[m.id]; f(m); } } };
    wk.onerror=function(e){ if(e&&e.preventDefault) e.preventDefault(); wkFail(e&&e.message||'出错'); };
    var cp=ab.slice(TRI.play.off,TRI.play.off+TRI.play.len), bp=belAb?belAb.slice(0):null;
    wk.postMessage({t:'init',ab:cp,bel:bp},bp?[cp,bp]:[cp]);
  }catch(e){ wkFail(e&&e.message||e); }
}
// 页面排 AI 出牌时调:要搜的局面在 Worker 里先算,返回 Promise(算完 resolve);不需要 / 没有 Worker → null
function prepare(view,plays){
  plays=plays||[];
  try{
    if(!egMode||!wk||!wkReady||!view||!view.hand||view.hand.length>egN(egMode)) return null;
    var key=egKey(view,plays), c=egCache[key];
    if(c) return c.done?null:c.pending;
    var id=++wkSeq, ent={done:false};
    ent.pending=new Promise(function(res){ wkPend[id]=function(m){ ent.done=true; ent.r=m.r; ent.err=m.err; ent.pending=null; res(); }; });
    egPut(key,ent);
    wk.postMessage({t:'search',id:id,view:slimView(view),plays:plays.map(function(p){ return {seat:p.seat,cards:slimCards(p.cards)}; }),mode:egEff(egMode)});
    return ent.pending;
  }catch(e){
    if(!warned['prep']){ warned['prep']=1; console.warn('[nn 引擎] prepare 出错:'+(e&&e.message||e)); }
    return null;
  }
}
// 读牌网络:主线程 / Worker 共用的装载;换了网络,按档位缓存的搜索对象作废
function setBel(ab){
  bel=BelNet.load({manifest:BELMAN,f32:ab}); egObj={}; stat.bel=true;
}
// 主线程:出牌权重就绪、引擎注册之后再不阻塞地取读牌权重;失败只记账,3~5 档一直按 1 档
function loadBel(){
  if(!BELMAN) return;
  fetch(new URL(NAME+'-bel.f32?n='+BELBYTES,SRC)).then(function(r){
    if(!r.ok) throw new Error('读牌权重请求失败 '+(r.status||''));
    return r.arrayBuffer();
  }).then(function(ab){
    if(ab.byteLength!==BELBYTES) throw new Error('读牌权重长度 '+ab.byteLength+' ≠ '+BELBYTES);
    belAb=ab; setBel(ab);
    if(wk){ try{ var bp=ab.slice(0); wk.postMessage({t:'bel',ab:bp},[bp]); }catch(e){ wkFail(e&&e.message||e); } }
  }).catch(function(e){
    stat.belErr=String(e&&e.message||e);
    if(!warned['bel']){ warned['bel']=1; console.warn('[nn 引擎] 读牌网络没载入,3~5 档按 1 档:'+stat.belErr); }
  });
}
// Worker 里:收权重、建网络,按请求算
function workerMain(){
  self.onmessage=function(ev){
    var m=ev.data;
    if(m.t==='init'){
      try{
        P=new NetPolicy(new Net(MAN,new Float32Array(m.ab)),K.makeRng(1));
        EGS=__req('eg-search'); PR=new NetPolicy(P.net,K.makeRng(1));
        if(m.bel) setBel(m.bel);
        self.postMessage({t:'ready'});
      }catch(e){ self.postMessage({t:'err',msg:String(e&&e.message||e)}); }
      return;
    }
    if(m.t==='bel'){
      try{ setBel(m.ab); }catch(e){ self.postMessage({t:'belerr',msg:String(e&&e.message||e)}); }
      return;
    }
    if(m.t==='search'){
      var r=null, err=null;
      try{ r=egCompute(m.view,m.plays,m.mode); }catch(e){ err=String(e&&e.message||e); }
      self.postMessage({t:'res',id:m.id,r:r,err:err});
    }
  };
}

var engine={ver:NAME,aiChooseLead:aiChooseLead,aiChooseFollow:aiChooseFollow,coachEval:coachEval,
  aiDeclDecide:function(){ var b=base(); return b.aiDeclDecide.apply(b,arguments); },
  scoreDeclOption:function(){ var b=base(); return b.scoreDeclOption.apply(b,arguments); },
  aiDiscard:aiDiscard,
  declPre:declPre,
  get eg(){ return egMode; }, set eg(v){ v=+v; egMode=v>=0&&v<=5?v|0:0; },
  prepare:prepare,
  get AIP(){ return base().AIP; },
  stat:stat};


  if (triBuf.byteLength !== TRI.total) throw new Error('nn-rl3 buffer len mismatch: ' + triBuf.byteLength);
  P = new NetPolicy(new Net(MAN, new Float32Array(triBuf, TRI.play.off, TRI.play.len >> 2)), K.makeRng(1));
  stat.policy = P.stat;
  PC = new NetPolicy(P.net, K.makeRng(1));
  hintMargin = TRI.bid.man.marginSrc === 'hints';
  bidPol = new BidPolicy(new CandNet(TRI.bid.man, new Float32Array(triBuf, TRI.bid.off, TRI.bid.len >> 2)), K.makeRng(1), EB);
  EGS = __req('eg-search');
  PR = new NetPolicy(P.net, K.makeRng(1));
  buryPol = new BuryPolicy(new CandNet(TRI.bury.man, new Float32Array(triBuf, TRI.bury.off, TRI.bury.len >> 2)), K.makeRng(1));
  if (belBuf) {
    if (belBuf.byteLength !== BELBYTES) throw new Error('nn-rl3-bel buffer len mismatch: ' + belBuf.byteLength);
    belAb = belBuf;
    setBel(belBuf);
  }
  egMode = defaultEgMode;
  return engine;
}
