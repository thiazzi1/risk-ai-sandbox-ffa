// ================= Risk AI Sandbox (FFA) — 2-6 Player UI & Per-Seat Bot Loop =================
const $=id=>document.getElementById(id),svg=$('map'),NS='http://www.w3.org/2000/svg';
function el(t,a){const e=document.createElementNS(NS,t);for(const k in a)e.setAttribute(k,a[k]);return e;}
function esc(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}

let MAP='cl',NPL=6,MODE='dom',CARDS='fixed',PORTAL_MODE='off',DEAL='auto',ALLIES_ON=true,PRESET='wc26_classic',ORDER_MODE='random';
let SEATS=['you','dad','mars','reaper','mpmix','ultimate']; // per-color controller: 'you' or bot key
let ORDER=[0,1,2,3,4,5]; // turn order permutation of 0..NPL-1
let BOOT_DEF={preset:'wc26_classic',map:'cl',players:6,mode:'dom',cards:'fixed',portals:'off',deal:'auto',blizz:'0',timer:'60',alliances:'on',order:'random',seats:['you','dad','mars','reaper','mpmix','ultimate']};
let MAP_LIST=[],MAP_META={},MAP_NAMES={},MAP_LOADED={},BOT_LIST=[],BOT_META={};
const PAGE_V=(document.currentScript&&/\?v=\w+/.exec(document.currentScript.src)||[''])[0];

const START_N=()=>FFA.startTroops(NPL,(typeof BIG!=='undefined'&&BIG[MAP]&&BIG[MAP].start)||40,ctx?ctx.live.length:0);
const NAME=i=>MAP==='sw'?E.TERR[KEYS[i]][0]:BIG[MAP].name[KEYS[i]];
const PINFO=p=>FFA.PLAYERS[p]||FFA.PLAYERS[0];
const botFor=p=>FFA.getBot(SEATS[p]);
const botShort=k=>(BOT_META[k]&&BOT_META[k].shortName)||(FFA.BOTS[k]&&FFA.BOTS[k].shortName)||(BOT_META[k]&&BOT_META[k].name)||k;
const isSeatHuman=p=>p>=0&&p<NPL&&SEATS[p]==='you';
const anyHuman=()=>SEATS.slice(0,NPL).includes('you');
const humanAliveSeats=()=>ctx?ORDER.filter(p=>isSeatHuman(p)&&FFA.isAlive(S,p,ctx)):[];
const watchingAll=()=>!anyHuman()||(ctx&&humanAliveSeats().length===0);
const PNAME=p=>isSeatHuman(p)?'You ('+PINFO(p).name+')':PINFO(p).name+' · '+botShort(SEATS[p]);
const PSHORT=p=>isSeatHuman(p)?'You ('+PINFO(p).name+')':PINFO(p).name+' ('+botShort(SEATS[p])+')';
const orderPos=p=>{const k=ORDER.indexOf(p);return k>=0?k:p;};

// Game state
let ctx=null,S=null,portals=null,alliances=null,ledger=null,lastEmote=[],liveSet=new Set();
const EMOTE_META={
 fist_bump:{ico:'🤜',label:'Good neighbor'},thumbs_up:{ico:'👍',label:'Agreed'},thumbs_down:{ico:'👎',label:'Disapprove'},
 frown:{ico:'😠',label:'Warning'},furious:{ico:'🤬',label:'Escalating'},attack_target:{ico:'🎯',label:'Attack target'},
 victory:{ico:'🏆',label:'Stop leader'},cards:{ico:'🃏',label:'Card block'},attack_me:{ico:'🛡️',label:'Trade card here'},
 gg:{ico:'🤝',label:'GG'},dab:{ico:'😎',label:'69!'},
 angry:{ico:'😡',label:'Angry'},heart:{ico:'❤️',label:'Heart'},thanks:{ico:'🙏',label:'Thanks!'},well_played:{ico:'👏',label:'Well played!'},oops:{ico:'😬',label:'Oooops!'},
 really:{ico:'🤨',label:'Really?'},cry:{ico:'😭',label:'Crying'},good_luck:{ico:'🍀',label:'Good luck!'},good_game:{ico:'🤝',label:'Good game!'},
 surprise:{ico:'😮',label:'Did you see that?'},bored:{ico:'😴',label:'Bored'},sorry:{ico:'🙇',label:'Sorry, I need to attack you'},
 alliance_req:{ico:'🤝',label:'Alliance offer'},alliance_accept:{ico:'✅',label:'Alliance accepted'},alliance_break:{ico:'💔',label:'Alliance ended'}
};
// Combinations: one sentence made of two or three emotes. X is the player they're talking about
const PH_LINE={together:'Attack X together?',or_else:'Help me with X, or else',passing:'Sorry, coming through to X',through_me:'Come through me to X',break_back:'Sorry, break mine back'};
const phIco=k=>FFA.PHRASES[k].map(x=>EMOTE_META[x].ico).join(''),phText=(k,t,f)=>PH_LINE[k].replace('X',t>=0&&t<NPL?f(t):'them');
// Ally chat is private: someone playing only sees what they sent or were sent. Anyone just watching sees it all
const seesEmote=e=>watchingAll()||humanAliveSeats().some(q=>FFA.canSee(e,q));
const isPriv=e=>e.to>=0&&FFA.ALLY_ONLY.has(e.type);
function fmtEmote(e){
 const why=e.why&&watchingAll()?' Why: '+e.why+'.':'';
 if(e.ph)return PNAME(e.from)+' '+phIco(e.ph.k)+' '+phText(e.ph.k,e.ph.target,q=>PNAME(q))+(e.to>=0?' (privately to '+PNAME(e.to)+')':'')+'.'+why;
 const m=EMOTE_META[e.type]||{ico:'💬',label:e.type};
 const tgt=e.target>=0&&e.target<NPL?' ('+PNAME(e.target)+')':'';
 if(isPriv(e))return PNAME(e.from)+' '+m.ico+' '+m.label+(e.type==='attack_target'&&e.target>=0?' '+PNAME(e.target):'')+' (privately to '+PNAME(e.to)+').'+why;
 const toStr=e.to>=0&&e.to<NPL&&e.to!==e.target?' to '+PNAME(e.to):'';
 return PNAME(e.from)+' '+m.ico+' '+m.label+toStr+tgt+'.'+why;
}
// A player's emote, popped up beside their tile. It runs on its own clock, so the game never waits for it
const EM_LINE={attack_target:'Attack',cards:'Block cards:',victory:'Stop',attack_me:'Attack me if you need to',sorry:'Sorry, I need to hit you',surprise:'Did you see that?',bored:'Bored',frown:'Annoyed',angry:'Angry',furious:'Furious',fist_bump:'Fist bump',thumbs_up:'Thumbs up',thumbs_down:'Thumbs down',alliance_req:'Alliance?'};
function popEmote(e){
 const box=$('emPops'),m=EMOTE_META[e.type],st=box&&box.parentNode,idx=ORDER.indexOf(e.from),tile=$('score').children[idx];if(!m||!tile)return;
 const who=q=>isSeatHuman(q)?'you':PNAME(q).split(' ')[0],names=q=>q>=0&&q<NPL,about=['attack_target','cards','victory','oops','surprise','bored'].includes(e.type),ph=e.ph,lock=isPriv(e);
 const text=ph?phText(ph.k,ph.target,who):(EM_LINE[e.type]||m.label)+(about&&names(e.target)?(e.type==='oops'||e.type==='surprise'?' ('+who(e.target)+')':e.type==='bored'?' of '+who(e.target):' '+who(e.target)):''),to=names(e.to)&&(ph||!(about&&e.to===e.target))?'to '+who(e.to):about?'':names(e.target)&&e.target!==e.from?'to '+who(e.target):'to everyone';
 // the same thing said to several players in one turn is one pop-up
 const same=[...box.children].find(x=>x.dataset.k===[e.from,e.type,ROUND,turnNo].join());
 if(same&&to){const q=same.querySelector('small');if(q&&!q.textContent.includes(to.slice(3)))q.textContent+=', '+to.slice(3);return true;}
 for(const x of[...box.children])if((+x.dataset.p===e.from&&x.dataset.t!==ROUND+'.'+turnNo)||botSpeed==='fast')x.remove();
 const d=document.createElement('div');d.className='empop '+PINFO(e.from).cls;d.dataset.p=e.from;d.dataset.t=ROUND+'.'+turnNo;d.dataset.k=[e.from,e.type,ROUND,turnNo].join();
 if(ph)d.classList.add('ph'+ph.n);d.innerHTML='<i>'+(ph?phIco(ph.k):m.ico)+'</i><span><b>'+esc(text)+'</b>'+(to?'<small>'+(lock?'🔒 ':'')+esc(to)+'</small>':'')+(e.why&&watchingAll()?'<small class="why">'+esc(e.why)+'</small>':'')+'</span>';box.appendChild(d);
 const SC=$('score');
 if(st.classList.contains('strip')){
  for(const o of[...box.children])if(o!==d&&+o.dataset.p===e.from)o.remove();
  d.style.top=(SC.offsetTop+SC.offsetHeight+7)+'px';const mid=SC.offsetLeft+tile.offsetLeft+tile.offsetWidth/2,x=Math.max(6,Math.min(st.clientWidth-d.offsetWidth-6,mid-d.offsetWidth/2));
  d.style.left=x+'px';d.style.setProperty('--tip',(mid-x)+'px');
  for(const o of[...box.children])if(o!==d&&o.offsetLeft<x+d.offsetWidth+4&&o.offsetLeft+o.offsetWidth+4>x)o.remove();   // the newest wins if two would overlap
 }else{d.classList.add('over');d.style.left=SC.offsetLeft+'px';d.style.width=tile.offsetWidth+'px';d.style.top=(SC.offsetTop+tile.offsetTop)+'px';d.style.minHeight=tile.offsetHeight+'px';}   // on a wide screen it sits on the player's own tile, so the map stays clear
 setTimeout(()=>d.remove(),botSpeed==='fast'?900:botSpeed==='2x'?2200:3200);
}
let deck=[],discard=[],hands=[],pickCards=[],hist=[],fortBase=null,baseT=null;
let phase='setup',CUR=0,HUMAN=-1,ROUND=0,turnNo=0,free=null,pickerIdx=0,placeIdx=0,pool=0,sel=-1,tgt=-1,adjust=null,fortified=false,capTurn=false;
let frames=null,fi=0,FRAME_P=0,timer=null,stepT=null,log=[],hl=null,winner=-1,winHow='elimination';
let CAPS=false,CAPOF=[],capIdx=0,TARGET70=30,elimOrder=[],bounties=[],pendCap=null,fortMv=null;
let REPLAY=[],RPT=null,RPPLAY=false,showNames=false,showBonus=false,cardsOpen=false,autoBlitz=true,plOpen=-1;

// Capital & map SVG arrays
const CAP_PTS='-13,10 -13,-15 -7.5,-15 -7.5,-10 -3,-10 -3,-15 3,-15 3,-10 7.5,-10 7.5,-15 13,-15 13,10';
const SW_COL={'North America':'#D9AE1F','South America':'#D8453B','Europe':'#3A6FD8','Africa':'#8A6A3B','Asia':'#2E9E5B','Australia':'#8A3FD1'};
const SW_BONUS={'North America':3,'South America':2,'Europe':3,'Africa':2,'Asia':5,'Australia':1};
const shapes=[],circ=[],ctext=[],labels=[],edges=[],flakes=[],capPoly=[],portalRings=[];
let portalLinkGroup=null,hlLine=null,hlCase=null,hlHead=null;

function contOf(i){return MAP==='sw'?E.TERR[KEYS[i]][1]:BIG[MAP].cont[KEYS[i]];}
function colOf(c){return MAP==='sw'?SW_COL[c]:BIG[MAP].col[c];}

function addFlake(x,y,s,w){
 const g=el('g',{});g.style.pointerEvents='none';g.style.display='none';
 for(let a=0;a<3;a++){const t=a*Math.PI/3,dx=Math.cos(t)*s,dy=Math.sin(t)*s;const l=el('line',{x1:x-dx,y1:y-dy,x2:x+dx,y2:y+dy,'stroke-width':w,'stroke-linecap':'round'});l.style.stroke='var(--ink)';g.appendChild(l);}
 for(let a=0;a<6;a++){const t=a*Math.PI/3,ex=x+Math.cos(t)*s*0.62,ey=y+Math.sin(t)*s*0.62;for(const d of[-0.6,0.6]){const tt=t+Math.PI+d;const l=el('line',{x1:ex,y1:ey,x2:ex+Math.cos(tt)*s*0.35,y2:ey+Math.sin(tt)*s*0.35,'stroke-width':w*0.8,'stroke-linecap':'round'});l.style.stroke='var(--ink)';g.appendChild(l);}}
 svg.appendChild(g);return g;
}
function addLine(w){
 hlCase=el('line',{'stroke-width':w*1.55,'stroke-linecap':'round'});
 hlLine=el('line',{'stroke-width':w,'stroke-linecap':'round'});
 hlCase.style.stroke='var(--ink)';hlLine.style.stroke='var(--arrow)';
 for(const l of[hlCase,hlLine]){l.style.pointerEvents='none';l.style.opacity=0;svg.appendChild(l);}
}
function addHead(){
 hlHead=el('polygon',{'stroke-linejoin':'round'});hlHead.style.pointerEvents='none';
 hlHead.style.fill='var(--arrow)';hlHead.style.stroke='var(--ink)';hlHead.style.display='none';svg.appendChild(hlHead);
}
function drawHl(h,D){
 if(!h||!D){hlCase.style.opacity=hlLine.style.opacity=0;hlHead.style.display='none';return;}
 const u=MAP==='sw'?1:2.6,[x1,y1]=N[KEYS[h[0]]],[x2,y2]=N[KEYS[h[1]]],dx=x2-x1,dy=y2-y1,L=Math.hypot(dx,dy)||1;
 const rad=i=>(D.t[i]>=100?17:D.t[i]>=10?14.5:12)*u,r1=rad(h[0]),r2=rad(h[1]),gap=L-r1-r2;
 const len=Math.max(8,Math.min(14,(gap/u)+9))*u,half=len/2;
 const tip=gap>=len?L-r2:Math.min(L-r2+(len-gap)/2,L-r2*0.62),base=tip-len,ux=dx/L,uy=dy/L;
 const at=(a,b)=>(x1+ux*a-uy*b)+','+(y1+uy*a+ux*b);
 for(const l of[hlCase,hlLine]){l.setAttribute('x1',x1);l.setAttribute('y1',y1);l.setAttribute('x2',x1+ux*(base+len*0.4));l.setAttribute('y2',y1+uy*(base+len*0.4));l.style.opacity=1;}
 hlHead.setAttribute('points',at(tip,0)+' '+at(base,half)+' '+at(base+len*0.22,0)+' '+at(base,-half));
 hlHead.setAttribute('stroke-width',1.1*u);hlHead.style.display='';
}

function buildSW(){
 KEYS.forEach((k,i)=>{const g=el('g',{'stroke-width':0.6,'stroke-linejoin':'round'});g.style.stroke='var(--line)';SH[k].forEach(p=>g.appendChild(el('polygon',{points:p})));svg.appendChild(g);shapes[i]=g;});
 function line(p,dash){const[a,b]=p.split('-');const l=el('line',{x1:N[a][0],y1:N[a][1],x2:N[b][0],y2:N[b][1],'stroke-width':0.9});l.style.stroke='var(--line)';l.style.pointerEvents='none';if(dash)l.setAttribute('stroke-dasharray','4 3');svg.appendChild(l);edges.push([IDX[a],IDX[b],l]);}
 LAND.forEach(p=>line(p,false));SEA.forEach(p=>line(p,true));
 (WRAP.length?WRAP:[['M58 51 H0','Canada','Russia'],['M280 51 H380','Canada','Russia'],['M85 219 V258 H0','Andean','EAus'],['M352 243 H380','Andean','EAus']]).forEach(([d,a,b])=>{const p=el('path',{d,fill:'none','stroke-width':0.9,'stroke-dasharray':'4 3'});p.style.stroke='var(--line)';p.style.pointerEvents='none';svg.appendChild(p);edges.push([IDX[a],IDX[b],p]);});
 portalLinkGroup=el('g',{});portalLinkGroup.style.pointerEvents='none';svg.appendChild(portalLinkGroup);
 addLine(3);
 KEYS.forEach((k,i)=>{
  const[x,y]=N[k];
  const pr=el('circle',{cx:x,cy:y,r:17,fill:'none','stroke-width':2.4});pr.style.pointerEvents='none';pr.style.display='none';svg.appendChild(pr);portalRings[i]=pr;
  const c=el('circle',{cx:x,cy:y,r:9});c.style.pointerEvents='none';
  const t=el('text',{x,y,'text-anchor':'middle','dominant-baseline':'central','font-size':14,'font-weight':600});t.style.fontFamily='var(--display)';t.style.pointerEvents='none';
  svg.appendChild(c);
  const cp=el('polygon',{points:CAP_PTS,'stroke-linejoin':'round'});cp.style.pointerEvents='none';cp.style.display='none';svg.appendChild(cp);capPoly[i]=cp;
  svg.appendChild(t);circ[i]=c;ctext[i]=t;
 });
 KEYS.forEach((k,i)=>{const[,,ls,lx,ly,an]=N[k];const lab=el('text',{'text-anchor':an,'font-size':10,'stroke-width':3,'paint-order':'stroke','stroke-linejoin':'round'});lab.style.fill='var(--ink)';lab.style.stroke='var(--surface)';lab.style.pointerEvents='none';lab.style.fontFamily='var(--body)';ls.forEach((s,j)=>{const sp=el('tspan',{x:lx,y:ly+j*11,'dominant-baseline':'central'});sp.textContent=s;lab.appendChild(sp);});svg.appendChild(lab);labels[i]=lab;});
 addHead();
 KEYS.forEach((k,i)=>{const[x,y]=N[k];const h=el('circle',{cx:x,cy:y,r:14,fill:'transparent',tabindex:0,role:'button','aria-label':NAME(i)});h.style.cursor='pointer';h.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();tap(i);}});svg.appendChild(h);});
}

