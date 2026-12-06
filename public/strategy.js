/* ---------- State ---------- */
const NAMES=['Dimal','Amjadh','Arshardh','Nidhesh','Shehan','Kavishka'];
const COLORS=['#3366d6','#e8821e','#13a08a','#c43a92','#7b5ad6','#7f9418','#a0612b','#5b7083'];
const LS_KEY='speedbay24h-state-v1';
const uid=()=>Math.random().toString(36).slice(2,10);
function defState(){
  return {v:1,
    cfg:{team:'',start:'2026-12-11T15:00',dur:1440,pit:4.5,minPit:4,minStops:22,maxStint:90,target:75,flexLen:6,flexPlace:'late',pitClose:30,margin:5,minWeight:80,teamNo:'',sh:'',slowKart:0.8,auto:true},
    drivers:NAMES.map((n,i)=>({id:'d'+(i+1),name:n,lap:'',weight:''})),
    plan:[],
    race:{startAt:null,stints:[],next:[],baseline:null,red:[],done:false}};
}
function normalize(s){
  const d=defState();
  s=s&&typeof s==='object'?s:d;
  s.cfg=Object.assign({},d.cfg,s.cfg||{});
  if(!Array.isArray(s.drivers)) s.drivers=d.drivers;
  if(!Array.isArray(s.plan)) s.plan=[];
  s.race=Object.assign({},d.race,s.race||{});
  ['stints','next','red'].forEach(k=>{if(!Array.isArray(s.race[k])) s.race[k]=[];});
  return s;
}
let S=null;
try{S=normalize(JSON.parse(localStorage.getItem(LS_KEY)));}catch(e){S=null;}
if(!S) S=normalize(null);

/* ---------- Helpers ---------- */
const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dById=id=>S.drivers.find(d=>d.id===id);
const dName=id=>dById(id)?.name||'Unassigned';
const dColor=id=>{const i=S.drivers.findIndex(d=>d.id===id);return i<0?'#8a949e':COLORS[i%COLORS.length];};
const pad=n=>String(n).padStart(2,'0');
function minDrive(){const n=S.drivers.length;return n<=4?240:n<=6?180:120;}
function schedStart(){const t=new Date(S.cfg.start).getTime();return isNaN(t)?Date.now():t;}
function startMs(){return S.race.startAt??schedStart();}
const toMin=ms=>(ms-startMs())/60000;
function fmtClock(m){const d=new Date(startMs()+m*60000);return pad(d.getHours())+':'+pad(d.getMinutes());}
function fmtClockS(ms){const d=new Date(ms);return pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds());}
function fmtDur(min){const t=Math.round(Math.abs(min));const h=Math.floor(t/60),m=t%60;return h?`${h}h ${pad(m)}m`:`${m}m`;}
function fmtHMS(sec){const neg=sec<0;sec=Math.abs(Math.floor(sec));const h=Math.floor(sec/3600),m=Math.floor(sec%3600/60),s=sec%60;return (neg?'−':'')+(h?h+':'+pad(m):m)+':'+pad(s);}
function fmtMS(sec){const neg=sec<0;sec=Math.abs(Math.round(sec));return (neg?'−':'')+Math.floor(sec/60)+':'+pad(sec%60);}
const dur=()=>+S.cfg.dur||1440;
function nightWindow(){
  const st=new Date(startMs());const a=new Date(st);a.setHours(18,0,0,0);
  if(a.getTime()<st.getTime()-13*3600e3) a.setDate(a.getDate()+1);
  const s=(a.getTime()-startMs())/60000;return [s,s+13*60];
}
function isNight(s,e){const [a,b]=nightWindow();return e>a&&s<b;}
function ballast(w){
  w=parseFloat(w);if(!(w>0))return null;
  const need=Math.max(0,Math.ceil(((+S.cfg.minWeight||80)-w)/2.5-1e-9)*2.5);
  let r=need;const parts=[];
  [[10,'bl','Blue 10'],[5,'r','Red 5'],[2.5,'y','Yellow 2.5']].forEach(([v,c,l])=>{while(r>=v-1e-9){parts.push([c,l]);r-=v;}});
  return {need,parts,over:need>30};
}
function ballastHTML(dId){
  const b=ballast(dById(dId)?.weight);
  if(!b) return '<span class="muted small">Weight not set</span>';
  if(b.need===0) return '<span class="small">No ballast</span>';
  return `<span class="small"><b>${b.need} kg</b> ${b.parts.map(p=>`<span class="chip ${p[0]}">${p[1]}</span>`).join('')}${b.over?' <span class="tag bad">over 30 kg limit</span>':''}</span>`;
}
function estLaps(dId,len){const l=parseFloat(dById(dId)?.lap)||(MEAS[dId]?MEAS[dId]/1000:0);return l>0?len*60/l:null;}

/* ---------- Race-state helpers ---------- */
function redOverlap(a,b){let t=0;for(const r of S.race.red){const s=r.s,e=r.e??Date.now();t+=Math.max(0,Math.min(b,e)-Math.max(a,s));}return t;}
function driveMin(st){const end=st.in??Date.now();return Math.max(0,(end-st.out-redOverlap(st.out,end))/60000);}
function phase(){const r=S.race;if(!r.startAt||!r.stints.length)return 'pre';if(r.done)return 'done';return r.stints[r.stints.length-1].in==null?'drive':'pits';}
function curStint(){return S.race.stints[S.race.stints.length-1];}
function redActive(){const r=S.race.red;return r.length&&r[r.length-1].e==null;}
// Automatic race control runs on the server (src/autopilot.js) and reports its health in S.race.auto.
function autoMode(){if(S.cfg.auto===false)return 'off';if(!S.cfg.sh)return 'nolink';const a=S.race.auto;return a&&a.health==='ok'?'ok':'paused';}
function autoLineHTML(){
  const m=autoMode(),a=S.race.auto||{},no=esc(S.cfg.teamNo||'?');
  const line=m==='ok'?`<div class="autoline ok"><b>Automatic.</b> Following kart ${no} on Speedhive: green flag, pit stops, red flags and the finish are recorded for you. Use the buttons only to override.</div>`
    :m==='paused'?`<div class="autoline paused"><b>Automatic paused:</b> ${esc(a.why||'waiting for the app on the laptop to check live timing')}. Use the buttons until it resumes; it carries on from whatever you record.</div>`
    :m==='off'?`<div class="autoline"><b>Manual.</b> Automatic race control is off (Setup → Live timing).</div>`
    :`<div class="autoline"><b>Manual.</b> Link a Speedhive session in Setup to run race day automatically.</div>`;
  return line+(a.note&&m!=='off'?`<div class="hint info" style="margin:0">${esc(a.note)}<button class="btn sm" data-act="clearnote">OK</button></div>`:'');
}
function drivenTotals(includeCur){const t={};S.drivers.forEach(d=>t[d.id]=0);S.race.stints.forEach(st=>{if(st.in==null&&!includeCur)return;t[st.d]=(t[st.d]||0)+driveMin(st);});return t;}

