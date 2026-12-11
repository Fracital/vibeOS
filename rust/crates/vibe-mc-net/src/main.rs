//! vibe-mc server binary.
//!
//! ```text
//! vibe-mc [--bind 0.0.0.0:25565] [--auth offline|online|hybrid] [--world flat|hills] [--seed N]
//!         [--view-distance 10] [--max-players 20] [--motd TEXT] [--compression 256|off]
//!         [--gen-threads N]
//! ```

use std::process::ExitCode;
use std::sync::mpsc;

use vibe_mc_core::{Game, GameConfig, Generator};
use vibe_mc_net::auth::AuthMode;
use vibe_mc_net::net::{self, Config, Shared};
use vibe_mc_net::session;

const USAGE: &str = "usage: vibe-mc [--bind ADDR:PORT] [--auth offline|online|hybrid] [--world flat|hills] [--seed N] [--view-distance N] [--max-players N] [--motd TEXT] [--compression N|off] [--gen-threads N]";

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
	match rt.block_on(net::serve(shared)) {
		Ok(()) => ExitCode::SUCCESS,
		Err(e) => {
			eprintln!("vibe-mc: {e}");
			ExitCode::FAILURE
		}
	}
}
