const { scrapeBaT } = require('./bat');
const { scrapeRennlist } = require('./rennlist');
const { scrapePCarMarket } = require('./pcarmarket');
const {
  scrapeAutotraderBrowser,
  scrapeCarsAndBidsBrowser,
  scrapePcaMartBrowser,
  scrapePorscheFinderBrowser,
  scrapeHemmingsBrowser,
  scrapeAutoTempestBrowser,
  scrapeTrueCarBrowser,
  scrapeDupontRegistryBrowser,
  scrapeClassicComBrowser,
} = require('./browser');
const {
  upsertListing,
  upsertCompletedSale,
  markStaleListingsInactive,
  recordSyncRun,
} = require('../db');

const HTTP_SOURCES = [
  { key: 'bringatrailer', name: 'Bring a Trailer', fn: scrapeBaT, mode: 'http' },
  { key: 'rennlist', name: 'Rennlist', fn: scrapeRennlist, mode: 'http' },
  { key: 'pcarmarket', name: 'PCarMarket', fn: scrapePCarMarket, mode: 'http' },
];

const BROWSER_SOURCES = [
  { key: 'classic_com', name: 'Classic.com', fn: scrapeClassicComBrowser, mode: 'browser' },
  { key: 'autotempest', name: 'AutoTempest', fn: scrapeAutoTempestBrowser, mode: 'browser' },
  { key: 'cars_and_bids', name: 'Cars & Bids', fn: scrapeCarsAndBidsBrowser, mode: 'browser' },
  { key: 'porsche_finder', name: 'Porsche Finder', fn: scrapePorscheFinderBrowser, mode: 'browser' },
  { key: 'truecar', name: 'TrueCar', fn: scrapeTrueCarBrowser, mode: 'browser' },
  { key: 'dupont_registry', name: 'duPont REGISTRY', fn: scrapeDupontRegistryBrowser, mode: 'browser' },
  { key: 'hemmings', name: 'Hemmings', fn: scrapeHemmingsBrowser, mode: 'browser' },
  { key: 'pca_mart', name: 'PCA Mart', fn: scrapePcaMartBrowser, mode: 'browser' },
  { key: 'autotrader', name: 'Autotrader', fn: scrapeAutotraderBrowser, mode: 'browser' },
];

const LIVE_SOURCES = [...HTTP_SOURCES, ...BROWSER_SOURCES];

async function runSingleSource(db, src) {
  const started_at = new Date().toISOString();
  try {
    const { listings = [], sales = [] } = await src.fn();
    const seenIds = [];
    const newlyInserted = [];
    for (const l of listings) {
      const existed = db.prepare('SELECT 1 FROM listings WHERE id = ?').get(l.id);
      upsertListing(db, l);
      seenIds.push(l.id);
      if (!existed) newlyInserted.push(l);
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
      mode: src.mode,
      status: 'ok',
      listings_count: listings.length,
      sales_count: sales.length,
      newly_discovered: newlyInserted,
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
      mode: src.mode,
      status: 'error',
      error: err.message || String(err),
      newly_discovered: [],
    };
  }
}

async function syncAllSources(db, { includeBrowser = true } = {}) {
  const httpResults = await Promise.all(HTTP_SOURCES.map((src) => runSingleSource(db, src)));
  const browserResults = [];
  if (includeBrowser) {
    for (const src of BROWSER_SOURCES) {
      browserResults.push(await runSingleSource(db, src));
    }
  }
  return [...httpResults, ...browserResults];
}

module.exports = { syncAllSources, LIVE_SOURCES, HTTP_SOURCES, BROWSER_SOURCES };
