const NON_CAR_PATTERNS = [
  /^\s*(wanted|wtb|iso)\b/i,
  /\b(wheels?|rims?|tires?|seats?|steering\s+wheel|exhaust|bumper|spoiler|wing|headlights?|taillights?|engine\s+only|transmission\s+only|luggage|poster|sign|watch|book|manual\s+set|tool\s+kit|diecast|model\s+car|kiddie|pedal\s+car|memorabilia|clock|neon|banner|artwork|lithograph|brochure|parts?\s+lot|hardtop\s+only|fuchs\s+wheels?|bbs\s+wheels?)\b/i,
];

const NON_911_PORSCHE_PATTERNS = [
  /\b(cayenne|macan|panamera|taycan|boxster|cayman|718|914|924|928|944|968|356|918\s+spyder|carrera\s+gt|959)\b/i,
];

function isPorsche911(title = '', excerpt = '') {
  const t = String(title || '').trim();
  if (!t) return false;
  // Filter out non-car parts/memorabilia in title
  for (const pat of NON_CAR_PATTERNS) {
    if (pat.test(t)) return false;
  }
  // Filter out other Porsche models unless 911 is explicitly the subject
  for (const pat of NON_911_PORSCHE_PATTERNS) {
    if (pat.test(t) && !/\b(911|992|991|997|996|993|964)\b/i.test(t)) return false;
  }
  // Must mention 911 or a 911 chassis code (and if no 911, must mention Porsche + chassis code)
  const has911 = /\b911\b/i.test(t);
  const hasChassis = /\b(992(\.[12])?|991(\.[12])?|997(\.[12])?|996(\.[12])?|993|964)\b/i.test(t);
  const hasPorscheOr911Trim = /\b(porsche|carrera|targa|gt3|gt2|turbo\s+s|dakar|speedster)\b/i.test(t);
  if (has911) return true;
  if (hasChassis && hasPorscheOr911Trim) return true;
  // Also accept titles on Porsche-only forums like "2018 GT3 Touring 6-Speed"
  if (/\b(gt3|gt2|carrera\s+(s|4|4s|gts|t|rs)|targa\s+(4|4s|4\s+gts))\b/i.test(t) && !NON_911_PORSCHE_PATTERNS.some((p) => p.test(t))) {
    return true;
  }
  return false;
}

function parseYear(text = '') {
  const matches = String(text).match(/\b(196[4-9]|19[7-9]\d|20[0-2]\d)\b/g);
  if (!matches) return null;
  for (const m of matches) {
    const y = Number(m);
    if (y >= 1964 && y <= 2027) return y;
  }
  return null;
}

function inferGeneration(year, text = '') {
  const s = String(text);
  // Explicit chassis codes win (handles overlap years like 2012, 2019, 1998)
  if (/\b992(\.[12])?\b/i.test(s)) return '992';
  if (/\b991(\.[12])?\b/i.test(s)) return '991';
  if (/\b997(\.[12])?\b/i.test(s)) return '997';
  if (/\b996(\.[12])?\b/i.test(s)) return '996';
  if (/\b993\b/i.test(s)) return '993';
  if (/\b964\b/i.test(s)) return '964';
  if (/\b(g-series|impact\s+bumper|911\s*sc|carrera\s+3\.2)\b/i.test(s)) return 'G-Series';
  if (/\b(longhood|f-series|911[tes]\b)/i.test(s)) return 'Longhood';

  if (!year) return 'Unknown';
  if (year >= 2020) return '992';
  if (year === 2019) return /\b(gt3|gt2|speedster|t\b)\b/i.test(s) ? '991' : '992';
  if (year >= 2013 && year <= 2018) return '991';
  if (year === 2012) return /\b(turbo|gt3|gt2|gts)\b/i.test(s) ? '997' : '991';
  if (year >= 2005 && year <= 2011) return '997';
  if (year >= 1999 && year <= 2004) return '996';
  if (year >= 1995 && year <= 1998) return '993';
  if (year >= 1989 && year <= 1994) return '964';
  if (year >= 1974 && year <= 1988) return 'G-Series';
  if (year >= 1964 && year <= 1973) return 'Longhood';
  return 'Unknown';
}

