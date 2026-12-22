const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_DB_PATH = path.join(__dirname, '..', 'data', 'porsche911.db');

function openDatabase(dbPath = DEFAULT_DB_PATH) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS listings (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      source_name TEXT NOT NULL,
      listing_type TEXT NOT NULL DEFAULT 'dealer',
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      image_url TEXT,
      year INTEGER,
      generation TEXT,
      model TEXT,
      body_style TEXT,
      transmission TEXT,
      mileage INTEGER,
      price INTEGER,
      price_label TEXT DEFAULT 'Asking',
      no_reserve INTEGER DEFAULT 0,
      exterior_color TEXT,
      location TEXT,
      vin TEXT,
      posted_at TEXT NOT NULL,
      ends_at TEXT,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      active INTEGER DEFAULT 1,
      raw_excerpt TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_listings_active_posted ON listings(active, posted_at DESC);
    CREATE INDEX IF NOT EXISTS idx_listings_gen_model ON listings(generation, model);
    CREATE INDEX IF NOT EXISTS idx_listings_year ON listings(year);
    CREATE INDEX IF NOT EXISTS idx_listings_price ON listings(price);

    CREATE TABLE IF NOT EXISTS completed_sales (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      source_name TEXT NOT NULL,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      image_url TEXT,
      year INTEGER,
      generation TEXT,
      model TEXT,
      body_style TEXT,
      transmission TEXT,
      mileage INTEGER,
      sold_price INTEGER NOT NULL,
      sold INTEGER DEFAULT 1,
      sold_at TEXT,
      location TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_sales_gen_model ON completed_sales(generation, model);
    CREATE INDEX IF NOT EXISTS idx_sales_sold_at ON completed_sales(sold_at DESC);

    CREATE TABLE IF NOT EXISTS sync_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      source TEXT NOT NULL,
      status TEXT NOT NULL,
      listings_count INTEGER DEFAULT 0,
      sales_count INTEGER DEFAULT 0,
      error TEXT
    );

    CREATE TABLE IF NOT EXISTS saved_garage (
      listing_id TEXT PRIMARY KEY,
      saved_at TEXT NOT NULL,
      saved_price INTEGER,
      target_price INTEGER,
      status TEXT NOT NULL DEFAULT 'Watching',
      notes TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS price_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      listing_id TEXT NOT NULL,
      price INTEGER NOT NULL,
      recorded_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_price_history_listing ON price_history(listing_id, recorded_at ASC);

    CREATE TABLE IF NOT EXISTS email_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL,
      label TEXT NOT NULL,
      filters_json TEXT NOT NULL,
      frequency TEXT NOT NULL DEFAULT 'hourly',
      active INTEGER DEFAULT 1,
      created_at TEXT NOT NULL,
      last_sent_at TEXT
    );

    CREATE TABLE IF NOT EXISTS alert_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      alert_id INTEGER NOT NULL,
      email TEXT NOT NULL,
      listing_id TEXT NOT NULL,
      listing_title TEXT NOT NULL,
      listing_url TEXT NOT NULL,
      listing_price INTEGER,
      value_score INTEGER,
      delivery_status TEXT NOT NULL,
      sent_at TEXT NOT NULL,
      UNIQUE(alert_id, listing_id)
    );
  `);

  // On fresh public deploys (e.g. Render/Railway), pre-populate from data/seed.json so listings appear immediately
  if (dbPath !== ':memory:') {
    const countRow = db.prepare('SELECT COUNT(*) as n FROM listings').get();
    const seedPath = path.join(__dirname, '..', 'data', 'seed.json');
    if (countRow && countRow.n === 0 && fs.existsSync(seedPath)) {
      try {
        const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
        for (const l of seed.listings || []) upsertListing(db, l);
        for (const s of seed.sales || []) upsertCompletedSale(db, s);
      } catch {
        // ignore seed errors on boot
      }
    }
  }

  return db;
}

function upsertListing(db, item) {
  const now = new Date().toISOString();
  const postedAt = item.posted_at || '';
  const stmt = db.prepare(`
    INSERT INTO listings (
      id, source, source_name, listing_type, title, url, image_url,
      year, generation, model, body_style, transmission, mileage,
      price, price_label, no_reserve, exterior_color, location, vin,
      posted_at, ends_at, first_seen_at, last_seen_at, active, raw_excerpt
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, 1, ?
    )
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      url = excluded.url,
      image_url = COALESCE(excluded.image_url, listings.image_url),
      year = COALESCE(excluded.year, listings.year),
      generation = COALESCE(excluded.generation, listings.generation),
      model = COALESCE(excluded.model, listings.model),
      body_style = COALESCE(excluded.body_style, listings.body_style),
      transmission = CASE
        WHEN excluded.transmission IS NOT NULL AND excluded.transmission != 'Unknown'
        THEN excluded.transmission
        ELSE listings.transmission
      END,
      mileage = COALESCE(excluded.mileage, listings.mileage),
      price = COALESCE(excluded.price, listings.price),
      price_label = COALESCE(excluded.price_label, listings.price_label),
      no_reserve = excluded.no_reserve,
      exterior_color = COALESCE(excluded.exterior_color, listings.exterior_color),
      location = COALESCE(excluded.location, listings.location),
      vin = COALESCE(excluded.vin, listings.vin),
      posted_at = CASE
        WHEN excluded.posted_at != '' AND (listings.posted_at = '' OR excluded.posted_at < listings.posted_at)
        THEN excluded.posted_at
        ELSE listings.posted_at
      END,
      ends_at = COALESCE(excluded.ends_at, listings.ends_at),
      last_seen_at = excluded.last_seen_at,
      active = 1,
      raw_excerpt = COALESCE(excluded.raw_excerpt, listings.raw_excerpt)
  `);

  stmt.run(
    item.id,
    item.source,
    item.source_name,
    item.listing_type || 'dealer',
    item.title,
    item.url,
    item.image_url || null,
    item.year || null,
    item.generation || null,
    item.model || null,
    item.body_style || null,
    item.transmission || 'Unknown',
    item.mileage != null ? item.mileage : null,
    item.price != null ? item.price : null,
    item.price_label || 'Asking',
    item.no_reserve ? 1 : 0,
    item.exterior_color || null,
    item.location || null,
    item.vin || null,
    postedAt,
    item.ends_at || null,
    now,
    now,
    item.raw_excerpt || null
  );

  if (item.price != null && item.price > 0) {
    const last = db
      .prepare('SELECT price FROM price_history WHERE listing_id = ? ORDER BY id DESC LIMIT 1')
      .get(item.id);
    if (!last || last.price !== item.price) {
      db.prepare('INSERT INTO price_history (listing_id, price, recorded_at) VALUES (?, ?, ?)').run(
        item.id,
        item.price,
        now
      );
    }
  }
}

function upsertCompletedSale(db, sale) {
  const stmt = db.prepare(`
    INSERT INTO completed_sales (
      id, source, source_name, title, url, image_url,
      year, generation, model, body_style, transmission,
      mileage, sold_price, sold, sold_at, location
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      sold_price = excluded.sold_price,
      sold = excluded.sold,
      sold_at = COALESCE(excluded.sold_at, completed_sales.sold_at),
      mileage = COALESCE(excluded.mileage, completed_sales.mileage),
      transmission = CASE
        WHEN excluded.transmission IS NOT NULL AND excluded.transmission != 'Unknown'
        THEN excluded.transmission
        ELSE completed_sales.transmission
      END
  `);

  stmt.run(
    sale.id,
    sale.source,
    sale.source_name,
    sale.title,
    sale.url,
    sale.image_url || null,
    sale.year || null,
    sale.generation || null,
    sale.model || null,
    sale.body_style || null,
    sale.transmission || 'Unknown',
    sale.mileage != null ? sale.mileage : null,
    sale.sold_price,
    sale.sold ? 1 : 0,
    sale.sold_at || null,
    sale.location || null
  );
}

function markStaleListingsInactive(db, source, seenIds) {
  if (!seenIds || seenIds.length === 0) return;
  const placeholders = seenIds.map(() => '?').join(',');
  db.prepare(
    `UPDATE listings SET active = 0 WHERE source = ? AND active = 1 AND id NOT IN (${placeholders})`
  ).run(source, ...seenIds);
}

function recordSyncRun(db, run) {
  db.prepare(`
    INSERT INTO sync_runs (started_at, finished_at, source, status, listings_count, sales_count, error)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    run.started_at,
    run.finished_at || new Date().toISOString(),
    run.source,
    run.status,
    run.listings_count || 0,
    run.sales_count || 0,
    run.error || null
  );
}