/* ---------- Planner ---------- */
function planner(o){
  const C=S.cfg,P=+C.pit||4,M=+C.maxStint||90,L=Math.min(+C.target||75,M),F=Math.max(1,+C.flexLen||6),D0=dur();
  const ds=S.drivers;if(!ds.length)return [];
  const T=D0-o.t0;
  if(T<=1) return o.first?[{id:uid(),d:o.first,len:Math.max(T,o.firstMin||0),flex:!!o.firstFlex}]:[];
  const R=Math.max(0,(+C.minStops||0)-o.stopsDone);
  const nT=Math.max(1,Math.ceil((T+P)/(L+P)));
  let n=Math.max(nT,R+1);
  while(n>1&&T-(n-1)*P<n*Math.min(F,3))n--;
  const D=T-(n-1)*P;
  const minD=minDrive()+(+C.margin||0);
  const need={},req={};let reqL=0;
  ds.forEach(d=>{need[d.id]=minD-(o.totals[d.id]||0);req[d.id]=need[d.id]>0?Math.ceil(need[d.id]/M):0;reqL+=req[d.id];});
  let nL=(L>F&&D>=n*F)?Math.floor((D-n*F)/(L-F)):n;
  nL=Math.min(n,Math.max(nL,Math.min(reqL,n),1));
  let k=n-nL,longLen=(D-k*F)/nL;
  while(longLen>M&&k>0){k--;nL++;longLen=(D-k*F)/nL;}
  if(k===0)longLen=D/n;
  const types=Array(n).fill('L');
  let toPlace=k;
  if(o.first&&o.firstFlex&&toPlace>0){types[0]='F';toPlace--;}
  if(toPlace>0){
    let hi=n-2,lo=1;
    if(C.flexPlace==='late')lo=Math.max(1,Math.floor(n*0.5));
    if(hi-lo+1<toPlace)lo=Math.max(1,hi-toPlace+1);
    if(hi<lo){hi=n-1;lo=o.first?Math.max(1,n-toPlace):0;}
    const slots=hi-lo+1;
    for(let j=0;j<toPlace;j++){let idx=Math.min(hi,lo+Math.floor((j+0.5)*slots/toPlace));while(types[idx]==='F'&&idx<n-1)idx++;types[idx]='F';}
  }
  const lens=types.map(t=>t==='F'?F:longLen);
  if(o.first&&(o.firstMin||0)>lens[0]){
    const extra=o.firstMin-lens[0];lens[0]=o.firstMin;
    let pool=types.map((t,i)=>i).filter(i=>i>0&&types[i]==='L');if(!pool.length)pool=types.map((t,i)=>i).filter(i=>i>0);
    pool.forEach(i=>lens[i]=Math.max(1,lens[i]-extra/pool.length));
  }
  // Driver assignment
  const tot={},cnt={},last={};
  ds.forEach((d,i)=>{tot[d.id]=o.totals[d.id]||0;cnt[d.id]=0;last[d.id]=(o.recent&&o.recent[d.id]!=null)?o.recent[d.id]:-1000+i;});
  let prev=o.prev||null;const out=[];
  for(let i=0;i<n;i++){
    let d;
    if(i===0&&o.first)d=o.first;
    else{
      let c=ds.filter(x=>x.id!==prev);if(!c.length)c=ds.slice();
      if(types[i]==='L')c.sort((a,b)=>((req[b.id]-cnt[b.id])-(req[a.id]-cnt[a.id]))||((tot[a.id])-(tot[b.id]))||(last[a.id]-last[b.id]));
      else c.sort((a,b)=>(tot[b.id]-tot[a.id])||(last[a.id]-last[b.id]));
      d=c[0].id;
    }
    out.push({id:uid(),d,len:lens[i],flex:types[i]==='F'});
    tot[d]=(tot[d]||0)+lens[i];if(types[i]==='L')cnt[d]=(cnt[d]||0)+1;last[d]=1000+i;prev=d;
  }
  // Balance anyone short of the minimum by moving time from drivers with surplus
  const fixedMin=o.first?(o.firstMin||0):0;
  for(let g=0;g<5000;g++){
    const tt={};ds.forEach(d=>tt[d.id]=o.totals[d.id]||0);out.forEach(s=>tt[s.d]+=s.len);
    let worst=null;ds.forEach(d=>{if(tt[d.id]<minD-0.01&&(!worst||tt[d.id]<tt[worst]))worst=d.id;});
    if(!worst)break;
    const recv=out.map((s,i)=>i).filter(i=>out[i].d===worst&&!out[i].flex&&out[i].len<M-0.01).sort((a,b)=>out[a].len-out[b].len)[0];
    if(recv==null)break;
    let donor=null,best=0;
    out.forEach((s,i)=>{if(s.d===worst||s.flex)return;if(i===0&&o.first&&s.len<=fixedMin+0.5)return;const sur=tt[s.d]-minD;if(sur>0.5&&s.len>F+1&&(sur>best||(sur===best&&donor!=null&&s.len>out[donor].len))){best=sur;donor=i;}});
    if(donor==null)break;
    const amt=Math.min(0.5,M-out[recv].len,best);
    out[recv].len+=amt;out[donor].len-=amt;
  }
  // Round to whole minutes; last stint absorbs the remainder
  let acc=0;
  out.forEach((s,i)=>{if(i<out.length-1){s.len=(i===0&&o.first)?Math.ceil(s.len):Math.round(s.len);acc+=s.len;}});
  out[out.length-1].len=Math.round((D-acc)*10)/10;
  return out;
}
function planOpts(){
  const C=S.cfg,ph=phase(),r=S.race,now=Date.now();
  if(ph==='pre'||ph==='done')return {t0:0,stopsDone:0,totals:{},prev:null};
  const recent={};r.stints.forEach((st,i)=>recent[st.d]=i);
  if(ph==='drive'){
    const cur=curStint();
    return {t0:toMin(cur.out),stopsDone:r.stints.length-1,totals:drivenTotals(false),prev:r.stints.length>1?r.stints[r.stints.length-2].d:null,first:cur.d,firstFlex:!!cur.flex,firstMin:driveMin(cur)+1,recent};
  }
  const last=curStint();
  return {t0:toMin(Math.max(now,last.in+(+C.pit)*60000)),stopsDone:r.stints.length,totals:drivenTotals(true),prev:last.d,recent};
}

/* ---------- Timelines & checks ---------- */
function planSegs(items){
  const P=+S.cfg.pit;let t=0;
  return items.map((it,i)=>{const len=+it.len||0,s=t,e=t+len;t=e+P;return {d:it.d,s,e,drive:len,kind:'plan',flex:!!it.flex,n:i+1};});
}
function liveSegs(){
  const r=S.race,P=+S.cfg.pit,now=Date.now(),ph=phase(),segs=[];
  r.stints.forEach((st,i)=>{
    const s=toMin(st.out),cur=st.in==null;
    const e=cur?Math.max(toMin(now),s+(+st.planLen||0)):toMin(st.in);
    segs.push({d:st.d,s,e,drive:cur?Math.max(driveMin(st),+st.planLen||0):driveMin(st),kind:cur?'cur':'done',flex:!!st.flex,kart:st.kart,rating:st.rating,n:i+1});
  });
  let t;
  if(ph==='drive')t=segs[segs.length-1].e+P;
  else if(ph==='pits')t=Math.max(toMin(now),toMin(curStint().in)+P);
  else return segs;
  r.next.forEach(it=>{const len=+it.len||0,s=t,e=t+len;segs.push({d:it.d,s,e,drive:len,kind:'proj',flex:!!it.flex,n:segs.length+1});t=e+P;});
  return segs;
}
function validate(segs,live){
  const C=S.cfg,iss=[],D0=dur(),M=+C.maxStint,close=D0-(+C.pitClose),md=minDrive();
  if(!segs.length)return [{lvl:'err',t:'No stints planned yet.'}];
  segs.forEach((g,i)=>{
    const n=i+1;
    if(g.drive>M+0.01)iss.push({lvl:'err',t:`Stint ${n} (${esc(dName(g.d))}) is ${fmtDur(g.drive)}, over the ${M}-minute maximum. Penalty: 1 lap per 2 minutes over.`});
    if(i>0&&segs[i-1].d===g.d)iss.push({lvl:'err',t:`Stints ${n-1} and ${n} are both ${esc(dName(g.d))}. Back-to-back stints cost 8 laps.`});
    if(i<segs.length-1&&g.e>close+0.01&&g.kind!=='done')iss.push({lvl:'err',t:`Stint ${n} pits at ${fmtClock(g.e)}, after pit entry closes at ${fmtClock(close)}.`});
    if(i>0&&segs[i-1].kind==='done'&&g.kind!=='proj'){const gap=(g.s-segs[i-1].e)*60;if(gap<(+C.minPit)*60-0.5)iss.push({lvl:'warn',t:`Stop after stint ${n-1} lasted ${fmtMS(gap)}, under the ${C.minPit}:00 minimum. Penalty: 5 × the shortfall (about ${Math.ceil(((+C.minPit)*60-gap)*5)} s).`});}
  });
  const gap=D0-segs[segs.length-1].e;
  if(Math.abs(gap)>0.6)iss.push({lvl:'warn',t:gap>0?`${live?'Projection':'Plan'} ends ${fmtDur(gap)} before the chequered flag.`:`${live?'Projection':'Plan'} runs ${fmtDur(-gap)} past the chequered flag.`});
  const stops=segs.length-1;
  if(stops<+C.minStops)iss.push({lvl:'err',t:`${stops} pit stops ${live?'projected':'planned'}; ${C.minStops} are required. Missing stops cost 5 laps each (${(C.minStops-stops)*5} laps).`});
  const tot={};S.drivers.forEach(d=>tot[d.id]=0);segs.forEach(g=>tot[g.d]=(tot[g.d]||0)+g.drive);
  S.drivers.forEach(d=>{
    const t=tot[d.id]||0;
    if(t<0.01)iss.push({lvl:'err',t:`${esc(d.name)} has no stint. Every registered driver must drive.`});
    else if(t<md-0.01)iss.push({lvl:'err',t:`${esc(d.name)} is ${fmtDur(md-t)} short of the ${md/60}-hour minimum (penalty ${Math.ceil((md-t)/2)} laps).`});
    else if(t<md+(+C.margin))iss.push({lvl:'warn',t:`${esc(d.name)} clears the minimum by only ${fmtDur(t-md)}.`});
  });
  segs.forEach(g=>{if(!dById(g.d))iss.push({lvl:'err',t:`Stint ${g.n} has no driver.`});});
  return iss;
}
function totalsFrom(segs){const t={};S.drivers.forEach(d=>t[d.id]={drive:0,stints:0,flex:0,laps:0});segs.forEach(g=>{const x=t[g.d];if(!x)return;x.drive+=g.drive;x.stints++;if(g.flex)x.flex++;const l=estLaps(g.d,g.drive);if(l)x.laps+=l;});return t;}

