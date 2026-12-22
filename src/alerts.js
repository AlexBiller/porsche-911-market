const nodemailer = require('nodemailer');

function matchesAlertFilters(item, filters = {}) {
  const gens = Array.isArray(filters.generations) ? filters.generations : [];
  const models = Array.isArray(filters.models) ? filters.models : [];
  const bodies = Array.isArray(filters.bodyStyles) ? filters.bodyStyles : [];

  if (filters.yearMin && (!item.year || item.year < Number(filters.yearMin))) return false;
  if (filters.yearMax && (!item.year || item.year > Number(filters.yearMax))) return false;
  if (gens.length > 0 && !gens.includes(item.subgeneration) && !gens.includes(item.generation)) {
    return false;
  }
  if (models.length > 0) {
    const ok =
      models.includes(item.model) ||
      (models.includes('S') && ['Carrera S', 'Carrera 4S', 'Targa 4S'].includes(item.model)) ||
      (models.includes('GTS') && ['Carrera GTS', 'Carrera 4 GTS', 'Targa 4 GTS'].includes(item.model));
    if (!ok) return false;
  }
  if (bodies.length > 0 && !bodies.includes(item.body_style)) return false;
  if (filters.transmission && item.transmission !== filters.transmission) return false;
  if (filters.maxMileage && (item.mileage == null || item.mileage > Number(filters.maxMileage))) {
    return false;
  }
  if (filters.priceMin && (item.price == null || item.price < Number(filters.priceMin))) return false;
  if (filters.priceMax && (item.price == null || item.price > Number(filters.priceMax))) return false;
  if (filters.minValueScore && (item.value_score == null || item.value_score < Number(filters.minValueScore))) {
    return false;
  }
  return true;
}

function isSmtpConfigured() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function createTransporter() {
  if (!isSmtpConfigured()) return null;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || 'false') === 'true',
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
}

async function sendAlertEmail(email, alertLabel, listings) {
  const transporter = createTransporter();
  if (!transporter) return { sent: false, status: 'in_app_logged' };

  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  const rowsHtml = listings
    .map(
      (l) => `
      <tr>
        <td style="padding:10px;border-bottom:1px solid #262e3d;">
          <a href="${l.url}" style="color:#d5001c;font-weight:700;text-decoration:none;">${l.title}</a><br/>
          <span style="color:#94a3b8;font-size:12px;">${l.source_name} · ${l.subgeneration || l.generation || ''} · ${l.transmission || ''} · ${l.mileage ? l.mileage.toLocaleString() + ' mi' : 'Mileage N/A'}</span>
        </td>
        <td style="padding:10px;border-bottom:1px solid #262e3d;font-weight:700;white-space:nowrap;">
          ${l.price ? '$' + l.price.toLocaleString() : '—'}
        </td>
        <td style="padding:10px;border-bottom:1px solid #262e3d;font-weight:700;color:#10b981;white-space:nowrap;">
          ${l.value_score != null ? l.value_score + '/100' : '—'}
        </td>
      </tr>`
    )
    .join('');

  await transporter.sendMail({
    from: `"911 Market Alerts" <${from}>`,
    to: email,
    subject: `911 Market: ${listings.length} new match${listings.length > 1 ? 'es' : ''} for "${alertLabel}"`,
    html: `
      <div style="font-family:Arial,sans-serif;background:#0a0b0e;color:#f1f5f9;padding:24px;">
        <h2 style="margin:0 0 8px;color:#fff;">911 MARKET · NEW MATCHING PORSCHE 911s</h2>
        <p style="color:#94a3b8;margin:0 0 16px;">Saved alert: <strong>${alertLabel}</strong></p>
        <table style="width:100%;border-collapse:collapse;background:#14171f;border-radius:8px;">
          <thead>
            <tr style="text-align:left;color:#94a3b8;font-size:12px;">
              <th style="padding:10px;">Vehicle</th>
              <th style="padding:10px;">Price</th>
              <th style="padding:10px;">Score</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    `,
  });

  return { sent: true, status: 'sent' };
}

async function processAlertsForListings(db, scoredListings) {
  const alerts = db.prepare('SELECT * FROM email_alerts WHERE active = 1').all();
  if (!alerts.length || !scoredListings.length) return [];

  const summary = [];
  const now = new Date().toISOString();

  for (const alert of alerts) {
    let filters = {};
    try {
      filters = JSON.parse(alert.filters_json || '{}');
    } catch {
      continue;
    }

    const matched = scoredListings.filter((item) => {
      if (!matchesAlertFilters(item, filters)) return false;
      const alreadySent = db
        .prepare('SELECT 1 FROM alert_deliveries WHERE alert_id = ? AND listing_id = ?')
        .get(alert.id, item.id);
      return !alreadySent;
    });

    if (!matched.length) continue;

    let deliveryStatus = 'in_app_logged';
    try {
      const res = await sendAlertEmail(alert.email, alert.label, matched.slice(0, 15));
      deliveryStatus = res.status;
    } catch {
      deliveryStatus = 'error';
    }

    const insertDel = db.prepare(`
      INSERT OR IGNORE INTO alert_deliveries
        (alert_id, email, listing_id, listing_title, listing_url, listing_price, value_score, delivery_status, sent_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const item of matched.slice(0, 25)) {
      insertDel.run(
        alert.id,
        alert.email,
        item.id,
        item.title,
        item.url,
        item.price != null ? item.price : null,
        item.value_score != null ? item.value_score : null,
        deliveryStatus,
        now
      );
    }

    db.prepare('UPDATE email_alerts SET last_sent_at = ? WHERE id = ?').run(now, alert.id);
    summary.push({ alert_id: alert.id, email: alert.email, matched_count: matched.length, status: deliveryStatus });
  }

  return summary;
}

module.exports = {
  matchesAlertFilters,
  isSmtpConfigured,
  processAlertsForListings,
};