function getLatestSyncBySource(db) {
  const rows = db.prepare(`
    SELECT s.*
    FROM sync_runs s
    INNER JOIN (
      SELECT source, MAX(id) AS max_id
      FROM sync_runs
      GROUP BY source
    ) latest ON s.id = latest.max_id
    ORDER BY s.source
  `).all();
  return rows.map((r) => ({ ...r }));
}

function saveToGarage(db, listingId, { target_price = null, status = 'Watching', notes = '' } = {}) {
  const listing = db.prepare('SELECT id, price FROM listings WHERE id = ?').get(listingId);
  if (!listing) return null;
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO saved_garage (listing_id, saved_at, saved_price, target_price, status, notes)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(listing_id) DO UPDATE SET
      target_price = COALESCE(excluded.target_price, saved_garage.target_price),
      status = COALESCE(excluded.status, saved_garage.status),
      notes = CASE WHEN excluded.notes != '' THEN excluded.notes ELSE saved_garage.notes END
  `).run(listingId, now, listing.price != null ? listing.price : null, target_price, status, notes);
  return { ...db.prepare('SELECT * FROM saved_garage WHERE listing_id = ?').get(listingId) };
}

function updateGarageEntry(db, listingId, { target_price, status, notes } = {}) {
  const existing = db.prepare('SELECT * FROM saved_garage WHERE listing_id = ?').get(listingId);
  if (!existing) return null;
  const nextTarget = target_price !== undefined ? (target_price === '' || target_price === null ? null : Number(target_price)) : existing.target_price;
  const nextStatus = status !== undefined && status ? String(status) : existing.status;
  const nextNotes = notes !== undefined ? String(notes) : existing.notes;
  db.prepare('UPDATE saved_garage SET target_price = ?, status = ?, notes = ? WHERE listing_id = ?').run(
    nextTarget,
    nextStatus,
    nextNotes,
    listingId
  );
  return { ...db.prepare('SELECT * FROM saved_garage WHERE listing_id = ?').get(listingId) };
}

function removeFromGarage(db, listingId) {
  db.prepare('DELETE FROM saved_garage WHERE listing_id = ?').run(listingId);
}

function getGarageMap(db) {
  const rows = db.prepare('SELECT * FROM saved_garage').all();
  const map = new Map();
  for (const r of rows) map.set(r.listing_id, { ...r });
  return map;
}

function getPriceHistory(db, listingId) {
  return db
    .prepare('SELECT price, recorded_at FROM price_history WHERE listing_id = ? ORDER BY id ASC')
    .all(listingId)
    .map((r) => ({ ...r }));
}

module.exports = {
  openDatabase,
  upsertListing,
  upsertCompletedSale,
  markStaleListingsInactive,
  recordSyncRun,
  getLatestSyncBySource,
  saveToGarage,
  updateGarageEntry,
  removeFromGarage,
  getGarageMap,
  getPriceHistory,
};
