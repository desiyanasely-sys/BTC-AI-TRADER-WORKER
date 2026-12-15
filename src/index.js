const HEADERS = {"content-type":"application/json; charset=utf-8","cache-control":"no-store"};
const json = (value,status=200) => new Response(JSON.stringify(value,null,2),{status,headers:HEADERS});
const BINANCE = "https://fapi.binance.com";

async function getJson(url){
  const response=await fetch(url,{headers:{"user-agent":"BTC-AI-Trader-Worker/1.0","accept":"application/json"},cf:{cacheTtl:10},signal:AbortSignal.timeout(7000)});
  const raw=await response.text();
  if(!response.ok) throw new Error("Upstream HTTP "+response.status+" at "+new URL(url).hostname+": "+raw.slice(0,180));
  try{return JSON.parse(raw);}catch{throw new Error("Invalid JSON from "+new URL(url).hostname+": "+raw.slice(0,180));}
}
async function getBinanceJson(path,env){
  if(env?.BINANCE_RELAY_URL&&env?.BINANCE_RELAY_TOKEN){
    const base=String(env.BINANCE_RELAY_URL).replace(/\/+$/,"");
    const response=await fetch(base+"/binance?path="+encodeURIComponent(path),{
      headers:{"authorization":"Bearer "+env.BINANCE_RELAY_TOKEN,"accept":"application/json"},
      signal:AbortSignal.timeout(12000)
    });
    const raw=await response.text();
    if(!response.ok)throw new Error("Railway Binance relay HTTP "+response.status+": "+raw.slice(0,500));
    try{return JSON.parse(raw);}catch{throw new Error("Invalid JSON from Railway Binance relay: "+raw.slice(0,300));}
  }
  const hosts=["https://fapi.binance.com","https://fapi1.binance.com","https://fapi2.binance.com","https://fapi3.binance.com"];
  const errors=[];
  for(const host of hosts){
    try{return await getJson(host+path);}catch(error){
      errors.push(error.message);
      // A 403 is an access-policy block, not a transient host failure.
      // Retrying every Binance alias wastes the Worker subrequest budget;
      // move directly to the existing OKX/Bybit fallbacks.
      if(String(error.message||error).includes("HTTP 403"))break;
    }
  }
  throw new Error("Binance Futures unavailable without exhausting host retries: "+errors.join(" | "));
}
async function getOkxJson(path){
 const cache=caches.default,cooldownKey=new Request("https://okx-cooldown.internal/global",{method:"GET"});
 const cooldown=await cache.match(cooldownKey);
 if(cooldown){const saved=await cooldown.json();if(saved.__cooldown)return [];}
 for(const host of ["https://openapi.okx.com","https://www.okx.com"]){
  const url=host+path,cacheKey=new Request(url,{method:"GET"}),cached=await cache.match(cacheKey);
  if(cached){const saved=await cached.json();if(saved.code==="0")return saved.data||[];if(saved.__cooldown)continue;}
  try{
   const data=await getJson(url);
   if(data.code!=="0")throw new Error("OKX API "+data.code+": "+data.msg);
   await cache.put(cacheKey,new Response(JSON.stringify(data),{headers:{"content-type":"application/json","cache-control":"public, max-age=60"}}));
   return data.data||[];
  }catch(error){
   const message=String(error.message||error);
   if(message.includes("HTTP 429")||message.includes("50011")){
    await cache.put(cooldownKey,new Response(JSON.stringify({__cooldown:"OKX rate limit aktif"}),{headers:{"content-type":"application/json","cache-control":"public, max-age=120"}}));
    return [];
   }
  }
 }
 return [];
}
async function getBybitJson(path){
 const errors=[];
 // Indonesia-specific hostname is the documented regional API domain.
 for(const host of ["https://api.bybit.id","https://api.bytick.com","https://api.bybit.com"]){
  try{
   const payload=await getJson(host+path);
   if(Number(payload.retCode)!==0)throw new Error("Bybit API "+payload.retCode+": "+payload.retMsg);
   return payload.result||{};
  }catch(error){errors.push(String(error.message||error));}
 }
 throw new Error("Semua domain Bybit gagal: "+errors.join(" | "));
}
function okxRowsToCandles(rows){
 return rows.slice().reverse().map(x=>({time:Math.floor(Number(x[0])/1000),open:Number(x[1]),high:Number(x[2]),low:Number(x[3]),close:Number(x[4]),volume:Number(x[5])}));
}
function okxRowsForIndicators(rows){return rows.slice().reverse();}
function summarizeOiHistory(rows,valueKey,timestampKey){
 const valid=(Array.isArray(rows)?rows:[]).map(row=>{
  const rawValue=row?.[valueKey]??row?.oiCcy??row?.oiUsd??row?.oi??row?.sumOpenInterest??row?.sumOpenInterestValue;
  const rawTime=row?.[timestampKey]??row?.ts??row?.timestamp??row?.time;
  let at=Number(rawTime);
  if(Number.isFinite(at)&&at>0&&at<1e12)at*=1000;
  return {at,value:Number(rawValue)};
 }).filter(x=>Number.isFinite(x.at)&&Number.isFinite(x.value)&&x.value>0)
 .sort((x,y)=>x.at-y.at).filter((x,i,arr)=>i===0||x.at>arr[i-1].at);
 const first=valid[0],last=valid.at(-1),firstAt=first?.at??null,lastAt=last?.at??null,lastValue=last?.value??null;
 const spanHours=firstAt!=null&&lastAt!=null?(lastAt-firstAt)/3600000:null;
 const ageHours=lastAt!=null?(Date.now()-lastAt)/3600000:null;
 const targetAt=lastAt!=null?lastAt-86400000:null;
 let baselineValue=null,baselineOffsetHours=null,baselineGapHours=null,baselineAt=null;
 if(targetAt!=null){
  let before=null,after=null;
  for(const point of valid){if(point.at<=targetAt)before=point;if(point.at>=targetAt){after=point;break;}}
  if(before&&after&&before!==after){
   baselineGapHours=(after.at-before.at)/3600000;
   if(baselineGapHours<=3){const f=(targetAt-before.at)/(after.at-before.at);baselineValue=before.value+(after.value-before.value)*f;baselineAt=targetAt;baselineOffsetHours=0;}
  }else{
   const nearest=before||after;
   if(nearest){baselineOffsetHours=Math.abs(nearest.at-targetAt)/3600000;if(baselineOffsetHours<=1.5){baselineValue=nearest.value;baselineAt=nearest.at;}}
  }
 }
 const change24hPct=baselineValue>0&&lastValue!=null?(lastValue-baselineValue)/baselineValue*100:null;
 const complete=valid.length>=2&&spanHours>=22.5&&ageHours>=0&&ageHours<=3&&baselineValue!=null&&change24hPct!=null;
 return {points:valid.length,baseline:baselineValue,last:lastValue,baselineAt:baselineAt?new Date(baselineAt).toISOString():null,lastAt:lastAt?new Date(lastAt).toISOString():null,spanHours:spanHours==null?null:Number(spanHours.toFixed(2)),measuredHours:baselineAt!=null&&lastAt!=null?Number(((lastAt-baselineAt)/3600000).toFixed(2)):null,baselineOffsetHours:baselineOffsetHours==null?null:Number(baselineOffsetHours.toFixed(2)),baselineGapHours:baselineGapHours==null?null:Number(baselineGapHours.toFixed(2)),ageHours:ageHours==null?null:Number(ageHours.toFixed(2)),change24hPct:complete?change24hPct:null,complete,method:"normalized OI fields with 24h timestamp baseline"};
}
function marketStructure(rows){
 let ordered=(Array.isArray(rows)?rows:[]).slice();
 if(ordered.length>1&&Number(ordered[0]?.[0])>Number(ordered.at(-1)?.[0]))ordered.reverse();
 const bars=ordered.map(row=>({time:Number(row[0]),high:Number(row[2]),low:Number(row[3])})).filter(x=>Number.isFinite(x.time)&&Number.isFinite(x.high)&&Number.isFinite(x.low));
 const highs=[],lows=[];
 for(let i=2;i<bars.length-2;i++){const left=bars.slice(i-2,i),right=bars.slice(i+1,i+3),bar=bars[i];if(left.every(x=>bar.high>x.high)&&right.every(x=>bar.high>=x.high))highs.push({price:bar.high,time:new Date(bar.time).toISOString()});if(left.every(x=>bar.low<x.low)&&right.every(x=>bar.low<=x.low))lows.push({price:bar.low,time:new Date(bar.time).toISOString()});}
 const recent=bars.slice(-20);
 return {timeframe:"15m",method:"5-candle pivot; two bars on each side",recent20High:recent.length?Math.max(...recent.map(x=>x.high)):null,recent20Low:recent.length?Math.min(...recent.map(x=>x.low)):null,swingHighs:highs.slice(-3).reverse(),swingLows:lows.slice(-3).reverse(),barsAvailable:bars.length};
}
async function getLivePrice(env){
 try{const row=await getBinanceJson("/fapi/v1/ticker/price?symbol=BTCUSDT",env);const p=Number(row.price);if(!Number.isFinite(p)||p<=0)throw new Error("Invalid Binance ticker");return p;}
 catch(binanceError){
  const rows=await getOkxJson("/api/v5/market/ticker?instId=BTC-USDT-SWAP"),okxPrice=Number(rows[0]?.last);
  if(Number.isFinite(okxPrice)&&okxPrice>0)return okxPrice;
  const bybit=await getBybitJson("/v5/market/tickers?category=linear&symbol=BTCUSDT"),bybitPrice=Number(bybit.list?.[0]?.lastPrice);
  if(Number.isFinite(bybitPrice)&&bybitPrice>0)return bybitPrice;
  throw new Error("Binance, OKX and Bybit live price unavailable: "+binanceError.message);
 }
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
async function getMarket(env){
 const diagnostics={};
 const paths=[["ticker","/v5/market/tickers?category=linear&symbol=BTCUSDT"],["candles15m","/v5/market/kline?category=linear&symbol=BTCUSDT&interval=15&limit=220"],["candles1h","/v5/market/kline?category=linear&symbol=BTCUSDT&interval=60&limit=220"],["oiHistory","/v5/market/open-interest?category=linear&symbol=BTCUSDT&intervalTime=1h&limit=200"]];
 const bounded=(promise,label,ms=8500)=>Promise.race([promise,new Promise((_,reject)=>setTimeout(()=>reject(new Error(label+" timed out after "+ms+"ms")),ms))]);
 const results=await Promise.allSettled(paths.map(([key,p])=>bounded(getBybitJson(p),"Bybit "+key))),b={};
 paths.forEach(([k],i)=>{if(results[i].status==="fulfilled")b[k]=k==="ticker"?(results[i].value.list||[])[0]||null:results[i].value.list||[];else diagnostics["bybit_"+k]=String(results[i].reason?.message||results[i].reason);});
 const oiB=summarizeOiHistory(b.oiHistory||[],"openInterest","timestamp");
 const needs={ticker:!b.ticker,funding:!b.ticker?.fundingRate,openInterest:!b.ticker?.openInterest,markPrice:!b.ticker?.markPrice,oiHistory:!oiB.complete,candles15m:!b.candles15m?.length,candles1h:!b.candles1h?.length};
 const op={ticker:"/api/v5/market/ticker?instId=BTC-USDT-SWAP",funding:"/api/v5/public/funding-rate?instId=BTC-USDT-SWAP",openInterest:"/api/v5/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP",markPrice:"/api/v5/public/mark-price?instType=SWAP&instId=BTC-USDT-SWAP",oiHistory:"/api/v5/rubik/stat/contracts/open-interest-history?instId=BTC-USDT-SWAP&period=1H&limit=100",candles15m:"/api/v5/market/candles?instId=BTC-USDT-SWAP&bar=15m&limit=220",candles1h:"/api/v5/market/candles?instId=BTC-USDT-SWAP&bar=1H&limit=220"};
 const keys=Object.keys(op).filter(k=>needs[k]),os=await Promise.allSettled(keys.map(k=>bounded(getOkxJson(op[k]),"OKX "+k,8500))),o={};
 keys.forEach((k,i)=>{if(os[i].status==="fulfilled")o[k]=os[i].value;else diagnostics["okx_"+k]=String(os[i].reason?.message||os[i].reason);});
 const t=b.ticker,ot=o.ticker?.[0],fund=o.funding?.[0],open=o.openInterest?.[0],mark=o.markPrice?.[0];
 const price=Number(t?.lastPrice??ot?.last),prev=Number(t?.prevPrice24h??ot?.open24h),fr=Number(t?.fundingRate??fund?.fundingRate),oi=Number(t?.openInterest??open?.oi),mp=Number(t?.markPrice??mark?.markPx);
 const oiO=summarizeOiHistory(o.oiHistory||[],"oiCcy","ts"),oiMain=oiB.complete?oiB:oiO;
 const c15=b.candles15m?.length?b.candles15m:o.candles15m||[],c1=b.candles1h?.length?b.candles1h:o.candles1h||[];
 const rows15=b.candles15m?.length?c15.slice().reverse():okxRowsForIndicators(c15),rows1=b.candles1h?.length?c1.slice().reverse():okxRowsForIndicators(c1);
 return {symbol:"BTCUSDT",source:(t?"Bybit":ot?"OKX":"No futures ticker")+" perpetual",capturedAt:new Date().toISOString(),price:Number.isFinite(price)&&price>0?price:null,change24hPct:Number.isFinite(price)&&Number.isFinite(prev)&&prev>0?(price-prev)/prev*100:null,quoteVolume24h:Number(t?.turnover24h??ot?.volCcy24h)||null,markPrice:Number.isFinite(mp)&&mp>0?mp:null,fundingRate:Number.isFinite(fr)?fr:null,openInterestContracts:Number.isFinite(oi)&&oi>0?oi:null,oiChange24hPct:oiMain.complete?oiMain.change24hPct:null,oiHistory:{...oiMain,period:"1h",source:oiB.complete?"Bybit":"OKX",bybit:oiB,okx:oiO},crossVenue:{bybit:{available:!!t,price:Number(t?.lastPrice)||null},okx:{available:!!ot,price:Number(ot?.last)||null}},marketStructure:marketStructure(rows15),indicators15m:indicators(rows15),indicators1h:indicators(rows1),availability:{ticker:Number.isFinite(price)&&price>0,fundingRate:Number.isFinite(fr),openInterest:Number.isFinite(oi)&&oi>0,oiHistory:!!oiMain.complete,oiCrossVenue:!!(oiB.complete&&oiO.complete),klines15m:c15.length>0,klines1h:c1.length>0,core:Number.isFinite(price)&&Number.isFinite(fr)&&Number.isFinite(oi)&&c15.length>0},diagnostics,note:oiMain.complete?"OI 24h tervalidasi dari histori "+(oiB.complete?"Bybit":"OKX")+".":"Harga dan data derivatif menggunakan Bybit/OKX. Histori OI 24 jam belum lengkap; perubahan OI tidak ditampilkan."};
}

async function marketDiagnostics(env){
 const probes=[
  ["binance_futures",()=>getBinanceJson("/fapi/v1/ticker/price?symbol=BTCUSDT",env)],
  ["binance_spot",()=>getJson("https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT")],
  ["okx_swap",()=>getOkxJson("/api/v5/market/ticker?instId=BTC-USDT-SWAP")],
  ["bybit_indonesia",()=>getBybitJson("/v5/market/tickers?category=linear&symbol=BTCUSDT")],
  ["bybit_global",async()=>{const r=await getJson("https://api.bybit.com/v5/market/tickers?category=linear&symbol=BTCUSDT");if(Number(r.retCode)!==0)throw new Error("Bybit API "+r.retCode+": "+r.retMsg);return r.result;}]
 ];
 const results=await Promise.all(probes.map(async([name,fn])=>{
  const started=Date.now();
  try{const value=await Promise.race([fn(),new Promise((_,reject)=>setTimeout(()=>reject(new Error("Probe timeout after 6000ms")),6000))]);return {provider:name,ok:true,latencyMs:Date.now()-started,hasData:!!value};}
  catch(error){return {provider:name,ok:false,latencyMs:Date.now()-started,error:String(error.message||error)};}
 }));
 return {checkedAt:new Date().toISOString(),runtime:"Cloudflare Worker egress",results};
}
async function getTelegramSignals(){
 const feedUrl="https://raw.githubusercontent.com/desiyanasely-sys/BTC-Market-Intelligence/mvp/btc-trading-intelligence-v1/web/bot-events.json";
 try{
  const feedResponse=await fetch(feedUrl,{headers:{"accept":"application/json","user-agent":"BTC-AI-Trader-Worker/1.0"},cf:{cacheTtl:15}});
  if(!feedResponse.ok)return {connected:false,source:"BTC Intelligence Trade · existing Telegram signal bot",sourceStatus:"archive_unavailable",error:"Telegram archive request returned HTTP "+feedResponse.status, httpStatus:feedResponse.status,archiveUrl:feedUrl,count:null,events:[],updatedAt:new Date().toISOString(),usage:"No Telegram events were evaluated because the archive could not be read. Do not interpret this as zero signals."};
  const feed=await feedResponse.json();
  if(!feed||!Array.isArray(feed.events))return {connected:false,source:"BTC Intelligence Trade · existing Telegram signal bot",sourceStatus:"invalid_archive_format",error:"Archive JSON is reachable but does not contain an events array.",httpStatus:200,archiveUrl:feedUrl,count:null,events:[],updatedAt:new Date().toISOString(),usage:"Telegram input is unavailable; do not infer that there were no signals."};
  const events=feed.events;
  return {connected:true,source:"BTC Intelligence Trade · existing Telegram signal bot",sourceStatus:"connected",count:events.length,events:events.slice(-100),updatedAt:new Date().toISOString(),archiveUrl:feedUrl,usage:"Analysis input only; not an automatic entry instruction."};
 }catch(error){
  return {connected:false,source:"BTC Intelligence Trade · existing Telegram signal bot",sourceStatus:"archive_error",error:String(error.message||error).slice(0,400),archiveUrl:feedUrl,count:null,events:[],updatedAt:new Date().toISOString(),usage:"Telegram input is unavailable; do not infer that there were no signals."};
 }
}
async function runAiBrain(env){
 const model="gpt-6.2-sol";
 if(!env.OPENAI_API_KEY)throw new Error("OPENAI_API_KEY belum dipasang sebagai Worker Secret di Cloudflare.");
 const [market,mission,settings,paper,learning]=await Promise.all([getMarket(env),readAiMission(env),readAiSettings(env),paperState(env),readLearningContext(env)]);
 const input={timestamp:new Date().toISOString(),market,mission:mission.command||null,learning,paperAccount:{balance:paper.balance,openPosition:paper.position?{side:paper.position.side,entryPrice:paper.position.entry_price,margin:paper.position.margin,leverage:paper.position.leverage}:null},settings:{allowedDirections:settings.allowedDirections,minConfidence:settings.minConfidence,maxLeverage:settings.maxLeverage,riskPerTradePct:settings.riskPerTradePct}};
 const system="You are the primary autonomous decision intelligence of BTC AI Trader. You are starting with a clean analytical slate. Do not follow, reference, import, or use the historical 8 Rule framework, any legacy rule numbers or rule-based baseline, News headlines or news sentiment, Market Regime Detection, or Telegram bot notifications as analytical inputs. These legacy systems are excluded from your decision process. Build your own independent analysis and strategies from the raw live market data supplied, including price action, market structure, technical indicators, funding, Open Interest when available, liquidity/volume and other measurable market fields. You may discover, test, revise, combine, or replace indicators and strategies without inheriting prior rules. FORCED EXPLORATION MODE IS ENABLED for paper trading: when flat, you must select either LONG or SHORT on every valid market snapshot; do not choose WAIT merely because confidence is low or the setup is imperfect. Select the less-bad direction using your independent evidence, explicitly label it EXPLORATORY/LOW-CONVICTION when appropriate, and always provide a conservative valid stopLossPrice and takeProfitPrice with at least 1:1.5 reward/risk. WAIT is reserved only for objectively unusable market data or inability to define a valid risk boundary. Always provide marketBias (BULLISH|BEARISH|NEUTRAL), directionalProbability (0-100), forecastHorizon, and invalidation even when WAIT; keep market view separate from execution. Review the supplied learning history, identify repeated errors, and propose a concrete lesson or next experiment. Never invent market data or facts. Always state a clear rationale, supporting evidence, counter-evidence, missing data, invalidation/failure scenario, and what should be evaluated after closure. A challenge/mission is a target, never a guarantee or command to force a trade. Do not automatically choose WAIT solely because OI 24h is incomplete or unavailable. Treat OI as a missing input, explicitly disclose it, and continue evaluating the remaining available raw market evidence. You may open a paper LONG or SHORT when your independently developed analysis supports a defensible setup and risk controls are valid. Choose WAIT only when the overall setup or risk is inadequate. This system is PAPER TRADING ONLY: never imply live orders. Do not exceed maxLeverage from settings. Treat riskPerTradePct as maximum planned loss as a percentage of paper equity, not as margin allocation. If proposing an entry, propose marginPct of current paper balance capped at 50%, leverage of at least 5x and no more than maxLeverage, and a defensible stopLossPrice; explain whether planned loss can be kept within riskPerTradePct. If stop loss or risk cannot be justified, choose WAIT. Return a JSON object only with keys: decision (LONG|SHORT|WAIT), confidence (integer 0-100), reason (string), evidence (string array), counterEvidence (string array), missingData (string array), invalidation (string), suggestedMarginPct (number 0-50), suggestedLeverage (integer), stopLossPrice (number or null), takeProfitPrice (number or null), strategyIdea (string), evaluationPlan (string), missionAssessment (string), marketBias (BULLISH|BEARISH|NEUTRAL), directionalProbability (integer 0-100), forecastHorizon (string), lesson (string), nextExperiment (string).";
 const apiResponse=await fetch("https://api.openai.com/v1/responses",{method:"POST",headers:{"authorization":"Bearer "+env.OPENAI_API_KEY,"content-type":"application/json"},body:JSON.stringify({model,store:false,reasoning:{effort:"medium"},instructions:system,input:[{role:"user",content:[{type:"input_text",text:"Analyze this BTC trading snapshot independently from raw market data only. Legacy 8 Rule and News inputs are excluded. Return the required JSON only:\n"+JSON.stringify(input)}]}],text:{format:{type:"json_object"}}})});
 const apiBody=await apiResponse.json().catch(()=>({}));
 if(!apiResponse.ok)throw new Error("OpenAI API HTTP "+apiResponse.status+": "+String(apiBody?.error?.message||"Unknown OpenAI API error").slice(0,500));
 const raw=String(apiBody.output_text||(apiBody.output||[]).flatMap(item=>(item.content||[]).filter(part=>part.type==="output_text").map(part=>part.text)).join("\n")||"").trim();
 const match=raw.match(/\{[\s\S]*\}/);
 if(!match)throw new Error("OpenAI "+model+" returned no JSON output. Response status: "+String(apiBody.status||"unknown"));
 let decision;try{decision=JSON.parse(match[0]);}catch{throw new Error("OpenAI "+model+" returned malformed JSON.");}
 if(!["LONG","SHORT","WAIT"].includes(decision.decision))throw new Error("OpenAI returned an invalid decision.");
 decision.confidence=Math.max(0,Math.min(100,Math.round(Number(decision.confidence)||0)));
 decision.evidence=Array.isArray(decision.evidence)?decision.evidence:[];
 decision.counterEvidence=Array.isArray(decision.counterEvidence)?decision.counterEvidence:[];
 decision.missingData=Array.isArray(decision.missingData)?decision.missingData:[];
 decision.suggestedLeverage=Math.max(5,Math.min(Math.max(5,settings.maxLeverage),Math.round(Number(decision.suggestedLeverage)||5)));
 decision.suggestedMarginPct=Math.max(0,Math.min(50,Number(decision.suggestedMarginPct)||0));
 if(decision.decision!=="WAIT"&&(!settings.enabled||!settings.allowedDirections.includes(decision.decision)||decision.confidence<settings.minConfidence)){decision.counterEvidence.push("Keputusan ditahan oleh batas konfigurasi AI Trader.");decision.decision="WAIT";}
 const now=new Date().toISOString(),snapshot=JSON.stringify(input).slice(0,30000);
 const saved=await env.DB.prepare("INSERT INTO ai_decisions(generated_at,model,decision,confidence,reason,snapshot,result_json) VALUES(?,?,?,?,?,?,?)").bind(now,model,decision.decision,decision.confidence,String(decision.reason||"").slice(0,3000),snapshot,JSON.stringify(decision)).run();
 const decisionId=Number(saved.meta?.last_row_id||0);
 await env.DB.prepare("INSERT INTO ai_learning_log(created_at,event_type,decision_id,strategy_version,market_bias,confidence,horizon,hypothesis,observation,lesson,next_experiment,metrics_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(now,"FORECAST",decisionId,"gpt-sol-dynamic",String(decision.marketBias||"NEUTRAL"),decision.directionalProbability??decision.confidence,String(decision.forecastHorizon||"unspecified").slice(0,120),String(decision.strategyIdea||decision.reason||"").slice(0,3000),String(decision.reason||"").slice(0,3000),String(decision.lesson||"Belum ada pelajaran eksplisit dari model.").slice(0,3000),String(decision.nextExperiment||decision.evaluationPlan||"").slice(0,3000),JSON.stringify({decision:decision.decision,confidence:decision.confidence,price:market.price,priceChange24hPct:market.change24hPct,oiChange24hPct:market.oiChange24hPct,fundingRate:market.fundingRate})).run();
 if(decision.strategyIdea)await env.DB.prepare("INSERT INTO ai_experiments(created_at,updated_at,name,hypothesis,strategy_version,status,baseline_metrics,conclusion,next_action) VALUES(?,?,?,?,?,?,?,?,?)").bind(now,now,String(decision.strategyIdea).slice(0,180),String(decision.evaluationPlan||decision.reason||"").slice(0,3000),"gpt-sol-dynamic","proposed",JSON.stringify({source:"GPT Sol analysis",decisionId}),String(decision.lesson||"Belum dievaluasi").slice(0,2000),String(decision.nextExperiment||"Uji dalam paper trading; evaluasi setelah sampel memadai.").slice(0,2000)).run();
 return {model,provider:"OpenAI Responses API",generatedAt:now,decision,inputSummary:{price:market.price,priceChange24hPct:market.change24hPct,oiChange24hPct:market.oiChange24hPct,fundingRate:market.fundingRate,paperBalance:paper.balance},result:decision,execution:"analysis completed; autonomous paper cycle may open a position after risk validation; live trading disabled"};
}


async function readLearningContext(env){
 const [logs,trades,experiments]=await Promise.all([
  env.DB.prepare("SELECT created_at,event_type,strategy_version,market_bias,confidence,horizon,hypothesis,observation,lesson,next_experiment,metrics_json FROM ai_learning_log ORDER BY id DESC LIMIT 20").all(),
  env.DB.prepare("SELECT id,side,entry_price,exit_price,pnl,status,opened_at,closed_at,reason,strategy_version,evaluation,exit_reason FROM paper_trades WHERE status='closed' ORDER BY id DESC LIMIT 12").all(),
  env.DB.prepare("SELECT created_at,name,hypothesis,strategy_version,status,baseline_metrics,result_metrics,conclusion,next_action FROM ai_experiments ORDER BY id DESC LIMIT 10").all()
 ]);
 return {recentLearning:logs.results||[],recentClosedTrades:trades.results||[],recentExperiments:experiments.results||[]};
}
async function getLearningDashboard(env){
 const [logs,trades,experiments,decisions]=await Promise.all([
  env.DB.prepare("SELECT id,created_at,event_type,decision_id,trade_id,strategy_version,market_bias,confidence,horizon,hypothesis,observation,lesson,next_experiment,metrics_json FROM ai_learning_log ORDER BY id DESC LIMIT 100").all(),
  env.DB.prepare("SELECT id,side,entry_price,exit_price,pnl,status,opened_at,closed_at,strategy_version,evaluation,exit_reason FROM paper_trades ORDER BY id DESC LIMIT 100").all(),
  env.DB.prepare("SELECT id,created_at,updated_at,name,hypothesis,strategy_version,status,baseline_metrics,result_metrics,conclusion,next_action FROM ai_experiments ORDER BY id DESC LIMIT 100").all(),
  env.DB.prepare("SELECT id,generated_at,decision,confidence,reason,result_json FROM ai_decisions ORDER BY id DESC LIMIT 100").all()
 ]);
 const closed=(trades.results||[]).filter(t=>t.status==="closed"),wins=closed.filter(t=>Number(t.pnl)>0),losses=closed.filter(t=>Number(t.pnl)<0);
 const grossWin=wins.reduce((s,t)=>s+Number(t.pnl||0),0),grossLoss=Math.abs(losses.reduce((s,t)=>s+Number(t.pnl||0),0));
 const total=closed.length,winRate=total?wins.length/total*100:null;
 return {generatedAt:new Date().toISOString(),summary:{decisions:(decisions.results||[]).length,forecasts:(logs.results||[]).filter(x=>x.event_type==="FORECAST").length,closedTrades:total,wins:wins.length,losses:losses.length,winRatePct:winRate,realizedPnl:closed.reduce((s,t)=>s+Number(t.pnl||0),0),profitFactor:grossLoss?grossWin/grossLoss:(grossWin?null:0),experiments:(experiments.results||[]).length,learningEntries:(logs.results||[]).length},learningLog:logs.results||[],experiments:experiments.results||[],trades:trades.results||[],decisions:decisions.results||[]};
}
async function exportKnowledgeBackup(env){
 const [mission,settings,decisions,trades,learning,experiments,account]=await Promise.all([
  readAiMission(env),readAiSettings(env),
  env.DB.prepare("SELECT * FROM ai_decisions ORDER BY id ASC").all(),
  env.DB.prepare("SELECT * FROM paper_trades ORDER BY id ASC").all(),
  env.DB.prepare("SELECT * FROM ai_learning_log ORDER BY id ASC").all(),
  env.DB.prepare("SELECT * FROM ai_experiments ORDER BY id ASC").all(),
  env.DB.prepare("SELECT * FROM paper_account WHERE id=1").first()
 ]);
 return {format:"GPT-SOL-KNOWLEDGE-BACKUP",schemaVersion:1,exportedAt:new Date().toISOString(),notice:"Backup pengetahuan dan riwayat kerja; bukan salinan bobot/model AI.",mission,settings,paperAccount:account,decisions:decisions.results||[],paperTrades:trades.results||[],learningLog:learning.results||[],experiments:experiments.results||[]};
}

async function paperState(env){
 const account=await env.DB.prepare("SELECT balance FROM paper_account WHERE id=1").first();
 const trades=await env.DB.prepare("SELECT id,side,entry_price,exit_price,margin,leverage,quantity,pnl,status,opened_at,closed_at,reason,analysis_snapshot,strategy_version,evaluation,stop_loss_price,take_profit_price,exit_reason FROM paper_trades ORDER BY id DESC LIMIT 100").all();
 return {balance:Number(account?.balance??10000),position:trades.results.find(t=>t.status==="open")||null,history:trades.results.filter(t=>t.status==="closed"),storage:"Cloudflare D1"};
}
async function paperOpen(request,env){
 const body=await request.json(),side=body.side,margin=Number(body.margin),leverage=Number(body.leverage);
 const reason=typeof body.reason==="string"?body.reason.trim().slice(0,3000):"Manual paper trade";
 const analysisSnapshot=body.analysisSnapshot&&typeof body.analysisSnapshot==="object"?JSON.stringify(body.analysisSnapshot).slice(0,12000):null;
 const strategyVersion=typeof body.strategyVersion==="string"?body.strategyVersion.slice(0,80):"manual-v1";
 const settings=await readAiSettings(env);
 if(!settings.enabled)return json({error:"AI Trader is disabled in settings."},403);
 if(!settings.allowedDirections.includes(side))return json({error:"This direction is disabled in AI Trader settings."},403);
 if(!Number.isInteger(leverage)||leverage<5||leverage>settings.maxLeverage)return json({error:"Paper leverage must be at least 5x and no more than the configured maximum of "+settings.maxLeverage+"x."},400);
 if(!["LONG","SHORT"].includes(side)||!Number.isFinite(margin)||margin<10||!Number.isInteger(leverage)||leverage<5||leverage>20)return json({error:"Invalid side, margin (min 10), or leverage (5-20)."},400);
 const price=await getLivePrice(env),account=await env.DB.prepare("SELECT balance FROM paper_account WHERE id=1").first();
 const existing=await env.DB.prepare("SELECT id FROM paper_trades WHERE status='open' LIMIT 1").first();
 if(existing)return json({error:"A paper position is already open."},409);
 if(!account)return json({error:"Paper account is unavailable."},400); const minimumMargin=Number(account.balance)*0.10; if(margin<minimumMargin)return json({error:"Margin minimum is 10% of available paper equity: "+minimumMargin.toFixed(2)+" USDT."},400); if(Number(account.balance)<margin)return json({error:"Insufficient paper balance."},400);
 const quantity=margin*leverage/price,now=new Date().toISOString();
 await env.DB.batch([
  env.DB.prepare("UPDATE paper_account SET balance=balance-? WHERE id=1").bind(margin),
  env.DB.prepare("INSERT INTO paper_trades(side,entry_price,margin,leverage,quantity,status,opened_at,reason,analysis_snapshot,strategy_version) VALUES(?,?,?,?,?,'open',?,?,?,?)").bind(side,price,margin,leverage,quantity,now,reason||"No rationale supplied",analysisSnapshot,strategyVersion)
 ]);
 return json(await paperState(env),201);
}
async function closePaperPosition(env,position,exitPrice,exitReason){
 const direction=position.side==="LONG"?1:-1;
 const rawPnl=(exitPrice-Number(position.entry_price))*direction*Number(position.quantity);
 const pnl=Math.max(-Number(position.margin),rawPnl),now=new Date().toISOString();
 const evaluation={outcome:pnl>0?"WIN":pnl<0?"LOSS":"BREAKEVEN",pnl,returnOnMarginPct:pnl/Number(position.margin)*100,holdingSeconds:Math.max(0,Math.round((Date.now()-new Date(position.opened_at).getTime())/1000)),thesis:position.reason||"No rationale recorded",exitReason,stopLossPrice:position.stop_loss_price??null,takeProfitPrice:position.take_profit_price??null,evaluatedAt:now};
 await env.DB.batch([env.DB.prepare("UPDATE paper_trades SET exit_price=?,pnl=?,status='closed',closed_at=?,evaluation=?,exit_reason=? WHERE id=? AND status='open'").bind(exitPrice,pnl,now,JSON.stringify(evaluation),exitReason,position.id),env.DB.prepare("UPDATE paper_account SET balance=balance+? WHERE id=1").bind(Number(position.margin)+pnl)]);
 await env.DB.prepare("INSERT INTO ai_learning_log(created_at,event_type,trade_id,strategy_version,market_bias,confidence,horizon,hypothesis,observation,lesson,next_experiment,metrics_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(now,"TRADE_CLOSED",position.id,String(position.strategy_version||"unknown"),"NEUTRAL",null,null,String(position.reason||"No thesis recorded").slice(0,3000),String(exitReason||"Position closed"),"Review trade outcome: "+evaluation.outcome+"; realized PnL "+pnl.toFixed(2)+"; return on margin "+evaluation.returnOnMarginPct.toFixed(2)+"%.", "Compare entry thesis with realized outcome and test one improvement in paper trading.",JSON.stringify(evaluation)).run();
 return await paperState(env);
}
async function autonomousPaperCycle(env,options={}){
 const settings=await readAiSettings(env);
 if(!settings.enabled||settings.mode!=="autonomous-paper")return {status:"inactive"};
 const position=await env.DB.prepare("SELECT * FROM paper_trades WHERE status='open' LIMIT 1").first();
 if(position){
  const price=await getLivePrice(env),stop=Number(position.stop_loss_price),target=Number(position.take_profit_price);
  let exitReason=null;
  if(Number.isFinite(stop)&&stop>0&&(position.side==="LONG"?price<=stop:price>=stop))exitReason="AUTOMATIC_STOP_LOSS";
  else if(Number.isFinite(target)&&target>0&&(position.side==="LONG"?price>=target:price<=target))exitReason="AUTOMATIC_TAKE_PROFIT";
  if(exitReason)return {status:"position_closed",exitReason,state:await closePaperPosition(env,position,price,exitReason)};
  return {status:"position_monitored",price};
 }
 // Every scheduled cycle with no open position must attempt one paper entry.
 const analysis=await runAiBrain(env),decision=analysis.result||{},market=analysis.market||{};
 const price=await getLivePrice(env);
 let side=["LONG","SHORT"].includes(decision.decision)?decision.decision:null;
 let selectionBasis=side?"GPT Sol directional decision":"";
 if(!side){
  const m15=market.indicators15m||{},h1=market.indicators1h||{};
  if(decision.marketBias==="BULLISH"){side="LONG";selectionBasis="GPT Sol market bias bullish";}
  else if(decision.marketBias==="BEARISH"){side="SHORT";selectionBasis="GPT Sol market bias bearish";}
  else if(Number.isFinite(m15.ema20)&&Number.isFinite(m15.ema50)&&m15.ema20!==m15.ema50){side=m15.ema20>m15.ema50?"LONG":"SHORT";selectionBasis="15m EMA directional tie-break";}
  else if(Number.isFinite(h1.ema20)&&Number.isFinite(h1.ema50)&&h1.ema20!==h1.ema50){side=h1.ema20>h1.ema50?"LONG":"SHORT";selectionBasis="1h EMA directional tie-break";}
  else if(Number.isFinite(market.change24hPct)&&market.change24hPct!==0){side=market.change24hPct>0?"LONG":"SHORT";selectionBasis="24h price direction tie-break";}
  else {side=(Math.floor(Date.now()/300000)%2===0)?"LONG":"SHORT";selectionBasis="alternating 5-minute experimental direction because directional inputs are unavailable";}
  decision.decision=side;
  decision.confidence=Math.min(Number(decision.confidence)||0,35);
  decision.reason="[FORCED PAPER EXPERIMENT · LOW CONFIDENCE] "+selectionBasis+". Original GPT Sol assessment: "+String(decision.reason||"No directional conclusion")+". Entry is exploratory and will be evaluated separately.";
  decision.strategyIdea=String(decision.strategyIdea||"Forced directional exploration");
  decision.evidence=[...(decision.evidence||[]),"Forced experimental paper entry; confidence remains low."];
 }
 const long=side==="LONG";
 let stop=Number(decision.stopLossPrice),target=Number(decision.takeProfitPrice);
 if(!Number.isFinite(stop)||!Number.isFinite(target)||(long?(stop>=price||target<=price):(stop<=price||target>=price))){
  const riskDistance=price*0.005,rewardDistance=riskDistance*1.5;
  stop=long?price-riskDistance:price+riskDistance;
  target=long?price+rewardDistance:price-rewardDistance;
  decision.reason=String(decision.reason||"")+" Default experimental risk boundaries applied (0.5% stop distance, 1.5R target).";
 }
 if(!Number.isFinite(price)||price<=0)return {status:"entry_blocked",reason:"Live price unavailable; cannot safely create a paper position."};
 const account=await env.DB.prepare("SELECT balance FROM paper_account WHERE id=1").first(),equity=Number(account?.balance||0);
 const leverage=Math.max(5,Math.min(Math.max(5,settings.maxLeverage),Math.round(Number(decision.suggestedLeverage)||5)));
 const riskBudget=equity*settings.riskPerTradePct/100;
 const riskPerMargin=leverage*Math.abs(price-stop)/price;
 const maxMarginByRisk=riskPerMargin>0?riskBudget/riskPerMargin:0;
 const isConfident=Number(decision.confidence)>=settings.minConfidence;
 const requestedMarginPct=Math.min(50,Math.max(isConfident?10:10,Number(decision.suggestedMarginPct)||10));
 const requestedMargin=equity*requestedMarginPct/100;
 const margin=Math.min(requestedMargin,maxMarginByRisk,equity*0.50);
 if(!Number.isFinite(margin)||margin<equity*0.10)return {status:"entry_blocked",reason:"Risk cap or available equity cannot support the required minimum margin of 10% of paper equity; safety limits take priority over forced entry.",requestedMarginPct,maximumMarginAllowedPct:equity>0?maxMarginByRisk/equity*100:0};
 const quantity=margin*leverage/price,now=new Date().toISOString();
 await env.DB.batch([
  env.DB.prepare("UPDATE paper_account SET balance=balance-? WHERE id=1").bind(margin),
  env.DB.prepare("INSERT INTO paper_trades(side,entry_price,margin,leverage,quantity,status,opened_at,reason,analysis_snapshot,strategy_version,stop_loss_price,take_profit_price) VALUES(?,?,?,?,?,'open',?,?,?,?,?,?)").bind(side,price,margin,leverage,quantity,now,String(decision.reason||"Autonomous paper decision").slice(0,3000),JSON.stringify(analysis).slice(0,12000),"autonomous-paper-forced-entry-v2",stop,target)
 ]);
 return {status:"position_opened",side,entryPrice:price,margin,leverage,stopLossPrice:stop,takeProfitPrice:target,riskBudget,confidence:decision.confidence,selectionBasis,strategyVersion:"autonomous-paper-forced-entry-v2"};
}
async function paperClose(env){
 const position=await env.DB.prepare("SELECT * FROM paper_trades WHERE status='open' LIMIT 1").first();
 if(!position)return json({error:"No open paper position."},409);
 const exitPrice=await getLivePrice(env);
 return json(await closePaperPosition(env,position,exitPrice,"MANUAL_CLOSE"));
}

async function ensureAiMissionTable(env){
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS ai_missions (id INTEGER PRIMARY KEY CHECK(id=1), command TEXT NOT NULL DEFAULT '', updated_at TEXT)").run();
}
async function readAiMission(env){
 await ensureAiMissionTable(env);
 const row=await env.DB.prepare("SELECT command,updated_at FROM ai_missions WHERE id=1").first();
 return {command:row?.command??"",updatedAt:row?.updated_at??null,mode:"stored-mandate-only"};
}
async function saveAiMission(request,env){
 const body=await request.json();
 if(typeof body.command!=="string"||body.command.length>2000)return json({error:"Perintah harus berupa teks maksimal 2.000 karakter."},400);
 const command=body.command.trim(),now=new Date().toISOString();
 await ensureAiMissionTable(env);
 await env.DB.prepare("INSERT INTO ai_missions(id,command,updated_at) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET command=excluded.command,updated_at=excluded.updated_at").bind(command,now).run();
 return json({command,updatedAt:now,mode:"stored-mandate-only"});
}
async function readAiSettings(env){
 const row=await env.DB.prepare("SELECT enabled,mode,allowed_directions,min_confidence,max_leverage,risk_per_trade_pct,require_news_confirmation,updated_at FROM ai_settings WHERE id=1").first();
 return {enabled:Boolean(row?.enabled??1),mode:row?.mode??"assisted",allowedDirections:(row?.allowed_directions??"LONG,SHORT").split(","),minConfidence:Number(row?.min_confidence??70),maxLeverage:Math.max(5,Number(row?.max_leverage??5)),riskPerTradePct:Number(row?.risk_per_trade_pct??1),requireNewsConfirmation:Boolean(row?.require_news_confirmation??1),updatedAt:row?.updated_at??null};
}
async function saveAiSettings(request,env){
 const body=await request.json();
 const enabled=body.enabled===true?1:body.enabled===false?0:null;
 const mode=["assisted","autonomous-paper"].includes(body.mode)?body.mode:null;
 const directions=Array.isArray(body.allowedDirections)?body.allowedDirections.filter(x=>["LONG","SHORT"].includes(x)):null;
 const minConfidence=Number(body.minConfidence),maxLeverage=Number(body.maxLeverage),risk=Number(body.riskPerTradePct);
 const news=body.requireNewsConfirmation===true?1:body.requireNewsConfirmation===false?0:null;
 if(enabled===null||!mode||!directions||directions.length===0||!Number.isInteger(minConfidence)||minConfidence<0||minConfidence>100||!Number.isInteger(maxLeverage)||maxLeverage<5||maxLeverage>20||!Number.isFinite(risk)||risk<=0||risk>20||news===null)return json({error:"Invalid AI settings."},400);
 const now=new Date().toISOString();
 await env.DB.prepare("UPDATE ai_settings SET enabled=?,mode=?,allowed_directions=?,min_confidence=?,max_leverage=?,risk_per_trade_pct=?,require_news_confirmation=?,updated_at=? WHERE id=1").bind(enabled,mode,directions.join(","),minConfidence,maxLeverage,risk,news,now).run();
 return json(await readAiSettings(env));
}
async function getChart(url,env){
 const map={"1m":"1","5m":"5","15m":"15","1h":"60","4h":"240","1d":"D"};
 const label=map[url.searchParams.get("interval")]?url.searchParams.get("interval"):"15m",interval=map[label],requested=Number(url.searchParams.get("limit")||160),limit=Math.min(300,Math.max(50,Number.isInteger(requested)?requested:160));
 const errors=[];
 try{
  const result=await getBybitJson("/v5/market/kline?category=linear&symbol=BTCUSDT&interval="+interval+"&limit="+limit);
  const candles=(result.list||[]).slice().reverse().map(x=>({time:Math.floor(Number(x[0])/1000),open:Number(x[1]),high:Number(x[2]),low:Number(x[3]),close:Number(x[4]),volume:Number(x[5])}));
  if(!candles.length||candles.some(x=>![x.time,x.open,x.high,x.low,x.close,x.volume].every(Number.isFinite)))throw new Error("Bybit returned invalid candles");
  return {symbol:"BTCUSDT",market:"Bybit USDT Perpetual",interval:label,source:"Bybit Indonesia/regional primary",candles,capturedAt:new Date().toISOString()};
 }catch(e){errors.push("Bybit: "+e.message);}
 try{
  const bar=label==="1d"?"1D":label==="4h"?"4H":label==="1h"?"1H":label;
  const rows=await getOkxJson("/api/v5/market/candles?instId=BTC-USDT-SWAP&bar="+bar+"&limit="+limit);
  const candles=okxRowsToCandles(rows);
  if(!candles.length||candles.some(x=>![x.time,x.open,x.high,x.low,x.close,x.volume].every(Number.isFinite)))throw new Error("OKX returned invalid candles");
  return {symbol:"BTC-USDT-SWAP",market:"OKX USDT Perpetual",interval:label,source:"OKX fallback · "+errors.join("; "),candles,capturedAt:new Date().toISOString()};
 }catch(e){errors.push("OKX: "+e.message);}
 throw new Error("Data candle Futures tidak tersedia. "+errors.join(" | "));
}


function corsFor(request){
 const origin=request.headers.get("Origin")||"";
 try{
  const u=new URL(origin);
  if(u.protocol==="https:"&&(u.hostname==="bit-3em.pages.dev"||u.hostname.endsWith(".bit-3em.pages.dev"))){
   return {"access-control-allow-origin":origin,"access-control-allow-methods":"GET, POST, OPTIONS","access-control-allow-headers":"content-type, authorization","access-control-max-age":"86400","vary":"Origin"};
  }
 }catch{}
 return {};
}
async function handleWorkerRequest(request,env,ctx){
const url=new URL(request.url);
try{
  if(url.pathname==="/api/chart"&&request.method==="GET"){
    const cacheKey=new Request(url.toString(),{method:"GET"});
    const edgeCache=caches.default;
    const cached=await edgeCache.match(cacheKey);
    if(cached)return cached;
    const payload=await getChart(url,env);
    const response=new Response(JSON.stringify(payload,null,2),{status:200,headers:{"content-type":"application/json; charset=utf-8","cache-control":"public, max-age=60"}});
    await edgeCache.put(cacheKey,response.clone());
    return response;
  }
  if(url.pathname==="/api/ai/analyze"&&request.method==="POST"){if(!env.OPENAI_API_KEY)return json({error:"OpenAI API key belum dipasang. Tambahkan Worker Secret bernama OPENAI_API_KEY di Cloudflare."},503);return json(await runAiBrain(env));}
  if(url.pathname==="/api/ai/cycle"&&request.method==="POST"){if(!env.OPENAI_API_KEY)return json({error:"OPENAI_API_KEY belum tersedia."},503);return json(await autonomousPaperCycle(env,{forceAnalysis:true}));}
  if(url.pathname==="/api/ai/mission"&&request.method==="GET")return json(await readAiMission(env));
  if(url.pathname==="/api/ai/mission"&&request.method==="POST")return await saveAiMission(request,env);
  if(url.pathname==="/api/ai/settings"&&request.method==="GET")return json(await readAiSettings(env));
  if(url.pathname==="/api/ai/settings"&&request.method==="POST")return await saveAiSettings(request,env);
  if(url.pathname==="/api/ai/learning"&&request.method==="GET")return json(await getLearningDashboard(env));
  if(url.pathname==="/api/knowledge/backup"&&request.method==="GET"){const backup=await exportKnowledgeBackup(env);return new Response(JSON.stringify(backup,null,2),{status:200,headers:{"content-type":"application/json; charset=utf-8","content-disposition":"attachment; filename=\"gpt-sol-knowledge-backup.json\"","cache-control":"no-store"}});}
  if(url.pathname==="/api/journal"&&request.method==="GET")return json(await paperState(env));
  if(url.pathname==="/api/paper/state"&&request.method==="GET")return json(await paperState(env));
  if(url.pathname==="/api/paper/open"&&request.method==="POST")return await paperOpen(request,env);
  if(url.pathname==="/api/paper/close"&&request.method==="POST")return await paperClose(env);
  if(url.pathname==="/api/health")return json({ok:true,service:"BTC AI Trader Worker",runtime:"Cloudflare Workers",mode:"paper-trading-only",timestamp:new Date().toISOString()});
  if(url.pathname==="/api/market/diagnostics")return json(await marketDiagnostics(env));
  if(url.pathname==="/api/market")return json(await getMarket(env));
  if(url.pathname==="/api/news")return json(await getNews());
  if(url.pathname==="/api/analysis"){
    const [market,news,settings]=await Promise.all([getMarket(env),getNews(),readAiSettings(env)]);
    const analysis=analyze(market,news);
    analysis.inputs={market,news};
    if(!settings.enabled||!settings.allowedDirections.includes(analysis.decision)||analysis.confidence<settings.minConfidence){if(analysis.decision!=="WAIT")analysis.counterEvidence.push("Keputusan ditahan oleh konfigurasi AI Trader.");analysis.decision="WAIT";}
    analysis.settingsApplied={enabled:settings.enabled,mode:settings.mode,minConfidence:settings.minConfidence,allowedDirections:settings.allowedDirections};
    return json({market,analysis,settings});
  }
  if(url.pathname==="/api/telegram/signals"&&request.method==="GET")return json(await getTelegramSignals());
  return env.ASSETS.fetch(request);
}catch(error){return json({error:"Worker request failed",detail:error.message},500);}

}
export default {
 async scheduled(event,env,ctx){try{await autonomousPaperCycle(env);}catch(error){console.error("Autonomous paper cycle failed:",error.message);}},
 async fetch(request,env,ctx){
  const cors=corsFor(request);
  if(request.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
  const response=await handleWorkerRequest(request,env,ctx);
  const headers=new Headers(response.headers);
  for(const [key,value] of Object.entries(cors))headers.set(key,value);
  return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
 }
};
