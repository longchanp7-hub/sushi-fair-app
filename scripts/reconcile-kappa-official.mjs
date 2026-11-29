import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const ROOT=fileURLToPath(new URL('..',import.meta.url));
const FAIR=path.join(ROOT,'app/data/fairs.json');
const UNI_URL='https://prtimes.jp/main/html/rd/p/000001227.000018731.html';
const NAGANO_URL='https://prtimes.jp/main/html/rd/p/000001226.000018731.html';
const TARGET_FIRST='2026-10-01',TARGET_LAST='2026-10-21';
const TARGET_SECOND='2026-10-22',SECOND_LAST='2026-11-11';
const REGIONS='長野県・東京都・埼玉県・神奈川県・千葉県';

const NAGANO_PHASES=[
  {startDate:TARGET_FIRST,endDate:TARGET_LAST,items:[
    ['クイーンルージュ®＆シャインマスカット食べ比べ ～ミニバニラアイス添え～',340],
    ['クイーンルージュ®＆シャインマスカット 紅茶ゼリーのパフェ ～醤油キャラメルアイス～',790],
    ['創業の地“ながの”5貫プレート',390],
    ['かっぱスティック “しょうゆ豆”',190],
  ]},
  {startDate:TARGET_SECOND,endDate:SECOND_LAST,items:[
    ['ふじりんごと紅茶ゼリーのプレミアムプリンパフェ ～醤油キャラメルアイス～',540],
    ['合鴨ロース ～ふじりんごのクリーミーマヨソース～',150],
    ['えび天にぎり ～ふじりんごのクリーミーマヨソース～',190],
    ['サラダ軍艦 ～ふじりんごのクリーミーマヨソース～',150],
    ['ふじりんごソース',60],
  ]},
];
const phase=(start,end,today)=>end<today?'ended':start>today?'upcoming':'active';
const clean=(v)=>String(v||'').replace(/\s+/g,' ').trim();
const todayJst=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const source=(entry,url)=>entry?.sourceUrl===url&&entry.itemStatus==='parsed'&&!entry.retainedFromPrevious&&entry.items?.length>0;

export function repairKanburi(row) {
  const sourceUrl='https://prtimes.jp/main/html/rd/p/000001262.000018731.html';
  if(row?.sourceUrl!==sourceUrl||row.startDate!=='2026-11-26'||row.endDate!=='2026-12-16'||!Array.isArray(row.items)||row.retainedFromPrevious)return false;
  // Reviewed against the manufacturer's item-detail section, not the introductory prose.
  // Apply only to the exact known malformed extraction; never overwrite changed source data.
  const expected=[
    ['寒ぶり',110,'from'],['まずは各',110,'listed'],['国産 活〆寒ぶり',176,'from'],
    ['~高知県産柚子とポン酢ジュレ~',110,'listed'],['国産 活〆寒ぶり 島寿司風',110,'listed'],
    ['焦がし醤油炙り',209,'from'],['国産 活〆寒ぶり 白鉄火巻',253,'listed'],
    ['国産 活〆寒ぶりはらみの漁師風',209,'listed'],['贅沢“大切り”三昧',407,'from'],
    ['~漬け・はらみ・ぶつ盛り~',869,'listed'],['~漬け・はらみ・ぶつ盛り~',1289,'listed'],['冬の旨ネタ5貫プレート',759,'listed']
  ];
  const fingerprint=row.items.map(i=>[i.name,i.price,i.priceType]);
  if(JSON.stringify(fingerprint)!==JSON.stringify(expected)||!row.items.every(i=>i.sourceUrl===sourceUrl&&i.startDate===row.startDate&&i.endDate===row.endDate))return false;
  const titles={
    3:'国産 活〆寒ぶり ～高知県産柚子とポン酢ジュレ～',
    5:'国産 活〆寒ぶり 焦がし醤油炙り',
    9:'国産 活〆寒ぶり味わい小丼 ～漬け・はらみ・ぶつ盛り～',
    10:'国産 活〆寒ぶり味わい小丼セット ～漬け・はらみ・ぶつ盛り～'
  };
  row.items=row.items.slice(2).map((item,i)=>({...item,name:titles[i+2]||item.name}));
  if(row.representativeImageProduct==='寒ぶり')row.representativeImageProduct=row.items[0].name;
  return true;
}

