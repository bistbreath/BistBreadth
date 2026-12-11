(() => {
 const svgNS='http://www.w3.org/2000/svg';
 const el=(tag,attrs={})=>{const n=document.createElementNS(svgNS,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);return n};
 const makeChart=(item)=>{
  const W=720,H=430,L=58,R=48,T=22,B=52,lo=0,hi=6;
  const svg=el('svg',{viewBox:`0 0 ${W} ${H}`,role:'img','aria-label':item.label+' Fed faiz beklenti dağılımı'});
  const x=i=>L+i*(W-L-R)/5, y=v=>T+(hi-v)*(H-T-B)/(hi-lo);
  for(let v=0;v<=6;v+=.25){
   const yy=y(v); svg.append(el('line',{x1:L,y1:yy,x2:W-R,y2:yy,class:'dot-grid'}));
   if(v%0.5===0){const t=el('text',{x:W-R+9,y:yy+4,class:'dot-tick'});t.textContent=v.toFixed(1);svg.append(t);}
  }
  svg.append(el('line',{x1:L,y1:H-B,x2:W-R,y2:H-B,class:'dot-axis'}));
  const labels=item.years;
  labels.forEach((label,i)=>{const xx=x(i);svg.append(el('line',{x1:xx,y1:T,x2:xx,y2:H-B,class:'dot-grid'}));const t=el('text',{x:xx,y:H-B+29,'text-anchor':'middle',class:'dot-year'});t.textContent=label;svg.append(t);});
  const axis=el('text',{x:W-R+9,y:T-6,class:'dot-tick'});axis.textContent='Percent';svg.append(axis);
  const grouped=new Map();
  for(const p of item.points){const key=p.year+'|'+p.rate;if(!grouped.has(key))grouped.set(key,[]);grouped.get(key).push(p);}
  const jitter=[-12,-8,-4,0,4,8,12,-10,-6,-2,2,6,10];
  for(const p of item.points){
   const col=labels.indexOf(String(p.year));if(col<0)continue;
   const peers=grouped.get(p.year+'|'+p.rate),idx=peers.indexOf(p),dx=jitter[idx%jitter.length]+(Math.floor(idx/jitter.length)-Math.floor((peers.length-1)/jitter.length/2))*15;
   const c=el('circle',{cx:x(col)+dx,cy:y(p.rate),r:3.1,class:'dot-point',tabindex:'0'});
   c.append(el('title'));c.firstChild.textContent=`${item.label} • ${p.year} • ${Number(p.rate).toFixed(3)}% • ${peers.length} katılımcı`;
   c.addEventListener('mouseenter',()=>{const tip=document.getElementById('dot-tooltip');tip.textContent=`${item.label} · ${p.year} · ${Number(p.rate).toFixed(3)}% · ${peers.length} katılımcı`;tip.style.display='block';});
   c.addEventListener('mousemove',e=>{const tip=document.getElementById('dot-tooltip');tip.style.left=(e.clientX+12)+'px';tip.style.top=(e.clientY+12)+'px';});
   c.addEventListener('mouseleave',()=>document.getElementById('dot-tooltip').style.display='none');
   svg.append(c);
  }
  return svg;
 };
 fetch('data/fed-dot-plot.json?v='+Date.now()).then(r=>{if(!r.ok)throw Error('Fed verisi alınamadı');return r.json()}).then(data=>{
  const host=document.getElementById('dot-panels');host.replaceChildren();
  data.releases.slice(-2).forEach(item=>{const panel=document.createElement('article');panel.className='dot-panel';const h=document.createElement('h3');h.textContent=item.label;panel.append(h,makeChart(item));host.append(panel);});
  document.getElementById('macro-updated').textContent='Son Fed projeksiyonu: '+data.releases.at(-1).date+' · Kontrol: '+data.checkedAt;
  document.getElementById('macro-source').href=data.releases.at(-1).source;
  const count=data.releases.at(-1).points.reduce((s,p)=>s+p.count,0);document.getElementById('dot-count-note').textContent='Son görünümde '+count+' nokta';
 }).catch(err=>{document.getElementById('dot-panels').innerHTML='<div class="dot-empty">Fed projeksiyon verisi şu anda yüklenemedi. Lütfen daha sonra tekrar deneyin.</div>';console.error(err)});
 const tip=document.createElement('div');tip.id='dot-tooltip';tip.className='dot-tooltip';document.body.append(tip);
})();