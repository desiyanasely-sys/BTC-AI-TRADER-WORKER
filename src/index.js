const HEADERS = {"content-type":"application/json; charset=utf-8","cache-control":"no-store"};
const json = (value,status=200) => new Response(JSON.stringify(value,null,2),{status,headers:HEADERS});
const BINANCE = "https://fapi.binance.com";

async function getJson(url){
  const response=await fetch(url,{headers:{"user-agent":"BTC-AI-Trader-Worker/1.0","accept":"application/json"},cf:{cacheTtl:10}});
  const raw=await response.text();
  if(!response.ok) throw new Error("Upstream HTTP "+response.status+" at "+new URL(url).hostname+": "+raw.slice(0,180));
  try{return JSON.parse(raw);}catch{throw new Error("Invalid JSON from "+new URL(url).hostname+": "+raw.slice(0,180));}
}
async function getBinanceJson(path){
  const hosts=["https://fapi.binance.com","https://fapi1.binance.com","https://fapi2.binance.com","https://fapi3.binance.com"];
  const errors=[];
  for(const host of hosts){try{return await getJson(host+path);}catch(error){errors.push(error.message);}}
  throw new Error("All Binance Futures endpoints failed: "+errors.join(" | "));
}
async function getOkxJson(path){
 const data=await getJson("https://openapi.okx.com"+path);
 if(data.code!=="0")throw new Error("OKX API "+data.code+": "+data.msg);
 return data.data||[];
}
function okxRowsToCandles(rows){
 return rows.slice().reverse().map(x=>({time:Math.floor(Number(x[0])/1000),open:Number(x[1]),high:Number(x[2]),low:Number(x[3]),close:Number(x[4]),volume:Number(x[5])}));
}
function okxRowsForIndicators(rows){return rows.slice().reverse();}
async function getLivePrice(){
 const rows=await getOkxJson("/api/v5/market/ticker?instId=BTC-USDT-SWAP");
 const price=Number(rows[0]?.last);
 if(!Number.isFinite(price)||price<=0)throw new Error("OKX SWAP ticker did not return a valid BTC-USDT-SWAP price");
 return price;
}
function ema(values,period){
  if(values.length<period) return null;
  const k=2/(period+1);
  let value=values.slice(0,period).reduce((a,b)=>a+b,0)/period;
  for(let i=period;i<values.length;i++) value=values[i]*k+value*(1-k);
  return value;
}
function rsi(values,period=14){
  if(values.length<=period) return null;
  let gains=0,losses=0;
  for(let i=1;i<=period;i++){const d=values[i]-values[i-1];if(d>0)gains+=d;else losses-=d;}
  let avgGain=gains/period,avgLoss=losses/period;
  for(let i=period+1;i<values.length;i++){const d=values[i]-values[i-1];avgGain=(avgGain*(period-1)+Math.max(d,0))/period;avgLoss=(avgLoss*(period-1)+Math.max(-d,0))/period;}
  if(avgLoss===0)return 100;
  return 100-(100/(1+avgGain/avgLoss));
}
function indicators(rows){
  const closes=rows.map(row=>Number(row[4])).filter(Number.isFinite);
  return {last:closes.at(-1)??null,ema20:ema(closes,20),ema50:ema(closes,50),ema200:ema(closes,200),rsi14:rsi(closes)};
}
function parseXmlValue(block,tag){
  const open="<"+tag, start=block.indexOf(open);
  if(start<0)return "";
  const contentStart=block.indexOf(">",start);
  const end=block.indexOf("</"+tag+">",contentStart+1);
  if(contentStart<0||end<0)return "";
  return block.slice(contentStart+1,end).replace("<![CDATA[","").replace("]]>","").replace(/<[^>]*>/g,"").replace(/&amp;/g,"&").replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&lt;/g,"<").replace(/&gt;/g,">").trim();
}
function parseRss(xml,source){
  const items=[];let cursor=0;
  while(items.length<8){
    const start=xml.indexOf("<item",cursor);if(start<0)break;
    const openEnd=xml.indexOf(">",start);const end=xml.indexOf("</item>",openEnd);
    if(openEnd<0||end<0)break;
    const block=xml.slice(openEnd+1,end);const title=parseXmlValue(block,"title");
    if(title)items.push({title,link:parseXmlValue(block,"link"),publishedAt:parseXmlValue(block,"pubDate"),source,sentiment:headlineSentiment(title)});
    cursor=end+7;
  }
  return items;
}
function headlineSentiment(title){
  const text=title.toLowerCase();
  const up=["approval","adoption","inflow","surge","rally","bullish","breakout","record high"];
  const down=["hack","ban","lawsuit","outflow","liquidation","crash","bearish","sell-off","exploit"];
  const bullish=up.some(word=>text.includes(word)),bearish=down.some(word=>text.includes(word));
  return bullish===bearish?"neutral":bullish?"bullish":"bearish";
}
const FEEDS=[
  "https://www.coindesk.com/arc/outboundfeeds/rss/",
  "https://cointelegraph.com/rss",
  "https://bitcoinmagazine.com/.rss/full/"
];
async function getNews(){
  const results=await Promise.allSettled(FEEDS.map(async url=>{
    const response=await fetch(url,{headers:{"user-agent":"BTC-AI-Trader-Worker/1.0"},cf:{cacheTtl:180}});
    if(!response.ok)throw new Error("RSS HTTP "+response.status);
    return parseRss(await response.text(),new URL(url).hostname);
  }));
  const headlines=results.flatMap(result=>result.status==="fulfilled"?result.value:[]);
  return {capturedAt:new Date().toISOString(),headlines,feedsAvailable:results.filter(x=>x.status==="fulfilled").length,feedsTotal:FEEDS.length,warning:"Sentimen berita memakai heuristik kata kunci judul, bukan pemahaman konteks artikel."};
}
function classifyRule(priceChange,oiChange,funding){
  if(priceChange==null||oiChange==null||funding==null)return null;
  const up=priceChange>=0,oiUp=oiChange>=0,fundingPositive=funding>=0;
  if(up&&oiUp)return fundingPositive?1:2;
  if(up&&!oiUp)return fundingPositive?3:4;
  if(!up&&!oiUp)return fundingPositive?6:5;
  return fundingPositive?8:7;
}
function regimeOf(market){
  const h=market.indicators1h;
  if(!h.ema20||!h.ema50||!h.ema200||market.change24hPct==null)return "DATA INCOMPLETE";
  const alignedBull=h.ema20>h.ema50&&h.ema50>h.ema200;
  const alignedBear=h.ema20<h.ema50&&h.ema50<h.ema200;
  if(alignedBull&&market.change24hPct>0.5)return "BULLISH TREND";
  if(alignedBear&&market.change24hPct< -0.5)return "BEARISH TREND";
  const spread=Math.abs(h.ema20-h.ema50)/h.ema50*100;
  if(Math.abs(market.change24hPct)<1.2&&spread<0.25)return "SIDEWAYS";
  return "TRANSITION / MIXED";
}
function analyze(market,news){
  const rule=classifyRule(market.change24hPct,market.oiChange24hPct,market.fundingRate);
  const regime=regimeOf(market),evidence=[],counterEvidence=[],missing=[];
  const m15=market.indicators15m,h1=market.indicators1h;
  if(rule==null)missing.push("Data arah OI 24 jam atau funding belum tersedia.");
  if(market.change24hPct!=null)evidence.push("Perubahan harga 24 jam "+market.change24hPct.toFixed(2)+"%.");
  if(market.oiChange24hPct!=null)evidence.push("Perubahan open interest 24 jam "+market.oiChange24hPct.toFixed(2)+"%.");
  if(market.fundingRate!=null)evidence.push("Funding rate "+(market.fundingRate*100).toFixed(4)+"%.");
  evidence.push("Market regime: "+regime+".");
  const bullishTech=!!(m15.ema20&&m15.ema50&&h1.ema20&&h1.ema50&&m15.ema20>m15.ema50&&h1.ema20>h1.ema50);
  const bearishTech=!!(m15.ema20&&m15.ema50&&h1.ema20&&h1.ema50&&m15.ema20<m15.ema50&&h1.ema20<h1.ema50);
  if(bullishTech)evidence.push("EMA 20 berada di atas EMA 50 pada 15m dan 1h.");
  if(bearishTech)evidence.push("EMA 20 berada di bawah EMA 50 pada 15m dan 1h.");
  if(!bullishTech&&!bearishTech)counterEvidence.push("Konfirmasi EMA 15m dan 1h belum searah.");
  if(m15.rsi14!=null){evidence.push("RSI 15m "+m15.rsi14.toFixed(1)+".");if(m15.rsi14>75)counterEvidence.push("RSI 15m tinggi; risiko mengejar harga meningkat.");if(m15.rsi14<25)counterEvidence.push("RSI 15m sangat rendah; risiko pantulan meningkat.");}
  const sentimentCounts={bullish:0,bearish:0,neutral:0};
  for(const item of news.headlines)sentimentCounts[item.sentiment]=(sentimentCounts[item.sentiment]||0)+1;
  const dominantNews=sentimentCounts.bullish>sentimentCounts.bearish?"bullish":sentimentCounts.bearish>sentimentCounts.bullish?"bearish":"neutral";
  if(news.headlines.length)evidence.push("Sentimen headline sementara: "+dominantNews+" ("+JSON.stringify(sentimentCounts)+").");
  let decision="WAIT",reason="Belum ada kombinasi lengkap dengan konfirmasi yang cukup.",confidence=0;
  if(rule===1||rule===2){
    if(regime==="BULLISH TREND"&&bullishTech&&m15.rsi14!=null&&m15.rsi14>=40&&m15.rsi14<=72&&dominantNews==="bullish"){
      decision="LONG";reason="Rule "+rule+" didukung regime bullish, EMA multi-timeframe, RSI, dan headline bullish.";confidence=78;
    }else{
      reason="Rule "+rule+" terdeteksi, tetapi filter regime/teknikal/berita belum lengkap atau belum searah.";
      if(dominantNews!=="bullish")counterEvidence.push("Filter berita LONG belum terpenuhi: sentimen headline bukan bullish.");
    }
  }else if(rule===8){
    if(regime==="BEARISH TREND"&&bearishTech&&m15.rsi14!=null&&m15.rsi14>=28&&m15.rsi14<=60&&dominantNews!=="bullish"){
      decision="SHORT";reason="Rule 8 didukung regime bearish, EMA multi-timeframe, RSI, dan tidak ada dominasi headline bullish.";confidence=78;
    }else{
      reason="Rule 8 terdeteksi, tetapi konfirmasi regime/teknikal/berita belum lengkap.";
      if(dominantNews==="bullish")counterEvidence.push("Headline bullish menjadi penahan untuk SHORT.");
    }
  }else if(rule===7){
    reason="Rule 7 terdeteksi. Perlu validasi pantulan pertama dan struktur swing sebelum SHORT.";
    counterEvidence.push("Deteksi siklus pantulan pertama belum diimplementasikan.");
  }else if(rule!=null){
    reason="Rule "+rule+" tercatat sebagai kondisi pasar, tetapi bukan setup utama LONG/SHORT pada versi engine ini.";
  }
  if(missing.length){decision="WAIT";confidence=0;counterEvidence.push(...missing);}
  if(decision==="WAIT"&&confidence===0)confidence=rule==null?0:35;
  return {engine:"BTC AI Trader decision engine v1.0",generatedAt:new Date().toISOString(),decision,confidence,rule,regime,reason,evidence,counterEvidence,missingData:missing,newsSentiment:dominantNews,newsCounts:sentimentCounts,risk:{mode:"paper-only",liveOrdersEnabled:false,stopLossTakeProfit:"Not configured; no order is created by this analysis endpoint."},disclaimer:"Rule-based explainable baseline, not an autonomous language-model opinion. Signals are not financial advice."};
}
async function getMarket(){
 const [tickerR,fundingR,oiR,markR,k15R,k1hR]=await Promise.allSettled([
  getOkxJson("/api/v5/market/ticker?instId=BTC-USDT-SWAP"),
  getOkxJson("/api/v5/public/funding-rate?instId=BTC-USDT-SWAP"),
  getOkxJson("/api/v5/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP"),
  getOkxJson("/api/v5/public/mark-price?instType=SWAP&instId=BTC-USDT-SWAP"),
  getOkxJson("/api/v5/market/candles?instId=BTC-USDT-SWAP&bar=15m&limit=220"),
  getOkxJson("/api/v5/market/candles?instId=BTC-USDT-SWAP&bar=1H&limit=220")
 ]);
 const ticker=tickerR.status==="fulfilled"?tickerR.value[0]:null;
 const funding=fundingR.status==="fulfilled"?fundingR.value[0]:null;
 const oi=oiR.status==="fulfilled"?oiR.value[0]:null;
 const mark=markR.status==="fulfilled"?markR.value[0]:null;
 const rows15=k15R.status==="fulfilled"?k15R.value:[],rows1h=k1hR.status==="fulfilled"?k1hR.value:[];
 const last=Number(ticker?.last),open=Number(ticker?.open24h),markPrice=Number(mark?.markPx);
 const fundingRate=Number(funding?.fundingRate);
 return {symbol:"BTC-USDT-SWAP",source:"OKX USDT-margined perpetual public API",capturedAt:new Date().toISOString(),price:Number.isFinite(last)?last:null,change24hPct:Number.isFinite(last)&&Number.isFinite(open)&&open>0?(last-open)/open*100:null,quoteVolume24h:Number(ticker?.volCcy24h)||null,markPrice:Number.isFinite(markPrice)?markPrice:null,fundingRate:Number.isFinite(fundingRate)?fundingRate:null,openInterestContracts:Number(oi?.oi)||null,oiChange24hPct:null,indicators15m:indicators(okxRowsForIndicators(rows15)),indicators1h:indicators(okxRowsForIndicators(rows1h)),availability:{ticker:!!ticker,premiumIndex:!!funding,openInterest:!!oi,oiHistory:false,klines15m:rows15.length>0,klines1h:rows1h.length>0},note:"Market data uses OKX BTC-USDT-SWAP perpetual. OI 24h change is not available from the current endpoint and is left blank rather than estimated."};
}

