/* Porsche 911 Market — Client Application */
(() => {
  const STORAGE_KEY = 'porsche911_filters_v2';

  const DEFAULT_STATE = {
    generations: [],
    bodyStyles: [],
    models: [],
    yearMin: '',
    yearMax: '',
    transmission: '',
    mileageMax: '',
    priceMin: '',
    priceMax: '',
    source: '',
    listingType: '',
    q: '',
    sort: 'newest',
  };

  let state = { ...DEFAULT_STATE };
  let availableModels = [];
  let availableSources = [];
  let lastListingsData = null;
  let currentUser = null;
  let storageBackend = 'sqlite';
  let authMode = 'login';
  let showingHiddenOnly = false;
  let hiddenCount = 0;
  const HIDDEN_STORAGE_KEY = 'porsche911_hidden_v1';

  const $ = (id) => document.getElementById(id);

  const fmtMoney = (n) =>
    n == null || Number.isNaN(Number(n))
      ? 'Contact / TBD'
      : '$' + Math.round(Number(n)).toLocaleString('en-US');

  const fmtMiles = (n) =>
    n == null || Number.isNaN(Number(n))
      ? '—'
      : Math.round(Number(n)).toLocaleString('en-US') + ' mi';

  const esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  function showToast(msg, undoFn = null) {
    const t = $('toast');
    if (!t) return;
    t.innerHTML = '';
    t.appendChild(document.createTextNode(msg));
    if (typeof undoFn === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-undo-btn';
      btn.textContent = 'Undo';
      btn.addEventListener('click', () => {
        t.classList.add('hidden');
        undoFn();
      });
      t.appendChild(btn);
    }
    t.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.add('hidden'), undoFn ? 5500 : 3200);
  }

  function readLocalHidden() {
    try {
      const arr = JSON.parse(localStorage.getItem(HIDDEN_STORAGE_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  function writeLocalHidden(arr) {
    try {
      localStorage.setItem(HIDDEN_STORAGE_KEY, JSON.stringify([...new Set(arr)]));
    } catch {
      // ignore
    }
  }

  /* ---------------- Filter Persistence (URL + localStorage) ---------------- */

  function parseCsvParam(val) {
    if (!val) return [];
    return val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function loadPersistedFilters() {
    const params = new URLSearchParams(window.location.search);
    const hasUrlFilters = Array.from(params.keys()).some((k) =>
      [
        'generations', 'bodyStyles', 'models', 'yearMin', 'yearMax',
        'transmission', 'maxMileage', 'mileageMax', 'priceMin', 'priceMax',
        'source', 'listingType', 'q', 'sort',
      ].includes(k)
    );

    if (hasUrlFilters) {
      state = {
        ...DEFAULT_STATE,
        generations: parseCsvParam(params.get('generations')),
        bodyStyles: parseCsvParam(params.get('bodyStyles')),
        models: parseCsvParam(params.get('models')),
        yearMin: params.get('yearMin') || '',
        yearMax: params.get('yearMax') || '',
        transmission: params.get('transmission') || '',
        mileageMax: params.get('maxMileage') || params.get('mileageMax') || '',
        priceMin: params.get('priceMin') || '',
        priceMax: params.get('priceMax') || '',
        source: params.get('source') || '',
        listingType: params.get('listingType') || '',
        q: params.get('q') || '',
        sort: params.get('sort') || 'newest',
      };
      return;
    }

    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        state = {
          ...DEFAULT_STATE,
          ...saved,
          generations: Array.isArray(saved.generations) ? saved.generations : [],
          bodyStyles: Array.isArray(saved.bodyStyles) ? saved.bodyStyles : [],
          models: Array.isArray(saved.models) ? saved.models : [],
        };
      }
    } catch {
      state = { ...DEFAULT_STATE };
    }
  }

  function persistFilters() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage quota errors
    }

    const params = buildQueryParams();
    const qs = params.toString();
    const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    window.history.replaceState(null, '', nextUrl);
  }

  function buildQueryParams() {
    const params = new URLSearchParams();
    if (state.generations.length) params.set('generations', state.generations.join(','));
    if (state.bodyStyles.length) params.set('bodyStyles', state.bodyStyles.join(','));
    if (state.models.length) params.set('models', state.models.join(','));
    if (state.yearMin) params.set('yearMin', state.yearMin);
    if (state.yearMax) params.set('yearMax', state.yearMax);
    if (state.transmission) params.set('transmission', state.transmission);
    if (state.mileageMax) params.set('maxMileage', state.mileageMax);
    if (state.priceMin) params.set('priceMin', state.priceMin);
    if (state.priceMax) params.set('priceMax', state.priceMax);
    if (state.source) params.set('source', state.source);
    if (state.listingType) params.set('listingType', state.listingType);
    if (state.q) params.set('q', state.q);
    if (state.sort && state.sort !== 'newest') params.set('sort', state.sort);
    return params;
  }

  /* ---------------- UI Sync With State ---------------- */

  function populateYearDropdowns() {
    const minEl = $('filter-year-min');
    const maxEl = $('filter-year-max');
    const currentYear = new Date().getFullYear() + 1;
    for (let y = currentYear; y >= 1965; y--) {
      minEl.appendChild(new Option(String(y), String(y)));
      maxEl.appendChild(new Option(String(y), String(y)));
    }
  }

  function syncControlsFromState() {
    document.querySelectorAll('#gen-pills .pill').forEach((btn) => {
      btn.classList.toggle('active', state.generations.includes(btn.dataset.gen));
    });
    document.querySelectorAll('#body-pills .pill').forEach((btn) => {
      btn.classList.toggle('active', state.bodyStyles.includes(btn.dataset.body));
    });
    document.querySelectorAll('#trim-family-pills .pill').forEach((btn) => {
      btn.classList.toggle('active', state.models.includes(btn.dataset.model));
    });

    $('filter-year-min').value = state.yearMin;
    $('filter-year-max').value = state.yearMax;
    $('filter-trans').value = state.transmission;
    $('filter-mileage').value = state.mileageMax;
    $('filter-price-min').value = state.priceMin;
    $('filter-price-max').value = state.priceMax;
    $('filter-source').value = state.source;
    $('filter-type').value = state.listingType;
    $('filter-q').value = state.q;
    $('filter-sort').value = state.sort || 'newest';

    renderModelDropdown();
  }

  function renderModelDropdown() {
    const btn = $('model-dropdown-btn');
    const menu = $('model-dropdown-menu');
    if (!btn || !menu) return;

    const allOptions = Array.from(
      new Set(['S', 'GTS', ...availableModels])
    );

    if (state.models.length === 0) {
      btn.textContent = 'All Models ▾';
      btn.classList.remove('has-selection');
    } else if (state.models.length <= 2) {
      btn.textContent = `${state.models.join(', ')} ▾`;
      btn.classList.add('has-selection');
    } else {
      btn.textContent = `${state.models.length} models selected ▾`;
      btn.classList.add('has-selection');
    }

    menu.innerHTML = allOptions
      .map((m) => {
        const checked = state.models.includes(m) ? 'checked' : '';
        const label =
          m === 'S'
            ? 'S (All Carrera S / 4S / Targa 4S)'
            : m === 'GTS'
            ? 'GTS (All Carrera / Targa GTS)'
            : m;
        return `<label class="multi-option">
          <input type="checkbox" value="${esc(m)}" ${checked} />
          <span>${esc(label)}</span>
        </label>`;
      })
      .join('');

    menu.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const val = cb.value;
        if (cb.checked) {
          if (!state.models.includes(val)) state.models.push(val);
        } else {
          state.models = state.models.filter((x) => x !== val);
        }
        syncControlsFromState();
        applyFilters();
      });
    });
  }

  function populateSourceDropdown(sources) {
    const sel = $('filter-source');
    if (!sel) return;
    const prev = state.source;
    sel.innerHTML = '<option value="">All Live Sources</option>';
    sources.forEach((s) => {
      sel.appendChild(new Option(s.name, s.key));
    });
    sel.value = prev;
  }

  /* ---------------- Data Fetching & Rendering ---------------- */

  async function applyFilters() {
    persistFilters();
    const params = buildQueryParams();
    if (showingHiddenOnly) params.set('showHidden', '1');
    try {
      const res = await fetch(`/api/listings?${params.toString()}`);
      const data = await res.json();
      lastListingsData = data;

      if (data.filter_options) {
        if (data.filter_options.models) {
          availableModels = data.filter_options.models;
          renderModelDropdown();
        }
        if (data.filter_options.sources && availableSources.length === 0) {
          availableSources = data.filter_options.sources;
          populateSourceDropdown(availableSources);
        }
      }

      renderKpis(data.stats || {});
      renderExternalLinks(data.external_searches || []);
      renderListings(data.listings || []);
    } catch (err) {
      console.error('Failed to load listings:', err);
      showToast('Failed to load listings — retrying...');
    }
  }

  function renderKpis(stats) {
    $('kpi-matching').textContent = stats.active_listings ?? stats.total_matching ?? '0';
    $('kpi-new-today').textContent = stats.new_today ?? '0';
    $('kpi-median').textContent = stats.median_price ? fmtMoney(stats.median_price) : '—';
    $('kpi-score').textContent = stats.avg_value_score != null ? `${stats.avg_value_score}/100` : '—';
    $('kpi-sales').textContent = stats.completed_sales_tracked ?? stats.sales_comps_count ?? '0';
    $('kpi-saved').textContent = stats.saved_count ?? '0';
    $('garage-tab-count').textContent = stats.saved_count ?? '0';
    hiddenCount = stats.hidden_count ?? 0;
    const toggleBtn = $('btn-toggle-hidden');
    if (toggleBtn) {
      if (hiddenCount > 0 || showingHiddenOnly) {
        toggleBtn.classList.remove('hidden');
        toggleBtn.classList.toggle('btn-hidden-active', showingHiddenOnly);
        toggleBtn.textContent = showingHiddenOnly ? `Back to Market (${hiddenCount} Hidden)` : `Hidden (${hiddenCount})`;
      } else {
        toggleBtn.classList.add('hidden');
        toggleBtn.classList.remove('btn-hidden-active');
      }
    }
  }

  function renderExternalLinks(links) {
    const strip = $('external-strip-links');
    if (strip) {
      strip.innerHTML = links
        .map(
          (l) =>
            `<a class="ext-chip" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.name)} ↗</a>`
        )
        .join('');
    }
    const grid = $('external-sites-grid');
    if (grid) {
      grid.innerHTML = links
        .map(
          (l) => `
          <div class="source-card">
            <div class="source-card-top">
              <span class="source-name">${esc(l.name)}</span>
              <span class="status-pill status-ok">Filtered</span>
            </div>
            <p class="muted">${esc(l.category || 'Marketplace')}</p>
            <a class="btn btn-secondary btn-sm" style="margin-top:0.5rem;" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">Open with Active Filters ↗</a>
          </div>`
        )
        .join('');
    }
  }

  function scoreClass(label) {
    if (!label) return 'score-fair';
    const l = label.toLowerCase();
    if (l.includes('great')) return 'score-great';
    if (l.includes('good')) return 'score-good';
    if (l.includes('early')) return 'score-early';
    if (l.includes('above') || l.includes('high') || l.includes('premium')) return 'score-high';
    return 'score-fair';
  }

  function renderListings(items) {
    const grid = $('listings-grid');
    const empty = $('empty-state');
    if (!items.length) {
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');

    grid.innerHTML = items
      .map((item) => {
        listingsById.set(item.id, item);
        const isFresh = item.dom_known !== false && item.days_on_market != null && item.days_on_market <= 1;
        const deltaText =
          item.price_vs_market_pct != null
            ? `${item.price_vs_market_pct > 0 ? '+' : ''}${item.price_vs_market_pct}% vs est. ${fmtMoney(item.estimated_market_value)}`
            : item.estimated_market_value
            ? `Est. ${fmtMoney(item.estimated_market_value)}`
            : 'Insufficient comps';

        const imgHtml = item.image_url
          ? `<img src="${esc(item.image_url)}" alt="${esc(item.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" />
             <div class="card-placeholder" style="display:none;">PORSCHE 911</div>`
          : `<div class="card-placeholder">PORSCHE 911</div>`;

        const msrpBadge = item.original_msrp
          ? `<span class="badge badge-msrp" title="Original Window Sticker MSRP">MSRP ${fmtMoney(item.original_msrp)}</span>`
          : '';

        const noReserveBadge = item.no_reserve
          ? `<span class="badge badge-no-reserve">No Reserve</span>`
          : '';

        const genBadge = item.subgeneration && item.subgeneration !== 'Unknown'
          ? item.subgeneration
          : item.generation || '911';

        return `
        <article class="listing-card" data-id="${esc(item.id)}">
          <div class="card-media">
            <a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${imgHtml}</a>
            <div class="media-top-left">
              <span class="badge badge-dom ${isFresh ? 'dom-fresh' : ''}">${esc(item.dom_label || 'New')}</span>
              <span class="badge badge-source">${esc(item.source_name)}</span>
            </div>
            <div class="media-top-right">
              <button class="hide-btn ${item.is_hidden ? 'unhide-btn' : ''}" data-hide-id="${esc(item.id)}" data-is-hidden="${item.is_hidden ? '1' : '0'}" title="${item.is_hidden ? 'Restore listing to Live Market' : 'Hide this listing'}" aria-label="${item.is_hidden ? 'Unhide listing' : 'Hide listing'}">
                ${item.is_hidden ? '↺' : '✕'}
              </button>
              <button class="heart-btn ${item.is_saved ? 'saved' : ''}" data-save-id="${esc(item.id)}" title="${item.is_saved ? 'Remove from My Garage' : 'Save to My Garage'}" aria-label="Save to My Garage">
                ${item.is_saved ? '♥' : '♡'}
              </button>
            </div>
            <div class="media-bottom-left">
              ${msrpBadge}
              ${noReserveBadge}
            </div>
          </div>

          <div class="card-body">
            <div class="card-kicker">
              <span>${esc(item.year || '—')} · ${esc(genBadge)} · ${esc(item.model || '911')}</span>
              <span>${esc(item.location || '')}</span>
            </div>
            <h3 class="card-title">
              <a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${esc(item.title)}</a>
            </h3>

            <div class="card-price-row">
              <div>
                <div class="price-main">${fmtMoney(item.price)}</div>
                <div class="price-sub">${esc(item.price_label || 'Asking Price')}</div>
              </div>
              <div class="score-pill">
                <span class="score-badge ${scoreClass(item.value_label)}">
                  ${item.value_score != null ? `${item.value_score} · ` : ''}${esc(item.value_label || 'Market')}
                </span>
                <span class="score-delta">${esc(deltaText)}</span>
              </div>
            </div>

            <div class="card-specs">
              <span class="spec-chip">${esc(item.body_style || 'Coupe')}</span>
              <span class="spec-chip">${esc(item.transmission || 'Unknown')}</span>
              <span class="spec-chip">${fmtMiles(item.mileage)}</span>
              ${item.location ? `<span class="spec-chip spec-loc"><svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" style="vertical-align:-1px;margin-right:3px"><path d="M8 14s5-4.35 5-8A5 5 0 1 0 3 6c0 3.65 5 8 5 8z"/><circle cx="8" cy="6" r="1.6"/></svg>${esc(item.location)}</span>` : ''}
            </div>

            <div class="card-actions">
              <button class="btn btn-secondary btn-sm" data-comp-id="${esc(item.id)}">Comps &amp; Score</button>
              <a class="btn btn-primary btn-sm" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">View Listing ↗</a>
            </div>
          </div>
        </article>`;
      })
      .join('');

    grid.querySelectorAll('[data-save-id]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        toggleGarageSave(btn.dataset.saveId, btn);
      });
    });

    grid.querySelectorAll('[data-hide-id]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        toggleHideListing(btn.dataset.hideId, btn.dataset.isHidden === '1');
      });
    });

    grid.querySelectorAll('[data-comp-id]').forEach((btn) => {
      btn.addEventListener('click', () => openCompDrawer(btn.dataset.compId));
    });
  }

  async function toggleHideListing(id, isCurrentlyHidden) {
    try {
      const res = await fetch(`/api/hidden/${encodeURIComponent(id)}`, {
        method: isCurrentlyHidden ? 'DELETE' : 'POST',
      });
      if (!res.ok) throw new Error('Hide toggle failed');
      const data = await res.json();
      const localHidden = readLocalHidden();
      if (isCurrentlyHidden) {
        writeLocalHidden(localHidden.filter((x) => x !== id));
        if (data.hidden_count === 0) showingHiddenOnly = false;
        showToast('Listing restored to Live Market');
      } else {
        writeLocalHidden([...localHidden, id]);
        showToast('Listing hidden', () => toggleHideListing(id, true));
      }
      applyFilters();
    } catch {
      showToast('Could not update hidden listings');
    }
  }

  /* ---------------- My Garage (SQLite + localStorage durability) ---------------- */

  const GARAGE_STORAGE_KEY = 'porsche911_garage_v1';
  const listingsById = new Map();

  function getActiveGarageStorageKey() {
    return currentUser && currentUser.email
      ? `porsche911_garage_v2:${currentUser.email.toLowerCase()}`
      : GARAGE_STORAGE_KEY;
  }

  function readLocalGarage(key = getActiveGarageStorageKey()) {
    try {
      const raw = localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeLocalGarage(mapObj, key = getActiveGarageStorageKey()) {
    try {
      localStorage.setItem(key, JSON.stringify(mapObj));
    } catch {
      // ignore storage quota errors
    }
  }

  function updateAuthUI() {
    const authBtn = $('btn-auth');
    const banner = $('garage-auth-banner');
    const statusEl = $('garage-account-status');
    if (authBtn) {
      if (currentUser) {
        const label = currentUser.name || currentUser.email.split('@')[0];
        authBtn.textContent = label;
        authBtn.title = `Signed in as ${currentUser.email}`;
        authBtn.classList.add('btn-auth-signed-in');
      } else {
        authBtn.textContent = 'Sign In';
        authBtn.title = 'Sign in to sync My Garage across devices & rebuilds';
        authBtn.classList.remove('btn-auth-signed-in');
      }
    }
    if (banner) {
      banner.classList.toggle('hidden', Boolean(currentUser));
    }
    if (statusEl) {
      if (currentUser) {
        const storeLabel = storageBackend === 'postgres' ? 'cloud database' : 'account database';
        statusEl.textContent = `Signed in as ${currentUser.email} · Synced to your ${storeLabel} across sessions.`;
      } else {
        statusEl.textContent = 'Guest mode (saved locally in this browser). Sign in to sync across devices & rebuilds.';
      }
    }
  }

  async function loadAuthStatus() {
    try {
      const res = await fetch('/api/auth/me');
      if (res.ok) {
        const data = await res.json();
        currentUser = data.user || null;
        storageBackend = data.storage_backend || 'sqlite';
      }
    } catch {
      currentUser = null;
    }
    updateAuthUI();
  }

  function setAuthMode(mode) {
    authMode = mode === 'register' ? 'register' : 'login';
    const isReg = authMode === 'register';
    $('auth-tab-login').classList.toggle('active', !isReg);
    $('auth-tab-register').classList.toggle('active', isReg);
    $('auth-name-field').classList.toggle('hidden', !isReg);
    $('btn-auth-submit').textContent = isReg ? 'Create Account' : 'Sign In';
    $('auth-password').setAttribute('autocomplete', isReg ? 'new-password' : 'current-password');
    $('auth-helper-text').textContent = isReg
      ? 'Create a free account to permanently tie your Garage saves to your email (any current browser saves are imported automatically).'
      : 'Sign in to load your saved 911s on any browser or device.';
    $('auth-error').classList.add('hidden');
    $('auth-error').textContent = '';
  }

  function openAuthModal(defaultMode = 'login') {
    const backdrop = $('auth-modal-backdrop');
    if (!backdrop) return;
    const form = $('auth-form');
    const tabs = backdrop.querySelector('.auth-mode-tabs');
    const signedInPanel = $('auth-signed-in-panel');

    if (currentUser) {
      $('auth-modal-title').textContent = 'Account';
      tabs.classList.add('hidden');
      form.classList.add('hidden');
      signedInPanel.classList.remove('hidden');
      $('auth-profile-name').textContent = currentUser.name || currentUser.email.split('@')[0];
      $('auth-profile-email').textContent = currentUser.email;
      $('auth-backend-note').textContent =
        storageBackend === 'postgres'
          ? 'Your My Garage saves are stored in managed PostgreSQL and persist across rebuilds and devices.'
          : 'Your My Garage saves are tied to your account and mirrored locally.';
    } else {
      $('auth-modal-title').textContent = 'My 911 Market Account';
      tabs.classList.remove('hidden');
      form.classList.remove('hidden');
      signedInPanel.classList.add('hidden');
      setAuthMode(defaultMode);
      $('auth-password').value = '';
    }
    backdrop.classList.remove('hidden');
    if (!currentUser) $('auth-email').focus();
  }

  function closeAuthModal() {
    $('auth-modal-backdrop')?.classList.add('hidden');
  }

  function pickSnapshot(item) {
    if (!item || !item.id) return null;
    return {
      id: item.id,
      source: item.source,
      source_name: item.source_name,
      listing_type: item.listing_type,
      title: item.title,
      url: item.url,
      image_url: item.image_url,
      year: item.year,
      generation: item.generation,
      model: item.model,
      body_style: item.body_style,
      transmission: item.transmission,
      mileage: item.mileage,
      price: item.price,
      price_label: item.price_label,
      no_reserve: item.no_reserve,
      location: item.location,
      posted_at: item.posted_at,
      ends_at: item.ends_at,
      raw_excerpt: item.raw_excerpt,
    };
  }

  async function syncLocalGarageWithServer() {
    const localMap = readLocalGarage();
    try {
      const res = await fetch('/api/garage');
      const data = await res.json();
      const serverItems = data.items || [];
      const serverIds = new Set(serverItems.map((i) => i.id));

      // Re-hydrate any locally saved cars missing on server (e.g. after Render free-tier sleep)
      let restored = false;
      for (const [id, rec] of Object.entries(localMap)) {
        if (!serverIds.has(id)) {
          await fetch(`/api/garage/${encodeURIComponent(id)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              status: rec.status || 'Watching',
              target_price: rec.target_price ?? null,
              notes: rec.notes || '',
              snapshot: rec.snapshot || null,
            }),
          });
          restored = true;
        }
      }

      // Mirror any server-side garage items into localStorage
      let dirty = false;
      for (const item of serverItems) {
        if (!localMap[item.id]) {
          localMap[item.id] = {
            status: item.garage?.status || 'Watching',
            target_price: item.garage?.target_price ?? null,
            notes: item.garage?.notes || '',
            snapshot: pickSnapshot(item),
          };
          dirty = true;
        }
      }
      if (dirty) writeLocalGarage(localMap);
      return restored;
    } catch {
      return false;
    }
  }

  async function toggleGarageSave(id, btnEl) {
    const isSaved = btnEl.classList.contains('saved');
    const localMap = readLocalGarage();
    try {
      if (isSaved) {
        await fetch(`/api/garage/${encodeURIComponent(id)}`, { method: 'DELETE' });
        delete localMap[id];
        writeLocalGarage(localMap);
        btnEl.classList.remove('saved');
        btnEl.textContent = '♡';
        showToast('Removed from My Garage');
      } else {
        const snapshot = pickSnapshot(listingsById.get(id));
        const res = await fetch(`/api/garage/${encodeURIComponent(id)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'Watching', snapshot }),
        });
        if (!res.ok) throw new Error('Save failed');
        localMap[id] = { status: 'Watching', target_price: null, notes: '', snapshot };
        writeLocalGarage(localMap);
        btnEl.classList.add('saved');
        btnEl.textContent = '♥';
        showToast('Saved to My Garage');
      }
      refreshGarageCount();
    } catch {
      showToast('Could not update My Garage');
    }
  }

  async function refreshGarageCount() {
    try {
      const res = await fetch('/api/garage');
      const data = await res.json();
      const count = (data.items || []).length;
      $('garage-tab-count').textContent = String(count);
      $('kpi-saved').textContent = String(count);
    } catch {
      // ignore
    }
  }

  async function loadGarage() {
    const grid = $('garage-grid');
    const empty = $('garage-empty');
    try {
      const res = await fetch('/api/garage');
      const data = await res.json();
      const items = data.items || [];
      $('garage-tab-count').textContent = String(items.length);
      $('kpi-saved').textContent = String(items.length);

      if (!items.length) {
        grid.innerHTML = '';
        empty.classList.remove('hidden');
        return;
      }
      empty.classList.add('hidden');

      grid.innerHTML = items
        .map((item) => {
          const g = item.garage || {};
          const diff = g.price_change;
          let deltaBadge = '<span class="price-delta-badge delta-flat">No change since saved</span>';
          if (diff != null && diff < 0) {
            deltaBadge = `<span class="price-delta-badge delta-drop">↓ ${fmtMoney(Math.abs(diff))} drop</span>`;
          } else if (diff != null && diff > 0) {
            deltaBadge = `<span class="price-delta-badge delta-rise">↑ ${fmtMoney(diff)} up</span>`;
          }

          const imgHtml = item.image_url
            ? `<img src="${esc(item.image_url)}" alt="${esc(item.title)}" />`
            : `<div class="card-placeholder">911</div>`;

          const statuses = ['Watching', 'Contacted', 'PPI Scheduled', 'Bidding', 'Passed'];
          const statusOpts = statuses
            .map((s) => `<option value="${s}" ${g.status === s ? 'selected' : ''}>${s}</option>`)
            .join('');

          return `
          <article class="garage-card" data-garage-id="${esc(item.id)}">
            <div class="garage-media">
              ${imgHtml}
              <div class="media-top-left">
                <span class="badge badge-source">${esc(item.source_name)}</span>
              </div>
              ${item.original_msrp ? `<div class="media-bottom-left"><span class="badge badge-msrp">MSRP ${fmtMoney(item.original_msrp)}</span></div>` : ''}
            </div>
            <div class="garage-body">
              <div class="garage-meta-row">
                <span class="card-kicker" style="margin:0;">${esc(item.year || '—')} · ${esc(item.subgeneration || item.generation)} · ${esc(item.model)}</span>
                ${deltaBadge}
              </div>
              <h3 class="card-title" style="margin-bottom:0;">
                <a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${esc(item.title)}</a>
              </h3>
              <div class="garage-meta-row">
                <strong class="price-main" style="font-size:1.2rem;">${fmtMoney(item.price)}</strong>
                <span class="score-badge ${scoreClass(item.value_label)}">${item.value_score ?? '—'} · ${esc(item.value_label || 'Market')}</span>
              </div>
              <div class="garage-form-row">
                <div class="field">
                  <label>Status</label>
                  <select class="g-status">${statusOpts}</select>
                </div>
                <div class="field">
                  <label>Target Price ($)</label>
                  <input type="number" class="g-target" value="${g.target_price ?? ''}" placeholder="e.g. 125000" step="1000" />
                </div>
              </div>
              <div class="field">
                <label>Notes (PPI, VIN, Seller)</label>
                <textarea class="garage-notes g-notes" placeholder="Add your notes...">${esc(g.notes || '')}</textarea>
              </div>
              <div class="garage-footer">
                <button class="btn btn-ghost btn-sm g-remove">Remove</button>
                <div style="display:flex;gap:0.4rem;">
                  <button class="btn btn-secondary btn-sm g-save">Save Notes</button>
                  <a class="btn btn-primary btn-sm" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">Open ↗</a>
                </div>
              </div>
            </div>
          </article>`;
        })
        .join('');

      grid.querySelectorAll('.garage-card').forEach((card) => {
        const id = card.dataset.garageId;
        card.querySelector('.g-save').addEventListener('click', async () => {
          const status = card.querySelector('.g-status').value;
          const targetRaw = card.querySelector('.g-target').value;
          const notes = card.querySelector('.g-notes').value;
          const targetPrice = targetRaw ? Number(targetRaw) : null;
          await fetch(`/api/garage/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              status,
              target_price: targetPrice,
              notes,
            }),
          });
          const localMap = readLocalGarage();
          if (localMap[id]) {
            localMap[id].status = status;
            localMap[id].target_price = targetPrice;
            localMap[id].notes = notes;
            writeLocalGarage(localMap);
          }
          showToast('Garage entry updated');
        });
        card.querySelector('.g-remove').addEventListener('click', async () => {
          await fetch(`/api/garage/${encodeURIComponent(id)}`, { method: 'DELETE' });
          const localMap = readLocalGarage();
          delete localMap[id];
          writeLocalGarage(localMap);
          showToast('Removed from My Garage');
          loadGarage();
          applyFilters();
        });
      });
    } catch {
      showToast('Failed to load My Garage');
    }
  }

  /* ---------------- Sales Comps Tab ---------------- */

  async function loadSales() {
    const gen = $('sales-filter-gen').value;
    const trans = $('sales-filter-trans').value;
    const params = new URLSearchParams();
    if (gen) params.set('generation', gen);
    if (trans) params.set('transmission', trans);

    try {
      const res = await fetch(`/api/sales?${params.toString()}`);
      const data = await res.json();

      const bench = $('benchmarks-grid');
      bench.innerHTML = (data.benchmarks || [])
        .map(
          (b) => `
          <div class="bench-card">
            <div class="bench-gen">Porsche ${esc(b.generation)}</div>
            <div class="bench-median">${fmtMoney(b.median_price)}</div>
            <div class="bench-sub">${b.count} sold · Range ${fmtMoney(b.min_price)} – ${fmtMoney(b.max_price)}</div>
          </div>`
        )
        .join('');

      const tbody = $('sales-tbody');
      tbody.innerHTML = (data.sales || [])
        .slice(0, 80)
        .map(
          (s) => `
          <tr>
            <td><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a></td>
            <td>${esc(s.generation)}</td>
            <td>${esc(s.model)}</td>
            <td>${esc(s.transmission)}</td>
            <td>${fmtMiles(s.mileage)}</td>
            <td>${s.sold ? '<span class="status-pill status-ok">Sold</span>' : '<span class="status-pill status-warn">Bid to</span>'}</td>
            <td><strong>${fmtMoney(s.sold_price)}</strong></td>
            <td>${esc((s.sold_at || '').slice(0, 10))}</td>
          </tr>`
        )
        .join('');
    } catch {
      showToast('Failed to load sales comps');
    }
  }

  /* ---------------- Email Alerts Tab & Modal ---------------- */

  function summarizeCurrentFilters() {
    const parts = [];
    if (state.generations.length) parts.push(`Gen: ${state.generations.join(', ')}`);
    if (state.bodyStyles.length) parts.push(`Body: ${state.bodyStyles.join(', ')}`);
    if (state.models.length) parts.push(`Model: ${state.models.join(', ')}`);
    if (state.yearMin || state.yearMax) parts.push(`Years: ${state.yearMin || 'Any'}–${state.yearMax || 'Any'}`);
    if (state.transmission) parts.push(`Trans: ${state.transmission}`);
    if (state.mileageMax) parts.push(`Under ${Number(state.mileageMax).toLocaleString()} mi`);
    if (state.priceMin || state.priceMax) parts.push(`Price: ${state.priceMin ? fmtMoney(state.priceMin) : 'Any'}–${state.priceMax ? fmtMoney(state.priceMax) : 'Any'}`);
    return parts.length ? parts.join(' · ') : 'All Porsche 911 listings';
  }

  function openAlertModal() {
    const summary = summarizeCurrentFilters();
    $('alert-filter-preview').innerHTML = `<strong>Active search filters:</strong> ${esc(summary)}`;
    if (!$('alert-label').value) {
      $('alert-label').value = summary.slice(0, 72);
    }
    $('alert-modal-backdrop').classList.remove('hidden');
  }

  function closeAlertModal() {
    $('alert-modal-backdrop').classList.add('hidden');
  }

  async function loadAlerts() {
    try {
      const res = await fetch('/api/alerts');
      const data = await res.json();
      const alerts = data.alerts || [];
      $('alerts-tab-count').textContent = String(alerts.length);

      const banner = $('smtp-banner');
      if (!data.smtp_configured) {
        banner.classList.remove('hidden');
        banner.innerHTML =
          '<strong>In-App Alert Logging Active:</strong> Outbound SMTP credentials are not configured yet, so every hourly match is logged below. Set <code>SMTP_HOST</code>, <code>SMTP_USER</code>, and <code>SMTP_PASS</code> to send real emails.';
      } else {
        banner.classList.add('hidden');
      }

      const list = $('alerts-list');
      if (!alerts.length) {
        list.innerHTML = '<p class="muted">No saved alerts yet. Click <strong>+ New Email Alert</strong> to get notified hourly.</p>';
      } else {
        list.innerHTML = alerts
          .map((a) => {
            const f = a.filters || {};
            const tags = [];
            if (f.generations?.length) tags.push(`Gen: ${f.generations.join(', ')}`);
            if (f.bodyStyles?.length) tags.push(`Body: ${f.bodyStyles.join(', ')}`);
            if (f.models?.length) tags.push(`Trim: ${f.models.join(', ')}`);
            if (f.transmission) tags.push(f.transmission);
            if (f.mileageMax) tags.push(`< ${Number(f.mileageMax).toLocaleString()} mi`);
            if (f.minValueScore) tags.push(`Score ${f.minValueScore}+`);
            return `
            <div class="alert-card">
              <div class="alert-card-head">
                <div>
                  <div class="alert-title">${esc(a.label)}</div>
                  <div class="alert-email">${esc(a.email)} · ${esc(a.frequency)}</div>
                </div>
                <button class="btn btn-ghost btn-sm" data-del-alert="${a.id}">Delete</button>
              </div>
              <div class="alert-tags">
                ${tags.map((t) => `<span class="spec-chip">${esc(t)}</span>`).join('') || '<span class="spec-chip">All 911s</span>'}
              </div>
            </div>`;
          })
          .join('');

        list.querySelectorAll('[data-del-alert]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            await fetch(`/api/alerts/${btn.dataset.delAlert}`, { method: 'DELETE' });
            showToast('Alert deleted');
            loadAlerts();
          });
        });
      }

      const tbody = $('deliveries-tbody');
      const deliveries = data.deliveries || [];
      tbody.innerHTML = deliveries.length
        ? deliveries
            .map(
              (d) => `
              <tr>
                <td><a href="${esc(d.listing_url)}" target="_blank" rel="noopener noreferrer">${esc(d.listing_title)}</a></td>
                <td>${esc(d.email)}</td>
                <td>${fmtMoney(d.listing_price)}</td>
                <td>${d.value_score ?? '—'}</td>
                <td><span class="status-pill ${d.delivery_status === 'emailed' ? 'status-ok' : 'status-warn'}">${esc(d.delivery_status)}</span></td>
                <td>${esc((d.sent_at || '').replace('T', ' ').slice(0, 16))}</td>
              </tr>`
            )
            .join('')
        : '<tr><td colspan="6" class="muted">No matched alert deliveries yet.</td></tr>';
    } catch {
      showToast('Failed to load alerts');
    }
  }

  /* ---------------- Sources Tab ---------------- */

  async function loadSources() {
    try {
      const res = await fetch('/api/sources');
      const data = await res.json();
      const grid = $('live-sources-grid');
      grid.innerHTML = (data.sources || [])
        .map(
          (s) => `
          <div class="source-card">
            <div class="source-card-top">
              <span class="source-name">${esc(s.name || s.source)}</span>
              <span class="status-pill ${s.status === 'ok' ? 'status-ok' : 'status-warn'}">${esc(s.status || 'pending')}</span>
            </div>
            <p class="muted">${s.active_listings ?? 0} live listings · ${s.completed_sales ?? 0} sales comps</p>
            <p class="muted" style="font-size:0.74rem;">Last sync: ${esc((s.finished_at || s.started_at || '').replace('T', ' ').slice(0, 16) || 'Never')}</p>
          </div>`
        )
        .join('');
    } catch {
      showToast('Failed to load sources');
    }
  }

  /* ---------------- Comp Valuation Drawer ---------------- */

  async function openCompDrawer(id) {
    $('comp-drawer-backdrop').classList.remove('hidden');
    $('drawer-body').innerHTML = '<p class="muted">Loading valuation comps...</p>';
    try {
      const res = await fetch(`/api/listings/${encodeURIComponent(id)}/comps`);
      const data = await res.json();
      const l = data.listing;
      $('drawer-source').textContent = `${l.source_name} · ${l.year || ''} ${l.subgeneration || l.generation || ''}`;
      $('drawer-title').textContent = l.title;

      const salesHtml = (data.completed_sales || [])
        .map(
          (c) => `
          <div class="comp-item">
            <div>
              <a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer"><strong>${esc(c.title)}</strong></a>
              <div class="muted" style="font-size:0.73rem;">${esc(c.transmission)} · ${fmtMiles(c.mileage)} · ${esc((c.sold_at || '').slice(0, 10))}</div>
            </div>
            <strong>${fmtMoney(c.sold_price)}</strong>
          </div>`
        )
        .join('');

      const activeHtml = (data.active_peers || [])
        .map(
          (c) => `
          <div class="comp-item">
            <div>
              <a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer"><strong>${esc(c.title)}</strong></a>
              <div class="muted" style="font-size:0.73rem;">${esc(c.source_name)} · ${esc(c.transmission)} · ${fmtMiles(c.mileage)}</div>
            </div>
            <strong>${fmtMoney(c.price)}</strong>
          </div>`
        )
        .join('');

      $('drawer-body').innerHTML = `
        ${l.image_url ? `<img class="drawer-hero-img" src="${esc(l.image_url)}" alt="${esc(l.title)}" />` : ''}
        <div class="drawer-stat-grid">
          <div class="drawer-stat">
            <span>Listed Price</span>
            <strong>${fmtMoney(l.price)}</strong>
          </div>
          <div class="drawer-stat">
            <span>Est. Market Value</span>
            <strong>${fmtMoney(l.estimated_market_value)}</strong>
          </div>
          <div class="drawer-stat">
            <span>Value Score</span>
            <strong>${l.value_score ?? '—'}/100</strong>
          </div>
        </div>
        ${l.original_msrp ? `<p class="muted"><strong>Original Window Sticker MSRP:</strong> ${fmtMoney(l.original_msrp)}</p>` : ''}
        <p class="muted">${esc(l.value_explanation || '')}</p>
        <div style="display:flex;gap:0.5rem;">
          <a class="btn btn-primary" style="flex:1;" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">Open Original Listing ↗</a>
        </div>
        <h3 class="subhead" style="margin:0.5rem 0 0;">Completed Sales Comps (${(data.completed_sales || []).length})</h3>
        ${salesHtml || '<p class="muted">No close completed sales comps found yet.</p>'}
        <h3 class="subhead" style="margin:0.5rem 0 0;">Active Peer Comps (${(data.active_peers || []).length})</h3>
        ${activeHtml || '<p class="muted">No active peer comps found.</p>'}
      `;
    } catch {
      $('drawer-body').innerHTML = '<p class="muted">Failed to load valuation details.</p>';
    }
  }

  /* ---------------- Event Wiring ---------------- */

  function toggleArrayItem(arr, val) {
    return arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val];
  }

  function wireEvents() {
    // Tabs
    document.querySelectorAll('.tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.tab;
        document.querySelectorAll('.tab').forEach((t) => {
          t.classList.toggle('active', t === tab);
          t.setAttribute('aria-selected', t === tab ? 'true' : 'false');
        });
        document.querySelectorAll('.tab-panel').forEach((p) => {
          p.classList.toggle('active', p.id === `tab-${target}`);
        });
        if (target === 'garage') loadGarage();
        if (target === 'sales') loadSales();
        if (target === 'alerts') loadAlerts();
        if (target === 'sites') loadSources();
      });
    });

    // Multi-select Generation Pills
    document.querySelectorAll('#gen-pills .pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.generations = toggleArrayItem(state.generations, btn.dataset.gen);
        syncControlsFromState();
        applyFilters();
      });
    });

    // Multi-select Body Style Pills
    document.querySelectorAll('#body-pills .pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.bodyStyles = toggleArrayItem(state.bodyStyles, btn.dataset.body);
        syncControlsFromState();
        applyFilters();
      });
    });

    // Quick Trim Family Pills (S, GTS, Turbo, GT3...)
    document.querySelectorAll('#trim-family-pills .pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.models = toggleArrayItem(state.models, btn.dataset.model);
        syncControlsFromState();
        applyFilters();
      });
    });

    // Multi-select Models Dropdown Toggle
    const modelBtn = $('model-dropdown-btn');
    const modelMenu = $('model-dropdown-menu');
    modelBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      modelMenu.classList.toggle('hidden');
    });
    document.addEventListener('click', (e) => {
      if (!modelMenu.contains(e.target) && e.target !== modelBtn) {
        modelMenu.classList.add('hidden');
      }
    });

    // Standard Filter Inputs
    const bindSelect = (id, key) => {
      $(id).addEventListener('change', (e) => {
        state[key] = e.target.value;
        applyFilters();
      });
    };
    bindSelect('filter-year-min', 'yearMin');
    bindSelect('filter-year-max', 'yearMax');
    bindSelect('filter-trans', 'transmission');
    bindSelect('filter-mileage', 'mileageMax');
    bindSelect('filter-source', 'source');
    bindSelect('filter-type', 'listingType');
    bindSelect('filter-sort', 'sort');

    let debounceTimer;
    const bindInput = (id, key) => {
      $(id).addEventListener('input', (e) => {
        state[key] = e.target.value.trim();
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(applyFilters, 260);
      });
    };
    bindInput('filter-price-min', 'priceMin');
    bindInput('filter-price-max', 'priceMax');
    bindInput('filter-q', 'q');

    // Reset Filters
    const resetAll = () => {
      state = { ...DEFAULT_STATE };
      syncControlsFromState();
      applyFilters();
      showToast('Filters reset');
    };
    $('btn-reset').addEventListener('click', resetAll);
    $('btn-empty-reset').addEventListener('click', resetAll);

    // Deep Search Live Sites with Active Filters
    const deepBtn = $('btn-deep-search');
    if (deepBtn) {
      deepBtn.addEventListener('click', async () => {
        const orig = deepBtn.textContent;
        deepBtn.disabled = true;
        deepBtn.textContent = 'Searching live sites...';
        try {
          const res = await fetch('/api/search-live', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              yearMin: state.yearMin || undefined,
              yearMax: state.yearMax || undefined,
              bodyStyles: state.bodyStyles,
              transmission: state.transmission || undefined,
              priceMin: state.priceMin || undefined,
              priceMax: state.priceMax || undefined,
              maxMileage: state.mileageMax || undefined,
            }),
          });
          const data = await res.json();
          await applyFilters();
          showToast(`Deep search pulled ${data.found ?? 0} live 911s (${data.newly_added ?? 0} new)`);
        } catch {
          showToast('Live deep search failed — try again');
        } finally {
          deepBtn.disabled = false;
          deepBtn.textContent = orig;
        }
      });
    }

    // Refresh Live Sync
    $('btn-sync').addEventListener('click', async () => {
      const dot = document.querySelector('#btn-sync .sync-dot');
      const label = $('sync-label');
      dot.classList.add('spinning');
      label.textContent = 'Syncing...';
      try {
        await fetch('/api/sync', { method: 'POST' });
        await applyFilters();
        showToast('Live Porsche 911 sources refreshed');
      } catch {
        showToast('Sync failed — try again');
      } finally {
        dot.classList.remove('spinning');
        label.textContent = 'Refresh Live';
      }
    });

    // Drawer Close
    $('btn-close-drawer').addEventListener('click', () => $('comp-drawer-backdrop').classList.add('hidden'));
    $('comp-drawer-backdrop').addEventListener('click', (e) => {
      if (e.target === $('comp-drawer-backdrop')) $('comp-drawer-backdrop').classList.add('hidden');
    });

    // Add / Track Listing Modal
    const closeAdd = () => $('add-modal-backdrop').classList.add('hidden');
    $('btn-add-listing').addEventListener('click', () => $('add-modal-backdrop').classList.remove('hidden'));
    $('btn-close-modal').addEventListener('click', closeAdd);
    $('btn-cancel-modal').addEventListener('click', closeAdd);
    $('add-listing-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        source: $('add-source').value,
        listing_type: $('add-type').value,
        title: $('add-title').value.trim(),
        url: $('add-url').value.trim(),
        price: Number($('add-price').value),
        mileage: $('add-mileage').value ? Number($('add-mileage').value) : null,
        transmission: $('add-trans').value || undefined,
        location: $('add-location').value.trim() || undefined,
      };
      const res = await fetch('/api/listings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        $('add-listing-form').reset();
        closeAdd();
        showToast('911 added & scored!');
        applyFilters();
      } else {
        showToast('Could not save listing');
      }
    });

    // Email Alert Modal
    $('btn-open-alert').addEventListener('click', openAlertModal);
    $('btn-empty-alert').addEventListener('click', openAlertModal);
    $('btn-alerts-new').addEventListener('click', openAlertModal);
    $('btn-close-alert-modal').addEventListener('click', closeAlertModal);
    $('btn-cancel-alert-modal').addEventListener('click', closeAlertModal);
    $('alert-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const filters = {
        generations: state.generations,
        bodyStyles: state.bodyStyles,
        models: state.models,
        yearMin: state.yearMin || undefined,
        yearMax: state.yearMax || undefined,
        transmission: state.transmission || undefined,
        mileageMax: state.mileageMax || undefined,
        priceMin: state.priceMin || undefined,
        priceMax: state.priceMax || undefined,
        minValueScore: $('alert-min-score').value ? Number($('alert-min-score').value) : undefined,
      };
      const res = await fetch('/api/alerts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: $('alert-email').value.trim(),
          label: $('alert-label').value.trim(),
          frequency: $('alert-freq').value,
          filters,
        }),
      });
      if (res.ok) {
        closeAlertModal();
        showToast('Hourly email alert saved!');
        loadAlerts();
      } else {
        showToast('Please enter a valid email address');
      }
    });

    // Mobile hamburger menu
    const mobileMenuBtn = $('btn-mobile-menu');
    const topbarMenu = $('topbar-menu');
    const closeMobileMenu = () => {
      if (!topbarMenu || !mobileMenuBtn) return;
      topbarMenu.classList.remove('open');
      mobileMenuBtn.setAttribute('aria-expanded', 'false');
    };
    if (mobileMenuBtn && topbarMenu) {
      mobileMenuBtn.addEventListener('click', () => {
        const isOpen = topbarMenu.classList.toggle('open');
        mobileMenuBtn.setAttribute('aria-expanded', String(isOpen));
      });
      topbarMenu.querySelectorAll('.tab, .btn').forEach((el) => {
        el.addEventListener('click', closeMobileMenu);
      });
    }

    // Auth modal & actions
    $('btn-auth')?.addEventListener('click', () => openAuthModal('login'));
    $('btn-garage-signin')?.addEventListener('click', () => openAuthModal('register'));
    $('btn-close-auth-modal')?.addEventListener('click', closeAuthModal);
    $('btn-cancel-auth-modal')?.addEventListener('click', closeAuthModal);
    $('btn-auth-close-signed-in')?.addEventListener('click', closeAuthModal);
    $('auth-modal-backdrop')?.addEventListener('click', (e) => {
      if (e.target === $('auth-modal-backdrop')) closeAuthModal();
    });
    $('auth-tab-login')?.addEventListener('click', () => setAuthMode('login'));
    $('auth-tab-register')?.addEventListener('click', () => setAuthMode('register'));

    $('auth-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('auth-error');
      errEl.classList.add('hidden');
      const email = $('auth-email').value.trim();
      const password = $('auth-password').value;
      const name = $('auth-name').value.trim();
      const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const guestLocal = readLocalGarage(GARAGE_STORAGE_KEY);
      const localHidden = readLocalHidden();

      const submitBtn = $('btn-auth-submit');
      submitBtn.disabled = true;
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, name, local_garage: guestLocal, local_hidden: localHidden }),
        });
        const data = await res.json();
        if (!res.ok) {
          errEl.textContent = data.error || 'Authentication failed';
          errEl.classList.remove('hidden');
          return;
        }
        currentUser = data.user;
        storageBackend = data.storage_backend || storageBackend;
        updateAuthUI();
        closeAuthModal();
        await syncLocalGarageWithServer();
        await applyFilters();
        if ($('tab-garage')?.classList.contains('active')) await loadGarage();
        const extra = data.imported_count ? ` (${data.imported_count} saved cars imported)` : '';
        showToast(authMode === 'register' ? `Account created${extra}` : `Signed in as ${currentUser.email}`);
      } catch {
        errEl.textContent = 'Network error. Please try again.';
        errEl.classList.remove('hidden');
      } finally {
        submitBtn.disabled = false;
      }
    });

    $('btn-auth-logout')?.addEventListener('click', async () => {
      try {
        await fetch('/api/auth/logout', { method: 'POST' });
      } catch {
        // ignore
      }
      currentUser = null;
      updateAuthUI();
      closeAuthModal();
      await applyFilters();
      if ($('tab-garage')?.classList.contains('active')) await loadGarage();
      showToast('Signed out');
    });

    // Toggle hidden listings view
    $('btn-toggle-hidden')?.addEventListener('click', () => {
      showingHiddenOnly = !showingHiddenOnly;
      applyFilters();
    });

    // Sales filters
    $('sales-filter-gen').addEventListener('change', loadSales);
    $('sales-filter-trans').addEventListener('change', loadSales);
  }

  /* ---------------- Boot ---------------- */

  populateYearDropdowns();
  loadPersistedFilters();
  syncControlsFromState();
  wireEvents();
  loadAuthStatus()
    .then(() => syncLocalGarageWithServer())
    .finally(() => {
      applyFilters();
      loadAlerts();
    });
})();