/* ---------- Persistence (this app's server, browser fallback) ---------- */
let syncState='connecting',lastRev=null,saveTimer=null,pendingRemote=false;
function save(){
  try{localStorage.setItem(LS_KEY,JSON.stringify(S));}catch(e){}
  clearTimeout(saveTimer);
  saveTimer=setTimeout(async()=>{
    const rev=uid();lastRev=rev;
    try{
      const r=await fetch('/api/strategy',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({state:S,rev})});
      if(!r.ok)throw new Error(r.statusText);
      syncState='shared';
    }catch(e){syncState='error';saveTimer=setTimeout(save,3000);}
    renderSync();
  },300);
}
function commit(fn,undo){if(undo)pushUndo();fn();save();render();}
const undoStack=[];
function pushUndo(){undoStack.push(JSON.stringify(S.race));if(undoStack.length>30)undoStack.shift();}
async function pullStrategy(){
  try{
    const d=await (await fetch('/api/strategy',{cache:'no-store'})).json();
    if(d&&d.state){
      if(d.rev!==lastRev){
        lastRev=d.rev;const sh=S.cfg.sh,no=S.cfg.teamNo;S=normalize(d.state);
        try{localStorage.setItem(LS_KEY,JSON.stringify(S));}catch(e){}
        if(S.cfg.sh!==sh||S.cfg.teamNo!==no)liveRefresh();
        if(editing())pendingRemote=true;else render();
      }
    }else save(); // first run on this machine: keep whatever this browser had
    syncState='shared';
  }catch(e){syncState='error';}
  renderSync();
}
let stream=null;
function initDb(){
  pullStrategy();
  stream=new EventSource('/api/stream');
  stream.addEventListener('strategy',e=>{const m=JSON.parse(e.data);if(m.rev!==lastRev)pullStrategy();});
  stream.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&m.id===S.cfg.sh)liveSoon();};
  stream.onopen=()=>{if(syncState==='error')pullStrategy();};
  stream.onerror=()=>{syncState='error';renderSync();};
}
function editing(){const a=document.activeElement;return a&&a.closest&&a.closest('#view')&&/^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName);}
document.addEventListener('focusout',()=>setTimeout(()=>{if(pendingRemote&&!editing()){pendingRemote=false;render();}},50));
function renderSync(){
  const el=document.getElementById('syncline');if(!el)return;
  const m={connecting:'Connecting to the app…',shared:'Saved on the laptop running the app. Every device that opens it sees live updates.',error:'Can’t reach the app. Changes are kept in this browser and sent when it’s back.'};
  el.textContent=m[syncState]||'';el.className='sync'+(syncState==='shared'?' ok':'');
}

/* ---------- Live timing (Speedhive, via the lap logger) ---------- */
let LT=null,MEAS={},ltBusy=false,ltAgain=false,ltSessions=[],ltLastLapCount=null;
function liveSoon(){if(ltBusy){ltAgain=true;return;}liveRefresh();}
async function liveRefresh(){
  const id=S.cfg.sh,no=String(S.cfg.teamNo||'').trim();
  if(!id){LT=null;MEAS={};liveChanged(true);return;}
  ltBusy=true;
  try{
    const r=await fetch(`/api/sessions/${encodeURIComponent(id)}/kart/${encodeURIComponent(no||'-')}`,{cache:'no-store'});
    const d=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(d.error||r.statusText);
    LT=d;
  }catch(e){LT={err:e.message};}
  ltBusy=false;
  liveChanged(false);
  if(ltAgain){ltAgain=false;setTimeout(liveSoon,300);}
}
async function loadLtSessions(){try{ltSessions=await (await fetch('/api/sessions',{cache:'no-store'})).json();}catch(e){ltSessions=[];}}
function kartLaps(){return (LT&&LT.kart&&LT.kart.laps)||[];}
function lapAt(l){return Date.parse(l.at);}
function cleanOf(laps){
  const t=laps.filter(l=>l.ms!=null).map(l=>l.ms);if(!t.length)return [];
  const s=[...t].sort((a,b)=>a-b),med=s[s.length>>1];
  return t.filter(x=>x<=med*1.25);
}
const medianOf=a=>{if(!a.length)return null;const s=[...a].sort((x,y)=>x-y),m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2;};
const avgOf=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
function fmtLap(ms){if(ms==null||isNaN(ms))return '–';const m=Math.floor(ms/60000),s=(ms%60000)/1000;return m?`${m}:${s.toFixed(3).padStart(6,'0')}`:s.toFixed(3);}
function raceMedian(){return medianOf(cleanOf(kartLaps()));}
function stintLaps(st){const a=st.out,b=st.in??Date.now();return kartLaps().filter(l=>{const t=lapAt(l);return t>a&&t<=b;});}
function stintStats(st){
  const laps=stintLaps(st),med=raceMedian();
  const clean=laps.filter(l=>l.ms!=null&&(!med||l.ms<=med*1.25)).map(l=>l.ms);
  return {n:laps.length,clean,avg:avgOf(clean),best:clean.length?Math.min(...clean):null,last:laps.length?laps[laps.length-1]:null};
}
function computeMeasured(){
  MEAS={};if(!kartLaps().length)return;
  const med=raceMedian(),by={};
  S.race.stints.forEach(st=>{stintLaps(st).forEach(l=>{if(l.ms!=null&&(!med||l.ms<=med*1.25))(by[st.d]=by[st.d]||[]).push(l.ms);});});
  Object.entries(by).forEach(([d,t])=>{if(t.length>=3)MEAS[d]=medianOf(t);});
}
function driverLapsDone(){const t={};S.race.stints.forEach(st=>{t[st.d]=(t[st.d]||0)+stintLaps(st).length;});return t;}
// Compares the current stint with the same driver's other stints (or the team's), to flag a slow kart.
function kartVerdict(st){
  const cur=stintStats(st);if(cur.clean.length<5)return null;
  const others=S.race.stints.filter(x=>x!==st&&x.in!=null);
  const pick=(list)=>list.flatMap(x=>stintStats(x).clean);
  let base=pick(others.filter(x=>x.d===st.d)),who='this driver’s other stints';
  if(base.length<5){base=pick(others);who='the team’s other stints';}
  if(base.length<5)return null;
  const delta=(cur.avg-medianOf(base))/1000;
  return {delta,who};
}
function liveChanged(force){
  computeMeasured();
  const lc=LT&&LT.kart?LT.kart.lapCount:null;
  const newLap=lc!==ltLastLapCount;ltLastLapCount=lc;
  if(force||newLap){if(editing())pendingRemote=true;else{render();return;}}
  const el=document.getElementById('ltcard');if(el)el.outerHTML=liveCardHTML();
  const h=document.getElementById('lthint');if(h)h.innerHTML=liveHintHTML();
}
function liveCardHTML(){
  const no=String(S.cfg.teamNo||'').trim();
  let body;
  if(!S.cfg.sh)body=`<p class="muted lt-off" style="margin:0">Link a Speedhive live timing session in <a href="#setup">Setup</a> and your kart’s laps appear here and in the stint log.</p>`;
  else if(!LT)body=`<p class="muted lt-off" style="margin:0">Loading live timing…</p>`;
  else if(LT.err)body=`<p class="lt-off" style="margin:0;color:var(--danger)">Live timing: ${esc(LT.err)}</p>`;
  else{
    const k=LT.kart,m=LT.meta||{},st=['drive','pits'].includes(phase())?curStint():null,ss=st&&st.in==null?stintStats(st):null;
    const stat=(v,l)=>`<div class="stat"><div class="v">${v}</div><div class="k">${l}</div></div>`;
    const status={live:'Logging',starting:'Connecting…',stopped:'Not logging',finished:'Session over',error:'Error',idle:'Idle'}[LT.status]||LT.status;
    body=`<p class="muted small" style="margin:0">${esc(m.title||LT.id)} · ${esc(status)}${m.flag?` · ${esc(m.flag)} flag`:''}${LT.updatedAt?` · updated ${new Date(LT.updatedAt).toLocaleTimeString([], {hour12:false})}`:''}</p>`+
      (!no?`<p class="lt-off" style="margin:8px 0 0">Enter your kart number in <a href="#setup">Setup</a>.</p>`:
       !k?`<p class="lt-off" style="margin:8px 0 0">Kart ${esc(no)} isn’t on the Speedhive timing table yet${LT.karts&&LT.karts.length?` (seen: ${LT.karts.slice(0,30).map(esc).join(', ')}${LT.karts.length>30?'…':''})`:''}.</p>`:
       `<div class="stats">${stat(k.pos?`P${k.pos}<span class="muted" style="font-size:15px">/${LT.field}</span>`:'–','Position')}${stat(k.lapCount??'–','Laps')}${stat(esc(k.gap||'–'),'Gap to leader')}${stat(esc(k.lastLap||'–'),'Last lap')}${stat(fmtLap(k.bestMs),'Best lap')}${LT.leader&&LT.leader.no!==k.no?stat(LT.leader.lapCount??'–','Leader laps · #'+esc(LT.leader.no)):''}${ss?stat(ss.n,'Laps this stint')+stat(fmtLap(ss.avg),'Stint avg (clean)')+stat(fmtLap(ss.best),'Stint best'):''}</div>`);
  }
  return `<div class="card lt" id="ltcard"><div class="row"><h2 style="margin:0">Live timing${no?` · Kart ${esc(no)}`:''}</h2><span class="spacer"></span><a class="btn sm" href="/timing.html" target="_blank" rel="noopener">All teams ↗</a></div>${body}</div>`;
}
function liveHintHTML(){
  if(!LT||!LT.kart||LT.err)return '';
  const ph=phase(),now=Date.now(),laps=kartLaps(),no=esc(S.cfg.teamNo);
  const A=autoMode()==='ok'; // automatic control records these events itself, so don't ask for button presses
  if(ph==='pre'){
    if(A)return '';
    if(LT.kart.lapCount>0&&LT.status==='live')return `<div class="hint info">Speedhive shows kart ${no} on lap ${LT.kart.lapCount}. If the race has started, press <b>Green flag</b>, then correct stint 1’s out time in the stint log.</div>`;
    return '';
  }
  if(ph==='drive'){
    const cur=curStint();if(redActive())return '';
    const lastT=Math.max(cur.out,...laps.map(lapAt).filter(t=>t>cur.out));
    const med=raceMedian()||90000,quiet=now-lastT;
    let h='';
    if(!A&&LT.status==='live'&&quiet>Math.max(med*2.2,150000))h+=`<div class="hint bad">No lap from kart ${no} for ${fmtMS(quiet/1000)} (last crossing ${fmtClockS(lastT)}). If it has pitted, press <b>Pit in</b>.</div>`;
    const v=kartVerdict(cur);
    if(v&&v.delta>=(+S.cfg.slowKart||0.8))h+=`<div class="hint bad"><b>Kart looks slow:</b> ${v.delta.toFixed(2)} s/lap slower than ${v.who}.${cur.rating!=='bad'?' Rate it Bad if the driver agrees.':''}</div>`;
    else if(v&&v.delta<=-0.3)h+=`<div class="hint">Kart is ${(-v.delta).toFixed(2)} s/lap quicker than ${v.who}.</div>`;
    return h;
  }
  if(ph==='pits'&&!A){
    const last=curStint(),after=laps.filter(l=>lapAt(l)>last.in+60000);
    if(after.length)return `<div class="hint info">Kart ${no} crossed the line at ${fmtClockS(lapAt(after[after.length-1]))} after pit-in. If it’s back on track, press <b>Pit out</b> and fix the time in the stint log.</div>`;
  }
  return '';
}