async function paperState(env){
 const account=await env.DB.prepare("SELECT balance FROM paper_account WHERE id=1").first();
 const trades=await env.DB.prepare("SELECT id,side,entry_price,exit_price,margin,leverage,quantity,pnl,status,opened_at,closed_at FROM paper_trades ORDER BY id DESC LIMIT 100").all();
 return {balance:Number(account?.balance??10000),position:trades.results.find(t=>t.status==="open")||null,history:trades.results.filter(t=>t.status==="closed"),storage:"Cloudflare D1"};
}
async function paperOpen(request,env){
 const body=await request.json();
 const side=body.side,margin=Number(body.margin),leverage=Number(body.leverage);
 const settings=await readAiSettings(env);
 if(!settings.enabled)return json({error:"AI Trader is disabled in settings."},403);
 if(!settings.allowedDirections.includes(side))return json({error:"This direction is disabled in AI Trader settings."},403);
 if(!Number.isInteger(leverage)||leverage>settings.maxLeverage)return json({error:"Leverage exceeds the configured maximum of "+settings.maxLeverage+"x."},400);
 if(!["LONG","SHORT"].includes(side)||!Number.isFinite(margin)||margin<10||!Number.isInteger(leverage)||leverage<1||leverage>20)return json({error:"Invalid side, margin (min 10), or leverage (1-20)."},400);
 const price=await getLivePrice();
 const account=await env.DB.prepare("SELECT balance FROM paper_account WHERE id=1").first();
 const existing=await env.DB.prepare("SELECT id FROM paper_trades WHERE status='open' LIMIT 1").first();
 if(existing)return json({error:"A paper position is already open."},409);
 if(!account||Number(account.balance)<margin)return json({error:"Insufficient paper balance."},400);
 const quantity=margin*leverage/price;
 const now=new Date().toISOString();
 await env.DB.batch([
  env.DB.prepare("UPDATE paper_account SET balance=balance-? WHERE id=1").bind(margin),
  env.DB.prepare("INSERT INTO paper_trades(side,entry_price,margin,leverage,quantity,status,opened_at) VALUES(?,?,?,?,?,'open',?)").bind(side,price,margin,leverage,quantity,now)
 ]);
 return json(await paperState(env),201);
}
async function paperClose(env){
 const position=await env.DB.prepare("SELECT * FROM paper_trades WHERE status='open' LIMIT 1").first();
 if(!position)return json({error:"No open paper position."},409);
 const exitPrice=await getLivePrice();
 const direction=position.side==="LONG"?1:-1;
 const pnl=(exitPrice-Number(position.entry_price))*direction*Number(position.quantity);
 const now=new Date().toISOString();
 await env.DB.batch([
  env.DB.prepare("UPDATE paper_trades SET exit_price=?,pnl=?,status='closed',closed_at=? WHERE id=? AND status='open'").bind(exitPrice,pnl,now,position.id),
  env.DB.prepare("UPDATE paper_account SET balance=balance+? WHERE id=1").bind(Number(position.margin)+pnl)
 ]);
 return json(await paperState(env));
}


