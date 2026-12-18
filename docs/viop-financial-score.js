(() => {
const tbody=document.getElementById('viop-score-rows');
const asof=document.getElementById('score-asof');
const summary=document.getElementById('score-summary');
const numberFmt=new Intl.NumberFormat('tr-TR',{maximumFractionDigits:1});
const CPI={'2025/12':0.3089,'2026/3':0.3087,'2026/6':0.3211,'2026/9':0.2973};
const pct=(current,prior)=>Number.isFinite(current)&&Number.isFinite(prior)&&prior>0?(current/prior-1)*100:null;
const median=values=>{const a=values.filter(Number.isFinite).sort((x,y)=>x-y);if(!a.length)return null;const m=Math.floor(a.length/2);return a.length%2?a[m]:(a[m-1]+a[m])/2;};
const growthScore=value=>Number.isFinite(value)?50+50*Math.tanh(Math.max(-100,Math.min(200,value))/60):null;
const clamp=value=>Math.max(0,Math.min(100,value));
const scoreTone=value=>!Number.isFinite(value)?'':value>=70?'strong':value<30?'weak':'';
const bankBalanceScore=row=>Number.isFinite(row.bankAssets)&&row.bankAssets>0&&Number.isFinite(row.equity)?clamp((row.equity/row.bankAssets*100-4)/8*100):null;
const industrialBalanceScore=row=>{
 const cash=(row.cash||0)+(row.financialInvestments||0),debt=row.shortTermDebt;
 if(!Number.isFinite(debt)||!Number.isFinite(cash))return null;
 const ratio=debt>0?cash/debt:Infinity;
 return !Number.isFinite(ratio)||ratio>=1.5?100:ratio<=0?0:ratio<=0.5?ratio*100:ratio<=1?50+(ratio-.5)*60:80+(ratio-1)*40;
};
const dataSeries=(company,key,row)=>{
 const aliases={interest:'bankNetInterestIncome',profit:'netProfit',sales:'sales',operating:'netOperatingProfit'};
 return row[aliases[key]];
};
function calc(company){
 const periods=company.periods||[]; const bank=company.isBank===true;
 const metrics=bank?['interest','profit']:['sales','operating'];
 const latest=periods.at(-1); if(!latest)return null;
 const rows=periods.map(row=>{
  const prev=periods.find(item=>item.quarter?.[0]===row.quarter?.[0]-1&&item.quarter?.[1]===row.quarter?.[1]);
  const result={row,rates:{},realRates:{}};
  for(const key of metrics){
   const cur=dataSeries(company,key,row),old=prev?dataSeries(company,key,prev):null;
   const rate=pct(cur,old); result.rates[key]=rate;
   const cpi=CPI[row.period];
   result.realRates[key]=company.inflationAccounting?.applied===false&&Number.isFinite(rate)&&Number.isFinite(cpi)
     ?((1+rate/100)/(1+cpi)-1)*100:rate;
  }
  return result;
 });
 const recent=rows.slice(-4);
 const scoreFor=adjusted=>{
  const pick=field=>recent.map(row=>row[adjusted?'realRates':'rates'][field]).filter(Number.isFinite);
  const level=bank
   ?(()=>{const a=growthScore(median(pick('interest'))),b=growthScore(median(pick('profit')));const vals=[a,b].filter(Number.isFinite);return vals.length?vals.reduce((x,y)=>x+y,0)/vals.length:null;})()
   :(()=>{const a=growthScore(median(pick('sales'))),b=growthScore(median(pick('operating')));return a==null?b:b==null?a:a*.35+b*.65;})();
  const valid=metrics.flatMap(field=>pick(field)); const consistency=valid.length?valid.filter(value=>value>0).length/valid.length*100:null;
  const balance=bank?bankBalanceScore(latest):industrialBalanceScore(latest);
  const parts=[{value:level,weight:.45},{value:consistency,weight:.25},{value:balance,weight:.30}].filter(part=>Number.isFinite(part.value));
  return parts.length?parts.reduce((sum,part)=>sum+part.value*part.weight,0)/parts.reduce((sum,part)=>sum+part.weight,0):null;
 };
 return {ticker:'',company,latest,score:scoreFor(true),raw:scoreFor(false),bank};
}
let rows=[],sortKey='score',sortDirection=-1;
const statusFor=company=>{
 const state=company.inflationAccounting;
 if(state?.applied===true)return ['Uygulanıyor','yes'];
 if(state?.applied===false)return ['Uygulanmıyor • TÜFE düzeltildi','no'];
 if(state?.expected===true)return ['TMS 29 kapsamında • teyit yok','pending'];
 return ['Belirtilmemiş','unknown'];
};
const periodText=period=>period||'—';
function render(){
 const sorted=[...rows].sort((a,b)=>{
  let av,bv;
  if(sortKey==='rank'){av=a.score;bv=b.score;}
  else if(sortKey==='score'){av=a.score;bv=b.score;}
  else if(sortKey==='ticker'){av=a.ticker;bv=b.ticker;}
  else if(sortKey==='sector'){av=a.sector;bv=b.sector;}
  else if(sortKey==='period'){av=a.latest?.period;bv=b.latest?.period;}
  else if(sortKey==='inflation'){av=a.inflationLabel;bv=b.inflationLabel;}
  else {av=a.score;bv=b.score;}
  const cmp=typeof av==='number'&&typeof bv==='number'?(av-bv):String(av??'').localeCompare(String(bv??''),'tr');
  return cmp*sortDirection||a.ticker.localeCompare(b.ticker);
 });
 tbody.innerHTML=sorted.map((item,index)=>{
  const score=item.score==null?'—':Math.round(item.score);
  const raw=item.raw==null?'—':Math.round(item.raw);
  return '<tr><td class="rank-cell">'+(index+1)+'</td><td><a class="score-company-link" href="financials.html?ticker='+encodeURIComponent(item.ticker)+'"><span class="score-ticker">'+item.ticker+(item.bank?' · Banka':'')+'</span><span class="score-name">'+item.company.name+'</span></a></td><td>'+item.sector+'</td><td>'+periodText(item.latest?.period)+'</td><td><span class="inflation-state '+item.inflationClass+'">'+item.inflationLabel+'</span></td><td><span class="score-pill '+scoreTone(item.score)+'">'+score+'</span><span class="score-raw '+scoreTone(item.raw)+'">('+raw+')</span></td></tr>';
 }).join('');
 document.querySelectorAll('[data-sort]').forEach(button=>button.textContent=button.dataset.label||button.textContent.replace(/[ ↑↓]$/,''));
}
document.querySelectorAll('[data-sort]').forEach(button=>{button.dataset.label=button.textContent;button.addEventListener('click',()=>{
 if(sortKey===button.dataset.sort)sortDirection*=-1;else{sortKey=button.dataset.sort;sortDirection=button.dataset.sort==='ticker'||button.dataset.sort==='sector'||button.dataset.sort==='inflation'?1:-1;}
 button.textContent=button.dataset.label+(sortDirection===1?' ↑':' ↓');render();
});});
Promise.all([fetch('./data/financials.json',{cache:'no-store'}).then(r=>{if(!r.ok)throw new Error('Finansal veriler yüklenemedi');return r.json();}),fetch('./data/rs_ratings.json',{cache:'no-store'}).then(r=>{if(!r.ok)throw new Error('VİOP listesi yüklenemedi');return r.json();})]).then(([financials,ratings])=>{
 const lookup=new Map((ratings.viop_rows||[]).map(row=>[row.ticker,row]));
 rows=(ratings.viop_rows||[]).map(item=>{
  const company=financials.companies[item.ticker];if(!company)return null;
  const result=calc(company);if(!result)return null;
  const [inflationLabel,inflationClass]=statusFor(company);
  return {...result,ticker:item.ticker,sector:item.sector||'—',inflationLabel,inflationClass};
 }).filter(Boolean);
 rows.sort((a,b)=>(b.score??-1)-(a.score??-1)||a.ticker.localeCompare(b.ticker));
 asof.textContent=(ratings.as_of?'Fiyat tarihi '+ratings.as_of+' • ':'')+rows.length+' / '+(ratings.viop_rows||[]).length+' VİOP hissesi';
 summary.innerHTML='<span>'+rows.length+' şirket puanlandı</span><span>'+rows.filter(row=>row.bank).length+' banka</span><span>Enflasyon muhasebesi durumu şirket bazında gösteriliyor</span>';
 render();
}).catch(error=>{asof.textContent='';tbody.innerHTML='<tr><td colspan="6" class="viop-score-status">'+error.message+'</td></tr>';});
})();