function buildBig(M){
 const P=k=>N[k];
 for(const c in M.out)for(const p of M.out[c]){const o=el('polygon',{points:p,fill:'none','stroke-width':11,'stroke-linejoin':'round'});o.style.stroke='var(--ink)';o.style.pointerEvents='none';svg.appendChild(o);}
 M.keys.forEach((k,i)=>{const g=el('g',{'stroke-width':2.5,'stroke-linejoin':'round'});g.style.cursor='pointer';g.style.stroke='var(--ink)';const ps=Array.isArray(M.shapes[k].p)?M.shapes[k].p:[M.shapes[k].p];ps.forEach(p=>g.appendChild(el('polygon',{points:p})));svg.appendChild(g);shapes[i]=g;});
 for(const p in M.lanes){const[a,b]=p.split('-').map(s=>M.pre+s);const pth=el('path',{d:M.lanes[p],fill:'none','stroke-width':4,'stroke-dasharray':'14 10','stroke-linecap':'round'});pth.style.stroke='var(--muted)';pth.style.pointerEvents='none';svg.appendChild(pth);edges.push([M.keys.indexOf(a),M.keys.indexOf(b),pth]);}
 portalLinkGroup=el('g',{});portalLinkGroup.style.pointerEvents='none';svg.appendChild(portalLinkGroup);
 addLine(7.8);
 M.keys.forEach((k,i)=>{
  const[x,y]=P(k);
  const pr=el('circle',{cx:x,cy:y,r:44,fill:'none','stroke-width':6.5});pr.style.pointerEvents='none';pr.style.display='none';svg.appendChild(pr);portalRings[i]=pr;
  const c=el('circle',{cx:x,cy:y,r:18});c.style.pointerEvents='none';
  const t=el('text',{x,y,'text-anchor':'middle','dominant-baseline':'central','font-size':40,'font-weight':600});t.style.fontFamily='var(--display)';t.style.pointerEvents='none';
  svg.appendChild(c);
  const cp=el('polygon',{points:CAP_PTS,'stroke-linejoin':'round'});cp.style.pointerEvents='none';cp.style.display='none';svg.appendChild(cp);capPoly[i]=cp;
  svg.appendChild(t);circ[i]=c;ctext[i]=t;
 });
 M.keys.forEach((k,i)=>{const[,,ls,lx,ly,an]=P(k);const lab=el('text',{'text-anchor':an,'font-size':20,'stroke-width':5,'paint-order':'stroke','stroke-linejoin':'round'});lab.style.fill='var(--ink)';lab.style.stroke='var(--surface)';lab.style.pointerEvents='none';lab.style.fontFamily='var(--body)';const sp=el('tspan',{x:lx,y:ly,'dominant-baseline':'central'});sp.textContent=ls[0];lab.appendChild(sp);svg.appendChild(lab);labels[i]=lab;});
 M.keys.forEach((k,i)=>{const[x,y]=P(k);flakes[i]=addFlake(x,y,20,3.5);});
 addHead();
 M.keys.forEach((k,i)=>{const[x,y]=P(k);const h=el('circle',{cx:x,cy:y,r:26,fill:'transparent',tabindex:0,role:'button','aria-label':M.name[k]});h.style.cursor='pointer';h.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();tap(i);}});svg.appendChild(h);});
}

async function ensureMap(m){
 if(MAP_LOADED[m])return;
 const meta=MAP_META[m];if(!meta)throw new Error('Unknown map: '+m);
 const r=await fetch(meta.file);if(!r.ok)throw new Error(meta.file+': HTTP '+r.status);
 registerMapData(await r.json());MAP_LOADED[m]=true;
}
function setMap(m){
 MAP=m;useSearch(m!=='sw');KEYS=m==='sw'?E.KEYS:BIG[m].keys;NT=KEYS.length;IDX={};KEYS.forEach((k,i)=>IDX[k]=i);
 svg.innerHTML='';capPoly.length=0;flakes.length=0;shapes.length=0;circ.length=0;ctext.length=0;labels.length=0;edges.length=0;portalRings.length=0;portalLinkGroup=null;
 if(m==='sw'){setBase('0 0 380 288');buildSW();KEYS.forEach((k,i)=>{flakes[i]=addFlake(N[k][0],N[k][1],7,1.3);});}
 else{setBase(BIG[m].vb);buildBig(BIG[m]);}
 fitMap();
}

// ----- Helpers -----
const SYM=['Infantry','Cavalry','Artillery','Wild'];
function shuffle(a){for(let i=a.length-1;i>0;i--){const j=(Math.random()*(i+1))|0;[a[i],a[j]]=[a[j],a[i]];}return a;}
function buildDeck(){deck=ctx.live.map((t,n)=>({t,s:n%3}));deck.push({t:-1,s:3},{t:-1,s:3});shuffle(deck);discard=[];hands=Array.from({length:NPL},()=>[]);pickCards=[];}
function cardName(c){return c.s===3?'Wild':SYM[c.s]+', '+NAME(c.t);}
function drawCard(p){
 if(ledger&&ledger.track)ledger.track.card=p;
 if(!deck.length){deck=shuffle(discard);discard=[];}
 if(!deck.length)return;
 const c=deck.pop();hands[p].push(c);S.c[p]=hands[p].length;
 say(p,isSeatHuman(p)?PNAME(p)+' earns a card: '+cardName(c)+'.':PNAME(p)+' earns a card ('+hands[p].length+' held).');
}
function doTrade(p,idx){
 const cs=idx.map(i=>hands[p][i]);const spot=FFA.bonusSpot(cs,S,p);
 const v=FFA.setValue(cs,CARDS,S.k);
 hands[p]=hands[p].filter((_,i)=>!idx.includes(i));discard.push(...cs);
 S.k++;S.c[p]=hands[p].length;
 if(spot>=0){S.t[spot]+=2;if(p===HUMAN&&baseT)baseT[spot]+=2;}
 return{v,spot,cs};
}
function onEliminate(killer,victim){
 if(!elimOrder.includes(victim))elimOrder.push(victim);
 bounties[killer]=(bounties[killer]||0)+1;
 const stolen=hands[victim].length;
 if(stolen>0){hands[killer].push(...hands[victim]);hands[victim]=[];S.c[killer]=hands[killer].length;S.c[victim]=0;}
 if(alliances)for(let q=0;q<NPL;q++)FFA.setAllied(alliances,victim,q,false);
 return stolen;
}

function count(p,D){return FFA.countPlayer(D||S,p,ctx);}
function sideTots(o,t){const r=new Int32Array(NPL);for(let i=0;i<o.length;i++)if(o[i]>=0&&o[i]<NPL)r[o[i]]+=t[i];return r;}
function tallyLost(a,b){for(let p=0;p<NPL;p++)S.lost[p]+=Math.max(0,a[p]-b[p]);}
function tallyFrame(k){if(k<1||!frames[k])return;tallyLost(sideTots(frames[k-1].o,frames[k-1].t),sideTots(frames[k].o,frames[k].t));}
function lossText(){
 if(!S||!S.lost)return'';
 return ORDER.map(p=>PSHORT(p)+' lost '+S.lost[p]).join(' · ');
}
function currentPortalSnap(){return portals?{mode:portals.mode,nodes:portals.nodes.slice(),open:portals.open}:null;}
function say(who,text){
 log.push({who,text});
 if(S&&phase!=='replay'){
  const D=(frames&&fi>=0&&fi<frames.length)?frames[fi]:S;
  REPLAY.push({o:Int8Array.from(D.o),t:Int16Array.from(D.t),p:who,msg:text,hl:D.hl||null,ph:phase,tn:['draft','place','capital'].includes(phase)?-1:turnNo,r:ROUND,h:hands.map(x=>x.length),pt:currentPortalSnap()});
 }
}

function snap(label){
 hist.push({
  label,
  S:{o:Int8Array.from(S.o),t:Int16Array.from(S.t),c:Int8Array.from(S.c),k:S.k,cap:S.cap,mv:S.mv,lost:S.lost.slice()},
  pool,phase,sel,adjust:adjust?Object.assign({},adjust):null,fortified,capTurn,HUMAN,
  hands:hands.map(h=>h.slice()),deck:deck.slice(),discard:discard.slice(),
  baseT:baseT?Int16Array.from(baseT):null,pickCards:pickCards.slice(),
  fortBase:fortBase?Int16Array.from(fortBase):null,free:free?new Set(free):null,
  pickerIdx,elimOrder:elimOrder.slice(),bounties:bounties.slice(),dz:{pc:pendCap,fm:fortMv},
  ledger:FFA.cloneLedger(ledger)
 });
}
function undo(){
 const h=hist.pop();if(!h)return;
 S=h.S;pool=h.pool;phase=h.phase;sel=h.sel;adjust=h.adjust;fortified=h.fortified;capTurn=h.capTurn;HUMAN=h.HUMAN;
 hands=h.hands;deck=h.deck;discard=h.discard;baseT=h.baseT;pickCards=h.pickCards;
 fortBase=h.fortBase;free=h.free;pickerIdx=h.pickerIdx;elimOrder=h.elimOrder;bounties=h.bounties;
 if(h.dz){pendCap=h.dz.pc;fortMv=h.dz.fm;}
 if(h.ledger)ledger=h.ledger;
 hl=null;say(HUMAN,PNAME(HUMAN)+' undoes '+h.label+'.');render();
}

function ffaOpts(){
 return{nPlayers:NPL,mode:MODE,cards:CARDS,target70:TARGET70,capSet:CAPSET,roundIdx:ROUND,portals,hands,alliances,alliancesOn:ALLIES_ON,ledger,order:ORDER,rng:Math.random};
}
function checkWinNow(){return FFA.checkWinner(S,NPL,ctx,ffaOpts());}

// Primary human seat for single-human UI features (cards button while bots move, alliances, diary)
function viewHuman(){
 if(HUMAN>=0&&isSeatHuman(HUMAN)&&(!ctx||FFA.isAlive(S,HUMAN,ctx)))return HUMAN;
 const al=humanAliveSeats();
 return al.length===1?al[0]:-1;
}

// ----- Replay -----
let botSpeed='1x';const SPEEDS=[['1x','1×'],['2x','2×'],['fast','Fast']];
const frameMs=n=>botSpeed==='fast'?Math.max(12,Math.min(60,900/Math.max(1,n))):botSpeed==='2x'?380:750;
const paceMs=ms=>botSpeed==='fast'?Math.round(ms/12):botSpeed==='2x'?ms/2:ms;
const replayMs=()=>botSpeed==='fast'?90:botSpeed==='2x'?380:750;