function inferSubgeneration(year, generation, text = '') {
  const s = String(text);
  // Explicit dot-subgen in title/text always wins
  if (/\b992\.2\b/i.test(s)) return '992.2';
  if (/\b992\.1\b/i.test(s)) return '992.1';
  if (/\b991\.2\b/i.test(s)) return '991.2';
  if (/\b991\.1\b/i.test(s)) return '991.1';
  if (/\b997\.2\b/i.test(s)) return '997.2';
  if (/\b997\.1\b/i.test(s)) return '997.1';
  if (/\b996\.2\b/i.test(s)) return '996.2';
  if (/\b996\.1\b/i.test(s)) return '996.1';

  const gen = generation && generation !== 'Unknown' ? generation : inferGeneration(year, s);
  if (gen === '992') {
    if (year && year >= 2025) return '992.2';
    return '992.1';
  }
  if (gen === '991') {
    if (year && year >= 2017) return '991.2';
    return '991.1';
  }
  if (gen === '997') {
    if (year && year >= 2009) return '997.2';
    return '997.1';
  }
  if (gen === '996') {
    if (year && year >= 2002) return '996.2';
    return '996.1';
  }
  return gen;
}

function parseModel(text = '', year = null) {
  const s = String(text);
  if (/\bgt2\s*rs\b/i.test(s)) return 'GT2 RS';
  if (/\bgt2\b/i.test(s)) return 'GT2';
  if (/\bgt3\s*rs\b/i.test(s)) return 'GT3 RS';
  if (/\bgt3\b/i.test(s) && /\btouring\b/i.test(s)) return 'GT3 Touring';
  if (/\bgt3\b/i.test(s)) return 'GT3';
  if (/\b911\s+s\/t\b|\bs\/t\b/i.test(s)) return 'S/T';
  if (/\bdakar\b/i.test(s)) return 'Dakar';
  if (/\bsport\s+classic\b/i.test(s)) return 'Sport Classic';
  if (/\bspeedster\b/i.test(s)) return 'Speedster';
  if (/\bturbo\s+s\b/i.test(s)) return 'Turbo S';
  if (/\bturbo\b|\b930\b/i.test(s) && !/\bturbo\s*look\b/i.test(s)) return 'Turbo';
  if (/\btarga\s+4\s*gts\b/i.test(s)) return 'Targa 4 GTS';
  if (/\btarga\s+4s\b/i.test(s)) return 'Targa 4S';
  if (/\btarga\s+4\b/i.test(s)) return 'Targa 4';
  if (/\bcarrera\s+4\s*gts\b|\b4\s*gts\b/i.test(s)) return 'Carrera 4 GTS';
  if (/\bcarrera\s+gts\b|\bgts\b/i.test(s)) return 'Carrera GTS';
  if (/\bcarrera\s+t\b|\b911\s+t\b/i.test(s)) return 'Carrera T';
  if (/\bcarrera\s+rs\b|\brs\s+america\b/i.test(s)) return 'Carrera RS';
  if (/\bcarrera\s+4s\b|\bc4s\b/i.test(s)) return 'Carrera 4S';
  if (/\bcarrera\s+s\b|\bc2s\b/i.test(s)) return 'Carrera S';
  if (/\bcarrera\s+4\b|\bc4\b/i.test(s)) return 'Carrera 4';
  if (/\b911\s*sc\b|\bsc\b/i.test(s) && (!year || year <= 1984)) return 'SC';
  if (/\bcarrera\b/i.test(s)) return 'Carrera';
  if (/\btarga\b/i.test(s)) return 'Carrera';
  if (year && year <= 1977) return 'Classic';
  return 'Carrera';
}

function parseBodyStyle(text = '') {
  const s = String(text);
  if (/\bspeedster\b/i.test(s)) return 'Speedster';
  if (/\btarga\b/i.test(s)) return 'Targa';
  if (/\b(cabriolet|cabrio|convertible|spyder|roadster|\bcab\b)\b/i.test(s)) return 'Cabriolet';
  // Decode Porsche 911 VIN body code when title omits body style (WP0CB = Cabriolet, WP0BB = Targa)
  if (/\bWP0CB[A-Z0-9]{12}\b/i.test(s)) return 'Cabriolet';
  if (/\bWP0BB[A-Z0-9]{12}\b/i.test(s)) return 'Targa';
  return 'Coupe';
}

function parseTransmission(text = '', year = null) {
  const s = String(text);
  if (/\bpdk\b|doppelkupplung/i.test(s)) return 'PDK';
  if (/\btiptronic\b|\bsportomatic\b/i.test(s)) return 'Tiptronic';
  if (/\b(manual|6-speed|7-speed|5-speed|4-speed|6mt|7mt|5mt|g50|stick\s*shift)\b/i.test(s)) {
    // Watch out for "7-Speed PDK" already caught above
    return 'Manual';
  }
  if (/\b(automatic|auto\s+trans(?:mission)?|8-speed)\b/i.test(s)) {
    if (year && year >= 2009) return 'PDK';
    return 'Tiptronic';
  }
  // Air-cooled 911s pre-1990 are almost always Manual unless Sportomatic mentioned
  if (year && year <= 1989) return 'Manual';
  return 'Unknown';
}

