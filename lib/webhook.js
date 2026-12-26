const { CONFIG, log, isSnowflake } = require('./config');

function formatOwnerMention(ownerId) {
  const v = String(ownerId || '').trim();
  if (!v) return '';
  return isSnowflake(v) ? `<@${v}>` : v;
}

async function sendWebhook({ title, description, color = 0x5865f2, fields = [], thumbnail }, opts = {}) {
  const url = (opts.webhookUrl ?? CONFIG.webhookUrl).trim();
  if (!url) return false;
  const ownerText = formatOwnerMention(opts.ownerId ?? CONFIG.ownerId);
  const fetchFn = opts.fetch || globalThis.fetch;
  if (typeof fetchFn !== 'function') return false;

  const payload = {
    ...(ownerText ? { content: ownerText } : {}),
    embeds: [{
      title,
      description,
      color,
      ...(thumbnail ? { thumbnail: { url: thumbnail } } : {}),
      ...(fields.length ? { fields } : {}),
      timestamp: new Date().toISOString(),
    }],
  };

  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      ...(AbortSignal?.timeout ? { signal: AbortSignal.timeout(10000) } : {}),
    });
    if (!res.ok) {
      log.warn(`[WEBHOOK] HTTP ${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    log.warn('[WEBHOOK] Failed:', err?.message || err);
    return false;
  }
}

module.exports = { formatOwnerMention, sendWebhook };