function setSpeed(v){
 if(!SPEEDS.some(x=>x[0]===v))return;botSpeed=v;savePrefs();
 if(stepT!==null&&stepT===timer&&phase==='bot'&&frames&&fi>=0&&!paused){clearTimeout(timer);timer=stepT=setTimeout(stepFrame,frameMs(frames.length));}
 if(RPPLAY){stopReplayTimer();RPT=setTimeout(replayTick,replayMs());}
 document.querySelectorAll('.spd button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.v===botSpeed));
}
function speedSeg(){
 const d=document.createElement('div');d.className='seg spd';d.setAttribute('role','group');d.setAttribute('aria-label','Bot speed');
 for(const[v,l]of SPEEDS){const b=document.createElement('button');b.textContent=l;b.dataset.v=v;b.setAttribute('aria-pressed',v===botSpeed);b.onclick=()=>setSpeed(v);d.appendChild(b);}
 return d;
}
function startReplay(){if(!REPLAY.length)return;stopReplayTimer();togglePanel('logPanel','logBtn',false);phase='replay';frames=REPLAY;fi=0;RPPLAY=false;drawStrip();render();}
function stopReplayTimer(){clearTimeout(RPT);RPT=null;}
function replayTo(k){RPPLAY=false;stopReplayTimer();fi=Math.max(0,Math.min(REPLAY.length-1,k));render();}
function replayStep(d){replayTo(fi+d);}
function replayTurn(d){
 const t=REPLAY[fi].tn;let k=fi;
 if(d>0){while(k<REPLAY.length-1&&REPLAY[k].tn<=t)k++;}
 else{const st=j=>{while(j>0&&REPLAY[j-1].tn===REPLAY[j].tn)j--;return j;};k=st(fi);if(k===fi&&k>0)k=st(k-1);}
 replayTo(k);
}
function replayTick(){if(!RPPLAY)return;if(fi>=REPLAY.length-1){RPPLAY=false;render();return;}fi++;render();RPT=setTimeout(replayTick,replayMs());}
function replayToggle(){RPPLAY=!RPPLAY;stopReplayTimer();if(RPPLAY){if(fi>=REPLAY.length-1)fi=0;render();RPT=setTimeout(replayTick,replayMs());}else render();}
function exitReplay(){stopReplayTimer();RPPLAY=false;frames=null;fi=0;phase='over';render();}
function drawStrip(){
 const V=$('rpSvg');if(!V)return;
 const n=REPLAY.length,x=k=>n<2?0:Math.min(k,n-1)/(n-1)*1000;
 let h='',k=0;
 while(k<n){
  let e=k;while(e+1<n&&REPLAY[e+1].tn===REPLAY[k].tn&&REPLAY[e+1].p===REPLAY[k].p)e++;
  const f=REPLAY[k],a=x(k),b=x(e+1)-(e+1<n&&REPLAY[e+1].tn!==f.tn?2:0);
  const c=f.p>=0&&f.p<NPL?PINFO(f.p).fill:'var(--line)';
  h+='<rect x="'+a.toFixed(1)+'" y="24" width="'+Math.max(0.8,b-a).toFixed(1)+'" height="52" rx="2" style="fill:'+c+';opacity:.9"/>';
  k=e+1;
 }
 V.innerHTML=h;
}

// ----- Turn flow -----
async function newGame(){
 const selMap=$('optMap').value;
 if(!MAP_LOADED[selMap]){try{await ensureMap(selMap);}catch(e){$('msg').textContent='Could not load map ('+e.message+')';return;}}
 clearTimeout(timer);stopTurnTimer();setPause(false,true);stopReplayTimer();
 REPLAY=[];RPPLAY=false;frames=null;fi=0;
 if(selMap!==MAP)setMap(selMap);

 PRESET=$('optPreset').value;
 NPL=+$('optPlayers').value;
 ORDER_MODE=$('optOrder').value;
 MODE=$('optMode').value;
 CARDS=$('optCards').value;
 PORTAL_MODE=$('optPortals').value;
 DEAL=$('optDeal').value;
 ALLIES_ON=$('optAllies').value==='on';
 turnMs=$('optTimer').value==='off'?0:(+$('optTimer').value)*1000;

 SEATS=[];
 for(let i=0;i<6;i++)SEATS.push($('optSeat'+i)?$('optSeat'+i).value:(i===0?'you':'basic'));
 if(window.NETFFA)for(const k of SEATS.slice(0,NPL))NETFFA.ready(k).catch(()=>{});
 ORDER=Array.from({length:NPL},(_,i)=>i);
 if(ORDER_MODE==='random')shuffle(ORDER);

 const PP=getBlizzPairs(MAP);
 const pair=$('optBlizz').value==='on'&&PP.length&&PP[0].length?PP[(Math.random()*PP.length)|0]:[];
 ctx=MAP==='sw'?makeCtx(pair):bigCtx(BIG[MAP],pair);
 ctx.baseAdj=ctx.adj.map(a=>a.slice());
 liveSet=new Set(ctx.live);
 TARGET70=FFA.dom70Target(ctx.live.length);

 S={o:new Int8Array(NT).fill(-1),t:new Int16Array(NT),c:new Int8Array(NPL),k:0,cap:0,mv:-1,lost:new Array(NPL).fill(0)};
 free=new Set(ctx.live);buildDeck();
 alliances=FFA.makeAlliances(NPL);
 ledger=FFA.createLedger(NPL);
 lastEmote=new Array(NPL).fill(null);if($('emPops'))$('emPops').innerHTML='';
 CAPS=MODE==='caps';CAPSET=null;CAPOF=new Array(NPL).fill(-1);
 elimOrder=[];bounties=new Array(NPL).fill(0);
 hist=[];log=[];turnNo=0;ROUND=0;CUR=ORDER[0];HUMAN=-1;sel=-1;tgt=-1;adjust=null;winner=-1;winHow='elimination';hl=null;pendCap=null;fortMv=null;

 portals=FFA.initPortals(ctx,PORTAL_MODE,Math.random,null);

 const modeName=MODE==='dom70'?'70% Domination ('+TARGET70+' territories)':MODE==='caps'?'Capital Conquest':'World Domination';
 const cardNameStr=CARDS==='fixed'?'Fixed':CARDS==='expo'?'Exponential':'Progressive';
 const portalStr=PORTAL_MODE==='off'?'Portals Off':(PORTAL_MODE==='unstable'?'Unstable Portals':'Stable Portals')+' ('+portals.nodes.map(i=>NAME(i)).join(', ')+')';
 say(-1,NPL+'-player FFA on '+(MAP_NAMES[MAP]||MAP)+' · '+modeName+' · '+cardNameStr+' cards · '+portalStr+(pair.length?' · Blizzards: '+pair.map(k=>NAME(KEYS.indexOf(k))).join(', '):'')+(ALLIES_ON?' · Alliances On':'')+'.');
 say(-1,'Turn order: '+ORDER.map((p,idx)=>(idx+1)+'. '+PNAME(p)).join(', ')+'. Starting troops: '+START_N()+' each.');

 startDiary(pair);

 if(DEAL==='auto'){
  const perP=FFA.autoSetup(S,NPL,ctx,(typeof BIG!=='undefined'&&BIG[MAP]&&BIG[MAP].start)||40,Math.random);
  free.clear();
  say(-1,'Auto placement complete ('+perP+' troops per player).');
  afterPlace();
 }else if(DEAL==='semi'){
  FFA.semiDeal(S,NPL,ctx,Math.random);
  free.clear();
  startPlace();
 }else{
  phase='draft';pickerIdx=0;draftStep();
 }
}

function draftStep(){
 if(!free.size){startPlace();return;}
 if(paused){timer=setTimeout(draftStep,300);return;}
 const p=ORDER[pickerIdx];
 if(isSeatHuman(p)){HUMAN=p;startTurnTimer(p);render();return;}
 const bot=botFor(p),i=bot.draftPick(S,p,ctx,free,Math.random);
 S.o[i]=p;S.t[i]=1;free.delete(i);
 say(p,PNAME(p)+' picks '+NAME(i)+'.');
 pickerIdx=(pickerIdx+1)%NPL;render();
 timer=setTimeout(draftStep,paceMs(free.size?260:450));
}

function startPlace(){
 for(const i of ctx.live)if(S.t[i]<1)S.t[i]=1;
 placeIdx=0;placeStep();
}

function placeStep(){
 while(placeIdx<NPL){
  const p=ORDER[placeIdx];
  const rem=Math.max(0,START_N()-count(p)[0]);
  if(rem<=0){placeIdx++;continue;}
  if(isSeatHuman(p)){
   HUMAN=p;baseT=Int16Array.from(S.t);pool=rem;phase='place';startTurnTimer(p);render();return;
  }
  const o=botFor(p).placeTroops(S,p,ctx,rem,Math.random);
  say(p,PNAME(p)+' placed '+o.map(([i,m])=>m+' on '+NAME(i)).join(' and ')+'.');
  placeIdx++;
 }
 afterPlace();
}

function confirmPlace(){
 stopTurnTimer();hist=[];
 if(HUMAN>=0){
  const pl=ctx.live.filter(i=>S.o[i]===HUMAN&&S.t[i]>baseT[i]).sort((a,b)=>(S.t[b]-baseT[b])-(S.t[a]-baseT[a]));
  if(pl.length)say(HUMAN,PNAME(HUMAN)+' places '+pl.map(i=>(S.t[i]-baseT[i])+' on '+NAME(i)).join(', ')+'.');
 }
 placeIdx++;placeStep();
}

function afterPlace(){
 if(!CAPS){beginTurn(ORDER[0]);return;}
 capIdx=0;hl=null;sel=-1;adjust=null;capStep();
}

function capStep(){
 if(CAPOF.every(x=>x>=0)){
  CAPSET=new Set(CAPOF);
  say(-1,'Capitals placed. Each capital gives +2 troops/turn and defends with up to 3 dice. Holding all capitals from Round 4 wins.');
  beginTurn(ORDER[0]);return;
 }
 const p=ORDER[capIdx];phase='capital';
 if(isSeatHuman(p)){HUMAN=p;startTurnTimer(p);render();return;}
 if(paused){timer=setTimeout(capStep,300);return;}
 const c=botFor(p).capPick(S,p,ctx);
 CAPOF[p]=c;say(p,PNAME(p)+' makes '+NAME(c)+' its capital.');
 capIdx=(capIdx+1)%NPL;render();
 timer=setTimeout(capStep,paceMs(420));
}

function nextAlivePlayer(afterP){
 let idx=orderPos(afterP),wrapped=false;
 for(let step=0;step<NPL;step++){
  const nxt=(idx+1)%NPL;
  if(nxt<=idx)wrapped=true;
  idx=nxt;
  const p=ORDER[idx];
  if(FFA.isAlive(S,p,ctx))return{p,wrapped};
 }
 return{p:-1,wrapped:false};
}

function advanceTurn(prevP){
 FFA.watchTurnEnd(ledger,prevP,S,ctx);
 const win=checkWinNow();
 if(win){finish(win.winner,win.how);return;}
 const nxt=nextAlivePlayer(prevP);
 if(nxt.p<0){finish(prevP,'elimination');return;}
 if(nxt.wrapped){
  ROUND++;
  const ev=FFA.updatePortalsForRound(ctx,portals,ROUND,Math.random,CAPSET);
  if(ev==='moved_closed')say(-1,'Round '+(ROUND+1)+': Unstable portals moved and CLOSED on '+portals.nodes.map(i=>NAME(i)).join(', ')+'.');
  else if(ev==='opened')say(-1,'Round '+(ROUND+1)+': Unstable portals OPENED on '+portals.nodes.map(i=>NAME(i)).join(', ')+'.');
 }
 turnNo++;
 beginTurn(nxt.p);
}

function beginTurn(p){
 CUR=p;sel=-1;tgt=-1;adjust=null;fortified=false;hl=null;pendCap=null;fortMv=null;
 if(ledger){FFA.watchRound(ledger,S,ctx,ROUND);FFA.beginTurnKarma(ledger,p,ROUND);}
 const extra=ROUND===0?FFA.turnOrderBonus(NPL,orderPos(p)):0;
 log.push({turn:'Round '+(ROUND+1)+' · Turn '+(turnNo+1)+' · '+PNAME(p)});

 if(isSeatHuman(p)){
  HUMAN=p;hist=[];fortBase=null;capTurn=false;S.mv=p;S.cap=0;
  pool=FFA.incomeN(S,p,ctx,CAPSET)+extra;
  baseT=Int16Array.from(S.t);
  pickCards=FFA.bestSet(hands[p],S,p,CARDS,S.k)||[];
  phase='deploy';saveGame();startTurnTimer(p);render();
  return;
 }

 // Bot turn (dispatched to the bot configured for seat p)
 FRAME_P=p;phase='bot';frames=[];fi=-1;saveGame();startTurnTimer(p);render();
 const S0=S;
 timer=setTimeout(function go(){
  if(window.NETFFA&&!NETFFA.isReady(SEATS[p])){// a neural bot's file is still downloading
   NETFFA.ready(SEATS[p]).then(()=>{if(S===S0&&phase==='bot'&&FRAME_P===p)timer=setTimeout(go,0);}).catch(()=>{if(S===S0&&phase==='bot'&&FRAME_P===p){say(p,'Could not download '+PNAME(p)+'. Trying again.');render();timer=setTimeout(go,4000);}});
   return;
  }
  const pName=PNAME(p);
  const emBefore=ledger&&ledger.social?ledger.social.sent||0:0;
  const rec=(type,f,w,x,y,won,meta)=>{
   let m;
   if(type==='trade')m=pName+' trades '+meta.cs.map(c=>c.s===3?'Wild':SYM[c.s]).join(', ')+' for '+x+' troops'+(f>=0?' (+2 on '+NAME(f)+')':'')+'.';
   else if(type==='deploy')m=pName+' deploys '+x+' on '+NAME(f)+'.';
   else if(type==='attack'){
    const bp=' ['+Math.round(bbBattle(x,y,isCap(w)).p*100)+'%]';
    const via=meta&&meta.portal?' via portal':'';
    m=pName+' attacks '+NAME(w)+' from '+NAME(f)+via+' ('+x+' vs '+y+bp+'): '+(won?'takes it with '+S.t[w]+' left.':'fails ('+NAME(w)+' holds '+S.t[w]+').');
   }else if(type==='roll'){
    const aStr=meta&&meta.A?meta.A.join('-'):'';
    const dStr=meta&&meta.D?meta.D.join('-'):'';
    const res=(x?'attacker loses '+x:'')+(x&&y?', ':'')+(y?'defender loses '+y:'');
    const via=meta&&meta.portal?' via portal':'';
    m=pName+' rolls '+aStr+' vs '+dStr+' at '+NAME(w)+via+': '+res+(won?', taking it with '+S.t[w]+' left.':' ('+S.t[f]+' vs '+S.t[w]+').');
   }else if(type==='elim')m=pName+' eliminates '+PNAME(x)+(y>0?' and takes '+y+' cards':'')+'!';
   else if(type==='fortify')m=pName+' fortifies '+x+' from '+NAME(f)+' to '+NAME(w)+(meta&&meta.portal?' via portal':'')+'.';
   else if(type==='pass')m=pName+' holds position.';
   else m=pName+' moves.';
   frames.push({o:Int8Array.from(S.o),t:Int16Array.from(S.t),msg:m,hl:w>=0?[f,w]:null});
  };
  S.mv=p;S.cap=0;
  const aliveBefore=Array.from({length:NPL},(_,q)=>FFA.isAlive(S,q,ctx));
  const opts=Object.assign(ffaOpts(),{extra,botKey:SEATS[p]});
  botFor(p).playTurn(S,p,ctx,opts,{
   bbBattle,doTrade,
   attack:(S1,f,w,rng)=>{const k=FFA.watchStart(ledger,S1,ctx,f,w),won=attack(S1,f,w,rng);FFA.watchEnd(k);return won;},
   rollOnce:(S1,f,w,cap,rng)=>{const k=FFA.watchStart(ledger,S1,ctx,f,w),r=FFA.rollDiceOnce(S1,f,w,cap,rng);FFA.watchEnd(k);return r;},
   onEliminate,checkWin:checkWinNow,isCap,rec
  });
  if(ledger)for(let q=0;q<NPL;q++){const X={seer9:window.SEER9,seer10:window.SEER10}[SEATS[q]];if(X&&q!==p&&aliveBefore[q]&&!FFA.isAlive(S,q,ctx))X.knockedOut(ledger,ROUND,q);}   // a good loser says so
  if(ledger&&ledger.social&&(ledger.social.sent||0)>emBefore){
   const newEms=ledger.social.emotes.slice(-(ledger.social.sent-emBefore));
   for(const e of newEms){
    const m=EMOTE_META[e.type];
    if(m&&e.type!=='alliance_req'&&!(e.ph&&e.ph.i)&&seesEmote(e)){
     lastEmote[e.from]={ico:m.ico,label:m.label,round:ROUND};
     frames.push({o:Int8Array.from(S.o),t:Int16Array.from(S.t),msg:fmtEmote(e),hl:null,em:e});
    }
   }
  }
  stepFrame();
 },25);
}

function stepFrame(){
 stepT=null;
 if(paused){framePaused=true;return;}
 fi++;
 if(!frames||fi>=frames.length){endBotTurn();return;}
 tallyFrame(fi);
 say(FRAME_P,frames[fi].msg);
 render();
 let wait=frameMs(frames.length);
 if(frames[fi].em&&!popEmote(frames[fi].em)&&botSpeed!=='fast')wait=Math.max(wait,botSpeed==='2x'?900:1500);   // a moment to read it
 timer=stepT=setTimeout(stepFrame,wait);
}

function endBotTurn(){
 stopTurnTimer();frames=null;hl=null;
 const win=checkWinNow();
 if(win){finish(win.winner,win.how);return;}
 if(S.cap)drawCard(FRAME_P);
 S.cap=0;
 advanceTurn(FRAME_P);
}

function endTurn(){
 stopTurnTimer();settleCapture();
 if(phase==='fortify'&&fortMv&&fortBase){
  const mv=S.t[fortMv.to]-fortBase[fortMv.to];
  if(mv>0)say(HUMAN,PNAME(HUMAN)+' fortifies '+mv+' from '+NAME(fortMv.from)+' to '+NAME(fortMv.to)+(FFA.isPortalLink(ctx,portals,fortMv.from,fortMv.to)?' via portal':'')+'.');
 }
 const win=checkWinNow();
 if(win){finish(win.winner,win.how);return;}
 if(capTurn)drawCard(HUMAN);
 capTurn=false;
 advanceTurn(HUMAN);
}

function finish(w,how){
 how=how||'elimination';winHow=how;stopTurnTimer();clearTimeout(timer);frames=null;hl=null;
 if(HUMAN>=0&&w===HUMAN)settleCapture();
 winner=w;phase='over';sel=-1;tgt=-1;adjust=null;
 const howTxt=how==='dom70'?' by reaching 70% domination ('+count(w)[0]+'/'+TARGET70+' territories)':how==='capitals'?' by holding all capitals':' as the last player standing';
 say(-1,PNAME(w)+' wins'+howTxt+' on Round '+(ROUND+1)+'!');
 endDiary(w,how);
 render();
}

// ----- Human actions -----
function logDeploy(){
 const d=ctx.live.filter(i=>S.o[i]===HUMAN&&S.t[i]>baseT[i]).sort((a,b)=>(S.t[b]-baseT[b])-(S.t[a]-baseT[a]));
 if(d.length)say(HUMAN,PNAME(HUMAN)+' deploys '+d.map(i=>(S.t[i]-baseT[i])+' on '+NAME(i)).join(', ')+'.');
}
function settleCapture(){
 if(!pendCap)return;const{f,t,a}=pendCap;pendCap=null;
 if(S.o[t]!==HUMAN||S.o[f]!==HUMAN)return;
 const m=S.t[t],left=S.t[f];
 if(m+left-1!==a)return;
 if(m!==a)say(HUMAN,PNAME(HUMAN)+' moves '+m+' of '+a+' into '+NAME(t)+', leaving '+left+' on '+NAME(f)+'.');
}

function tap(i){
 if(!ctx||!liveSet.has(i)||paused||HUMAN<0||!isSeatHuman(HUMAN))return;
 if(phase==='capital'){
  if(ORDER[capIdx]===HUMAN&&S.o[i]===HUMAN&&CAPOF[HUMAN]<0){
   CAPOF[HUMAN]=i;say(HUMAN,PNAME(HUMAN)+' makes '+NAME(i)+' its capital.');capIdx=(capIdx+1)%NPL;capStep();
  }return;
 }
 if(phase==='draft'){
  if(ORDER[pickerIdx]===HUMAN&&free.has(i)){
   snap('your pick of '+NAME(i));S.o[i]=HUMAN;S.t[i]=1;free.delete(i);say(HUMAN,PNAME(HUMAN)+' picks '+NAME(i)+'.');pickerIdx=(pickerIdx+1)%NPL;draftStep();
  }return;
 }
 if(phase==='place'||phase==='deploy'||phase==='middeploy'){
  if(S.o[i]!==HUMAN)return;
  if(pool>0)snap((phase==='place'?'placing on ':'deploying on ')+NAME(i));
  const placed=S.t[i]-baseT[i];if(pool===0&&placed===0&&sel===i)return;
  sel=i;S.t[i]+=pool;const max=placed+pool;pool=0;adjust={kind:'deploy',to:i,min:0,max};render();return;
 }
  if(phase==='attack'){
   if(S.o[i]===HUMAN){adjust=null;tgt=-1;hl=null;sel=(i===sel||S.t[i]<2)?-1:i;render();}
   else if(sel>=0&&ctx.adj[sel].includes(i)){
    const maxA=S.t[sel]-1;
    if(tgt===i){
     const lim=adjust&&adjust.kind==='blitz'&&adjust.from===sel&&adjust.to===i?adjust.val:maxA;
     doAttack(sel,i,lim);
    }else{
     if(autoBlitz&&sureWin(maxA,S.t[i],isCap(i))){doAttack(sel,i,maxA);return;}
     tgt=i;hl=[sel,i];
     adjust=maxA>=2?{kind:'blitz',from:sel,to:i,min:1,max:maxA,val:maxA}:null;
     render();
    }
   }return;
  }
  if(phase==='fortify'){
   if(fortified||S.o[i]!==HUMAN)return;
   if(sel<0||!FFA.connectedN(S,sel,i,HUMAN,ctx)){sel=S.t[i]>=2?i:-1;}
   else if(i===sel)sel=-1;
   else{
    snap('your fortify to '+NAME(i));const mv=S.t[sel]-1;
    adjust={from:sel,to:i,min:1,max:mv,baseTo:S.t[i],kind:'fortify'};
    S.t[i]+=mv;S.t[sel]=1;fortified=true;fortMv={from:sel,to:i};hl=[sel,i];sel=-1;
   }render();
  }
 }

 function handleHumanCapture(f,t,ad){
  capTurn=true;const survIn=S.t[t],totMov=S.t[t]+S.t[f]-1;
  const win=checkWinNow();if(win){finish(win.winner,win.how);return;}
  if(hands[HUMAN].length>=5){
   settleCapture();adjust=null;tgt=-1;sel=-1;hl=null;
   baseT=Int16Array.from(S.t);pool=0;pickCards=FFA.bestSet(hands[HUMAN],S,HUMAN,CARDS,S.k)||[];
   cardsOpen=true;phase='middeploy';render();return;
  }
  const mn=Math.min(ad||3,survIn);
  if(totMov>mn){adjust={from:f,to:t,min:mn,max:totMov,baseTo:0,kind:'capture'};pendCap={f,t,a:totMov};}
  sel=S.t[t]>=2?t:(S.t[f]>=2?f:-1);
 }

 function doAttack(f,t,commitLimit){
  snap('your blitz on '+NAME(t));settleCapture();tgt=-1;
  const prevOwner=S.o[t],maxA=S.t[f]-1,d0=S.t[t];
  const commit=commitLimit?Math.max(1,Math.min(maxA,Math.round(commitLimit))):maxA;
  const reserve=maxA-commit;
  const bp=' ['+Math.round(bbBattle(commit,d0,isCap(t)).p*100)+'%]';
  const via=FFA.isPortalLink(ctx,portals,f,t)?' via portal':'';
  const b0=sideTots(S.o,S.t);
  const boardTot0=ledger?FFA.boardTotalTroops(S,ctx):0;
  const defInc0=(ledger&&prevOwner>=0)?FFA.incomeN(S,prevOwner,ctx,CAPSET):0;
  if(reserve>0)S.t[f]=commit+1;
  const seen=FFA.watchStart(ledger,S,ctx,f,t),won=attack(S,f,t,Math.random);FFA.watchEnd(seen);
  if(reserve>0)S.t[f]+=reserve;
  if(ledger&&prevOwner>=0){
   const bKilled=won?d0:Math.max(0,d0-S.t[t]);
   const defInc1=FFA.isAlive(S,prevOwner,ctx)?FFA.incomeN(S,prevOwner,ctx,CAPSET):0;
   FFA.recordAttackKarma(ledger,HUMAN,prevOwner,bKilled,Math.max(0,defInc0-defInc1),boardTot0,false);
  }
  tallyLost(b0,sideTots(S.o,S.t));hl=[f,t];adjust=null;
  const atkTag=reserve>0?(commit+'/'+maxA+' vs '+d0):(commit+' vs '+d0);
  if(won){
   say(HUMAN,PNAME(HUMAN)+' attacks '+NAME(t)+' from '+NAME(f)+via+' ('+atkTag+bp+'): takes it with '+S.t[t]+(reserve>0?' (+'+reserve+' held)':'')+' left.');
   if(prevOwner>=0&&!FFA.isAlive(S,prevOwner,ctx)){
    const stolen=onEliminate(HUMAN,prevOwner);
    say(HUMAN,PNAME(HUMAN)+' eliminates '+PNAME(prevOwner)+(stolen>0?' and takes '+stolen+' cards':'')+'!');
   }
   handleHumanCapture(f,t,3);
  }else{
   say(HUMAN,PNAME(HUMAN)+' attacks '+NAME(t)+' from '+NAME(f)+via+' ('+atkTag+bp+'): fails ('+NAME(t)+' holds '+S.t[t]+(reserve>0?', '+S.t[f]+' left on '+NAME(f):'')+').');
   sel=S.t[f]>=2?f:-1;
  }
  render();
 }

 function rollOnce(f,t){
  snap('your roll on '+NAME(t));settleCapture();adjust=null;hl=[f,t];
  const prevOwner=S.o[t];
  const boardTot0=ledger?FFA.boardTotalTroops(S,ctx):0;
  const defInc0=(ledger&&prevOwner>=0)?FFA.incomeN(S,prevOwner,ctx,CAPSET):0;
  const ad=Math.min(3,S.t[f]-1),dd=Math.min(isCap(t)?3:2,S.t[t]),die=()=>1+((Math.random()*6)|0);
  const A=Array.from({length:ad},die).sort((x,y)=>y-x),D=Array.from({length:dd},die).sort((x,y)=>y-x);
  let la=0,ld=0;for(let k=0;k<Math.min(ad,dd);k++){if(A[k]>D[k])ld++;else la++;}
  const seen=FFA.watchStart(ledger,S,ctx,f,t);
  S.t[f]-=la;S.t[t]-=ld;S.lost[HUMAN]+=la;if(prevOwner>=0)S.lost[prevOwner]+=ld;
  const res=(la?'attacker loses '+la:'')+(la&&ld?', ':'')+(ld?'defender loses '+ld:'');
  if(S.t[t]<=0){
   const a=S.t[f]-1;S.o[t]=HUMAN;S.t[t]=a;S.t[f]=1;tgt=-1;FFA.watchEnd(seen);
   if(ledger&&prevOwner>=0){
    const defInc1=FFA.isAlive(S,prevOwner,ctx)?FFA.incomeN(S,prevOwner,ctx,CAPSET):0;
    FFA.recordAttackKarma(ledger,HUMAN,prevOwner,ld,Math.max(0,defInc0-defInc1),boardTot0,true);
   }
   say(HUMAN,PNAME(HUMAN)+' rolls '+A.join('-')+' vs '+D.join('-')+' at '+NAME(t)+': '+res+', taking it with '+a+' left.');
   if(prevOwner>=0&&!FFA.isAlive(S,prevOwner,ctx)){
    const stolen=onEliminate(HUMAN,prevOwner);
    say(HUMAN,PNAME(HUMAN)+' eliminates '+PNAME(prevOwner)+(stolen>0?' and takes '+stolen+' cards':'')+'!');
   }
   handleHumanCapture(f,t,ad);
  }else{
   FFA.watchEnd(seen);
   if(ledger&&prevOwner>=0){
    FFA.recordAttackKarma(ledger,HUMAN,prevOwner,ld,0,boardTot0,true);
   }
   say(HUMAN,PNAME(HUMAN)+' rolls '+A.join('-')+' vs '+D.join('-')+' at '+NAME(t)+': '+res+' ('+S.t[f]+' vs '+S.t[t]+').');
   if(S.t[f]<2){sel=-1;tgt=-1;hl=null;}
  }
  render();
 }

 function applyAdjust(v){
  if(adjust.kind==='deploy'){const i=adjust.to,cur=S.t[i]-baseT[i];S.t[i]=baseT[i]+v;pool+=cur-v;render();return;}
  if(adjust.kind==='blitz'){adjust.val=v;render();return;}
  S.t[adjust.to]=adjust.baseTo+v;S.t[adjust.from]=1+(adjust.max-v);
  if(phase==='attack')sel=S.t[adjust.to]>=2?adjust.to:(S.t[adjust.from]>=2?adjust.from:-1);
  render();
 }
 function resetPool(){sel=-1;adjust=null;let back=0;for(const i of ctx.live)if(S.o[i]===HUMAN){back+=S.t[i]-baseT[i];S.t[i]=baseT[i];}pool+=back;render();}

 // ----- Rendering -----
// Room at the top of an upright phone. Opened full screen, the page runs up behind the clock, and iPhones also blur a strip below it.
function topGap(){
 const probe=document.createElement('div');probe.style.cssText='position:fixed;top:0;height:env(safe-area-inset-top,0px);visibility:hidden';document.body.appendChild(probe);
 let safe=probe.offsetHeight;probe.remove();const up=window.innerWidth<window.innerHeight;
 const full=navigator.standalone===true||(/iPhone/.test(navigator.userAgent)&&window.innerHeight>=screen.height-4);
 if(up&&full&&safe<20)safe=62;// some iPhones report 0 even though the page is behind the clock
 document.documentElement.style.setProperty('--topgap',(up?(safe>=20?safe+26:10):safe)+'px');
}
topGap();for(const ev of['resize','orientationchange','pageshow'])window.addEventListener(ev,topGap);
// The map has its own zoom and position, separate from the rest of the page. The drawing fills the whole stage, and the starting view
// keeps the map clear of the player tiles and buttons. VIEW: pixels per map unit, and the map point at the stage's top left corner.
let BASE=[0,0,380,288],VIEW={s:1,x:0,y:0,home:true,W:0,H:0},POLY=[];
function setBase(vb){BASE=String(vb).trim().split(/[\s,]+/).map(Number);VIEW.home=true;POLY=[];}
function homeView(W,H){
 const [bx,by,bw,bh]=BASE,st=svg.parentNode,P=$('score'),T=$('menuBtn').parentNode,playing=ctx&&phase!=='setup';
 let l=6,r=6,t=6,b=6,room=0;
 if(playing&&st.classList.contains('strip')){t=P.offsetTop+P.offsetHeight+6;room=48;}
 else if(playing){r=W-P.offsetLeft+6;l=T.getBoundingClientRect().right-st.getBoundingClientRect().left+8;}
 const place=()=>{const fw=Math.max(80,W-l-r),fh=Math.max(80,H-t-b),k=Math.min(fw/bw,fh/bh),spare=fh-bh*k;
  return{s:k,x:bx-(l+(fw-bw*k)/2)/k,y:by-(t+(room?Math.min(room,spare/2):spare/2))/k};};
 let v=place();
 // tall maps on small phones: if a territory would sit under the bottom left buttons, move the map clear of them
 if(room&&KEYS.some(q=>N[q]&&(N[q][0]-v.x)*v.s<66&&(N[q][1]-v.y)*v.s>H-128)){l=62;v=place();}
 return v;
}
function applyView(){
 const V=VIEW;svg.setAttribute('viewBox',[V.x,V.y,V.W/V.s,V.H/V.s].map(v=>+v.toFixed(3)).join(' '));
 $('fitBtn').hidden=V.home||!ctx||phase==='setup';
}
function fitMap(){
 const st=svg.parentNode,W=st.clientWidth,H=st.clientHeight;if(!W||!H)return;
 st.classList.toggle('strip',window.innerWidth<window.innerHeight);
 if(VIEW.home||!VIEW.W)Object.assign(VIEW,homeView(W,H),{home:true});
 else{VIEW.x+=(VIEW.W-W)/2/VIEW.s;VIEW.y+=(VIEW.H-H)/2/VIEW.s;}
 VIEW.W=W;VIEW.H=H;applyView();
}
// zoom by f around a stage point, and move by dx, dy pixels
function moveView(f,cx,cy,dx,dy){
 const V=VIEW,h=homeView(V.W,V.H),ns=Math.max(h.s,Math.min(h.s*8,V.s*f)),mx=V.x+cx/V.s,my=V.y+cy/V.s;
 V.s=ns;V.x=mx-(cx+dx)/ns;V.y=my-(cy+dy)/ns;V.home=false;
 // never lose the map: some of it always stays in the middle part of the stage
 const [bx,by,bw,bh]=BASE;
 V.x=Math.max(bx-V.W*0.7/ns,Math.min(bx+bw-V.W*0.3/ns,V.x));V.y=Math.max(by-V.H*0.7/ns,Math.min(by+bh-V.H*0.3/ns,V.y));
 applyView();
}
function resetView(){VIEW.home=true;fitMap();}

// Which territory did a tap mean? The one under the finger, unless it can't be used right now and a usable one is close by.
function usable(i){
 if(!S||!liveSet.has(i))return false;
 if(phase==='draft')return free&&free.has(i);
 const mine=S.o[i]===HUMAN;
 if(phase==='attack')return mine?S.t[i]>=2:sel>=0&&S.o[i]>=0&&ctx.adj[sel].includes(i);
 if(phase==='fortify')return mine&&(sel<0?S.t[i]>=2:FFA.connectedN(S,sel,i,HUMAN,ctx));
 return mine;
}
function shapeDist(i,x,y){// 0 inside, else the distance to the nearest edge, in map units
 if(!POLY[i])POLY[i]=[...shapes[i].querySelectorAll('polygon')].map(p=>p.getAttribute('points').trim().split(/\s+/).map(q=>q.split(',').map(Number)));
 let best=1e9;
 for(const P of POLY[i]){let inside=false;
  for(let a=0,b=P.length-1;a<P.length;b=a++){
   const [x1,y1]=P[a],[x2,y2]=P[b];if((y1>y)!==(y2>y)&&x<(x2-x1)*(y-y1)/(y2-y1)+x1)inside=!inside;
   const dx=x2-x1,dy=y2-y1,t=Math.max(0,Math.min(1,((x-x1)*dx+(y-y1)*dy)/(dx*dx+dy*dy||1)));best=Math.min(best,Math.hypot(x-x1-t*dx,y-y1-t*dy));
  }if(inside)return 0;}
 return best;
}
function pickTerr(cx,cy){
 const R=svg.getBoundingClientRect(),k=VIEW.s,x=VIEW.x+(cx-R.left)/k,y=VIEW.y+(cy-R.top)/k;
 let hit=null,near=null;
 for(const i of ctx.live){
  const c=N[KEYS[i]],bd=Math.hypot(c[0]-x,c[1]-y)*k,br=(MAP==='sw'?13:34)*k;
  const d=bd<=br?0:Math.min(shapeDist(i,x,y)*k,bd-br),score=(bd<=br?-100:0)+d+bd*0.12;
  if(d<=0&&(!hit||score<hit.score))hit={i,score};
  if(d<=26&&usable(i)&&(!near||score<near.score))near={i,score,d};
 }
 if(hit&&(usable(hit.i)||!near||near.d>14))return hit.i;
 return near?near.i:-1;
}
{// one finger drags the map, two fingers pinch it, the mouse wheel zooms, and a still tap picks a territory
 const pts=new Map();let moved=false,start=null;
 const at=e=>{const R=svg.getBoundingClientRect();return[e.clientX-R.left,e.clientY-R.top];};
 svg.addEventListener('pointerdown',e=>{
  if(e.pointerType==='mouse'&&e.button!==0)return;
  if(!pts.size){moved=false;start=at(e);}
  pts.set(e.pointerId,at(e));if(pts.size>1)moved=true;
 });
 const move=e=>{
  const o=pts.get(e.pointerId);if(!o)return;const n=at(e);
  if(pts.size===1){
   if(!moved){if(Math.hypot(n[0]-start[0],n[1]-start[1])<(e.pointerType==='mouse'?5:10))return;moved=true;try{svg.setPointerCapture(e.pointerId);}catch(_){}}
   moveView(1,0,0,n[0]-o[0],n[1]-o[1]);
  }else{
   const q=[...pts].find(([id])=>id!==e.pointerId)[1],d0=Math.hypot(o[0]-q[0],o[1]-q[1])||1,d1=Math.hypot(n[0]-q[0],n[1]-q[1])||1;
   const m0=[(o[0]+q[0])/2,(o[1]+q[1])/2],m1=[(n[0]+q[0])/2,(n[1]+q[1])/2];moveView(d1/d0,m0[0],m0[1],m1[0]-m0[0],m1[1]-m0[1]);
  }
  pts.set(e.pointerId,n);
 };
 const up=e=>{if(!pts.delete(e.pointerId))return;if(!pts.size&&moved&&!VIEW.home){const h=homeView(VIEW.W,VIEW.H);if(VIEW.s<=h.s*1.04&&Math.hypot(VIEW.x-h.x,VIEW.y-h.y)*VIEW.s<30)resetView();}};
 window.addEventListener('pointermove',move);window.addEventListener('pointerup',up);window.addEventListener('pointercancel',up);
 svg.addEventListener('wheel',e=>{e.preventDefault();const[x,y]=at(e);moveView(Math.exp(-Math.max(-120,Math.min(120,e.deltaY))*0.0025),x,y,0,0);},{passive:false});
 svg.addEventListener('click',e=>{if(moved){moved=false;return;}if(!ctx||phase==='setup')return;const i=pickTerr(e.clientX,e.clientY);if(i>=0)tap(i);});
 for(const ev of['gesturestart','gesturechange'])document.addEventListener(ev,e=>e.preventDefault(),{passive:false});// iPhone: no zooming of the whole page
}
window.addEventListener('resize',fitMap);
 const B_DOCK=document.querySelector('.dock');
 function btn(label,fn,cls,dis){const b=document.createElement('button');b.className='btn'+(cls?' '+cls:'');b.textContent=label;b.onclick=fn;if(dis)b.disabled=true;return b;}
 function tgtOK(){return phase==='attack'&&!paused&&ctx&&S&&HUMAN>=0&&isSeatHuman(HUMAN)&&sel>=0&&tgt>=0&&S.o[sel]===HUMAN&&S.t[sel]>=2&&S.o[tgt]>=0&&S.o[tgt]!==HUMAN&&ctx.adj[sel].includes(tgt);}
 function pct(p){return p>=1-1e-9?'100%':p<=0?'0%':p>0.995?'>99%':p<0.005?'<1%':Math.round(p*100)+'%';}
 function odds(){
  const maxA=S.t[sel]-1;
  const a=adjust&&adjust.kind==='blitz'&&adjust.from===sel&&adjust.to===tgt?Math.max(1,Math.min(maxA,adjust.val)):maxA;
  const d=S.t[tgt],cap=isCap(tgt),b=bbBattle(a,d,cap);
  let ea=0,ed=0;for(let i=1;i<=a;i++)ea+=i*b.w[i];for(let j=1;j<=d;j++)ed+=j*b.l[j];
  const lose=1-b.p;
  return{a,maxA,d,p:b.p,left:b.p>0?Math.max(1,Math.round(ea/b.p)):0,def:lose>0.005&&b.p<0.995?Math.max(1,Math.round(ed/lose)):0,dice:trueP(a,d,cap)};
 }
 function showOdds(){
  const O=$('odds'),ok=tgtOK();O.hidden=!ok&&!showBonus;O.classList.toggle('ghost',!ok);
  if(!ok){O.innerHTML='';O.removeAttribute('aria-label');return;}
  const q=odds();
  const sub1=q.a<q.maxA?(q.left?q.a+'/'+q.maxA+' · ~'+q.left+' left':q.a+'/'+q.maxA+' atk'):(q.left?'~'+q.left+' left':'');
  O.innerHTML='<b>'+esc(pct(q.p))+'</b><span class="osub">'+(sub1?'<span>'+esc(sub1)+'</span>':'')+'<span>true '+esc(pct(q.dice))+'</span></span>';
 }

function drawPortals(pt){
 if(!portalLinkGroup)return;
 portalLinkGroup.innerHTML='';
 const u=MAP==='sw'?1:2.6;
 const active=!!(pt&&pt.mode!=='off'&&pt.nodes&&pt.nodes.length);
 const pSet=new Set(active?pt.nodes:[]);
 KEYS.forEach((k,i)=>{
  const pr=portalRings[i];if(!pr)return;
  if(!pSet.has(i)){pr.style.display='none';return;}
  pr.style.display='';
  pr.setAttribute('r',(17.5)*u);
  pr.setAttribute('stroke-width',(2.6)*u);
  pr.style.stroke=pt.open?'var(--portal-open)':'var(--portal-closed)';
  if(pt.open)pr.removeAttribute('stroke-dasharray');
  else pr.setAttribute('stroke-dasharray',(4*u)+' '+(3*u));
 });
 if(active&&pt.open&&pt.nodes.length>=2){
  for(let a=0;a<pt.nodes.length;a++){
   for(let b=a+1;b<pt.nodes.length;b++){
    const [x1,y1]=N[KEYS[pt.nodes[a]]],[x2,y2]=N[KEYS[pt.nodes[b]]];
    const l=el('line',{x1,y1,x2,y2,'stroke-width':1.5*u,'stroke-dasharray':(6*u)+' '+(6*u)});
    l.style.stroke='var(--portal-open)';l.style.opacity='0.28';
    portalLinkGroup.appendChild(l);
   }
  }
 }
}

function showTags(D,rNow,pt){
 const domT=$('domTag'),portT=$('portalTag'),capT=$('capTag');
 if(domT){
  domT.hidden=!(MODE==='dom70'&&ctx&&phase!=='setup');
  if(!domT.hidden){
   let best=0;for(let p=0;p<NPL;p++)best=Math.max(best,count(p,D)[0]);
   domT.textContent='70%: '+best+' / '+TARGET70;
   domT.dataset.st=best>=TARGET70-4?'hot':'';
  }
 }
 if(portT){
  portT.hidden=!(pt&&pt.mode!=='off'&&ctx&&phase!=='setup');
  if(!portT.hidden){
   portT.textContent=pt.open?'Portals: Open ('+pt.nodes.length+')':'Portals: Closed (R'+(rNow+1)+')';
   portT.dataset.st=pt.open?'open':'closed';
  }
 }
 if(capT){
  capT.hidden=!(CAPS&&ctx&&phase!=='setup');
  if(!capT.hidden){
   const st=rNow>=3?'live':rNow===2?'soon':'off';
   capT.dataset.st=st;
   capT.innerHTML='<svg viewBox="-14 -16 28 27" aria-hidden="true"><polygon points="'+CAP_PTS+'"/></svg><span>'+(st==='live'?'Caps Live':st==='soon'?'Live R4':'After R3')+'</span>';
  }
 }
}

function showStrip(on){
 const X=$('rpBox');if(!X)return;X.hidden=!on;if(!on)return;
 const n=REPLAY.length,f=n<2?0:fi/(n-1),T=$('rpStrip');
 $('rpCur').style.left='calc(12px + (100% - 24px) * '+f.toFixed(5)+')';
 T.setAttribute('aria-valuemin',1);T.setAttribute('aria-valuemax',n);T.setAttribute('aria-valuenow',fi+1);
 $('rpPlay').textContent=RPPLAY?'Pause':'Play';
 $('rpPrev').disabled=$('rpPrevT').disabled=fi<=0;$('rpNext').disabled=$('rpNextT').disabled=fi>=n-1;
}

function render(){
 if(tgt>=0&&!tgtOK())tgt=-1;
 const D=frames&&fi>=0&&fi<frames.length?frames[fi]:S;
 const RP=phase==='replay',rNow=RP&&D?D.r:ROUND,drafting=phase==='draft'||(RP&&D&&D.ph==='draft');
 const showHl=frames&&fi>=0&&fi<frames.length?frames[fi].hl:hl;
 const ptNow=RP&&D&&D.pt?D.pt:portals;

 KEYS.forEach((k,i)=>{
  const g=shapes[i],c=circ[i],t=ctext[i];
  const live=ctx?liveSet.has(i):true;
  if(capPoly[i])capPoly[i].style.display='none';
  labels[i].style.opacity=live?1:0.45;labels[i].style.display=showNames?'':'none';
  if(flakes[i])flakes[i].style.display=live?'none':'';
  const sc=showBonus?colOf(contOf(i)):(MAP==='sw'?'var(--line)':'var(--ink)');
  g.style.stroke=sc;g.setAttribute('stroke-width',MAP==='sw'?(showBonus?1.8:0.6):(showBonus?6:2.5));
  if(!live){g.style.fill='var(--blizz)';g.style.fillOpacity=1;g.setAttribute('stroke-dasharray','2 2');c.setAttribute('r',0);t.textContent='';return;}
  g.removeAttribute('stroke-dasharray');
  const o=ctx&&D?D.o[i]:-1;
  if(o<0){g.style.fill='var(--land)';g.style.fillOpacity=1;c.setAttribute('r',0);t.textContent='';return;}
  const pi=PINFO(o);
  g.style.fill=pi.fill;g.style.fillOpacity=0.82;
  const n=drafting?1:D.t[i];
  c.setAttribute('r',(n>=100?17:n>=10?14.5:12)*(MAP==='sw'?1:2.6));
  c.style.fill=pi.circ;t.style.fill='#fff';t.textContent=n;
  let ring='var(--surface)',rw=1.2;
  if(i===sel){ring='var(--gold)';rw=3;}
  else if(phase==='attack'&&i===tgt&&sel>=0){ring='var(--gold)';rw=3;}
  else if(phase==='attack'&&sel>=0&&o!==HUMAN&&ctx.adj[sel].includes(i)){ring='var(--ink)';rw=2.3;}
  else if(phase==='fortify'&&!fortified&&sel>=0&&o===HUMAN&&i!==sel&&FFA.connectedN(S,sel,i,HUMAN,ctx)){ring='var(--ink)';rw=2.3;}
  c.style.stroke=ring;c.setAttribute('stroke-width',rw*(MAP==='sw'?1:2.6));
  if(capPoly[i]&&CAPS&&ctx&&CAPOF.includes(i)){
   const P=capPoly[i],[x,y]=N[KEYS[i]],scl=(n>=100?1.25:n>=10?1.08:0.95)*(MAP==='sw'?1:2.6);
   P.style.display='';P.style.fill=pi.circ;P.style.stroke=ring;P.setAttribute('stroke-width',rw*(MAP==='sw'?1:2.6)/scl);
   P.setAttribute('transform','translate('+x+','+y+') scale('+scl+')');c.setAttribute('r',0);
  }
 });
 for(const[a,b,l]of edges)l.style.opacity=(ctx&&(!liveSet.has(a)||!liveSet.has(b)))?0.15:1;
 drawPortals(ctx&&phase!=='setup'?ptNow:null);
 drawHl(showHl,D);

 // Action dock & status
 let ph='',m='';const bar=document.createElement('div');
 $('setup').hidden=phase!=='setup';
 if(phase==='setup'){
  const nH=SEATS.slice(0,+$('optPlayers').value).filter(s=>s==='you').length;
  ph='New FFA game';
  m=nH===0?'Watch mode: all '+$('optPlayers').value+' seats are bots. Pick any bots per color, then start.':'Pick who plays each color, adjust settings if needed, then start.';
  bar.appendChild(btn('Battle diary',openDiary));
  bar.appendChild(btn('Start game',newGame,'primary'));
 }else if(phase==='draft'){
  const p=ORDER[pickerIdx];
  ph='Territory draft';m=(isSeatHuman(p)?PNAME(p)+': pick a territory. ':PNAME(p)+' is picking. ')+free.size+' left.';
 }else if(phase==='place'){
  ph=PNAME(HUMAN)+': place troops';m=pool>0?pool+' to place.':'';
  bar.appendChild(btn('Reset',resetPool));
  bar.appendChild(btn('Confirm placement',()=>{sel=-1;adjust=null;confirmPlace();},'primary',pool>0));
 }else if(phase==='deploy'||phase==='middeploy'){
  const must=hands[HUMAN]&&hands[HUMAN].length>=5;
  ph=phase==='middeploy'?PNAME(HUMAN)+': trade & deploy':PNAME(HUMAN)+': deploy';
  m=must?'5+ cards: trade a set first.':(pool>0?pool+' to deploy.':'Ready to attack.');
  bar.appendChild(btn('Reset',resetPool));
  bar.appendChild(btn(phase==='middeploy'?'Resume attacking':'Start attacking',()=>{
   snap('starting your attacks');logDeploy();phase='attack';sel=-1;adjust=null;render();
  },'primary',pool>0||must));
  }else if(phase==='attack'){
   ph=PNAME(HUMAN)+': attack';
   m=tgtOK()?'Tap '+NAME(tgt)+' again or press Blitz (use slider to limit troops risked), or Roll for one roll.':(sel>=0?'Pick an adjacent (or open-portal) enemy territory.':'Pick a stack of 2+ to attack from.');
   if(tgtOK()){const f=sel,t=tgt,lim=adjust&&adjust.kind==='blitz'&&adjust.from===f&&adjust.to===t?adjust.val:(S.t[f]-1);bar.appendChild(btn('Roll',()=>rollOnce(f,t)));bar.appendChild(btn(lim<S.t[f]-1?'Blitz ('+lim+')':'Blitz',()=>doAttack(f,t,lim)));}
   bar.appendChild(btn('Done attacking',()=>{snap('ending your attacks');settleCapture();tgt=-1;fortBase=Int16Array.from(S.t);phase='fortify';sel=-1;adjust=null;hl=null;render();},'primary'));
 }else if(phase==='fortify'){
  ph=PNAME(HUMAN)+': fortify';m=fortified?'Adjust troops or end turn.':'Optionally move one stack between connected territories.';
  bar.appendChild(btn('Reset',()=>{if(fortified&&fortBase){S.t=Int16Array.from(fortBase);say(HUMAN,PNAME(HUMAN)+' resets fortify.');}fortified=false;fortMv=null;hl=null;sel=-1;adjust=null;render();}));
  bar.appendChild(btn('End turn',endTurn,'primary'));
 }else if(phase==='capital'){
  const p=ORDER[capIdx];
  ph='Choose capitals';m=isSeatHuman(p)?PNAME(p)+': tap one of your territories to make it your capital.':PNAME(p)+' is choosing a capital…';
 }else if(phase==='bot'){
  ph=PNAME(FRAME_P)+'’s turn';m=fi<0?'Thinking…':(frames&&frames[fi]?frames[fi].msg:'');
  bar.appendChild(speedSeg());
 }else if(RP){
  ph=D.tn<0?'Setup':D.ph==='over'?'End of game':'Round '+(D.r+1)+' · Turn '+(D.tn+1);
  m=D.msg||'';bar.appendChild(btn('Exit',exitReplay));
 }else if(phase==='over'){
  ph='Game over';
  const howTxt=winHow==='dom70'?' (70% Domination)':winHow==='capitals'?' (Capitals)':'';
  m=PNAME(winner)+' wins'+howTxt+' on Round '+(ROUND+1)+'.';
  const st=document.createElement('div');st.className='stack';
  st.appendChild(btn('Watch replay',startReplay));
  st.appendChild(btn('Restart game',newGame));
  st.appendChild(btn('New game',quitGame,'primary'));
  bar.appendChild(st);
 }

 if(watchingAll()&&['draft','place','capital','bot'].includes(phase)){
  if(!bar.querySelector('.spd'))bar.appendChild(speedSeg());
  bar.appendChild(btn('Restart',()=>{stopPlay();newGame();}));
 }
 if(['draft','place','deploy','middeploy','attack','fortify'].includes(phase)&&hist.length)bar.appendChild(btn('Undo',undo));
 if(paused){bar.innerHTML='';m='Paused.';bar.appendChild(btn('Resume',()=>setPause(false),'primary'));}

 {const B=$('bar'),same=paused?'':watchingAll()&&phase==='bot'?'watch':phase==='bot'?'bot':RP?'replay':'';
  if(!same||B.dataset.same!==same){B.replaceChildren(...bar.childNodes);B.dataset.same=same;}}

 B_DOCK.classList.toggle('play',!!ctx&&!['setup','over','replay'].includes(phase));
 B_DOCK.classList.toggle('rp',RP);showStrip(RP);$('logBtn').hidden=RP;
 showOdds();
 $('phase').textContent=ph;$('msg').textContent=m;$('msg').hidden=!m;

 const BN=$('banner');
 if(phase==='over'&&winner>=0){
  BN.hidden=false;BN.textContent=isSeatHuman(winner)?'Victory!':PNAME(winner)+' Wins!';
  BN.className='banner '+PINFO(winner).cls+(BN.textContent.length>16?' long':'');
 }else BN.hidden=true;

 // Cards button & tray
 const vh=viewHuman();
 const CB=$('cardsBtn');
 if(ctx&&S&&vh>=0&&!['setup','draft','replay'].includes(phase)){
  CB.hidden=false;CB.textContent=hands[vh].length;
  CB.setAttribute('aria-label','Your cards: '+hands[vh].length);
  CB.setAttribute('aria-pressed',cardsOpen);
  CB.classList.toggle('ready',!!FFA.bestSet(hands[vh],S,vh,CARDS,S.k));
 }else CB.hidden=true;

 {const AB=$('autoBtn');AB.hidden=!(ctx&&anyHuman()&&!['setup','over','replay'].includes(phase));AB.setAttribute('aria-pressed',autoBlitz);}

 const LG=$('legend');
 if(showBonus){LG.hidden=false;const B=MAP==='sw'?SW_BONUS:BIG[MAP].bonus;LG.innerHTML=Object.keys(B).map(c=>'<span><i style="border-color:'+colOf(c)+'"></i>'+c+' +'+B[c]+'</span>').join('');}
 else LG.hidden=true;

 const CP=$('cards');
 if(ctx&&S&&vh>=0&&!['setup','draft','replay'].includes(phase)&&(cardsOpen||((phase==='deploy'||phase==='middeploy')&&vh===HUMAN&&hands[vh].length>=5))){
  CP.hidden=false;
  const canTrade=(phase==='deploy'||phase==='middeploy')&&vh===HUMAN;
  const sel3=pickCards.map(i=>hands[vh][i]).filter(Boolean);
  const valid=FFA.isSet(sel3);
  const tradeValNow=valid?FFA.setValue(sel3,CARDS,S.k):(CARDS==='fixed'?'4/6/8/10':FFA.setValue([{s:0},{s:1},{s:2}],CARDS,S.k));
  let html='<div class="cardsrow"><span><b>'+esc(PNAME(vh))+' cards</b> '+hands[vh].length+'</span><span><b>Cards mode</b> '+(CARDS==='fixed'?'Fixed (4/6/8/10)':CARDS==='expo'?'Expo ('+tradeValNow+')':'Prog ('+tradeValNow+')')+'</span></div>';
  html+='<div class="hand">'+(hands[vh].length?hands[vh].map((c,i)=>'<button class="card" data-i="'+i+'" aria-pressed="'+pickCards.includes(i)+'"'+(canTrade?'':' disabled')+'><span class="sym">'+SYM[c.s]+'</span><span class="ter">'+(c.t>=0?NAME(c.t)+(S.o[c.t]===vh?', +2':''):'Any set')+'</span></button>').join(''):'<span class="muted">No cards yet. Capture a territory to earn one.</span>')+'</div>';
  if(canTrade&&hands[vh].length>=3)html+='<div class="bar"><button class="btn'+(valid?' primary':'')+'" id="tradeBtn"'+(valid?'':' disabled')+'>'+(valid?'Trade in for '+tradeValNow+' troops':'Select 3 cards that make a set')+'</button></div>';
  CP.innerHTML=html;
  CP.querySelectorAll('.card').forEach(b=>b.onclick=()=>{const i=+b.dataset.i;pickCards=pickCards.includes(i)?pickCards.filter(x=>x!==i):pickCards.concat(i).slice(-3);render();});
  const tb=$('tradeBtn');
  if(tb)tb.onclick=()=>{
   snap('your card trade');const r=doTrade(vh,pickCards.slice());pool+=r.v;
   say(vh,PNAME(vh)+' trades '+r.cs.map(c=>c.s===3?'Wild':SYM[c.s]).join(', ')+' for '+r.v+' troops'+(r.spot>=0?' (+2 on '+NAME(r.spot)+')':'')+'.');
   pickCards=FFA.bestSet(hands[vh],S,vh,CARDS,S.k)||[];
   if(hands[vh].length<5)cardsOpen=false;
   render();
  };
 }else CP.hidden=true;

 const liveGame=!!ctx&&!['setup','over','replay'].includes(phase);
 $('inGame').hidden=!liveGame;$('postGame').hidden=phase!=='over'&&!RP;$('pauseBtn').hidden=!liveGame;$('tbar').hidden=!(liveGame&&turnMs);

 // a phone held sideways has no spare height, so the slider goes in the bottom bar instead of over the map
 const A=$('adjust'),low=window.innerWidth>window.innerHeight&&window.innerHeight<=520,home=low?B_DOCK:svg.parentNode;
 if(A.parentNode!==home){if(low)home.insertBefore(A,$('bar'));else home.appendChild(A);}
 if(adjust&&adjust.kind==='blitz'&&!tgtOK())adjust=null;
 if(adjust&&['attack','fortify','place','deploy','middeploy'].includes(phase)){
  A.hidden=false;const r=$('adjRange');r.min=adjust.min;r.max=adjust.max;
  const v=adjust.kind==='deploy'?S.t[adjust.to]-baseT[adjust.to]:(adjust.kind==='blitz'?adjust.val:S.t[adjust.to]-adjust.baseTo);
  r.value=v;
  $('adjLabel').textContent=({deploy:phase==='place'?'Place on ':'Deploy on ',blitz:'Blitz ',capture:'Move into '}[adjust.kind]||'Move to ')+NAME(adjust.to)+': '+v+' of '+adjust.max;
  if(low){$('msg').hidden=false;$('msg').textContent=$('adjLabel').textContent;}
 }else A.hidden=true;

 // Player tiles in turn order: a row along the top on an upright screen, a column down the right otherwise. Tap one for more.
 if(ctx&&phase!=='setup'){
  const act=phase==='draft'?ORDER[pickerIdx]:phase==='capital'?ORDER[capIdx]:['place','deploy','middeploy','attack','fortify'].includes(phase)?HUMAN:phase==='bot'?FRAME_P:(RP&&D?D.p:-1);
  const actPos=orderPos(act);
  const icoTr='<svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="2.6" r="1.9"/><path d="M2.6 11c.2-2.7 1.5-4.3 3.4-4.3s3.2 1.6 3.4 4.3z"/></svg>';
  const icoTe='<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1a3.4 3.4 0 0 0-3.4 3.4C2.6 7 6 11 6 11s3.4-4 3.4-6.6A3.4 3.4 0 0 0 6 1zm0 4.7a1.3 1.3 0 1 1 0-2.6 1.3 1.3 0 0 1 0 2.6z"/></svg>';
  let html='',pop=null;svg.parentNode.classList.toggle('strip',window.innerWidth<window.innerHeight);
  for(let idx=0;idx<NPL;idx++){
   const p=ORDER[idx],pi=PINFO(p),c=count(p,D),dead=!drafting&&c[0]===0;
   const cardsN=RP&&D&&D.h?D.h[p]:(hands[p]?hands[p].length:0);
   const incNow=dead||drafting?0:FFA.incomeN(D,p,ctx,CAPSET)+(rNow===0&&idx>actPos?FFA.turnOrderBonus(NPL,idx):0);
   const rankIdx=elimOrder.indexOf(p);
   const isYou=isSeatHuman(p);
   const tagTxt=isYou?'YOU':botShort(SEATS[p]);
   const canAlly=ALLIES_ON&&vh>=0&&p!==vh&&!dead&&liveGame;
   const allied=canAlly&&FFA.isAllied(alliances,vh,p);
   const emObj=lastEmote[p]&&(rNow-lastEmote[p].round)<=1?lastEmote[p]:null;
   html+='<div class="pl '+pi.cls+(act===p&&!dead?' active':'')+(dead?' dead':'')+(isYou?' isyou':'')+'" data-p="'+p+'" role="button" aria-label="'+esc((idx+1)+'. '+PNAME(p)+(dead?', out':', '+c[1]+' troops, '+c[0]+' territories, '+cardsN+' cards, plus '+incNow+' a turn')+(allied?', allied':''))+'">'
    +'<span class="phead"><b>'+(idx+1)+'</b><span>'+esc(tagTxt)+'</span>'+(allied?'<i>✓</i>':'')+(emObj?'<em class="pemo" title="'+esc(emObj.label)+'">'+emObj.ico+'</em>':'')+'</span>'
    +(dead?'<span class="pdead">'+(rankIdx>=0?'Out #'+(NPL-rankIdx):'Out')+'</span>'
     :'<span class="pnum"><span class="ptr">'+icoTr+c[1]+'</span><span class="pte">'+icoTe+c[0]+'</span></span>'
      +(drafting?'':'<span class="pnum sub"><span class="mc">'+cardsN+'</span><span>+'+incNow+'</span></span>'))
    +'</div>';
   if(plOpen===p)pop={p,idx,c,cardsN,incNow,dead,canAlly,allied};
  }
  $('score').innerHTML=html;
  const PP=$('plPop');PP.hidden=!pop;
  if(pop){
   PP.className='plpop '+PINFO(pop.p).cls;
   let popHtml='<b>'+esc((pop.idx+1)+'. '+PNAME(pop.p))+'</b><span>'+(pop.dead?'Out of the game':pop.c[1]+' troops, '+pop.c[0]+' territories<br>'+pop.cardsN+(pop.cardsN===1?' card':' cards')+', +'+pop.incNow+' a turn')+'</span>';
   if(pop.canAlly)popHtml+='<button class="btn" id="allyBtn">'+(pop.allied?'End alliance':'Ally')+'</button>';
   if(vh>=0&&!pop.dead&&liveGame&&pop.p!==vh&&ledger){
    const eb=x=>'<button type="button" data-em="'+x+'" title="'+EMOTE_META[x].label+'">'+EMOTE_META[x].ico+'</button>';
    const dots=(ph,txt)=>{const o=ORDER.filter(q=>q!==vh&&q!==pop.p&&FFA.isAlive(S,q,ctx));return o.length?'<div class="emto"><span>'+txt+'</span>'+o.map(q=>'<button type="button" class="edot p'+(PINFO(q).cls||'').replace(/\D/g,'')+'" data-x="'+q+'" data-k="'+ph+'" aria-label="'+txt+' '+esc(PINFO(q).name)+'"></button>').join('')+'</div>':'';};
    popHtml+='<div id="emBar"><div class="emrow">'+['fist_bump','thanks','well_played','frown','angry','furious','oops','surprise','really','cry','bored','cards','victory','good_luck','good_game'].map(eb).join('')+'</div>'
     +(pop.allied?'<div class="emally"><small>🔒 Only '+esc(PINFO(pop.p).name)+' sees these</small><div class="emrow">'+['heart','thumbs_up','thumbs_down','attack_me','sorry'].map(eb).join('')+'</div>'
      +dots('attack_target','🎯 Attack')+dots('together','🎯👍👎 Together?')+'<div class="emrow"><button type="button" class="emph" data-ph="break_back">'+phIco('break_back')+' Sorry, break mine back</button></div></div>'
      :pop.canAlly?'<small class="emhint">Ally to send private messages</small>':'')+'</div>';
   }
   const SR={seer7:window.SEER7,seer8:window.SEER8,seer9:window.SEER9,seer10:window.SEER10}[SEATS[pop.p]];
   if(SR&&ctx){
    const ws=SR.getWorldSnapshot(ctx,pop.p);
    if(ws&&ws.snap){
     const sn=ws.snap;
     let metaTxt=(sn.chosenReason||'opening');
     if(sn.coal&&sn.coal.target>=0&&sn.coal.mode!=='NONE')metaTxt+=' · '+sn.coal.mode+'→'+PNAME(sn.coal.target).split(' ')[0];
     if(sn.siege>=0)metaTxt+=' · free rider: '+PNAME(sn.siege).split(' ')[0];
     if(sn.urge>0.4)metaTxt+=' · time to act';
     if(sn.goal>=0)metaTxt+=' · wants out: '+PNAME(sn.goal).split(' ')[0];
     if(sn.deals&&sn.deals.length)metaTxt+=' · bonus deal: '+sn.deals.map(q=>PNAME(q).split(' ')[0]).join(', ');
     if(sn.road&&sn.road.length)metaTxt+=' · leaving a way out for '+PNAME(sn.road[0].q).split(' ')[0];
     if(sn.short>0.3)metaTxt+=' · wants a bonus';
     if(sn.lost&&Object.keys(sn.lost).length)metaTxt+=' · wants one back';
     if(sn.impatience>0.05)metaTxt+=' · '+(sn.siege===undefined?'imp':'bored')+' '+Math.round(sn.impatience*100)+'%';
     let rows='';
     for(let q=0;q<NPL;q++){
      if(q===pop.p||count(q,D)[0]===0)continue;
      const gw=sn.goodwill[q]||0,sv=sn.savvy[q]||0.5,el=sn.escLevel[q]||0;
      const gwCls=gw>=0.12?'gw-pos':(gw<=-0.12?'gw-neg':'');
      rows+='<tr><td>'+esc(PNAME(q).split(' ')[0])+'</td><td class="'+gwCls+'">'+(gw>=0?'+':'')+gw.toFixed(2)+'</td><td>'+Math.round(sv*100)+'%</td><td>'+(el?'<span class="esc-b">L'+el+'</span>':'—')+'</td></tr>';
     }
     popHtml+='<div class="s7read"><div class="s7meta">'+esc(metaTxt)+'</div><table><thead><tr><th>Seat</th><th>GW</th><th>Savvy</th><th>Esc</th></tr></thead><tbody>'+rows+'</tbody></table></div>';
    }
   }
   PP.innerHTML=popHtml;
   const tile=$('score').children[pop.idx],st=svg.parentNode,strip=st.classList.contains('strip'),SC=$('score');
   if(strip){PP.style.top=(SC.offsetTop+SC.offsetHeight+6)+'px';PP.style.left=Math.max(6,Math.min(st.clientWidth-PP.offsetWidth-6,SC.offsetLeft+tile.offsetLeft+tile.offsetWidth/2-PP.offsetWidth/2))+'px';}
   else{PP.style.left=Math.max(6,SC.offsetLeft-PP.offsetWidth-8)+'px';PP.style.top=Math.max(6,Math.min(st.clientHeight-PP.offsetHeight-6,SC.offsetTop+tile.offsetTop))+'px';}
   const ab=$('allyBtn');
   if(ab)ab.onclick=()=>{const q=pop.p,on=!FFA.isAllied(alliances,vh,q);FFA.setAllied(alliances,vh,q,on);
    if(ledger)FFA.emitEmote(ledger,ROUND,vh,q,on?'alliance_accept':'alliance_break',q);
    say(vh,on?PNAME(vh)+' formed an alliance with '+PNAME(q)+'.':PNAME(vh)+' ended alliance with '+PNAME(q)+'.');plOpen=-1;render();};
   const eb=$('emBar');
   if(eb)eb.onclick=ev=>{const pb=ev.target.closest('button[data-ph],button[data-x]');
    if(pb){const k=pb.dataset.ph||pb.dataset.k,e=FFA.emitPhrase(ledger,ROUND,vh,pop.p,k,pb.dataset.x?+pb.dataset.x:pop.p);if(e){setTimeout(()=>popEmote(e),0);lastEmote[vh]={ico:EMOTE_META[e.type].ico,label:EMOTE_META[e.type].label,round:ROUND};say(vh,fmtEmote(e));}plOpen=-1;render();return;}
    const btn=ev.target.closest('button[data-em]');if(!btn)return;
    const typ=btn.dataset.em,q=pop.p;
    const toSeat=['cards','oops','surprise','bored','victory'].includes(typ)?-1:q;
    const tgtSeat=(typ==='attack_me')?vh:q;
    FFA.emitEmote(ledger,ROUND,vh,toSeat,typ,tgtSeat);setTimeout(()=>popEmote({from:vh,to:toSeat,type:typ,target:tgtSeat}),0);
    const m=EMOTE_META[typ];if(m)lastEmote[vh]={ico:m.ico,label:m.label,round:ROUND};
    say(vh,fmtEmote({from:vh,to:toSeat,type:typ,target:tgtSeat}));plOpen=-1;render();};
  }
 }else{$('score').innerHTML='';$('plPop').hidden=true;plOpen=-1;}

 const rb=$('roundBox');if(rb){rb.hidden=!(ctx&&phase!=='setup');$('roundN').textContent=rNow+1;}
 showTags(D,rNow,ptNow);
 const cc=$('capCall');if(cc)cc.hidden=!(phase==='capital'&&isSeatHuman(ORDER[capIdx])&&CAPOF[ORDER[capIdx]]<0);

 $('lossLine').textContent=lossText();
 const L=$('log');L.innerHTML='';
 for(let k=log.length-1;k>=Math.max(0,log.length-100);k--){
  const e=log[k],li=document.createElement('li');
  if(e.turn){li.className='turn';li.textContent=e.turn;}
  else{
   if(e.who>=0&&e.who<NPL){const d=document.createElement('span');d.className='dot';d.style.background=PINFO(e.who).ink;li.appendChild(d);}
   const sp=document.createElement('span');sp.textContent=e.text;li.appendChild(sp);
  }
  L.appendChild(li);
 }
 if(!log.length){const li=document.createElement('li');li.className='muted';li.textContent='Moves from all players will appear here.';L.appendChild(li);}
 fitMap();
}

// ----- Controls, Per-Seat Roster, Presets & Preferences -----
const PREF_KEY='sandboxPrefsFfa1';
const PREF_SEL=['Preset','Map','Players','Order','Mode','Cards','Portals','Deal','Blizz','Allies','Timer','Seat0','Seat1','Seat2','Seat3','Seat4','Seat5'];
let theme='auto';
function loadPrefs(){try{const p=JSON.parse((localStorage.getItem(PREF_KEY)||'{}').replace(/"seer3dip"/g,'"seer4"'));return p&&typeof p==='object'?p:{};}catch(e){return{};}}
function savePrefs(){try{const p={autoBlitz,names:showNames,bonuses:showBonus,theme,speed:botSpeed};for(const k of PREF_SEL)if($('opt'+k))p[k]=$('opt'+k).value;localStorage.setItem(PREF_KEY,JSON.stringify(p));}catch(e){}}
function pickOpt(id,v){const e=$(id);if(e&&v!=null&&[...e.options].some(o=>o.value===String(v)&&!o.disabled)){e.value=String(v);return true;}return false;}
function setTheme(t){theme=t==='dark'||t==='light'?t:'auto';if(theme==='auto')document.documentElement.removeAttribute('data-theme');else document.documentElement.setAttribute('data-theme',theme);const T=$('tTheme');if(T)T.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.t===theme));}

