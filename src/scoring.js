const EXPECTED_GEN_MILEAGE = {
  '992': 10000,
  '991': 32000,
  '997': 52000,
  '996': 72000,
  '993': 68000,
  '964': 85000,
  'G-Series': 95000,
  Longhood: 80000,
};

// Fallback baseline values (USD) only used if a rare generation/model has < 2 live comps in DB
const FALLBACK_BASELINES = {
  '992:GT3 RS': 365000,
  '992:GT3 Touring': 265000,
  '992:GT3': 245000,
  '992:S/T': 495000,
  '992:Dakar': 330000,
  '992:Turbo S': 235000,
  '992:Turbo': 195000,
  '992:Carrera GTS': 168000,
  '992:Carrera 4 GTS': 175000,
  '992:Targa 4 GTS': 185000,
  '992:Targa 4S': 168000,
  '992:Carrera S': 142000,
  '992:Carrera 4S': 148000,
  '992:Carrera T': 138000,
  '992:Carrera': 122000,
  '991:GT2 RS': 360000,
  '991:GT3 RS': 225000,
  '991:GT3 Touring': 215000,
  '991:GT3': 175000,
  '991:Turbo S': 155000,
  '991:Turbo': 132000,
  '991:Carrera GTS': 118000,
  '991:Carrera 4 GTS': 124000,
  '991:Targa 4 GTS': 135000,
  '991:Targa 4S': 115000,
  '991:Carrera S': 92000,
  '991:Carrera 4S': 96000,
  '991:Carrera T': 102000,
  '991:Carrera': 78000,
  '997:GT3 RS': 250000,
  '997:GT3': 160000,
  '997:GT2': 240000,
  '997:Turbo S': 135000,
  '997:Turbo': 108000,
  '997:Carrera GTS': 96000,
  '997:Carrera S': 62000,
  '997:Carrera 4S': 66000,
  '997:Carrera': 50000,
  '996:GT3': 115000,
  '996:GT2': 185000,
  '996:Turbo': 68000,
  '996:Carrera 4S': 44000,
  '996:Carrera': 32000,
  '993:Turbo': 210000,
  '993:Carrera 4S': 125000,
  '993:Carrera S': 130000,
  '993:Carrera': 88000,
  '964:Turbo': 195000,
  '964:Carrera RS': 260000,
  '964:Carrera 4': 92000,
  '964:Carrera': 98000,
  'G-Series:Turbo': 165000,
  'G-Series:Carrera': 76000,
  'G-Series:SC': 64000,
  'Longhood:Classic': 115000,
};

function modelTier(model = '') {
  const m = String(model);
  if (/GT2|GT3|S\/T|Sport Classic|Speedster|Carrera RS/i.test(m)) return 'GT';
  if (/Turbo/i.test(m)) return 'Turbo';
  if (/GTS|Dakar/i.test(m)) return 'GTS';
  if (/\bS\b|4S|Carrera T/i.test(m)) return 'S';
  return 'Base';
}

function weightedMedian(entries) {
  if (!entries.length) return null;
  const sorted = [...entries].sort((a, b) => a.value - b.value);
  const totalWeight = sorted.reduce((sum, e) => sum + e.weight, 0);
  let acc = 0;
  for (const e of sorted) {
    acc += e.weight;
    if (acc >= totalWeight / 2) return e.value;
  }
  return sorted[sorted.length - 1].value;
}

function computeDaysOnMarket(postedAt, endsAt, listingType, nowMs = Date.now(), firstSeenAt = null) {
  let days = null;
  let domLabel = 'Date N/A';
  let domKnown = false;

  if (postedAt) {
    const postedMs = new Date(postedAt).getTime();
    if (!Number.isNaN(postedMs)) {
      domKnown = true;
      const diffMs = Math.max(0, nowMs - postedMs);
      days = Math.floor(diffMs / (24 * 60 * 60 * 1000));
      if (days === 0) {
        const hours = Math.floor(diffMs / (60 * 60 * 1000));
        domLabel = hours <= 1 ? 'Just posted' : `New Today (${hours}h)`;
      } else if (days === 1) {
        domLabel = '1d on market';
      } else {
        domLabel = `${days}d on market`;
      }
    }
  } else if (firstSeenAt) {
    const seenMs = new Date(firstSeenAt).getTime();
    if (!Number.isNaN(seenMs)) {
      const trackedDays = Math.floor(Math.max(0, nowMs - seenMs) / (24 * 60 * 60 * 1000));
      domLabel = trackedDays >= 1 ? `Tracked ${trackedDays}d` : 'Date N/A';
    }
  }

  let hoursLeft = null;
  let timeLeftLabel = null;
  if (listingType === 'auction' && endsAt) {
    const endMs = new Date(endsAt).getTime();
    if (!Number.isNaN(endMs)) {
      const remMs = endMs - nowMs;
      hoursLeft = remMs / (60 * 60 * 1000);
      if (remMs <= 0) {
        timeLeftLabel = 'Ended';
      } else if (hoursLeft < 24) {
        timeLeftLabel = `${Math.max(1, Math.round(hoursLeft))}h left`;
      } else {
        timeLeftLabel = `${Math.ceil(hoursLeft / 24)}d left`;
      }
    }
  }

  return { days_on_market: days, dom_label: domLabel, dom_known: domKnown, hours_left: hoursLeft, time_left_label: timeLeftLabel };
}

