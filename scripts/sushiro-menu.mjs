import * as cheerio from 'cheerio';

const days = (a,b) => (Date.parse(a+'T00:00:00Z')-Date.parse(b+'T00:00:00Z'))/86400000;
export const sushiroToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
const clean = v => String(v||'').replace(/\s+/g,' ').trim();
const iso = (year,month,day,weekday) => {
  const value = `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
  const d = new Date(value+'T00:00:00Z');
  return Number.isFinite(+d)&&d.toISOString().slice(0,10)===value&&(!weekday||'日月火水木金土'[d.getUTCDay()]===weekday)?value:null;
};

// Official store annotations omit the year. Resolve only a unique nearby
// period, using a supplied weekday as a check, never the collection year alone.
// A sellout-only date is a start, not an inferred end.
export function parseSushiroPeriod(annotation,today=sushiroToday()) {
  const text=clean(annotation).normalize('NFKC');
  const m=text.match(/^\[\s*(\d{1,2})\/(\d{1,2})(?:\(([日月火水木金土])(?:・祝|祝)?\))?\s*[~〜～]\s*(?:(\d{1,2})\/(\d{1,2})(?:\(([日月火水木金土])(?:・祝|祝)?\))?)?/);
  if(!m)return null;
  const tail=text.slice(m[0].length);
  const sellout=/完売次第終了|なくなり次第終了/.test(tail);
  if(!m[4]&&(!sellout||/^\s*\d+\//.test(tail)))return null;
  const year=Number(today.slice(0,4));
  const candidates=[];
  for(const y of [year-1,year,year+1]){
    const startDate=iso(y,+m[1],+m[2],m[3]);
    const endDate=m[4]?iso(+m[4]<+m[1]?y+1:y,+m[4],+m[5],m[6]):null;
    if(!startDate||(m[4]&&!endDate)||endDate&&endDate<startDate)continue;
    // Only admit currently plausible dates from a currently listed store card.
    if(days(startDate,today)>14||days(today,endDate||startDate)>(endDate?45:180))continue;
    if(endDate&&days(endDate,startDate)>366)continue;
    candidates.push({startDate,endDate,selloutLimited:sellout});
  }
  return candidates.length===1?candidates[0]:null;
}

export function isSushiroMenuUrl(value) {
  try {
    const u=new URL(value);
    return u.protocol==='https:'&&u.hostname==='www.akindo-sushiro.co.jp'&&u.pathname==='/menu/menu_detail/'&&/^\d+$/.test(u.searchParams.get('s_id')||'');
  }catch{return false;}
}

// Exact product card: never climb into adjacent products to get a price/date.
export function parseSushiroStoreMenu(html,url,today=sushiroToday()) {
  if(!isSushiroMenuUrl(url))return [];
  const $=cheerio.load(html),rows=[];
  $('.menu-item[data-target], .modal-container .menu-item[id^="menu-item-"]').each((_,element)=>{
    const card=$(element),name=clean(card.children('.menu-item__name').text());
    const img=card.children('img.menu-item__img').first();
    if(!name||clean(img.attr('alt'))!==name||/ポムポムプリン/.test(name))return;
    const priceText=clean(card.children('.menu-item__price').text()).normalize('NFKC');
    const m=priceText.match(/^([\d,]+)円\s*\(税込\)$/);
    const price=m?Number(m[1].replaceAll(',','')):null;
    if(!Number.isFinite(price)||price<=0||price>5000)return;
    const annotation=clean(card.children('.menu-item__annotation').text());
    const period=parseSushiroPeriod(annotation,today);
    if(!period)return;
    const quantity=annotation.normalize('NFKC').match(/販売予定総数\s*([\d,]+)\s*万食/);
    let imageUrl=null;
    try {const u=new URL(img.attr('src'),url);if(u.protocol==='https:'&&u.hostname==='cmsimage.akindo-sushiro.co.jp'&&u.pathname.startsWith('/menu/'))imageUrl=u.href;}catch{}
    rows.push({
      name,price,priceType:'listed',priceScope:'reference_store',
      ...period,
      sourceUrl:url,imageUrl,
      saleStatus:period.endDate&&period.endDate<today?'ended':period.startDate>today?'upcoming':'active',
      scrapeStatus:'ok',
      ...(quantity?{plannedQuantityMan:Number(quantity[1].replaceAll(',',''))}:{}),
      availabilityNote:[period.selloutLimited?'予定数量が完売次第終了。':'',/お持ち帰り対象外/.test(annotation)?'持ち帰り対象外。':/お持ち帰りは当日予約のみ/.test(annotation)?'持ち帰りは当日予約のみ。':'','店舗・時間帯ごとの在庫は未確認。'].filter(Boolean).join(''),
    });
  });
  return [...new Map(rows.map(row=>[`${row.name}|${row.price}`,row])).values()].slice(0,40);
}
