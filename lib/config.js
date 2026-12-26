const fs = require('fs');
const path = require('path');
const { Options } = require('discord.js-selfbot-v13');

function parseBool(val, def = false) {
  if (val === undefined || val === null || val === '') return def;
  if (typeof val === 'boolean') return val;
  return ['1', 'true', 'yes', 'y', 'on'].includes(String(val).toLowerCase());
}

function parseIntSafe(val, def) {
  const n = parseInt(val, 10);
  return Number.isNaN(n) ? def : n;
}

function maskToken(t) {
  if (!t) return '(empty)';
  return t.length < 12 ? t.slice(0, 3) + '...' : t.slice(0, 6) + '...' + t.slice(-4);
}

const isSnowflake = (v) => /^\d{15,25}$/.test(String(v || ''));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CONFIG = {
  token:                 (process.env.TOKEN || '').trim(),
  voiceChannelId:        (process.env.VOICE_CHANNEL_ID || '').trim(),
  streamerUserId:        (process.env.STREAMER_USER_ID || '').trim(),
  selfMute:              parseBool(process.env.SELF_MUTE, true),
  selfDeaf:              parseBool(process.env.SELF_DEAF, false),
  autoReconnect:         parseBool(process.env.AUTO_RECONNECT, true),
  reconnectDelayMs:      parseIntSafe(process.env.RECONNECT_DELAY_MS, 1000),
  reconnectMaxDelayMs:   parseIntSafe(process.env.RECONNECT_MAX_DELAY_MS, 5000),
  reconnectBackoff:      1.5,
  healthCheckIntervalMs: parseIntSafe(process.env.HEALTH_CHECK_INTERVAL_MS, 1500),
  checkStreamIntervalMs: parseIntSafe(process.env.CHECK_STREAM_INTERVAL_MS, 5000),
  voiceJoinRetryDelayMs: parseIntSafe(process.env.VOICE_JOIN_RETRY_DELAY_MS, 3000),
  voiceJoinMaxRetries:   parseIntSafe(process.env.VOICE_JOIN_MAX_RETRIES, 5),
  logLevel:              (process.env.LOG_LEVEL || 'info').toLowerCase(),
  tokensFile:            process.env.TOKENS_FILE || path.join(__dirname, '..', 'tokens.txt'),
  webhookUrl:            (process.env.WEBHOOK_URL || '').trim(),
  ownerId:               (process.env.OWNER_ID || '').trim(),
};

const CLIENT_OPTIONS = {
  checkUpdate: false,
  partials: [],
  makeCache: Options.cacheWithLimits({
    MessageManager: 0,
    ReactionManager: 0,
    PresenceManager: 0,
    GuildMemberManager: 0,
    UserManager: 10,
    GuildEmojiManager: 0,
    GuildStickerManager: 0,
    GuildInviteManager: 0,
    GuildBanManager: 0,
    GuildScheduledEventManager: 0,
    StageInstanceManager: 0,
    ThreadManager: 0,
    ThreadMemberManager: 0,
  }),
};

const LEVELS = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 };
const currentLevel = LEVELS[CONFIG.logLevel] ?? LEVELS.info;
const log = {
  error: (...a) => currentLevel >= 1 && console.error('[VIEWER][ERROR]', ...a),
  warn:  (...a) => currentLevel >= 2 && console.warn('[VIEWER][WARN] ', ...a),
  info:  (...a) => currentLevel >= 3 && console.log('[VIEWER][INFO] ', ...a),
  debug: (...a) => currentLevel >= 4 && console.log('[VIEWER][DEBUG]', ...a),
};

function isTokenAuthError(err) {
  const code = String(err?.code || '').toUpperCase();
  const msg = String(err?.message || err || '');
  return (
    code === 'TOKEN_INVALID' ||
    code === '4004' ||
    err?.status === 401 ||
    /invalid token|an invalid token|incorrect login|unauthorized|authentication failed|4004|token_invalid/i.test(msg)
  );
}

function isChannelMissingError(err) {
  const code = Number(err?.code);
  const status = Number(err?.status || err?.httpStatus);
  const msg = String(err?.message || err || '');
  return (
    code === 10003 ||
    code === 50001 ||
    status === 404 ||
    /unknown channel|missing access|not a voice channel/i.test(msg)
  );
}

function loadTokensFromFile(filePath = CONFIG.tokensFile) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  const out = [];
  for (const raw of fs.readFileSync(filePath, 'utf-8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [token, channelId, streamerId, mute, deaf] = line.split('|').map((s) => s.trim());
    if (!token) continue;
    out.push({
      token,
      channelId: channelId || CONFIG.voiceChannelId,
      streamerId: streamerId || CONFIG.streamerUserId,
      mute: mute ? parseBool(mute, CONFIG.selfMute) : CONFIG.selfMute,
      deaf: deaf ? parseBool(deaf, CONFIG.selfDeaf) : CONFIG.selfDeaf,
    });
  }
  return out;
}

function loadAccounts(opts = {}) {
  const envToken = (opts.token ?? CONFIG.token).trim();
  const envChannel = (opts.channelId ?? CONFIG.voiceChannelId).trim();
  const envStreamer = (opts.streamerId ?? CONFIG.streamerUserId).trim();
  const tokensFile = opts.tokensFile ?? CONFIG.tokensFile;

  const list = [];
  const seen = new Set();

  if (envToken) {
    seen.add(envToken);
    list.push({
      token: envToken,
      channelId: envChannel,
      streamerId: envStreamer,
      mute: opts.mute ?? CONFIG.selfMute,
      deaf: opts.deaf ?? CONFIG.selfDeaf,
      source: 'env',
    });
  }

  for (const item of loadTokensFromFile(tokensFile)) {
    if (seen.has(item.token)) continue;
    seen.add(item.token);
    list.push({ ...item, source: 'file' });
  }

  return list;
}

module.exports = {
  CONFIG,
  CLIENT_OPTIONS,
  log,
  parseBool,
  parseIntSafe,
  maskToken,
  isSnowflake,
  sleep,
  isTokenAuthError,
  isChannelMissingError,
  loadTokensFromFile,
  loadAccounts,
};
