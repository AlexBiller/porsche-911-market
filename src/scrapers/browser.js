const { chromium } = require('playwright-core');
const { isPorsche911, parseListingMetadata, parsePrice, parseListingDate, cleanLocation } = require('../parser');

const CDP_URL = process.env.CHROME_CDP_URL || 'http://localhost:29229';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

async function withCdpPage(fn) {
  let browser;
  let page;
  try {
    browser = await chromium.connectOverCDP(CDP_URL, { timeout: 8000 });
    const ctx = browser.contexts()[0];
    if (!ctx) throw new Error('No browser context available on CDP');
    page = await ctx.newPage();
    return await fn(page);
  } finally {
    if (page) await page.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
  }
}

async function scrapeAutotraderBrowser() {
  return withCdpPage(async (page) => {
    await page.goto(
      'https://www.autotrader.com/cars-for-sale/porsche/911?sortBy=datelistedDESC',
      { waitUntil: 'domcontentloaded', timeout: 22000 }
    );
    await page.waitForTimeout(4000);

    const rawCars = await page.evaluate(() => {
      const results = [];
      const seen = new Set();

      // 1. Parse Schema.org JSON-LD (handles nested @graph and itemListElement)
      for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
        try {
          const parsed = JSON.parse(script.textContent || '');
          const queue = [parsed];
          while (queue.length) {
            const node = queue.shift();
            if (!node || typeof node !== 'object') continue;
            if (Array.isArray(node)) { queue.push(...node); continue; }
            if (Array.isArray(node['@graph'])) queue.push(...node['@graph']);
            if (Array.isArray(node.itemListElement)) {
              for (const el of node.itemListElement) queue.push(el.item || el);
            }
            const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
            if (types.includes('Car') || types.includes('Vehicle')) {
              const offer = Array.isArray(node.offers) ? node.offers[0] : node.offers;
              const url = offer?.url || node.url;
              if (!url || seen.has(url)) continue;
              seen.add(url);
              results.push({
                name: node.name || '',
                url,
                image: Array.isArray(node.image) ? node.image[0] : node.image || null,
                price: offer?.price ? Number(offer.price) : null,
                mileage: node.mileageFromOdometer?.value ? Number(node.mileageFromOdometer.value) : null,
                year: node.vehicleModelDate || node.modelDate || null,
                transmission: node.vehicleTransmission || '',
                color: node.color || null,
                vin: node.vehicleIdentificationNumber || null,
                description: node.description || '',
                seller: offer?.seller?.name || '',
                city: offer?.seller?.address?.addressLocality || '',
                state: offer?.seller?.address?.addressRegion || '',
              });
            }
          }
        } catch {
          // ignore
        }
      }

      // 2. Fallback: scrape visible vehicle cards on Autotrader SRP
      document.querySelectorAll('a[href*="/cars-for-sale/vehicle/"]').forEach((a) => {
        const href = a.href.split('?')[0];
        if (!href || seen.has(href)) return;
        const card = a.closest('[data-cmp="inventoryListing"], .inventory-listing, article, li') || a.parentElement?.parentElement;
        const text = (card?.innerText || '').replace(/\s+/g, ' ').trim();
        const heading = (card?.querySelector('h2, h3')?.innerText || a.innerText || '').replace(/\s+/g, ' ').trim();
        if (!heading || !/911/i.test(heading)) return;
        seen.add(href);
        const img = card?.querySelector('img')?.src || null;
        results.push({
          name: heading,
          url: href,
          image: img,
          price: null,
          mileage: null,
          year: null,
          transmission: '',
          color: null,
          vin: null,
          description: text,
          seller: '',
          city: '',
          state: '',
        });
      });

      return results;
    });

    const now = new Date().toISOString();
    const listings = [];
    for (const c of rawCars) {
      if (!c.name || !isPorsche911(c.name, c.description)) continue;
      const year = c.year ? parseInt(String(c.year).slice(0, 4), 10) : null;
      const meta = parseListingMetadata(c.name, `${c.transmission} ${c.description}`, {
        year,
        mileage: c.mileage,
        price: c.price && c.price >= 5000 ? Math.round(c.price) : null,
      });
      const idMatch = c.url.match(/vehicle\/(\d+)/);
      const id = `autotrader:${idMatch ? idMatch[1] : c.vin || c.url.slice(-16)}`;
      const loc = [c.city, c.state].filter(Boolean).join(', ') || c.seller || 'United States';
      listings.push({
        id,
        source: 'autotrader',
        source_name: 'Autotrader',
        listing_type: /private/i.test(c.seller) ? 'private' : 'dealer',
        title: c.name.replace(/^Used\s+/i, '').trim(),
        url: c.url,
        image_url: c.image,
        year: meta.year,
        generation: meta.generation,
        model: meta.model,
        body_style: meta.body_style,
        transmission: meta.transmission,
        mileage: meta.mileage,
        price: meta.price,
        price_label: 'Asking',
        no_reserve: 0,
        exterior_color: c.color,
        location: loc,
        vin: c.vin,
        posted_at: null,
        ends_at: null,
        raw_excerpt: (c.description || '').slice(0, 220) || null,
      });
    }
    return { listings, sales: [] };
  });
}

