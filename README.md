# Discord Stream Viewer

Lightweight Node.js Discord selfbot stream viewer/spectator supporting single and multi-account setups. Automatically joins a voice channel and watches every user currently sharing their screen.

## Preview

<video src="./assets/preview.mp4" controls width="100%"></video>

If your Markdown viewer does not render inline `<video>` tags (for example, GitHub), open the video directly: [assets/preview.mp4](./assets/preview.mp4)

## Features

- **Single & Multi-Account** — Configure one account via `.env` or multiple accounts via `tokens.txt` (automatic token deduplication).
- **Hot-Reload `tokens.txt`** — Add, remove, or update accounts without restarting (`fs.watch` with 250ms debounce).
- **Auto-Spectate All Streamers** — Watches every user sharing their screen in the configured voice channel (`op: 20`) and stops when they end (`op: 19`). Ignores the bot's own account and is no longer locked to a single streamer.
- **Voice Connection & Auto-Reconnect** — Uses `@discordjs/voice` (with fallback to `client.voice.joinChannel`), configurable `selfMute`/`selfDeaf`, WebSocket health checks, join retries, and exponential backoff.
- **Error Handling & Token Safety** — Moves to standby on missing/inaccessible channels; automatically stops on invalid token, auth error `4004`, or invalidated session; masks tokens in logs.
- **Webhook Notifications** — Sends Discord embeds with the active account's avatar as thumbnail, optional `OWNER_ID` mention, and a 10s request timeout (`AbortSignal.timeout`). Covers online, voice connected, started watching stream, login/voice/session errors, channel not found, and `Add Account Error`.
- **Memory & Stability Optimizations** — Strict `CLIENT_OPTIONS` cache limits for unused managers and a `BaseMessageComponent.create` patch to prevent crashes on newer Discord component types.
- **English Logs & Embeds** — All console logs, embed messages, and config templates are in English.

## Requirements

- Node.js `>= 18`

## Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Configure single-account mode in `.env` (optional if using `tokens.txt`):
   ```env
   TOKEN=your_discord_token
   VOICE_CHANNEL_ID=123456789012345678
   WEBHOOK_URL=https://discord.com/api/webhooks/...
   OWNER_ID=123456789012345678
   ```
3. Or configure multi-account mode in `tokens.txt` (see [`tokens.txt.example`](./tokens.txt.example)):
   ```text
   # Format: token|channelId|streamerId|mute|deaf
   # Minimal: token|channelId (remaining fields optional, default to .env)
   YOUR_TOKEN|123456789012345678
   YOUR_TOKEN|987654321098765432||true|false
   ```
   > **Note:** The 3rd column (`streamerId`) and `STREAMER_USER_ID` are kept only for backward compatibility with existing `tokens.txt` column positions and are ignored — all active streamers in the channel are watched.
4. Start the bot:
   ```bash
   npm start
   ```
5. Run tests:
   ```bash
   npm test
   ```

## Configuration

All environment variables read by `lib/config.js`:

| Variable | Default | Description |
| --- | --- | --- |
| `TOKEN` | `""` | Discord token for single-account mode (`.env`) |
| `VOICE_CHANNEL_ID` | `""` | Default target voice channel ID |
| `STREAMER_USER_ID` | `""` | Ignored (retained for compatibility; watches all streamers) |
| `SELF_MUTE` | `true` | Join voice muted |
| `SELF_DEAF` | `false` | Join voice deafened |
| `AUTO_RECONNECT` | `true` | Automatically reconnect on voice disconnect/failure |
| `RECONNECT_DELAY_MS` | `1000` | Initial reconnect delay in ms (backoff `1.5x`) |
| `RECONNECT_MAX_DELAY_MS` | `5000` | Maximum reconnect delay in ms |
| `HEALTH_CHECK_INTERVAL_MS` | `1500` | Voice WebSocket health check interval in ms |
| `CHECK_STREAM_INTERVAL_MS` | `5000` | Interval to scan active streamers in ms |
| `VOICE_JOIN_RETRY_DELAY_MS` | `3000` | Delay between voice join retry attempts in ms |
| `VOICE_JOIN_MAX_RETRIES` | `5` | Maximum voice join attempts before reconnect backoff |
| `LOG_LEVEL` | `info` | `silent`, `error`, `warn`, `info`, or `debug` |
| `TOKENS_FILE` | `./tokens.txt` | Path to multi-account tokens file |
| `WEBHOOK_URL` | `""` | Discord webhook URL for notifications (disabled if empty) |
| `OWNER_ID` | `""` | User ID (snowflake) or plain text mention for webhook `content` |

## Webhook Events

- **Bot Online** — Account logged in (includes channel ID & avatar thumbnail)
- **Voice Connected** — Joined target voice channel
- **Started Watching Stream** — Started spectating a user (`op: 20`)
- **Channel Not Found** — Channel missing or missing access (standby mode)
- **Login Failed / Invalid Token (4004) / Session Invalidated** — Auth/session errors
- **Voice Connect Failed** — Failed after max retries
- **Add Account Error** — Empty token, `ViewerBot` init error, or `tokens.txt` sync error

## Notes

- Keep `.env` and `tokens.txt` private; never commit real tokens.
- Selfbots may violate Discord's Terms of Service. Use at your own risk.
