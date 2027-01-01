import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as cheerio from 'cheerio';
import { isSushiroMenuUrl, parseSushiroStoreMenu, parseSushiroPeriod } from './sushiro-menu.mjs';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const FAIR_PATH = path.join(ROOT, 'app', 'data', 'fairs.json');
const STORE_PATH = path.join(ROOT, 'app', 'data', 'store-contexts.json');
const UA = 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138 Safari/537.36';
const SUSHIRO_INDEX = 'https://www.akindo-sushiro.co.jp/campaign/';
const KURA_ARCHIVE = year => `https://www.kurasushi.co.jp/author/${year}.html`;
const MAX_UPCOMING_DAYS = 7;

const clean = value => String(value || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
const absoluteUrl = (value, base) => { try { return value ? new URL(value, base).href : null; } catch { return null; } };
const isoDate = (year, month, day) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
const normalize = value => clean(value).replace(/[「」『』〖〗【】［］\[\]（）()・:：,，.。!！?？'"“”‘’＼／\\/|\-–—〜～\s]/g, '').toLowerCase();
const activeItem = (item, today) => item?.saleStatus !== 'ended' && (!item?.endDate || item.endDate >= today);
const uniqItems = rows => [...new Map(rows.filter(Boolean).map(item => [normalize(item.name), item])).values()];

function jstTodayKey(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone:'Asia/Tokyo', year:'numeric', month:'2-digit', day:'2-digit' }).formatToParts(now);
  const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function dayDistance(a, b) {
  return Math.round((new Date(`${a}T00:00:00+09:00`) - new Date(`${b}T00:00:00+09:00`)) / 86_400_000);
}

async function fetchHtml(url, attempts = 2, onResponse) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        redirect:'follow', signal:AbortSignal.timeout(20_000),
        headers:{ 'user-agent':UA, 'accept-language':'ja-JP,ja;q=0.9', 'cache-control':'no-cache' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const html=await response.text();
      onResponse?.(response);
      return html;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await new Promise(resolve => setTimeout(resolve, 700 * attempt));
    }
  }
  throw lastError;
}

function pageLines(html) {
  const $ = cheerio.load(html);
  const body = $('body').html() || '';
  const withBreaks = body
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/(?:p|div|li|dt|dd|h[1-6]|section|article|tr|td|figure|figcaption|a)>/gi, '\n');
  const fragment = cheerio.load(`<div>${withBreaks}</div>`);
  return fragment('div').first().text().split(/\n+/).map(clean).filter(Boolean);
}

function parseMonthDayRange(text, year) {
  const value = clean(text);
  const match = value.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*[（(][^）)]*[）)])?\s*[～〜~\-–—]\s*(?:(20\d{2})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (!match) return { startDate:null, endDate:null };
  const sm = Number(match[1]);
  const em = Number(match[4]);
  const endYear = Number(match[3] || (em < sm ? year + 1 : year));
  return { startDate:isoDate(year, sm, Number(match[2])), endDate:isoDate(endYear, em, Number(match[5])) };
}

function sushiroCategory(title) {
  if (/平日.*ランチ|限定価格.*鉄火巻/.test(title)) return 'other';
  if (/SUSHIRO\s*Cafe|スシローカフェ|スイーツ|デザート|パフェ|アイス|まぜまぜ/i.test(title)) return 'dessert';
  if (/お持ち帰り|持ち帰り|テイクアウト/.test(title)) return 'takeout';
  if (/ポイント|スタンプ|優待|クーポン|お食事券/.test(title)) return 'benefit';
  if (/コラボ|コラボレーション|キャンペーン/.test(title)) return 'other';
  if (/こども|お子さま|キッズ|じぶんでつくロー/.test(title)) return 'other';
  return 'fair';
}

function sushiroCampaignId(sourceUrl) {
  try {
    const url = new URL(sourceUrl);
    return `sushiro-${url.searchParams.get('id') || normalize(url.pathname).slice(-20)}`;
  } catch { return `sushiro-${normalize(sourceUrl).slice(-20)}`; }
}

function parseSushiroProducts(html, sourceUrl) {
  const lines = pageLines(html);
  const marker = lines.findIndex(line => /対象商品一覧/.test(line));
  if (marker < 0) return [];
  let end = lines.findIndex((line, index) => index > marker && /X（旧Twitter）キャンペーン|X\s*キャンペーン実施中|当選人数・賞品|キャンペーン利用規約/.test(line));
  if (end < 0) end = lines.length;
  const scoped = lines.slice(marker + 1, end);
  const out = [];
  for (let index = 0; index < scoped.length; index += 1) {
    for (const text of [scoped[index], `${scoped[index]} ${scoped[index + 1] || ''}`]) {
      const match = clean(text).match(/^(.{2,100}?)\s+([\d,]+)\s*円\s*[（(]?税込[）)]?\s*([〜～~]?)/);
      if (!match) continue;
      const name = clean(match[1]).replace(/^[・●■◆◇\s]+/, '');
      const price = Number(match[2].replace(/,/g, ''));
      if (!name || name.length > 80 || !Number.isFinite(price) || price <= 0 || price > 5000) continue;
      if (/店舗|価格|キャンペーン|お食事券|ポイント|税込/.test(name)) continue;
      out.push({
        name,
        price,
        priceType:match[3] ? 'from' : 'listed',
        saleStatus:'active',
        scrapeStatus:'ok',
        sourceUrl,
      });
      break;
    }
  }
  return uniqItems(out);
}

function sushiroStartDate(title, body, today = jstTodayKey()) {
  // Food pages often contain unrelated X/Twitter campaign dates in the body.
  // Only the official card/detail title is trusted for a campaign start date.
  const source = clean(title);
  const full = source.match(/(20\d{2})\s*年\s*(\d{1,2})\s*[月\/]\s*(\d{1,2})\s*日?[^。！？]{0,20}(?:～|〜|から|より|開始)/);
  if (full) return isoDate(Number(full[1]), Number(full[2]), Number(full[3]));
  const short = source.match(/(\d{1,2})\s*[月\/]\s*(\d{1,2})\s*日?(?:\s*[（(][^）)]*[）)])?[^。！？]{0,20}(?:～|〜|から|より|開始)/);
  if (!short) return null;
  const year = Number(today.slice(0, 4));
  return isoDate(year, Number(short[1]), Number(short[2]));
}

