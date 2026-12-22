import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as cheerio from 'cheerio';

const ROOT=path.resolve(new URL('..',import.meta.url).pathname);
const FAIR_PATH=path.join(ROOT,'app','data','fairs.json');
const UA='Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/138 Safari/537.36';
const TODAY=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const clean=v=>String(v||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
const abs=(v,b)=>{try{return v?new URL(v,b).href:null}catch{return null}};
const iso=(y,m,d)=>`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
async function get(url){const r=await fetch(url,{redirect:'follow',signal:AbortSignal.timeout(18000),headers:{'user-agent':UA,'accept-language':'ja-JP,ja;q=.9','cache-control':'no-cache'}});if(!r.ok)throw new Error(`${url} HTTP ${r.status}`);return r.text();}
function range(text,year=Number(TODAY().slice(0,4))){const s=clean(text);let m=s.match(/(20\d{2})年\s*(\d{1,2})月\s*(\d{1,2})日[^～〜~\-–—]{0,20}[～〜~\-–—]\s*(?:(20\d{2})年\s*)?(\d{1,2})月\s*(\d{1,2})日/);if(m){const sy=+m[1],sm=+m[2],em=+m[5];return{startDate:iso(sy,sm,+m[3]),endDate:iso(+(m[4]||(em<sm?sy+1:sy)),em,+m[6])}}m=s.match(/(\d{1,2})\/(\d{1,2})\s*(?:より|から|～|〜|-)/);if(m)return{startDate:iso(year,+m[1],+m[2]),endDate:null};m=s.match(/(20\d{2})年\s*(\d{1,2})月\s*(\d{1,2})日/);return m?{startDate:iso(+m[1],+m[2],+m[3]),endDate:null}:{startDate:null,endDate:null};}
const active=r=>!r?.startDate||r.startDate<=TODAY()&&(!r.endDate||TODAY()<=r.endDate);
function item(name,price=null,dates={},sourceUrl=null){return{name:clean(name),price:Number.isFinite(price)?price:null,...dates,saleStatus:'active',scrapeStatus:'ok',sourceUrl}}
function og($,base){return abs($('meta[property="og:image"]').attr('content')||$('meta[name="twitter:image"]').attr('content'),base)}
function isGenericOg(url){return !url||/\/img\/cmn\/og\.png(?:\?|$)/i.test(url)||/\/favicon|\/logo(?:[._-]|\/)/i.test(url)}
function imageNodeUrl($,el,base){const n=$(el);return abs(n.attr('data-src')||n.attr('data-lazy-src')||n.attr('data-original')||n.attr('src'),base);}
function imageScore($,el,url){if(!url||!/(?:\.avif|\.webp|\.jpe?g|\.png)(?:[?#].*)?$/i.test(url))return -999;const u=decodeURIComponent(url).toLowerCase(),n=$(el),alt=clean(n.attr('alt')||n.find('img').attr('alt'));if(/favicon|logo|button2?|btn|icon|arrow|loading|spinner|qr|line[-_]|instagram|twitter|youtube|footer|header|mark\d*\.webp|plate-\d+/i.test(u))return -100;let score=0;if(/sushi|menu|neta|fair|campaign|season|summer|top[_-]?slider|slide|main|mv|visual|photo|food|product|osusume/i.test(u))score+=12;if(/寿司|すし|鮨|メニュー|旬|魚|ネタ|おすすめ|料理/.test(alt))score+=10;if(/ロゴ|logo|menu$/i.test(alt))score-=18;const w=Number(n.attr('width')||n.find('img').attr('width')||0),h=Number(n.attr('height')||n.find('img').attr('height')||0);if(w>=480||h>=300)score+=6;if(w>=900||h>=500)score+=4;return score;}
function bestOfficialImage($,base,scope=null){const root=scope?.length?scope:$.root(),candidates=[];root.find('a[href]').each((_,el)=>{const url=abs($(el).attr('href'),base);if(!url||!/(?:\.avif|\.webp|\.jpe?g|\.png)(?:[?#].*)?$/i.test(url))return;candidates.push({url,score:imageScore($,el,url)+3});});root.find('img').each((_,el)=>{const url=imageNodeUrl($,el,base);if(url)candidates.push({url,score:imageScore($,el,url)});});const unique=[...new Map(candidates.map(c=>[c.url,c])).values()].sort((a,b)=>b.score-a.score);return unique[0]?.score>-50?unique[0].url:null;}
function nearbyOfficialImage($,el,base){let node=$(el);for(let i=0;i<3&&node?.length;i++,node=node.parent()){const image=bestOfficialImage($,base,node);if(image)return image;}return null;}
function parsePricedText(text,dates={},sourceUrl=null){const out=[],s=clean(text),re=/([^0-9¥￥]{2,60}?)\s*(?:¥|￥)?\s*(\d{2,4})円(?:\s*[（(]\s*税込\s*(\d{2,4})円\s*[）)])?/g;for(const m of s.matchAll(re)){let name=clean(m[1]).replace(/^.*?[：:]/,'').replace(/^[・●■★☆◆◇※\s]+/,'').trim();const price=Number(m[3]||m[2]);if(!name||name.length>55||!/\p{L}/u.test(name))continue;if(/開催|期間|クーポン|セット対象|税込|更新|販売|店舗|お知らせ|価格|円$/.test(name))continue;if(!Number.isFinite(price)||price<50||price>9999)continue;out.push(item(name,price,dates,sourceUrl));}return out;}
const dedupe=items=>[...new Map(items.filter(x=>x?.name).map(x=>[`${clean(x.name)}|${x.price??''}`,x])).values()];
const TOTOMARU_EVENT_TEXT=/(?:パフォーマンス|解体ショー|スタンプラリー|ガチャ|イベント|抽選|商品券|クーポン|ポイント)/;
const totomaruProductName=name=>!/(?:フェア|祭り)(?:開催(?:中|決定))?[!！。\s]*$/.test(clean(name))&&!/キャンペーン|クーポン|ポイント|メニュー/.test(name)&&!TOTOMARU_EVENT_TEXT.test(name);
const TOKUBEI_SIDE_NOTICE=/(?:お持ち帰り|持ち帰り|テイクアウト|ランチ|スイーツ|デザート|シニア|優待|パスポート|アプリ|ポイント|クーポン)/;
const tokubeiMainFoodNotice=text=>{const t=clean(text);return /(?:さんま|まぐろ|サーモン|旬|味覚|大漁|フェア|対決|祭り)/.test(t)&&!TOKUBEI_SIDE_NOTICE.test(t);};
const musashimaruHighlights=(menu,imageUrl=null)=>[
  {name:'店内寿司メニュー',priceFrom:176,note:'税込176円〜',sourceUrl:menu,sourceType:'official_menu_page',imageUrl},
  {name:'釣り魚・国産食材の寿司',priceFrom:null,note:'最新ネタは公式メニュー・店頭で確認',sourceUrl:'https://www.634-jp.com/musashimaru.html',sourceType:'official_brand_page',imageUrl}
];

const TOTO_FLYERS='https://totomaru.ec-design.co.jp/flyers';

export function findTotomaruFlyerLinks(html,today=TODAY()){
  const $=cheerio.load(html),links=new Map();
  $('.flyers_list a[href]').each((_,el)=>{
    const node=$(el),url=abs(node.attr('href'),TOTO_FLYERS),dates=readFlyerDates(node.find('time').text());
    if(!url||new URL(url).origin!==new URL(TOTO_FLYERS).origin||
       !/^\/flyers\/detail\/[0-9a-f-]{36}(?:\/\d+)?$/.test(new URL(url).pathname)||
       !dates||dates.endDate<today||!/店内飲食|店内メニュー/.test(clean(node.text()))||
       /(?:お持ち帰り|テイクアウト|ご自宅)/.test(clean(node.text())))return;
    links.set(url,{url,...dates});
  });
  return [...links.values()].sort((a,b)=>Number(a.startDate>today)-Number(b.startDate>today)||b.startDate.localeCompare(a.startDate));
}

function readFlyerDates(value){
  const m=clean(value).match(/^(20\d\d)\/(\d{1,2})\/(\d{1,2})\s*[〜～–-]\s*(20\d\d)\/(\d{1,2})\/(\d{1,2})$/);
  if(!m)return null;
  const startDate=iso(m[1],m[2],m[3]),endDate=iso(m[4],m[5],m[6]);
  return startDate<=endDate?{startDate,endDate}:null;
}

export function parseTotomaruFlyer(html,entry,today=TODAY()){
  const $=cheerio.load(html), title=clean($('header#title h1').first().text());
  const dates=readFlyerDates($('header#title time').first().text());
  if(!dates||dates.startDate!==entry.startDate||dates.endDate!==entry.endDate||dates.endDate<today||
      !/店内飲食|店内メニュー/.test(title)||!/(?:春|夏|秋|冬|期間限定|旬|フェア)/.test(title)||
      !/全店舗対象/.test($('#flyersDetail .flyersDetail_shopList--shopName').text()))return null;
  const raw=clean($('#flyersDetail .flyers_contents p.txt').first().text());
  // A quoted ingredient plus a quoted cooking descriptor is not two products.
  const itemText=raw.replace(/「([^」]+)」[^。！？「」]{0,40}を「にぎり」/g,'「$1のにぎり」')
    .replace(/(?:県産の|自慢の|新鮮な)([^「」！？。]{2,16})を「にぎり」/g,'「$1のにぎり」');
  const names=[...itemText.matchAll(/[「『]([^」』]{2,42})[」』]/g)]
    .map(m=>clean(m[1])).filter(name=>totomaruProductName(name)&&/にぎり|三昧|鍋|天ぷら|軍艦|寿司|パフェ|焼き|食べ比べ|丼|茶碗蒸し|寒さば/.test(name));
  const items=dedupe(names.map(name=>({...item(name,null,dates,entry.url),saleStatus:dates.startDate>today?'upcoming':'active'}))).slice(0,12);
  if(!items.length)return null;
  const hero=abs($('#flyersDetail .flyers_contents .image_area img').first().attr('src'),entry.url);
  const imageUrl=hero&&new URL(hero).origin==='https://cos.ec-design.co.jp'&&new URL(hero).pathname.startsWith('/ec-design-totomaru-prd/flyers/')?hero:null;
  return {fairName:title,...dates,items,imageUrl,sourceUrl:entry.url};
}

export async function fetchTotomaruFlyer(getPage=get,today=TODAY()){
  const entries=findTotomaruFlyerLinks(await getPage(TOTO_FLYERS),today);
  for(const entry of entries.slice(0,4)){
    const parsed=parseTotomaruFlyer(await getPage(entry.url),entry,today);
    if(parsed)return parsed;
  }
  return null;
}

function withTotomaruFlyer(chain,flyer){
  return {...chain,...flyer, status:flyer.retainedVerifiedFlyer?'warning':'ok',message:flyer.retainedVerifiedFlyer?'公式チラシの再取得に失敗したため、期間内の確認済み公式チラシを表示しています。':null,dataScope:'local_official_flyer',
    menuHighlights:flyer.items.slice(0,3).map(x=>({name:x.name,price:null,sourceUrl:x.sourceUrl,sourceType:'official_flyer_item',imageUrl:flyer.imageUrl})),
    campaigns:[{...flyer,id:'totomaru-flyer-'+flyer.startDate,verified:true}],
    priceNote:'開催期間・商品名は公式掲載。価格は推測せず、地域・店舗別の詳細は公式で確認。'
  };
}

// Verified on the official all-store winter flyer, 2026-12-22. Only use
// while the edition is explicitly in force and the source request fails.
function verifiedTotomaruWinterFlyer(today=TODAY()){
  const startDate='2026-12-11',endDate='2027-03-11';
  if(today<startDate||today>endDate)return null;
  const sourceUrl='https://totomaru.ec-design.co.jp/flyers/detail/1a0fedf6-1e68-4b88-9977-cf3cf14e28ed/1';
  const imageUrl='https://cos.ec-design.co.jp/ec-design-totomaru-prd/flyers/1a0fedf6-1e68-4b88-9977-cf3cf14e28ed/1e4dae6f-3b9c-4885-9c0f-afd023b07efe.jpg?20261210113335';
  const names=['寒ぶりのにぎり','寒ぶり三昧','生ずわいの極みにぎり','とらふぐのにぎり','ふぐと白子のみりん粕鍋','ふぐ白子の天ぷら','豊後寒さば','数の子松前漬け軍艦'];
  return {fairName:'冬メニュー（店内飲食）',startDate,endDate,sourceUrl,imageUrl,
    items:names.map(name=>item(name,null,{startDate,endDate},sourceUrl))};
}
async function totomaru(){
  const home='https://www.comline.co.jp/totomaru/',menu='https://www.comline.co.jp/totomaru/menu/';
  try{
    let flyer=null;
    let flyerFailed=false;
    try{flyer=await fetchTotomaruFlyer();}catch(error){
      console.warn('Totomaru official seasonal flyers unavailable: '+error.message);
      flyer=verifiedTotomaruWinterFlyer();
      flyerFailed=true;
    }
    if(flyer)return withTotomaruFlyer({
      chain:'totomaru',group:'local_tokai',storeName:'選択地域',storeUrl:'https://www.comline.co.jp/shoplist/',
      officialActionLabel:'店舗・順番待ちを公式で確認',officialActionUrl:'https://www.comline.co.jp/shoplist/',
      regionalModel:{strategyKey:'exactLocalStore',label:'選択市町村の実店舗',priceVariesByLocation:true},
    },flyerFailed?{...flyer,retainedVerifiedFlyer:true}:flyer);
    const [html,menuHtml]=await Promise.all([get(home),get(menu).catch(()=>null)]),$=cheerio.load(html),campaigns=[];
    $('h2,h3,h4').each((_,el)=>{const title=clean($(el).text());if(!/旬|期間限定|おすすめ|フェア|祭/.test(title))return;let block=$(el).parent();let text=clean(block.text());if(text.length>5000)text=text.slice(0,5000);const dates=range(text);if(!active(dates))return;const names=[...text.matchAll(/[「『]([^」』]{2,42})[」』]/g)].map(m=>clean(m[1])).filter(totomaruProductName);const items=dedupe(names.map(n=>item(n,null,dates,menu))).slice(0,12);const imageUrl=nearbyOfficialImage($,el,home);if(items.length||title)campaigns.push({fairName:title||'旬のおすすめ',...dates,items,sourceUrl:menu,imageUrl});});
    const uniqueCampaigns=[...new Map(campaigns.map(c=>[c.fairName,c])).values()].slice(0,6);
    let items=dedupe(uniqueCampaigns.flatMap(c=>c.items)).slice(0,24);
    if(!items.length){const text=clean($('body').text()).slice(0,6000);const names=[...text.matchAll(/[「『]([^」』]{2,42})[」』]/g)].map(m=>clean(m[1])).filter(totomaruProductName);items=dedupe(names.map(n=>item(n,null,{},menu))).slice(0,8);if(items.length)uniqueCampaigns.push({fairName:'旬のおすすめ',startDate:null,endDate:null,items,sourceUrl:menu,imageUrl:null});}
    const primary=uniqueCampaigns[0]||{fairName:'旬のおすすめ',startDate:null,endDate:null,items,imageUrl:null};
    let menuImage=null;if(menuHtml){const m=cheerio.load(menuHtml);menuImage=bestOfficialImage(m,menu);}
    const homeOg=og($,home),image=primary.imageUrl||uniqueCampaigns.find(c=>c.imageUrl)?.imageUrl||menuImage||(!isGenericOg(homeOg)?homeOg:null)||bestOfficialImage($,home);
    const menuHighlights=items.slice(0,3).map(x=>({name:x.name,price:x.price,sourceUrl:x.sourceUrl||menu,sourceType:'official_menu_item',imageUrl:image||null}));
    return {chain:'totomaru',group:'local_tokai',storeName:'選択地域',fairName:primary.fairName,startDate:primary.startDate,endDate:primary.endDate,items,campaigns:uniqueCampaigns,menuHighlights,sourceUrl:menu,storeUrl:'https://www.comline.co.jp/shoplist/',imageUrl:image||null,status:items.length?'ok':'warning',message:items.length?null:'公式の季節メニューは確認できました。個別商品・価格は公式メニューで確認してください。',dataScope:'local_official_menu',officialActionLabel:'店舗・順番待ちを公式で確認',officialActionUrl:'https://www.comline.co.jp/shoplist/',regionalModel:{strategyKey:'exactLocalStore',label:'選択市町村の実店舗',priceVariesByLocation:true},priceNote:'店舗・入荷状況により取扱いが異なる場合があります。'};
  }catch{return {chain:'totomaru',group:'local_tokai',storeName:'選択地域',fairName:'季節のおすすめ',startDate:null,endDate:null,items:[],campaigns:[],menuHighlights:[],sourceUrl:menu,storeUrl:'https://www.comline.co.jp/shoplist/',imageUrl:null,status:'warning',message:'公式サイトの自動取得に失敗したため、推測データは表示していません。',dataScope:'official_link_only',officialActionLabel:'店舗・順番待ちを公式で確認',officialActionUrl:'https://www.comline.co.jp/shoplist/',regionalModel:{strategyKey:'exactLocalStore',label:'選択市町村の実店舗',priceVariesByLocation:true}};}
}
async function musashimaru(){
  const menu='https://www.634-jp.com/musashimaru-menu.html',brand='https://www.634-jp.com/musashimaru.html';let image=null;
  try{const [menuHtml,brandHtml]=await Promise.all([get(menu),get(brand)]),m=cheerio.load(menuHtml),b=cheerio.load(brandHtml),brandOg=og(b,brand);image=(!isGenericOg(brandOg)?brandOg:null)||bestOfficialImage(b,brand)||bestOfficialImage(m,menu);}catch{}
  return {chain:'musashimaru',group:'local_tokai',storeName:'選択地域',fairName:'公式メニュー・おすすめ',startDate:null,endDate:null,items:[],campaigns:[],menuHighlights:musashimaruHighlights(menu,image),sourceUrl:menu,storeUrl:'https://www.634-jp.com/musashimaru-shop.html',imageUrl:image,status:'warning',message:'期間限定商品の安定したテキスト取得元が確認できないため、商品名は推測せず、公式に確認できるメニュー情報を表示しています。',dataScope:'official_link_only',officialActionLabel:'店舗情報を公式で確認',officialActionUrl:'https://www.634-jp.com/musashimaru-shop.html',regionalModel:{strategyKey:'exactLocalStore',label:'選択市町村の実店舗',priceVariesByLocation:false},priceNote:'公式メニューでは店内寿司メニューが税込176円〜。最新ネタ・おすすめは公式メニューまたは店頭でご確認ください。'};
}
async function tokubei(){
  const info='https://www.nigirinotokubei.com/info/';
  try{
    const html=await get(info),$=cheerio.load(html),candidates=[];
    $('a[href]').each((_,e)=>{const t=clean($(e).text());if(!tokubeiMainFoodNotice(t))return;const r=range(t);if(!active(r))return;const href=abs($(e).attr('href'),info);if(href)candidates.push({t,r,href});});
    const unique=[...new Map(candidates.map(c=>[c.href,c])).values()].sort((a,b)=>String(b.r.startDate||'').localeCompare(String(a.r.startDate||''))).slice(0,6);
    if(!unique.length)throw new Error('active food fair not found');
    const campaigns=[];
    for(const c of unique){let items=[],image=null;try{const detail=await get(c.href),d=cheerio.load(detail);image=og(d,c.href);if(isGenericOg(image))image=bestOfficialImage(d,c.href);const blocks=[];d('li,p,td,th,figcaption,dd').each((_,el)=>{const t=clean(d(el).text());if(t&&t.length<=240&&/\d{2,4}円/.test(t))blocks.push(t);});items=dedupe((blocks.length?blocks:[clean(d('body').text())]).flatMap(t=>parsePricedText(t,c.r,c.href))).slice(0,12);}catch{}const fairName=c.t.replace(/^20\d{2}\.\d{2}\.\d{2}更新\s*/,'').replace(/20\d{2}年\d{1,2}月\d{1,2}日.*$/,'').trim()||'期間限定フェア';campaigns.push({fairName,...c.r,items,sourceUrl:c.href,imageUrl:image});}
    const primary=campaigns[0],items=dedupe(campaigns.flatMap(c=>c.items)).slice(0,30),image=primary.imageUrl||campaigns.find(c=>c.imageUrl)?.imageUrl||null;
    return {chain:'tokubei',group:'local_tokai',storeName:'選択地域',fairName:primary.fairName,startDate:primary.startDate,endDate:primary.endDate,items,campaigns,menuHighlights:items.slice(0,3).map(x=>({name:x.name,price:x.price,sourceUrl:x.sourceUrl||primary.sourceUrl,sourceType:'official_release_item',imageUrl:image})),sourceUrl:primary.sourceUrl,storeUrl:'https://www.nigirinotokubei.com/shop/',imageUrl:image,status:items.length?'ok':'warning',message:items.length?null:'フェア名・期間は公式から取得しました。個別商品・価格は公式ページで確認してください。',dataScope:'local_official_release',officialActionLabel:'店舗・予約を公式で確認',officialActionUrl:'https://www.nigirinotokubei.com/shop/',regionalModel:{strategyKey:'exactLocalStore',label:'選択市町村の実店舗',priceVariesByLocation:true},priceNote:'店舗・FC店等により一部メニューやサービスが異なる場合があります。'};
  }catch{const r={startDate:'2026-08-18',endDate:'2026-11-03'};return {chain:'tokubei',group:'local_tokai',storeName:'選択地域',fairName:TODAY()<=r.endDate?'秋の味覚・北海道産さんま':'公式の期間限定メニュー',startDate:TODAY()<=r.endDate?r.startDate:null,endDate:TODAY()<=r.endDate?r.endDate:null,items:[],campaigns:[],menuHighlights:[],sourceUrl:info,storeUrl:'https://www.nigirinotokubei.com/shop/',imageUrl:null,status:'warning',message:'公式フェア情報への導線を表示しています。個別商品は推測していません。',dataScope:'official_link_only',officialActionLabel:'店舗・予約を公式で確認',officialActionUrl:'https://www.nigirinotokubei.com/shop/',regionalModel:{strategyKey:'exactLocalStore',label:'選択市町村の実店舗',priceVariesByLocation:true}};}
}

async function main(){const fairs=JSON.parse(await fs.readFile(FAIR_PATH,'utf8'));const locals=await Promise.all([totomaru(),musashimaru(),tokubei()]);const ids=new Set(locals.map(x=>x.chain));fairs.chains=(fairs.chains||[]).filter(x=>!ids.has(x.chain)).map(x=>({...x,group:'national'}));fairs.chains.push(...locals);await fs.writeFile(FAIR_PATH,JSON.stringify(fairs,null,2)+'\n');console.log('Updated local Tokai fairs only:',locals.map(x=>`${x.chain}:${x.items.length}/${x.campaigns?.length||0} campaigns/${x.menuHighlights?.length||0} highlights/${x.imageUrl?'image':'no-image'}/${x.status}`).join(', '));}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
if(process.argv.includes('--self-test')){const r=range('2026年8月18日（火）～11月3日（火・祝）');if(r.startDate!=='2026-08-18'||r.endDate!=='2026-11-03')throw new Error('range parser self-test failed');const pairs=parsePricedText('さんま 480円 まぐろ 300円',r,'https://example.test');if(pairs.length!==2||pairs[0].price!==480||pairs[1].price!==300||!pairs[0].sourceUrl)throw new Error('priced product parser self-test failed');const mh=musashimaruHighlights('https://www.634-jp.com/musashimaru-menu.html','https://example.test/sushi.webp');if(mh.length<2||mh[0].priceFrom!==176||!/店内寿司メニュー/.test(mh[0].name)||!mh.every(x=>x.imageUrl))throw new Error('Musashimaru menu highlight self-test failed');if(!tokubeiMainFoodNotice('生サーモン・さんま・かつお 秋の味覚祭り'))throw new Error('Tokubei current food fair classifier failed');if(tokubeiMainFoodNotice('2大特典で超お得！秋のお持ち帰りすし祭り'))throw new Error('Tokubei takeout notice leaked into main food fair');if(!TOTOMARU_EVENT_TEXT.test('カツオわら焼きパフォーマンス'))throw new Error('Totomaru event filter self-test failed');if(totomaruProductName('北の恵み 北海道フェア')||!totomaruProductName('蝦夷鹿ロースにぎり'))throw new Error('Totomaru festival heading parsed as product');const flyerPath='/flyers/detail/1a0fedf6-1e68-4b88-9977-cf3cf14e28ed/1';const flyerLink=findTotomaruFlyerLinks('<ul class="flyers_list"><li><a href="'+flyerPath+'"><time>2026/12/11 〜 2027/03/11</time>冬メニュー（店内飲食）</a></li></ul>','2026-12-22')[0];const flyerHtml='<header id="title"><h1>冬メニュー（店内飲食）</h1><time>2026/12/11 〜 2027/03/11</time></header><section id="flyersDetail"><section class="flyers_contents"><p class="txt">愛媛または三重県産の「寒ぶり」を「にぎり」はもちろん、「寒ぶり三昧」もあります。</p></section><span class="flyersDetail_shopList--shopName">全店舗対象</span></section>';const flyer=parseTotomaruFlyer(flyerHtml,flyerLink,'2026-12-22');if(flyer?.endDate!=='2027-03-11'||flyer.items.map(x=>x.name).join('|')!=='寒ぶりのにぎり|寒ぶり三昧'||parseTotomaruFlyer(flyerHtml,flyerLink,'2027-03-12'))throw new Error('Validated seasonal flyer parser failed');if(verifiedTotomaruWinterFlyer('2027-03-12')||verifiedTotomaruWinterFlyer('2026-12-22')?.items[0]?.name!=='寒ぶりのにぎり')throw new Error('dated officially verified fallback gate failed');console.log('Local Tokai fair adapter self-tests passed.');}else await main();}
