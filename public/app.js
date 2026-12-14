const $=x=>document.getElementById(x),usd=n=>Number.isFinite(n)?"$"+n.toLocaleString("en-US",{maximumFractionDigits:2}):"—",esc=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));let currentPrice=null;
async function market(){try{const r=await fetch("/api/market");if(!r.ok)throw Error("Market API unavailable");const d=await r.json();currentPrice=d.price;$("price").textContent=usd(d.price);$("change").textContent=d.change24hPct==null?"24H unavailable":d.change24hPct.toFixed(2)+"% / 24H";$("change24").textContent=d.change24hPct==null?"—":d.change24hPct.toFixed(2)+"%";$("oi").textContent=d.openInterestContracts?.toLocaleString("en-US")??"Unknown";$("funding").textContent=d.fundingRate==null?"Unknown":(d.fundingRate*100).toFixed(4)+"%";$("mark").textContent=usd(d.markPrice);$("feed").textContent=d.availability.ticker&&d.availability.premiumIndex?"Connected":"Partial";$("note").textContent=d.note;renderPaper()}catch(e){$("feed").textContent="Unavailable";$("note").textContent=e.message}}
function fillList(id,items){$(id).innerHTML=items.length?items.map(x=>"<li>"+esc(x)+"</li>").join(""):"<li>Belum ada catatan.</li>"}
async function analysis(){try{const r=await fetch("/api/analysis");if(!r.ok)throw Error("Analysis API unavailable");const d=await r.json(),a=d.analysis,m=d.market;$("decision").textContent=a.decision;$("confidence").textContent="Confidence "+a.confidence+"%";$("regime").textContent=a.regime;$("rule").textContent=a.rule==null?"INCOMPLETE":"RULE "+a.rule;$("newsBias").textContent=a.newsSentiment.toUpperCase();$("reason").textContent=a.reason;fillList("evidence",a.evidence);fillList("counterEvidence",a.counterEvidence);$("analysisTime").textContent="Updated "+new Date(a.generatedAt).toLocaleString("id-ID")+" · OI 24H "+(m.oiChange24hPct==null?"unavailable":m.oiChange24hPct.toFixed(2)+"%")}catch(e){$("decision").textContent="WAIT";$("reason").textContent=e.message}}
async function news(){try{const r=await fetch("/api/news");if(!r.ok)throw Error("RSS unavailable");const d=await r.json();$("news").innerHTML=d.headlines.slice(0,8).map(n=>'<div class="item"><a target="_blank" rel="noopener noreferrer" href="'+esc(n.link)+'">'+esc(n.title)+'</a><div class="meta">'+esc(n.source)+' · <b class="'+n.sentiment+'">'+n.sentiment.toUpperCase()+'</b></div></div>').join("")||"No headlines"}catch(e){$("news").textContent=e.message}}
async function health(){try{$("worker").textContent=(await(await fetch("/api/health")).json()).ok?"Online":"Offline"}catch{$("worker").textContent="Offline"}}
let paper={balance:10000,position:null,history:[]};
async function loadPaper(){const response=await fetch("/api/paper/state");if(!response.ok)throw Error("Paper database unavailable");const state=await response.json();paper={balance:Number(state.balance),position:state.position,history:state.history||[]};renderPaper()}
function pnl(pos,price){return (price-Number(pos.entry_price))*(pos.side==="LONG"?1:-1)*Number(pos.quantity)}
function renderPaper(){
 $("paperBalance").textContent=usd(paper.balance);
 const pos=paper.position;
 if(pos&&currentPrice){const profit=pnl(pos,currentPrice);$("paperPosition").innerHTML='<b class="'+(profit>=0?"bullish":"bearish")+'">'+pos.side+'</b> · Entry '+usd(Number(pos.entry_price))+' · Current '+usd(currentPrice)+' · Margin '+usd(Number(pos.margin))+' · PnL <b class="'+(profit>=0?"bullish":"bearish")+'">'+usd(profit)+'</b>'}
 else $("paperPosition").textContent="No open paper position.";
 $("paperLong").disabled=!!pos;$("paperShort").disabled=!!pos;$("paperClose").disabled=!pos;
 const trades=paper.history,wins=trades.filter(t=>Number(t.pnl)>0).length,realized=trades.reduce((sum,t)=>sum+Number(t.pnl||0),0);
 $("tradeCount").textContent=trades.length;$("winRate").textContent=trades.length?(wins/trades.length*100).toFixed(1)+"%":"—";$("realizedPnl").textContent=usd(realized);
 $("tradeJournal").innerHTML=trades.length?trades.slice(0,10).map(t=>'<div class="journal-row"><b>'+esc(t.side)+'</b><span>'+new Date(t.closed_at).toLocaleString("id-ID")+'</span><strong class="'+(Number(t.pnl)>=0?"bullish":"bearish")+'">'+usd(Number(t.pnl))+'</strong></div>').join(""):"Belum ada transaksi.";
}
async function openPaper(side){
 const margin=Number($("paperSize").value),leverage=Number($("paperLeverage").value);
 if(!Number.isFinite(margin)||margin<10||!Number.isInteger(leverage)||leverage<1||leverage>20){$("paperStatus").textContent="Periksa margin (min $10) dan leverage (1–20x).";return}
 $("paperStatus").textContent="Membuka posisi simulasi…";
 try{const response=await fetch("/api/paper/open",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({side,margin,leverage})});const result=await response.json();if(!response.ok)throw Error(result.error||"Gagal membuka posisi");paper={balance:Number(result.balance),position:result.position,history:result.history||[]};$("paperStatus").textContent=side+" paper berhasil dibuka. Tidak ada order nyata.";renderPaper()}catch(e){$("paperStatus").textContent=e.message}
}
async function closePaper(){
 $("paperStatus").textContent="Menutup posisi simulasi…";
 try{const response=await fetch("/api/paper/close",{method:"POST"});const result=await response.json();if(!response.ok)throw Error(result.error||"Gagal menutup posisi");paper={balance:Number(result.balance),position:result.position,history:result.history||[]};$("paperStatus").textContent="Posisi paper ditutup dan jurnal disimpan di Cloudflare D1.";renderPaper()}catch(e){$("paperStatus").textContent=e.message}
}
$("paperLong").addEventListener("click",()=>openPaper("LONG"));$("paperShort").addEventListener("click",()=>openPaper("SHORT"));$("paperClose").addEventListener("click",closePaper);
loadPaper().catch(e=>{$("paperStatus").textContent=e.message});
market();analysis();news();health();renderPaper();setInterval(market,30000);setInterval(analysis,60000);setInterval(news,300000);
