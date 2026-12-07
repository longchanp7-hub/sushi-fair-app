import assert from 'node:assert/strict';

// The 2027 edition reached its quota at all stores on 2026-11-23.
// https://totomaru.ec-design.co.jp/news/detail/d29d2d8b-e04c-42c7-b4d7-258b4de75652
// The menu scraper can still extract this title from a stale product listing.
function closedEdition(row) {
  const name=String(typeof row==='string'?row:row?.name ?? row?.fairName ?? '').normalize('NFKC').replace(/\s+/gu,'');
  return /2027年(?:迎春)?おせち/u.test(name)&&name.includes('月華千');
}

export function correctTotomaruOsechi(data) {
  const chain=data?.chains?.find(row=>row.chain==='totomaru');
  if(!chain)return 0;
  let affected=0;
  const filter=(owner,key)=>{
    const rows=owner[key];
    if(!Array.isArray(rows))return;
    const kept=rows.filter(row=>!closedEdition(row));
    if(kept.length!==rows.length){
      affected+=rows.length-kept.length;
      owner[key]=kept;
    }
  };
  filter(chain,'items');
  filter(chain,'menuHighlights');
  for(const key of ['campaigns','campaignCatalog']){
    filter(chain,key);
    for(const campaign of chain[key]||[])filter(campaign,'items');
  }
  if(closedEdition(chain.representativeImageProduct)){
    const oldUrl=chain.representativeImageUrl;
    // Keep the existing image only if a different verified menu highlight
    // identifies the same image; otherwise keep no osechi-derived hero.
    const alternate=(chain.menuHighlights||[]).find(row=>row?.name&&oldUrl&&row.imageUrl===oldUrl);
    if(alternate)chain.representativeImageProduct=alternate.name;
    else{
      if(oldUrl&&chain.imageUrl===oldUrl)delete chain.imageUrl;
      for(const key of ['representativeImageProduct','representativeImageUrl','representativeImageSource','representativeImagePage'])delete chain[key];
    }
    affected++;
  }
  return affected;
}

export function testTotomaruOsechi() {
  const closed={name:'魚魚丸 ２０２７年迎春おせち『月華千',imageUrl:'same.png'};
  const other={name:'サーモン親子の秋化粧',imageUrl:'same.png'};
  const next={name:'魚魚丸 2028年迎春おせち『月華千』'};
  const mixed={fairName:'旬のおすすめ',items:[closed,other]};
  const standalone={fairName:closed.name,items:[closed]};
  const chain={chain:'totomaru',items:[closed,other,next],menuHighlights:[closed,other],
    campaigns:[mixed,standalone],representativeImageProduct:closed.name,
    representativeImageUrl:'same.png',imageUrl:'same.png'};
  const unrelated={chain:'tokubei',items:[closed]};
  const data={chains:[chain,unrelated]};
  assert.equal(correctTotomaruOsechi(data),5);
  assert.deepEqual(chain.items,[other,next]);
  assert.deepEqual(chain.menuHighlights,[other]);
  assert.deepEqual(chain.campaigns,[{fairName:mixed.fairName,items:[other]}]);
  assert.equal(chain.representativeImageProduct,other.name);
  assert.equal(chain.imageUrl,'same.png');
  assert.deepEqual(unrelated.items,[closed]);
  const saved=structuredClone(data);
  assert.equal(correctTotomaruOsechi(data),0);
  assert.deepEqual(data,saved);
  const lone={chain:'totomaru',imageUrl:'same.png',representativeImageUrl:'same.png',representativeImageProduct:closed.name};
  assert.equal(correctTotomaruOsechi({chains:[lone]}),1);
  assert.equal(lone.imageUrl,undefined);
  assert.equal(lone.representativeImageProduct,undefined);
  assert.equal(correctTotomaruOsechi({}),0);
}