import assert from 'node:assert/strict';
import { campaignPhase, canonicalCampaignUrl, catalogToday, renderCampaignCatalog } from '../app/campaign-catalog.js';

const OFFICIAL = 'https://www.nigirinotokubei.com/info/11527';
const RESERVATION = '2026-12-01';
const EARLY_IN_STORE = '2027-01-01';
const IN_STORE = '2027-01-03';
const ONLINE_PICKUP = '2027-01-03';
const NAME = '2027新春福袋';
const EARLY_STORES = [
  'イオンモール東浦店', 'イオンモール長久手店', 'イオンモール熱田店', 'イオンタウン千種店',
  'イオンモール京都桂川店', 'イオンモール茨木店', 'イオンモール堺鉄砲町店',
];
const EXCLUDED_STORES = ['天王店', '桑名店', '稲沢店'];

const NOTE = [
  '予約受付は2026年12月1日から。店頭販売は原則2027年1月3日から。',
  `にぎりの徳兵衛の${EARLY_STORES.join('、')}は1月1日から店頭販売。`,
  'ネット予約分のお受け取りは1月3日以降。',
  `にぎりの徳兵衛・海鮮アトムが対象（徳兵衛の${EXCLUDED_STORES.join('、')}は対象外）。数量限定、店舗の在庫は公式でご確認ください。`,
].join(' ');

// Apply only to the exact edition announced in the linked official release.
// The main startDate follows the general in-store sale, not the reservation window.
export function correctTokubeiFukubukuro(data, today = catalogToday()) {
  const chain = data.chains?.find(row => row.chain === 'tokubei');
  if (!chain || !Array.isArray(chain.campaignCatalog)) return 0;
  let corrected = 0;
  for (const campaign of chain.campaignCatalog) {
    if (canonicalCampaignUrl(campaign.sourceUrl) !== OFFICIAL) continue;
    const oldItems = Array.isArray(campaign.items) ? campaign.items : [];
    const realItem = oldItems.find(i => i?.name?.normalize('NFKC').trim() === NAME);
    const item = {
      ...realItem, name: NAME, price: 3500, priceType: 'listed', startDate: IN_STORE, endDate: null,
      sourceUrl: OFFICIAL, saleStatus: campaignPhase({ startDate: IN_STORE }, today), scrapeStatus: 'ok',
    };
    const originalIndex = realItem ? oldItems.indexOf(realItem) : -1;
    const items = oldItems.flatMap((i, index) => {
      const label = i?.name?.normalize('NFKC').trim();
      if (index === originalIndex) return [item];
      if (label === NAME && i.price === 3500) return [];
      if (label === '福袋内容' && i.price === 3500) return [];
      return [i];
    });
    if (!realItem) items.unshift(item);

    Object.assign(campaign, {
      fairName: NAME,
      sourceUrl: OFFICIAL,
      category: 'preorder',
      startDate: IN_STORE,
      endDate: null,
      campaignPhase: campaignPhase({ startDate: IN_STORE }, today),
      reservationStartDate: RESERVATION,
      inStoreStartDate: IN_STORE,
      earlyInStoreStartDate: EARLY_IN_STORE,
      earlyInStoreLocations: [...EARLY_STORES],
      onlinePickupStartDate: ONLINE_PICKUP,
      excludedStores: [...EXCLUDED_STORES],
      scopeNote: NOTE,
      items,
      itemStatus: 'parsed',
      metadataStatus: 'parsed',
    });
    corrected += 1;
  }
  return corrected;
}

export function testTokubeiFukubukuro() {
  const product = {name:NAME,price:3500,startDate:'2026-01-01',saleStatus:'active'};
  const summary = {name:'福袋内容',price:3500,startDate:'2026-01-01'};
  const distinct = {name:'別の掲載商品',price:500};
  const old = {id:'prior-bag',sourceUrl:'https://www.nigirinotokubei.com/info/999',startDate:'2026-01-01'};
  const unrelatedRelease = {id:'other', sourceUrl:OFFICIAL, startDate:'2026-01-01'};
  const target = {id:'tokubei-0c305394c6ba9483673a',sourceUrl:`${OFFICIAL}/?utm_source=test#top`,items:[product,summary,distinct],startDate:'2026-01-01',endDate:null};
  const chain = {chain:'tokubei',campaignCatalog:[target,old],campaignCoverage:{state:'complete'}};
  const data = {chains:[chain,{chain:'totomaru',campaignCatalog:[unrelatedRelease]}]};

  assert.equal(correctTokubeiFukubukuro(data,'2026-12-07'),1);
  assert.equal(target.startDate,IN_STORE);
  assert.equal(target.endDate,null);
  assert.equal(target.campaignPhase,'upcoming');
  assert.equal(target.items.length,2);
  assert.equal(target.items[0].price,3500);
  assert.equal(target.items[0].startDate,IN_STORE);
  assert.equal(target.items[1],distinct);
  assert.equal(target.reservationStartDate,RESERVATION);
  assert.equal(target.earlyInStoreStartDate,EARLY_IN_STORE);
  assert.equal(target.earlyInStoreLocations.length,7);
  assert.equal(target.onlinePickupStartDate,ONLINE_PICKUP);
  assert.equal(old.startDate,'2026-01-01');
  assert.equal(unrelatedRelease.startDate,'2026-01-01');

  const december = renderCampaignCatalog(chain,'2026-12-07');
  assert.match(december,/予約開始済み[^<]*店頭販売 2027-01-03/);
  assert.match(december,/予約受付は2026年12月1日/);
  assert.match(december,/イオンモール堺鉄砲町店は1月1日/);
  assert.doesNotMatch(december,/福袋内容/);
  assert.equal((december.match(/3,500円/g)||[]).length,1);
  assert.match(renderCampaignCatalog(chain,'2027-01-01'),/一部店舗で販売開始[^<]*2027-01-01/);
  assert.match(renderCampaignCatalog(chain,'2027-01-03'),/店頭販売開始済み[^<]*2027-01-03/);

  const once = structuredClone(data);
  correctTokubeiFukubukuro(data,'2026-12-07');
  assert.deepEqual(data,once);

  // The official price is captured even if the parser returned a partial row.
  const partial = {chains:[{chain:'tokubei',campaignCatalog:[{sourceUrl:OFFICIAL,items:[summary]}]}]};
  correctTokubeiFukubukuro(partial,'2026-12-07');
  assert.deepEqual(partial.chains[0].campaignCatalog[0].items.map(i=>[i.name,i.price]),[[NAME,3500]]);
}