// Only the dated, identified official release may replace the national top-level fair.
// The official announcement inventory itself is maintained independently upstream.
export function reconcileKappaOfficial(data,today=todayJst()){
  const chain=(data.chains||[]).find(c=>c.chain==='kappasushi');
  if(!chain||chain.campaignCoverage?.state!=='complete'||!Array.isArray(chain.campaignCatalog))return {promoted:false,nagano:false,reason:'campaign_inventory_not_complete'};
  for(const row of chain.campaignCatalog)repairKanburi(row);
  repairKanburi(chain);
  let promoted=false,nagano=false;
  const uni=chain.campaignCatalog.find(c=>source(c,UNI_URL));
  if(uni&&uni.startDate===TARGET_FIRST&&uni.endDate===TARGET_LAST
      &&uni.items.length===5
      &&uni.items.every(i=>clean(i.name)&&Number.isFinite(i.price)&&i.price>0&&i.sourceUrl===UNI_URL)
      &&today>=TARGET_FIRST&&today<=TARGET_LAST){
    chain.fairName='かっぱの贅沢うに祭り';
    chain.startDate=TARGET_FIRST;
    chain.endDate=TARGET_LAST;
    chain.campaignPhase='active';
    chain.items=structuredClone(uni.items);
    chain.sourceUrl=UNI_URL;
    chain.officialCampaignUrl=UNI_URL;
    chain.officialCampaignTitle=chain.fairName;
    chain.priceNote='全国向け公式プレスリリース掲載の税込価格（最低価格の場合あり）。店舗ごとに取扱い・販売状況が異なります。';
    chain.status='ok';
    chain.message=null;
    // The previous hero described September items; never present it as the new fair.
    chain.representativeImageUrl=null;
    chain.imageUrl=null;
    chain.representativeImageProduct=uni.items[0].name;
    chain.representativeImagePage=UNI_URL;
    chain.representativeImageSource='unavailable_for_current_fair';
    promoted=true;
  }
  const base=chain.campaignCatalog.find(c=>source(c,NAGANO_URL));
  if(base&&base.startDate===TARGET_FIRST&&[TARGET_LAST,SECOND_LAST].includes(base.endDate)
      &&base.items.length>=8
      &&today<=SECOND_LAST){
    const replacements=NAGANO_PHASES.map((spec,i)=>({
      ...base,
      id:i===0?base.id:base.id+'-phase2',
      fairName:'長野市フェア 第'+(i+1)+'弾',
      category:'store_limited',
      startDate:spec.startDate,endDate:spec.endDate,
      campaignPhase:phase(spec.startDate,spec.endDate,today),
      scopeNote:REGIONS+'のかっぱ寿司限定（一部休業・改装店舗除く）。天候・入荷・売れ行き等で品切れ・早期終了の場合があります。税込価格は公式発表のものです。第2弾の商品は10月22日までは販売開始前です。',
      items:spec.items.map(([name,price])=>({
        name,price,priceType:'listed',
        startDate:spec.startDate,endDate:spec.endDate,
        sourceUrl:NAGANO_URL,
        saleStatus:phase(spec.startDate,spec.endDate,today),
        scrapeStatus:'ok',
      })),
      itemStatus:'parsed',metadataStatus:'parsed',
    }));
    chain.campaignCatalog=chain.campaignCatalog.flatMap(row=>row.id===base.id?replacements:[row]);
    nagano=true;
  }
  // Promote a current, dated, itemized official company release over stale legacy banners.
  if(!promoted){
    const current=chain.campaignCatalog.filter(c=>
      c.category==='fair'&&c.itemStatus==='parsed'&&c.metadataStatus==='parsed'
      &&c.startDate&&c.endDate&&c.startDate<=today&&c.endDate>=today
      &&/^https:\/\/prtimes\.jp\/main\/html\/rd\/p\/\d+\.000018731\.html$/.test(c.sourceUrl||'')
      &&Array.isArray(c.items)&&c.items.length>=3
      &&c.items.every(i=>i.sourceUrl===c.sourceUrl&&clean(i.name)&&Number.isFinite(i.price)&&i.price>0)
    ).sort((a,b)=>b.startDate.localeCompare(a.startDate)||b.items.length-a.items.length)[0];
    if(current){
      const label=current.fairName.match(/[「『]([^「」『』]{2,60}(?:祭り|フェア))[」』]/)?.[1]||current.fairName;
      chain.fairName=label;
      chain.startDate=current.startDate;
      chain.endDate=current.endDate;
      chain.campaignPhase='active';
      chain.items=structuredClone(current.items);
      chain.sourceUrl=current.sourceUrl;
      chain.officialCampaignUrl=current.sourceUrl;
      chain.officialCampaignTitle=current.fairName;
      chain.priceNote='公式プレスリリース掲載の税込価格です。店舗・販売状況により取扱いや価格は異なる場合があります。';
      chain.status='ok';
      chain.message=null;
      chain.representativeImageUrl=null;
      chain.imageUrl=null;
      chain.representativeImageProduct=current.items[0].name;
      chain.representativeImagePage=current.sourceUrl;
      chain.representativeImageSource='unavailable_for_current_fair';
      promoted=true;
    }
  }
  return {promoted,nagano};
}

