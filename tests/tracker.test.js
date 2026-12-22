const test = require('node:test');
const assert = require('node:assert/strict');
const { isPorsche911, parseListingMetadata } = require('../src/parser');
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
  } finally {
    server.close();
  }
});
