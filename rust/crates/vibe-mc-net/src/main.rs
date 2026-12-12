//! vibe-mc server binary.
//!
//! ```text
//! vibe-mc [--bind 0.0.0.0:25565] [--auth offline|online|hybrid] [--world flat|hills] [--seed N]
//!         [--view-distance 10] [--max-players 20] [--motd TEXT] [--compression 256|off]
//!         [--gen-threads N] [--vlan ws://relay/ [--vlan-room NAME] [--vlan-name NAME] [--vlan-key FILE]]
//!         [--bedrock-port 19132|off] [--bedrock-protocol N] [--bedrock-version TEXT]
//! ```
//!
//! Java clients from 1.8 to 1.12.2 and 1.16.5, 1.20.1, 1.20.4, 1.20.6, 1.21.1, 1.21.4 and
//! 1.21.11 connect on the TCP port. Bedrock 1.26.60 clients find the server (LAN discovery and
//! server list pings) and play on UDP `--bedrock-port` of the same address; `--bedrock-protocol`
//! and `--bedrock-version` only change what the pong advertises.
//!
//! `--vlan` also hosts the server on that Wisp relay's virtual LAN (holyWisp extension 0xE6):
//! the public lobby unless `--vlan-room` names a room. `--vlan-key` keeps the client key (default
//! ~/.config/vibe-mc/client_key), so the server keeps its vIP when it reconnects. On the vLAN the
//! Bedrock port is UDP on the same vIP.

use std::process::ExitCode;
use std::sync::mpsc;

use vibe_mc_core::{Game, GameConfig, Generator};
use vibe_mc_net::auth::AuthMode;
use vibe_mc_net::net::{self, Config, Shared};
use vibe_mc_net::session;

const USAGE: &str = "usage: vibe-mc [--bind ADDR:PORT] [--auth offline|online|hybrid] [--world flat|hills] [--seed N] [--view-distance N] [--max-players N] [--motd TEXT] [--compression N|off] [--gen-threads N] [--vlan URL] [--vlan-room NAME] [--vlan-name NAME] [--vlan-key FILE] [--bedrock-port N|off] [--bedrock-protocol N] [--bedrock-version TEXT]";

fn main() -> ExitCode {
	let args: Vec<String> = std::env::args().skip(1).collect();
	let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
	let mut config = Config {
		bind: "0.0.0.0:25565".parse().unwrap(),
		motd: "A vibeOS Minecraft server".into(),
		max_players: 20,
		auth: AuthMode::Hybrid,
		view_distance: 10,
		compression: Some(256),
	};
	let mut world = GameConfig { generator: Generator::Flat, seed: 0, gen_threads: (cores / 2).clamp(1, 8), view_distance: 10, max_players: 20 };
	let mut vlan_url: Option<String> = None;
	let mut vlan_room = String::new();
	let mut vlan_name: Option<String> = None;
	let mut bedrock_port: Option<u16> = Some(vibe_mc_net::bedrock::DEFAULT_PORT);
	let mut bedrock_protocol: Option<i32> = None;
	let mut bedrock_version: Option<String> = None;
	let mut vlan_key = std::env::var_os("HOME").map(std::path::PathBuf::from).unwrap_or_default().join(".config/vibe-mc/client_key");
	let mut i = 0;
	while i < args.len() {
		let val = args.get(i + 1).cloned().unwrap_or_default();
		let ok = match args[i].as_str() {
			"--bind" => val.parse().map(|v| config.bind = v).is_ok(),
			"--port" => val.parse::<u16>().map(|p| config.bind.set_port(p)).is_ok(),
			"--auth" => AuthMode::parse(&val).map(|v| config.auth = v).is_some(),
			"--world" => Generator::parse(&val).map(|v| world.generator = v).is_some(),
			"--seed" => val.parse().map(|v| world.seed = v).is_ok(),
			"--view-distance" => val.parse::<i32>().map(|v| config.view_distance = v.clamp(2, 32)).is_ok(),
			"--max-players" => val.parse().map(|v| config.max_players = v).is_ok(),
			"--motd" => {
				config.motd = val.clone();
				true
			}
			"--compression" => {
				if val == "off" {
					config.compression = None;
					true
				} else {
					val.parse().map(|v| config.compression = Some(v)).is_ok()
				}
			}
			"--gen-threads" => val.parse().map(|v| world.gen_threads = v).is_ok(),
			"--vlan" => {
				vlan_url = Some(val.clone());
				true
			}
			"--vlan-room" => {
				vlan_room = val.clone();
				true
			}
			"--vlan-name" => {
				vlan_name = Some(val.clone());
				true
			}
			"--bedrock-port" => {
				if val == "off" {
					bedrock_port = None;
					true
				} else {
					val.parse().map(|p| bedrock_port = Some(p)).is_ok()
				}
			}
			"--bedrock-protocol" => val.parse().map(|p| bedrock_protocol = Some(p)).is_ok(),
			"--bedrock-version" => {
				bedrock_version = Some(val.clone());
				true
			}
			"--vlan-key" => {
				vlan_key = val.clone().into();
				true
			}
			_ => false,
		};
		if !ok {
			eprintln!("vibe-mc: bad option {} {val}\n{USAGE}", args[i]);
			return ExitCode::from(2);
		}
		i += 2;
	}
	eprintln!("vibe-mc: auth {:?}, world {:?} seed {}, view distance {}, {} generator threads", config.auth, world.generator, world.seed, config.view_distance, world.gen_threads);
	world.view_distance = config.view_distance;
	world.max_players = config.max_players;
	let (tx, rx) = mpsc::channel();
	let shared = Shared::new(config, tx);
	let game = Game::new(world);
	let s = shared.clone();
	std::thread::Builder::new().name("vibe-mc-game".into()).spawn(move || session::run(game, s, rx)).expect("spawn game thread");
	let rt = tokio::runtime::Builder::new_multi_thread().enable_all().thread_name("vibe-mc-net").build().expect("tokio runtime");
	let bedrock = bedrock_port.map(|port| {
		let mut cfg = vibe_mc_net::bedrock::BedrockConfig::new(port);
		if let Some(p) = bedrock_protocol {
			cfg.advertise_protocol = p;
		}
		if let Some(v) = bedrock_version.take() {
			cfg.advertise_version = v;
		}
		let (tx, rx) = vibe_mc_net::bedrock::channel();
		rt.spawn(vibe_mc_net::bedrock::serve(shared.clone(), cfg, rx));
		let bind = std::net::SocketAddr::new(shared.config.bind.ip(), port);
		let udp_tx = tx.clone();
		rt.spawn(async move {
			if let Err(e) = vibe_mc_net::bedrock::listen_udp(bind, udp_tx).await {
				eprintln!("vibe-mc: Bedrock UDP {bind}: {e}");
			}
		});
		(port, tx)
	});
	if let Some(url) = vlan_url {
		let key = vibe_mc_net::vlan::load_client_key(&vlan_key);
		let name = vlan_name.unwrap_or_else(vibe_mc_net::vlan::random_name);
		let port = shared.config.bind.port();
		let s = shared.clone();
		rt.spawn(async move {
			if let Err(e) = net::serve_vlan(s, url, vlan_room, name, key, port, bedrock).await {
				eprintln!("vibe-mc: virtual LAN: {e}");
			}
		});
	}
	match rt.block_on(net::serve(shared)) {
		Ok(()) => ExitCode::SUCCESS,
		Err(e) => {
			eprintln!("vibe-mc: {e}");
			ExitCode::FAILURE
		}
	}
}
