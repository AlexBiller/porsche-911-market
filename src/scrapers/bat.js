const cheerio = require('cheerio');
const { fetchHtml } = require('./http');
const { isPorsche911, parseListingMetadata, parsePrice } = require('../parser');

// BaT 911 pages: main 911 page + key generations for rich live + completed sales coverage
const BAT_URLS = [
  'https://bringatrailer.com/porsche/911/',
  'https://bringatrailer.com/porsche/992-911/',
  'https://bringatrailer.com/porsche/991-911/',
  'https://bringatrailer.com/porsche/997-911/',
  'https://bringatrailer.com/porsche/996-911/',
  'https://bringatrailer.com/porsche/993-911/',
  'https://bringatrailer.com/porsche/964-911/',
  'https://bringatrailer.com/porsche/911-gt3/',
  'https://bringatrailer.com/porsche/911-turbo/',
];

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function parseBatPage(html) {
  const $ = cheerio.load(html);
  const listings = [];
  const sales = [];

  // 1. Live auction cards
  $('.listing-card').each((_, el) => {
    const $card = $(el);
    const listingId = $card.attr('data-listing_id');
    const titleEl = $card.find('h3 a').first();
    const title = titleEl.text().trim();
    const url = titleEl.attr('href');
    if (!title || !url || !isPorsche911(title)) return;

    const img = $card.find('.thumbnail img').first().attr('src') || null;
    const excerpt = $card.find('.item-excerpt').text().trim();
    const bidText = $card.find('.bidding-bid .bid-formatted, .item-results').text().trim();
    const currentBid = parsePrice(bidText) || parsePrice($card.text());
    const noReserve = /no\s*reserve/i.test($card.find('.item-tags').text());

    const tsEndSec = parseInt($card.attr('data-timestamp_end') || '', 10);
    let endsAt = null;
    let postedAt = new Date().toISOString();
    if (!Number.isNaN(tsEndSec) && tsEndSec > 0) {
      const endMs = tsEndSec * 1000;
      endsAt = new Date(endMs).toISOString();
      // BaT auctions run 7 days by default
      const startMs = Math.min(Date.now(), endMs - SEVEN_DAYS_MS);
      postedAt = new Date(startMs).toISOString();
    }

    const meta = parseListingMetadata(title, excerpt, { price: currentBid });
    const id = `bat:${listingId || url.split('/').filter(Boolean).pop()}`;

    listings.push({
      id,
      source: 'bringatrailer',
      source_name: 'Bring a Trailer',
      listing_type: 'auction',
      title,
      url,
      image_url: img,
      year: meta.year,
      generation: meta.generation,
      model: meta.model,
      body_style: meta.body_style,
      transmission: meta.transmission,
      mileage: meta.mileage,
      price: meta.price,
      price_label: noReserve ? 'No Reserve Bid' : 'Current Bid',
      no_reserve: noReserve ? 1 : 0,
      location: 'United States',
      posted_at: postedAt,
      ends_at: endsAt,
      raw_excerpt: excerpt || null,
    });
  });

  // 2. Completed sales embedded in auctionsCompletedInitialData
  const match = html.match(/var\s+auctionsCompletedInitialData\s*=\s*(\{.*?\});/);
  if (match) {
    try {
      const data = JSON.parse(match[1]);
      for (const item of data.items || []) {
        const title = (item.title || '').trim();
        const url = item.url;
        if (!title || !url || !isPorsche911(title)) continue;
        const soldPrice = Number(item.current_bid) || parsePrice(item.current_bid_formatted || '');
        if (!soldPrice || soldPrice < 5000) continue;

        const soldText = String(item.sold_text || '');
        const isSold = /^sold\b/i.test(soldText);
        let soldAt = null;
        if (item.timestamp_end) {
          soldAt = new Date(Number(item.timestamp_end) * 1000).toISOString();
        } else {
          const dMatch = soldText.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
          if (dMatch) {
            soldAt = new Date(`${dMatch[3]}-${dMatch[1].padStart(2, '0')}-${dMatch[2].padStart(2, '0')}T00:00:00Z`).toISOString();
          }
        }

        const meta = parseListingMetadata(title, item.excerpt || '', {
          year: item.year ? Number(item.year) : null,
          price: soldPrice,
        });

        sales.push({
          id: `bat-sale:${item.id || url.split('/').filter(Boolean).pop()}`,
          source: 'bringatrailer',
          source_name: 'Bring a Trailer',
          title,
          url,
          image_url: item.thumbnail_url || null,
          year: meta.year,
          generation: meta.generation,
          model: meta.model,
          body_style: meta.body_style,
          transmission: meta.transmission,
          mileage: meta.mileage,
          sold_price: soldPrice,
          sold: isSold ? 1 : 0,
          sold_at: soldAt,
          location: item.country_code || 'US',
        });
      }
    } catch {
      // Ignore malformed JSON block
    }
  }

  return { listings, sales };
}

async function scrapeBaT() {
  const listingsMap = new Map();
  const salesMap = new Map();

  // Fetch main page + generation pages in small concurrent batches
  const results = await Promise.allSettled(
    BAT_URLS.map(async (url) => {
      const html = await fetchHtml(url, { timeoutMs: 15000 });
      return parseBatPage(html);
    })
  );

  for (const res of results) {
    if (res.status !== 'fulfilled') continue;
    for (const l of res.value.listings) {
      listingsMap.set(l.id, l);
    }
    for (const s of res.value.sales) {
      salesMap.set(s.id, s);
    }
  }

  return {
    listings: Array.from(listingsMap.values()),
    sales: Array.from(salesMap.values()),
  };
}

module.exports = { scrapeBaT, parseBatPage };
