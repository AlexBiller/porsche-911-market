const cheerio = require('cheerio');
const { fetchHtml } = require('./http');
const { isPorsche911, parseListingMetadata } = require('../parser');

const RENNLIST_URLS = [
  'https://rennlist.com/forums/market/vehicles/',
  'https://rennlist.com/forums/market/vehicles/?page=2',
  'https://rennlist.com/forums/market/vehicles/?page=3',
  'https://rennlist.com/forums/market/vehicles/?page=4',
];

function parseStartedDate(text) {
  const m = String(text || '').match(/Started:\s*([A-Za-z]+\s+\d{1,2},\s*\d{4}|Today|Yesterday)/i);
  if (!m) return null;
  const val = m[1].trim();
  const now = new Date();
  if (/^today$/i.test(val)) return now.toISOString();
  if (/^yesterday$/i.test(val)) {
    return new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  }
  const d = new Date(val);
  if (!Number.isNaN(d.getTime())) return d.toISOString();
  return null;
}

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&#8212;/g, '—')
    .replace(/&#8211;/g, '–')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#160;/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function parseRennlistHtml(html) {
  const $ = cheerio.load(html);
  const listings = [];
  const now = new Date().toISOString();

  $('.shelf-item').each((_, el) => {
    const $item = $(el);
    const ldText = $item.find('script[type="application/ld+json"]').first().html();
    if (!ldText) return;

    let car;
    try {
      car = JSON.parse(ldText);
    } catch {
      return;
    }

    const title = decodeHtmlEntities(car.name || '');
    const description = decodeHtmlEntities(car.description || '');
    const url = car.url;
    if (!title || !url || !isPorsche911(title, description)) return;

    const offer = Array.isArray(car.offers) ? car.offers[0] : car.offers;
    const rawPrice = offer?.price != null ? Math.round(Number(offer.price)) : null;
    const price = rawPrice && rawPrice >= 5000 ? rawPrice : null;

    const year = car.modelDate ? parseInt(String(car.modelDate).slice(0, 4), 10) : null;
    const txRaw = String(car.vehicleTransmission || '');
    let txOverride = 'Unknown';
    if (/manual/i.test(txRaw)) txOverride = 'Manual';
    else if (/pdk/i.test(`${title} ${description}`)) txOverride = 'PDK';
    else if (/tiptronic/i.test(`${title} ${description}`)) txOverride = 'Tiptronic';
    else if (/auto/i.test(txRaw)) txOverride = year && year >= 2009 ? 'PDK' : 'Tiptronic';

    const addr = offer?.seller?.address;
    const location = addr
      ? [addr.addressLocality, addr.addressRegion].filter(Boolean).join(', ')
      : 'United States';

    const startedAt = parseStartedDate($item.text()) || now;
    const meta = parseListingMetadata(title, description, {
      year,
      transmission: txOverride,
      price,
    });

    const idMatch = url.match(/\/(\d+)\/?$/);
    const id = `rennlist:${idMatch ? idMatch[1] : url.split('/').filter(Boolean).pop()}`;

    listings.push({
      id,
      source: 'rennlist',
      source_name: 'Rennlist',
      listing_type: 'private',
      title,
      url,
      image_url: car.image || null,
      year: meta.year,
      generation: meta.generation,
      model: meta.model,
      body_style: meta.body_style,
      transmission: meta.transmission,
      mileage: meta.mileage,
      price: meta.price,
      price_label: 'Private Asking',
      no_reserve: 0,
      location: location || 'United States',
      vin: car.vehicleIdentificationNumber || null,
      posted_at: startedAt,
      ends_at: null,
      raw_excerpt: description.slice(0, 260) || null,
    });
  });

  return listings;
}

async function scrapeRennlist() {
  const map = new Map();
  const results = await Promise.allSettled(
    RENNLIST_URLS.map(async (url) => {
      const html = await fetchHtml(url, { timeoutMs: 15000 });
      return parseRennlistHtml(html);
    })
  );
  for (const res of results) {
    if (res.status !== 'fulfilled') continue;
    for (const l of res.value) {
      map.set(l.id, l);
    }
  }
  return { listings: Array.from(map.values()), sales: [] };
}

module.exports = { scrapeRennlist, parseRennlistHtml };
