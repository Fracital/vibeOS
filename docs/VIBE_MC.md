# vibe-mc: Minecraft 1.12.2 server

vibe-mc is a Minecraft Java Edition 1.12.2 game (protocol 340) written for vibeOS, in two crates:

- rust/crates/vibe-mc-core: the game logic with no protocol in it (world, chunk generation,
  players, block rules, inventory, chat, commands, the tick). No dependencies; builds for
  wasm32-unknown-unknown and native hosts.
- rust/crates/vibe-mc-net: the protocol layer over the core (packets, login, encryption,
  compression, TCP and WebSocket) and the `vibe-mc` server binary.

Singleplayer calls the core directly; multiplayer puts the same core behind vibe-mc-net. The
Minecraft 1.12.2 client in src/dom/javaRunner.ts is the multiplayer client.

## Singleplayer: direct calls into the core

A client owns a `vibe_mc_core::Game`, joins its player with a `LocalQueue` as the sink and calls
the game: `game.world.load_chunk(x, z)` returns a chunk snapshot, `game.break_block(id, pos)` and
`game.place_block(id, pos, face, false)` edit the world, `game.tick()` advances it 50 ms, and
`queue.drain()` returns the typed `Output` events (chunk loads, block changes, chat, inventory).
Nothing is serialized: a chunk snapshot is 16 reference-counted sections, and an edit copies only
the section it touches.

- Native (vibeBox Native, a native client): the core runs in the client's process; chunk
  generation uses the core's thread pool (`gen_threads`).
- Web: the wasm32 build runs in the client's Worker, and chunks generate inline on that thread,
  16 per tick. The `ffi` feature exports a C ABI (`vmc_new`, `vmc_join_local`, `vmc_tick`,
  `vmc_chunk_blocks`, `vmc_get_block`, `vmc_break_block`, `vmc_place_block`, `vmc_top`,
  `vmc_drain_chunk_loads`, `vmc_alloc`, `vmc_free`) that a Worker calls with plain
  `WebAssembly.instantiate`, no wasm-bindgen. The module is 100 KB.

```
cargo build --release -p vibe-mc-core --features ffi --target wasm32-unknown-unknown
node rust/crates/vibe-mc-core/examples/wasm_smoke.mjs
cargo run --release -p vibe-mc-core --example bench
```

Measured on devbox on 2026-12-11 (load average 14), hills world:

| | wasm32 in node 24 | native |
|---|---|---|
| world and spawn chunk | 1.93 ms | |
| 289 chunks (view distance 8) loaded | 114.5 ms (16 per tick, ticks run back to back) | 36.4 ms on the calling thread |
| fresh chunk generated | 0.240 ms (with the 128 KB copy out) | 0.330 ms |
| break or place call | 0.80 us | 0.19 us |
| chunk snapshot fetch | | 0.017 us |

Opening a singleplayer world to multiplayer hands its `Game` to `vibe_mc_net::session::run`. The
host's own player stays in the game with its `LocalQueue`, and the host keeps calling the core
through `Event::Call` closures that run on the game thread, still without serialization.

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
cargo run --release -p vibe-mc-net --bin vibe-mc -- --auth hybrid --world hills --seed 7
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

- tokio runs the listener and two tasks per connection: one reads and parses packets and runs
  keep alive, one encodes chunks, compresses, encrypts and writes. A chunk snapshot is encoded
  once (the frame sits in the snapshot's cache slot) and its zlib form is computed once, however
  many players receive it.
- The game thread runs the core's 20 Hz tick and applies inputs. Each remote player's sink
  (`NetSink` in session.rs) turns the core's `Output` events into packets.
- The core's generator pool makes chunks, so a player walking into new terrain never stalls the
  tick.
- One port takes raw TCP and WebSocket. A Wisp relay opens raw TCP, so a server reachable from
  the relay works through `wss://wisp.baby/` with no Wisp code in the server. A browser on the
  same origin can open `ws://host:25565/` directly: each binary message carries bytes of the
  ordinary Minecraft stream. holyWisp refuses private and loopback destinations unless started
  with `--allow-private` or `--allow-loopback`, so a server on devbox (private address) is not
  reachable through wisp.baby.

## Wisp virtual LAN

`vibe_mc_net::vlan` is a client of holyWisp's virtual LAN (extension 0xE6, version 1, specified
in docs/extensions.md of the holyWisp repository). On one WebSocket it speaks Wisp v2 and names
0xE2 (stream credit, 1 MiB window per stream), 0xE4 (upload credit) and 0xE6 back in INFO, joins
a room (`""` is the public lobby) with a persistent 16-byte client key and a display name, and
then listens, announces services, follows the PEER and SERVICE pushes, takes ACCEPT streams and
opens TCP or UDP streams to members' vIPs, broadcast and multicast included.

