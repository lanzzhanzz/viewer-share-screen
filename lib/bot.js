const { Client } = require('discord.js-selfbot-v13');
const {
  joinVoiceChannel,
  entersState,
  VoiceConnectionStatus,
  getVoiceConnection,
} = require('@discordjs/voice');
const {
  CONFIG,
  CLIENT_OPTIONS,
  log,
  maskToken,
  isSnowflake,
  sleep,
  isTokenAuthError,
  isChannelMissingError,
} = require('./config');
const { sendWebhook } = require('./webhook');

class ViewerBot {
  constructor(id, data, options = {}) {
    this.id = id;
    this.token = String(data.token || '').trim();
    this.channelId = String(data.channelId || CONFIG.voiceChannelId || '').trim();
    this.streamerId = String(data.streamerId || CONFIG.streamerUserId || '').trim();
    this.mute = data.mute ?? CONFIG.selfMute;
    this.deaf = data.deaf ?? CONFIG.selfDeaf;
    this.createClient = options.createClient || (() => new Client(CLIENT_OPTIONS));
    this.onInvalidToken = typeof options.onInvalidToken === 'function' ? options.onInvalidToken : (() => {});
    this.notify = typeof options.notify === 'function' ? options.notify : sendWebhook;

    this.client = null;
    this.connection = null;
    this.currentChannel = null;
    this.status = 'stopped';
    this.tag = '(offline)';
    this.userId = null;
    this.avatarUrl = null;
    this.activeViewers = new Map();
    this.failedAttempts = new Map();
    this.checkInterval = null;
    this.healthInterval = null;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.shuttingDown = false;
    this.switchingRoom = false;
    this.connectPromise = null;
  }

  getState() {
    return {
      id: this.id,
      tokenMask: maskToken(this.token),
      channelId: this.channelId,
      streamerId: this.streamerId,
      mute: this.mute,
      deaf: this.deaf,
      status: this.status,
      tag: this.tag,
      userId: this.userId,
      avatarUrl: this.avatarUrl,
      watchingCount: this.activeViewers.size,
      watchingUserIds: Array.from(this.activeViewers.keys()),
    };
  }

  emitNotify(payload) {
    return Promise.resolve(
      this.notify({ thumbnail: this.avatarUrl, ...payload })
    ).catch((err) => log.warn(`[${this.id}] Notify error:`, err?.message || err));
  }

  async start() {
    if (this.status !== 'stopped' && this.status !== 'error') return;
    this.shuttingDown = false;
    this.status = 'connecting';
    log.info(`[${this.id}] Starting (${maskToken(this.token)})...`);

    if (this.client) {
      try { this.client.destroy?.(); } catch (_) {}
    }
    this.client = this.createClient();

    this.client.on('ready', async () => {
      const u = this.client.user;
      this.userId = u.id;
      this.tag = u.globalName || u.username || u.tag || '(unknown)';
      this.avatarUrl = u.displayAvatarURL?.({ format: 'png', size: 256, dynamic: true }) || null;
      log.info(`[${this.id}] Logged in as ${this.tag}`);
      this.emitNotify({
        title: 'Bot Online',
        description: `\`${this.id}\` (${this.tag}) logged in successfully.`,
        color: 0x57f287,
        fields: [{ name: 'Channel ID', value: this.channelId || '-', inline: true }],
      });
      await this.connectVoice();
    });

    this.client.on('error', (err) => log.error(`[${this.id}] Client error:`, err.message));
    this.client.on('shardError', (err) => log.error(`[${this.id}] Shard error:`, err.message));

    this.client.on('invalidated', () => {
      log.error(`[${this.id}] Session invalidated`);
      this.status = 'error';
      this.disconnectVoiceOnly('invalidated');
      this.emitNotify({
        title: 'Session Invalidated',
        description: `\`${this.id}\` (${this.tag}) session invalidated.`,
        color: 0xed4245,
      });
      if (!this.shuttingDown) this.onInvalidToken(this, 'session invalidated');
    });

    this.client.on('shardDisconnect', (event) => {
      if (this.shuttingDown) return;
      if (event?.code === 4004) {
        log.error(`[${this.id}] Auth failed (4004)`);
        this.status = 'error';
        this.disconnectVoiceOnly('auth-failed');
        this.emitNotify({
          title: 'Invalid Token (4004)',
          description: `\`${this.id}\` (${this.tag}) authentication failed.`,
          color: 0xed4245,
        });
        this.onInvalidToken(this, 'Authentication failed (4004)');
        return;
      }
      log.warn(`[${this.id}] Shard disconnected (code ${event?.code ?? '-'})`);
      this.status = 'error';
    });

    this.client.on('voiceStateUpdate', (oldState, newState) => {
      if (newState.id !== this.client?.user?.id || this.shuttingDown || this.switchingRoom) return;
      if (!newState.channelId && oldState.channelId) {
        log.warn(`[${this.id}] Left voice channel -> reconnecting`);
        this.disconnectVoiceOnly('voice-left');
        this.scheduleReconnect('voice-left');
      }
    });

    try {
      await this.client.login(this.token);
    } catch (err) {
      log.error(`[${this.id}] Login failed:`, err.message);
      this.status = 'error';
      this.emitNotify({
        title: 'Login Failed',
        description: `\`${this.id}\`: ${err.message}`,
        color: 0xed4245,
      });
      if (isTokenAuthError(err)) this.onInvalidToken(this, err.message);
    }
  }

