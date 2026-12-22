const state = {
  generation: '',
  yearMin: '',
  yearMax: '',
  model: '',
  bodyStyle: '',
  transmission: '',
  maxMileage: '',
  priceMin: '',
  priceMax: '',
  source: '',
  listingType: '',
  q: '',
  sort: 'newest',
  externalSearches: [],
};

const $ = (id) => document.getElementById(id);

function fmtMoney(val) {
  if (val == null || Number.isNaN(Number(val))) return '—';
  return '$' + Number(val).toLocaleString('en-US');
}

function fmtMileage(val) {
  if (val == null || Number.isNaN(Number(val))) return 'Mileage N/A';
  return Number(val).toLocaleString('en-US') + ' mi';
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 3400);
}

function populateYearDropdowns() {
  const minSel = $('filter-year-min');
  const maxSel = $('filter-year-max');
  const years = [];
  for (let y = 2027; y >= 1965; y--) years.push(y);
  for (const y of years) {
    minSel.insertAdjacentHTML('beforeend', `<option value="${y}">${y}</option>`);
    maxSel.insertAdjacentHTML('beforeend', `<option value="${y}">${y}</option>`);
  }
}

function scoreClass(item) {
  if (item.value_score == null) return 'score-early';
  if (item.is_early_auction) return 'score-early';
  if (item.value_score >= 85) return 'score-great';
  if (item.value_score >= 76) return 'score-good';
  if (item.value_score >= 63) return 'score-fair';
  if (item.value_score >= 50) return 'score-high';
  return 'score-over';
}

function domClass(days) {
  if (days <= 1) return 'fresh';
  if (days >= 21) return 'stale';
  return '';
}

function buildQueryParams() {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(state)) {
    if (k === 'externalSearches') continue;
    if (v !== '' && v != null) p.set(k, v);
  }
  return p.toString();
}

async function fetchListings() {
  const qs = buildQueryParams();
  const res = await fetch(`/api/listings?${qs}`);
  const data = await res.json();

  // KPIs
  $('kpi-matching').textContent = data.stats.active_listings.toLocaleString();
  $('kpi-new-today').textContent = data.stats.new_today.toLocaleString();
  $('kpi-median').textContent = fmtMoney(data.stats.median_price);
  $('kpi-score').textContent = data.stats.avg_value_score != null ? `${data.stats.avg_value_score} / 100` : '—';
  $('kpi-sales').textContent = data.stats.completed_sales_tracked.toLocaleString();

  // Populate Model & Source dropdowns (preserve selection)
  const modelSel = $('filter-model');
  const prevModel = state.model;
  modelSel.innerHTML = '<option value="">All Models</option>';
  for (const m of data.filter_options.models) {
    modelSel.insertAdjacentHTML('beforeend', `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`);
  }
  modelSel.value = prevModel;

  const srcSel = $('filter-source');
  const prevSrc = state.source;
  srcSel.innerHTML = '<option value="">All Live Sources</option>';
  for (const s of data.filter_options.sources) {
    srcSel.insertAdjacentHTML(
      'beforeend',
      `<option value="${escapeHtml(s.key)}">${escapeHtml(s.name)} (${s.count})</option>`
    );
  }
  srcSel.value = prevSrc;

  // Render external filtered links
  state.externalSearches = data.external_searches || [];
  renderExternalLinks();

  // Render listings
  renderListingsGrid(data.listings);
}

function renderExternalLinks() {
  const strip = $('external-strip-links');
  strip.innerHTML = state.externalSearches
    .slice(0, 7)
    .map(
      (s) =>
        `<a class="ext-chip" href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.name)} ↗</a>`
    )
    .join('');

  const grid = $('external-sites-grid');
  grid.innerHTML = state.externalSearches
    .map(
      (s) => `
      <a class="source-card" href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">
        <div class="source-card-head">
          <strong>${escapeHtml(s.name)}</strong>
          <span class="status-ext">Filtered Search ↗</span>
        </div>
        <span class="muted">${escapeHtml(s.category)}</span>
      </a>`
    )
    .join('');
}

