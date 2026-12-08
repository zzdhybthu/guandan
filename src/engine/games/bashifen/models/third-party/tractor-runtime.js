/* Adapted from ChannonTian/80fen, Apache-2.0. Revision bcc4f2239d2b31f4c74971dbe8acb9a442bc9ad8.
 * The original play kernel, actor feature extraction and dense inference are retained.
 * This module omits the upstream browser UI and exposes scoring of supplied legal actions. */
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
const K=require('./kernel.js'), F=require('./feat.js');
const NCMAX=1024;
class NetPolicy{
  constructor(net,rng){
    this.net=net; this.rng=rng||K.makeRng(1);
    this.buf=new Uint8Array(1<<16); this.S=new Uint8Array(F.SD); this.C=new Uint8Array(NCMAX*F.CD); this.sc=new Float32Array(NCMAX);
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
export const kernel = __req('kernel'), features = __req('feat'), Network = __req('net'), Actor = __req('policy'), viewState = __req('view-state');