// Headline-only official offers have no HTML price table. Corroborate the
// named offer and price against a dated product on the official store/menu
// feed; never borrow the X sweepstakes dates from the detail page.
function corroborateSushiroHeadline(title, products, sourceUrl, today) {
  const match = title.match(/^[「『]([^」』]{3,70})[」』]\s*税込\s*([\d,]+)\s*円/);
  if (!match || !/とろ|まぐろ|いくら|うに|かに|寿司|にぎり|ぶり/.test(match[1])) return null;
  const price = Number(match[2].replaceAll(',', ''));
  const product = products.find(row => normalize(row.name) === normalize(match[1]) && row.price === price &&
    row.startDate && row.endDate && row.endDate >= today && dayDistance(row.startDate,today)<=MAX_UPCOMING_DAYS && activeItem(row,today));
  return product ? { ...product, priceType:'from', officialCampaignUrl:sourceUrl } : null;
}

// Reviewed 2026-12-29 against the exact ten product panels (2–11) of
// official feature 4642 and the official reference store's dated cards.
// The TV logo (panel 1) is not a product. No other TV feature is admitted.
const JOBTUNE_URL='https://www.akindo-sushiro.co.jp/campaign/detail.php?id=4642';
const JOBTUNE_TITLE='2026.12.26（土）TBS系「ジョブチューン」に登場！';
const JOBTUNE_PANELS=[
  ['天然インド鮪中とろ',2,540],
  ['地焼うなぎ',3,282],
  ['店内漬け 天然いくら包み',4,58],
  ['天然車えび食べ比べ',5,71],
  ['ヒマラヤ岩塩で味わう 活〆千年鯛',6,25],
  ['漬け本鮪赤身 いぶりがっこクリームチーズ',7,84],
  ['コク深 鯛だし醤油ラーメン',8,33],
  ['ヒマラヤ岩塩 国産ほたて貝柱の油霜',9,40],
  ['チーズチーズハンバーグマヨ炙り',10,100],
  ['アブラガレイ昆布〆の炙り',11,162],
];
const jobtunePanel = n => `https://cmsimage.akindo-sushiro.co.jp/news/261221_jobtune_hp_haika_${n}.jpg`;

function reviewedJobtune($,title,sourceUrl,products,today) {
  let url;try{url=new URL(sourceUrl);}catch{return null;}
  if(url.protocol!=='https:'||url.hostname!=='www.akindo-sushiro.co.jp'||url.pathname!=='/campaign/detail.php'||url.searchParams.get('id')!=='4642'||title!==JOBTUNE_TITLE)return null;
  if(today<'2026-12-26'||dayDistance(today,'2026-12-26')>60)return null;
  const panels=new Set($('.contentsArticle img[src]').map((_,el)=>absoluteUrl(clean($(el).attr('src')),sourceUrl)).get());
  const items=JOBTUNE_PANELS.flatMap(([name,panel,quantity])=>{
    const panelUrl=jobtunePanel(panel);
    if(!panels.has(panelUrl))return [];
    const product=products.find(row=>normalize(row.name)===normalize(name)&&row.startDate==='2026-12-26'&&
      row.selloutLimited===true&&row.plannedQuantityMan===quantity&&row.priceScope==='reference_store'&&
      isSushiroMenuUrl(row.sourceUrl)&&row.scrapeStatus==='ok'&&!row.missingSince&&row.lastSeenAt===today&&
      activeItem(row,today)&&Number.isFinite(row.price)&&row.price>0);
    return product?[{...product,officialCampaignUrl:JOBTUNE_URL,officialProductPanelUrl:panelUrl}]:[];
  });
  if(!items.length)return null;
  return {items,startDate:'2026-12-26',endDate:null,imageUrl:items[0].officialProductPanelUrl};
}

export function parseSushiroDetail(html, sourceUrl, today = jstTodayKey(), menuProducts = []) {
  const $ = cheerio.load(html);
  const title = clean($('meta[property="og:title"]').attr('content') || $('h1').first().text()).replace(/\s*\|.*$/, '');
  if (!title) return null;
  const body = clean($('body').text());
  const parsedItems = parseSushiroProducts(html, sourceUrl);
  const headline = parsedItems.length ? null : corroborateSushiroHeadline(title, menuProducts, sourceUrl, today);
  const reviewed = !parsedItems.length && !headline ? reviewedJobtune($,title,sourceUrl,menuProducts,today) : null;
  const items = reviewed?.items || (headline ? [headline] : parsedItems);
  const imageUrl = reviewed?.imageUrl || headline?.imageUrl || absoluteUrl($('meta[property="og:image"]').attr('content') || $('meta[name="twitter:image"]').attr('content'), sourceUrl);
  const category = sushiroCategory(title);
  const startDate = reviewed?.startDate || headline?.startDate || sushiroStartDate(title, body, today);
  const imageOnlyCollaboration = !items.length && /コラボ|コラボレーション/.test(title) && Boolean(startDate);
  const imageOnlyUpcoming = !items.length && /予告/.test(title) && Boolean(startDate) && startDate > today;
  if (!items.length && !imageOnlyCollaboration && !imageOnlyUpcoming) return null;
  const campaignPhase = startDate && startDate > today ? 'upcoming' : 'active';
  return {
    id:sushiroCampaignId(sourceUrl),
    fairName:title,
    officialCampaignTitle:title,
    officialCampaignUrl:sourceUrl,
    sourceUrl,
    startDate,
    endDate:headline?.endDate || null,
    campaignPhase,
    category,
    items,
    itemStatus:items.length ? 'parsed' : 'unavailable',
    ...(reviewed ? { itemEvidence:'official_product_panels_reference_store' } : {}),
    imageUrl,
    scopeNote:reviewed ? '公式特集の画像と代表店の販売表示で一致した商品を掲載。価格は代表店の税込価格で、全国一律ではありません。各商品は予定数量が完売次第終了、在庫・特集全体の終了日は未確認です。' : imageOnlyUpcoming
      ? '公式に予告された近日開始商品です。画像内の商品・価格は未取得です。開始前の現行販売商品には混入させません。'
      : category === 'fair'
      ? 'スシロー公式「おすすめ」掲載中の商品です。店舗により価格・取扱いが異なる場合があります。'
      : items.length
        ? 'スシロー公式「おすすめ」掲載中の関連商品です。主フェア商品とは分けて表示します。'
        : 'スシロー公式「おすすめ」掲載中のコラボ告知です。商品・価格は画像掲載のため一覧未取得として主フェアと分離表示します。',
    lastConfirmedAt:new Date().toISOString(),
  };
}


function uniqueSushiroCampaignUrls(urls) {
  const seen = new Set(), distinct = [];
  for (const url of urls) {
    const id = sushiroCampaignId(url);
    if (seen.has(id)) continue;
    seen.add(id);
    distinct.push(url);
  }
  return distinct;
}

