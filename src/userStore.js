const crypto = require('node:crypto');
const { Pool } = require('pg');

const SESSION_COOKIE = 'p911_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function parseCookies(cookieHeader = '') {
  const out = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function setSessionCookie(req, res, token) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${SESSION_COOKIE}=`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=0',
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function createUserStore(sqliteDb, databaseUrl = process.env.DATABASE_URL || '') {
  const usePg = Boolean(databaseUrl && /^postgres(ql)?:\/\//i.test(databaseUrl));
  let pool = null;
  let pgReady = null;

  if (usePg) {
    const needsSsl = !/localhost|127\.0\.0\.1/i.test(databaseUrl);
    pool = new Pool({
      connectionString: databaseUrl,
      ssl: needsSsl ? { rejectUnauthorized: false } : false,
      max: 5,
    });
    pgReady = pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS user_sessions (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_garage (
        user_id TEXT NOT NULL,
        listing_id TEXT NOT NULL,
        saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        saved_price INTEGER,
        target_price INTEGER,
        status TEXT NOT NULL DEFAULT 'Watching',
        notes TEXT NOT NULL DEFAULT '',
        snapshot_json TEXT,
        PRIMARY KEY (user_id, listing_id)
      );
      CREATE INDEX IF NOT EXISTS idx_user_garage_user ON user_garage(user_id, saved_at DESC);
      CREATE TABLE IF NOT EXISTS user_hidden (
        user_id TEXT NOT NULL,
        listing_id TEXT NOT NULL,
        hidden_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (user_id, listing_id)
      );
      CREATE INDEX IF NOT EXISTS idx_user_hidden_user ON user_hidden(user_id);
    `).catch((err) => {
      console.error('[userStore] Postgres init error:', err.message);
      throw err;
    });
  } else {
    sqliteDb.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_sessions (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_garage (
        user_id TEXT NOT NULL,
        listing_id TEXT NOT NULL,
        saved_at TEXT NOT NULL,
        saved_price INTEGER,
        target_price INTEGER,
        status TEXT NOT NULL DEFAULT 'Watching',
        notes TEXT NOT NULL DEFAULT '',
        snapshot_json TEXT,
        PRIMARY KEY (user_id, listing_id)
      );
      CREATE INDEX IF NOT EXISTS idx_user_garage_user ON user_garage(user_id, saved_at DESC);
      CREATE TABLE IF NOT EXISTS user_hidden (
        user_id TEXT NOT NULL,
        listing_id TEXT NOT NULL,
        hidden_at TEXT NOT NULL,
        PRIMARY KEY (user_id, listing_id)
      );
      CREATE INDEX IF NOT EXISTS idx_user_hidden_user ON user_hidden(user_id);
    `);

    // One-time migration from legacy saved_garage table into user_garage ('guest')
    const migratedCount = sqliteDb.prepare("SELECT COUNT(*) AS n FROM user_garage WHERE user_id = 'guest'").get();
    const legacyCount = sqliteDb.prepare('SELECT COUNT(*) AS n FROM saved_garage').get();
    if (migratedCount && migratedCount.n === 0 && legacyCount && legacyCount.n > 0) {
      sqliteDb.exec(`
        INSERT OR IGNORE INTO user_garage (user_id, listing_id, saved_at, saved_price, target_price, status, notes, snapshot_json)
        SELECT 'guest', listing_id, saved_at, saved_price, target_price, status, COALESCE(notes, ''), NULL
        FROM saved_garage
      `);
    }
  }

  async function ensureReady() {
    if (pgReady) await pgReady;
  }

  async function createUser({ email, password, name = '' }) {
    await ensureReady();
    const normEmail = normalizeEmail(email);
    if (!normEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normEmail)) {
      throw new Error('Please enter a valid email address.');
    }
    if (!password || String(password).length < 6) {
      throw new Error('Password must be at least 6 characters.');
    }
    const id = 'usr_' + crypto.randomBytes(12).toString('hex');
    const cleanName = String(name || '').trim().slice(0, 80) || normEmail.split('@')[0];
    const passwordHash = hashPassword(password);
    const createdAt = new Date().toISOString();

    if (usePg) {
      const existing = await pool.query('SELECT id FROM users WHERE email = $1', [normEmail]);
      if (existing.rows.length > 0) {
        throw new Error('An account with this email already exists. Try signing in.');
      }
      await pool.query(
        'INSERT INTO users (id, email, name, password_hash, created_at) VALUES ($1, $2, $3, $4, $5)',
        [id, normEmail, cleanName, passwordHash, createdAt]
      );
    } else {
      const existing = sqliteDb.prepare('SELECT id FROM users WHERE email = ?').get(normEmail);
      if (existing) {
        throw new Error('An account with this email already exists. Try signing in.');
      }
      sqliteDb
        .prepare('INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, normEmail, cleanName, passwordHash, createdAt);
    }

    return { id, email: normEmail, name: cleanName, created_at: createdAt };
  }

  async function authenticateUser({ email, password }) {
    await ensureReady();
    const normEmail = normalizeEmail(email);
    if (!normEmail || !password) {
      throw new Error('Email and password are required.');
    }
    let row = null;
    if (usePg) {
      const res = await pool.query('SELECT id, email, name, password_hash, created_at FROM users WHERE email = $1', [normEmail]);
      row = res.rows[0] || null;
    } else {
      row = sqliteDb.prepare('SELECT id, email, name, password_hash, created_at FROM users WHERE email = ?').get(normEmail) || null;
    }
    if (!row || !verifyPassword(password, row.password_hash)) {
      throw new Error('Invalid email or password.');
    }
    return { id: row.id, email: row.email, name: row.name, created_at: row.created_at };
  }

  async function createSession(userId) {
    await ensureReady();
    const token = crypto.randomBytes(32).toString('hex');
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    if (usePg) {
      await pool.query(
        'INSERT INTO user_sessions (token, user_id, created_at, expires_at) VALUES ($1, $2, $3, $4)',
        [token, userId, createdAt, expiresAt]
      );
    } else {
      sqliteDb
        .prepare('INSERT INTO user_sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(token, userId, createdAt, expiresAt);
    }
    return token;
  }

  async function getUserBySessionToken(token) {
    if (!token) return null;
    await ensureReady();
    const nowIso = new Date().toISOString();
    if (usePg) {
      const res = await pool.query(
        `SELECT u.id, u.email, u.name, u.created_at
         FROM user_sessions s
         INNER JOIN users u ON u.id = s.user_id
         WHERE s.token = $1 AND s.expires_at > $2`,
        [token, nowIso]
      );
      return res.rows[0] || null;
    }
    const row = sqliteDb
      .prepare(
        `SELECT u.id, u.email, u.name, u.created_at
         FROM user_sessions s
         INNER JOIN users u ON u.id = s.user_id
         WHERE s.token = ? AND s.expires_at > ?`
      )
      .get(token, nowIso);
    return row ? { ...row } : null;
  }

  async function deleteSession(token) {
    if (!token) return;
    await ensureReady();
    if (usePg) {
      await pool.query('DELETE FROM user_sessions WHERE token = $1', [token]);
    } else {
      sqliteDb.prepare('DELETE FROM user_sessions WHERE token = ?').run(token);
    }
  }

  async function getRequestUser(req) {
    const cookies = parseCookies(req.headers.cookie || '');
    const token = cookies[SESSION_COOKIE];
    if (!token) return null;
    return getUserBySessionToken(token);
  }

  async function getGarageEntries(userId) {
    await ensureReady();
    const uid = userId || 'guest';
    if (usePg) {
      const res = await pool.query(
        'SELECT user_id, listing_id, saved_at, saved_price, target_price, status, notes, snapshot_json FROM user_garage WHERE user_id = $1 ORDER BY saved_at DESC',
        [uid]
      );
      return res.rows.map((r) => ({
        ...r,
        saved_at: r.saved_at instanceof Date ? r.saved_at.toISOString() : r.saved_at,
        snapshot: r.snapshot_json ? safeJsonParse(r.snapshot_json) : null,
      }));
    }
    return sqliteDb
      .prepare('SELECT user_id, listing_id, saved_at, saved_price, target_price, status, notes, snapshot_json FROM user_garage WHERE user_id = ? ORDER BY saved_at DESC')
      .all(uid)
      .map((r) => ({
        ...r,
        snapshot: r.snapshot_json ? safeJsonParse(r.snapshot_json) : null,
      }));
  }

  async function getGarageMapForUser(userId) {
    const entries = await getGarageEntries(userId);
    const map = new Map();
    for (const e of entries) map.set(e.listing_id, e);
    return map;
  }

  async function saveGarageEntry(userId, listingId, { saved_price = null, target_price = null, status = 'Watching', notes = '', snapshot = null } = {}) {
    await ensureReady();
    const uid = userId || 'guest';
    const now = new Date().toISOString();
    const snapStr = snapshot ? JSON.stringify(snapshot) : null;

    if (usePg) {
      await pool.query(
        `INSERT INTO user_garage (user_id, listing_id, saved_at, saved_price, target_price, status, notes, snapshot_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (user_id, listing_id) DO UPDATE SET
           target_price = COALESCE(EXCLUDED.target_price, user_garage.target_price),
           status = COALESCE(EXCLUDED.status, user_garage.status),
           notes = CASE WHEN EXCLUDED.notes != '' THEN EXCLUDED.notes ELSE user_garage.notes END,
           snapshot_json = COALESCE(EXCLUDED.snapshot_json, user_garage.snapshot_json)`,
        [uid, listingId, now, saved_price, target_price, status || 'Watching', notes || '', snapStr]
      );
      const res = await pool.query(
        'SELECT user_id, listing_id, saved_at, saved_price, target_price, status, notes, snapshot_json FROM user_garage WHERE user_id = $1 AND listing_id = $2',
        [uid, listingId]
      );
      const row = res.rows[0];
      return row ? { ...row, saved_at: row.saved_at instanceof Date ? row.saved_at.toISOString() : row.saved_at } : null;
    }

    sqliteDb
      .prepare(
        `INSERT INTO user_garage (user_id, listing_id, saved_at, saved_price, target_price, status, notes, snapshot_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, listing_id) DO UPDATE SET
           target_price = COALESCE(excluded.target_price, user_garage.target_price),
           status = COALESCE(excluded.status, user_garage.status),
           notes = CASE WHEN excluded.notes != '' THEN excluded.notes ELSE user_garage.notes END,
           snapshot_json = COALESCE(excluded.snapshot_json, user_garage.snapshot_json)`
      )
      .run(uid, listingId, now, saved_price, target_price, status || 'Watching', notes || '', snapStr);

    const row = sqliteDb
      .prepare('SELECT user_id, listing_id, saved_at, saved_price, target_price, status, notes, snapshot_json FROM user_garage WHERE user_id = ? AND listing_id = ?')
      .get(uid, listingId);
    return row ? { ...row } : null;
  }

  async function updateGarageItem(userId, listingId, { target_price, status, notes } = {}) {
    await ensureReady();
    const uid = userId || 'guest';
    let existing = null;
    if (usePg) {
      const res = await pool.query('SELECT * FROM user_garage WHERE user_id = $1 AND listing_id = $2', [uid, listingId]);
      existing = res.rows[0] || null;
    } else {
      existing = sqliteDb.prepare('SELECT * FROM user_garage WHERE user_id = ? AND listing_id = ?').get(uid, listingId) || null;
    }
    if (!existing) return null;

    const nextTarget =
      target_price !== undefined
        ? target_price === '' || target_price === null
          ? null
          : Number(target_price)
        : existing.target_price;
    const nextStatus = status !== undefined && status ? String(status) : existing.status;
    const nextNotes = notes !== undefined ? String(notes) : existing.notes;

    if (usePg) {
      await pool.query(
        'UPDATE user_garage SET target_price = $1, status = $2, notes = $3 WHERE user_id = $4 AND listing_id = $5',
        [nextTarget, nextStatus, nextNotes, uid, listingId]
      );
      const res = await pool.query('SELECT * FROM user_garage WHERE user_id = $1 AND listing_id = $2', [uid, listingId]);
      const row = res.rows[0];
      return row ? { ...row, saved_at: row.saved_at instanceof Date ? row.saved_at.toISOString() : row.saved_at } : null;
    }

    sqliteDb
      .prepare('UPDATE user_garage SET target_price = ?, status = ?, notes = ? WHERE user_id = ? AND listing_id = ?')
      .run(nextTarget, nextStatus, nextNotes, uid, listingId);
    const row = sqliteDb.prepare('SELECT * FROM user_garage WHERE user_id = ? AND listing_id = ?').get(uid, listingId);
    return row ? { ...row } : null;
  }

  async function removeGarageItem(userId, listingId) {
    await ensureReady();
    const uid = userId || 'guest';
    if (usePg) {
      await pool.query('DELETE FROM user_garage WHERE user_id = $1 AND listing_id = $2', [uid, listingId]);
    } else {
      sqliteDb.prepare('DELETE FROM user_garage WHERE user_id = ? AND listing_id = ?').run(uid, listingId);
    }
  }

  async function importGuestSaves(userId) {
    if (!userId || userId === 'guest') return 0;
    const guestEntries = await getGarageEntries('guest');
    let imported = 0;
    for (const g of guestEntries) {
      await saveGarageEntry(userId, g.listing_id, {
        saved_price: g.saved_price,
        target_price: g.target_price,
        status: g.status,
        notes: g.notes,
        snapshot: g.snapshot,
      });
      imported++;
    }
    return imported;
  }

  async function getHiddenSetForUser(userId) {
    await ensureReady();
    const uid = userId || 'guest';
    if (usePg) {
      const res = await pool.query('SELECT listing_id FROM user_hidden WHERE user_id = $1', [uid]);
      return new Set(res.rows.map((r) => r.listing_id));
    }
    const rows = sqliteDb.prepare('SELECT listing_id FROM user_hidden WHERE user_id = ?').all(uid);
    return new Set(rows.map((r) => r.listing_id));
  }

  async function hideListingForUser(userId, listingId) {
    await ensureReady();
    const uid = userId || 'guest';
    const now = new Date().toISOString();
    if (usePg) {
      await pool.query(
        'INSERT INTO user_hidden (user_id, listing_id, hidden_at) VALUES ($1, $2, $3) ON CONFLICT (user_id, listing_id) DO NOTHING',
        [uid, listingId, now]
      );
    } else {
      sqliteDb
        .prepare('INSERT OR IGNORE INTO user_hidden (user_id, listing_id, hidden_at) VALUES (?, ?, ?)')
        .run(uid, listingId, now);
    }
  }

  async function unhideListingForUser(userId, listingId) {
    await ensureReady();
    const uid = userId || 'guest';
    if (usePg) {
      await pool.query('DELETE FROM user_hidden WHERE user_id = $1 AND listing_id = $2', [uid, listingId]);
    } else {
      sqliteDb.prepare('DELETE FROM user_hidden WHERE user_id = ? AND listing_id = ?').run(uid, listingId);
    }
  }

  async function unhideAllForUser(userId) {
    await ensureReady();
    const uid = userId || 'guest';
    if (usePg) {
      await pool.query('DELETE FROM user_hidden WHERE user_id = $1', [uid]);
    } else {
      sqliteDb.prepare('DELETE FROM user_hidden WHERE user_id = ?').run(uid);
    }
  }

  async function close() {
    if (pool) await pool.end();
  }

  return {
    backend: usePg ? 'postgres' : 'sqlite',
    createUser,
    authenticateUser,
    createSession,
    getUserBySessionToken,
    deleteSession,
    getRequestUser,
    getGarageEntries,
    getGarageMapForUser,
    saveGarageEntry,
    updateGarageItem,
    removeGarageItem,
    importGuestSaves,
    getHiddenSetForUser,
    hideListingForUser,
    unhideListingForUser,
    unhideAllForUser,
    close,
  };
}

function safeJsonParse(str) {
  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
}

module.exports = {
  SESSION_COOKIE,
  createUserStore,
  parseCookies,
  setSessionCookie,
  clearSessionCookie,
};