const SIX_MONTHS_MS = 180 * 24 * 60 * 60 * 1000;

function isWithinSixMonths(soldAt, nowMs) {
  if (!soldAt) return true;
  const ts = new Date(soldAt).getTime();
  if (Number.isNaN(ts)) return true;
  return nowMs - ts <= SIX_MONTHS_MS;
}

function saleRecencyWeight(sale, nowMs) {
  const baseSold = sale.sold ? 1.5 : 0.9;
  if (!sale.sold_at) return baseSold * 0.75;
  const ts = new Date(sale.sold_at).getTime();
  if (Number.isNaN(ts)) return baseSold * 0.75;
  const ageDays = Math.max(0, (nowMs - ts) / (24 * 60 * 60 * 1000));
  if (ageDays <= 60) return baseSold;
  if (ageDays <= 120) return Number((baseSold * 0.8).toFixed(2));
  return Number((baseSold * 0.6).toFixed(2));
}

function findCompsForListing(listing, completedSales, activeListings, nowMs = Date.now()) {
  const gen = listing.generation;
  const model = listing.model;
  const tier = modelTier(model);

  // Filter completed auction/classic.com sales to the last 6 months (180 days)
  const recentSales = completedSales.filter(
    (s) => s.sold_price >= 5000 && isWithinSixMonths(s.sold_at, nowMs)
  );
  const exactSales = recentSales.filter((s) => s.generation === gen && s.model === model);
  const tierSales = recentSales.filter((s) => s.generation === gen && modelTier(s.model) === tier);
  const genSales = recentSales.filter((s) => s.generation === gen);

  // Filter fixed-price active peers (excluding self and live auctions)
  const fixedPeers = activeListings.filter(
    (a) => a.id !== listing.id && a.listing_type !== 'auction' && a.price >= 5000
  );
  const exactPeers = fixedPeers.filter((a) => a.generation === gen && a.model === model);
  const tierPeers = fixedPeers.filter((a) => a.generation === gen && modelTier(a.model) === tier);

  let usedSales = exactSales;
  let usedPeers = exactPeers;
  let compScope = `${gen} ${model}`;

  if (exactSales.length + exactPeers.length < 3) {
    usedSales = tierSales;
    usedPeers = tierPeers;
    compScope = `${gen} ${tier}-tier`;
  }
  if (usedSales.length + usedPeers.length < 3) {
    usedSales = genSales;
    usedPeers = fixedPeers.filter((a) => a.generation === gen);
    compScope = `${gen} generation`;
  }

  return { usedSales, usedPeers, compScope };
}