function parseMileage(text = '') {
  const s = String(text);
  // Pattern 1: "24k-Mile", "24k miles", "80k mi", "12.5k miles"
  const kMatch = s.match(/\b(\d{1,3}(?:\.\d)?)\s*k[\s-]*(?:miles?|mi\b)/i);
  if (kMatch) {
    return Math.round(parseFloat(kMatch[1]) * 1000);
  }
  // Pattern 2: "8,749 miles", "14500 mi", "12,300-mile"
  const exactMatch = s.match(/\b(\d{1,3}(?:,\d{3})+|\d{3,6})[\s-]*(?:miles?|mi\b)/i);
  if (exactMatch) {
    const val = parseInt(exactMatch[1].replace(/,/g, ''), 10);
    if (val >= 0 && val <= 500000) return val;
  }
  // Pattern 3: kilometers -> convert to miles
  const kmMatch = s.match(/\b(\d{1,3}(?:,\d{3})+|\d{2,3}\s*k)[\s-]*(?:km|kilometers?)\b/i);
  if (kmMatch) {
    let raw = kmMatch[1].toLowerCase().replace(/,/g, '').trim();
    const km = raw.endsWith('k') ? parseFloat(raw) * 1000 : parseInt(raw, 10);
    if (!Number.isNaN(km) && km <= 800000) return Math.round(km * 0.621371);
  }
  return null;
}

function parsePrice(text = '') {
  const s = String(text);
  // Match "$169,900", "USD $26,000", "$85k"
  const dollarMatch = s.match(/\$\s*(\d{1,3}(?:,\d{3})+|\d{5,7})(?:\.\d{2})?/);
  if (dollarMatch) {
    const val = parseInt(dollarMatch[1].replace(/,/g, ''), 10);
    if (val >= 5000 && val <= 5000000) return val;
  }
  const kPrice = s.match(/\$\s*(\d{2,4}(?:\.\d)?)\s*k\b/i);
  if (kPrice) {
    const val = Math.round(parseFloat(kPrice[1]) * 1000);
    if (val >= 5000 && val <= 5000000) return val;
  }
  return null;
}

function parseListingMetadata(title, extraText = '', overrides = {}) {
  const combined = `${title || ''} ${extraText || ''}`;
  const year = overrides.year || parseYear(title) || parseYear(extraText);
  const generation = overrides.generation || inferGeneration(year, combined);
  const subgeneration = overrides.subgeneration || inferSubgeneration(year, generation, combined);
  const model = overrides.model || parseModel(title, year) || parseModel(combined, year);
  const titleBody = parseBodyStyle(title);
  const body_style =
    overrides.body_style || (titleBody !== 'Coupe' ? titleBody : parseBodyStyle(combined));
  const transmission =
    overrides.transmission && overrides.transmission !== 'Unknown'
      ? overrides.transmission
      : parseTransmission(combined, year);
  const mileage = overrides.mileage != null ? overrides.mileage : parseMileage(combined);
  const price = overrides.price != null ? overrides.price : parsePrice(combined);

  return {
    year,
    generation,
    subgeneration,
    model,
    body_style,
    transmission,
    mileage,
    price,
  };
}

function parseOriginalMsrp(text = '') {
  const s = String(text);
  // Pattern 1: "$184,140 total MSRP" or "$236k sticker" or "$184,140 window sticker"
  const m1 = s.match(/\$\s*(\d{2,3},\d{3}|\d{3}k)\s*(?:total\s+|original\s+)?(?:msrp|sticker|window\s+sticker)/i);
  if (m1) {
    const raw = m1[1].toLowerCase().replace(/,/g, '');
    const val = raw.endsWith('k') ? Math.round(parseFloat(raw) * 1000) : parseInt(raw, 10);
    if (val >= 50000 && val <= 1500000) return val;
  }
  // Pattern 2: "MSRP of $184,140", "MSRP: $184,140", "window sticker: $184,140", "original MSRP $184k"
  const m2 = s.match(/(?:original\s+|total\s+)?(?:msrp|window\s+sticker|sticker\s+price)[\s:of]*\$\s*(\d{2,3},\d{3}|\d{3}k)\b/i);
  if (m2) {
    const raw = m2[1].toLowerCase().replace(/,/g, '');
    const val = raw.endsWith('k') ? Math.round(parseFloat(raw) * 1000) : parseInt(raw, 10);
    if (val >= 50000 && val <= 1500000) return val;
  }
  return null;
}