async function scrapeCarsAndBidsBrowser() {
  return withCdpPage(async (page) => {
    await page.goto('https://carsandbids.com/search?q=porsche+911', {
      waitUntil: 'domcontentloaded',
      timeout: 22000,
    });
    await page.waitForTimeout(4000);
    // Scroll to trigger lazy-loaded Cars & Bids thumbnails
    for (let step = 0; step < 8; step++) {
      await page.evaluate(() => window.scrollBy(0, 1000));
      await page.waitForTimeout(300);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);

    const rawItems = await page.evaluate(() => {
      const cards = [];
      const seen = new Set();
      document.querySelectorAll('li.auction-item, .auction-item').forEach((el) => {
        const titleLink = el.querySelector('.auction-title a, a[href*="/auctions/"]');
        if (!titleLink) return;
        const href = titleLink.href.split('?')[0];
        if (!href || seen.has(href)) return;
        seen.add(href);
        const title = (el.querySelector('.auction-title')?.innerText || titleLink.innerText || '').trim();
        const subtitle = (el.querySelector('.auction-subtitle')?.innerText || '').trim();
        const location = (el.querySelector('.auction-loc')?.innerText || '').trim();
        const imEl = el.querySelector('img');
        const img = imEl?.currentSrc || imEl?.src || imEl?.getAttribute('data-src') || null;
        const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
        const isPast = /\b(sold\s+for|bid\s+to|ended\s+\d)\b/i.test(text);
        cards.push({ href, title, subtitle, location, img, text, isPast });
      });
      return cards;
    });

    const listings = [];
    const sales = [];
    const now = Date.now();

    for (const item of rawItems) {
      if (!item.title || !isPorsche911(item.title, item.subtitle)) continue;
      const slug = item.href.split('/').filter(Boolean).pop();
      const price = parsePrice(item.text);
      const noReserve = /no\s*reserve/i.test(item.text);
      const meta = parseListingMetadata(item.title, `${item.subtitle} ${item.text}`, { price });

      if (item.isPast) {
        if (!price || price < 5000) continue;
        const sold = /sold\s+for/i.test(item.text);
        sales.push({
          id: `cb-sale:${slug}`,
          source: 'cars_and_bids',
          source_name: 'Cars & Bids',
          title: item.title,
          url: item.href,
          image_url: item.img,
          year: meta.year,
          generation: meta.generation,
          model: meta.model,
          body_style: meta.body_style,
          transmission: meta.transmission,
          mileage: meta.mileage,
          sold_price: price,
          sold: sold ? 1 : 0,
          sold_at: new Date(now).toISOString(),
          location: item.location || 'United States',
        });
      } else {
        // Parse countdown e.g. "14:59:45" or "2 Days"
        let endsAt = null;
        let postedAt = new Date(now).toISOString();
        const dMatch = item.text.match(/(\d+)\s+Days?/i);
        const hmsMatch = item.text.match(/\b(\d{1,2}):(\d{2}):(\d{2})\b/);
        let remMs = null;
        if (dMatch) remMs = parseInt(dMatch[1], 10) * 86400000;
        else if (hmsMatch) {
          remMs = (parseInt(hmsMatch[1], 10) * 3600 + parseInt(hmsMatch[2], 10) * 60) * 1000;
        }
        if (remMs) {
          const endMs = now + remMs;
          endsAt = new Date(endMs).toISOString();
          postedAt = new Date(Math.min(now, endMs - SEVEN_DAYS_MS)).toISOString();
        }
        listings.push({
          id: `cars_and_bids:${slug}`,
          source: 'cars_and_bids',
          source_name: 'Cars & Bids',
          listing_type: 'auction',
          title: item.title,
          url: item.href,
          image_url: item.img,
          year: meta.year,
          generation: meta.generation,
          model: meta.model,
          body_style: meta.body_style,
          transmission: meta.transmission,
          mileage: meta.mileage,
          price: meta.price,
          price_label: noReserve ? 'No Reserve Bid' : 'Current Bid',
          no_reserve: noReserve ? 1 : 0,
          location: item.location || 'United States',
          posted_at: postedAt,
          ends_at: endsAt,
          raw_excerpt: item.subtitle || null,
        });
      }
    }

    return { listings, sales };
  });
}