Hosting: `vibe-mc --vlan ws://relay/` joins the lobby (`--vlan-room` names a room), keeps its key
in `~/.config/vibe-mc/client_key` (`--vlan-key`) so it keeps its vIP, takes a random name unless
`--vlan-name` gives one, and then:

- listens on TCP 25565 (the server's port) of its vIP; accepted streams go through the same
  connection code as TCP and WebSocket players;
- announces service 1, TCP 25565, named by the MOTD, with TXT `game=minecraft`, `edition=java`,
  `version=1.12.2`, `protocol=340`, `motd`, `players` and `max`, announced again when the player
  count changes (at most once per 1.5 s, inside the relay's 60 a minute);
- sends Minecraft's LAN announcement `[MOTD]...[/MOTD][AD]25565[/AD]` to `224.0.2.60:4445` every
  1.5 s, so a vanilla client's LAN discovery finds the world too.

Joining: the bot's `vlan+ws://relay/` target joins the lobby, listens on UDP 4445, waits for a
`game=minecraft` service and the LAN announcement, and connects to the host's vIP and port.

The relay side of 0xE6 is not in holyWisp yet (2026-12-11). `examples/vlan_mock_relay.rs` is a
test stand-in that follows the spec's layouts for the lobby (JOIN, ASSIGN, ROOM, PEER, SERVICE,
SYNCED, LISTEN, ANNOUNCE, CONNECT with ACCEPT and a byte bridge, UDP broadcast fan-out with the
src_vip and src_port prefix on answers); it grants upload credit once and ignores rooms, owners
and limits. The test against it, a host and two bots:

| Check | Result |
|---|---|
| lobby JOIN to ASSIGN, PEER, SERVICE and SYNCED | 0.3 to 0.4 ms |
| service seen | TXT read back: version 1.12.2, protocol 340, players 0/20 then 1/20 |
| LAN announcement from 10.66.0.2 to 224.0.2.60:4445 | received by both bots, within one 1.5 s beacon period |
| CONNECT to 10.66.0.2:25565 confirmed, then login | 0.0 ms, then login success 0.5 ms and 1.7 ms after |
| chunks | 289 each; first after 2.2 ms and 3.5 ms |
| each bot sees the other | player list names, Spawn Player, 42 entity teleports |
| position updates between the bots | 40 of 40; min 0.126 ms, median 0.201 ms, p95 0.248 ms |
| block break, chat | seen by the other bot after 0.201 ms and 0.207 ms |

Small Minecraft packets behind Nagle's algorithm wait for the peer's delayed ACK, 40 ms on Linux,
so every WebSocket the client side opens sets TCP_NODELAY; before that, the vLAN connect and the
login each took 41 ms.

Not done on this path: the relay's real implementation (rerun the test against holyWisp's local
relay on ws://127.0.0.1:6001/ once it offers 0xE6), the vibeOS browser side (the Wisp client in
src/dos/wispNet.ts speaks v1, the Java client has no socket natives and no server list, and the
browser cannot host because vibe-mc-net needs tokio), and showing the vIP in chat on "Open to
LAN", which needs the client.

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

- Bedrock players (RakNet over UDP and the Bedrock protocol) and a UDP listener: not started.
  vida wants Java and Bedrock on the Wisp virtual LAN from day one.
- Virtual LAN in the browser and in the Java client (see "Wisp virtual LAN").
- Skin preview, name editing and skin upload in the client's main menu: client work in the Java
  client or a future native client, not started.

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
cargo run --release -p vibe-mc-net --example bot -- ping wisp+wss://wisp.baby/play.example.net:25565
cargo run --release -p vibe-mc-net --example bot -- join ws://127.0.0.1:25565 --name Builder --walk 30 --build --trace
```

`--trace` prints microsecond timestamps for sent moves, breaks and chat and for received entity
teleports, block changes and chat, so two bots on one host give delivery latencies.

Two bots through a Wisp relay (holyWisp 0.5.6 release build on 127.0.0.1:6077 with
`--allow-loopback`, since wisp.baby refuses devbox's private address with reason 0x48), hills
world, offline login, 2026-12-11:

| Check | Result |
|---|---|
| status ping through the relay | 41 ms total |
| login success | 40.4 ms and 41.6 ms after the WebSocket opened; the 40 ms was Nagle on the bot's own WebSocket socket (fixed since, see "Wisp virtual LAN"), not the relay |
| chunks | first after 42.1 ms, all 289 (view distance 8) after 45.1 ms for one bot, 176.9 ms for the other |
| each bot sees the other | Player List Item with the name, Spawn Player, 42 entity teleports and head looks |
| position update, mover sends to watcher receives | 40 of 40 delivered; min 0.161 ms, median 0.206 ms, p95 0.915 ms, max 4.425 ms |
| block broken by one bot, seen by the other | 0.275 ms |
| chat from one bot at the other | 0.264 ms |

On devbox (load average 20) with the hills world, 20 bots joined at once: first chunk within
3 ms of login, 6,120 chunks sent, server RSS 40 MB.