// Product text and price must appear together on the official store menu.
// These prices belong to the referenced store, not to all stores nationwide.
function parseSushiroCollaborationMenu(html, sourceUrl, startDate, today = jstTodayKey()) {
  const $ = cheerio.load(html), items = [];
  $('img[alt]').each((_, element) => {
    const name = clean($(element).attr('alt'));
    if (!/ポムポムプリン/.test(name) || !/コラボ(?:ピック|ファスナーポーチ|ステッカー|キラキラステッカー)付き/.test(name)) return;
    let node = $(element), detail = null;
    for (let level = 0; level < 10 && node.length; level += 1, node = node.parent()) {
      const text = clean(node.text()), pos = text.indexOf(name);
      if (pos < 0 || text.length > 1000) continue;
      const tail = text.slice(pos + name.length);
      const price = tail.match(/^.{0,90}?([\d,]+)\s*円\s*[（(]税込[）)]/);
      if (!price) continue;
      detail = { text, price:Number(price[1].replace(/,/g,'')) };
      break;
    }
    if (!detail || !Number.isFinite(detail.price) || detail.price <= 0 || detail.price > 5000) return;
    const found = detail.text.match(/(?:^|[\[［])\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*(?:日|[（(][^）)]*[）)])?\s*[～〜]/);
    const itemStart = found ? isoDate(Number((startDate || today).slice(0,4)), Number(found[1]), Number(found[2])) : startDate;
    if (!itemStart) return; // No unverified open-ended listing.
    items.push({
      name, price:detail.price, priceType:'listed', startDate:itemStart, endDate:null,
      saleStatus:itemStart > today ? 'upcoming':'active', scrapeStatus:'ok', sourceUrl,
      availabilityNote:detail.text.includes('完売次第終了') ? 'コラボ特典がなくなり次第終了。店舗や時間帯により品切れ・取扱い差があります。' : '販売・取扱い条件は公式の店舗メニューを確認してください。',
    });
  });
  return uniqItems(items);
}

async function enrichSushiroCollaboration(candidates, today) {
  const target = candidates.find(row => row.id === 'sushiro-4450' && row.category === 'other');
  if (!target) return;
  try {
    const data = JSON.parse(await fs.readFile(STORE_PATH, 'utf8'));
    const store = data.catalog?.sushiro?.['愛知県/豊橋市'];
    const url = new URL(store?.menuUrl || '');
    if (!store?.verified || url.hostname !== 'www.akindo-sushiro.co.jp' || url.pathname !== '/menu/menu_detail/' || !/^\d+$/.test(url.searchParams.get('s_id') || '')) {
      throw new Error('official Toyohashi store menu reference unavailable');
    }
    const products = parseSushiroCollaborationMenu(await fetchHtml(url.href), url.href, target.startDate, today);
    if (!products.length) throw new Error('official store menu has no verifiable collaboration products');
    target.items = products;
    target.itemStatus = 'parsed';
    target.scopeNote = '商品・税込価格はスシロー公式「' + store.storeName + '」の店舗別メニューで確認。ほかの店舗では価格・取扱いが異なる場合があります。特典は数量限定で、なくなり次第終了です。主フェア商品ではありません。';
    console.log('Verified Sushiro collaboration items from official Toyohashi store menu: ' + products.length);
  } catch (error) {
    console.warn('::warning title=Sushiro collaboration items::Could not confirm official store product list: ' + error.message);
  }
}

// A retired TV feature redirects to the news index. Never treat that index
// as a campaign or extrapolate store-only prices to the whole country.
function currentStoreFeature(chain,today){
  if(chain.status!=='ok'||chain.fairName!=='フェア商品'||!isSushiroMenuUrl(chain.sourceUrl))return null;
  const live=(chain.items||[]).filter(x=>x.scrapeStatus==='ok'&&!x.missingSince&&
    x.lastSeenAt===today&&x.sourceUrl===chain.sourceUrl&&x.priceScope==='reference_store'&&
    x.startDate&&x.startDate<=today&&activeItem(x,today)&&x.price>0&&x.imageUrl);
  // Store cards have their own dates and prices even when no feature is listed.
  // Carried, upcoming and stale entries never count toward this minimum.
  if(new Set(live.map(x=>x.name)).size<6)return null;
  return {...chain,fairName:'期間限定商品（代表店メニュー）',
    fairNameSource:'reference_store_menu',startDate:null,endDate:null,
    officialCampaignTitle:null,officialCampaignUrl:chain.sourceUrl,
    message:'代表店の公式メニューから確認した商品を掲載しています。販売期間は商品ごとに異なり、今回未掲載の商品は販売状況が未確認です。'};
}

async function discoverSushiro(chain, today = jstTodayKey()) {
  const indexHtml = await fetchHtml(SUSHIRO_INDEX);
  const $ = cheerio.load(indexHtml);
  const urls = [];
  $('a[href]').each((_, element) => {
    const href = absoluteUrl($(element).attr('href'), SUSHIRO_INDEX);
    if (href && /\/campaign\/detail\.php\?id=\d+/.test(href)) urls.push(href);
  });
  const unique = uniqueSushiroCampaignUrls(urls).slice(0, 24);
  let retiredFeature=false;
  // A reviewed image feature can move off the index before its products sell out.
  // Require the live article and matching current store evidence on every run.
  if(today>='2026-12-26' && dayDistance(today,'2026-12-26')<=60 &&
     chain.status==='ok' && chain.items?.some(x=>x.startDate==='2026-12-26'&&x.lastSeenAt===today&&x.selloutLimited) &&
     !unique.some(url=>sushiroCampaignId(url)===sushiroCampaignId(JOBTUNE_URL)))unique.push(JOBTUNE_URL);
  const candidates = [];
  for (let offset = 0; offset < unique.length; offset += 4) {
    const batch = await Promise.all(unique.slice(offset, offset + 4).map(async url => {
      try {
        const reviewed=sushiroCampaignId(url)===sushiroCampaignId(JOBTUNE_URL);
        const html=await fetchHtml(url,reviewed?2:1,response=>{
          if(reviewed&&response.redirected&&/^https:\/\/www\.akindo-sushiro\.co\.jp\/news\/?$/.test(response.url))retiredFeature=true;
        });
        if(reviewed&&retiredFeature)return null;
        return parseSushiroDetail(html,url,today,chain.status==='ok'?chain.items||[]:[]);
      }
      catch { return null; }
    }));
    candidates.push(...batch.filter(Boolean));
  }
  const distinct = [...new Map(candidates.map(candidate => [candidate.id, candidate])).values()];
  await enrichSushiroCollaboration(distinct, today);
  const main = distinct.filter(candidate => candidate.category === 'fair' && candidate.campaignPhase !== 'upcoming')
    .sort((a,b)=>String(b.startDate || '').localeCompare(String(a.startDate || '')));
  if (!main.length) return { ...(currentStoreFeature(chain,today)||chain), campaigns:distinct };
  // Collaboration items are verified by their own store-local campaign, not the generic menu parser.
  const existing = (chain.items || []).filter(item => activeItem(item, today) && !/ポムポムプリン/.test(item.name || ''));
  const items = uniqItems([...existing, ...main.flatMap(candidate => candidate.items)]);
  const names = [...new Set(main.map(candidate => candidate.fairName).filter(Boolean))];
  return {
    ...chain,
    fairName:names.slice(0, 6).join('／') || chain.fairName,
    items,
    campaigns:distinct,
    officialCampaignTitle:names.join('／'),
    officialCampaignUrl:main[0].officialCampaignUrl || SUSHIRO_INDEX,
    ...(main[0].itemEvidence==='official_product_panels_reference_store' ? {startDate:main[0].startDate,endDate:null} : main[0].endDate ? {startDate:main[0].startDate,endDate:main[0].endDate} : {}),
    ...(main[0].imageUrl && main[0].items[0]?.name ? {
      representativeImageUrl:main[0].imageUrl,representativeImageSource:'official_campaign_product',
      representativeImageProduct:main[0].items[0].name,representativeImagePage:main[0].sourceUrl,
      officialFeaturedItem:{name:main[0].items[0].name,imageUrl:main[0].imageUrl,endDate:main[0].items[0].endDate||main[0].endDate||null},
    } : {}),
    fairNameSource:'official_campaign_index',
    campaignMatchedItems:main.flatMap(candidate => candidate.items.map(item => item.name)),
    campaignDiscoveryAt:new Date().toISOString(),
    status:'ok',
  };
}