/* ---------- Rendering ---------- */
let tab=(location.hash||'').slice(1);
function curTab(){return ['plan','race','setup'].includes(tab)?tab:(S.race.startAt?'race':'plan');}
function render(){
  if(!S.plan.length&&!S.race.startAt)S.plan=planner({t0:0,stopsDone:0,totals:{},prev:null});
  computeMeasured();
  const t=curTab();
  document.querySelectorAll('#tabs a').forEach(a=>a.setAttribute('aria-current',a.dataset.tab===t?'page':'false'));
  $('#teamline').textContent=[S.cfg.team,S.cfg.teamNo?'Kart '+S.cfg.teamNo:''].filter(Boolean).join(', ')||'Stint planner';
  renderBars();
  $('#view').innerHTML=t==='race'?viewRace():t==='setup'?viewSetup():viewPlan();
  renderSync();tick();
}

function barPx(){const el=document.getElementById('bars');return Math.max(200,(el?el.clientWidth:900)-(window.innerWidth<=640?0:84));}
function barHTML(segs,live){
  const D0=dur(),[na,nb]=nightWindow(),close=D0-(+S.cfg.pitClose);
  const pct=m=>Math.max(0,Math.min(100,m/D0*100));
  let h=`<div class="night" style="left:${pct(na)}%;width:${pct(nb)-pct(na)}%"></div>`;
  segs.forEach((g,i)=>{
    const l=pct(g.s),w=Math.max(0.25,pct(g.e)-l);
    const px=w*barPx()/100,nm=dName(g.d),ini=nm.slice(0,px>70?12:px>30?3:px>14?1:0);
    const info=`Stint ${g.n}: ${nm}, ${fmtClock(g.s)}–${fmtClock(g.e)}, ${fmtDur(g.drive)}${g.flex?', kart-swap stint':''}${g.rating?', '+g.rating+' kart':''}${g.kind==='proj'?' (projected)':''}`;
    h+=`<button class="seg ${g.kind} ${g.flex?'flex':''} ${g.rating==='bad'?'bad':''}" style="left:${l}%;width:${w}%;background-color:${dColor(g.d)}" data-info="${esc(info)}" aria-label="${esc(info)}">${esc(ini)}</button>`;
  });
  h+=`<div class="close" style="left:${pct(close)}%" title="Pit entry closes"></div>`;
  if(live&&S.race.startAt){const nm=toMin(Date.now());if(nm>=0&&nm<=D0)h+=`<div class="now" style="left:${pct(nm)}%"></div>`;}
  return `<div class="bar">${h}</div>`;
}
function ticksHTML(){
  const D0=dur();let h='';
  const step=barPx()<560?360:180;
  for(let m=0;m<=D0;m+=step)h+=`<span style="left:${m/D0*100}%">${fmtClock(m)}</span>`;
  return `<div class="ticks">${h}</div>`;
}
function renderBars(){
  const started=!!S.race.startAt;
  const planned=planSegs(started&&S.race.baseline?S.race.baseline:S.plan);
  let h=`<div class="strip"><div class="lab">Planned</div>${barHTML(planned,false)}</div>`;
  if(started)h+=`<div class="strip"><div class="lab">Live</div>${barHTML(liveSegs(),true)}</div>`;
  else h+=`<div class="strip"><div class="lab">Live</div><div class="bar"><div class="night" style="left:${nightWindow()[0]/dur()*100}%;width:${(nightWindow()[1]-nightWindow()[0])/dur()*100}%"></div></div></div>`;
  h+=ticksHTML();
  h+=`<div class="legend">${S.drivers.map(d=>`<span><i style="background:${dColor(d.id)}"></i>${esc(d.name)}</span>`).join('')}<span><i style="background:var(--night);border:1px solid var(--line)"></i>Clear visors only (18:00–07:00)</span><span><i style="border-left:2px dashed var(--danger);border-radius:0;width:2px"></i>Pit entry closes</span><span>Thin bars are kart-swap stints, striped bars are projected</span></div>`;
  $('#bars').innerHTML=h;
}

function issuesHTML(iss){
  if(!iss.length)return `<ul class="issues"><li class="ok">Plan meets every rule checked: stint length, rotation, stop count, driver minimums and pit closure.</li></ul>`;
  const sorted=iss.slice().sort((a,b)=>(a.lvl==='err'?0:1)-(b.lvl==='err'?0:1));
  return `<ul class="issues">${sorted.map(i=>`<li class="${i.lvl}">${i.t}</li>`).join('')}</ul>`;
}
function driverOpts(sel){return S.drivers.map(d=>`<option value="${d.id}" ${d.id===sel?'selected':''}>${esc(d.name)}</option>`).join('')+(dById(sel)?'':'<option value="" selected>Choose</option>');}

function stintTable(list,segs,editable,offset){
  if(!list.length)return '<div class="empty">No stints yet.</div>';
  const [na,nb]=nightWindow();
  let rows='';
  list.forEach((it,i)=>{
    const g=segs[i];const laps=estLaps(it.d,+it.len||0);
    const night=isNight(g.s,g.e);
    rows+=`<tr class="${it.flex?'flexrow':''}"><td class="n">${i+1+offset}</td>
    <td>${editable?`<span class="dot" style="background:${dColor(it.d)};width:9px;height:9px;margin-right:6px;vertical-align:0"></span><select data-li="${editable}" data-i="${i}" data-k="d" aria-label="Driver">${driverOpts(it.d)}</select>`:`<span class="dot" style="background:${dColor(it.d)};width:9px;height:9px;margin-right:6px"></span>${esc(dName(it.d))}`}</td>
    <td>${editable?`<select data-li="${editable}" data-i="${i}" data-k="flex" aria-label="Stint type"><option value="0" ${!it.flex?'selected':''}>Full</option><option value="1" ${it.flex?'selected':''}>Kart swap</option></select>`:(it.flex?'Kart swap':'Full')}</td>
    <td>${editable?`<input type="number" min="1" max="200" step="1" value="${+it.len}" data-li="${editable}" data-i="${i}" data-k="len" aria-label="Minutes">`:`<span class="n">${+it.len}</span>`}</td>
    <td class="n">${fmtClock(g.s)}</td><td class="n">${fmtClock(g.e)}</td>
    <td class="n">${laps?Math.round(laps):'–'}</td>
    <td>${night?'<span class="tag night">Clear visor</span>':''}</td>
    ${editable?`<td><button class="btn sm" data-act="mv" data-li="${editable}" data-i="${i}" data-dir="-1" aria-label="Move up">↑</button> <button class="btn sm" data-act="mv" data-li="${editable}" data-i="${i}" data-dir="1" aria-label="Move down">↓</button> <button class="btn sm" data-act="del" data-li="${editable}" data-i="${i}" aria-label="Remove">✕</button></td>`:''}</tr>`;
  });
  return `<div class="tw"><table><thead><tr><th>#</th><th>Driver</th><th>Type</th><th>Min</th><th>Out</th><th>In</th><th>Est. laps</th><th></th>${editable?'<th></th>':''}</tr></thead><tbody>${rows}</tbody></table></div>
  ${editable?`<div class="row" style="margin-top:8px"><button class="btn sm" data-act="add" data-li="${editable}" data-flex="0">Add full stint</button><button class="btn sm" data-act="add" data-li="${editable}" data-flex="1">Add kart-swap stint</button></div>`:''}`;
}

function driverSummary(segs,showDriven){
  const t=totalsFrom(segs),md=minDrive(),drv=showDriven?drivenTotals(true):null,ld=showDriven&&kartLaps().length?driverLapsDone():null;
  const maxScale=Math.max(md*1.6,...Object.values(t).map(x=>x.drive));
  return `<div class="tw"><table><thead><tr><th>Driver</th><th>Stints</th>${showDriven?'<th>Driven</th>':''}<th>${showDriven?'Projected':'Planned'}</th><th style="width:30%">vs ${md/60}h minimum</th><th>Est. laps</th>${ld?'<th>Laps done</th><th>Typical lap</th>':''}</tr></thead><tbody>
  ${S.drivers.map(d=>{const x=t[d.id];const ok=x.drive>=md;const col=ok?'var(--ok)':'var(--danger)';
    return `<tr><td><span class="dot" style="background:${dColor(d.id)};width:9px;height:9px;margin-right:6px"></span>${esc(d.name)}</td>
    <td class="n">${x.stints-x.flex}${x.flex?` + ${x.flex} swap`:''}</td>
    ${showDriven?`<td class="n">${fmtDur(drv[d.id]||0)}</td>`:''}
    <td class="n">${fmtDur(x.drive)}</td>
    <td><div class="prog">${showDriven?`<i style="width:${(drv[d.id]||0)/maxScale*100}%;background:${col}"></i><i style="width:${x.drive/maxScale*100}%;background:${col};opacity:.35"></i>`:`<i style="width:${x.drive/maxScale*100}%;background:${col}"></i>`}<b style="left:${md/maxScale*100}%"></b></div></td>
    <td class="n">${x.laps?Math.round(x.laps):'–'}</td>${ld?`<td class="n">${ld[d.id]||0}</td><td class="lapc">${fmtLap(MEAS[d.id])}</td>`:''}</tr>`;}).join('')}
  </tbody></table></div>`;
}