function selfTest(){
  const mk=()=>({chains:[{chain:'kappasushi',fairName:'かっぱの秋のおすすめ',startDate:'2026-09-03',
    campaignCoverage:{state:'complete'},items:[{name:'old',price:110}],representativeImageUrl:'https://example.com/old.png',
    campaignCatalog:[
      {id:'uni-1',fairName:'長いPR名',sourceUrl:UNI_URL,startDate:TARGET_FIRST,endDate:TARGET_LAST,
        itemStatus:'parsed',items:['うに軍艦','ごちそう 倍盛うに軍艦','ごちそう うに中とろ','贅沢うに茶碗蒸し','うにクリーミーコロッケ'].map((name,i)=>({name,price:[190,340,390,390,290][i],sourceUrl:UNI_URL}))},
      {id:'nagano-1',fairName:'長野市フェア',sourceUrl:NAGANO_URL,startDate:TARGET_FIRST,endDate:TARGET_LAST,
        itemStatus:'parsed',items:Array.from({length:9},(_,i)=>({name:'fragment'+i,price:100+i,sourceUrl:NAGANO_URL}))},
    ]}]});
  const data=mk(),result=reconcileKappaOfficial(data,'2026-10-10'),chain=data.chains[0];
  assert.deepEqual(result,{promoted:true,nagano:true});
  assert.equal(chain.fairName,'かっぱの贅沢うに祭り');
  assert.equal(chain.items.length,5);
  assert.equal(chain.representativeImageUrl,null);
  const nagano=chain.campaignCatalog.filter(x=>x.sourceUrl===NAGANO_URL);
  assert.equal(nagano.length,2);
  assert.notEqual(nagano[0].id,nagano[1].id);
  assert.deepEqual(nagano.map(x=>x.items.length),[4,5]);
  assert.deepEqual(nagano.map(x=>x.campaignPhase),['active','upcoming']);
  assert.deepEqual(nagano[1].items.map(x=>x.startDate),Array(5).fill(TARGET_SECOND));
  assert.ok(nagano[0].items.every(x=>x.saleStatus==='active'));
  assert.ok(nagano[1].items.every(x=>x.saleStatus==='upcoming'));
  const after=mk();after.chains[0].campaignCatalog[1].endDate=SECOND_LAST;
  const check=reconcileKappaOfficial(after,'2026-10-22');
  assert.equal(check.promoted,false,'Expired national fair must not be advertised as current');
  assert.equal(after.chains[0].campaignCatalog.filter(x=>x.sourceUrl===NAGANO_URL)[1].campaignPhase,'active');
  const unavailable=mk();unavailable.chains[0].campaignCoverage.state='partial';
  assert.equal(reconcileKappaOfficial(unavailable,'2026-10-10').promoted,false);
  const stale=mk();stale.chains[0].campaignCatalog[0].retainedFromPrevious=true;
  assert.equal(reconcileKappaOfficial(stale,'2026-10-10').promoted,false);
  const modern=mk();
  const release=(id,title,startDate,endDate,n,url)=>({id,category:'fair',fairName:title,startDate,endDate,itemStatus:'parsed',metadataStatus:'parsed',sourceUrl:url,items:Array.from({length:n},(_,i)=>({name:'旬のネタ'+i,price:110+i,sourceUrl:url}))});
  modern.chains[0].campaignCatalog=[
    release('hokkaido','かっぱ寿司「かっぱの北海道祭り」','2026-11-12','2026-11-25',15,'https://prtimes.jp/main/html/rd/p/000001250.000018731.html'),
    release('kanburi','かっぱ寿司「かっぱの国産 活〆寒ぶり祭り」','2026-11-26','2026-12-16',12,'https://prtimes.jp/main/html/rd/p/000001262.000018731.html')
  ];
  assert.equal(reconcileKappaOfficial(modern,'2026-11-25').promoted,true);
  assert.equal(modern.chains[0].fairName,'かっぱの北海道祭り');
  assert.equal(modern.chains[0].items.length,15);
  const tomorrow=structuredClone(modern);
  assert.equal(reconcileKappaOfficial(tomorrow,'2026-11-26').promoted,true);
  assert.equal(tomorrow.chains[0].fairName,'かっぱの国産 活〆寒ぶり祭り');
  assert.equal(tomorrow.chains[0].items.length,12);
  const broken={sourceUrl:'https://prtimes.jp/main/html/rd/p/000001262.000018731.html',startDate:'2026-11-26',endDate:'2026-12-16',items:[["寒ぶり",110,"from"],["まずは各",110,"listed"],["国産 活〆寒ぶり",176,"from"],["~高知県産柚子とポン酢ジュレ~",110,"listed"],["国産 活〆寒ぶり 島寿司風",110,"listed"],["焦がし醤油炙り",209,"from"],["国産 活〆寒ぶり 白鉄火巻",253,"listed"],["国産 活〆寒ぶりはらみの漁師風",209,"listed"],["贅沢“大切り”三昧",407,"from"],["~漬け・はらみ・ぶつ盛り~",869,"listed"],["~漬け・はらみ・ぶつ盛り~",1289,"listed"],["冬の旨ネタ5貫プレート",759,"listed"]].map(([name,price,priceType])=>({name,price,priceType,sourceUrl:'https://prtimes.jp/main/html/rd/p/000001262.000018731.html',startDate:'2026-11-26',endDate:'2026-12-16'}))};
  const drift=structuredClone(broken);drift.items[2].price=177;
  assert.equal(repairKanburi(drift),false,'Never override changed prices');
  assert.equal(repairKanburi(broken),true);
  assert.deepEqual(broken.items.map(i=>[i.name,i.price,i.priceType]),[["国産 活〆寒ぶり",176,"from"],["国産 活〆寒ぶり ～高知県産柚子とポン酢ジュレ～",110,"listed"],["国産 活〆寒ぶり 島寿司風",110,"listed"],["国産 活〆寒ぶり 焦がし醤油炙り",209,"from"],["国産 活〆寒ぶり 白鉄火巻",253,"listed"],["国産 活〆寒ぶりはらみの漁師風",209,"listed"],["贅沢“大切り”三昧",407,"from"],["国産 活〆寒ぶり味わい小丼 ～漬け・はらみ・ぶつ盛り～",869,"listed"],["国産 活〆寒ぶり味わい小丼セット ～漬け・はらみ・ぶつ盛り～",1289,"listed"],["冬の旨ネタ5貫プレート",759,"listed"]]);
  assert.equal(repairKanburi(broken),false,'Repair is idempotent');
  console.log('Kappa official current fair and Nagano phase separation self-tests passed.');
}

export async function main(argv=process.argv.slice(2)){
  if(argv.includes('--self-test'))return selfTest();
  const data=JSON.parse(await fs.readFile(FAIR,'utf8'));
  const result=reconcileKappaOfficial(data,argv.includes('--today')?argv[argv.indexOf('--today')+1]:todayJst());
  await fs.writeFile(FAIR,JSON.stringify(data,null,2)+'\n');
  console.log('Kappa official release reconciliation: '+JSON.stringify(result));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)await main();
