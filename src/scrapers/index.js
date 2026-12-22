const { scrapeBaT } = require('./bat');
const { scrapePorscheFinder } = require('./porscheFinder');
const { scrapeRennlist } = require('./rennlist');
const { scrapePCarMarket } = require('./pcarmarket');
const {
  upsertListing,
  upsertCompletedSale,
  markStaleListingsInactive,
  recordSyncRun,
} = require('../db');

const LIVE_SOURCES = [
  { key: 'bringatrailer', name: 'Bring a Trailer', fn: scrapeBaT },
  { key: 'porsche_finder', name: 'Porsche Finder', fn: scrapePorscheFinder },
  { key: 'rennlist', name: 'Rennlist', fn: scrapeRennlist },
  { key: 'pcarmarket', name: 'PCarMarket', fn: scrapePCarMarket },
];

async function syncAllSources(db) {
  const results = await Promise.all(
    LIVE_SOURCES.map(async (src) => {
      const started_at = new Date().toISOString();
      try {
        const { listings = [], sales = [] } = await src.fn();
        const seenIds = [];
        for (const l of listings) {
          upsertListing(db, l);
          seenIds.push(l.id);
        }
        if (seenIds.length > 0) {
          markStaleListingsInactive(db, src.key, seenIds);
        }
        for (const s of sales) {
          upsertCompletedSale(db, s);
        }
        recordSyncRun(db, {
          started_at,
          finished_at: new Date().toISOString(),
          source: src.key,
          status: 'ok',
          listings_count: listings.length,
          sales_count: sales.length,
        });
        return {
          source: src.key,
          name: src.name,
          status: 'ok',
          listings_count: listings.length,
          sales_count: sales.length,
        };
      } catch (err) {
        recordSyncRun(db, {
          started_at,
          finished_at: new Date().toISOString(),
          source: src.key,
          status: 'error',
          listings_count: 0,
          sales_count: 0,
          error: err.message || String(err),
        });
        return {
          source: src.key,
          name: src.name,
          status: 'error',
          error: err.message || String(err),
        };
      }
    })
  );

  return results;
}

module.exports = { syncAllSources, LIVE_SOURCES };