function viewPlan(){
  const C=S.cfg,started=!!S.race.startAt;
  const list=started&&S.race.baseline?S.race.baseline:S.plan;
  const segs=planSegs(list);const iss=validate(segs,false);
  const full=list.filter(x=>!x.flex),flex=list.filter(x=>x.flex);
  const avg=full.length?full.reduce((a,b)=>a+(+b.len),0)/full.length:0;
  const laps=segs.reduce((a,g)=>a+(estLaps(g.d,g.drive)||0),0);
  return `<div class="grid cols">
  <div class="card">
    <div class="row"><h2 style="margin:0">${started?'Plan at the green flag':'Stint plan'}</h2><span class="spacer"></span>
    ${started?'<span class="muted small">The race is running. Change the remaining stints on Race day.</span>':'<button class="btn pri" data-act="gen">Generate plan</button>'}</div>
    ${started?'':`<p class="muted small" style="margin:6px 0 12px">The generator runs full stints near your target and uses the extra stops the rules require as short kart-swap stints. If you draw a bad kart, pit straight away and spend one swap; Race day recalculates the rest.</p>
    <div class="fields">
      <label class="f">Target stint (min)<input type="number" min="20" max="90" step="1" data-f="cfg.target" value="${C.target}"></label>
      <label class="f">Planned pit stop (min)<input type="number" min="4" max="10" step="0.25" data-f="cfg.pit" value="${C.pit}"></label>
      <label class="f">Kart-swap stint (min)<input type="number" min="2" max="30" step="1" data-f="cfg.flexLen" value="${C.flexLen}"></label>
      <label class="f">Kart swaps placed<select data-f="cfg.flexPlace"><option value="late" ${C.flexPlace==='late'?'selected':''}>Held for late race</option><option value="spread" ${C.flexPlace==='spread'?'selected':''}>Spread evenly</option></select></label>
      <label class="f">Margin over minimum (min)<input type="number" min="0" max="30" step="1" data-f="cfg.margin" value="${C.margin}"></label>
    </div>`}
    <div class="stats" style="margin:14px 0">
      <div class="stat"><div class="v">${list.length}</div><div class="k">Stints</div></div>
      <div class="stat ${list.length-1<C.minStops?'alert':''}"><div class="v">${Math.max(0,list.length-1)}/${C.minStops}</div><div class="k">Pit stops</div></div>
      <div class="stat"><div class="v">${fmtDur(avg)}</div><div class="k">Average full stint</div></div>
      <div class="stat"><div class="v">${flex.length}</div><div class="k">Kart-swap stints</div></div>
      ${laps?`<div class="stat"><div class="v">${Math.round(laps)}</div><div class="k">Estimated laps</div></div>`:''}
    </div>
    ${stintTable(list,segs,started?false:'plan',0)}
  </div>
  <div class="grid" style="margin-top:0;align-content:start">
    <div class="card"><h2>Rule check</h2>${issuesHTML(iss)}</div>
    <div class="card"><h2>Driver time</h2>${driverSummary(segs,false)}
      <p class="muted small" style="margin:8px 0 0">Minimum is ${minDrive()/60} hours each for ${S.drivers.length} drivers. Add average lap times in Setup to see lap estimates.</p></div>
  </div></div>`;
}

