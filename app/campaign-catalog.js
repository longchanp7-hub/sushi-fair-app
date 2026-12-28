// Shared pure model: recompute phases at rendering time, including the JST date boundary.
export const CATALOG_VERSION = 3;
// Legacy Kappa snapshots used campaign banners as product rows. Do not guess
// prices or discard genuine unpriced products: only reject announcement titles.
export function isCampaignAnnouncement(chain, item) {
  if (chain !== 'kappasushi') return false;
  if (item?.kind === 'campaign') return true;
  if (item?.price != null) return false;
  const name = String(item?.name || '').replace(/\s+/g, ' ').trim();
  return /(?:祭り|フェア|キャンペーン)(?:開催(?:中|決定)?)?[!！。\s]*$/.test(name);
}
export function campaignBannerTitle(text, alt = '') {
  const title = String(text || '').replace(/\s+/g, ' ').trim();
  const imageTitle = String(alt || '').replace(/\s+/g, ' ').trim();
  if (!title || !imageTitle || title.includes(imageTitle)) return title || imageTitle;
  if (imageTitle.includes(title)) return imageTitle;
  return `${title} ${imageTitle}`;
}
export const catalogToday = (date = new Date()) => new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
export function campaignPhase(c, today = catalogToday()) {
  if (c.endDate && c.endDate < today) return 'ended';
  if (c.startDate && c.startDate > today) return 'upcoming';
  return c.startDate ? 'active' : 'unknown';
}
function displayPhase(c, today = catalogToday()) {
  const dated=campaignPhase(c,today);
  if(dated!=='unknown')return dated;
  return ['active','upcoming','ended'].includes(c?.campaignPhase)?c.campaignPhase:'unknown';
}
export function canonicalCampaignUrl(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:') return null;
    u.hash = '';
    for (const key of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/i.test(key)) u.searchParams.delete(key);
    return u.href.replace(/\/$/, '');
  } catch { return null; }
}
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const TYPES = {fair:'フェア',set:'期間限定セット',dessert:'スイーツ',lunch:'平日ランチ',takeout:'持ち帰り',benefit:'優待',preorder:'予約商品',store_limited:'店舗限定',other:'キャンペーン'};
// Classify titles rather than an entire article: a legitimate food announcement
// can have ordinary app/points boilerplate in its footer.
export function isNonFoodCampaignTitle(value) {
  const t=String(value??'').normalize('NFKC').replace(/\s+/g,' ').trim();
  if(/営業時間|外部予約サイト|プラチナ優待カード|商品券取り扱い|商品券\s*\)|呼出し?通知|呼び出し通知|パスワード|ポイント寄付|来店ポイント|ポイント[0-9]+倍/.test(t))return true;
  if(/おかしすくい|お菓子すくい|カプセルトイ|こども向けイベント|キッズイベント|スタンプラリー/.test(t))return true;
  // Goods-only character giveaways are not equivalent to food collaborations.
  if(/(?:巾着|ぬいぐるみ|キーホルダー|アクリル(?:スタンド|チャーム)|ノベルティ|オリジナルグッズ|ステッカー).{0,35}(?:プレゼント|配布|抽選)|(?:プレゼント|配布|抽選).{0,35}(?:巾着|ぬいぐるみ|キーホルダー|ノベルティ|オリジナルグッズ|ステッカー)/.test(t)
     && !/限定メニュー|(?:寿司|料理|デザート).{0,12}(?:販売|提供)|期間限定商品/.test(t))return true;
  if(/コラボレーションが?決定|コラボが?決定/.test(t)
     && !/メニュー|期間限定販売|料理を提供/.test(t))return true;
  if(/(?:ポイント.{0,40}(?:還元|当たる|もらえる|プレゼント|獲得)|(?:還元|プレゼント|獲得).{0,25}ポイント|(?:楽天カード|PayPay).{0,40}(?:抽選|スタンプ|ポイント))/.test(t))return true;
  return /アプリ.*(?:機能|アップデート|利用方法|不具合|メンテナンス|移行|入会|会員登録)/.test(t)
    && !/期間限定販売|販売開始|限定メニュー|寿司.{0,8}セット/.test(t);
}
const days=(a,b)=>(Date.parse(a+'T00:00:00Z')-Date.parse(b+'T00:00:00Z'))/86400000;
export function campaignReviewExpired(c,today=catalogToday()) {
  if(c.endDate)return false; // Explicit official ends are authoritative.
  const since=c.startDate||c.firstObservedOn;
  const verified=String(c.lastConfirmedAt||'').slice(0,10);
  // Verified open-ended archive entries are not evergreen. An official
  // seasonal end hint can authorize a shorter window, never a made-up end.
  if(c.reviewUntil && c.reviewUntil<today)return true;
  if(since&&days(today,since)>60)return true;
  return Boolean(verified&&days(today,verified)>7);
}
function campaignTitleKey(c) {
  return String(c.fairName||'').normalize('NFKC').replace(/[\s!！。『』「」]/g,'').replace(/^予告/,'');
}
export function distinctCampaigns(rows) {
  const out=[];
  for(const c of rows){
    const previous=out.findIndex(o=>(c.id&&o.id===c.id)||
      (campaignTitleKey(o)===campaignTitleKey(c)&&String(o.startDate||'')===String(c.startDate||'')&&String(o.endDate||'')===String(c.endDate||'')));
    if(previous<0)out.push(c);
    else if((c.items?.length||0)>(out[previous].items?.length||0))out[previous]=c;
  }
  return out;
}
function eligiblePublic(c,today){
  return c.kind!=='recurrence_summary'&&c.kind!=='monthly_benefit'&&c.kind!=='coupon_redemption'&&c.category!=='benefit'
    && !isNonFoodCampaignTitle(c.fairName)&&displayPhase(c,today)!=='ended'&&!campaignReviewExpired(c,today);
}
function byPriority(today){
  return (a,b)=>{
    const bucket=c=>/福袋/.test(c.fairName)?3:displayPhase(c,today)==='active'?0:displayPhase(c,today)==='upcoming'?1:2;
    return bucket(a)-bucket(b) ||
      (bucket(a)===1?String(a.startDate||'').localeCompare(String(b.startDate||'')):String(b.startDate||'').localeCompare(String(a.startDate||''))) ||
      String(a.id||a.fairName).localeCompare(String(b.id||b.fairName));
  };
}
export function visibleCampaigns(chain, today = catalogToday()) {
  return distinctCampaigns((chain.campaignCatalog || []).filter(c=>eligiblePublic(c,today))).sort(byPriority(today));
}
export function visibleConcurrentCampaigns(chain, today = catalogToday()) {
  if(Array.isArray(chain.campaignCatalog))return [];
  return distinctCampaigns((chain.campaigns || []).filter(c=>eligiblePublic(c,today))).sort(byPriority(today));
}
function renderCard(c,today,attribute='data-campaign-id') {
  const phase=displayPhase(c,today);
  let label=phase==='upcoming'?'開始予定':phase==='active'?'開催中':'期間要確認';
  let dates=c.startDate ? `${c.startDate}${c.endDate&&c.endDate!==c.startDate?` 〜 ${c.endDate}`:c.endDate?'（当日限定）':' 〜 終了日未確認'}` : c.endDate?`${c.endDate}まで（開始日未確認）`:'販売・実施期間は公式で確認';
  if(c.category==='preorder' && c.reservationStartDate && c.inStoreStartDate){
    const early=c.earlyInStoreStartDate||c.inStoreStartDate;
    label=today<c.reservationStartDate?'予約開始予定':today<early?'予約開始済み':today<c.inStoreStartDate?'一部店舗で販売開始':'店頭販売開始済み';
    dates=`予約開始 ${c.reservationStartDate} / 店頭販売 ${c.inStoreStartDate}から${early<c.inStoreStartDate?`（一部 ${early}から）`:''}`;
  }
  const products=(c.items||[]).filter(i=>i?.saleStatus!=='ended'&&campaignPhase(i,today)!=='ended');
  const itemList=products.length ? `<ul>${products.map(i=>`<li>${esc(i.name)} <strong>${i.price!=null?`${Number(i.price).toLocaleString('ja-JP')}円${i.priceType==='from'?'〜':''}`:'価格は公式で確認'}</strong></li>`).join('')}</ul>` : '';
  const url=canonicalCampaignUrl(c.sourceUrl);
  const id=esc(c.id||`${c.fairName}|${c.sourceUrl||''}`);
  return `<details class="catalog-campaign" ${attribute}="${id}"><summary><strong>${esc(c.fairName)}</strong><br><small>${esc(label)} · ${esc(TYPES[c.category]||TYPES.other)} · ${esc(dates)}</small></summary><p>${esc(c.scopeNote||'対象店舗・利用条件は公式告知で確認してください。')}</p>${itemList}<p><small>${c.kind==='monthly_benefit'||c.kind==='coupon_redemption'?'優待の配布・利用条件です。商品ではありません。':c.itemEvidence==='official_product_panels_reference_store'?'公式の画像と代表店メニューで照合できた商品を掲載。':c.itemStatus==='parsed'?'公式本文から確認できた商品を掲載。画像内などの未取得商品がある場合があります。':'商品・価格の一覧は未取得です。0件＝商品なしではありません。'}</small></p>${c.retainedFromPrevious?'<p>前回確認情報を表示しています。</p>':''}${url?`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">この告知を公式で確認</a>`:''}</details>`;
}

