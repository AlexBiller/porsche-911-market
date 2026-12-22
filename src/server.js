const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { openDatabase, upsertListing, getLatestSyncBySource } = require('./db');
const { syncAllSources } = require('./scrapers');
const { scoreListing, findCompsForListing } = require('./scoring');
const { parseListingMetadata } = require('./parser');
const { buildExternalSearchLinks } = require('./externalSearch');

const SOURCE_DISPLAY_NAMES = {
  bringatrailer: 'Bring a Trailer',
  porsche_finder: 'Porsche Finder',
  rennlist: 'Rennlist',
  pcarmarket: 'PCarMarket',
  autotrader: 'Autotrader',
  cars_com: 'Cars.com',
  pca_mart: 'PCA Mart',
  cars_and_bids: 'Cars & Bids',
  cargurus: 'CarGurus',
  hemmings: 'Hemmings',
  elferspot: 'Elferspot',
  manual: 'Imported',
};

function createApp(db) {
  const app = express();
  app.use(express.json());
  app.use(express.static(path.join(__dirname, '..', 'public')));

  let syncInFlight = null;

  function loadAllActive() {
    return db
      .prepare('SELECT * FROM listings WHERE active = 1 ORDER BY posted_at DESC')
      .all()
      .map((r) => ({ ...r }));
  }

  function loadAllSales() {
    return db
      .prepare('SELECT * FROM completed_sales ORDER BY sold_at DESC')
      .all()
      .map((r) => ({ ...r }));
  }

  app.get('/api/listings', (req, res) => {
    const {
      yearMin,
      yearMax,
      generation,
      model,
      bodyStyle,
      transmission,
      maxMileage,
      priceMin,
      priceMax,
      source,
      listingType,
      q,
      sort = 'newest',
    } = req.query;

    const allActive = loadAllActive();
    const allSales = loadAllSales();

    // Score every active listing against the full sales & active comp universe
    const scored = allActive.map((l) => scoreListing(l, allSales, allActive));

    // Build filter option lists from full active inventory
    const models = [...new Set(scored.map((l) => l.model).filter(Boolean))].sort();
    const generations = ['992', '991', '997', '996', '993', '964', 'G-Series', 'Longhood'].filter(
      (g) => scored.some((l) => l.generation === g)
    );
    const sources = [...new Set(scored.map((l) => l.source))].map((s) => ({
      key: s,
      name: SOURCE_DISPLAY_NAMES[s] || s,
      count: scored.filter((l) => l.source === s).length,
    }));

    // Apply user filters
    const yMin = yearMin ? parseInt(yearMin, 10) : null;
    const yMax = yearMax ? parseInt(yearMax, 10) : null;
    const miMax = maxMileage ? parseInt(maxMileage, 10) : null;
    const pMin = priceMin ? parseInt(priceMin, 10) : null;
    const pMax = priceMax ? parseInt(priceMax, 10) : null;
    const queryLower = q ? String(q).trim().toLowerCase() : '';

    const filtered = scored.filter((item) => {
      if (yMin && (!item.year || item.year < yMin)) return false;
      if (yMax && (!item.year || item.year > yMax)) return false;
      if (generation && item.generation !== generation) return false;
      if (model && item.model !== model) return false;
      if (bodyStyle && item.body_style !== bodyStyle) return false;
      if (transmission && item.transmission !== transmission) return false;
      if (miMax != null && !Number.isNaN(miMax)) {
        if (item.mileage == null || item.mileage > miMax) return false;
      }
      if (pMin != null && !Number.isNaN(pMin)) {
        if (item.price == null || item.price < pMin) return false;
      }
      if (pMax != null && !Number.isNaN(pMax)) {
        if (item.price == null || item.price > pMax) return false;
      }
      if (source && item.source !== source) return false;
      if (listingType && item.listing_type !== listingType) return false;
      if (queryLower) {
        const hay = `${item.title} ${item.location || ''} ${item.exterior_color || ''} ${item.vin || ''} ${item.model || ''} ${item.generation || ''}`.toLowerCase();
        if (!hay.includes(queryLower)) return false;
      }
      return true;
    });

    // Sort — default: Newest posted at the top!
    filtered.sort((a, b) => {
      if (sort === 'value_desc') {
        return (b.value_score ?? -1) - (a.value_score ?? -1);
      }
      if (sort === 'price_asc') {
        return (a.price ?? Infinity) - (b.price ?? Infinity);
      }
      if (sort === 'price_desc') {
        return (b.price ?? -1) - (a.price ?? -1);
      }
      if (sort === 'mileage_asc') {
        return (a.mileage ?? Infinity) - (b.mileage ?? Infinity);
      }
      if (sort === 'dom_desc') {
        return (b.days_on_market ?? 0) - (a.days_on_market ?? 0);
      }
      // Default: newest posted first
      return new Date(b.posted_at).getTime() - new Date(a.posted_at).getTime();
    });

    const pricedFiltered = filtered.filter((i) => i.price != null && i.price > 0);
    const prices = pricedFiltered.map((i) => i.price).sort((a, b) => a - b);
    const medianPrice = prices.length ? prices[Math.floor(prices.length / 2)] : null;
    const avgValueScore = filtered.filter((i) => i.value_score != null).length
      ? Math.round(
          filtered.filter((i) => i.value_score != null).reduce((s, i) => s + i.value_score, 0) /
            filtered.filter((i) => i.value_score != null).length
        )
      : null;

    res.json({
      listings: filtered,
      total: filtered.length,
      total_unfiltered: scored.length,
      stats: {
        active_listings: filtered.length,
        completed_sales_tracked: allSales.length,
        median_price: medianPrice,
        avg_value_score: avgValueScore,
        new_today: filtered.filter((i) => i.days_on_market === 0).length,
      },
      filter_options: {
        models,
        generations,
        sources,
      },
      external_searches: buildExternalSearchLinks({
        yearMin,
        yearMax,
        model,
        bodyStyle,
        transmission,
        maxMileage,
        priceMin,
        priceMax,
      }),
    });
  });

  app.get('/api/listings/:id/comps', (req, res) => {
    const id = req.params.id;
    const allActive = loadAllActive();
    const allSales = loadAllSales();
    const target = allActive.find((l) => l.id === id);
    if (!target) {
      return res.status(404).json({ error: 'Listing not found' });
    }
    const scored = scoreListing(target, allSales, allActive);
    const { usedSales, usedPeers, compScope } = findCompsForListing(target, allSales, allActive);

    res.json({
      listing: scored,
      comp_scope: compScope,
      completed_sales: usedSales.slice(0, 12),
      active_peers: usedPeers.slice(0, 8).map((p) => scoreListing(p, allSales, allActive)),
    });
  });

  app.get('/api/sales', (req, res) => {
    const { generation, model, yearMin, yearMax, transmission } = req.query;
    const allSales = loadAllSales();

    const yMin = yearMin ? parseInt(yearMin, 10) : null;
    const yMax = yearMax ? parseInt(yearMax, 10) : null;

    const filtered = allSales.filter((s) => {
      if (generation && s.generation !== generation) return false;
      if (model && s.model !== model) return false;
      if (transmission && s.transmission !== transmission) return false;
      if (yMin && (!s.year || s.year < yMin)) return false;
      if (yMax && (!s.year || s.year > yMax)) return false;
      return true;
    });

    // Build generation benchmark table
    const genOrder = ['992', '991', '997', '996', '993', '964', 'G-Series', 'Longhood'];
    const benchmarks = genOrder
      .map((g) => {
        const rows = allSales.filter((s) => s.generation === g && s.sold_price >= 5000);
        if (!rows.length) return null;
        const soldRows = rows.filter((r) => r.sold === 1);
        const prices = rows.map((r) => r.sold_price).sort((a, b) => a - b);
        return {
          generation: g,
          count: rows.length,
          sell_through_pct: Math.round((soldRows.length / rows.length) * 100),
          min_price: prices[0],
          median_price: prices[Math.floor(prices.length / 2)],
          max_price: prices[prices.length - 1],
        };
      })
      .filter(Boolean);

    res.json({
      sales: filtered,
      total: filtered.length,
      benchmarks,
    });
  });

  app.get('/api/sources', (_req, res) => {
    const runs = getLatestSyncBySource(db);
    const activeBySource = db
      .prepare('SELECT source, COUNT(*) as count FROM listings WHERE active = 1 GROUP BY source')
      .all()
      .reduce((acc, r) => {
        acc[r.source] = r.count;
        return acc;
      }, {});
    const salesBySource = db
      .prepare('SELECT source, COUNT(*) as count FROM completed_sales GROUP BY source')
      .all()
      .reduce((acc, r) => {
        acc[r.source] = r.count;
        return acc;
      }, {});

    res.json({
      sync_in_progress: Boolean(syncInFlight),
      sources: runs.map((r) => ({
        ...r,
        name: SOURCE_DISPLAY_NAMES[r.source] || r.source,
        active_listings: activeBySource[r.source] || 0,
        completed_sales: salesBySource[r.source] || 0,
      })),
    });
  });

  app.post('/api/sync', async (_req, res) => {
    try {
      if (!syncInFlight) {
        syncInFlight = syncAllSources(db).finally(() => {
          syncInFlight = null;
        });
      }
      const results = await syncInFlight;
      res.json({ status: 'ok', results });
    } catch (err) {
      res.status(500).json({ status: 'error', error: err.message });
    }
  });

  app.post('/api/listings', (req, res) => {
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const url = String(body.url || '').trim();
    if (!title || !url) {
      return res.status(400).json({ error: 'Title and URL are required' });
    }
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        return res.status(400).json({ error: 'URL must start with http:// or https://' });
      }
    } catch {
      return res.status(400).json({ error: 'Invalid URL' });
    }

    const source = body.source || 'manual';
    const source_name = SOURCE_DISPLAY_NAMES[source] || body.source_name || 'Imported';
    const meta = parseListingMetadata(title, body.notes || '', {
      year: body.year ? parseInt(body.year, 10) : null,
      model: body.model || null,
      body_style: body.body_style || null,
      transmission: body.transmission || null,
      mileage: body.mileage !== '' && body.mileage != null ? parseInt(body.mileage, 10) : null,
      price: body.price !== '' && body.price != null ? parseInt(body.price, 10) : null,
    });

    const id = `manual:${crypto.createHash('sha1').update(url).digest('hex').slice(0, 12)}`;
    const postedAt = body.posted_at ? new Date(body.posted_at).toISOString() : new Date().toISOString();

    const item = {
      id,
      source,
      source_name,
      listing_type: body.listing_type || (source === 'cars_and_bids' ? 'auction' : source === 'pca_mart' ? 'private' : 'dealer'),
      title,
      url,
      image_url: body.image_url || null,
      year: meta.year,
      generation: meta.generation,
      model: meta.model,
      body_style: meta.body_style,
      transmission: meta.transmission,
      mileage: meta.mileage,
      price: meta.price,
      price_label: body.listing_type === 'auction' ? 'Current Bid' : 'Asking',
      no_reserve: 0,
      location: body.location || 'United States',
      posted_at: postedAt,
      ends_at: null,
      raw_excerpt: body.notes || null,
    };

    upsertListing(db, item);
    const allActive = loadAllActive();
    const allSales = loadAllSales();
    const scored = scoreListing(item, allSales, allActive);
    res.status(201).json({ listing: scored });
  });

  app.delete('/api/listings/:id', (req, res) => {
    const id = req.params.id;
    if (!id.startsWith('manual:')) {
      return res.status(400).json({ error: 'Only manually imported listings can be deleted' });
    }
    db.prepare('DELETE FROM listings WHERE id = ?').run(id);
    res.json({ deleted: true });
  });

  return app;
}

if (require.main === module) {
  const PORT = process.env.PORT || 3411;
  const db = openDatabase();
  const app = createApp(db);

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`911 Market Tracker running at http://localhost:${PORT}`);
    // Auto-sync on startup if DB is empty or last sync is > 30 mins old
    const count = db.prepare('SELECT COUNT(*) as n FROM listings WHERE active = 1').get().n;
    if (count === 0) {
      console.log('Database empty — running initial live sync...');
      syncAllSources(db)
        .then((r) => console.log('Initial sync complete:', r))
        .catch((e) => console.error('Initial sync error:', e));
    }
    // Refresh live listings every 30 minutes
    setInterval(() => {
      syncAllSources(db).catch((e) => console.error('Scheduled sync error:', e));
    }, 30 * 60 * 1000).unref();
  });
}

module.exports = { createApp };