function viewRace(){
  const C=S.cfg,r=S.race,ph=phase();
  // While automatic control is working, the buttons shrink to a manual-override row.
  const A=autoMode()==='ok',bigB=A?'btn sm':'btn big pri',secB=A?'btn sm':'btn',ovr=A?'<span class="muted small">Manual override:</span>':'';
  let panel='';
  if(ph==='pre'){
    const first=S.plan[0];
    panel=`<div class="card live"><h2>Before the green flag</h2>
      ${S.plan.length?`<p class="muted small" style="margin:0 0 12px">${A?`The race clock starts by itself when kart ${esc(C.teamNo)} completes its first lap, with the first driver in the plan. `:''}Starting the race freezes the current plan as the baseline and starts the live clock. You can correct any time later in the stint log.</p>
      <div class="row" style="align-items:flex-end;gap:14px">
        <label class="f">Starting driver<select id="startDriver">${driverOpts(first?.d)}</select></label>
        ${ovr}<button class="${bigB}" data-act="green">Green flag</button>
      </div>
      <div class="hint">Ballast for ${esc(dName(first?.d))}: ${ballastHTML(first?.d)}</div>`:'<div class="empty">Build a plan first on the Plan tab.</div>'}
    </div>`;
  }else if(ph==='drive'){
    const cur=curStint(),M=+C.maxStint,P=+C.pit;
    const flexLeft=r.next.filter(x=>x.flex).length;
    panel=`<div class="card live">
      <div class="row"><div class="who"><span class="dot" style="background:${dColor(cur.d)}"></span>${esc(dName(cur.d))}</div><span class="spacer"></span>
        <span class="muted">Stint ${r.stints.length}${cur.flex?', kart swap':''}</span></div>
      ${cur.autoDriver?`<div class="hint info">Driver taken from the plan. If someone else went out, change it: <select data-cur="d" aria-label="Driver">${driverOpts(cur.d)}</select><button class="btn sm" data-act="okdriver">Correct</button></div>`:''}
      <div class="row" style="margin-top:10px;gap:14px">
        <div><div class="muted small" style="margin-bottom:3px">How is this kart?</div><div class="seg3">${['good','ok','bad'].map(x=>`<button class="${x} ${cur.rating===x?'on':''}" data-act="rate" data-v="${x}">${x==='ok'?'Average':x[0].toUpperCase()+x.slice(1)}</button>`).join('')}</div></div>
      </div>
      <div class="timers">
        <div class="timer" data-tc="drive"><div class="v" data-t="drive">–</div><div class="k">Driving time</div></div>
        <div class="timer" data-tc="target"><div class="v" data-t="target">–</div><div class="k" data-t="targetLab">To planned pit-in</div></div>
        <div class="timer" data-tc="max"><div class="v" data-t="max">–</div><div class="k">To the ${M}-minute limit</div></div>
      </div>
      ${cur.rating==='bad'?`<div class="hint bad"><b>Bad kart.</b> ${flexLeft?`Pit now and spend a kart swap (${flexLeft} left in the plan). Press Replan after the stop.`:'No kart swaps left in the plan. Pitting adds a stop, so press Replan after to rebalance.'}</div>`:''}
      ${redActive()?'<div class="hint bad"><b>Red flag.</b> Stint clock is paused. No driver or kart changes.</div>':''}
      <div class="row" style="margin-top:14px">
        ${ovr}<button class="${bigB}" data-act="pitin" ${redActive()?'disabled':''}>Pit in</button>
        <button class="${secB} ${redActive()&&!A?'pri':''}" data-act="red">${redActive()?'Red flag over':'Red flag'}</button>
        <span class="spacer"></span>
        <button class="${secB}" data-act="finish">Chequered flag</button>
        <button class="btn" data-act="undo" ${undoStack.length?'':'disabled'}>Undo</button>
      </div></div>`;
  }else if(ph==='pits'){
    const last=curStint(),nxt=r.next[0];const sel=nxt?.d&&nxt.d!==last.d?nxt.d:(S.drivers.find(d=>d.id!==last.d)?.id);
    panel=`<div class="card live"><h2>In the pits</h2>
      <div class="timers">
        <div class="timer" data-tc="pit"><div class="v" data-t="pit">–</div><div class="k" data-t="pitLab">Stop time</div></div>
        <div class="timer"><div class="v">${fmtClockS(last.in+(+C.minPit)*60000)}</div><div class="k">Earliest release (${C.minPit}:00 minimum)</div></div>
      </div>
      <div class="row" style="align-items:flex-end;gap:14px">
        <label class="f">Next driver<select id="nextDriver">${driverOpts(sel)}</select></label>
        ${ovr}<button class="${bigB}" data-act="pitout">Pit out</button>
      </div>
      ${A?'<p class="muted small" style="margin:8px 0 0">Pit out is recorded by itself when the kart next crosses the line, with the driver chosen here.</p>':''}
      ${last.src&&last.src.in==='auto?'?'<p class="muted small" style="margin:4px 0 0">Pit in was detected because the kart hasn’t crossed the line for over a lap. If it was only a slow lap, it’s cancelled when the kart crosses.</p>':''}
      <div class="hint" id="nextInfo">${nextInfo(sel,'')}</div>
      <div class="row" style="margin-top:12px"><span class="spacer"></span><button class="${secB}" data-act="finish">Chequered flag</button><button class="btn" data-act="undo" ${undoStack.length?'':'disabled'}>Undo</button></div>
    </div>`;
  }else{
    panel=`<div class="card live"><h2>Race finished</h2><p class="muted" style="margin:0">Stints and times are below. Undo reopens the last stint if the flag was pressed by mistake.</p><div class="row" style="margin-top:10px"><button class="btn" data-act="undo" ${undoStack.length?'':'disabled'}>Undo</button></div></div>`;
  }
  const live=`<div id="lthint">${liveHintHTML()}</div>${liveCardHTML()}`;
  panel=autoLineHTML()+panel;
  if(ph==='pre')return `<div class="grid">${panel}${live}</div>`;
  const segs=liveSegs(),iss=validate(segs,true);
  const done=r.stints.filter(s=>s.in!=null).length;
  const flexLeft=r.next.filter(x=>x.flex).length;
  const close=dur()-(+C.pitClose);
  const errs=iss.filter(i=>i.lvl==='err').length;
  return `<div class="grid">${panel}${live}
  <div class="stats">
    <div class="stat"><div class="v">${done}/${C.minStops}</div><div class="k">Stops done</div></div>
    <div class="stat"><div class="v">${Math.max(0,C.minStops-done)}</div><div class="k">Stops still required</div></div>
    <div class="stat"><div class="v">${flexLeft}</div><div class="k">Kart swaps in hand</div></div>
    <div class="stat"><div class="v">${fmtClock(close)}</div><div class="k">Pit entry closes</div></div>
  </div>
  <div class="grid cols" style="margin-top:0">
    <div class="card">
      <div class="row"><h2 style="margin:0">Rest of the race</h2><span class="spacer"></span>${ph!=='done'?'<button class="btn pri" data-act="replan">Replan rest of race</button>':''}</div>
      <p class="muted small" style="margin:6px 0 10px">Replan keeps what has happened, then rebuilds the remaining stints for the target length, the stops still required and each driver’s remaining minimum. You can also edit rows by hand.</p>
      ${ph==='done'?'<div class="empty">Race complete.</div>':stintTable(r.next,segs.slice(r.stints.length),'next',r.stints.length)}
    </div>
    <div class="grid" style="margin-top:0;align-content:start">
      <div class="card"><h2>Rule check ${errs?`<span class="tag bad">${errs} to fix</span>`:''}</h2>${issuesHTML(iss)}</div>
      <div class="card"><h2>Driver time</h2>${driverSummary(segs,true)}</div>
    </div>
  </div>
  <div class="card"><h2>Stint log</h2><p class="muted small" style="margin:0 0 8px">Correct a time or driver, add a stop that wasn't recorded, or remove one recorded by mistake.</p>${logTable()}</div>
  </div>`;
}
function nextInfo(dId){
  const prev=curStint();
  return `Ballast for ${esc(dName(dId))}: ${ballastHTML(dId)}${prev&&prev.d===dId?'<br><b style="color:var(--danger)">Same driver as the last stint: 8-lap penalty unless it’s a breakdown or black-flag stop.</b>':''}`;
}
function kartWarn(k){
  k=String(k||'').trim();if(!k)return '';
  const hist=S.race.stints.filter(s=>String(s.kart||'').trim()===k&&s.rating);
  if(!hist.length)return '';
  const lastR=hist[hist.length-1].rating;
  return lastR==='bad'?`<b style="color:var(--danger)">Kart ${esc(k)} was rated bad in stint ${S.race.stints.indexOf(hist[hist.length-1])+1}. Consider an immediate swap.</b>`:`Kart ${esc(k)} was rated ${lastR==='ok'?'average':lastR} before.`;
}
function logTable(){
  const r=S.race;if(!r.stints.length)return '<div class="empty">No stints yet.</div>';
  const hasLaps=kartLaps().length>0;
  let rows='';
  r.stints.forEach((st,i)=>{
    const nx=r.stints[i+1];const pit=nx&&st.in!=null?(nx.out-st.in)/1000:null;const dm=driveMin(st);const ls=hasLaps?stintStats(st):null;
    rows+=`<tr><td class="n">${i+1}</td>
    <td><span class="dot" style="background:${dColor(st.d)};width:9px;height:9px;margin-right:6px;vertical-align:0"></span><select data-log="${i}" data-k="d" aria-label="Driver">${driverOpts(st.d)}</select></td>
    <td>${st.rating?`<span class="tag ${st.rating}">${st.rating==='ok'?'average':st.rating}</span>`:''}</td>
    <td><input type="time" step="1" data-log="${i}" data-k="out" value="${fmtClockS(st.out)}" aria-label="Out time">${srcTag(st,'out')}</td>
    <td>${st.in!=null?`<input type="time" step="1" data-log="${i}" data-k="in" value="${fmtClockS(st.in)}" aria-label="In time">${srcTag(st,'in')}`:'<span class="muted">on track</span>'}</td>
    <td class="n" style="${dm>+S.cfg.maxStint?'color:var(--danger)':''}">${fmtHMS(dm*60)}</td>
    <td class="n" style="${pit!=null&&pit<(+S.cfg.minPit)*60?'color:var(--danger)':''}">${pit!=null?fmtMS(pit):''}</td>
    ${hasLaps?`<td class="n">${ls.n||''}</td><td class="lapc">${fmtLap(ls.avg)}</td><td class="lapc">${fmtLap(ls.best)}</td>`:''}
    <td>${i>0?`<button class="btn sm" data-act="rmstop" data-i="${i}" title="Merge this stint into the previous one">Remove stop</button>`:''}</td></tr>`;
  });
  const reds=r.red.length?`<p class="small" style="margin:10px 0 0">Red flags: ${r.red.map(x=>`${fmtClockS(x.s)}–${x.e?fmtClockS(x.e):'now'}`).join(', ')}. Red-flag time is excluded from driving time.</p>`:'';
  const last=curStint();
  const addStop=`<div class="addstop"><h3>Add a missed stop</h3>
    <p class="muted small" style="margin:0 0 8px">If Pit in and Pit out weren't pressed, enter the times here. The stint they fall in is split in two.</p>
    <div class="row" style="align-items:flex-end;gap:12px">
      <label class="f">Pit in<input type="time" step="1" id="asIn" aria-label="Pit in time"></label>
      <label class="f">Pit out<input type="time" step="1" id="asOut" aria-label="Pit out time"></label>
      <label class="f">Next driver<select id="asDrv">${driverOpts(S.drivers.find(d=>d.id!==last.d)?.id)}</select></label>
      <button class="btn pri" data-act="addstop">Add stop</button>
    </div></div>`;
  return `<div class="tw"><table><thead><tr><th>#</th><th>Driver</th><th>Kart rating</th><th>Out</th><th>In</th><th>Driving</th><th>Stop after</th>${hasLaps?'<th>Laps</th><th>Avg (clean)</th><th>Best</th>':''}<th></th></tr></thead><tbody>${rows}</tbody></table></div>${reds}${addStop}`;
}
// Marks times recorded by automatic race control; "auto?" is a pit-in still waiting for the kart to cross the line.
function srcTag(st,k){const v=st.src&&st.src[k];return v?` <span class="tag auto" title="${v==='auto?'?'Detected, waiting for the next crossing to confirm':'Recorded automatically from live timing'}">${v}</span>`:'';}
// Asked before a stop is added or removed, so the rest of the plan can be rebuilt in the same undo step.
function askReplan(){return !S.race.done&&confirm('Stop count changed. Replan the rest of the race?');}
function kartLog(){
  const m={};S.race.stints.forEach((s,i)=>{const k=String(s.kart||'').trim();if(!k)return;(m[k]=m[k]||[]).push({i,r:s.rating});});
  const keys=Object.keys(m).sort((a,b)=>(+a||0)-(+b||0)||a.localeCompare(b));
  if(!keys.length)return '<div class="empty">Kart numbers you enter at each pit-out appear here with your ratings, so you can spot a known bad kart when it comes round again.</div>';
  return `<div class="row" style="gap:8px">${keys.map(k=>{const last=m[k][m[k].length-1].r;return `<span class="tag ${last||''}" style="font-size:13px;padding:3px 8px">Kart ${esc(k)}: ${m[k].map(x=>`S${x.i+1}${x.r?' '+(x.r==='ok'?'avg':x.r):''}`).join(', ')}</span>`;}).join('')}</div>`;
}

