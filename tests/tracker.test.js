const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isPorsche911,
  parseListingMetadata,
  inferSubgeneration,
  parseOriginalMsrp,
  upgradeImageUrl,
} = require('../src/parser');
const { scoreListing, computeDaysOnMarket } = require('../src/scoring');
const { openDatabase, upsertListing, upsertCompletedSale } = require('../src/db');
const { createApp } = require('../src/server');

test('parser identifies 911s and rejects parts/other Porsches', () => {
  assert.equal(isPorsche911('2018 Porsche 911 GT3 Touring 6-Speed'), true);
  assert.equal(isPorsche911('2023 911 Carrera GTS Cabriolet 992.1 — Chalk, 8,749 miles, PDK'), true);
  assert.equal(isPorsche911('2013 Porsche Cayenne Diesel - 89k miles'), false);
  assert.equal(isPorsche911('18" Fuchs Wheels for Porsche 911'), false);
  assert.equal(isPorsche911('2012 Porsche Boxster Spyder'), false);
});

test('parser extracts year, generation, model, body style, transmission, and mileage', () => {
  const m1 = parseListingMetadata('24k-Mile 2016 Porsche 911 Carrera 4 GTS Cabriolet 7-Speed');
  assert.equal(m1.year, 2016);
  assert.equal(m1.generation, '991');
  assert.equal(m1.model, 'Carrera 4 GTS');
  assert.equal(m1.body_style, 'Cabriolet');
  assert.equal(m1.transmission, 'Manual');
  assert.equal(m1.mileage, 24000);

  const m2 = parseListingMetadata('2023 911 Carrera GTS Cabriolet 992.1 — 8,749 miles, PDK — $169,900');
  assert.equal(m2.year, 2023);
  assert.equal(m2.generation, '992');
  assert.equal(m2.model, 'Carrera GTS');
  assert.equal(m2.body_style, 'Cabriolet');
  assert.equal(m2.transmission, 'PDK');
  assert.equal(m2.mileage, 8749);
  assert.equal(m2.price, 169900);
});

test('scoring ranks below-market fixed-price listings higher and flags early auctions', () => {
  const now = Date.now();
  const sales = [
    { id: 's1', generation: '991', model: 'Carrera S', year: 2017, sold_price: 98000, sold: 1 },
    { id: 's2', generation: '991', model: 'Carrera S', year: 2017, sold_price: 102000, sold: 1 },
    { id: 's3', generation: '991', model: 'Carrera S', year: 2018, sold_price: 105000, sold: 1 },
  ];

  const goodDeal = scoreListing(
    {
      id: 'l1',
      listing_type: 'private',
      year: 2017,
      generation: '991',
      model: 'Carrera S',
      body_style: 'Coupe',
      transmission: 'Manual',
      mileage: 22000,
      price: 89000,
      posted_at: new Date(now - 3 * 86400000).toISOString(),
    },
    sales,
    [],
    now
  );

  const overpriced = scoreListing(
    {
      id: 'l2',
      listing_type: 'dealer',
      year: 2017,
      generation: '991',
      model: 'Carrera S',
      body_style: 'Coupe',
      transmission: 'PDK',
      mileage: 55000,
      price: 135000,
      posted_at: new Date(now - 2 * 86400000).toISOString(),
    },
    sales,
    [],
    now
  );

  const earlyAuction = scoreListing(
    {
      id: 'l3',
      listing_type: 'auction',
      year: 2017,
      generation: '991',
      model: 'Carrera S',
      body_style: 'Coupe',
      transmission: 'PDK',
      mileage: 25000,
      price: 25000,
      posted_at: new Date(now - 86400000).toISOString(),
      ends_at: new Date(now + 5 * 86400000).toISOString(),
    },
    sales,
    [],
    now
  );

  assert.ok(goodDeal.value_score >= 85, `Expected great value score, got ${goodDeal.value_score}`);
  assert.ok(overpriced.value_score <= 55, `Expected low value score, got ${overpriced.value_score}`);
  assert.equal(earlyAuction.is_early_auction, true);
  assert.equal(earlyAuction.value_badge, 'Early Bid');
});