function scoreListing(listing, completedSales, activeListings, nowMs = Date.now()) {
  const dom = computeDaysOnMarket(listing.posted_at, listing.ends_at, listing.listing_type, nowMs, listing.first_seen_at);
  const { usedSales, usedPeers, compScope } = findCompsForListing(listing, completedSales, activeListings, nowMs);

  const weightedValues = [];
  const compYears = [];

  for (const s of usedSales) {
    weightedValues.push({ value: s.sold_price, weight: saleRecencyWeight(s, nowMs) });
    if (s.year) compYears.push(s.year);
  }
  for (const p of usedPeers) {
    // Discount asking prices slightly (4%) to align with actual transaction values
    weightedValues.push({ value: Math.round(p.price * 0.96), weight: 0.75 });
    if (p.year) compYears.push(p.year);
  }

  const fallbackKey = `${listing.generation}:${listing.model}`;
  let baseMarketValue = weightedMedian(weightedValues);
  let usedFallback = false;

  if (!baseMarketValue || weightedValues.length < 2) {
    const fb = FALLBACK_BASELINES[fallbackKey] || FALLBACK_BASELINES[`${listing.generation}:Carrera`] || 95000;
    baseMarketValue = baseMarketValue ? Math.round(baseMarketValue * 0.6 + fb * 0.4) : fb;
    usedFallback = true;
  }

  const factors = [];
  let multiplier = 1.0;

  // 1. Body style adjustment
  if (listing.body_style === 'Cabriolet' && ['992', '991', '997', '996'].includes(listing.generation)) {
    multiplier *= 0.95;
    factors.push({ label: 'Cabriolet body', impact_pct: -5 });
  } else if (listing.body_style === 'Targa' && ['992', '991', '997'].includes(listing.generation)) {
    multiplier *= 1.05;
    factors.push({ label: 'Targa body', impact_pct: +5 });
  } else if (listing.body_style === 'Speedster') {
    multiplier *= 1.25;
    factors.push({ label: 'Speedster rarity', impact_pct: +25 });
  }

  // 2. Transmission adjustment (Manual commands a real 911 premium on modern water-cooled cars)
  if (listing.transmission === 'Manual' && ['992', '991', '997'].includes(listing.generation)) {
    multiplier *= 1.07;
    factors.push({ label: 'Manual transmission', impact_pct: +7 });
  } else if (listing.transmission === 'Tiptronic') {
    multiplier *= 0.88;
    factors.push({ label: 'Tiptronic', impact_pct: -12 });
  }

  // 3. Mileage adjustment vs generation expected mileage
  const expectedMi = EXPECTED_GEN_MILEAGE[listing.generation] || 45000;
  if (listing.mileage != null && listing.mileage >= 0) {
    const ratio = (expectedMi - listing.mileage) / Math.max(expectedMi, 15000);
    // Clamp adjustment between -20% and +16%
    const miAdjPct = Math.max(-20, Math.min(16, Math.round(ratio * 14)));
    if (Math.abs(miAdjPct) >= 2) {
      multiplier *= 1 + miAdjPct / 100;
      factors.push({
        label: miAdjPct > 0 ? 'Low mileage' : 'Higher mileage',
        impact_pct: miAdjPct,
      });
    }
  }

  // 4. Year adjustment relative to comp median year
  if (listing.year && compYears.length >= 2) {
    const sortedY = [...compYears].sort((a, b) => a - b);
    const medYear = sortedY[Math.floor(sortedY.length / 2)];
    const yDiff = listing.year - medYear;
    const yAdjPct = Math.max(-10, Math.min(10, Math.round(yDiff * 2.5)));
    if (Math.abs(yAdjPct) >= 2) {
      multiplier *= 1 + yAdjPct / 100;
      factors.push({ label: `${listing.year} model year`, impact_pct: yAdjPct });
    }
  }

  const estimatedMarketValue = Math.round((baseMarketValue * multiplier) / 500) * 500;

  let valueScore = null;
  let valueBadge = 'Unpriced';
  let priceDelta = null;
  let priceDeltaPct = null;
  let isEarlyAuction = false;

  if (listing.price != null && listing.price > 0) {
    priceDelta = estimatedMarketValue - listing.price;
    priceDeltaPct = Math.round((priceDelta / estimatedMarketValue) * 100);

    if (listing.listing_type === 'auction') {
      isEarlyAuction = dom.hours_left != null && dom.hours_left > 48;
      if (isEarlyAuction) {
        // Early auctions naturally have low bids — score neutrally around 65–80 and label clearly
        valueScore = Math.max(40, Math.min(82, Math.round(70 + Math.min(12, priceDeltaPct * 0.2))));
        valueBadge = priceDeltaPct < -5 ? 'Bidding High' : 'Early Bid';
      } else {
        // Late auction (<48h left): meaningful deal signal
        valueScore = Math.max(15, Math.min(96, Math.round(72 + priceDeltaPct * 1.1)));
        if (valueScore >= 85) valueBadge = 'Auction Watch';
        else if (valueScore >= 72) valueBadge = 'Fair Bid';
        else if (valueScore >= 55) valueBadge = 'Near Market';
        else valueBadge = 'Bidding High';
      }
    } else {
      // Fixed-price listing (Dealer, CPO, Private Party)
      const domBonus = dom.days_on_market >= 30 ? 4 : dom.days_on_market >= 14 ? 2 : 0;
      if (domBonus > 0) {
        factors.push({ label: `${dom.days_on_market}d on market leverage`, impact_pct: domBonus });
      }
      valueScore = Math.max(15, Math.min(99, Math.round(72 + priceDeltaPct * 1.35 + domBonus)));
      if (valueScore >= 88) valueBadge = 'Great Value';
      else if (valueScore >= 77) valueBadge = 'Good Value';
      else if (valueScore >= 64) valueBadge = 'Fair Market';
      else if (valueScore >= 50) valueBadge = 'Above Market';
      else valueBadge = 'Overpriced';
    }
  }

  return {
    ...listing,
    ...dom,
    estimated_market_value: estimatedMarketValue,
    price_delta: priceDelta,
    price_delta_pct: priceDeltaPct,
    value_score: valueScore,
    value_badge: valueBadge,
    is_early_auction: isEarlyAuction,
    comp_count: usedSales.length + usedPeers.length,
    sales_comp_count: usedSales.length,
    peer_comp_count: usedPeers.length,
    comp_scope: usedFallback ? `${compScope} (blended)` : compScope,
    valuation_factors: factors,
  };
}

module.exports = {
  scoreListing,
  findCompsForListing,
  computeDaysOnMarket,
  modelTier,
  weightedMedian,
};
