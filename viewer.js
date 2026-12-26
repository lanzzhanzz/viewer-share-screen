require('dotenv').config();

// Prevent discord.js-selfbot-v13 from crashing on newer Discord message component types
try {
  const BaseMessageComponent = require('discord.js-selfbot-v13/src/structures/BaseMessageComponent');
  const origCreate = BaseMessageComponent.create;
  BaseMessageComponent.create = function (data, client) {
    try {
      return origCreate.call(this, data, client);
    } catch (err) {
      if (err?.code === 'INVALID_TYPE') return new BaseMessageComponent(data);
      throw err;
    }
  };
} catch (_) {}

const fs = require('fs');
const path = require('path');
const {
  CONFIG,
  log,
  loadAccounts,
  loadTokensFromFile,
  maskToken,
  isSnowflake,
} = require('./lib/config');
const { formatOwnerMention, sendWebhook } = require('./lib/webhook');
const { ViewerBot } = require('./lib/bot');

// =============================================================
// APP RUNNER (Single & Multi Account + tokens.txt Hot-Reload)
// =============================================================
function createApp(opts = {}) {
  const tokensFile = opts.tokensFile ?? CONFIG.tokensFile;
  const createClient = opts.createClient;
  const notify = typeof opts.notify === 'function' ? opts.notify : sendWebhook;
  const bots = new Map();
  let nextId = 1;
  let lastTokensContent = fs.existsSync(tokensFile) ? fs.readFileSync(tokensFile, 'utf-8') : '';
  let tokenWatcher = null;
  let syncTimer = null;
  let syncing = false;

  function notifyError(title, description, fields = []) {
    return Promise.resolve(notify({
      title,
      description,
      color: 0xed4245,
      fields,
    })).catch((err) => log.warn(`[WEBHOOK] Notify error: ${err?.message || err}`));
  }

  function addBot(data) {
    const token = String(data?.token || '').trim();
    const channelId = String(data?.channelId || '').trim();
    const fields = channelId ? [{ name: 'Channel ID', value: channelId, inline: true }] : [];
    if (!token) {
      const err = new Error('Token is required');
      err.notified = true;
      notifyError('Add Account Error', err.message, fields);
      throw err;
    }
    const dup = [...bots.values()].find(b => b.token === token);
    if (dup) return dup;
    const id = 'viewer_' + (nextId++);
    let bot;
    try {
      bot = new ViewerBot(id, data, {
        createClient,
        notify,
        onInvalidToken: async (b, reason) => {
          log.warn(`[${b.id}] Invalid token (${reason}) -> stopped.`);
          await b.stop();
        },
      });
    } catch (err) {
      const msg = err?.message || String(err);
      if (err && typeof err === 'object') err.notified = true;
      notifyError('Add Account Error', `\`${id}\`: ${msg}`, fields);
      throw err;
    }
    bots.set(id, bot);
    return bot;
  }

  async function syncTokensFromFile() {
    if (syncing) return;
    syncing = true;
    try {
      const raw = fs.existsSync(tokensFile) ? fs.readFileSync(tokensFile, 'utf-8') : '';
      if (raw === lastTokensContent) return;
      lastTokensContent = raw;

      const fileItems = loadTokensFromFile(tokensFile);
      const desired = new Map(fileItems.map(i => [i.token, i]));

      for (const bot of [...bots.values()]) {
        if (bot.source === 'env') continue;
        if (!desired.has(bot.token)) {
          bots.delete(bot.id);
          await bot.stop();
          log.info(`[TOKENS] [${bot.id}] Removed (deleted from tokens.txt)`);
        }
      }

      for (const [token, item] of desired.entries()) {
        const existing = [...bots.values()].find(b => b.token === token);
        if (!existing) {
          const bot = addBot(item);
          bot.source = 'file';
          if (opts.autoStart !== false) bot.start();
          log.info(`[TOKENS] [${bot.id}] Added from tokens.txt`);
        } else {
          await existing.updateConfig({
            channelId: item.channelId,
            streamerId: item.streamerId,
            mute: item.mute,
            deaf: item.deaf,
          });
        }
      }
    } catch (err) {
      const msg = err?.message || String(err);
      log.warn(`[TOKENS] Sync error: ${msg}`);
      if (!err?.notified) notifyError('Add Account Error', `[TOKENS] Sync error: ${msg}`);
    } finally {
      syncing = false;
    }
  }

  const initial = loadAccounts({ ...opts, tokensFile });
  for (const item of initial) {
    const bot = addBot(item);
    bot.source = item.source;
    if (opts.autoStart !== false) bot.start();
  }

  if (initial.length === 0) {
    log.warn('No accounts configured. Set TOKEN + VOICE_CHANNEL_ID in .env (single) or add them to tokens.txt (multi).');
  } else {
    const mode = initial.length === 1 ? 'single-account' : `multi-account (${initial.length})`;
    log.info(`Running in ${mode} mode.`);
  }

  if (opts.watchTokens !== false && tokensFile) {
    try {
      const dir = path.dirname(tokensFile);
      const base = path.basename(tokensFile);
      if (fs.existsSync(dir)) {
        tokenWatcher = fs.watch(dir, (_ev, filename) => {
          if (filename && String(filename) !== base) return;
          clearTimeout(syncTimer);
          syncTimer = setTimeout(() => syncTokensFromFile(), 250);
          syncTimer.unref?.();
        });
        tokenWatcher.unref?.();
      }
    } catch (err) {
      log.warn(`[TOKENS] Watcher failed: ${err?.message || err}`);
    }
  }

  async function shutdown() {
    clearTimeout(syncTimer);
    if (tokenWatcher) {
      try { tokenWatcher.close(); } catch (_) {}
      tokenWatcher = null;
    }
    for (const bot of bots.values()) {
      await bot.stop();
    }
  }

  return { bots, addBot, syncTokensFromFile, shutdown };
}

if (require.main === module) {
  process.on('unhandledRejection', (err) => log.error('Unhandled rejection:', err?.stack || err?.message || err));
  process.on('uncaughtException', (err) => log.error('Uncaught exception:', err?.stack || err?.message || err));

  const { shutdown } = createApp();
  const onSignal = async () => {
    log.info('Shutting down...');
    await shutdown();
    process.exit(0);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
}

module.exports = { createApp, ViewerBot, loadAccounts, loadTokensFromFile, maskToken, isSnowflake, formatOwnerMention, sendWebhook };