function upgradeImageUrl(url) {
  if (!url || typeof url !== 'string') return null;
  let u = url.replace(/&amp;/g, '&').trim();
  // Rennlist / Internet Brands CDN: /160x120/ -> /1000x750/
  if (/ibsrv\.net\/gimg\//i.test(u)) {
    u = u.replace(/\/\d+x\d+\//, '/1000x750/');
  }
  // duPont REGISTRY CloudFront: /cache/width_480/ -> /cache/width_1080/
  if (/cloudfront\.net\/cache\/width_\d+\//i.test(u)) {
    u = u.replace(/\/cache\/width_\d+\//i, '/cache/width_1080/');
  }
  // Bring a Trailer: ?w=470&h=318&crop=1 -> ?w=940&h=636&crop=1 (2x Retina)
  if (/bringatrailer\.com\/wp-content\/uploads\//i.test(u)) {
    u = u.replace(/([?&])w=\d+/, '$1w=940').replace(/([?&])h=\d+/, '$1h=636');
  }
  // PCarMarket / Basta CDN: width=500&quality=75 -> width=1000&quality=88
  if (/basta\.app|pcarmarket\.com/i.test(u)) {
    u = u.replace(/([?&])width=\d+/, '$1width=1000').replace(/([?&])quality=\d+/, '$1quality=88');
  }
  // Cars & Bids / Media CDNs with small resize param
  if (/carsandbids\.com|cloudinary\.com|imgix\.net/i.test(u)) {
    u = u.replace(/([?&])width=\d+/, '$1width=1000').replace(/([?&])w=\d+/, '$1w=1000');
  }
  return u;
}

const MONTHS_MAP = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

function parseListingDate(text = '', nowMs = Date.now()) {
  const s = String(text || '').trim();
  if (!s) return null;

  const hrMatch = s.match(/\b(\d+)\s*(?:hr|hrs|hour|hours)\s*ago\b/i);
  if (hrMatch) return new Date(nowMs - parseInt(hrMatch[1], 10) * 3600000).toISOString();

  const dayMatch = s.match(/\b(\d+)\+?\s*(?:d|day|days)\s*ago\b/i);
  if (dayMatch) return new Date(nowMs - parseInt(dayMatch[1], 10) * 86400000).toISOString();

  const wkMatch = s.match(/\b(\d+)\+?\s*(?:wk|wks|week|weeks)\s*ago\b/i);
  if (wkMatch) return new Date(nowMs - parseInt(wkMatch[1], 10) * 7 * 86400000).toISOString();

  const moMatch = s.match(/\b(\d+)\+?\s*(?:mo|mos|month|months)\s*ago\b/i);
  if (moMatch) return new Date(nowMs - parseInt(moMatch[1], 10) * 30 * 86400000).toISOString();

  if (/\byesterday\b/i.test(s)) return new Date(nowMs - 86400000).toISOString();
  if (/\b(?:listed\s+)?today\b/i.test(s)) return new Date(nowMs - 3600000).toISOString();

  const calMatch = s.match(
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,\s*(\d{4}))?\b/i
  );
  if (calMatch) {
    const month = MONTHS_MAP[calMatch[1].toLowerCase()];
    const day = parseInt(calMatch[2], 10);
    const nowDate = new Date(nowMs);
    const curYear = nowDate.getUTCFullYear();
    const explicitYear = calMatch[3] ? parseInt(calMatch[3], 10) : null;
    const validExplicit = explicitYear && explicitYear >= curYear - 2 && explicitYear <= curYear;
    const year = validExplicit ? explicitYear : curYear;
    if (month != null && day >= 1 && day <= 31) {
      let dt = Date.UTC(year, month, day, 12, 0, 0);
      if (!validExplicit && dt > nowMs + 3 * 86400000) {
        dt = Date.UTC(year - 1, month, day, 12, 0, 0);
      }
      return new Date(dt).toISOString();
    }
  }

  return null;
}

function cleanLocation(raw = '', url = '') {
  const s = String(raw || '').split('\n')[0].replace(/\(\d+[^)]*\)/g, '').trim();
  if (s && !/^ended\b/i.test(s) && s.length >= 3) {
    const cityState = s.match(/\b([A-Za-z][A-Za-z.\s-]{1,28},\s*[A-Z]{2})\b/);
    if (cityState) return cityState[1].trim();
    if (!/^united states$/i.test(s)) return s.slice(0, 42);
  }
  // Extract city-state from Hemmings-style URLs: /1996-porsche-911-beverly-hills-ca-2984078
  const hem = String(url || '').match(/porsche-911-(?:[a-z0-9-]+-)?([a-z-]+)-([a-z]{2})-\d{5,}/i);
  if (hem) {
    const city = hem[1].split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    return `${city}, ${hem[2].toUpperCase()}`;
  }
  return s || 'United States';
}

module.exports = {
  isPorsche911,
  parseYear,
  inferGeneration,
  inferSubgeneration,
  parseModel,
  parseBodyStyle,
  parseTransmission,
  parseMileage,
  parsePrice,
  parseListingMetadata,
  parseOriginalMsrp,
  upgradeImageUrl,
  parseListingDate,
  cleanLocation,
};
