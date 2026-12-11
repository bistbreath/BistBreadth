(() => {
 const NS='http://www.w3.org/2000/svg', el=(tag,a={})=>{const n=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(a))n.setAttribute(k,v);return n};
 const date=s=>new Date(s+'T00:00:00Z').toLocaleDateString('tr-TR',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'});
 const val=v=>(v>0?'+':'')+Number(v).toFixed(2).replace('.',',');
 function draw(rows){
  const host=document.getElementById('fed-futures-chart'); if(!rows.length){host.textContent='Ücretsiz vadeli işlem verisi alınamadı.';return}
  const W=1500,H=620,L=76,R=35,T=28,B=60,all=rows.flatMap(a=>[a.moves6m,a.moves12m]),hi=Math.max(2,Math.ceil(Math.max(...all)/2)*2),lo=Math.min(-2,Math.floor(Math.min(...all)/2)*2),x=i=>L+i*(W-L-R)/(rows.length-1),y=v=>T+(hi-v)*(H-T-B)/(hi-lo),zero=y(0);
  const svg=el('svg',{viewBox:'0 0 '+W+' '+H,role:'img','aria-label':'Piyasanın 6 ve 12 ay için fiyatladığı Fed faiz adımı sayısı'});
  for(let v=lo;v<=hi;v++){let yy=y(v);svg.append(el('line',{x1:L,y1:yy,x2:W-R,y2:yy,class:v===0?'fut-zero':'fut-grid'}));let t=el('text',{x:L-12,y:yy+5,'text-anchor':'end',class:'fut-axis-label'});t.textContent=String(v).replace('-','−');svg.append(t)}
  let step=Math.max(1,Math.floor(rows.length/8));for(let i=0;i<rows.length;i+=step){let xx=x(i);svg.append(el('line',{x1:xx,y1:T,x2:xx,y2:H-B,class:'fut-grid fut-vertical'}));let t=el('text',{x:xx,y:H-B+28,'text-anchor':'middle',class:'fut-axis-label'});t.textContent=date(rows[i].date);svg.append(t)}
  function poly(key,cls){svg.append(el('polyline',{points:rows.map((d,i)=>x(i)+','+y(d[key])).join(' '),class:cls}))}
  function fill(key,cls,pos){let run=[];const flush=()=>{if(run.length){let pts=run.map(p=>p[0]+','+p[1]).join(' ');svg.append(el('polygon',{points:run[0][0]+','+zero+' '+pts+' '+run.at(-1)[0]+','+zero,class:cls}));run=[]}};
   rows.forEach((d,i)=>{let v=d[key];if(pos?v>=0:v<0)run.push([x(i),y(v)]);else flush()});flush()}
  fill('moves12m','fut-fill-12-positive',true);fill('moves12m','fut-fill-12-negative',false);fill('moves6m','fut-fill-6-positive',true);fill('moves6m','fut-fill-6-negative',false);poly('moves12m','fut-line-12');poly('moves6m','fut-line-6');
  rows.forEach((d,i)=>{let w=Math.max(4,(W-L-R)/(rows.length-1));let hit=el('rect',{x:x(i)-w/2,y:T,width:w,height:H-T-B,fill:'transparent'});hit.onmouseenter=e=>show(e,d);hit.onmousemove=move;hit.onmouseleave=hide;svg.append(hit)});
  host.replaceChildren(svg);let last=rows.at(-1);document.getElementById('fed-futures-last').textContent='Son veri: '+date(last.date)+' · 6 ay '+val(last.moves6m)+' adım · 12 ay '+val(last.moves12m)+' adım';document.getElementById('fed-futures-updated').textContent='Tarihçe: '+date(rows[0].date)+' – '+date(last.date)+' · '+rows.length+' işlem günü';
 }
 function show(e,d){let t=document.getElementById('fed-futures-tooltip');t.innerHTML='<b>'+date(d.date)+'</b><br><span class="tip6">6 ay:</span> '+val(d.moves6m)+' adım<br><span class="tip12">12 ay:</span> '+val(d.moves12m)+' adım<br>Efektif faiz: '+Number(d.effr).toFixed(2)+'%';t.hidden=false;move(e)}
 function move(e){let t=document.getElementById('fed-futures-tooltip');t.style.left=Math.min(e.clientX+14,innerWidth-220)+'px';t.style.top=Math.min(e.clientY+14,innerHeight-120)+'px'}
 function hide(){document.getElementById('fed-futures-tooltip').hidden=true}
 fetch('data/fed-futures-expectations.json?v='+Date.now()).then(r=>{if(!r.ok)throw Error();return r.json()}).then(d=>draw(d.rows||[])).catch(()=>{document.getElementById('fed-futures-chart').textContent='Günlük Fed Funds vadeli işlem verisi henüz oluşturulmadı.'});
})();