async function scrapePcaMartBrowser() {
  return withCdpPage(async (page) => {
    await page.goto('https://mart.pca.org/', { waitUntil: 'domcontentloaded', timeout: 22000 });
    await page.waitForTimeout(3500);

    const rawAds = await page.evaluate(() => {
      const byHref = new Map();
      document.querySelectorAll('a[href]').forEach((a) => {
        const href = (a.href || '').split('?')[0];
        if (!/\/ads\/\d+/.test(href)) return;
        const card = a.closest('article, .card, .ad-item, li, [class*="ad"], [class*="item"], .col-md-4, .col-sm-6') || a.parentElement?.parentElement;
        const text = (card?.innerText || '').replace(/\s+/g, ' ').trim();
        const linkText = (a.innerText || '').replace(/\s+/g, ' ').trim();
        const heading = (card?.querySelector('h2, h3, h4, .title')?.innerText || '').replace(/\s+/g, ' ').trim();
        const title = linkText.length >= 6 ? linkText : heading;
        const img = card?.querySelector('img')?.src || a.querySelector('img')?.src || null;
        const prev = byHref.get(href);
        if (!prev || (title && title.length > (prev.title || '').length)) {
          byHref.set(href, { href, title: title || prev?.title || '', text: text || prev?.text || '', img: img || prev?.img || null });
        }
      });
      return Array.from(byHref.values()).filter((x) => x.title && x.title.length >= 6);
    });

    const now = new Date().toISOString();
    const listings = [];
    for (const ad of rawAds) {
      if (!isPorsche911(ad.title, ad.text)) continue;
      const meta = parseListingMetadata(ad.title, ad.text);
      const idNum = ad.href.match(/\/ads\/(\d+)/)?.[1] || ad.href.slice(-12);
      listings.push({
        id: `pca_mart:${idNum}`,
        source: 'pca_mart',
        source_name: 'PCA Mart',
        listing_type: 'private',
        title: ad.title,
        url: ad.href,
        image_url: ad.img,
        year: meta.year,
        generation: meta.generation,
        model: meta.model,
        body_style: meta.body_style,
        transmission: meta.transmission,
        mileage: meta.mileage,
        price: meta.price,
        price_label: 'PCA Member Asking',
        no_reserve: 0,
        location: 'United States',
        posted_at: null,
        ends_at: null,
        raw_excerpt: ad.text.slice(0, 220) || null,
      });
    }
    return { listings, sales: [] };
  });
}