function renderListingsGrid(listings) {
  const grid = $('listings-grid');
  const empty = $('empty-state');

  if (!listings.length) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }

  empty.classList.add('hidden');
  grid.innerHTML = listings
    .map((item) => {
      const sClass = scoreClass(item);
      const dClass = domClass(item.days_on_market);
      const scoreText =
        item.value_score != null
          ? `${item.value_score} · ${item.value_badge}`
          : item.value_badge;

      let deltaHtml = '<span class="delta-neutral">No price listed</span>';
      if (item.price_delta_pct != null) {
        if (item.is_early_auction) {
          deltaHtml = `<span class="delta-neutral">Early auction bid</span>`;
        } else if (item.price_delta_pct > 2) {
          deltaHtml = `<span class="delta-good">${item.price_delta_pct}% below market</span>`;
        } else if (item.price_delta_pct < -2) {
          deltaHtml = `<span class="delta-bad">${Math.abs(item.price_delta_pct)}% above market</span>`;
        } else {
          deltaHtml = `<span class="delta-neutral">Right at market</span>`;
        }
      }

      const mediaHtml = item.image_url
        ? `<img src="${escapeHtml(item.image_url)}" alt="${escapeHtml(item.title)}" loading="lazy" onerror="this.outerHTML='<div class=card-placeholder>PORSCHE 911</div>'" />`
        : `<div class="card-placeholder">${escapeHtml(item.generation || '911')}</div>`;

      return `
      <article class="card">
        <div class="card-media">
          ${mediaHtml}
          <span class="badge-dom ${dClass}">${escapeHtml(item.dom_label)}</span>
          <span class="badge-score ${sClass}">${escapeHtml(scoreText)}</span>
          ${item.time_left_label ? `<span class="badge-countdown">${escapeHtml(item.time_left_label)}</span>` : ''}
        </div>
        <div class="card-body">
          <div class="card-meta-top">
            <span class="source-tag">${escapeHtml(item.source_name)}</span>
            ${item.no_reserve ? '<span class="no-reserve-tag">No Reserve</span>' : `<span class="muted">${escapeHtml(item.location || '')}</span>`}
          </div>
          <h3 class="card-title">${escapeHtml(item.title)}</h3>
          <div class="spec-chips">
            ${item.year ? `<span class="spec-chip">${item.year}</span>` : ''}
            ${item.generation && item.generation !== 'Unknown' ? `<span class="spec-chip">${escapeHtml(item.generation)}</span>` : ''}
            ${item.model ? `<span class="spec-chip">${escapeHtml(item.model)}</span>` : ''}
            ${item.body_style ? `<span class="spec-chip">${escapeHtml(item.body_style)}</span>` : ''}
            ${item.transmission && item.transmission !== 'Unknown' ? `<span class="spec-chip ${item.transmission === 'Manual' ? 'manual' : ''}">${escapeHtml(item.transmission)}</span>` : ''}
            <span class="spec-chip">${escapeHtml(fmtMileage(item.mileage))}</span>
          </div>
          <div class="price-block">
            <div>
              <span class="price-main">${fmtMoney(item.price)}</span>
              <span class="price-sub">${escapeHtml(item.price_label || 'Asking')}</span>
            </div>
            <div class="est-block">
              <span class="est-val">Est. ${fmtMoney(item.estimated_market_value)}</span>
              ${deltaHtml}
            </div>
          </div>
          <div class="card-actions">
            <button class="btn btn-secondary btn-comps" data-id="${escapeHtml(item.id)}">Comps &amp; Score</button>
            <a class="btn btn-primary" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">Open Listing ↗</a>
          </div>
        </div>
      </article>`;
    })
    .join('');

  grid.querySelectorAll('.btn-comps').forEach((btn) => {
    btn.addEventListener('click', () => openCompDrawer(btn.dataset.id));
  });
}