function fillSeatSelects(){
 const defSeats=BOOT_DEF.seats||['you','dad','mars','reaper','mpmix','ultimate'];
 // Group bots by tier for clean scanning across all 20 bots
 const groups=new Map();
 for(const b of BOT_LIST){
  const t=b.tier||'Bots';
  if(!groups.has(t))groups.set(t,[]);
  groups.get(t).push(b);
 }
 let optsHtml='<option value="you">You</option>';
 for(const[tier,list]of groups){
  optsHtml+='<optgroup label="'+esc(tier)+'">'+list.map(b=>'<option value="'+esc(b.key)+'">'+esc(b.name)+'</option>').join('')+'</optgroup>';
 }
 for(let i=0;i<6;i++){
  const selEl=$('optSeat'+i);if(!selEl)continue;
  const cur=selEl.value;
  selEl.innerHTML=optsHtml;
  if([...selEl.options].some(o=>o.value===cur))selEl.value=cur;
  else selEl.value=defSeats[i]||'basic';
 }
}
function syncSeatVisibility(){
 const n=+$('optPlayers').value;
 document.querySelectorAll('#seatGrid [data-slot]').forEach(el=>{el.hidden=(+el.dataset.slot)>=n;});
 for(let i=0;i<6;i++)if($('optSeat'+i))SEATS[i]=$('optSeat'+i).value;
}
function setAllSeats(mode){
 const defSeats=BOOT_DEF.seats||['you','dad','mars','reaper','mpmix','ultimate'];
 if(mode==='random'){
  // Sample 6 distinct active bots (excluding passive Neutral unless user picks it manually)
  const pool=shuffle(BOT_LIST.map(b=>b.key).filter(k=>k!=='neutral'));
  for(let i=0;i<6;i++){const selEl=$('optSeat'+i);if(selEl)selEl.value=pool[i%pool.length]||'basic';}
 }else if(mode==='bots'){
  // Turn any human slots into top bots while preserving any bots already chosen in other slots
  const fallbacks=['seer3','seer2','seer1','reaper','killbot','dad'];
  for(let i=0;i<6;i++){
   const selEl=$('optSeat'+i);if(!selEl)continue;
   if(selEl.value==='you')selEl.value=fallbacks.find(k=>k!==($('optSeat1')&&$('optSeat1').value))||'seer3';
  }
 }else{
  for(let i=0;i<6;i++){
   const selEl=$('optSeat'+i);if(!selEl)continue;
   if(i===0)selEl.value='you';
   else if(selEl.value==='you')selEl.value=defSeats[i]||'basic';
  }
 }
 syncSeatVisibility();savePrefs();syncSetupCode();if(phase==='setup')render();
}