async function scrapePorscheFinderBrowser(filters = {}) {
  const urls = [];
  if (filters && Object.keys(filters).length > 0) {
    const base = new URLSearchParams({ model: '911' });
    if (filters.transmission === 'Manual') base.set('transmission', 'manual');
    else if (filters.transmission === 'PDK') base.set('transmission', 'automatic');
    if (filters.yearMin) base.set('minimum-model-year', String(filters.yearMin));
    if (filters.yearMax) base.set('maximum-model-year', String(filters.yearMax));
    if (filters.priceMin) base.set('minimum-price', String(filters.priceMin));
    if (filters.priceMax) base.set('maximum-price', String(filters.priceMax));
    if (filters.maxMileage) base.set('maximum-mileage', String(filters.maxMileage));
    const bodies = Array.isArray(filters.bodyStyles) ? filters.bodyStyles : [];
    if (bodies.length > 0) {
      for (const b of bodies) {
        const p = new URLSearchParams(base);
        const mapped = b.toLowerCase() === 'cabriolet' ? 'cabriolet' : b.toLowerCase() === 'targa' ? 'targa' : b.toLowerCase() === 'coupe' ? 'coupe' : '';
        if (mapped) p.set('body-type', mapped);
        urls.push({ url: `https://finder.porsche.com/us/en-US/search/911?${p.toString()}`, forcedBody: b, forcedTrans: filters.transmission || null });
      }
    } else {
      urls.push({ url: `https://finder.porsche.com/us/en-US/search/911?${base.toString()}`, forcedBody: null, forcedTrans: filters.transmission || null });
    }
  } else {
    urls.push(
      { url: 'https://finder.porsche.com/us/en-US/search/911?model=911&condition=used', forcedBody: null, forcedTrans: null },
      { url: 'https://finder.porsche.com/us/en-US/search/911?model=911&condition=porsche_approved', forcedBody: null, forcedTrans: null },
      { url: 'https://finder.porsche.com/us/en-US/search/911?model=911&transmission=manual', forcedBody: null, forcedTrans: 'Manual' }
    );
  }

  const byId = new Map();

  for (const entry of urls) {
    const targetUrl = entry.url;
    try {
      await withCdpPage(async (page) => {
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 22000 });
        await page.waitForTimeout(3800);

        const rawCars = await page.evaluate(() => {
          const items = [];
          const seen = new Set();
          document.querySelectorAll('a[href*="/details/porsche-911-"]').forEach((a) => {
            const href = a.href.split('?')[0].split('#')[0];
            if (!href || seen.has(href)) return;
            const card = a.closest('article, li, [data-testid], section, div') || a;
            const text = (card.innerText || '').replace(/\s+/g, ' ').trim();
            if (!/\$[\d,]+/.test(text)) return;
            seen.add(href);
            const heading = card.querySelector('h2, h3, h4')?.innerText?.trim() || a.innerText?.trim() || '';
            let img = null;
            // Porsche Finder puts high-res images inside <picture><source srcset="... 960w">
            for (const srcEl of card.querySelectorAll('source[srcset]')) {
              const ss = srcEl.getAttribute('srcset') || '';
              const parts = ss.split(',').map((s) => s.trim().split(/\s+/)[0]).filter(Boolean);
              if (parts.length) {
                img = parts[parts.length - 1]; // highest resolution (e.g. 960w)
                break;
              }
            }
            if (!img) {
              for (const im of card.querySelectorAll('img')) {
                const s = im.src || im.getAttribute('data-src') || '';
                if (s && /^https?:/.test(s)) { img = s; break; }
              }
            }
            const locMatch = text.match(/\b(Porsche\s+[A-Z][A-Za-z\s.&-]{2,32}|[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?,\s*[A-Z]{2})\b/);
            const dealerLoc = locMatch ? locMatch[1].trim() : null;
            items.push({ href, heading, text, img, dealerLoc });
          });
          return items;
        });

        const now = new Date().toISOString();
        for (const c of rawCars) {
          const title = c.heading || c.text.slice(0, 80);
          if (!title || !isPorsche911(title, c.text)) continue;
          const meta = parseListingMetadata(title, c.text);
          const slug = c.href.split('?')[0].split('/').filter(Boolean).pop();
          const isNew = /-new-/i.test(c.href);
          const isCpo = /approved|cpo/i.test(c.text) || targetUrl.includes('porsche_approved');
          const id = `porsche_finder:${slug}`;
          const finalTrans = meta.transmission !== 'Unknown' ? meta.transmission : (entry.forcedTrans || 'Unknown');
          const finalBody = meta.body_style !== 'Coupe' ? meta.body_style : (entry.forcedBody || meta.body_style);
          byId.set(id, {
            id,
            source: 'porsche_finder',
            source_name: 'Porsche Finder',
            listing_type: isNew ? 'dealer' : isCpo ? 'cpo' : 'dealer',
            title,
            url: c.href,
            image_url: c.img,
            year: meta.year,
            generation: meta.generation,
            model: meta.model,
            body_style: finalBody,
            transmission: finalTrans,
            mileage: meta.mileage,
            price: meta.price,
            price_label: isNew ? 'MSRP' : isCpo ? 'Porsche CPO' : 'Porsche Dealer',
            no_reserve: 0,
            location: c.dealerLoc || 'Porsche Dealer (US)',
            posted_at: null,
            ends_at: null,
            raw_excerpt: c.text.slice(0, 220) || null,
          });
        }
      });
    } catch {
      // continue to next URL
    }
  }

  return { listings: Array.from(byId.values()), sales: [] };
}

async function scrapeHemmingsBrowser() {
  return withCdpPage(async (page) => {
    await page.goto('https://www.hemmings.com/classifieds/cars-for-sale/porsche/911', {
      waitUntil: 'domcontentloaded',
      timeout: 22000,
    });
    await page.waitForTimeout(4000);

    const rawAds = await page.evaluate(() => {
      const items = [];
      const seen = new Set();
      document.querySelectorAll('a[href*="/classifieds/listing/"]').forEach((a) => {
        const href = a.href.split('?')[0];
        if (!href || seen.has(href)) return;
        const card = a.closest('article, li, .listing-card, div[class*="card"], div[class*="listing"]') || a.parentElement;
        const text = (card?.innerText || '').replace(/\s+/g, ' ').trim();
        const heading = (card?.querySelector('h2, h3, h4')?.innerText || a.innerText || '').replace(/\s+/g, ' ').trim();
        if (!heading || heading.length < 8) return;
        seen.add(href);
        const img = card?.querySelector('img')?.src || null;
        items.push({ href, heading, text, img });
      });
      return items;
    });

    const now = new Date().toISOString();
    const listings = [];
    for (const ad of rawAds) {
      if (!isPorsche911(ad.heading, ad.text)) continue;
      const meta = parseListingMetadata(ad.heading, ad.text);
      const slug = ad.href.split('/').filter(Boolean).pop();
      listings.push({
        id: `hemmings:${slug}`,
        source: 'hemmings',
        source_name: 'Hemmings',
        listing_type: 'dealer',
        title: ad.heading,
        url: ad.href,
        image_url: ad.img,
        year: meta.year,
        generation: meta.generation,
        model: meta.model,
        body_style: meta.body_style,
        transmission: meta.transmission,
        mileage: meta.mileage,
        price: meta.price,
        price_label: 'Asking',
        no_reserve: 0,
        location: 'United States',
        posted_at: null,
        ends_at: null,
        raw_excerpt: ad.text.slice(0, 220) || null,
      });
    }
    return { listings, sales: [] };
  });
}

