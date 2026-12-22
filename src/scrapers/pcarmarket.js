const cheerio = require('cheerio');
const { fetchHtml } = require('./http');
const { isPorsche911, parseListingMetadata, parsePrice } = require('../parser');

const PCAR_URL = 'https://www.pcarmarket.com/auction/';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function parseCountdownMs(text = '') {
  // Matches formats like "16H 41M 16S" or "3D 12H" or "2 days"
  let totalMs = 0;
  const d = text.match(/(\d+)\s*d(?:ays?)?\b/i);
  const h = text.match(/(\d+)\s*h(?:ours?|rs?)?\b/i);
  const m = text.match(/(\d+)\s*m(?:ins?|inutes?)?\b/i);
  if (d) totalMs += parseInt(d[1], 10) * 24 * 3600 * 1000;
  if (h) totalMs += parseInt(h[1], 10) * 3600 * 1000;
  if (m) totalMs += parseInt(m[1], 10) * 60 * 1000;
  return totalMs > 0 ? totalMs : null;
}

function parsePCarMarketHtml(html) {
  const $ = cheerio.load(html);
  const listings = [];
  const seen = new Set();

  $('a[href^="/auction/"]').each((_, el) => {
    const $a = $(el);
    const href = $a.attr('href');
    if (!href || seen.has(href)) return;
    seen.add(href);

    const imgEl = $a.find('img').first();
    const img = imgEl.attr('src') || null;
    const altTitle = (imgEl.attr('alt') || '').trim();
    const heading = $a.find('h2, h3, h4').first().text().trim();
    const title = heading || altTitle;
    if (!title || !isPorsche911(title)) return;

    const fullText = $a.text().replace(/\s+/g, ' ').trim();
    const price = parsePrice(fullText);
    const noReserve = /no\s*reserve/i.test(fullText);

    const remainingMs = parseCountdownMs(fullText);
    let endsAt = null;
    let postedAt = new Date().toISOString();
    if (remainingMs) {
      const endMs = Date.now() + remainingMs;
      endsAt = new Date(endMs).toISOString();
      const startMs = Math.min(Date.now(), endMs - SEVEN_DAYS_MS);
      postedAt = new Date(startMs).toISOString();
    }

    const meta = parseListingMetadata(title, fullText, { price });
    const slug = href.split('/').filter(Boolean).pop();
    const url = `https://www.pcarmarket.com${href}`;

    listings.push({
      id: `pcarmarket:${slug}`,
      source: 'pcarmarket',
      source_name: 'PCarMarket',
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
      raw_excerpt: fullText.slice(0, 220) || null,
    });
  });

  return listings;
}

async function scrapePCarMarket() {
  const html = await fetchHtml(PCAR_URL, { timeoutMs: 15000 });
  return { listings: parsePCarMarketHtml(html), sales: [] };
}

module.exports = { scrapePCarMarket, parsePCarMarketHtml };