// ----- Compact Setup Codes (encode / parse / paste / URL ?code=) -----
const CODE_PRESETS={
 wc8035:{preset:'wc26_classic',map:'cl',mode:'dom',cards:'fixed',portals:'off',deal:'auto',blizz:'0',allies:'on',timer:'60',order:'random'},
 wc26_classic:{preset:'wc26_classic',map:'cl',mode:'dom',cards:'fixed',portals:'off',deal:'auto',blizz:'0',allies:'on',timer:'60',order:'random'},
 wc13049:{preset:'wc26_s1_jv',map:'mi',mode:'dom70',cards:'fixed',portals:'unstable',deal:'auto',blizz:'0',allies:'on',timer:'60',order:'random'},
 wc26_s1_jv:{preset:'wc26_s1_jv',map:'mi',mode:'dom70',cards:'fixed',portals:'unstable',deal:'auto',blizz:'0',allies:'on',timer:'60',order:'random'}
};
const SEAT_ALIAS={human:'you',me:'you',commie:'communist',aihard:'yura',smgexp:'smg',turtle:'shaft',master:'master',ultimate:'ultimate'};

function showCodeMsg(text,isErr){
 const el=$('codeMsg');if(!el)return;
 if(!text){el.hidden=true;el.textContent='';el.className='codemsg';return;}
 el.hidden=false;el.textContent=text;el.className='codemsg'+(isErr?' err':'');
}

