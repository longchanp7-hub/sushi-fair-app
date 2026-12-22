import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {discoverIndex,entryExclusion,releaseNeedsConfirmation,parseDetail} from './campaign-catalog.mjs';
import {validateCatalog,validateConcurrentCampaigns} from './verify-campaign-publication.mjs';
const date='2026-09-07';
const url='https://prtimes.jp/main/html/rd/p/000001212.000018731.html';
const record={id:'kappasushi-toro',fairName:'トロの日',sourceUrl:url,startDate:'2026-09-16',endDate:'2026-09-16',category:'fair',items:[{name:'大とろ尽くし包み',price:390,priceType:'from',sourceUrl:url}],itemStatus:'parsed'};
const proof=(rows)=>({state:'complete',attemptedAt:'2026-09-07T00:00:00Z',indices:[{status:'ok'}],expectedUrls:rows.map(x=>x.sourceUrl),expectedIds:rows.map(x=>x.id),failures:[]});
const dataset=()=>({updatedAt:'2026-09-07T00:00:00Z',chains:[{chain:'kappasushi',fairName:'秋のおすすめ',status:'ok',representativeImageUrl:'https://www.kappasushi.jp/0917_BNR_korea.jpg',representativeImageProduct:'かっぱの韓国旨辛祭り開催！',items:[{name:'現在の大とろ',price:340},{name:'かっぱの韓国旨辛祭り開催！',price:null},{name:'かっぱのお月見祭り かっぱのお月見祭り',price:null}],campaignCatalog:[structuredClone(record)],campaignCoverage:proof([record])},{chain:'tokubei',group:'local_tokai',fairName:'秋の味覚祭り',status:'ok',items:[],campaignCatalog:[],campaignCoverage:proof([])}]});
test('RDF takes one timestamp instead of concatenating dc:date and date',()=>{const rss=`<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"><item rdf:about="${url}"><title>9月16日限定 トロの日</title><link>${url}</link><dc:date>2026-09-02T11:00:00+09:00</dc:date><date>2026-09-02</date></item></rdf:RDF>`;const links=discoverIndex(rss,'https://prtimes.jp/companyrdf.php?company_id=18731','kappasushi');assert.equal(links.length,1);assert.equal(links[0].publishedAt,'2026-09-02T11:00:00+09:00');assert.equal(links[0].endDate,'2026-09-16');});
test('archive scope does not use publication time as sale start or hide an explicitly current long campaign',()=>{const e={fairName:'フェア',sourceUrl:url,publishedAt:'2025-01-01T00:00:00Z',endDate:null};assert.equal(entryExclusion(e,[],date),'feed_older_than_90_days');assert.equal(entryExclusion({...e,endDate:'2026-12-31'},[],date),null);assert.equal(entryExclusion({...e,fromOfficialList:true},[],date),null);});
test('old open-ended release is unconfirmed, not assumed active forever or declared ended',()=>{const e={sourceUrl:url,publishedAt:'2026-07-10T00:00:00Z',fairName:'トロの日',indexText:'2026年7月16日から'};const range={startDate:'2026-07-16',endDate:null};assert.equal(releaseNeedsConfirmation(e,range,date),true);const r=parseDetail('<article><h1>かっぱ寿司 トロの日</h1><p>2026年7月16日から</p></article>',e,'kappasushi',date);assert.equal(r.excludedReason,'current_status_unconfirmed');});
test('future announcement and explicit ongoing period survive old publication dates',()=>{const e={sourceUrl:url,publishedAt:'2026-01-01T00:00:00Z'};assert.equal(releaseNeedsConfirmation(e,{startDate:'2026-09-16',endDate:null},date),false);assert.equal(releaseNeedsConfirmation(e,{startDate:'2026-01-01',endDate:'2026-12-31'},date),false);});
test('full year in a campaign title is not removed with the entire campaign name',()=>{const r=parseDetail('<article><h1>2026年9月16日限定 かっぱ寿司 トロの日</h1></article>',{sourceUrl:url,fairName:'トロの日',indexText:''},'kappasushi',date);assert.equal(r.fairName,'トロの日');assert.equal(r.startDate,'2026-09-16');});
test('different current banners sharing menu2 remain distinct announcements',()=>{const links=discoverIndex('<a href="/menu2#cat_menu"><img alt="秋のフェア">2026.9.3〜9.16</a><a href="/menu2#cat_menu"><img alt="秋のおすすめ">2026.9.3〜</a>','https://www.kappasushi.jp/campaign_list/','kappasushi');assert.equal(links.length,2);assert.notEqual(links[0].identity,links[1].identity);const rows=links.map(e=>parseDetail('<main>かっぱ寿司 すべてのメニュー<p>他フェアの寿司 税込110円</p></main>',e,'kappasushi',date));assert.equal(rows[0].items.length,0);assert.notEqual(rows[0].id,rows[1].id);});
test('four one-day products keep tax-inclusive prices and price floors',()=>{const html='<article><h1>かっぱ寿司 トロの日</h1><p>販売日：2026年9月16日（水）限定</p><p>店内飲食限定</p><p>店内切付 ほおばる贅沢！大とろ尽くし包み いくらのせ<br>一貫355円（税込390円）～</p><p>贅沢大とろ小丼～生・焦がし醤油炙り・とろぶつ～<br>900円（税込990円）</p><p>店内切付 大とろ<br>一貫173円（税込190円）～</p><p>店内切付/直火炙り 大とろ塩炙り 柚子のせ<br>一貫173円（税込190円）～</p></article>';const r=parseDetail(html,{sourceUrl:url,fairName:'トロの日',indexText:'',indexUrl:'https://prtimes.jp/companyrdf.php?company_id=18731'},'kappasushi',date);assert.deepEqual(r.items.map(x=>x.price),[390,990,190,190]);assert.deepEqual(r.items.map(x=>x.priceType),['from','listed','from','from']);assert.match(r.scopeNote,/店内飲食限定/);});
test('dated Tokubei food-service notice is retained without generic campaign wording',()=>{const sourceUrl='https://www.nigirinotokubei.com/info/11349';const entry={sourceUrl,fairName:'10/14～10/28は全品《謹製 赤しゃり》で提供',indexText:'10/14～10/28は全品《謹製 赤しゃり》で提供',indexUrl:'https://www.nigirinotokubei.com/info/',startDate:'2026-10-14',endDate:'2026-10-28'};const html='<main><h1>10/14～10/28は全品《謹製 赤しゃり》で提供</h1><p>2026年10月14日～10月28日、全品を謹製 赤しゃりで提供します。</p></main>';const r=parseDetail(html,entry,'tokubei','2026-09-17');assert.equal(r.excludedReason,undefined);assert.equal(r.startDate,'2026-10-14');assert.equal(r.endDate,'2026-10-28');assert.equal(r.itemStatus,'unavailable');});
test('final verifier rejects downstream price corruption and missing distinct announcements',()=>{const d=dataset();assert.ok(validateCatalog(d));d.chains[0].campaignCatalog[0].items[0].price=-1;assert.throws(()=>validateCatalog(d),/price/);const d2=dataset();d2.chains[0].campaignCatalog=[];assert.throws(()=>validateCatalog(d2),/announcement missing/);});
test('Kappa Nagano source remains eligible through phase two and distinct dates survive extraction',()=>{
  const nagano='https://prtimes.jp/main/html/rd/p/000001226.000018731.html';
  const entry={sourceUrl:nagano,publishedAt:'2026-09-26T01:30:00Z',fairName:'長野市フェア',indexText:'第1弾 2026年10月1日～10月21日',startDate:'2026-10-01',endDate:'2026-10-21'};
  assert.equal(entryExclusion(entry,[],'2026-10-22'),null);
  assert.equal(entryExclusion(entry,[],'2026-11-12'),'ended');
  const html='<article><h1>かっぱ寿司 長野市フェア</h1><p>かっぱ寿司は、長野市フェアを販売します。</p><p>第1弾 販売期間：2026年10月1日～10月21日</p><p>第2弾 販売期間：2026年10月22日～11月11日</p><p>ふじりんごソース 55円（税込60円）</p></article>';
  const parsed=parseDetail(html,entry,'kappasushi','2026-10-22');
  assert.equal(parsed.excludedReason,undefined);
  assert.equal(parsed.startDate,'2026-10-01');
  assert.equal(parsed.endDate,'2026-11-11');
});

