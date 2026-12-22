import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import * as cheerio from 'cheerio';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const OUT = path.join(ROOT, 'app', 'data', 'fairs.json');
const UA = 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138 Safari/537.36';

const SOURCES = {
  kappasushi: {
    companyId: '18731',
    companySuffix: '000018731',
    verifiedCurrentUrl: 'https://prtimes.jp/main/html/rd/p/000001186.000018731.html',
    officialFairUrl: 'https://www.kappasushi.jp/campaign_list/',
    fallbackFairName: 'かっぱ寿司期間限定フェア',
  },
  uobei: {
    companyId: '20954',
    companySuffix: '000020954',
    verifiedCurrentUrl: 'https://prtimes.jp/main/html/rd/p/000000253.000020954.html',
    officialFairUrl: 'https://www.uobei.info/menu/',
    fallbackFairName: '魚べい期間限定フェア',
  },
};

function clean(value = '') {
  return String(value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function absoluteUrl(value, baseUrl) {
  try { return value ? new URL(value, baseUrl).href : null; } catch { return null; }
}

function isoDate(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function jstTodayKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

async function fetchHtml(url, attempts = 2) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(20_000),
        headers: {
          'user-agent': UA,
          'accept-language': 'ja-JP,ja;q=0.9',
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'cache-control': 'no-cache',
        },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.text();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await new Promise(resolve => setTimeout(resolve, 800 * attempt));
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

function parseDateRange(text, defaultYear) {
  const value = clean(text);
  const full = value.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日[^0-9～〜~\-–—]{0,20}[～〜~\-–—]\s*(?:(20\d{2})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (full) {
    const startYear = Number(full[1]);
    const startMonth = Number(full[2]);
    const endMonth = Number(full[5]);
    const endYear = Number(full[4] || (endMonth < startMonth ? startYear + 1 : startYear));
    return {
      startDate: isoDate(startYear, startMonth, Number(full[3])),
      endDate: isoDate(endYear, endMonth, Number(full[6])),
    };
  }
  const open = value.match(/(?:(20\d{2})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日[^～〜~\-–—]{0,20}[～〜~\-–—]\s*(?:なくなり次第終了|売り切れ次第終了|予定数量に達し次第終了)/);
  if (open) {
    return {
      startDate: isoDate(Number(open[1] || defaultYear), Number(open[2]), Number(open[3])),
      endDate: null,
    };
  }
  return { startDate:null, endDate:null };
}

function findReleaseRange(lines, year) {
  for (let index = 0; index < Math.min(lines.length, 120); index += 1) {
    const line = lines[index];
    if (!/(?:開催|販売|キャンペーン)期間/.test(line) && !/[～〜~\-–—]/.test(line)) continue;
    for (const candidate of [line, ...lines.slice(index + 1, index + 3)]) {
      const range = parseDateRange(candidate, year);
      if (range.startDate) return range;
    }
  }
  return { startDate:null, endDate:null };
}

function isActive(range, today = jstTodayKey()) {
  return Boolean(range?.startDate && range.startDate <= today && (range.endDate ? today <= range.endDate : (Date.parse(today)-Date.parse(range.startDate))/86400000 <= 35));
}

function parsePricedLine(line) {
  const value = clean(line).replace(/^[-・●■◆◇▶▷※]+\s*/, '');
  if (!value || /販売期間|販売店舗|対象店舗|価格は異な|店舗により|セット内容|応募|クーポン/.test(value)) return null;
  const tax = value.match(/[（(]\s*税込\s*([\d,]+)\s*円\s*[）)]/);
  if (!tax || tax.index == null) return null;
  const price = Number(tax[1].replace(/,/g, ''));
  if (!Number.isFinite(price) || price <= 0) return null;
  let name = value.slice(0, tax.index).trim()
    .replace(/[／/]\s*(?:\d+|一|二|三|四|五)?\s*(?:貫|皿)?\s*[\d,]+\s*円\s*$/, '')
    .replace(/\s+(?:\d+|一|二|三|四|五)\s*貫\s*[\d,]+\s*円\s*$/, '')
    .replace(/\s+[\d,]+\s*円\s*$/, '')
    .replace(/^(?:Image|画像)\s*/i, '')
    .trim();
  if (!name || name.length > 90) return null;
  return { name, price };
}

function normalizedName(value = '') {
  return clean(value)
    .replace(/[「」『』〖〗【】［］\[\]（）()・:：,，.。!！?？'"“”‘’＼／\\/|\-–—〜～\s]/g, '')
    .toLowerCase();
}

function dedupeItems(items) {
  const seen = new Set();
  return items.filter(item => {
    const key = `${normalizedName(item.name)}|${item.price ?? ''}`;
    if (!item.name || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function findFairName(title, body, fallback) {
  const source = `${title} ${body.slice(0, 1600)}`;
  const quoted = [...source.matchAll(/[「『]([^」』]{2,80}?(?:フェア|祭り?|キャンペーン))[」』]/g)]
    .map(match => clean(match[1]))
    .filter(Boolean)
    .sort((a, b) => a.length - b.length);
  if (quoted.length) return quoted[0];
  const bare = clean(source).match(/([^。！？!?]{2,70}?(?:フェア|祭り?|キャンペーン))/);
  return clean(bare?.[1] || fallback);
}

const UOBEI_TAKEOUT='https://prtimes.jp/main/html/rd/p/000000252.000020954.html';

export function pickUobeiPressImage(html,sourceUrl){
  const expected=new URL(sourceUrl).pathname.match(/^\/main\/html\/rd\/p\/0*(\d+)\.000020954\.html$/)?.[1];
  if(!expected)return null;
  const $=cheerio.load(html);
  const candidates=[$('meta[property="og:image"]').attr('content'),...$('article img[src]').map((_,el)=>$(el).attr('src')).get()];
  for(const candidate of candidates){
    const image=absoluteUrl(candidate,sourceUrl);
    if(image&&new URL(image).origin==='https://prcdn.freetls.fastly.net'&&new URL(image).pathname.startsWith('/release_image/20954/'+expected+'/'))return image;
  }
  return null;
}

export function applyUobeiPressImage(chain,html,sourceUrl){
  const hero=pickUobeiPressImage(html,sourceUrl);
  if(!hero)return false;
  Object.assign(chain,{ imageUrl:hero, representativeImageUrl:hero, representativeImagePage:sourceUrl,
    representativeImageProduct:chain.fairName, representativeImageSource:'official_food_or_fair_image'});
  return true;
}

export function parseUobeiTakeout(html,sourceUrl,today=jstTodayKey()){
  const $=cheerio.load(html),title=clean($('meta[property="og:title"]').attr('content')||$('h1').first().text());
  const lines=pageLines(html);
  const rangeLine=lines.findIndex(line=>/^[■●・\s]*(?:販売|受取)期間\s*$/.test(line));
  if(rangeLine<0||!/テイクアウト|持ち帰り|冬の特別セット/.test(title)||!/全国の魚べい/.test(lines.join(' ')))return null;
  const range=parseDateRange(lines.slice(rangeLine,rangeLine+3).join(' '),Number(today.slice(0,4)));
  if(!range.startDate||!range.endDate||range.endDate<today||(Date.parse(range.startDate)-Date.parse(today))/86400000>35)return null;
  const match=title.match(/[「『]([^」』]+セット)[」』]/);
  if(!match)return null;
  const name=match[1];
  const items=[];
  const targetStart=lines.findIndex(line=>line.includes(name)&&/概要/.test(line));
  const otherStart=lines.findIndex((line,i)=>i>targetStart&&/豪華特選セット.+概要/.test(line));
  const target=targetStart<0?[]:lines.slice(targetStart,otherStart===-1?undefined:otherStart);
  for(const line of target){
    const price=line.match(/税込\s*([\d,]+)\s*円/);
    const people=line.match(/([1-9])\s*人前/);
    if(price&&people)items.push({name:name+' '+people[1]+'人前',price:Number(price[1].replace(/,/g,'')),...range,sourceUrl});
  }
  return {id:'uobei-press-'+new URL(sourceUrl).pathname.match(/\/p\/0*(\d+)\./)?.[1],
    fairName:name,category:'takeout',...range,campaignPhase:range.startDate>today?'upcoming':'active',
    items:dedupeItems(items),sourceUrl,imageUrl:pickUobeiPressImage(html,sourceUrl),
    scopeNote:'魚べい・元気寿司の期間限定お持ち帰り商品。店舗により取扱い・価格が異なります。',
    verified:true,itemStatus:items.length?'parsed':'unavailable'};
}

function parseRelease(html, chain, sourceUrl, today = jstTodayKey()) {
  const config = SOURCES[chain];
  const $ = cheerio.load(html);
  const lines = pageLines(html);
  const body = lines.join(' ');
  const title = clean($('meta[property="og:title"]').attr('content') || $('h1').first().text() || lines[0] || '');
  const year = Number(body.match(/(20\d{2})\s*年/)?.[1] || today.slice(0, 4));
  if(chain==='uobei'&&/テイクアウト|お持ち帰り|冬の特別セット/.test(title))return null;
  const range = findReleaseRange(lines, year);
  if (!isActive(range, today)) return null;

  const correctBrand = chain === 'uobei'
    ? /魚べい/.test(body) && /全国の魚べい/.test(body)
    : /かっぱ寿司/.test(body) && /かっぱ寿司全店|全国/.test(body);
  if (!correctBrand) return null;

  const items = [];
  for (let index = 0; index < lines.length; index += 1) {
    const product = parsePricedLine(lines[index]);
    if (!product) continue;
    items.push({
      ...product,
      startDate: range.startDate,
      endDate: range.endDate,
      saleStatus: 'active',
      scrapeStatus: 'ok',
    });
  }
  const unique = dedupeItems(items).slice(0, 40);
  if (!unique.length) return null;

  const release={
    chain,
    fairName: findFairName(title, body, config.fallbackFairName),
    startDate: range.startDate,
    endDate: range.endDate,
    items: unique,
    sourceUrl: config.officialFairUrl,
    officialReleaseUrl: sourceUrl,
    imageUrl: absoluteUrl($('meta[property="og:image"]').attr('content') || $('meta[name="twitter:image"]').attr('content'), sourceUrl),
    status: 'ok',
    message: null,
    priceNote: '公式発表の掲載価格です。地域・店舗により価格や取扱いが異なる場合があります。',
    dataScope: 'national_official_release',
  };
  if(chain==='uobei')applyUobeiPressImage(release,html,sourceUrl);
  return release;
}

function discoverReleaseUrls(indexHtml, config, indexUrl) {
  const urls = [];
  const $ = cheerio.load(indexHtml);
  $('a[href]').each((_, element) => {
    const href = absoluteUrl($(element).attr('href'), indexUrl);
    if (href && href.includes('/main/html/rd/p/') && href.includes(`.${config.companySuffix}.html`)) urls.push(href);
  });

  const rawPattern = new RegExp(`(?:https:\\/\\/prtimes\\.jp)?\\/main\\/html\\/rd\\/p\\/\\d+\\.${config.companySuffix}\\.html`, 'g');
  for (const match of String(indexHtml).matchAll(rawPattern)) {
    const href = absoluteUrl(match[0], indexUrl);
    if (href) urls.push(href);
  }

  // Current exact release is a verified official-company fallback. It prevents a
  // presentation-only change on the company archive from making an active fair disappear.
  urls.push(config.verifiedCurrentUrl);

  // PR TIMESの会社アーカイブは表示順が必ずしも最新順とは限らない。
  // 終了日未定（「なくなり次第終了」）の旧フェアがactiveのまま残るため、
  // 同一企業内ではリリース連番の大きいものから評価して最新フェアを優先する。
  const releaseNumber = (url) => Number(String(url).match(/\/p\/(\d+)\./)?.[1] || 0);
  return [...new Set(urls)].sort((a, b) => releaseNumber(b) - releaseNumber(a));
}

async function findCurrentRelease(chain, today = jstTodayKey()) {
  const config = SOURCES[chain];
  const indexUrl = `https://prtimes.jp/main/html/searchrlp/company_id/${config.companyId}`;
  let urls = [config.verifiedCurrentUrl];
  try {
    urls = discoverReleaseUrls(await fetchHtml(indexUrl), config, indexUrl);
  } catch (error) {
    console.warn(`${chain} PR TIMES index unavailable; verified current release fallback will be used: ${error.message}`);
  }

  if (chain === 'uobei') {
    // The company archive can return an empty body even with HTTP 200.
    // Use its official company RSS feed as an independent discovery source.
    const feedUrl = `https://prtimes.jp/companyrdf.php?company_id=${config.companyId}`;
    try {
      const feedUrls = discoverReleaseUrls(await fetchHtml(feedUrl), config, feedUrl);
      const releaseNumber = url => Number(url.match(/\/p\/(\d+)\./)?.[1] || 0);
      urls = [...new Set([...urls, ...feedUrls])].sort((a, b) => releaseNumber(b) - releaseNumber(a));
    } catch (error) {
      console.warn(`${chain} PR TIMES company feed unavailable: ${error.message}`);
    }
  }

  for (const url of urls.slice(0, 30)) {
    try {
      const release = parseRelease(await fetchHtml(url, 1), chain, url, today);
      if (release) return release;
    } catch {}
  }
  return null;
}

function cleanKuraItems(chain) {
  const seen = new Set();
  return {
    ...chain,
    items: (chain.items || []).filter(item => {
      const name = clean(item?.name || '');
      if (!name || /対象商品|キャンペーン対象|クーポン/.test(name)) return false;
      const key = `${normalizedName(name)}|${item.price ?? ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  };
}

async function main() {
  const today = jstTodayKey();
  const data = JSON.parse(await fs.readFile(OUT, 'utf8'));
  const byChain = Object.fromEntries((data.chains || []).map(chain => [chain.chain, chain]));

  byChain.kurasushi = cleanKuraItems(byChain.kurasushi || { chain:'kurasushi', items:[] });

  for (const chain of ['kappasushi', 'uobei']) {
    const release = await findCurrentRelease(chain, today);
    if (release) {
      byChain[chain] = {
        ...(byChain[chain] || {}),
        ...release,
        storeName: '選択地域',
        referenceStoreName: byChain[chain]?.referenceStoreName || null,
        officialActionLabel: '混雑・順番待ち・予約を公式で確認',
        officialActionUrl: byChain[chain]?.officialActionUrl || (chain === 'uobei' ? 'https://www.uobei.info/' : 'https://www.kappasushi.jp/shop/'),
        regionalModel: byChain[chain]?.regionalModel || {
          strategyKey: chain === 'uobei' ? 'priceClass' : 'menuType',
          label: chain === 'uobei' ? '通常／都心型／超都心型' : '店舗メニュータイプ',
          priceVariesByLocation: true,
        },
      };
    }
  }

  if(byChain.uobei){
    const supplemental=(byChain.uobei.campaigns||[]).filter(c=>c.sourceUrl!==UOBEI_TAKEOUT&&(!c.endDate||c.endDate>=today));
    try{
      const takeout=parseUobeiTakeout(await fetchHtml(UOBEI_TAKEOUT,1),UOBEI_TAKEOUT,today);
      if(takeout)supplemental.push(takeout);
    }catch(error){console.warn('Uobei official takeout announcement unavailable: '+error.message);}
    byChain.uobei.campaigns=supplemental;
  }
  data.chains = ['sushiro', 'hamazushi', 'kurasushi', 'kappasushi', 'uobei']
    .map(chain => byChain[chain])
    .filter(Boolean);
  data.updatedAt = new Date().toISOString();
  await fs.writeFile(OUT, `${JSON.stringify(data, null, 2)}\n`);

  const kappa = byChain.kappasushi;
  const uobei = byChain.uobei;
  console.log(`Fixed national releases: Kappa ${kappa?.items?.length || 0}, Uobei ${uobei?.items?.length || 0}, Kura ${byChain.kurasushi?.items?.length || 0}`);
}

function runSelfTests() {
  const uobeiHtml = `<!doctype html><html><head><meta property="og:title" content="希少ネタから大人気ネタまで集結「豪華ネタフェア」開催"></head><body>
    <p>株式会社は『豪華ネタフェア』を全国の魚べい、元気寿司で開催いたします。</p>
    <p>■開催期間 2026年8月4日(火)～なくなり次第終了</p>
    <p>■対象店舗 全国の魚べい、元気寿司</p>
    <h3>すけそう鱈／2貫100円（税込110円）</h3>
    <h3>のどぐろ／1貫180円（税込198円）</h3>
  </body></html>`;
  const uobei = parseRelease(uobeiHtml, 'uobei', SOURCES.uobei.verifiedCurrentUrl, '2026-08-25');
  assert.equal(uobei.fairName, '豪華ネタフェア');
  assert.deepEqual(uobei.items.map(item => [item.name, item.price]), [['すけそう鱈', 110], ['のどぐろ', 198]]);

  const kappaHtml = `<!doctype html><html><head><meta property="og:title" content="「かっぱの百十円満点祭り」開催！"></head><body>
    <p>かっぱ寿司は「かっぱの百十円満点祭り」をかっぱ寿司全店にて開催いたします。</p>
    <p>販売期間：2026年8月20日（木）～9月2日（水）予定</p>
    <h3>厳選びん長まぐろ　二貫100円（税込110円）</h3>
  </body></html>`;
  const kappa = parseRelease(kappaHtml, 'kappasushi', SOURCES.kappasushi.verifiedCurrentUrl, '2026-08-25');
  assert.equal(kappa.fairName, 'かっぱの百十円満点祭り');
  assert.equal(kappa.items[0].price, 110);

  const cleaned = cleanKuraItems({ items:[
    { name:'うなぎ(一貫)', price:110 },
    { name:'・対象商品：「うなぎ（一貫）」', price:110 },
  ]});
  assert.equal(cleaned.items.length, 1);

  const uobeiReleaseUrls = discoverReleaseUrls(`
    <a href="/main/html/rd/p/000000240.000020954.html">old</a>
    <a href="/main/html/rd/p/000000246.000020954.html">latest</a>
    <a href="/main/html/rd/p/000000243.000020954.html">middle</a>
  `, SOURCES.uobei, 'https://prtimes.jp/main/html/searchrlp/company_id/20954');
  assert.match(uobeiReleaseUrls[0], /000000253\.000020954\.html$/);

  const feedUrls = discoverReleaseUrls(`<rdf:RDF><item><link>https://prtimes.jp/main/html/rd/p/000000248.000020954.html</link></item><item><link>https://prtimes.jp/main/html/rd/p/000000999.000018731.html</link></item></rdf:RDF>`, SOURCES.uobei, 'https://prtimes.jp/companyrdf.php?company_id=20954');
  assert.match(feedUrls[0], /000000253\.000020954\.html$/);
  assert.match(feedUrls[1], /000000248\.000020954\.html$/);
  assert.equal(feedUrls.length, 2, 'Company RSS discovery must reject another publisher');
  const dekaHtml = uobeiHtml.replaceAll('豪華ネタフェア', 'でかネタ祭')
    .replace('2026年8月4日', '2026年10月9日')
    .replace('すけそう鱈／2貫100円（税込110円）', '一本穴子／1皿480円（税込528円）');
  const deka = parseRelease(dekaHtml, 'uobei', feedUrls[0], '2026-10-14');
  assert.equal(deka.fairName, 'でかネタ祭');
  assert.deepEqual([deka.items[0].name, deka.items[0].price], ['一本穴子', 528]);

  const shown='https://prcdn.freetls.fastly.net/release_image/20954/253/photo.jpg';
  const other='https://prcdn.freetls.fastly.net/release_image/20954/246/old.jpg';
  const currentUrl=SOURCES.uobei.verifiedCurrentUrl;
  assert.equal(pickUobeiPressImage('<meta property="og:image" content="'+shown+'">',currentUrl),shown);
  assert.equal(pickUobeiPressImage('<meta property="og:image" content="'+other+'">',currentUrl),null);
  assert.equal(isActive({startDate:'2026-08-25',endDate:null},'2026-12-22'),false);
  const takeout=parseUobeiTakeout('<h1>年末限定「冬の特別セット」テイクアウト</h1><p>全国の魚べい</p><p>販売期間</p><p>2026年12月28日（月）～2027年1月3日（日）</p>',UOBEI_TAKEOUT,'2026-12-22');
  assert.equal(takeout?.startDate,'2026-12-28');
  assert.equal(takeout?.campaignPhase,'upcoming');
  console.log('National release fix self-tests passed.');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  if (process.argv.includes('--self-test')) runSelfTests();
  else await main();
}