  disconnectVoiceOnly(reason) {
    this.clearTimers();
    this.clearAllViewers(reason);
    const guildId = this.currentChannel?.guild?.id;
    const djsConn = guildId ? getVoiceConnection(guildId, this.id) : null;
    const conns = new Set([this.connection, this.client?.voice?.connection, djsConn].filter(Boolean));
    this.connection = null;
    this.currentChannel = null;
    if (this.client?.voice) this.client.voice.connection = null;
    for (const conn of conns) {
      const voiceWs = conn.sockets?.ws;
      try { conn.removeAllListeners?.(); } catch (_) {}
      try { conn.on?.('error', () => {}); } catch (_) {}
      try {
        if (typeof conn.destroy === 'function' && conn.state?.status !== VoiceConnectionStatus.Destroyed) {
          conn.destroy();
        } else {
          conn.disconnect?.();
        }
      } catch (_) {}
      try { voiceWs?.on?.('error', () => {}); } catch (_) {}
    }
  }

  async stop() {
    this.shuttingDown = true;
    this.disconnectVoiceOnly('stop');
    if (this.client) {
      try { this.client.destroy?.(); } catch (_) {}
      this.client = null;
    }
    this.status = 'stopped';
    log.info(`[${this.id}] Stopped.`);
  }

  async updateConfig(cfg = {}) {
    let needsVoiceRejoin = false;
    if (cfg.channelId !== undefined && cfg.channelId !== this.channelId) {
      this.channelId = String(cfg.channelId).trim();
      needsVoiceRejoin = true;
    }
    if (cfg.streamerId !== undefined) this.streamerId = String(cfg.streamerId).trim();
    if (cfg.mute !== undefined && cfg.mute !== this.mute) {
      this.mute = Boolean(cfg.mute);
      needsVoiceRejoin = true;
    }
    if (cfg.deaf !== undefined && cfg.deaf !== this.deaf) {
      this.deaf = Boolean(cfg.deaf);
      needsVoiceRejoin = true;
    }
    if (needsVoiceRejoin && this.client?.isReady?.() && this.status !== 'stopped') {
      await this.connectVoice();
    } else if (this.connection && this.currentChannel) {
      await this.tick(this.currentChannel);
    }
  }

  clearTimers() {
    clearInterval(this.checkInterval); this.checkInterval = null;
    clearInterval(this.healthInterval); this.healthInterval = null;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
  }