function publicationYear(title, body, today) {
  const match = `${title} ${body}`.match(/(20\d{2})[./年]/);
  return Number(match?.[1] || today.slice(0, 4));
}

function kuraFairName(title) {
  const quoted = title.match(/[「『]([^」』]{1,55})[」』]\s*(フェア|祭り)/);
  if (quoted) return `${clean(quoted[1])}${quoted[2]}`;
  const bare = title.match(/([^。！？!?]{2,70}?(?:フェア|祭り))/);
  return clean(bare?.[1] || '公式フェア');
}

function kuraStartDate(title, body, year) {
  for (const source of [title, body.slice(0, 1600)]) {
    const full = source.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日[^。]{0,20}(?:より|から|～|〜)/);
    if (full) return isoDate(Number(full[1]), Number(full[2]), Number(full[3]));
    const short = source.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*[（(][^）)]*[）)])?[^。]{0,18}(?:より|から|～|〜)/);
    if (short) return isoDate(year, Number(short[1]), Number(short[2]));
  }
  return null;
}

function parseKuraItemRange(text, year, releaseStartDate) {
  const full = parseMonthDayRange(text, year);
  if (full.startDate) return full;
  const value = clean(text);
  const endOnly = value.match(/[～〜~\-–—]\s*(?:(20\d{2})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (!endOnly) return { startDate:null, endDate:null };
  const startMonth = Number(releaseStartDate?.slice(5, 7) || 1);
  const endMonth = Number(endOnly[2]);
  const startYear = Number(releaseStartDate?.slice(0, 4) || year);
  const endYear = Number(endOnly[1] || (endMonth < startMonth ? startYear + 1 : startYear));
  return { startDate:releaseStartDate || null, endDate:isoDate(endYear, endMonth, Number(endOnly[3])) };
}

function kuraCampaignId(sourceUrl) {
  const match = String(sourceUrl).match(/\/author\/(\d+)\.html/);
  return `kurasushi-${match?.[1] || normalize(sourceUrl).slice(-20)}`;
}

// A later-running side dish must not extend a fixed-duration headline sushi fair.
function kuraFairEndDate(items, fairName = '') {
  const rows = items || [];
  // A crab headline's dates come from its crab offers, not the adjacent tuna
  // / QR promotion. Preserve every item's independently verified end date.
  const focus = /^(?:かに|カニ|蟹)フェア$/.test(normalize(fairName))
    ? /かに|カニ|蟹|ずわい|ズワイ/
    : /うにととろフェア$/.test(normalize(fairName)) ? /うに|ウニ|雲丹|とろ|トロ/ : null;
  const headline = focus ? rows.filter(item => focus.test(item.name || '')) : [];
  const ends = (headline.some(item => item.endDate) ? headline : rows).map(item => item.endDate).filter(Boolean);
  if (!ends.length) return null;
  const counts = new Map();
  for (const date of ends) counts.set(date, (counts.get(date) || 0) + 1);
  const [dominant, count] = [...counts].sort((a, b) => b[1] - a[1])[0];
  return ends.length >= 5 && count / ends.length >= 0.6 ? dominant : ends.sort().at(-1);
}

function parseKuraCollaborationRelease(html, sourceUrl, today = jstTodayKey()) {
  const $ = cheerio.load(html);
  const title = clean($('meta[property="og:title"]').attr('content') || $('h1,h2').first().text());
  if (!/コラボ(?:レーション)?キャンペーン/.test(title)) return null;
  const lines = pageLines(html);
  const begin = lines.findIndex(line => /^■.*コラボメニュー/.test(line));
  if (begin < 0) return null;
  const finish = lines.findIndex((line, i) => i > begin && /^■/.test(line));
  const section = lines.slice(begin + 1, finish < 0 ? lines.length : finish);
  const year = publicationYear(title, clean($('body').text()), today);
  const items = [];
  for (let index = 0; index < section.length; index += 1) {
    // Real notices may concatenate the name and price without a space.
    const match = section[index].match(/^(.{2,65}?)\s*([\d,]+)\s*円\s*$/);
    if (!match) continue;
    const name = clean(match[1]);
    if (/景品|グッズ|プレゼント|お会計|クーポン/.test(name)) continue;
    const saleLine = section.slice(index + 1, index + 4).find(line => /販売期間/.test(line));
    if (!saleLine) continue;
    const period = parseMonthDayRange(saleLine, year);
    if (!period.startDate || !period.endDate || period.endDate < today) continue;
    const price = Number(match[2].replace(/,/g, ''));
    if (!(price > 0 && price <= 5000)) continue;
    items.push({
      name, price, priceType:'listed', ...period,
      saleStatus:period.startDate > today ? 'upcoming' : 'active',
      scrapeStatus:'ok', sourceUrl,
      availabilityNote:'数量限定・お持ち帰り不可。店舗によって価格が異なります。',
    });
  }
  if (!items.length) return null;
  const label = title.match(/[「『]([^」』]{2,40})[」』]/)?.[1] || '公式';
  const starts = items.map(item => item.startDate).sort();
  const ends = items.map(item => item.endDate).sort();
  return {
    id:kuraCampaignId(sourceUrl), fairName:'くら寿司×' + label + ' コラボメニュー',
    startDate:starts[0], endDate:ends.at(-1), items, category:'other',
    sourceUrl, officialReleaseUrl:sourceUrl, officialCampaignTitle:title,
    itemStatus:'parsed', scopeNote:'店内飲食のコラボ限定商品です。数量限定・持ち帰り不可。お会計によるグッズ配布条件は別企画です。',
    imageUrl:absoluteUrl($('meta[property="og:image"]').attr('content'), sourceUrl),
  };
}

function parseKuraRelease(html, sourceUrl, today = jstTodayKey()) {
  const $ = cheerio.load(html);
  const title = clean($('meta[property="og:title"]').attr('content') || $('h1,h2').first().text());
  if (!/(?:フェア|祭り)/.test(title)) return null;
  const body = clean($('body').text());
  const year = publicationYear(title, body, today);
  const startDate = kuraStartDate(title, body, year);
  if (!startDate) return null;
  const lines = pageLines(html);
  let endIndex = lines.findIndex(line => /^■/.test(line) && /(?:秋といえば|デザート|コラボ|レシートキャンペーン|キャンペーン詳細|QR\s*クーポン)/i.test(line));
  if (endIndex < 0) endIndex = lines.length;
  const fairLines = lines.slice(0, endIndex);
  const items = [];
  for (let index = 0; index < fairLines.length; index += 1) {
    const line = fairLines[index];
    if (/応募|景品|お食事券|クーポン|お会計|最低価格|価格改定/.test(line)) continue;
    const match = line.match(/^(.{2,90}?)\s+([\d,]+)\s*円(?:\s|$)/);
    if (!match) continue;
    const periodLine = fairLines.slice(index + 1, index + 4).find(value => /販売期間/.test(value));
    if (!periodLine) continue;
    const range = parseKuraItemRange(periodLine, year, startDate);
    if (!range.startDate && !range.endDate) continue;
    const price = Number(match[2].replace(/,/g, ''));
    if (!Number.isFinite(price) || price <= 0) continue;
    items.push({
      name:clean(match[1]), price, ...range,
      priceType:'listed',
      saleStatus:range.endDate && range.endDate < today ? 'ended' : 'active',
      scrapeStatus:'ok', sourceUrl,
      availabilityNote:range.startDate && range.startDate > today ? `${range.startDate.slice(5).replace('-', '/')}から販売予定` : undefined,
    });
  }
  const unique = [...new Map(items.map(item => [`${normalize(item.name)}|${item.price}`, item])).values()].slice(0, 30);
  if (!unique.length) return null;
  const endDate = kuraFairEndDate(unique, kuraFairName(title));
  const imageUrl = absoluteUrl($('meta[property="og:image"]').attr('content') || $('meta[name="twitter:image"]').attr('content'), sourceUrl);
  return {
    id:kuraCampaignId(sourceUrl),
    fairName:kuraFairName(title), startDate, endDate, items:unique,
    sourceUrl, officialReleaseUrl:sourceUrl, imageUrl, officialCampaignTitle:title,
    category:'fair', itemStatus:'parsed',
    scopeNote:'くら寿司公式プレスリリース掲載の期間限定フェアです。店舗により価格・取扱いが異なる場合があります。',
  };
}

function kuraCandidateRank(candidate, today) {
  if (!candidate?.startDate) return Number.POSITIVE_INFINITY;
  if (candidate.endDate && candidate.endDate < today) return Number.POSITIVE_INFINITY;
  const delta = dayDistance(candidate.startDate, today);
  if (delta <= 0) return Math.abs(delta);
  if (delta <= MAX_UPCOMING_DAYS) return 100 + delta;
  return Number.POSITIVE_INFINITY;
}

function selectKuraCandidate(candidates, today) {
  const fairs = candidates.filter(candidate => candidate.category === 'fair');
  const active = fairs
    .filter(candidate => candidate.startDate <= today && (!candidate.endDate || candidate.endDate >= today))
    .sort((a, b) => String(b.startDate).localeCompare(String(a.startDate)));
  if (active.length) return active[0];
  return fairs
    .filter(candidate => candidate.startDate > today && dayDistance(candidate.startDate, today) <= MAX_UPCOMING_DAYS)
    .sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)))[0] || null;
}