async function readAiSettings(env){
 const row=await env.DB.prepare("SELECT enabled,mode,allowed_directions,min_confidence,max_leverage,risk_per_trade_pct,require_news_confirmation,updated_at FROM ai_settings WHERE id=1").first();
 return {enabled:Boolean(row?.enabled??1),mode:row?.mode??"assisted",allowedDirections:(row?.allowed_directions??"LONG,SHORT").split(","),minConfidence:Number(row?.min_confidence??70),maxLeverage:Number(row?.max_leverage??3),riskPerTradePct:Number(row?.risk_per_trade_pct??1),requireNewsConfirmation:Boolean(row?.require_news_confirmation??1),updatedAt:row?.updated_at??null};
}
async function saveAiSettings(request,env){
 const body=await request.json();
 const enabled=body.enabled===true?1:body.enabled===false?0:null;
 const mode=["assisted","autonomous-paper"].includes(body.mode)?body.mode:null;
 const directions=Array.isArray(body.allowedDirections)?body.allowedDirections.filter(x=>["LONG","SHORT"].includes(x)):null;
 const minConfidence=Number(body.minConfidence),maxLeverage=Number(body.maxLeverage),risk=Number(body.riskPerTradePct);
 const news=body.requireNewsConfirmation===true?1:body.requireNewsConfirmation===false?0:null;
 if(enabled===null||!mode||!directions||directions.length===0||!Number.isInteger(minConfidence)||minConfidence<0||minConfidence>100||!Number.isInteger(maxLeverage)||maxLeverage<1||maxLeverage>20||!Number.isFinite(risk)||risk<=0||risk>10||news===null)return json({error:"Invalid AI settings."},400);
 const now=new Date().toISOString();
 await env.DB.prepare("UPDATE ai_settings SET enabled=?,mode=?,allowed_directions=?,min_confidence=?,max_leverage=?,risk_per_trade_pct=?,require_news_confirmation=?,updated_at=? WHERE id=1").bind(enabled,mode,directions.join(","),minConfidence,maxLeverage,risk,news,now).run();
 return json(await readAiSettings(env));
}
async function getChart(url){
 const map={"1m":"1m","5m":"5m","15m":"15m","1h":"1H","4h":"4H","1d":"1D"};
 const label=map[url.searchParams.get("interval")]?url.searchParams.get("interval"):"15m",bar=map[label];
 const requested=Number(url.searchParams.get("limit")||160),limit=Math.min(300,Math.max(50,Number.isInteger(requested)?requested:160));
 const rows=await getOkxJson("/api/v5/market/candles?instId=BTC-USDT-SWAP&bar="+bar+"&limit="+limit);
 if(!rows.length)throw new Error("OKX returned no BTC-USDT-SWAP candles for "+label);
 const candles=okxRowsToCandles(rows);
 if(candles.some(x=>![x.time,x.open,x.high,x.low,x.close,x.volume].every(Number.isFinite)))throw new Error("OKX returned malformed candle data");
 return {symbol:"BTC-USDT-SWAP",market:"OKX USDT Perpetual Swap",interval:label,source:"OKX public market API",candles,capturedAt:new Date().toISOString()};
}