function viewSetup(){
  const C=S.cfg;
  return `<div class="grid cols">
  <div class="card"><h2>Drivers</h2>
    <p class="muted small" style="margin:0 0 10px">Average lap (seconds) feeds the lap estimates. Leave it empty to use the lap time measured from Speedhive once the race is running. Weight in full kit works out ballast against the ${C.minWeight} kg minimum, in 2.5 kg steps.</p>
    <div class="tw"><table><thead><tr><th></th><th>Name</th><th>Avg lap (s)</th><th>Measured</th><th>Weight (kg)</th><th>Ballast</th><th></th></tr></thead><tbody>
    ${S.drivers.map((d,i)=>`<tr><td><span class="dot" style="background:${dColor(d.id)}"></span></td>
      <td><input type="text" data-drv="${i}" data-k="name" value="${esc(d.name)}" style="width:130px" aria-label="Name"></td>
      <td><input type="number" step="0.01" min="30" max="120" data-drv="${i}" data-k="lap" value="${esc(d.lap)}" style="width:86px" aria-label="Average lap"></td>
      <td class="lapc" title="Median clean lap from Speedhive">${fmtLap(MEAS[d.id])}</td>
      <td><input type="number" step="0.1" min="30" max="150" data-drv="${i}" data-k="weight" value="${esc(d.weight)}" style="width:80px" aria-label="Weight"></td>
      <td>${ballastHTML(d.id)}</td>
      <td><button class="btn sm" data-act="rmdrv" data-i="${i}" ${S.drivers.length<=4?'disabled':''} aria-label="Remove driver">✕</button></td></tr>`).join('')}
    </tbody></table></div>
    <div class="row" style="margin-top:8px"><button class="btn sm" data-act="adddrv" ${S.drivers.length>=8?'disabled':''}>Add driver</button><span class="muted small">Teams run 4 to 8 drivers. With ${S.drivers.length}, each needs ${minDrive()/60} hours.</span></div>
  </div>
  <div class="grid" style="margin-top:0;align-content:start">
    <div class="card"><h2>Event</h2><div class="fields">
      <label class="f">Team name<input type="text" data-f="cfg.team" value="${esc(C.team)}"></label>
      <label class="f">Scheduled start<input type="datetime-local" data-f="cfg.start" value="${esc(C.start)}"></label>
    </div>
    ${S.race.startAt?`<p class="small" style="margin:10px 0 0">Green flag recorded at ${new Date(S.race.startAt).toLocaleString([], {weekday:'short',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})}. Edit stint 1’s out time in the log to correct it.</p>`:''}
    </div>
    <div class="card"><h2>Live timing (Speedhive)</h2>
      <p class="muted small" style="margin:0 0 10px">Paste the session’s live timing link. The app logs every lap of every team while it runs; your kart’s laps feed Race day, the stint log and the lap estimates.</p>
      <div class="row"><input type="url" id="shUrl" placeholder="https://speedhive.mylaps.com/livetiming/…/sessions/…" style="flex:1;min-width:220px"><button class="btn pri" data-act="track">Track</button></div>
      <div class="fields" style="margin-top:10px">
        <label class="f">Linked session<select data-f="cfg.sh"><option value="">None</option>${ltSessions.map(x=>`<option value="${esc(x.id)}" ${x.id===C.sh?'selected':''}>${esc(x.meta?.title||x.id)}${x.status==='live'?' ●':''}</option>`).join('')}${C.sh&&!ltSessions.some(x=>x.id===C.sh)?`<option value="${esc(C.sh)}" selected>${esc(C.sh)}</option>`:''}</select></label>
        <label class="f">Our kart number<input type="text" inputmode="numeric" data-f="cfg.teamNo" value="${esc(C.teamNo||'')}" list="kartlist"></label>
        <label class="f">Flag slow kart at (s/lap)<input type="number" min="0.2" max="5" step="0.1" data-f="cfg.slowKart" value="${C.slowKart}"></label>
      </div>
      <label class="autotoggle"><input type="checkbox" data-f="cfg.auto" ${C.auto!==false?'checked':''}> <b>Automatic race control</b></label>
      <p class="muted small" style="margin:2px 0 0">Records the green flag, pit stops, red flags and the finish from our kart’s laps, with no button presses. Pit times are estimated from line crossings (within about a lap) and can be corrected in the stint log. If live timing drops out, it pauses and the Race day buttons take over.</p>
      <datalist id="kartlist">${(LT&&LT.karts||[]).map(k=>`<option value="${esc(k)}">`).join('')}</datalist>
      <p class="small" style="margin:8px 0 0">${!C.sh?'<span class="muted">No session linked.</span>':LT&&LT.err?`<span style="color:var(--danger)">${esc(LT.err)}</span>`:LT&&LT.kart?`Kart ${esc(C.teamNo)}: P${LT.kart.pos??'–'}, ${LT.kart.lapCount} laps.`:LT?`<span class="muted">Linked. Kart ${esc(C.teamNo||'?')} not on the timing table yet.</span>`:''}</p>
    </div>
    <div class="card"><h2>Rules</h2><p class="muted small" style="margin:0 0 10px">Pre-filled from the Sporting Regulations v3.0. Change only if a bulletin amends them.</p><div class="fields">
      <label class="f">Mandatory pit stops<input type="number" min="0" max="60" data-f="cfg.minStops" value="${C.minStops}"></label>
      <label class="f">Max stint (min)<input type="number" min="30" max="180" data-f="cfg.maxStint" value="${C.maxStint}"></label>
      <label class="f">Minimum stop (min)<input type="number" min="1" max="10" step="0.5" data-f="cfg.minPit" value="${C.minPit}"></label>
      <label class="f">Pit entry closes before end (min)<input type="number" min="0" max="120" data-f="cfg.pitClose" value="${C.pitClose}"></label>
      <label class="f">Minimum weight (kg)<input type="number" min="50" max="120" step="0.5" data-f="cfg.minWeight" value="${C.minWeight}"></label>
    </div></div>
    <div class="card"><h2>Data</h2><p id="syncline" class="sync"></p>
      <div class="row" style="margin-top:10px"><button class="btn" data-act="export">Download backup</button><label class="btn" style="cursor:pointer">Restore backup<input type="file" id="importFile" accept="application/json" hidden></label><span class="spacer"></span><button class="btn danger" data-act="reset" ${S.race.startAt?'':'disabled'}>Clear race-day data</button></div>
      <p class="muted small" style="margin:8px 0 0">Clearing removes the live log and returns to planning. Drivers and the plan are kept.</p>
    </div>
  </div></div>`;
}

/* ---------- Live ticking ---------- */
function setT(k,v){document.querySelectorAll(`[data-t="${k}"]`).forEach(e=>e.textContent=v);}
function setC(k,cls){document.querySelectorAll(`[data-tc="${k}"]`).forEach(e=>{e.classList.remove('warn','over','good');if(cls)e.classList.add(cls);});}
function tick(){
  const now=Date.now(),D0=dur(),ph=phase();
  if(ph==='pre'){
    const t=(schedStart()-now)/1000;
    setT('clockMain',t>86400?Math.floor(t/86400)+'d '+fmtHMS(t%86400).replace(/:\d\d$/,''):t>0?fmtHMS(t):'0:00:00');setT('clockLab',t>0?'To scheduled start':'Waiting for green flag');setT('clockRemain',fmtHMS(D0*60));
  }else{
    const el=Math.min(D0*60,(now-S.race.startAt)/1000);
    setT('clockMain',fmtHMS(el));setT('clockLab',ph==='done'?'Race complete':'Race time');setT('clockRemain',fmtHMS(Math.max(0,D0*60-el)));
  }
  if(ph==='drive'){
    const cur=curStint(),dm=driveMin(cur),M=+S.cfg.maxStint,pl=+cur.planLen||0;
    setT('drive',fmtHMS(dm*60));
    const tt=(pl-dm)*60;setT('target',fmtHMS(tt));setT('targetLab',tt>=0?`To planned pit-in (${fmtDur(pl)} stint)`:'Past planned pit-in');setC('target',tt<0?'warn':'');
    const mx=(M-dm)*60;setT('max',fmtHMS(mx));setC('max',mx<0?'over':mx<600?'warn':'');setC('drive',dm>M?'over':'');
  }else if(ph==='pits'){
    const last=curStint(),s=(now-last.in)/1000,min=(+S.cfg.minPit)*60;
    setT('pit',fmtMS(s));setT('pitLab',s>=min?'Stop time, clear to release':`Stop time, hold ${fmtMS(min-s)} more`);setC('pit',s>=min?'good':'warn');
  }
}
setInterval(()=>{const h=document.getElementById('lthint');if(h&&LT&&LT.kart){const v=liveHintHTML();if(h.innerHTML!==v)h.innerHTML=v;}},2000);
let barTick=0;
setInterval(()=>{tick();if(S.race.startAt&&phase()!=='done'&&++barTick%5===0)renderBars();},1000);