function encodeSetupCode(){
 const m=$('optMap').value,n=+$('optPlayers').value,ord=$('optOrder').value;
 const md=$('optMode').value,cd=$('optCards').value,pt=$('optPortals').value;
 const dl=$('optDeal').value,bl=$('optBlizz').value,al=$('optAllies').value,tm=$('optTimer').value;
 const seats=[];for(let i=0;i<n;i++)seats.push($('optSeat'+i).value);
 const ordS=ord==='fixed'?'f':'r';
 let head='';
 if(m==='cl'&&md==='dom'&&cd==='fixed'&&pt==='off'&&dl==='auto'&&bl==='0'&&al==='on'&&tm==='60'){
  head=ord==='random'?'wc8035':'wc8035/f';
 }else if(m==='mi'&&md==='dom70'&&cd==='fixed'&&pt==='unstable'&&dl==='auto'&&bl==='0'&&al==='on'&&tm==='60'){
  head=ord==='random'?'wc13049':'wc13049/f';
 }else{
  const cdS=cd==='fixed'?'fix':cd;
  const ptS=pt==='unstable'?'uns':pt==='stable'?'stb':pt;
  head=[m,md,cdS,ptS,dl,bl,al,tm,ordS].join('/');
 }
 return head+':'+seats.join(',');
}

