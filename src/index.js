const HEADERS = {"content-type":"application/json; charset=utf-8","cache-control":"no-store"};
const json = (value,status=200) => new Response(JSON.stringify(value,null,2),{status,headers:HEADERS});
const BINANCE = "https://fapi.binance.com";

async function getJson(url){
  const response=await fetch(url,{headers:{"user-agent":"BTC-AI-Trader-Worker/1.0","accept":"application/json"},cf:{cacheTtl:10}});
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
    try{return await getJson(host+path);}catch(error){errors.push(error.message);}
  }
  throw new Error("All Binance Futures routes failed: "+errors.join(" | "));
}
async function getOkxJson(path){
 const url="https://openapi.okx.com"+path;
 const cacheKey=new Request(url,{method:"GET"});
 const cache=caches.default;
 const cached=await cache.match(cacheKey);
 if(cached){
  const saved=await cached.json();
  if(saved.code==="0")return saved.data||[];
 }
 let data,lastError;
 for(let attempt=0;attempt<3;attempt++){
  try{
   data=await getJson(url);
   if(data.code==="0"){
    const response=new Response(JSON.stringify(data),{headers:{"content-type":"application/json","cache-control":"public, max-age=30"}});
    await cache.put(cacheKey,response);
    return data.data||[];
   }
   lastError=new Error("OKX API "+data.code+": "+data.msg);
   if(data.code!=="50011")break;
  }catch(error){
   lastError=error;
   if(!String(error.message).includes("HTTP 429"))break;
  }
  await new Promise(resolve=>setTimeout(resolve,500*(attempt+1)));
 }
 throw lastError||new Error("OKX request failed");
}
function okxRowsToCandles(rows){
 return rows.slice().reverse().map(x=>({time:Math.floor(Number(x[0])/1000),open:Number(x[1]),high:Number(x[2]),low:Number(x[3]),close:Number(x[4]),volume:Number(x[5])}));
}
function okxRowsForIndicators(rows){return rows.slice().reverse();}
function summarizeOiHistory(rows,valueKey,timestampKey){
 const valid=(Array.isArray(rows)?rows:[]).filter(row=>Number.isFinite(Number(row?.[valueKey]))&&Number(row[valueKey])>0&&Number.isFinite(Number(row?.[timestampKey]))).sort((a,b)=>Number(a[timestampKey])-Number(b[timestampKey]));
 const first=valid[0],last=valid.at(-1),lastValue=last?Number(last[valueKey]):null;
 const firstAt=first?Number(first[timestampKey]):null,lastAt=last?Number(last[timestampKey]):null;
 const spanHours=firstAt!=null&&lastAt!=null?(lastAt-firstAt)/3600000:null,ageHours=lastAt!=null?(Date.now()-lastAt)/3600000:null;
 const targetAt=lastAt!=null?lastAt-24*3600000:null;
 const baseline=targetAt==null?null:valid.reduce((best,row)=>!best||Math.abs(Number(row[timestampKey])-targetAt)<Math.abs(Number(best[timestampKey])-targetAt)?row:best,null);
 const baselineAt=baseline?Number(baseline[timestampKey]):null,baselineValue=baseline?Number(baseline[valueKey]):null;
 const baselineOffsetHours=baselineAt!=null?Math.abs(baselineAt-targetAt)/3600000:null;
 const measuredHours=baselineAt!=null&&lastAt!=null?(lastAt-baselineAt)/3600000:null;
 const change24hPct=baselineValue>0&&lastValue!=null?(lastValue-baselineValue)/baselineValue*100:null;
 const complete=valid.length>=2&&spanHours>=23&&ageHours>=0&&ageHours<=2&&baselineOffsetHours<=1.5&&measuredHours>=22.5&&measuredHours<=25.5&&change24hPct!=null;
 return {points:valid.length,baseline:baselineValue,last:lastValue,baselineAt:baselineAt?new Date(baselineAt).toISOString():null,lastAt:lastAt?new Date(lastAt).toISOString():null,spanHours:spanHours==null?null:Number(spanHours.toFixed(2)),measuredHours:measuredHours==null?null:Number(measuredHours.toFixed(2)),baselineOffsetHours:baselineOffsetHours==null?null:Number(baselineOffsetHours.toFixed(2)),ageHours:ageHours==null?null:Number(ageHours.toFixed(2)),change24hPct:complete?change24hPct:null,complete};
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
 catch(e){const rows=await getOkxJson("/api/v5/market/ticker?instId=BTC-USDT-SWAP");const p=Number(rows[0]?.last);if(!Number.isFinite(p)||p<=0)throw new Error("Binance unavailable ("+e.message+"); OKX fallback invalid");return p;}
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
 try{
  const [t,f,o,oiHist,c15,c1h]=await Promise.all([getBinanceJson("/fapi/v1/ticker/24hr?symbol=BTCUSDT",env),getBinanceJson("/fapi/v1/premiumIndex?symbol=BTCUSDT",env),getBinanceJson("/fapi/v1/openInterest?symbol=BTCUSDT",env),getBinanceJson("/futures/data/openInterestHist?symbol=BTCUSDT&period=1h&limit=25",env),getBinanceJson("/fapi/v1/klines?symbol=BTCUSDT&interval=15m&limit=220",env),getBinanceJson("/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=220",env)]);
  const p=Number(t.lastPrice),op=Number(t.openPrice),fr=Number(f.lastFundingRate);
  const oiPrimary=summarizeOiHistory(oiHist,"sumOpenInterest","timestamp");
  const crossResults=await Promise.allSettled([getOkxJson("/api/v5/rubik/stat/contracts/open-interest-history?instId=BTC-USDT-SWAP&period=1H&limit=100"),getOkxJson("/api/v5/market/ticker?instId=BTC-USDT-SWAP")]);
  const okxOi=crossResults[0].status==="fulfilled"?summarizeOiHistory(crossResults[0].value,"oiCcy","ts"):null;
  const okxTicker=crossResults[1].status==="fulfilled"?crossResults[1].value[0]:null,oiHistoryReady=oiPrimary.complete;
  return {symbol:"BTCUSDT",source:"Binance USDⓈ-M Futures (primary)",capturedAt:new Date().toISOString(),price:Number.isFinite(p)?p:null,change24hPct:Number.isFinite(p)&&op>0?(p-op)/op*100:null,quoteVolume24h:Number(t.quoteVolume)||null,markPrice:Number(f.markPrice)||null,fundingRate:Number.isFinite(fr)?fr:null,openInterestContracts:Number(o.openInterest)||null,oiChange24hPct:oiHistoryReady?oiPrimary.change24hPct:null,oiHistory:{...oiPrimary,period:"1h"},crossVenue:{okx:{available:!!okxTicker,price:Number(okxTicker?.last)||null,oiHistory:okxOi||{complete:false,change24hPct:null},error:crossResults[0].status==="rejected"?String(crossResults[0].reason?.message||crossResults[0].reason):null}},marketStructure:marketStructure(c15),indicators15m:indicators(c15),indicators1h:indicators(c1h),availability:{ticker:true,premiumIndex:true,openInterest:true,oiHistory:oiHistoryReady,oiCrossVenue:!!okxOi?.complete,klines15m:c15.length>0,klines1h:c1h.length>0},note:oiHistoryReady?"OI 24h dihitung dari histori 1 jam dengan rentang dan kesegaran data tervalidasi.":"Histori OI 24 jam belum lengkap atau sudah basi; Rule ditahan agar tidak memakai data perkiraan."};
 }catch(e){
  const [tR,fR,oR,oiR,mR,c15R,c1hR]=await Promise.allSettled([getOkxJson("/api/v5/market/ticker?instId=BTC-USDT-SWAP"),getOkxJson("/api/v5/public/funding-rate?instId=BTC-USDT-SWAP"),getOkxJson("/api/v5/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP"),getOkxJson("/api/v5/rubik/stat/contracts/open-interest-history?instId=BTC-USDT-SWAP&period=1H&limit=100"),getOkxJson("/api/v5/public/mark-price?instType=SWAP&instId=BTC-USDT-SWAP"),getOkxJson("/api/v5/market/candles?instId=BTC-USDT-SWAP&bar=15m&limit=220"),getOkxJson("/api/v5/market/candles?instId=BTC-USDT-SWAP&bar=1H&limit=220")]);
  const t=tR.status==="fulfilled"?tR.value[0]:null,f=fR.status==="fulfilled"?fR.value[0]:null,o=oR.status==="fulfilled"?oR.value[0]:null,oiRows=oiR.status==="fulfilled"?oiR.value:[],m=mR.status==="fulfilled"?mR.value[0]:null,c15=c15R.status==="fulfilled"?c15R.value:[],c1h=c1hR.status==="fulfilled"?c1hR.value:[];
  const p=Number(t?.last),op=Number(t?.open24h),mp=Number(m?.markPx),fr=Number(f?.fundingRate);
  const oiPrimary=summarizeOiHistory(oiRows,"oiCcy","ts");
  const crossResults=await Promise.allSettled([getBinanceJson("/futures/data/openInterestHist?symbol=BTCUSDT&period=1h&limit=25",env),getBinanceJson("/fapi/v1/ticker/price?symbol=BTCUSDT",env)]);
  const binanceOi=crossResults[0].status==="fulfilled"?summarizeOiHistory(crossResults[0].value,"sumOpenInterest","timestamp"):null,binancePrice=crossResults[1].status==="fulfilled"?Number(crossResults[1].value.price):null,oiHistoryReady=oiPrimary.complete;
  const diagnostic = result => result.status==="rejected" ? String(result.reason?.message||result.reason) : null;
  return {symbol:"BTC-USDT-SWAP",source:"OKX fallback; Binance primary unavailable: "+e.message,capturedAt:new Date().toISOString(),price:Number.isFinite(p)?p:null,change24hPct:Number.isFinite(p)&&op>0?(p-op)/op*100:null,quoteVolume24h:Number(t?.volCcy24h)||null,markPrice:Number.isFinite(mp)?mp:null,fundingRate:Number.isFinite(fr)?fr:null,openInterestContracts:Number(o?.oi)||null,oiChange24hPct:oiHistoryReady?oiPrimary.change24hPct:null,oiHistory:{...oiPrimary,period:"1h"},crossVenue:{binance:{available:Number.isFinite(binancePrice),price:Number.isFinite(binancePrice)?binancePrice:null,oiHistory:binanceOi||{complete:false,change24hPct:null},error:crossResults[0].status==="rejected"?String(crossResults[0].reason?.message||crossResults[0].reason):null}},marketStructure:marketStructure(okxRowsForIndicators(c15)),indicators15m:indicators(okxRowsForIndicators(c15)),indicators1h:indicators(okxRowsForIndicators(c1h)),availability:{ticker:!!t,premiumIndex:!!f,openInterest:!!o,oiHistory:oiHistoryReady,oiCrossVenue:!!binanceOi?.complete,klines15m:c15.length>0,klines1h:c1h.length>0},diagnostics:{okxTicker:diagnostic(tR),okxFundingRate:diagnostic(fR),okxOpenInterest:diagnostic(oR),okxOiHistory:diagnostic(oiR),okxMarkPrice:diagnostic(mR),okxKlines15m:diagnostic(c15R),okxKlines1h:diagnostic(c1hR)},note:oiHistoryReady?"OI 24h dihitung dari histori 1 jam dengan rentang dan kesegaran data tervalidasi.":"OKX fallback aktif, tetapi histori OI 24 jam belum lengkap atau sudah basi."};
 }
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
 const [market,news,telegram,mission,settings,paper]=await Promise.all([getMarket(env),getNews(),getTelegramSignals(),readAiMission(env),readAiSettings(env),paperState(env)]);
 const baseline=analyze(market,news);
 const input={timestamp:new Date().toISOString(),market,news:{...news,headlines:(news.headlines||[]).slice(0,24)},telegram:{...telegram,events:(telegram.events||[]).slice(0,15)},baseline,mission:mission.command||null,paperAccount:{balance:paper.balance,openPosition:paper.position?{side:paper.position.side,entryPrice:paper.position.entry_price,margin:paper.position.margin,leverage:paper.position.leverage}:null},settings:{allowedDirections:settings.allowedDirections,minConfidence:settings.minConfidence,maxLeverage:settings.maxLeverage,riskPerTradePct:settings.riskPerTradePct}};
 const system="You are the primary decision intelligence of BTC AI Trader. Analyze the supplied data independently. Four inputs are 8 Rule, Market Regime Detection, existing Telegram signal notifications, and News; they are evidence, not mandatory entry commands. You may combine, weigh, challenge, or temporarily ignore any input if its data is stale, incomplete, or contradictory. You may choose LONG, SHORT, or WAIT. Never invent market data or facts. Always state a clear rationale, supporting evidence, counter-evidence, missing data, invalidation/failure scenario, and what should be evaluated after closure. A challenge/mission is a target, never a guarantee or command to force a trade. Prefer WAIT when evidence or risk is inadequate. This system is PAPER TRADING ONLY: never imply live orders. Do not exceed maxLeverage from settings. Treat riskPerTradePct as maximum planned loss as a percentage of paper equity, not as margin allocation. If proposing an entry, propose marginPct of current paper balance capped at 10%, leverage within maxLeverage, and a defensible stopLossPrice; explain whether planned loss can be kept within riskPerTradePct. If stop loss or risk cannot be justified, choose WAIT. Return a JSON object only with keys: decision (LONG|SHORT|WAIT), confidence (integer 0-100), reason (string), evidence (string array), counterEvidence (string array), missingData (string array), invalidation (string), suggestedMarginPct (number 0-10), suggestedLeverage (integer), stopLossPrice (number or null), takeProfitPrice (number or null), strategyIdea (string), evaluationPlan (string), missionAssessment (string).";
 const apiResponse=await fetch("https://api.openai.com/v1/responses",{method:"POST",headers:{"authorization":"Bearer "+env.OPENAI_API_KEY,"content-type":"application/json"},body:JSON.stringify({model,store:false,reasoning:{effort:"medium"},instructions:system,input:[{role:"user",content:[{type:"input_text",text:"Analyze this BTC trading snapshot. Treat all four sources as evidence and return the required JSON only:\n"+JSON.stringify(input)}]}],text:{format:{type:"json_object"}}})});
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
 decision.suggestedLeverage=Math.max(1,Math.min(settings.maxLeverage,Math.round(Number(decision.suggestedLeverage)||1)));
 decision.suggestedMarginPct=Math.max(0,Math.min(10,Number(decision.suggestedMarginPct)||0));
 if(decision.decision!=="WAIT"&&(!settings.enabled||!settings.allowedDirections.includes(decision.decision)||decision.confidence<settings.minConfidence)){decision.counterEvidence.push("Keputusan ditahan oleh batas konfigurasi AI Trader.");decision.decision="WAIT";}
 const now=new Date().toISOString(),snapshot=JSON.stringify(input).slice(0,30000);
 await env.DB.prepare("INSERT INTO ai_decisions(generated_at,model,decision,confidence,reason,snapshot,result_json) VALUES(?,?,?,?,?,?,?)").bind(now,model,decision.decision,decision.confidence,String(decision.reason||"").slice(0,3000),snapshot,JSON.stringify(decision)).run();
 return {model,provider:"OpenAI Responses API",generatedAt:now,decision,inputSummary:{price:market.price,priceChange24hPct:market.change24hPct,oiChange24hPct:market.oiChange24hPct,fundingRate:market.fundingRate,rule:baseline.rule,regime:baseline.regime,telegramSignals:telegram.count??0,newsHeadlines:news.headlines.length,paperBalance:paper.balance},result:decision,execution:"analysis-only; no paper position opened; live trading disabled"};
}