async function scrapeAutoTempestBrowser(filters = {}) {
  const queries = [];
  if (filters && Object.keys(filters).length > 0) {
    const base = new URLSearchParams({
      make: 'porsche',
      model: '911',
      zip: '94107',
      localization: 'country',
      sort: 'date_desc',
    });
    if (filters.yearMin) base.set('minyear', String(filters.yearMin));
    if (filters.yearMax) base.set('maxyear', String(filters.yearMax));
    if (filters.priceMin) base.set('minprice', String(filters.priceMin));
    if (filters.priceMax) base.set('maxprice', String(filters.priceMax));
    if (filters.maxMileage) base.set('maxmiles', String(filters.maxMileage));
    if (filters.transmission === 'Manual') base.set('transmission', 'man');
    else if (filters.transmission === 'PDK' || filters.transmission === 'Tiptronic') base.set('transmission', 'auto');

    const bodies = Array.isArray(filters.bodyStyles) ? filters.bodyStyles : [];
    if (bodies.length > 0) {
      for (const b of bodies) {
        const p = new URLSearchParams(base);
        if (b === 'Cabriolet' || b === 'Targa' || b === 'Speedster') {
          p.set('keywords', b);
        }
        queries.push({
          url: `https://www.autotempest.com/results?${p.toString()}`,
          forcedTrans: filters.transmission || null,
          forcedBody: b,
        });
      }
    } else {
      queries.push({
        url: `https://www.autotempest.com/results?${base.toString()}`,
        forcedTrans: filters.transmission || null,
        forcedBody: null,
      });
    }
  } else {
    queries.push(
      {
        url: 'https://www.autotempest.com/results?make=porsche&model=911&zip=94107&localization=country&sort=date_desc',
        forcedTrans: null,
        forcedBody: null,
      },
      {
        url: 'https://www.autotempest.com/results?make=porsche&model=911&zip=94107&localization=country&transmission=man&sort=date_desc',
        forcedTrans: 'Manual',
        forcedBody: null,
      },
      {
        url: 'https://www.autotempest.com/results?make=porsche&model=911&zip=94107&localization=country&transmission=man&minyear=2017&keywords=Cabriolet&sort=date_desc',
        forcedTrans: 'Manual',
        forcedBody: 'Cabriolet',
      },
      {
        url: 'https://www.autotempest.com/results?make=porsche&model=911&zip=94107&localization=country&transmission=man&minyear=2017&keywords=Targa&sort=date_desc',
        forcedTrans: 'Manual',
        forcedBody: 'Targa',
      }
    );
  }

  const byId = new Map();
  const nowMs = Date.now();

  for (const q of queries) {
    try {
      await withCdpPage(async (page) => {
        await page.goto(q.url, { waitUntil: 'domcontentloaded', timeout: 24000 });
        await page.waitForTimeout(3500);
        // Trigger ALL lazy-loaded background-image thumbnails down the full AutoTempest results list
        for (let step = 0; step < 14; step++) {
          const atBottom = await page.evaluate(() => {
            window.scrollBy(0, 1400);
            return window.scrollY + window.innerHeight >= document.body.scrollHeight - 100;
          });
          await page.waitForTimeout(320);
          if (atBottom) break;
        }
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(400);

        const rawAds = await page.evaluate(() => {
          const items = [];
          const seen = new Set();
          document.querySelectorAll('li.result-list-item, article.result-list-item, .result-wrap').forEach((c) => {
            const linkEl = c.querySelector('a.listing-link[href], h2 a[href], h3 a[href], a[href*="http"]');
            const href = linkEl?.href?.split('#')[0];
            if (!href || seen.has(href) || /autotempest\.com\/#/.test(href)) return;
            const text = (c.innerText || '').replace(/\s+/g, ' ').trim();
            if (!/\$[\d,]+/.test(text)) return;
            seen.add(href);

            const titleMatch = text.match(/\b(19[6-9]\d|20[0-2]\d)\s+Porsche\s+911[^\$]*/i);
            const heading =
              (c.querySelector('.listing-title, h2, h3')?.innerText || titleMatch?.[0] || '').replace(/\s+/g, ' ').trim();

            let img = null;
            // AutoTempest renders vehicle photos via inline style background-image on .image
            for (const bgEl of c.querySelectorAll('.image, [style*="background-image"]')) {
              const style = bgEl.getAttribute('style') || '';
              const m = style.match(/url\(["']?(https?:\/\/[^"')]+|\/\/[^"')]+)["']?\)/i);
              if (m && m[1] && !/res-placeholder|source-logos|\.svg/i.test(m[1])) {
                img = m[1].startsWith('//') ? `https:${m[1]}` : m[1];
                break;
              }
            }
            if (!img) {
              for (const im of c.querySelectorAll('img')) {
                const src = im.getAttribute('data-src') || im.src || '';
                if (src && !/source-logos|logo|\.svg/i.test(src)) {
                  img = src;
                  break;
                }
              }
            }
            const dateText = (c.querySelector('.date')?.innerText || '').trim();
            const locText = (c.querySelector('.city, .location')?.innerText || '').replace(/\(\d+[^)]*\)/, '').trim();
            items.push({ href, heading, text, img, dateText, locText });
          });
          return items.slice(0, 60);
        });

        for (const ad of rawAds) {
          const title = ad.heading || ad.text.slice(0, 75);
          if (!title || !isPorsche911(title, ad.text)) continue;
          const meta = parseListingMetadata(title, `${ad.text} ${ad.href}`);

          const postedIso = parseListingDate(ad.dateText, nowMs) || parseListingDate(ad.text, nowMs);
          const cleanKey = ad.href.replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/gi, '_').slice(0, 70);
          const id = `autotempest:${cleanKey}`;
          const finalTrans = meta.transmission !== 'Unknown' ? meta.transmission : (q.forcedTrans || 'Unknown');
          const finalBody = meta.body_style !== 'Coupe' ? meta.body_style : (q.forcedBody || meta.body_style);

          byId.set(id, {
            id,
            source: 'autotempest',
            source_name: 'AutoTempest',
            listing_type: /privateauto|craigslist/i.test(ad.href) ? 'private' : 'dealer',
            title,
            url: ad.href,
            image_url: ad.img,
            year: meta.year,
            generation: meta.generation,
            model: meta.model,
            body_style: finalBody,
            transmission: finalTrans,
            mileage: meta.mileage,
            price: meta.price,
            price_label: 'Asking',
            no_reserve: 0,
            location: cleanLocation(ad.locText, ad.href),
            posted_at: postedIso,
            ends_at: null,
            raw_excerpt: ad.text.slice(0, 240) || null,
          });
        }
      });
    } catch {
      // continue to next query
    }
  }

  return { listings: Array.from(byId.values()), sales: [] };
}