function syncSetupCode(){
 const inp=$('setupCode');
 if(inp&&document.activeElement!==inp)inp.value=encodeSetupCode();
}

async function applySetupCode(raw){
 let s=String(raw||'').trim();
 if(!s){showCodeMsg('Paste a setup code first.',true);return false;}
 // Allow pasting a full URL containing ?code=...
 const qm=s.match(/[?&]code=([^&#\s]+)/i);
 if(qm){try{s=decodeURIComponent(qm[1]).trim();}catch(e){s=qm[1].trim();}}
 s=s.replace(/\s+/g,'').toLowerCase().replace(/\bseer3dip\b/g,'seer4');// its old name
 const ci=s.indexOf(':');
 const head=ci>=0?s.slice(0,ci):s;
 const tail=ci>=0?s.slice(ci+1):'';

 // Parse settings part (optional if code starts with ':')
 const cfg={
  preset:'custom',
  map:$('optMap').value,mode:$('optMode').value,cards:$('optCards').value,
  portals:$('optPortals').value,deal:$('optDeal').value,blizz:$('optBlizz').value,
  allies:$('optAllies').value,timer:$('optTimer').value,order:$('optOrder').value
 };
 if(head){
  const tok=head.split('/').filter(Boolean);
  if(CODE_PRESETS[tok[0]]){
   Object.assign(cfg,CODE_PRESETS[tok[0]]);
   if(tok[1]){
    const t1=tok[1];
    if(t1==='f'||t1==='fixed')cfg.order='fixed';
    else if(t1==='r'||t1==='random')cfg.order='random';
    else if(t1==='off'||t1==='noally')cfg.allies='off';
    else{showCodeMsg('Unknown preset modifier "'+t1+'".',true);return false;}
   }
  }else{
   const mapNorm=tok[0];
   if(!MAP_META[mapNorm]){showCodeMsg('Unknown map "'+mapNorm+'".',true);return false;}
   cfg.map=mapNorm;
   const normCard=v=>({fix:'fixed',fixed:'fixed',prog:'prog',progressive:'prog',expo:'expo',exponential:'expo'}[v]);
   const normPort=v=>({off:'off',0:'off',uns:'unstable',unstable:'unstable',stb:'stable',stable:'stable'}[v]);
   const normDeal=v=>({auto:'auto',semi:'semi',draft:'draft',manual:'draft'}[v]);
   const normBliz=v=>({'0':'0',off:'0','1':'on',on:'on'}[v]);
   const normAlly=v=>({'1':'on',on:'on','0':'off',off:'off'}[v]);
   const normOrd=v=>({r:'random',random:'random',f:'fixed',fixed:'fixed'}[v]);
   if(tok[1]){if(!['dom','dom70','caps'].includes(tok[1])){showCodeMsg('Unknown mode "'+tok[1]+'".',true);return false;}cfg.mode=tok[1];}
   if(tok[2]){const v=normCard(tok[2]);if(!v){showCodeMsg('Unknown cards "'+tok[2]+'".',true);return false;}cfg.cards=v;}
   if(tok[3]){const v=normPort(tok[3]);if(!v){showCodeMsg('Unknown portals "'+tok[3]+'".',true);return false;}cfg.portals=v;}
   if(tok[4]){const v=normDeal(tok[4]);if(!v){showCodeMsg('Unknown placement "'+tok[4]+'".',true);return false;}cfg.deal=v;}
   if(tok[5]){const v=normBliz(tok[5]);if(!v){showCodeMsg('Unknown blizzards "'+tok[5]+'".',true);return false;}cfg.blizz=v;}
   if(tok[6]){const v=normAlly(tok[6]);if(!v){showCodeMsg('Unknown alliances "'+tok[6]+'".',true);return false;}cfg.allies=v;}
   if(tok[7]){if(!['60','90','off'].includes(tok[7])){showCodeMsg('Unknown timer "'+tok[7]+'".',true);return false;}cfg.timer=tok[7];}
   if(tok[8]){const v=normOrd(tok[8]);if(!v){showCodeMsg('Unknown turn order "'+tok[8]+'".',true);return false;}cfg.order=v;}
   // Auto-detect matching preset
   if(cfg.map==='cl'&&cfg.mode==='dom'&&cfg.cards==='fixed'&&cfg.portals==='off'&&cfg.deal==='auto'&&cfg.blizz==='0'&&cfg.allies==='on'&&cfg.timer==='60')cfg.preset='wc26_classic';
   else if(cfg.map==='mi'&&cfg.mode==='dom70'&&cfg.cards==='fixed'&&cfg.portals==='unstable'&&cfg.deal==='auto'&&cfg.blizz==='0'&&cfg.allies==='on'&&cfg.timer==='60')cfg.preset='wc26_s1_jv';
  }
 }

 // Parse seat controllers
 let parsedSeats=null;
 if(tail){
  const rawSeats=tail.split(',').filter(Boolean);
  if(rawSeats.length<2||rawSeats.length>6){showCodeMsg('Setup code needs 2–6 players (got '+rawSeats.length+').',true);return false;}
  parsedSeats=[];
  for(const rs of rawSeats){
   const k=SEAT_ALIAS[rs]||rs;
   if(k!=='you'&&!BOT_META[k]){showCodeMsg('Unknown player/bot "'+rs+'".',true);return false;}
   parsedSeats.push(k);
  }
 }

 // Apply settings to UI controls
 pickOpt('optPreset',cfg.preset);
 pickOpt('optMap',cfg.map);
 pickOpt('optMode',cfg.mode);
 pickOpt('optCards',cfg.cards);
 pickOpt('optPortals',cfg.portals);
 pickOpt('optDeal',cfg.deal);
 pickOpt('optBlizz',cfg.blizz);
 pickOpt('optAllies',cfg.allies);
 pickOpt('optTimer',cfg.timer);
 pickOpt('optOrder',cfg.order);
 if(parsedSeats){
  pickOpt('optPlayers',parsedSeats.length);
  for(let i=0;i<parsedSeats.length;i++)pickOpt('optSeat'+i,parsedSeats[i]);
 }
 syncSeatVisibility();
 savePrefs();
 const inp=$('setupCode');if(inp)inp.value=encodeSetupCode();
 try{await ensureMap(cfg.map);setMap(cfg.map);}catch(e){console.error(e);}
 if(phase==='setup')render();
 const nNow=+$('optPlayers').value;
 const whoTxt=SEATS.slice(0,nNow).map(k=>k==='you'?'You':botShort(k)).join(', ');
 showCodeMsg('Loaded '+(MAP_NAMES[cfg.map]||cfg.map)+' ('+nNow+'p): '+whoTxt+' — ready to start!',false);
 return true;
}

async function applyPreset(id){
 const pr=FFA.PRESETS[id];if(!pr)return;
 pickOpt('optMap',pr.map);pickOpt('optPlayers',pr.players);syncSeatVisibility();
 pickOpt('optMode',pr.mode);pickOpt('optCards',pr.cards);pickOpt('optPortals',pr.portals);
 pickOpt('optDeal',pr.deal);pickOpt('optBlizz',pr.blizz);pickOpt('optAllies',pr.alliances);
 pickOpt('optTimer',pr.timer);
 savePrefs();syncSetupCode();showCodeMsg('');
 if(phase==='setup'){try{await ensureMap(pr.map);setMap(pr.map);render();}catch(e){console.error(e);}}
}

$('optPreset').onchange=()=>{const v=$('optPreset').value;if(v!=='custom')applyPreset(v);else{savePrefs();syncSetupCode();}};
$('optMap').onchange=async()=>{
 $('optPreset').value='custom';const m=$('optMap').value;savePrefs();syncSetupCode();showCodeMsg('');
 if(phase==='setup'){try{await ensureMap(m);if($('optMap').value===m){setMap(m);render();}}catch(e){console.error(e);}}
};
$('optPlayers').onchange=()=>{$('optPreset').value='custom';syncSeatVisibility();savePrefs();syncSetupCode();showCodeMsg('');if(phase==='setup')render();};
for(const k of ['Order','Mode','Cards','Portals','Deal','Blizz','Allies','Timer'])$('opt'+k).onchange=()=>{$('optPreset').value='custom';savePrefs();syncSetupCode();showCodeMsg('');};
for(let i=0;i<6;i++)if($('optSeat'+i))$('optSeat'+i).onchange=()=>{syncSeatVisibility();savePrefs();syncSetupCode();showCodeMsg('');if(phase==='setup')render();};
if($('btnYouBots'))$('btnYouBots').onclick=()=>setAllSeats('you');
if($('btnAllBots'))$('btnAllBots').onclick=()=>setAllSeats('bots');
if($('btnRandBots'))$('btnRandBots').onclick=()=>setAllSeats('random');
if($('btnApplyCode'))$('btnApplyCode').onclick=()=>applySetupCode($('setupCode').value);
if($('setupCode')){
 $('setupCode').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();applySetupCode($('setupCode').value);}});
 $('setupCode').addEventListener('paste',()=>{setTimeout(()=>applySetupCode($('setupCode').value),0);});
}
if($('btnCopyCode'))$('btnCopyCode').onclick=async()=>{
 const code=encodeSetupCode();
 if($('setupCode'))$('setupCode').value=code;
 try{await navigator.clipboard.writeText(code);showCodeMsg('Copied: '+code,false);}
 catch(e){if($('setupCode')){$('setupCode').focus();$('setupCode').select();}showCodeMsg('Selected code — press Ctrl/Cmd+C to copy.',false);}
};

function togglePanel(id,btnId,force){const p=$(id),open=force!==undefined?force:p.hidden;p.hidden=!open;if(btnId)$(btnId).setAttribute('aria-expanded',open);}
$('menuBtn').onclick=()=>togglePanel('menu','menuBtn');
$('logBtn').onclick=()=>togglePanel('logPanel','logBtn');
$('logClose').onclick=()=>togglePanel('logPanel','logBtn',false);
$('quitBtn').onclick=()=>{togglePanel('menu','menuBtn',false);quitGame();};
$('restartBtn').onclick=()=>{togglePanel('menu','menuBtn',false);newGame();};
if($('tTheme'))$('tTheme').onclick=e=>{const b=e.target.closest('button');if(b){setTheme(b.dataset.t);savePrefs();}};
$('tNames').onclick=()=>{showNames=!showNames;$('tNames').setAttribute('aria-pressed',showNames);savePrefs();render();};
$('tBonus').onclick=()=>{showBonus=!showBonus;$('tBonus').setAttribute('aria-pressed',showBonus);savePrefs();render();};
$('autoBtn').onclick=()=>{autoBlitz=!autoBlitz;savePrefs();render();$('msg').hidden=false;$('msg').textContent=autoBlitz?'100% attacks blitz with one tap.':'100% attacks ask first, so you can roll or use the slider.';};
$('fitBtn').onclick=resetView;
$('score').addEventListener('click',e=>{const t=document.elementFromPoint(e.clientX,e.clientY),b=t&&t.closest('#score .pl');if(!b)return;const p=+b.dataset.p;plOpen=plOpen===p?-1:p;render();});
$('cardsBtn').onclick=()=>{cardsOpen=!cardsOpen;render();};

// Replay controls
if($('rpBox')){
 $('rpBtns').appendChild(speedSeg());
 $('rpPrevT').onclick=()=>replayTurn(-1);$('rpPrev').onclick=()=>replayStep(-1);
 $('rpPlay').onclick=replayToggle;$('rpNext').onclick=()=>replayStep(1);$('rpNextT').onclick=()=>replayTurn(1);
 const T=$('rpStrip');let drag=false,want=-1;
 const go=e=>{const r=$('rpSvg').getBoundingClientRect(),k=Math.round(Math.max(0,Math.min(1,(e.clientX-r.left)/Math.max(1,r.width)))*(REPLAY.length-1));if(want<0)requestAnimationFrame(()=>{const w=want;want=-1;if(phase==='replay'&&w!==fi)replayTo(w);});want=k;};
 T.addEventListener('pointerdown',e=>{if(phase!=='replay')return;drag=true;RPPLAY=false;stopReplayTimer();$('rpPlay').textContent='Play';try{T.setPointerCapture(e.pointerId);}catch(_){}go(e);});
 T.addEventListener('pointermove',e=>{if(drag)go(e);});
 for(const ev of['pointerup','pointercancel'])T.addEventListener(ev,()=>{drag=false;});
}
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'){
  if(!$('menu').hidden)togglePanel('menu','menuBtn',false);
  else if(!$('diaryPanel').hidden)togglePanel('diaryPanel',null,false);
  else if(!$('logPanel').hidden)togglePanel('logPanel','logBtn',false);
  else if(cardsOpen&&!(viewHuman()>=0&&hands[viewHuman()]&&hands[viewHuman()].length>=5)){cardsOpen=false;$('cards').hidden=true;$('cardsBtn').setAttribute('aria-pressed',false);}
  return;
 }
 if(phase!=='replay'||/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName))return;
 const fn={ArrowLeft:()=>replayStep(-1),ArrowRight:()=>replayStep(1),PageUp:()=>replayTurn(-1),PageDown:()=>replayTurn(1),Home:()=>replayTo(0),End:()=>replayTo(REPLAY.length-1)}[e.key];
 if(fn){e.preventDefault();fn();}
});

