const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const {
  openDatabase,
  upsertListing,
  getLatestSyncBySource,
  getPriceHistory,
} = require('./db');
const {
  SESSION_COOKIE,
  createUserStore,
  parseCookies,
  setSessionCookie,
  clearSessionCookie,
} = require('./userStore');
const { syncAllSources } = require('./scrapers');
const { scrapeFilteredLive } = require('./scrapers/browser');
const { scoreListing, findCompsForListing } = require('./scoring');
const { parseListingMetadata, inferSubgeneration, parseOriginalMsrp, upgradeImageUrl } = require('./parser');
const { buildExternalSearchLinks } = require('./externalSearch');
const { isSmtpConfigured, processAlertsForListings } = require('./alerts');

const SOURCE_DISPLAY_NAMES = {
  bringatrailer: 'Bring a Trailer',
  porsche_finder: 'Porsche Finder',
  rennlist: 'Rennlist',
  pcarmarket: 'PCarMarket',
  autotempest: 'AutoTempest',
  autotrader: 'Autotrader',
  cars_com: 'Cars.com',
  pca_mart: 'PCA Mart',
  cars_and_bids: 'Cars & Bids',
  truecar: 'TrueCar',
  dupont_registry: 'duPont REGISTRY',
  classic_com: 'CLASSIC.COM',
  cargurus: 'CarGurus',
  hemmings: 'Hemmings',
  elferspot: 'Elferspot',
  manual: 'Imported',
};