async function openCompDrawer(id) {
  const backdrop = $('comp-drawer-backdrop');
  const body = $('drawer-body');
  backdrop.classList.remove('hidden');
  body.innerHTML = '<p class="muted">Loading sales comps and valuation breakdown...</p>';

  const res = await fetch(`/api/listings/${encodeURIComponent(id)}/comps`);
  if (!res.ok) {
    body.innerHTML = '<p class="muted">Could not load comps for this listing.</p>';
    return;
  }
  const { listing, comp_scope, completed_sales, active_peers } = await res.json();
  $('drawer-source').textContent = `${listing.source_name} · ${listing.dom_label}`;
  $('drawer-title').textContent = listing.title;

  const factorsHtml = (listing.valuation_factors || []).length
    ? listing.valuation_factors
        .map(
          (f) =>
            `<span class="factor-chip">${escapeHtml(f.label)}: <strong>${f.impact_pct > 0 ? '+' : ''}${f.impact_pct}%</strong></span>`
        )
        .join('')
    : '<span class="muted">Baseline generation/model comps</span>';

  const salesHtml = completed_sales.length
    ? completed_sales
        .map(
          (s) => `
          <a class="comp-item" href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">
            <div>
              <div class="comp-item-title">${escapeHtml(s.title)}</div>
              <div class="comp-item-sub">${s.sold ? 'Sold' : 'Bid to (RNM)'} · ${fmtDate(s.sold_at)} · ${fmtMileage(s.mileage)} · ${escapeHtml(s.transmission || '')}</div>
            </div>
            <span class="comp-item-price">${fmtMoney(s.sold_price)}</span>
          </a>`
        )
        .join('')
    : '<p class="muted">No exact completed sales in this sub-model yet — blended with generation benchmarks.</p>';

  const peersHtml = active_peers.length
    ? active_peers
        .map(
          (p) => `
          <a class="comp-item" href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer">
            <div>
              <div class="comp-item-title">${escapeHtml(p.title)}</div>
              <div class="comp-item-sub">${escapeHtml(p.source_name)} · ${escapeHtml(p.dom_label)} · ${fmtMileage(p.mileage)}</div>
            </div>
            <span class="comp-item-price">${fmtMoney(p.price)}</span>
          </a>`
        )
        .join('')
    : '<p class="muted">No other fixed-price active peers in this exact tier right now.</p>';

  body.innerHTML = `
    <div class="val-summary">
      <div class="val-box">
        <span>Value Score</span>
        <strong>${listing.value_score != null ? `${listing.value_score} / 100` : '—'}</strong>
      </div>
      <div class="val-box">
        <span>${escapeHtml(listing.price_label || 'Price')}</span>
        <strong>${fmtMoney(listing.price)}</strong>
      </div>
      <div class="val-box">
        <span>Est. Market Value</span>
        <strong>${fmtMoney(listing.estimated_market_value)}</strong>
      </div>
    </div>

    <div>
      <h4 style="margin:0 0 0.45rem;">Valuation Adjustments (${escapeHtml(comp_scope)})</h4>
      <div class="factor-list">${factorsHtml}</div>
    </div>

    <div>
      <h4 style="margin:0 0 0.5rem;">Recent Completed Sales Comps (${completed_sales.length})</h4>
      ${salesHtml}
    </div>

    <div>
      <h4 style="margin:0 0 0.5rem;">Comparable Active Listings (${active_peers.length})</h4>
      ${peersHtml}
    </div>

    <div style="display:flex; gap:0.5rem; margin-top:0.5rem;">
      <a class="btn btn-primary" style="flex:1; justify-content:center;" href="${escapeHtml(listing.url)}" target="_blank" rel="noopener noreferrer">Open Original Listing ↗</a>
      ${listing.id.startsWith('manual:') ? `<button class="btn btn-ghost" id="btn-delete-manual" data-id="${escapeHtml(listing.id)}">Remove</button>` : ''}
    </div>
  `;

  const delBtn = $('btn-delete-manual');
  if (delBtn) {
    delBtn.addEventListener('click', async () => {
      await fetch(`/api/listings/${encodeURIComponent(listing.id)}`, { method: 'DELETE' });
      backdrop.classList.add('hidden');
      showToast('Removed tracked listing');
      fetchListings();
    });
  }
}

async function fetchSalesTab() {
  const gen = $('sales-filter-gen').value;
  const trans = $('sales-filter-trans').value;
  const p = new URLSearchParams();
  if (gen) p.set('generation', gen);
  if (trans) p.set('transmission', trans);

  const res = await fetch(`/api/sales?${p.toString()}`);
  const data = await res.json();

  $('benchmarks-grid').innerHTML = data.benchmarks
    .map(
      (b) => `
      <div class="bench-card">
        <div class="bench-gen">${escapeHtml(b.generation)}</div>
        <div class="bench-median">${fmtMoney(b.median_price)}</div>
        <div class="bench-meta">Range: ${fmtMoney(b.min_price)} – ${fmtMoney(b.max_price)}</div>
        <div class="bench-meta">${b.count} sales · ${b.sell_through_pct}% sell-through</div>
      </div>`
    )
    .join('');

  $('sales-tbody').innerHTML = data.sales
    .slice(0, 120)
    .map(
      (s) => `
      <tr>
        <td><a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.title)}</a></td>
        <td>${escapeHtml(s.generation || '—')}</td>
        <td>${escapeHtml(s.model || '—')}</td>
        <td>${escapeHtml(s.transmission || '—')}</td>
        <td>${fmtMileage(s.mileage)}</td>
        <td><span class="${s.sold ? 'pill-sold' : 'pill-rnm'}">${s.sold ? 'Sold' : 'RNM'}</span></td>
        <td><strong>${fmtMoney(s.sold_price)}</strong></td>
        <td>${fmtDate(s.sold_at)}</td>
      </tr>`
    )
    .join('');
}

async function fetchSourcesTab() {
  const res = await fetch('/api/sources');
  const data = await res.json();
  $('live-sources-grid').innerHTML = data.sources
    .map(
      (s) => `
      <div class="source-card">
        <div class="source-card-head">
          <strong>${escapeHtml(s.name)}</strong>
          <span class="status-ok">${s.status === 'ok' ? '● Live Synced' : '● Retry Needed'}</span>
        </div>
        <div class="muted">${s.active_listings} active listings · ${s.completed_sales} completed sales</div>
        <div class="muted" style="font-size:0.75rem;">Last sync: ${fmtDate(s.finished_at)}</div>
      </div>`
    )
    .join('');
}