test('all source failures must not be relabeled complete',()=>{const d=dataset();d.chains[0].campaignCoverage.indices[0].status='failed';assert.throws(()=>validateCatalog(d),/source failure/);});
test('concurrent Sushiro and upcoming Kura campaigns are required and rendered',()=>{const sUrl='https://www.akindo-sushiro.co.jp/campaign/detail.php?id=4533',kUrl='https://www.kurasushi.co.jp/author/008568.html';const d={chains:[{chain:'sushiro',campaigns:[{id:'sushiro-4533',fairName:'さんまを楽しむ スシローの秋',sourceUrl:sUrl,startDate:null,endDate:null,campaignPhase:'active',category:'fair',items:[{name:'国産 さんま',price:180,priceType:'from',sourceUrl:sUrl}],itemStatus:'parsed'}]},{chain:'kurasushi',campaigns:[{id:'kurasushi-008568',fairName:'濃厚うにといくらフェア',sourceUrl:kUrl,startDate:'2026-09-18',endDate:'2026-10-01',campaignPhase:'upcoming',category:'fair',items:[{name:'濃厚うに(一貫)',price:230,priceType:'listed',startDate:'2026-09-18',endDate:'2026-09-27',sourceUrl:kUrl}],itemStatus:'parsed'}]}]};const result=validateConcurrentCampaigns(d,date);assert.equal(result.sushiro.visible,1);assert.equal(result.kurasushi.visible,1);assert.equal(validateConcurrentCampaigns(d,'2026-10-02').kurasushi.visible,0);d.chains[1].campaigns[0].items[0].price=-1;assert.throws(()=>validateConcurrentCampaigns(d,date),/price/);});
test('real national.js renders announced campaigns, keeps cards on HTTP failure and rolls the day correctly',async()=>{
 const dom=new Map(),listeners=new Map(),timers=[];
 const node=id=>{if(!dom.has(id))dom.set(id,{innerHTML:'',textContent:'',disabled:false,classList:{toggle(){}},addEventListener:(event,fn)=>listeners.set(`${id}:${event}`,fn)});return dom.get(id);};
 let current='2026-09-15T03:00:00Z',failed=false;
 class Clock extends Date{constructor(...args){super(...(args.length?args:[current]));}static now(){return Date.parse(current);}}
 const document={hidden:false,querySelector:node,querySelectorAll:()=>[],addEventListener:(event,fn)=>listeners.set(`document:${event}`,fn)};
 const context=vm.createContext({document,console,Date:Clock,Intl,URL,setInterval:fn=>{timers.push(fn);return 1;},fetch:async()=>({ok:!failed,status:failed?503:200,json:async()=>dataset()})});
 const national=new vm.SourceTextModule(await fs.readFile(new URL('../app/national.js',import.meta.url),'utf8'),{context});
 const catalog=new vm.SourceTextModule(await fs.readFile(new URL('../app/campaign-catalog.js',import.meta.url),'utf8'),{context});
 const region=new vm.SyntheticModule(['initRegionSelector','resolveChainContext'],function(){this.setExport('initRegionSelector',async()=>({prefecture:'愛知県',city:'豊橋市'}));this.setExport('resolveChainContext',()=>({availableInSelectedArea:true,storeVerified:false,verified:false,label:'公式確認',note:''}));},{context});
 await national.link(specifier=>specifier.includes('campaign-catalog')?catalog:region);await national.evaluate();
 const quickChains=()=>Array.from(node('#chainQuickNav').innerHTML.matchAll(/data-chain-jump="([^"]+)"/g),m=>m[1]);
 assert.deepEqual(quickChains(),['kappasushi','tokubei']);
 const quickMarkup=node('#chainQuickNav').innerHTML;
 assert.doesNotMatch(quickMarkup,/quick-chain-mark|<svg/);
 assert.match(quickMarkup,/quick-chain-photo[\s\S]*0917_BNR_korea\.jpg/);
 assert.doesNotMatch(quickMarkup.match(/data-chain-jump="tokubei"[\s\S]*?<\/button>/)?.[0],/quick-chain-photo/);
 assert.doesNotMatch(node('#chainCards').innerHTML,/fair-heading-mark|<svg/);
 assert.match(node('#chainCards').innerHTML,/id="card-kappasushi"[\s\S]*id="card-tokubei"/);
 listeners.get('#filters:click')({target:{closest:()=>({dataset:{chain:'tokubei'}})}});
 assert.deepEqual(quickChains(),['kappasushi','tokubei']);
 assert.match(node('#chainCards').innerHTML,/id="card-tokubei"/);
 assert.doesNotMatch(node('#chainCards').innerHTML,/id="card-kappasushi"/);
 listeners.get('#filters:click')({target:{closest:()=>({dataset:{chain:'all'}})}});
 assert.match(node('#chainCards').innerHTML,/近日開始/);assert.match(node('#chainCards').innerHTML,/390円〜/);assert.match(node('#chainCards').innerHTML,/340円/);
 const html=node('#chainCards').innerHTML,productList=html.match(/<ul class="items">[\s\S]*?<\/ul>/)?.[0];assert.doesNotMatch(productList,/韓国旨辛祭り|お月見祭り/);assert.match(html,/1品/);
 const photo=html.match(/<figure class="fair-photo">[\s\S]*?<\/figure>/)?.[0];assert.match(photo,/フェア情報/);assert.match(photo,/韓国旨辛祭り/);assert.doesNotMatch(photo,/現在の大とろ|340円|代表メニュー/);
 failed=true;await listeners.get('#refreshBtn:click')();assert.match(node('#chainCards').innerHTML,/トロの日/);assert.match(node('#updatedAt').textContent,/更新失敗/);
 current='2026-09-16T03:00:00Z';timers[0]();assert.doesNotMatch(node('#chainCards').innerHTML,/近日開始/);assert.match(node('#chainCards').innerHTML,/当日限定/);
 current='2026-09-17T03:00:00Z';timers[0]();assert.doesNotMatch(node('#chainCards').innerHTML,/トロの日/);assert.match(node('#chainCards').innerHTML,/340円/);
});


test('Kappa campaign banners are not counted as products, while real products survive',async()=>{
 const {isCampaignAnnouncement,campaignBannerTitle}=await import('../app/campaign-catalog.js');
 for(const name of ['かっぱの韓国旨辛祭り開催！','かっぱのお月見祭り かっぱのお月見祭り'])assert.equal(isCampaignAnnouncement('kappasushi',{name,price:null}),true);
 for(const item of [{name:'北海道産さんま',price:null},{name:'月見牛肉いなり',price:190},{name:'韓国フェアプレート',price:590}])assert.equal(isCampaignAnnouncement('kappasushi',item),false);
 assert.equal(isCampaignAnnouncement('sushiro',{name:'限定フェア',price:null}),false);
 assert.equal(campaignBannerTitle('かっぱのお月見祭り','かっぱのお月見祭り'),'かっぱのお月見祭り');
 assert.equal(campaignBannerTitle('  ','韓国旨辛祭り'),'韓国旨辛祭り');
 assert.equal(campaignBannerTitle('2026.9.17〜10.1','韓国旨辛祭り'),'2026.9.17〜10.1 韓国旨辛祭り');
});
