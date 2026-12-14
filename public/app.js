const $=x=>document.getElementById(x),usd=n=>Number.isFinite(n)?"$"+n.toLocaleString("en-US",{maximumFractionDigits:2}):"—",esc=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));let currentPrice=null;
async function market(){try{const r=await fetch("/api/market");if(!r.ok)throw Error("Market API unavailable");const d=await r.json();currentPrice=d.price;$("price").textContent=usd(d.price);$("change").textContent=d.change24hPct==null?"24H unavailable":d.change24hPct.toFixed(2)+"% / 24H";$("change24").textContent=d.change24hPct==null?"—":d.change24hPct.toFixed(2)+"%";$("oi").textContent=d.openInterestContracts?.toLocaleString("en-US")??"Unknown";$("funding").textContent=d.fundingRate==null?"Unknown":(d.fundingRate*100).toFixed(4)+"%";$("mark").textContent=usd(d.markPrice);$("feed").textContent=d.availability.ticker&&d.availability.premiumIndex?"Connected":"Partial";$("note").textContent=d.note;renderPaper()}catch(e){$("feed").textContent="Unavailable";$("note").textContent=e.message}}
function fillList(id,items){$(id).innerHTML=items.length?items.map(x=>"<li>"+esc(x)+"</li>").join(""):"<li>Belum ada catatan.</li>"}
async function analysis(){try{const r=await fetch("/api/analysis");if(!r.ok)throw Error("Analysis API unavailable");const d=await r.json(),a=d.analysis,m=d.market;$("decision").textContent=a.decision;$("confidence").textContent="Confidence "+a.confidence+"%";$("regime").textContent=a.regime;$("rule").textContent=a.rule==null?"INCOMPLETE":"RULE "+a.rule;$("newsBias").textContent=a.newsSentiment.toUpperCase();$("reason").textContent=a.reason;fillList("evidence",a.evidence);fillList("counterEvidence",a.counterEvidence);$("analysisTime").textContent="Updated "+new Date(a.generatedAt).toLocaleString("id-ID")+" · OI 24H "+(m.oiChange24hPct==null?"unavailable":m.oiChange24hPct.toFixed(2)+"%")}catch(e){$("decision").textContent="WAIT";$("reason").textContent=e.message}}
async function news(){try{const r=await fetch("/api/news");if(!r.ok)throw Error("RSS unavailable");const d=await r.json();$("news").innerHTML=d.headlines.slice(0,8).map(n=>'<div class="item"><a target="_blank" rel="noopener noreferrer" href="'+esc(n.link)+'">'+esc(n.title)+'</a><div class="meta">'+esc(n.source)+' · <b class="'+n.sentiment+'">'+n.sentiment.toUpperCase()+'</b></div></div>').join("")||"No headlines"}catch(e){$("news").textContent=e.message}}
async function health(){try{$("worker").textContent=(await(await fetch("/api/health")).json()).ok?"Online":"Offline"}catch{$("worker").textContent="Offline"}}
const STORE="btc-ai-trader-paper-v1";
function loadPaper(){try{return JSON.parse(localStorage.getItem(STORE))||{balance:10000,position:null,history:[]}}catch{return{balance:10000,position:null,history:[]}}}
let paper=loadPaper();
function savePaper(){localStorage.setItem(STORE,JSON.stringify(paper))}
function pnl(pos,price){return (price-pos.entryPrice)*(pos.side==="LONG"?1:-1)*pos.quantity}
function renderPaper(){
 $("paperBalance").textContent=usd(paper.balance);
 const pos=paper.position;
 if(pos&&currentPrice){
  const profit=pnl(pos,currentPrice);
  $("paperPosition").innerHTML='<b class="'+(profit>=0?"bullish":"bearish")+'">'+pos.side+'</b> · Entry '+usd(pos.entryPrice)+' · Current '+usd(currentPrice)+' · Size '+usd(pos.notional)+' · PnL <b class="'+(profit>=0?"bullish":"bearish")+'">'+usd(profit)+'</b>';
 }
 $("paperLong").disabled=!!pos;$("paperShort").disabled=!!pos;$("paperClose").disabled=!pos;
 const trades=paper.history, wins=trades.filter(t=>t.pnl>0).length, realized=trades.reduce((sum,t)=>sum+t.pnl,0);
 $("tradeCount").textContent=trades.length;$("winRate").textContent=trades.length?(wins/trades.length*100).toFixed(1)+"%":"—";$("realizedPnl").textContent=usd(realized);
 $("tradeJournal").innerHTML=trades.length?trades.slice(0,8).map(t=>'<div class="journal-row"><b>'+t.side+'</b><span>'+new Date(t.closedAt).toLocaleString("id-ID")+'</span><strong class="'+(t.pnl>=0?"bullish":"bearish")+'">'+usd(t.pnl)+'</strong></div>').join(""):"Belum ada transaksi.";
}
function openPaper(side){
 if(paper.position)return;
 const margin=Number($("paperSize").value),leverage=Number($("paperLeverage").value);
 if(!currentPrice||!Number.isFinite(margin)||margin<10||!Number.isInteger(leverage)||leverage<1||leverage>20){$("paperStatus").textContent="Periksa harga, ukuran posisi (min $10), dan leverage (1–20x).";return}
 if(margin>paper.balance){$("paperStatus").textContent="Saldo paper tidak mencukupi.";return}
 const notional=margin*leverage;
 paper.balance-=margin;
 paper.position={side,entryPrice:currentPrice,margin,leverage,notional,quantity:notional/currentPrice,openedAt:new Date().toISOString()};
 savePaper();$("paperStatus").textContent=side+" paper dibuka pada "+usd(currentPrice)+". Tidak ada order nyata.";renderPaper();
}
function closePaper(){
 const pos=paper.position;if(!pos||!currentPrice)return;
 const profit=pnl(pos,currentPrice);
 paper.balance+=pos.margin+profit;
 paper.history.unshift({side:pos.side,entryPrice:pos.entryPrice,exitPrice:currentPrice,margin:pos.margin,leverage:pos.leverage,pnl:profit,openedAt:pos.openedAt,closedAt:new Date().toISOString()});
 paper.position=null;savePaper();$("paperStatus").textContent="Posisi paper ditutup. PnL: "+usd(profit);renderPaper();
}
$("paperLong").addEventListener("click",()=>openPaper("LONG"));$("paperShort").addEventListener("click",()=>openPaper("SHORT"));$("paperClose").addEventListener("click",closePaper);
$("resetPaper").addEventListener("click",()=>{if(!confirm("Reset saldo, posisi, dan seluruh jurnal paper trading di browser ini?"))return;paper={balance:10000,position:null,history:[]};savePaper();$("paperStatus").textContent="Paper account direset.";renderPaper()});
market();analysis();news();health();renderPaper();setInterval(market,30000);setInterval(analysis,60000);setInterval(news,300000);
