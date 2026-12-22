const { fetchHtml } = require('./http');
const { isPorsche911, parseListingMetadata } = require('../parser');

const PF_URLS = [
  'https://finder.porsche.com/us/en-US/search/911?model=911&condition=used',
  'https://finder.porsche.com/us/en-US/search/911?model=911',
];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function extractCarObjectsFromJsonLd(html) {
  const cars = [];
  const regex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = regex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1]);
      const queue = [parsed];
      while (queue.length > 0) {
        const node = queue.shift();
        if (!node || typeof node !== 'object') continue;
        if (Array.isArray(node)) {
          queue.push(...node);
          continue;
        }
        if (node['@type'] === 'Car' || node['@type'] === 'Vehicle') {
          cars.push(node);
        }
        if (Array.isArray(node['@graph'])) {
          queue.push(...node['@graph']);
        }
        if (Array.isArray(node.itemListElement)) {
          for (const el of node.itemListElement) {
            queue.push(el.item || el);
          }
        }
      }
    } catch {
      // ignore non-JSON blocks
    }
  }
  return cars;
}

function parsePorscheFinderHtml(html) {
  const cars = extractCarObjectsFromJsonLd(html);
  const listings = [];
  const now = new Date().toISOString();

  for (const car of cars) {
    const offer = Array.isArray(car.offers) ? car.offers[0] : car.offers;
    const url = offer?.url || car.url;
    const rawName = car.name || '';
    const yearRaw = car.vehicleModelDate || car.modelDate || '';
    const year = parseInt(String(yearRaw).slice(0, 4), 10) || null;
    const title = year && !String(rawName).includes(String(year))
      ? `${year} ${rawName}`
      : rawName;

    if (!title || !url || !isPorsche911(title)) continue;

    const price = offer?.price != null ? Math.round(Number(offer.price)) : null;
    let mileage = null;
    if (car.mileageFromOdometer?.value != null) {
      mileage = Math.round(Number(car.mileageFromOdometer.value));
    }

    const condUrl = String(offer?.itemCondition || car.itemCondition || '');
    const isNew = /NewCondition/i.test(condUrl) || /-new-/i.test(url);
    const isCpo = /porsche-approved|cpo/i.test(url) || (!isNew && mileage != null && mileage < 60000);
    const listingType = isNew ? 'dealer' : isCpo ? 'cpo' : 'dealer';

    const txRaw = String(car.vehicleTransmission || '');
    let txOverride = 'Unknown';
    if (/pdk/i.test(txRaw)) txOverride = 'PDK';
    else if (/manual/i.test(txRaw)) txOverride = 'Manual';
    else if (/tiptronic/i.test(txRaw)) txOverride = 'Tiptronic';
    else if (/auto/i.test(txRaw)) txOverride = year && year >= 2009 ? 'PDK' : 'Tiptronic';

    const seller = offer?.seller;
    const addr = seller?.address;
    const location = addr
      ? [addr.addressLocality, addr.addressRegion].filter(Boolean).join(', ') || seller?.name || 'Porsche Dealer'
      : seller?.name || 'Porsche Dealer';

    const vin = car.vehicleIdentificationNumber || null;
    const img = Array.isArray(car.image) ? car.image[0] : car.image || null;
    const meta = parseListingMetadata(title, `${txRaw} ${car.color || ''}`, {
      year,
      transmission: txOverride,
      mileage,
      price,
    });

    const slug = url.split('/').filter(Boolean).pop();
    const id = `porsche_finder:${vin || slug}`;

    listings.push({
      id,
      source: 'porsche_finder',
      source_name: 'Porsche Finder',
      listing_type: listingType,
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
      price_label: isNew ? 'MSRP' : 'Dealer Asking',
      no_reserve: 0,
      exterior_color: car.color || null,
      location: seller?.name ? `${seller.name} (${location})` : location,
      vin,
      posted_at: now,
      ends_at: null,
      raw_excerpt: `${isNew ? 'New' : 'Pre-Owned'} · ${txRaw || meta.transmission}`,
    });
  }

  return listings;
}

async function scrapePorscheFinder() {
  const map = new Map();
  // Fetch sequentially with a polite delay to avoid 429 rate limiting
  for (let i = 0; i < PF_URLS.length; i++) {
    if (i > 0) await sleep(1800);
    try {
      const html = await fetchHtml(PF_URLS[i], { timeoutMs: 15000 });
      for (const l of parsePorscheFinderHtml(html)) {
        map.set(l.id, l);
      }
    } catch {
      // If rate-limited on one page, still return any listings parsed from other pages
    }
  }
  return { listings: Array.from(map.values()), sales: [] };
}

module.exports = { scrapePorscheFinder, parsePorscheFinderHtml };