export default {async fetch(request,env){
  const url=new URL(request.url);
  try{
    if(url.pathname==="/api/chart"&&request.method==="GET")return json(await getChart(url));
    if(url.pathname==="/api/ai/settings"&&request.method==="GET")return json(await readAiSettings(env));
    if(url.pathname==="/api/ai/settings"&&request.method==="POST")return await saveAiSettings(request,env);
    if(url.pathname==="/api/journal"&&request.method==="GET")return json(await paperState(env));
    if(url.pathname==="/api/paper/state"&&request.method==="GET")return json(await paperState(env));
    if(url.pathname==="/api/paper/open"&&request.method==="POST")return await paperOpen(request,env);
    if(url.pathname==="/api/paper/close"&&request.method==="POST")return await paperClose(env);
    if(url.pathname==="/api/health")return json({ok:true,service:"BTC AI Trader Worker",runtime:"Cloudflare Workers",mode:"paper-trading-only",timestamp:new Date().toISOString()});
    if(url.pathname==="/api/market")return json(await getMarket());
    if(url.pathname==="/api/news")return json(await getNews());
    if(url.pathname==="/api/analysis"){
      const [market,news,settings]=await Promise.all([getMarket(),getNews(),readAiSettings(env)]);
      const analysis=analyze(market,news);
      if(!settings.enabled||!settings.allowedDirections.includes(analysis.decision)||analysis.confidence<settings.minConfidence){if(analysis.decision!=="WAIT")analysis.counterEvidence.push("Keputusan ditahan oleh konfigurasi AI Trader.");analysis.decision="WAIT";}
      analysis.settingsApplied={enabled:settings.enabled,mode:settings.mode,minConfidence:settings.minConfidence,allowedDirections:settings.allowedDirections};
      return json({market,analysis,settings});
    }
    if(url.pathname==="/api/telegram/test"&&request.method==="POST"){
      if(!env.TELEGRAM_BOT_TOKEN||!env.TELEGRAM_CHAT_ID)return json({ok:false,error:"Telegram secrets not configured"},400);
      const response=await fetch("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/sendMessage",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:env.TELEGRAM_CHAT_ID,text:"BTC AI Trader Worker: test notification berhasil."})});
      const result=await response.json();return json({ok:response.ok&&result.ok,telegram:result},response.ok?200:502);
    }
    return env.ASSETS.fetch(request);
  }catch(error){return json({error:"Worker request failed",detail:error.message},500);}
}};