  clearAllViewers(reason) {
    for (const userId of Array.from(this.activeViewers.keys())) {
      this.destroyViewer(userId, reason);
    }
    this.syncViewerState();
  }

  getStreamKey(userId) {
    const ch = this.currentChannel;
    if (!ch) return null;
    return ch.guild ? `guild:${ch.guild.id}:${ch.id}:${userId}` : `call:${ch.id}:${userId}`;
  }

  destroyViewer(userId, reason) {
    const v = this.activeViewers.get(userId);
    if (!v) return;
    this.activeViewers.delete(userId);
    log.info(`[${this.id}] - Stopped watching ${userId} (${reason})`);
    try {
      if (v.streamKey && typeof this.client?.ws?.broadcast === 'function') {
        this.client.ws.broadcast({ op: 19, d: { stream_key: v.streamKey } });
      }
    } catch (_) {}
    try { v.conn?.disconnect?.(); } catch (_) {}
    try { v.conn?.destroy?.(); } catch (_) {}
    try { v.conn?.end?.(); } catch (_) {}
    try { this.connection?.streamWatchConnection?.delete?.(userId); } catch (_) {}
    this.syncViewerState();
  }

  syncViewerState() {
    if (this.status === 'connected' && this.activeViewers.size > 0) {
      this.status = 'watching';
    } else if (this.status === 'watching' && this.activeViewers.size === 0) {
      this.status = 'connected';
    }
  }

  async connectVoice() {
    if (this.shuttingDown) return;
    if (this.connectPromise) return this.connectPromise;
    this.connectPromise = this._connectVoice();
    try {
      return await this.connectPromise;
    } finally {
      this.connectPromise = null;
    }
  }

  async _connectVoice() {
    if (this.shuttingDown) return;
    if (!this.channelId) {
      this.status = 'connected';
      log.warn(`[${this.id}] VOICE_CHANNEL_ID is empty -> standby online.`);
      return;
    }
    if (!isSnowflake(this.channelId)) {
      this.status = 'error';
      log.error(`[${this.id}] Invalid VOICE_CHANNEL_ID: ${this.channelId}`);
      return;
    }

    this.switchingRoom = true;
    this.status = 'connecting';
    try {
      if (!this.client?.isReady?.()) throw new Error('Client is not ready');

      const channel = await this.client.channels.fetch(this.channelId);
      if (!channel || channel.type !== 'GUILD_VOICE') {
        throw new Error(`Channel ${this.channelId} is not a voice channel`);
      }

      const hadConn = Boolean(this.connection || this.client?.voice?.connection);
      this.clearAllViewers('channel-switch');
      this.disconnectVoiceOnly('switch-or-rejoin');
      if (hadConn) await sleep(250);

      for (let attempt = 1; attempt <= CONFIG.voiceJoinMaxRetries; attempt++) {
        if (this.shuttingDown) return;
        let timer;
        try {
          let conn;
          if (typeof channel.guild?.voiceAdapterCreator === 'function') {
            conn = joinVoiceChannel({
              channelId: channel.id,
              guildId: channel.guild.id,
              adapterCreator: channel.guild.voiceAdapterCreator,
              selfMute: this.mute,
              selfDeaf: this.deaf,
              group: this.id,
            });
            conn.on('error', (err) => log.error(`[${this.id}] Voice error:`, err?.message || err));
            await entersState(conn, VoiceConnectionStatus.Ready, 20000);
          } else {
            conn = await Promise.race([
              this.client.voice.joinChannel(channel, {
                selfMute: this.mute,
                selfDeaf: this.deaf,
                selfVideo: false,
                timeout: 20000,
              }),
              new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('Voice join timeout (20000ms)')), 20000);
              }),
            ]);
          }
          clearTimeout(timer);
          this.connection = conn;
          this.currentChannel = channel;
          this.attachVoiceListeners(conn);
          this.status = 'connected';
          this.reconnectAttempts = 0;
          log.info(`[${this.id}] Connected to voice ${channel.name || channel.id}`);
          this.emitNotify({
            title: 'Voice Connected',
            description: `\`${this.id}\` (${this.tag}) joined **${channel.name || channel.id}**.`,
            color: 0x57f287,
          });