test('computeDaysOnMarket labels today, 1d, and multi-day accurately', () => {
  const now = Date.now();
  assert.match(computeDaysOnMarket(new Date(now - 30 * 60000).toISOString(), null, 'private', now).dom_label, /Just posted/);
  assert.equal(computeDaysOnMarket(new Date(now - 26 * 3600000).toISOString(), null, 'private', now).dom_label, '1d on market');
  assert.equal(computeDaysOnMarket(new Date(now - 12 * 86400000).toISOString(), null, 'private', now).dom_label, '12d on market');
});

test('API filters by year range, model, body, trans, mileage, price and sorts newest first', async () => {
  const db = openDatabase(':memory:');
  const now = Date.now();

  upsertCompletedSale(db, {
    id: 'sale1',
    source: 'bringatrailer',
    source_name: 'Bring a Trailer',
    title: '2018 Porsche 911 Carrera GTS Coupe 7-Speed',
    url: 'https://bringatrailer.com/listing/test-1/',
    year: 2018,
    generation: '991',
    model: 'Carrera GTS',
    body_style: 'Coupe',
    transmission: 'Manual',
    mileage: 18000,
    sold_price: 128000,
    sold: 1,
    sold_at: new Date(now - 10 * 86400000).toISOString(),
  });

  upsertListing(db, {
    id: 'test:older',
    source: 'rennlist',
    source_name: 'Rennlist',
    listing_type: 'private',
    title: '2018 Porsche 911 Carrera GTS Coupe 7-Speed',
    url: 'https://rennlist.com/forums/market/1001',
    year: 2018,
    generation: '991',
    model: 'Carrera GTS',
    body_style: 'Coupe',
    transmission: 'Manual',
    mileage: 19000,
    price: 119000,
    posted_at: new Date(now - 5 * 86400000).toISOString(),
  });

  upsertListing(db, {
    id: 'test:newer',
    source: 'rennlist',
    source_name: 'Rennlist',
    listing_type: 'private',
    title: '2022 Porsche 911 Carrera S Cabriolet PDK',
    url: 'https://rennlist.com/forums/market/1002',
    year: 2022,
    generation: '992',
    model: 'Carrera S',
    body_style: 'Cabriolet',
    transmission: 'PDK',
    mileage: 8000,
    price: 145000,
    posted_at: new Date(now - 3600000).toISOString(),
  });

  const app = createApp(db);
  const server = app.listen(0);
  const { port } = server.address();

  try {
    // Default sort: newest first
    const r1 = await fetch(`http://127.0.0.1:${port}/api/listings`).then((r) => r.json());
    assert.equal(r1.listings.length, 2);
    assert.equal(r1.listings[0].id, 'test:newer');
    assert.equal(r1.listings[1].id, 'test:older');

    // Filter by year, model, bodyStyle, transmission, mileage, price
    const r2 = await fetch(
      `http://127.0.0.1:${port}/api/listings?yearMin=2017&yearMax=2019&model=Carrera%20GTS&bodyStyle=Coupe&transmission=Manual&maxMileage=25000&priceMin=100000&priceMax=130000`
    ).then((r) => r.json());
    assert.equal(r2.listings.length, 1);
    assert.equal(r2.listings[0].id, 'test:older');
    assert.ok(r2.listings[0].value_score >= 70);

    // Comps endpoint
    const comps = await fetch(`http://127.0.0.1:${port}/api/listings/test%3Aolder/comps`).then((r) => r.json());
    assert.equal(comps.completed_sales.length, 1);

    // POST manual listing
    const created = await fetch(`http://127.0.0.1:${port}/api/listings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'autotrader',
        title: '2019 Porsche 911 Carrera T Coupe 7-Speed',
        url: 'https://www.autotrader.com/cars-for-sale/vehicledetails.xhtml?listingId=12345',
        price: 109000,
        mileage: 14000,
      }),
    }).then((r) => r.json());
    assert.equal(created.listing.generation, '991');
    assert.equal(created.listing.model, 'Carrera T');
    assert.equal(created.listing.transmission, 'Manual');
    assert.ok(created.listing.value_score > 0);

    // Multi-select OR within category, AND across categories (991.2 or 992.1 + Cabriolet or Coupe + S or GTS)
    const multi = await fetch(
      `http://127.0.0.1:${port}/api/listings?generations=991.2,992.1&bodyStyles=Cabriolet,Coupe&models=S,GTS`
    ).then((r) => r.json());
    assert.equal(multi.listings.length, 2);

    // Garage save, update, read, delete
    const saved = await fetch(`http://127.0.0.1:${port}/api/garage/test%3Anewer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'Watching', target_price: 140000, notes: 'Ask for DME report' }),
    }).then((r) => r.json());
    assert.equal(saved.saved, true);

    const garage = await fetch(`http://127.0.0.1:${port}/api/garage`).then((r) => r.json());
    assert.equal(garage.total, 1);
    assert.equal(garage.items[0].garage.notes, 'Ask for DME report');

    // Alerts create & list
    const alertRes = await fetch(`http://127.0.0.1:${port}/api/alerts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'driver@example.com',
        label: '991.2 / 992.1 S or GTS',
        filters: { generations: ['991.2', '992.1'], models: ['S', 'GTS'], bodyStyles: ['Cabriolet', 'Targa'] },
      }),
    }).then((r) => r.json());
    assert.ok(alertRes.alert.id);
    const alertsList = await fetch(`http://127.0.0.1:${port}/api/alerts`).then((r) => r.json());
    assert.equal(alertsList.alerts.length, 1);
  } finally {
    server.close();
  }
});

test('subgeneration, original MSRP, and high-res image URL upgrading work', () => {
  assert.equal(inferSubgeneration(2018, '991', '2018 Porsche 911 Carrera GTS'), '991.2');
  assert.equal(inferSubgeneration(2022, '992', '2022 Porsche 911 Carrera S'), '992.1');
  assert.equal(inferSubgeneration(2025, '992', '2025 Porsche 911 Carrera GTS'), '992.2');

  assert.equal(parseOriginalMsrp('2023 911 GTS — $184,140 total MSRP (window sticker included)'), 184140);
  assert.equal(parseOriginalMsrp('$236k sticker Exclusive Manufaktur interior'), 236000);
  assert.equal(parseOriginalMsrp('Original MSRP: $172,450'), 172450);

  assert.equal(
    upgradeImageUrl('https://cimg1.ibsrv.net/gimg/rennlist.com-vbulletin/160x120/img.jpg'),
    'https://cimg1.ibsrv.net/gimg/rennlist.com-vbulletin/1000x750/img.jpg'
  );
  assert.equal(
    upgradeImageUrl('https://bringatrailer.com/wp-content/uploads/2026/photo.jpg?w=470&h=318'),
    'https://bringatrailer.com/wp-content/uploads/2026/photo.jpg?w=940&h=636'
  );
  assert.equal(
    upgradeImageUrl('https://d2ujs0u2ekt0bo.cloudfront.net/cache/width_480/car/photo.webp'),
    'https://d2ujs0u2ekt0bo.cloudfront.net/cache/width_1080/car/photo.webp'
  );
});

test('valuation only uses last 6 months of completed auction/Classic.com sales and weights recent sales higher', () => {
  const now = Date.UTC(2026, 11, 21, 12, 0, 0);
  const daysAgo = (d) => new Date(now - d * 86400000).toISOString();

  const sales = [
    // Stale (>180 days old) — must be excluded
    { generation: '992', model: 'Carrera GTS', year: 2022, sold_price: 290000, sold: 1, sold_at: daysAgo(240), source: 'bringatrailer' },
    { generation: '992', model: 'Carrera GTS', year: 2022, sold_price: 310000, sold: 1, sold_at: daysAgo(300), source: 'classic_com' },
    // Recent (<60 days old) — included with highest weight
    { generation: '992', model: 'Carrera GTS', year: 2022, sold_price: 170000, sold: 1, sold_at: daysAgo(15), source: 'classic_com' },
    { generation: '992', model: 'Carrera GTS', year: 2022, sold_price: 172000, sold: 1, sold_at: daysAgo(30), source: 'bringatrailer' },
    // 5 months old — included with lower weight
    { generation: '992', model: 'Carrera GTS', year: 2022, sold_price: 168000, sold: 1, sold_at: daysAgo(150), source: 'cars_and_bids' },
  ];

  const listing = {
    id: 'test-992-gts',
    generation: '992',
    model: 'Carrera GTS',
    year: 2022,
    body_style: 'Coupe',
    transmission: 'PDK',
    mileage: 10000,
    price: 165000,
    listing_type: 'dealer',
    posted_at: daysAgo(5),
  };

  const scored = scoreListing(listing, sales, [], now);
  assert.equal(scored.sales_comp_count, 3);
  assert.ok(scored.estimated_market_value >= 165000 && scored.estimated_market_value <= 178000);
});
