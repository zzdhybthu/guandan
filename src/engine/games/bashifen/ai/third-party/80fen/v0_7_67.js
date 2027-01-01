/* 80分 v0.7.67 的 AI 引擎(手写引擎最后一版(v0.8.0 起测试版默认换成策略网络))。
 * 由 engines/build.js 从 963462e:80fen-test.html 的块① 原样生成,不要手改。 */
const _engine = (function(){
var module={exports:{}};

/* ============================================================
 * 80分 游戏引擎 —— 纯函数,不碰 DOM。
 * trump = {suit:'S'|'H'|'D'|'C'|null, rank}。suit 为 null 表示无主。
 * ============================================================ */

const RULES = {
  levelStart: 2,
  handSize: 25,
  kittySize: 8,
  // 抠底倍数 = 最后一墩每人出牌数 × 2
  kittyMultiplier: (lastLeadSize)=>2*(lastLeadSize||1),
  offsuitRankTractor: true,     // 主AA+副常主对可连(常驻)
  strictTractorFollow: true,    // 领出拖拉机、手中有同长(或更长可拆)拖拉机必须跟
  partialTractorFollow: true,   // 【可调】领出长拖拉机、手中只有更短拖拉机时必须跟出短的(默认开)
  pointRebelThreshold: 15,      // 【可调】手牌分数 ≤ 此值可完全造反(5的倍数,≤30;0=关闭)
  trumpRebelThreshold: 3,       // 【可调】手牌主牌张数 ≤ 此值也可完全造反(-1=关闭)
  maxRedeal: 3,                 // 同一局最多连续重新发牌次数(防止一直重发)
  /* 速通模式:级数只在 2/5/10/K/A 这几档上走,每局最多前进一档。
   * 一整场从 2 打到 A 正常要十几局,试玩时太长;速通把它压到最多 4 局。
   * 打开时必打关卡自动失效 —— 阶梯本身就是关卡,再叠一层只会更慢。 */
  speedRun: false,
  speedLadder: [2,5,10,13,14],  // 2 / 5 / 10 / K / A
};

const SUITS = ['S','H','D','C'];

function makeDeck(){                      // 两副牌 108 张,id 唯一
  const cards=[]; let id=0;
  for(let copy=0;copy<2;copy++){
    for(const s of SUITS) for(let r=2;r<=14;r++) cards.push({suit:s,rank:r,id:id++});
    cards.push({suit:'X',rank:15,id:id++});   // 小王
    cards.push({suit:'X',rank:16,id:id++});   // 大王
  }
  return cards;
}

function cardPoints(c){ return c.rank===5?5 : (c.rank===10||c.rank===13)?10 : 0; }
function countPoints(cards){ return cards.reduce((a,c)=>a+cardPoints(c),0); }

function rng(seed){ let a=seed>>>0; return function(){ a|=0; a=(a+0x6D2B79F5)|0;
  let t=Math.imul(a^(a>>>15),1|a); t=(t+Math.imul(t^(t>>>7),61|t))^t;
  return ((t^(t>>>14))>>>0)/4294967296; }; }

function shuffle(arr, rand){ const a=arr.slice();
  for(let i=a.length-1;i>0;i--){ const j=Math.floor(rand()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; }
  return a; }

// 切牌定先:各抽一张按自然大小(无级数,A>K>…>2,王最大;平手按黑桃>红桃>梅花>方块)
function cutForFirst(seed){
  const deck=shuffle(makeDeck(), rng(seed*7+3));
  const cuts=[0,1,2,3].map(s=>deck[s]);
  const sv={S:3,H:2,C:1,D:0,X:4};
  let first=0;
  for(let s=1;s<4;s++){
    const a=cuts[s],b=cuts[first];
    if(a.rank>b.rank||(a.rank===b.rank&&sv[a.suit]>sv[b.suit])) first=s;
  }
  return {cuts, first};
}

// firstTaker 先拿牌,逆时针轮流;前 100 张为手牌,后 8 张为底
function dealRound(seed, firstTaker=0){
  const deck=shuffle(makeDeck(), rng(seed));
  const hands=[[],[],[],[]];
  for(let i=0;i<100;i++) hands[(firstTaker+i)%4].push(deck[i]);
  return {hands, kitty:deck.slice(100), deck};
}

// ---- 主牌与大小序 ----
function effSuit(c, trump){
  if(c.suit==='X' || c.rank===trump.rank) return 'T';
  if(trump.suit && c.suit===trump.suit) return 'T';
  return c.suit;
}

function natOrder(trumpRank){ const r=[]; for(let x=2;x<=14;x++) if(x!==trumpRank) r.push(x); return r; }

// 有主:0..11 主花色散牌,12 副常主,13 正常主,14 小王,15 大王。
// 相邻可连:主A+副常、副常+正常、正常+小王、小王+大王;异花副常同级不连。
// 无主:13 常主(各花色同级),14 小王,15 大王。
function ordIdx(c, trump){
  if(c.rank===16) return 15;
  if(c.rank===15) return 14;
  if(c.rank===trump.rank){
    if(!trump.suit) return 13;
    return c.suit===trump.suit?13:12;
  }
  return natOrder(trump.rank).indexOf(c.rank);
}

// ---- 牌型判定 ----
function pairKey(c){ return c.suit+':'+c.rank; }

function decompose(cards, trump){
  const by={};
  for(const c of cards)(by[pairKey(c)]=by[pairKey(c)]||[]).push(c);
  const pairs=[], singles=[];
  for(const k in by){
    const arr=by[k];
    if(arr.length>=2) pairs.push([arr[0],arr[1]]);
    if(arr.length%2===1) singles.push(arr[arr.length-1]);
  }
  pairs.sort((a,b)=>ordIdx(a[0],trump)-ordIdx(b[0],trump));
  const comps=[]; let run=[];
  const flush=()=>{
    if(!run.length) return;
    if(run.length>=2) comps.push({type:'tractor',len:run.length,cards:run.flat(),
                                  top:ordIdx(run[run.length-1][0],trump)});
    else comps.push({type:'pair',cards:run[0],top:ordIdx(run[0][0],trump)});
    run=[];
  };
  /* 同一个 ordIdx 可能有不止一对 —— 三门副级牌对全是同一个序号,无主局的四门级数牌对
   * 也是。它们对成链是**可替换**的,所以不能一趟扫:遇到同序号当场断链的话,
   * **手上多出一对同序号的对子反而会把本来连得上的链切短**。主♠打2、手上
   * ♠A♠A(11)+♥2♥2(12)+♦2♦2(12)+♠2♠2(13),一趟扫切成两个二连对,而 11→12→13
   * 本该是一个三连对。
   * 改成分层:同序号的第 1 对算第 0 层、第 2 对第 1 层……,一层一层地扫,
   * 层内 ordIdx 严格递增,最长的链必然落在第 0 层。
   * 只有一层时(绝大多数手牌)这一段和原来的一趟扫**逐字等价**。 */
  const layer=[];
  for(let i=0;i<pairs.length;i++)
    layer.push(i && ordIdx(pairs[i-1][0],trump)===ordIdx(pairs[i][0],trump) ? layer[i-1]+1 : 0);
  const nLayer=layer.length ? Math.max(...layer)+1 : 0;
  for(let L=0;L<nLayer;L++){
    for(let i=0;i<pairs.length;i++){
      if(layer[i]!==L) continue;
      const p=pairs[i];
      if(run.length && ordIdx(p[0],trump)===ordIdx(run[run.length-1][0],trump)+1) run.push(p);
      else { flush(); run=[p]; }
    }
    flush();
  }
  for(const s of singles) comps.push({type:'single',cards:[s],top:ordIdx(s,trump)});
  return comps;
}

function classify(cards, trump){
  if(!cards||!cards.length) return null;
  const es=effSuit(cards[0],trump);
  if(!cards.every(c=>effSuit(c,trump)===es)) return null;
  if(cards.length===1) return {type:'single',suit:es,top:ordIdx(cards[0],trump),cards};
  const comps=decompose(cards,trump);
  if(comps.length===1){ const c=comps[0]; return {type:c.type,len:c.len,suit:es,top:c.top,cards}; }
  return {type:'throw',suit:es,cards,comps,top:Math.max(...comps.map(c=>c.top))};
}

// ---- 跟牌合法性(门内有对必对) ----
function countPairsIn(cards){
  const by={}; for(const c of cards) by[pairKey(c)]=(by[pairKey(c)]||0)+1;
  return Object.values(by).reduce((a,n)=>a+Math.floor(n/2),0);
}
function maxTractorLen(cards, trump){
  return Math.max(0,...decompose(cards,trump).filter(c=>c.type==='tractor').map(c=>c.len));
}
function pairsInLead(lead){
  if(lead.type==='pair') return 1;
  if(lead.type==='tractor') return lead.len;
  if(lead.type==='throw') return lead.comps.reduce((a,c)=>a+(c.type==='pair'?1:c.type==='tractor'?c.len:0),0);
  return 0;
}

function isLegalFollow(hand, lead, chosen, trump){
  const n=lead.cards.length;
  if(chosen.length!==n) return false;
  const ids=new Set(hand.map(c=>c.id));
  const seen=new Set();
  for(const c of chosen){ if(!ids.has(c.id)||seen.has(c.id)) return false; seen.add(c.id); }
  const suitInHand=hand.filter(c=>effSuit(c,trump)===lead.suit);
  const chosenInSuit=chosen.filter(c=>effSuit(c,trump)===lead.suit);
  if(chosenInSuit.length!==Math.min(n,suitInHand.length)) return false;
  const need=pairsInLead(lead);
  if(need>0){
    const must=Math.min(need,countPairsIn(suitInHand));
    if(countPairsIn(chosenInSuit)<must) return false;
  }
  if(RULES.strictTractorFollow && lead.type==='tractor'){
    const m=maxTractorLen(suitInHand,trump);
    const cm=maxTractorLen(chosenInSuit,trump);
    if(m>=lead.len && cm<lead.len) return false;                    // 有长必跟(可拆子拖拉机)
    if(RULES.partialTractorFollow && m>=2 && m<lead.len && cm<m) return false; // 【可调】短拖也必须跟
  }
  return true;
}

// ---- 一墩胜负 ----
function structSig(comps){ return comps.map(c=>c.type+(c.len||'')).sort().join(','); }
/* 候选这一手够不够格和领出比大小 —— 「结构对得上」的准确含义。
 *
 * 口径:候选的组件可以**拆**,不能**并**。拖拉机拆得成对子和单张、对子拆得成两张单;
 * 反过来两张单并不成一对、两个不相连的对子并不成拖拉机。于是:
 *   · 一对主 盖得住「两张单」的甩牌 —— 毙掉撒牌最常见的形态就是这个
 *   · 一副主拖拉机 盖得住「两个不相连的对子」
 *   · 两张单 盖不住一对、两个不相连的对子 盖不住拖拉机(和以前一样)
 *
 * 旧版要求组件构成**逐字相同**(structSig 相等),于是主 ♥8♥8 去毙 ♦Q+♦J 的撒牌时,
 * 这一手在 resolveTrick 里被整个跳过,撒牌方反而收了这一墩。
 * 而 checkThrow 那一侧的 canBeatComp 早就认「拖拉机压对子」—— 一副引擎里两套口径。
 *
 * 实现:只需要把领出里的**连对段**(对子算 1 段、长度 L 的拖拉机算 L 段)装进候选的
 * 连对段里,一段装得下几对就是它的容量;单张不用管,装完之后剩的牌必然正好够。
 * 段数是个位数,直接回溯。 */
function structMatches(cand, lead){
  if(cand.cards.length!==lead.cards.length) return false;
  const runs=x=>(x.type==='throw'?x.comps:[x])
    .filter(c=>c.type!=='single').map(c=>c.type==='tractor'?c.len:1).sort((a,b)=>b-a);
  const need=runs(lead), cap=runs(cand);
  const fit=(i)=>{
    if(i===need.length) return true;
    for(let j=0;j<cap.length;j++){
      if(cap[j]<need[i]) continue;
      cap[j]-=need[i];
      if(fit(i+1)) return true;
      cap[j]+=need[i];
    }
    return false;
  };
  return fit(0);
}

function resolveTrick(plays, trump){
  const lead=classify(plays[0].cards,trump);
  let winIdx=0, best=lead;
  for(let i=1;i<plays.length;i++){
    const cl=classify(plays[i].cards,trump);
    if(!cl || !structMatches(cl,lead)) continue;
    if(cl.suit===best.suit){ if(cl.top>best.top){winIdx=i;best=cl;} }
    else if(cl.suit==='T'){ winIdx=i; best=cl; }
  }
  return {winner:plays[winIdx].seat,
          points:countPoints(plays.flatMap(p=>p.cards)),
          winningPlay:best};
}

// ---- 甩牌校验(失败仅强制出小,不罚分) ----
function canBeatComp(suitCards, comp, trump){
  if(comp.type==='single') return suitCards.some(c=>ordIdx(c,trump)>comp.top);
  const comps=decompose(suitCards,trump);
  if(comp.type==='pair')
    return comps.some(c=>(c.type==='pair'||c.type==='tractor')&&c.top>comp.top);
  return comps.some(c=>c.type==='tractor'&&c.len>=comp.len&&c.top>comp.top);
}
function checkThrow(hands, seat, cards, trump){
  const lead=classify(cards,trump);
  if(!lead||lead.type!=='throw') return {ok:true};
  /* 先把**被压住的**组件全找出来,不是找到一个就收工 —— 罚出哪一组只在这些里面挑。 */
  const beaten=lead.comps.filter(comp=>{
    for(let p=0;p<4;p++){
      if(p===seat) continue;
      const sc=hands[p].filter(c=>effSuit(c,trump)===lead.suit);
      if(canBeatComp(sc,comp,trump)) return true;
    }
    return false;
  });
  if(!beaten.length) return {ok:true};
  /* 罚出**被压住的那些里最小的一组**:先比张数(单张 < 对子 < 拖拉机),张数相同再比 top。
   *
   * 两处都曾经写错(v0.7.16 一起改口):
   *   ① 挑选范围是「被压住的」,不是全部组件。甩 ♥3♥3 + ♥A、别家 ♥K♥K —— ♥A 是这门
   *      最大的,没人压得住,被压的只有 ♥3♥3,那就出 ♥3♥3,不能因为「♥A 张数少」去出 ♥A。
   *   ② 在这个范围里「最小」先比张数。甩 ♠4♠4 + ♠9、别家 ♠5♠5 + ♠K 两组都被压,
   *      出 ♠9;旧写法只比 top 会出 ♠4♠4 —— 一对比一张单贵得多,「罚」反而罚重了,
   *      还把一对拆散。
   * 两个例子单看任何一个都分不出这两条,合起来才定得下来。 */
  const size=c=>c.cards.length;
  const lowest=beaten.reduce((a,c)=>
    size(c)!==size(a) ? (size(c)<size(a)?c:a) : (c.top<a.top?c:a));
  return {ok:false, forced:lowest.cards};
}

// ---- 亮主/反主/造反/加固 ----
// strength: 1=单张常主,2=一对常主,3=小王对,4=大王对(王对→无主)。
function declarationOf(cards, trumpRank){
  if(cards.length===1 && cards[0].rank===trumpRank) return {suit:cards[0].suit,strength:1};
  if(cards.length===2 && pairKey(cards[0])===pairKey(cards[1])){
    if(cards[0].rank===trumpRank) return {suit:cards[0].suit,strength:2};
    if(cards[0].rank===15) return {suit:null,strength:3};
    if(cards[0].rank===16) return {suit:null,strength:4};
  }
  return null;
}
// 反主:强度必须更高。**同一个人不能反自己** —— 他想加强只有「加固」这一条路
// (同花色单张→一对,见 canReinforce2);改花色、或用王对把自己的主反成无将,
// 都不是加固而是自己打乱自己。旧版这里只比 strength、不看座位,而 aiDeclDecide
// 拿它当唯一的合法性闸门,于是 AI 真的会反自己(实测:自己亮♠单张后,
// 改亮♥对 / 小王对 / 大王对三种都返回 true),对应的惩罚却只有 −9 分,压不住无将的抢摊红利。
function canOverride(cur, next, seat){
  if(!cur) return true;
  if(next.strength<=cur.strength) return false;
  if(seat!==undefined && cur.seat===seat) return false;
  return true;
}
// 有对并非必亮对 —— 亮单与亮对是两个不同的选择,都要交给打分:
//   亮单:不暴露这一对,更容易被别家一对常主反掉,但保留了「加固」这条后路;
//   亮对:除大小王对外无人能反,但把一对牌明明白白摊给对手看。
// 实战里,对该门作主信心不足却想试一手、或扰乱对手的动机大过手牌本身好坏时,会选亮单。
function declOptions(hand, trumpRank){
  const opts=[];
  for(const s of SUITS){
    const n=hand.filter(c=>c.suit===s&&c.rank===trumpRank).length;
    if(n>=2){ opts.push({suit:s,strength:2}); opts.push({suit:s,strength:1,hasPair:true}); }
    else if(n===1) opts.push({suit:s,strength:1});
  }
  return opts.sort((a,b)=>b.strength-a.strength);
}
function jokerPairOf(hand){
  const bj=hand.filter(c=>c.rank===16).length, sj=hand.filter(c=>c.rank===15).length;
  if(bj>=2) return {suit:null,strength:4};
  if(sj>=2) return {suit:null,strength:3};
  return null;
}
// 定主后谁坐庄。庄定盘:庄家恒不变 —— 亮主/反主/王对造反都只改主色,不易庄不拿底;
// 无庄盘(首局、或完全造反后的抢庄盘):最终亮主者坐庄,无人亮主则先拿牌者坐庄。
function dealerAfterDecl({dealerKnown, dealer, declSeat, firstTaker}){
  if(dealerKnown) return dealer;
  return declSeat>=0?declSeat:firstTaker;
}

// 加固:仅亮主者本人、单张→一对、且必须先于任何造反(王对/低分造反)
function canReinforce2(decl, seat, hand, trumpRank, rebelHappened){
  if(!decl||decl.seat!==seat||decl.strength!==1||rebelHappened||decl.suit===null) return false;
  return hand.filter(c=>c.suit===decl.suit&&c.rank===trumpRank).length>=2;
}

// 完全造反资格:手牌分数 ≤ pointRebelThreshold,或主牌张数 ≤ trumpRebelThreshold
function canFullRebel(hand, trump){
  const p=RULES.pointRebelThreshold, t=RULES.trumpRebelThreshold;
  const pts=countPoints(hand);
  const nT=hand.filter(c=>effSuit(c,trump)==='T').length;
  const byPts=p>0&&pts<=p, byTrump=t>=0&&nT<=t;
  return {ok:byPts||byTrump, pts, nT, byPts, byTrump};
}

// ---- 本局结算 ----
function scoreRound({defPoints, kitty, defWonLastTrick, lastLeadSize}){
  const kittyPts=countPoints(kitty);
  const mult=RULES.kittyMultiplier(lastLeadSize);
  const total=defPoints + (defWonLastTrick ? kittyPts*mult : 0);
  if(total<80){
    return {defendersWin:false, total, kittyPts, mult, declarerLevelsUp: total===0?3 : total<40?2 : 1};
  }
  return {defendersWin:true, total, kittyPts, mult, defenderLevelsUp: Math.floor((total-80)/40)};
}

// ---- 整场推进:升级与庄家轮换 ----
// 庄家方守住 → 升级、前庄对家连庄;闲家上台 → 闲家升级、前庄下家坐庄。
// 任一队级数打过 A(>14)整场获胜。
// 必打关卡有两层,旧版只做了第一层:
//   1) **不可跳级**:升级途中跨过关卡就停在关卡上(打3升3级本应到6,5是关卡则停在5)。
//   2) **必须打过**:过这一关的条件是本队在该级**坐庄守住**过(v0.7.1 前只要求坐过庄)。
// 第二层原来是缺的,而且缺得不显眼:旧注释写「落点正好等于关卡不算跳过 ——
// 那本来就要在该级打一局」,这句话对庄家成立、对闲家不成立 ——
// 一局打的是**庄家方**的级数,所以一支队停在 2 上当闲家、上台升一级,
// 是从没打过这一关就过去了(实战报障:闲家本级 2,抢到 150 分直接打 3)。
function clampAtGate(from, to, gates){
  if(!gates||!gates.length||to<=from) return {level:to, gate:null};
  const hit=gates.filter(g=>g>from&&g<to).sort((a,b)=>a-b)[0];
  return hit===undefined?{level:to, gate:null}:{level:hit, gate:hit};
}

/* played[team] = 该队已经**坐庄守住**过的最高级数(没有则 -1)。
 * 传 null / 不传 = 只做第一层(不可跳级),用于旧调用方与消融。
 * 返回值里带上更新后的 played,调用方存回去即可 —— 引擎自己不留状态。
 *
 * v0.7.1:口径从「坐过庄」收紧为「坐庄且守住」。
 * 旧版把「这一局在打这一级」本身当成打过的证据 —— 但坐庄输了是**没打过这一关**,
 * 只是被人从这一级上打下去了。实战报障:关卡 10 上坐庄丢庄,下一次上台却直接过了 10。
 * 收紧之后不会卡死:停在关卡上的一方下一局必坐庄(守住是对家连庄、上台是自己坐庄),
 * 只是可能要在同一级上反复坐几局,直到真正守住。 */
function advanceMatch(levels, declSeat, sc, gates, played){
  const declTeam=declSeat%2;
  const L=levels.slice();
  const pl=played?played.slice():null;
  if(pl&&!sc.defendersWin) pl[declTeam]=Math.max(pl[declTeam],L[declTeam]);
  let dealer, up, team;
  if(!sc.defendersWin){ team=declTeam; up=sc.declarerLevelsUp; dealer=(declSeat+2)%4; }
  else { team=1-declTeam; up=sc.defenderLevelsUp; dealer=(declSeat+1)%4; }
  if(RULES.speedRun){
    // 只在阶梯上走,一局最多一档;在 A 上再赢就是打过 A(>14 → 整场结束)
    const ld=RULES.speedLadder;
    const nx=ld.find(x=>x>L[team]);
    L[team]=up>0?(nx===undefined?L[team]+1:nx):L[team];
    const over=L[0]>14||L[1]>14;
    return {levels:L, dealer, matchOver:over,
            winnerTeam:over?(L[0]>14?0:1):null,
            gateStopped:null, gateHeld:null, played:pl};
  }
  const c=clampAtGate(L[team], L[team]+up, gates);
  let level=c.level, gateStopped=c.gate, gateHeld=null;
  // 停在关卡上、却没在这一级坐庄守住过 → 原地不动。
  if(gates&&gates.length&&pl&&up>0&&gates.includes(L[team])&&pl[team]<L[team]){
    level=L[team]; gateStopped=null; gateHeld=L[team];
  }
  L[team]=level;
  const matchOver=L[0]>14||L[1]>14;
  return {levels:L, dealer, matchOver, winnerTeam:matchOver?(L[0]>14?0:1):null,
          gateStopped,        // 非 null = 跳级被关卡拦下,停在关卡上
          gateHeld,           // 非 null = 卡在这一关上,因为本队还没坐庄守住过这一级
          played:pl};
}

/* ---- 随机合法 AI(M3 换启发式) ---- */
function removeCard(hand,c){ const i=hand.findIndex(x=>x.id===c.id); hand.splice(i,1); }
function pickRandom(arr,k,rand){ return shuffle(arr,rand).slice(0,k); }

function aiLead(hand, trump, rand){
  if(rand()<0.3){
    const bySuit={};
    hand.forEach(c=>{(bySuit[effSuit(c,trump)]=bySuit[effSuit(c,trump)]||[]).push(c);});
    const pairs=[];
    for(const s in bySuit) decompose(bySuit[s],trump).forEach(c=>{
      if(c.type==='pair') pairs.push(c.cards);
      if(c.type==='tractor') for(let i=0;i<c.len;i++) pairs.push(c.cards.slice(i*2,i*2+2));
    });
    if(pairs.length) return pairs[Math.floor(rand()*pairs.length)];
  }
  return [hand[Math.floor(rand()*hand.length)]];
}

function bruteFollow(hand, lead, trump, rand){
  const n=lead.cards.length;
  for(let t=0;t<300;t++){
    const c=pickRandom(hand,n,rand);
    if(isLegalFollow(hand,lead,c,trump)) return c;
  }
  return hand.slice(0,n);
}

function genFollow(hand, lead, trump, rand){
  const n=lead.cards.length;
  const inSuit=hand.filter(c=>effSuit(c,trump)===lead.suit);
  const rest=hand.filter(c=>effSuit(c,trump)!==lead.suit);
  let chosen=[];
  if(inSuit.length<=n){
    chosen=[...inSuit, ...pickRandom(rest,n-inSuit.length,rand)];
  }else{
    const comps=decompose(inSuit,trump);
    if(RULES.strictTractorFollow && lead.type==='tractor'){
      const full=comps.find(c=>c.type==='tractor'&&c.len>=lead.len);
      if(full) chosen=full.cards.slice(0,lead.len*2);
      else if(RULES.partialTractorFollow){
        const part=comps.filter(c=>c.type==='tractor').sort((a,b)=>b.len-a.len)[0];
        if(part) chosen=part.cards.slice();
      }
    }
    const targetPairs=Math.min(pairsInLead(lead),countPairsIn(inSuit));
    if(targetPairs>0){
      const used=new Set(chosen.map(c=>c.id));
      const pairUnits=[];
      comps.forEach(c=>{
        if(c.type==='pair') pairUnits.push(c.cards);
        if(c.type==='tractor') for(let i=0;i<c.len;i++) pairUnits.push(c.cards.slice(i*2,i*2+2));
      });
      let have=Math.floor(chosen.length/2);
      for(const u of pairUnits){
        if(have>=targetPairs||chosen.length+2>n) break;
        if(u.some(c=>used.has(c.id))) continue;
        u.forEach(c=>used.add(c.id));
        chosen.push(...u); have++;
      }
    }
    const used2=new Set(chosen.map(c=>c.id));
    chosen.push(...pickRandom(inSuit.filter(c=>!used2.has(c.id)),n-chosen.length,rand));
  }
  return isLegalFollow(hand,lead,chosen,trump)?chosen:bruteFollow(hand,lead,trump,rand);
}

/* ============================================================
 * v3 公共标尺 —— 三个阶段(亮主/扣底/出牌)共用的基础量。
 * 一切分值都尽量折算成「分」(5/10/K 的那个分),这样期望收益与
 * 机会成本能直接相减,而不是靠一堆不同量纲的魔法数打架。
 * ============================================================ */

const AIP = {                 // v3 可调参数,全部集中在这里便于调参
  voidValue: 68,              // 完全断门的战略价值(折算成分;扫参在 62~100 区间是平的,取低端)
  voidChainCredit: 0.55,      // 靠稳赢牌保住牌权再断门的折价(笔记里的「视为50%」)
  buryTrumpBlock: 400,        // 主牌埋底的硬性阻力
  buryAceBlock: 200,          // 副花色 A 埋底的硬性阻力(见 faceValue;旧版是 +30,会被断门收益压过)
  /* 跟牌侧「他这门有几张」的两条收紧(见 pSurvive 的 kOf)。各自 0 = 退回人均份额。 */
  holdKRange: 1,             // 持有区间(硬上下界)夹一道
  voidCondK: 1,              // 已知断门 → 条件概率抬高他在别门(尤其主门)的密度
  voidCondMax: 2.2,          // 抬高倍数的上限(断三门时 pool 会很小,别让它发散)
  /* 「毙得够高」的候选(见 ruffGuardFollow + oppSpendCeil)。默认开,台面 ≥10 分才考虑。
   *
   * v0.7.1 第一版按「他有没有更大的主」定门槛,实测 −0.92 ±0.15,插桩查明原因:
   * 断门那家主牌密度高,能过门槛的只剩大小王 —— 178 次触发里 85% 打的是王,
   * 而 78% 的墩台面是 0 分。掏一张王去赢一墩空气。
   *
   * v0.7.3 换成「他肯不肯花」(oppSpendCeil):门槛取「他拿得出」与「他肯拿出」的小者。
   * 王的占比 85% → 29%,中间那一档(副级牌 25%、主Q 10%、主A 9%、正级牌 7%)终于出线。
   * 配对四批 2800 副:+0.11±0.12 / +0.14±0.10 / +0.07±0.12 / +0.23±0.10,
   * 合并 **+0.15 ±0.05(t=2.69)**;可避免的被盖毙 118 → 110 次、870 → 765 分;
   * 庄家丢最后一墩 +1.7 个百分点(不设闸时是 +2.8~4.6,所以分的闸还是要留)。 */
  ruffGuard: 1,
  /* 埋分的影子成本:每 1 分底分,额外折算多少「分」的留手负担。
   * 动机是 riskBury 只算直接损失,没算「为守住这笔底分,整局都要留手」。
   * 实测这个杠杆推不动:shadow 0.15/0.3/0.6 三档,平均埋底分只从 11.8 掉到
   * 11.3/11.2/10.7,分数 −0.18±0.12 / −0.13±0.15 / +0.25±0.25 全在噪声里。
   * 默认 0。留着是因为它是上面那个 2×2 的自变量。 */
  buryPtShadow: 0,
  buryLowConf: 2,             // (v0.7.23 测试版默认开)守末墩没信心时每分底分的额外代价(0 = 旧行为),见 aiDiscard
  buryConfLine: 0.75,
  buryConfBand: 0.2,
  /* 队友「压回来」要分清是被本门大牌压的、还是被毙掉的(见 partnerRescueP)。
   * 0 = 退回旧行为(两种情形共用一个 share)。 */
  rescueRuffAware: 1,
  /* 规则级加成(push 的第 5 参是**罚分**,所以负数才是加成)。取 −25,和它的同门规则
   * ruffOppBonus / ruffPartnerBonus 同量级。为什么需要加成:0 的时候候选生成了 437 次
   * 只被选中 6 次 —— 大主被 futureValue 的留手价值压着不肯出,而那笔留手价值是按
   * 「守最后一墩」标定的,和「这一墩会不会被原样端走」不是一回事。这是 §8 记过的
   * 同一个上游缺口(打分器只算一墩)。实测 150 局:可避免的被盖毙 123 → 92 次。 */
  ruffGuardBonus: -25,
  ruffGuardMinPts: 10,       // 台面分下限(0 = 不设闸)。空气墩上这条规则挣不到钱
  ruffGuardEnd: 1,           // 收官阶段也允许(0 = 只在中盘)
  /* 对手的「肯不肯花」模型(见 oppSpendCeil)。0 = 退回只按持有分布定门槛。 */
  oppSpendModel: 1,
  oppSpendGain: 1,           // 台面分在他眼里的权重
  oppSpendTempo: 4,          // 拿到牌权对他值多少分
  /* 把「他肯不肯花」接进 pSurvive 的盖毙那一支(v0.7.4)。0 = 退回 0.90/0.50 两个常数。 */
  /* v0.7.21 测试版改 0:test/calib-trick.js 量到「我毙了、预测 ≥0.9」实际只有 79% / 81% 拿下 ——
   * 对手(AI 自己,更别说人)并不是「不值得就不盖毙」。关掉后 96.6% vs 95.8%、96.8% vs 96.5%。 */
  willingBeats: 0,
  /* 后手还有已知断门的对手时,毙牌的罚分(v0.7.5,见上面的反事实回放)。
   * push 的第 5 参是罚分,所以正数才是罚。0 = 关闭。 */
  ruffVoidBehind: 20,       // 见上面 voidBehind 处的反事实回放
  /* 对子/拖拉机被压的概率单独按组合算(见 pBeaterIn)。pairUrn=0 退回旧的单张公式。 */
  pairUrn: 1,
  tractorTighten: 0.6,        // 拖拉机还要求连着,在 p^need 之上再收一道
  /* 「在外还有更大的对子」的概率低于这个值,就把自己的对子当钢板(见 pPairAbove)。
   * 0 = 退回旧版那个「只要还有两张没见就算对手有对」的布尔判据。
   *
   * **扫参的坡顶在 0.25~0.35(样本外 0.30 → +1.48 分/局, t=2.0),这里故意不取。**
   * isBossPlay 的语义是「钢板」,护底 / 甩牌 / 领出三处都拿它当**确定性**用;
   * 0.30 会把「对手有对的概率 26%」、也就是只有 74% 胜率的对子标成钢板 ——
   * 那是 endKittyWeight 那次的同款错误:让一个数值去买它语义上不该买的东西。
   * 0.15 的口径是「≥85% 才叫钢板」,实测 +0.17(SE 0.46),无害。
   * 那 1.5 分的正确取法是把 pPairAbove 当**连续概率**接进打分,而不是放宽布尔阈值。 */
  pairBossMaxP: 0.15,
  kittyMult: 2,               // 抠底倍数的估计值(按最后一墩单张算)
  kittyPointBias: 0.8,        // 闲家倒推底分时的折扣(庄家倾向不埋分)
  jokerPairHold: 7,           // 王对的**成对溢价**(单张的压制价值已在 trumpHold 里,别算两遍)
  /* v0.7.8 ——「差一张就是钢板」的期权价值(见 futureValue)。
   * 报障「AA 打完无 K 有 Q,不该先打 Q」。定点反事实 700 局 1032 个决策点:
   * 在外更大**恰 1 张**且这门我还剩 ≥2 张时,改打这门最小的一张值 +1.74 ±0.78;
   * 在外更大 ≥2 张时是 −0.20 ±0.74 —— 病灶不是「领高牌」,是**期权被提前扔掉**。
   * 做成规则之后配对自对弈 12 与 16 各三批 × 700 副,合并 +0.34 ±0.18 / **+0.41 ±0.18**
   * —— 两者差不到一个 SE,取实测过的 16。0 = 关(与 v0.7.7 行为完全一致)。 */
  nearBossHold: 16,           // 「上面只剩一张」的留手溢价(0 = 关)
  nearBossLeadOnly: 1,        // 只在领出侧生效(反事实量的就是领出侧)
  jokerPairDecl: 5,           // 庄家方护底的额外溢价
  trumpHoldBase: 2.5,         // 一张主牌的留手底价
  trumpHoldTop: 14,           // 「在外已无更大」时额外的留手价值(相对刻度,见 trumpHold)
  gateDamp: 0.6,              // 对手面临必打关卡时,丢分损失的封顶折减
  /* 钢板领出的基础分(v4:原 56 里有一截其实是「拿住牌权」,
   * 已改由 leadTempo 按手上剩余待兑现单元算出来,基础分相应下调)。
   * v0.6.0 重标定:非钢板那一支在 v0.5.8 换成真实期望分之后,两支的量纲第一次可比,
   * 40 就显得偏高了。坐标扫参(配对差,400 种子 × 交换阵营):
   *     46 → −0.83 ±0.36    40 → 基准    34 → **+0.41 ±0.38**    28 → +0.04    22 → +0.30
   * 取 34。注意它仍然不是「真实的分」—— 见 DESIGN.md §7 那一行,
   * 要彻底摆正得把钢板支也拆成 p·Gain −(1−p)·Loss。 */
  bossBase: 34,
  /* ========== v0.6.1 ========== */
  /* 「领一轮主牌,队友也被迫跟出一张」的代价 —— 把 v0.6.0 查出来的那条先验
   * 从 drawTrumpValue 的符号偏差里拿出来,写成显式项。
   * **默认 0 —— 配对对照 −0.19 ±0.80,没挣到分。**
   * 它不是错的(丢最后一墩 29.3% → 28.8% 略好),只是显式化之后
   * 强度、形状、豁免条件三样都得重新标定,而这一轮标定没跑出正收益。
   * 代码和判据留着:它比藏在符号里清楚得多,下一次连 leadWeakTrump 一起动时从这里接。 */
  trumpLeadPrior: 0,
  dtNegDamp: 0.5,             // 先验显式化之后,dt 负半边保留多少(它现在只表达「主牌不占优」)
  /* 钢板领出也走统一期望分口径,让 bossBase 退休。
   * **默认 0 —— 能做到打平,做不到更好,而那个常数没能真的消失。**
   * 扫参(配对差,相对 v0.6.0):
   *     bossShapeBonus  6 → −1.14      14 → −0.28      **22 → −0.04**(丢最后一墩 27.3%)
   *     22 + futLeadCashDamp .15 + leadTempoWeight 1.4 → −0.00
   * 也就是说:统一之后要靠一个 22 分的常数才能回到原位 —— 那不过是 bossBase 换了个名字。
   * 说明这个常数**扛着 EV 模型没表达出来的真东西**(多半是「保住牌权把整串钢板依次兑现」
   * 这件事的复利,leadTempo 的贴现和只算了一层)。真正的解法是把 tempo 做成多墩推演,
   * 不是把常数搬家。想在线上 A/B:`leadEV2:1, bossShapeBonus:22` 这一档是打平的,
   * 而且「庄家丢最后一墩」比默认档好 2 个百分点。 */
  leadEV2: 0,
  futLeadCashDamp: 0.35,      // 副牌钢板领出时机会成本的折扣:它的未来价值本来就是「以后领出去收分」
  bossShapeBonus: 22,         // 配套 leadEV2=1 时的取值(扫参最优);leadEV2=0 时不生效

  /* ========== v0.7.0:收官蒙特卡洛(endgameSearch) ========== */
  egSearch: 1,                // 总开关
  /* 剩几张牌起用搜索。v0.7.0~v0.7.19 是 5;那时扫过「60 样本 + 从 6 张起搜」更差
   * (+1.17 vs +1.46,相对 eg 关闭),结论是「状态空间大了样本就不够用」。
   * 第二赛季 zai-glm 把它提到 8、同时让样本数随深度**递减**(egSamplesBy),量到正的 ——
   * 我们复量(配对自对弈,对正式版 v0.7.19,三批 × 700 种子,egVoidW 与否无差别):
   *   +0.71 ±0.37 / +1.01 ±0.36 / +0.97 ±0.41 分/局
   *   +0.020 ±0.009 / +0.025 ±0.008 / +0.025 ±0.009 级/局,合并约 **+0.024 ±0.005(t≈4.7)**
   *   庄家丢最后一墩 36.0→28.7 / 33.3→29.3 / 39.1→31.9
   * 代价:每局 AI 用时 0.43 → 1.34 s(node),最慢一步 484 → 695 ms。 */
  egMaxCards: 12,             // (v0.7.39 测试版 8 → 12)收官搜索从几张开始;16 反而变差,见 ai-progress 路线 ①
  /* 每次决策抽多少个世界。扫参(配对差,相对 eg 关闭,350 种子 × 交换阵营):
   *     30 样本 → +1.21 ±0.52     **60 样本 → +1.46 ±0.52**
   *     60 样本 + 从 6 张起搜 → +1.17 ±0.62(更贵却更差,状态空间大了样本就不够用)
   * 取 60/5 张。约 400ms/局,界面无感(本来就有 1~3 秒思考延迟)。 */
  egSamples: 60,
  egMinSamples: 20,           // 抽不满这么多就退回启发式(约束太紧,样本不可信)
  egRetries: 24,              // 单个世界的重试次数
  egMaxCands: 6,              // 候选多于这个数就不搜(预算)
  /* 搜得更深时样本数按深度递减:samples = max(egMinSamples, egSamples − egSamplesBy×(n−5))。
   * 来自第二赛季 zai-glm 的提交(fork 我们的 v0.7.14,Apache-2.0):egMaxCards 8 + 这一项。
   * 0 = 不递减(旧行为)。 */
  egSamplesBy: 8,             // 8 张时 36 个世界、5 张及以下仍是 60
  /* 抽样按软断门概率加权:一张牌落到某家的权重 = 空位 × (1 − pVoid)^egVoidW。
   * 旧版只用硬缺门(voids)排除、其余按空位均匀 —— 「多半没这门」的那家照样分到这门的牌。
   * 同样来自 zai-glm(他们 κ=2)。0 = 不加权(旧行为)。
   * **我们这里量不出来**:5 张时 +0.06 ±0.09 分/局(只改变 8.6% 的种子);
   * 8 张时直接对打(带 vs 不带,两批 × 350 种子)−0.17 ±0.36 / +0.01 ±0.37 分,
   * −0.006 / +0.004 级。zai-glm 那边的增益大概来自它的基座(v0.7.14)还没有
   * egKittyModel —— 两件事都是在修「抽出来的世界不像真的」。默认关。 */
  egVoidW: 0,
  /* 收官抽样:底牌按庄家的埋底策略抽,不再是「三家塞满之后剩下的牌」(见 sampleWorld)
   * 配对自对弈三批 × 700 种子:**+0.78 ±0.28 / +1.41 ±0.27 / +0.96 ±0.25**,
   * 合并 +1.05 ±0.15(t=6.9),符号检验 p=5e-4 / 6e-5 / 7e-5;
   * 庄家丢最后一墩 33.1→30.7 / 34.9→28.1 / 36.4→32.4。
   * 另一组独立复跑(种子 500001+ / 600001+ / 700001+,与上面三批不重叠):
   * +1.09 ±0.26 / +1.20 ±0.28 / +1.02 ±0.26,合并 **+1.10 ±0.15(t=7.1)**,
   * 庄家丢末墩 35.1→30.7 / 37.4→31.0 / 37.3→32.1。
   * 只影响看不见底牌的三家 —— 庄家自己知道,他的 kittySize 是 0。
   * 顺带查过一条:旧写法里底牌是「分不下去的牌」的泄压阀,先填满等于焊死阀门,
   * 抽样拒绝率 2.74% → 3.26%、每次搜索到手的世界 60.0 → 59.6、退回启发式 2.74% → 2.70%
   * —— 分不是靠「更常不搜索」挣的。 */
  egKittyModel: 1,            // 1 = 按埋底策略抽;0 = 均匀(v0.7.14 及以前)
  /* 分牌进底牌的相对权重,以及它为什么不算标定死
   * 0.35 与 0.7 同一批种子 +0.78 / +0.99,差在噪声里,取中间的 0.6。
   * 「按它抽出的底分期望 ≈ 12、和实际埋底对得上」这句话是在**收官时的未见牌池**上说的;
   * 换成庄家自己那 33 张当池子复量(400 副),0.6 抽出 14.5 分而 aiDiscard 实际埋 11.5 分,
   * 要对上得降到 0.45。主牌 0 张、A 0 张两项两边完全一致。分数上没差别(见上),
   * 但别把这一格当成一个已经标定死的常数。 */
  egKittyPtW: 0.6,            // 分牌进底牌的相对权重(1 = 和闲牌一样容易被埋)
  /* 底牌按点数加权(egKittyRankW,11-09):AI 庄家实际埋牌比例(1500 副,副牌):3 76% · 4 72% · 5 47% · 6 60% · 7 51% · 8 42% · 9 33% · 10 18% · J 23% · Q 20% · K 10% · A 0。
   * 旧模型只分「分牌 0.6 / 其他 1」—— Q 和 3 一样容易进底,于是 A 出完之后这门在外最大的 K / Q 被抽进底牌 44~66%(实 15~25%,test/top-odds.js SEATS=1)。
   * 数组按点数下标给相对权重;null = 旧行为。 */
  egKittyRankW: null,
  /* 收官抽样:把亮主者亮出的那几张(级牌 / 王对)钉在他手里 —— 硬信息,不是推断
   * (需要 view 带 curDecl / decl,界面、裁判、ai-h2h 都给了)。三批 × 700 种子:
   * +0.29 ±0.19 / −0.07 ±0.17 / −0.05 ±0.17,合并 +0.05 ±0.10,只改变 16% 的种子 ——
   * 到收官时那几张多半已经打出来了。信息是对的,分挣不到。 */
  egDeclKnown: 0,             // 默认关
  /* 收官精确解:抽样世界里用完全信息极小极大代替推演(见 egSolve)
   * ≤3 / ≤4 张实测都持平。注意那个「持平」带着一个已知的坑,见 egDedupSingles 的注释。 */
  egExact: 0,                 // 剩这么多张及以下时启用(0 = 关)
  /* 搜索结果与启发式打分的融合方式。
   * 目标函数是「我方净升几级」,量纲和分制完全不同,不能直接相加 ——
   * 用它**排序**,只有当最优候选比启发式选中的那个高出 egMargin 级时才改判。
   * 这样保留启发式在样本噪声区的判断,只在搜索有明确意见时接管。 */
  egMargin: 0.03,
  /* (v0.7.40 候选)改判还要过显著性:最优候选与启发式那手在**同一批世界**上的配对差,均值要大于 egZ 个标准误。
   * 真人牌谱(10-14,58 局)量出:只换抽样种子,9~12 张时领出的选择 89% 会变、跟牌 34%,≤8 张领出 42% ——
   * 0.03 级的门槛在 20 个世界的噪声里形同虚设,搜索等于在前几名候选里掷骰子。0 = 旧行为。 */
  /* 推演用真正的 AI 打完(而不是 rolloutLead / rolloutFollow 那套便宜策略)。eg-rootcause 量出:
   * 便宜推演哪怕拿着真牌,对候选的排序和「真 AI 打完的真值」相关只有 0.06~0.12(8~12 张),搜索估计 0.02~0.04 ——
   * 推演策略是主误差。0 = 旧行为;n = 只在剩 ≤n 张时用真 AI 推演(慢,每个世界一整局 AI 决策)。 */
  egRolloutAI: 0,
  willWSurv: [0.0629,-0.6141,0.0593,0.0284,0.6801,-0.0605,0.1823,0.245,0.7854,0.0345,-0.5718,1.6362,-1.4988],   // pSurviveBelief 用的第一版意愿(calib-belief DUMPW,13 个特征)
  willWFit: [1.5682,-1.571,-0.8176,0.035,0.8761,-0.6175,0.0179,0.3714,0.1914,1.5332,-0.9936,0.0904,-0.1571,-1.7723,2.5077,0.9547,-1.3681],   // test/fit-will.js(will-data 自对弈 800 副、10298 个样本,对数损失 0.547 → 0.468)
  willW: null,                // 后手对手「拿得出」时真会压 / 毙的意愿模型(test/fit-will.js);null = pSurviveBelief 用旧意愿常数
  dumpW: [0.1675,0.9904,-1.5178,-1.0673,4.559,-0.3766,-0.5456,0.5391,-0.3928,1.8888],   // 不压的那一家放分的模型(beliefSurv 位 16 时用),test/fit-dump.js
  leadCalW: [-0.1923,0.4468,0.3748,0.7323,0.128,-0.1735],   // 领出单张 leadWinP 的校准层(beliefSurv 位 8 时用),test/fit-leadcal.js
  willHuman: [-0.36,0.86,-0.73], // (v0.7.42 测试版默认开)真人那一家的意愿修正 [常数, 毙, 同门·末家·0分](records-will --all);null = 不修正
  beliefSurv: 20,             // (v0.7.44 测试版默认 20 = 4+16;v0.7.42 起是 4)位开关:1 = 跟牌压牌候选、2 = 队友暂大的确定性、4 = 整个 pTeamWin 换成逐世界走完本墩(teamWinBelief)、8 = 领出单张的 leadWinP 也换、16 = 跟牌打分的期望分 ev 也换成逐世界走完本墩(trickEVBelief,含放分模型 dumpExp) —— 改用抽样信念 + 拟合意愿(见 survB);0 = 旧行为
  beliefM: 30,                // 信念服务每次抽几个世界(30 与 60 一样准,5 ms)
  /* 本墩推演(teamWinBelief / trickEVBelief)里「本队暂大 → 跟小」写死了:第 2 家把分垫给后面的队友时,第 3 家看着他队友那张小牌暂大就永远不毙
   * (教练线 v0.7.50 查出:下家已知断门时估本队拿下 63%、实 35%)。1 = 本队暂大、后面还有对手的那家,按 willMateW 的概率用最便宜那张压上去保。0 = 旧行为。
   * (v0.7.51 测试版默认开)ai-h2h 8 × 350 +0.09 ±0.13 分 / +0.0047 ±0.0030 级;ai-pool 8 × 25 +0.77 ±0.36 分 / +0.016 ±0.009 级,对每个历史版本级数不为负。 */
  mateOver: 1,
  /* 领出推断(信念第 4 步 b):别人单张领出时,抽样世界按领出模型 P(领这一类 | 他的手牌) 重抽(池子 = k × beliefM)。0 = 旧行为。 */
  leadInfer: 0,
  followInfer: 0,             // 跟牌推断:池子倍数 k(0 = 旧行为);抽样世界按「他以前本队输着时压没压」的似然重抽(followEvents / followLik)
  followInferT: 1,
  leadInferHist: 0,
  /* 领小不握大(leadTopRead,11-09,产品方情形 A:「对手领过这门却没出大牌 → 大牌在队友手里」):别人单张领出副牌、领的不是这门当时在外最大的 ——
   * 抽样世界里他那一刻握着最大的那张,权重乘 q(这一项 = 0 时关)。test/top-odds.js:我闲方第 2 家,这门在外最大的在队友手里 实 55% / 估 31%。
   * leadTopReadAtk:领出的是闲家时用的 q(null = 同 leadTopRead)。0 = 旧行为。 */
  leadTopRead: 0,
  leadTopReadAtk: null,
  beliefNoReads: 0,           // 1 = makeBelief 抽样不用「他会先出最便宜 / 贴最大的分」两条软读牌上界(硬断门照用;11-09 查大牌估低用);0 = 旧行为
  /* pointWeight 的居中常数(ai-progress 第四节第 12 项 H,产品方 11-07):手定的 0.6、注释「以典型局面为 1」,没有测量依据;
   * (闲家已得, 剩余分) 网格上高斯包络中位数 0.92、均值 0.80 —— pw 多数时候 > 1,而它只乘本墩 EV、不乘留手和牌权,整体偏向「现在兑现」。0.6 = 旧行为。 */
  pwCenter: 0.6,
  tiaoWhenBad: 2,             // (v0.7.58 测试版默认 2)1 = 中盘首选打分 < tiaoWhenBadThr 时改领最小的不带分小主(第 12 项 F);2 = 只有庄家这么做;3 = 庄家方(庄家 + 帮家);0 = 旧行为
  tiaoWhenBadThr: 0,
  followFix: 15,              // (v0.7.61 测试版默认 15;v0.7.60 是 7)跟牌快修(位开关):1 = 没把握时不送副牌分、2 = 断门有主就毙、4 = 位 2 只在垫上去本队拿下 < followFixP 时、8 = 位 1 替上去的牌不能是 A、不能是同门更大的;0 = 旧行为
                              // 位 2 不带位 4(一律毙)整局 pool −4.29 分,见 negative-results 二十一
  followFixMargin: 8,         // 位 2:首选不带分时,毙的分差在这之内才改
  followFixP: 0.7,            // 位 1:本队拿下的估计低于这个才算「没把握」(v0.7.64 0.4 → 0.7,产品方:人均 6 张分牌、送一张少一张,贴分要有高把握)
  /* 玩家标记快修(flagFix,11-10,产品方 v0.7.58~60 的 14 手标记,test/records-flags.js):位开关,0 = 旧行为。
   *   1 = 毙小主几乎不增胜算就垫:断门、首选是毙,「毙」比「垫最小的不带分副牌」本队拿下只多 < ruffFixGain → 改垫
   *       (5f83443a 毙 ♥7 62% vs 垫 60%、打分 23 vs 4;3a4cab2c 毙 ♦6 9% vs 垫 4%;3f63ea70 毙 ♠2 25% vs 14%)
   *   2 = 设防:毙小主本队拿下 < 0.5、台面 ≥ ruffFixHiPts 时,改用能让本队拿下 ≥ ruffFixHiP 的最小一张主(3a4cab2c 小王 61%)
   *   4 = 收官搜索不把「不带分的首选」改判成本队拿下 < followFixP 的贴分 —— 只在后手有对手明断这门时(3a4cab2c 第 12 墩:搜索 20 样本把垫 ♣4 改成贴 ♥K,估 8%;
   *       不收窄时 h2h −0.006 ±0.003 级:搜索的续打 AI 毙得比真人少,只在「后手明断」这种真人几乎必毙的情形下不信它)
   *   8 = followFix 位 1 也管主牌分(3f63ea70 第 16 墩:♠10 / ♠Q 都 2%,贴了 10);替上去的不能是王、级牌、主 A */
  flagFix: 1852,              // (测试版默认 1852 = 4 + 8 + 16 + 32 + 256 + 512 + 1024;v0.7.63 是 13。位 16 取代位 1 / 2;位 64 / 128 pool −1~−2 分,不开)
  ruffFixGain: 0.15,
  ruffFixPts: 0,              // 位 1 另一条:增益 × 台面分 < 这个也垫。0 = 不用(11-10:台面 0 分时会把 97% vs 48% 的毙也改掉 —— 后手还会贴分、毙下来还拿回牌权)
  ruffFixHiP: 0.6,
  ruffFixHiPts: 10,
  /* flagFix 位 16(11-10 产品方):**压就压到稳住,不然就不争** —— 取代位 1 / 2。第 2 / 3 家单张领出、首选压过当前但本队拿下 < 0.5(多半被后手盖)时:
   * 在所有压得过当前的牌里取本队拿下最高的那张(差 ≤ 3 个百分点取小的;带分的只在 ≥ 0.8 时算),比「不争」(最小的不带分、不压的牌)高出 ≥ beatHiGain → 出它;
   * 否则首选比「不争」高不到 ruffFixGain → 不争。3f63ea70 第 5 墩:小毙 ♠2 25%、级牌 ♦8 29%、垫 14% → 级牌毙(逼下家拿王换,也不让他往自己墩里白垫分);
   * 第 11 墩:♠7 3%、级牌 8%、♠3 3% → ♠3。首选不带分、且(本队拿下 < 0.5 或比不争只多 < ruffFixGain)时才看。
   * 位 64:首选不压、对手暂大时也看一遍(6ee7a8cb 第 6 墩:北垫 ♦3 32%,副级牌 ♠2 / ♥2 毙 54% —— 副级牌不在这时候用,后面多半撞死)。
   * 位 128:队友暂大、但后手多半盖过时也看一遍(f7820d76 第 10 墩:队友 ♦Q,末家 Kevin 非断即 K,垫 ♣6 8%、副级牌毙 21%)。
   * 位 32:位 4 不限「后手明断」—— 收官搜索一律不把不带分的首选改判成本队拿下 < followFixP 的贴分(搜索的续打 AI 本身会打坏,195d460f)。 */
  beatHiGain: 0.08,
  beatHoldMin: 0.5,           // 位 64 / 128(首选本来不压)时,主动压的那张本队拿下至少这么多才压 —— 不为「逼后手拿大牌」去压一两成胜算的牌(11-11:不限时 pool −2.9 分)
  beatW: 10,                  // 位 16:多赢下这墩的价值 = (本队拿下之差) × (台面分 + beatW)(后手还会贴分、拿回牌权)
  beatCost: [20,12,10,1,3,6,3],   // 位 16:用来压的牌的代价(分):大王 / 小王 / 主级牌 / 副级牌 / 主 A / 副牌 A / 其余主牌;副牌 0(11-10 产品方:大王非关键分不动;副级牌就是干这个的)
  beatOutPts: 50,             // 位 16:王 / 主级牌的代价 × clamp(场上还没出的分 / 这个, 0.2, 1)
  beatOutMin: 0.5,            // 位 16:王 / 主级牌的代价最少打这个折(11-11:0.2 时后期为 0 分的墩出大王 / 小王)
  beatKittyGuess: 15,         // 位 16:闲家不知道底牌,按这么多分估
  beatGuard: 1,               // 位 16 / 256 / 1024 的代价加上守底(guardCost)/ 抢末墩(digCost)那一项;0 = 不加
  beatCritExtra: 5,           // 位 16:关键墩判定 —— 这墩的分按台面 + 这个算
  beatCritF: 0.25,            // 位 16:关键墩里王 / 主级牌的代价再乘这个
  leadFix: 7,                 // 领出标记修正(位开关,11-11):1 = 对子领出时「拿两张不成对的跟 = 剩下的都不比较大那张便宜」进读牌;2 = 两个对手都确定没主时领主扣分;0 = 旧行为
  leadVoidTrumpPen: 20,
  buryPlan: 0,                // 1 = 埋底先在 8 格里挑断门组合(哪几门断 / 埋到只剩稳赢牌),只有计划里的门拿断门分;0 = 旧行为(逐张贪心)
  kittyGuard: 7,              // (v0.7.66 测试版默认 7)守底 / 抢底(位开关,11-12):1 = 跟牌后期不轻易用掉唯一一张稳吃末墩的牌;2 = 领出同理;4 = 庄家底里有分时中盘领王 / 主级牌扣分;0 = 旧行为
  kgEnd: 4,                   // 「后期」= 手里剩 ≤ 这么多张
  kgLeadW: 1,                 // 位 4 的扣分 = 底分 × 2 × 这个
  /* 分牌命运(followFate,11-09,产品方:「留着的分牌是在找更高概率得利的机会」—— 单一概率 + 阈值管不住):
   * 1 = followFix 位 1 不再看 followFixP,改比两个期望:现在贴 = 本队拿下(贴之后)×(台面 + 这张);
   * 留着 = 本队拿下(出不带分的)× 台面 + fateP(这张最后归本队的概率,test/fit-fate.js 从自对弈拟合)× 这张。留着多出 followFateMargin 分才改。0 = 旧行为。 */
  followFate: 0,
  followFateMargin: 0,
  fateW: null,                // {b, w:[…]},特征顺序同 fateX;null = 用内置拟合值
  throwEval: 1,               // (v0.7.59 测试版默认开)1 = 甩牌在信念世界里按失败概率评估、非全钢板的整门甩牌也进候选(第 12 项 G);0 = 旧行为
  throwFailPen: 10,           // 甩牌失败的额外代价(被拦下、亮了牌型);3 时每局甩 1.28 次、失败 12%,10 时 1.20 次、8%
  trumpTeam: 0,               // 1 = drawTrumpValue 改成按队、在信念世界里数主(第 12 项 A);0 = 旧行为(一家比两家的均匀份额)
  trumpTeamShift: 5.4,        // 平移:中盘领出上 按队信念均值 1.76 − 旧式均值 −3.62
  trumpTeamScale: 1,          // 缩放:0.56 = 波动压回旧式的大小(sd 4.11 → 2.29)
  _leadCapture: null,         // 只给量具用:{} 时 scoreLeadEV / scoreLeadPlay 把打分分项写进 .last(test/lead-rank.js CAPTURE=1)           // 过去所有单张领出也进似然(池子倍数 k,0 = 旧行为;leadEvents / leadHistLik)            // 似然的指数(<1 = 打折,防止少数世界独大)
  beliefDecl: 0,
  beliefAceRead: 0,
  declVoidBoost: 0,           // 庄家扣底做断门的先验 β:抽样世界权重 × exp(β × 庄家断的副牌门数);0 = 旧行为           // 1 = 抽样世界里「光领过副牌 A 的那家」没有这门第二张 A(aceReads,拒绝采样);0 = 旧行为
  beatChoice: 0,              // 1 = 本墩推演里压牌那一叉不再一律「最便宜那张」,按 beatChoiceW 在压得过的牌里取前 3 张加权(beatMix);0 = 旧行为
  beatChoiceW: [2.0856,0.7688,0.1243,-1.8395,-1.3597,-0.4993,-2.3843,3.9895,0,-0.2528,-1.4187,-1.0832,1.7261],   // test/beatchoice-data.js --fit(自对弈 1200 副 7949 个样本,两折对数损失 均匀 1.525 → 0.888)              // 1 = 抽样世界把亮主亮出来的牌(全部亮主记录)钉在亮的那家手里(declKnown);0 = 旧行为(信念服务不用亮主信息)
  /* test/lead-data.js --fit:8 类 × 11 个手牌特征(leadHandFeat),条件 logit(只在手里有的类之间归一)。
   * AI:自对弈 400 副 + 牌谱里 AI 的领出 5979 个,两折对数损失 1.180 → 0.764;真人:牌谱 384 个,1.251 → 0.965。 */
  leadModelAI: [[-0.693,-0.922,0.187,0.854,-0.296,0.185,-0.405,-0.331,0.144,0.813,0.676],[-0.948,-0.631,-0.643,0.132,-0.653,0.357,-0.391,-0.079,-0.412,-0.167,0.17],[-0.958,-0.519,-0.686,0.461,-0.931,0.349,-0.453,-0.136,-0.207,-0.258,0.581],[-1.047,-0.4,-0.093,0.044,-0.352,-0.032,-0.398,-0.351,0.658,-0.471,0.012],[0.509,-0.002,0.89,-0.173,2.367,0.336,1.099,0.785,-0.54,0.04,-0.666],[0.609,0.813,0.076,-0.39,-0.298,-0.069,0.71,0.215,-0.089,-0.111,-0.356],[1.109,0.74,0.311,-0.582,0.499,-0.409,-0.096,-0.138,0.056,0.182,-0.343],[1.421,0.922,-0.043,-0.346,-0.336,-0.715,-0.066,0.034,0.391,-0.028,-0.074]],
  leadModelHuman: [[-1.874,-1.321,1.111,0.349,-1.077,-0.315,-0.423,-0.902,0.899,-0.81,0.87],[-0.557,0.02,-0.404,0.053,-0.286,-0.505,-0.908,-0.262,-0.312,-0.429,0.325],[-0.739,-0.291,-0.069,0.742,-1.054,-0.803,-0.47,-0.309,0.562,-0.003,0.012],[-0.172,1.003,0.105,-0.427,0.648,0.001,0.363,0.065,0.221,-0.403,-0.93],[-0.284,0.497,0.531,-1.234,2.689,1.377,0.347,1.74,-0.414,0.833,-0.304],[0.916,-0.07,-0.473,0.053,-0.537,0.588,1.839,0.22,-0.749,0.134,-0.135],[0.716,0.012,0.096,0.238,-0.33,-0.485,-0.483,0.224,0.185,0.538,0.184],[1.994,0.15,-0.897,0.227,-0.055,0.145,-0.265,-0.776,-0.391,0.141,-0.022]],
  willMateW: [-0.434,0.8459,0,0.3124,-1.1175,0.335,0.3713,1.1864,-0.3998,1.0617,-0.4073,0.0359,-0.434,1.0388,0],   // test/willmate-data.js --fit(自对弈 2000 副 7244 个样本,两折对数损失 0.654 → 0.523)
  /* 推演策略里的领出把「钢板先收」用在王上 —— 谁拿牌权谁先出王,于是搜索以为对手的王早早就没了、末墩安全。
   * 真人(以及 guardJoker 之后的 AI)王留到最后。n>0:手里多于 n 张时推演领出不出王。0 = 旧行为。 */
  egRollKeepJoker: 0,
  jokerLeadDef: 25,           // (v0.7.40 测试版默认开)闲家手里多于 jokerLeadDefMin 张时,单领王的候选扣这么多分(0 = 旧行为),见 aiChooseLead
  jokerLeadDefMin: 8,
  egZ: 2,                     // (v0.7.40 测试版默认开)ai-h2h +0.95 ±0.31 分/局、ai-pool +0.024 ±0.019 级/局,见 records-report-2026-10-14
  /* 阶梯是阶跃的 —— 台阶内部要有梯度,搜索才不是瞎的。
   * 一级台阶 40 分,0.008×40 = 0.32 级:阶梯仍然主导,但同一级里分多的胜出。 */
  egPointsEps: 0.008,
  /* ai2 价值网络(M1,2026-11-11):手牌多于 egMaxCards 时,收官搜索不再放弃,而是对抽样世界里的每个候选
   * 用「全明牌价值网络 V(落子后的局面)→ 终局闲家总分分布」算 u,再取世界平均(见 ai2/README.md)。
   * 需要先 setVnet({probs:sv=>Float32Array(41)}) 注册模型(Node 测试用 VNET=权重文件;网页里暂无模型,开了也不生效)。
   * 0 = 关(旧行为,逐位相同)。 */
  vnet: 0,
  vnetSamples: 30,            // 每次决策抽几个世界
  vnetMaxCands: 4,            // 只评分最高的前几个候选
  bossSize: 8,                // 每多一张的加成(对子/拖拉机更难被压)
  leadTrumpPenalty: 26,       // 未到收官时领出主牌钢板的折扣
  drawTrumpUnit: 6,           // 钓主:我方每比对手多一张主牌值多少分
  drawTrumpCap: 30,           // 钓主项的上下限
  leadWeakTrump: 14,          // 领出压不住场的主牌(非钢板)的固定折扣
  /* 钓主(v4.7,见 tiaoWangValue)。tiaoWang=0 即整条关闭,便于消融。 */
  tiaoWang: 1,
  tiaoDrawUnit: 7,            // 每逼出对手一张主牌值多少分(按下界算,最多记 2 张)
  tiaoNoEdge: 0.3,            // 我方主牌不占优时,「逼消耗」只剩这个折扣(可能是替对手清场)
  tiaoHandoff: 1.0,           // 牌权过渡给队友这一项的权重
  tiaoNoPartnerT: 0.4,        // 队友主门下界为 0(不确定他还有主)时的折扣
  /* 副色小牌探路的罚分(v4.7)。豁免:队友多半握 A / 队友已断门(送毙) / 这门分已打光。 */
  probePenalty: 12,
  probePairScale: 0.5,        // 对子探路的罚分折扣(对子难被跟死,危险小一档)
  probeSafeBonus: 6,          // 推断出队友握 A 时,这门的小牌/分牌是贴分,该出
  leadTrumpEVScale: 0.45,     // 领出主牌时,这一墩能收到的分按副牌口径打的折(主牌人人攥着不放)
  feedRuff: 1.0,              // 送毙(主打队友断门)的权重;设 0 即整条关闭,便于消融
  feedRuffMinP: 0.35,         // 队友断门概率低于这个值就不当成送毙机会
  /* ===== v0.7.21 牌权交接包(产品方 2026-09-24:「这些问题不是孤立的,一起改完一起测」) =====
   * 单点反事实把 B1 量成「不是错」,量法有两处缺陷(DESIGN §7.11(c)):替代支路由打分器自己挑,
   * 而打分器里没有「把牌权交给队友」;分叉后整局也是同一套 AI。下面几件一起开。
   *
   * leadTempoSplit —— 领出的牌权项拆成三份:我拿下 → 我手上的钢板(tempoValue);
   *   **队友拿下 → 队友能兑现的(partnerCashValue)**;对手拿下 → oppTempo。
   *   旧口径 pTeam×tempoValue(我的) 把「队友接过去」记成了「我接着兑现我的」。 */
  leadTempoSplit: 1,   // 领出牌权项拆三份:我拿下/队友拿下(算他能兑现多少)/对手拿下(v0.7.21 测试版默认开)
  /* partnerCashValue 里每一项的权重(1 = 与 tempoValue 同一量纲)。 */
  partnerCashW: 1.0,
  /* bossRuffEV —— 副牌钢板、但对手多半断这门(> bossRuffEVP)时,改走统一期望分口径
   *   (leadWinP 里 pSurvive 的被毙概率、loss 里我送出去的分都真的算进去),
   *   不再是「40 + 张数 − 45×ruffP」那条常数式。B1 里一半是这一类。 */
  bossRuffEV: 1,   // 对手多半断这门时,副牌钢板领出改走期望分口径(v0.7.21 测试版默认开)
  bossRuffEVP: 0.5,
  /* feedRuffPts —— 送毙(领队友断门的牌)也可以带分:他毙下来,这些分归我方。 */
  feedRuffPts: 1,   // 送毙(领队友断门的牌)可以带分(v0.7.21 测试版默认开)
  /* tiaoAccept —— 队友领一张非钢板的小主(钓主)时,我跟牌打分里「拿下牌权」那一项
   *   按领出口径(leadTempoWeight)计,不按跟牌口径(tempoWeight 0.35)。
   *   他领这张的**目的**就是让我接过去兑现;不接,这条路在打分器里就永远算不成(§7.9 A1 是它的另一头)。 */
  tiaoAccept: 1,   // 队友钓主时,接过去那一手的牌权按领出口径计(v0.7.21 测试版默认开)
  /* ===== §7.13 阶段 0:拆墙 =====
   * trumpLeadRel —— 领主的代价改成**相对的**(产品方,2026-09-24)。
   *   非钢板主牌领出在 scoreLeadEV 里被扣两笔:drawTrumpValue 的负半边(「一家比两家」的偏差,
   *   B1 点上均值 −27)和 leadWeakTrump×(1−p)。这两笔是**绝对**的,不看手上还有什么可领。
   *   产品方的判断:和「副花高概率赢墩的大牌」比,钓主确实更差 —— 那时照扣;
   *   但和「领对手断门的副花」比,钓主多数时候更好 —— 所以**原本的首选是领进对手多半断的副花**时,
   *   这两笔退还 trumpLeadRel 这个比例,再重新比。
   *   (第一版写成「没有副花高概率赢墩的一手就退还」,诊断出来多半触发在「副花小牌 → 小主」上,
   *    那不是产品方说的情形,改掉。)
   *   只在收官搜索的窗口之外生效(局末单独判断)。0 = 关。 */
  trumpLeadRel: 1,   // 领主代价相对化:首选是领进对手断门时,退还钓主的两笔罚分(比例)(v0.7.21 测试版默认开)
  /* voidLeadCost —— 领进对手多半断的门,补上漏掉的那一笔:断门那一家多一次氽废的机会
   *   (清掉一张废牌、整理牌型)。按对手断这门的概率计。0 = 关。 */
  voidLeadCost: 4,   // 领副牌的罚分 × 对手断这门的概率(断门那家多一次氽废)(v0.7.21 测试版默认开)
  /* ===== §7.13 阶段 3:推断先校准(test/calib-infer.js)=====
   * voidReadSoft —— 「他跟小没压过 → 他没有更便宜的」这类**行为读牌**(makeReads 的 fCheap / fDump)
   *   推到 0 张时,断门概率给这个值,不再是 1。它假设别人一定按「先出最便宜的 / 贴最大的分」出牌,
   *   其实是一条出牌信号推断,不是演绎。60 副实测:推断 ≥0.9 那一档平均说 99.7%,真断门只有 92.6% ——
   *   最自信的那一档错了 7%,整体对数损失因此比「只用硬断门 + 超几何」的对照组还差。
   *   见过他垫 / 毙这门(硬断门)、或这门在外已经一张都不剩,仍然是 1。0 = 旧行为。 */
  voidReadSoft: 0.9,   // 行为读牌推到 0 张时的断门概率(voidReadTrust<1 时不单独生效)(v0.7.21 测试版默认开)
  /* voidReadTrust —— 行为读牌**整体**部分采信,不只是推到 0 张那一格:
   *   p = 采信度 × p(行为读牌推出的上界) + (1 − 采信度) × p(只用硬信息:记牌 + 硬断门)。
   *   病例(场景 E1b):对手跟了一张红桃 5,「他出的是最便宜的」推出他没有任何不带分的小红桃 ——
   *   两家对手明明都跟了红桃,模型却认为他们多半快断了;旧的钢板常数式对这个偏差不敏感,
   *   bossRuffEV 老实地用了这个概率,于是放着钢板 K 不领。1 = 旧行为(全信)。 */
  voidReadTrust: 0.6,        // (v0.7.21 测试版默认开)calib-infer:0.8 / 0.6 / 0.4 对数损失 0.353 / 0.354 / 0.355,0.6 分箱最均衡;
                             // 打开后 voidReadSoft 不再单独生效(0 张那一格已含在这条式子里)
  /* declVoidPrior —— 推断**庄家**的断门时,加上「他换过 8 张底、多半做出了断门」的先验:
   *   p ← p + (1 − p) × declVoidPrior。庄家推断别人时不用。
   *   60 副实测:庄家真断门率 43.6%,推断均值只有 25.9%;推断说 <10% 的时候真有 27% 断了。0 = 旧行为。 */
  declVoidPrior: 0.25,   // 推断庄家断门时加上换底先验:p ← p+(1−p)×此值(v0.7.21 测试版默认开)
  /* pptMidOpp —— 「对手暂大、指望队友压回来」时,我和队友之间**还隔着一个对手**(我坐第 2 家、队友末手)。
   *   pPartnerTakes 只比「当前最大的那张」,可中间那个对手会先出:他可能压上一张更大的、也可能直接毙。
   *   test/calib-trick.js(新推断下):这一类预测 ≥0.9 的,实际只有 32% 拿下。
   *   打开后,队友要赢的是「这门在外最大的那张落在他而不在中间那家」,再乘中间那家不毙的概率。
   *   主牌墩(钓主)同样适用 —— 对手钓主、我第 2 家跟小主指望队友末手收,中间那家照样能先压一张大主(§7.9 的 A1)。0 = 旧行为。 */
  pptMidOpp: 1,   // 指望队友压回来时,算上中间那家对手先压 / 先毙(v0.7.21 测试版默认开)
  /* ruffWillCal —— 断门且有主的那家肯不肯毙,按实测改(见 ruffWill)。0 = 旧的 0.80 / 0.35。 */
  ruffWillCal: 0,
  ruffWillZero: 0.72,
  ruffWillPts: 0.88,
  /* trumpSealW —— 主牌墩里我这张单张主已经压过在外所有主分牌时,后手「肯花不带分的大主来盖我」的系数。
   *   旧口径:他手里只要有更大的主就算他会压(大王、主 A 都算),等于 1。
   *   实测(模拟人用小主钓主、第 3 家接,200 副):封死主分的那一手本队拿下 60%,AI 估的是 19%;
   *   最省的接法(低于在外主分牌)拿下 7%,丢墩里 76% 是被末家用主分牌连分带牌权拿走的。
   *   这是「他肯不肯花」的另一半:毙牌那一支是高估了他不肯(ruffWill),这一支是高估了他肯。1 = 旧行为。 */
  /* 留手价值按座次与底分拆开(产品方,2026-09-25)。0 = 旧行为:「在外已无更大」的主牌一律 +trumpHoldTop,
   * 帮家也按闲家的倒推公式估底分、替庄家留大王;王对护底溢价庄方两家都给。
   * 1:trumpHoldTop 拆成盘中控制(holdCtrlShare)+ 末墩(按 stakeFactor = 底分×2/stakeRef 缩放);
   *    帮家的底分估计 × partnerKittyK;jokerPairDecl 只给庄家本人。 */
  feedTempo: 1,               // (v0.7.23 测试版默认开)跟牌时「压下后下一墩可以送队友毙」的牌权价值权重(0 = 旧行为),见 feedTempoValue
  stakeHold: 1,               // (v0.7.23 测试版默认开)
  holdCtrlShare: 0.4,
  stakeRef: 30,               // 底分×2 达到多少算「值得整局留手」(15 分底)
  stakeCap: 1.0,              // 只往下打折、不超过旧的顶格值(旧常数就是「底分足够大」时的值);1.5 时自测「收官+30 分底:主A 仍肯花」不过
  partnerKittyK: 0.25,
  /* trumpSealW 现在是常数。正确形式(产品方,2026-09-25,待做):末家肯不肯拿大主来盖,
   * 是他两笔账的比较 —— ① 拿下这墩之后牌权的预期收益(接下来 n 墩,按他的座次与手牌);
   * ② 省下这张大主去争最后一墩的价值(底分 × 倍数 × 这张牌在末墩起决定作用的概率)。
   * stakeHold 把 ② 按座次 / 底分拆出来之后,可以直接换成这两个量的比较。见 DESIGN §7.13。 */
  trumpSealW: 0.5,             // (v0.7.22 测试版默认开)只在跟牌时生效
  trumpSealWPts: 1,            // (v0.7.26 测试版默认开)台面**有分**时的那一档(= trumpSealW 即旧行为);见 pSurvive
  followBeatsCheck: 0,         // (v0.7.32 开,v0.7.37 关:它主要改成第 2 家用主分牌毙 0 分墩,后手更容易盖毙,见 test/diff-switch.js)1 = 贴分 / 跟小 / 垫牌候选按 currentWinner 判胜负(断门时它们常常其实毙下了这墩);0 = 一律按不赢墩打分
  tempoKeepPlayed: 0,          // 1 = 压下这墩时牌权项不再扣掉打出去的这手(它已在 futureValue 里收过一次);0 = 旧行为
  lastOverW0: 0.5,             // (v0.7.29 测试版默认开)将牌墩末家台面 0 分时同门盖过来的意愿系数(0 = 不打折,旧行为);见 pSurvive
  survPlan: 0,                 // 1 = 第 2 / 3 家压下单张的存活率用拟合的小模型(survW)代替 pSurvive 里三个手调常数的结果;0 = 旧行为
  survW: [0.2167,0.4971,-0.2967,0.6259,2.193,-0.327,-1.6405,-0.2967,1.4383,-0.1217,-0.1034],   // fit-survive.js,自对弈 400 副 + 池子 500 副,13629 个样本
  feedPlan: 1,                 // (v0.7.39 测试版默认开)1 = 第 2 家贴分按「贴后本队拿下」的估计分档(见 aiChooseFollow 末尾);0 = 旧行为
  feedLo: 0.45,                // 低于它不贴(p 用 feedP 的校准模型)
  feedHi: 0.65,                // 低于它最多贴 5
  feedW: [0.5389,1.0697,-1.1227,4.5772,0.2817,-0.6256,-0.4377,-0.1403,-0.3448,0.3121],   // fit-feed.js,自对弈 500 副 + 池子 700 副,3522 个样本
  feedPen: 40,                 // 超档的贴分扣多少(够大 = 换成不带分的跟法)
  holdTopSignal: 0,            // 1 = 用领出信号(有机会领这门却没领 / 庄家)修正「他握着这门更大的牌」的概率;0 = 旧行为。见 leadSkipSignals
  holdTopW: [0.2544,0.7696,-0.3764,-0.8544,-0.1422,-0.1975],   // fit-holdtop.js,43713 个样本(自对弈 + 池子各 300 副);只用 [2..5] 信号项
  ruffDumpGate: 0,             // >0 = 「队友多半断门会毙,先贴分」这条规则要求贴后本队拿下这墩的估计 ≥ 它(含第 3 家断门盖毙);0 = 旧行为
  digPlan: 4,                  // (v0.7.37 测试版默认开)闲家「抢末墩」的留手代价权重(0 = 旧行为);见 digCost。产品方 2026-09-29「王留到最后」
  digW: [-1.1492,1.0759,0.0181,0.1937,-0.0332,-0.0233,-0.0687],  // fit-guard.js ROLE=opp,1000 副 / 36564 个闲家决策点(v0.7.37 之前的打法),对数损失 0.607(均值 0.639)
  guardJoker: 1,               // (v0.7.37 测试版默认开)1 = 守底 / 抠底概率再加「手里的王」两项(guardWJ / digWJ,fit-guard.js FEAT=3);0 = 旧式子
  guardWJ: [-0.4435,1.1067,0.2845,0.2508,-0.0739,-0.0176,-0.1258,-0.6687,0.9532],   // fit-guard.js FEAT=3,600 副(v0.7.37 之前的打法)
  digWJ: [-1.108,1.0905,-0.1029,0.1788,-0.0387,-0.018,-0.0865,-0.2474,0.4433],      // fit-guard.js ROLE=opp FEAT=3,600 副
  ruff2Plan: 0,               // 1 = 第 2 家断门毙副牌单张时按后面两家断不断门挑毙牌(产品方 2026-09-29,见 aiChooseFollow 末尾);0 = 旧行为
  ruff2Low: 0.1,               // 第 3 家断门概率低于它 = 「极高概率不断」,主分牌毙照旧
  ruff2Pt: 25,                 // 主分牌毙的罚分 × 第 3 家断门概率
  ruff2Low2: 10,               // 压不过在外主分牌的小主毙的罚分 × P(3 断) × P(4 不断)
  ruff2Seal: 20,               // 「毙到在外主分牌之上」的加成 × P(3 断) × P(4 不断)
  sealOwnPts: 1,             // (v0.7.37 测试版默认开)1 = 上面两个「台面有没有分」的判断把我这手牌自己的分也算上(出主 K 时台面就不是 0 分);0 = 旧行为。见 pSurvive
  lastRuffWill: 0.95,          // (v0.7.26 测试版默认开)后手是本墩最后一家时「断门有主肯不肯毙」(0 = 旧口径 ruffWill);见 pSurvive
  guardPlan: 2,                // (v0.7.26 测试版默认开)守底计划权重(0 = 旧行为);见 guardCost。系数 guardW 由 test/fit-guard.js 拟合
  guardW: [-0.5023,1.04,0.4033,0.314,-0.0896,-0.0221,-0.1022],   // fit-guard.js,1500 副 / 27219 个庄家决策点(v0.7.23 打法),对数损失 0.586(均值 0.652)
  guardBossOnly: 0,           // 1 = 守底代价只看钢板主张数的变化(主牌张数不变)
  guardReplace: 0,            // 1 = 庄家本人的护底只用 guardCost,旧的收官视野护底项不再叠加
  trumpTakeAll: 2,             // (v0.7.26 测试版默认开)2 = 只在队友领出的将牌单张墩、1 = 所有将牌单张墩,把每一档压得过的主都列为候选(见 aiChooseFollow 第 0 步);0 = 旧行为
  /* ===== §7.14 牌权按产品方的模型重做(2026-09-25)=====
   * tempoModel —— 牌权值 = **上手后连着领出的收益链**:把我手上能领的每一手按「领出后守得住这墩」的
   *   概率从高到低排,牌权值 = Σ 第 j 手能收的分 × p₁×…×pⱼ(第一墩留住牌权的概率,就是能兑现下一墩收益的概率)。
   *   对手的牌权值不再是常数 oppTempo:按推断估对手手里各门最大那张能收多少、扣掉我方能毙的那部分。
   *   跟牌时:我压下 → 我的链;指望队友拿 → 队友能兑现多少(partnerCashValue)。0 = 旧口径。 */
  tempoModel: 0,               // 开 vs 关(1400 种子):−0.78 ±0.32 分/局(t=−2.45,4 块全负)、−0.009 级/局 —— 默认关
  tempoModelW: 1.0,          // 新口径下跟牌打分里牌权的权重(两边都是「分」,不再打 0.35 折)
  tempoChainMinP: 0.3,       // 守住概率低于这个的那一手不进链(领出去多半是交牌权,链到此为止)
  pwGain: 0.5,                // 比分敏感度对「现在兑现 vs 留着压制」的调节幅度
  grabBonus: 85,              // 无庄盘抢庄红利(有主)
  grabBonusNT: 58,            // 无庄盘抢庄红利(无将,主牌只有12张压不住场)
  declSingleOption: 8,        // 有对却只亮单张:不暴露 + 保留加固权的价值(信心越足越不值钱)
  declOverrideCost: 45,       // 亮的单张被别家一对常主反掉的代价
  rebelThresholdAdd: 12,      // 造反(相对首亮)的额外门槛:打乱一个已成立的主色有摩擦成本
  ntReluctance: 0.5,          // 亮无将的基础不情愿(暴露一对王 + 无将局毙牌手段极少)
  ntDefenderEdge: 0.25,       // 无将对闲家有利、对庄家方不利(拆掉长将牌碾压机)
  ruffSatTrump: 12,           // 毙牌能力饱和点(有主局,人均9张的约1.35倍)
  ruffSatNT: 5,               // 毙牌能力饱和点(无将局,人均3张)
  /* v0.5.8 ①:视野前移。旧值 4 + 1/6 在底分 13 时算出 hz=6.2 —— 前 19 墩护底价值恒为零,
   * 等到剩 6 张才突然从 0 跳到 24。新值 5 + 0.25 在同样底分下 hz=8.25,接上中盘尾段。 */
  endHorizon: 5,              // 剩几张牌起算「最后一墩争夺」(底分越大越提前,见 endHorizonOf)
  endHorizonMax: 12,          // 提前量的上限
  endHorizonPerPt: 0.25,      // 每 1 分底分,把「最后一墩争夺」提前多少张牌
  /* 护底价值占「底牌那笔翻倍分」的比例。
   * 量纲上它应该 ≤1(守最后一墩这个期权不可能比它保护的那笔分更值钱),
   * 但 v4.4 试过把它压回 0.95 并封顶在 stake 上:**每局 −2.1 分,
   * 庄家丢掉最后一墩 22% → 44%**,上一版的收益全赔回去。
   * 也就是说这个「量纲错误的」大数值,买到的正是收官阶段那条硬约束。
   * 结论:数值留着,但**别指望它同时管中盘** —— 钓主那类问题另开一条路解决
   * (takeOverScope 只在非收官阶段生效)。 */
  endKittyWeight: 5.0,
  reserveMarginal: 1,         // 1=护底代价按边际算(还有第二手钢板就不该全额计价)×reserveHold;0=旧的全额
  ruffStruct1: 0.85,          // 对手断门时,毙掉我一张副牌单张的把握
  ruffStruct2: 0.45,          // 毙掉一个副牌对子(要一对主)的把握
  ruffStruct3: 0.25,          // 毙掉三张以上的一手副牌(要同结构的主)的把握
  sideReserveDamp: 0.6,       // 副牌护底的折扣:它还要求倒数第二墩就握着牌权
  endPhaseKPerPt: 0.045,      // 收官留手折扣随底分的抬升(底分 0 → 0.15,底分 20 → ≈1.05)
  endPhaseKCap: 1.1,          // 抬升上限
  tempoWeight: 0.35,          // 牌权价值在跟牌打分里的权重
  leadTempoWeight: 1.0,       // 牌权价值在领出打分里的权重。比跟牌侧(0.35)高得多,
                              //   因为领出就是「要不要保住牌权」这个决策本身;
                              //   0.35 时实测只改变 2.1% 的领出决策 —— 形同虚设。
  tempoCap: 40,               // 牌权价值上限(贴现和自己会收敛,这个只当兜底)
  tempoDecay: 0.80,           // 待兑现单元按价值降序的贴现率:下一墩权重最高,往后递减
  oppTempo: 6,                // 牌权落到对手手里的估计代价
  fragileBonus: 0.18,         // 每多一张,组合被拆的风险溢价(飞机大炮该早兑现)
  dumpPartner: 0.85,          // 队友把本门分贴过来的比例
  dumpOpp: 0.85,              // 后手对手能掏出多少本门分
  handShare: 4,               // 「某家握有这门未见牌的几分之一」的兜底值(领出时用;跟牌用实际手牌数动态算)
  pNoPartnerLeft: 0.02,       // 队友已出过牌、对手暂大时,这墩还能翻盘的概率
  /* 「对手暂大、队友还没出牌时,本队还能把这墩夺回来」的概率。
   * 这两个数是**整个跟牌评分里唯一一处已知失准、却仍然取当前值**的地方,原因见下。
   *
   * 校准实测(200 局,模型给的 p vs. 实际赢下的频率):
   *   对手暂大    模型 0.255   实际 0.183   高估 0.072
   *   队友暂大    模型 0.692   实际 0.782   低估 0.089
   *   over/ruff  模型 0.727   实际 0.696   基本准
   * 也就是说 0.32 作为**概率**是偏高的:我不去争的时候,本队实际只有 18% 能把这墩夺回来。
   *
   * 当年(v0.6 一代)把它往任何一边动都掉分:0.32→+8.7、0.22→+7.0、0.14→+7.6 分每局;
   * 换成按记牌算(pPartnerTakes,均值 0.41)更差:0.35 采信 →+5.7、0.6 采信 →+6.3。
   * 当时的结论是:**它已经不是一个概率,是一个被调过的权重** —— scorePlay 的 gain/loss
   * (laterPoints、my、futureValue 的分牌负债项)都围着这个 0.32 标定,
   * 单独把这一个输入改准,等于打破其余各项吸收掉的偏差。
   *
   * ⚠️ **2026-09-21 复量:那条读数过期了,而且方向是反的。**(v0.7.19)
   *
   *   当年:`0.35 采信` 比 `0` **差约 3 分/局** → 于是关掉。
   *   现在:`1.0 采信` 比 `0` **好 +1.78 ±0.32 分/局(t=5.6)**,
   *         **净升 +0.030 ±0.007 级/局(t=4.1)** —— 1200 个全新种子 / 2400 副,
   *         分五批跑,每批方向一致。约等于每 33 局多升一级。
   *
   * 判据是在看新数据之前写死并提交的(DESIGN §7.7):三档 0.3 / 0.6 / 1.0 一起验、
   * 不做挑选,结果 1.0 最好且单调。**默认改成 1。**
   *
   * 为什么当年会反:中间隔着 v0.6.1~v0.7.18 一整代改动,gain/loss 侧被重写过多次
   * (leadEV、dumpVoidFeedback、willingBeats、护底封顶、底牌抽样…)。
   * 「其余各项围着 0.32 标定」这句话在当时是对的,现在那些项已经不是当时那些项了。
   * 这是 §7.2 之后第四条被复量推翻的旧读数 —— **没有版本号的定点结论等于没有结论。**
   */
  pPartnerPrior: 0.32,
  pPartnerCalc: 1,            // 记牌证据相对先验的采信比例;0 = 完全用先验(v0.7.19 之前的默认)
  blockWin: 1,                // 1=生成「盖住末家分牌」的吃法候选;0=只用最省的吃法(消融用)
  /* 第 2 家、领出方暂大、队友坐末手而且高概率断这门(他会毙)—— 贴分(§7.9 的 A3)。
   * test/cf-a3b1.js 定点反事实:种子 1~1500 【全部】+0.038 ±0.035 级(不过线),
   * 闲家一格 +0.115 ±0.052;事先写死判据后在种子 1501~3000 复验闲家一格
   * **+0.172 ±0.060 级(t=2.9)**,同批【全部】+0.135 ±0.039。
   * 贴哪张 = 合法的带分单张里 coachScoreFollow 最高的那张,与量具的支路 B 逐字同口径。
   * 只在收官搜索的窗口之外生效(窗口内由搜索决定)。
   * 0 = 关;1 = 只在我是闲家时;2 = 两边都贴。
   * **做成规则之后的整局读数只有单次反事实的几分之一**(配对自对弈,对正式版):
   *   档 1:+0.26 ±0.14 / +0.33 ±0.13 / +0.23 ±0.18 分/局,
   *         +0.004 ±0.003 / +0.007 ±0.003 / +0.010 ±0.004 级/局 → 合并 **+0.0065 ±0.0019(t≈3.5)**
   *   档 2:+0.18 ±0.18 分/局、+0.001 ±0.004 级/局 —— 庄家那一半把闲家那一半吃掉了
   * 判据(三批合并级数 t≥2、分数同向、庄家丢末墩不变差)跑数之前定的。取 1。 */
  partnerRuffDump: 1,
  partnerRuffDumpPV: 0.5,     // 「队友高概率断这门」的门槛,与 audit-scenarios 同一个数
  /* 跟牌时拆掉一个副花对子的代价(见 pairUnit / futureValue)。**默认 0,还在量。**
   * `test/cf-pair.js` 2800 副定点反事实:跟牌时 AI 拆了副花对子、改成不拆的最省牌,
   * 分数 **+1.04 ±0.37**(t=2.8)、级数 +0.05 ±0.02;而**对照组**(没拆对子、同样换成
   * 最便宜的牌)是 **−2.59 ±0.27**(t=−9.4)—— 两组符号相反,所以这不是「垫牌整体随意」。
   * 分层把范围收得很紧:开局(≥17 张)**第 1 次** +1.80 ±0.51(t=3.5),
   * 同样在开局的第 2 次 −0.40、第 3+ 次 −3.06;中盘第 1 次 −0.26。
   * 也就是说**保住一个对子一局只值一次**,和护底那条教训一模一样 ——
   * 所以价值只发给 pairUnit 选出的那一对,不是发给每一对。 */
  pairHold: 0,
  /* 闸门改成两个**无状态**条件(v0.7.18 第二轮)。
   * 第一轮拿「手牌张数 ≥17」近似「本局第 1 次」,自对弈只有 +0.13 ±0.08。
   * 回头拿 cf-pair 记下的无状态特征查:单看「已打几墩」复现不了那道坎
   * (0~1 墩 +1.95、2~3 墩 −0.01、8+ 墩 +1.54,不单调),单看「手上几对」也不行
   * (1/2/3/4+ = +0.93 / +0.16 / +2.67 / +1.64)。**两个一起才行**:
   *   tr≤3 且 np≥3  → **+2.22 ±0.86**(t=2.6,占全部命中点的 21%)
   *   其余           → +0.73 ±0.41
   * 而且在这个闸门**内部**,「本局第几次」不再分得开(第 1 次 +1.98 / 第 2 次 +4.02)——
   * 也就是说那道坎被这两个无状态量吸收掉了,不必上跨手状态。
   * ⚠️ 闸门是从这批数据里挑出来的,所以验收必须换全新种子,见 CHANGELOG。 */
  pairHoldMaxTricks: 3,       // 已打过的墩数超过它就不给
  pairHoldMinPairs: 3,        // 手上副花对子少于它就不给
  /* 单张跟牌时不拆手上的对子(pairKeep / pairKeepCands,**默认 0,还在量**)。
   * 真人牌谱 226 局的逐手归因(test/records-seat-swap.js --attrib):AI 常拆自己的对子出最小那张,真人几乎不拆(真人保 / AI 拆 140 次,真人拆 / AI 保 12 次)。
   * pairKeep:领出是单张时,跟牌候选恰好出了手上某个对子里的一张(同花同点,主牌对子 / 王对也算)→ 扣这么多分(打分器的单位);
   *   那个对子是拖拉机的一部分 ×1.5,分牌对子不另算(被拆的那张自己的分已在 scorePlay 里计过一次)。
   * pairKeepCands:1 = 给每个「拆对子的单张候选」补一个不拆的同位替身(同花同输赢、毙牌要压得住且不低于原候选、
   *   垫牌按 discardVal 最省;对手暂大时不比原候选多送分),见 pairKeepAlt。0 = 不补。 */
  pairKeep: 0,
  pairKeepCands: 1,                // (v0.7.67 测试版默认 1)0 / 1:给拆对子的单张候选补不拆的替身
  /* 真人出牌拟合的修正(test/human-fit*.js)。引擎候选表里的每个候选 score += λ × Σ c_k·x_k,
   * x_k 是 hfFollowFeats / hfLeadFeats 算的特征,c_k 是真人选择的条件 logit 拟合出来的修正(θ_k/θ_s,引擎分单位),见 HF_W。
   * 拟合用的是 pairKeep 0 + pairKeepCands 1;打开 hfFollow 时 pairKeep 保持 0(模型自带拆对子项)。λ 是整体强度,用整局结果标定。
   * **v0.7.67 测试版:hfFollow 0.4 + hfMask 1 + pairKeepCands 1**(只留拆对一族):h2h 4 × 350 +1.86 ±0.34 分 / +0.035 ±0.007 级;
   * 人机对照尺 234 局 +1.75 ±0.67 分(真人 − AI 6.71 → 4.96);池子(开搜索)+2.22 ±0.68 分。全部特征(hfMask 0)池子不过;hfLead 两把尺子都没用,保持 0。 */
  hfFollow: 0.4,                   // (v0.7.67 测试版默认 0.4,配 hfMask 1)跟牌修正的整体强度 λ(0 = 关)
  hfLead: 0,                       // 领出修正的整体强度 λ(0 = 关)
  hfSet: 0,                        // 权重集:0 = 全部局拟合;1 / 2 = 按局 fold 奇偶各拟合一半(交叉拟合的人机基准用)
  hfMask: 1,                       // (v0.7.67 测试版默认 1)0 = 用全部特征;1 = 只用拆对那一族(按阶段 / 身份 / 这门还剩多少 / 拖拉机算的拆对代价)
  /* 毙牌保留价的权重(见 ruffReserve)。**默认 0 —— 第一步,还在量。**
   * 毙的代价 = ruffReserveW × max(0, reserve − 本墩台面分)。 */
  ruffReserveW: 0,
  /* 打级(级牌 5/10/K,那 8 张级牌本身带 40 / 80 分)上单独量出来的两格 */
  trumpPtDebt: 0,             // 主牌里的分牌也记「迟早要出」的负债(level 10 自对弈 −0.56 ±0.26,关)
  ptLevelBonus: 25,           // 分级的亮主加成;砍到 0 / 10 打级自对弈 −0.28 / −0.21 级/场,不动
  /* 闲家亮对:把主定在自己的长门上,不再偏爱「先亮单留后路」(见 scoreDeclOption)
   * 对 claude-opus-5 / kimi-k3 各 60 种子打级:级数差 +5.52 vs +5.67、+8.04 vs +7.97 —— 持平。
   * 当初判「牌谱里『闲家亮对 → 庄家守不住』是选择效应」,用的是 vs-builds 的「谁亮的主」切片,
   * 而那个切片当时**每一局都记错**(见 contest/vs-builds.js 的注释)。
   * 结论方向不变(不上线),但那个理由要重做。 */
  defDeclPair: 0,             // 默认关
  defPairBonus: 10,           // 闲家亮对的加成
  defThreshAdd: 0,            // 闲家亮主门槛的增减(负 = 更爱亮)
  /* 跨线的即时加成:赢下这一墩就把闲家推过某条线(见 ladderCross)
   * **默认关 —— 三档全负**:10 → −0.20 ±0.24、
   * 20 → −0.28 ±0.31(符号 p=0.019)、30 → −0.45 ±0.35(p=0.033),各 700 种子。
   * 另试过把 ev×pw 整个换成阶梯期望效用(正态近似余下池子的份额、底分按护底概率折进去、
   * 跟牌侧护底 flat 项并入):**−2.47 ±0.50(t=−4.9)**,代码没留。
   * 结论同 v0.7.5 那条:cf-line 量到的是一次性偏离,做成规则之后不值那个数;
   * 而且 cf-line 在 index.html 上 300 局只命中 10 个跨线点,信号本身就小。 */
  ladderCross: 0,             // 加成的强度(0 = 关)
  /* 「接过队友」的开放范围:0=关 | 1=将牌墩与断门毙分 | 2=全开 | 3/4=单支消融(见 takeOverScoped)。
   * **默认 0 —— 这是一条实测为负的改动,代码留着是因为它对应的局面确实存在。**
   * 动机是需求列表那两条:队友钓主没人接、队友副花 K 暂大而我断门不毙,末家一张 A/10 全收走。
   * 候选生成本身没问题(旧版整组吃/毙候选被 `if(!partnerWinning)` 挡在门外,一张都不生成),
   * 但配对对照里各档都掉分:全开 −1.0、限将牌墩 −0.5、限断门毙分 −0.3、
   * 再收紧确定性门槛到 0.5 才回到 −0.05。原因大概率是 certainty 本身系统性低估队友
   * (校准表:模型 0.692 / 实际 0.782,见 AI-DESIGN §5.1),于是这条闸门开得太频。
   * 要真正吃下这块收益,得先把 certainty 重标定,而不是在它上面再加一层。 */
  takeOverScope: 4,
  takeOverMaxCertainty: 0.85, // 队友暂大且确定性低于此值时,才生成「接过来」的候选(v4.3)
  /* 压自家队友的固定分差。**v4.4 起是负数,也就是一份加成。**
   * 理由不是「打分算出来该接」—— 打分器认为中盘这类局面接过来差 1.6 分,是个近乎平局。
   * 理由是**自对弈量不了这件事**:两边都是同一个 AI,它从不像人那样带着意图去钓主,
   * 所以「队友调了王、我该不该接」这个配合问题在自对弈里根本不会被出题。
   * 实测这一档是**纯中性**(+0.04 分/局, SE 0.11, 200 副配对),既然不要钱,
   * 就按「给人当队友」的口径来定:−4 能把「三家能接却没接」从 34 例压到 15 例,
   * 再往下(−8)只到 13,收益饱和。 */
  overPartner: -4,
  /* 「队友暂大但我断门且台面有分」这一条是**规则**,不是权重:给一份足够大的加成,
   * 让它在正常局面下直接胜出,只有极端情况(比如手上只剩护底那一张主)才可能被压过。
   * 判据是 curBoss —— 队友那张确实是本门最大、且没有已知的后手断门,才可以不毙。 */
  ruffPartnerBonus: -25,
  pLastFit: 0,                // 埋底时「守住末墩」的概率用校准小模型 pLastModel(0 = 旧式 pWinLastTrick)
  pLastW: [-1.5404,0.422,0.4069,0.4593,0.5495,-0.1092,0.2599,0.2678,-0.0917,0],
  ruffGuardPartner: 1,        // (v0.7.41 测试版默认开)队友暂大、我断门毙、后手对手已知断门:毙到在外非王主之上(0 = 旧行为),见 aiChooseFollow 1c-0
  ruffGuardPartnerBonus: -25,
  ruffPartnerMinPts: 5,       // 台面分下限:一分没有的空气墩不值得动主
  takeOverMinPts: 5,          // 断门毙分那一支的桌面分下限
  partnerHoldAfter: 0.72,     // 队友压回来之后,身后还有对手时守得住的比例
  dumpVoidFeedback: 1,        // 贴分时按「贴之后」的台面分重算存活率(0 = 退回旧行为)
  cashWinPoints: 1,           // 稳拿这墩时,额外生成一条「把主分牌兑现」的候选(0 = 关)
  cashWinMinAbove: 0.3,       // 上面压着的主牌要占未见主的这个比例,才算「留着也赢不了墩」
  throwBossSubset: 1,         // 甩牌候选可以只甩本门里压不住的那几组(0 = 只能甩整门)

  /* ==========================================================================
   * v0.5.8 —— 九条实战反馈的根因修复。全部带开关,默认全开,可逐条消融。
   * 每一条旁边标的是它对应的反馈序号,详见 CHANGELOG v0.5.8。
   * ========================================================================== */

  /* 第 0 波:支配性错误。这四条只会删掉「被支配的选项」,不改任何权衡口径。 */
  trumpNoPremium: 1,          // ⑦① controlPremium 只对副牌生效(0=退回旧行为)
  trumpTopPremium: 1,         // ⑦① 主牌梯子顶端(大小王/正副常主)的控制溢价(0=关闭)
  cashPointW: 0.8,            // ⑨  稳拿这墩时,一张分值折合几级牌序(0=关闭,不兑现主分牌)
                              //     trumpHoldTop 14 摊在约 12 级上 ≈ 1.2 分/级 → 10 分 ≈ 8 级
  dumpTrumpDiscount: 0.5,     // ⑧  贴分排序里主牌上的分打几折(1=退回旧行为)
                              //     副色的 5 该排在主 5 前面,但主 10 仍排在副色 5 前面
  grabPartnerKeep: 0.08,      // ⑤  无庄盘、庄位已在本队时,抢庄红利还剩几成
                              //     (同队之内谁坐庄确实有差别,但那是个位数,不是 85;1=退回旧行为)

  /* 第 1 波:补上只写了一半的规则。 */
  ruffOppRule: 1,             // ③  对手暂大时的「断门有分必毙」(0=关闭,退回纯打分)
  ruffOppBonus: -25,          // ③  与 ruffPartnerBonus 同量级 —— 它们本来就是同一条规则的两半
  ruffOppMinPts: 5,           // ③  台面分下限
  takeOverEndTrump: 1,        // ②  收官阶段对将牌墩放开「接过队友」(0=退回旧行为)
  tiaoUseExp: 1,              // ②  钓主的判据改用**期望**张数而非硬下界(0=退回旧行为)
                              //     旧口径下 95.1% 的钓主发生在 end 阶段 —— 那是信息约束,不是战术判断
  /* ② 「逼出对手的主」解锁了多少我方副牌钢板的价值。
   * **默认 0 —— 插桩证明这一项形同虚设,按 §6 的规矩不该带着上线。**
   * 想法是对的(钓主保护的正是那些随时可能被毙的副牌钢板),但这样写量太小:
   * 插桩 200 局,unlock 的均值只有 0.05(drawOut 5.5、handoff 2.0),
   * 400 局自对弈里开与不开的钓主次数是 557 vs 559 —— 没有改变任何一次选择。
   * 原因是中盘的副牌钢板本来就少(均值 0.8~1.1 个单元),而 u.val 本身只有个位数。
   * 要真做,得算「对手主牌减少 k 张之后,这门钢板的存活概率上升多少」,
   * 也就是 reserveHold 要能接受一个 trAvail 参数,而不是在外面乘个比例。 */
  tiaoUnlock: 0,
  /* ② drawTrumpValue(**打分项**)也改成一家比一家。
   * **默认 0 —— 实测否掉。** 偏差本身是真的(旧式子拿我一家的主牌数去减两个对手合计的),
   * 但 drawTrumpUnit 6 / drawTrumpCap 30 是围着这个偏差标定出来的:
   * 只修偏差不重标定,正半边突然放大,AI 变得过度钓主 ——
   * 配对对照 1800 副 **−0.85 ±0.97 分/局,庄家丢最后一墩 26.2% → 37.8%**。
   * 判据那一侧的修正走 tiaoEdgeVsOne(见 trumpEdgeCount),那里只用符号、不用量纲。 */
  drawTrumpVsOne: 0,
  /* ② 钓主的「我方主牌占不占优」判据用一家比一家。
   * **默认 0 —— 诊断对,药方不对,实测否掉。**
   * 打开它之后钓主从 174 次涨到 475 次(mid 占比 9.8% → 18.9%),但症状**变坏**:
   * 小主领出的将牌墩里「末家用分牌赢」从 4.5% 涨到 8.3%,「领出方输掉」55.4% → 58.6%,
   * 配对对照 1800 副也只有 +0.11 ±0.96(等于没动)。
   * **钓主打得更频繁 ≠ 打得更对。** 真正的病根见 tiaoWangValue 顶上那段注释。 */
  tiaoEdgeVsOne: 0,
  /* ② 钓主里那条「逼对手吐主」的收益。**默认 0 —— v0.6.0 起改由 pTeam 表达。**
   * 领出一张小主,两个对手各跟一张他们最小的主,大主一张不掉 ——
   * 这条收益大半是虚的。实测关掉它之后:小主领出的将牌墩里
   * **队友接走 25.2% → 30.3%**、领出方输掉 54.1% → 52.7%。
   * (v0.7.58 测试版默认开,ai-progress 第四节第 12 项 E)当年对手不肯为牌权花主;现在会了,这条收益回来了:
   * 单开 ai-h2h 8 × 350 +0.20 ±0.13 分、ai-pool 16 × 25 +0.78 ±0.32 分 / +0.016 ±0.007 级。 */
  tiaoDrawOut: 1,
  /* ② 队友救回来的概率到多少才算「这是一次钓主」。**只影响理由字符串,不影响出牌。**
   * partnerRescueP 的典型值是 share(≈1/3) × leadRescueDamp(0.7) ≈ 0.23,
   * 所以门槛取 0.20;取 0.30 的话教练面板几乎标不出钓主,可行为本身是在调的。 */
  tiaoLabelP: 0.20,

  /* 第 2 波:拆掉两处补丁堆。 */
  leadEV: 1,                  // ④⑥ 非钢板领出走统一期望分口径(0=退回三条手写常数式)
  /* ② v0.6.0:领出侧的牌权概率改问「本队赢不赢得下这墩」。
   * 这是钓主的病根 —— 旧口径把「队友压过去」和「对手压过去」都算成失败。 */
  leadTeamP: 1,               // 0 = 退回旧的 pSurvive 口径
  leadRescueDamp: 0.7,        // 队友「压回来」的折扣(他要压的是对手那张,不是我这张)
  leadShapeBonus: 4,          // ④⑥ 牌型可打性:拖拉机/对子难被跟死,同 p 下更该打。
                              //     这是 p 表达不了的那一小截,不是原来那个 20/16 的基础分
  endNearGamma: 0.5,          // ①③ 护底曲线的幂(1=旧的线性,视野入口几乎不给分)
  /* ①③ 护底封顶 = kp×kittyMult 的几倍(0=不封顶,退回 endKittyWeight 那条式子)。
   *
   * **默认 0 —— 这一条是被实测否掉的,量纲论证输给了数字。**
   *
   * 我原来的理由是量纲:护底 flat 项峰值 133,而它保护的那笔分只有 kp×kittyMult≈27,
   * 「守最后一墩这个期权不可能比它保护的那笔分更值钱」,所以该封在 1.0。
   * 先撞见的是单元测试:收官 4 张、王对+两张输牌、底估 13.7 时,
   * cap 1.0/1.5/2.0 都会把王对领出去(错),2.5 才攥得住 —— 因为钢板领出那一支的
   * 基础分 bossBase 40 + size×8 = 56 本身就是个比真实 stake 还大的**标定常数**。
   * 接着配对对照(800 副,同桌新旧对局,共同种子逐局相减):
   *
   *     cap 2.5 → 净胜 2.67 分/局,庄家丢最后一墩 28.8%
   *     cap 0   → 净胜 3.38 分/局,庄家丢最后一墩 23.5%    配对差 +0.71 ±0.39
   *
   * 也就是 endKittyWeight 上面那句「这个量纲错误的大数值,买到的正是收官阶段那条硬约束」
   * 是对的。真正让护底「提前就存在」的是 endNearGamma 和 endHorizon 前移这两条
   * (见下面的实测表),不是封顶。开关留着:等 bossBase 重标定之后应该一起再试一次。 */
  endKittyCap: 0,
  /* ①③ 边际护底的下限。**同样被实测否掉,默认 0(即旧行为)。**
   * 动机是 reserveMarginal 的 `max(0, p(最好)−p(次好))`:手上有大王(0.95)+小王对(0.90)时
   * 这个系数只有 0.05,护底几乎归零 —— 「牌越好护底越弱」。加了下限之后配对差 −0.47 ±0.48,
   * 方向为负。开关留着:那个局面确实存在,但补法不对 ——
   * 下限是个常数,而真正该算的是「两手护底被同时耗光」的联合概率。 */
  reserveFloor: 0,

  /* ========== v0.6.0:最后一墩的口径 ========== */
  kittyMultDyn: 1,            // 抠底倍数按 reserveUnit 的张数估,不再是常数 2(0=退回常数)
  kittyMultMaxSize: 3,        // 估计时最多按几张算(拖拉机 ×8 已经很极端,别外推更远)
  ladderKitty: 1,             // 阶梯目标的「当前总分」含那笔待翻倍的底分(0=退回旧行为)
  guardPw: 1,                 // 护底项也过 pointWeight,与当墩 ev 用同一把尺子(0=退回旧行为)

  /* ========== v0.7.11:多张垫/贴的取牌口径 ========== */
  discardGreedy: 1,           // 跟对子/拖拉机要垫多张时逐张贪心,每取一张重算排序键
                              // (0=退回旧的「一次排序取前 k 张」,即拆对子、两门各丢一张、
                              //  同点不同花被成对取走那版行为;见 fillPick 的注释)
};

// 全局牌力序:主牌恒高于任何副牌。
// 修的是「无分墩最后一手拿低将牌当废牌垫掉」——根因是 ordIdx 在各门内
// 独立编号,主花色的 3 和副花色的 3 数值相近,排序时被当成等价废牌。
function globalIdx(c, trump){ return effSuit(c,trump)==='T' ? 100+ordIdx(c,trump) : ordIdx(c,trump); }

// 中间平缓、两头陡峭、单调递增,g(0)=0 g(0.5)=0.5 g(1)=1。
// 笔记里无将折扣要的就是这条曲线:将牌从 0→3 张和从 7→10 张时收益变化剧烈,
// 中间区间(4~6 张)则钝感。
function easeEnds(t){ t=Math.max(0,Math.min(1,t)); return 0.5-Math.asin(1-2*t)/Math.PI; }
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));

// 某门(副花色)里我手上从最大往下能连着「稳赢」的张数。
// 有 A 则 A 稳赢;A 出完 K 变最大,于是 K 也算进链条,以此类推。
// 这条链决定了「牌权易手之前我还能撒掉几张」。
function bossChain(suitCards, trump, mem){
  const sorted=suitCards.slice().sort((a,b)=>ordIdx(b,trump)-ordIdx(a,trump));
  const held={};
  sorted.forEach(c=>{ held[pairKey(c)]=(held[pairKey(c)]||0)+1; });
  // 在外(别家手里)比我某张牌更大的牌,若已被我全部持有则该牌仍是稳赢
  let n=0;
  for(const c of sorted){
    const idx=ordIdx(c,trump);
    let bigger=0;
    for(const k in mem.unseen){
      if(mem.unseen[k]<=0) continue;
      const u=keyToCard(k);
      if(effSuit(u,trump)!==effSuit(c,trump)) continue;
      if(ordIdx(u,trump)>idx) bigger+=mem.unseen[k];
    }
    if(bigger>0) break;
    n++;
  }
  return n;
}

// 庄家方赢下最后一墩的概率(决定分牌该不该扣底)。
// 主要看主牌厚度与是否握有大怪 —— 能压到最后的才敢把分埋进底。
/* pLastFit(2026-10-24):pWinLastTrick 的校准小模型(test/fit-plast.js,自对弈 2000 副)。
 * 旧式在主少的时候偏乐观:8~9 张主估 55% 实 45%;真人牌谱更甚(AI 做庄 11 局估 73% 实 36% —— 真人把王留到最后)。
 * 特征 [1, logit(旧估计), 主张数/10, 大王, 小王, 主级牌, 副级牌, 主对子, 断门数, 无主]。只用在 aiDiscard。 */
function pLastModel(hand, trump){
  const p0=pWinLastTrick(hand,trump), w=AIP.pLastW;
  const tr=hand.filter(c=>effSuit(c,trump)==='T');
  const keys={}; tr.forEach(c=>{const k=c.suit+c.rank; keys[k]=(keys[k]||0)+1;});
  const sides=['S','H','D','C'].filter(su=>su!==trump.suit);
  const f=[1,Math.log(p0/(1-p0)),tr.length/10,hand.filter(c=>c.rank===16).length,hand.filter(c=>c.rank===15).length,
    hand.filter(c=>trump.suit&&c.suit===trump.suit&&c.rank===trump.rank).length,
    hand.filter(c=>c.rank===trump.rank&&c.suit!==trump.suit&&c.suit!=='X').length,
    Object.values(keys).filter(v=>v>=2).length,
    sides.filter(su=>!hand.some(c=>effSuit(c,trump)===su)).length, trump.suit?0:1];
  let z=0; for(let i=0;i<w.length;i++) z+=w[i]*f[i];
  return clamp(1/(1+Math.exp(-z)),0.05,0.95);
}
function pWinLastTrick(hand, trump){
  const nT=hand.filter(c=>effSuit(c,trump)==='T').length;
  const bj=hand.filter(c=>c.rank===16).length, sj=hand.filter(c=>c.rank===15).length;
  const avg=trump.suit?9:3;                       // 无将时主牌总数只有12张
  let p=easeEnds(clamp(nT/(avg*2),0,1));          // 主牌厚度
  p+=bj>=2?0.22:bj?0.10:0;                        // 大王对≈锁死最后一墩
  p+=sj>=2?0.10:sj?0.04:0;
  return clamp(p,0.05,0.95);
}

/* ============================================================
 * 阶段二:扣底适合度评分(v3)
 *
 *   Bury(c) = −Face(c) + Void(c) + PointΔ(c)
 *
 * Face  牌面价值(留着能赢墩拿分的能力),越大越不该埋
 * Void  该牌对「牌权易手前断门」的边际贡献 × 无将折扣
 * PointΔ 分牌专用:持有丢分风险 − 扣底丢分风险(正=埋更划算)
 *
 * 断门是集合性质(埋掉一门的最后一张才算断),所以不是一次性排序,
 * 而是贪心逐张选:每选一张就重算剩余各门的断门增益。
 * ============================================================ */

// 牌面价值:留在手里能赢墩/拿分的能力
function faceValue(c, groups, trump){
  const s=effSuit(c,trump);
  if(s==='T') return AIP.buryTrumpBlock+ordIdx(c,trump)*6;   // 绝不埋主
  const g=groups[s]||[];
  const same=g.filter(x=>pairKey(x)===pairKey(c)).length;
  let v=ordIdx(c,trump)*2.2;
  if(same>=2) v+=18;                                  // 别拆对
  /* 副花色 A:硬性阻力,不是「+30 分再和断门收益比大小」。
   * 实战反馈 + 实测:旧版在手握副 A 的局里有 19.3% 把它埋了。
   * 判据很简单 —— A 赢不下一墩,只可能是有人在这门断门并毙掉它;
   * 开局各家 25 张、一门 12~13 张,天然断门的概率很低,
   * 也就是说这张 A 赢一墩几乎是确定的,而底里埋一张牌换来的是「可能」造出一个断门。
   * 拿一个确定的墩去换一个可能的断门,不划算 —— 没有人扣 A。 */
  if(c.rank===14) v+=AIP.buryAceBlock;
  else if(c.rank===13){
    v+=14;
    if(g.some(x=>x.rank===14)) v+=10;                 // 手握 A 时 K 是撒牌的第二张
  }
  return v;
}

// 埋掉 suit 门的第 k 张之后,该门的断门概率
function voidProb(remaining, chain){
  if(remaining<=0) return 1;
  if(remaining<=chain) return AIP.voidChainCredit;     // 靠稳赢牌撒完再断
  return 0;
}

// 埋底 v3:断门贡献 + 牌面价值 + 分牌丢分风险对比 + 无将折扣 + 必打关卡
function aiDiscard(hand, trump, opt){
  opt=opt||{};
  const n=RULES.kittySize;
  const mem=opt.mem||makeMemory({hand,history:[],buriedKnown:[]});
  const nT=hand.filter(c=>effSuit(c,trump)==='T').length;
  // 无将/少主时断门价值大打折扣:毙牌选择少,断门换不来多少墩。
  // 分母是「再多的主牌也换不来更多毙牌机会」的饱和点,取人均主牌数的约 1.35 倍:
  //   有主局主牌 36 张、人均 9  → 饱和在 12
  //   无将局主牌总共 12 张、人均 3 → 饱和在 5(单家不可能到 12,那是全场总数)
  const nTsat=trump.suit?AIP.ruffSatTrump:AIP.ruffSatNT;
  const voidDiscount=easeEnds(clamp(nT/nTsat,0,1));
  const pLast=AIP.pLastFit?pLastModel(hand,trump):pWinLastTrick(hand,trump);
  const gateDamp=opt.gateAhead?AIP.gateDamp:1;        // 对手面临必打关卡 → 损失封顶

  const rest=hand.slice();
  const picked=[];
  /* buryPlan(11-12 产品方 ee225ff7「本有机会断两门」):逐张贪心看不见「几门抢同一批格子」——
   * 17 张主、♠6 / ♣6 / ♥4(各带 A):埋 ♠5 + ♥3 正好 8 格、两门只剩 A;贪心第 1 张在 ♣3 / ♠3 同分里挑了 ♣3,♥ 就凑不齐了。
   * 先在 n 格里挑断门组合(每门:不断 / 埋到只剩稳赢牌 / 整门断,价值同下面的 share),只有计划里的门拿断门分。 */
  let plan=null;
  if(AIP.buryPlan){
    const g0={}; hand.forEach(c=>{const s=effSuit(c,trump); if(s!=='T') (g0[s]=g0[s]||[]).push(c);});
    const opts=Object.keys(g0).map(s=>{ const len=g0[s].length, ch=bossChain(g0[s],trump,mem), o=[{s,cost:0,val:0}];
      o.push({s,cost:len,val:AIP.voidValue*voidDiscount});
      if(ch>0&&len-ch>0) o.push({s,cost:len-ch,val:AIP.voidChainCredit*AIP.voidValue*voidDiscount});
      return o; });
    let bestP={cost:0,val:0,suits:[]};
    const rec=(i,cost,val,suits)=>{ if(cost>n) return; if(i===opts.length){ if(val>bestP.val+1e-9||(Math.abs(val-bestP.val)<1e-9&&cost<bestP.cost)) bestP={cost,val,suits}; return; }
      for(const o of opts[i]) rec(i+1,cost+o.cost,val+o.val,o.cost?suits.concat([o.s]):suits); };
    rec(0,0,0,[]);
    plan=new Set(bestP.suits);
  }
  for(let step=0;step<n;step++){
    const groups={};
    rest.forEach(c=>{const s=effSuit(c,trump);(groups[s]=groups[s]||[]).push(c);});
    const nSide=rest.filter(c=>effSuit(c,trump)!=='T').length;
    const remain=n-step;                                // 连这一张在内还要埋几张
    const chains={}, share={};
    for(const s in groups){
      if(s==='T'||(plan&&!plan.has(s))){ chains[s]=0; share[s]=0; continue; }
      chains[s]=bossChain(groups[s],trump,mem);
      // 断门是集合性质:整门埋完才兑现。若只在「埋掉最后一张」时给分,
      // 这个台阶对贪心是不可见的 —— 它永远走不到那一步,于是 voidValue 形同虚设。
      // 所以把整门的断门价值**摊到需要埋的那几张上**,让梯度露出来。
      const len=groups[s].length, ch=chains[s];
      if(len<=remain) share[s]=AIP.voidValue*voidDiscount/len;                    // 整门埋掉=天绝
      else if(len-ch>0&&len-ch<=remain)
        share[s]=AIP.voidChainCredit*AIP.voidValue*voidDiscount/(len-ch);         // 埋到只剩稳赢牌
      else share[s]=0;                                                            // 这门这轮断不掉
    }
    let best=null;
    for(const c of rest){
      const s=effSuit(c,trump);
      const gain=s==='T'?0:share[s];
      // 分牌:比较「持有丢分」与「扣底丢分」两种风险
      let ptDelta=0;
      const pts=cardPoints(c);
      if(pts){
        // 「门长于平均」要按**埋完之后**的手牌算,不是按现在这 33 张:
        //   门长 —— 扣掉这门还会被埋走的那一份;
        //   基准 —— 埋完剩 25 张,其中 nT 张是主,副牌人均门长 = (25−nT)/3。
        const willBury=nSide>0?remain*((groups[s]||[]).length/nSide):0;
        const lenFinal=Math.max(0,(groups[s]||[]).length-willBury);
        const bench=Math.max(1,(25-nT)/3);
        const pHold=clamp(0.50-0.035*(lenFinal-bench),0.15,0.65);
        const riskHold=pts*pHold;
        /* 底牌翻倍,但只在丢掉最后一墩时兑现 —— 这是**直接**损失。
         * v0.7.1 补一项影子成本(buryPtShadow):把分埋进底里,等于给后半局
         * 加了一条「必须守住最后一墩」的约束,整局都要为它留手。
         * 这笔钱以前没人付:pLast 被当成外生给定的,其实它是被这个决定买下来的。
         * ruffGuard 那次实验第一次量到了它 —— 想在中盘花一张大主去躲盖毙,
         * 就得拿丢最后一墩 26.3%→33.7% 去换,净 −0.51/局。 */
        let riskBury=pts*(AIP.kittyMult*(1-pLast)*gateDamp+AIP.buryPtShadow);
        /* buryLowConf(产品方,2026-09-25):「庄家对守住最后一墩没信心时,埋底干脆 0 分」。
         * pWinLastTrick 本身是准的(audit-bury:估 54% 实 51% … 估 93% 实 89%),
         * 但线性的 `分 × 2 ×(1 − p)` 压不过断门收益 —— p 在 0.5~0.7 的局仍平均埋 9~12 分、每局被抠 9~10 分。
         * 信心低于 buryConfLine 时每分再加一笔,越低越重(buryConfBand 内线性爬满)。 */
        if(AIP.buryLowConf) riskBury+=pts*AIP.buryLowConf*clamp((AIP.buryConfLine-pLast)/AIP.buryConfBand,0,1);
        // 扣底阶段还没开打,reserveUnit 无从谈起,这里保持常数 2
        ptDelta=riskHold-riskBury;
      }
      const score=-faceValue(c,groups,trump)+gain+ptDelta;
      if(!best||score>best.score) best={c,score};
    }
    picked.push(best.c);
    rest.splice(rest.findIndex(x=>x.id===best.c.id),1);
  }
  return picked;
}

/* ============================================================
 * 阶段一:亮主/造反评分(v3)
 *
 *   V(opt) = 100·Grab + 60·SuitFit + 25·Level + 20·Dealer
 *          + 30·Rebel + 18·Gate − 12·Reveal
 *   亮 ⇔ V ≥ θ(v),θ 随已见牌数 v 递减(等下去的信息价值在缩水)
 *
 * 每发到一张牌重算一次:v 越大,SuitFit 的外推越可信、观望价值越低。
 * ============================================================ */

// 已见 v 张里有 seen 张符合条件,外推我最终 25 张手牌里的期望张数。
// 用超几何期望而不是线性外推 —— 后者在 v 小时会疯掉(第1张就是主 ⇒ 25张全是主),
// 这条式子天然带收缩:v 小则结果贴近先验均值,v 大则贴近实际观测。
function projectLen(seen, v, total){
  total=total||36;
  if(v<=0) return total*25/108;
  return seen+(25-v)*(total-seen)/(108-v);
}

// 若以 opt 为主,我手上算作主牌的可见张数
function trumpCountUnder(vis, opt, trumpRank){
  return vis.filter(c=>c.suit==='X'||c.rank===trumpRank
                    ||(opt.suit&&c.suit===opt.suit)).length;
}

// 副牌面质量(无将局特别看重):A/K/对子的密度
function sideQuality(vis, opt, trumpRank){
  const side=vis.filter(c=>c.suit!=='X'&&c.rank!==trumpRank&&c.suit!==opt.suit);
  if(!side.length) return 0;
  const cnt={};
  side.forEach(c=>{cnt[pairKey(c)]=(cnt[pairKey(c)]||0)+1;});
  let q=0;
  side.forEach(c=>{ if(c.rank===14) q+=1; else if(c.rank===13) q+=0.6; });
  for(const k in cnt) if(cnt[k]>=2) q+=0.8;
  return clamp(q/(side.length*0.42)-1,-1,1);
}

// D: {vis, seat, trumpRank, curDecl, dealerKnown, dealer, firstTaker, gates, levels}
// 别家凑出一对常主(从而反掉我亮的单张)的粗略概率。
// 某一门的两张级牌都落进同一家 25 张手里 ≈ (25/108)(24/107) ≈ 0.052,两个对手则约 0.104;
// 对「两张都还没见过」的每一门独立累计。
function pPairOverride(vis, trumpRank){
  let f=0;
  for(const s of SUITS){
    const seen=vis.filter(c=>c.suit===s&&c.rank===trumpRank).length;
    if(seen===0) f++;
  }
  return clamp(1-Math.pow(1-0.104,f),0,0.8);
}

/* 手牌契合度那一段单独拆出来(v4)。
 * 它回答的是纯粹的「以这个花色(或无将)为主时,我这手牌有多强」——
 * 不含抢庄红利、暴露代价、谁已亮主这些与主色无关的项。
 * 拆出来是为了给造反做**基线**:造反的正确判据不是「新主够不够好」,
 * 而是「比现在这个主好多少」。v3 从头到尾没有算过现状,于是会出现
 * 「手握长♠、却因为摸到小王对去反无将」这种没有逻辑的行为。
 */
function declHandQuality(D, opt){
  const v=D.vis.length, why=[];
  const iAmDefender=D.dealerKnown&&D.dealer>=0&&D.dealer%2!==D.seat%2;
  let fit;
  if(opt.suit){
    const L=projectLen(trumpCountUnder(D.vis,opt,D.trumpRank),v,36);
    fit=clamp((L-9)/5,-1,1);                        // 有主局主牌总数36张,人均9
    if(fit>0.25) why.push(`预计${L.toFixed(0)}张主`);
  }else{
    // 无将:主牌总共只有 12 张(4王+8级牌)。这时候「期望长度」不是好尺子 ——
    // 关键是这 12 张里**最大的那几张**在不在我手上:握大王对 + 两张级牌(4/12)
    // 和握四张级牌无王(4/12)在张数上完全等价,实战里天差地别。
    // 所以无将的 fit 用**牌力占比**:大王 1.0、小王 0.75、级牌 0.4,除以全场总和归一。
    const reluctance=AIP.ntReluctance*(D.dealerKnown?1:0.3);
    fit=0.6*ntTrumpShare(D.vis,D.trumpRank)*2-0.6
       +0.6*sideQuality(D.vis,opt,D.trumpRank)-reluctance
       +(iAmDefender?AIP.ntDefenderEdge:-AIP.ntDefenderEdge*0.6);
    fit=clamp(fit,-1,1);
    if(fit>0) why.push('无将且大牌集中在我手上');
  }
  let s=60*fit;
  // 级数为 5/10/K:那 8 张级牌本身就是 40 或 80 分。
  //    关键在稀释度 —— 有主局它们被摊薄在 36 张主牌里,谁主花色长谁通吃;
  //    无将局主牌总共 12 张,其中 8 张是分,即「主牌里三分之二是分」,
  //    且常主压死一切副牌,每张≈一墩稳赢外加 5~10 分。
  //    对闲家更是如此:改无将等于拆掉庄家那台长将牌碾压机,把分牌拉回可争夺状态,
  //    庄家没了长主也更难保住最后一墩,抠底对闲家开了口子。所以不减半,反而要加。
  if([5,10,13].includes(D.trumpRank)){
    let lv=opt.suit?1:1.35;
    if(!opt.suit&&iAmDefender) lv+=0.35;
    s+=AIP.ptLevelBonus*lv; why.push(opt.suit?'级数带分':'无将局主牌里大半是分');
  }
  return {q:s, fit, why};
}

// 无将局那 12 张主牌里,我手上占了多少「牌力」(而不是多少张)
function ntTrumpShare(vis, trumpRank){
  const w=c=>c.rank===16?1.0:c.rank===15?0.75:c.rank===trumpRank?0.4:0;
  const total=2*1.0+2*0.75+8*0.4;                 // 全场:2大王 + 2小王 + 8张级牌
  return clamp(vis.reduce((a,c)=>a+w(c),0)/total,0,1);
}

function scoreDeclOption(D, opt){
  const v=D.vis.length;
  const iAmDefender=D.dealerKnown&&D.dealer>=0&&D.dealer%2!==D.seat%2;
  const hq=declHandQuality(D,opt);
  const fit=hq.fit, why=hq.why.slice();
  let s=hq.q;
  // 1. 无庄开局:亮主=坐庄=拿底8张(外加自己定主色),抢摊抢反是默认策略。
  //    无将的红利略低一档 —— 无庄盘坐庄的价值有一半来自长将牌压场,
  //    而无将局主牌总共才 12 张,谁也压不了场。但红利仍在,不该被排除。
  /* v0.5.8 ⑤:**庄位已经在本队手上时,这份红利已经到手了,不能再算一遍。**
   *
   * 「打2 造反自己对门」的根因就在这一行。无庄盘里最终亮主者坐庄拿底,
   * 而 grabBonus(85)只加在候选上、不进 base(base 只取 declHandQuality),
   * 于是从**自己队友**手里把庄抢过来,账面上白赚 85 分;
   * 「队友已亮」的罚分只有 −30,无庄盘门槛又只有 10−10·prog(+12)≈12~22。
   *
   * 实测(♠2♠2 + 长♠,队友已亮 ♦):
   *   无庄开局、队友已亮 → 增量 +91.7 / 门槛 17.2 → 造反自己对门
   *   同一手牌、庄已定   → 增量  −7.3 / 门槛 35.4 → 正确地不动
   * 而且 base 用的是**我自己**在队友主色下的契合度,队友主色我越短基线越负、
   * 增量越大 —— AI 恰好在「队友有长门而我没有」时最想反队友,正好反了。
   *
   * 队友已亮时只保留 grabPartnerKeep 这一小截:同队之内谁坐庄确实有差别
   * (我手更适合坐庄时值一点),但那是个位数,不是 85。grabPartnerKeep=1 退回旧行为。 */
  if(!D.dealerKnown){
    const partnerHasIt=D.curDecl&&D.curDecl.seat%2===D.seat%2&&D.curDecl.seat!==D.seat;
    const raw=opt.suit?AIP.grabBonus:AIP.grabBonusNT;
    s+=partnerHasIt?raw*AIP.grabPartnerKeep:raw;
    why.push(partnerHasIt?'庄位已在本队':'无庄抢摊');
  }
  // 2~3. 手牌契合度 + 级数,已在 declHandQuality 里算好(拆出去是为了给造反做基线)
  // 4. 庄家归属
  if(D.dealerKnown){
    if(D.dealer===D.seat) s+=20*0.5;
    else if(D.dealer%2===D.seat%2){                 // 队友坐庄:让他先亮,除非我这门极强
      if(fit<0.6){ s+=20*(-0.7); why.push('队友坐庄,先观望'); }
    }else{ s+=20*0.3; why.push('对手坐庄'); }
  }
  // 5. 谁已亮主(只影响造反)
  if(D.curDecl){
    const prog=v/25;
    if(D.curDecl.seat===D.seat) s+=30*(-0.3);
    else if(D.curDecl.seat%2===D.seat%2){ s+=30*(-1.0); why.push('队友已亮,不必打乱'); }
    else{ s+=30*(0.4+0.6*prog); why.push('对手已亮,越晚越该反'); }
  }
  // 6. 必打关卡:对手坐庄且下一级无法跳过 → 扰乱对手预期优势的权重上升
  if(D.gates&&D.gates.length&&D.dealerKnown&&D.dealer%2!==D.seat%2){
    const oppLv=D.levels?D.levels[D.dealer%2]:null;
    if(oppLv!==null&&D.gates.includes(oppLv)){ s+=18; why.push('对手卡关,损失有限'); }
  }
  // 7. 暴露手牌信息的代价:王对造反等于把一对王亮给对手针对
  s-=12*(opt.strength>=3?1:opt.strength===2?0.4:0.2);
  // 8. 手上有对却只亮单张:省下暴露、留着「加固」这条后路,但要担被别家一对常主反掉的风险。
  //    信心越足(fit 越高)越不愿意冒这个险 —— 于是自然形成
  //    「信心不足想试一手 → 亮单」「手牌够好 → 亮对(或先亮单再加固)」。
  /* v0.7.15:闲家亮对。第一赛季数据:陪练坐庄、闲家(五份提交)亮的是一对时,守住率只有
   * 53%(非分级)/ 39%(分级),而陪练自己当闲家几乎不亮对(对手坐庄的局里 22~33%),
   * 对手坐庄却在陪练亮对时只守住 15~32%。闲家亮对是最被低估的一手:主定在自己的长门上,
   * 庄家 8 张底牌的优势被抵掉大半,而且一对常主只有王对反得掉。 */
  if(AIP.defDeclPair&&iAmDefender&&opt.strength===2){ s+=AIP.defPairBonus; why.push('闲家亮对,把主定在自己长门'); }
  if(opt.hasPair&&opt.strength===1&&!(AIP.defDeclPair&&iAmDefender)){
    // 「留后路」这件事只在心里没底时才值钱:信心越足,那条后路越用不上
    s+=AIP.declSingleOption*(1-Math.max(0,fit));
    // 被一对常主反掉不只是丢了主色 —— 无庄盘还连庄位和那 8 张底一起丢
    s-=pPairOverride(D.vis,D.trumpRank)*AIP.declOverrideCost
        *(D.dealerKnown?1:1.5)*Math.max(0,fit);
    why.push('先亮单张试探,留加固后手');
  }
  return {score:s, reason:why.join('、')||'手牌一般'};
}

// θ(v):亮的门槛。无庄盘门槛低(抢庄红利大);有庄盘早期高、越晚越低
function declThreshold(D){
  const prog=D.vis.length/25;
  return D.dealerKnown ? 34-22*prog : 10-10*prog;
}

// 返回最优亮主/造反选择,或 null 表示这一张不动
function aiDeclDecide(D){
  const cands=[...declOptions(D.vis,D.trumpRank)];
  const jp=jokerPairOf(D.vis); if(jp) cands.push(jp);
  const legal=cands.filter(o=>canOverride(D.curDecl,o,D.seat));
  if(!legal.length) return null;
  /* 造反用**增量**判据(v4)。
   * v3 是绝对门槛 `V(opt) ≥ θ`,而 V(opt) 只回答「以 opt 为主时我这手牌好不好」。
   * 造反要回答的是另一个问题:「换成这个主,比现在这个主好多少」。
   * v3 从头到尾没有算过现状,于是会出现「手握长♠、却因为摸到小王对去反无将」。
   * 基线只取与主色有关的那一段(declHandQuality),抢庄红利 / 暴露代价 / 谁已亮主
   * 这些本来就是造反的边际成本收益,留在增量侧。
   */
  const base=D.curDecl
    ? declHandQuality(D,{suit:D.curDecl.suit,strength:D.curDecl.strength}).q : 0;
  const scored=legal.map(o=>{
    const r=scoreDeclOption(D,o);
    return {opt:o, score:r.score-base, reason:r.reason,
            baseline:base, absolute:r.score};
  }).sort((a,b)=>b.score-a.score);
  // 造反的门槛比首亮高一档:打乱一个已经成立的主色,本身有摩擦成本
  const iAmDef=D.dealerKnown&&D.dealer>=0&&D.dealer%2!==D.seat%2;
  const th=declThreshold(D)+(D.curDecl?AIP.rebelThresholdAdd:0)+(iAmDef?AIP.defThreshAdd:0);
  const top=scored[0];
  return {...top, threshold:th, pass:top.score>=th, cands:scored.slice(0,3)};
}

// 缺门推断(硬):从出牌历史看谁在哪门没跟牌(每4手为一墩,首手为领出)
function makeVoids(history, trump){
  const voids=[{},{},{},{}];
  for(let i=0;i<history.length;i+=4){
    const trick=history.slice(i,i+4);
    const lead=classify(trick[0].cards,trump);
    if(!lead) continue;
    for(let j=1;j<trick.length;j++){
      if(trick[j].cards.some(c=>effSuit(c,trump)!==lead.suit))
        voids[trick[j].seat][lead.suit]=true;
    }
  }
  return voids;
}

// cheapSort 的排序键,单门内比较用:越小越「便宜」
// 注意:这把尺子同时是**对手模型**的一部分(makeReads 用它反推「他手上没有比 X 更便宜的牌」)。
// 主牌的溢价不修,对手模型就会一直假设别人先打大王再打主A,maxHoldIn 的演绎跟着跑偏。
function cheapKey(c, trump){ return globalIdx(c,trump)+(cardPoints(c)?8:0)+controlPremium(c,trump); }

/* ============================================================
 * 缺门推断(软):从**出牌方式**反推。
 *
 * 前提:一个理智的人跟牌时,若既没有压制意图、也没有贴分动机,会出本门最便宜的牌。
 * 于是「他出了 X」就等于「他手上没有比 X 更便宜的本门牌」—— 这是硬演绎,不是概率。
 * 再与记牌一交叉,就得到他在这门最多还能有几张;上界为 0 即断门。
 *
 * 例:东领出副 A,西跟了一张 Q(既没压过、也不是贴分时机)。
 *    ⇒ 西手上没有比 Q 更便宜的这门牌。若我恰好握着 K、K、10、10,
 *      那么「不比 Q 便宜」的牌几乎都在我手里,西的上界掉到 1~2 张,断门概率陡增。
 *
 * 两个前提缺一不可,所以只在「他那队当时不是暂大」且「他这手没有压过当时最大」时采信 ——
 * 队友暂大时最优解是贴分(出最大的分牌)而不是出最小,这条演绎就不成立。
 *
 * 局限(必须挂在门口):它假设对手用和 AI 同一套「最便宜」排序。
 * 遇到刻意骗牌的人(故意出高牌制造断门假象)会被带沟里。
 * ============================================================ */
// 贴分序的排序键,与 dumpSort 一致:分大的排前,同分值挑小的
function dumpKey(c, trump){ return -cardPoints(c)*100+globalIdx(c,trump); }

/* 领出信号(路线 ②,2026-10-01,产品方:「#3 有机会领出却没出过本门大牌,反而出了胜率更低的牌 → 大概率没有本门大牌」)。
 * skip[s][S] = 这门「在外最大的那个点数」上一次变化之后,s 领过牌、却一次都没领这门。
 * test/calib-holds.js(自对弈 + 池子混打):握着这门在外最大那张的真实频率 —— 对手没领 21.9%(均匀估 25.7%)、
 * 庄家没领 10.3%(均匀估 21.8%),对手无信号 47.7%(均匀估 40.1%)。系数见 AIP.holdTopW(test/fit-holdtop.js)。
 * 「在外最大」按公开信息算:这个点数两张还没都出完(观察者自己的手牌不参与,信号是领出者当时的视角)。 */
function leadSkipSignals(history, trump){
  const skip=[{},{},{},{}], lastTop={}, played={};
  const sides=['S','H','D','C'].filter(su=>su!==trump.suit);
  const topOf=S=>{ let t=-1; for(const r of [14,13,12,11,10,9,8,7,6,5,4,3,2]){ if(r===trump.rank) continue;
      if((played[S+r]||0)<2){ t=r; break; } } return t; };
  for(let i=0;i+3<history.length;i+=4){
    const trick=history.slice(i,i+4), ls=effSuit(trick[0].cards[0],trump), leader=trick[0].seat;
    for(const S of sides){
      const t=topOf(S);
      if(lastTop[S]!==t){ lastTop[S]=t; for(let z=0;z<4;z++) skip[z][S]=false; }
      skip[leader][S]=S!==ls;
    }
    for(const p of trick) for(const c of p.cards) if(c.suit!=='X'&&c.rank!==trump.rank) played[c.suit+c.rank]=(played[c.suit+c.rank]||0)+1;
  }
  return skip;
}
/* 「他握着这门更大的牌」的对数几率修正:只加信号项(没领 / 没领·庄家 / 没领·队友 / 庄家),底下的估计不动。 */
function holdTopShift(X, seat, S){
  if(!AIP.holdTopSignal||!X.reads||!X.reads.skip||S==='T') return 0;
  const w=AIP.holdTopW, sk=X.reads.skip[seat]&&X.reads.skip[seat][S]?1:0;
  const decl=X.declSeat!==undefined&&seat===X.declSeat?1:0, partner=X.seat!==undefined&&seat%2===X.seat%2?1:0;
  return w[2]*sk+w[3]*sk*decl+w[4]*sk*partner+w[5]*decl;
}
const shiftP=(p,d)=>{ if(!d||p<=0||p>=1) return p; const z=Math.log(p/(1-p))+d; return 1/(1+Math.exp(-z)); };

function makeReads(history, trump){
  // 两种「他会先出什么」的序,对应两种局面,各自留一条下界
  const fCheap=[{},{},{},{}];     // 他那队不是暂大 → 出最便宜的
  const fDump =[{},{},{},{}];     // 他那队暂大   → 贴最大的分
  const hard=[{},{},{},{}];
  for(let i=0;i+3<history.length;i+=4){
    const trick=history.slice(i,i+4);
    const lead=classify(trick[0].cards,trump);
    if(!lead) continue;
    let best=lead, bestSeat=trick[0].seat;
    for(let j=1;j<trick.length;j++){
      const p=trick[j], cl=classify(p.cards,trump);
      if(p.cards.some(c=>effSuit(c,trump)!==lead.suit)){
        hard[p.seat][lead.suit]=true;                 // 没跟本门 = 硬缺门
      }else if(AIP.leadFix&1&&lead.type==='pair'&&p.cards.length===2&&!(cl&&cl.type==='pair')&&p.cards.every(c=>effSuit(c,trump)===lead.suit)){
        /* leadFix 1(11-11,产品方 ee225ff7 第 6 墩):对子领出、他拿两张不成对的同门牌跟 —— 没有对子可出时,两张单张由他挑,
         * 理智的人挑最便宜的两张 → 他剩下的这门牌都不比较大那张便宜。西跟 ♥2 + 大王、东跟 ♠2 + 大王 → 两家都没主了。 */
        const partnerWinning=bestSeat%2===p.seat%2;
        if(!partnerWinning){ const k=Math.max(...p.cards.map(c=>cheapKey(c,trump))), cur=fCheap[p.seat][lead.suit];
          fCheap[p.seat][lead.suit]=cur!==undefined?Math.max(cur,k):k; }
      }else if(lead.cards.length===1){
        // 只在领出单张时采信:多张牌的跟法受「有对必对/拖拉机必跟」的义务约束,
        // 他出什么未必是他想出什么,这条演绎会失真。
        const beats=cl&&structMatches(cl,best)&&
          ((cl.suit===best.suit&&cl.top>best.top)||(cl.suit==='T'&&best.suit!=='T'));
        // leadFix 4(11-11 产品方 778c684a 第 12 墩):他队友还在后面、他出的是分牌 —— 可能是「先把分垫上」,不能推断他没有更便宜的
        const mateLater=trick.slice(j+1).some(q=>q.seat%2===p.seat%2);
        if(!beats&&!(AIP.leadFix&4&&mateLater&&bestSeat%2!==p.seat%2&&p.cards.some(c=>cardPoints(c)>0))){
          const partnerWinning=bestSeat%2===p.seat%2;
          const tgt=partnerWinning?fDump:fCheap;
          const key=partnerWinning?dumpKey:cheapKey;
          const k=Math.min(...p.cards.map(c=>key(c,trump)));
          const cur=tgt[p.seat][lead.suit];
          tgt[p.seat][lead.suit]=cur!==undefined?Math.max(cur,k):k;
        }
      }
      if(cl&&structMatches(cl,lead)){
        if(cl.suit===best.suit){ if(cl.top>best.top){best=cl;bestSeat=p.seat;} }
        else if(cl.suit==='T'){ best=cl; bestSeat=p.seat; }
      }
    }
  }
  return {fCheap,fDump,hard,skip:AIP.holdTopSignal||AIP.feedPlan?leadSkipSignals(history,trump):null};
}

// 结合两条演绎下界与记牌,算他在这门最多还能有几张。
// 任一条下界排除掉的牌都不可能在他手上 —— 两条是「且」的关系,越多轮次上界收得越紧。
function maxHoldIn(reads, mem, seat, suitEff, trump){
  const fc=reads.fCheap[seat]?reads.fCheap[seat][suitEff]:undefined;
  const fd=reads.fDump[seat] ?reads.fDump[seat][suitEff] :undefined;
  let n=0;
  for(const k in mem.unseen){
    const cnt=mem.unseen[k]; if(cnt<=0) continue;
    const c=keyToCard(k);
    if(effSuit(c,trump)!==suitEff) continue;
    if(fc!==undefined && cheapKey(c,trump)<fc) continue;
    if(fd!==undefined && dumpKey(c,trump) <fd) continue;
    n+=cnt;
  }
  return n;
}

// 某家在某门缺门的概率。硬缺门=1;上界为0=1;否则按他手上牌占未见牌的比例衰减。
function makeVoidProb(reads, mem, trump, handLeft, who){
  let unseenTotal=0;
  for(const k in mem.unseen) unseenTotal+=Math.max(0,mem.unseen[k]);
  const share=clamp(handLeft/Math.max(1,unseenTotal),0.02,0.6);
  const cache={};                       // 同一次决策里会被反复问,记忆化
  return (seat, suitEff)=>{
    if(suitEff==='T') return 0;
    if(reads.hard[seat]&&reads.hard[seat][suitEff]) return 1;
    const ck=seat+':'+suitEff;
    if(cache[ck]!==undefined) return cache[ck];
    const m=maxHoldIn(reads,mem,seat,suitEff,trump);
    let p;
    if(AIP.voidReadTrust<1){
      let raw=0; for(const k in mem.unseen) if(mem.unseen[k]>0&&effSuit(keyToCard(k),trump)===suitEff) raw+=mem.unseen[k];
      const pOf=n=>n===0?1:clamp(Math.pow(1-share,n),0,0.97);
      p=raw===0?1:AIP.voidReadTrust*pOf(m)+(1-AIP.voidReadTrust)*pOf(raw);
    }else if(m===0){
      // 0 张是怎么来的:这门在外本来就一张不剩(硬)—— 还是靠「他会先出最便宜的」推出来的(软)
      p=1;
      if(AIP.voidReadSoft){
        let raw=0; for(const k in mem.unseen) if(mem.unseen[k]>0&&effSuit(keyToCard(k),trump)===suitEff) raw+=mem.unseen[k];
        if(raw>0) p=AIP.voidReadSoft;
      }
    }else p=clamp(Math.pow(1-share,m),0,0.97);
    if(AIP.declVoidPrior&&who&&who.declSeat!==undefined&&who.declSeat>=0
       &&seat===who.declSeat&&who.me!==who.declSeat&&p<1)
      p=p+(1-p)*AIP.declVoidPrior;
    return cache[ck]=p;
  };
}

/* 持有区间:上界 + **下界**(v4.7)。
 *
 * 设计文档 §7 把「对手建模只到缺门级」列为第二大短板,原话是
 * 「维护每家×每门的持有区间而非单个概率:下界由『必须跟牌却没跟』给出,
 *  上界由演绎给出」。上界一直有(maxHoldIn),下界一直没做 ——
 * 而钓主的收益判断恰恰只要下界:**对手手上还有没有主牌可跟**。
 *
 * 下界几乎是白捡的,因为升级里有一条很强的约束:
 * **每家手牌数在任何时刻都相同**(每墩每家出一样多张)。于是
 *     下界(座, 门) ≥ 手牌数 − Σ_{其他门} 上界(座, 其他门)
 * 三门都被演绎压到很低时,剩下的牌只能在第四门里 —— 这是硬演绎,不是概率。
 *
 * handSize 传本家手牌数即可(领出时四家相同;跟牌时已出过牌的那几家少一张,
 * 少算一张的方向是保守的,不会高估下界)。
 */
function makeHoldRange(reads, mem, trump, handSize){
  const suits=['T','S','H','D','C'].filter(s=>s==='T'||s!==trump.suit);
  const cache={};
  return (seat, suitEff)=>{
    const ck=seat+':'+suitEff;
    if(cache[ck]) return cache[ck];
    const hi=s=>(reads.hard[seat]&&reads.hard[seat][s])?0
                :Math.min(handSize,maxHoldIn(reads,mem,seat,s,trump));
    let others=0;
    for(const s of suits) if(s!==suitEff) others+=hi(s);
    const lo=Math.max(0,handSize-others);
    return cache[ck]={lo,hi:hi(suitEff)};
  };
}

/* ============================================================
 * M3 启发式 AI:记牌 + 规则评估。
 * 返回 {cards, reason, score} —— reason 供教练模式复用。
 * view = {seat, hand, trump, history:[{seat,cards}...], buriedKnown}
 * ============================================================ */
function keyToCard(k){ const i=k.indexOf(':'); return {suit:k.slice(0,i),rank:+k.slice(i+1)}; }

// 记牌:已见 = 自己手牌 + 全部出牌历史 + (庄家还知道底牌)
function makeMemory(view){
  const seen={};
  const add=c=>{ const k=pairKey(c); seen[k]=(seen[k]||0)+1; };
  view.hand.forEach(add);
  (view.history||[]).forEach(p=>p.cards.forEach(add));
  (view.buriedKnown||[]).forEach(add);
  const unseen={};
  makeDeck().slice(0,54).forEach(c=>{ const k=pairKey(c); unseen[k]=2-(seen[k]||0); });
  return {unseen};
}
function maxUnseenIdx(mem, suitEff, trump){
  let m=-1;
  for(const k in mem.unseen){
    if(mem.unseen[k]<=0) continue;
    const c=keyToCard(k);
    if(effSuit(c,trump)!==suitEff) continue;
    m=Math.max(m,ordIdx(c,trump));
  }
  return m;
}
function unseenPairAbove(mem, suitEff, idx, trump){
  for(const k in mem.unseen){
    if(mem.unseen[k]<2) continue;
    const c=keyToCard(k);
    if(effSuit(c,trump)===suitEff && ordIdx(c,trump)>idx) return true;
  }
  return false;
}
/* 「在外还有更大的对子」不是一个布尔问题(v4.6)。
 * 同点数的两张牌可能分在两家手里,那就凑不成对 —— 而旧版的 unseenPairAbove
 * 只要看到「这个点数还有两张没见」就判定对手有对,等于按 100% 估一件小概率的事,
 * 于是 AI 系统性低估自己的对子,该领的对子不敢领。
 *
 * 两张同点数落在**同一家**的概率(三家各 h 张、未见共 U 张):
 *     p = 3 · h(h−1) / (U(U−1))
 * 开局 h=25、U=83 → 0.26;收官 h=5、U=23 → 0.12。
 * 所谓「理论最大对子」正是这件事:它跟单张最大牌是两套账,而且随着这门越打越薄,
 * 剩下的同点两张越不可能还在一家手上。
 *
 * h 由 U 反推(未见 = 三家手牌 + 8 张底),庄家知道底牌时会略微低估 h,方向是保守的。 */
function pPairAbove(mem, suitEff, idx, trump){
  let U=0;
  for(const k in mem.unseen) U+=Math.max(0,mem.unseen[k]);
  const h=Math.max(1,(U-RULES.kittySize)/3);
  const pTogether=U>1?clamp(3*h*(h-1)/(U*(U-1)),0,1):0;
  let pNone=1;
  for(const k in mem.unseen){
    if(mem.unseen[k]<2) continue;
    const c=keyToCard(k);
    if(effSuit(c,trump)!==suitEff||ordIdx(c,trump)<=idx) continue;
    pNone*=1-pTogether;                 // 每个更高点数各自独立地「凑成对」
  }
  return 1-pNone;
}
// 该牌型是否已是本门在外最大(“钢板”)
function isBossPlay(cl, mem, trump){
  if(cl.type==='single') return cl.top>=maxUnseenIdx(mem,cl.suit,trump);
  if(!unseenPairAbove(mem,cl.suit,cl.top,trump)) return true;   // 严格意义上已无更大的对
  // 严格意义上还有,但可能根本凑不成对 —— 概率低于阈值就当钢板
  return pPairAbove(mem,cl.suit,cl.top,trump)<AIP.pairBossMaxP;
}

// 跟小:挑最小且无分的。两处修正 ——
// (a) 用 globalIdx 而非 ordIdx,低主牌不再被误判成废牌;
// (b) 加「控门溢价」:A/K 虽然不是分牌却是撒牌的本钱。手持 A,K,10 被对手领 A 压死时,
//     旧版会当成「A 最便宜」把 A 丢掉,新版会出 10、留 A+K 以后一起撒。
/* v0.5.8 ①：控门溢价**只对副牌成立**。
 *
 * 它按自然点数判 A/K/Q,而这个溢价的语义是「撒牌的本钱」—— 只在副花色里说得通。
 * 主牌也走同一条键,于是主♠打2 时的「便宜序」被彻底打乱:
 *
 *   主J 108 < 副常主 112 < 主Q 113 < 小王 114 < 大王 115 < 主K 130 < 主A 141
 *
 * 也就是 AI 认为**大小王比主K/主A 更便宜**、副常主比主Q 更便宜。实测断门毙牌:
 * 手持「主A+大王」出大王、「主K+小王」出小王、「主Q+副常主」出副常主。
 * 这一条同时是「毙牌消耗大牌」和「收官前保底手段就没了」两条反馈的根因 ——
 * 中盘每一次断门,AI 都在优先烧掉自己最后的护底牌。
 * 开关 AIP.trumpNoPremium=0 可退回旧行为做消融。 */
/* 主牌那一侧要的不是「A/K/Q 溢价」,而是**梯子顶端的控制溢价**。
 * globalIdx 只是序号:大小王只比主K 高 4~5 个序号,可它们的控制价值差着量级 ——
 * 这正是 trumpHold 当年从「绝对刻度」改成「相对刻度」的同一个道理。
 * 没有这一截,分牌那个 +8 就足以让 AI 拿小王去换一张主K。
 * 取值刻意小(≤14),只保证顶端四张不会被当成便宜牌,不干扰下面的正常序。
 * trumpTopPremium=0 即关闭。 */
const trumpTop=(c,trump)=>!AIP.trumpTopPremium?0
  :c.rank===16?14:c.rank===15?10
  :(c.rank===trump.rank?(c.suit===trump.suit?6:4):0);
const controlPremium=(c,trump)=>
  (AIP.trumpNoPremium&&trump&&effSuit(c,trump)==='T')?trumpTop(c,trump)
  :(c.rank===14?30:c.rank===13?12:c.rank===12?4:0);
/* v0.5.8 ⑨:必赢时「最省」的定义要反过来 —— 稳拿这一墩时,手上的主分牌该趁机兑现,
 * 留在手里迟早要出,拖到没牌权时更可能白送给对手。cashPointW 是「一张分值折合几级牌序」,
 * 取 0.8:trumpHoldTop 14 摊在约 12 级上 ≈ 1.2 分/级,10 分 ≈ 8 级。 */
const ptPenalty=(c,certain)=>certain&&AIP.cashPointW
  ? -cardPoints(c)*AIP.cashPointW      // 稳拿这墩:分越大越该现在出
  : (cardPoints(c)?8:0);               // 否则维持旧口径,一律回避分牌
const cheapSort=(cards,trump,certain)=>cards.slice().sort((a,b)=>
  (globalIdx(a,trump)+ptPenalty(a,certain)+controlPremium(a,trump))
 -(globalIdx(b,trump)+ptPenalty(b,certain)+controlPremium(b,trump)));
/* 贴分:先塞大分,同分值挑最小的牌;同样主牌垫后。
 * v0.5.8 ⑧(附带):旧版注释写着「同样主牌垫后」,但代码里主副之分只是**同分值时**的
 * 次序键 —— 分值优先级更高。于是断门贴分时,若手上唯一的分牌是主牌,它会把主牌贴出去
 * (正式版 400 局里 219 次)。主牌上的分要打个折再参与排序:副色的 5 应当排在主 5 前面,
 * 但主 10 仍然排在副色 5 前面。dumpTrumpDiscount=1 即退回旧行为。 */
const dumpPts=(c,trump)=>(AIP.flagFix&512&&trump&&c.rank===trump.rank)?0   // flagFix 512(bbf46a1e 第 2 墩:主 5 对、副 5 当分牌贴掉):级牌不当分牌贴
  :cardPoints(c)*(trump&&effSuit(c,trump)==='T'?AIP.dumpTrumpDiscount:1);
const dumpSort=(cards,trump)=>cards.slice().sort((a,b)=>
  (dumpPts(b,trump)-dumpPts(a,trump))||(globalIdx(a,trump)-globalIdx(b,trump)));
// 垫牌排序键:优先垫短门(造缺)、不拆对、不垫分、不垫A/K、绝不垫主。
// 键抽成独立函数,是因为多张垫/贴时要按「剩下的牌」一遍遍重算它(见 fillPick),
// 而「贴分」同分时也拿它当次序键。
const discardVal=(cards,trump)=>{
  const groups={};
  cards.forEach(c=>{const s=effSuit(c,trump);(groups[s]=groups[s]||[]).push(c);});
  return c=>{
    const s=effSuit(c,trump);
    // 主牌一律排最后:同样不是分牌时,将牌价值大概率高于任何副花色牌
    if(s==='T') return 500+ordIdx(c,trump)*4;
    const g=groups[s]||[c];
    const isPair=g.filter(x=>pairKey(x)===pairKey(c)).length>=2;
    return ordIdx(c,trump)+(cardPoints(c)?30:0)+(isPair?14:0)
          +controlPremium(c)+(g.length<=2?-5:0);
  };
};
const discardSort=(cards,trump)=>{
  const v=discardVal(cards,trump);
  return cards.slice().sort((a,b)=>v(a)-v(b));
};
/* 断门(或不足)时要垫/贴出去的那 k 张 —— **逐张贪心,每取一张就重算排序键**。
 *
 * 报障:「跟一对牌、垫其他花色废牌时,AI 还在凑对子」。查下来 AI 没有任何凑对子的
 * 意图,是**一次排序取前 k 张**这个写法的副作用 —— 键是按整手牌算的,取走一张之后
 * 局面就变了,而排序看不见这件事:
 *   · 副牌的 ordIdx 只看点数,♠9 与 ♥9 的键**完全相同**、在结果里又紧挨着,
 *     于是成对被取走 —— 看着就是在凑对子(实测 150 局:同点不同花 7 次、真对子 8 次);
 *   · 拆了自家的对子还留个孤张(♠8♠8+♦8 里取走 ♠8+♦8,手上剩一张没用的 ♠8);
 *   · 两张分别丢在两门,哪一门也没短下去 —— 而「造缺」正是垫牌的第一条道理。
 * 逐张重算就同时治这三样:第二张时,被拆开的那张不再算「对子」(少 14 的罚分)、
 * 已经垫过的那门又短了一张(≤2 时拿到造缺的 −5),两者都自己升上来。
 * 真正的平局(两门都还长、点数又一样)再用一个 0.5 的次序 —— 键全是整数,
 * 它破得了平局却压不过任何真实差价:同分就接着垫已经开始垫的那门,别两门各丢一张。
 * 没有引入新的权重,改的只是「键该按哪一手牌算」。 */
const fillPick=(pool,k,trump,strat)=>{
  if(!AIP.discardGreedy)   // 消融:退回「一次排序取前 k 张」
    return (strat==='dump'?dumpSort(pool,trump):discardSort(pool,trump)).slice(0,k);
  const out=[], suits=new Set();
  let remain=pool.slice();
  while(out.length<k&&remain.length){
    const dv=discardVal(remain,trump);
    const key=c=>dv(c)-(suits.has(effSuit(c,trump))?0.5:0);
    // 贴分仍然是「先塞大分」,只是同分时改用垫牌的那把尺子定序(旧版是 globalIdx,
    // 它既不认对子也不认门长 —— 这一路才是拆对子的那一路)
    const cmp=strat==='dump'
      ? (a,b)=>(dumpPts(b,trump)-dumpPts(a,trump))||(key(a)-key(b))
      : (a,b)=>key(a)-key(b);
    const pick=remain.slice().sort(cmp)[0];
    out.push(pick); suits.add(effSuit(pick,trump));
    remain=remain.filter(c=>c.id!==pick.id);
  }
  return out;
};

// 构造性跟牌:满足全部义务,自由部分按策略挑。
// strat: cheap=跟小 / dump=贴分 / discard=垫牌(死保不出分、不出主)。seed 为预选结构。
function buildFollow(hand, lead, trump, strat, seed, certain){
  const n=lead.cards.length;
  const inSuit=hand.filter(c=>effSuit(c,trump)===lead.suit);
  const rest=hand.filter(c=>effSuit(c,trump)!==lead.suit);
  let chosen=(seed||[]).slice();
  const used=new Set(chosen.map(c=>c.id));
  const fillSort=strat==='dump'?dumpSort:strat==='discard'?discardSort
                :(cs,tr)=>cheapSort(cs,tr,certain);
  if(inSuit.length<=n){
    inSuit.forEach(c=>{ if(!used.has(c.id)){chosen.push(c);used.add(c.id);} });
    // 垫牌讲究:造缺不拆对 —— 多张时逐张贪心(见 fillPick),不是一次排序取前几张
    for(const c of fillPick(rest.filter(c=>!used.has(c.id)),n-chosen.length,trump,
                            strat==='dump'?'dump':'discard')){
      chosen.push(c); used.add(c.id);
    }
  }else{
    const comps=decompose(inSuit,trump);
    if(RULES.strictTractorFollow && lead.type==='tractor' && !chosen.length){
      const full=comps.find(c=>c.type==='tractor'&&c.len>=lead.len);
      if(full) full.cards.slice(0,lead.len*2).forEach(c=>{chosen.push(c);used.add(c.id);});
      else if(RULES.partialTractorFollow){
        const part=comps.filter(c=>c.type==='tractor').sort((a,b)=>b.len-a.len)[0];
        if(part) part.cards.forEach(c=>{chosen.push(c);used.add(c.id);});
      }
    }
    const targetPairs=Math.min(pairsInLead(lead),countPairsIn(inSuit));
    let have=Math.floor(chosen.length/2);
    if(targetPairs>have){
      const units=[];
      comps.forEach(c=>{
        if(c.type==='pair') units.push(c.cards);
        if(c.type==='tractor') for(let i=0;i<c.len;i++) units.push(c.cards.slice(i*2,i*2+2));
      });
      const uval=u=>(strat==='dump'||(certain&&strat==='cheap'&&AIP.cashPointW))
        ? -countPoints(u)*10+globalIdx(u[0],trump)      // 稳拿这墩时,成对的分也该趁机兑现
        : globalIdx(u[0],trump)+(countPoints(u)?(strat==='discard'?40:16):0);
      units.sort((a,b)=>uval(a)-uval(b));
      for(const u of units){
        if(have>=targetPairs||chosen.length+2>n) break;
        if(u.some(c=>used.has(c.id))) continue;
        u.forEach(c=>{chosen.push(c);used.add(c.id);}); have++;
      }
    }
    for(const c of fillSort(inSuit.filter(c=>!used.has(c.id)),trump)){
      if(chosen.length>=n) break;
      chosen.push(c); used.add(c.id);
    }
  }
  return isLegalFollow(hand,lead,chosen,trump)?chosen:null;
}

// 当前墩暂时的赢家
function currentWinner(plays, trump){
  const lead=classify(plays[0].cards,trump);
  let win=0,best=lead;
  for(let i=1;i<plays.length;i++){
    const cl=classify(plays[i].cards,trump);
    if(!cl||!structMatches(cl,lead)) continue;
    if(cl.suit===best.suit){ if(cl.top>best.top){win=i;best=cl;} }
    else if(cl.suit==='T'){ win=i;best=cl; }
  }
  return {seat:plays[win].seat, cl:best};
}

// 甩牌被同张数将牌整体压制:结构要对上(甩几个组件就得拿几个同型的主牌组件)。
// 引擎的 resolveTrick/structMatches 一直支持这么打,只是旧版 AI 从不生成这个候选,
// 于是甩牌抢分几乎无人拦得住 —— 这是单点损失最大的一个漏洞。
function ruffThrow(hand, lead, trump, certain){
  const trumps=hand.filter(c=>effSuit(c,trump)==='T');
  if(trumps.length<lead.cards.length) return null;
  const need=lead.comps.slice().sort((a,b)=>(b.len||1)-(a.len||1));  // 先满足最难凑的
  const pool=decompose(trumps,trump);
  const used=new Set(); const pick=[];
  for(const comp of need){
    let got=null;
    if(comp.type==='tractor'){
      const t=pool.filter(c=>c.type==='tractor'&&c.len>=comp.len&&!c.cards.some(x=>used.has(x.id)))
                  .sort((a,b)=>a.top-b.top)[0];
      if(t) got=t.cards.slice((t.len-comp.len)*2);
    }else if(comp.type==='pair'){
      const units=[];
      pool.forEach(c=>{
        if(c.type==='pair') units.push(c.cards);
        if(c.type==='tractor') for(let i=0;i<c.len;i++) units.push(c.cards.slice(i*2,i*2+2));
      });
      got=units.filter(u=>!u.some(x=>used.has(x.id)))
               .sort((a,b)=>ordIdx(a[0],trump)-ordIdx(b[0],trump))[0]||null;
    }else{
      const c=cheapSort(trumps.filter(x=>!used.has(x.id)),trump,certain)[0];
      if(c) got=[c];
    }
    if(!got) return null;
    got.forEach(c=>used.add(c.id)); pick.push(...got);
  }
  if(pick.length!==lead.cards.length) return null;
  const cl=classify(pick,trump);
  if(!cl||!structMatches(cl,lead)) return null;
  return isLegalFollow(hand,lead,pick,trump)?pick:null;
}

/* 「盖住末家分牌」的吃法(v4.1)。
 *
 * `minWinFollow` 给的是**最省的吃法** —— 压过当前最大就收手。对第三家(领出者的对家)
 * 来说这常常不够:压过当前最大 ≠ 压过末家可能掏出的那张分牌。
 * 实战里第三家的职责之一,就是**无论如何别让末家用一张 10 / K 直接把这墩连分带走**:
 * 外面还有 K,就得打 A 以上;外面只剩 10,打 J 以上就够。
 *
 * v3/v4.0 从来不生成这个候选 —— 于是「压过了、但压得不够高」是一个 AI 根本没法表达的选择。
 * 实测 200 局:第三家有 209 次机会该盖没盖,其中 119 次没盖,12 次被末家用分牌拿走,
 * 送出去 160 分。数字看着不大,但那是 AI 打 AI —— 双方都不掏那张 K,错误互相抵消了;
 * 对面换成会打的人,这个漏洞的代价要高得多。
 */
function blockWinFollow(hand, lead, trump, curBest, mem, certain){
  if(lead.type!=='single'||curBest.suit!==lead.suit) return null;
  const inSuit=hand.filter(c=>effSuit(c,trump)===lead.suit);
  if(!inSuit.length) return null;
  let topPt=-1;                                   // 在外这门最大的那张分牌
  for(const k in mem.unseen){
    const n=mem.unseen[k]; if(n<=0) continue;
    const c=keyToCard(k);
    if(effSuit(c,trump)!==lead.suit||!cardPoints(c)) continue;
    topPt=Math.max(topPt,ordIdx(c,trump));
  }
  if(topPt<=curBest.top) return null;             // 在外没有能翻盘的分牌,最省的吃法就够了
  const c=cheapSort(inSuit.filter(x=>ordIdx(x,trump)>topPt),trump,certain)[0];
  if(!c) return null;                             // 盖不住
  return buildFollow(hand,lead,trump,'cheap',[c],certain);
}

/* 「他肯为这一墩花到多大的主」(v0.7.3)。
 *
 * v0.7.1 的门槛问错了问题:它问「他**有没有**更大的主」,于是断门那家主牌密度高,
 * 能过门槛的只剩大小王 —— 插桩 300 局,选中「毙高一档」178 次里 85% 打的是王,
 * 而其中 78% 的墩台面是 0 分。掏一张王去赢一墩空气,自然是 −0.92 分/局。
 *
 * 该问的是他**肯不肯**花:他手上那张大牌,是一笔要跟当前这一墩比价的资产。
 *
 *     他的收益 = 这一墩的分 × 阶梯权重 + 拿到牌权的那一小截
 *     他的代价 = 那张主留着的期权价值 = trumpHold × phaseK + (若它是全场最大)收官护底
 *
 * 这两条我们本来就会算,只是一直只对自己算。反过来量他,三种实战情景自动分开:
 *   · 他出级数牌、上面还有王 —— 级数牌不是全场最大,没有护底那一截,代价小,
 *     台面有分他就肯花 → 我毙不安全,除非我能盖过级数牌。
 *   · 他只剩一张主级数牌、没有王,抢底本就无望 —— 同样代价小,10 分他就换。
 *   · 他只剩一张大王,又在收官视野里、底里有分 —— 护底那一截很重,
 *     代价远超台面这 10 分,他不会为这墩花大王 → 我用主A 毙就够了。
 * 「大牌」按实战口径取级数牌向上,低于这一档的主本来就没有比价问题。
 *
 * 还没做的一截:我逼他花掉一张更大的牌,本身有**消耗**收益(他的保底手少一个),
 * 这笔复合收益现在没记 —— 记它需要跨墩推演,见 DESIGN.md §8。
 */
function oppSpendCeil(X, handLen){
  const trump=X.trump, mem=X.mem;
  if(!mem||!mem.unseen) return 99;
  const gain=X.ptsTable*(X.pw||1)*AIP.oppSpendGain+AIP.oppSpendTempo;
  const hz=endHorizonOf(X);
  const inEnd=handLen<=hz;
  // 这里估的是**对手**肯不肯花 —— 用对手眼里的底分,不能用帮家自己打过折的那份
  const kp=inEnd?(AIP.stakeHold&&seatRole(X)==='partner'?kittyPointsEstRaw(X):kittyPts(X)):0;
  const near=inEnd?Math.pow(Math.max(0,1-(handLen-1)/Math.max(1,hz)),AIP.endNearGamma||1):0;
  const guard=kp*kittyMultOf(X)*near*AIP.endKittyWeight;
  const ph=phaseK(X);
  let ceil=-1;
  for(const k in mem.unseen){
    if(mem.unseen[k]<=0) continue;
    const c=keyToCard(k);
    if(effSuit(c,trump)!=='T') continue;
    const idx=ordIdx(c,trump);
    let cost=trumpHold(c,X)*ph;
    // 它是不是「全场最大」——是的话,它同时是他的保底手,代价要加上护底那一截
    if(unseenBeats(mem,{suit:'T',top:idx,type:'single'},trump).higher===0) cost+=guard;
    if(cost<=gain) ceil=Math.max(ceil,idx);
  }
  return ceil;
}

/* 毙得**够高** —— blockWinFollow 的毙牌版(v0.7.1)。
 *
 * blockWinFollow 只管同门(`curBest.suit!==lead.suit` 直接返回 null),毙牌那一侧一直没有
 * 对应的候选:断门毙牌只生成 `minWinFollow`,也就是**刚好压过当前最大的那张主**。
 * 于是「已知下一家也断门」时,AI 拿一张小主毙上去,被他一张大主原样端走 ——
 * 需求列表那条「已知下一家断门,仍用小主毙牌,被压过」不是打分标定的问题,
 * 是这个选项**压根不在候选集里**,概率再准也选不出来。
 *
 * 实测(正式版 150 局):断门毙牌 1324 次,其中 123 次被事先已知断门的对手盖毙,
 * 而我手上本来就有更大的主 —— 白送 1055 分。
 *
 * 门槛是两条约束里松的那一条(v0.7.3):
 *   ① **他有没有**:次序统计量 —— 在外 m 张主、他约摸摸到 k 张,他手上最大那张的
 *      期望位次是从大到小第 `m/(k+1)` 张。(用「在外最大的主」当门槛是错的:
 *      那等于要求我握大王,实测生成 0 次。)
 *   ② **他肯不肯**:oppSpendCeil —— 他愿意为这一墩付出的最大代价。
 * 取两者的**小**者:他既拿不出、也不肯拿的那条线,我毙过去就安全了。
 * 只有 ② 才让中间那一档(主K/主A)有机会出线 —— 空气墩上 ② 会低到 −1,
 * 于是整条规则在空气墩上自动噤声,这正是 v0.7.1 那版 −0.92 的病根。
 *
 * 若最省的毙法本来就压过门槛 → 返回 null(不需要多花牌)。
 * 毙不到门槛之上也返回 null(那时该考虑的是别毙,交给打分)。 */
function ruffGuardFollow(hand, lead, trump, curBest, mem, certain, share, ceil){
  if(lead.suit==='T'||lead.type!=='single') return null;
  const tr=hand.filter(c=>effSuit(c,trump)==='T');
  if(!tr.length) return null;
  if(hand.some(c=>effSuit(c,trump)===lead.suit)) return null;   // 没断门,轮不到毙
  const out=[];                                   // 在外的主,按牌序从大到小
  for(const k in mem.unseen){
    const n=mem.unseen[k]; if(n<=0) continue;
    const c=keyToCard(k);
    if(effSuit(c,trump)!=='T') continue;
    for(let i=0;i<n;i++) out.push(ordIdx(c,trump));
  }
  if(!out.length) return null;
  out.sort((a,b)=>b-a);
  const k=Math.max(1,share||1);
  const idx=Math.min(out.length-1,Math.max(0,Math.floor(out.length/(k+1))-1));
  const hasT=out[idx];                            // ① 他手上最大那张主的期望
  const topT=Math.min(hasT,ceil===undefined?hasT:ceil);   // ② 他肯花到哪
  if(topT<=curBest.top) return null;              // 最省的毙法本来就压过门槛了
  const c=cheapSort(tr.filter(x=>ordIdx(x,trump)>topT),trump,certain)[0];
  if(!c) return null;
  return buildFollow(hand,lead,trump,'cheap',[c],certain);
}

// 最省的吃法(本门压过,或断门时用主敲脱);吃不动返回 null
/* v0.5.8 ⑨:certain = 「这一手打出去必定拿下这墩」(目前只在末家成立)。
 * 稳拿的时候,「最省的吃法」不该是最小的那张,而是**手上最实惠的那张** ——
 * 主牌里的 5/10/K 现在兑现就是本队的分,留在手里迟早要出,
 * 拖到没牌权时更可能白送给对手。实测旧版:末家断门毙牌,
 * 手持「主7/主10/主K」出主7、手持「主10/主J」出主J,10 分白白留在手里。 */
function minWinFollow(hand, lead, trump, curBest, certain){
  if(lead.type==='throw'){
    // 只有当前还没被主牌压过时才轮得到我毙
    return curBest&&curBest.suit==='T' ? null : ruffThrow(hand,lead,trump,certain);
  }
  const n=lead.cards.length;
  const inSuit=hand.filter(c=>effSuit(c,trump)===lead.suit);
  const pairUnitsOf=cards=>{
    const us=[];
    decompose(cards,trump).forEach(c=>{
      if(c.type==='pair') us.push(c.cards);
      if(c.type==='tractor') for(let i=0;i<c.len;i++) us.push(c.cards.slice(i*2,i*2+2));
    });
    return us;
  };
  let seed=null;
  if(inSuit.length>=n){
    if(curBest.suit!==lead.suit) return null;   // 已被主吃,本门压不了
    if(lead.type==='single'){
      const c=cheapSort(inSuit.filter(x=>ordIdx(x,trump)>curBest.top),trump,certain)[0];
      if(c) seed=[c];
    }else if(lead.type==='pair'){
      seed=pairUnitsOf(inSuit).filter(u=>ordIdx(u[0],trump)>curBest.top)
        .sort((a,b)=>ordIdx(a[0],trump)-ordIdx(b[0],trump))[0]||null;
    }else{
      const tr=decompose(inSuit,trump)
        .filter(c=>c.type==='tractor'&&c.len>=lead.len&&c.top>curBest.top)
        .sort((a,b)=>a.top-b.top)[0];
      if(tr) seed=tr.cards.slice((tr.len-lead.len)*2);
    }
  }else if(inSuit.length===0 && lead.suit!=='T'){
    const trumps=hand.filter(c=>effSuit(c,trump)==='T');
    if(trumps.length<n) return null;
    const mustBeat=curBest.suit==='T'?curBest.top:-1;
    if(lead.type==='single'){
      const c=cheapSort(trumps.filter(x=>ordIdx(x,trump)>mustBeat),trump,certain)[0];
      if(c) seed=[c];
    }else if(lead.type==='pair'){
      seed=pairUnitsOf(trumps).filter(u=>ordIdx(u[0],trump)>mustBeat)
        .sort((a,b)=>ordIdx(a[0],trump)-ordIdx(b[0],trump))[0]||null;
    }else{
      const tr=decompose(trumps,trump)
        .filter(c=>c.type==='tractor'&&c.len>=lead.len&&c.top>mustBeat)
        .sort((a,b)=>a.top-b.top)[0];
      if(tr) seed=tr.cards.slice((tr.len-lead.len)*2);
    }
  }
  if(!seed) return null;
  return buildFollow(hand,lead,trump,'cheap',seed,certain);
}

/* ============================================================
 * 阶段三:出牌评分(v3)—— 从「能不能赢这墩」改成「这一墩净赚多少分」
 *
 *   Score(x) = k_cat · [ pWin·Gain − (1−pWin)·Loss ] − Future(x)
 *
 * pWin   本队最终赢下这墩的概率
 * Gain   赢下时到手的分 = 台面分 + 我出的分 + 后手预期加分
 * Loss   输掉时送出的分(同上口径)
 * Future 这手牌留到以后的期望收益(机会成本)—— 直出王对之所以是坏棋,
 *        就是因为它的 Future 极高而当墩 Gain 往往只有 0
 * ============================================================ */

// 局面阶段:开局大牌该留、收官大牌该兑现
function phaseOf(handLen){ return handLen>=17?'open':handLen>=8?'mid':'end'; }
const PHASE_K={open:1.0, mid:0.7, end:0.15};

// 某门在外还剩多少分(用于估计一张 A/K 未来还能捞多少)
function unseenPointsIn(mem, suitEff, trump){
  let p=0;
  for(const k in mem.unseen){
    if(mem.unseen[k]<=0) continue;
    const c=keyToCard(k);
    if(effSuit(c,trump)!==suitEff) continue;
    p+=cardPoints(c)*mem.unseen[k];
  }
  return p;
}

/* ---- 底牌估分与最后一墩 ----
 * 底牌分数由赢下最后一墩的一方以 分值×最后墩张数×2 拿走,所以临近收官时
 * 最后一墩的价值可能远超一张牌的常规价值 —— 而 PHASE_K.end 是个固定折扣,
 * 偏偏在这时候把留牌价值抹平了。
 * 庄家直接知道底牌;闲家可以倒推:未见牌 = 三家手牌 + 8 张底,
 * 于是底牌里的分 ≈ 未见分 × 8/(3k+8),k 为各家剩余张数。牌越少这个估计越准。
 */
function kittyPointsEst(X){
  if(X.buriedKnown&&X.buriedKnown.length) return countPoints(X.buriedKnown);
  // stakeHold:帮家看不到底,也不该替庄家守底 —— 保底是庄家自知的责任(见 AIP.stakeHold)
  const est=kittyPointsEstRaw(X);
  return AIP.stakeHold&&seatRole(X)==='partner'?est*AIP.partnerKittyK:est;
}
/* 座次角色:'decl' 庄家本人 / 'partner' 帮家 / 'opp' 闲家 / null 不知道 */
function seatRole(X){
  if(X.declSeat===undefined||X.declSeat===null||X.declSeat<0||X.seat===undefined) return null;
  return X.seat===X.declSeat?'decl':X.seat%2===X.declSeat%2?'partner':'opp';
}
/* 末墩的利害(stakeHold):这份手牌里「全场最大」的主牌,有多少价值来自守 / 抢最后一墩。
 * 0 = 底里没分(或帮家)→ 只剩盘中控制那一份;1 = 底分翻倍够大、值得整局留手。 */
function stakeFactor(X){
  if(X._sf!==undefined) return X._sf;
  const kp=kittyPts(X);
  return X._sf=clamp(kp*2/AIP.stakeRef,0,AIP.stakeCap);
}
function kittyPointsEstRaw(X){
  // v4:闲家的倒推不该是「未见分均匀摊到 8 张底」—— 那等于假设庄家随机埋底。
  // 庄家的埋牌行为本身就是信息:他**绝不埋主**(faceValue 里 buryTrumpBlock=400),
  // 所以底牌只可能来自副牌,在外的主牌要从分母里剔掉,否则系统性低估底分;
  // 他又**倾向不埋分**(PointΔ 多数为负),所以分的密度还要往下打一折。
  let unseenPts=0, unseenCnt=0;
  for(const k in X.mem.unseen){
    const n=X.mem.unseen[k]; if(n<=0) continue;
    const c=keyToCard(k);
    if(effSuit(c,X.trump)==='T') continue;
    unseenCnt+=n; unseenPts+=cardPoints(c)*n;
  }
  if(unseenCnt<=0) return 0;
  return unseenPts*Math.min(1,RULES.kittySize/unseenCnt)*AIP.kittyPointBias;
}

/* ---- 底分驱动的收官口径(v4)----
 * v3 把收官写成常数 PHASE_K.end = 0.15,偏偏在底牌翻倍最该被在意的时候,
 * 把留手价值几乎抹平了;补丁那条 flat 项的触发条件又是「end 阶段 且 剩 ≤4 张 且 这手是钢板」
 * 三条同时成立 —— 等到那时候,该留的控制牌早就打光了。
 * 实测(200 局自对弈):庄家 39% 的局丢掉最后一墩,平均埋底 11.6 分,
 * 每局白送闲家 9.3 分(已含 ×2)—— 比 v3.1 相对 v3.0 的全部收益还大。
 * 所以「收官从第几张牌算起」和「收官该留多少手」都应该由**底分**决定,而不是常数。
 */
function kittyPts(X){ return X._kp!==undefined?X._kp:(X._kp=kittyPointsEst(X)); }

/* 抠底倍数(v0.6.0)—— 以前是常数 2,现在按**最后一墩会出几张**估。
 *
 * 引擎的口径是 `RULES.kittyMultiplier = 2 × 最后一墩每人出牌数`:单张 ×2、对子 ×4、
 * 拖拉机 ×8。AI 侧一直写死 `AIP.kittyMult = 2`,也就是永远假设最后一墩是单张。
 * 实测 12.0% 的局最后一墩不是单张 —— 但更要紧的是,**这件事是可控的**:
 * 谁赢下倒数第二墩,谁就决定最后一墩出几张。手上留一个钢板**对子**去守最后一墩,
 * 抠底就从 ×2 变 ×4;旧口径里「留一对」和「留一张」拿到的护底价值完全相同,
 * AI 因此从来不会为了翻倍去保一对。
 *
 * 估法:看 reserveUnit(最可能撑到最后一墩的那一手)的张数 —— 它就是我打算用来
 * 守最后一墩的牌。手牌不够长时封回去(剩 1 张不可能出一对)。
 * 对手赢下最后一墩时倍数由**他**决定,这里估不了,退回 2 是保守的。
 */
function kittyMultOf(X){
  if(!AIP.kittyMultDyn) return AIP.kittyMult;
  if(X._km!==undefined) return X._km;
  const ru=X.hand&&X.hand.length?reserveUnit(X):null;
  const size=ru?Math.min(ru.size,X.hand.length):1;
  return X._km=2*clamp(size,1,AIP.kittyMultMaxSize);
}
/* ---- 守底计划(guardPlan,产品方 2026-09-26)----
 * 「标记 n 手作为守底的牌,推断守底概率;低则不埋分、不守底;能守住则尽量不在之前阶段打出标记过的牌。」
 * audit-guard(1200 副,埋底 ≥15 分的局):守住 73%;丢底局剩 5 张时庄家平均只有 0.24 张钢板主
 * (守住的局 1.23 张),钢板主主要是**中盘自己领出去的**(单领大王「主牌不占优」、钓主清场)。
 * 旧的护底项只在收官视野(≈剩 11 张)内生效,之前一张王只按 trumpHold 计价,跟底里有多少分无关。
 *
 * 守住概率 P 由庄家看得到的四个量给出(系数由 test/fit-guard.js 在自对弈里拟合,见 AIP.guardW):
 *   b = 手里的钢板主张数(在外已无更大)、t = 手里主牌张数、U = 在外主牌张数、n = 手里张数。
 * 打出一手牌的守底代价 = 底分 × 倍数 × [P(现在的手) − P(打掉这手之后)] —— 钢板主一出 P 掉得多,
 * 小牌出掉 P 不变、代价为 0。这就是「标记」:不是规则,是边际概率。 */
function guardFeat(hand, mem, trump){
  let t=0,b=0,U=0;
  for(const k in mem.unseen){ const n=mem.unseen[k]; if(n<=0) continue;
    if(effSuit(keyToCard(k),trump)==='T') U+=n; }
  for(const c of hand){ if(effSuit(c,trump)!=='T') continue; t++;
    if(unseenBeats(mem,{suit:'T',top:ordIdx(c,trump),type:'single'},trump).higher===0) b++; }
  return {n:hand.length,t,b,U,j:hand.filter(c=>c.suit==='X').length};
}
/* guardJoker(2026-09-29):再加「手里的王」两项 [min(j,1), min(j,2)](fit-guard.js FEAT=3)。
 * 拟合里王在「钢板主」之外还有额外的解释力 —— 庄家握两张王 +1.2(对数几率)、一张 +0.3;闲家两张 +0.64、一张 +0.20。
 * 旧式子里 b 在 1 张封顶:手里两张钢板时打掉一张几乎不花钱,王就这么在中盘被一张张打掉。 */
function logitP(w,f){
  let z=w[0]+w[1]*Math.min(f.b,1)+w[2]*Math.min(f.b,3)+w[3]*f.t+w[4]*f.U+w[5]*f.n+w[6]*Math.min(f.b,1)*f.t;
  if(w.length>=9) z+=w[7]*Math.min(f.j||0,1)+w[8]*Math.min(f.j||0,2);
  return 1/(1+Math.exp(-z));
}
function guardP(f){ return logitP(AIP.guardJoker?AIP.guardWJ:AIP.guardW,f); }
/* digPlan(2026-09-29,产品方:「王留到最后、末墩靠王或主级牌守」)—— 闲家这一侧的同一件事。
 * audit-lasttrick(400 副):最后 3 墩之前出掉的王里,闲家「能吃住,争这墩」跟主墩用王 0.67 次/局、单领王 0.38 次/局,
 * 是最大的一块;末墩 31% 是副级数牌赢的。闲家以前没有任何「抢末墩」的留手代价 —— 收官视野(≈剩 8~10 张)之前一张王出掉不花钱。
 * 抠底概率 P 用 fit-guard.js ROLE=opp 拟合(AIP.digW,同一组特征),代价 = 底分估计 × 倍数 × [P(现在) − P(打掉这手后)] × digPlan。
 * 帮家不算(产品方:帮家不替庄家守底,中盘用王 / 级牌帮牌权过渡)。 */
function digCost(X, cards){
  if(!AIP.digPlan||seatRole(X)!=='opp'||!X.hand||!X.mem) return 0;
  const kp=kittyPts(X); if(kp<=0) return 0;
  const drop=new Set(cards.map(c=>c.id));
  const f0=guardFeat(X.hand,X.mem,X.trump), f1=guardFeat(X.hand.filter(c=>!drop.has(c.id)),X.mem,X.trump);
  const w=AIP.guardJoker?AIP.digWJ:AIP.digW;
  return kp*kittyMultOf(X)*Math.max(0,logitP(w,f0)-logitP(w,f1))*AIP.digPlan;
}
function guardCost(X, cards){
  if(AIP.digPlan&&seatRole(X)==='opp') return digCost(X,cards);
  if(!AIP.guardPlan||seatRole(X)!=='decl'||!X.hand||!X.mem) return 0;
  const kp=kittyPts(X); if(kp<=0) return 0;
  const drop=new Set(cards.map(c=>c.id));
  const f0=guardFeat(X.hand,X.mem,X.trump);
  let f1=guardFeat(X.hand.filter(c=>!drop.has(c.id)),X.mem,X.trump);
  /* guardBossOnly:只对**钢板主**收守底代价。guardPlan=1 整局 −0.15 ±0.14 分/局 —— 拟合里
   * 「每少一张主守住率降一点」(t 的系数)多半是相关不是因果(主多的手本来就强),
   * 按它给每一张主都收代价,庄家连正常毙牌拿分都犹豫。钢板主那一项的因果是清楚的。 */
  if(AIP.guardBossOnly) f1={...f0,b:f1.b,j:f1.j};
  return kp*kittyMultOf(X)*Math.max(0,guardP(f0)-guardP(f1))*AIP.guardPlan;
}

// 底分越大,「最后一墩争夺」越该提前开始规划
function endHorizonOf(X){
  return clamp(AIP.endHorizon+kittyPts(X)*AIP.endHorizonPerPt,AIP.endHorizon,AIP.endHorizonMax);
}
// 收官的留手折扣:底分 0 → 0.15(该兑现就兑现);底分 20 → ≈1.05(比中盘更该留控制牌)
function phaseK(X){
  if(X.phase!=='end') return PHASE_K[X.phase];
  return clamp(PHASE_K.end+kittyPts(X)*AIP.endPhaseKPerPt,PHASE_K.end,AIP.endPhaseKCap);
}

/* 一张主牌的留手价值(v4)。
 * v3 写的是 `2.5 + ordIdx × 0.5`(级牌固定 7、单王固定 8/6)—— 按**牌面序号**线性give。
 * 问题是 ordIdx 是绝对刻度:一对主 A(ordIdx≈24)算出来 14.5、王对 18,
 * 「全场第三大的主」和「全场第十大的主」在这条线性式子里差得很近。
 * 于是 AI 会为了护住王对,先把主 A、主 K 撒光,再在没牌权时被迫打王对 ——
 * 「过早打大王对、把自己消耗完」有一半根源在这里。
 * 正确的刻度是**相对刻度**:在外还有几张压得住它。全场最大的那张,不管它 ordIdx 多少,
 * 留手价值都该顶格;在外还有一半主牌压得住它,价值就该腰斩。
 */
function trumpHold(c, X){
  const {mem,trump}=X;
  if(!mem||!mem.unseen) return AIP.trumpHoldBase;
  const idx=ordIdx(c,trump);
  let higher=0,total=0;
  for(const k in mem.unseen){
    const n=mem.unseen[k]; if(n<=0) continue;
    const u=keyToCard(k);
    if(effSuit(u,trump)!=='T') continue;
    total+=n;
    if(ordIdx(u,trump)>idx) higher+=n;
  }
  const rel=1-(total>0?higher/total:0);
  if(!AIP.stakeHold) return AIP.trumpHoldBase+AIP.trumpHoldTop*rel;
  /* stakeHold(产品方,2026-09-25):「在外已无更大」的溢价不是常数 —— 它一半是**盘中控制**
   * (钓主后接权、打队友断门再交回牌权),一半是**最后一墩**(底分 × 倍数)。
   * 庄家底里 0 分、或者坐帮家(保底是庄家的事),末墩那一半就不该收;大王、级牌放到盘中去抢权。 */
  const sf=stakeFactor(X);
  return AIP.trumpHoldBase+AIP.trumpHoldTop*rel*(AIP.holdCtrlShare+(1-AIP.holdCtrlShare)*sf);
}

// 机会成本:这手牌留着以后打的期望价值(折算成分)
function futureValue(cards, X){
  const trump=X.trump, ph=phaseK(X);
  let v=0, flat=0;        // flat 部分不随 phase 折算
  // 收官:留住最大的一手 = 守住(或抢下)翻倍的底分。
  // 这一项恰恰只在收官视野内成立,所以不能再乘 phaseK 那个衰减系数。
  const hz=endHorizonOf(X);
  // guardReplace:庄家本人改用 guardCost(全程、按边际守住概率),旧的收官视野护底项不再重复计
  const guardOwn=AIP.guardPlan&&AIP.guardReplace&&seatRole(X)==='decl';
  if(X.hand&&X.hand.length<=hz&&!guardOwn){
    const kp=kittyPts(X);
    // 「保底手」只需要一手 —— 手上三个钢板单元,留一个守最后一墩就够,
    // 另外两个该在收官前兑现掉。v3 把这份护底价值发给**每一个**钢板单元,
    // 于是它们互相锁死,谁也不肯先出,最后被对手用小牌一张张耗光。
    const ru=kp>0?reserveUnit(X):null;
    if(ru&&cards.some(c=>ru.ids.has(c.id))){
      /* 代价是**边际**的,不是全额的。
       * 手上如果还有第二手钢板,打掉大王还剩小王,护底能力并没有归零 ——
       * 旧版按「失去全部护底能力」计价,于是两手钢板互相把对方钉死,
       * 谁都不肯先出,连拦一个带分的将牌墩都不肯。
       * 再乘上 reserveHold:这手到底能不能撑到最后一墩本来就是个概率,
       * 它算出来了(reserveUnit 就是按它排序的),却一直没乘进价值里 ——
       * 副牌单张护底和大王护底拿的是同一份加值,显然不对。 */
      /* 越接近最后一墩,这一手「全场最大」越等价于底牌那笔翻倍的分。
       *
       * v4.4 修的是**曲线**,不是权重。原来 near 是线性的
       * `1-(len-1)/hz`,在收官视野的入口几乎等于 0,只有到最后一两墩才接近 1 ——
       * 也就是「该开始留手的时候一分不给,留不留已成定局的时候才给满」。
       * v0.5.1 我把权重从 0.55 抬到 5.0 去补这条曲线,补出了一个量纲错误:
       * 底估 16 分时 flat = 16×2×0.85×5 ≈ 136,而整个打分器的典型量级是个位数 ——
       * 它不再是权重,是一条硬约束,收官阶段这张牌的任何用途都被一票否决,
       * 包括拦住末家把一个将牌墩连分带牌权拿走(将牌门有 50 分,人均 12.5)。
       *
       * 现在两条都摆正:
       *   · 曲线用 gamma<1 的幂,视野一进入就给到大半,而不是到最后才给;
       *   · 天花板锁在**它保护的那笔分**上 —— 守最后一墩这个期权,
       *     再值钱也不可能超过底牌那笔翻倍的分本身。 */
      /* v0.5.8 ①③ —— 这一项旧版是一条**阶跃函数**,同一个数值制造了两条方向相反的反馈。
       *
       * 实测(底分≈13)一张大王的 futureValue 随剩余张数:
       *     剩12/9/7 张 → 11.5(护底 0)   ← 前 19 墩护底价值恒为零
       *     剩 6 张 → 34.9(护底 24.1)    ← 视野一开就是断崖
       *     剩 3 张 → 97.7   剩 1 张 → 139.0
       * 而它保护的那笔分只有 kp×kittyMult = 26.6 —— 峰值是被保护对象的 5 倍,
       * 整个打分器的典型量级却是个位数到二十几。于是:
       *   · 中盘一分不给 → 「底里超过10分却提前没了保底手段」(反馈①);
       *     叠上 controlPremium 那个 bug(大小王被当便宜主牌先烧),保底牌中盘就没了。
       *   · 收官一票否决 → 「断门有分却不毙」(反馈③):实测收官 5 张、对手♦K(10分)
       *     暂大、我♦断门手持大王,AI 选择不毙(毙 −35.2 vs 跟小 −3.1)。
       *
       * near 上面那段注释说 v4.4 已经改成「gamma<1 的幂 + 天花板锁在它保护的那笔分上」——
       * 代码里两条都没有,正式版 v0.5.2 也一样(合并时丢了,或者方案没落地)。现在补上:
       *   ① 凹曲线:视野一进入就给到大半,而不是到最后一两墩才给满;
       *   ② 封顶在 kp×kittyMult:守最后一墩这个期权,再值钱也不可能超过它保护的那笔分;
       *   ③ 视野前移:endHorizon 5 + 每分 0.25 张(旧:4 + 1/6),底分 13 时从 8 张起算,
       *      刚好接上中盘尾段,消掉 0→24 那个断崖;
       *   ④ reserveMarginal 加下限:旧版 `v *= max(0, p(最好) − p(次好))`,
       *      手上有大王(0.95)和小王对(0.90)时这个系数是 **0.05**,护底直接归零、
       *      两手全被兑现掉 —— 「别让两手钢板互相钉死」的动机对,实现却让**牌越好护底越弱**。
       *      现在下限锁在 reserveFloor:再有后备,也总得有一手真的留到最后。
       * 全部可退回:endNearGamma=1 / endKittyCap=0 / reserveFloor=0。 */
      const raw=Math.max(0,1-(X.hand.length-1)/Math.max(1,hz));
      const near=AIP.endNearGamma&&AIP.endNearGamma!==1?Math.pow(raw,AIP.endNearGamma):raw;
      const km=kittyMultOf(X);                          // v0.6.0:按最后一墩会出几张估,不再是常数 2
      let v=AIP.endKittyCap>0
        ? kp*km*AIP.endKittyCap*near                     // 曲线决定爬多快,天花板锁在 stake
        : kp*km*near*AIP.endKittyWeight;                 // 旧口径:无封顶
      if(AIP.reserveMarginal){
        const gone=new Set(cards.map(c=>c.id));
        const fallback=bossUnits(X).filter(u=>![...u.ids].some(id=>gone.has(id)))
                      .map(u=>reserveHold(u,X)).sort((a,b)=>b-a)[0]||0;
        v*=Math.max(AIP.reserveFloor,reserveHold(ru,X)-fallback);
      }
      /* v0.6.0:护底项也要过阶梯权重。
       * `scorePlay` 是 `ev*(X.pw) + tempo − futureValue(...)` —— ev 乘了 pw、
       * futureValue 没乘,于是「拿下当前这一墩」和「留守最后一墩」这两只手臂
       * 用的是**两把不同的尺子**。它们比的是同一种东西(把局面推过哪条阶梯线),
       * 该用同一个权重。guardPw=0 退回旧行为。 */
      flat+=AIP.guardPw?v*(X.pw||1):v;
    }
  }
  const jokers=cards.filter(c=>c.suit==='X');
  const bj=jokers.filter(c=>c.rank===16).length, sj=jokers.filter(c=>c.rank===15).length;
  // 王对:全场最大的压制力,留到收官能护住翻倍的底。
  // v4 注意:每张王的「在外已无更大」价值已经由下面的 trumpHold 记过一遍了,
  // 这里**只记成对的额外溢价**(对子能压对子、能整体吃拖拉机),否则同一份价值算两遍 ——
  // 实测那样会让王对的 Future 膨胀到 60+,收官该兑现的时候也兑现不出来。
  // stakeHold:护底溢价只给庄家本人,按底分缩放(帮家不替庄家守底)
  const jpd=AIP.stakeHold?(seatRole(X)==='decl'?AIP.jokerPairDecl*Math.min(1,stakeFactor(X)):0)
                         :(X.isDecl?AIP.jokerPairDecl:0);
  if(bj>=2) v+=AIP.jokerPairHold+jpd;
  if(sj>=2) v+=(AIP.jokerPairHold+jpd)*0.7;
  /* 跟牌时把 pairUnit 那一对拆开的代价(默认 0,见 AIP.pairHold 那段的实测)。
   * 只在**跟牌**侧生效 —— 领出时牌型由我定,对子不会被迫拆散,那是笔记第 1 条
   * 「有牌权时领出保型」的另一半;只罚「恰好出了其中一张」,整对打出去不算拆。 */
  if(AIP.pairHold&&!X.leading&&X.hand&&X.trPlayed!==undefined
     &&X.trPlayed<=AIP.pairHoldMaxTricks&&sidePairCount(X)>=AIP.pairHoldMinPairs){
    const pu=pairUnit(X);
    if(pu&&cards.filter(c=>pu.ids.has(c.id)).length===1) v+=AIP.pairHold;
  }
  for(const c of cards){
    if(effSuit(c,trump)==='T'){
      // 主牌稀缺:毙牌权本身值钱,拿低主去毙一墩空气是亏的
      v+=trumpHold(c,X);
      if(!X.leading&&AIP.trumpPtDebt) v-=cardPoints(c)*AIP.trumpPtDebt;
    }else{
      const rem=unseenPointsIn(X.mem,effSuit(c,trump),trump);
      /* 「差一张就是钢板」—— 上面**只剩一张**没出的牌时,这张牌是个期权:
       * 那一张一走(被别人领掉、被毙掉、或我用别的牌逼出来),它就是本门最大。
       * 提前把它领出去等于把期权作废,还白送对手一墩牌权。
       *
       * 为什么按位置算而不按点数算:下面那两条 A/K 溢价是**按 rank 写死**的,
       * 可「离钢板差几张」和 rank 没有固定关系 —— 打 2 的时候黑桃 Q 上面
       * 只剩一张 K,它和「手握 A 时留 K」是同一件事,而旧式子一分不给。
       *
       * 两个前提缺一不可(都是反事实分层量出来的,不是推出来的):
       *   · 在外更大的**恰好一张**。两张以上时这张牌多半永远轮不到当钢板,
       *     留着反而挡手 —— 那一层实测 −0.20,不能一起罚。
       *   · 这门我**还有更小的牌**可以改领。只剩这一张时留不留都一样
       *     (实测 +0.00),而且出掉它还能断门,不该罚。 */
      if(AIP.nearBossHold&&cards.length===1&&(!AIP.nearBossLeadOnly||X.leading)){
        const idx=ordIdx(c,trump), es=effSuit(c,trump);
        const hi=unseenBeats(X.mem,{suit:es,top:idx,type:'single'},trump).higher;
        const hasLower=X.hand&&X.hand.some(h=>h.id!==c.id&&effSuit(h,trump)===es
                                             &&ordIdx(h,trump)<idx);
        if(hi===1&&hasLower) v+=AIP.nearBossHold;
      }
      if(c.rank===14) v+=6+0.26*rem;                    // 副A:以后还能捞这门的分
      else if(c.rank===13){
        v+=2+0.10*rem;
        if(cards.length===1&&X.hand&&X.hand.some(h=>h.suit===c.suit&&h.rank===14))
          v+=8;                                          // 手握 A 时留 K:以后 A+K 一起撒
      }
      // 分牌留在手里是负债:迟早要出,拖到没牌权时更可能白送给对手。
      // 这条让「队友只有六七成把握时到底贴不贴」不至于一味保守。
      // 只在跟牌时成立 —— 领出分牌是主动送分,不该因为「反正迟早要出」被鼓励。
      if(!X.leading) v-=cardPoints(c)*0.30;
    }
  }
  /* 毙这一墩的代价 = 放弃「未来最好的那一次毙牌机会」(默认 0,见 ruffReserve)。
   * 记在 flat 里不乘 phaseK:reserve 自己已经按剩余墩数算过了,再乘一次是重复折现。 */
  if(AIP.ruffReserveW&&!X.leading&&X.lead&&X.lead.suit!=='T'
     &&cards.some(c=>effSuit(c,trump)==='T')){
    flat+=AIP.ruffReserveW*Math.max(0, ruffReserve(X)-(X.ptsTable||0));
  }
  flat+=guardCost(X,cards);
  return v*ph+flat;
}

// 在外(别家手里)这门还剩多少张、其中多少张压得住 cl
function unseenBeats(mem, cl, trump, ceil){
  let higher=0, total=0, pairRanks=0;
  for(const k in mem.unseen){
    const n=mem.unseen[k]; if(n<=0) continue;
    const c=keyToCard(k);
    if(effSuit(c,trump)!==cl.suit) continue;
    total+=n;
    const idx=ordIdx(c,trump);
    // ceil:只数**他肯为这一墩花**的那一档(v0.7.4,见 oppSpendCeil)。
    // 不传 ceil = 老口径,只要更大就算能压。
    const up=idx>cl.top && (ceil===undefined||idx<=ceil);
    // 对子/拖拉机要压住得成对,单张只要更大就行
    if(up && (cl.type==='single'||n>=2)) higher+=n;
    if(up && n>=2) pairRanks++;
  }
  return {higher,total,pairRanks};
}

/* 「他手上有没有压得住这一手的牌」—— 单张和对子是两个完全不同的组合问题(v4.8)。
 *
 * 单张:从这门在外的 total 张里他摸走 k 张,只要有一张更大就行 → 1−(1−higher/total)^k
 * 对子:得**同一个点数的两张都在他一个人手上**。在外还剩两张的点数有 m 个,
 *       指定一个点数两张都落到他手上的概率是 k(k−1)/(total(total−1)) ——
 *       同一个坛子,但比单张低一个数量级。
 *
 * 旧版把这两件事按同一个公式算(higher 里把对子的两张都记成能压),
 * 等于按 100% 估「这两张在同一家手里」。举例:这门在外 6 张、其中两个点数各剩两张、
 * 对手约摸 1.5 张 —— 旧版算出 0.81,实际是 0.05。系统性高估「我的对子会被压」,
 * AI 因此既不敢出对子、也不敢把对子算成钢板。这就是 v0.5.5 里
 * pPairAbove 只当布尔阈值用、没接进打分的那一半。
 * 拖拉机还得连着,更难,按 need 再收一道。
 */
function pBeaterIn(cl, b, k){
  const {higher,total,pairRanks}=b;
  if(total<=0||k<=0) return 0;
  if(!AIP.pairUrn||!cl||cl.type==='single') return 1-Math.pow(1-higher/total,k);
  const need=cl.type==='tractor'?(cl.len||2):1;
  if(!pairRanks||pairRanks<need||total<2||k<2) return 0;
  const q=k*(k-1)/(total*(total-1));
  let p=1-Math.pow(1-q,pairRanks);
  if(need>1) p=Math.pow(p,need)*AIP.tractorTighten;
  return clamp(p,0,1);
}

// 一手牌摆上台面后,还能活到墩末(不被指定的几个对手压掉)的概率。
// 这是 v3 替换掉 v2 里 0.9/0.35 那几个魔法系数的地方 —— 概率直接从记牌算:
// 「在外还剩几张能压我」+「他可能缺门来毙」。「队友暂大不是稳大」由此量化。
/* 「断门的那家手里有主时,肯不肯毙」(v0.7.22 起可校准)。
 * 旧值是两个手调常数:台面有分 0.80、没分 0.35 —— 「空气墩他懒得毙」。
 * 实测(v0.7.21 自对弈 200 副,对手真断门且有主、副花单张领到他面前):
 *     台面没分  第 2 家毙了 70%、第 4 家 75%      台面有分  95% / 84%
 * 他不毙的话多半就是氽废一张烂牌,对领出方同样不利。打分器按 30% 算被毙,
 * 于是「知道对手断门还探路」在账面上显得很便宜(§7.14)。 */
function ruffWill(ptsTable){
  if(AIP.ruffWillCal) return ptsTable>0?AIP.ruffWillPts:AIP.ruffWillZero;
  return ptsTable>0?0.80:0.35;
}
function pSurvive(X, cl, seats){
  if(!seats||!seats.length) return 0.99;
  const {mem,trump}=X;
  const leadSuit=X.lead?X.lead.suit:cl.suit;
  const iRuffed=cl.suit==='T'&&leadSuit!=='T';        // 我这手是毙牌
  const beats=unseenBeats(mem,cl,trump);             // 在外能压住我这手的牌
  const {higher,total}=beats;
  /* 「他会不会压过来」原来是一个概率 × 一个手调常数(0.90/0.50)。可面对一个**会算账**的
   * 对手,这不是概率问题:他要么肯花、要么不肯,取决于这一墩值不值那张牌。
   * v0.7.4 把毙牌被盖毙那一支换成最优应对:能压我的牌只数**他肯花的那一档**
   * (oppSpendCeil),门槛之上的牌他本来就不会为这墩动。
   *
   * 面对最优对手,「逼他花掉一张大牌」这层消耗收益确实会归零 —— 他会选择不花。
   * 但那不等于这一手没价值:他不花,这一墩连分就是我的。价值是两支里**他会选的那一支**,
   * 而这正是这个写法算出来的东西;旧的常数式算的是两支的一个中间值,两边都不对。 */
  const oCeil=AIP.willingBeats&&iRuffed
    ?(X._osc!==undefined?X._osc:(X._osc=oppSpendCeil(X,X.hand?X.hand.length:9)))
    :undefined;
  const beatsW=oCeil===undefined?beats:unseenBeats(mem,cl,trump,oCeil);
  const lsTotal=leadSuit==='T'?0:unseenBeats(mem,{suit:leadSuit,top:-1,type:'single'},trump).total;
  const trAvail=unseenBeats(mem,{suit:'T',top:-1,type:'single'},trump).total;
  // 他手上这门大约几张 = 这门在外的张数 × 他占未见牌的比例。
  // 这个比例不是常数:开局未见 3×25+8=83 张、他占 25/83≈1/3.3;
  // 收官未见 3×5+8=23 张、他占 5/23≈1/4.6。用实际手牌数算,别拍一个 3。
  const denom=X.shareDenom||AIP.handShare;
  const k=total>0?Math.max(1,total/denom):0;
  const pHas=pBeaterIn(cl,beats,k);
  /* 某一家在 cl 这一门上到底摸到几张 —— 人均份额 k 只是先验,有两条信息可以收紧它。
   *
   * ① **条件概率**(v0.7.1,主力):他已知断门的那几门,他的牌不可能在那里。
   *    手牌是从「未见牌里去掉那几门」的池子里摸的,所以他在剩下每一门的密度按
   *    `未见总数 / (未见总数 − 已知断门那几门的未见数)` 成比例抬高。
   *    报障「已知下一家断门,仍用小主毙牌,被压过」的根因就在这:断门那家的手牌被挤进
   *    剩下的门(主门是其中之一),他手上有大主的概率比人均高得多,旧版按人均算。
   *    ——「他会不会毙」旧版算对了(pVoidLead),「他毙得多狠」一直按人均。
   * ② **持有区间**(makeHoldRange):硬上下界,再夹一道。中盘信息量小,收官才有力。
   *
   * voidCondK / holdKRange 各自可关,便于消融。 */
  const unseenInSuit=s=>unseenBeats(mem,{suit:s,top:-1,type:'single'},trump).total;
  let unseenAll=null;
  const kOf=s=>{
    if(total<=0) return k;
    let ks=k;
    const hard=AIP.voidCondK&&X.reads&&X.reads.hard&&X.reads.hard[s];
    if(hard){
      if(unseenAll===null){ unseenAll=0; for(const uk in mem.unseen) unseenAll+=Math.max(0,mem.unseen[uk]); }
      let gone=0;
      for(const sv in hard) if(hard[sv]&&sv!==cl.suit) gone+=unseenInSuit(sv);
      const pool=unseenAll-gone;
      if(pool>0&&gone>0) ks=Math.min(total,k*Math.min(unseenAll/pool,AIP.voidCondMax));
    }
    if(AIP.holdKRange&&X.holdRange){
      const {lo,hi}=X.holdRange(s,cl.suit);
      ks=clamp(ks,Math.min(lo,total),Math.min(hi,total));
    }
    return ks;
  };
  /* 主牌墩里,我这张单张主已经压过在外**所有主分牌**(见 AIP.trumpSealW):
   * 后手要盖我只能花一张不带分的大主(王、主 A、级数牌……),他多半不肯为这一墩花。 */
  let sealed=false;
  // 只在**跟牌**时生效(X.lead 有值):它是为「第 3 家接得住」写的。放到领出上,
  // 小王单张天然压过所有主分牌,会被算成「很安全」,中盘单领小王翻倍(0.14 → 0.29 次/局)。
  if((AIP.trumpSealW<1||AIP.lastOverW0)&&X.lead&&leadSuit==='T'&&cl.suit==='T'&&cl.type==='single'&&!iRuffed){
    let topPt=-1;
    for(const k in mem.unseen){ if(mem.unseen[k]<=0) continue; const u=keyToCard(k);
      if(effSuit(u,trump)==='T'&&cardPoints(u)>0) topPt=Math.max(topPt,ordIdx(u,trump)); }
    sealed=cl.top>topPt;
  }
  let p=1;
  for(const s of seats){
    const pHasS=(AIP.voidCondK||AIP.holdKRange||oCeil!==undefined)
                ?pBeaterIn(cl,beatsW,kOf(s)):pHas;
    const knownVoid=leadSuit!=='T'&&X.voids[s]&&X.voids[s][leadSuit];
    /* lastRuffWill(2026-09-26,calib-third):他是这一墩**最后出牌**的人 —— 毙了必赢、不会再被盖,
     * 还白拿牌权,所以断门有主几乎必毙,不分台面有没有分。实测第 3 家(本队暂大)时:
     * 末家真断门有主,本队只守住 3~7%;AI 推断末家断门 ≥0.6 时估 56~58%、实 14~20%。
     * 旧口径 ruffWill(0 分)= 0.35 对末家严重偏低。 */
    const lastW=AIP.lastRuffWill&&X.remaining&&X.remaining.length&&s===X.remaining[X.remaining.length-1]
      ?AIP.lastRuffWill:0;
    const rw=lastW||ruffWill(X.ptsTable);
    // 他在「领出的那一门」断门的概率 —— 毙牌与被毙都以这个为前提。
    // 优先用从出牌方式反推出来的概率(makeReads),没有推断时退回按门厚薄的粗估。
    const pVoidLead=leadSuit==='T'?0
      :(knownVoid?1
        :(X.pVoidOf?X.pVoidOf(s,leadSuit):Math.exp(-lsTotal/6)*0.5));
    let pBeat;
    if(iRuffed){
      // 我已经毙了。他要盖过我,得先在领出门也断门,再拿出更大的主牌 ——
      // 旧版漏了「他也得断门」这个前提,把毙牌的存活率算得极低,于是 AI 几乎从不毙。
      // willingBeats 打开时,「值不值得他花」已经在 beatsW 里表达过了,不再乘那个常数
      pBeat=pVoidLead*pHasS*(oCeil!==undefined?1:(lastW||(X.ptsTable>0?0.90:0.50)));
    }else if(knownVoid){
      pBeat=rw*(trAvail>0?0.85:0);   // 已知缺门 → 只可能被毙
    }else{
      /* lastOverW0(2026-09-26,diag-third 在 v0.7.26 打法下):将牌墩里,末家在**台面 0 分**时拿更大的主来盖的意愿
       * 远低于「他有就盖」—— 顶大接估 79~81% 实 90~91%、封分接估 59% 实 76~77%;台面有分时两者都准。
       * 这墩不值他一张大主。产品方的第 1 条:肯不肯盖取决于这墩的分 + 牌权 vs 那张主的留手价值;先按台面有没有分两档。 */
      // 只在「他只能用不带分的大主来盖」(我这张已压过在外所有主分牌,sealed)时打折 ——
      // 比在外主分牌还小的那张,他用主分牌连分带牌权拿走是很愿意的(便宜接 0 分台面实际只守住 13~39%)
      /* sealOwnPts(2026-09-28,场景 2b 补齐历史后查出):「台面有没有分」原来只看我出牌之前的台面。
       * 我出的是主 K 时,我一放下去台面就有 10 分 —— 末家为这墩花一张主 A 连分带牌权拿走是很愿意的,
       * 旧口径却按 0 分台面打了两道折(lastOverW0 × trumpSealW = 0.25),把被盖的概率从 ~26% 压到 3.6%,
       * 于是接钓主时 AI 敢出 K(产品方:出 K 几乎不合理)。 */
      const tblPts=(X.ptsTable||0)+(AIP.sealOwnPts?countPoints(cl.cards||[]):0);
      const overW=AIP.lastOverW0&&lastW&&sealed&&!(tblPts>0)?AIP.lastOverW0:1;
      pBeat=(1-pVoidLead)*pHasS*overW
           +pVoidLead*rw*(trAvail>0?0.85:0);
      /* 台面有分时他肯花(diag-third,2026-09-26):「封分接」估 60%、实际只守住 18~25%;
       * 台面 0 分时估 58%、实际 67~73%。常数一刀切两头都错,按台面分两档(trumpSealWPts)。 */
      if(sealed) pBeat*=tblPts>0&&AIP.trumpSealWPts!==undefined?AIP.trumpSealWPts:AIP.trumpSealW;
    }
    p*=1-clamp(pBeat,0,0.97);
  }
  return clamp(p,0.02,0.99);
}

/* 对手暂大、队友还没出牌时,队友把它压回来的概率(v4.1)。
 *
 * v3/v4.0 这里是两个魔法常数 0.32 / 0.02 —— 而这恰恰是「下家该不该直接贴分」的决策点:
 * 若我(第二家)推断出末家的队友握着这门的绝对大牌,正确打法是**直接把分贴上去**,
 * 让中间两家去比大小、由队友末手收走。一个拍死的 0.32 表达不了这件事,
 * 于是 AI 永远在「跟小保守」和「盲目贴分」之间摇摆。
 *
 * 改成和 pSurvive 同一套记牌口径:队友在这门大约有几张、其中几张压得住当前最大,
 * 加上他可能断门来毙;再乘上他之后还有没有对手要过。
 */
function pPartnerTakes(X){
  if(!X.partnerRemaining) return AIP.pNoPartnerLeft;   // 队友已出过牌,只能指望对手内讧
  const {mem,trump}=X;
  const leadSuit=X.lead?X.lead.suit:X.cur.cl.suit;
  const beats=unseenBeats(mem,X.cur.cl,trump);
  const {total}=beats;
  const denom=X.shareDenom||AIP.handShare;
  const k=total>0?Math.max(1,total/denom):0;
  let pHas=pBeaterIn(X.cur.cl,beats,k);                // 队友手上压得住的密度
  // holdTopSignal:队友有机会领这门却没领 / 是庄家 → 他握大牌的概率按对数几率往下修(见 leadSkipSignals)
  if(X.partnerSeat!==undefined) pHas=shiftP(pHas,holdTopShift(X,X.partnerSeat,leadSuit));
  const pVoid=leadSuit==='T'?0
    :(X.partnerSeat!==undefined&&X.pVoidOf?X.pVoidOf(X.partnerSeat,leadSuit):0.12);
  const trAvail=unseenBeats(mem,{suit:'T',top:-1,type:'single'},trump).total;
  const pRuff=ruffWill(X.ptsTable)*(trAvail>0?0.85:0);
  let take=(1-pVoid)*pHas+pVoid*pRuff;
  /* 我和队友之间还隔着一个对手(见 AIP.pptMidOpp):队友要压的不是当前这张,是那家可能压上来的;
   * 那家断这门的话还可能直接毙。 */
  if(AIP.pptMidOpp&&X.remaining){
    const pi=X.remaining.indexOf(X.partnerSeat);
    const mids=pi>0?X.remaining.slice(0,pi).filter(s=>s%2!==X.seat%2):[];
    if(mids.length&&X.pVoidOf){
      const m=mids[0];
      const pn=expHoldIn(X,X.partnerSeat,leadSuit), on=expHoldIn(X,m,leadSuit);
      let pTop=pn+on>0?pn/(pn+on):0;
      // 夹在中间的那家(#3)有机会领这门却没领 → 更大的牌更可能在队友那边;队友没领则反过来
      pTop=shiftP(pTop,holdTopShift(X,X.partnerSeat,leadSuit)-holdTopShift(X,m,leadSuit));
      // 主牌墩(钓主)里中间那家不存在「毙」,只有压不压得过
      const pMidRuff=leadSuit==='T'?0:X.pVoidOf(m,leadSuit)*(trAvail>0?0.85:0)*ruffWill(X.ptsTable);
      const takeMid=((1-pVoid)*Math.min(pHas,pTop)+pVoid*pRuff*(1-0.5*pMidRuff))*(1-pMidRuff);
      take=Math.min(take,takeMid);
    }
  }
  // 队友之后还有对手要过 → 他压回来了也未必守得住
  const after=X.oppAfterPartner?AIP.partnerHoldAfter:1;
  // 往 v3 那个常数 0.32 收缩。`take` 算的是「队友手上有没有压得住的牌」,
  // 不等于「他一定会把它打出来并守住」—— 实测直接用 take 会让 AI 过度把责任推给队友、
  // 该争的墩也不争了(每局 −3.6 分)。所以只把它当**证据**用:证据越偏离先验,才越往那边挪。
  return clamp(AIP.pPartnerPrior+AIP.pPartnerCalc*(take*after-AIP.pPartnerPrior),0.02,0.95);
}

// 我出这手之后,本队最终赢下这墩的概率
function pTeamWin(X, cards, beatsCur){
  const cl=classify(cards,X.trump);
  if((AIP.beliefSurv&4)&&X.view&&!X.isLast&&cards.length===1&&X.lead&&X.lead.type==='single'){
    const B=X._B!==undefined?X._B:(X._B=makeBelief(X.view,X.plays,AIP.beliefM));
    const p=teamWinBelief(X,cards,B); if(p!==null) return p;
  }
  if(!beatsCur){
    /* 我贴上去的分会把台面抬高,而「肯不肯花一张主牌来毙」看的正是台面分 ——
     * pSurvive 的已知断门分支就是 0.35 → 0.80 那一跳,pPartnerTakes 里同理。
     * 旧版这里的 p 用的是 followCtx 里**贴分之前**算好的 certainty,而 gain
     * 却把我贴的这几分算了进去:贴得越多 gain 越大,存活率一动不动。
     * 台面 0 分、后手有已知断门的对手时,存活率算成 1−0.35×0.85 = 0.70,
     * 而贴上一张 10 之后真实值是 1−0.80×0.85 = 0.32 —— 差一倍,方向正好是
     * 「已知下家断门还把分贴过去」那一簇报障描述的方向。
     * 所以贴分候选要用「贴之后」的台面分重算一次。 */
    const my=AIP.dumpVoidFeedback?countPoints(cards):0;
    if(my>0&&!X.isLast){
      const XA={...X, ptsTable:X.ptsTable+my};
      return X.partnerWinning?pSurvive(XA,X.cur.cl,X.remainingOpp):pPartnerTakes(XA);
    }
    // 对手暂大:只能指望后手的队友把它压回来
    if(!X.partnerWinning) return pPartnerTakes(X);
    return X.certainty;                                    // 队友暂大:活到墩末的概率
  }
  if(X.isLast) return 1;
  if(!cl) return 0.5;
  let p0=null;
  if(AIP.beliefSurv&1) p0=survB(X,cl,X.remainingOpp,cards);
  if(p0===null) p0=pSurvive(X,cl,X.remainingOpp);
  /* survPlan(路线 ③ 第二个小模型,2026-10-01,test/fit-survive.js):pSurvive 里「后手肯不肯盖 / 毙」是三个手调常数
   * (lastOverW0、trumpSealW、lastRuffWill),在自对弈里校准、跟着引擎的打法走。以它为底再加几样能看到的特征,
   * 用自对弈 400 副 + 池子 500 副(13629 个第 2 / 3 家压下的单张)拟合:对数损失 0.408 → 0.361。
   * 修得最多的两处:跟本门压过去(旧估 64% 实 50%)、毙(旧估 73% 实 79%)。只管单张。 */
  if(AIP.survPlan&&cl.type==='single'&&X.lead&&X.lead.type==='single'){
    const w=AIP.survW, tr=X.trump, ls=X.lead.suit, opps=X.remainingOpp||[];
    const lg=Math.log(Math.min(0.995,Math.max(0.005,p0))/(1-Math.min(0.995,Math.max(0.005,p0))));
    const ruff=cl.suit==='T'&&ls!=='T'?1:0, tbl=(X.ptsTable||0)+countPoints(cards);
    const vMax=ls==='T'||!X.pVoidOf?0:Math.max(0,...opps.map(s=>X.pVoidOf(s,ls)));
    const third=X.remaining&&X.remaining.length===1?1:0;
    const lastOpp=X.remaining&&X.remaining.length&&X.remaining[X.remaining.length-1]%2!==X.seat%2?1:0;
    const boss=isBossPlay(cl,X.mem,tr)?1:0, pts=countPoints(cards)>0?1:0, mid=X.hand&&X.hand.length>8?1:0;
    const z=w[0]+w[1]*lg+w[2]*third+w[3]*(ls==='T'?1:0)+w[4]*ruff+w[5]*tbl/10+w[6]*vMax+w[7]*lastOpp+w[8]*boss+w[9]*pts+w[10]*mid;
    return 1/(1+Math.exp(-z));
  }
  return p0;
}

// 从出牌历史还原本局比分:闲家已抓多少分,场上还剩多少分没定归属
function roundScore(view){
  const h=view.history||[], trump=view.trump;
  let def=0, taken=0;
  for(let i=0;i+3<h.length;i+=4){
    const res=resolveTrick(h.slice(i,i+4),trump);
    taken+=res.points;
    if(view.declSeat>=0 && res.winner%2!==view.declSeat%2) def+=res.points;
  }
  return {def, live:Math.max(0,200-taken)};
}

/* 阶梯目标里的「当前总分」必须含**那笔待翻倍的底分**(v0.6.0)。
 *
 * `roundScore` 只统计已经打完的墩,`def` 里从头到尾没有底牌 —— 可底牌那笔分
 * 是按 `分值 × 最后一墩每人出牌数 × 2` 结算给赢下最后一墩的一方的,
 * 它往往比场上任何一墩都大。实测:**56.9% 的局,底分×倍数单独就足以跨过 80 线。**
 * 也就是说超过一半的局面里,AI 的阶梯目标算的是一个缺了大头的分数,
 * `pointWeight` 于是在错误的位置上找「哪条线最敏感」。
 *
 * 补法:按期望把它折进 `def`。闲家赢下最后一墩的概率,收官前没有更好的估计,
 * 就用先验 0.5;进了收官视野之后用「我这手护底牌撑得到最后一墩的概率」来偏。
 * 这只改**阶梯目标落在哪里**,不改任何一笔真实收益的计价。
 */
function kittyProjection(X){
  if(!AIP.ladderKitty) return 0;
  const kp=kittyPts(X);
  if(kp<=0) return 0;
  const km=kittyMultOf(X);
  return kp*km*kittyDefP(X);
}
// 闲家赢下最后一墩(抠到底)的概率:收官视野外用先验 0.5,视野内按我方护底手撑到最后的概率偏
function kittyDefP(X){
  if(X._kpd!==undefined) return X._kpd;
  const iAmDef=!X.isDecl;
  let pDef=0.5;
  const ru=X.hand&&X.hand.length?reserveUnit(X):null;
  if(ru){
    const hold=reserveHold(ru,X);
    pDef=iAmDef?clamp(0.5+0.5*(hold-0.5),0,1):clamp(0.5-0.5*(hold-0.5),0,1);
  }
  return X._kpd=pDef;
}

/* 跨线的**即时**加成(v0.7.15)。闲家的分只增不减:这一墩赢下就把闲家推过某条线,
 * 那条线就锁死了 —— 不是「多几分」,是一整级台阶。pointWeight 的高斯包络在 gap→0 时
 * 反而回落,表达不了这件事;cf-line 实测跨线组 +0.33 级/决策,对照组 −0.08。
 * 只在**此刻**跨线时生效(用已得分,不用投影):闲家赢下跨线记正,庄家输掉被跨记负。
 * 权重按 cf-line 分线的实测比例(40 线 +0.21、80 线 +0.46、120 线 +0.64)。 */
const LADDER_CROSS_W=[[0.5,1],[40,1],[80,2],[120,2.5],[160,2.5],[200,2.5]];
function ladderCross(X, p, ptsWin, ptsLose){
  if(!AIP.ladderCross) return 0;
  const def=X.def;
  const crossed=(lo,hi)=>{ let u=0; for(const [L,w] of LADDER_CROSS_W) if(lo<L&&hi>=L) u+=w; return u; };
  if(!X.isDecl) return AIP.ladderCross*p*crossed(def,def+ptsWin);
  return -AIP.ladderCross*(1-p)*crossed(def,def+ptsLose);
}
// 局末目标不是「攻守 80 分」这一根线,而是一排阶梯,且随局面动态改变现实目标。
// 引擎的结算口径就是阶梯的来历(scoreRound / advanceMatch):
//   闲家 0 分   → 庄家升 3 级        闲家 120 分 → 闲家升 1 级
//   闲家 <40    → 庄家升 2 级        闲家 160 分 → 闲家升 2 级
//   闲家 <80    → 庄家升 1 级        闲家 200 分 → 闲家升 3 级
//   闲家 ≥80    → 闲家上台(升 0 级)
// 所以真正的临界点是 0/40/80/120/160/200 一整排。抢到 40 分免被跳 2 级、
// 或抢 120 分多升一级,都可能在某个局面下取代「够 80」成为现实目标。
const SCORE_LADDER=[0,40,80,120,160,200];

// 此刻一分值多少 = 它把局面推过某条临界线的边际概率。
// 对每条临界线放一个高斯包,取上包络 —— 离哪条线近就为哪条线拼。
// 这个权重只乘期望收益、不乘机会成本,于是它调的正是「现在兑现 vs. 留着压制」的天平。
function pointWeight(def, live){
  if(live<=0) return 1;
  const sigma=Math.max(8,live*0.30);
  let best=0;
  for(const L of SCORE_LADDER){
    const gap=L-def;                       // 闲家还差多少分到这条线
    if(gap<0||gap>live) continue;          // 已越过、或本局无论如何够不着
    // gap 落在「还剩的分」的可达中段时最敏感;贴着 0 或贴着 live 都已基本注定
    best=Math.max(best,Math.exp(-Math.pow(gap-live/2,2)/(2*sigma*sigma)));
  }
  return 1+AIP.pwGain*(best-AIP.pwCenter);   // 以典型局面为 1,只在胜负敏感区上下浮动(pwCenter 见 AIP)
}

// 后手还会往这一墩里加多少分。
// 旧版是四个拍死的常数,于是「第三家跟小、末家对手用一张 10 极低代价拿走这墩」
// 这种亏永远算不出来。改为按记牌估:这门在外还剩多少分,大致三家均分,
// 谁还没出牌、他缺不缺这门,决定他掏得出多少。
function laterPoints(X, weWin){
  const ls=X.lead?X.lead.suit:null;
  const share=ls?unseenPointsIn(X.mem,ls,X.trump)/3:0;   // 每家在这门大约握着多少分
  let add=0;
  if(X.partnerRemaining) add+=weWin?Math.min(10,share*AIP.dumpPartner):Math.min(3,share*0.15);
  for(const s of X.remainingOpp){
    const known=ls&&X.voids[s]&&X.voids[s][ls];
    add+=weWin?Math.min(3,share*0.25)
              :Math.min(10,share*AIP.dumpOpp*(known?1.3:1));  // 末家能便宜掏出一张10时,这里就是10
  }
  return add;
}

// ---- 跟牌共享上下文(AI 与教练同一标尺) ----
function followCtx(view, plays){
  const trump=view.trump;
  const lead=classify(plays[0].cards,trump);
  const cur=currentWinner(plays,trump);
  const partnerWinning=cur.seat%2===view.seat%2;
  const isLast=plays.length===3;
  const ptsTable=countPoints(plays.flatMap(p=>p.cards));
  const mem=makeMemory(view);
  const voids=makeVoids(view.history||[],trump);
  const leader=plays[0].seat;
  const remaining=[];                       // 我之后还没出牌的座位
  for(let i=plays.length+1;i<4;i++) remaining.push((leader+i)%4);
  const remainingOpp=remaining.filter(s=>s%2!==view.seat%2);
  const partnerSeat=(view.seat+2)%4;
  const partnerRemaining=remaining.includes(partnerSeat);
  // 队友之后还有没有对手要出牌(决定他压回来了守不守得住)
  const oppAfterPartner=partnerRemaining&&
    remaining.slice(remaining.indexOf(partnerSeat)+1).some(s=>s%2!==view.seat%2);
  // 后手对手在本门缺门 → 即使钢板也可能被敲脱("毙上家放下家")
  const oppRuffRisk=lead.suit!=='T'&&remainingOpp.some(s=>voids[s][lead.suit]);
  const curBoss=isBossPlay(cur.cl,mem,trump)&&!oppRuffRisk;
  const isDecl=view.declSeat!==undefined&&view.declSeat>=0&&view.declSeat%2===view.seat%2;
  const reads=makeReads(view.history||[],trump);
  const pVoidOf=makeVoidProb(reads,mem,trump,view.hand.length,{declSeat:view.declSeat,me:view.seat});
  const oppVoidP=s=>Math.max(...[0,1,2,3].filter(p=>p%2!==view.seat%2).map(p=>pVoidOf(p,s)),0);
  let unseenTotal=0;
  for(const uk in mem.unseen) unseenTotal+=Math.max(0,mem.unseen[uk]);
  const shareDenom=clamp(unseenTotal/Math.max(1,view.hand.length),2,8);
  // v0.7.1:持有区间(makeHoldRange)以前只接在领出侧。跟牌侧一直只有一个「人均份额」,
  // 于是「已知下家在这门断门」这件事只用来抬**他会不会毙**,没用来抬**他毙得多狠** ——
  // 断门的人手牌得从别的门补,主门下界随之抬高,拿低主去毙他就是送。
  // 报障「已知下一家断门,仍用小主毙牌,被压过」的根因。
  const holdRange=makeHoldRange(reads,mem,trump,view.hand.length);
  const X={shareDenom,trump,lead,cur,partnerWinning,isLast,ptsTable,mem,voids,hand:view.hand,
           remainingOpp,partnerRemaining,partnerSeat,oppAfterPartner,oppRuffRisk,curBoss,isDecl,reads,pVoidOf,oppVoidP,
           // 已打完几墩 —— view.history 里就有,不是新信息(pairHold 的闸门要用)
           trPlayed:Math.floor((view.history||[]).length/4),
           holdRange,buriedKnown:view.buriedKnown,phase:phaseOf(view.hand.length),
           remaining,seat:view.seat,declSeat:view.declSeat,view,plays};
  // 队友「暂大」不是「稳大」:确定性由记牌算出,不再是拍脑袋的常数
  X.certainty=isLast?1:null;
  if(X.certainty===null&&(AIP.beliefSurv&2)&&partnerWinning) X.certainty=survB(X,cur.cl,remainingOpp,(plays.find(p=>p.seat===cur.seat)||{}).cards);
  if(X.certainty===null) X.certainty=pSurvive(X,cur.cl,remainingOpp);
  const rs=roundScore(view); X.def=rs.def; X.live=rs.live;
  X.pw=pointWeight(rs.def+kittyProjection(X),rs.live);
  return X;
}

/* ---- 牌权价值 ----
 * 低主毙牌真正的决策点不是「这墩值几分」,而是「牌权归我 vs. 牌权给暂大的那家」哪个好。
 * 牌权归我 = 下一手能立刻兑现手上的优势;牌权给对手 = 他去兑现他的优势,我还可能被逼贴分。
 * 优势手随墩数推移更可能被拆散(飞机大炮、连对尤其如此,带分的更该早点兑现),
 * 所以待兑现单元的价值要按「还能完整存活多久」打折。
 */
// 手上「拿到牌权就能立刻兑现」的单元清单,每个决策只算一次
function bossUnits(X){
  if(X._bu) return X._bu;
  const trump=X.trump, bySuit={};
  (X.hand||[]).forEach(c=>{(bySuit[effSuit(c,trump)]=bySuit[effSuit(c,trump)]||[]).push(c);});
  const out=[];
  for(const s in bySuit){
    for(const comp of decompose(bySuit[s],trump)){
      const cl={type:comp.type,len:comp.len,suit:s,top:comp.top};
      if(!isBossPlay(cl,X.mem,trump)) continue;
      const rem=unseenPointsIn(X.mem,s,trump), size=comp.cards.length;
      let val=Math.min(10,rem*0.33)*Math.min(1,size*0.6)+size*1.2;
      // 组合越大越怕被拆:对子/拖拉机等不起,单张无所谓
      if(comp.type!=='single') val*=1+AIP.fragileBonus*(size-1);
      out.push({ids:new Set(comp.cards.map(c=>c.id)), val, suit:s, top:comp.top, size});
    }
  }
  return X._bu=out;
}
/* 保底手(v4)。
 * 底牌由赢下最后一墩的一方以 分值×最后墩张数×2 拿走 —— 实测庄家 39% 的局丢掉最后一墩,
 * 每局白送闲家 9.3 分。守住它只需要**一手**牌,不是每一手大牌都要留。
 * 所以护底价值只发给「最可能撑到最后一墩」的那一个单元:
 * 主牌钢板 > 副牌钢板(副牌随时可能被毙),同类里取最大的一手。
 */
/* 一个钢板单元能撑到最后一墩的概率(v4.2)。
 *
 * 「钢板」只说明本门在外已无更大,不说明它保得住 —— 保底靠的是**别人毙不掉**:
 *
 *   副牌单张   最不可能独大到最后:任何一个对手在这门断门,一张主就毙掉了
 *   副牌对子   好一档:毙它需要**一对**主牌,张数结构得对得上
 *   副牌多张   更难毙(要凑出同结构的一手主),但它有另一个前提 ——
 *              必须在倒数第二墩就握着牌权,否则领不出来,优势等于零
 *   主牌大小王 / 主色级数牌 / 主牌对子   才是常规的护底选择
 *
 * v4.0 那版排序键是 `(主?1e6:0) + top*100 + size`,在副牌里 top 压过 size,
 * 等于**优先挑副牌单张去护底** —— 恰好挑中了最不可能守住的那一类。
 */
function reserveHold(u, X){
  const {mem,trump}=X;
  if(u.suit==='T'){
    // 主牌:只可能被更大的主牌压掉
    const {higher,total}=unseenBeats(mem,{suit:'T',top:u.top,type:u.size>1?'pair':'single'},trump);
    return 0.95*(total>0?1-higher/total:1);
  }
  // 副牌:毙牌要张数结构对得上,组合越大越难凑
  const q=u.size>=3?AIP.ruffStruct3:u.size===2?AIP.ruffStruct2:AIP.ruffStruct1;
  const pv=X.oppVoidP?X.oppVoidP(u.suit):0.3;
  const trAvail=unseenBeats(mem,{suit:'T',top:-1,type:'single'},trump).total;
  if(trAvail<=0) return 0.9;                       // 主牌出尽,副牌钢板才真的是钢板
  // 两个对手各有一次机会毙掉它;再打一个折,表示「副牌护底还得先拿到倒数第二墩的牌权」
  return Math.pow(1-pv*q,2)*AIP.sideReserveDamp;
}
/* 「值得保住的那一对」—— 和 reserveUnit 同一条教训:价值发给**每一个**单元,
 * 它们就互相锁死,谁也不肯先动。cf-pair 量出来的形状也一样:开局第 1 次拆对
 * +1.80 ±0.51,第 2 次 −0.40,第 3+ 次 −3.06 —— 一局只值一次。
 * 所以这里和 reserveUnit 一样只选**一个**:这门在外还剩得最多的那一对
 * (别人还领得出这门,这一对才有机会成型),同门再按序号高的优先。 */
// 手上还有几个**副花**对子(主门对子另有 trumpHold 那条线,不算在内)
function sidePairCount(X){
  if(X._spc!==undefined) return X._spc;
  const by={};
  for(const c of (X.hand||[])){
    if(effSuit(c,X.trump)==='T') continue;
    const k=c.suit+'_'+c.rank; by[k]=(by[k]||0)+1;
  }
  let n=0; for(const k in by) n+=Math.floor(by[k]/2);
  return X._spc=n;
}

function pairUnit(X){
  if(X._pu!==undefined) return X._pu;
  const trump=X.trump, by={};
  for(const c of (X.hand||[])){
    if(effSuit(c,trump)==='T') continue;
    const k=c.suit+'_'+c.rank; (by[k]=by[k]||[]).push(c);
  }
  let best=null, bestKey=-1;
  for(const k in by){
    if(by[k].length<2) continue;
    const cs=[by[k][0],by[k][1]], su=effSuit(cs[0],trump);
    let rem=0;
    if(X.mem&&X.mem.unseen) for(const uk in X.mem.unseen){
      if(X.mem.unseen[uk]>0&&effSuit(keyToCard(uk),trump)===su) rem+=X.mem.unseen[uk];
    }
    const key=rem*100+ordIdx(cs[0],trump);
    if(key>bestKey){ bestKey=key; best={cards:cs, ids:new Set(cs.map(c=>c.id)), rem}; }
  }
  return X._pu=best;
}

/* pairKeep / pairKeepCands(见 AIP.pairKeep):单张候选是不是恰好拆了手上的一个对子 */
function pairSplitCard(hand,cards){
  if(cards.length!==1) return false;
  const k=pairKey(cards[0]);
  return hand.filter(x=>pairKey(x)===k).length>=2;
}
function pairInTractor(hand,c,trump){
  const su=effSuit(c,trump);
  return decompose(hand.filter(x=>effSuit(x,trump)===su),trump)
    .some(m=>m.type==='tractor'&&m.cards.some(x=>x.id===c.id));
}
function pairKeepCost(hand,c,trump){
  return AIP.pairKeep*(pairInTractor(hand,c,trump)?1.5:1);
}
/* 拆对子那张 c 的「同位不拆替身」:没成对的合法牌里,同样输赢、同样主 / 副类;
 * 赢墩的(压 / 毙)要不低于 c(c 本来就是最省的压法,或被 ruffGuard 抬过);对手暂大时不比 c 多送分;
 * 取最省的 —— 在领出门里按牌序,断门垫牌按 discardVal。没有就返回 null。 */
function pairKeepAlt(view,plays,c){
  const hand=view.hand, trump=view.trump, seat=view.seat;
  const lead=classify(plays[0].cards,trump);
  if(!lead||lead.type!=='single'||!pairSplitCard(hand,[c])) return null;
  const wins=x=>currentWinner([...plays,{seat,cards:[x]}],trump).seat===seat;
  const cw=currentWinner(plays,trump), oppWin=cw.seat%2!==seat%2;
  const cWin=wins(c), cT=effSuit(c,trump)==='T', cp=cardPoints(c);
  const cnt={}; for(const x of hand){ const k=pairKey(x); cnt[k]=(cnt[k]||0)+1; }
  const pool=hand.filter(x=>x.id!==c.id&&cnt[pairKey(x)]===1
    &&isLegalFollow(hand,lead,[x],trump)&&wins(x)===cWin&&(effSuit(x,trump)==='T')===cT
    &&(!oppWin||cardPoints(x)<=cp)&&(!cWin||ordIdx(x,trump)>=ordIdx(c,trump)));
  if(!pool.length) return null;
  const follow=hand.some(x=>effSuit(x,trump)===lead.suit);
  const dv=discardVal(hand,trump);
  const key=x=>follow?ordIdx(x,trump):dv(x);
  return pool.sort((a,b)=>key(a)-key(b))[0];
}

/* ============================================================
 * 真人出牌拟合(AIP.hfFollow / hfLead):特征 + 权重表。特征函数是 test/human-fit-data.js 与引擎共用的唯一一份。
 * 候选 c 的修正 = Σ_k HF_W[k]·x_ck(分),x 的顺序见 HF_*_F;权重由 test/human-fit-embed.js 从拟合结果写进来。
 * ============================================================ */
const HF_GROUPS=['st1','st2','decl','dpart'];
const HF_LEAD_BASE=['ty_pair','ty_tr','ty_th','trLen','isT','boss','pts','ownLen10','shortest','longest','partnerVoid','oppVoid','joker','level','splits','nBeat10','nOut10'];
const HF_FOLLOW_BASE=['beats','beats_pW','beats_s3','beats_s4','ru','di','ru_pW','di_pW','pts_pW','pts_oW','boss','nBeat10','nOut10','remLen10','voidMade',
  'splits','splits_pW','splitTract','splitBoss','splitOut10','isT','isJoker','isLevel'];
const HF_LEAD_INT=['ty_pair','isT','pts','splits'], HF_FOLLOW_INT=['splits','pts','beats'];
const HF_LEAD_F=HF_LEAD_BASE.concat(HF_LEAD_INT.flatMap(f=>HF_GROUPS.map(g=>f+'*'+g)));
const HF_FOLLOW_F=HF_FOLLOW_BASE.concat(HF_FOLLOW_INT.flatMap(f=>HF_GROUPS.map(g=>f+'*'+g)));
/*HF_W_BEGIN*/
/* 生成的,别手改:test/human-fit.js --export → test/human-fit-embed.js。names 与 HF_*_F 同序。 */
const HF_W={
  lead:{names:["ty_pair","ty_tr","ty_th","trLen","isT","boss","pts","ownLen10","shortest","longest","partnerVoid","oppVoid","joker","level","splits","nBeat10","nOut10","ty_pair*st1","ty_pair*st2","ty_pair*decl","ty_pair*dpart","isT*st1","isT*st2","isT*decl","isT*dpart","pts*st1","pts*st2","pts*decl","pts*dpart","splits*st1","splits*st2","splits*decl","splits*dpart"],
    sets:[
      [25.302,69.675,-4.132,-19.713,16.36,11.23,-1.787,-34.466,5.57,-1.556,16.694,0.507,-70.202,-19.902,0,5.383,4.459,-2.146,2.135,-14.826,6.704,-31.717,-2.853,19.671,-14.597,-0.313,-3.828,-3.648,2.739,0,0,0,0],
      [25.676,96.872,-3.136,-30.281,10.181,7.998,-3.194,-35.184,4.108,1.679,9.914,-4.025,-58.2,-9.518,0,3.904,2.521,-6.402,2.474,-8.492,11.67,-23.194,0.895,14.976,-6.25,3.079,-1.088,-4.726,-2.628,0,0,0,0],
      [21.863,22.031,-6.144,0.079,15.604,12.939,-0.211,-27.886,8.562,-6.024,23.743,2.513,-72.744,-28.911,0,7.78,6.984,1.343,-0.518,-17.841,1.775,-30.754,-4.361,19.192,-27.944,-2.704,-7.429,-2.917,15.291,0,0,0,0]
    ]},
  follow:{names:["beats","beats_pW","beats_s3","beats_s4","ru","di","ru_pW","di_pW","pts_pW","pts_oW","boss","nBeat10","nOut10","remLen10","voidMade","splits","splits_pW","splitTract","splitBoss","splitOut10","isT","isJoker","isLevel","splits*st1","splits*st2","splits*decl","splits*dpart","pts*st1","pts*st2","pts*decl","pts*dpart","beats*st1","beats*st2","beats*decl","beats*dpart"],
    sets:[
      [30.071,-22.769,21.906,0.592,12.678,-9.369,-10.296,3.808,35.747,-34.998,-4.331,-3.521,1.079,-13.299,21.797,-36.473,-17.501,-77.189,-4.811,-17.132,-21.466,-24.143,1.279,-26.901,13.012,1.073,40.114,-15.472,-15.38,3.374,11.901,20.45,14.148,-12.619,-26.894],
      [15.07,-13.407,17.746,0.389,3.417,-2.451,-13.257,4.776,19.287,-22.161,-4.01,-3.469,-3.025,-9.997,13.69,-15.855,-10.826,-42.633,-13.279,-9.151,-4.081,-15.579,5.403,-20.077,-3.523,-16.304,22.09,-7.604,-7.112,-2.972,5.86,16.655,5.769,-5.091,-9.243],
      [22.504,-14.356,7.919,5.386,5.99,-4.576,-2.89,1.101,51.571,-40.499,2.571,3.056,10.523,-11.606,19.118,-39.615,-18.167,-34.087,12.31,-22.114,-3.185,-15.35,-1.269,-33.515,15.324,-5.721,2.655,-19.123,-19.27,10.406,19.004,4.486,21.995,-4.656,-37.249]
    ]}
};
/*HF_W_END*/
// 一个决策算一次的局面量。mem / voids 可以传进来复用(followCtx / leadCtx 已经算过)
function hfCtx(view,mem,voids){
  const T=view.trump, eff=c=>effSuit(c,T), oi=c=>ordIdx(c,T), hand=view.hand;
  mem=mem||makeMemory(view); voids=voids||makeVoids(view.history||[],T);
  const unseen=[]; for(const k in mem.unseen){ const n=mem.unseen[k]; if(n>0){ const c=keyToCard(k); unseen.push({su:eff(c),o:oi(c),n}); } }
  const hcnt={}, suitN={};
  for(const c of hand){ const k=c.suit+':'+c.rank; hcnt[k]=(hcnt[k]||0)+1; const s=eff(c); suitN[s]=(suitN[s]||0)+1; }
  const left=hand.length, stage=left>=19?'st1':left>=13?'st2':'st3';
  const role=view.seat===view.declSeat?'decl':view.seat%2===view.declSeat%2?'dpart':'def';
  return {T,eff,oi,voids,unseen,hand,hcnt,suitN,stage,role,
    nBeat:c=>{ const s=eff(c), o=oi(c); let n=0; for(const u of unseen) if(u.su===s&&u.o>o) n+=u.n; return n; },
    nOut:s=>{ let n=0; for(const u of unseen) if(u.su===s) n+=u.n; return n; },
    higherPair:c=>{ const s=eff(c), o=oi(c); return unseen.some(u=>u.su===s&&u.o>o&&u.n>=2); },
    inTractor:c=>{ const s=eff(c); return decompose(hand.filter(x=>eff(x)===s),T).some(m=>m.type==='tractor'&&m.cards.some(x=>x.id===c.id)); }};
}
// 候选拆了手里哪个对子(多个取最大的那张);没拆 = null
function hfSplitCard(C,K){
  const per={}; for(const c of C){ const k=c.suit+':'+c.rank; per[k]=(per[k]||0)+1; }
  let best=null;
  for(const c of C){ const k=c.suit+':'+c.rank; if((K.hcnt[k]||0)>=2&&per[k]===1&&(!best||K.oi(c)>K.oi(best))) best=c; }
  return best;
}
function hfInter(vec,names,b,K){
  for(const f of names){ const v=b[f]||0;
    vec.push(K.stage==='st1'?v:0, K.stage==='st2'?v:0, K.role==='decl'?v:0, K.role==='dpart'?v:0); }
  return vec;
}
function hfFollowFeats(view,plays,C,K,lead){
  const T=K.T, H=view.seat, eff=K.eff, pos=plays.length;
  lead=lead||classify(plays[0].cards,T);
  const cw=currentWinner(plays,T).seat, pW=cw%2===H%2?1:0;
  const beats=currentWinner([...plays,{seat:H,cards:C}],T).seat===H?1:0;
  const fs=C.every(c=>eff(c)===lead.suit), ru=!fs&&lead.suit!=='T'&&C.every(c=>eff(c)==='T'), di=!fs&&!ru;
  const pts=countPoints(C)/10;
  const prim=fs?lead.suit:eff(C.reduce((a,c)=>K.oi(c)>K.oi(a)?c:a,C[0]));
  const inP=C.filter(c=>eff(c)===prim);
  const top=inP.reduce((a,c)=>K.oi(c)>K.oi(a)?c:a,inP[0]);
  const nb=K.nBeat(top), multi=C.length>=2;
  const boss=multi?!K.higherPair(top):nb===0;
  const handN=K.suitN[prim]||0, remLen=handN-inP.length;
  const sp=hfSplitCard(C,K);
  const b={beats,beats_pW:beats*pW,beats_s3:beats*(pos===2?1:0),beats_s4:beats*(pos===3?1:0),ru:+ru,di:+di,ru_pW:+ru*pW,di_pW:+di*pW,
    pts_pW:pts*pW,pts_oW:pts*(1-pW),boss:+boss,nBeat10:Math.min(nb,30)/10,nOut10:K.nOut(prim)/10,remLen10:remLen/10,voidMade:+(handN>0&&remLen===0),
    splits:+!!sp,splits_pW:sp?pW:0,splitTract:sp&&K.inTractor(sp)?1:0,splitBoss:sp&&!K.higherPair(sp)?1:0,splitOut10:sp?K.nOut(eff(sp))/10:0,
    isT:+(prim==='T'),isJoker:+C.some(c=>c.suit==='X'),isLevel:+C.some(c=>c.suit!=='X'&&c.rank===T.rank),pts};
  return hfInter(HF_FOLLOW_BASE.map(f=>b[f]),HF_FOLLOW_INT,b,K);
}
function hfLeadFeats(view,C,K){
  const T=K.T, eff=K.eff, H=view.seat;
  const cl=classify(C,T)||{type:'throw'};
  const s=eff(C[0]), top=C.reduce((a,c)=>K.oi(c)>K.oi(a)?c:a,C[0]);
  const nb=K.nBeat(top);
  const boss=cl.type==='single'?nb===0:(cl.type==='pair'||cl.type==='tractor')?!K.higherPair(top):false;
  const sides=Object.keys(K.suitN).filter(x=>x!=='T'), lens=sides.map(x=>K.suitN[x]);
  const own=K.suitN[s]||0, mn=Math.min(...lens), mx=Math.max(...lens), side=s!=='T'&&sides.length>=2;
  const partner=(H+2)%4, opps=[(H+1)%4,(H+3)%4], sp=hfSplitCard(C,K), pts=countPoints(C)/10;
  const b={ty_pair:+(cl.type==='pair'),ty_tr:+(cl.type==='tractor'),ty_th:+(cl.type==='throw'),trLen:cl.type==='tractor'?cl.len:0,
    isT:+(s==='T'),boss:+boss,pts,ownLen10:own/10,shortest:side&&own===mn&&lens.filter(x=>x===mn).length===1?1:0,
    longest:side&&own===mx&&lens.filter(x=>x===mx).length===1?1:0,partnerVoid:+!!(K.voids[partner]&&K.voids[partner][s]),
    oppVoid:+opps.some(o=>K.voids[o]&&K.voids[o][s]),joker:+C.some(c=>c.suit==='X'),level:+C.some(c=>c.suit!=='X'&&c.rank===T.rank),
    splits:+!!sp,nBeat10:Math.min(nb,30)/10,nOut10:K.nOut(s)/10};
  return hfInter(HF_LEAD_BASE.map(f=>b[f]),HF_LEAD_INT,b,K);
}
// 一个候选的修正(分,λ=1);权重集没装(HF_W 为空)时返回 0
function hfCorr(kind,vec){
  const W=HF_W[kind].sets[AIP.hfSet]; if(!W) return 0;
  let v=0;
  if(AIP.hfMask===1){   // 只留拆对那一族(names 以 split 开头),其余特征不计
    const nm=HF_W[kind].names; for(let j=0;j<vec.length;j++) if(nm[j].startsWith('split')) v+=W[j]*vec[j];
    return v;
  }
  for(let j=0;j<vec.length;j++) v+=W[j]*vec[j];
  return v;
}

/* 毙牌的**保留价** —— §7 那条「给资源定保留价,而不是给这一墩定价」的第一步。
 * **默认关**(`ruffReserveW: 0`)。
 *
 * 四次失败指向同一件事:按墩生效的规则表达不了「我还需要留几张」
 * (v0.7.5 毙牌 +1.32/+2.11 → 聚合零;v0.7.15 跨线 +0.33 → 三档全负;
 *  v0.7.18 对子两轮 +1.04 → +0.13 → −0.05)。所以不再给这一墩定价,改问:
 *
 *   reserve(X) = E[未来还剩的毙牌机会里,**最好的那一次**值多少分]
 *   毙的代价   = max(0, reserve − 本墩台面分)
 *
 * 三个输入都从记牌算,不搜索:
 *   n   还剩几次机会 = min(手上主牌数, 剩余墩数 × 领出落在我断门那几门的概率)
 *   μ   每次值多少   = 未见副牌的平均分 × 3(另外三家各出一张)
 *   最好的那一次 ≈ μ × (1 + ln n),n 次抽样极大值的粗近似
 * 收官护底是这组机会里**最贵的一次**(底分 × 抠底倍数),并进来取大 ——
 * 如果这条式子成立,endKittyWeight / reserveUnit / reserveMarginal 迟早被它吸收掉。 */
function ruffReserve(X){
  if(X._rr!==undefined) return X._rr;
  const {mem,trump,hand}=X;
  if(!mem||!mem.unseen||!hand||hand.length<=1) return X._rr=0;
  const R=hand.length;
  const nT=hand.filter(c=>effSuit(c,trump)==='T').length;
  if(nT<=0) return X._rr=0;
  const mine={};                                   // 我手上还有哪些副门
  for(const c of hand){ const su=effSuit(c,trump); if(su!=='T') mine[su]=1; }
  let sideCards=0, sidePts=0, voidUnseen=0, unseenAll=0;
  for(const k in mem.unseen){
    const n=mem.unseen[k]; if(n<=0) continue;
    unseenAll+=n;
    const c=keyToCard(k), su=effSuit(c,trump);
    if(su==='T') continue;
    sideCards+=n; sidePts+=cardPoints(c)*n;
    if(!mine[su]) voidUnseen+=n;                   // 落在我断门的那几门上
  }
  if(sideCards<=0||unseenAll<=0||voidUnseen<=0) return X._rr=0;
  const n=Math.min(nT, R*(voidUnseen/unseenAll)); // 还剩几次机会
  const mu=(sidePts/sideCards)*3;                 // 每次机会台面上大约有多少分
  const best=n>0?mu*(1+Math.log(Math.max(1,n))):0;
  // 收官护底:这组机会里最贵的一次
  const hz=endHorizonOf(X);
  const near=R<=hz?Math.pow(Math.max(0,1-(R-1)/Math.max(1,hz)),AIP.endNearGamma||1):0;
  const guard=near>0?kittyPts(X)*kittyMultOf(X)*near:0;
  return X._rr=Math.max(best,guard);
}

function reserveUnit(X){
  if(X._ru!==undefined) return X._ru;
  const us=bossUnits(X);
  if(!us.length) return X._ru=null;
  return X._ru=us.slice().sort((a,b)=>reserveHold(b,X)-reserveHold(a,X))[0];
}

// 只算**打完这一手之后**还剩的待兑现单元 —— 否则和 futureValue 里
// 「这张 A 留着还能捞多少分」重复计价,同一份价值被算两遍。
/* 牌权值多少 = 拿到牌权之后,还能兑现哪些牌(v4.2 改成**贴现和**)。
 *
 * 旧版是把所有待兑现单元的价值直接相加再截顶。但牌权只保证**下一墩**由我领出:
 * 最好的那一手能立刻兑现,第二好的要等我再拿一次牌权,以此类推,越往后越不确定。
 * 所以按价值降序排,乘一条几何贴现 —— 「下一轮权重最高,往后递减」。
 * 这条曲线自己会收敛,不再需要 tempoCap 那个硬截顶把好手一律压平。
 */
function tempoValue(X, exclude){
  const drop=exclude||[];
  const vals=bossUnits(X).filter(u=>!drop.some(c=>u.ids.has(c.id)))
                         .map(u=>u.val).sort((a,b)=>b-a);
  let v=0, w=1;
  for(const val of vals){ v+=val*w; w*=AIP.tempoDecay; }
  return Math.min(v,AIP.tempoCap);
}


/* 我方拿到牌权后,连着领出能兑现多少(见 AIP.tempoModel)。exclude = 这一手要打出去的牌。 */
function leadChainValue(X, exclude){
  const ck='_lcv:'+(exclude||[]).map(c=>c.id).join(',');
  if(X[ck]!==undefined) return X[ck];
  const {mem,trump}=X; const drop=new Set((exclude||[]).map(c=>c.id));
  const hand=(X.hand||[]).filter(c=>!drop.has(c.id));
  const by={}; hand.forEach(c=>{const su=effSuit(c,trump);(by[su]=by[su]||[]).push(c);});
  const opps=X.seat!==undefined?[0,1,2,3].filter(q=>q%2!==X.seat%2):[];
  const denom=X.shareDenom||AIP.handShare;
  const units=[];
  for(const su in by) for(const comp of decompose(by[su],trump)){
    const cl={type:comp.type,len:comp.len,suit:su,top:comp.top};
    const b=unseenBeats(mem,cl,trump);
    const pOne=b.total>0?pBeaterIn(cl,b,Math.max(1,b.total/denom)):0;
    let p=Math.pow(1-clamp(pOne,0,1),2);                 // 两个对手都压不过
    if(su!=='T'&&X.pVoidOf&&opps.length){                 // 断门的对手会毙
      let keep=1; for(const q of opps) keep*=1-X.pVoidOf(q,su)*ruffWill(1);
      p*=keep;
    }
    if(p<AIP.tempoChainMinP) continue;
    const rem=unseenPointsIn(mem,su,trump), size=comp.cards.length;
    const g=Math.min(10,rem*0.33)*Math.min(1,size*0.6)+size*1.2;
    units.push({p,g});
  }
  units.sort((a,b)=>b.p-a.p);
  let v=0, keep=1;
  for(const u of units){ keep*=u.p; v+=u.g*keep; if(keep<0.05) break; }
  return X[ck]=Math.min(v,AIP.tempoCap);
}
/* 对手拿到牌权后能兑现多少:每门副牌在外最大那张落在对手手里的概率 × 这门能收的分 × 我方毙不了。 */
function oppChainValue(X){
  if(X._ocv!==undefined) return X._ocv;
  if(X.seat===undefined||!X.pVoidOf) return X._ocv=AIP.oppTempo;
  const {mem,trump}=X, partner=(X.seat+2)%4;
  const opps=[0,1,2,3].filter(q=>q%2!==X.seat%2);
  const myBy={}; (X.hand||[]).forEach(c=>{const su=effSuit(c,trump);(myBy[su]=myBy[su]||[]).push(c);});
  const iHaveTrump=(myBy.T||[]).length>0;
  const vals=[];
  for(const su of ['S','H','D','C']){
    if(trump.suit===su) continue;
    const top=maxUnseenIdx(mem,su,trump); if(top<0) continue;
    const myTop=(myBy[su]||[]).reduce((m,c)=>Math.max(m,ordIdx(c,trump)),-1);
    if(myTop>=top) continue;                                   // 这门最大的在我手上
    const pn=expHoldIn(X,partner,su), on=opps.reduce((a,q)=>a+expHoldIn(X,q,su),0);
    const pOpp=pn+on>0?on/(pn+on):0.5;
    const meRuff=!(myBy[su]||[]).length&&iHaveTrump?ruffWill(1):0;
    const ptRuff=X.pVoidOf(partner,su)*ruffWill(1);
    const cash=Math.min(10,unseenPointsIn(mem,su,trump)*0.33)+1.2;
    vals.push(pOpp*cash*(1-meRuff)*(1-ptRuff));
  }
  vals.sort((a,b)=>b-a);
  let v=0,w=1; for(const x of vals){ v+=x*w; w*=AIP.tempoDecay; }
  return X._ocv=Math.min(v,AIP.tempoCap);
}

/* 抢权之后「打队友断门」的价值(feedTempo,产品方 2026-09-25)。
 *
 * 两家配合的链条:庄家钓主 → 帮家抢权 → 打庄家断门、庄家毙下收割 → 牌权交回庄家。
 * audit-coop(30 副试跑):帮家一旦有牌权,63% 会领庄家真断门的副花,本队拿下 79%、均 15.7 分;
 * 可庄家钓主的墩里帮家只拿下 5% —— 链条断在**抢权**这一步。原因:跟牌打分里「牌权值」
 * 只数我自己的钢板(tempoValue),「拿到牌权后可以送队友毙」这条路一分不给。
 * 这里用领出侧同一个估计(feedRuffValue 的口径):我手里还有的每门副牌,
 * 队友断这门的概率 × 对手不断 ×(这门在外的分 + 牌权留在我方),取最好的一门。 */
function feedTempoValue(X, exclude){
  if(!X.pVoidOf||X.partnerSeat===undefined) return 0;
  const drop=new Set((exclude||[]).map(c=>c.id)), trump=X.trump;
  const trAvail=unseenBeats(X.mem,{suit:'T',top:-1,type:'single'},trump).total;
  if(trAvail<=0) return 0;
  const mine=new Set((X.hand||[]).filter(c=>!drop.has(c.id)).map(c=>effSuit(c,trump)));
  let best=0;
  for(const su of mine){
    if(su==='T') continue;
    const pv=X.pVoidOf(X.partnerSeat,su); if(pv<AIP.feedRuffMinP) continue;
    const oppNot=1-(X.oppVoidP?X.oppVoidP(su):0);
    const gain=Math.min(12,unseenPointsIn(X.mem,su,trump)*0.33)+AIP.oppTempo;
    best=Math.max(best,pv*oppNot*gain);
  }
  return best;
}

// 统一的期望分打分器:先定性(cat),再算这一墩的净期望分,最后扣机会成本
const CAT_K={ruff:1.06, over:1.0, dump:1.0, cheap:1.0, discard:1.0};
function scorePlay(X, cards, cat, beatsCur){
  const my=countPoints(cards);
  let p=pTeamWin(X,cards,beatsCur);
  const gain=X.ptsTable+my+laterPoints(X,true);
  const loss=X.ptsTable+my+laterPoints(X,false);
  let ev=p*gain-(1-p)*loss;
  if((AIP.beliefSurv&16)&&X.view&&!X.isLast&&cards.length===1&&X.lead&&X.lead.type==='single'){
    const B=X._B!==undefined?X._B:(X._B=makeBelief(X.view,X.plays,AIP.beliefM));
    const t=trickEVBelief(X,cards,B); if(t){ p=t.p; ev=t.ev; }
  }
  // 牌权:本队赢下这墩,下一手由我方领出(我或队友),手上的优势才有机会兑现。
  // 输掉则牌权落到对手,他去兑现他的 —— 我方看不见对手手牌,用一个保守的固定值代表。
  let tempo;
  if(AIP.tempoModel){
    // 我压下 → 我接着领;我没压、本队还是拿下 → 是队友拿的,他接着领
    const us=beatsCur?leadChainValue(X,cards):partnerCashValue(X);
    tempo=(p*us-(1-p)*oppChainValue(X))*AIP.tempoModelW;
  }else{
    /* tempoKeepPlayed(2026-09-28,场景 2b 拆分):打出去的这手牌已经由 futureValue 收过留手代价了,
     * 牌权项再把它从「上手后能兑现的钢板」里扣掉,等于同一张牌收两次钱 —— 出 SA 时牌权项 +5.6 → −0.1。
     * 打开后压下这墩时牌权项按整手算(这张牌的价值只在 futureValue 里收一次)。 */
    const ex=AIP.tempoKeepPlayed&&beatsCur?[]:cards;
    tempo=(p*tempoValue(X,ex)-(1-p)*AIP.oppTempo)*(X.tempoW||AIP.tempoWeight);
  }
  // 我压下 → 下一墩我领,可以送队友毙(只在跟牌时;领出侧已有 feedRuffValue)
  if(AIP.feedTempo&&beatsCur&&X.lead) tempo+=AIP.feedTempo*p*feedTempoValue(X,cards);
  const fut=futureValue(cards,X), lad=ladderCross(X,p,gain,loss);
  // 打分拆项(只给量具用:test/fit-score.js 用反事实结果回归各项的权重);不影响分数
  X._parts={ev:(CAT_K[cat]||1)*ev*(X.pw||1),tempo,fut,lad,p,gain,loss,cat};
  return (CAT_K[cat]||1)*ev*(X.pw||1)+tempo-fut+lad;
}
// 兼容旧接口(教练/测试仍在用)
function scoreWinPlay(X,cards){ return scorePlay(X,cards,
  classify(cards,X.trump)&&classify(cards,X.trump).suit==='T'&&X.lead.suit!=='T'?'ruff':'over',true); }
function scoreDumpPlay(X,cards){ return scorePlay(X,cards,'dump',false); }
function scoreCheapPlay(X,cards){ return scorePlay(X,cards,'cheap',false); }

/* 「接过队友」这条候选开在哪些局面(v4.3)。
 * 全开(scope=2)实测掉分:多数时候队友本来就守得住,白烧一张大牌。
 * 真正吃亏的是两类有明确因果的局面,只在这两类里开:
 *   1) 将牌墩 —— 队友钓主(领出小主找支援),标的本来就是牌权,
 *      没人接的话末家对手一张 10/K 连分带牌权全拿走;
 *   2) 桌上有分 + 我在领出门断门 —— 队友那张副花 K 只是"暂大",
 *      末家掏出 A 就整份送出去,这时我手上的主牌是该花的。
 */
function takeOverScoped(X, view){
  if(!AIP.takeOverScope) return false;
  /* v0.5.8 ②:收官阶段对**将牌墩**放开。
   *
   * 旧注释说「钓主本来就是中盘战术,收官阶段没有『调』这回事」。插桩打脸:
   * 400 局里 AI 自己领出的钓主共 193 次,**92.7% 发生在 end 阶段**,mid 只有 7.3%,
   * open 一次都没有。原因是 tiaoWangValue 的前提是「对手主门持有**下界** > 0」,
   * 而下界来自 makeHoldRange 的「手牌数 − 其他门上界之和」—— 这个约束只有在
   * 别的门都被演绎压低之后才为正,也就是牌快打完的时候。
   * 于是 AI 有九成的钓主打在队友被代码禁止响应的阶段,「钓主没人接」是必然的。
   *
   * 当初关掉收官档的理由是「那一档的不接是护底锁造成的」—— 那是 futureValue 里
   * 护底 flat 项没封顶的问题(见 ⑥),不该由这道闸门代偿。护底项修好之后,
   * 该不该接自然由打分决定:真的只剩一手护底牌时,封顶后的 26 分仍然压得住。
   * takeOverEndTrump=0 即退回旧行为。 */
  if(X.phase==='end') return !!(AIP.takeOverEndTrump&&X.lead.suit==='T');
  if(AIP.takeOverScope===2) return true;
  const voidRuff=X.ptsTable>=AIP.takeOverMinPts
                 && !view.hand.some(c=>effSuit(c,X.trump)===X.lead.suit);
  if(AIP.takeOverScope===3) return voidRuff;       // 只留断门毙分(消融用)
  if(AIP.takeOverScope===4) return X.lead.suit==='T';  // 只留将牌墩(消融用)
  return X.lead.suit==='T' || voidRuff;
}

/* 第 2 家「贴上这手之后本队拿下这墩」的校准模型(路线 ③,2026-10-01,test/fit-feed.js)。
 * 旧估计 pTeamWin 在这里整体偏低(对数损失 0.546):它把「队友断门 → 毙回来」压得太轻。
 * 小模型以旧估计为底,加 #3 / #4 断门概率、谁做庄、贴后台面分、两家的领出信号 —— 自对弈和池子混打 3522 个样本,
 * 对数损失 0.334,各档、各庄家位置都校准(庄 #4 57%、庄 #3 25%、庄 #1 31%、我是庄 30%)。两个数据源单独拟合的系数几乎一样。 */
function feedP(X, view, plays, cards){
  const p0=pTeamWin(X,cards,false), w=AIP.feedW;
  const s3=(view.seat+1)%4, s4=(view.seat+2)%4, ls=X.lead.suit;
  const sk=X.reads&&X.reads.skip, d=view.declSeat;
  const lg=Math.log(Math.min(0.995,Math.max(0.005,p0))/(1-Math.min(0.995,Math.max(0.005,p0))));
  const tbl=countPoints(plays.flatMap(p=>p.cards))+countPoints(cards);
  const z=w[0]+w[1]*lg+w[2]*X.pVoidOf(s3,ls)+w[3]*X.pVoidOf(s4,ls)+w[4]*(d===s3?1:0)+w[5]*(d===s4?1:0)+w[6]*(d===view.seat?1:0)
         +w[7]*tbl/10+w[8]*(sk&&sk[s3][ls]?1:0)+w[9]*(sk&&sk[s4][ls]?1:0);
  return 1/(1+Math.exp(-z));
}

// 跟牌决策
/* extra(v0.7.50,只给教练用):把「你出的这一手」当成一条候选放进同一条流水线 —— 和 AI 自己的候选一起
 * 过 ruff2Plan / feedPlan 这些事后加减分,返回 {extraScore};不跑收官推演、不改 AI 的选择。不传 = 旧行为。 */
/* 守底 / 抢底(kittyGuard,11-12 产品方 216af392「给守底的 1~3 手做标记,尽量保留到最后」、bbf46a1e 第 11 墩「这里不赌一把底?」):
 * 手里「稳吃最后一墩」的牌 = 比在外所有主都大的主(王 / 级牌按大小)。只剩一张时它就是守底(庄方)/ 抢底(闲家)的那一手。
 * 末墩的价值 = 底分 × 2(单张末墩的倍数);庄家知道底分,其余三家按 beatKittyGuess 估。 */
function lastWinnerInfo(view){
  const T=view.trump, mem=makeMemory(view);
  let top=-1; for(const k in mem.unseen){ if(mem.unseen[k]<=0) continue; const u=keyToCard(k); if(effSuit(u,T)==='T') top=Math.max(top,ordIdx(u,T)); }
  const sure=view.hand.filter(c=>effSuit(c,T)==='T'&&ordIdx(c,T)>top);
  const kp=view.declSeat===view.seat&&view.buriedKnown&&view.buriedKnown.length?countPoints(view.buriedKnown):AIP.beatKittyGuess;
  return {sure, V:kp*2};
}
/* flagFix 位 16 / 1024 用的「这张牌的代价」和「多赢一墩的价值」(11-10~11 产品方):
 * 王 / 级牌 / 主 A / 副牌 A 是牌权和控制,为一墩小分动它们不值;王 / 主级牌的代价随场上余分(含底牌 × 2)缩小,最少打 beatOutMin 折;
 * 关键墩(闲家已得 + 这墩会跨 40 / 80 / 120 / 160)再 × beatCritF。副级牌人均 1.5 张,本来就是抢牌权、压牌抢分、给队友贴分机会用的,代价很低。
 * 价值 W = 台面 + beatW × min(1, 余分 / beatOutPts)(后手还会贴的分 / 拿回牌权的收益,没分了就只剩台面)。 */
function beatCostCtx(view, plays, X){
  const trump=view.trump, mem=makeMemory(view); let outPts=0;
  for(const k in mem.unseen) if(mem.unseen[k]>0) outPts+=mem.unseen[k]*cardPoints(keyToCard(k));
  const kitPts=(view.buriedKnown&&view.buriedKnown.length?countPoints(view.buriedKnown):AIP.beatKittyGuess)*2;
  let fOut=clamp((outPts+kitPts)/AIP.beatOutPts,AIP.beatOutMin,1);
  const h=(view.history||[]).slice(0,(view.history||[]).length-plays.length); let dp=0;
  for(let i=0;i+3<h.length;i+=4){ const tr=h.slice(i,i+4); if(view.declSeat!==undefined&&resolveTrick(tr,trump).winner%2!==view.declSeat%2) dp+=countPoints(tr.flatMap(q=>q.cards)); }
  const stake=(X.ptsTable||0)+AIP.beatCritExtra;
  if([40,80,120,160,200].some(T=>dp<T&&dp+stake>=T)) fOut*=AIP.beatCritF;
  const cost0=x=>x.suit==='X'?(x.rank===16?AIP.beatCost[0]:AIP.beatCost[1])*fOut:x.rank===trump.rank?(x.suit===trump.suit?AIP.beatCost[2]*fOut:AIP.beatCost[3])
    :(effSuit(x,trump)==='T'&&x.rank===14)?AIP.beatCost[4]:(x.rank===14)?AIP.beatCost[5]:effSuit(x,trump)==='T'?(AIP.beatCost[6]||0):0;
  // 守底 / 抢末墩(11-12 产品方 216af392:「给守底的 1~3 手做标记,尽量留到最后」):庄家的 guardCost、闲家的 digCost 原来在打分的留手项里,
  // 位 16 改判时绕开了它们 —— 216af392 第 14 墩为 20% 的墩花掉守底的 ♣A。这里把它加回代价。
  const cost=x=>cost0(x)+(AIP.beatGuard?guardCost(X,[x]):0);
  return {cost, W:(X.ptsTable||0)+AIP.beatW*Math.min(1,(outPts+kitPts)/AIP.beatOutPts)};
}
/* flagFix 位 256:「跟分压住、后手还有对手」时 AI 估的本队拿下系统性偏乐观(真人牌谱 402 次:估 0.5~0.8 实 46%、0.8~0.95 实 62%、≥ 0.95 实 95%),
 * 按分档线性插值校准。 */
const BEAT_PT_CAL=[[0,0],[0.27,0.36],[0.66,0.46],[0.88,0.62],[0.98,0.95],[1,1]];
function calBeatPt(p){ for(let i=1;i<BEAT_PT_CAL.length;i++){ const [x0,y0]=BEAT_PT_CAL[i-1],[x1,y1]=BEAT_PT_CAL[i]; if(p<=x1) return y0+(y1-y0)*(p-x0)/(x1-x0); } return p; }
function aiChooseFollow(view, plays, extra){
  const X=followCtx(view,plays);
  const {trump,lead}=X;
  // 队友钓主:他领的是一张压不住场的小主,标的就是牌权(见 AIP.tiaoAccept)
  if(AIP.tiaoAccept&&plays[0].seat===X.partnerSeat&&lead.suit==='T'&&lead.type==='single'
     &&plays[0].cards[0].suit!=='X'&&!isBossPlay(lead,X.mem,trump))
    X.tempoW=AIP.leadTempoWeight;
  const cands=[];
  /* 同一手牌可能被两条不同的理由生成(比如「接过队友」和「跟分」常常就是同一张)。
   * 旧版遇到重复直接丢掉后来的那个 —— 于是先入的那条(可能带着罚分)会顶替掉
   * 本该以另一套口径打分的同一手牌,凭空改变了它的分数。改成留分高的那一条。 */
  const push=(cards,cat,beats,reason,penalty)=>{
    if(!cards) return;
    const score=scorePlay(X,cards,cat,beats)-(penalty||0);
    const parts=X._parts?{...X._parts,pen:penalty||0}:null;
    const dup=cands.find(c=>c.cards.length===cards.length
        &&c.cards.every((x,i)=>x.id===cards[i].id));
    if(dup){ if(score>dup.score){ dup.score=score; dup.cat=cat; dup.reason=reason; dup.parts=parts; } return; }
    cands.push({cards,cat,score,reason,parts});
  };
  /* v0.5.8:「我这一手打出去必定拿下这墩」—— 目前只有末家成立。
   * 它同时决定两件事:取牌时该不该顺手兑现分牌(cheapSort 的 certain),
   * 以及某些规则加成该不该生效(末家毙自己队友已锁定的墩是纯浪费)。 */
  const certain=X.isLast&&!X.partnerWinning;
  /* 0. 将牌单张墩:手里每一档压得过当前最大的主都当候选(trumpTakeAll,2026-09-26)。
   * diag-third:人钓小主、AI 坐第 3 家时,候选只有「刚好压过」和「压过在外主分牌的最小那张」,
   * 王 / 级数牌这类末家盖不住的「稳接」压根不在候选集里 —— 台面有分时封分接实际只守住 18~25%,
   * 拿手里最大的主接能守住 60~65%、每次净多 4~5 分,打分器却选不到。候选不该用规则砍,交给 scorePlay。
   * 只在队友领出的墩(我接他的牌权)或对手暂大时生成;末家不需要(最省的那张就是必赢)。 */
  // trumpTakeAll=1:所有将牌单张墩(整局对照 −0.30 ±0.18 分/局 —— 连对手第 2 家也提前花大主);
  // =2:只在**队友领出**的将牌墩(接队友的钓主),这才是报的那个局面
  if(AIP.trumpTakeAll&&!X.isLast&&lead.suit==='T'&&lead.type==='single'
     &&(AIP.trumpTakeAll===2?plays[0].seat===X.partnerSeat
                            :(!X.partnerWinning||plays[0].seat===X.partnerSeat))){
    const seen=new Set();
    for(const c of view.hand){
      if(effSuit(c,trump)!=='T'||ordIdx(c,trump)<=X.cur.cl.top) continue;
      const key=pairKey(c); if(seen.has(key)) continue; seen.add(key);
      push([c],'over',true,X.partnerWinning?'接过队友的钓主,用压得住的主拿牌权':(X.ptsTable>0?'能吃住,争这墩分':'能吃住,争这墩'));
    }
  }
  // 1. 跟大/毙牌 —— 最省的吃法
  if(!X.partnerWinning){
    const win=minWinFollow(view.hand,lead,trump,X.cur.cl,certain);
    if(win){
      const cl=classify(win,trump);
      const isRuff=cl&&cl.suit==='T'&&lead.suit!=='T';
      /* v0.5.8 ③:「对手暂大 + 我在领出门断门 + 台面有分 + 我有主」
       * 和 1c-0(队友暂大那一半)是**同一条规则**,只是当初只写了队友那一半。
       * 实测 400 局:队友那一半从 0% 提到 86.2%,而对手这一半仍停在 70.4% ——
       * 三成的机会被 futureValue 的留手价值压掉了。这里补上同等的规则级加成。
       * 已经被更大的主毙过(cur 是主而我这手也是主但压不过)的局面进不到这里:
       * minWinFollow 那时就返回 null。 */
      const voidRuffOpp=AIP.ruffOppRule&&isRuff&&X.ptsTable>=AIP.ruffOppMinPts;
      /* v0.7.5 ——「后手还有已知在这门断门的对手」时,这一毙多半是白花一张主。
       *
       * 这一条不是推出来的,是**定点反事实回放**量出来的:在这个决策点上分叉,
       * 三条支路各用同一套 AI 打完整局(两个版本 × 1200 局 × 850+ 个决策点):
       *     A 最省的毙法(现状)      基准
       *     B 毙到手上最大的主       +0.07 ±0.71 / −0.71 ±0.70  ← 等于零
       *     C 不毙,垫一张废牌        +1.32 ±0.55 / +2.11 ±0.58  ← t=2.4 / 3.6
       * 也就是说 v0.7.1~v0.7.4 整条「毙得够高」的路子方向就错了:
       * 问题不在毙得不够高,在**这张主比这一墩值钱**,压根不该动。
       * 聚合自对弈看不见它 —— 一次决策的价值被整局稀释掉了;定点分叉一量就出来。 */
      const voidBehind=isRuff&&X.remainingOpp.some(s=>X.voids[s]&&X.voids[s][lead.suit]);
      /* 理由里凡是提到「分」的,都得先看台面上真有没有分。
       * 体检(test/audit-reason.js)扫出来:旧写法里「断门毙牌抢分」「毙掉收分」
       * 一律不看 X.ptsTable,近一半触发在 0 分墩上 —— 牌没打错,话说错了。
       * 教练页签直接把这句念给玩家听,说错一次,后面几句就都不作数了。 */
      const pt=X.ptsTable>0;
      push(win,isRuff?'ruff':'over',true,
        X.isLast?(isRuff?(pt?'最后一手,毙掉收分':'最后一手,毙下这墩')
                        :(pt?'最后一手,稳吃收分':'最后一手,稳吃这墩'))
                :(voidRuffOpp?'这门我断门、台面有分而对手暂大 —— 毙下来'
                 :(X.oppRuffRisk?'尝试吃,但后手或被毙'
                  :(isRuff?(pt?'断门毙牌抢分':'断门毙下,先把牌权拿回来')
                          :(pt?'能吃住,争这墩分':'能吃住,争这墩')))),
        (voidRuffOpp?AIP.ruffOppBonus:0)+(voidBehind?AIP.ruffVoidBehind:0));
      /* 1a″. 稳拿这墩时,再给一条「把这张主分牌兑现」的候选。
       *
       * 报障:♦ 作主、末家毙牌,玩家出 ♦K 而教练说「更好的是 ♦3 —— 最后一手,毙掉收分」。
       * 两处都错:
       *   · ♦K 和 ♦3 同为主牌、同为毙牌,那句理由对两张**同样成立** ——
       *     一条无法区分建议牌与实际牌的理由,本身就说明这条建议是错的;
       *   · 真正的区别只有一个:♦K 多收 10 分。而 ♦K 上面压着 14 张主
       *     (大小王各 2、四门级数牌 8、♦A 2),留在手里赢不了墩,
       *     期望大致是「一半贴给自己人、一半送给对手」—— 约等于 0,还带送分风险。
       *     稳拿这墩时出它 = 确定的牌权 + 确定的 10 分。
       *
       * 旧写法把**牌序当未来价值的代理**:cheapSort 里两张牌的键差 9 级,
       * 而 cashPointW 只补 8 级 —— 差一口气,于是永远选不到它。
       * 不去调那个常数(v0.5.8 的标定没错,错的是拿牌序代表未来价值),
       * 改成多生成一条候选,让 scorePlay 拿真正的 futureValue 去比。 */
      if(AIP.cashWinPoints&&certain&&lead.type==='single'&&countPoints(win)===0){
        const es=effSuit(win[0],trump);
        const mustBeat=X.cur.cl.suit===es?X.cur.cl.top:-1;
        /* 闸:只对「留着也赢不了墩」的那种分牌开。
         * 主级数牌就是反例 —— 打 10 时 ♦10 上面只压着两王(4/33 = 0.12),
         * 它留着既能赢墩又能带走自己那 10 分,兑现掉是亏的。
         * 而报障里的 ♦K 上面压着 14/33 = 0.42,留着确实做不了什么。
         * 判据用和 trumpHold 同一个信号(在外更大的占未见主的比例),不另造一个。 */
        const lowEnough=x=>{
          const idx=ordIdx(x,trump); let hi=0,tot=0;
          for(const k in X.mem.unseen){
            const n=X.mem.unseen[k]; if(n<=0) continue;
            const u=keyToCard(k); if(effSuit(u,trump)!=='T') continue;
            tot+=n; if(ordIdx(u,trump)>idx) hi+=n;
          }
          return tot>0&&hi/tot>=AIP.cashWinMinAbove;
        };
        const cash=view.hand.filter(x=>effSuit(x,trump)===es&&cardPoints(x)>0
                                       &&ordIdx(x,trump)>mustBeat&&lowEnough(x))
          .sort((a,b)=>cardPoints(b)-cardPoints(a)||ordIdx(a,trump)-ordIdx(b,trump))[0];
        // 规则加成必须和上面那条一致:它说的是「这个局面该毙」,与用哪张主无关。
        if(cash) push([cash],isRuff?'ruff':'over',true,
          `最后一手稳拿,顺手把这张 ${cardPoints(cash)} 分兑现(它留在手里也赢不了墩)`,
          (voidRuffOpp?AIP.ruffOppBonus:0)+(voidBehind?AIP.ruffVoidBehind:0));
      }
      /* 1a′. 毙得够高:后面还有已知在这门断门的对手 → 小主毙上去会被原样端走。
       * 见 ruffGuardFollow。只在真有已知断门的后手对手时才生成,不然是白花大主。 */
      /* 闸门(v0.7.1):第一版不设闸,实测配对 −0.51、庄家丢掉最后一墩 26.3%→33.7% ——
       * 大主提前花掉,收官没保底手段了。这是 §8 那条张力的第四次现身。
       * 所以只在**收官之前**、且**台面确实有分**时才考虑毙高一档:
       * 收官阶段那张大主的价值就是守最后一墩本身,拿它去躲一次盖毙是亏的。 */
      if(AIP.ruffGuard&&isRuff&&(AIP.ruffGuardEnd||X.phase!=='end')
         &&X.ptsTable>=AIP.ruffGuardMinPts
         &&X.remainingOpp.some(s=>X.voids[s]&&X.voids[s][lead.suit])){
        // 他大约摸到几张主 —— 与 pSurvive 的 kOf 同一口径(含断门的条件概率)
        const trOut=unseenBeats(X.mem,{suit:'T',top:-1,type:'single'},trump).total;
        const share=trOut/(X.shareDenom||AIP.handShare);
        const ceil=AIP.oppSpendModel?oppSpendCeil(X,view.hand.length):undefined;
        const hi=ruffGuardFollow(view.hand,lead,trump,X.cur.cl,X.mem,certain,share,ceil);
        if(hi) push(hi,'ruff',true,
          '下家已知在这门断门 —— 毙到在外最大的主之上,别让他原样端走',AIP.ruffGuardBonus);
      }
    }
    /* 1b. 吃得**够高** —— 压过在外最大的那张分牌,而不只是压过当前最大。
     * 「最省的吃法」在中间两家常常不够:压过当前最大 ≠ 压过末家可能掏出的那张分牌。
     * 外有 K 就得打 A 以上,外只剩 10 打 J 以上就够。
     *
     * **不按座位设硬规则。** 一度写成「只发给队友已出过牌的那一家」,理由是
     * 「第二家烧 A 是越位」—— 这个理由站不住:第二家先出 A / 级数主也可以是**拿牌权**,
     * 最好的结果是四家贴分或三家被迫送分,退一步至少换来往后几墩的领出权。
     * 该由打分去权衡的事情,不该用位置规则砍掉候选。所以只要不是末手就都生成,
     * 剩下的交给 scorePlay:多花一张大牌 vs. 少送一墩分 vs. 拿到牌权。
     */
    if(AIP.blockWin&&!X.isLast&&X.remainingOpp.length)
      push(blockWinFollow(view.hand,lead,trump,X.cur.cl,X.mem),'over',true,
           '吃到在外最大分牌之上,封死末家用分牌拿墩');
  }
  /* 1c. 队友只是**暂大**时,也要能接过来(v4.3)。
   *
   * 旧版这一整组「吃/毙」候选包在 `if(!partnerWinning)` 里 —— 队友暂大就一张都不生成,
   * AI 只能在 贴分 / 跟小 / 垫牌 里挑。于是两类实战常见的亏损根本算不出来:
   *
   *   · 队友领出小主(钓主),我手上有大主却只会跟小 —— 牌权没人接,
   *     末家对手一张 10/K 就把这墩连分带牌权拿走。
   *   · 队友出副花 K 暂大,我这门断门、手上有主,却因为"队友大着"不毙,
   *     末家对手掏出 A,桌上的分整份送出去。
   *
   * 不是"队友大就一定要压"——那会白白烧大牌。只是把候选**生成出来**,
   * 让 scorePlay 用同一把尺子去比:接过来的存活率是 pSurvive(我这张),
   * 让队友扛的存活率是 X.certainty(记牌算出来的),分、牌权、机会成本都已经在式子里。
   * 唯一的额外项是 overPartner —— 压自家队友本身有信息与配合上的代价,给一个固定罚分。
   * certainty 已经很高(队友基本稳赢)时不生成,省掉这份计算。
   */
  /* 1c-0. 队友暂大、我在领出门断门、台面有分 —— **默认就该毙**(v4.5)。
   *
   * 这不是一个打分问题,是一条规则。放着不毙唯一说得通的理由,是同时确定两件事:
   *   ① 队友那张就是本门在外最大(再没人压得住),并且
   *   ② 后手对手没人在这门断门(不会被毙掉)。
   * 这两条正好是 followCtx 里已经算好的 `curBoss`
   * (= isBossPlay(队友那张) && !oppRuffRisk)。**但凡这个合取不成立,就毙。**
   * 而且实战里还要防着下家断门用主色分牌来毙 —— 那是更该早毙的理由,不是不毙的理由。
   *
   * 实测(250 局):这类局面 398 次、台面共 4380 分,旧版只毙了 49.5%、覆盖 47.1% 的分。
   * 一半的分就这么摆在桌上不动。 */
  /* v0.5.8 ⑧:补上 `!X.isLast`。
   * 我是末家时,「队友暂大」= 队友**已经赢下这墩**(后面没人出牌了),
   * 而 curBoss 仍可能是 false(队友出 K、A 还没露面),于是这条规则照常触发、
   * 给毙牌一个 +25 的硬加成 —— AI 毙掉自己队友已经拿下的墩,纯浪费一张主。
   * 实测 400 局:这类局面 163 次,旧版毙了 51.5%(v0.5.2 是 0%)。
   * 这正是「修好一条、冒出另一条」的样本:合取式漏了一个前提。 */
  else if(!X.isLast&&!X.curBoss&&X.ptsTable>=AIP.ruffPartnerMinPts
          &&lead.suit!=='T'
          &&!view.hand.some(c=>effSuit(c,trump)===lead.suit)
          &&view.hand.some(c=>effSuit(c,trump)==='T')){
    const win=minWinFollow(view.hand,lead,trump,X.cur.cl);
    /* ruffGuardPartner(2026-10-24,产品方「明知下一家断门且有富余主牌,却用太小的主毙,被主分直接拿墩拿分」):
     * 对手暂大那一支早有 ruffGuard(后手对手已知断门 → 毙高、最省的毙扣 ruffVoidBehind),**队友暂大这一支没有** ——
     * cf-situations 自对弈 2400 副:第 3 家、后手对手已知断门、台面有分、队友暂大时,AI 几乎总是最省的毙;
     * 改成「压过在外所有非王主的最小一张」+0.209 ±0.042 级 / +4.8 分 每次(t=4.9,456 次)。 */
    const guardBehind=AIP.ruffGuardPartner&&X.remainingOpp.some(s=>X.voids[s]&&X.voids[s][lead.suit]);
    if(win) push(win,'ruff',true,
      '这门我断门、台面有分,而队友那张并非稳赢 —— 毙下来',AIP.ruffPartnerBonus+(guardBehind?AIP.ruffVoidBehind:0));
    if(guardBehind&&lead.type==='single'){
      let topOut=-1;
      for(const k in X.mem.unseen){ if(X.mem.unseen[k]<=0) continue; const u=keyToCard(k);
        if(effSuit(u,trump)==='T'&&u.suit!=='X') topOut=Math.max(topOut,ordIdx(u,trump)); }
      const trs=view.hand.filter(c=>effSuit(c,trump)==='T'&&c.suit!=='X'&&ordIdx(c,trump)>X.cur.cl.top).sort((a,b)=>ordIdx(a,trump)-ordIdx(b,trump));
      const hi=trs.find(c=>ordIdx(c,trump)>topOut)||trs[trs.length-1];
      if(hi&&(!win||hi!==win[0])) push([hi],'ruff',true,
        '下家已知断门 —— 毙到在外的主之上,别让他用主分超毙拿走这墩',AIP.ruffPartnerBonus+AIP.ruffGuardPartnerBonus);
    }
    if(AIP.blockWin)
      push(blockWinFollow(view.hand,lead,trump,X.cur.cl,X.mem),'ruff',true,
        '毙到在外最大分牌之上,防末家用更大的主抢回去',AIP.ruffPartnerBonus);
  }
  else if(!X.isLast&&X.remainingOpp.length&&X.certainty<AIP.takeOverMaxCertainty
          &&takeOverScoped(X,view)){
    const win=minWinFollow(view.hand,lead,trump,X.cur.cl);
    if(win){
      const cl=classify(win,trump);
      const isRuff=cl&&cl.suit==='T'&&lead.suit!=='T';
      push(win,isRuff?'ruff':'over',true,
        isRuff?'队友只是暂大,后手对手能压 —— 断门毙下来':'队友只是暂大,后手对手能压 —— 接过牌权',
        AIP.overPartner);
    }
    if(AIP.blockWin)
      push(blockWinFollow(view.hand,lead,trump,X.cur.cl,X.mem),'over',true,
           '压到在外最大分牌之上,别让末家用分牌把队友这墩掀掉',AIP.overPartner);
  }
  /* 2. 贴分 —— 队友大就送分,但确定性不够时收敛。
   * 注意 buildFollow('dump') 只是「本门里分最多的那手」:这门一张分牌都没有时,
   * 它照样返回一手 0 分的牌。理由必须**看着结果说**,不能按意图说 —— 体检里
   * 「贴分」有六成落在 0 分的牌上,就是这么来的。下面的 discard 同理。 */
  /* followBeatsCheck(教练线 v0.7.31 查出,2026-09-28 修):断门时「贴分 / 跟小 / 垫牌」挑出来的常常是一张主 ——
   * 它实际上**毙下了这墩**,却以 beats=false 打分(audit-coach:40 局 52/52 次平均低估 25 分)。
   * 打开后胜负按 currentWinner 判,赢下的按毙牌 / 压过来的口径打分。 */
  const judge=(cards,cat)=>{
    if(!AIP.followBeatsCheck||!cards) return [cat,false];
    const w=currentWinner([...plays,{seat:view.seat,cards}],trump);
    if(w.seat!==view.seat) return [cat,false];
    const cl=classify(cards,trump);
    return [cl&&cl.suit==='T'&&lead.suit!=='T'?'ruff':'over',true];
  };
  const dump=buildFollow(view.hand,lead,trump,'dump',null);
  const dumpPts=dump?countPoints(dump):0;
  const [dCat,dBeats]=judge(dump,'dump');
  /* 对手暂大时「跟分」的理由按实情说(ai-progress 第 10 项,教练线 v0.7.36 查出):diag-gift 300 副里这类首选 95 次,
   * 90 次是第 2 家、队友还在后面 —— 分跟上去,队友压得住 / 毙得下就是我们的(这墩本队拿下 62% vs 换成不带分的 51%,
   * 整局 +1.1 ±1.5 分),不是「躲不掉」。只有队友已经出过、这墩归对手时,才是真的在送分。 */
  const partnerAfter=plays.length<2;   // 我是第 2 家:队友(第 4 家)还没出
  push(dump,dCat,dBeats, dumpPts===0 ? '这门没分可贴,跟一张'
    : X.partnerWinning ? (X.certainty>0.8?'队友稳赢,贴分':'队友只是暂大,试贴分')
    : partnerAfter ? (view.hand.some(c=>effSuit(c,trump)===lead.suit)?'队友还在后面 —— 先把分跟上,他压得住就是我们的'
                                                                  :'队友还在后面 —— 先把分垫上,他毙得下 / 压得住就是我们的')
    : '跟分(躲不掉的分先出)');
  // 3. 跟小 —— 保留实力
  const cheapF=buildFollow(view.hand,lead,trump,'cheap',null); const [cCat,cBeats]=judge(cheapF,'cheap');
  push(cheapF,cCat,cBeats,'跟小,保留实力');
  // 4. 垫牌 —— 断门时死保不出分、不出主(手上全是分或全是主时它也只能挑个最轻的)
  const disc=buildFollow(view.hand,lead,trump,'discard',null);
  const discPts=disc?countPoints(disc):0;
  const discTrump=disc&&disc.every(c=>effSuit(c,trump)==='T');
  const [xCat,xBeats]=judge(disc,'discard');
  push(disc,xCat,xBeats,
    discPts===0&&!discTrump ? '垫废牌,不送分也不拆主'
    : discTrump ? '没有废牌可垫,只能拆一张主'
    : '躲不掉,垫掉手上最轻的分牌');
  /* pairKeepCands:给拆对子的单张候选补不拆的替身(见 pairKeepAlt) */
  if(AIP.pairKeepCands&&lead.type==='single'){
    for(const c of cands.slice()){
      if(c.cards.length!==1) continue;
      const alt=pairKeepAlt(view,plays,c.cards[0]);
      if(alt) push([alt],c.cat,currentWinner([...plays,{seat:view.seat,cards:[alt]}],trump).seat===view.seat,'不拆手上的对子');
    }
  }
  let extraC=null;
  if(extra){
    const q=coachFollowPen(X,view,plays,extra);
    extraC={cards:extra,cat:q.cat,score:scorePlay(X,extra,q.cat,q.wins)-q.pen,reason:''};
    cands.push(extraC);
  }
  /* ruff2Plan(产品方 2026-09-29):第 2 家在副牌单张墩断门要毙时,用哪张主毙,先看后面两家这门断不断。
   *   · 第 3 家(对手)极高概率不断 → 用主分牌毙没问题(阈值要高:这门在外还多,倒推他断门概率极低);
   *   · 第 3 家断、第 4 家(队友)不断 → 主分牌毙是纯送:第 3 家拿主分牌一盖,分和牌权都走了。
   *     该用**盖过在外所有主分牌**的一张主,让他拿不到分、要牌权只能下更大的牌;小主毙同样会被主分牌盖走;
   *   · 两家都断 → 看队友够不够实力盖回来:贴副花分、氽废牌、或同样用盖过主分的主(交给打分,这里只不让主分牌去送)。
   * v0.7.32 的 followBeatsCheck 把「第 2 家用主分牌毙」变多了(test/diff-switch.js),这条把它按上面的口径管住。
   * 罚分 / 加成都乘「第 3 家断门的概率」(已知断门 = 1):他多半不断时几乎不起作用。 */
  if(AIP.ruff2Plan&&plays.length===1&&lead.type==='single'&&lead.suit!=='T'
     &&!view.hand.some(c=>effSuit(c,trump)===lead.suit)&&view.hand.some(c=>effSuit(c,trump)==='T')){
    const s3=(view.seat+1)%4, s4=(view.seat+2)%4;
    const pv=s=>X.voids[s]&&X.voids[s][lead.suit]?1:X.pVoidOf(s,lead.suit);
    const p3=pv(s3), p4=pv(s4);
    if(p3>=AIP.ruff2Low){
      let topPt=-1;
      for(const k in X.mem.unseen){ if(X.mem.unseen[k]<=0) continue; const u=keyToCard(k);
        if(effSuit(u,trump)==='T'&&cardPoints(u)>0) topPt=Math.max(topPt,ordIdx(u,trump)); }
      // 不拿王去封:0 分墩烧王与「王留到最后」相反(audit-lasttrick)
      const seal=view.hand.filter(c=>effSuit(c,trump)==='T'&&c.suit!=='X'&&cardPoints(c)===0&&ordIdx(c,trump)>topPt)
                          .sort((a,b)=>ordIdx(a,trump)-ordIdx(b,trump))[0];
      /* 这条只管「毙的话用哪张」,不管「毙不毙」:加成只在本来就打算毙(原先第一名是一张主)时给。
       * 第一版不设这道闸,diff-switch 量到「原来垫牌、改成拿主 A 毙」这墩守住 83% → 62%。 */
      const pre=cands.reduce((a,c)=>!a||c.score>a.score?c:a,null);
      const wantRuff=pre&&pre.cards.length===1&&effSuit(pre.cards[0],trump)==='T';
      if(seal) push([seal],'ruff',true,'下家多半也断这门 —— 毙到在外主分牌之上,他拿不到分、要牌权只能下更大的主',
                    wantRuff?-AIP.ruff2Seal*p3*(1-p4):0);
      for(const c of cands){
        if(c.cards.length!==1) continue;
        const x=c.cards[0]; if(effSuit(x,trump)!=='T') continue;
        if(cardPoints(x)>0) c.score-=AIP.ruff2Pt*p3;                     // 主分牌毙:下家一盖,连这张的分一起走
        else if(ordIdx(x,trump)<=topPt) c.score-=AIP.ruff2Low2*p3*(1-p4); // 小主毙:下家拿主分牌盖,分和牌权都是他的
      }
    }
  }
  /* feedPlan(产品方 2026-09-30「跟分需要一个对队友有大牌不仅盖过 #1、还能盖过 #3 的判断」):
   * 第 2 家、对手领副牌单张、我这手带分又不赢墩,而手里有便宜的不带分跟法(同门更小的 0 分牌;断门时 10 以下的 0 分副牌)时,
   * 贴不贴、贴多少按「贴上之后本队拿下这墩」的估计 p 决定 —— p 里有 #3 断门盖毙、庄家断门先验、领出信号(holdTopSignal)。
   *   p < feedLo:不贴;feedLo ≤ p < feedHi:最多贴 5;p ≥ feedHi:10 / K 也可以贴。
   * calib-feed 量过:旧打法跟不跟分几乎不随庄家位置变(16% / 18% / 18%),低 p 也跟 —— 跟分的选择不是由 p 驱动的。 */
  if(AIP.feedPlan&&plays.length===1&&lead.type==='single'&&lead.suit!=='T'&&X.partnerRemaining){
    const inLead=c=>effSuit(c,trump)===lead.suit;
    const haveSuit=view.hand.some(inLead);
    const cheapZero=view.hand.some(c=>cardPoints(c)===0&&(haveSuit?inLead(c)&&ordIdx(c,trump)<X.cur.cl.top:effSuit(c,trump)!=='T'&&c.rank<=10));
    /* 期望分那一项也换成校准过的 p:旧打分器用 pTeamWin 算 ev = p·gain − (1−p)·loss,在这里整体偏低,
     * 所以队友很可能拿下时(比如 #4 做庄、多半断门)它也不贴。不赢墩的单张候选(带不带分都算)按 Δp × (gain+loss) 补回;
     * gain、loss 都约等于贴后台面分。 */
    for(const c of cands){
      if(c.cards.length!==1||effSuit(c.cards[0],trump)==='T') continue;
      if(currentWinner([...plays,{seat:view.seat,cards:c.cards}],trump).seat===view.seat) continue;
      const tbl=X.ptsTable+countPoints(c.cards);
      c.score+=(feedP(X,view,plays,c.cards)-pTeamWin(X,c.cards,false))*2*tbl*(X.pw||1);
    }
    if(cheapZero){
      for(const c of cands){
        const pts=countPoints(c.cards); if(!pts||c.cards.length!==1||effSuit(c.cards[0],trump)==='T') continue;
        if(currentWinner([...plays,{seat:view.seat,cards:c.cards}],trump).seat===view.seat) continue;
        const p=feedP(X,view,plays,c.cards);
        const cap=p<AIP.feedLo?0:p<AIP.feedHi?5:99;
        if(pts>cap){ c.score-=AIP.feedPen; c.steer=(c.steer||0)+AIP.feedPen; }   // steer:引导罚分,教练评你出的牌时加回去
      }
    }
  }
  if(AIP.pairKeep&&lead.type==='single'){
    for(const c of cands.concat(extraC?[extraC]:[]))
      if(pairSplitCard(view.hand,c.cards)) c.score-=pairKeepCost(view.hand,c.cards[0],trump);
  }
  if(extraC) return {extraScore:extraC.score,extraCat:extraC.cat,extraSteer:extraC.steer||0};
  if(AIP.hfFollow){
    const K=hfCtx(view,X.mem,X.voids);
    for(const c of cands){ c.hfc=hfCorr('follow',hfFollowFeats(view,plays,c.cards,K,lead)); c.score+=AIP.hfFollow*c.hfc; }
  }
  cands.sort((a,b)=>b.score-a.score);
  const ctx={partnerWinning:X.partnerWinning,isLast:X.isLast,ptsTable:X.ptsTable,
             curSeat:X.cur.seat,curBoss:X.curBoss,leadSuit:lead.suit,phase:X.phase};
  if(cands.length){
    let best=cands[0];
    if(AIP.partnerRuffDump&&(AIP.partnerRuffDump===2||!X.isDecl)
       &&plays.length===1&&lead.type==='single'&&lead.suit!=='T'
       &&!X.partnerWinning&&X.partnerRemaining&&view.hand.length>AIP.egMaxCards
       &&countPoints(best.cards)===0
       &&X.pVoidOf(X.partnerSeat,lead.suit)>AIP.partnerRuffDumpPV){
      /* ruffDumpGate(产品方 2026-09-30):这条规则只看「队友多半断门会毙」,从不看**夹在中间的第 3 家** ——
       * 他也断门的话,他先毙,贴上去的分连同队友被迫出的牌一起白送;谁做庄(庄家多半断门)也不看。
       * 打开后要求「贴上之后本队拿下这墩」的估计(pTeamWin:含第 3 家断门盖毙、庄家断门先验)不低于门槛,否则不贴。 */
      const dumps=view.hand.filter(x=>cardPoints(x)>0&&isLegalFollow(view.hand,lead,[x],trump))
        .filter(x=>!AIP.ruffDumpGate||pTeamWin(X,[x],false)>=AIP.ruffDumpGate)
        .filter(x=>{ if(!AIP.feedPlan) return true;            // 同 feedPlan 的分档:p 不够不贴,不够高只贴 5
          const p=feedP(X,view,plays,[x]); return p>=AIP.feedLo&&(cardPoints(x)<=5||p>=AIP.feedHi); })
        .map(x=>({x,s:coachScoreFollow(view,plays,[x])})).sort((a,b)=>b.s-a.s);
      if(dumps.length) best={cards:[dumps[0].x],cat:'dump',score:dumps[0].s,
        reason:`队友多半断这门、会毙 —— 先把这 ${cardPoints(dumps[0].x)} 分贴上去`};
    }
    /* 跟牌快修(followFix,11-08,产品方 + 玩家出牌标记):真人牌谱里 AI 座位 ——
     *   P1「对手暂大、自己不压、有不带分的牌却送副牌分」占跟牌 3.3%(真人 1.4%);
     *   P2「断门有主却不毙(对手暂大或台面有分)」27%(真人 15%),其中 116 次还顺手垫了分。
     * 位 2:断门、有主、对手暂大或台面有分、首选不是主 → 改用最好的那手毙(首选带分时一律改;不带分时毙的分差在 followFixMargin 内才改)。
     * 位 1:对手暂大、首选不压、出的是副牌分牌、这墩本队拿下的估计 < followFixP、有不带分的合法牌 → 改出最好的不带分那手。0 = 旧行为。 */
    if(AIP.followFix&&lead.type==='single'&&best.cards.length===1&&!X.partnerWinning){
      const c=best.cards[0], cPts=cardPoints(c), wins=x=>currentWinner([...plays,{seat:view.seat,cards:[x]}],trump).seat===view.seat;
      const voidS=lead.suit!=='T'&&!view.hand.some(x=>effSuit(x,trump)===lead.suit);
      let fixed=false;
      if(AIP.followFix&2&&voidS&&effSuit(c,trump)!=='T'&&view.hand.some(x=>effSuit(x,trump)==='T')){
        const ruffs=cands.filter(q=>q.cards.length===1&&effSuit(q.cards[0],trump)==='T'&&wins(q.cards[0]));
        // 位 4:只在「垫上去本队拿下」的估计 < followFixP 时改毙(队友多半救不回来);不开位 4 = 一律改
        if(ruffs.length&&(cPts>0||ruffs[0].score>=best.score-AIP.followFixMargin)&&(!(AIP.followFix&4)||pTeamWin(X,[c],false)<AIP.followFixP)){
          best={...ruffs[0],reason:'这门断了 —— 毙下来,不往对手那里垫'}; fixed=true; }
      }
      if(!fixed&&AIP.followFix&1&&(effSuit(c,trump)!=='T'||AIP.flagFix&8)&&cPts>0&&!wins(c)&&(AIP.followFate||pTeamWin(X,[c],false)<AIP.followFixP)){
        // 位 8:替上去的那张不能是 A、也不能是同门里比原来那张大的 —— 否则 ♥A K 10 被领 A 压死时会拿 A 去换 10(自测「副门被压死时出10留A+K」)。
        // (先试过 cheapKey 比大小:跨花色比较不可靠,pool −0.21 ±0.21 分 / −0.010 ±0.005 级)
        const cheapOK=q=>{ const a=q.cards[0];
          if(effSuit(c,trump)==='T') return a.suit!=='X'&&a.rank!==trump.rank&&a.rank!==14;   // 主牌分(flagFix 8):别拿王 / 级牌 / 主 A 去换
          if(!(AIP.followFix&8)) return true;
          return a.rank!==14&&!(effSuit(a,trump)===effSuit(c,trump)&&ordIdx(a,trump)>ordIdx(c,trump)); };
        const alt=cands.filter(q=>q.cards.length===1&&cardPoints(q.cards[0])===0&&cheapOK(q))[0]
          ||(()=>{ const xs=view.hand.filter(x=>cardPoints(x)===0&&isLegalFollow(view.hand,lead,[x],trump)&&cheapOK({cards:[x]})).sort((a,b)=>ordIdx(a,trump)-ordIdx(b,trump));
                   return xs.length?{cards:[xs[0]],cat:'cheap',score:best.score}:null; })();
        let keep=!!alt;
        if(alt&&AIP.followFate){                      // 现在贴 vs 留着:两边都按「本队最后拿到的分」算
          const B=X._B!==undefined?X._B:(X._B=makeBelief(X.view||view,plays,AIP.beliefM)), tbl=X.ptsTable||0;
          const evDump=pTeamWin(X,[c],false)*(tbl+cPts), evKeep=pTeamWin(X,alt.cards,false)*tbl+fateP(view,c,B)*cPts;
          keep=evKeep>evDump+AIP.followFateMargin;
        }
        if(keep) best={...alt,reason:'这墩多半是对手的 —— 不带分的先出,分留着'};
      }
    }
    /* flagFix 1 / 2:毙小主几乎不增胜算 → 垫;毙小主多半被盖、台面够大 → 用能稳住的那张主(设防) */
    const bestBeats=best.cards.length===1&&currentWinner([...plays,{seat:view.seat,cards:best.cards}],trump).seat===view.seat;
    /* flagFix 位 256(11-11 产品方 6a0c5aca 第 8 / 15 墩:跟 ♥10 指望队友,两次被北用王拦下):带分的牌压住当前、后手还有对手,
     * 校准后的本队拿下 < followFixP → 改出不带分的牌(压或不压,按价值挑)。 */
    if(AIP.flagFix&256&&lead.type==='single'&&best.cards.length===1&&!X.isLast&&bestBeats&&cardPoints(best.cards[0])>0){
      const pB0=pTeamWin(X,best.cards,true), pA=calBeatPt(pB0);
      if(pA<AIP.followFixP){
        const BC=beatCostCtx(view,plays,X);
        const alts=view.hand.filter(x=>cardPoints(x)===0&&isLegalFollow(view.hand,lead,[x],trump))
          .map(x=>{ const bx=currentWinner([...plays,{seat:view.seat,cards:[x]}],trump).seat===view.seat, p=pTeamWin(X,[x],bx);
            return {x,p,v:p*BC.W-BC.cost(x)}; }).sort((a,b)=>(b.v-a.v)||(ordIdx(a.x,trump)-ordIdx(b.x,trump)));
        if(alts.length) best={cards:[alts[0].x],cat:'cheap',score:best.score,reason:`这张分压住了也多半拿不住(估 ${Math.round(100*pB0)}%,同类实际约 ${Math.round(100*pA)}%)—— 出不带分的`};
      }
    }
    /* flagFix 位 1024(11-11 产品方 f249e48c 第 14 墩:末家为 0 分的墩出大王):末家吃这墩要动王 / 主级牌 / A,而这墩的分不值它的代价 → 不吃,出最小的不带分牌。 */
    if(AIP.flagFix&1024&&X.isLast&&lead.type==='single'&&best.cards.length===1&&bestBeats&&!X.partnerWinning){
      const BC=beatCostCtx(view,plays,X), c0=best.cards[0], tbl=(X.ptsTable||0)+cardPoints(c0);
      if(BC.cost(c0)>tbl){
        const cheaper=view.hand.filter(x=>isLegalFollow(view.hand,lead,[x],trump)&&currentWinner([...plays,{seat:view.seat,cards:[x]}],trump).seat===view.seat&&BC.cost(x)<=tbl)
          .sort((a,b)=>ordIdx(a,trump)-ordIdx(b,trump));
        const dvL=discardVal(view.hand,trump);   // 垫牌那把尺子(跨花色可比;不垫主、不拆对、造缺)
        const lo=view.hand.filter(x=>isLegalFollow(view.hand,lead,[x],trump)&&cardPoints(x)===0&&currentWinner([...plays,{seat:view.seat,cards:[x]}],trump).seat!==view.seat)
          .sort((a,b)=>dvL(a)-dvL(b))[0];
        if(cheaper.length) best={cards:[cheaper[0]],cat:'beat',score:best.score,reason:'最后一手,用够用的那张吃'};
        else if(lo) best={cards:[lo],cat:'cheap',score:best.score,reason:`这墩只有 ${tbl} 分,不值得动${c0.suit==='X'?'王':'这张大牌'} —— 留着抢后面(和底牌)`};
      }
    }
    if(AIP.flagFix&16&&lead.type==='single'&&best.cards.length===1&&!X.isLast&&(bestBeats||(AIP.flagFix&64&&!X.partnerWinning)||(AIP.flagFix&128&&X.partnerWinning))){
      const legal=view.hand.filter(x=>isLegalFollow(view.hand,lead,[x],trump));
      const beatsC=x=>currentWinner([...plays,{seat:view.seat,cards:[x]}],trump).seat===view.seat;
      const pB=pTeamWin(X,best.cards,bestBeats);
      const los=bestBeats?legal.filter(x=>!beatsC(x)).sort((a,b)=>(cardPoints(a)-cardPoints(b))||(ordIdx(a,trump)-ordIdx(b,trump))):[best.cards[0]];
      const lo=los.length?los[0]:null, pL=lo?(bestBeats?pTeamWin(X,[lo],false):pB):null;
      if(!bestBeats||(cardPoints(best.cards[0])===0&&(pB<0.5||(pL!==null&&pB-pL<AIP.ruffFixGain)))){
        const BC=beatCostCtx(view,plays,X), cost=BC.cost, W=BC.W, base=pL===null?0:pL;
        const his=legal.filter(beatsC).map(x=>({x,p:pTeamWin(X,[x],true)})).filter(o=>cardPoints(o.x)===0||o.p>=0.8)
          .map(o=>({...o,v:(o.p-base)*W-cost(o.x)})).sort((a,b)=>(b.v-a.v)||(ordIdx(a.x,trump)-ordIdx(b.x,trump)));
        const hi=his[0];
        if(hi&&hi.v>0&&hi.p>=pB&&(pL===null||hi.p-pL>=AIP.beatHiGain)&&(bestBeats||hi.p>=AIP.beatHoldMin))
          best={cards:[hi.x],cat:'beat',score:best.score,reason:hi.p>=0.5?`压就压到稳住(本队拿下 ${Math.round(100*hi.p)}%,原来那张 ${Math.round(100*pB)}%)`:`压一张够分量的,逼后手拿大牌来换(本队拿下 ${Math.round(100*hi.p)}%,不压 ${Math.round(100*base)}%)`};
        else if(bestBeats&&lo&&pB-pL<AIP.ruffFixGain)
          best={cards:[lo],cat:'cheap',score:best.score,reason:`压也多半被盖(本队拿下 压 ${Math.round(100*pB)}% / 不压 ${Math.round(100*pL)}%)—— 不争,留着`};
      }
    }
    else if((AIP.flagFix&3)&&lead.type==='single'&&lead.suit!=='T'&&best.cards.length===1&&!X.isLast
       &&effSuit(best.cards[0],trump)==='T'&&!view.hand.some(x=>effSuit(x,trump)===lead.suit)
       &&currentWinner([...plays,{seat:view.seat,cards:best.cards}],trump).seat===view.seat){
      const r0=best.cards[0], tbl=X.ptsTable||0, pR=pTeamWin(X,[r0],true);
      let done=false;
      if(AIP.flagFix&2&&pR<0.5&&tbl>=AIP.ruffFixHiPts){
        const hi=view.hand.filter(x=>effSuit(x,trump)==='T'&&ordIdx(x,trump)>ordIdx(r0,trump)).sort((a,b)=>ordIdx(a,trump)-ordIdx(b,trump))
          .find(x=>pTeamWin(X,[x],true)>=AIP.ruffFixHiP);
        if(hi){ best={cards:[hi],cat:'ruff',score:best.score,reason:'后手会盖毙 —— 毙就毙到稳住为止'}; done=true; }
      }
      if(!done&&AIP.flagFix&1&&cardPoints(r0)===0){   // 毙的那张带分 = 往本队墩里贴主分,不动
        const ds=view.hand.filter(x=>effSuit(x,trump)!=='T'&&cardPoints(x)===0).sort((a,b)=>ordIdx(a,trump)-ordIdx(b,trump));
        if(ds.length){ const pD=pTeamWin(X,[ds[0]],false), g=pR-pD;
          if(g<AIP.ruffFixGain||(AIP.ruffFixPts>0&&g*tbl<AIP.ruffFixPts))
            best={cards:[ds[0]],cat:'cheap',score:best.score,reason:`毙了也不多赢(本队拿下 毙 ${Math.round(100*pR)}% / 垫 ${Math.round(100*pD)}%)—— 主留着,垫一张小的`}; }
      }
    }
    /* kittyGuard 1:后期(剩 ≤ kgEnd 张、还不是最后一墩)首选要用掉手里**唯一**一张稳吃末墩的牌 → 和末墩价值比:
     * 这墩多拿的分(台面 + 10)×(用它 − 不用它的本队拿下)不够 → 出别的(不带分的优先,垫牌那把尺子)。 */
    if(AIP.kittyGuard&1&&lead.type==='single'&&best.cards.length===1&&view.hand.length>1&&view.hand.length<=AIP.kgEnd){
      const LW=lastWinnerInfo(view);
      if(LW.sure.length===1&&LW.sure[0].id===best.cards[0].id&&LW.V>0){
        const others=view.hand.filter(x=>x.id!==best.cards[0].id&&isLegalFollow(view.hand,lead,[x],trump));
        if(others.length){
          const dvK=discardVal(view.hand,trump);
          const alt=others.slice().sort((a,b)=>(cardPoints(a)-cardPoints(b))||(dvK(a)-dvK(b)))[0];
          const pU=pTeamWin(X,best.cards,true), pN=pTeamWin(X,[alt],currentWinner([...plays,{seat:view.seat,cards:[alt]}],trump).seat===view.seat);
          const gain=(pU-pN)*((X.ptsTable||0)+cardPoints(alt)+10);
          if(gain<LW.V) best={cards:[alt],cat:'cheap',score:best.score,reason:`这张留着守末墩(底的价值约 ${LW.V} 分)—— 这墩不值得用它`};
        }
      }
    }
    const eg=endgameSearch(view,plays,cands.slice(0,AIP.egMaxCands));
    if(eg){
      const cur=eg.find(o=>o.cards===best.cards);
      let top=egOverride(eg,cur);
      /* flagFix 4:首选不带分时,搜索不能把它改判成「贴分、自己不压、本队拿下 < followFixP」的那手(样本少时搜索会这么改) */
      const oppVoidBehind=()=>{ const vd=makeVoids((view.history||[]).slice(0,(view.history||[]).length-plays.length),trump);
        return (X.remaining||[]).some(q=>q%2!==view.seat%2&&vd[q]&&vd[q][lead.suit]); };
      if(top&&AIP.flagFix&4&&lead.type==='single'&&top.cards.length===1&&countPoints(best.cards)===0&&cardPoints(top.cards[0])>0&&(AIP.flagFix&32||oppVoidBehind())
         &&currentWinner([...plays,{seat:view.seat,cards:top.cards}],trump).seat!==view.seat&&pTeamWin(X,top.cards,false)<AIP.followFixP) top=null;
      if(top){
        const c=cands.find(x=>x.cards===top.cards);
        if(c) best={...c,reason:'收官推演:'+c.reason+`(${eg.samples}样本,净升 ${top.u.toFixed(2)} 级)`};
      }else if(cur) best={...best,reason:best.reason+`(收官推演确认,净升 ${cur.u.toFixed(2)} 级)`};
    }
    // eg:推演结果原样带出去给教练对账(v0.7.31;只多带一个字段,决策不变)
    return {...best,cands,ctx,eg:eg||null};
  }
  return {cards:genFollow(view.hand,lead,trump,rng(view.seat+1)),reason:'兜底',score:0,cands:[],ctx};
}

// 教练用:给任意一手(合法)跟牌打分,与 aiChooseFollow 同一套标尺
function coachScoreFollow(view, plays, cards){
  const X=followCtx(view,plays);
  const cl=classify(cards,X.trump);
  let wouldWin=false;
  if(cl&&structMatches(cl,X.lead)){
    if(cl.suit===X.cur.cl.suit) wouldWin=cl.top>X.cur.cl.top;
    else if(cl.suit==='T') wouldWin=true;
  }
  let cat='cheap';
  if(wouldWin) cat=(cl&&cl.suit==='T'&&X.lead.suit!=='T')?'ruff':'over';
  else if(countPoints(cards)) cat='dump';
  else if(cards.some(c=>effSuit(c,X.trump)!==X.lead.suit)) cat='discard';
  let s=scorePlay(X,cards,cat,wouldWin);
  if(X.partnerWinning&&wouldWin) s-=5;          // 压过自己队友略减分
  return s;
}

// ---- 领出共享上下文与评分(AI 与教练同一标尺) ----
function leadCtx(view){
  const trump=view.trump;
  const mem=makeMemory(view);
  const voids=makeVoids(view.history||[],trump);
  const myTeam=view.seat%2;
  const reads=makeReads(view.history||[],trump);
  const pVoidOf=makeVoidProb(reads,mem,trump,view.hand.length,{declSeat:view.declSeat,me:view.seat});
  const holdRange=makeHoldRange(reads,mem,trump,view.hand.length);
  const partnerAce=partnerAceRead(view.history||[],trump,view.seat);
  // 从布尔改成概率:「对手可能缺这门」现在是个数,降权也就按比例来
  const oppVoidP=s=>Math.max(...[0,1,2,3].filter(p=>p%2!==myTeam).map(p=>pVoidOf(p,s)),0);
  const oppVoid=s=>oppVoidP(s)>0.5;
  const partnerVoidP=s=>pVoidOf((view.seat+2)%4,s);
  const partnerVoid=s=>partnerVoidP(s)>0.5;
  const nTrump=view.hand.filter(c=>effSuit(c,trump)==='T').length;
  let unseenTot=0; for(const uk in mem.unseen) unseenTot+=Math.max(0,mem.unseen[uk]);
  const isDecl=view.declSeat!==undefined&&view.declSeat>=0&&view.declSeat%2===myTeam;
  const rs=roundScore(view);
  const L0={trump,mem,voids,oppVoid,partnerVoid,oppVoidP,partnerVoidP,reads,pVoidOf,
          seat:view.seat,declSeat:view.declSeat,holdRange,partnerAce,
          nTrump,isDecl,hand:view.hand,buriedKnown:view.buriedKnown,
          phase:phaseOf(view.hand.length),leading:true,
          def:rs.def,live:rs.live,
          isLast:false,partnerRemaining:true,
          /* v0.5.8:旧版这里硬编码 [1,3] —— 座位 1 或 3 领出时,
           * 「剩余对手」里装的是自己和队友。领出侧原先没有函数读它,
           * 所以一直没暴露;leadWinP 要用 pSurvive,必须先修好。 */
          remainingOpp:[0,1,2,3].filter(x=>x%2!==view.seat%2),
          /* pSurvive 要用:「某一家大约占未见牌的几分之一」。
           * 开局未见 83 张、每家 25 → 3.3;收官未见 23 张、每家 5 → 4.6。 */
          shareDenom:clamp(unseenTot/Math.max(1,view.hand.length),2,8),
          ptsTable:0,partnerWinning:false,certainty:0.5,oppRuffRisk:false,view};
  // 阶梯目标要含那笔待翻倍的底分 —— kittyProjection 要用 L0 的 hand/mem,所以放在构造之后
  L0.pw=pointWeight(rs.def+kittyProjection(L0),rs.live);
  return L0;
}

// 领出一手稳赢的副牌,这一墩能收多少分的期望
// ≈ 队友送分的期望 + 对手被迫漏分的期望,再乘上「不被毙掉」的概率
function leadPointsEV(L, cl, cards){
  const {trump,mem}=L;
  const rem=unseenPointsIn(mem,cl.suit,trump);
  const pPartnerVoid=L.partnerVoidP?L.partnerVoidP(cl.suit):(L.partnerVoid(cl.suit)?0.9:0.12);
  const size=cards.length;
  // 这门在外的分,大约 1/3 在队友手里;队友不缺门才送得出来
  const fromPartner=rem*0.33*(1-pPartnerVoid)*Math.min(1,size*0.8);
  const fromOpp=rem*0.33*0.35*Math.min(1,size*0.8);   // 对手只在被迫时漏
  // 主牌是所有人都攥着不放的一门:领出主牌时,队友不会把主 K 贴上来(他要留着毙牌),
  // 对手也只会跟最小的主。副牌那套「1/3 在队友手里、他会送过来」的估计在主牌上明显偏高,
  // 不打这个折的话,「领出一张大怪」会因为主门在外分多而拿到虚高的收益。
  return (fromPartner+fromOpp)*(cl.suit==='T'?AIP.leadTrumpEVScale:1);
}

/* 「队友多半握着这门的 A」(v4.7)。
 * 依据:队友**领出 K**、而这门的 A 当时还没露面,他还赢下了这一墩 ——
 * 一个理智的人不会把 K 顶到一张在外的 A 上去,除非那张 A 就在他自己手里。
 * 推断成立之后,我再出这门的小牌甚至分牌就不是「探路」而是**贴分**:
 * 牌权本来就会回到队友手上。
 */
function partnerAceRead(history, trump, seat){
  const out={}, partner=(seat+2)%4;
  for(let i=0;i+3<history.length;i+=4){
    const trick=history.slice(i,i+4);
    const lead=classify(trick[0].cards,trump);
    if(!lead||lead.suit==='T'||lead.type!=='single') continue;
    if(trick[0].seat!==partner||trick[0].cards[0].rank!==13) continue;
    // 这一墩之前,这门的 A 露过面吗?露过就没什么可推的了
    const seenA=history.slice(0,i).some(p=>p.cards.some(c=>
      effSuit(c,trump)===lead.suit&&c.rank===14));
    if(seenA) continue;
    if(resolveTrick(trick,trump).winner===partner) out[lead.suit]=true;
  }
  return out;
}

/* ============================================================
 * 钓主 —— v0.5.9 的诊断:**这个函数把两件不同的事写成了一件。**
 *
 * 沪语里的「钓王」是:用小将牌**寻求队友支持接过牌权**,或者**让度牌权给对手领出**。
 * 而这个函数的主项 `drawOut` 算的是「逼对手消耗主牌」—— 那是**钓主**,是另一回事,
 * 而且它要用**大主**才成立:领出一张小主,两个对手各跟一张他们**最小的**主,
 * 大主一张不掉。我用一张小主换他们两张小主,没有任何优势被兑现。
 * `tiaoDrawUnit = 7` 每逼出一张的收益,大半是虚的。
 *
 * v0.5.9 沿着旧思路试了三条,全部记在这里,免得下次再走一遍:
 *
 *   ① `tiaoUseExp` 用期望张数代替硬下界 —— **保留**。旧版的 `holdRange(p,'T').lo`
 *      只有在别的门都被演绎压低后才为正,也就是牌快打完的时候;插桩 400 局,
 *      钓主 95.1% 发生在 end 阶段,而设计文档写的是「钓主是中盘战术」。
 *      「对手还有没有主可跟」在中盘是统计事实,不是演绎。改完 mid 占比 9.8% → 14.3%,
 *      症状指标基本不动(领出方输掉 55.4% → 54.1%)。这一条是**信息口径**的修正,不是药。
 *   ② `tiaoEdgeVsOne` 修「一家比两家」的偏差 —— **否掉**(见 AIP 注释)。
 *      诊断没错(edge 均值 −18.8,tiaoNoEdge 永久生效),但把闸门打开只是让钓主
 *      从 174 次涨到 475 次,**末家用分牌赢反而从 4.5% 涨到 8.3%**。
 *   ③ `tiaoUnlock` 把收益接到「解锁我方副牌钢板」上 —— **否掉**,量太小,形同虚设。
 *
 * **下一步该怎么改(还没做,见 DESIGN.md §7):**
 * 病根在 `leadWinP`。它用 `pSurvive(这一手, 两个对手)` 算「我这张活不活得下来」,
 * 于是**队友把它压过去和对手把它压过去被算成同一件事**。可对钓主来说,
 * 队友接过去正是**目的**,不是失败。所以领出侧的牌权概率应该是
 *     pTeam = P(两个对手都压不过) + P(有对手压过) × P(队友再压回来)
 * 用它去乘 `leadTempo`、去收 `leadWeakTrump×(1−p)` 的罚分,
 * 「小主换牌权」的价值就自然出来了 —— 判据是**队友有没有更大的主**,
 * 而不是「能逼对手吐几张」。到那时 `drawOut` 这一项应该整个删掉,
 * 让钓主的两种打法 —— 消耗型(要大主)和让渡型(要队友)—— 彻底分开计价。
 * ============================================================ */

/* 钓主(v4.7)—— 设计文档 §7 欠了两版的那条。
 *
 * 它一直做不了,是因为判据要的是「对手手上**还有没有**主牌」,而模型只有上界没有下界。
 * makeHoldRange 补上下界之后就能算了:
 *
 *   逼消耗 —— 对手在主门的**下界**之和 > 0,说明他们**必须**跟主。
 *             每逼出一张,我方的主牌优势就兑现一分;没有优势时逼出来是替对手清场,
 *             所以乘上 drawTrumpValue 的符号。
 *   过牌权 —— 队友还有主(下界>0)、且在外压得住这张的大主更可能在他那边时,
 *             这一墩多半由队友收走,牌权就此过渡到他手上,他的副色好牌可以出手。
 *
 * 代价那一侧不用另算:低主的 futureValue、leadWeakTrump 折扣、以及
 * LEAD_PWIN.single 的牌权项都已经在打分里,这里只补收益。
 * 带开关 AIP.tiaoWang,便于单组件消融。
 */
/* 各家在某门的**期望张数**,再用演绎出来的区间夹一下(v0.5.9)。
 *
 * 这是 tiaoWangValue 从「收官专用」变回「中盘战术」的关键。旧版用的是硬下界
 * `holdRange(p,'T').lo = max(0, 手牌数 − Σ其他门上界)` —— 它只有在**别的门都被演绎压低**
 * 之后才为正,也就是牌快打完的时候。插桩 400 局:钓主领出 451 次,**95.1% 在 end 阶段**,
 * mid 只有 22 次,open 一次都没有。设计文档里写着「钓主是中盘战术」,
 * 而实现要的那个信息只有收官才有 —— 意图和约束从一开始就对不上。
 *
 * 「对手手上还有没有主可跟」在中盘是一件**统计事实**,不是一条演绎。用期望张数:
 *     E[他在这门的张数] = 这门在外的张数 × (他的手牌数 / 未见总数)
 * 再 clamp 进 [lo, hi] —— 硬演绎仍然收紧它,只是不再是唯一的信息来源。
 */
function expHoldIn(L, seat, suitEff){
  const {mem,trump}=L;
  let unseenTot=0, inSuit=0;
  for(const k in mem.unseen){
    const n=mem.unseen[k]; if(n<=0) continue;
    unseenTot+=n;
    if(effSuit(keyToCard(k),trump)===suitEff) inSuit+=n;
  }
  if(unseenTot<=0) return 0;
  const hl=(L.hand||[]).length;
  const raw=inSuit*Math.min(1,hl/unseenTot);
  if(!L.holdRange) return raw;
  const {lo,hi}=L.holdRange(seat,suitEff);
  return clamp(raw,lo,hi);
}

function tiaoWangValue(L, cl, cards){
  if(!AIP.tiaoWang||cl.suit!=='T'||cl.type!=='single') return 0;
  if(cards.some(c=>c.suit==='X')) return 0;          // 不拿大小王去调,那是自废武功
  if(!L.holdRange||L.seat===undefined) return 0;
  const opps=[0,1,2,3].filter(p=>p%2!==L.seat%2);
  const oppHi=opps.reduce((a,p)=>a+L.holdRange(p,'T').hi,0);
  if(oppHi<=0) return 0;                              // 对手主已断:调过去只是白送牌权
  const partner=(L.seat+2)%4;
  // v0.5.9:逼消耗改用期望张数(tiaoUseExp=0 退回旧的硬下界口径)
  const oppLo=opps.reduce((a,p)=>a+L.holdRange(p,'T').lo,0);
  const oppN=AIP.tiaoUseExp?opps.reduce((a,p)=>a+expHoldIn(L,p,'T'),0):oppLo;
  const ptN =AIP.tiaoUseExp?expHoldIn(L,partner,'T'):L.holdRange(partner,'T').lo;
  // v0.5.9:判据用 trumpEdgeCount(一家比一家),不是 drawTrumpValue(一家比两家、恒为负)
  const edge=AIP.tiaoEdgeVsOne?trumpEdgeCount(L):drawTrumpValue(L);
  // 每家最多被逼出一张(这一墩每人只出一张),所以封顶在 2
  /* v0.6.0:`drawOut` 是**钓主**的逻辑,不是钓主的。领出一张小主,两个对手各跟一张
   * 他们**最小的**主,大主一张不掉 —— 我用一张小主换他们两张小主,没有优势被兑现。
   * 真正该驱动钓主的是「队友接不接得住」,那件事现在由 leadWinP 的 pTeam 表达。
   * tiaoDrawOut=0 即整项关掉,让钓主的消耗型(要大主、走 drawTrumpValue)和让渡型(要队友)分开计价。 */
  const drawOut=AIP.tiaoDrawOut
    ? Math.min(oppN,2)*AIP.tiaoDrawUnit*(edge>0?1:AIP.tiaoNoEdge) : 0;
  /* 逼出主牌到底解锁了什么(v0.5.9)。
   * 旧版 tiaoDrawUnit 是个常数 7,不看「我有什么东西在等着对手的主被抽干」。
   * 钓主真正保护的是**我手上的副牌钢板** —— 它们现在随时可能被毙,
   * 对手主牌越少,它们越接近真钢板。bossUnits / reserveHold 都是现成的:
   * reserveHold 对副牌算的正是「不被毙掉」的概率,1−它就是这一手现在的被毙风险。
   * 抽掉 drawn/(oppN) 这个比例的主,风险按同比例下降。 */
  let unlock=0;
  if(AIP.tiaoUnlock&&oppN>0){
    const drawn=Math.min(oppN,2)/oppN;
    for(const u of bossUnits(L)){
      if(u.suit==='T') continue;
      unlock+=u.val*(1-reserveHold(u,L))*drawn;
    }
    unlock*=AIP.tiaoUnlock*(edge>0?1:AIP.tiaoNoEdge);
  }
  // 牌权过渡:在外压得住这张的主,有多大比例可能在队友那边
  const {higher}=unseenBeats(L.mem,{suit:'T',top:cl.top,type:'single'},L.trump);
  const share=ptN+oppN>0?ptN/(ptN+oppN):0;
  // leadTempoSplit 打开时,「队友接过去之后兑现什么」由 leadTempo 统一算,这里不再重复记
  const handoff=AIP.leadTempoSplit?0
    :higher>0?(ptN>=1?1:AIP.tiaoNoPartnerT)*share*AIP.oppTempo*AIP.tiaoHandoff:0;
  return AIP.tiaoWang*(drawOut+unlock+handoff);
}

/* 领出的牌权项(v4)。
 * v3 里 tempoValue / bossUnits 只在 scorePlay(跟牌)里用,scoreLeadPlay 完全没有这一项 ——
 * 可领出恰恰是牌权最该计价的地方:领出赢下 = 保住牌权继续兑现手上的钢板单元,
 * 领出输掉 = 把牌权交给对手,他去兑现他的,我还可能被逼贴分。
 * 这就是「不考虑牌权」那条观察的直接来源。
 * 和跟牌侧同一个口径:只算**打完这一手之后还剩**的单元,避免和 futureValue 重复计价。
 */
function leadTempo(L, cards, pWin, pMine){
  if(AIP.tempoModel){
    const pm=pMine!==undefined?pMine:pWin, pPt=Math.max(0,pWin-pm);
    return (pm*leadChainValue(L,cards)+pPt*partnerCashValue(L)-(1-pWin)*oppChainValue(L))*AIP.leadTempoWeight;
  }
  if(AIP.leadTempoSplit&&pMine!==undefined){
    const pPt=Math.max(0,pWin-pMine);
    return (pMine*tempoValue(L,cards)+pPt*partnerCashValue(L)-(1-pWin)*AIP.oppTempo)*AIP.leadTempoWeight;
  }
  return (pWin*tempoValue(L,cards)-(1-pWin)*AIP.oppTempo)*AIP.leadTempoWeight;
}

/* 队友拿到牌权之后,他能兑现多少(v0.7.21,跨墩规划的第一层)。
 * 和 tempoValue(我自己的钢板单元)同一个量纲、同一种贴现 —— 只是换成**推断**队友手上有什么:
 *   ① 每门副牌里在外最大的那张(我手上没有更大的):他握着它的概率 × 这门能收的分 × 对手不断这门;
 *      他领 K 赢过(partnerAceRead)的门,按 0.9 算他有 A;
 *   ② 我断了、对手没断、我还有主的门:他领过来我毙,同样按能收的分计。
 * 概率全部来自 expHoldIn / pVoidOf,不是新假设。 */
function partnerCashValue(L){
  if(L._pcv!==undefined) return L._pcv;
  if(L.seat===undefined||!L.pVoidOf) return L._pcv=AIP.oppTempo;
  const {mem,trump}=L, partner=(L.seat+2)%4;
  const opps=[0,1,2,3].filter(p=>p%2!==L.seat%2);
  const myBy={}; (L.hand||[]).forEach(c=>{const su=effSuit(c,trump);(myBy[su]=myBy[su]||[]).push(c);});
  const myTrump=(myBy.T||[]).length;
  const vals=[];
  for(const su of ['S','H','D','C']){
    if(trump.suit===su) continue;
    const top=maxUnseenIdx(mem,su,trump);
    const cash=(Math.min(10,unseenPointsIn(mem,su,trump)*0.33)+1.2)*(1-L.oppVoidP(su));
    if(top>=0){
      const myTop=(myBy[su]||[]).reduce((m,c)=>Math.max(m,ordIdx(c,trump)),-1);
      if(myTop<top){
        const pn=expHoldIn(L,partner,su), on=opps.reduce((a,q)=>a+expHoldIn(L,q,su),0);
        let pHas=pn+on>0?pn/(pn+on):0;
        pHas*=1-L.pVoidOf(partner,su);
        if(L.partnerAce&&L.partnerAce[su]) pHas=Math.max(pHas,0.9);
        vals.push(pHas*cash);
      }
    }
    // 我断了这门、还有主:他领过来我毙
    if(!(myBy[su]||[]).length&&myTrump>0) vals.push((1-L.pVoidOf(partner,su))*cash*0.8);
  }
  vals.sort((a,b)=>b-a);
  let v=0,w=1; for(const x of vals){ v+=x*w; w*=AIP.tempoDecay; }
  return L._pcv=Math.min(v*AIP.partnerCashW,AIP.tempoCap);
}
// 领出这一手能拿下这墩的粗估概率(只用于给 Tempo 加权,不参与收益计算)
const LEAD_PWIN={throwBoss:0.95, boss:0.95, tractor:0.60, pair:0.45, single:0.25};

/* 钓主(v4)。
 * v3 里「领出主牌」和「领出副牌小牌」走同一条兜底分支,主牌只比副牌低一个常数 6,
 * 而低主的 futureValue 才 2.5~5 —— 实测 1529 次将牌领出里 562 次(37%)是低将牌,
 * 理由字符串全是「小牌探路」。一次这样的领出 = 白烧一张主 + 主动交出牌权,收益为零。
 * 这就是「用将牌消耗对手没有实际收益、不考虑牌权」那条观察的直接来源。
 *
 * 钓主的真正判据只有一条:**我的主牌能不能耗过两个对手手上的主牌**。
 *   对手预估剩余主牌 = 在外主牌总数 × (两个对手的手牌数 / 未见牌总数)
 *   edge = 我的主牌数 − 对手预估
 * edge > 0 才该吊,edge < 0 时领出主牌应当是负分。
 * 这同时替换掉 v3 里写死的 `score:46 主力雄厚,钓主清场` —— 那个常数无条件压过所有
 * 其他候选,而且根本不看对手还剩几张主。
 */
function drawTrumpValue(L){
  if(L._dt!==undefined) return L._dt;
  const {mem,trump}=L;
  /* 主牌按队算(trumpTeam,ai-progress 第四节第 12 项 A,产品方 ④「主牌价值问题最大」):(我 + 队友) − 两个对手,队友 / 对手的张数在信念世界里数
   * (亮主钉牌照用)。中盘 1242 个领出:和真实按队差的相关 旧式 0.497 → 0.751。旧式一家比两家、恒偏负(均值 −3.6 张),
   * 别的常数是围着这个偏差标的 —— 所以平移 trumpTeamShift 让均值和旧式对齐、只换进「谁真有主」的信息;trumpTeamScale 缩放波动。0 = 旧行为。 */
  if(AIP.trumpTeam&&L.view&&L.seat!==undefined){
    const sv=AIP.beliefDecl; AIP.beliefDecl=1;
    const B=makeBelief(L.view,[],AIP.beliefM); AIP.beliefDecl=sv;
    if(B&&B.worlds.length){
      const mate=(L.seat+2)%4, o1=(L.seat+1)%4, o2=(L.seat+3)%4, nT=h=>(h||[]).filter(c=>effSuit(c,trump)==='T').length;
      let d=0; for(const w of B.worlds) d+=L.nTrump+nT(w.hands[mate])-nT(w.hands[o1])-nT(w.hands[o2]);
      d/=B.worlds.length;
      return L._dt=clamp(AIP.drawTrumpUnit*(d-AIP.trumpTeamShift)*AIP.trumpTeamScale,-AIP.drawTrumpCap,AIP.drawTrumpCap);
    }
  }
  let unseenTotal=0, unseenTrump=0;
  for(const k in mem.unseen){
    const n=mem.unseen[k]; if(n<=0) continue;
    unseenTotal+=n;
    if(effSuit(keyToCard(k),trump)==='T') unseenTrump+=n;
  }
  if(unseenTotal<=0) return L._dt=0;
  const hl=(L.hand||[]).length;
  /* v0.5.9:**这条比的是一家对两家。**
   *
   * 旧式子 `oppTrump = 在外主牌 × (2×手牌数 / 未见总数)` 估的是**两个对手合计**的主牌,
   * 却拿它去减 `L.nTrump`(我**一家**的)。插桩 200 局:edge 的均值是
   * **开局 −18.7、中盘 −18.8、收官 −6.4** —— 几乎恒为负。后果有两层:
   *   ① `tiaoNoEdge`(0.3)在 ~100% 的局面下生效,钓主的收益被永久打三折;
   *   ② scoreLeadEV 的主牌支里 `Math.min(0,dt)` 是个 −19 的固定罚分,
   *      任何非钢板主牌领出先扣掉 19 分再谈。
   * 于是「钓主」在中盘永远打不过别的候选,95% 的钓主只能发生在 edge 回升到 −6 的收官段。
   *
   * 钓主本来就是**队的**问题:领一轮主,我出一张、队友出一张、两个对手各出一张 ——
   * 两边各消耗两张,谁先见底谁吃亏。所以正确的比较是
   *     我方(我 + 队友期望) − 对手方(两家期望)
   * 而队友的期望和一个对手的期望相等、正好抵消,化简就是
   *     我的主牌数 − **单家**期望主牌数
   * 也就是把那个 2 去掉。drawTrumpVsOne=0 退回旧行为。 */
  const share=AIP.drawTrumpVsOne?hl/unseenTotal:2*hl/unseenTotal;
  const oppTrump=unseenTrump*Math.min(1,share);
  return L._dt=clamp(AIP.drawTrumpUnit*(L.nTrump-oppTrump),-AIP.drawTrumpCap,AIP.drawTrumpCap);
}

/* 「我方主牌占不占优」这个**判据**(v0.5.9)。
 *
 * 和上面那个 drawTrumpValue 分开,是因为它们回答的是两个不同的问题:
 *   · drawTrumpValue 是一个**打分项**,它的量纲(drawTrumpUnit 6、cap 30)是围着
 *     那条「一家比两家」的偏差标定出来的 —— 直接把偏差修掉,正半边会突然放大,
 *     AI 变得过度钓主。实测:把 drawTrumpVsOne 打开影响打分项,
 *     配对对照 −0.85 分/局,庄家丢最后一墩 26.2% → 37.8%。**数值在补偿偏差,不能只修一半。**
 *   · 而 tiaoWangValue 里要的只是一个**符号**:我方主牌到底占不占优。
 *     那里必须比对,否则 edge 恒为负(实测均值 −18.8),tiaoNoEdge 永久生效。
 *
 * 所以判据单独算:领一轮主,我出一张、队友出一张、两个对手各出一张,两边各消耗两张。
 * 队友的期望和一个对手的期望抵消,化简就是 `我的主牌数 − 单家期望主牌数`。
 * 打分项那边的偏差留到 drawTrumpUnit 重标定时一起动(见 DESIGN.md §7)。
 */
function trumpEdgeCount(L){
  if(L._tec!==undefined) return L._tec;
  const {mem,trump}=L;
  let unseenTotal=0, unseenTrump=0;
  for(const k in mem.unseen){
    const n=mem.unseen[k]; if(n<=0) continue;
    unseenTotal+=n;
    if(effSuit(keyToCard(k),trump)==='T') unseenTrump+=n;
  }
  if(unseenTotal<=0) return L._tec=0;
  const hl=(L.hand||[]).length;
  return L._tec=L.nTrump-unseenTrump*Math.min(1,hl/unseenTotal);
}

/* 送毙(v4)—— 主打队友的断门。
 * v3 里全部的队内配合只有兜底分支的一句 `+8 队友缺这门,给他机会`,
 * 在一堆 20~60 分的候选里等于没有,而且它只是给已有候选加分,不是一类独立策略。
 * 现在按期望收益算:
 *   队友确实缺这门(pPartnerVoid)× 对手不缺这门(否则是送给对手毙)
 *   × ( 这一墩能收到的分 + 牌权回到我方的价值 )
 * 两个概率都来自 makeVoidProb / maxHoldIn 的软推断,不是新造的假设。
 * 带开关 AIP.feedRuff,便于单组件消融(设计文档 §6 的教训:先确认参数真的在起作用)。
 */
function feedRuffValue(L, cl, cards){
  if(!AIP.feedRuff||cl.suit==='T') return 0;
  // 带分送毙只在对手**不太可能**断这门时才成立 —— 否则是把分领进对手的断门(B1)
  if(countPoints(cards)>0&&(!AIP.feedRuffPts||(L.oppVoidP&&L.oppVoidP(cl.suit)>=0.5))) return 0;
  const pv=L.partnerVoidP?L.partnerVoidP(cl.suit):0;
  if(pv<AIP.feedRuffMinP) return 0;
  // 队友手上还得有主牌可毙 —— 在外一张主都没有时这条不成立
  const trAvail=unseenBeats(L.mem,{suit:'T',top:-1,type:'single'},L.trump).total;
  if(trAvail<=0) return 0;
  const oppNotVoid=1-(L.oppVoidP?L.oppVoidP(cl.suit):0);
  const rem=unseenPointsIn(L.mem,cl.suit,L.trump);
  const gain=Math.min(12,rem*0.33)+AIP.oppTempo     // 这墩的分 + 牌权留在我方
            +(AIP.feedRuffPts?countPoints(cards):0);  // 带分送毙:他毙下来,我这几分也归我方
  return AIP.feedRuff*pv*oppNotVoid*gain;
}

/* ============================================================
 * v0.5.8 ④⑥ —— 非钢板领出的统一期望分口径
 *
 * 旧版的 scoreLeadCore 其实是**两套完全不同的评分器**:
 *   · 钢板 / 甩牌 → leadPointsEV + pWin + tempo + futureValue,一套真的期望分模型;
 *   · 其余全部   → 一条手写常数式,唯一的牌力项是**负的一次项**:
 *         对子  20 − top×0.5 − pts×4 − …
 *         单张  16 − top×0.8 − pts×6 − …
 *
 * 后果一(反馈④):手上 ♣J♣J 和 ♣8♣8,打分 6.7 vs 8.2,差的 1.5 分**全部**来自
 * −top×0.5。打分器里根本没有「一对J 大概率压得住场、还能把对方的一对10 逼出来」
 * 这件事的位置 —— leadPointsEV 只在钢板分支被调用,LEAD_PWIN 又是按**牌型**
 * 写死的常数(pair 一律 0.45,不管是一对3 还是一对A)。
 *
 * 后果二(反馈⑥):非钢板候选之间只按「谁更小」排序,于是
 * probePenalty / tiaoWangValue / feedRuffValue / probeSafeBonus 全是往这条式子里
 * 加加减减的常数,彼此没有共同量纲 —— 这就是「按下一个冒出另一个」在领出侧的发源地。
 *
 * 现在改成和跟牌侧同一个式子:
 *     Score = p·Gain − (1−p)·Loss + Tempo − Future
 * p 由记牌直接算(pSurvive/pBeaterIn 是现成的,跟牌侧一直在用)。
 * p 一算出来,几个补丁就可以退休:
 *   · 小牌探路的 p 天然低 → 自动降权,probePenalty 不再需要;
 *   · 一对J 的 p 高于一对8 → 反馈④自动修好,−top×k 不再需要;
 *   · LEAD_PWIN 那张按牌型写死的常数表也不再需要(tempo 改用算出来的 p 加权)。
 * tiaoWangValue / feedRuffValue 保留:它们表达的是 EV 模型看不见的东西
 * (逼对手消耗主牌、把牌权交给队友去毙),不是这条式子的替代品。
 * ============================================================ */

// 这一手领出后,本队守住这墩的概率。复用跟牌侧的 pSurvive:
// 它已经把「在外有几张压得住」「谁可能缺门来毙」都算进去了。
function leadWinP(L, cl, cards){
  /* beliefSurv 位 8(2026-10-25):领出单张时同样在抽样世界里把本墩走完(teamWinBelief),对手压、队友救都在里面。 */
  const useB=(AIP.beliefSurv&8)&&L.view&&cards.length===1;
  const pb=useB?leadWinBelief(L,cards):null;
  const LS=Object.create(L);
  LS.ptsTable=countPoints(cards)+(unseenPointsIn(L.mem,cl.suit,L.trump)>0?5:0);
  LS.lead=null;                       // pSurvive 会退回用 cl.suit 当领出门,正确
  const mine=pSurvive(LS,cl,L.remainingOpp);
  if(!AIP.leadTeamP&&pb===null) return mine;
  /* v0.6.0 —— 领出侧的牌权概率问的应该是「**本队**赢不赢得下这墩」,
   * 而不是「**我这张**活不活得下来」。
   *
   * 这是「钓主没人接」的真正病根,而且它在领出侧、不在跟牌侧:
   * `pSurvive(这一手, 两个对手)` 把**队友把它压过去**和**对手把它压过去**
   * 算成同一件事 —— 都叫「没活下来」。可钓主的**目的**就是让队友接过去。
   * 于是「小主换牌权」在打分器里永远算不出正值,只能靠 tiaoWangValue 里那个
   * 虚的 drawOut(逼对手吐主)去凑,而领一张小主根本吐不出对手的大主(他跟最小的)。
   *
   *     pTeam = P(两个对手都压不过) + P(有对手压过) × P(队友再压回来)
   *
   * 判据由此变成**队友有没有更大的牌**,这正是钓主该问的问题。 */
  const p0=!AIP.leadTeamP?mine:clamp(mine+(1-mine)*partnerRescueP(L,cl),0.02,0.99);
  if(pb===null) return p0;
  /* 校准层(test/fit-leadcal.js,自对弈 400 副、19948 个领出单张候选;两折检验对数损失 0.589 → 0.537 / 0.599 → 0.534):
   * 跟牌的意愿模型直接搬到领出侧,主牌领出偏低(57% vs 实 68%)、两头偏极端 —— 以「抽样走完」和旧估计为底再拟一道。 */
  const w=AIP.leadCalW, lg=q=>{ q=clamp(q,0.005,0.995); return Math.log(q/(1-q)); };
  const tr=cl.suit==='T'?1:0, end=L.hand&&L.hand.length<=12?1:0;
  const z=w[0]+w[1]*lg(pb)+w[2]*lg(p0)+w[3]*tr+w[4]*end+w[5]*tr*lg(pb);
  return clamp(1/(1+Math.exp(-z)),0.02,0.99);
}

/* 「对手压过去了,队友还能不能压回来」(v0.6.0)。
 * 和跟牌侧的 pPartnerTakes 同一个问题、同一套坛子口径,只是领出时还没有台面信息:
 * 在外压得住我这一手的牌有多少张,其中多大比例按期望落在队友手上。
 * 再收一道 leadRescueDamp —— 队友要压过的是**对手打出的那张**(通常比我这张大),
 * 而且他未必肯为一墩空气花大牌。 */
function leadWinBelief(L, cards){
  const B=L._B!==undefined?L._B:(L._B=makeBelief(L.view,[],AIP.beliefM));
  if(!B) return null;
  const s=L.seat;
  const X={trump:L.trump,seat:s,view:L.view,plays:[],lead:classify(cards,L.trump),remaining:[(s+1)%4,(s+2)%4,(s+3)%4],isLast:false};
  return teamWinBelief(X,cards,B);
}
function partnerRescueP(L, cl){
  if(L.seat===undefined) return 0;
  const b=unseenBeats(L.mem,cl,L.trump);
  if(b.higher<=0) return 0;                     // 在外已无更大 —— 本来就赢了,不需要救
  const partner=(L.seat+2)%4;
  const opps=[0,1,2,3].filter(p=>p%2!==L.seat%2);
  const ptN=expHoldIn(L,partner,cl.suit);
  const oppN=opps.reduce((a,p)=>a+expHoldIn(L,p,cl.suit),0);
  if(ptN+oppN<=0) return 0;
  let share=ptN/(ptN+oppN);
  /* v0.7.1:这一墩是**怎么**输掉的,决定队友能不能救。
   * 旧版把两件事混成一个 share:队友在本门还有更大的牌。可只要有对手在这门断门,
   * 这墩就是被一张**主**盖走的 —— 队友手上那张本门的 A 一点用都没有,他要盖的是主。
   * 于是「明知对手断门、还带着分领这门」在打分器里能算出正的本队胜率。
   * 实测(正式版 150 局):带分领进已知断门、且当时另有门可领的,113 次,
   * 丢掉 88 次,送出 1245 分。
   * 按「这墩被毙掉的概率」把本门那一截折掉,只留下队友**毙回来**的那一截。
   * rescueRuffAware=0 即退回旧行为。 */
  const pRuff=cl.suit!=='T'&&L.oppVoidP?L.oppVoidP(cl.suit):0;
  share*=1-pRuff*AIP.rescueRuffAware;
  // 副牌:队友也可能是**毙**回来的,不必本门有大牌
  let ruff=0;
  if(cl.suit!=='T'&&L.partnerVoidP){
    const trAvail=unseenBeats(L.mem,{suit:'T',top:-1,type:'single'},L.trump).total;
    if(trAvail>0) ruff=L.partnerVoidP(cl.suit)*0.7;
  }
  return clamp((share+ruff-share*ruff)*AIP.leadRescueDamp,0,0.9);
}

// 这一墩输掉时送出去多少分:我出的分 + 赢的那个对手顺手掏出的分 + 队友被迫漏的分
function leadLossPoints(L, cl, cards){
  const share=unseenPointsIn(L.mem,cl.suit,L.trump)/3;
  const scale=cl.suit==='T'?AIP.leadTrumpEVScale:1;   // 主门人人攥着不放,同一个折
  return (Math.min(10,share*AIP.dumpOpp)+Math.min(3,share*0.15))*scale;
}

/* ============================================================
 * v0.6.1 —— 「不要主动领主牌」这条先验,从符号偏差里拿出来写明白
 *
 * v0.6.0 的实测结论是:`drawTrumpValue` 那个「一家比两家」的负偏差(均值 −18.8),
 * 实际扮演的是**一条强烈反对主动领主牌的先验**;把比较改对并重标定,三档全部掉分,
 * 庄家丢最后一墩从 28% 跳到 35%。也就是说先验是对的,只是藏错了地方。
 *
 * 藏在符号里有三个坏处:它的强度跟着一个**估错的量**走;它同时污染了钓主的正半边
 * (真该钓主时也被压住);而且没人看得出打分器里到底是什么在反对领主牌。
 *
 * 摊开来说,领一轮主牌的真实代价有两截:
 *   · **我这张**的留手价值 —— 已经在 `futureValue` 的 `trumpHold` 里,不重复算;
 *   · **队友被迫也跟出一张主** —— 这一截从来没人算过。领主牌逼四家各出一张:
 *     张数上两边打平,但我方那两张本来是留着毙牌和护底的,
 *     对手那两张往往是他们最小的(他们没有义务吐大牌)。所以这一轮**我方净亏一张主的期权**。
 * 代价按「队友手上还有主的概率」加权 —— 他要是主已断,这一截就不存在。
 * ============================================================ */
function trumpLeadPrior(L, cards){
  if(!AIP.trumpLeadPrior) return 0;
  const partner=(L.seat+2)%4;
  const ptN=L.seat===undefined?1:expHoldIn(L,partner,'T');
  const pHas=clamp(ptN,0,1);                       // 期望 ≥1 张就当他肯定还有主
  /* 我方主牌占优时这条代价要让路 —— 「逼队友也吐一张主」只在主牌稀缺时才是损失,
   * 主牌碾压的时候把双方一起清空恰恰是目的(那就是钓主)。
   * 所以按 dt 从满额线性退到 0:dt ≤ 0 全额,dt 顶到 drawTrumpCap 则完全豁免。 */
  const dt=drawTrumpValue(L);
  const scarce=clamp(1-dt/AIP.drawTrumpCap,0,1);
  /* 还要乘上「此刻攥着主牌到底值不值钱」。这条先验的全部理由是
   * 「我方那两张主本来留着毙牌和护底」—— 收官阶段底里没分时,那两件事都不存在了,
   * 攥着主牌毫无意义,该兑现就兑现。`phaseK` 正好是这个量:
   * 开局 1.0、中盘 0.7、收官则由底分决定(底分 0 → 0.15,底分 20 → ≈1.05)。 */
  const worth=phaseK(L);
  // 张数上封顶在 2:再长的一手,队友本来也躲不掉要跟,边际代价饱和
  return AIP.trumpLeadPrior*pHas*Math.min(cards.length,2)*scarce*worth;
}

function scoreLeadEV(L, cl, cards, pre){
  const {pts,ruffP,fut}=pre;
  const p=leadWinP(L,cl,cards);
  let pMine;
  if(AIP.leadTempoSplit){
    const LS=Object.create(L);
    LS.ptsTable=countPoints(cards)+(unseenPointsIn(L.mem,cl.suit,L.trump)>0?5:0); LS.lead=null;
    pMine=Math.min(p,pSurvive(LS,cl,L.remainingOpp));
  }
  const gain=pts+leadPointsEV(L,cl,cards);
  const loss=pts+leadLossPoints(L,cl,cards);
  let s=(p*gain-(1-p)*loss)*(L.pw||1)-fut, reason;
  // 量具用(test/lead-rank.js):把打分分项记下来,按「同一决策里谁更好」回归权重。平时 _leadCapture 为空,不影响打分
  const cap=AIP._leadCapture?{ev:(p*gain-(1-p)*loss)*(L.pw||1),evRaw:p*gain-(1-p)*loss,p,pMine:pMine===undefined?p:pMine,gain,loss,fut,pw:L.pw||1,
    shape:0,dtPos:0,trumpPen:0,tw:0,fr:0,probe:0,voidCost:0,trump:cl.suit==='T'?1:0,pair:cl.type==='pair'?1:0,tractor:cl.type==='tractor'?1:0,n:cards.length,pts}:null;
  // 牌型本身的可打性:拖拉机/对子难被跟死,同样的 p 下更该打 —— 这一点 p 表达不了
  if(cl.type==='tractor') s+=AIP.leadShapeBonus*(cards.length-1);
  else if(cl.type==='pair') s+=AIP.leadShapeBonus;
  if(cap) cap.shape=cl.type==='tractor'?AIP.leadShapeBonus*(cards.length-1):cl.type==='pair'?AIP.leadShapeBonus:0;
  if(cl.type==='tractor') reason=p>0.6?'拖拉机难跟,压一手':'拖拉机,但在外还有更大的';
  else if(cl.type==='pair') reason=p>0.6?'这一对多半压得住,先收一墩':(pts?'分对慎出':'出对子');
  else reason=p>0.6?'这张多半压得住':'小牌探路';
  if(cl.suit==='T'){
    /* 钓主的正半边在旧口径里是被**故意砍掉**的:「对所有主牌领出一律加正的 edge 奖励
     * 反而掉分(unit 0→+2.0、4→0.0、8→−2.8)」。那个结论成立的前提是,
     * 在那条手写常数式里 edge 是一个**跨候选的常数偏移**,把低主领出也一起抬了上去。
     * 换成 EV 口径之后它不再是常数:按 p 加权,压得住场的主拖拉机拿到大部分奖励,
     * 一张孤零零的小主 p 很低、几乎拿不到 —— 该分开的两件事这才真的分开了。
     * 同理,leadWeakTrump 那个「白烧一张主」的罚分本来就该按**输掉的概率**收。 */
    const dt=drawTrumpValue(L);
    /* v0.6.1:`Math.min(0,dt)` 这一截就是那条被藏起来的先验。改成显式项之后,
     * 负半边只保留「主牌确实不占优」这一层判断,强度交给 trumpLeadPrior。
     * trumpLeadPrior=0 即退回 v0.6.0 的行为(纯靠 min(0,dt) + leadWeakTrump)。 */
    // dt 的负半边同样只在「攥着主牌还值钱」时才该扣满 —— 同一个理由
    const dtNeg=Math.min(0,dt)*(AIP.trumpLeadPrior?AIP.dtNegDamp*phaseK(L):1);
    const trumpPen=-dtNeg+AIP.leadWeakTrump*(1-p)+trumpLeadPrior(L,cards);
    s+=p*Math.max(0,dt)-trumpPen;
    pre.trumpPen=trumpPen;
    if(cap){ cap.dtPos=p*Math.max(0,dt); cap.trumpPen=trumpPen; cap.dt=dt; }
    if(dt>8&&p>0.5&&cards.every(c=>c.suit!=='X')) reason='主牌多于对手,钓主清场';
    // 钓主:EV 模型看不见「把牌权过渡给队友」的那一小截额外价值
    const tw=tiaoWangValue(L,cl,cards);
    s+=tw; if(cap) cap.tw=tw;
    /* v0.6.0:理由字符串跟着**判据**走,不再跟着 tw 的大小走。
     * 现在「这是不是一次钓主」的判据是:这张压不住场(p_mine 低),
     * 但本队仍有相当把握拿下这墩 —— 也就是 pTeam 里**队友救回来**的那一截占了大头。
     * 旧版用 `tw > leadWeakTrump/2` 当判据,而 tw 的大头是 drawOut(逼对手吐主),
     * 关掉 drawOut 之后钓主的理由字符串会整个消失,可行为本身反而更对了。 */
    const rescue=AIP.leadTeamP?partnerRescueP(L,cl):0;
    if(cl.type==='single'&&rescue>=AIP.tiaoLabelP&&p<0.75&&cards.every(c=>c.suit!=='X'))
      reason='钓主:小主换牌权,交给队友接';
    else if(tw>AIP.leadWeakTrump*0.5) reason='钓主:小主换牌权,逼对手出大牌';
    else if(p<0.4&&!(dt>8&&p>0.5)) reason='小主领出压不住场,吊不出对手的大主';
  }else{
    const fr=feedRuffValue(L,cl,cards);
    if(fr>0){ s+=fr; if(cap) cap.fr=fr; reason='主打队友的断门,让他毙下这墩'; }
    else if(L.partnerAce&&L.partnerAce[cl.suit]&&p<0.6){
      s+=AIP.probeSafeBonus; if(cap) cap.probe=AIP.probeSafeBonus; reason='队友多半握着这门的 A —— 这是贴分,不是探路'; }
    // unseenPointsIn 数的是**在外**的分:我自己手上这张分牌不在其中。
    // 所以话得说成「别人手上没分了」,不能说成「这门的分打光了」—— 我领出的可能正是分牌。
    else if(p<0.4&&unseenPointsIn(L.mem,cl.suit,L.trump)===0) reason='这门在外已无分,交牌权代价小';
  }
  if(ruffP>0.25&&cl.suit!=='T'&&p>0.6){ reason='压得住,但对手可能缺门来毙'; }
  if(AIP.voidLeadCost&&cl.suit!=='T') s-=AIP.voidLeadCost*ruffP;
  if(cap){ cap.voidCost=AIP.voidLeadCost&&cl.suit!=='T'?AIP.voidLeadCost*ruffP:0; cap.ruffP=ruffP; cap.coreEV=s; AIP._leadCapture.last=cap; }
  return {score:s,reason,pWin:p,pMine,trumpPen:pre.trumpPen};
}

function scoreLeadPlay(L, cl, cards){
  const r=scoreLeadCore(L,cl,cards);
  if(r.pWin===undefined) return r;
  const tempo=leadTempo(L,cards,r.pWin,r.pMine);
  if(AIP._leadCapture&&AIP._leadCapture.last){ AIP._leadCapture.last.tempo=tempo; AIP._leadCapture.last.core=r.score; }
  return {score:r.score+tempo, reason:r.reason, trumpPen:r.trumpPen, pWin:r.pWin};
}

function scoreLeadCore(L, cl, cards){
  const {trump,mem}=L;
  if(!cl) return {score:-20,reason:'不成牌型'};
  const comps=cl.type==='throw'?cl.comps:[cl];
  const allBoss=comps.every(c=>isBossPlay({type:c.type,len:c.len,suit:cl.suit,top:c.top},mem,trump));
  const pts=countPoints(cards), size=cards.length;
  const ruffP=cl.suit!=='T'?L.oppVoidP(cl.suit):0;   // 对手缺这门的概率
  const ruffable=ruffP>0.5;
  const fut=futureValue(cards,L);              // 机会成本:这手留着以后值多少
  if(cl.type==='throw'){
    /* 甩牌按失败概率评估(throwEval,ai-progress 第四节第 12 项 G,产品方 ①):在信念世界里照 checkThrow 的规则逐个世界判 ——
     * 有别家压得住任何一组 → 失败,只出被压住的最小一组(按那一组单独领出来打分);没人压得住 → 按「整门最大」的甩牌值,
     * 对手断这门、主够多则算被毙。取平均。0 = 旧行为(只认全钢板,其余占位 5 − 4 × 带分)。 */
    if(AIP.throwEval&&L.view&&L.seat!==undefined){
      const B=L._lB!==undefined?L._lB:(L._lB=makeBelief(L.view,[],AIP.beliefM));
      if(B&&B.worlds.length){
        const sBoss=68+size*3+leadPointsEV(L,cl,cards)*1.4*(L.pw||1)-fut*0.35;
        const others=[0,1,2,3].filter(p=>p!==L.seat), opps=others.filter(p=>p%2!==L.seat%2);
        const sz=c=>c.cards.length; let acc=0, ok=0;
        for(const w of B.worlds){
          const inS=p=>(w.hands[p]||[]).filter(c=>effSuit(c,trump)===cl.suit);
          const beaten=comps.filter(comp=>others.some(p=>canBeatComp(inS(p),comp,trump)));
          if(!beaten.length){
            const ruffed=cl.suit!=='T'&&opps.some(p=>!inS(p).length&&(w.hands[p]||[]).filter(c=>effSuit(c,trump)==='T').length>=size);
            acc+=ruffed?-(pts*2*(L.pw||1)+size):sBoss; if(!ruffed) ok++;
          }else{
            const low=beaten.reduce((a,c)=>sz(c)!==sz(a)?(sz(c)<sz(a)?c:a):(c.top<a.top?c:a));
            const lcl=classify(low.cards,trump); acc+=(lcl?scoreLeadCore(L,lcl,low.cards).score:-20)-AIP.throwFailPen;
          }
        }
        const pOk=ok/B.worlds.length;
        return {score:acc/B.worlds.length,reason:pOk>=0.8?'甩牌多半甩得成':`甩牌:约 ${Math.round(100*(1-pOk))}% 会被拦下`,pWin:pOk};
      }
    }
    if(allBoss&&!ruffable)
      return {score:68+size*3+leadPointsEV(L,cl,cards)*1.4*(L.pw||1)-fut*0.35,
              reason:'整门都是最大,甩牌施压',pWin:LEAD_PWIN.throwBoss};
    return {score:5-pts*4,reason:'甩牌有风险'};
  }
  if(allBoss&&AIP.bossRuffEV&&cl.suit!=='T'&&ruffP>AIP.bossRuffEVP){
    const r=scoreLeadEV(L,cl,cards,{pts,ruffP,fut:fut*AIP.futLeadCashDamp});
    r.reason='虽是钢板,但对手多半断这门 —— 按被毙的概率算';
    return r;
  }
  if(allBoss&&AIP.leadEV2){
    /* v0.6.1 —— 钢板领出也走统一期望分口径,`bossBase` / `bossSize` 就此退休。
     *
     * v0.5.8 把非钢板换成了真实的期望分,钢板这一支却还是
     * `40 + size×8 + ev×1.4 − fut×k`,一个**比真实 stake 还大的标定常数**。
     * v0.5.8 想给护底 flat 项封顶在它保护的那笔分上,一封就输给这个常数;
     * v0.6.0 把它从 40 扫到 34 挣了 0.41 分,但那只是把它调小,没让它变成「真实的分」。
     *
     * 现在两支合并:`p·Gain − (1−p)·Loss + Tempo − Future`。
     * 「拿住牌权继续兑现手上的钢板」这件事本来就由 `leadTempo` 按贴现和算出来了 ——
     * 那正是 v4 从 56 里拆出来的那一截。剩下的只需要两条钢板专属的修正:
     *   · 副牌钢板的机会成本折 `futLeadCashDamp` —— 它的「未来价值」本来就是
     *     「以后领出去收分」,现在领出就是在兑现它,不该重复扣一遍;
     *     主牌钢板不同,出掉是真的丧失压制力,照全额扣。
     *   · 一点结构溢价 `bossShapeBonus` —— 整手压得住这件事本身有额外确定性,
     *     而 p 已经贴到 0.95 上下,再高也表达不出来。
     * `ruffP > 0.25` 那条特例罚分也删掉:`leadWinP` 里 `pSurvive` 的
     * `pVoidLead × 0.8 × 0.85` 算的就是被毙的概率,不需要再补一刀。 */
    const pre2={pts,ruffP,fut:fut*(cl.suit==='T'?1:AIP.futLeadCashDamp)};
    const r=scoreLeadEV(L,cl,cards,pre2);
    r.score+=AIP.bossShapeBonus;
    if(!/钓主|清场|不占优/.test(r.reason))
      r.reason=cl.suit==='T'?(L.phase==='end'?'收官清主':'主牌钢板,压制力兑现')
                            :'本门在外已无更大,先收一墩';
    return r;
  }
  if(allBoss){
    // 稳赢的一手:收益 = 这墩能收的分 + 拿住牌权的战略值,成本 = 机会成本。
    // 副牌钢板的机会成本只算 0.35 —— 它的「未来价值」本来就是「以后领出去收分」,
    // 现在领出就是在兑现它,不该重复扣一遍;主牌钢板不同,出掉是真的丧失压制力。
    const ev=leadPointsEV(L,cl,cards);
    let s=(AIP.bossBase)+size*(AIP.bossSize)+ev*1.4*(L.pw||1)-fut*(cl.suit==='T'?1:0.35), reason='本门在外已无更大,先收一墩';
    if(cl.suit==='T'){
      // 大主牌/王对是全场压制力,开局中盘直出等于自废武功。
      // 「有多不可替代」交给 Future 去表达(王对 18~30,普通主牌 2.5~8),
      // 这里只留一个统一的基础折扣,避免把「清主」这种好棋也一并否掉。
      s-=L.phase==='end'?4:AIP.leadTrumpPenalty;
      reason=L.phase==='end'?'收官清主':'大主牌留作后手,压制到收官';
      // 钓主的奖励只给非王的主牌:用王去吊,吊出来的主牌数量一样,却把全场最后的控制权
      // 提前花掉了(「大怪留后手」)。负半边照扣 —— 主牌不占优时,连王带主都不该主动动。
      const dt=drawTrumpValue(L);
      s+=cards.every(c=>c.suit!=='X')?dt:Math.min(0,dt);
      if(dt>8&&cards.every(c=>c.suit!=='X')) reason='主牌多于对手,钓主清场(大怪留后手)';
      else if(dt<-8) reason='主牌不占优,先不动主';
    }
    if(ruffP>0.25){ s-=(35+(pts?10:0))*ruffP; reason='虽是钢板,但对手可能缺门来毙'; }
    return {score:s,reason,pWin:cl.suit==='T'?0.97:LEAD_PWIN.boss*(1-ruffP)};
  }
  // 非钢板的主牌领出压不住场,对手用最小的主跟掉 —— 吊不出他的大主,只烧掉自己的。
  // 所以这里**只取 drawTrumpValue 的负半边**:没有主牌优势要罚,有优势也不奖励
  // (奖励留给钢板那一支,只有压得住的主牌才真的能把对手的主逼出来)。
  // 实测:对所有主牌领出一律加正的 edge 奖励反而掉分(unit 0→+2.0、4→0.0、8→−2.8),
  // 因为那是一个跨候选的常数偏移,把低主领出也一起抬了上去,正是要修的毛病。
  const dtc=cl.suit==='T'?Math.min(0,drawTrumpValue(L))-AIP.leadWeakTrump:0;
  // v0.5.8 ④⑥:非钢板走统一 EV 口径(见 scoreLeadEV)。旧的三条手写常数式留在下面,
  // AIP.leadEV=0 即回退,便于单组件消融。
  if(AIP.leadEV) return scoreLeadEV(L,cl,cards,{pts,size,ruffP,ruffable,fut,dtc});
  if(cl.type==='tractor')
    return {score:30+size*4-(ruffable?10:0)-fut+dtc,reason:'拖拉机难跟,压一手',pWin:LEAD_PWIN.tractor};
  if(cl.type==='pair'){
    // 对子的「探路」比单张危险小(对子难被跟死),但同样受豁免条件约束
    const safePair=cl.suit!=='T'&&((L.partnerAce&&L.partnerAce[cl.suit])
                   ||unseenPointsIn(L.mem,cl.suit,L.trump)===0);
    return {score:20-cl.top*0.5-pts*4-(ruffable?8:0)-fut+dtc
                  -(cl.suit!=='T'&&!safePair?AIP.probePenalty*AIP.probePairScale:0),
            reason:pts?'分对慎出,无保护先探路':'出对子探路',
            pWin:LEAD_PWIN.pair};
  }
  let s=16-cl.top*0.8-pts*6-(ruffable&&pts?8:0)-fut, reason='小牌探路';
  if(cl.suit==='T'){
    // 低主领出有两种完全不同的情形,旧版混为一谈、一律重罚:
    //   · 对手主已断 / 我方主不占优 → 确实是白烧一张主再把牌权送出去
    //   · 对手还必须跟主、我方主占优 → 这是**钓主**,用极小的消耗逼对手出大牌、
    //     或者把牌权过渡给队友。判据见 tiaoWangValue(要下界,所以以前做不了)。
    const tw=tiaoWangValue(L,cl,cards);
    s+=Math.min(0,drawTrumpValue(L))-AIP.leadWeakTrump+tw;
    reason=tw>AIP.leadWeakTrump*0.5?'钓主:小主换牌权,逼对手出大牌'
          :'小主领出压不住场,吊不出对手的大主';
  }else{
    /* 副色小牌「探路」通常是坏棋:把牌权无消耗地交出去,还可能连分一起送。
     * 只有几种情形下它不是探路,而是有明确目的的一手 —— 其余一律降到兜底,
     * 让钓主之类的候选先出线。 */
    const fr=feedRuffValue(L,cl,cards);
    const partnerHasAce=L.partnerAce&&L.partnerAce[cl.suit];
    const noPts=unseenPointsIn(L.mem,cl.suit,L.trump)===0;
    if(fr>0){ s+=fr; reason='主打队友的断门,让他毙下这墩'; }
    else if(partnerHasAce){ s+=AIP.probeSafeBonus; reason='队友多半握着这门的 A —— 这是贴分,不是探路'; }
    else if(noPts){ reason='这门在外已无分,交牌权代价小'; }
    else { s-=AIP.probePenalty; reason='副色小牌探路(下策:白交牌权)'; }
  }
  return {score:s,reason,pWin:LEAD_PWIN.single};
}

/* ============================================================
 * v0.7.0 —— 收官蒙特卡洛(`endgameSearch`)
 *
 * 设计文档 §7 第一行「无跨墩规划」。v0.5.8~v0.6.1 连撞三次
 * 「结构改对了反而掉分」(护底封顶、drawTrumpValue 的符号、bossBase),
 * 追到底都是同一件事:**打分器只算一墩**,而护底、钓主、钢板串问的都是
 * 「这一手在往后几墩里还能换来什么」。那几个量纲错误的大常数,
 * 就是模型用来顶替这块缺失的补丁 —— 所以先做推演,再回头拆常数。
 *
 * 为什么从收官做起:剩 5 张时状态空间已经很小,而底牌翻倍让最后几墩的
 * 单墩价值远高于中盘 —— 算力回报率最高的一段。
 *
 * 三件事和启发式那一套彻底不同:
 *
 * ① **目标函数是阶梯本身,不是期望分。** 每个样本推演到局末,直接按引擎的
 *    `scoreRound` 结算,再折成「我方净升几级」。用户那条式子
 *    `[底分×抠底倍数×P(守住) + 当前分 − 目标分] vs [本墩得分×P(拿下) + 当前分 − 目标分]`
 *    在这里是**自动成立**的:抠底倍数由推演里最后一墩实际出几张决定,
 *    守住概率由样本频率给出,目标分由 scoreRound 的 0/40/80/120/160/200 台阶给出。
 *    不需要 pointWeight 那个高斯包络去近似跨线概率。
 * ② **抽样受记牌约束。** 未见牌按「每家手牌数相同 + 硬缺门 + maxHoldIn 上界」
 *    分配到三家和底牌;分不动就重抽(有次数上限,抽不出就退回启发式)。
 * ③ **推演策略必须便宜。** 用不起 aiChooseFollow(它每次都要重建记牌)。
 *    rollout 用 minWinFollow / buildFollow 这一层构造式候选 ——
 *    它们只需要 hand/lead/trump,而且天然合法。
 *
 * 预算:候选数 × 样本数 有硬上限,超时直接退回启发式打分。
 * 开关 AIP.egSearch=0 整块关闭。
 * ============================================================ */

// 便宜的推演策略:够用就行,不追求最优 —— 样本量比单样本质量更值钱
function rolloutLead(hand, trump, mem){
  const bySuit={};
  hand.forEach(c=>{(bySuit[effSuit(c,trump)]=bySuit[effSuit(c,trump)]||[]).push(c);});
  let best=null, bestKey=-1e9;
  for(const su in bySuit){
    for(const comp of decompose(bySuit[su],trump)){
      const cl={type:comp.type,len:comp.len,suit:su,top:comp.top};
      const boss=isBossPlay(cl,mem,trump);
      // 钢板先收(带分的更先);否则出最小的、不带分的
      let k=(boss?100:0)+(boss?countPoints(comp.cards)*2+comp.cards.length*3:-comp.top-countPoints(comp.cards)*4)
             -(su==='T'&&!boss?20:0);
      // egRollKeepJoker:推演里的人也把王留到最后(真人和 guardJoker 后的 AI 都这样),别一拿牌权就先兑现王
      if(AIP.egRollKeepJoker&&hand.length>AIP.egRollKeepJoker&&comp.cards.every(c=>c.suit==='X')) k-=300;
      if(k>bestKey){ bestKey=k; best=comp.cards; }
    }
  }
  return best||[hand[0]];
}
function rolloutFollow(hand, lead, trump, plays, seat){
  const cur=currentWinner(plays,trump);
  const partnerWinning=cur.seat%2===seat%2;
  const isLast=plays.length===3;
  const pts=countPoints(plays.flatMap(p=>p.cards));
  if(!partnerWinning){
    // 台面有分、或这是能一锤定音的最后一手 → 吃;否则跟小
    const win=(pts>0||isLast)?minWinFollow(hand,lead,trump,cur.cl,isLast):null;
    if(win) return win;
    return buildFollow(hand,lead,trump,'cheap',null)||buildFollow(hand,lead,trump,'discard',null);
  }
  /* 队友暂大:末家(他已经赢定)就贴分,否则跟小。
   * 这里**不能**调 makeMemory 去判钢板 —— 那是一次 108 张的重建,
   * 而这个函数在每个样本的每一墩都会被调到,实测占了搜索开销的大半。
   * 推演策略便宜比精确重要:样本量能买回来的东西比单样本质量多。 */
  const strat=isLast?'dump':'cheap';
  return buildFollow(hand,lead,trump,strat,null)||buildFollow(hand,lead,trump,'cheap',null);
}

/* 按约束抽一副「其余三家 + 底牌」的可能牌。
 * 约束:各家张数(已出过牌的那几家少一张)、硬缺门、maxHoldIn 的上界。
 * 用「最受限的牌先安排」的贪心 + 有界重试,抽不出就返回 null。 */
function sampleWorld(ctx, rand){
  const {unseen,sizes,seats,voids,trump,kittySize,capOf,pVoidOf}=ctx;
  for(let attempt=0;attempt<AIP.egRetries;attempt++){
    let pool=shuffle(unseen,rand);
    const hands={}, cnt={}, used={};
    seats.forEach(s=>{hands[s]=[];cnt[s]={};});
    let kitty=[], ok=true;
    /* v0.7.15:底牌不是均匀抽的。旧版把底牌当「三家都塞满之后剩下的牌」——
     * 剩下的恰恰是约束最少的那些,也就是主牌(副牌门有缺门约束,主门几乎没有),
     * 于是抽出来的底牌里主牌偏多、对手手里的主牌偏少 —— 闲家搜出来的世界系统性低估
     * 庄家方的主。而庄家埋底的策略是已知的(faceValue:绝不埋主、不埋 A、尽量不埋分),
     * 这里就按它抽:先从「非主、非 A」的牌里挑底牌,分牌降权,再把其余的牌分给三家。 */
    if(AIP.egKittyModel&&kittySize>0){
      const elig=pool.filter(c=>effSuit(c,trump)!=='T'&&c.rank!==14);
      const w=c=>AIP.egKittyRankW?(AIP.egKittyRankW[c.rank]!==undefined?AIP.egKittyRankW[c.rank]:0.76):cardPoints(c)?AIP.egKittyPtW:1;
      const rest=new Set();
      while(kitty.length<kittySize&&elig.length){
        let tot=0; for(const c of elig) if(!rest.has(c.id)) tot+=w(c);
        if(tot<=0) break;
        let r=rand()*tot, pick=null;
        for(const c of elig){ if(rest.has(c.id)) continue; r-=w(c); if(r<=0){ pick=c; break; } }
        if(!pick) break;
        kitty.push(pick); rest.add(pick.id);
      }
      pool=pool.filter(c=>!rest.has(c.id));
    }
    /* v0.7.15:亮主的那家手里**一定**还有他亮出来的那几张(级牌 / 王对),直到打出来为止。
     * 这是硬信息,不是推断 —— 先把它们钉给他,再分其余的牌。 */
    if(ctx.known&&ctx.known.length){
      const fixed=new Set();
      for(const k of ctx.known){
        if(!seats.includes(k.seat)||hands[k.seat].length>=sizes[k.seat]) continue;
        const c=pool.find(x=>!fixed.has(x.id)&&x.suit===k.suit&&x.rank===k.rank);
        if(!c) continue;
        fixed.add(c.id); hands[k.seat].push(c); const su=effSuit(c,trump); cnt[k.seat][su]=(cnt[k.seat][su]||0)+1;
      }
      pool=pool.filter(c=>!fixed.has(c.id));
    }
    // 先把「能去的地方最少」的牌安排掉
    const order=pool.slice().sort((a,b)=>
      seats.filter(s=>!voids[s][effSuit(a,trump)]).length
     -seats.filter(s=>!voids[s][effSuit(b,trump)]).length);
    for(const c of order){
      const su=effSuit(c,trump);
      const cand=seats.filter(s=>hands[s].length<sizes[s]&&!voids[s][su]
                   &&(cnt[s][su]||0)<capOf(s,su));
      if(!cand.length){
        if(kitty.length<kittySize){ kitty.push(c); continue; }
        ok=false; break;
      }
      // 按剩余空位加权,避免最后一家被塞满;egVoidW 时再乘「他还有这门」的概率
      let tot=0; const w=cand.map(s=>{let x=sizes[s]-hands[s].length;
        if(pVoidOf) x*=Math.pow(Math.max(0,1-pVoidOf(s,su)),AIP.egVoidW);
        tot+=x; return x;});
      // 全被压成 0(几家都「几乎肯定」没这门,可硬约束又只允许他们)就退回按空位
      if(tot<=0){ tot=0; cand.forEach((s,i)=>{ w[i]=sizes[s]-hands[s].length; tot+=w[i]; }); }
      let r=rand()*tot, pick=cand[0];
      for(let i=0;i<cand.length;i++){ r-=w[i]; if(r<=0){ pick=cand[i]; break; } }
      hands[pick].push(c); cnt[pick][su]=(cnt[pick][su]||0)+1;
    }
    if(!ok) continue;
    if(seats.some(s=>hands[s].length!==sizes[s])) continue;
    return {hands,kitty};
  }
  return null;
}

/* 从当前局面推演到局末,返回本局闲家总分与最后一墩信息 */
function rolloutToEnd(st){
  const {trump,declSeat}=st;
  const hands=st.hands.map(h=>h.slice());
  let plays=st.plays.map(p=>({seat:p.seat,cards:p.cards.slice()}));
  let leader=st.leader, defPoints=st.defPoints, lastWinner=-1, lastLeadSize=1;
  let guard=0;
  while(hands.some(h=>h.length)||plays.length){
    if(plays.length===0){
      const cards=rolloutLead(hands[leader],trump,st.mem);
      cards.forEach(c=>removeCard(hands[leader],c));
      plays.push({seat:leader,cards});
    }
    while(plays.length<4){
      const seat=(plays[0].seat+plays.length)%4;
      const lead=classify(plays[0].cards,trump);
      let cards=rolloutFollow(hands[seat],lead,trump,plays,seat);
      if(!cards||!isLegalFollow(hands[seat],lead,cards,trump))
        cards=genFollow(hands[seat],lead,trump,st.rand);
      cards.forEach(c=>removeCard(hands[seat],c));
      plays.push({seat,cards});
    }
    lastLeadSize=plays[0].cards.length;
    const res=resolveTrick(plays,trump);
    if(res.winner%2!==declSeat%2) defPoints+=res.points;
    lastWinner=res.winner; leader=res.winner; plays=[];
    if(++guard>30) break;
  }
  return {defPoints,lastWinner,lastLeadSize};
}

/* 收官精确解(v0.7.15):牌少到一定程度时,一个抽样世界不再用推演策略打完,
 * 而是对四家做完全信息的极小极大(双明手)。目标仍是 levelUtility(根方视角),
 * 对手最小化、本队最大化,alpha-beta 剪枝。领出只取拆解后的组件(和 rolloutLead 同口径,
 * 不甩牌);跟牌枚举所有合法子集并按牌面去重。 */
/* 单张的等价归并:完全信息下,同一门里两张牌之间若没有别家的牌、分值又相同,
 * 出哪一张结果完全一样 —— 双明手求解的标准剪枝。others = 别家手里 + 本墩已出的牌。
 *
 * ⚠️ 这条剪枝**在两副牌里不成立**,拆不拆对子有价值,而它看不见这件事。
 * 实测:手里 ♥6♥6 + ♥7,跟一张牌时归并之后**只剩「出 ♥6」**——「出 ♥7、把 ♥6♥6
 * 留成一对」被当成等价扔掉了。桥牌里只有大小次序,这里还有牌型。
 * egExact 那两批「持平」的读数里有多少是这个造成的,没有量过;
 * 要再捡起收官精确解这条线,先修它再重测。 */
function egDedupSingles(moves, others, trump){
  if(moves.length<2) return moves;
  const out=[], keep=[];
  for(const mv of moves){
    if(mv.length!==1){ out.push(mv); continue; }
    const c=mv[0], su=effSuit(c,trump), idx=ordIdx(c,trump), pts=cardPoints(c);
    let dup=false;
    for(const k of keep){
      if(k.su!==su||k.pts!==pts) continue;
      const lo=Math.min(k.idx,idx), hi=Math.max(k.idx,idx);
      if(!others.some(o=>effSuit(o,trump)===su&&ordIdx(o,trump)>lo&&ordIdx(o,trump)<hi)){ dup=true; break; }
    }
    if(!dup){ keep.push({su,idx,pts}); out.push(mv); }
  }
  return out;
}
function egMoves(hand, lead, trump, others){
  if(!lead){
    const bySuit={}; hand.forEach(c=>{(bySuit[effSuit(c,trump)]=bySuit[effSuit(c,trump)]||[]).push(c);});
    const out=[]; for(const su in bySuit) for(const comp of decompose(bySuit[su],trump)) out.push(comp.cards);
    return others?egDedupSingles(out,others,trump):out;
  }
  const k=lead.cards.length, n=hand.length, out=[], seen=new Set();
  const rec=(start,pick)=>{
    if(pick.length===k){
      const key=pick.map(c=>c.suit+c.rank).sort().join(',');
      if(seen.has(key)) return; seen.add(key);
      if(isLegalFollow(hand,lead,pick,trump)) out.push(pick.slice());
      return;
    }
    for(let i=start;i<=n-(k-pick.length);i++){ pick.push(hand[i]); rec(i+1,pick); pick.pop(); }
  };
  rec(0,[]);
  return others?egDedupSingles(out,others,trump):out;
}
function egSolve(st, alpha, beta){
  const {hands,trump,declSeat,kitty,rootTeam}=st;
  let plays=st.plays;
  if(plays.length===4){
    const res=resolveTrick(plays,trump);
    const defPoints=st.defPoints+(res.winner%2!==declSeat%2?res.points:0);
    if(!hands.some(h=>h.length)){
      const sc=scoreRound({defPoints,kitty,defWonLastTrick:res.winner%2!==declSeat%2,lastLeadSize:plays[0].cards.length});
      return levelUtility(sc,rootTeam,declSeat%2);
    }
    return egSolve({...st,plays:[],leader:res.winner,defPoints},alpha,beta);
  }
  const seat=plays.length?(plays[0].seat+plays.length)%4:st.leader;
  const lead=plays.length?classify(plays[0].cards,trump):null;
  const others=[]; for(let i=0;i<4;i++) if(i!==seat) for(const c of hands[i]) others.push(c);
  for(const p of plays) for(const c of p.cards) others.push(c);
  const moves=egMoves(hands[seat],lead,trump,others);
  const maxing=seat%2===rootTeam;
  let best=maxing?-1e9:1e9;
  for(const mv of moves){
    const gone=new Set(mv.map(c=>c.id));
    const h2=hands.slice(); h2[seat]=hands[seat].filter(c=>!gone.has(c.id));
    const v=egSolve({...st,hands:h2,plays:plays.concat([{seat,cards:mv}])},alpha,beta);
    if(maxing){ if(v>best) best=v; if(best>alpha) alpha=best; }
    else { if(v<best) best=v; if(best<beta) beta=best; }
    if(alpha>=beta) break;
  }
  return best;
}

/* 折成「我方净升几级」—— 这就是真正的目标函数,阶梯与抠底倍数都在 scoreRound 里。
 *
 * 但**纯阶梯是一个阶跃函数**:两个候选差 5 分,多数样本落在同一级台阶上,
 * u 完全相同 —— 搜索在台阶内部是瞎的。所以再掺一点点连续项打破平局:
 * 一级台阶 40 分,`egPointsEps × 40` 要明显小于 1,阶梯才仍然主导,
 * 同时台阶内部有梯度可循。这正是「以阶梯为目标、以分数为次序」的写法。
 */
function levelUtility(sc, myTeam, declTeam){
  const gain=sc.defendersWin
    ? (declTeam===myTeam?0:1+(sc.defenderLevelsUp||0))
    : (declTeam===myTeam?(sc.declarerLevelsUp||0):0);
  const lose=sc.defendersWin&&declTeam===myTeam?1:0;      // 丢庄
  const myPts=declTeam===myTeam?(200-sc.total):sc.total;  // 本队这一局拿到的分
  return gain-lose+AIP.egPointsEps*myPts;
}

/* 对一组候选做收官搜索。返回 [{cards, u}] 或 null(条件不满足/预算不够) */
/* ========== 信念服务(2026-10-24,belief-plan ①):「谁手里有什么」统一从约束一致的抽样世界里数 ==========
 * 和收官搜索同一个 sampleWorld(硬断门、maxHoldIn 上界、亮主钉牌、底牌模型)。现在**只读**:
 * 给打分器里那些散落的概率各配一个「数世界」的版本,先量谁更准(test/calib-belief.js),不改任何决策。
 * belief-calib 量过:坛子公式估「某家握在外最大那张」系统性偏低(28% vs 实 33%),约束抽样一步改掉大半。 */
/* 亮主亮出来的牌是硬信息(beliefDecl,11-01):每一家亮过的级牌 / 王对,减去他已经打出的,钉在他手里。
 * view.declLog(界面 / 牌谱:全部亮主记录,被反掉的那家亮过的也算)优先,没有就用 curDecl / decl(最后一次)。
 * 收官搜索早就这么做(egDeclKnown,只用最后一次);信念服务以前没用。 */
function declKnown(view, plays, seats){
  const T=view.trump, log=Array.isArray(view.declLog)?view.declLog:(()=>{ const d=view.curDecl||view.decl; return d&&!Array.isArray(d)?[d]:Array.isArray(d)?d:[]; })();
  const want={};   // seat|suit|rank → 张数(同一家多次亮,取最多的那次)
  for(const d of log){ if(!d||d.seat===undefined||d.seat<0||d.seat===view.seat||!seats.includes(d.seat)) continue;
    const w=d.strength>=3?{suit:'X',rank:d.strength===4?16:15,n:2}:d.suit?{suit:d.suit,rank:T.rank,n:d.strength}:null;
    if(!w) continue; const k=d.seat+'|'+w.suit+'|'+w.rank; want[k]=Math.max(want[k]||0,w.n); }
  const known=[];
  for(const k in want){ const [seat,suit,rank]=k.split('|'); const st=+seat, rk=+rank;
    let played=0; for(const pl of view.history||[]) if(pl.seat===st)   // history 已含本墩已出的(makeBelief 的约定)
      for(const c of pl.cards) if(c.suit===suit&&c.rank===rk) played++;
    for(let i=0;i<want[k]-played;i++) known.push({seat:st,suit,rank:rk}); }
  return known;
}
/* 跟牌推断(信念第 4 步 e,followInfer,11-04):别人以前每一次「本队输着时压没压」都是线索 —— 手里明明有压得过的却没压,多半没有;
 * 世界按意愿模型 willP 的似然加权:那一刻他的手牌 = 这个世界里他现在的牌 + 他从那一墩起打出的牌。只看单张领出、他那一刻本队输着的情形。 */
function followEvents(view, plays, T){
  const hist=view.history||[], ev=[], later={0:[],1:[],2:[],3:[]};   // later[s][t] = s 从第 t 墩起打出的牌
  const tricks=[]; for(let i=0;i<hist.length;i+=4) tricks.push(hist.slice(i,i+4));
  for(let t=tricks.length-1;t>=0;t--) for(const pl of tricks[t]) later[pl.seat].push({t,cards:pl.cards});
  const after=(s,t)=>{ const out=[]; for(const x of later[s]) if(x.t>=t) out.push(...x.cards); return out; };
  tricks.forEach((tr,t)=>{
    if(!tr.length||tr[0].cards.length!==1) return;
    for(let j=1;j<tr.length;j++){ const s=tr[j].seat; if(s===view.seat||tr[j].cards.length!==1) continue;
      const before=tr.slice(0,j), cur=currentWinner(before,T); if(cur.seat%2===s%2) continue;
      const beat=currentWinner(tr.slice(0,j+1),T).seat===s?1:0, behind=[]; for(let q=j+1;q<4;q++) behind.push((tr[0].seat+q)%4);
      ev.push({s,before,beat,behind,later:after(s,t)}); } });
  return ev;
}
/* 过去所有单张领出(leadInferHist,11-04):领出那家那一刻的手牌 = 这个世界里他现在的牌 + 他从那一墩起打出的牌(含领的那张)。
 * 量具 calib-teamwin PIN=last:第 2 家最缺的是**队友(第 4 家)手里有什么**,而队友以前每次领什么正是这方面的线索。 */
function leadEvents(view, T){
  const hist=view.history||[], ev=[], tricks=[]; for(let i=0;i<hist.length;i+=4) tricks.push(hist.slice(i,i+4));
  const later={0:[],1:[],2:[],3:[]}; tricks.forEach((tr,t)=>tr.forEach(pl=>later[pl.seat].push({t,cards:pl.cards})));
  tricks.forEach((tr,t)=>{ if(tr.length<4||!tr[0]||tr[0].cards.length!==1||tr[0].seat===view.seat) return;
    const s=tr[0].seat, after=[]; for(const x of later[s]) if(x.t>t) after.push(...x.cards);
    ev.push({s,lc:tr[0].cards[0],after,y:leadClass8(tr[0].cards[0],T),dt:s%2===view.declSeat%2}); });
  return ev;
}
/* leadTopRead 的事件:别人(不是我)单张领出副牌、领的那张不高于这门当时还没出过的最大点(两副牌;领的就是最大点时,看他有没有同点的另一张)。
 * 他那一刻的手牌 = 世界里他现在的牌 + 他从那一墩起打出的牌(含领的那张)。 */
function leadTopEvents(view, plays, T){
  const hist=(view.history||[]).slice(0,(view.history||[]).length-((plays||[]).length)), ev=[];
  const tricks=[]; for(let i=0;i<hist.length;i+=4) tricks.push(hist.slice(i,i+4));
  if(plays&&plays.length) tricks.push(plays);
  const later={0:[],1:[],2:[],3:[]}; tricks.forEach((tr,t)=>tr.forEach(pl=>later[pl.seat].push({t,cards:pl.cards})));
  const gone={};   // 这一墩之前已出的牌:pairKey → 张数
  const full=makeDeck().slice(0,54);
  tricks.forEach((tr,t)=>{
    const L=tr[0];
    if(L&&L.seat!==view.seat&&L.cards.length===1&&effSuit(L.cards[0],T)!=='T'){
      const su=effSuit(L.cards[0],T); let top=-1;
      for(const c of full){ if(effSuit(c,T)!==su) continue; if((gone[pairKey(c)]||0)>=2) continue; top=Math.max(top,ordIdx(c,T)); }
      // 领的就是最大点(单张):他手里没有同点的另一张 —— 有一对会领对子
      if(ordIdx(L.cards[0],T)<=top){ const after=[]; for(const x of later[L.seat]) if(x.t>=t) after.push(...x.cards);
        const atk=view.declSeat!==undefined&&L.seat%2!==view.declSeat%2;
        const q=atk&&AIP.leadTopReadAtk!=null?AIP.leadTopReadAtk:AIP.leadTopRead;
        if(q<1) ev.push({s:L.seat,su,top,after,q,self:ordIdx(L.cards[0],T)===top?1:0}); } }
    tr.forEach(pl=>pl.cards.forEach(c=>{ const k=pairKey(c); gone[k]=(gone[k]||0)+1; }));
  });
  return ev;
}
function leadTopLik(TE, w, T){
  let L=1;
  for(const e of TE){ const H=w.hands[e.s]; if(!H) continue;
    const k=H.filter(c=>effSuit(c,T)===e.su&&ordIdx(c,T)===e.top).length+e.after.filter(c=>effSuit(c,T)===e.su&&ordIdx(c,T)===e.top).length-e.self;
    if(k>0) L*=e.q; }
  return L;
}
function leadHistLik(LE, w, T, humanSeat){
  let L=1;
  for(const e of LE){ const H=w.hands[e.s]; if(!H) continue;
    const W=humanSeat===e.s&&AIP.leadModelHuman?AIP.leadModelHuman:AIP.leadModelAI; if(!W) continue;
    L*=Math.max(leadLik(W,H.concat(e.after,[e.lc]),T,e.dt,e.y),0.01); }
  return L;
}
function followLik(FE, w, T, humanSeat){
  let L=1;
  for(const e of FE){ const H=w.hands[e.s]; if(!H) continue;
    const hand=H.concat(e.later), r=willP(T,e.before,e.s,hand,hand.length,e.behind,humanSeat===e.s);
    const p=r.p||0; L*=e.beat?Math.max(p,0.02):Math.max(1-p,0.02); }
  return Math.pow(L,AIP.followInferT||1);
}
/* 「光领一张副牌 A」→ 他没有第二张 A(beliefAceRead,ai-progress 第四节第 12 项 B,产品方):这门第一次出、他单领 A —— 有一对他会领对子。
 * 返回 [{seat,suit}]:这家手里不能有这门的 A(另一张还没出现时才有意义)。 */
function aceReads(view, T){
  const hist=view.history||[], out=[], seen={};
  for(let i=0;i+3<hist.length||i<hist.length;i+=4){ const tr=hist.slice(i,i+4); if(!tr.length) break;
    const ld=tr[0], c=ld.cards[0], su=c?effSuit(c,T):null;
    if(ld.cards.length===1&&su!=='T'&&c.rank===14&&!seen[su]&&ld.seat!==view.seat) out.push({seat:ld.seat,suit:c.suit});
    for(const pl of tr) for(const x of pl.cards){ const e=effSuit(x,T); if(e!=='T') seen[e]=1; } }
  return out;
}
function makeBelief(view, plays, M){
  const trump=view.trump, n=view.hand.length;
  const mem=makeMemory(view);
  const unseen=[]; let uid=0;
  for(const k in mem.unseen){ const c=keyToCard(k); for(let i=0;i<mem.unseen[k];i++) unseen.push({suit:c.suit,rank:c.rank,id:'b'+(uid++)}); }
  const seats=[0,1,2,3].filter(s=>s!==view.seat);
  const played=new Set((plays||[]).map(p=>p.seat));
  const sizes={}; seats.forEach(s=>{ sizes[s]=n-(played.has(s)?1:0); });
  const kittySize=view.buriedKnown&&view.buriedKnown.length?0:RULES.kittySize;
  if(unseen.length!==seats.reduce((a,s)=>a+sizes[s],0)+kittySize) return null;
  const hist=view.history||[];
  const voids=makeVoids(hist.slice(0,hist.length-((plays||[]).length)),trump);
  // 本墩已出的牌里也可能刚露出断门
  if(plays&&plays.length){ const lead=classify(plays[0].cards,trump);
    for(let j=1;j<plays.length;j++) if(plays[j].cards.some(c=>effSuit(c,trump)!==lead.suit)) voids[plays[j].seat][lead.suit]=true; }
  const reads=makeReads(hist,trump);
  const capMemo={};   // 上界只取决于(座, 门),一次决策里不变 —— 抽样时每张牌每家都要问一遍,记下来
  const capOf=AIP.beliefNoReads?(()=>99):(s,su)=>{ const k=s+su; return capMemo[k]!==undefined?capMemo[k]:(capMemo[k]=maxHoldIn(reads,mem,s,su,trump)); };
  const known=(AIP.beliefDecl?declKnown(view,plays,seats):[]).concat(view._pin||[]);   // _pin:只给量具用(test/calib-teamwin.js PIN=),把某家的部分真实手牌钉住
  const ctx={unseen,sizes,seats,voids,trump,kittySize,capOf,known,pVoidOf:null};
  const rand=rng(hist.length*7919+view.seat*31+n*17+7);
  const worlds=[], MM=M||AIP.beliefM;
  // 领出推断(leadInfer = 池子倍数 k,0 = 旧行为):别人单张领出的这墩,先抽 k×M 个世界,按「领出那家在这个世界的手牌下领这一类」的概率重抽 M 个
  const L=plays&&plays.length&&plays[0].seat!==view.seat&&plays[0].cards.length===1?plays[0].seat:-1;
  const LM=L>=0&&AIP.leadInfer?(view.humanSeat===L&&AIP.leadModelHuman?AIP.leadModelHuman:AIP.leadModelAI):null;
  const FE=AIP.followInfer?followEvents(view,plays,trump):null;
  /* 庄家扣底做断门(declVoidBoost,11-09,产品方):庄家拿底后会把短门埋掉 —— 自对弈「只有我断门」的局面里庄家实际断门系统性高于抽样估计
   * (这门在外 ≤ 6 张 实 56% / 估 49%;我方庄家 7~10 张 实 24~30% / 估 9~13%;test/void-odds.js)。抽样把底牌当随机发的,看不到这一点。
   * 世界按「庄家断几门副牌」加权:权重 = exp(β × 断门数),再按权重重抽(池子 3 × M)。0 = 旧行为。 */
  const DV=AIP.declVoidBoost&&view.declSeat!==undefined&&view.declSeat!==view.seat?view.declSeat:-1;
  const LE=AIP.leadInferHist?leadEvents(view,trump):null;
  const TE=AIP.leadTopRead?leadTopEvents(view,plays,trump):null;
  const pool=Math.max(LM?MM*AIP.leadInfer:MM,FE&&FE.length?MM*AIP.followInfer:MM,LE&&LE.length?MM*AIP.leadInferHist:MM,DV>=0?MM*3:MM,TE&&TE.length?MM*3:MM);
  const AR=AIP.beliefAceRead?aceReads(view,trump):[];
  const okAce=w=>AR.every(r=>!(w.hands[r.seat]||[]).some(c=>c.suit===r.suit&&c.rank===14));
  if(!AR.length){ for(let i=0;i<pool;i++){ const w=sampleWorld(ctx,rand); if(w) worlds.push(w); } }   // 旧行为:失败的那次也算一轮
  else for(let i=0,tries=0;i<pool&&tries<pool*4;tries++){ const w=sampleWorld(ctx,rand); if(!w) continue; if(!okAce(w)) continue; worlds.push(w); i++; }
  if((LM||(FE&&FE.length)||(LE&&LE.length)||DV>=0||(TE&&TE.length))&&worlds.length>MM){
    const lc=LM?plays[0].cards[0]:null, y=LM?leadClass8(lc,trump):0, dt=L%2===view.declSeat%2;
    const wt=worlds.map(w=>(LM?leadLik(LM,w.hands[L].concat([lc]),trump,dt,y):1)*(FE&&FE.length?followLik(FE,w,trump,view.humanSeat):1)*(LE&&LE.length?leadHistLik(LE,w,trump,view.humanSeat):1)
      *(DV>=0?Math.exp(AIP.declVoidBoost*['S','H','D','C'].filter(su=>su!==trump.suit&&!(w.hands[DV]||[]).some(c=>effSuit(c,trump)===su)).length):1)
      *(TE&&TE.length?leadTopLik(TE,w,trump):1));
    const tot=wt.reduce((a,b)=>a+b,0); if(!(tot>0)) return {worlds:worlds.slice(0,MM),mem,seats,trump};
    const out=[]; let u=rand()*tot/MM, acc=0, j=0;
    for(let i=0;i<MM;i++){ const t=u+i*tot/MM; while(j<worlds.length-1&&acc+wt[j]<t){ acc+=wt[j]; j++; } out.push(worlds[j]); }
    return {worlds:out,mem,seats,trump};
  }
  return worlds.length?{worlds,mem,seats,trump}:null;
}
/* pSurvive 的信念版:「后手谁拿得出压我 / 毙我的牌」逐个世界按真实手牌判,意愿那几个常数照旧(先只换信念,不换意愿)。
 * 只处理单张;多张返回 null(调用方退回 pSurvive)。 */
function pSurviveBelief(X, cl, seats, B){
  if(!B||!cl||cl.type!=='single') return null;
  if(!seats||!seats.length) return 0.99;
  const trump=X.trump, leadSuit=X.lead?X.lead.suit:cl.suit;
  const iRuffed=cl.suit==='T'&&leadSuit!=='T';
  const oCeil=AIP.willingBeats&&iRuffed?(X._osc!==undefined?X._osc:(X._osc=oppSpendCeil(X,X.hand?X.hand.length:9))):undefined;
  let sealed=false;
  if((AIP.trumpSealW<1||AIP.lastOverW0)&&X.lead&&leadSuit==='T'&&cl.suit==='T'&&!iRuffed){
    let topPt=-1; for(const k in X.mem.unseen){ if(X.mem.unseen[k]<=0) continue; const u=keyToCard(k);
      if(effSuit(u,trump)==='T'&&cardPoints(u)>0) topPt=Math.max(topPt,ordIdx(u,trump)); }
    sealed=cl.top>topPt;
  }
  const tblPts=(X.ptsTable||0)+(AIP.sealOwnPts?countPoints(cl.cards||[]):0);
  const W=AIP.willW, lastSeat=X.remaining&&X.remaining.length?X.remaining[X.remaining.length-1]:-1;
  const myPts=(X.ptsTable||0)+countPoints(cl.cards||[]), nMine=X.hand?X.hand.length:9;
  let acc=0;
  for(const w of B.worlds){
    if(W){   // 拟合的意愿模型(test/fit-will.js):逐家「拿得出」× 意愿
      let p=1;
      for(const s of seats){ const H=w.hands[s]; if(!H) continue;
        const hasLead=H.some(c=>effSuit(c,trump)===leadSuit), tr=H.filter(c=>effSuit(c,trump)==='T');
        let beaters, kind;
        if(iRuffed){ kind=2; beaters=hasLead?[]:tr.filter(c=>ordIdx(c,trump)>cl.top); }
        else if(leadSuit!=='T'&&!hasLead){ kind=1; beaters=tr; }
        else { kind=0; beaters=H.filter(c=>effSuit(c,trump)===cl.suit&&ordIdx(c,trump)>cl.top); }
        if(!beaters.length) continue;
        let ch=beaters[0]; for(const c of beaters) if(ordIdx(c,trump)<ordIdx(ch,trump)) ch=c;
        const last=s===lastSeat?1:0, pa=X.remaining&&X.remaining.some(z=>z%2===X.seat%2&&X.remaining.indexOf(z)>X.remaining.indexOf(s))?1:0;
        const big=ch.suit==='X'||ch.rank===trump.rank||(effSuit(ch,trump)==='T'&&ch.rank===14)?1:0;
        const f=[1,kind===1?1:0,kind===2?1:0,last,Math.min(myPts,40)/10,myPts===0?1:0,big,cardPoints(ch)>0?1:0,Math.min(beaters.length,6)/3,pa,nMine<=12?1:0,last*(myPts>0?1:0),(kind===2?1:0)*(1-last)];
        let z=0; for(let i=0;i<W.length;i++) z+=W[i]*f[i];
        p*=1-clamp(1/(1+Math.exp(-z)),0,0.97);
      }
      acc+=p; continue;
    }
    let p=1;
    for(const s of seats){
      const H=w.hands[s]; if(!H) continue;
      const hasLead=H.some(c=>effSuit(c,trump)===leadSuit);
      const trumps=H.filter(c=>effSuit(c,trump)==='T');
      const lastW=AIP.lastRuffWill&&X.remaining&&X.remaining.length&&s===X.remaining[X.remaining.length-1]?AIP.lastRuffWill:0;
      const rw=lastW||ruffWill(X.ptsTable);
      let pBeat=0;
      if(iRuffed){
        if(!hasLead&&trumps.some(c=>{ const ix=ordIdx(c,trump); return ix>cl.top&&(oCeil===undefined||ix<=oCeil); }))
          pBeat=oCeil!==undefined?1:(lastW||(X.ptsTable>0?0.90:0.50));
      }else if(leadSuit!=='T'&&!hasLead){
        pBeat=trumps.length?rw:0;
      }else{
        const can=H.some(c=>effSuit(c,trump)===cl.suit&&ordIdx(c,trump)>cl.top);
        if(can){ const overW=AIP.lastOverW0&&lastW&&sealed&&!(tblPts>0)?AIP.lastOverW0:1;
          pBeat=overW*(sealed?(tblPts>0&&AIP.trumpSealWPts!==undefined?AIP.trumpSealWPts:AIP.trumpSealW):1); }
      }
      p*=1-clamp(pBeat,0,0.97);
    }
    acc+=p;
  }
  return clamp(acc/B.worlds.length,0.02,0.99);
}

/* 「本墩本队拿下」的信念版(2026-10-25):在每个抽样世界里把这一墩剩下的几家走完 ——
 * 本队暂时输着、手里有压得过当前最大的那家,按意愿模型 willWFit 的概率用最便宜的那张压,否则跟小;
 * 两条分支都走、按概率加权(最多 3 家 → 8 片叶子),再对世界取平均。对手压我、队友压回来、队友那张稳不稳,都是同一个问题。
 * 只管单张领出。 */
function willP(T, plays, seat, hand, n, behind, isHuman){
  const lead=classify(plays[0].cards,T); const cur=currentWinner(plays,T);
  const ccl=classify(plays.find(p=>p.seat===cur.seat).cards,T);
  const ls=lead.suit, hasLead=hand.some(c=>effSuit(c,T)===ls);
  const curRuff=ccl.suit==='T'&&ls!=='T';
  let kind, beaters;
  if(curRuff){ kind=2; beaters=hasLead?[]:hand.filter(c=>effSuit(c,T)==='T'&&ordIdx(c,T)>ccl.top); }
  else if(ls!=='T'&&!hasLead){ kind=1; beaters=hand.filter(c=>effSuit(c,T)==='T'); }
  else { kind=0; beaters=hand.filter(c=>effSuit(c,T)===ccl.suit&&ordIdx(c,T)>ccl.top); }
  if(!beaters.length) return {p:0};
  let ch=beaters[0]; for(const c of beaters) if(ordIdx(c,T)<ordIdx(ch,T)) ch=c;
  const pts=countPoints(plays.flatMap(p=>p.cards)), last=behind.length===0?1:0;
  const ob=behind.some(z=>z%2!==seat%2)?1:0, mb=behind.some(z=>z%2===seat%2)?1:0;
  const big=ch.suit==='X'||ch.rank===T.rank||(effSuit(ch,T)==='T'&&ch.rank===14)?1:0;
  const f=[1,kind===1?1:0,kind===2?1:0,last,Math.min(pts,40)/10,pts===0?1:0,big,cardPoints(ch)>0?1:0,Math.min(beaters.length,6)/3,ob,mb,n<=12?1:0,
           last*(pts>0?1:0),(kind===2?1:0)*ob,last*(kind===1?1:0),last*(kind===2?1:0),(kind===0?1:0)*big];
  const w=AIP.willWFit; let z=0; for(let i=0;i<w.length&&i<f.length;i++) z+=w[i]*f[i];
  /* 真人修正(test/records-will.js --all,真人 223 个样本,两折检验对数损失 0.477 → 0.455):
   * 真人断门更肯毙、末家 0 分墩更舍不得拿同门大牌去压。只对真人那一家用(view.humanSeat,自对弈里没有)。 */
  if(isHuman&&AIP.willHuman){ const a=AIP.willHuman; z+=a[0]+a[1]*(kind===1?1:0)+a[2]*(kind===0&&last&&pts===0?1:0); }
  return {p:1/(1+Math.exp(-z)),card:ch};
}
/* 「队友暂大、后面还有对手时,肯不肯自己压上去保」的特征(10-31,mateOver;test/willmate-data.js 拟合 willMateW)。
 * unseenHi(suit,top) = 这一家看来,在外比 top 大的这门牌张数(关键牌);voids = makeVoids(已完成的墩)。没得压 / 后面没有对手 → null。 */
/* 压上去用哪张(beatChoice,11-01;test/beatchoice-data.js 拟合 beatChoiceW):他所有压得过当前最大的单张(同门 / 毙,与 willP 同口径),
 * 按牌从小到大排;每张的特征从他自己看得到的算(unseenHi(su,top) = 还没打出、比 top 大的这门张数,**含他自己手里的**,这里再减掉)。cands[0] = 最便宜那张。 */
function beatChoiceCands(T, plays, seat, hand, unseenHi, mate){
  const lead=classify(plays[0].cards,T), cur=currentWinner(plays,T), ccl=classify(plays.find(p=>p.seat===cur.seat).cards,T);
  const ls=lead.suit, hasLead=hand.some(c=>effSuit(c,T)===ls), curRuff=ccl.suit==='T'&&ls!=='T';
  let bs;
  if(curRuff) bs=hasLead?[]:hand.filter(c=>effSuit(c,T)==='T'&&ordIdx(c,T)>ccl.top);
  else if(ls!=='T'&&!hasLead) bs=hand.filter(c=>effSuit(c,T)==='T');
  else bs=hand.filter(c=>effSuit(c,T)===ccl.suit&&ordIdx(c,T)>ccl.top);
  if(!bs.length) return null;
  bs=bs.slice().sort((a,b)=>ordIdx(a,T)-ordIdx(b,T));
  const seen=new Set(), cands=[]; for(const c of bs){ const k=c.suit+c.rank; if(seen.has(k)) continue; seen.add(k); cands.push(c); }   // 同点数的两张只算一张
  const pts=countPoints(plays.flatMap(p=>p.cards));
  const feats=cands.map((c,k)=>{ const su=effSuit(c,T), up=unseenHi(su,ordIdx(c,T)); let mine=0; for(const d of hand) if(effSuit(d,T)===su&&ordIdx(d,T)>ordIdx(c,T)) mine++;
    const a=Math.max(0,up-mine), pt=cardPoints(c)>0?1:0;
    return [k===0?1:0,Math.min(a,6)/3,a===0?1:0,c.suit==='X'?1:0,c.rank===T.rank&&c.suit!=='X'?1:0,c.rank===14&&c.suit!=='X'?1:0,pt,pt*(pts===0?1:0),
            ls!=='T'&&su==='T'?1:0,(Math.min(a,6)/3)*(mate?1:0),(Math.min(a,6)/3)*Math.min(pts,40)/10,
            (Math.min(a,6)/3)*(ls==='T'?1:0),(c.suit==='X'||c.rank===T.rank)&&ls==='T'?1:0]; });
  return {cands,feats};
}
function willMateFeat(T, plays, seat, hand, unseenHi, voids, behind){
  const ob=behind.filter(z=>z%2!==seat%2); if(!ob.length) return null;
  const lead=classify(plays[0].cards,T), cur=currentWinner(plays,T);
  const ccl=classify(plays.find(p=>p.seat===cur.seat).cards,T);
  const ls=lead.suit, hasLead=hand.some(c=>effSuit(c,T)===ls), curRuff=ccl.suit==='T'&&ls!=='T';
  let kind, beaters;
  if(curRuff){ kind=2; beaters=hasLead?[]:hand.filter(c=>effSuit(c,T)==='T'&&ordIdx(c,T)>ccl.top); }
  else if(ls!=='T'&&!hasLead){ kind=1; beaters=hand.filter(c=>effSuit(c,T)==='T'); }
  else { kind=0; beaters=hand.filter(c=>effSuit(c,T)===ccl.suit&&ordIdx(c,T)>ccl.top); }
  if(!beaters.length) return null;
  let ch=beaters[0]; for(const c of beaters) if(ordIdx(c,T)<ordIdx(ch,T)) ch=c;
  return {kind,pts:countPoints(plays.flatMap(p=>p.cards)),cheapPts:cardPoints(ch),
    cheapBig:ch.suit==='X'||ch.rank===T.rank||(effSuit(ch,T)==='T'&&ch.rank===14)?1:0,
    hi:unseenHi(ccl.suit,ccl.top),vB:ob.some(z=>voids[z]&&voids[z][ls])?1:0,vBT:ob.some(z=>voids[z]&&voids[z].T)?1:0,
    curSide:ccl.suit!=='T'?1:0,curLead:cur.seat===plays[0].seat?1:0,n:hand.length,mateBehind:behind.some(z=>z%2===seat%2)?1:0,card:ch};
}
/* 领出推断(信念第 4 步 b,10-31):领出那一张分 8 类,领出模型 P(类 | 领出那家的手牌) 给抽样世界加权 —— 他敢领这张 / 只领得出这张,
 * 说明了他手里(以及别人手里)有什么。test/lead-data.js 取样 + 拟合 leadModelAI / leadModelHuman。 */
function leadClass8(c, T){
  const t=effSuit(c,T)==='T', big=c.suit==='X'||c.rank===T.rank||c.rank===14, pt=cardPoints(c)>0;
  return (t?0:4)+(big?0:pt?1:c.rank>=11?2:3);
}
function leadAvail(hand, T){ let m=0; for(const c of hand) m|=1<<leadClass8(c,T); return m; }   // 手里有哪几类(只在有的类之间归一)
function leadLik(W, hand, T, declTeam, y){
  const f=leadHandFeat(hand,T,declTeam), av=leadAvail(hand,T); if(!(av>>y&1)) return 0;
  const z=W.map(r=>r.reduce((a,v,j)=>a+v*f[j],0)); let mx=-1e9; for(let k=0;k<8;k++) if(av>>k&1) mx=Math.max(mx,z[k]);
  let S=0; for(let k=0;k<8;k++) if(av>>k&1) S+=Math.exp(z[k]-mx); return Math.exp(z[y]-mx)/S;
}
function leadHandFeat(hand, T, declTeam){
  let nT=0,bigT=0,jok=0,sidePts=0,sideA=0,voids=0,maxLen=0; const len={};
  for(const c of hand){ if(effSuit(c,T)==='T'){ nT++; if(c.suit==='X'||c.rank===T.rank||c.rank===14) bigT++; if(c.suit==='X') jok++; }
    else { len[c.suit]=(len[c.suit]||0)+1; if(cardPoints(c)>0) sidePts++; if(c.rank===14) sideA++; } }
  for(const su of ['S','H','D','C']){ if(su===T.suit) continue; const l=len[su]||0; if(!l) voids++; maxLen=Math.max(maxLen,l); }
  const n=Math.max(1,hand.length);
  return [1,nT/n,Math.min(bigT,6)/3,jok/2,n/25,declTeam?1:0,Math.min(sidePts,8)/4,sideA/2,voids/2,maxLen/n,n<=8?1:0];
}
/* mateOver 用:在世界 w 里,s 那一家看来比 top 大的这门在外几张 = 我看来在外的 + 我手里(除去这手出的)+ 我知道的底 − s 手里的。 */
function mateCtx(X, cards){
  if(!((AIP.mateOver&&AIP.willMateW)||(AIP.beatChoice&&AIP.beatChoiceW))||!X.view||!X.mem) return null;
  const T=X.trump, h=X.view.history, done=h.slice(0,h.length-X.plays.length);
  const out=X.view.hand.filter(c=>!cards.some(d=>d.id===c.id)).concat(X.view.buriedKnown||[]);   // 埋的底只有庄家自己知道
  const cnt=(su,top)=>{ let n=0; for(const k in X.mem.unseen){ const c=keyToCard(k); if(X.mem.unseen[k]>0&&effSuit(c,T)===su&&ordIdx(c,T)>top) n+=X.mem.unseen[k]; }
    for(const c of out) if(effSuit(c,T)===su&&ordIdx(c,T)>top) n++; return n; };
  return {voids:makeVoids(done,T),cnt};
}
/* 压上去用哪张的分布(beatChoice):按 beatChoiceW 在他压得过的牌里取概率最大的 3 张、重新归一;关着 / 没模型 → 只用 fallback 那张。 */
function beatMix(T, plays, s, H, M, fallback){
  if(!AIP.beatChoice||!AIP.beatChoiceW||!M) return [{card:fallback,q:1}];
  const cur=currentWinner(plays,T), c=beatChoiceCands(T,plays,s,H,M.cnt,cur.seat%2===s%2);
  if(!c||c.cands.length<2) return [{card:fallback,q:1}];
  const w=AIP.beatChoiceW, z=c.feats.map(f=>f.reduce((a,v,j)=>a+v*(w[j]||0),0)), mx=Math.max(...z);
  const e=z.map(v=>Math.exp(v-mx)), top=e.map((v,k)=>[v,k]).sort((a,b)=>b[0]-a[0]).slice(0,3), S=top.reduce((a,b)=>a+b[0],0);
  return top.map(([v,k])=>({card:c.cands[k],q:v/S}));
}
function willMateP(T, plays, s, H, behind, M){
  const f=willMateFeat(T,plays,s,H,(su,top)=>{ let n=M.cnt(su,top); for(const c of H) if(effSuit(c,T)===su&&ordIdx(c,T)>top) n--; return Math.max(0,n); },M.voids,behind);
  if(!f) return {p:0};
  const x=[1,f.kind===1?1:0,f.kind===2?1:0,Math.min(f.pts,40)/10,f.pts===0?1:0,f.cheapBig,f.cheapPts>0?1:0,Math.min(f.hi,6)/3,f.hi===0?1:0,
    f.vB,f.vB*f.curSide,f.vBT,f.curLead,f.n<=12?1:0,f.mateBehind];
  const w=AIP.willMateW; let z=0; for(let i=0;i<w.length&&i<x.length;i++) z+=w[i]*x[i];
  return {p:1/(1+Math.exp(-z)),card:f.card};
}
/* 分牌命运的特征(fateFeat,11-09,test/fate-data.js / fit-fate.js):手里一张没出的副牌分牌 c,
 * 在抽样世界 B 里看:这门各家断不断、比 c 大的牌在谁手里、我和队友的主牌。只读,不改打法。 */
function fateFeat(view, c, B){
  const T=view.trump, s=effSuit(c,T), me=view.seat, mate=(me+2)%4, opps=[(me+1)%4,(me+3)%4];
  const mem=makeMemory(view), oc=ordIdx(c,T);
  let unseenS=0, hi=0;
  for(const k in mem.unseen){ const n=mem.unseen[k]; if(n<=0) continue; const x=keyToCard(k);
    if(effSuit(x,T)!==s) continue; unseenS+=n; if(ordIdx(x,T)>oc) hi+=n; }
  const myLen=view.hand.filter(x=>effSuit(x,T)===s).length, myHi=view.hand.filter(x=>effSuit(x,T)===s&&ordIdx(x,T)>oc).length;
  const myTr=view.hand.filter(x=>effSuit(x,T)==='T').length;
  let mV=0,oV=0,mHi=0,oHi=0,mVT=0,oVT=0,mTr=0,oTr=0,k=0;
  for(const w of (B&&B.worlds)||[]){ k++;
    const H=q=>w.hands[q]||[], vd=q=>!H(q).some(x=>effSuit(x,T)===s), tr=q=>H(q).filter(x=>effSuit(x,T)==='T').length,
      hh=q=>H(q).some(x=>effSuit(x,T)===s&&ordIdx(x,T)>oc);
    if(vd(mate)){ mV++; if(tr(mate)) mVT++; }
    if(opps.some(vd)){ oV++; } if(opps.some(q=>vd(q)&&tr(q))) oVT++;
    if(hh(mate)) mHi++; if(opps.some(hh)) oHi++;
    mTr+=tr(mate); oTr+=tr(opps[0])+tr(opps[1]); }
  k=Math.max(1,k);
  return {n:view.hand.length,myLen,myHi,myTr,unseenS,hi,
    pMV:mV/k,pOV:oV/k,pMVT:mVT/k,pOVT:oVT/k,pMHi:mHi/k,pOHi:oHi/k,mTr:mTr/k,oTr:oTr/k};
}
// test/fit-fate.js 拟合(11-09,自对弈 1198 副、58597 张留着的副牌分牌;检验集对数损失 0.6588(只看自己手牌)→ 0.6436(加抽样世界),分档校准 ±5 个百分点内)
const FATE_W0={b:-1.1439,w:[0.7606,0.2576,0.0483,0.6094,-0.0088,-0.0614,-0.0346,0.0173,0.0654,-0.4764,-0.0062,1.0123,-0.496,-0.572,0.465,1.2481,-1.0212,0.2511,0.8485]};
function fateX(f, decl, pts){
  return [decl,pts===10?1:0,f.n/25,f.myLen/5,Math.min(f.myHi,3)/3,f.myTr/10,f.hi===0?1:0,Math.log(1+f.hi),f.unseenS/10,
    f.pMV,f.pOV,f.pMVT,f.pOVT,f.pMHi,f.pOHi,f.mTr/10,f.oTr/20,f.pMHi*(1-f.pOHi),(f.hi===0?1:0)*(1-f.pOVT)];
}
function fateP(view, c, B){
  const W=AIP.fateW||FATE_W0, x=fateX(fateFeat(view,c,B),view.declSeat!==undefined&&view.seat%2===view.declSeat%2?1:0,cardPoints(c));
  let z=W.b; for(let j=0;j<x.length&&j<W.w.length;j++) z+=W.w[j]*x[j];
  return 1/(1+Math.exp(-z));
}
function teamWinBelief(X, cards, B){
  if(!B||!X.lead||X.lead.type!=='single'||cards.length!==1) return null;
  const M=mateCtx(X,cards);
  const T=X.trump, me=X.seat%2, hs=X.view&&X.view.humanSeat!==undefined?X.view.humanSeat:-1;
  const plays0=[...X.plays,{seat:X.seat,cards}];
  const order=X.remaining||[];
  let acc=0;
  for(const w of B.worlds){
    const rec=(plays,i)=>{
      if(i>=order.length) return currentWinner(plays,T).seat%2===me?1:0;
      const s=order[i], H=w.hands[s]; if(!H) return rec(plays,i+1);
      const cur=currentWinner(plays,T);
      if(cur.seat%2===s%2){                                 // 本队赢着:跟小(mateOver:后面还有对手时按 willMateP 压上去保)
        const q=M&&AIP.mateOver&&i<order.length-1?willMateP(T,plays,s,H,order.slice(i+1),M):null;
        if(!q||!q.p) return rec(plays,i+1);
        let y=0; for(const b of beatMix(T,plays,s,H,M,q.card)) y+=b.q*rec([...plays,{seat:s,cards:[b.card]}],i+1);
        return q.p*y+(1-q.p)*rec(plays,i+1);
      }
      const r=willP(T,plays,s,H,H.length,order.slice(i+1),hs===s);
      if(!r.p) return rec(plays,i+1);
      let y=0; for(const b of beatMix(T,plays,s,H,M,r.card)) y+=b.q*rec([...plays,{seat:s,cards:[b.card]}],i+1);
      return r.p*y+(1-r.p)*rec(plays,i+1);
    };
    acc+=rec(plays0,0);
  }
  return clamp(acc/B.worlds.length,0.02,0.99);
}

/* 不压的那一家往这墩里放多少分的期望(test/dump-data.js + fit-dump.js,16364 个样本,平均绝对误差 1.08 分):
 * 被迫(本门只剩分牌 / 断门且副牌只剩分牌)= 那张;否则 = 手里最大分牌 × P(放)。替 laterPoints 的 dumpPartner / dumpOpp 常数。 */
function dumpExp(T, lead, hand, mateWin, last, tbl){
  const ls=lead.suit, inS=hand.filter(c=>effSuit(c,T)===ls);
  let avail, forced;
  if(inS.length){ const pts=inS.filter(c=>cardPoints(c)>0); avail=pts.length?Math.max(...pts.map(cardPoints)):0; forced=pts.length===inS.length; }
  else { const side=hand.filter(c=>effSuit(c,T)!=='T'), pts=side.filter(c=>cardPoints(c)>0);
         avail=pts.length?Math.max(...pts.map(cardPoints)):0; forced=side.length>0&&pts.length===side.length; }
  if(avail<=0) return 0;
  if(forced) return avail;
  const w=AIP.dumpW, has=inS.length?1:0, n=hand.length;
  const f=[1,mateWin,last,has,mateWin*last,ls==='T'?1:0,Math.min(tbl,40)/10,n<=12?1:0,avail>=10?1:0,mateWin*has];
  let z=0; for(let i=0;i<w.length;i++) z+=w[i]*f[i];
  return avail/(1+Math.exp(-z));
}
/* 本墩的期望得失分(信念版,beliefSurv 位 16):逐世界把本墩走完,压不压用 willP、不压的放多少分用 dumpExp,
 * 返回 {p:本队拿下的概率, ev:E[本墩分 ×(拿下 +1 / 丢了 −1)]}。只管单张领出。 */
function trickEVBelief(X, cards, B){
  if(!B||!X.lead||X.lead.type!=='single'||cards.length!==1) return null;
  const T=X.trump, me=X.seat%2, hs=X.view&&X.view.humanSeat!==undefined?X.view.humanSeat:-1;
  const plays0=[...X.plays,{seat:X.seat,cards}];
  const order=X.remaining||[], lead=X.lead;
  const pts0=countPoints(plays0.flatMap(p=>p.cards)), M=mateCtx(X,cards);
  let aP=0, aE=0;
  for(const w of B.worlds){
    const rec=(plays,i,pts)=>{
      if(i>=order.length){ const win=currentWinner(plays,T).seat%2===me; return [win?1:0,win?pts:-pts]; }
      const s=order[i], H=w.hands[s]; if(!H) return rec(plays,i+1,pts);
      const last=i===order.length-1?1:0;
      const cur=currentWinner(plays,T);
      if(cur.seat%2===s%2){
        const no=rec(plays,i+1,pts+dumpExp(T,lead,H,1,last,pts));
        const q=M&&AIP.mateOver&&!last?willMateP(T,plays,s,H,order.slice(i+1),M):null;
        if(!q||!q.p) return no;
        const yes=[0,0]; for(const b of beatMix(T,plays,s,H,M,q.card)){ const o=rec([...plays,{seat:s,cards:[b.card]}],i+1,pts+cardPoints(b.card)); yes[0]+=b.q*o[0]; yes[1]+=b.q*o[1]; }
        return [q.p*yes[0]+(1-q.p)*no[0], q.p*yes[1]+(1-q.p)*no[1]];
      }
      const r=willP(T,plays,s,H,H.length,order.slice(i+1),hs===s);
      const no=rec(plays,i+1,pts+dumpExp(T,lead,H,0,last,pts));
      if(!r.p) return no;
      const yes=[0,0]; for(const b of beatMix(T,plays,s,H,M,r.card)){ const o=rec([...plays,{seat:s,cards:[b.card]}],i+1,pts+cardPoints(b.card)); yes[0]+=b.q*o[0]; yes[1]+=b.q*o[1]; }
      return [r.p*yes[0]+(1-r.p)*no[0], r.p*yes[1]+(1-r.p)*no[1]];
    };
    const o=rec(plays0,0,pts0); aP+=o[0]; aE+=o[1];
  }
  return {p:clamp(aP/B.worlds.length,0.02,0.99),ev:aE/B.worlds.length};
}

/* beliefSurv(belief-plan 第 2 步,2026-10-25):把「抽样信念 + 拟合意愿」接进决策。位开关:
 *   1 = 跟牌时压过当前最大的候选(pTeamWin 里的 p0)   2 = 「队友暂大有多稳」(followCtx 的 certainty)
 * 只管单张;每次决策只抽一次世界(缓存在 X 上)。0 = 旧行为。 */
function survB(X, cl, seats, cards){
  if(!X.view||!cl||cl.type!=='single') return null;
  const B=X._B!==undefined?X._B:(X._B=makeBelief(X.view,X.plays,AIP.beliefM));
  if(!B) return null;
  const sv=AIP.willW; AIP.willW=AIP.willWSurv;
  try{ return pSurviveBelief(X,{...cl,cards:cards||cl.cards},seats,B); } finally{ AIP.willW=sv; }
}

/* 真 AI 推演:四家都用 aiChooseLead / aiChooseFollow(推演里关掉搜索,避免递归)。 */
let EG_IN_ROLLOUT=false;
function rolloutAI(st){
  const {trump,declSeat,kitty}=st;
  const hands=st.hands.map(h=>h.slice());
  const history=st.history.slice();
  let plays=st.plays.map(p=>({seat:p.seat,cards:p.cards.slice()}));
  let leader=st.leader, defPoints=st.defPoints, lastWinner=-1, lastLeadSize=1, guard=0;
  const was=EG_IN_ROLLOUT; EG_IN_ROLLOUT=true;
  try{
    while(hands.some(h=>h.length)||plays.length){
      while(plays.length<4){
        const seat=plays.length?(plays[0].seat+plays.length)%4:leader, hand=hands[seat];
        const view={seat,hand,trump,declSeat,history:history.concat(plays),buriedKnown:seat===declSeat?kitty:[]};
        let cards;
        if(!plays.length){ cards=aiChooseLead(view).cards; const chk=checkThrow(hands,seat,cards,trump); if(!chk.ok) cards=chk.forced; }
        else{ const lead=classify(plays[0].cards,trump); cards=aiChooseFollow(view,plays).cards;
          if(!isLegalFollow(hand,lead,cards,trump)) cards=genFollow(hand,lead,trump,st.rand); }
        cards.forEach(c=>removeCard(hand,c)); plays.push({seat,cards});
      }
      lastLeadSize=plays[0].cards.length;
      const res=resolveTrick(plays,trump);
      if(res.winner%2!==declSeat%2) defPoints+=res.points;
      lastWinner=res.winner; leader=res.winner; history.push(...plays); plays=[];
      if(++guard>30) break;
    }
  } finally { EG_IN_ROLLOUT=was; }
  return {defPoints,lastWinner,lastLeadSize};
}

let VNET_MODEL=null;       // {probs(sv)→41 类概率};由测试脚本 / 以后的网页加载器注册
function setVnet(m){ VNET_MODEL=m||null; }
function endgameSearch(view, plays, cands){
  if(!AIP.egSearch||EG_IN_ROLLOUT) return null;
  const trump=view.trump;
  const n=view.hand.length;
  const useV=!!(AIP.vnet&&VNET_MODEL&&n>AIP.egMaxCards);
  if(n<1||(n>AIP.egMaxCards&&!useV)) return null;
  if(useV) cands=cands.slice(0,AIP.vnetMaxCands);
  if(view.declSeat===undefined||view.declSeat<0) return null;
  if(cands.length<2||cands.length>AIP.egMaxCands) return null;   // 只有一个候选,没什么可搜的
  const mem=makeMemory(view);
  const unseen=[];
  let uid=0;
  for(const k in mem.unseen){
    const c=keyToCard(k);
    for(let i=0;i<mem.unseen[k];i++) unseen.push({suit:c.suit,rank:c.rank,id:'e'+(uid++)});
  }
  const seats=[0,1,2,3].filter(s=>s!==view.seat);
  const played=new Set((plays||[]).map(p=>p.seat));
  const sizes={}; seats.forEach(s=>{ sizes[s]=n-(played.has(s)?1:0); });
  const kittySize=view.buriedKnown&&view.buriedKnown.length?0:RULES.kittySize;
  if(unseen.length!==seats.reduce((a,s)=>a+sizes[s],0)+kittySize) return null;
  const voids=makeVoids(view.history||[],trump);
  const reads=makeReads(view.history||[],trump);
  const capMemo={};   // 纯函数,记下来(信念服务那边量过:抽样提速约 6 倍,结果逐位相同)
  const capOf=(s,su)=>{ const k=s+su; return capMemo[k]!==undefined?capMemo[k]:(capMemo[k]=maxHoldIn(reads,mem,s,su,trump)); };
  const pVoidOf=AIP.egVoidW>0?makeVoidProb(reads,mem,trump,n,{declSeat:view.declSeat,me:view.seat}):null;
  const rand=rng((view.history||[]).length*7919+view.seat*31+n*17+1);
  /* 亮主者手里钉死的牌:亮 k 张级牌 → 他手里有 k 张该门级牌(减去他已经打出的);王对同理。 */
  const known=[];
  const decl=view.curDecl||view.decl;
  if(AIP.egDeclKnown&&decl&&decl.seat>=0&&decl.seat!==view.seat&&seats.includes(decl.seat)){
    const want=decl.strength>=3?{suit:'X',rank:decl.strength===4?16:15,n:2}
             :decl.suit?{suit:decl.suit,rank:trump.rank,n:decl.strength}:null;
    if(want){
      let playedByHim=0;
      for(const pl of (view.history||[])) if(pl.seat===decl.seat) for(const c of pl.cards) if(c.suit===want.suit&&c.rank===want.rank) playedByHim++;
      for(const pl of (plays||[])) if(pl.seat===decl.seat) for(const c of pl.cards) if(c.suit===want.suit&&c.rank===want.rank) playedByHim++;
      for(let i=0;i<want.n-playedByHim;i++) known.push({seat:decl.seat,suit:want.suit,rank:want.rank});
    }
  }
  const ctx={unseen,sizes,seats,voids,trump,kittySize,capOf,known,pVoidOf};
  const myTeam=view.seat%2, declTeam=view.declSeat%2;
  const rs=roundScore(view);
  const worlds=[];
  const nSamp=useV?AIP.vnetSamples:AIP.egSamplesBy>0&&n>5?Math.max(AIP.egMinSamples,AIP.egSamples-AIP.egSamplesBy*(n-5)):AIP.egSamples;
  for(let i=0;i<nSamp;i++){
    const w=sampleWorld(ctx,rand);
    if(w) worlds.push(w);
  }
  if(worlds.length<AIP.egMinSamples) return null;
  const out=cands.map(c=>({cards:c.cards,u:0,v:[]}));
  let utilBin=null;
  if(useV){   // 终局闲家总分 5b → 本队净升几级(同一把 scoreRound / levelUtility,最后一箱记 200)
    utilBin=new Float64Array(41);
    for(let b=0;b<41;b++) utilBin[b]=levelUtility(scoreRound({defPoints:5*b,kitty:[],defWonLastTrick:false,lastLeadSize:1}),myTeam,declTeam);
  }
  for(const w of worlds){
    const kitty=view.buriedKnown&&view.buriedKnown.length?view.buriedKnown:w.kitty;
    for(const o of out){
      const hands=[[],[],[],[]];
      seats.forEach(s=>{hands[s]=w.hands[s].slice();});
      hands[view.seat]=view.hand.filter(x=>!o.cards.some(y=>y.id===x.id));
      const p2=(plays||[]).map(p=>({seat:p.seat,cards:p.cards.slice()}));
      p2.push({seat:view.seat,cards:o.cards});
      let leader=p2[0].seat, defPoints=rs.def, pl=p2;
      if(p2.length===4){
        const res=resolveTrick(p2,trump);
        if(res.winner%2!==declTeam) defPoints+=res.points;
        leader=res.winner; pl=[];
        if(!hands.some(h=>h.length)){
          const sc=scoreRound({defPoints,kitty,defWonLastTrick:res.winner%2!==declTeam,
                               lastLeadSize:p2[0].cards.length});
          const u=levelUtility(sc,myTeam,declTeam); o.u+=u; o.v.push(u); continue;
        }
      }
      if(useV){
        const pr=VNET_MODEL.probs({hands,kitty,plays:pl,leader,defPoints,trump,declSeat:view.declSeat,
                                   curWinner:pl.length?currentWinner(pl,trump).seat:-1});
        let u=0; for(let b=0;b<41;b++) u+=pr[b]*utilBin[b];
        o.u+=u; o.v.push(u); continue;
      }
      if(AIP.egExact&&n<=AIP.egExact){
        const u=egSolve({hands,plays:pl,leader,defPoints,trump,declSeat:view.declSeat,kitty,rootTeam:myTeam},-1e9,1e9);
        o.u+=u; o.v.push(u);
        continue;
      }
      const r=AIP.egRolloutAI&&n<=AIP.egRolloutAI
        ? rolloutAI({hands,plays:pl,leader,defPoints,trump,declSeat:view.declSeat,kitty,rand,
                     history:(view.history||[]).slice(0,(view.history||[]).length-(plays||[]).length).concat(p2.length===4?p2:[])})
        : rolloutToEnd({hands,plays:pl,leader,defPoints,trump,declSeat:view.declSeat,mem,rand});
      const sc=scoreRound({defPoints:r.defPoints,kitty,
        defWonLastTrick:r.lastWinner>=0?r.lastWinner%2!==declTeam:false,
        lastLeadSize:r.lastLeadSize});
      const u=levelUtility(sc,myTeam,declTeam); o.u+=u; o.v.push(u);
    }
  }
  out.forEach(o=>{o.u/=worlds.length;});
  out.samples=worlds.length;
  return out;
}
/* 搜索要不要推翻启发式那手 cur:最优候选高出 egMargin 级,且(egZ>0 时)配对差显著。返回要改判成的候选或 null。 */
function egOverride(eg, cur){
  const top=eg.slice().sort((a,b)=>b.u-a.u)[0];
  if(!top||!cur||top.cards===cur.cards||top.u-cur.u<=AIP.egMargin) return null;
  if(AIP.egZ>0){
    const n=top.v.length; if(n<2||cur.v.length!==n) return null;
    let m=0; for(let i=0;i<n;i++) m+=top.v[i]-cur.v[i]; m/=n;
    let ss=0; for(let i=0;i<n;i++){ const d=top.v[i]-cur.v[i]-m; ss+=d*d; }
    const se=Math.sqrt(ss/(n-1)/n);
    if(m<=AIP.egZ*se) return null;
  }
  return top;
}

// 领出决策
function aiChooseLead(view){
  const L=leadCtx(view);
  const {trump}=L;
  const bySuit={};
  view.hand.forEach(c=>{(bySuit[effSuit(c,trump)]=bySuit[effSuit(c,trump)]||[]).push(c);});
  const cands=[];
  for(const s in bySuit){
    const comps=decompose(bySuit[s],trump);
    for(const comp of comps){
      const cl={type:comp.type,len:comp.len,suit:s,top:comp.top,cards:comp.cards};
      const r=scoreLeadPlay(L,cl,comp.cards);
      cands.push({cards:comp.cards,score:r.score,reason:r.reason,suit:s,trumpPen:r.trumpPen,pWin:r.pWin});
    }
    // 甩牌候选:整门多组件且全是钢板(引擎 checkThrow 仍会最终把关)
    if(s!=='T'&&comps.length>=2&&bySuit[s].length<=6){
      const cl=classify(bySuit[s],trump);
      if(cl&&cl.type==='throw'){
        const r=scoreLeadPlay(L,cl,bySuit[s]);
        if(r.score>40||AIP.throwEval) cands.push({cards:bySuit[s],score:r.score,reason:r.reason});   // throwEval:按失败概率打过分,交给排序
      }
    }
    /* 甩**子集**:本门里压不住的那几组一起甩,把带不动的小牌留下。
     *
     * 报障三条其实是同一件事,根子都在上面那段只认「整门」:
     *   · ♣KK 领出后确认没人有 ♣ 对 → 剩下的 ♣10♣10 和 ♣7♣7 该一次甩掉,
     *     可只要手上还有一张管不住的 ♣ 小牌,整门就甩不成立,候选压根不生成;
     *   · 副色 AAK / AKK 同理 —— A 和 KK 各自都压不住,整门带上一张小牌就废了;
     *   · 教练「不能辨别撒牌比单张更大」也是它:候选集里没有子集甩牌,
     *     只能拿单张去比,自然永远建议单张。
     *
     * 为什么值得甩:一墩里「后出的牌结构必须和领出的一样才参与比较」(RULES E)。
     * 分两次打两个对子,对手有**一个**主对就能端走一次;两对一起甩,
     * 他得同时有**两个**主对才拿得走 —— 概率低得多。牌型本身就是护甲。
     *
     * 判据只用「这一组在本门压不住」(isBossPlay),不猜对手断不断门 ——
     * 断门归 ruffable 那一项管,两件事不混在一起。 */
    if(AIP.throwBossSubset&&s!=='T'&&comps.length>=2){
      const boss=comps.filter(cp=>isBossPlay({type:cp.type,len:cp.len,suit:s,top:cp.top},L.mem,trump));
      if(boss.length>=2&&boss.length<comps.length){
        const cs=boss.reduce((a2,cp)=>a2.concat(cp.cards),[]);
        const cl2=classify(cs,trump);
        if(cl2&&cl2.type==='throw'){
          const r2=scoreLeadPlay(L,cl2,cs);
          if(r2.score>40) cands.push({cards:cs,score:r2.score,reason:r2.reason});
        }
      }
    }
  }
  // v3 这里还硬塞过一颗 `score:46 主力雄厚,钓主清场` 的候选。常数 46 无条件压过其他所有
  // 候选,且不看对手还剩几张主 —— 现在钓主的收益由 drawTrumpValue 在正常评分里算出来,
  // 所有主牌组件都能参与竞争,不需要这颗特例。
  /* §7.13 阶段 0:领主的代价是相对的(见 AIP.trumpLeadRel)。
   * 手上没有「副花里高概率赢墩、对手又不太可能断这门」的一手时,钓主不再背那两笔绝对罚分。 */
  let relIntoVoid=false;     // 教练对账用:这一手的钓主候选有没有被退还罚分
  if(AIP.trumpLeadRel&&view.hand.length>AIP.egMaxCards){
    // 只在产品方说的那个情形里改判:原本的首选是**领进对手多半断的副花**。
    // 首选若是副花里的钢板 / 高概率赢墩的牌,或者只是副花小牌探路,都不动。
    const top=cands.reduce((a,c)=>c.score>a.score?c:a,cands[0]);
    const intoVoid=top&&top.suit!=='T'&&L.oppVoidP(top.suit)>=0.5;
    relIntoVoid=!!intoVoid;
    if(intoVoid) for(const c of cands) if(c.suit==='T'&&c.trumpPen>0){
      c.score+=AIP.trumpLeadRel*c.trumpPen;
      c.reason='副花里没有稳当的一手,只剩领进对手断门 —— 钓主,把牌权交出去';
    }
  }
  /* 闲家中盘单领王(#17,产品方原则 7「王留到最后」):joker-lead 反事实(1600 副、596 次,真 AI 打完)量出
   * 闲家领王比最好的非王领出 −0.107 ±0.036 级 / −3.0 分;庄家 −0.04(不显著)、帮家 +0.10(不显著)。只罚闲家。 */
  if(AIP.jokerLeadDef&&view.seat%2!==view.declSeat%2&&view.hand.length>AIP.jokerLeadDefMin)
    for(const c of cands) if(c.cards.length===1&&c.cards[0].suit==='X') c.score-=AIP.jokerLeadDef;
  /* leadFix 2(11-11,产品方 ee225ff7 第 7 墩):两个对手都确定没主了(硬断门,或读牌上界为 0)—— 领主吊不出对手任何东西,
   * 对手也不会往上贴分,只会逼队友跟主(队友被迫拿小王跟)。领主的候选一律扣 leadVoidTrumpPen。 */
  if(AIP.leadFix&2&&view.hand.some(c=>effSuit(c,view.trump)!=='T')){
    const T=view.trump, vd=makeVoids(view.history||[],T), rd=makeReads(view.history||[],T), mem=makeMemory(view);
    const oppNoT=[(view.seat+1)%4,(view.seat+3)%4].every(q=>vd[q]['T']||maxHoldIn(rd,mem,q,'T',T)===0);
    if(oppNoT) for(const c of cands) if(c.cards.every(x=>effSuit(x,T)==='T')){ c.score-=AIP.leadVoidTrumpPen;
      c.reason=countPoints(c.cards)>0?'对手都没主了 —— 这张主稳收,顺手把分收进来(不为吊主)':'对手都没主了 —— 领主吊不出东西,只逼队友跟主'; }
  }
  /* kittyGuard 2:后期(2 ≤ 剩 ≤ kgEnd 张)领掉手里唯一一张稳吃末墩的牌 → 扣末墩价值;
   * kittyGuard 4:庄家底里有分、中盘(剩 > kgEnd 张)领王 / 主级牌 → 扣底分 × 2 × kgLeadW(216af392 第 5 墩:三张王、底 10 分,第 5 墩就领小王)。 */
  if(AIP.kittyGuard&6){
    const LW=lastWinnerInfo(view), n=view.hand.length, T=view.trump;
    for(const c of cands){
      if(AIP.kittyGuard&2&&n>=2&&n<=AIP.kgEnd&&LW.sure.length===1&&c.cards.some(x=>x.id===LW.sure[0].id)&&c.cards.length<n){ c.score-=LW.V; c.reason='(留着守末墩)'+c.reason; }
      if(AIP.kittyGuard&4&&n>AIP.kgEnd&&view.declSeat===view.seat&&view.buriedKnown&&countPoints(view.buriedKnown)>0
         &&c.cards.some(x=>x.suit==='X'||(x.rank===T.rank&&x.suit===T.suit))) c.score-=countPoints(view.buriedKnown)*2*AIP.kgLeadW;
    }
  }
  if(AIP.hfLead){
    const K=hfCtx(view,L.mem);
    for(const c of cands){ c.hfc=hfCorr('lead',hfLeadFeats(view,c.cards,K)); c.score+=AIP.hfLead*c.hfc; }
  }
  cands.sort((a,b)=>b.score-a.score);
  let best=cands[0]||{cards:[view.hand[0]],reason:'兜底',score:0};
  /* 没有好领法时钓主(tiaoWhenBad,ai-progress 第四节第 12 项 F,11-07):中盘、首选打分 < tiaoWhenBadThr、手里有不带分的小主(不是王 / 级牌 / 主 A)
   * → 领最小的那张小主。cf-situations T 类(1200 副、9652 个局面):首选分 < 0 时钓主比 AI 首选 +0.079 ±0.025 级(庄家 +0.136 ±0.041),
   * 首选分 ≥ 0 时 −0.035(AI 对)。0 = 旧行为。 */
  if(AIP.tiaoWhenBad&&(AIP.tiaoWhenBad===1||(AIP.tiaoWhenBad===2&&view.seat===view.declSeat)||(AIP.tiaoWhenBad===3&&view.seat%2===view.declSeat%2))&&view.hand.length>12&&best.score<AIP.tiaoWhenBadThr){
    const small=view.hand.filter(c=>effSuit(c,trump)==='T'&&c.suit!=='X'&&c.rank!==trump.rank&&c.rank!==14&&cardPoints(c)===0)
      .sort((a,b)=>ordIdx(a,trump)-ordIdx(b,trump));
    if(small.length&&!(best.cards.length===1&&small.some(c=>c.id===best.cards[0].id))){
      const hit=cands.find(q=>q.cards.length===1&&q.cards[0].id===small[0].id);
      best={...(hit||{score:best.score,suit:'T'}),cards:[small[0]],reason:'没有好领法 —— 钓一张小主,看队友接不接、对手肯花多大的主'};
    }
  }
  /* v0.7.0:收官交给搜索。只用它**排序**(目标函数是「净升几级」,和分制不同量纲),
   * 而且要比启发式选中的那个高出 egMargin 级才改判 —— 样本噪声区里仍然听启发式的。 */
  const eg=endgameSearch(view,null,cands.slice(0,AIP.egMaxCands));
  if(eg){
    const cur=eg.find(o=>o.cards===best.cards);
    const top=egOverride(eg,cur);
    if(top){
      const c=cands.find(x=>x.cards===top.cards);
      if(c) best={...c,reason:'收官推演:'+c.reason+`(${eg.samples}样本,净升 ${top.u.toFixed(2)} 级)`};
    }else if(cur) best={...best,reason:best.reason+`(收官推演确认,净升 ${cur.u.toFixed(2)} 级)`};
  }
  // all / eg / relIntoVoid:给教练对账用(v0.7.31;只多带字段,决策不变)
  return {...best,cands:cands.slice(0,3),all:cands,eg:eg||null,relIntoVoid};
}

// 教练用:给任意一手领出打分
function coachScoreLead(view, cards){
  return scoreLeadPlay(leadCtx(view),classify(cards,view.trump),cards).score;
}

/* ============================================================
 * 教练评估(v0.7.31):你这一手 vs 教练的首选,在 AI 自己那张候选表上对账
 * ============================================================
 *
 * 失误反馈原来是 `best.score − coachScoreFollow(你这手)`。对账(test/audit-coach.js,60 局)查出三处口径不一:
 *   ① aiChooseFollow 给候选加的规则加成 / 罚分(ruffOppBonus、ruffVoidBehind、ruffPartnerBonus、
 *      overPartner、ruffGuardBonus)和钓主墩的牌权口径(tiaoAccept 设的 X.tempoW),
 *      coachScoreFollow 一样都没有 —— 跟牌侧 17% 的候选教练和 AI 给的分对不上,378 个差 ≥6 分;
 *   ② 领出侧 trumpLeadRel 退还罚分的钓主候选,教练照扣,每个多扣约 30 分;
 *   ③ 收官推演改判时,首选的启发式分比候选表第一名低 —— 你出第一名,分差 ≤0,
 *      推演量出来更差的那一手**永远不报**(134 次里 118 次)。
 *
 * coachScoreFollow / coachScoreLead 原样保留:AI 的 partnerRuffDump、自测、cf-* 量具都在用它们,
 * 改了就是改 AI。教练改走这里:
 *   · 你这手就在 AI 的候选表里 → 直接取 AI 给它的分,逐字同口径;
 *   · 不在(候选之外的出法)→ 同一个上下文(含 tempoW)+ 同一套规则加成现场打分,胜负用 currentWinner 判;
 *   · 收官推演生效的局面 → 分差按「净升级数 × COACH_EG_PTS」折算,和 AI 做决定用的是同一把尺子。
 *
 * 「把握」= 首选领先第二名多少(同一单位)。分差小于噪声、或者命中已知短板(跨阶梯线,§7 第一行 /
 * 场景 H1 仍是 todo)时,教练不该用讲规则的语气说它。 */
const COACH_EG_PTS=40;          // 一级 = 40 分(阶梯 0/40/80/120/160)
/* 领出打分折成「亏多少分」的除数。原来是 4(「领出含牌权战略值,量纲约为跟牌 4 倍」,没量过)。
 * v0.7.62 量了(test/lead-rank.js K=14 DUMP,854 个中盘领出,候选各自真 AI 续打到局终):旧口径报「约亏 12~20 分」的,
 * 实际首选平均只多得 2.2 ±0.6 分(0.085 级)、首选更好的只有 56%;报 20~30 分的实际 4.0 ±1.3 分(55%);3~12 分的 1.5~2.2 分(52~53%)。
 * 领出打分差在 30 以内几乎就是噪声(和 AI 线量的领出排对率 52% 一致),报成失误是在冤枉人 —— 除数改 12,
 * 中档门槛 12 分要打分差 ≥ 144 才报(旧 48)。跟牌侧(183 个局面)大致对得上,不动。 */
const COACH_LEAD_SCALE=12;
const COACH_CONF={high:12, mid:4};
const coachSame=(a,b)=>a.length===b.length&&a.every(x=>b.some(y=>y.id===x.id));

// 候选之外的跟牌:与 aiChooseFollow 同一上下文、同一套规则加成
function coachFollowScoreFull(view, plays, cards){
  const X=followCtx(view,plays);
  const {trump,lead}=X;
  if(AIP.tiaoAccept&&plays[0].seat===X.partnerSeat&&lead.suit==='T'&&lead.type==='single'
     &&plays[0].cards[0].suit!=='X'&&!isBossPlay(lead,X.mem,trump))
    X.tempoW=AIP.leadTempoWeight;
  const q=coachFollowPen(X,view,plays,cards);
  return {score:scorePlay(X,cards,q.cat,q.wins)-q.pen, cat:q.cat, reason:null};
}
// 一手跟牌的定性(cat、赢不赢)和生成阶段那几条规则的加减分 —— 与 aiChooseFollow 里对应的生成器同一口径
function coachFollowPen(X, view, plays, cards){
  const {trump,lead}=X;
  const wins=currentWinner(plays.concat([{seat:view.seat,cards}]),trump).seat===view.seat;
  const cl=classify(cards,trump);
  const isRuff=wins&&!!cl&&cl.suit==='T'&&lead.suit!=='T';
  let cat='cheap';
  if(wins) cat=isRuff?'ruff':'over';
  else if(countPoints(cards)) cat='dump';
  else if(cards.some(c=>effSuit(c,trump)!==lead.suit)) cat='discard';
  let pen=0;
  if(wins&&!X.partnerWinning&&isRuff){
    if(AIP.ruffOppRule&&X.ptsTable>=AIP.ruffOppMinPts) pen+=AIP.ruffOppBonus;
    if(X.remainingOpp.some(s=>X.voids[s]&&X.voids[s][lead.suit])) pen+=AIP.ruffVoidBehind;
  }else if(wins&&X.partnerWinning){
    const voidLead=!view.hand.some(c=>effSuit(c,trump)===lead.suit);
    if(isRuff&&!X.isLast&&!X.curBoss&&X.ptsTable>=AIP.ruffPartnerMinPts&&voidLead) pen+=AIP.ruffPartnerBonus;
    else pen+=AIP.overPartner;
  }
  return {cat,wins,pen};
}
/* 候选分的胜负口径对账(v0.7.50,试玩报障「用主分牌毙下来被说打错」):
 * followBeatsCheck 关着(v0.7.37 起),AI 的「贴分 / 跟小 / 垫牌」候选一律按**不赢墩**打分 —— 断门时它们挑出来的
 * 常常是一张主,实际上毙下了这墩。末家断门拿 ♥10 毙,候选表里它挂着「跟分」、本队拿下 2%,于是比拿 ♥5 毙「亏 59 分」。
 * AI 自己选哪手不动(约束 6);教练拿候选分去评**你出的这手**、排建议单时,把胜负按 currentWinner 改过来:
 * 只换掉 scorePlay 那一段(换成 coachFollowScoreFull,与候选外的出法同一口径),AI 额外的加减分(ruff2Plan、feedPlan……)原样保留。 */
function coachCandScore(view, plays, c){
  if(!c||c.cat===undefined||!c.cards) return c?c.score:0;
  const wins=currentWinner(plays.concat([{seat:view.seat,cards:c.cards}]),view.trump).seat===view.seat;
  const beat=c.cat==='ruff'||c.cat==='over';
  if(wins===beat) return c.score;
  const X=followCtx(view,plays);
  if(AIP.tiaoAccept&&plays[0].seat===X.partnerSeat&&X.lead.suit==='T'&&X.lead.type==='single'
     &&plays[0].cards[0].suit!=='X'&&!isBossPlay(X.lead,X.mem,X.trump))
    X.tempoW=AIP.leadTempoWeight;
  return c.score-scorePlay(X,c.cards,c.cat,beat)+coachFollowScoreFull(view,plays,c.cards).score;
}
/* 「先把分垫给 / 跟给后面的队友」(AI 第 2 家贴分,v0.7.37 起的理由「队友还在后面」)—— v0.7.50 试玩报障
 * 「用主分牌毙下来被说打错、建议改送副牌分牌」。这一类打分器给的分差远大于真实差距:
 *   · 定点反事实(自对弈 300 局、真 AI 续打,`备选 − AI`):断门时改成最小的主毙 −0.04 ±0.04 级、不带分的主毙 −0.07 ±0.04、
 *     垫不带分的副牌 −0.02 ±0.05;有这门时改跟最小不带分的 −0.06 ~ −0.11 ±0.07 —— 都只差 1~3 分,而教练报的是「约亏 14~56 分」。
 *   · 下家(对手)已经确定断了这门时更糟:AI 的本墩推演里本队暂大的那家一律跟小 —— 下家看他队友那张小牌暂大,就当他不会毙;
 *     AI 估本队拿下 63%,实际 35%(第 2 家这样贴分 155 次)。这是 AI 的已知短板,交 AI 线修(ai-progress 第 11 项)。
 * 教练这边(约束 6:首选不动):你没贴(少带分)或者自己赢下这墩,都不算失误;建议单把这几手列成「也可以」;
 * 下家已知断门时另说一句「存疑」。返回 {known, seat, suit} 或 null(known = 下家已知断门)。 */
function coachFeedDoubt(view, plays, adv){
  if(!plays||plays.length!==1||!adv||!countPoints(adv.cards)) return null;
  if(!/队友还在后面|队友多半断这门、会毙/.test(adv.reason||'')) return null;
  const t=view.trump, lead=classify(plays[0].cards,t);
  if(!lead||lead.suit==='T'||lead.type!=='single') return null;      // 反事实量的是单张墩
  const s3=(view.seat+1)%4;
  if(currentWinner(plays.concat([{seat:view.seat,cards:adv.cards}]),t).seat%2===view.seat%2) return null;
  const voids=makeVoids(view.history||[],t);
  return {known:!!(voids[s3]&&voids[s3][lead.suit]),seat:s3,suit:lead.suit};
}
// 上面那一类里,这手算不算「也行」:少带了分,或者自己赢下了这墩(不动王、级牌、主 A —— 反事实量的是小主毙)
function coachFeedOK(view, plays, adv, cards){
  if(coachSame(cards,adv.cards)) return false;
  const t=view.trump, big=c=>c.suit==='X'||c.rank===t.rank||(effSuit(c,t)==='T'&&c.rank===14);
  return countPoints(cards)<countPoints(adv.cards)&&!cards.some(big)
      ||currentWinner(plays.concat([{seat:view.seat,cards}]),t).seat===view.seat&&!cards.some(big);
}
function coachLeadScoreFull(view, cards, adv){
  const cl=classify(cards,view.trump);
  if(!cl) return {score:-20,reason:null};
  const r=scoreLeadPlay(leadCtx(view),cl,cards);
  let s=r.score;
  if(adv&&adv.relIntoVoid&&cl.suit==='T'&&r.trumpPen>0) s+=AIP.trumpLeadRel*r.trumpPen;
  return {score:s,reason:null};
}

/* 跨阶梯线的薄冰(只在跟牌侧):首选**不**抢这一墩,而抢下/放掉恰好决定闲家分过不过一条线。
 * 这正是 §7 第一行 / 场景 H1:评分器在这种点上系统性偏保守(cf-line:+0.33 级)。
 * 返回 {line, def, reach, defender} 或 null。 */
function coachLadder(view, plays, adv){
  if(!plays||!plays.length||view.declSeat===undefined||view.declSeat<0) return null;
  const trump=view.trump;
  const mine=cs=>currentWinner(plays.concat([{seat:view.seat,cards:cs}]),trump).seat%2===view.seat%2;
  if(mine(adv.cards)) return null;
  const win=(adv.cands||[]).filter(c=>mine(c.cards));
  if(!win.length) return null;
  const defender=view.seat%2!==view.declSeat%2;
  const {def}=roundScore(view);
  const table=countPoints(plays.flatMap(p=>p.cards));
  const add=defender?Math.max(...win.map(c=>countPoints(c.cards))):countPoints(adv.cards);
  const reach=def+table+add;
  if(table+add<=0) return null;
  const line=[40,80,120,160].find(L=>def<L&&L<=reach);
  return line?{line,def,reach,defender}:null;
}

function coachConf(margin, ladder){
  if(ladder) return 'low';
  return margin>=COACH_CONF.high?'high':margin>=COACH_CONF.mid?'mid':'low';
}

/* 首选、把握、替代方案(问教练用;也是 coachEval* 的底子)。
 * alts:其余候选,delta = 比首选少多少分(同一单位,已按领出 / 推演折算)。 */
/* 推演分差的把握下限(v0.7.62,玩家标记:「♠8 对 ♠7 约亏 53 分」「出对子约亏 33 分」这类,推演样本少、两手其实分不出)。
 * AI 自己用推演改判要过配对显著性(egOverride:均差 > egZ × 标准误);教练报「你亏了」也用同一个门槛:
 * 返回 (均差 ∓ egZ × 标准误) 截到 0,单位折成分 —— 分不出就是 0。a = 首选,b = 另一手,{u, v}。 */
function coachEgDelta(a, b){
  if(!a||!b) return null;
  const n=a.v?a.v.length:0;
  if(!(AIP.egZ>0)||n<2||!b.v||b.v.length!==n) return (a.u-b.u)*COACH_EG_PTS;
  let m=0; for(let i=0;i<n;i++) m+=a.v[i]-b.v[i]; m/=n;
  let ss=0; for(let i=0;i<n;i++){ const d=a.v[i]-b.v[i]-m; ss+=d*d; }
  const se=Math.sqrt(ss/(n-1)/n);
  return (m>0?Math.max(0,m-AIP.egZ*se):Math.min(0,m+AIP.egZ*se))*COACH_EG_PTS;
}
/* 甩牌在抽样世界里甩不甩得成(v0.7.62,玩家标记 8cceb73f「甩不出啊」):和 scoreLeadCore 的 throwEval 同一个判法 ——
 * 有别家压得住任何一组就失败,只出被压住的最小一组。返回 {pOk, forced(最常见的被迫出的那组), pForced} 或 null。
 * 收官推演把候选原样当领出、不判甩牌失败(ai-progress 第 13 项 ①),所以教练对甩牌不用推演的分差。 */
function coachThrowOdds(view, cards){
  const t=view.trump, cl=classify(cards,t);
  if(!cl||cl.type!=='throw') return null;
  const B=makeBelief(view,[],AIP.beliefM);
  if(!B||!B.worlds.length) return null;
  const others=[0,1,2,3].filter(p=>p!==view.seat), opps=others.filter(p=>p%2!==view.seat%2), sz=c=>c.cards.length;
  let ok=0, ruff=0; const cnt={};
  for(const w of B.worlds){
    const inS=p=>(w.hands[p]||[]).filter(c=>effSuit(c,t)===cl.suit);
    const beaten=cl.comps.filter(comp=>others.some(p=>canBeatComp(inS(p),comp,t)));
    if(!beaten.length){ ok++;
      // 甩成了也可能被对手整手毙掉(他断这门、主够多)—— 和 throwEval 同一口径
      if(cl.suit!=='T'&&opps.some(p=>!inS(p).length&&(w.hands[p]||[]).filter(c=>effSuit(c,t)==='T').length>=cards.length)) ruff++;
      continue; }
    const low=beaten.reduce((a,c)=>sz(c)!==sz(a)?(sz(c)<sz(a)?c:a):(c.top<a.top?c:a));
    const k=low.cards.map(c=>c.id).sort().join(); (cnt[k]=cnt[k]||{n:0,cards:low.cards}).n++;
  }
  const top=Object.values(cnt).sort((a,b)=>b.n-a.n)[0];
  const n=B.worlds.length;
  return {pOk:ok/n,pRuff:ruff/n,forced:top?top.cards:null,pForced:top?top.n/n:0};
}
const coachIsThrow=(cards,t)=>{ const cl=classify(cards,t); return !!cl&&cl.type==='throw'; };
function coachJudgeFollow(view, plays, adv){
  adv=adv||aiChooseFollow(view,plays);
  const cands=adv.cands||[];
  const eg=adv.eg;
  let alts, unit='pts';
  const oOf=cs=>{ if(!eg) return null; return eg.find(o=>coachSame(o.cards,cs))||null; };
  const oBest=oOf(adv.cards);
  const bestScore=coachCandScore(view,plays,adv);
  if(oBest){
    unit='eg';
    alts=eg.filter(o=>!coachSame(o.cards,adv.cards)).map(o=>{
      const c=cands.find(x=>coachSame(x.cards,o.cards));
      return {cards:o.cards,reason:c?c.reason:'',delta:coachEgDelta(oBest,o)};
    });
  }else{
    alts=cands.filter(c=>!coachSame(c.cards,adv.cards)).map(c=>({cards:c.cards,reason:c.reason,delta:bestScore-coachCandScore(view,plays,c)}));
  }
  alts.sort((a,b)=>a.delta-b.delta);
  // 首选不是候选表第一名、又没有推演撑腰 = 规则改判(贴分改判),分数量不出它好在哪
  const rule=unit==='pts'&&cands.length&&!coachSame(cands[0].cards,adv.cards);
  let margin=alts.length?alts[0].delta:Infinity;
  if(rule) margin=0;
  const ladder=coachLadder(view,plays,adv);
  const feedDoubt=coachFeedDoubt(view,plays,adv);
  return {adv,alts,margin,conf:coachConf(margin,ladder||feedDoubt),ladder,feedDoubt,unit,rule,bestScore,oBest};
}
function coachJudgeLead(view, adv){
  adv=adv||aiChooseLead(view);
  const all=adv.all||adv.cands||[];
  const t=view.trump;
  // 推演不判甩牌失败:首选是甩牌就整张表按打分(throwEval 已按失败概率算过);别的候选里的甩牌也按打分折算
  const eg=adv.eg&&!coachIsThrow(adv.cards,t)?adv.eg:null;
  let alts, unit='pts';
  const oBest=eg?eg.find(o=>coachSame(o.cards,adv.cards))||null:null;
  if(oBest){
    unit='eg';
    alts=eg.filter(o=>!coachSame(o.cards,adv.cards)).map(o=>{
      const c=all.find(x=>coachSame(x.cards,o.cards));
      const delta=coachIsThrow(o.cards,t)&&c?(adv.score-c.score)/COACH_LEAD_SCALE:coachEgDelta(oBest,o);
      return {cards:o.cards,reason:c?c.reason:'',delta};
    });
  }else{
    alts=all.filter(c=>!coachSame(c.cards,adv.cards)).map(c=>({cards:c.cards,reason:c.reason,delta:(adv.score-c.score)/COACH_LEAD_SCALE}));
  }
  alts.sort((a,b)=>a.delta-b.delta);
  const margin=alts.length?alts[0].delta:Infinity;
  return {adv,alts,margin,conf:coachConf(margin,null),ladder:null,unit,rule:false,oBest};
}

/* 你出的这一手:gap = 比首选少多少分(≤0 不算失误),单位已统一成「分」。 */
function coachEvalFollow(view, plays, cards, adv){
  const J=coachJudgeFollow(view,plays,adv);
  adv=J.adv;
  const hit=(adv.cands||[]).find(c=>coachSame(c.cards,cards));
  // 候选外的出法:放进 AI 同一条候选流水线打分(含 ruff2Plan / feedPlan 的事后加减分),而不是只算 scorePlay
  let mine;
  /* AI 的引导罚分(feedPlan 的 feedPen 40:「超档贴分扣到一定不选」)是拿来定 AI 选哪手的,不是这手真实亏多少(v0.7.62,
   * 玩家标记 7a5c2290「拆拖拉机和丢 5 分比,丢五分不亏」—— 教练报「约亏 44 分」,其中 40 分就是它)。评你出的牌时加回去。 */
  if(hit) mine={score:coachCandScore(view,plays,hit)+(hit.steer||0),cat:hit.cat,reason:hit.reason,steer:hit.steer||0};
  else{ const r=aiChooseFollow(view,plays,cards); mine={score:r.extraScore+(r.extraSteer||0),cat:r.extraCat,reason:null,steer:r.extraSteer||0}; }
  let gap;
  if(coachSame(adv.cards,cards)) gap=0;
  else if(J.unit==='eg'){
    const a=J.alts.find(x=>coachSame(x.cards,cards));
    if(a) gap=a.delta;
    else{
      // 候选之外的出法:和首选放进同一次推演(同一批抽样世界)再比一次
      const r=endgameSearch(view,plays,[{cards:adv.cards},{cards}]);
      gap=r?coachEgDelta(r[0],r[1]):J.bestScore-mine.score;
    }
  }else gap=J.bestScore-mine.score;
  if(J.rule) gap=Math.max(0,gap);
  return {...J,gap,inCands:!!hit,mine};
}
function coachEvalLead(view, cards, adv){
  const J=coachJudgeLead(view,adv);
  adv=J.adv;
  const all=adv.all||adv.cands||[];
  const hit=all.find(c=>coachSame(c.cards,cards));
  const mine=hit?{score:hit.score,reason:hit.reason}:coachLeadScoreFull(view,cards,adv);
  let gap;
  if(coachSame(adv.cards,cards)) gap=0;
  else if(J.unit==='eg'&&!coachIsThrow(cards,view.trump)){
    const a=J.alts.find(x=>coachSame(x.cards,cards));
    if(a) gap=a.delta;
    else{
      const r=endgameSearch(view,null,[{cards:adv.cards},{cards}]);
      gap=r?coachEgDelta(r[0],r[1]):(adv.score-mine.score)/COACH_LEAD_SCALE;
    }
  }else gap=(adv.score-mine.score)/COACH_LEAD_SCALE;
  // 首选是多半甩不成的甩牌,而你出的正是甩不成时被迫出的那一组:实际是同一手
  let throwOdds=null;
  if(gap>0&&coachIsThrow(adv.cards,view.trump)){
    throwOdds=coachThrowOdds(view,adv.cards);
    if(throwOdds&&throwOdds.pOk<0.5&&throwOdds.forced&&coachSame(throwOdds.forced,cards)) gap=0;
  }
  return {...J,gap,inCands:!!hit,mine,throwOdds};
}

/* ============================================================
 * 教练的建议单与相关事实(v0.7.33)
 * ============================================================
 * 试玩反馈(v0.7.31):「确定的」那段把每一门的最大牌、谁断门、还剩几分全列出来,太长;
 * 「把握低」「差 1 分 / 差 16 分」看不懂。改成:
 *   · 建议单 = 最佳(可并列)+ 出了也不算失误的可选项,最多 3 个,按价值降序;
 *   · 每个候选**只带它自己那门的相关事实**,不再整页罗列;
 *   · 事实全用严格口径(硬演绎,和棋力无关):「别家」= 三家手里 + 底牌(庄家已知底牌时扣掉),
 *     与记牌表页签同一口径。对子是不是「钢板」AI 是按概率判的(pPairAbove),
 *     这里不说「压不住」,只说「♦K 两张都还没出」这种数得出来的事。
 * 纯函数,不碰 DOM、不产出文字(文字归界面块,术语要跟语言档走)。 */
const COACH_TIE=3;     // 与首选相差不到 3 分(统一单位)算并列

// 别家还有哪些比 idx 大的牌(同一门):[{card,n}],从大到小
function coachBiggerUnseen(mem, suit, trump, idx){
  const out=[];
  for(const k in mem.unseen){
    const n=mem.unseen[k]; if(n<=0) continue;
    const c=keyToCard(k);
    if(effSuit(c,trump)===suit&&ordIdx(c,trump)>idx) out.push({card:c,n});
  }
  return out.sort((a,b)=>ordIdx(b.card,trump)-ordIdx(a.card,trump));
}
// 某家第几墩没跟出这门(断门的硬证据);没有就 0
function coachVoidTrick(history, seat, suit, trump){
  for(let i=0;i+1<(history||[]).length;i+=4){
    const trick=history.slice(i,i+4), lead=classify(trick[0].cards,trump);
    if(!lead||lead.suit!==suit) continue;
    for(let j=1;j<trick.length;j++)
      if(trick[j].seat===seat&&trick[j].cards.some(c=>effSuit(c,trump)!==suit)) return i/4+1;
  }
  return 0;
}

/* 一手牌的相关事实。领出看「这一门」;跟牌看「这一墩」。 */
function coachFacts(view, plays, cards){
  const t=view.trump, mem=makeMemory(view), hist=view.history||[];
  const voids=makeVoids(hist,t);
  const isOpp=s=>s%2!==view.seat%2, partner=(view.seat+2)%4;
  const cl=classify(cards,t);
  if(!plays||!plays.length){
    const suit=cl?cl.suit:effSuit(cards[0],t);
    const f={kind:'lead', suit, type:cl?cl.type:'?', out:0, top:null,
             outPts:unseenPointsIn(mem,suit,t),
             mine:view.hand.filter(c=>effSuit(c,t)===suit).length,
             boss:null, bigger:null, pairAbove:null, oppVoid:[], partnerVoid:false};
    for(const k in mem.unseen){
      const n=mem.unseen[k]; if(n<=0) continue;
      const c=keyToCard(k); if(effSuit(c,t)!==suit) continue;
      f.out+=n; if(!f.top||ordIdx(c,t)>ordIdx(f.top,t)) f.top=c;
    }
    if(cl&&cl.type==='single'){
      f.bigger=coachBiggerUnseen(mem,suit,t,cl.top);
      f.boss=!f.bigger.length;
    }else if(cl&&(cl.type==='pair'||cl.type==='tractor')){
      // 严格口径:比我这组最大那对还大、两张都还没露面的点数
      f.pairAbove=coachBiggerUnseen(mem,suit,t,cl.top).filter(x=>x.n>=2).map(x=>x.card);
      f.boss=!f.pairAbove.length;
    }
    if(suit!=='T'){
      f.oppVoid=[1,2,3].map(x=>(view.seat+x)%4).filter(s=>isOpp(s)&&voids[s][suit]);
      f.partnerVoid=!!voids[partner][suit];
    }
    return f;
  }
  const lead=classify(plays[0].cards,t);
  const before=currentWinner(plays,t);
  const after=currentWinner(plays.concat([{seat:view.seat,cards}]),t);
  const behind=[]; for(let i=plays.length+1;i<4;i++) behind.push((plays[0].seat+i)%4);
  const f={kind:'follow', leadSuit:lead.suit, leadType:lead.type, need:lead.cards.length,
           wins:after.seat===view.seat, last:plays.length===3,
           table:countPoints(plays.flatMap(p=>p.cards)), pts:countPoints(cards),
           partnerWinning:before.seat%2===view.seat%2, curSeat:before.seat,
           mineInSuit:view.hand.filter(c=>effSuit(c,t)===lead.suit).length,
           ruff:false, behindOpp:behind.filter(isOpp), behindOppVoid:[],
           bigger:null, partnerCard:null, partnerBigger:null, beatCard:null};
  f.ruff=f.wins&&!!cl&&cl.suit==='T'&&lead.suit!=='T';
  if(lead.suit!=='T') f.behindOppVoid=f.behindOpp.filter(s=>voids[s][lead.suit]);
  if(f.wins&&!f.last&&!f.ruff&&cl&&cl.type==='single') f.bigger=coachBiggerUnseen(mem,lead.suit,t,cl.top);
  if(!f.wins&&before.cl.type==='single'){
    const cur=plays.find(p=>p.seat===before.seat).cards[0];
    if(f.partnerWinning){ f.partnerCard=cur; f.partnerBigger=coachBiggerUnseen(mem,before.cl.suit,t,before.cl.top); }
    else{
      // 对手暂大:「别家已无更大」≠「这墩压得过」—— 桌上可能已被毙,或已有同样大的先出(同样大先出者赢)
      const mine=view.hand.filter(c=>effSuit(c,t)===lead.suit);
      f.beatCard=cur; f.ruffed=before.cl.suit!==lead.suit;
      f.myTop=mine.length?mine.reduce((a,b)=>ordIdx(b,t)>ordIdx(a,t)?b:a):null;
      f.canBeat=!f.ruffed&&!!f.myTop&&ordIdx(f.myTop,t)>before.cl.top;
    }
  }
  return f;
}

/* 建议单:最佳(可并列)+ 与首选相差不超过 okThr 的可选项(= 出了也不会被报失误),最多 max 个。
 * 首选永远是 AI 自己的选择(约束 6);同门、同牌型、同样带几分、同一句理由、同一档的牌合并成一条「或」。 */
function coachReasonCore(r){
  // 收官推演的后缀有两种:「(收官推演确认,净升 0.12 级)」「(44样本,净升 -0.41 级)」—— 玩家看不懂,整段去掉
  return String(r||'').replace(/^收官推演:/,'').replace(/\((收官推演|\d+样本)[^)]*\)/g,'');
}
/* ---- 教练说的理由(v0.7.36)----
 * 候选自带的 reason 是 AI 候选**生成器的标签**,不是这一手的解释:「贴分」那条生成器没挑到分牌时
 * 一律说「这门没分可贴,跟一张」—— 不看谁暂大(对手暂大谈不上「贴」),也不看领的是几张;
 * 断门时才该用的「垫废牌」在有这门时照样挂着;v0.7.32 followBeatsCheck 之后「跟小」也可能其实毙下了。
 * test/audit-coach-text.js 在 60 局里量到:说「贴」而这墩归对手 50.5%、「跟一张」而领的是对子 28.4%、
 * 「垫」而其实有这门 100%、「躲不掉的分」而手里有更小又不带分的同门牌 53.8%。
 * 做法:AI 的原句**和局面对得上就照用**(它常常带着真正的考虑,如「下家已知在这门断门 —— 毙到……」);
 * 对不上就按事实重写。只改说法,不改选择 —— 首选仍是 AI 的。 */
const COACH_OK=6;      // 「也可以」:与首选相差不到 6 分(v0.7.33 用失误门槛 12,太松,把白送 10 分也列了进来)
function coachOkThr(gapThr){ return Math.min(isFinite(gapThr)?gapThr:12,COACH_OK); }

/* 这一手带了分:有没有「一分不带、又不动更大的牌」的合法跟法 ——「躲不掉的分」要它为假才成立。
 *   这门够跟:这门里挑同样张数、不带分、最大那张不比出的大,还要合法(有对必对、有拖拉机跟拖拉机);
 *   这门不够(含断门):这门全跟上,补的那几张换成不带分的副牌小牌(10 以下)。
 * 拿小王 / 副 A 去省一个 5 分不算「便宜」—— 那是另一种取舍。组合多到数不过来时返回 null(不下结论)。 */
function coachCheapZeroAlt(view, plays, cards){
  const t=view.trump, lead=classify(plays[0].cards,t), need=lead.cards.length;
  if(!countPoints(cards)) return false;
  const suit=view.hand.filter(c=>effSuit(c,t)===lead.suit);
  if(suit.length<need){
    if(countPoints(suit)) return false;          // 这门的分是被迫跟出去的
    return view.hand.filter(c=>effSuit(c,t)!==lead.suit&&cardPoints(c)===0&&effSuit(c,t)!=='T'&&c.rank<=10)
      .length>=need-suit.length;
  }
  const top=Math.max(...cards.filter(c=>effSuit(c,t)===lead.suit).map(c=>ordIdx(c,t)));
  const pool=suit.filter(c=>cardPoints(c)===0&&ordIdx(c,t)<=top);
  let tried=0, found=false;
  const pick=[], rec=i=>{
    if(found||tried>4000) return;
    if(pick.length===need){ tried++; found=isLegalFollow(view.hand,lead,pick,t); return; }
    for(let j=i;j<=pool.length-(need-pick.length)&&!found;j++){ pick.push(pool[j]); rec(j+1); pick.pop(); }
  };
  rec(0);
  return found||(tried>4000?null:false);
}
// 真是小牌:9 以下、不是级牌也不是王 ——「跟小」「小牌探路」「垫小主」都要它
function coachSmall(c, t){ return c.suit!=='X'&&c.rank!==t.rank&&c.rank<=9; }
// 这张在它那门里已是最大一档(副牌 A、大王):「别家还有几张比它大」答案恒为 0,不值得问
function coachTopRank(c, t){
  const s=effSuit(c,t), o=ordIdx(c,t);
  return !makeDeck().some(x=>effSuit(x,t)===s&&ordIdx(x,t)>o);
}
// 队友这张赢定了吗:我是末家;或者单张墩里别家已没有更大的、后面的对手也没露出断门(与 factText 同一口径)
function coachPartnerSure(f){
  return f.last||(!!f.partnerBigger&&!f.partnerBigger.length&&!f.behindOppVoid.length);
}

/* 这一手是不是只有一种合法出法。只认得出最常见的三种,认不出的一律当「有得选」:
 *   last:手里剩的正好是要出的张数;all:这门只剩要跟的张数(全跟上);
 *   pair:领一对、这门张数够、手里这门恰好只有一对(有对必对)。 */
function coachForced(view, plays){
  const t=view.trump, h=view.hand;
  if(!plays||!plays.length) return h.length===1?'last':null;
  const lead=classify(plays[0].cards,t), need=lead.cards.length;
  if(h.length===need) return 'last';
  const mine=h.filter(c=>effSuit(c,t)===lead.suit);
  if(mine.length===need) return 'all';
  if(lead.type==='pair'&&mine.length>need){
    const cnt={}; for(const c of mine){ const k=pairKey(c); cnt[k]=(cnt[k]||0)+1; }
    if(Object.values(cnt).filter(n=>n>=2).length===1) return 'pair';
  }
  return null;
}

/* 这门里还有没有「更小、又不更带分」、而且**能替它出**的牌:领对子时只和对子比
 * (领 ♥K♥K、我出 ♥7♥7,手里的单张 ♥4 替代不了一对,所以 ♥7♥7 就是「跟小的」)。 */
function coachCheaperLeft(view, lead, cards){
  const t=view.trump;
  const played=cards.filter(c=>effSuit(c,t)===lead.suit);
  const unplayed=view.hand.filter(c=>effSuit(c,t)===lead.suit&&!cards.some(x=>x.id===c.id));
  const pcl=played.length?classify(played,t):null;
  if(lead.type==='pair'&&pcl&&pcl.type==='pair'){
    const by={}; for(const c of unplayed)(by[pairKey(c)]=by[pairKey(c)]||[]).push(c);
    return Object.values(by).some(v=>v.length>=2&&ordIdx(v[0],t)<pcl.top&&cardPoints(v[0])*2<=countPoints(played));
  }
  return unplayed.some(u=>played.some(p=>ordIdx(u,t)<ordIdx(p,t)&&cardPoints(u)<=cardPoints(p)));
}
// 跟牌:AI 原句和这一手对得上吗(与 test/audit-coach-text.js 同一套判据)
function coachFollowReasonOK(view, plays, cards, f, r){
  const t=view.trump, lead=classify(plays[0].cards,t), need=lead.cards.length;
  const iWin=f.wins, partnerWins=!iWin&&f.partnerWinning;
  const mine=view.hand.filter(c=>effSuit(c,t)===lead.suit);
  const played=cards.filter(c=>effSuit(c,t)===lead.suit);
  const partnerAfter=plays.length<2&&!plays.some(p=>p.seat===(view.seat+2)%4);   // 队友还没出
  const big=c=>cardPoints(c)>0||c.rank>=12||c.suit==='X'||(effSuit(c,t)==='T'&&lead.suit!=='T');
  // 「贴」:这墩最后归队友;或者队友还没出、理由明说在等他毙 —— 两种都要求我自己没赢(我毙下了就不叫贴)
  if(/贴/.test(r)&&(iWin||!(partnerWins||(/队友多半断|会毙/.test(r)&&partnerAfter)))) return false;
  if(/跟一张/.test(r)&&(need!==1||!mine.length)) return false;   // 领的不是单张、或者断了这门(那叫垫)
  if(/垫/.test(r)&&!cards.some(c=>effSuit(c,t)!==lead.suit)) return false;
  if(/跟小|保留实力/.test(r)){
    if(iWin||!mine.length) return false;      // 毙下了、或者断了这门(那叫垫,不叫跟)
    if(coachCheaperLeft(view,lead,cards)) return false;
    if(mine.length&&played.length===mine.length&&played.some(big)) return false;
    if(!played.every(c=>coachSmall(c,t))) return false;   // ♠Q♠A、主 A 不叫「跟小」
  }
  if(/跟分/.test(r)&&(iWin||!mine.length)) return false;  // 毙下了是收分;断了这门是垫分
  if(/队友还在后面/.test(r)&&(iWin||!partnerAfter)) return false;   // AI 第 2 家带分跟 / 垫(v0.7.37,ai-progress 第 10 项)
  if(/先把分跟上/.test(r)&&!mine.length) return false;
  if(/先把分垫上/.test(r)&&mine.length) return false;
  if(/毙/.test(r)&&!/被毙|来毙|会毙|能毙|可能毙|让他毙|再毙|他毙得下/.test(r)&&!f.ruff) return false;   // 「他毙得下」说的是队友(v0.7.50)
  if(/我断门|断门毙/.test(r)&&mine.length) return false;
  if(/下家已知在这门断门/.test(r)&&!f.behindOppVoid.length) return false;
  if(/躲不掉/.test(r)&&(iWin||coachCheapZeroAlt(view,plays,cards))) return false;
  if(/最后一手/.test(r)&&!f.last) return false;
  if(/能吃住|压住|稳吃|稳拿|尝试吃|争这墩|接过|拿牌权|压到|吃到/.test(r)&&!/被/.test(r)&&!iWin) return false;
  if(/收分|抢分|争这墩分/.test(r)&&f.table+f.pts<=0) return false;
  if(/队友稳赢|队友只是暂大/.test(r)&&!f.partnerWinning) return false;
  if(/队友稳赢/.test(r)&&!coachPartnerSure(f)) return false;   // 事实那句会说「别家还有 N 张比他那张大」
  if(/台面有分/.test(r)&&!f.table) return false;
  if(/而对手暂大/.test(r)&&f.partnerWinning) return false;
  if(/队友那张并非稳赢/.test(r)&&!f.partnerWinning) return false;
  return true;
}
// 跟牌:按事实写一句(对不上时用)
function coachFollowReasonRewrite(view, plays, cards, f, tier, r){
  const t=view.trump, lead=classify(plays[0].cards,t), need=lead.cards.length;
  const mine=view.hand.filter(c=>effSuit(c,t)===lead.suit);
  const played=cards.filter(c=>effSuit(c,t)===lead.suit);
  const big=c=>cardPoints(c)>0||c.rank>=12||c.suit==='X'||(effSuit(c,t)==='T'&&lead.suit!=='T');
  // 只说意图 —— 事实(压没压住、台面几分、带几分)由后面那句 factText 说,两边不要重复
  if(f.wins) return f.last?(f.ruff?'毙下来':'拿下这墩')
                          :(f.ruff?'毙下来,先把牌权拿住':'压上去,争这墩');
  const allForced=mine.length&&played.length===mine.length&&played.some(big);
  const cheaper=coachCheaperLeft(view,lead,cards);
  const noSuit=!mine.length;
  const dumpTrump=cards.filter(c=>effSuit(c,t)==='T'&&lead.suit!=='T');
  if(f.partnerWinning){
    // AI 说「队友稳赢」是它的把握(certainty>0.8),不是硬事实 —— 事实那句还挂着「别家还有 N 张比他那张大」
    if(f.pts) return /队友稳赢/.test(r||'')?'队友多半赢得下,贴分':'给队友贴分';
    return noSuit?'垫不带分的':'不带分跟上';
  }
  if(f.pts){
    const alt=coachCheapZeroAlt(view,plays,cards);
    // 首选本身白送(AI 生成器「躲不掉的分先出」):不替它说「躲不掉」,如实说是它估计留着也保不住
    if(alt) return tier!=='best'?`这手送对手 ${f.pts} 分`
      :noSuit?`先把这 ${f.pts} 分垫掉 —— 我估计这张分牌留着也保不住`
      :`先把这 ${f.pts} 分出掉 —— 我估计这门的分留着也保不住`;
    // 断了这门、手里还有主:不是「躲不掉」,是没动主(v0.7.50;别写「毙」字 —— 那是说我毙下了)
    if(alt===false&&noSuit&&view.hand.some(c=>effSuit(c,t)==='T')) return `不动主,垫这 ${f.pts} 分`;
    if(alt===false) return allForced?'这门只剩这几张,带分也只能跟上':'躲不掉,只能带分';
    return '带分跟上';
  }
  if(allForced) return '这门只剩这几张,只能全跟上';
  if(noSuit) return !dumpTrump.length?'垫不带分的':dumpTrump.every(c=>coachSmall(c,t))?'垫小主':'垫主';
  // 手里更小的都带分(♠Q♠A 跟、♠5♠10 留着)—— 那叫「不带分跟上」,不叫「跟小」
  if(cheaper||!played.every(c=>coachSmall(c,t))) return '不带分跟上';
  return need>1?'跟小的':'跟一张小的';
}
/* 领出要改口的几处:
 *   ① 有几条标签是 AI 用来解释「这手为什么扣分」的(「主牌不占优,先不动主」挂在大怪上、「分对慎出」挂在分对上),
 *      这手照样当选时,当成推荐理由读就是反话 —— 改成「这手能做到什么 + 代价」;
 *   ② 钢板怕被毙:「对手多半断这门」在已有对手确定断了、甚至别家一张都没有时,按硬事实说;
 *   ③「小主」其实不小、「小牌」其实是 Q/K 或这门最大、「队友的断门」其实只是推测。 */
function coachLeadReason(view, cards, f, r, tier){
  const t=view.trump, cl=classify(cards,t);
  let risky=false;
  if(/^主牌不占优,先不动主/.test(r)) r='主牌不占优,本不想动主 —— 但这手稳拿这墩';
  else if(/^大主牌留作后手/.test(r)) r='大主本想留到收官 —— 但这手稳拿这墩';
  else if(/^分对慎出/.test(r)){ r='分对,有被压的风险'; risky=true; }
  else if(/压不住场,吊不出对手的大主/.test(r)){ r='小主压不住场,多半把牌权交出去'; risky=true; }
  else if(/下策/.test(r)){ r='探路,把牌权交出去'; risky=true; }
  else if(/^甩牌有风险/.test(r)){ r='甩牌,有被拦下的风险'; risky=true; }
  // throwEval 的「约 X% 会被拦下」把「甩成了但被毙」也算在里面 —— 说成「拿不下这墩」(v0.7.62;拆开的数在建议单末尾那句)
  else if(/^甩牌:约 \d+% 会被拦下/.test(r)){ r=r.replace(/会被拦下/,'拿不下这墩'); risky=true; }
  // 「压得住」是 AI 的把握(p>0.6),不是硬事实 —— 事实那句还挂着「别家还有 1 张比它大」
  if(/^压得住/.test(r)&&f.boss===false) r=r.replace(/^压得住/,'多半压得住');
  if(/对手多半断这门|对手可能缺门来毙/.test(r)&&f.suit!=='T'){
    if(f.out===0) r='这门别家都没有了 —— 对手可以用主毙,也可以垫牌';
    else if(f.oppVoid.length) r=r.replace(/对手多半断这门 —— 按被毙的概率算|对手多半断这门|对手可能缺门来毙/,
      `${f.oppVoid.length>1?'两家对手都':'已有对手'}断了这门,可能被毙`);
    else r=r.replace(' —— 按被毙的概率算',',可能被毙');
  }
  // 「小主」:在外的主至少一半比它大才算小(单张、对子同一口径)
  if(cl&&cl.suit==='T'&&/小主/.test(r)){
    const up=coachBiggerUnseen(makeMemory(view),'T',t,cl.top).reduce((a,x)=>a+x.n,0);
    if(!(f.out>0&&up/f.out>=0.5)) r=r.replace('小主换牌权','用主换牌权').replace('小主','领主');
  }
  if(cl&&cl.type==='single'){
    const suitCards=view.hand.filter(c=>effSuit(c,t)===cl.suit);
    if(/小牌探路/.test(r)&&(!coachSmall(cards[0],t)||suitCards.length>1&&!suitCards.some(c=>ordIdx(c,t)>cl.top)))
      r=r.replace('小牌探路','探路');
  }
  // 不只单张:v0.7.62 起领出侧的「并列 / 也可以」变多,对子也会挂这条标签
  if(/队友的断门/.test(r)&&!f.partnerVoid) r=r.replace('主打队友的断门','队友多半断这门');
  // 当选的是一手有风险的:把「为什么还选它」说出来(AI 的估算里,其他领法更亏)
  if(risky&&tier==='best') r+=',但其他领法更亏';
  return r;
}
function coachReason(view, plays, o){
  const r=coachReasonCore(o.reason), f=o.facts||coachFacts(view,plays,o.cards);
  if(!plays||!plays.length) return coachLeadReason(view,o.cards,f,r,o.tier);
  return coachFollowReasonOK(view,plays,o.cards,f,r)?r:coachFollowReasonRewrite(view,plays,o.cards,f,o.tier,r);
}

function coachOptions(view, plays, J, okThr, max){
  const t=view.trump, follow=!!(plays&&plays.length);
  const list=[{cards:J.adv.cards,reason:J.adv.reason,delta:0,tier:'best'}];
  for(const a of J.alts){
    // 「先把分给后面的队友」那一类:少贴分 / 自己毙下的,实测只差 1~3 分,照样列成「也可以」(见 coachFeedDoubt)
    const feedOK=follow&&J.feedDoubt&&coachFeedOK(view,plays,J.adv,a.cards);
    if(!(a.delta<=okThr)&&!feedOK) continue;
    list.push({cards:a.cards,reason:a.reason,delta:a.delta,tier:!J.rule&&a.delta<=COACH_TIE?'tie':'ok'});
  }
  list.sort((a,b)=>(a.tier==='best'?-1:0)-(b.tier==='best'?-1:0)||a.delta-b.delta);
  const out=[];
  let bestPts=0;
  for(const o of list){
    const cl=classify(o.cards,t), facts=coachFacts(view,plays,o.cards);
    if(o.tier==='best') bestPts=facts.pts||0;
    // 白送对手分的不列(v0.7.36):这墩归对手,这一手又比首选多带分 —— 分差再小也不该叫「也可以」
    else if(follow&&!facts.wins&&!facts.partnerWinning&&facts.pts>bestPts) continue;
    const say=coachReason(view,plays,{...o,facts});
    // 事实也要一模一样才合并:♠9♠9 和 ♠J♠J 理由相同,但「比它大、两张都在别家」的不是同一批牌。
    // 真正等价的是中间没有别家牌隔着的那种(♦5 与 ♦6),它们的事实逐字相同。
    const key=[cl?cl.suit:'?',cl?cl.type:'?',o.cards.length,countPoints(o.cards),
               say,o.tier==='ok'?'ok':'top',JSON.stringify(facts)].join('|');
    // 只合并价值也差不多的(相差不到 COACH_TIE),否则「♠J 或 ♠4」会把两手不一样好的牌说成一样
    const hit=out.find(x=>x.key===key&&Math.abs(x.delta-o.delta)<=COACH_TIE);
    if(hit){ hit.same.push(o.cards); continue; }
    out.push({...o,key,same:[],facts,say});
  }
  return out.slice(0,max||3);
}

// 全 AI 无头模拟一整局(测试用;简化亮主为一轮制)
// smartSeats:使用启发式 AI 的座位,其余用随机 AI
function simulateRound(seed, smartSeats=[0,1,2,3]){
  const {first}=cutForFirst(seed);
  const {hands,kitty}=dealRound(seed,first);
  let best=null, declSeat=-1;
  for(let s=0;s<4;s++){
    const o=declOptions(hands[s],RULES.levelStart)[0];
    if(o && (!best||o.strength>best.strength)){ best=o; declSeat=s; }
  }
  const rand=rng(seed^0x9e3779b9);
  let trump;
  if(!best){ trump={suit:null,rank:RULES.levelStart}; declSeat=first; }
  else{
    trump={suit:best.suit,rank:RULES.levelStart};
    for(let s=0;s<4;s++){
      if(s!==declSeat && jokerPairOf(hands[s]) && rand()<0.3){
        trump={suit:null,rank:RULES.levelStart}; declSeat=s; break;  // 无庄盘:造反者坐庄
      }
    }
  }
  hands[declSeat].push(...kitty);
  const buried=aiDiscard(hands[declSeat],trump);
  buried.forEach(c=>removeCard(hands[declSeat],c));
  const declTeam=declSeat%2;
  const smart=new Set(smartSeats);
  const history=[];
  let leader=declSeat, defPoints=0, lastWinner=declSeat, lastLeadSize=1, tricks=0, cardsPlayed=0;
  while(hands.some(h=>h.length)){
    const plays=[];
    for(let i=0;i<4;i++){
      const seat=(leader+i)%4;
      const view={seat,hand:hands[seat],trump,declSeat,history:[...history,...plays],
                  buriedKnown:seat===declSeat?buried:[]};
      let cards;
      if(i===0){
        cards=smart.has(seat)?aiChooseLead(view).cards:aiLead(hands[seat],trump,rand);
        const chk=checkThrow(hands,seat,cards,trump);
        if(!chk.ok) cards=chk.forced;
      }else{
        const lead=classify(plays[0].cards,trump);
        cards=smart.has(seat)?aiChooseFollow(view,plays).cards
                             :genFollow(hands[seat],lead,trump,rand);
        if(!isLegalFollow(hands[seat],lead,cards,trump))
          throw new Error('AI 出牌不合法 seed='+seed+' seat='+seat);
      }
      cards.forEach(c=>removeCard(hands[seat],c));
      cardsPlayed+=cards.length;
      plays.push({seat,cards});
    }
    history.push(...plays);
    lastLeadSize=plays[0].cards.length;
    const res=resolveTrick(plays,trump);
    leader=res.winner; lastWinner=res.winner; tricks++;
    if(res.winner%2!==declTeam) defPoints+=res.points;
    if(tricks>100) throw new Error('死循环 seed='+seed);
  }
  return {...scoreRound({defPoints,kitty:buried,defWonLastTrick:lastWinner%2!==declTeam,lastLeadSize}),
          defPoints, tricks, declSeat, cardsPlayed, noTrump:!trump.suit};
}

/* 引擎公开面 —— 浏览器 #test 与 node 无头测试共用同一份,避免两边漂移 */
const ENGINE={RULES,makeDeck,fateFeat,fateP,fateX,willP,expHoldIn,drawTrumpValue,isBossPlay,willMateFeat,beatChoiceCands,leadClass8,leadHandFeat,leadAvail,leadLik,cardPoints,countPoints,rng,dealRound,pairKeepAlt,pairSplitCard,hfCtx,hfFollowFeats,hfLeadFeats,hfCorr,HF_W,HF_LEAD_F,HF_FOLLOW_F,
  cutForFirst,effSuit,ordIdx,decompose,classify,isLegalFollow,resolveTrick,checkThrow,declarationOf,
  canOverride,declOptions,jokerPairOf,canReinforce2,canFullRebel,dealerAfterDecl,scoreRound,advanceMatch,clampAtGate,countPairsIn,maxTractorLen,
  structMatches,removeCard,aiLead,genFollow,aiDiscard,simulateRound,bruteFollow,
  makeMemory,maxUnseenIdx,unseenPairAbove,pPairAbove,pBeaterIn,keyToCard,buildFollow,currentWinner,minWinFollow,ruffGuardFollow,oppSpendCeil,
  aiChooseFollow,aiChooseLead,coachScoreFollow,coachScoreLead,
  coachJudgeFollow,coachJudgeLead,coachEvalFollow,coachEvalLead,coachLadder,coachCandScore,coachFeedDoubt,coachFeedOK,coachEgDelta,coachThrowOdds,coachFollowScoreFull,coachLeadScoreFull,COACH_EG_PTS,COACH_LEAD_SCALE,makeVoids,followCtx,leadCtx,scoreLeadPlay,
  AIP,globalIdx,easeEnds,bossChain,pWinLastTrick,faceValue,voidProb,
  scoreDeclOption,declThreshold,aiDeclDecide,projectLen,trumpCountUnder,sideQuality,pPairOverride,
  phaseOf,futureValue,pTeamWin,laterPoints,scorePlay,unseenPointsIn,leadPointsEV,pSurvive,unseenBeats,roundScore,pointWeight,ruffThrow,SCORE_LADDER,makeReads,maxHoldIn,makeVoidProb,cheapKey,dumpKey,kittyPointsEst,tempoValue,
  bossUnits,feedRuffValue,reserveHold,reserveUnit,guardFeat,guardP,
  makeHoldRange,partnerAceRead,tiaoWangValue,
  endgameSearch,setVnet,egOverride,sampleWorld,makeBelief,pSurviveBelief,teamWinBelief,leadWinBelief,leadWinP,trickEVBelief,dumpExp,rolloutToEnd,rolloutLead,rolloutFollow,levelUtility,trumpLeadPrior};
if(typeof module!=='undefined') module.exports=ENGINE;

return module.exports;
})();
export default _engine;