// Tap outside closes menu/diary/log
let mapMute=0;
const logCovers=()=>$('logPanel').offsetWidth>0.6*$('logPanel').parentNode.clientWidth;
document.addEventListener('pointerdown',e=>{
 const path=e.composedPath(),out=(...ids)=>!ids.some(i=>path.includes($(i)));let shut=false;
 if(!$('menu').hidden&&out('menu','menuBtn')){togglePanel('menu','menuBtn',false);shut=true;}
 if(!$('diaryPanel').hidden&&out('diaryPanel')){togglePanel('diaryPanel',null,false);shut=true;}
 if(!$('logPanel').hidden&&out('logPanel','logBtn')&&logCovers()){togglePanel('logPanel','logBtn',false);shut=true;}
 if(plOpen>=0&&out('score','plPop')){plOpen=-1;$('plPop').hidden=true;}
 if(shut)mapMute=performance.now()+600;
 if(cardsOpen&&!(viewHuman()>=0&&hands[viewHuman()]&&hands[viewHuman()].length>=5)&&out('cards','cardsBtn')){cardsOpen=false;$('cards').hidden=true;$('cardsBtn').setAttribute('aria-pressed',false);}
},true);
document.addEventListener('click',e=>{if(performance.now()<mapMute&&e.composedPath().includes(svg)){e.stopPropagation();e.preventDefault();}mapMute=0;},true);

// Troop slider
function setAdj(v){if(!adjust)return;v=Math.max(adjust.min,Math.min(adjust.max,Math.round(v)));applyAdjust(v);}
function adjCur(){return +$('adjRange').value;}
$('adjRange').addEventListener('input',e=>{if(adjust)applyAdjust(+e.target.value);});
(function(){const tr=$('adjTrack');let drag=false;const at=e=>{const r=$('adjRange').getBoundingClientRect(),th=15;const f=Math.max(0,Math.min(1,(e.clientX-r.left-th)/Math.max(1,r.width-2*th)));setAdj(adjust.min+f*(adjust.max-adjust.min));};
 tr.addEventListener('pointerdown',e=>{if(!adjust)return;drag=true;try{tr.setPointerCapture(e.pointerId);}catch(_){}at(e);e.preventDefault();});
 tr.addEventListener('pointermove',e=>{if(drag&&adjust)at(e);});
 for(const ev of['pointerup','pointercancel'])tr.addEventListener(ev,()=>{drag=false;});})();
$('adjMinus').onclick=()=>setAdj(adjCur()-1);$('adjPlus').onclick=()=>setAdj(adjCur()+1);
$('adjMin').onclick=()=>{if(!adjust)return;const a=adjust;setAdj(a.min);if(a.kind==='capture'&&phase==='attack'&&S.t[a.from]>=2){sel=a.from;render();}};
$('adjMax').onclick=()=>adjust&&setAdj(adjust.max);
$('adjHalf').onclick=()=>adjust&&setAdj(adjust.kind==='capture'?Math.round((adjust.max+1)/2):(adjust.min+adjust.max)/2);

// ----- Turn timer & pause -----
let turnMs=60000,tLeft=0,tLast=0,tRun=false,tWho=0,raf=0,paused=false,framePaused=false;
function startTurnTimer(who){
 if(!turnMs)return;tWho=who;tLeft=turnMs;tLast=performance.now();tRun=true;
 const R=$('ribbon');if(R){R.style.background=PINFO(who).fill;R.hidden=false;}tick();
}
function stopTurnTimer(){tRun=false;cancelAnimationFrame(raf);const R=$('ribbon');if(R)R.hidden=true;}
function tick(){
 if(!tRun||paused)return;const now=performance.now();tLeft=Math.max(0,tLeft-(now-tLast));tLast=now;
 const R=$('ribbon');if(R){R.hidden=false;R.style.width=((1-tLeft/turnMs)*100).toFixed(2)+'%';}
 if(tLeft<=0){
  stopTurnTimer();
  if(tWho===HUMAN&&isSeatHuman(HUMAN)){
   if(phase==='draft'&&free.size){const i=[...free][0];S.o[i]=HUMAN;S.t[i]=1;free.delete(i);say(HUMAN,'Time up: auto-picked '+NAME(i)+'.');pickerIdx=(pickerIdx+1)%NPL;draftStep();}
   else if(phase==='place'){if(pool>0){const own=ctx.live.filter(i=>S.o[i]===HUMAN);if(own.length){S.t[own[0]]+=pool;pool=0;}}confirmPlace();}
   else if(phase==='capital'&&CAPOF[HUMAN]<0){CAPOF[HUMAN]=FFA.basicCapPick(S,HUMAN,ctx);capIdx=(capIdx+1)%NPL;capStep();}
   else if(phase==='deploy'||phase==='middeploy'){if(pool>0){const own=ctx.live.filter(i=>S.o[i]===HUMAN);if(own.length){S.t[own[0]]+=pool;pool=0;}}endTurn();}
   else if(phase==='attack'||phase==='fortify')endTurn();
  }return;
 }
 raf=requestAnimationFrame(tick);
}
function setPause(on,silent){
 if(paused===on)return;paused=on;
 $('pauseBtn').setAttribute('aria-pressed',on);$('pauseBtn').textContent=on?'▶':'❚❚';$('veil').hidden=!on;
 if(on){cancelAnimationFrame(raf);}
 else{if(tRun){tLast=performance.now();tick();}if(framePaused){framePaused=false;stepFrame();}}
 if(!silent)render();
}
$('pauseBtn').onclick=()=>setPause(!paused);

// ----- Battle log & FFA Battle diary (isolated from 1v1) -----
const LS_KEY='seerDiaryFfa1';let GAME=null,DB=null,dbState='connecting',dbQ=new Map(),dbBusy=false;
function logText(){
 const L=['Risk AI Sandbox (FFA) battle log'];
 for(const e of log){if(e.turn)L.push('',e.turn.toUpperCase());else L.push((e.who>=0?PNAME(e.who)+': ':'')+e.text);}
 return L.join('\n');
}
$('copyBtn').onclick=()=>{const txt=logText(),b=$('copyBtn'),box=$('copyBox');const fb=()=>{box.hidden=false;box.value=txt;box.focus();box.select();b.textContent='Select & copy below';};let pr;try{pr=navigator.clipboard.writeText(txt);}catch(e){fb();return;}pr.then(()=>{b.textContent='Copied';setTimeout(()=>b.textContent='Copy',1500);}).catch(fb);};

function lsAll(){try{return JSON.parse(localStorage.getItem(LS_KEY)||'{}')||{};}catch(e){return{};}}
function lsPut(g,logTxt){
 let all=lsAll();all[g.id]=Object.assign({},g,{log:logTxt});
 for(let k=0;k<4;k++){try{localStorage.setItem(LS_KEY,JSON.stringify(all));return;}catch(e){const old=Object.values(all).filter(x=>x.log&&x.synced&&x.id!==g.id).sort((a,b)=>a.started<b.started?-1:1);if(!old.length)return;old.slice(0,Math.ceil(old.length/2)).forEach(x=>{delete all[x.id].log;});}}
}
function markSynced(id,upd){const all=lsAll();if(all[id]&&all[id].updated===upd){all[id].synced=true;try{localStorage.setItem(LS_KEY,JSON.stringify(all));}catch(e){}}}
function dbFlush(){
 if(!DB||dbBusy)return;dbBusy=true;
 (async()=>{while(dbQ.size){const[id,x]=dbQ.entries().next().value;dbQ.delete(id);try{await DB.doc('games/'+id).set(x.g);await DB.doc('logs/'+id).set({id,log:x.log});markSynced(id,x.g.updated);}catch(e){dbState='error';}}dbBusy=false;})();
}
function saveGame(){
 if(!GAME||!anyHuman())return;
 GAME.updated=new Date().toISOString();GAME.rounds=ROUND+1;GAME.turns=turnNo+1;
 let L=logText();if(L.length>200000)L=L.slice(0,200000)+'\n[truncated]';
 const g=JSON.parse(JSON.stringify(GAME));lsPut(g,L);
 if(DB){dbQ.set(g.id,{g,log:L});dbFlush();}
}
function startDiary(pair){
 const humans=ORDER.filter(p=>isSeatHuman(p));
 if(humans.length!==1){GAME=null;return;} // only record single-human games in battle diary
 const hSeat=humans[0];
 GAME={
  id:Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8),
  started:new Date().toISOString(),updated:'',
  preset:PRESET,map:MAP,mapName:MAP_NAMES[MAP]||MAP,players:NPL,
  seats:SEATS.slice(0,NPL),order:ORDER.slice(),humanColor:PINFO(hSeat).name,humanTurnPos:orderPos(hSeat)+1,
  mode:MODE,cards:CARDS,portals:PORTAL_MODE,placement:DEAL,alliances:ALLIES_ON,
  blizzards:pair.map(k=>NAME(KEYS.indexOf(k))),timer:turnMs?turnMs/1000+'s':'off',
  result:'na',rank:null,bounties:0,winnerSeat:null,endedBy:null,rounds:1,turns:0
 };
 saveGame();
}
function endDiary(w,how){
 if(!GAME||GAME.result!=='na')return;
 const hSeat=ORDER.find(p=>isSeatHuman(p));
 if(hSeat===undefined)return;
 GAME.result=w===hSeat?'win':'loss';GAME.endedBy=how;GAME.winnerSeat=orderPos(w)+1;
 GAME.bounties=bounties[hSeat]||0;
 const idx=elimOrder.indexOf(hSeat);
 GAME.rank=w===hSeat?1:(idx>=0?NPL-idx:2);
 saveGame();
}
(async()=>{
 try{
  if(typeof claude==='undefined'||!claude.use){dbState='local';return;}
  const db=await claude.use('db');if(!db){dbState='off';return;}
  DB=db;dbState='on';
  for(const g of Object.values(lsAll()))if(!g.synced){const{log:L,synced,...rest}=g;dbQ.set(g.id,{g:rest,log:L||''});}
  dbFlush();
 }catch(e){dbState='off';}
})();

function stopPlay(){clearTimeout(timer);stopTurnTimer();setPause(false,true);frames=null;togglePanel('menu','menuBtn',false);}
function quitGame(){REPLAY=[];RPPLAY=false;stopReplayTimer();stopPlay();GAME=null;phase='setup';ctx=null;S=null;portals=null;log=[];hl=null;sel=-1;tgt=-1;adjust=null;render();}
function endByMenu(win,restart){
 if(GAME&&GAME.result==='na'&&ctx&&phase!=='setup'&&phase!=='over'){
  const hSeat=ORDER.find(p=>isSeatHuman(p));
  say(-1,win?'You claim victory.':'You resign.');
  endDiary(win?hSeat:ORDER.find(p=>p!==hSeat),win?'claimed':'resigned');
 }
 stopPlay();if(restart)newGame();else quitGame();
}
function endNeutral(restart){if(GAME&&GAME.result==='na'&&ctx&&phase!=='setup'&&phase!=='over')saveGame();stopPlay();if(restart)newGame();else quitGame();}
$('neutralR').onclick=()=>endNeutral(true);$('neutralQ').onclick=()=>endNeutral(false);
$('claimR').onclick=()=>endByMenu(true,true);$('claimQ').onclick=()=>endByMenu(true,false);
$('resignR').onclick=()=>endByMenu(false,true);$('resignQ').onclick=()=>endByMenu(false,false);

async function loadDiary(){
 const byId=new Map();
 for(const g of Object.values(lsAll()))byId.set(g.id,g);
 if(DB){try{const snap=await DB.collection('games').limit(200).get();snap.docs.forEach(d=>byId.set(d.id,Object.assign({},byId.get(d.id),d.data(),{id:d.id})));}catch(e){}}
 return [...byId.values()].sort((a,b)=>(b.started||'').localeCompare(a.started||''));
}
async function openDiary(){
 togglePanel('menu','menuBtn',false);togglePanel('diaryPanel',null,true);$('diaryBox').hidden=true;
 const B=$('diaryBody');B.innerHTML='<p class="muted">Loading…</p>';
 const gs=await loadDiary();
 let h='<p class="muted">FFA games saved separately in this browser (<code>seer-risk-ffa-db</code> / <code>seerDiaryFfa1</code>). '+gs.length+' recorded.</p>';
 if(gs.length){
  h+='<div class="bar"><button class="btn" id="dExpJson">Export JSON</button></div>';
  h+='<table class="dtable"><thead><tr><th>Map</th><th>Players</th><th>Mode</th><th>Result</th><th>Rounds</th></tr></thead><tbody>';
  for(const g of gs.slice(0,40)){
   const cls=g.result==='win'?'res-win':g.result==='loss'?'res-loss':'res-na';
   h+='<tr><td>'+esc(g.mapName||g.map)+'</td><td>'+(g.players||'?')+'p</td><td>'+esc(g.mode||'?')+'</td><td class="'+cls+'">'+esc(g.result==='win'?'1st (Win)':g.result==='loss'?(g.rank?'#'+g.rank:'Loss'):'N/A')+'</td><td>'+(g.rounds||'-')+'</td></tr>';
  }
  h+='</tbody></table>';
 }
 B.innerHTML=h;
 const exp=$('dExpJson');
 if(exp)exp.onclick=async()=>{
  const txt=JSON.stringify(gs,null,2),name='risk-ffa-logs-'+new Date().toISOString().slice(0,10)+'.json';
  try{const dl=typeof claude!=='undefined'&&claude.use?await claude.use('downloads'):null;if(dl){await dl.save({filename:name,data:new Blob([txt],{type:'application/json'})});return;}}catch(e){}
  const box=$('diaryBox');box.hidden=false;box.value=txt;box.focus();box.select();
 };
}
$('diaryBtn').onclick=openDiary;$('diaryClose').onclick=()=>togglePanel('diaryPanel',null,false);

// ----- Init -----
async function selfUpdate(){
 try{const r=await fetch('./',{cache:'reload'});if(!r.ok)return;const v=(/ui\.js(\?v=\w+)/.exec(await r.text())||[])[1];
  if(!v||v===PAGE_V||phase!=='setup'||sessionStorage.getItem('pageUpdateFfa')===v)return;
  sessionStorage.setItem('pageUpdateFfa',v);location.reload();}catch(e){}
}

async function init(){
 selfUpdate();
 const [mRes,bRes]=await Promise.all([fetch('maps.json',{cache:'no-cache'}),fetch('bots.json',{cache:'no-cache'})]);
 if(!mRes.ok)throw new Error('maps.json: HTTP '+mRes.status);
 if(!bRes.ok)throw new Error('bots.json: HTTP '+bRes.status);
 MAP_LIST=await mRes.json();
 const bDoc=await bRes.json();
 if(bDoc.default)BOOT_DEF=Object.assign({},BOOT_DEF,bDoc.default);
 BOT_LIST=bDoc.bots||[{key:'basic',name:'Basic FFA Bot',shortName:'Basic'}];
 BOT_META={};for(const b of BOT_LIST)BOT_META[b.key]=b;

 MAP_META={};MAP_NAMES={};
 const msel=$('optMap');msel.innerHTML='';
 for(const m of MAP_LIST){MAP_META[m.id]=m;MAP_NAMES[m.id]=m.name;const o=document.createElement('option');o.value=m.id;o.textContent=m.name;msel.appendChild(o);}
 fillSeatSelects();

 const P=loadPrefs();
 setTheme(P.theme);
 if(SPEEDS.some(x=>x[0]===P.speed))botSpeed=P.speed;
 showNames=!!P.names;showBonus=!!P.bonuses;autoBlitz=P.autoBlitz!==false;
 $('tNames').setAttribute('aria-pressed',showNames);$('tBonus').setAttribute('aria-pressed',showBonus);

 const hasPrefs=!!P.Map;
 if(hasPrefs){
  pickOpt('optPreset',P.Preset||'custom');
  pickOpt('optMap',P.Map);
  pickOpt('optPlayers',P.Players);
  for(const k of ['Order','Mode','Cards','Portals','Deal','Blizz','Allies','Timer'])pickOpt('opt'+k,P[k]);
  for(let i=0;i<6;i++)pickOpt('optSeat'+i,P['Seat'+i]);
 }else{
  pickOpt('optPreset',BOOT_DEF.preset);
  pickOpt('optMap',BOOT_DEF.map);
  pickOpt('optPlayers',BOOT_DEF.players);
  pickOpt('optOrder',BOOT_DEF.order);
  pickOpt('optMode',BOOT_DEF.mode);
  pickOpt('optCards',BOOT_DEF.cards);
  pickOpt('optPortals',BOOT_DEF.portals);
  pickOpt('optDeal',BOOT_DEF.deal);
  pickOpt('optBlizz',BOOT_DEF.blizz);
  pickOpt('optAllies',BOOT_DEF.alliances);
  pickOpt('optTimer',BOOT_DEF.timer);
  const defSeats=BOOT_DEF.seats||['you','basic','basic','basic','basic','basic'];
  for(let i=0;i<6;i++)pickOpt('optSeat'+i,defSeats[i]);
 }
 syncSeatVisibility();
 const urlCode=new URLSearchParams(location.search).get('code');
 if(urlCode){
  await applySetupCode(urlCode);
 }else{
  syncSetupCode();
  const m=$('optMap').value||'cl';
  await ensureMap(m);setMap(m);render();
 }
}
init().catch(e=>{console.error(e);const m=$('msg');if(m)m.textContent='Startup error: '+(e&&e.message||e);});