/* ---------- Actions ---------- */
function listOf(k){return k==='plan'?S.plan:S.race.next;}
function replan(){
  const o=planOpts(),ph=phase();
  const res=planner(o);
  if(ph==='drive'){const cur=curStint();if(res.length){cur.planLen=res[0].len;cur.flex=res[0].flex;}S.race.next=res.slice(1);}
  else S.race.next=res;
}
function parseTimeInto(orig,val){
  const m=/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(val||'');if(!m)return null;
  let best=null;
  [-1,0,1].forEach(off=>{const d=new Date(orig);d.setDate(d.getDate()+off);d.setHours(+m[1],+m[2],+(m[3]||0),0);const t=d.getTime();if(best==null||Math.abs(t-orig)<Math.abs(best-orig))best=t;});
  return best;
}
document.addEventListener('click',e=>{
  const segb=e.target.closest('.seg');
  if(segb){$('#seginfo').textContent=segb.dataset.info;return;}
  const b=e.target.closest('[data-act]');if(!b||b.disabled)return;
  const a=b.dataset.act,now=Date.now();
  switch(a){
    case 'gen':
      if(S.plan.length&&!confirm('Replace the current plan with a generated one?'))return;
      commit(()=>{S.plan=planner({t0:0,stopsDone:0,totals:{},prev:null});});break;
    case 'add':commit(()=>{const l=listOf(b.dataset.li);const last=l[l.length-1];const d=S.drivers.find(x=>!last||x.id!==last.d)?.id||'';l.push({id:uid(),d,len:b.dataset.flex==='1'?+S.cfg.flexLen:+S.cfg.target,flex:b.dataset.flex==='1'});});break;
    case 'del':commit(()=>{listOf(b.dataset.li).splice(+b.dataset.i,1);});break;
    case 'mv':commit(()=>{const l=listOf(b.dataset.li),i=+b.dataset.i,j=i+(+b.dataset.dir);if(j<0||j>=l.length)return;[l[i],l[j]]=[l[j],l[i]];});break;
    case 'green':{
      const d=$('#startDriver').value,k='';if(!d){alert('Choose the starting driver.');return;}
      commit(()=>{const r=S.race;r.startAt=now;r.baseline=JSON.parse(JSON.stringify(S.plan));const f=S.plan[0]||{len:+S.cfg.target,flex:false};
        r.stints=[{id:uid(),d,kart:k,rating:'',out:now,in:null,planLen:+f.len,flex:!!f.flex}];r.next=JSON.parse(JSON.stringify(S.plan.slice(1)));r.red=[];r.done=false;
        tab='race';history.replaceState(null,'','#race');},true);break;}
    case 'pitin':
      if(toMin(now)>dur()-(+S.cfg.pitClose)&&!confirm('Pit entry is closed for routine stops. Continue only for a breakdown, medical or safety reason.'))return;
      commit(()=>{curStint().in=now;},true);break;
    case 'pitout':{
      const d=$('#nextDriver').value,k='';if(!d){alert('Choose the next driver.');return;}
      const last=curStint();
      if((now-last.in)<(+S.cfg.minPit)*60000&&!confirm(`Only ${fmtMS((now-last.in)/1000)} in the pits. Releasing before ${S.cfg.minPit}:00 costs 5 × the shortfall. Release anyway?`))return;
      commit(()=>{const r=S.race;const nx=r.next.shift()||{len:+S.cfg.target,flex:false};r.stints.push({id:uid(),d,kart:k,rating:'',out:now,in:null,planLen:+nx.len,flex:!!nx.flex});},true);break;}
    case 'rate':commit(()=>{const c=curStint();c.rating=c.rating===b.dataset.v?'':b.dataset.v;});break;
    case 'red':commit(()=>{const r=S.race.red;if(redActive())r[r.length-1].e=now;else r.push({s:now,e:null});},true);break;
    case 'finish':
      if(!confirm('Record the chequered flag and finish the race?'))return;
      commit(()=>{const c=curStint();if(c.in==null)c.in=now;if(redActive())S.race.red[S.race.red.length-1].e=now;S.race.done=true;},true);break;
    // Keeps automatic control's position in the lap log, so undoing an auto event doesn't make it record it again.
    case 'undo':{if(!undoStack.length)return;const keep=S.race.auto;S.race=JSON.parse(undoStack.pop());if(keep)S.race.auto=keep;save();render();break;}
    case 'clearnote':commit(()=>{if(S.race.auto)S.race.auto.note='';});break;
    case 'okdriver':commit(()=>{delete curStint().autoDriver;});break;
    case 'replan':commit(()=>replan(),true);break;
    case 'addstop':{
      const r=S.race,vin=$('#asIn').value,vout=$('#asOut').value,d=$('#asDrv').value;
      if(!vin||!vout){alert('Enter both the Pit in and Pit out times.');return;}
      if(!d){alert('Choose the next driver.');return;}
      // Find the stint the pit-in falls in, parsing relative to each stint's out time so midnight is handled.
      let idx=-1,tin=null;
      r.stints.forEach((st,i)=>{if(idx>=0)return;const t=parseTimeInto(st.out,vin);if(t!=null&&t>st.out&&t<(st.in??now)){idx=i;tin=t;}});
      if(idx<0){alert(`Pit in at ${vin} isn't inside any recorded stint. It may fall in a stop that's already logged, or before the green flag.`);return;}
      const st=r.stints[idx],tout=parseTimeInto(tin,vout);
      if(tout==null||tout<=tin){alert('Pit out must be after Pit in.');return;}
      if(tout>=(st.in??now)){alert(`Pit out must be before ${st.in!=null?'that stint\'s in time ('+fmtClockS(st.in)+')':'now'}.`);return;}
      if(d===st.d&&!confirm(`${dName(d)} also drove the stint before this stop (back-to-back). Add it anyway?`))return;
      const rp=askReplan();
      commit(()=>{
        r.stints.splice(idx+1,0,{id:uid(),d,kart:'',rating:'',out:tout,in:st.in,planLen:+st.planLen||+S.cfg.target,flex:false});
        st.in=tin;
        if(rp)replan();
      },true);break;}
    case 'rmstop':{
      const r=S.race,i=+b.dataset.i,prev=r.stints[i-1],cur=r.stints[i];if(!prev||!cur)return;
      if(!confirm(`Remove the stop from ${fmtClockS(prev.in)} to ${fmtClockS(cur.out)}? Stint ${i+1} (${dName(cur.d)}) is merged into stint ${i} (${dName(prev.d)}).`))return;
      const rp=askReplan();
      commit(()=>{prev.in=cur.in;r.stints.splice(i,1);if(rp)replan();},true);break;}
    case 'reset':
      if(!confirm('Clear all race-day data? The live log, kart ratings and red flags will be deleted.'))return;
      commit(()=>{S.race={startAt:null,stints:[],next:[],baseline:null,red:[],done:false};undoStack.length=0;});break;
    case 'track':{
      const url=($('#shUrl')?.value||'').trim();if(!url){alert('Paste a Speedhive live timing session link first.');return;}
      fetch('/api/sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url})})
        .then(async r=>{const d=await r.json();if(!r.ok)throw new Error(d.error||r.statusText);return d;})
        .then(async d=>{await loadLtSessions();commit(()=>{S.cfg.sh=d.id;});liveRefresh();})
        .catch(err=>alert(err.message));
      break;}
    case 'export':{
      const blob=new Blob([JSON.stringify(S,null,1)],{type:'application/json'});const a=document.createElement('a');
      a.href=URL.createObjectURL(blob);a.download=`speedbay24h-strategy-${new Date().toISOString().slice(0,16).replace(/[:T]/g,'-')}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);break;}
    case 'adddrv':commit(()=>{const used=new Set(S.drivers.map(d=>d.id));let n=1;while(used.has('d'+n))n++;S.drivers.push({id:'d'+n,name:'Driver '+(S.drivers.length+1),lap:'',weight:''});});break;
    case 'rmdrv':{const d=S.drivers[+b.dataset.i];if(!confirm(`Remove ${d.name}? Their planned stints become unassigned.`))return;commit(()=>{S.drivers.splice(+b.dataset.i,1);});break;}
  }
});
document.addEventListener('change',e=>{
  const t=e.target;
  if(t.dataset.f){
    const [o,k]=t.dataset.f.split('.');const v=t.type==='checkbox'?t.checked:t.type==='number'?(t.value===''?S[o][k]:+t.value):t.value;
    commit(()=>{S[o][k]=v;});
    if(t.dataset.f==='cfg.sh'||t.dataset.f==='cfg.teamNo')liveRefresh();
    return;
  }
  if(t.dataset.li){
    const l=listOf(t.dataset.li),it=l[+t.dataset.i];if(!it)return;
    commit(()=>{if(t.dataset.k==='len')it.len=Math.max(1,+t.value||1);else if(t.dataset.k==='flex')it.flex=t.value==='1';else it.d=t.value;});return;
  }
  if(t.dataset.log!=null){
    const st=S.race.stints[+t.dataset.log];if(!st)return;const k=t.dataset.k;
    if(k==='out'||k==='in'){const v=parseTimeInto(st[k],t.value);if(v==null)return;
      const i=+t.dataset.log,prev=S.race.stints[i-1],nx=S.race.stints[i+1];
      const bad=k==='out'?(st.in!=null&&v>=st.in?`Out must be before this stint's in time (${fmtClockS(st.in)}).`:prev&&prev.in!=null&&v<=prev.in?`Out must be after the previous stint's in time (${fmtClockS(prev.in)}).`:'')
        :(v<=st.out?`In must be after this stint's out time (${fmtClockS(st.out)}).`:nx&&v>=nx.out?`In must be before the next stint's out time (${fmtClockS(nx.out)}).`:'');
      if(bad){alert(bad);render();return;}
      commit(()=>{st[k]=v;if(st.src)delete st.src[k];if(k==='out'&&+t.dataset.log===0)S.race.startAt=v;},true);}
    else commit(()=>{st[k]=t.value.trim();if(k==='d')delete st.autoDriver;},true);
    return;
  }
  if(t.dataset.drv!=null){
    const d=S.drivers[+t.dataset.drv];if(!d)return;commit(()=>{d[t.dataset.k]=t.dataset.k==='name'?(t.value.trim()||d.name):t.value;});return;
  }
  if(t.dataset.cur){commit(()=>{const c=curStint();c[t.dataset.cur]=t.value.trim();if(t.dataset.cur==='d')delete c.autoDriver;});return;}
  if(t.id==='importFile'&&t.files&&t.files[0]){
    t.files[0].text().then(txt=>{const d=JSON.parse(txt);if(!confirm('Replace the current plan and race data with this backup?'))return;
      undoStack.length=0;commit(()=>{S=normalize(d.state||d);});liveRefresh();}).catch(()=>alert('That file is not a strategy backup.'));
    return;
  }
  if(t.id==='startDriver'){const h=t.closest('.card').querySelector('.hint');if(h)h.innerHTML=`Ballast for ${esc(dName(t.value))}: ${ballastHTML(t.value)}`;}
  if(t.id==='nextDriver'){
    const el=$('#nextInfo');if(el)el.innerHTML=nextInfo(t.value);
    // Saved as the next planned stint's driver, so an automatic pit-out uses this choice.
    if(t.value){const r=S.race;commit(()=>{if(!r.next.length)r.next.push({id:uid(),d:'',len:+S.cfg.target,flex:false});r.next[0].d=t.value;r.next[0].picked=true;});}
  }
});
let rz;window.addEventListener('resize',()=>{clearTimeout(rz);rz=setTimeout(renderBars,200);});
window.addEventListener('hashchange',()=>{tab=location.hash.slice(1);if(tab==='setup')loadLtSessions().then(()=>{if(!editing())render();});render();});

render();
initDb();
loadLtSessions().then(()=>{if(curTab()==='setup'&&!editing())render();});
liveRefresh();