// A headline fair can end before a separately dated food item in its release.
// Keep the headline ended; expose only that item's verified individual period.
export function visibleKuraContinuingProducts(chain,today=catalogToday()){
  if(chain.chain!=='kurasushi')return [];
  const key=item=>String(item?.name||'').normalize('NFKC').replace(/\s+/g,'').trim();
  const shown=new Set((chain.items||[]).filter(i=>i?.saleStatus!=='ended'&&campaignPhase(i,today)!=='ended').map(key));
  const rows=[];
  const campaigns=(chain.campaigns||[]).filter(c=>c.category==='fair'&&c.endDate&&c.endDate<today)
    .sort((a,b)=>String(b.startDate||'').localeCompare(String(a.startDate||'')));
  for(const c of campaigns){
    const source=canonicalCampaignUrl(c.sourceUrl);
    if(!/^https:\/\/www\.kurasushi\.co\.jp\/author\/\d+\.html$/.test(source||''))continue;
    for(const i of c.items||[]){
      const name=key(i);
      if(!name||shown.has(name)||i.saleStatus==='ended'||i.scrapeStatus!=='ok'||isNonFoodCampaignTitle(i.name)||
        !i.startDate||i.startDate>today||!i.endDate||i.endDate<today||canonicalCampaignUrl(i.sourceUrl)!==source||
        !Number.isFinite(i.price)||i.price<0)continue;
      shown.add(name);rows.push({...i,sourceUrl:source});
    }
  }
  return rows;
}
function renderKuraContinuingProducts(chain,today){
  const rows=visibleKuraContinuingProducts(chain,today);
  if(!rows.length)return '';
  return `<section class="campaign-catalog" aria-label="個別継続販売"><div class="catalog-campaign"><strong>個別の販売期間が続く商品</strong><ul>${rows.map(i=>`<li>${esc(i.name)} <strong>${Number(i.price).toLocaleString('ja-JP')}円${i.priceType==='from'?'〜':''}</strong><br><small>${esc(i.startDate)} 〜 ${esc(i.endDate)} · <a href="${esc(i.sourceUrl)}" target="_blank" rel="noopener noreferrer">公式告知</a></small></li>`).join('')}</ul><small>主フェアの開催期間とは別です。取扱い・在庫は公式でご確認ください。</small></div></section>`;
}
export function renderCampaignCatalog(chain, today = catalogToday()) {
  const continuation=renderKuraContinuingProducts(chain,today);
  const rows=visibleCampaigns(chain,today), concurrent=visibleConcurrentCampaigns(chain,today), coverage=chain.campaignCoverage;
  if(!coverage&&!Array.isArray(chain.campaignCatalog)&&!concurrent.length)return continuation;
  const partial=Array.isArray(chain.campaignCatalog)&&(coverage?.state!=='complete'||chain.recurringDayCoverage?.state==='partial');
  const list=rows.length?rows:concurrent;
  const upcoming=list.filter(c=>displayPhase(c,today)==='upcoming'&&!/福袋/.test(c.fairName));
  const active=list.filter(c=>displayPhase(c,today)==='active'&&!/福袋/.test(c.fairName));
  const lead=active[0]||upcoming[0];
  const warning=partial?'<p class="catalog-warning" role="status">公式情報の一部を取得できませんでした。</p>':'';
  if(!list.length)return continuation+`<section class="campaign-catalog" aria-label="公式フェア">${warning}<p class="catalog-empty">${partial?'追加フェアは未確認です。':'掲載条件に合う追加フェアはありません。'}</p></section>`;
  const countText=[active.length?`開催中 ${active.length}件`:'',upcoming.length?`近日開始 ${upcoming.length}件`:''].filter(Boolean).join('・');
  const dateText=lead?esc(lead.fairName):'';
  const unconfirmed=coverage?.unconfirmedUrls?.length||0;
  const attribute=rows.length?'data-campaign-id':'data-concurrent-campaign-id';
  return continuation+`<section class="campaign-catalog" aria-label="公式フェア">${warning}<details class="catalog-group"><summary><strong>関連フェア・販売情報 ${list.length}件</strong>${countText?`<small>${countText}</small>`:''}${dateText?`<span class="catalog-lead" title="${dateText}">${dateText}</span>`:''}</summary><div class="catalog-body">${list.map(c=>renderCard(c,today,attribute)).join('')}${unconfirmed?`<p><small>過去の告知 ${unconfirmed}件は現在の実施を未確認です。</small></p>`:''}<small>提供店舗・数量・在庫は公式をご確認ください。</small></div></details></section>`;
}
