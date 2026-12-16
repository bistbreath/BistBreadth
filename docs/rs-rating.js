(() => {
 const rowsNode=document.getElementById("rs-rows");
 const statusNode=document.getElementById("rs-status");
 const metaNode=document.getElementById("rs-meta");
 const titleNode=document.getElementById("rs-title");
 const methodNode=document.getElementById("rs-method");
 const buttons=[...document.querySelectorAll("[data-period]")];
 const viewButtons=[...document.querySelectorAll("[data-view]")];
 const exportButton=document.getElementById("rs-export-tv");
 const tableHead=document.querySelector(".rs-table thead");
 let stockRows=[],sectorRows=[],viopRows=[],period="3m",sortKey="3m",sortDirection="desc",view="stocks",expandedSector="",asOf="",sectorAsOf="",updatedAt="",refreshing=false;
 const numberFormat=new Intl.NumberFormat("tr-TR",{maximumFractionDigits:0});
 const val=(row,key)=>row.ratings?.[key]==null?"—":numberFormat.format(row.ratings[key]);
 const tone=(row,key)=>row.ratings?.[key]==null?"":row.ratings[key]>=70?"strong":row.ratings[key]<30?"weak":"";
 const escapeHtml=value=>String(value??"").replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
 function textCompare(a,b){
   return String(a??"").localeCompare(String(b??""),"tr",{numeric:true,sensitivity:"base"});
 }
 function sortRows(rows){
   return [...rows].sort((a,b)=>{
     if(sortKey==="ticker"||sortKey==="sector"||sortKey==="subsector"){
       const av=sortKey==="ticker"?(a.ticker||a.sector):sortKey==="subsector"?(a.subsector||""):(a.sector||a.ticker);
       const bv=sortKey==="ticker"?(b.ticker||b.sector):sortKey==="subsector"?(b.subsector||""):(b.sector||b.ticker);
       const comparison=textCompare(av,bv);
       if(comparison)return sortDirection==="asc"?comparison:-comparison;
       return textCompare(a.ticker||a.sector,b.ticker||b.sector);
     }
     const av=a.ratings?.[sortKey],bv=b.ratings?.[sortKey];
     if(av==null&&bv==null)return textCompare(a.ticker||a.sector,b.ticker||b.sector);
     if(av==null)return 1;if(bv==null)return -1;
     return (sortDirection==="asc"?av-bv:bv-av)||textCompare(a.ticker||a.sector,b.ticker||b.sector);
   });
 }
 function rankMap(rows){
   return new Map([...rows]
     .filter(row=>row.ratings?.[period]!=null)
     .sort((a,b)=>(b.ratings[period]-a.ratings[period])||textCompare(a.ticker||a.sector,b.ticker||b.sector))
     .map((row,index)=>[row.ticker||row.sector,index+1]));
 }
 function textSortHeader(label,key){
   const active=sortKey===key;
   const arrow=active?(sortDirection==="asc"?" ▲":" ▼"):"";
   const order=active?(sortDirection==="asc"?"ascending":"descending"):"none";
   return '<th aria-sort="'+order+'"><button type="button" class="rs-sort-button" data-sort-key="'+key+'" aria-label="'+label+' sütununa göre alfabetik sırala">'+label+arrow+'</button></th>';
 }
 function ratingHeaders(){
   return ["1m","3m","6m"].map((key,index)=>{
     const label=["RS 1A","RS 3A","RS 6A"][index];
     const active=sortKey===key;
     const arrow=active?(sortDirection==="asc"?" ▲":" ▼"):"";
     return '<th aria-sort="'+(active?(sortDirection==="asc"?"ascending":"descending"):"none")+'"><button type="button" class="rs-sort-button" data-sort-key="'+key+'" aria-label="'+label+' sütununa göre sırala">'+label+arrow+'</button></th>';
   }).join("");
 }
 function ratingCells(row){
   return ["1m","3m","6m"].map(key=>'<td><span class="rs-value '+tone(row,key)+'">'+val(row,key)+'</span></td>').join("");
 }
 function render(){
   const source=view==="sectors"?sectorRows:view==="viop"?viopRows:stockRows;
   const sorted=sortRows(source);
   const ranks=rankMap(source);
   if(view==="sectors"){
     titleNode.textContent="BIST sektörleri • XU100 karşılaştırması";
     methodNode.textContent="Sektör puanı, o sektördeki güncel XUTUM hisselerinin eşit ağırlıklı XU100’e göre ortalama performansının sektörler arasındaki yüzdelik sırasıdır. Hisse listesini görmek için sektöre basın.";
     tableHead.innerHTML='<tr><th>Rank</th>'+textSortHeader("Sektör / Hisse","sector")+textSortHeader("Alt Sektör","subsector")+ratingHeaders()+'</tr>';
     rowsNode.innerHTML=sorted.map((sector,index)=>{
       const isOpen=expandedSector===sector.sector;
       const parent='<tr class="rs-sector-parent"><td class="rs-rank">'+(ranks.get(sector.sector)??"—")+'</td><td class="rs-sector-name"><button type="button" class="rs-sector-link" data-sector-name="'+escapeHtml(sector.sector)+'" aria-expanded="'+isOpen+'" aria-label="'+escapeHtml(sector.sector)+(isOpen?" hisselerini kapat":" sektöründeki hisseleri göster")+'"><span class="rs-sector-caret" aria-hidden="true">'+(isOpen?"−":"+")+'</span>'+escapeHtml(sector.sector)+'</button></td><td class="rs-subsector">—</td>'+ratingCells(sector)+'</tr>';
       if(!isOpen)return parent;
       const members=sortRows(stockRows.filter(row=>row.sector===sector.sector));
       const memberRanks=rankMap(members);
       const children=members.map(row=>'<tr class="rs-sector-stock-row"><td class="rs-rank">'+(memberRanks.get(row.ticker)??"—")+'</td><td class="rs-sector-stock">'+escapeHtml(row.ticker)+'</td><td class="rs-subsector">'+escapeHtml(row.subsector||"—")+'</td>'+ratingCells(row)+'</tr>').join("");
       return parent+children;
     }).join("");
     rowsNode.querySelectorAll("[data-sector-name]").forEach(button=>button.addEventListener("click",()=>{
       const name=button.dataset.sectorName;
       expandedSector=expandedSector===name?"":name;
       render();
     }));
   }else if(view==="viop"){
     titleNode.textContent="VİOP varlıkları • XU100 karşılaştırması";
     methodNode.textContent="VİOP pay vadeli dayanakları ve TRALT/TRMET kıymetli maden sertifikaları gösterilir. RS puanı, ilgili dönemde varlığın XU100’e göre performansının tüm güncel XUTUM içindeki yüzdelik sırasıdır.";
     tableHead.innerHTML='<tr><th>Rank</th>'+textSortHeader("Hisse Kodu","ticker")+textSortHeader("Sektör","sector")+textSortHeader("Alt Sektör","subsector")+ratingHeaders()+'</tr>';
     rowsNode.innerHTML=sorted.map((row,index)=>'<tr><td class="rs-rank">'+(ranks.get(row.ticker)??"—")+'</td><td class="rs-ticker">'+escapeHtml(row.ticker)+'</td><td class="rs-sector">'+escapeHtml(row.sector||"—")+'</td><td class="rs-subsector">'+escapeHtml(row.subsector||"—")+'</td>'+ratingCells(row)+'</tr>').join("");
   }else{
     titleNode.textContent="BIST hisseleri • XU100 karşılaştırması";
     methodNode.textContent="RS Rating, ilgili dönemde hissenin XU100’e göre performansının mevcut XUTUM hisseleri içindeki yüzdelik sırasıdır. 100 en güçlü, 0 en zayıf göreli performansı gösterir. Sıralama seçilen döneme göre yapılır.";
     tableHead.innerHTML='<tr><th>Rank</th>'+textSortHeader("Hisse Kodu","ticker")+textSortHeader("Sektör","sector")+textSortHeader("Alt Sektör","subsector")+ratingHeaders()+'</tr>';
     rowsNode.innerHTML=sorted.map((row,index)=>'<tr><td class="rs-rank">'+(ranks.get(row.ticker)??"—")+'</td><td class="rs-ticker">'+escapeHtml(row.ticker)+'</td><td class="rs-sector">'+escapeHtml(row.sector||"—")+'</td><td class="rs-subsector">'+escapeHtml(row.subsector||"—")+'</td>'+ratingCells(row)+'</tr>').join("");
   }
   buttons.forEach(button=>button.classList.toggle("active",button.dataset.period===period));
   viewButtons.forEach(button=>button.classList.toggle("active",button.dataset.view===view));
   if(exportButton)exportButton.hidden=view!=="stocks";
   const shownDate=view==="sectors"?sectorAsOf:asOf;
   metaNode.textContent="Veri tarihi: "+new Intl.DateTimeFormat("tr-TR",{dateStyle:"long",timeZone:"UTC"}).format(new Date(shownDate+"T12:00:00Z"))+" • Referans: XU100 • "+(view==="sectors"?"Sektör evreni: güncel XUTUM":view==="viop"?"VİOP pay ve kıymetli maden sertifikası dayanakları":"Hisse evreni: güncel XUTUM");
   if(view==="sectors"){
     const openCount=stockRows.filter(row=>row.sector===expandedSector).length;
     statusNode.textContent=expandedSector?expandedSector+" altında "+openCount+" hisse gösteriliyor.":sorted.length+" sektör hazır. Hisseleri açmak için bir sektöre basın.";
   }else if(view==="viop"){
     statusNode.textContent=viopRows.length+" VİOP varlığı için RS Rating hazır.";
   }else{
     statusNode.textContent=stockRows.length+" hisse için RS Rating hazır • "+stockRows.filter(row=>Number(row.ratings?.["1m"])>80).length+" hissede 1A RS >80.";
   }
 }
 buttons.forEach(button=>button.addEventListener("click",()=>{period=button.dataset.period;sortKey=period;sortDirection="desc";render()}));
 tableHead.addEventListener("click",event=>{
   const button=event.target.closest("[data-sort-key]");
   if(!button)return;
   const key=button.dataset.sortKey;
   if(sortKey===key)sortDirection=sortDirection==="desc"?"asc":"desc";
   else{sortKey=key;sortDirection=(key==="ticker"||key==="sector"||key==="subsector")?"asc":"desc"}
   render();
 });
 viewButtons.forEach(button=>button.addEventListener("click",()=>{
   view=button.dataset.view;
   if(view!=="sectors")expandedSector="";
   render();
 }));
 exportButton?.addEventListener("click",()=>{
   const symbols=stockRows.filter(row=>Number(row.ratings?.["1m"])>80).map(row=>"BIST:"+row.ticker);
   if(!symbols.length){statusNode.textContent="1A RS puanı 80 üzerinde hisse bulunamadı.";return;}
   const blob=new Blob([symbols.join(",")],{type:"text/plain;charset=utf-8"});
   const url=URL.createObjectURL(blob),link=document.createElement("a");
   link.href=url;link.download="bist-rs-1-ay-80-ustu.txt";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
   statusNode.textContent=symbols.length+" hisse TradingView için TXT olarak indirildi.";
 });
 async function refreshRatings(silent=false){
   if(refreshing||document.visibilityState==="hidden")return;
   refreshing=true;
   try{
     const response=await fetch("data/rs_ratings.json?refresh="+Date.now(),{cache:"no-store"});
     if(!response.ok)throw new Error("RS verisi henüz yayımlanmamış");
     const data=await response.json();
     if(data.updated_at===updatedAt)return;
     updatedAt=data.updated_at||data.as_of||"";
     stockRows=data.rows||[];
     sectorRows=data.sector_rows||[];
     viopRows=data.viop_rows||[];
     asOf=data.as_of;
     sectorAsOf=data.sector_as_of||data.as_of;
     if(exportButton)exportButton.disabled=false;
     const sectorButton=viewButtons.find(button=>button.dataset.view==="sectors");
     if(sectorButton)sectorButton.disabled=!sectorRows.length;
     const viopButton=viewButtons.find(button=>button.dataset.view==="viop");
     if(viopButton)viopButton.disabled=!viopRows.length;
     render();
   }catch(error){
     if(!silent){statusNode.textContent=error.message;metaNode.textContent="Veri kaynağı bekleniyor."}
   }finally{refreshing=false}
 }
 refreshRatings();
 setInterval(()=>refreshRatings(true),60000);
 document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")refreshRatings(true)});
})();