export interface PublicCard {suit:string;rank:number}
export interface PublicPlay {seat:number;cards:PublicCard[]}
export interface NetworkView {
  seat:number; hand:PublicCard[]; trump:{suit:string|null;rank:number}; declSeat:number;
  history:PublicPlay[]; buriedKnown:PublicCard[];
}
type KernelState = object;
export const kernel: {newState():KernelState; pos:Uint32Array; makeRng(seed:number):() => number};
export const viewState: {rebuildFromView(state:KernelState, view:NetworkView, trick:PublicPlay[], options:{rawLead:boolean}):{skip?:string}};
export const features: {
  SD:number; CD:number;
  stateFeat(state:KernelState, seat:number, result:Uint8Array, offset:number):void;
  decisionCtx(state:KernelState, seat:number):object;
  candFeat(context:object, buffer:Uint8Array, pos:number, result:Uint8Array, offset:number):void;
};
export class Network {
  constructor(manifest:object, weights:Float32Array);
  scores(state:Uint8Array, candidates:Uint8Array, count:number, result:Float32Array):void;
}

export class Actor {
  constructor(net:Network, rng:() => number);
  choose(state:KernelState):number;
  rng:() => number;
  buf:Uint8Array;
  lastN:number;
  sc:Float32Array;
}
