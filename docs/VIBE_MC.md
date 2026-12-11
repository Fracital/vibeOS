# vibe-mc: Minecraft 1.12.2 server

rust/crates/vibe-mc is a Minecraft Java Edition 1.12.2 server (protocol 340) written for vibeOS.
It is the server side for the Minecraft 1.12.2 client in src/dom/javaRunner.ts.

## Why a new server

As of 2026-12-11 no Rust server speaks protocol 340:

| Project | Version it speaks | License | Last push |
|---|---|---|---|
| Pumpkin-MC/Pumpkin | latest Java and Bedrock release only | GPL-3.0 | 2026-12-11 |
| valence-rs/valence | 1.20.1 | MIT | 2026-06-15 |
| ferrumc-rs/ferrumc | 1.21.8 | MIT | 2026-11-04 |
| MCHPR/MCHPRS | 1.20.4, creative plots | MIT | 2026-12-02 |
| feather-rs/feather | 1.16.5, marked inactive | Apache-2.0 | 2024-04-12 |
| Quozul/PicoLimbo | 1.7.2 to 26.4, limbo only (no gameplay) | MIT | 2026-12-09 |

Each would need its protocol layer rewritten back to 1.12.2 (pre-flattening block ids, the
1.12 chunk format, different packet ids), which is the bulk of a server anyway, and Pumpkin's
GPL-3.0 does not fit the MIT Rust workspace. vibe-mc implements protocol 340 directly.
PicoLimbo is the reference to read for multi-version login handling.

## Running it

```
cargo run --release -p vibe-mc -- --auth hybrid --world hills --seed 7
```

| Option | Default | Meaning |
|---|---|---|
| `--bind` / `--port` | `0.0.0.0:25565` | TCP and WebSocket listen address |
| `--auth` | `hybrid` | `offline`, `online` or `hybrid` (below) |
| `--world` | `flat` | `flat` (bedrock, dirt, dirt, grass) or `hills` |
| `--seed` | 0 | seed of the hills generator |
| `--view-distance` | 10 | upper bound; each client's own render distance is used below it |
| `--max-players` | 20 | |
| `--compression` | 256 | packet compression threshold in bytes, or `off` |
| `--gen-threads` | half the cores, 1 to 8 | chunk generator threads |

## Login modes

- `offline`: every player joins with the name they typed and the vanilla offline UUID
  (UUID v3 of `OfflinePlayer:<name>`). No request leaves the server.
- `online`: every player goes through Encryption Request, and the server checks the session
  with `sessionserver.mojang.com/session/minecraft/hasJoined`.
- `hybrid`: the server asks `api.mojang.com` whether the name belongs to an account. If it does,
  the player must authenticate as in `online`; any other name joins offline. If the API does not
  answer, the name joins offline. A 1.12.2 client cannot tell the server whether it holds a
  session, so ownership of the name is the only signal: a player without the account cannot use
  an owned name. The vibeOS client logs in as `Player` with `--accessToken offline`, and
  `Player` is an owned name, so the integrated server runs with `--auth offline` until the
  client takes a user-chosen name.

## Threads and transports

- tokio runs the listener and two tasks per connection: one reads and parses packets, one
  compresses, encrypts and writes. Chunk frames are shared between players, and their zlib form
  is computed once per chunk.
- The game thread runs the 20 Hz tick: players, block changes, inventory, chat, time.
- The generator pool makes and encodes chunks, so a player walking into new terrain never stalls
  the tick.
- One port takes raw TCP and WebSocket. A Wisp relay opens raw TCP, so a server reachable from
  the relay works through `wss://wisp.baby/` with no Wisp code in the server. A browser on the
  same origin can open `ws://host:25565/` directly: each binary message carries bytes of the
  ordinary Minecraft stream. holyWisp refuses private and loopback destinations unless started
  with `--allow-private` or `--allow-loopback`, so a server on devbox (private address) is not
  reachable through wisp.baby.

## What works (2026-12-11)

- Handshake, status ping (any protocol version gets the 1.12.2 answer), the 1.4 to 1.6 legacy
  ping, login with compression and encryption. Other protocol versions get a login disconnect
  naming protocol 340.
- Chunk Data in the 1.12 format with 4 to 8 bit palettes and the 13-bit global palette, full sky
  light, biomes; chunks load and unload as players move.
- Movement, look, sneaking, arm swing, other players (player list, spawn, teleport, head look).
- Block breaking (creative instantly, survival on finish, with drops added to the inventory),
  block placing from the held item, block break particles for other players.
- Inventory: creative inventory, plain, shift, number key and Q clicks, held item, swap hands.
- Chat, `/gamemode`, `/tp`, `/spawn`, `/list`, `/time set`, `/version`, day and night cycle,
  keep alive and timeouts.

## Not done yet

- Vanilla terrain generation, mobs and mob AI, item entities, crafting, redstone, block
  orientation, health, hunger and damage, world saving.
- Protocol translation for other client versions (the ViaVersion, ViaBackwards and ViaRewind
  mappings), on the server or in the client.
- The vibeOS client cannot connect to any server yet: the JVM in src/nt/java/jvm.ts implements
  Netty's in-memory LocalChannel for singleplayer only, with no TCP socket natives. Multiplayer
  needs `sun.nio.ch` socket channel natives in jvm.ts routed to a WebSocket (same origin) or to
  a Wisp stream (src/dos/wispNet.ts), plus a server list in the client.

## Testing

`examples/bot.rs` is a headless protocol 340 client:

```
cargo run --release -p vibe-mc --example bot -- ping wisp+wss://wisp.baby/play.example.net:25565
cargo run --release -p vibe-mc --example bot -- join ws://127.0.0.1:25565 --name Builder --walk 30 --build
```

On devbox (load average 20) with the hills world, 20 bots joined at once: first chunk within
3 ms of login, 6,120 chunks sent, server RSS 40 MB.