async function scrapeTrueCarBrowser() {
  return withCdpPage(async (page) => {
    await page.goto('https://www.truecar.com/used-cars-for-sale/listings/porsche/911/', {
      waitUntil: 'domcontentloaded',
      timeout: 22000,
    });
    await page.waitForTimeout(4000);

    const rawAds = await page.evaluate(() => {
      const items = [];
      const seen = new Set();
      document.querySelectorAll('a[href*="/used-cars-for-sale/listing/"]').forEach((a) => {
        const href = a.href.split('?')[0];
        if (!href || seen.has(href)) return;
        const card = a.closest('li, article, [data-test*="card"], div[class*="card"]') || a.parentElement;
        const text = (card?.innerText || '').replace(/\s+/g, ' ').trim();
        if (!/\$[\d,]+/.test(text)) return;
        seen.add(href);
        const titleMatch = text.match(/\b(19[6-9]\d|20[0-2]\d)\s+Porsche\s+911[^\n\$]{0,45}/i);
        const heading = (titleMatch?.[0] || a.getAttribute('aria-label') || a.innerText || '').replace(/^View details for\s*/i, '').trim();
        const img = card?.querySelector('img')?.src || null;
        items.push({ href, heading, text, img });
      });
      return items.slice(0, 40);
    });

    const now = new Date().toISOString();
    const listings = [];
    for (const ad of rawAds) {
      if (!ad.heading || !isPorsche911(ad.heading, ad.text)) continue;
      const meta = parseListingMetadata(ad.heading, ad.text);
      const vin = ad.href.split('/listing/')[1]?.split('/')[0] || ad.href.slice(-24);
      listings.push({
        id: `truecar:${vin}`,
        source: 'truecar',
        source_name: 'TrueCar',
        listing_type: 'dealer',
        title: ad.heading,
        url: ad.href,
        image_url: ad.img,
        year: meta.year,
        generation: meta.generation,
        model: meta.model,
        body_style: meta.body_style,
        transmission: meta.transmission,
        mileage: meta.mileage,
        price: meta.price,
        price_label: 'TrueCar Price',
        no_reserve: 0,
        location: 'United States',
        posted_at: null,
        ends_at: null,
        raw_excerpt: ad.text.slice(0, 220) || null,
      });
    }
    return { listings, sales: [] };
  });
}

