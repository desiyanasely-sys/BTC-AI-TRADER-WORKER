const $=id=>document.getElementById(id);
const formatWIB=value=>{if(!value)return "—";const date=new Date(value);if(Number.isNaN(date.getTime()))return String(value);return new Intl.DateTimeFormat("id-ID",{timeZone:"Asia/Jakarta",day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).format(date)+" WIB";};
const usd=n=>Number.isFinite(Number(n))?"$"+Number(n).toLocaleString("en-US",{maximumFractionDigits:2}):"—";
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let currentPrice=null,currentInterval="15m",paper={balance:10000,position:null,history:[]},chartData=[];
function setPage(name){document.querySelectorAll(".page").forEach(p=>p.classList.toggle("active",p.id==="page-"+name));document.querySelectorAll(".nav-btn").forEach(b=>b.classList.toggle("active",b.dataset.page===name));if(name==="chart")drawChart();if(name==="journal")loadJournal();if(name==="settings"){loadSettings();loadMission();}if(name==="learning")loadLearning();}
document.querySelectorAll(".nav-btn").forEach(b=>b.addEventListener("click",()=>setPage(b.dataset.page)));
let marketRequestSequence=0;
async function market(){
 const requestId=++marketRequestSequence;
 const put=(id,value)=>{const el=$(id);if(el)el.textContent=value;};
 put("liveState","CONNECTING");
 try{
  const response=await fetch("/api/market?ts="+Date.now(),{cache:"no-store",signal:AbortSignal.timeout(18000)});
  const payload=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(payload.detail||payload.error||("Market API HTTP "+response.status));
  const d=payload;
  if(!d||!d.availability||!Number.isFinite(Number(d.price))||Number(d.price)<=0)throw new Error("API merespons, tetapi harga BTC tidak valid.");
  if(requestId!==marketRequestSequence)return;
  currentPrice=Number(d.price);
  put("price",usd(currentPrice));
  put("change",d.change24hPct==null?"—":(Number(d.change24hPct)>=0?"+":"")+Number(d.change24hPct).toFixed(2)+"% / 24H");
  put("change24",d.change24hPct==null?"—":Number(d.change24hPct).toFixed(2)+"%");
  put("oi",d.openInterestContracts==null?"—":Number(d.openInterestContracts).toLocaleString("en-US"));
  put("oi24",d.oiChange24hPct==null?"INCOMPLETE":(Number(d.oiChange24hPct)>=0?"+":"")+Number(d.oiChange24hPct).toFixed(4)+"%");
  put("funding",d.fundingRate==null?"—":(Number(d.fundingRate)*100).toFixed(6)+"%");
  put("mark",d.markPrice==null?"—":usd(d.markPrice));
  put("feed",(d.source||"Perpetual feed")+" · "+(d.availability.core?"Connected":"Partial"));
  put("note",d.note||"Market data received.");
  renderPaper();
  put("liveState",d.availability.core?"LIVE":d.availability.ticker?"PARTIAL":"UNAVAILABLE");
 }catch(error){
  if(requestId!==marketRequestSequence)return;
  put("liveState","UNAVAILABLE");
  put("feed","Market feed error");
  put("note",error?.message||String(error));
 }
}
async function loadChart(interval=currentInterval){
 currentInterval=interval;
 const status=$("chartStatus");
 if(status)status.textContent="Menghubungkan ke Bybit Futures…";
 try{
  const response=await fetch("/api/chart?interval="+encodeURIComponent(currentInterval)+"&limit=180",{cache:"no-store",signal:AbortSignal.timeout(25000)});
  const payload=await response.json();
  if(!response.ok)throw Error(payload.detail||payload.error||("Chart API "+response.status));
  const next=Array.isArray(payload.candles)?payload.candles:[];
  if(!next.length)throw Error("No candles returned for "+currentInterval);
  chartData=next;drawChart();
  if(status)status.textContent="BTCUSDT · "+currentInterval+" · "+chartData.length+" candles · "+(payload.source||"source unavailable");
  $("chartUpdated").textContent="Updated "+formatWIB(payload.capturedAt);
  $("lastCandle").textContent="Last close "+usd(chartData.at(-1).close);
 }catch(error){if(status)status.textContent="Chart unavailable ("+currentInterval+"): "+error.message}
}
function drawChart(){const canvas=$("btcChart");if(!canvas||!chartData.length)return;const rect=canvas.getBoundingClientRect(),dpr=window.devicePixelRatio||1,w=Math.max(300,rect.width),h=360;canvas.width=w*dpr;canvas.height=h*dpr;const ctx=canvas.getContext("2d");ctx.scale(dpr,dpr);ctx.clearRect(0,0,w,h);const left=12,right=82,top=16,bottom=30,plotW=w-left-right,plotH=h-top-bottom;const min=Math.min(...chartData.map(c=>c.low)),max=Math.max(...chartData.map(c=>c.high)),pad=(max-min)*.06||1,lo=min-pad,hi=max+pad;const y=v=>top+(hi-v)/(hi-lo)*plotH;ctx.font="11px system-ui";ctx.strokeStyle="#263449";ctx.fillStyle="#91a0b7";ctx.lineWidth=1;for(let i=0;i<=5;i++){const yy=top+i*plotH/5,val=hi-i*(hi-lo)/5;ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(w-right+4,yy);ctx.stroke();ctx.fillText(val.toLocaleString("en-US",{maximumFractionDigits:0}),w-right+10,yy+4)}const step=plotW/chartData.length,candleW=Math.max(2,Math.min(9,step*.62));chartData.forEach((c,i)=>{const x=left+i*step+step/2,up=c.close>=c.open,color=up?"#27c997":"#ed6b78";ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(x,y(c.high));ctx.lineTo(x,y(c.low));ctx.stroke();const topY=y(Math.max(c.open,c.close)),bodyH=Math.max(1,Math.abs(y(c.open)-y(c.close)));ctx.fillRect(x-candleW/2,topY,candleW,bodyH)});const last=chartData.at(-1),lastY=y(last.close);ctx.setLineDash([4,4]);ctx.strokeStyle=last.close>=last.open?"#27c997":"#ed6b78";ctx.beginPath();ctx.moveTo(left,lastY);ctx.lineTo(w-right+3,lastY);ctx.stroke();ctx.setLineDash([]);ctx.fillStyle="#17263a";ctx.fillRect(w-right+5,lastY-10,70,20);ctx.fillStyle="#edf3ff";ctx.fillText(usd(last.close),w-right+9,lastY+4);const vols=chartData.slice(-40);const vMax=Math.max(...vols.map(c=>c.volume),1);const vw=plotW/vols.length;vols.forEach((c,i)=>{const bh=c.volume/vMax*30;ctx.fillStyle=c.close>=c.open?"#27c99755":"#ed6b7855";ctx.fillRect(left+i*vw,h-22-bh,Math.max(1,vw-1),bh)})}
document.querySelectorAll("[data-interval]").forEach(button=>{
 button.addEventListener("click",event=>{
  event.preventDefault();
  const interval=button.dataset.interval;
  if(!interval)return;
  document.querySelectorAll("[data-interval]").forEach(item=>item.classList.toggle("selected",item===button));
  loadChart(interval);
 });
});
window.addEventListener("resize",()=>drawChart());
async function runAiBrain(){const status=$("aiBrainStatus"),result=$("aiBrainResult");status.textContent="GPT Sol sedang menjalankan siklus paper trading…";result.textContent="Menganalisis data pasar mentah secara independen; 8 Rule dan News tidak digunakan.";try{const r=await fetch("/api/ai/cycle",{method:"POST"}),d=await r.json();if(!r.ok)throw Error(d.detail||d.error||"GPT Sol cycle failed");if(d.status==="position_opened"){status.textContent="GPT Sol membuka posisi paper "+d.side+".";result.innerHTML="<b>ENTRY PAPER TERBUKA: "+esc(d.side)+"</b><p>Entry: "+usd(d.entryPrice)+" · Margin: "+usd(d.margin)+" · Leverage: "+esc(d.leverage)+"x</p><p>Stop Loss: "+usd(d.stopLossPrice)+" · Take Profit: "+usd(d.takeProfitPrice)+"</p><p>Anggaran risiko: "+usd(d.riskBudget)+"</p><small>Tidak ada transaksi uang sungguhan.</small>";await loadJournal()}else if(d.status==="no_entry"){status.textContent="GPT Sol memilih WAIT; belum ada entry yang layak.";result.innerHTML="<b>KEPUTUSAN: WAIT</b><p>"+esc(d.reason||"Setup belum memenuhi syarat.")+"</p><p><b>Data belum tersedia:</b> "+esc((d.missingData||[]).join(" · "))+"</p><small>GPT Sol akan mengevaluasi kembali pada siklus berikutnya.</small>"}else{status.textContent="Siklus GPT Sol: "+esc(d.status||"selesai");result.textContent=JSON.stringify(d,null,2);await loadJournal()}}catch(e){status.textContent="GPT Sol belum berhasil menjalankan siklus";result.textContent=e.message}}
async function loadLearning(){
 const status=$("learningStatus");if(status)status.textContent="Memuat data pembelajaran dari Cloudflare D1…";
 try{
  const r=await fetch("/api/ai/learning?ts="+Date.now(),{cache:"no-store"}),d=await r.json();if(!r.ok)throw Error(d.error||"Learning API "+r.status);
  const s=d.summary||{},put=(id,v)=>{if($(id))$(id).textContent=v;};
  put("learnDecisions",s.decisions??0);put("learnLogs",s.learningEntries??0);put("learnTrades",s.closedTrades??0);put("learnWinRate",s.winRatePct==null?"—":Number(s.winRatePct).toFixed(1)+"%");put("learnPnl",usd(s.realizedPnl||0));put("learnExperiments",s.experiments??0);
  const exp=$("learningExperiments"),logs=$("learningLogs"),dec=$("learningDecisions");
  exp.innerHTML=(d.experiments||[]).length?d.experiments.map(x=>'<tr><td>'+esc(formatWIB(x.created_at))+'</td><td>'+esc(x.name||"—")+'</td><td>'+esc(x.hypothesis||"—")+'</td><td>'+esc(x.status||"—")+'</td><td>'+esc(x.conclusion||x.next_action||"Belum dievaluasi")+'</td></tr>').join(""):'<tr><td colspan="5">Belum ada eksperimen tercatat.</td></tr>';
  logs.innerHTML=(d.learningLog||[]).length?d.learningLog.map(x=>'<tr><td>'+esc(formatWIB(x.created_at))+'</td><td>'+esc(x.event_type||"—")+'</td><td>'+esc(x.market_bias||"—")+'</td><td>'+(x.confidence==null?"—":esc(x.confidence)+"%")+'</td><td>'+esc(x.lesson||"—")+'</td><td>'+esc(x.next_experiment||"—")+'</td></tr>').join(""):'<tr><td colspan="6">Belum ada learning log. Jalankan GPT Sol atau tunggu siklus otomatis berikutnya.</td></tr>';
  dec.innerHTML=(d.decisions||[]).length?d.decisions.map(x=>'<tr><td>'+esc(x.generated_at||"—")+'</td><td>'+esc(x.decision||"—")+'</td><td>'+esc(x.confidence??"—")+'%</td><td>'+esc(x.reason||"—")+'</td></tr>').join(""):'<tr><td colspan="4">Belum ada keputusan.</td></tr>';
  if(status)status.textContent="Data diperbarui "+formatWIB(d.generatedAt)+". Win rate hanya menghitung paper trade yang sudah ditutup; akurasi prediksi arah belum dihitung.";
 }catch(e){if(status)status.textContent="Gagal memuat Learning Center: "+e.message;}
}
$("refreshLearning").addEventListener("click",loadLearning);
$("runAiBrain").addEventListener("click",runAiBrain);
async function health(){try{$("worker").textContent=(await(await fetch("/api/health")).json()).ok?"Online":"Offline"}catch{$("worker").textContent="Offline"}}
async function loadJournal(){try{const r=await fetch("/api/journal");if(!r.ok)throw Error("Journal API "+r.status);paper=await r.json();renderPaper()}catch(e){$("paperStatus").textContent=e.message}}
function renderPaper(){if(!$("paperBalance"))return;const minPaperMargin=Math.ceil(Number(paper.balance)*0.10*100)/100;const marginInput=$("paperSize");if(marginInput){marginInput.min=String(minPaperMargin);if(Number(marginInput.value)<minPaperMargin)marginInput.value=String(minPaperMargin);}$("paperBalance").textContent=usd(paper.balance);const pos=paper.position;if(pos&&currentPrice){const p=(currentPrice-Number(pos.entry_price))*(pos.side==="LONG"?1:-1)*Number(pos.quantity);$("paperPosition").innerHTML='<b class="'+(p>=0?"bullish":"bearish")+'">'+esc(pos.side)+'</b> · Entry '+usd(pos.entry_price)+' · Current '+usd(currentPrice)+' · Margin '+usd(pos.margin)+' · Unrealized PnL <b class="'+(p>=0?"bullish":"bearish")+'">'+usd(p)+'</b>'}else $("paperPosition").textContent="No open paper position.";const closed=paper.history||[],wins=closed.filter(t=>Number(t.pnl)>0).length,realized=closed.reduce((s,t)=>s+Number(t.pnl||0),0);$("tradeCount").textContent=closed.length;$("winRate").textContent=closed.length?(wins/closed.length*100).toFixed(1)+"%":"—";$("realizedPnl").textContent=usd(realized);$("paperLong").disabled=!!pos;$("paperShort").disabled=!!pos;$("paperClose").disabled=!pos;const rows=closed.map(t=>{let ev={};try{ev=JSON.parse(t.evaluation||"{}")}catch{}return '<tr><td>'+esc(t.closed_at?formatWIB(t.closed_at):"—")+'</td><td><b>'+esc(t.side)+'</b></td><td>'+usd(t.entry_price)+'</td><td>'+usd(t.exit_price)+'</td><td>'+usd(t.margin)+'</td><td>'+esc(t.leverage)+'x</td><td class="'+(Number(t.pnl)>=0?"bullish":"bearish")+'">'+usd(t.pnl)+'</td></tr><tr><td colspan="7"><small>Alasan: '+esc(t.reason||"Tidak tercatat")+' · Strategi: '+esc(t.strategy_version||"—")+' · Evaluasi: '+esc(ev.outcome||"—")+' · ROI margin: '+(Number.isFinite(Number(ev.returnOnMarginPct))?Number(ev.returnOnMarginPct).toFixed(2)+"%":"—")+(ev.note?" · "+esc(ev.note):"")+'</small></td></tr>'}).join("");$("tradeJournal").innerHTML=rows||'<tr><td colspan="7">Belum ada transaksi yang ditutup.</td></tr>'}
async function openPaper(side){const margin=Number($("paperSize").value),leverage=Number($("paperLeverage").value),max=Number(window.aiSettings?.maxLeverage||3),minMargin=Number(paper.balance)*0.10;if(!Number.isFinite(margin)||margin<minMargin||!Number.isInteger(leverage)||leverage<5||leverage>max){$("paperStatus").textContent="Margin minimal 10% dari equity paper ("+usd(minMargin)+") dan leverage minimal 5x; batas maksimum "+max+"x sesuai pengaturan AI.";return} $("paperStatus").textContent="Membuka posisi simulasi…";try{const r=await fetch("/api/paper/open",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({side,margin,leverage,reason:"Manual paper trade opened from Trade Journal. AI rationale will be attached when AI execution is connected.",strategyVersion:"manual-v1"})}),d=await r.json();if(!r.ok)throw Error(d.error||"Open failed");paper=d;renderPaper();$("paperStatus").textContent=side+" paper position opened. No live order sent."}catch(e){$("paperStatus").textContent=e.message}}
async function closePaper(){$("paperStatus").textContent="Menutup posisi…";try{const r=await fetch("/api/paper/close",{method:"POST"}),d=await r.json();if(!r.ok)throw Error(d.error||"Close failed");paper=d;renderPaper();$("paperStatus").textContent="Posisi ditutup dan jurnal tersimpan di Cloudflare D1."}catch(e){$("paperStatus").textContent=e.message}}
$("paperLong").addEventListener("click",()=>openPaper("LONG"));$("paperShort").addEventListener("click",()=>openPaper("SHORT"));$("paperClose").addEventListener("click",closePaper);$("refreshJournal").addEventListener("click",loadJournal);
$("downloadKnowledgeBackup").addEventListener("click",async()=>{const button=$("downloadKnowledgeBackup");button.disabled=true;button.textContent="Preparing…";try{const response=await fetch("/api/knowledge/backup",{cache:"no-store"});if(!response.ok){const data=await response.json().catch(()=>({}));throw Error(data.error||"Backup export failed: HTTP "+response.status)}const blob=await response.blob(),url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download="gpt-sol-knowledge-backup.json";document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);button.textContent="Backup downloaded"}catch(error){button.textContent="Backup failed";alert(error.message)}finally{button.disabled=false;setTimeout(()=>{button.textContent="Download GPT Sol Backup"},2500)}});
window.aiSettings=null;
async function loadMission(){try{const r=await fetch("/api/ai/mission");if(!r.ok)throw Error("Mission API "+r.status);const d=await r.json();$("aiMission").value=d.command||"";$("missionStatus").textContent=d.updatedAt?"Tersimpan · "+formatWIB(d.updatedAt):"Belum ada perintah aktif."}catch(e){$("missionStatus").textContent=e.message}}
$("saveMission").addEventListener("click",async()=>{const command=$("aiMission").value.trim();$("missionStatus").textContent="Menyimpan…";try{const r=await fetch("/api/ai/mission",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({command})});const d=await r.json();if(!r.ok)throw Error(d.error||"Gagal menyimpan perintah");$("missionStatus").textContent=d.updatedAt?"Perintah tersimpan · "+new Date(d.updatedAt).toLocaleString("id-ID"):"Perintah dihapus."; }catch(e){$("missionStatus").textContent=e.message}});
async function loadSettings(){try{const r=await fetch("/api/ai/settings");if(!r.ok)throw Error("Settings API "+r.status);const s=await r.json();window.aiSettings=s;$("paperLeverage").min=5;if(Number($("paperLeverage").value)<5)$("paperLeverage").value=5;$("aiEnabled").checked=s.enabled;$("aiMode").value=s.mode;$("allowLong").checked=s.allowedDirections.includes("LONG");$("allowShort").checked=s.allowedDirections.includes("SHORT");$("minConfidence").value=s.minConfidence;$("confidenceValue").textContent=s.minConfidence+"%";$("maxLeverage").value=String(s.maxLeverage);$("riskPct").value=s.riskPerTradePct;$("requireNews").checked=s.requireNewsConfirmation;$("settingsState").textContent="Synced · "+(s.updatedAt||"default");$("paperLeverage").max=s.maxLeverage}catch(e){$("settingsState").textContent=e.message}}
$("minConfidence").addEventListener("input",e=>$("confidenceValue").textContent=e.target.value+"%");
$("saveSettings").addEventListener("click",async()=>{const dirs=[];if($("allowLong").checked)dirs.push("LONG");if($("allowShort").checked)dirs.push("SHORT");const body={enabled:$("aiEnabled").checked,mode:$("aiMode").value,allowedDirections:dirs,minConfidence:Number($("minConfidence").value),maxLeverage:Number($("maxLeverage").value),riskPerTradePct:Number($("riskPct").value),requireNewsConfirmation:$("requireNews").checked};$("saveMessage").textContent="Saving…";try{const r=await fetch("/api/ai/settings",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}),d=await r.json();if(!r.ok)throw Error(d.error||"Save failed");window.aiSettings=d;$("settingsState").textContent="Saved · "+new Date(d.updatedAt).toLocaleString("id-ID");$("saveMessage").textContent="Settings saved to Cloudflare D1.";$("paperLeverage").max=d.maxLeverage}catch(e){$("saveMessage").textContent=e.message}});


market();loadChart();health();loadJournal();loadSettings();loadMission();setInterval(market,30000);setInterval(()=>{if($("page-chart")?.classList.contains("active"))loadChart()},30000);setInterval(loadJournal,60000);