          this.setupIntervals(channel);
          await this.tick(channel);
          return;
        } catch (err) {
          clearTimeout(timer);
          this.disconnectVoiceOnly('join-retry');
          log.warn(`[${this.id}] Voice join attempt ${attempt} failed: ${err.message}`);
          if (attempt < CONFIG.voiceJoinMaxRetries) await sleep(CONFIG.voiceJoinRetryDelayMs);
          else throw err;
        }
      }
    } catch (err) {
      if (isChannelMissingError(err)) {
        log.warn(`[${this.id}] Channel ${this.channelId} not found -> standby online`);
        this.disconnectVoiceOnly('room-not-found');
        this.status = 'connected';
        this.emitNotify({
          title: 'Channel Not Found',
          description: `\`${this.id}\` (${this.tag}): channel \`${this.channelId}\` not found / missing access.`,
          color: 0xfee75c,
        });
        return;
      }
      log.error(`[${this.id}] Voice connect failed:`, err.message);
      this.status = 'error';
      this.emitNotify({
        title: 'Voice Connect Failed',
        description: `\`${this.id}\` (${this.tag}): ${err.message}`,
        color: 0xed4245,
      });
      this.scheduleReconnect('voice-join-failed');
    } finally {
      this.switchingRoom = false;
    }
  }

  attachVoiceListeners(conn) {
    conn.on('disconnect', () => {
      if (this.shuttingDown || this.switchingRoom) return;
      log.warn(`[${this.id}] Voice disconnected`);
      this.disconnectVoiceOnly('voice-disconnected');
      this.scheduleReconnect('voice-disconnected');
    });
    conn.on('stateChange', async (_oldState, newState) => {
      if (this.shuttingDown || this.switchingRoom) return;
      if (newState.status === VoiceConnectionStatus.Disconnected) {
        try {
          await Promise.race([
            entersState(conn, VoiceConnectionStatus.Signalling, 5000),
            entersState(conn, VoiceConnectionStatus.Connecting, 5000),
          ]);
        } catch {
          if (this.shuttingDown || this.switchingRoom) return;
          log.warn(`[${this.id}] Voice disconnected`);
          this.disconnectVoiceOnly('voice-disconnected');
          this.scheduleReconnect('voice-disconnected');
        }
      } else if (newState.status === VoiceConnectionStatus.Destroyed) {
        log.warn(`[${this.id}] Voice destroyed`);
        this.disconnectVoiceOnly('voice-destroyed');
        this.scheduleReconnect('voice-destroyed');
      }
    });
    conn.on('error', (err) => log.error(`[${this.id}] Voice error:`, err?.message || err));
  }

  setupIntervals(channel) {
    this.clearTimers();
    this.checkInterval = setInterval(() => this.tick(channel), CONFIG.checkStreamIntervalMs);
    this.healthInterval = setInterval(() => {
      if (!this.connection || this.shuttingDown || this.switchingRoom) return;
      try {
        const ws = this.connection.ws || this.connection.voiceWs || this.connection.sockets?.ws?.ws;
        const destroyed = this.connection.state?.status === VoiceConnectionStatus.Destroyed;
        if (destroyed || this.connection.status === 4 || (ws && ws.readyState > 1)) {
          log.warn(`[${this.id}] Voice WS unhealthy -> reconnecting`);
          this.disconnectVoiceOnly('unhealthy-ws');
          this.scheduleReconnect('unhealthy-ws');
        }
      } catch (_) {}
    }, CONFIG.healthCheckIntervalMs);
  }

  async tick(channel) {
    if (!this.connection || this.shuttingDown) return;
    try {
      const guild = channel.guild;
      if (!guild?.voiceStates?.cache) {
        try { await this.client.guilds.fetch(guild.id, { force: true }); } catch (_) {}
      }
      if (!guild?.voiceStates?.cache) return;

      const selfId = this.client.user?.id;
      const streamingIds = [];
      for (const vs of guild.voiceStates.cache.values()) {
        if (vs.channelId === channel.id && vs.streaming === true && vs.id !== selfId) {
          streamingIds.push(vs.id);
        }
      }

      const targetSet = new Set(streamingIds);

      for (const uid of Array.from(this.activeViewers.keys())) {
        if (!targetSet.has(uid)) this.destroyViewer(uid, 'stream-ended');
      }
      for (const uid of streamingIds) {
        if (!this.activeViewers.has(uid)) await this.subscribeStream(uid);
      }
      this.syncViewerState();
    } catch (err) {
      log.error(`[${this.id}] Tick error:`, err.message);
    }
  }

  async subscribeStream(userId) {
    if (this.activeViewers.has(userId) || !this.connection) return;
    const failInfo = this.failedAttempts.get(userId);
    if (failInfo && failInfo.count >= 3 && Date.now() - failInfo.last < 20000) return;

    try {
      const streamKey = this.getStreamKey(userId);
      let sc = null;
      if (streamKey && typeof this.client?.ws?.broadcast === 'function') {
        await this.client.ws.broadcast({ op: 20, d: { stream_key: streamKey } });
      } else if (typeof this.connection.joinStreamConnection === 'function') {
        sc = await this.connection.joinStreamConnection(userId);
      } else if (this.connection.receiver?.subscribe) {
        this.connection.receiver.subscribe(userId);
        sc = { destroy: () => {} };
      } else {
        return;
      }

      this.activeViewers.set(userId, { conn: sc, streamKey, startedAt: Date.now() });
      this.failedAttempts.delete(userId);
      log.info(`[${this.id}] + Watching stream ${userId}`);
      this.emitNotify({
        title: 'Started Watching Stream',
        description: `\`${this.id}\` (${this.tag}) watching <@${userId}>.`,
        color: 0x5865f2,
        fields: [{ name: 'Channel ID', value: this.channelId || '-', inline: true }],
      });

      if (sc && typeof sc.on === 'function') {
        sc.on('end', () => this.destroyViewer(userId, 'stream-end'));
        sc.on('disconnect', () => this.destroyViewer(userId, 'stream-disconnect'));
        sc.on('error', (e) => {
          log.error(`[${this.id}] Stream ${userId} error:`, e?.message || e);
          this.destroyViewer(userId, 'stream-error');
        });
      }
      this.syncViewerState();
    } catch (err) {
      try {
        const stale = this.connection?.streamWatchConnection?.get?.(userId);
        stale?.disconnect?.();
        this.connection?.streamWatchConnection?.delete?.(userId);
      } catch (_) {}
      const cur = this.failedAttempts.get(userId) || { count: 0, last: 0 };
      cur.count++;
      cur.last = Date.now();
      this.failedAttempts.set(userId, cur);
      log.error(`[${this.id}] Watch ${userId} failed:`, err.message);
    }
  }

  scheduleReconnect(reason) {
    if (this.shuttingDown || !CONFIG.autoReconnect || this.reconnectTimer) return;
    this.reconnectAttempts++;
    this.status = 'reconnecting';
    const delay = Math.min(
      CONFIG.reconnectDelayMs * Math.pow(CONFIG.reconnectBackoff, Math.min(this.reconnectAttempts - 1, 6)),
      CONFIG.reconnectMaxDelayMs
    );
    log.warn(`[${this.id}] Reconnecting in ${Math.round(delay)}ms (${reason})`);

    this.clearTimers();
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.shuttingDown || this.status === 'stopped') return;
      try {
        await this.connectVoice();
      } catch (err) {
        log.error(`[${this.id}] Reconnect error:`, err.message);
        this.scheduleReconnect('reconnect-error');
      }
    }, delay);
  }
}

module.exports = { ViewerBot };