async function scrapeDupontRegistryBrowser() {
  return withCdpPage(async (page) => {
    await page.goto('https://www.dupontregistry.com/autos/results/porsche/911', {
      waitUntil: 'domcontentloaded',
      timeout: 22000,
    });
    await page.waitForTimeout(3800);

    const rawAds = await page.evaluate(() => {
      const items = [];
      const seen = new Set();
      document.querySelectorAll('a[href*="/car/porsche/911/"]').forEach((a) => {
        const href = a.href.split('?')[0];
        if (!href || seen.has(href)) return;
        const card = a.closest('article, li, div[class*="card"], div[class*="listing"]') || a.parentElement?.parentElement;
        const text = (card?.innerText || '').replace(/\s+/g, ' ').trim();
        if (!/\$[\d,]+/.test(text)) return;
        seen.add(href);
        const titleMatch = text.match(/\b(19[6-9]\d|20[0-2]\d)\s+Porsche\s+911[^\n\$]{0,45}/i);
        const heading = (titleMatch?.[0] || a.innerText || '').trim();
        const img = card?.querySelector('img')?.src || null;
        items.push({ href, heading, text, img });
      });
      return items.slice(0, 30);
    });

    const now = new Date().toISOString();
    const listings = [];
    for (const ad of rawAds) {
      if (!ad.heading || !isPorsche911(ad.heading, ad.text)) continue;
      const meta = parseListingMetadata(ad.heading, ad.text);
      const idSlug = ad.href.split('/').filter(Boolean).pop();
      listings.push({
        id: `dupont_registry:${idSlug}`,
        source: 'dupont_registry',
        source_name: 'duPont REGISTRY',
        listing_type: 'dealer',
        title: ad.heading,
        url: ad.href,
        image_url: ad.img,
        year: meta.year,
        generation: meta.generation,
        model: meta.model,
        body_style: meta.body_style,
        transmission: meta.transmission,
        mileage: meta.mileage,
        price: meta.price,
        price_label: 'Exotic Dealer',
        no_reserve: 0,
        location: 'United States',
        posted_at: null,
        ends_at: null,
        raw_excerpt: ad.text.slice(0, 220) || null,
      });
    }
    return { listings, sales: [] };
  });
}

