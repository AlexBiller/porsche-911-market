function buildExternalSearchLinks(filters = {}) {
  const {
    yearMin = '',
    yearMax = '',
    model = '',
    bodyStyle = '',
    transmission = '',
    maxMileage = '',
    priceMin = '',
    priceMax = '',
  } = filters;

  const queryParts = ['Porsche', '911'];
  if (model) queryParts.push(model);
  if (bodyStyle) queryParts.push(bodyStyle);
  if (transmission && transmission !== 'Unknown') queryParts.push(transmission);
  const q = encodeURIComponent(queryParts.join(' '));

  // Autotrader
  const atParams = new URLSearchParams();
  if (yearMin) atParams.set('startYear', yearMin);
  if (yearMax) atParams.set('endYear', yearMax);
  if (priceMin) atParams.set('minPrice', priceMin);
  if (priceMax) atParams.set('maxPrice', priceMax);
  if (maxMileage) atParams.set('maxMileage', maxMileage);
  if (transmission === 'Manual') atParams.set('transmissionCodes', 'MAN');
  else if (transmission === 'PDK' || transmission === 'Tiptronic') atParams.set('transmissionCodes', 'AUT');
  atParams.set('sortBy', 'datelistedDESC');
  const autotraderUrl = `https://www.autotrader.com/cars-for-sale/porsche/911?${atParams.toString()}`;

  // Cars.com
  const ccParams = new URLSearchParams();
  ccParams.append('makes[]', 'porsche');
  ccParams.append('models[]', 'porsche-911');
  if (yearMin) ccParams.set('year_min', yearMin);
  if (yearMax) ccParams.set('year_max', yearMax);
  if (priceMin) ccParams.set('list_price_min', priceMin);
  if (priceMax) ccParams.set('list_price_max', priceMax);
  if (maxMileage) ccParams.set('mileage_max', maxMileage);
  if (transmission === 'Manual') ccParams.append('transmissions[]', 'manual');
  ccParams.set('sort', 'listed_at_desc');
  const carsComUrl = `https://www.cars.com/shopping/results/?${ccParams.toString()}`;

  // PCA Mart
  const pcaUrl = `https://mart.pca.org/`;

  // Cars & Bids
  const cbUrl = `https://carsandbids.com/search?q=${q}`;

  // CarGurus
  const cgParams = new URLSearchParams({ makeName: 'Porsche', modelName: '911' });
  if (yearMin) cgParams.set('startYear', yearMin);
  if (yearMax) cgParams.set('endYear', yearMax);
  if (priceMax) cgParams.set('maxPrice', priceMax);
  if (maxMileage) cgParams.set('maxMileage', maxMileage);
  const cargurusUrl = `https://www.cargurus.com/Cars/inventorylisting/viewDetailsFilterViewInventoryListing.action?${cgParams.toString()}`;

  // AutoTempest (aggregates eBay, Cars.com, TrueCar, Carvana, Craigslist, etc.)
  const atempParams = new URLSearchParams({ make: 'porsche', model: '911' });
  if (yearMin) atempParams.set('minyear', yearMin);
  if (yearMax) atempParams.set('maxyear', yearMax);
  if (priceMin) atempParams.set('minprice', priceMin);
  if (priceMax) atempParams.set('maxprice', priceMax);
  if (maxMileage) atempParams.set('maxmiles', maxMileage);
  if (transmission === 'Manual') atempParams.set('transmission', 'man');
  const autotempestUrl = `https://www.autotempest.com/results?${atempParams.toString()}`;

  // Hemmings
  const hemmingsUrl = `https://www.hemmings.com/classifieds/cars-for-sale/porsche/911${yearMin ? `?year_min=${yearMin}` : ''}${yearMax ? `${yearMin ? '&' : '?'}year_max=${yearMax}` : ''}`;

  // Elferspot (Porsche-specialist global marketplace)
  const elferspotUrl = `https://www.elferspot.com/en/cars/porsche-911/?s=${q}`;

  // Classic.com (Market benchmark & cross-auction aggregator)
  const classicUrl = `https://www.classic.com/m/porsche/911/?q=${q}`;

  // Collecting Cars
  const collectingCarsUrl = `https://collectingcars.com/buy?query=${q}`;

  return [
    { key: 'autotrader', name: 'Autotrader', category: 'Dealer & Private', url: autotraderUrl },
    { key: 'cars_com', name: 'Cars.com', category: 'Dealer & Private', url: carsComUrl },
    { key: 'pca_mart', name: 'PCA Mart', category: 'Porsche Club', url: pcaUrl },
    { key: 'cars_and_bids', name: 'Cars & Bids', category: 'Enthusiast Auction', url: cbUrl },
    { key: 'autotempest', name: 'AutoTempest', category: 'Meta-Aggregator', url: autotempestUrl },
    { key: 'cargurus', name: 'CarGurus', category: 'Dealer Market', url: cargurusUrl },
    { key: 'elferspot', name: 'Elferspot', category: 'Porsche Specialist', url: elferspotUrl },
    { key: 'classic_com', name: 'Classic.com', category: 'Sales Comps', url: classicUrl },
    { key: 'hemmings', name: 'Hemmings', category: 'Classic & Collector', url: hemmingsUrl },
    { key: 'collecting_cars', name: 'Collecting Cars', category: 'Global Auction', url: collectingCarsUrl },
  ];
}

module.exports = { buildExternalSearchLinks };