function createApp(db, opts = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));
  app.use(express.static(path.join(__dirname, '..', 'public')));

  const userStore = createUserStore(db, opts.databaseUrl !== undefined ? opts.databaseUrl : process.env.DATABASE_URL);
  app.locals.userStore = userStore;

  let syncInFlight = null;

  async function resolveUserId(req) {
    const user = await userStore.getRequestUser(req);
    return { user, userId: user ? user.id : 'guest' };
  }

  // Account & Session endpoints
  app.get('/api/auth/me', async (req, res) => {
    try {
      const user = await userStore.getRequestUser(req);
      res.json({ user, storage_backend: userStore.backend });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/auth/register', async (req, res) => {
    try {
      const { email, password, name, local_garage: localGarage, local_hidden: localHidden } = req.body || {};
      const user = await userStore.createUser({ email, password, name });
      const token = await userStore.createSession(user.id);
      setSessionCookie(req, res, token);

      if (Array.isArray(localHidden)) {
        for (const hid of localHidden) {
          if (typeof hid === 'string' && hid) await userStore.hideListingForUser(user.id, hid);
        }
      }

      let importedCount = 0;
      if (localGarage && typeof localGarage === 'object') {
        for (const [listingId, rec] of Object.entries(localGarage)) {
          if (!listingId) continue;
          const liveRow = db.prepare('SELECT * FROM listings WHERE id = ?').get(listingId);
          const snap = rec?.snapshot || (liveRow ? { ...liveRow } : null);
          await userStore.saveGarageEntry(user.id, listingId, {
            saved_price: liveRow?.price ?? snap?.price ?? null,
            target_price: rec?.target_price ?? null,
            status: rec?.status || 'Watching',
            notes: rec?.notes || '',
            snapshot: snap,
          });
          importedCount++;
        }
      }
      // Also import any legacy guest saves from this server if the new account has none yet
      if (importedCount === 0) {
        importedCount += await userStore.importGuestSaves(user.id);
      }

      res.status(201).json({ user, imported_count: importedCount, storage_backend: userStore.backend });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      const { email, password, local_garage: localGarage, local_hidden: localHidden } = req.body || {};
      const user = await userStore.authenticateUser({ email, password });
      const token = await userStore.createSession(user.id);
      setSessionCookie(req, res, token);

      if (Array.isArray(localHidden)) {
        for (const hid of localHidden) {
          if (typeof hid === 'string' && hid) await userStore.hideListingForUser(user.id, hid);
        }
      }

      let mergedCount = 0;
      if (localGarage && typeof localGarage === 'object') {
        const existingMap = await userStore.getGarageMapForUser(user.id);
        for (const [listingId, rec] of Object.entries(localGarage)) {
          if (!listingId || existingMap.has(listingId)) continue;
          const liveRow = db.prepare('SELECT * FROM listings WHERE id = ?').get(listingId);
          const snap = rec?.snapshot || (liveRow ? { ...liveRow } : null);
          await userStore.saveGarageEntry(user.id, listingId, {
            saved_price: liveRow?.price ?? snap?.price ?? null,
            target_price: rec?.target_price ?? null,
            status: rec?.status || 'Watching',
            notes: rec?.notes || '',
            snapshot: snap,
          });
          mergedCount++;
        }
      }

      res.json({ user, merged_count: mergedCount, storage_backend: userStore.backend });
    } catch (err) {
      res.status(401).json({ error: err.message });
    }
  });

  app.post('/api/auth/logout', async (req, res) => {
    try {
      const cookies = parseCookies(req.headers.cookie || '');
      if (cookies[SESSION_COOKIE]) {
        await userStore.deleteSession(cookies[SESSION_COOKIE]);
      }
      clearSessionCookie(req, res);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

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

  app.get('/api/listings', async (req, res) => {
    const {
      yearMin,
      yearMax,
      generation,
      generations: generationsParam,
      model,
      models: modelsParam,
      bodyStyle,
      bodyStyles: bodyStylesParam,
      transmission,
      maxMileage,
      priceMin,
      priceMax,
      source,
      listingType,
      q,
      sort = 'newest',
      showHidden,
    } = req.query;

    const parseCsv = (val) =>
      String(val || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

    const selectedGens = new Set([...parseCsv(generation), ...parseCsv(generationsParam)]);
    const selectedModels = new Set([...parseCsv(model), ...parseCsv(modelsParam)]);
    const selectedBodies = new Set([...parseCsv(bodyStyle), ...parseCsv(bodyStylesParam)]);

    const allActive = loadAllActive();
    const allSales = loadAllSales();
    const { userId } = await resolveUserId(req);
    const garageMap = await userStore.getGarageMapForUser(userId);
    const hiddenSet = await userStore.getHiddenSetForUser(userId);
    const showingHiddenOnly = showHidden === '1' || showHidden === 'true';

    // Score every active listing against the full sales & active comp universe
    const scored = allActive.map((l) => {
      const s = scoreListing(l, allSales, allActive);
      const g = garageMap.get(l.id) || null;
      const subgeneration = inferSubgeneration(l.year, l.generation, `${l.title} ${l.raw_excerpt || ''}`);
      const originalMsrp =
        parseOriginalMsrp(`${l.title} ${l.raw_excerpt || ''}`) ||
        (l.price_label === 'MSRP' ? l.price : null);
      return {
        ...s,
        image_url: upgradeImageUrl(s.image_url),
        subgeneration,
        original_msrp: originalMsrp,
        is_saved: Boolean(g),
        is_hidden: hiddenSet.has(l.id),
        garage: g,
      };
    });

    // Build filter option lists from full active inventory
    const models = [...new Set(scored.map((l) => l.model).filter(Boolean))].sort();
    const subgenOrder = [
      '992.2', '992.1', '991.2', '991.1', '997.2', '997.1', '996.2', '996.1', '993', '964', 'G-Series', 'Longhood',
    ];
    const generations = subgenOrder.filter((g) => scored.some((l) => l.subgeneration === g || l.generation === g));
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

    const matchesSelectedModel = (itemModel) => {
      if (selectedModels.size === 0) return true;
      if (selectedModels.has(itemModel)) return true;
      // Support family shorthands if selected
      if (selectedModels.has('S') && ['Carrera S', 'Carrera 4S', 'Targa 4S'].includes(itemModel)) return true;
      if (selectedModels.has('GTS') && ['Carrera GTS', 'Carrera 4 GTS', 'Targa 4 GTS'].includes(itemModel)) return true;
      return false;
    };

    const filtered = scored.filter((item) => {
      if (showingHiddenOnly ? !item.is_hidden : item.is_hidden) return false;
      if (yMin && (!item.year || item.year < yMin)) return false;
      if (yMax && (!item.year || item.year > yMax)) return false;
      if (selectedGens.size > 0 && !selectedGens.has(item.subgeneration) && !selectedGens.has(item.generation)) {
        return false;
      }
      if (!matchesSelectedModel(item.model)) return false;
      if (selectedBodies.size > 0 && !selectedBodies.has(item.body_style)) return false;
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
        const hay = `${item.title} ${item.location || ''} ${item.exterior_color || ''} ${item.vin || ''} ${item.model || ''} ${item.generation || ''} ${item.subgeneration || ''}`.toLowerCase();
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
      // Default: newest posted first (real published dates first, then undated listings)
      const aKnown = a.dom_known ? 1 : 0;
      const bKnown = b.dom_known ? 1 : 0;
      if (aKnown !== bKnown) return bKnown - aKnown;
      const aMs = a.posted_at ? new Date(a.posted_at).getTime() : new Date(a.first_seen_at || 0).getTime();
      const bMs = b.posted_at ? new Date(b.posted_at).getTime() : new Date(b.first_seen_at || 0).getTime();
      return bMs - aMs;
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
        new_today: filtered.filter((i) => i.dom_known && i.days_on_market === 0).length,
        saved_count: garageMap.size,
        hidden_count: hiddenSet.size,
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

  app.get('/api/listings/:id/comps', async (req, res) => {
    const id = req.params.id;
    const allActive = loadAllActive();
    const allSales = loadAllSales();
    const rawTarget = db.prepare('SELECT * FROM listings WHERE id = ?').get(id);
    if (!rawTarget) {
      return res.status(404).json({ error: 'Listing not found' });
    }
    const target = { ...rawTarget };
    const { userId } = await resolveUserId(req);
    const garageMap = await userStore.getGarageMapForUser(userId);
    const g = garageMap.get(target.id) || null;
    const scored = {
      ...scoreListing(target, allSales, allActive),
      image_url: upgradeImageUrl(target.image_url),
      subgeneration: inferSubgeneration(target.year, target.generation, `${target.title} ${target.raw_excerpt || ''}`),
      original_msrp: parseOriginalMsrp(`${target.title} ${target.raw_excerpt || ''}`) || (target.price_label === 'MSRP' ? target.price : null),
      is_saved: Boolean(g),
      garage: g,
    };
    const { usedSales, usedPeers, compScope } = findCompsForListing(target, allSales, allActive);
    const priceHistory = getPriceHistory(db, target.id);

    res.json({
      listing: scored,
      comp_scope: compScope,
      completed_sales: usedSales.slice(0, 12),
      active_peers: usedPeers.slice(0, 8).map((p) => scoreListing(p, allSales, allActive)),
      price_history: priceHistory,
    });
  });

  // Persistent My Garage watchlist endpoints (per-user when signed in, 'guest' otherwise)
  app.get('/api/garage', async (req, res) => {
    try {
      const allActive = loadAllActive();
      const allSales = loadAllSales();
      const { user, userId } = await resolveUserId(req);
      const entries = await userStore.getGarageEntries(userId);

      const items = [];
      for (const entry of entries) {
        let liveRow = db.prepare('SELECT * FROM listings WHERE id = ?').get(entry.listing_id);
        if (!liveRow && entry.snapshot && entry.snapshot.title && entry.snapshot.url) {
          upsertListing(db, {
            ...entry.snapshot,
            id: entry.listing_id,
            source: entry.snapshot.source || 'manual',
            source_name: entry.snapshot.source_name || 'Saved',
          });
          liveRow = db.prepare('SELECT * FROM listings WHERE id = ?').get(entry.listing_id);
        }
        const row = liveRow ? { ...liveRow } : entry.snapshot ? { ...entry.snapshot, id: entry.listing_id } : null;
        if (!row) continue;

        const scored = scoreListing(row, allSales, allActive);
        const priceChange =
          entry.saved_price != null && row.price != null ? row.price - entry.saved_price : null;
        items.push({
          ...scored,
          image_url: upgradeImageUrl(scored.image_url),
          subgeneration: inferSubgeneration(row.year, row.generation, `${row.title} ${row.raw_excerpt || ''}`),
          original_msrp:
            parseOriginalMsrp(`${row.title} ${row.raw_excerpt || ''}`) ||
            (row.price_label === 'MSRP' ? row.price : null),
          is_saved: true,
          garage: {
            listing_id: row.id,
            saved_at: entry.saved_at,
            saved_price: entry.saved_price,
            target_price: entry.target_price,
            status: entry.status,
            notes: entry.notes || '',
            price_change: priceChange,
          },
          price_history: getPriceHistory(db, row.id),
        });
      }

      res.json({ items, total: items.length, user, storage_backend: userStore.backend });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/garage/:id', async (req, res) => {
    try {
      const body = req.body || {};
      const { userId } = await resolveUserId(req);
      let liveRow = db.prepare('SELECT * FROM listings WHERE id = ?').get(req.params.id);
      if (!liveRow && body.snapshot && body.snapshot.id && body.snapshot.title && body.snapshot.url) {
        upsertListing(db, {
          ...body.snapshot,
          id: req.params.id,
          source: body.snapshot.source || 'manual',
          source_name: body.snapshot.source_name || 'Saved',
        });
        liveRow = db.prepare('SELECT * FROM listings WHERE id = ?').get(req.params.id);
      }
      if (!liveRow && !body.snapshot) return res.status(404).json({ error: 'Listing not found' });

      const snap = body.snapshot || (liveRow ? { ...liveRow } : null);
      const entry = await userStore.saveGarageEntry(userId, req.params.id, {
        saved_price: liveRow?.price ?? snap?.price ?? null,
        target_price: body.target_price ?? null,
        status: body.status || 'Watching',
        notes: body.notes || '',
        snapshot: snap,
      });
      res.status(201).json({ saved: true, garage: entry });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.patch('/api/garage/:id', async (req, res) => {
    try {
      const { userId } = await resolveUserId(req);
      const entry = await userStore.updateGarageItem(userId, req.params.id, req.body || {});
      if (!entry) return res.status(404).json({ error: 'Saved listing not found' });
      res.json({ updated: true, garage: entry });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/garage/:id', async (req, res) => {
    try {
      const { userId } = await resolveUserId(req);
      await userStore.removeGarageItem(userId, req.params.id);
      res.json({ removed: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Per-user hidden listings endpoints
  app.post('/api/hidden/:id', async (req, res) => {
    try {
      const { userId } = await resolveUserId(req);
      await userStore.hideListingForUser(userId, req.params.id);
      const hiddenSet = await userStore.getHiddenSetForUser(userId);
      res.status(201).json({ hidden: true, hidden_count: hiddenSet.size });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/hidden/:id', async (req, res) => {
    try {
      const { userId } = await resolveUserId(req);
      await userStore.unhideListingForUser(userId, req.params.id);
      const hiddenSet = await userStore.getHiddenSetForUser(userId);
      res.json({ hidden: false, hidden_count: hiddenSet.size });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/hidden', async (req, res) => {
    try {
      const { userId } = await resolveUserId(req);
      await userStore.unhideAllForUser(userId);
      res.json({ hidden_count: 0 });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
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

  async function runSyncAndAlerts() {
    const results = await syncAllSources(db);
    const newlyDiscovered = results.flatMap((r) => r.newly_discovered || []);
    let alertsTriggered = [];
    if (newlyDiscovered.length > 0) {
      const allActive = loadAllActive();
      const allSales = loadAllSales();
      const scoredNew = newlyDiscovered.map((l) => ({
        ...scoreListing(l, allSales, allActive),
        subgeneration: inferSubgeneration(l.year, l.generation, `${l.title} ${l.raw_excerpt || ''}`),
      }));
      alertsTriggered = await processAlertsForListings(db, scoredNew);
    }
    return { results, alerts_triggered: alertsTriggered };
  }

  app.post('/api/search-live', async (req, res) => {
    try {
      const filters = req.body || {};
      const found = await scrapeFilteredLive(filters);
      let inserted = 0;
      for (const l of found) {
        const existed = db.prepare('SELECT 1 FROM listings WHERE id = ?').get(l.id);
        upsertListing(db, l);
        if (!existed) inserted++;
      }
      res.json({ status: 'ok', found: found.length, newly_added: inserted });
    } catch (err) {
      res.status(500).json({ status: 'error', error: err.message });
    }
  });

  app.post('/api/sync', async (_req, res) => {
    try {
      if (!syncInFlight) {
        syncInFlight = runSyncAndAlerts().finally(() => {
          syncInFlight = null;
        });
      }
      const out = await syncInFlight;
      res.json({ status: 'ok', ...out });
    } catch (err) {
      res.status(500).json({ status: 'error', error: err.message });
    }
  });

  // Saved Search & Email Alerts API
  app.get('/api/alerts', (_req, res) => {
    const alerts = db
      .prepare('SELECT * FROM email_alerts ORDER BY id DESC')
      .all()
      .map((a) => ({
        ...a,
        filters: JSON.parse(a.filters_json || '{}'),
      }));
    const deliveries = db
      .prepare('SELECT * FROM alert_deliveries ORDER BY id DESC LIMIT 40')
      .all()
      .map((d) => ({ ...d }));

    res.json({
      smtp_configured: isSmtpConfigured(),
      refresh_interval_minutes: 60,
      alerts,
      deliveries,
    });
  });

  app.post('/api/alerts', async (req, res) => {
    const { email, label, filters = {}, frequency = 'hourly' } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address' });
    }
    const cleanLabel = String(label || 'Custom 911 Alert').trim();
    const now = new Date().toISOString();
    const info = db
      .prepare(
        'INSERT INTO email_alerts (email, label, filters_json, frequency, active, created_at) VALUES (?, ?, ?, ?, 1, ?)'
      )
      .run(cleanEmail, cleanLabel, JSON.stringify(filters), frequency, now);

    const created = {
      ...db.prepare('SELECT * FROM email_alerts WHERE id = ?').get(info.lastInsertRowid),
      filters,
    };

    // Immediately check existing listings against this new alert so the user sees matches right away
    const allActive = loadAllActive();
    const allSales = loadAllSales();
    const scoredAll = allActive.map((l) => ({
      ...scoreListing(l, allSales, allActive),
      subgeneration: inferSubgeneration(l.year, l.generation, `${l.title} ${l.raw_excerpt || ''}`),
    }));
    const triggered = await processAlertsForListings(db, scoredAll);

    res.status(201).json({
      alert: created,
      smtp_configured: isSmtpConfigured(),
      initial_matches: triggered.find((t) => t.alert_id === created.id)?.matched_count || 0,
    });
  });

  app.delete('/api/alerts/:id', (req, res) => {
    const id = Number(req.params.id);
    db.prepare('DELETE FROM alert_deliveries WHERE alert_id = ?').run(id);
    db.prepare('DELETE FROM email_alerts WHERE id = ?').run(id);
    res.json({ deleted: true });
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
    // Refresh live listings every 60 minutes (hourly) + process email alerts
    setInterval(() => {
      syncAllSources(db)
        .then(async (results) => {
          const newly = results.flatMap((r) => r.newly_discovered || []);
          if (newly.length > 0) {
            const allActive = db.prepare('SELECT * FROM listings WHERE active = 1').all().map((r) => ({ ...r }));
            const allSales = db.prepare('SELECT * FROM completed_sales').all().map((r) => ({ ...r }));
            const scoredNew = newly.map((l) => ({
              ...scoreListing(l, allSales, allActive),
              subgeneration: inferSubgeneration(l.year, l.generation, `${l.title} ${l.raw_excerpt || ''}`),
            }));
            await processAlertsForListings(db, scoredNew);
          }
        })
        .catch((e) => console.error('Hourly sync error:', e));
    }, 60 * 60 * 1000).unref();
  });
}

module.exports = { createApp };