async function discoverKura(chain, today = jstTodayKey()) {
  const year = Number(today.slice(0, 4));
  const indexUrl = KURA_ARCHIVE(year);
  const indexHtml = await fetchHtml(indexUrl);
  const $ = cheerio.load(indexHtml);
  const urls = [];
  $('a[href]').each((_, element) => {
    const text = clean(`${$(element).text()} ${$(element).find('img[alt]').map((__, image) => $(image).attr('alt') || '').get().join(' ')}`);
    if (!/(?:フェア|祭り|コラボ)/.test(text)) return;
    const href = absoluteUrl($(element).attr('href'), indexUrl);
    if (href && /\/author\/\d+\.html(?:$|[?#])/.test(href)) urls.push(href);
  });
  const candidates = [];
  const verifiedEnded = [];
  for (const url of [...new Set(urls)].slice(0, 30)) {
    try {
      const html = await fetchHtml(url, 1);
      const parsed = parseKuraRelease(html, url, today) || parseKuraCollaborationRelease(html, url, today);
      const rank = kuraCandidateRank(parsed, today);
      if (Number.isFinite(rank)) candidates.push({ ...parsed, rank });
      else if (parsed?.category==='fair' && parsed.endDate && parsed.endDate<today &&
        dayDistance(today,parsed.endDate)<=60) verifiedEnded.push(parsed);
    } catch {}
  }
  candidates.sort((a, b) => a.rank - b.rank || String(b.startDate).localeCompare(String(a.startDate)));
  const selected = selectKuraCandidate(candidates, today);
  // Preserve previously verified ended fair records while keeping upcoming
  // collaborations independently visible (not as current main-sushi products).
  const older = (chain.campaigns || []).map(candidate => {
    const endDate = candidate.category === 'fair'
      ? kuraFairEndDate(candidate.items, candidate.fairName) || candidate.endDate || null : candidate.endDate || null;
    return {
      ...candidate, endDate,
      campaignPhase:endDate && endDate < today ? 'ended' : candidate.startDate > today ? 'upcoming' : 'active',
    };
  });
  const fresh = candidates.map(({ rank, ...candidate }) => ({
    ...candidate,
    campaignPhase:candidate.endDate && candidate.endDate < today ? 'ended' : candidate.startDate > today ? 'upcoming' : 'active',
    lastConfirmedAt:new Date().toISOString(),
  }));
  const campaigns = [...new Map([...older, ...fresh, ...verifiedEnded.map(row=>({...row,campaignPhase:'ended'}))]
    .map(candidate => [candidate.id || candidate.sourceUrl, candidate])).values()];
  if (!selected) {
    const closed = verifiedEnded.find(row=>row.sourceUrl===chain.officialReleaseUrl ||
      row.sourceUrl===chain.sourceUrl || (row.startDate===chain.startDate && normalize(row.fairName)===normalize(chain.fairName)));
    // Upstream may have discarded the expired headline products already.
    // The verified release still owns the fair's end, not leftover side items.
    const endDate = closed?.endDate || kuraFairEndDate(chain.items, chain.fairName) || chain.endDate || null;
    const ended = Boolean(endDate && endDate < today);
    return {
      ...chain, endDate, campaigns,
      ...(ended?{items:[], imageUrl:null,representativeImageUrl:null,representativeImageProduct:null,
        representativeImageSource:null,representativeImagePage:null}:{}),
      campaignPhase:ended ? 'ended' : chain.campaignPhase,
      status:ended ? 'warning' : chain.status,
      message:ended ? '主フェアの販売期間は終了しています。別途継続販売中のサイドメニューは公式ページで確認してください。' : chain.message,
    };
  }
  const upcoming = selected.startDate > today;
  return {
    ...chain,
    fairName:selected.fairName,
    startDate:selected.startDate,
    endDate:selected.endDate,
    items:selected.items,
    campaigns,
    sourceUrl:selected.sourceUrl,
    officialReleaseUrl:selected.officialReleaseUrl,
    officialCampaignTitle:selected.officialCampaignTitle,
    imageUrl:selected.imageUrl || chain.imageUrl || null,
    representativeImageUrl:selected.imageUrl || chain.representativeImageUrl || null,
    representativeImageSource:selected.imageUrl ? 'official_release_og' : chain.representativeImageSource,
    representativeImageProduct:selected.items.find(item => activeItem(item, today))?.name || selected.items[0]?.name || chain.representativeImageProduct || null,
    representativeImagePage:selected.sourceUrl,
    dataScope:'national_official_release',
    status:upcoming ? 'warning' : 'ok',
    message:upcoming ? `公式発表済み。${selected.startDate.slice(5).replace('-', '/')}開始予定のフェアです。` : null,
    campaignPhase:upcoming ? 'upcoming' : 'active',
    priceNote:'くら寿司公式プレスリリース掲載価格です。店舗により価格や取扱いが異なる場合があります。',
  };
}

function runSelfTests() {
  const checkDate='2027-01-01';
  const checkUrl='https://www.akindo-sushiro.co.jp/menu/menu_detail/?s_id=179';
  const liveMenu={status:'ok',sourceUrl:checkUrl,fairName:'フェア商品',
    items:JOBTUNE_PANELS.map(([name,n,plannedQuantityMan])=>({name,plannedQuantityMan,price:110,
      priceScope:'reference_store',startDate:'2026-12-26',selloutLimited:true,lastSeenAt:checkDate,
      scrapeStatus:'ok',sourceUrl:checkUrl,imageUrl:jobtunePanel(n)}))};
  assert.equal(currentStoreFeature(liveMenu,checkDate).officialCampaignUrl,checkUrl);
  assert.equal(currentStoreFeature(liveMenu,'2027-01-02'),null);
  assert.equal(currentStoreFeature({...liveMenu,status:'warning'},checkDate),null);
  assert.equal(currentStoreFeature({...liveMenu,items:liveMenu.items.map(x=>({...x,missingSince:checkDate}))},checkDate),null);
  assert.equal(currentStoreFeature({...liveMenu,items:liveMenu.items.slice(0,1)},checkDate),null);
  const sushiroFixture = `<!doctype html><html><head><meta property="og:title" content="さんまを楽しむ スシローの秋 | おすすめ一覧"></head><body>
  <h1>さんまを楽しむ スシローの秋</h1><h2>対象商品一覧</h2>
  <p>店舗によって価格が異なります。</p><p>国産 さんま 180円(税込)〜 ※通常販売商品です。</p><p>秋の山海の幸 天ぷら盛り 430円(税込)〜</p>
  <h2>X（旧Twitter）キャンペーン実施中！お食事券1万円分が当たる！</h2><p>■X（旧Twitter）キャンペーン期間 2026年9月16日～2026年9月27日</p></body></html>`;
  const sushiro = parseSushiroDetail(sushiroFixture, 'https://www.akindo-sushiro.co.jp/campaign/detail.php?id=4533');
  assert.equal(sushiro.fairName, 'さんまを楽しむ スシローの秋');
  assert.equal(sushiro.category, 'fair');
  assert.deepEqual(sushiro.items.map(item => [item.name,item.price]), [['国産 さんま',180],['秋の山海の幸 天ぷら盛り',430]]);
  assert.equal(sushiro.startDate, null, 'X campaign dates must not be reused as food sale dates');

  const pomFixture = `<!doctype html><html><head><meta property="og:title" content="スシロー × ポムポムプリン コラボ『スシローでポムロー』 10/7(水)～"><meta property="og:image" content="/pom.jpg"></head><body>
    <h1>スシロー × ポムポムプリン コラボ『スシローでポムロー』 10/7(水)～</h1><img src="/product1.jpg"><img src="/product2.jpg">
  </body></html>`;
  const pom = parseSushiroDetail(pomFixture, 'https://www.akindo-sushiro.co.jp/campaign/detail.php?id=4450', '2026-10-07');
  assert.equal(pom.category, 'other');
  assert.equal(pom.startDate, '2026-10-07');
  assert.equal(pom.campaignPhase, 'active');
  assert.equal(pom.itemStatus, 'unavailable');
  assert.equal(pom.items.length, 0);
  assert.deepEqual(uniqueSushiroCampaignUrls([
    'https://www.akindo-sushiro.co.jp/campaign/detail.php?id=4450',
    'https://www.akindo-sushiro.co.jp/campaign/detail.php?id=4450&utm_source=index',
    'https://www.akindo-sushiro.co.jp/campaign/detail.php?id=4533',
  ]).map(sushiroCampaignId), ['sushiro-4450','sushiro-4533']);
  const menuFixture = '<li><img alt="第1弾 ポムポムプリン コラボピック付き ハンバーグにぎり">' +
    '<span>第1弾 ポムポムプリン コラボピック付き ハンバーグにぎり</span><b>250円(税込)</b>' +
    '<p>[10/7(水)～ コラボピックが完売次第終了]</p></li>' +
    '<li><img alt="第1弾 ポムポムプリン コラボステッカー付き ティラミスケーキ">' +
    '<b>380円(税込)</b><p>[10/7(水)～ 完売次第終了]</p></li>';
  const futureFixture = '<!doctype html><html><head><meta property="og:title" content="〖予告〗国産ほたて貝柱 3種仕立て！ 各［税込110円～］ 10/28(水)～"></head><body><h1>〖予告〗国産ほたて貝柱 3種仕立て！ 各［税込110円～］ 10/28(水)～</h1></body></html>';
  const future = parseSushiroDetail(futureFixture,'https://www.akindo-sushiro.co.jp/campaign/detail.php?id=4570','2026-10-27');
  assert.equal(future.campaignPhase,'upcoming');
  assert.equal(future.itemStatus,'unavailable');
  assert.equal(future.items.length,0);
  const menuItems = parseSushiroCollaborationMenu(menuFixture, 'https://www.akindo-sushiro.co.jp/menu/menu_detail/?s_id=179', '2026-10-07', '2026-10-10');
  assert.equal(menuItems.length, 1, 'An item with no adjacent name and price must fail closed');
  assert.equal(menuItems[0].price, 250);
  assert.equal(menuItems[0].startDate, '2026-10-07');

  const tunaTitle = '『半額！特ネタ大とろ』 税込180円～';
  const tunaHtml = '<html><h1>'+tunaTitle+'</h1><p>X（旧Twitter）キャンペーン期間：12月15日～12月28日</p></html>';
  const tunaSource = 'https://www.akindo-sushiro.co.jp/campaign/detail.php?id=4626';
  const tunaMenu = [{name:'半額！特ネタ大とろ',price:180,startDate:'2026-12-15',endDate:'2026-12-27',saleStatus:'active'}];
  assert.equal(parseSushiroDetail(tunaHtml,tunaSource,'2026-12-22'),null);
  assert.equal(parseSushiroDetail(tunaHtml,tunaSource,'2026-12-22',tunaMenu).endDate,'2026-12-27');
  assert.equal(parseSushiroDetail(tunaHtml,tunaSource,'2026-12-28',tunaMenu),null);
  assert.equal(sushiroCategory('平日ランチも、スシろー！'),'other');
  const ref='https://www.akindo-sushiro.co.jp/menu/menu_detail/?s_id=179';
  const card=(name,price,annotation)=>`<div class="menu-item" data-target="1"><img class="menu-item__img" alt="${name}" src="https://cmsimage.akindo-sushiro.co.jp/menu/test.png"><div class="menu-item__name">${name}</div><div class="menu-item__price">${price}円(税込)</div><div class="menu-item__annotation">${annotation}</div></div>`;
  const refFixture=card('天然インド鮪中とろ',110,'[12/26(土)～ 販売予定総数540万食が完売次第終了。] ※お持ち帰りは当日予約のみとなります。')+
    card('地焼うなぎ',110,'[12/26(土)～ 販売予定総数282万食が完売次第終了。]')+
    card('神戸牛ローストビーフにぎり',360,'[12/28(月)～ 販売予定総数52万食が完売次第終了。]')+
    card('デカえび天うどん',450,'[12/28(月)～1/5(火) 但し販売予定総数16万食が完売次第終了。] ※お持ち帰り対象外。')+
    card('国産やわらかイカの唐揚げ',310,'[12/28(月)～1/17(日) 但し販売予定総数60万食が完売次第終了。]')+
    card('特ネタ大とろ焦がし醤油',360,'')+card('半額！特ネタ大とろ',180,'[12/15(火)～12/27(日)]');
  for (const today of ['2026-12-28','2027-01-01']) {
    const rows=parseSushiroStoreMenu(refFixture,ref,today).map(row=>({...row,lastSeenAt:today}));
    assert.deepEqual(rows.find(i=>i.name==='デカえび天うどん').startDate,'2026-12-28');
    assert.equal(rows.find(i=>i.name==='デカえび天うどん').endDate,'2027-01-05');
    assert.equal(rows.find(i=>i.name==='国産やわらかイカの唐揚げ').endDate,'2027-01-17');
    assert.equal(rows.find(i=>i.name==='天然インド鮪中とろ').endDate,null);
    assert.equal(rows.find(i=>i.name==='神戸牛ローストビーフにぎり').endDate,null);
    assert.equal(rows.find(i=>i.name==='半額！特ネタ大とろ').saleStatus,'ended');
    assert.equal(rows.some(i=>i.name==='特ネタ大とろ焦がし醤油'),false);
    assert.equal(rows.find(i=>i.name==='デカえび天うどん').priceScope,'reference_store');
    const feature=`<h1>${JOBTUNE_TITLE}</h1><div class="contentsArticle"><img src="${jobtunePanel(1)}"><img src="${jobtunePanel(2)}"><img src="${jobtunePanel(3)}"></div>`;
    const parsed=parseSushiroDetail(feature,JOBTUNE_URL,today,rows);
    assert.deepEqual(parsed.items.map(i=>i.name),['天然インド鮪中とろ','地焼うなぎ']);
    assert.equal(parsed.endDate,null);assert.equal(parsed.imageUrl,jobtunePanel(2));
    assert.match(parsed.scopeNote,/全国一律ではありません/);
    assert.equal(parseSushiroDetail(feature,JOBTUNE_URL.replace('4642','9999'),today,rows),null);
    assert.equal(parseSushiroDetail(feature.replace(jobtunePanel(2),'').replace(jobtunePanel(3),''),JOBTUNE_URL,today,rows),null);
    assert.equal(parseSushiroDetail(feature,JOBTUNE_URL,today,rows.map(i=>({...i,scrapeStatus:'not_listed_reference_store'}))),null);
  }
  assert.equal(parseSushiroPeriod('[12/28(火)～1/5(火)]','2027-01-01'),null);
  assert.equal(parseSushiroPeriod('[12/28(月)～]','2027-01-01'),null);
  assert.equal(parseSushiroPeriod('[12/28(月)～1/32(火)]','2027-01-01'),null);
  const kuraFixture = `<!doctype html><html><head><meta property="og:title" content="カニやサーモンが集結 「北海」フェア -9月4日（金）より期間限定で販売-"><meta property="og:image" content="/fair.png"></head><body>
  <p>2026.09.01</p><h1>カニやサーモンが集結 「北海」フェア -9月4日（金）より期間限定で販売-</h1>
  <h6>■期間限定でお得な商品</h6><p>厳選かに軍艦（一貫） 110円</p><p>販売期間：9月4日（金）～9月13日（日）</p>
  <h6>■販売概要 商品名 / 価格 / 販売期間</h6><p>北海道サーモン 270円</p><p>販売期間：9月4日（金）～9月13日（日）</p>
  <p>〖北海道産〗秋刀魚 160円</p><p>販売期間：9月4日（金）～10月1日（木）</p><h6>■秋といえば月見！</h6><p>月見バーガー 450円</p><p>販売期間：9月4日（金）～10月1日（木）</p></body></html>`;
  const kura = parseKuraRelease(kuraFixture, 'https://www.kurasushi.co.jp/author/008437.html', '2026-09-02');
  assert.equal(kura.fairName, '北海フェア');
  assert.equal(kura.startDate, '2026-09-04');
  assert.deepEqual(kura.items.map(item => [item.name,item.price]), [['厳選かに軍艦（一貫）',110],['北海道サーモン',270],['〖北海道産〗秋刀魚',160]]);
  assert.equal(kura.endDate, '2026-10-01');
  assert.equal(kuraCandidateRank(kura, '2026-09-02'), 102);
  const kuraAfterPartialEnd = parseKuraRelease(kuraFixture, 'https://www.kurasushi.co.jp/author/008437.html', '2026-09-15');
  assert.deepEqual(kuraAfterPartialEnd.items.map(item => [item.name,item.saleStatus]), [['厳選かに軍艦（一貫）','ended'],['北海道サーモン','ended'],['〖北海道産〗秋刀魚','active']]);

  const endMajority = [
    ...Array.from({length:9}, (_, i) => ({name:'寿司' + i,endDate:'2026-10-25'})),
    {name:'サイドメニュー',endDate:'2026-10-29'},
  ];
  assert.equal(kuraFairEndDate(endMajority), '2026-10-25', 'side dish end must not extend headline fair');
  const crabFixture = `<html><head><meta property="og:title" content="「かに」フェア 12月10日（木）から期間限定で販売"></head><body><p>2026.12.07</p>
    <h6>■販売概要</h6><p>生ずわいがに 350円</p><p>販売期間：12月10日（木）～12月20日（日）</p>
    <p>厳選ビントロ 180円</p><p>販売期間：12月10日（木）～12月23日（水）</p>
    <h6>■QRクーポンを取得</h6><p>チーズケーキ 200円</p><p>販売期間：12月10日（木）～12月23日（水）</p></body></html>`;
  const crab = parseKuraRelease(crabFixture,'https://www.kurasushi.co.jp/author/009225.html','2026-12-22');
  assert.equal(crab.fairName,'かにフェア');
  assert.equal(crab.endDate,'2026-12-20');
  assert.equal(crab.items.some(item=>item.name==='チーズケーキ'),false);
  assert.equal(crab.items.find(item=>item.name==='厳選ビントロ').endDate,'2026-12-23');
  assert.equal(selectKuraCandidate([crab],'2026-12-22'),null);
  assert.equal(kuraFairEndDate([{name:'新物うに',endDate:'2026-12-06'},
    {name:'びんちょう大とろ',endDate:'2026-12-06'},{name:'超熟成いか',endDate:'2027-01-04'}],
  '新物うにととろフェア'), '2026-12-06', 'an unrelated long-running side item cannot reopen a headline fair');
  const collabFixture = '<!doctype html><html><head><meta property="og:title" content="くら寿司×「にじさんじ」コラボキャンペーン ～10月30日（金）から開催～"></head><body><h1>くら寿司×「にじさんじ」コラボキャンペーン</h1>' +
    '<h6>■くら寿司×「にじさんじ」コラボメニュー（ステッカー付）</h6><p>咎人のえびカレータルタル230 円</p><p>販売期間：10 月30 日（金）～11 月26 日（木）</p>' +
    '<p>リトテツのユーリンチー寿司 230 円</p><p>販売期間：10 月30 日（金）～11 月26 日（木）</p><p>おうとうのピーチマンゴーフラッペ 400 円</p><p>販売期間：10 月30 日（金）～11 月26 日（木）</p>' +
    '<h6>■景品・グッズ</h6><p>税込2,500円のお会計</p></body></html>';
  const collab = parseKuraCollaborationRelease(collabFixture,'https://www.kurasushi.co.jp/author/008785.html','2026-10-27');
  assert.ok(collab);
  assert.equal(collab.category,'other');
  assert.deepEqual(collab.items.map(i => [i.name,i.price,i.startDate,i.endDate,i.saleStatus]), [
    ['咎人のえびカレータルタル',230,'2026-10-30','2026-11-26','upcoming'],
    ['リトテツのユーリンチー寿司',230,'2026-10-30','2026-11-26','upcoming'],
    ['おうとうのピーチマンゴーフラッペ',400,'2026-10-30','2026-11-26','upcoming'],
  ]);
  assert.equal(selectKuraCandidate([collab],'2026-10-27'),null);
  const upcomingFixture = `<!doctype html><html><head><meta property="og:title" content="「濃厚うにといくら」フェア ―9月18日（金）から期間・数量限定で販売―"></head><body>
  <p>2026.09.15</p><h1>「濃厚うにといくら」フェア ―9月18日（金）から期間・数量限定で販売―</h1><h6>■販売概要 商品名 / 価格 / 販売期間</h6>
  <p>濃厚うに(一貫) 230円</p><p>販売期間：～9月27日（日）</p><p>海水仕込み 純いくら(一貫) 330円</p><p>販売期間：～10月1日（木）</p><p>北海風軍艦 380円</p><p>販売期間：9月18日（金）～9月27日（日）</p><h6>■コラボ商品</h6></body></html>`;
  const upcoming = parseKuraRelease(upcomingFixture, 'https://www.kurasushi.co.jp/author/008568.html', '2026-09-17');
  assert.deepEqual(upcoming.items.map(item => [item.name,item.startDate,item.endDate]), [
    ['濃厚うに(一貫)','2026-09-18','2026-09-27'],
    ['海水仕込み 純いくら(一貫)','2026-09-18','2026-10-01'],
    ['北海風軍艦','2026-09-18','2026-09-27'],
  ]);
  assert.equal(selectKuraCandidate([kura,upcoming], '2026-09-17').fairName, '北海フェア');
  assert.equal(selectKuraCandidate([kura,upcoming], '2026-09-18').fairName, '濃厚うにといくらフェア');
  console.log('Official fair discovery self-tests passed.');
}

async function main() {
  const today = jstTodayKey();
  const data = JSON.parse(await fs.readFile(FAIR_PATH, 'utf8'));
  const byChain = Object.fromEntries((data.chains || []).map(chain => [chain.chain, chain]));
  try { if (byChain.sushiro) byChain.sushiro = await discoverSushiro(byChain.sushiro, today); }
  catch (error) { console.warn(`Sushiro official campaign discovery skipped: ${error.message}`); }
  try { if (byChain.kurasushi) byChain.kurasushi = await discoverKura(byChain.kurasushi, today); }
  catch (error) { console.warn(`Kura official release discovery skipped: ${error.message}`); }
  data.chains = (data.chains || []).map(chain => byChain[chain.chain] || chain);
  await fs.writeFile(FAIR_PATH, `${JSON.stringify(data, null, 2)}\n`);
  const s = byChain.sushiro, k = byChain.kurasushi;
  console.log(`Official fair discovery: sushiro=${s?.fairName || 'n/a'} (${s?.campaigns?.length || 0} official food campaigns), kura=${k?.fairName || 'n/a'} (${k?.campaignPhase || k?.status || 'n/a'}, ${k?.campaigns?.length || 0} current/upcoming fairs)`);
}

if (process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv.includes('--self-test')) runSelfTests();
  else await main();
}
