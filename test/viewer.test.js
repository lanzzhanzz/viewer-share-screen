const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const { formatOwnerMention, sendWebhook, ViewerBot, createApp } = require('../viewer');
const { CLIENT_OPTIONS } = require('../lib/config');

test('formatOwnerMention handles snowflake and plain text', () => {
  assert.equal(formatOwnerMention('123456789012345678'), '<@123456789012345678>');
  assert.equal(formatOwnerMention('@everyone'), '@everyone');
  assert.equal(formatOwnerMention(''), '');
});

test('sendWebhook posts embed with plain-text owner tag', async () => {
  let called = null;
  const ok = await sendWebhook(
    { title: 'Bot Online', description: 'OK', color: 0x57f287 },
    {
      webhookUrl: 'https://discord.com/api/webhooks/1/abc',
      ownerId: '123456789012345678',
      fetch: async (url, init) => {
        called = { url, body: JSON.parse(init.body) };
        return { ok: true, status: 204 };
      },
    }
  );
  assert.equal(ok, true);
  assert.equal(called.url, 'https://discord.com/api/webhooks/1/abc');
  assert.equal(called.body.content, '<@123456789012345678>');
  assert.equal(called.body.embeds[0].title, 'Bot Online');
  assert.equal(called.body.embeds[0].description, 'OK');
});

test('sendWebhook skips when webhookUrl empty', async () => {
  const ok = await sendWebhook({ title: 'Test', description: 'x' }, { webhookUrl: '' });
  assert.equal(ok, false);
});

test('sendWebhook attaches embed thumbnail when provided', async () => {
  let called = null;
  const thumb = 'https://cdn.discordapp.com/avatars/123/abc.png?size=256';
  const ok = await sendWebhook(
    { title: 'Bot Online', description: 'OK', thumbnail: thumb },
    {
      webhookUrl: 'https://discord.com/api/webhooks/1/abc',
      fetch: async (_url, init) => {
        called = JSON.parse(init.body);
        return { ok: true, status: 204 };
      },
    }
  );
  assert.equal(ok, true);
  assert.deepEqual(called.embeds[0].thumbnail, { url: thumb });
});

test('CLIENT_OPTIONS is exported with cache limits', () => {
  assert.equal(typeof CLIENT_OPTIONS.makeCache, 'function');
});

test('ViewerBot attaches active account avatar as embed thumbnail', async () => {
  const notifications = [];
  const fakeClient = new EventEmitter();
  fakeClient.user = {
    id: '999',
    username: 'acc1',
    displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/999/avatar.png?size=256',
  };
  fakeClient.login = async () => {
    fakeClient.emit('ready');
  };
  fakeClient.destroy = () => {};

  const bot = new ViewerBot(
    'viewer_1',
    { token: 'tok_test_123456', channelId: '' },
    {
      createClient: () => fakeClient,
      notify: (payload) => { notifications.push(payload); },
    }
  );

  await bot.start();
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].thumbnail, 'https://cdn.discordapp.com/avatars/999/avatar.png?size=256');
  await bot.stop();
});

test('createApp sends webhook notification when addBot fails', async () => {
  const notifications = [];
  const app = createApp({
    token: '',
    tokensFile: '',
    watchTokens: false,
    autoStart: false,
    notify: (payload) => { notifications.push(payload); },
  });

  assert.throws(() => app.addBot({ token: '', channelId: '123456789012345678' }), /Token is required/);
  await Promise.resolve();
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].title, 'Add Account Error');
  assert.equal(notifications[0].color, 0xed4245);
  assert.deepEqual(notifications[0].fields, [{ name: 'Channel ID', value: '123456789012345678', inline: true }]);
  await app.shutdown();
});

test('ViewerBot tick watches all active streamers even when streamerId is set', async () => {
  const ops = [];
  const bot = new ViewerBot(
    'viewer_1',
    { token: 'tok_test_123456', channelId: '111111111111111111', streamerId: '222222222222222222' },
    { notify: () => {} }
  );
  bot.client = {
    user: { id: 'self' },
    ws: { broadcast: async (payload) => { ops.push(payload); } },
  };
  bot.connection = {};

  const voiceStates = new Map([
    ['self', { id: 'self', channelId: '111111111111111111', streaming: true }],
    ['222222222222222222', { id: '222222222222222222', channelId: '111111111111111111', streaming: true }],
    ['333333333333333333', { id: '333333333333333333', channelId: '111111111111111111', streaming: true }],
    ['444444444444444444', { id: '444444444444444444', channelId: '111111111111111111', streaming: false }],
    ['555555555555555555', { id: '555555555555555555', channelId: '999999999999999999', streaming: true }],
  ]);
  const channel = {
    id: '111111111111111111',
    guild: { id: 'guild1', voiceStates: { cache: voiceStates } },
  };
  bot.currentChannel = channel;

  await bot.tick(channel);
  assert.deepEqual(
    Array.from(bot.activeViewers.keys()).sort(),
    ['222222222222222222', '333333333333333333']
  );
  assert.equal(ops.filter((o) => o.op === 20).length, 2);

  voiceStates.delete('222222222222222222');
  await bot.tick(channel);
  assert.deepEqual(Array.from(bot.activeViewers.keys()), ['333333333333333333']);
  assert.equal(ops.filter((o) => o.op === 19).length, 1);
});
