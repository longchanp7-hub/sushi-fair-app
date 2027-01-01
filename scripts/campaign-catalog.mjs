import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import * as cheerio from 'cheerio';
import {source} from './source-registry.mjs';
import {canonicalCampaignUrl as canonical, campaignPhase, catalogToday, campaignReviewExpired, distinctCampaigns, isNonFoodCampaignTitle} from '../app/campaign-catalog.js';
export const SOURCES = {
  kappasushi:{indices:[source('kappasushi','campaigns'),'https://prtimes.jp/companyrdf.php?company_id=18731'],detail:u=>(u.hostname==='prtimes.jp'&&/\/main\/html\/rd\/p\/\d+\.000018731\.html$/.test(u.pathname))||(u.hostname==='www.kappasushi.jp'&&u.pathname!=='/'&&!/^\/(?:campaign_list|shop|support|info\/|202302_news|kappa-action)/.test(u.pathname))},
  tokubei:{indices:['https://www.nigirinotokubei.com/',source('tokubei','info')],detail:u=>u.hostname==='www.nigirinotokubei.com'&&/^\/info\/\d+\/?$/.test(u.pathname)},
};
const ROOT=fileURLToPath(new URL('..',import.meta.url)),FAIR=path.join(ROOT,'app/data/fairs.json');
const clean=v=>String(v??'').normalize('NFKC').replace(/\s+/g,' ').trim();
const DAY=86400000,HORIZON=45,LOOKBACK=90,RECENT_OPEN_RELEASE=14,MAX_DETAILS=240;
const eligible=/フェア|祭り|まつり|キャンペーン|トロの日|ランチ|スイーツ|パスポート|優待|お徳なセット|周年祭|おせち|期間限定|増量|おすすめ|食べ放題/;
const irrelevant=/訂正|お詫び|休止|休業|偽|なりすまし|テレビ|放送|採用|募集|決算|株主|業績|会社説明|価格改定|価格変更|値上げ|呼出通知|呼び出し通知|呼出し通知|通知メール/;
const campaignAction=/販売|提供|発売|実施|予約受付|ご予約|注文|クーポン|割引|OFF|オフ|新登場|登場|コラボ/;
const transactionEvidence=/販売期間|販売店舗|実施店舗|予約受付期間|(?:お受け取り|受け取り|受取).*期間|税込\s*[\d,]+\s*円|[\d,]+\s*円\s*[（(]税込|お持ち帰りWEB予約|クーポン/;
const foodServiceEvidence=/寿司|すし|鮨|しゃり|シャリ|メニュー|商品|まぐろ|鮪|サーモン|さんま|秋刀魚|えび|海老|かに|蟹|うに|イクラ|いくら|ほたて|帆立|スイーツ|セット|おせち|食べ放題/;
const key=u=>createHash('sha256').update(u).digest('hex').slice(0,20);
const NAGANO_TWO_PHASE_URL='https://prtimes.jp/main/html/rd/p/000001226.000018731.html';
const KAPPA_SET_URL='https://prtimes.jp/main/html/rd/p/000001235.000018731.html';
function iso(y,m,d){const v=`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;const parsed=new Date(v+'T00:00:00Z');return Number.isFinite(+parsed)&&parsed.toISOString().slice(0,10)===v?v:null;}
export function parseDates(value,year=Number(catalogToday().slice(0,4))){
 const s=clean(value).replace(/20\d{2}[./年]\d{1,2}[./月]\d{1,2}日?\s*更新/g,'');
 const date='(?:(20\\d{2})[年./]\\s*)?(\\d{1,2})[月./]\\s*(\\d{1,2})日?',weekday='(?:\\s*[（(][^）)]{1,8}[）)])?';
 let m=s.match(new RegExp(date+weekday+'\\s*[～〜~−–—-]\\s*'+date));
 if(m){const y=+(m[1]||year),ey=+(m[4]||(+m[5]<+m[2]?y+1:y));return {startDate:iso(y,+m[2],+m[3]),endDate:iso(ey,+m[5],+m[6])};}
 m=s.match(new RegExp(date+weekday+'\\s*(?:から|より)\\s*'+date+weekday+'\\s*まで'));
 if(m){const y=+(m[1]||year),ey=+(m[4]||(+m[5]<+m[2]?y+1:y));return {startDate:iso(y,+m[2],+m[3]),endDate:iso(ey,+m[5],+m[6])};}
 m=s.match(new RegExp(date+weekday+'\\s*(?:限定|のみ|一日|1日限定)'));
 if(m){const d=iso(+(m[1]||year),+m[2],+m[3]);return {startDate:d,endDate:d};}
 m=s.match(new RegExp(date+weekday+'\\s*(?:[～〜~]|から|より|開始|スタート)'));
 if(m)return {startDate:iso(+(m[1]||year),+m[2],+m[3]),endDate:null};
 m=s.match(new RegExp('(?:販売日|開催日|(?:販売|開催|実施|提供)期間)\\s*[:：]?\\s*'+date+weekday+'(?:\\s|$)'));
 if(m){const d=iso(+(m[1]||year),+m[2],+m[3]);return {startDate:d,endDate:d};}
 m=s.match(new RegExp('[～〜~]\\s*'+date+weekday+'\\s*まで'));
 if(m)return {startDate:null,endDate:iso(+(m[1]||year),+m[2],+m[3])};
 return {startDate:null,endDate:null};
}
function titleOnly(v){return clean(v).replace(/^20\d{2}[./年]\d{1,2}[./月]\d{1,2}日?\s*更新\s*/,'').replace(/\s*[|｜].*$/,'').replace(/^予告\s*/,'').trim();}
function category(t){return /セットメニュー|お得なセット/.test(t)?'set':/お持ち帰り|持ち帰り|テイクアウト/.test(t)?'takeout':/ランチ/.test(t)?'lunch':/スイーツ|ゼリー|アイス|アサイー/.test(t)?'dessert':/パスポート|優待/.test(t)?'benefit':/おせち|予約/.test(t)?'preorder':/店舗限定|店[】〗\]]|周年祭/.test(t)?'store_limited':/フェア|祭り|トロの日|増量/.test(t)?'fair':'other';}
function textLines($,root){const el=root.clone();el.find('script,style,nav,header,footer').remove();el.find('br').replaceWith('\n');el.find('p,div,li,dt,dd,h1,h2,h3,h4,tr').append('\n');return el.text().split(/\n+/).map(clean).filter(Boolean);}
function hasCampaignEvidence(title,lines){const text=clean([title,...lines].join(' '));return campaignAction.test(text)&&transactionEvidence.test(text);}
function labeledPickupRange(lines,year){
 const marker=/(?:対象商品(?:の)?|対象)?(?:お受け取り|受け取り|受取)(?:対象)?期間/;
 for(const line of lines){const m=line.match(marker);if(!m)continue;const r=parseDates(line.slice((m.index||0)+m[0].length),year);if(r.startDate||r.endDate)return r;}
 return {startDate:null,endDate:null};
}
function takeoutScopeNote(lines,year){
 const text=lines.join(' '),notes=['お持ち帰り向け。店内飲食の価格・フェアとは別扱いです。'];
 if(/アプリ会員/.test(text))notes.push('アプリ会員対象。');
 const minimum=text.match(/税込\s*([\d,]+)\s*円以上/),discount=text.match(/税込\s*([\d,]+)\s*円\s*(?:OFF|オフ)/i);
 if(minimum&&discount)notes.push(`税込${Number(minimum[1].replace(/,/g,'')).toLocaleString('ja-JP')}円以上のWEB予約で税込${Number(discount[1].replace(/,/g,'')).toLocaleString('ja-JP')}円OFF。`);
 const pickup=labeledPickupRange(lines,year);if(pickup.startDate&&pickup.endDate)notes.push(`受取対象 ${pickup.startDate}〜${pickup.endDate}。`);
 if(/一部改装中|一部改装|休業中店舗/.test(text))notes.push('一部改装中・休業中店舗を除きます。');
 return notes.join(' ');
}
export function discoverIndex(html,indexUrl,chain){
 const found=new Map(),isFeed=/<(?:rss\b|rdf:RDF)/i.test(html),$=cheerio.load(html,isFeed?{xmlMode:true}:{});
 function add(href,title,text,extra={}){
  let u;try{u=new URL(href,indexUrl);}catch{return;}
  if(!SOURCES[chain].detail(u))return;
  const sourceUrl=canonical(u.href),fairName=titleOnly(title)||'プレスリリース';
  const identity=u.hostname==='www.kappasushi.jp'&&u.pathname==='/menu2'?sourceUrl+'#announcement='+key(fairName):sourceUrl;
  const year=Number(String(extra.publishedAt||text).match(/20\d{2}/)?.[0]||catalogToday().slice(0,4));
  const e={sourceUrl,identity,fairName,indexText:clean(text),indexUrl,...parseDates(text,year),...extra};
  const old=found.get(identity);if(!old||e.indexText.length>old.indexText.length)found.set(identity,e);
 }
 if(isFeed){$('item').each((_,el)=>{const n=$(el),title=n.find('title').text(),publishedAt=n.children().filter((_,c)=>/^(?:dc:date|pubDate|date)$/.test(c.name||'')).first().text();add(n.find('link').text()||n.attr('rdf:about'),title,`${title} ${n.find('description').text()}`,{publishedAt});});return [...found.values()];}
 $('header,footer,nav,script,style').remove();
 $('a[href]').each((_,a)=>{
  const node=$(a),parent=node.closest('li'),alt=clean(node.find('img').map((_,i)=>$(i).attr('alt')||'').get().join(' '));
  const label=clean(node.text()),context=clean((parent.length?parent:node).text());
  const heading=clean(node.find('h1,h2,h3,h4,strong').first().text());
  add(node.attr('href'),heading||alt||label,`${label} ${context}`,{fromOfficialList:chain==='kappasushi'&&new URL(indexUrl).hostname==='www.kappasushi.jp'});
 });
 return [...found.values()];
}
export function entryExclusion(e,previous=[],today=catalogToday()){
 if(irrelevant.test(e.fairName)||isNonFoodCampaignTitle(e.fairName))return 'not_food_campaign';
 if(e.sourceUrl!==NAGANO_TWO_PHASE_URL && campaignPhase(e,today)==='ended')return 'ended';
  // The official release's 10/22–11/11 second phase must survive the first period's expiration.
  if(e.sourceUrl===NAGANO_TWO_PHASE_URL && today>'2026-11-11')return 'ended';
 const published=Date.parse(e.publishedAt);
 const knownCurrent=previous.some(x=>canonical(x.sourceUrl)===canonical(e.sourceUrl)&&campaignPhase(x,today)!=='ended');
 if(!e.fromOfficialList&&Number.isFinite(published)&&Date.parse(today)-published>LOOKBACK*DAY&&!knownCurrent&&!(e.endDate&&e.endDate>=today))return 'feed_older_than_90_days';
 return null;
}
export function releaseNeedsConfirmation(entry,range,today=catalogToday()){
 if(new URL(entry.sourceUrl).hostname!=='prtimes.jp'||entry.fromOfficialList||range.endDate||campaignPhase(range,today)==='upcoming')return false;
 const anchors=[Date.parse(entry.publishedAt),Date.parse(range.startDate)].filter(Number.isFinite);
 return anchors.length>0&&Date.parse(today)-Math.max(...anchors)>RECENT_OPEN_RELEASE*DAY;
}
export function parseProducts(lines,sourceUrl,range){
 const out=[];
 for(let i=0;i<lines.length;i++)for(const text of [lines[i],`${lines[i]} ${lines[i+1]||''}`]){
  if(text.length>250||/販売期間|販売店舗|対象店舗|合計|割引|クーポン|以上|お買い上げ|OFF|オフ|早割|値引|円引|還元|ポイント/.test(text))continue;
  const p=text.match(/(?:税込\s*([\d,]+)\s*円|([\d,]+)\s*円\s*[（(]税込[）)])/);if(!p)continue;
  const before=text.slice(0,p.index).replace(/^[・●■◆◇\s]+/,''),quotes=[...before.matchAll(/[『「]([^』」]+)[』」]/g)];
  let name=quotes.at(-1)?.[1]||before.replace(/\s*[（(]?\s*[\d,]+円.*$/,'').replace(/\s*(?:一|二|三|\d+)貫\s*$/,'').replace(/[（(\s]+$/,'');
  name=clean(name).replace(/^(?:店内切付(?:\/直火炙り)?|直火炙り)\s*/,'').replace(/[.．・]{2,}$/,'').trim();
  // Admission categories and leftover charges are conditions, not food products.
  // A preceding heading may be joined to the label; real お子様セット dishes survive.
  if(/(?:^|\s)(?:一般|大人|小学生|中学生|高校生|大学生|大学院生|中学生[~〜～]大学院生|シニア|幼児|未就学児|平日学割)(?:\s*\([^)]*\))?\s*[:：]?$/.test(name)
    ||/食べ残し|(?:シャリ|しゃり|食事)を?残|キャンセル料/.test(name)
    ||/^(?:※|\*|注[:：]|注意事項)/.test(name)
    ||/レシート|応募(?:条件|期間|方法|対象|口数)|抽選(?:対象|応募)|お会計(?:金額)?/.test(name))continue;
  if(!name||name.length>65||/^[※*＊・●■◆◇\-―ー]+$/.test(name)||/[。]|税込|販売|提供|購入|価格|通常|全店|プレス/.test(name)||/^(?:トロの日|.+キャンペーン|.+祭り)$/.test(name))continue;
  const price=Number((p[1]||p[2]).replace(/,/g,''));if(!(price>0&&price<100000))continue;
  const suffix=text.slice(p.index+p[0].length,p.index+p[0].length+5);
  out.push({name,price,priceType:/^[）)\s]*[～〜~]/.test(suffix)?'from':'listed',...range,sourceUrl,saleStatus:campaignPhase(range),scrapeStatus:'ok'});break;
 }
 return [...new Map(out.map(x=>[`${x.name}|${x.price}`,x])).values()];
}

// The October four-day food bundles appear next to an unrelated receipt lottery.
// Read only explicit set headings and the four labelled promotional prices.
export function parseKappaLimitedSets(lines,url,range,today=catalogToday()){
 const names=['まぐろ＆貝食べ比べセット','贅沢よくばり寿司セット','ラーメン＆サラダセット','アサイー＆わらび餅セット'];
 const rows=lines.map(clean);
 const starts=names.map(name=>rows.findIndex(line=>line.replace(/^[■◆●・\s]+/,'').replace(/^[「『]|[」』]$/g,'')===clean(name)));
 if(starts.some(i=>i<0)||!starts.every((v,i)=>!i||v>starts[i-1]))return [];
 const out=[];
 for(let i=0;i<names.length;i++){
  const body=rows.slice(starts[i]+1,Math.min(starts[i+1]??rows.length,starts[i]+18));
  const pos=body.findIndex(s=>/4日間限定特別価格/.test(s));
  if(pos<0)return [];
  const priceText=clean(body[pos]+' '+(body[pos+1]||''));
  const m=priceText.match(/4日間限定特別価格\s*[:：]?\s*税込\s*([0-9,]+)\s*円\s*[~〜～]?/);
  const price=m?Number(m[1].replace(/,/g,'')):null;
  if(!Number.isFinite(price)||price<=0||price>=100000)return [];
  out.push({name:names[i],price,priceType:'from',...range,sourceUrl:url,
   saleStatus:campaignPhase(range,today),scrapeStatus:'ok'});
 }
 return out;
}

export function parseDetail(html,entry,chain,today=catalogToday()){
 const $=cheerio.load(html),root=$('#press-release-body,.press-release-body,.release-body,article,main,#main,#contents').first();
 const lines=textLines($,root.length?root:$('body')),heading=clean($('h1').first().text()),meta=clean($('meta[property="og:title"]').attr('content')||$('title').text());
 let title=titleOnly(entry.fromOfficialList?entry.fairName:heading&&eligible.test(heading)?heading:meta&&eligible.test(meta)?meta:entry.fairName);
 if(/トロの日/.test(title))title='トロの日';
 const year=Number(String(entry.publishedAt||entry.indexText||meta).match(/20\d{2}/)?.[0]||today.slice(0,4));
 const periods=lines.filter(l=>/(?:販売日|開催日|予約受付期間|(?:販売|開催|実施|提供|配布|予約|受取|受け取り|お受け取り)期間)/.test(l));
 let range={startDate:entry.startDate||null,endDate:entry.endDate||null};
 const texts=entry.fromOfficialList?[entry.indexText,...periods,`${heading} ${meta}`]:[...periods,entry.indexText,`${heading} ${meta}`,...lines.slice(0,45)];
 for(const text of texts){const r=parseDates(text,year);if(r.startDate||r.endDate){range=r;break;}}
 const body=lines.join(' ');
 if(entry.directWinterCheck){
   if(!/ぶりと北海祭り/.test(heading+' '+meta+' '+body)||!body.includes('全19品')||
      range.startDate!=='2026-11-10'||range.endDate!=='2027-01-11'||/早期終了|販売を終了/.test(body))
     throw new Error('Winter notice no longer matches the reviewed release');
   title='ぶりと北海祭り';
 }
 if(chain==='kappasushi'&&entry.sourceUrl===KAPPA_SET_URL){
  const saleLine=lines.find(line=>/販売期間/.test(line)&&/10月22日/.test(line)&&/10月25日/.test(line));
  const rangeFromSale=saleLine?parseDates(saleLine,2026):null;
  if(rangeFromSale?.startDate==='2026-10-22'&&rangeFromSale.endDate==='2026-10-25')range=rangeFromSale;
 }
 if(chain==='kappasushi'&&!/かっぱ寿司|カッパ・クリエイト/.test(body+' '+meta))throw new Error('Wrong brand in release');
  // Retain the published multi-phase release until 11/11. The final reconciliation
  // step builds accurately dated and separately classified per-phase products.
  if(chain==='kappasushi'&&entry.sourceUrl===NAGANO_TWO_PHASE_URL
    &&/長野市フェア/.test(body)&&/10月22日/.test(body)&&/11月11日/.test(body)){
    range={startDate:'2026-10-01',endDate:'2026-11-11'};
  }
 const datedFoodService=Boolean(range.startDate||range.endDate)&&campaignAction.test(`${title} ${body}`)&&foodServiceEvidence.test(`${title} ${body}`);
 const cat=category(title),phase=campaignPhase(range,today);
 const foodTitle=/寿司|すし|鮨|しゃり|シャリ|ラーメン|おでん|アイス|カタラーナ|プリン|パフェ|ジュレ|りんご|おせち|恵方巻|海鮮|ぶり|鰤|ふぐ|かに|蟹|まぐろ|牛肉|和牛|貝|ほたて|うに|イクラ|いくら|サーモン|食べ放題/.test(title);
 // The campaign index also links to evergreen store notices and marketing.
 // A recognized food title/topic or specific food sales evidence is required.
 const campaignLike=eligible.test(title)||datedFoodService||(foodTitle&&(entry.fromOfficialList||hasCampaignEvidence(title,lines)));
 if(!campaignLike||irrelevant.test(title)||isNonFoodCampaignTitle(title))return {excludedReason:'not_food_campaign',title};
 if(phase==='ended')return {excludedReason:'ended',title,...range};
 if(range.startDate&&new Date(range.startDate)-new Date(today)>HORIZON*DAY)return {excludedReason:'beyond_45_day_horizon',title,...range};
 // Not 'ended': this older release simply cannot establish present availability by itself.
 if(releaseNeedsConfirmation(entry,range,today))return {excludedReason:'current_status_unconfirmed',title,...range};
 const sharedMenu=new URL(entry.sourceUrl).pathname==='/menu2';
 const items=sharedMenu?[]:chain==='kappasushi'&&entry.sourceUrl===KAPPA_SET_URL
  ?parseKappaLimitedSets(lines,entry.sourceUrl,range,today)
  :parseProducts(lines,entry.sourceUrl,range).map(x=>({...x,saleStatus:campaignPhase(x,today)}));
 const note=chain==='kappasushi'&&entry.sourceUrl===KAPPA_SET_URL?'2026年10月22日〜25日の4日間限定セット。店内飲食限定で、店舗ごとに価格・取扱商品が異なる場合があります。品切れ・早期終了の場合があります。レシート応募は別企画です。':cat==='takeout'?takeoutScopeNote(lines,year):cat==='lunch'?'平日限定ランチ。提供時間・対象店舗は公式告知で確認してください。':cat==='benefit'?'優待・配布条件があります。年齢条件、配布期間と利用期間を公式告知で確認してください。':cat==='store_limited'?'対象店舗限定の告知です。選択店舗での実施を保証しません。':cat==='preorder'?'予約商品の告知です。申込期限と受取・販売日は公式で確認してください。':/店内飲食限定/.test(body)?'店内飲食限定。店舗により価格・取扱いが異なり、数量限定・売り切れの場合があります。':'対象店舗・店内／持ち帰り・数量限定などの条件は公式告知で確認してください。';
 return {id:`${chain}-${key(entry.identity||entry.sourceUrl)}`,fairName:chain==='kappasushi'&&entry.sourceUrl===KAPPA_SET_URL?'秋のお得なセットメニュー（4日間限定）':title,sourceUrl:entry.sourceUrl,indexUrl:entry.indexUrl,...range,campaignPhase:phase,category:cat,scopeNote:note,items,itemStatus:items.length?'parsed':'unavailable',metadataStatus:range.startDate?'parsed':'partial',lastConfirmedAt:new Date().toISOString()};
}
async function get(url){let last;for(let attempt=0;attempt<2;attempt++){try{const r=await fetch(url,{signal:AbortSignal.timeout(16000),headers:{'user-agent':'Mozilla/5.0 SushiFairOfficialCatalog/1.0','accept-language':'ja-JP','cache-control':'no-cache'}});if(!r.ok){const e=new Error(`HTTP ${r.status}`);e.retryable=r.status>=500||r.status===429;throw e;}return await r.text();}catch(e){last=e;if(e.retryable===false)break;if(!attempt)await new Promise(r=>setTimeout(r,800));}}throw last;}
async function pool(values,fn){let cursor=0;await Promise.all(Array.from({length:3},async()=>{while(cursor<values.length){const n=cursor++;await fn(values[n]);}}));}
function freshPrevious(row,now){return Boolean(row?.lastConfirmedAt&&now-Date.parse(row.lastConfirmedAt)<3*DAY&&now>=Date.parse(row.lastConfirmedAt));}

const TOKU_MAIN='https://www.nigirinotokubei.com/info/10346';
const TOKU_ATOM='https://www.atom-corp.co.jp/fair/fair.php?fair_no=3729';
const TOKU_PREFIX='tokubei-recurring-';
const TOKU_SNAPSHOT='2026-10-23',TOKU_SNAPSHOT_END='2026-10-30';
const DAY_MS=86400000;
const shift=(s,n)=>new Date(Date.parse(s+'T00:00:00Z')+n*DAY_MS).toISOString().slice(0,10);
const dayIso=(y,m,d)=>{const v=new Date(Date.UTC(y,m-1,d));return v.getUTCFullYear()===y&&v.getUTCMonth()===m-1&&v.getUTCDate()===d?v.toISOString().slice(0,10):null;};
export function tokubeiSourceVerified(html){
 const t=clean(cheerio.load(html)('body').text()).replace(/\s+/g,'');
 return /徳兵衛の日/.test(t)&&/毎月9日/.test(t)&&/毎月19日/.test(t)&&/毎月29日/.test(t)
  &&/7貫盛り/.test(t)&&/1,?089円/.test(t)&&/1,?000円以上/.test(t)
  &&/200円券/.test(t)&&/翌月18日/.test(t)&&/3倍/.test(t);
}
const tokuNote=d=>d===9
 ?'毎月9日は限定7貫盛り税込1,089円。店内飲食限定・季節で内容変更・数量限定。稲沢店など独自実施店は価格や内容が異なります。'
 :d===19
 ?'毎月19日、割引・株主優待適用後の税込1,000円以上のお会計（1会計）につき200円券1枚配布。券は翌20日～翌月18日まで有効、9日・19日・29日は利用不可。'
 :'毎月29日はアトムアプリ共通来店ポイント3倍。天王店・扶桑店・関店・桑名店・今伊勢店・稲沢店はアトムアプリを運用しておらず、内容が異なります。';
export function tokubeiRecurringRows(today,sourceUrl=TOKU_MAIN,stale=false){
 const rows=[],start=Date.parse(today+'T00:00:00Z');
 for(let t=start;t<=start+45*DAY_MS;t+=DAY_MS){
  const dt=new Date(t),day=dt.getUTCDate();
  if(![9,19,29].includes(day))continue;
  const date=dt.toISOString().slice(0,10),phase=date===today?'active':'upcoming';
  const items=day===9?[{name:'徳兵衛の日限定7貫盛り',price:1089,priceType:'listed',sourceUrl,startDate:date,endDate:date,saleStatus:phase,scrapeStatus:'ok'}]:[];
  rows.push({id:TOKU_PREFIX+'day-'+date,kind:day===9?'monthly_food':'monthly_benefit',
   fairName:day===9?'徳兵衛の日｜9日限定7貫盛り':day===19?'徳兵衛の日｜19日200円券配布':'徳兵衛の日｜29日アトムポイント3倍',
   sourceUrl,startDate:date,endDate:date,campaignPhase:phase,category:day===9?'fair':'benefit',
   scopeNote:tokuNote(day),items,itemStatus:items.length?'parsed':'unavailable',
   metadataStatus:'parsed',...(stale?{retainedFromPrevious:true}:{})});
 }
 // A previously issued 200-yen voucher is redeemable; no coupon is handed out outside the 19th.
 for(let i=-45;i<=0;i++){
  const issued=shift(today,i),d=new Date(issued+'T00:00:00Z');
  if(d.getUTCDate()!==19)continue;
  const startDate=dayIso(d.getUTCFullYear(),d.getUTCMonth()+1,20);
  const endDate=dayIso(d.getUTCFullYear(),d.getUTCMonth()+2,18);
  if(endDate<today)continue;
  rows.push({id:TOKU_PREFIX+'coupon-'+issued,kind:'coupon_redemption',
   fairName:'徳兵衛の日｜'+issued.slice(5).replace('-','/')+'配布の200円券（保有者限定）',
   sourceUrl,startDate,endDate,campaignPhase:campaignPhase({startDate,endDate},today),category:'benefit',
   scopeNote:'19日に配布された券を受け取った方のみ対象。翌20日～翌月18日まで使用可、毎月9日・19日・29日は使用不可。新しい200円券の配布は19日だけです。',
   items:[],itemStatus:'unavailable',metadataStatus:'parsed',...(stale?{retainedFromPrevious:true}:{})});
 }
 return rows;
}
async function attachTokubeiRows(rows,today,fetcher){
 let verified=null;const errors=[];
 for(const url of [TOKU_MAIN,TOKU_ATOM]){
  try{if(tokubeiSourceVerified(await fetcher(url))){verified=url;break;}errors.push(url+': changed or incomplete official terms');}
  catch(e){errors.push(url+': '+e.message);}
 }
 const snapshot=!verified&&today>=TOKU_SNAPSHOT&&today<=TOKU_SNAPSHOT_END;
 for(let i=rows.length-1;i>=0;i--)if(String(rows[i].id||'').startsWith(TOKU_PREFIX))rows.splice(i,1);
 const parent=rows.find(x=>canonical(x.sourceUrl)===canonical(TOKU_MAIN));
 if(parent)Object.assign(parent,{kind:'recurrence_summary',fairName:'徳兵衛の日（毎月9日・19日・29日）',
  category:'benefit',startDate:null,endDate:null,campaignPhase:'unknown',
  items:[],itemStatus:'unavailable',scopeNote:'9日：限定7貫盛り、19日：200円券配布、29日：アトムアプリポイント3倍（一部店舗は対象外）。'});
 else if(verified||snapshot)rows.push({id:TOKU_PREFIX+'source',kind:'recurrence_summary',fairName:'徳兵衛の日（毎月9日・19日・29日）',
  sourceUrl:TOKU_MAIN,startDate:null,endDate:null,campaignPhase:'unknown',category:'benefit',
  items:[],itemStatus:'unavailable',scopeNote:'毎月9日・19日・29日は特典内容が異なります。'});
 const generated=verified||snapshot?tokubeiRecurringRows(today,verified||TOKU_MAIN,snapshot):[];
 rows.push(...generated);
 const report={state:verified?'verified':'partial',sourceUrl:verified,
  checkedAt:verified?new Date().toISOString():null,verifiedSnapshotAt:TOKU_SNAPSHOT,
  usingRecentSnapshot:snapshot,failures:errors,
  upcomingDays:generated.filter(x=>x.kind==='monthly_food'||x.kind==='monthly_benefit').map(x=>x.startDate)};
 console.log('Tokubei dated specials '+report.state+': '+generated.length+(snapshot?' (previously verified; current source unavailable)':''));
 return report;
}

export async function collectChain(chain,previous=[],today=catalogToday(),fetcher=get,previousAnchors={}){
 const attemptedAt=new Date().toISOString(),indexResults=[],entries=new Map(),failures=[];
 for(const url of SOURCES[chain].indices){try{const html=await fetcher(url),links=discoverIndex(html,url,chain);if(!links.length)throw new Error('No announcement links: index structure may have changed');indexResults.push({url,status:'ok',count:links.length});for(const e of links){const id=e.identity||e.sourceUrl,old=entries.get(id);if(!old||e.indexText.length>old.indexText.length)entries.set(id,e);}}catch(e){indexResults.push({url,status:'failed',error:e.message});failures.push({url,error:e.message});}}
 // Keep checking the dated notice while it is valid, even after it leaves the news list.
 const winter='https://www.nigirinotokubei.com/info/11410';
 if(chain==='tokubei' && today>='2026-11-10' && today<='2027-01-11' &&
    ![...entries.values()].some(e=>canonical(e.sourceUrl)===winter)){
   entries.set(winter,{sourceUrl:winter,indexText:'',fairName:'',publishedAt:null,directWinterCheck:true});
 }
 const inventory=[],rows=[],now=Date.parse(attemptedAt),all=[],firstObserved={...previousAnchors};
 for(const e of entries.values()){const reason=entryExclusion(e,previous,today);if(reason)inventory.push({...e,excludedReason:reason});else all.push(e);}
 if(all.length>MAX_DETAILS)throw new Error(`${chain}: ${all.length} in-scope links exceed scan limit ${MAX_DETAILS}; coverage is not complete`);
 await pool(all,async e=>{
  try{const row=parseDetail(await fetcher(e.sourceUrl),e,chain,today);if(row.excludedReason){inventory.push({...e,...row});return;}
    const old=previous.find(x=>x.id===row.id);
    row.firstObservedOn=firstObserved[row.id]||old?.firstObservedOn||old?.lastConfirmedAt?.slice(0,10)||today;
    if(!row.startDate&&!row.endDate)firstObserved[row.id]=row.firstObservedOn;
    if(campaignReviewExpired(row,today)){inventory.push({...e,excludedReason:'current_status_unconfirmed'});return;}
    rows.push(row);inventory.push({sourceUrl:e.sourceUrl,fairName:row.fairName,expected:true,id:row.id});}
  catch(error){
   failures.push({url:e.sourceUrl,error:error.message});
   const id=`${chain}-${key(e.identity||e.sourceUrl)}`,old=previous.find(x=>x.id===id&&freshPrevious(x,now)&&campaignPhase(x,today)!=='ended'&&!isNonFoodCampaignTitle(x.fairName)&&!campaignReviewExpired(x,today));
   if(old){rows.push({...old,retainedFromPrevious:true});inventory.push({sourceUrl:e.sourceUrl,expected:true,id});}
   else inventory.push({sourceUrl:e.sourceUrl,unresolved:true,error:error.message});
  }
 });
 if(failures.length)for(const old of previous)if(freshPrevious(old,now)&&campaignPhase(old,today)!=='ended'&&!isNonFoodCampaignTitle(old.fairName)&&!campaignReviewExpired(old,today)&&!rows.some(x=>x.id===old.id)&&!inventory.some(x=>canonical(x.sourceUrl)===canonical(old.sourceUrl)&&x.excludedReason))rows.push({...old,retainedFromPrevious:true});
 const distinct=distinctCampaigns(rows);
 const kept=new Set(distinct.map(x=>x.id));
 for(const proof of inventory)if(proof.expected&&!kept.has(proof.id)){
  proof.expected=false;
  proof.excludedReason='duplicate_campaign';
 }
 rows.splice(0,rows.length,...distinct);
 const recurringDayCoverage=chain==='tokubei'?await attachTokubeiRows(rows,today,fetcher):null;
 rows.sort((a,b)=>String(a.startDate||'').localeCompare(String(b.startDate||''))||a.id.localeCompare(b.id));
 if(rows.length>30)console.warn(`::warning::${chain} has ${rows.length} accepted campaign records; review official source structure and classification`);
 const coverage={version:2,state:failures.length||inventory.some(x=>x.unresolved)?'partial':'complete',attemptedAt,indices:indexResults,expectedUrls:[...new Set(inventory.filter(x=>x.expected).map(x=>x.sourceUrl))].sort(),expectedIds:inventory.filter(x=>x.expected).map(x=>x.id).sort(),failures,inventory:inventory.sort((a,b)=>a.sourceUrl.localeCompare(b.sourceUrl)),horizonDays:HORIZON,feedLookbackDays:LOOKBACK,openEndedReleaseReviewAfterDays:RECENT_OPEN_RELEASE,acceptedCount:rows.length,abnormalCount:rows.length>30,firstObserved,unconfirmedUrls:inventory.filter(x=>x.excludedReason==='current_status_unconfirmed').map(x=>x.sourceUrl)};
 return {rows,coverage,recurringDayCoverage};
}
export function verifyCoverage(data,inventory){
 for(const id of Object.keys(SOURCES)){
  const chain=data.chains?.find(x=>x.chain===id),proof=inventory?.[id];if(!chain||!proof)throw new Error(`${id}: independent announcement inventory missing`);
  const rows=chain.campaignCatalog;if(!Array.isArray(rows))throw new Error(`${id}: campaign catalog missing`);
  const urls=new Set(rows.map(x=>canonical(x.sourceUrl))),ids=new Set();
  for(const u of proof.expectedUrls||[])if(!urls.has(canonical(u)))throw new Error(`${id}: announced campaign dropped after collection: ${u}`);
  for(const r of rows){if(!r.id||ids.has(r.id)||!canonical(r.sourceUrl)||!r.fairName)throw new Error(`${id}: invalid campaign record`);ids.add(r.id);}
  for(const expected of proof.expectedIds||[])if(!ids.has(expected))throw new Error(`${id}: distinct announcement dropped after collection: ${expected}`);
  if(proof.state==='complete'&&!proof.indices?.some(x=>x.status==='ok'))throw new Error(`${id}: complete coverage claimed without fetched index`);
  if(chain.campaignCoverage?.attemptedAt!==proof.attemptedAt)throw new Error(`${id}: coverage inventory replaced downstream`);
 }
 return true;
}
export async function main(argv=process.argv.slice(2)){
 const value=flag=>{const i=argv.indexOf(flag);return i<0?null:argv[i+1];},file=value('--file')||FAIR,report=value('--report')||'/tmp/campaign-coverage.json';
 const data=JSON.parse(await fs.readFile(file,'utf8'));
 if(argv.includes('--verify')){verifyCoverage(data,JSON.parse(await fs.readFile(report,'utf8')));console.log('Independent campaign inventory matches final dataset.');return;}
 const previous=process.env.PREVIOUS_FAIRS?JSON.parse(await fs.readFile(process.env.PREVIOUS_FAIRS,'utf8')):data,inventory={};
 for(const id of Object.keys(SOURCES)){
  const chain=data.chains.find(x=>x.chain===id);if(!chain)throw new Error(`${id}: chain missing`);
  const prior=previous.chains?.find(x=>x.chain===id);
  const result=await collectChain(id,prior?.campaignCatalog||[],value('--today')||catalogToday(),get,prior?.campaignCoverage?.firstObserved);
  chain.campaignCatalog=result.rows;chain.campaignCoverage=result.coverage;if(id==='tokubei')chain.recurringDayCoverage=result.recurringDayCoverage;inventory[id]=result.coverage;
  if(result.coverage.state!=='complete')console.warn(`::warning::${id} announcement coverage is partial; do not claim completeness`);
  console.log(JSON.stringify({chain:id,coverage:result.coverage.state,indices:result.coverage.indices,failures:result.coverage.failures,unconfirmed:result.coverage.unconfirmedUrls.length,campaigns:result.rows.map(x=>({id:x.id,title:x.fairName,start:x.startDate,end:x.endDate,url:x.sourceUrl,itemCount:x.items.length,items:/トロの日/.test(x.fairName)?x.items:undefined}))}));
 }
 verifyCoverage(data,inventory);await fs.writeFile(report,JSON.stringify(inventory,null,2)+'\n');await fs.writeFile(file,JSON.stringify(data,null,2)+'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)await main();