async function scrapeClassicComBrowser() {
  const soldQueries = [
    'https://www.classic.com/search/?q=porsche+911&result_type=listings&status=sold',
    'https://www.classic.com/search/?q=porsche+911+992&result_type=listings&status=sold',
    'https://www.classic.com/search/?q=porsche+911+991&result_type=listings&status=sold',
    'https://www.classic.com/search/?q=porsche+911+997&result_type=listings&status=sold',
  ];
  const activeQueries = [
    'https://www.classic.com/m/porsche/911/992/',
    'https://www.classic.com/m/porsche/911/991/',
  ];

  const salesById = new Map();
  const listingsById = new Map();
  const nowMs = Date.now();
  const sixMonthsMs = 180 * 24 * 60 * 60 * 1000;

  async function extractCards(url) {
    return withCdpPage(async (page) => {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 22000 });
      await page.waitForTimeout(4200);
      return page.evaluate(() => {
        const cards = [];
        const seen = new Set();
        document.querySelectorAll('a[href*="/veh/"]').forEach((a) => {
          const href = a.href.split('?')[0];
          if (!href || seen.has(href)) return;
          const card = a.closest('article, li, div[class*="card"], div[class*="grid"] > div') || a.parentElement?.parentElement;
          const text = (card?.innerText || '').replace(/\s+/g, ' ').trim();
          if (!/\$[\d,]+/.test(text) || text.length > 500) return;
          seen.add(href);
          const heading = (card?.querySelector('h2, h3, h4')?.innerText || a.innerText || '').replace(/\s+/g, ' ').trim();
          const imgEl = card?.querySelector('img');
          const img = imgEl?.currentSrc || imgEl?.src || imgEl?.getAttribute('data-src') || null;
          cards.push({ href, heading, text, img });
        });
        return cards;
      });
    });
  }

  for (const url of soldQueries) {
    try {
      const cards = await extractCards(url);
      for (const c of cards) {
        const titleMatch = c.text.match(/\b((?:19|20)\d{2}\s+Porsche\s+911[^$\n]{0,55}?)(?=\s+(?:ORIGINAL|MODIFIED|CUSTOM|RESTORED|SOLD|\d+k?\s*mi))/i);
        const title = (titleMatch ? titleMatch[1] : c.heading).trim();
        if (!title || !isPorsche911(title, c.text)) continue;

        const soldPriceMatch = c.text.match(/(?:SOLD|HIGH\s+BID|BID\s+TO)\s*\$([\d,]+)/i);
        const soldPrice = soldPriceMatch ? parseInt(soldPriceMatch[1].replace(/,/g, ''), 10) : parsePrice(c.text);
        if (!soldPrice || soldPrice < 5000) continue;

        const soldAtIso = parseListingDate(c.text, nowMs);
        if (soldAtIso && nowMs - new Date(soldAtIso).getTime() > sixMonthsMs) continue;

        const meta = parseListingMetadata(title, c.text, { price: soldPrice });
        const slug = c.href.split('/').filter(Boolean).pop();
        const id = `classic-sale:${slug}`;
        const isSold = /\bSOLD\b/i.test(c.text);
        const locMatch = c.text.match(/(?:LHD|RHD)\s+([A-Z][a-zA-Z.\s-]+,\s*[A-Z][a-zA-Z\s]+),\s*USA/);

        salesById.set(id, {
          id,
          source: 'classic_com',
          source_name: 'Classic.com',
          title,
          url: c.href,
          image_url: c.img,
          year: meta.year,
          generation: meta.generation,
          model: meta.model,
          body_style: meta.body_style,
          transmission: meta.transmission,
          mileage: meta.mileage,
          sold_price: soldPrice,
          sold: isSold ? 1 : 0,
          sold_at: soldAtIso || new Date(nowMs).toISOString(),
          location: locMatch ? locMatch[1].replace(/,\s*USA$/, '') : 'United States',
        });
      }
    } catch {
      // continue to next query
    }
  }

  for (const url of activeQueries) {
    try {
      const cards = await extractCards(url);
      for (const c of cards) {
        if (/\bSOLD\b/i.test(c.text)) continue;
        const titleMatch = c.text.match(/\b((?:19|20)\d{2}\s+Porsche\s+911[^$\n]{0,55}?)(?=\s+(?:ORIGINAL|MODIFIED|CUSTOM|RESTORED|FOR\s+SALE|\d+k?\s*mi))/i);
        const title = (titleMatch ? titleMatch[1] : c.heading).trim();
        if (!title || !isPorsche911(title, c.text)) continue;

        const meta = parseListingMetadata(title, c.text);
        if (!meta.price || meta.price < 5000) continue;

        const slug = c.href.split('/').filter(Boolean).pop();
        const id = `classic_com:${slug}`;
        const postedIso = parseListingDate(c.text, nowMs);
        const locMatch = c.text.match(/(?:LHD|RHD)\s+([A-Z][a-zA-Z.\s-]+,\s*[A-Z][a-zA-Z\s]+),\s*USA/);

        listingsById.set(id, {
          id,
          source: 'classic_com',
          source_name: 'Classic.com',
          listing_type: 'dealer',
          title,
          url: c.href,
          image_url: c.img,
          year: meta.year,
          generation: meta.generation,
          model: meta.model,
          body_style: meta.body_style,
          transmission: meta.transmission,
          mileage: meta.mileage,
          price: meta.price,
          price_label: 'Asking',
          no_reserve: 0,
          location: locMatch ? locMatch[1].replace(/,\s*USA$/, '') : 'United States',
          posted_at: postedIso,
          ends_at: null,
          raw_excerpt: c.text.slice(0, 220) || null,
        });
      }
    } catch {
      // continue to next query
    }
  }

  return {
    listings: Array.from(listingsById.values()),
    sales: Array.from(salesById.values()),
  };
}

async function scrapeFilteredLive(filters = {}) {
  const results = [];
  for (const fn of [scrapeAutoTempestBrowser, scrapePorscheFinderBrowser]) {
    try {
      const out = await fn(filters);
      if (out?.listings?.length) results.push(...out.listings);
    } catch {
      // continue to next source
    }
  }
  return results;
}

module.exports = {
  scrapeAutotraderBrowser,
  scrapeCarsAndBidsBrowser,
  scrapePcaMartBrowser,
  scrapePorscheFinderBrowser,
  scrapeHemmingsBrowser,
  scrapeAutoTempestBrowser,
  scrapeTrueCarBrowser,
  scrapeDupontRegistryBrowser,
  scrapeClassicComBrowser,
  scrapeFilteredLive,
};