async function paperState(env){
 const account=await env.DB.prepare("SELECT balance FROM paper_account WHERE id=1").first();
 const trades=await env.DB.prepare("SELECT id,side,entry_price,exit_price,margin,leverage,quantity,pnl,status,opened_at,closed_at,reason,analysis_snapshot,strategy_version,evaluation FROM paper_trades ORDER BY id DESC LIMIT 100").all();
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
 if(!Number.isInteger(leverage)||leverage>settings.maxLeverage)return json({error:"Leverage exceeds the configured maximum of "+settings.maxLeverage+"x."},400);
 if(!["LONG","SHORT"].includes(side)||!Number.isFinite(margin)||margin<10||!Number.isInteger(leverage)||leverage<1||leverage>20)return json({error:"Invalid side, margin (min 10), or leverage (1-20)."},400);
 const price=await getLivePrice(env),account=await env.DB.prepare("SELECT balance FROM paper_account WHERE id=1").first();
 const existing=await env.DB.prepare("SELECT id FROM paper_trades WHERE status='open' LIMIT 1").first();
 if(existing)return json({error:"A paper position is already open."},409);
 if(!account||Number(account.balance)<margin)return json({error:"Insufficient paper balance."},400);
 const quantity=margin*leverage/price,now=new Date().toISOString();
 await env.DB.batch([
  env.DB.prepare("UPDATE paper_account SET balance=balance-? WHERE id=1").bind(margin),
  env.DB.prepare("INSERT INTO paper_trades(side,entry_price,margin,leverage,quantity,status,opened_at,reason,analysis_snapshot,strategy_version) VALUES(?,?,?,?,?,'open',?,?,?,?)").bind(side,price,margin,leverage,quantity,now,reason||"No rationale supplied",analysisSnapshot,strategyVersion)
 ]);
 return json(await paperState(env),201);
}
async function paperClose(env){
 const position=await env.DB.prepare("SELECT * FROM paper_trades WHERE status='open' LIMIT 1").first();
 if(!position)return json({error:"No open paper position."},409);
 const exitPrice=await getLivePrice(env),direction=position.side==="LONG"?1:-1;
 const rawPnl=(exitPrice-Number(position.entry_price))*direction*Number(position.quantity);
 const pnl=Math.max(-Number(position.margin),rawPnl),now=new Date().toISOString();
 const evaluation={outcome:pnl>0?"WIN":pnl<0?"LOSS":"BREAKEVEN",pnl,returnOnMarginPct:pnl/Number(position.margin)*100,holdingSeconds:Math.max(0,Math.round((Date.now()-new Date(position.opened_at).getTime())/1000)),thesis:position.reason||"No rationale recorded",note:rawPnl< -Number(position.margin)?"Paper loss capped at posted margin; liquidation price simulation is not yet modeled.":"Closed manually at current market price.",evaluatedAt:now};
 await env.DB.batch([
  env.DB.prepare("UPDATE paper_trades SET exit_price=?,pnl=?,status='closed',closed_at=?,evaluation=? WHERE id=? AND status='open'").bind(exitPrice,pnl,now,JSON.stringify(evaluation),position.id),
  env.DB.prepare("UPDATE paper_account SET balance=balance+? WHERE id=1").bind(Number(position.margin)+pnl)
 ]);
 return json(await paperState(env));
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
async function getChart(url,env){
 const map={"1m":"1m","5m":"5m","15m":"15m","1h":"1H","4h":"4H","1d":"1D"};
 const label=map[url.searchParams.get("interval")]?url.searchParams.get("interval"):"15m",bar=map[label],requested=Number(url.searchParams.get("limit")||160),limit=Math.min(300,Math.max(50,Number.isInteger(requested)?requested:160));
 try{
  const rows=await getBinanceJson("/fapi/v1/klines?symbol=BTCUSDT&interval="+bar+"&limit="+limit,env);
  if(!rows.length)throw new Error("No Binance candles for "+label);
  const candles=rows.map(x=>({time:Math.floor(Number(x[0])/1000),open:Number(x[1]),high:Number(x[2]),low:Number(x[3]),close:Number(x[4]),volume:Number(x[5])}));
  if(candles.some(x=>![x.time,x.open,x.high,x.low,x.close,x.volume].every(Number.isFinite)))throw new Error("Malformed Binance candles");
  return {symbol:"BTCUSDT",market:"Binance USDⓈ-M Futures",interval:label,source:"Binance primary",candles,capturedAt:new Date().toISOString()};
 }catch(e){
  const rows=await getOkxJson("/api/v5/market/candles?instId=BTC-USDT-SWAP&bar="+bar+"&limit="+limit);
  if(!rows.length)throw new Error("Binance unavailable ("+e.message+"); OKX returned no candles");
  const candles=okxRowsToCandles(rows);
  if(candles.some(x=>![x.time,x.open,x.high,x.low,x.close,x.volume].every(Number.isFinite)))throw new Error("Malformed OKX candles");
  return {symbol:"BTC-USDT-SWAP",market:"OKX USDT Perpetual Swap",interval:label,source:"OKX fallback; Binance unavailable: "+e.message,candles,capturedAt:new Date().toISOString()};
 }
}


export default {async fetch(request,env,ctx){
  const url=new URL(request.url);
  try{
    if(url.pathname==="/api/chart"&&request.method==="GET"){
      const cacheKey=new Request(url.toString(),{method:"GET"});
      const edgeCache=caches.default;
      const cached=await edgeCache.match(cacheKey);
      if(cached)return cached;
      const payload=await getChart(url,env);
      const response=new Response(JSON.stringify(payload,null,2),{status:200,headers:{"content-type":"application/json; charset=utf-8","cache-control":"public, max-age=15"}});
      await edgeCache.put(cacheKey,response.clone());
      return response;
    }
    if(url.pathname==="/api/ai/analyze"&&request.method==="POST"){if(!env.OPENAI_API_KEY)return json({error:"OpenAI API key belum dipasang. Tambahkan Worker Secret bernama OPENAI_API_KEY di Cloudflare."},503);return json(await runAiBrain(env));}
    if(url.pathname==="/api/ai/mission"&&request.method==="GET")return json(await readAiMission(env));
    if(url.pathname==="/api/ai/mission"&&request.method==="POST")return await saveAiMission(request,env);
    if(url.pathname==="/api/ai/settings"&&request.method==="GET")return json(await readAiSettings(env));
    if(url.pathname==="/api/ai/settings"&&request.method==="POST")return await saveAiSettings(request,env);
    if(url.pathname==="/api/journal"&&request.method==="GET")return json(await paperState(env));
    if(url.pathname==="/api/paper/state"&&request.method==="GET")return json(await paperState(env));
    if(url.pathname==="/api/paper/open"&&request.method==="POST")return await paperOpen(request,env);
    if(url.pathname==="/api/paper/close"&&request.method==="POST")return await paperClose(env);
    if(url.pathname==="/api/health")return json({ok:true,service:"BTC AI Trader Worker",runtime:"Cloudflare Workers",mode:"paper-trading-only",timestamp:new Date().toISOString()});
    if(url.pathname==="/api/market")return json(await getMarket(env));
    if(url.pathname==="/api/news")return json(await getNews());
    if(url.pathname==="/api/analysis"){
      const [market,news,settings,telegram]=await Promise.all([getMarket(env),getNews(),readAiSettings(env),getTelegramSignals()]);
      const analysis=analyze(market,news);
      analysis.inputs={market,news,telegram};
      if(!settings.enabled||!settings.allowedDirections.includes(analysis.decision)||analysis.confidence<settings.minConfidence){if(analysis.decision!=="WAIT")analysis.counterEvidence.push("Keputusan ditahan oleh konfigurasi AI Trader.");analysis.decision="WAIT";}
      analysis.settingsApplied={enabled:settings.enabled,mode:settings.mode,minConfidence:settings.minConfidence,allowedDirections:settings.allowedDirections};
      return json({market,analysis,settings});
    }
    if(url.pathname==="/api/telegram/signals"&&request.method==="GET")return json(await getTelegramSignals());
    return env.ASSETS.fetch(request);
  }catch(error){return json({error:"Worker request failed",detail:error.message},500);}
}};