function wireEvents() {
  // Tabs
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $(`tab-${btn.dataset.tab}`).classList.add('active');
      if (btn.dataset.tab === 'sales') fetchSalesTab();
      if (btn.dataset.tab === 'sites') fetchSourcesTab();
    });
  });

  // Generation pills
  $('gen-pills').querySelectorAll('.pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      $('gen-pills').querySelectorAll('.pill').forEach((p) => p.classList.remove('active'));
      pill.classList.add('active');
      state.generation = pill.dataset.gen;
      fetchListings();
    });
  });

  // Filter bindings
  const bindings = [
    ['filter-year-min', 'yearMin'],
    ['filter-year-max', 'yearMax'],
    ['filter-model', 'model'],
    ['filter-body', 'bodyStyle'],
    ['filter-trans', 'transmission'],
    ['filter-mileage', 'maxMileage'],
    ['filter-price-min', 'priceMin'],
    ['filter-price-max', 'priceMax'],
    ['filter-source', 'source'],
    ['filter-type', 'listingType'],
    ['filter-sort', 'sort'],
  ];

  for (const [elId, key] of bindings) {
    $(elId).addEventListener('change', (e) => {
      state[key] = e.target.value;
      fetchListings();
    });
  }

  let searchTimer;
  $('filter-q').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.q = e.target.value.trim();
      fetchListings();
    }, 200);
  });

  const resetAll = () => {
    Object.assign(state, {
      generation: '',
      yearMin: '',
      yearMax: '',
      model: '',
      bodyStyle: '',
      transmission: '',
      maxMileage: '',
      priceMin: '',
      priceMax: '',
      source: '',
      listingType: '',
      q: '',
      sort: 'newest',
    });
    for (const [elId, key] of bindings) $(elId).value = state[key];
    $('filter-q').value = '';
    $('gen-pills').querySelectorAll('.pill').forEach((p) => p.classList.toggle('active', p.dataset.gen === ''));
    fetchListings();
  };
  $('btn-reset').addEventListener('click', resetAll);
  $('btn-empty-reset').addEventListener('click', resetAll);

  // Sales tab filters
  $('sales-filter-gen').addEventListener('change', fetchSalesTab);
  $('sales-filter-trans').addEventListener('change', fetchSalesTab);

  // Live Sync button
  $('btn-sync').addEventListener('click', async () => {
    const btn = $('btn-sync');
    btn.disabled = true;
    btn.classList.add('syncing');
    $('sync-label').textContent = 'Syncing...';
    try {
      const res = await fetch('/api/sync', { method: 'POST' });
      const data = await res.json();
      const totalNew = (data.results || []).reduce((s, r) => s + (r.listings_count || 0), 0);
      showToast(`Live sync complete — ${totalNew} active 911s refreshed`);
      await fetchListings();
      fetchSourcesTab();
    } catch {
      showToast('Sync failed — check network connection');
    } finally {
      btn.disabled = false;
      btn.classList.remove('syncing');
      $('sync-label').textContent = 'Refresh Live';
    }
  });

  // Drawer close
  $('btn-close-drawer').addEventListener('click', () => $('comp-drawer-backdrop').classList.add('hidden'));
  $('comp-drawer-backdrop').addEventListener('click', (e) => {
    if (e.target === $('comp-drawer-backdrop')) $('comp-drawer-backdrop').classList.add('hidden');
  });

  // Add Listing Modal
  const closeModal = () => $('add-modal-backdrop').classList.add('hidden');
  $('btn-add-listing').addEventListener('click', () => $('add-modal-backdrop').classList.remove('hidden'));
  $('btn-close-modal').addEventListener('click', closeModal);
  $('btn-cancel-modal').addEventListener('click', closeModal);
  $('add-modal-backdrop').addEventListener('click', (e) => {
    if (e.target === $('add-modal-backdrop')) closeModal();
  });

  $('add-listing-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      source: $('add-source').value,
      listing_type: $('add-type').value,
      title: $('add-title').value.trim(),
      url: $('add-url').value.trim(),
      price: $('add-price').value ? Number($('add-price').value) : null,
      mileage: $('add-mileage').value ? Number($('add-mileage').value) : null,
      transmission: $('add-trans').value || null,
      location: $('add-location').value.trim() || 'United States',
    };
    const res = await fetch('/api/listings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json();
      showToast(err.error || 'Could not add listing');
      return;
    }
    const { listing } = await res.json();
    $('add-listing-form').reset();
    closeModal();
    showToast(`Added & scored: ${listing.value_score}/100 (${listing.value_badge})`);
    await fetchListings();
  });
}

populateYearDropdowns();
wireEvents();
fetchListings();
