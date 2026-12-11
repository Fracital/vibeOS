// Loads the wasm32 build of vibe-mc-core in node and drives it through the C ABI the way a Web
// Worker would: plain exports, linear memory, no wasm-bindgen and no protocol.
//
//   cargo build --release -p vibe-mc-core --features ffi --target wasm32-unknown-unknown
//   node rust/crates/vibe-mc-core/examples/wasm_smoke.mjs [path/to/vibe_mc_core.wasm]

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const path = process.argv[2] ?? resolve(here, '../../../target/wasm32-unknown-unknown/release/vibe_mc_core.wasm');
const t0 = performance.now();
const { instance } = await WebAssembly.instantiate(readFileSync(path), {});
const w = instance.exports;
const tLoad = performance.now() - t0;

const t1 = performance.now();
const game = w.vmc_new(1, 7n, 8);
const tNew = performance.now() - t1;
const id = w.vmc_join_local(game);

// 17 by 17 chunks around spawn: what a view distance of 8 shows
const t2 = performance.now();
for (let i = 0; i < 12; i++) w.vmc_tick(game);
let loads = w.vmc_drain_chunk_loads(game);
while (loads < 289) {
	w.vmc_tick(game);
	loads += w.vmc_drain_chunk_loads(game);
}
const tView = performance.now() - t2;

const buf = w.vmc_alloc(131072);
const t3 = performance.now();
for (let x = 20; x < 30; x++) for (let z = 20; z < 30; z++) w.vmc_chunk_blocks(game, x, z, buf);
const tGen = (performance.now() - t3) / 100;
const blocks = new Uint16Array(w.memory.buffer, buf, 65536);
const top = w.vmc_top(game, 0, 0);

const before = w.vmc_get_block(game, 0, top - 1, 0);
const t4 = performance.now();
const N = 10000;
for (let i = 0; i < N; i++) {
	w.vmc_break_block(game, 0, top - 1, 0);
	w.vmc_place_block(game, 0, top - 2, 0, 1);
}
const tEdit = ((performance.now() - t4) / (2 * N)) * 1000;
const after = w.vmc_get_block(game, 0, top - 1, 0);

console.log(`module ${tLoad.toFixed(1)} ms to instantiate, world and spawn chunk ${tNew.toFixed(2)} ms, local player ${id}`);
console.log(`289 chunks (view distance 8) generated and loaded in ${tView.toFixed(1)} ms`);
console.log(`fresh hills chunk generated and copied out: ${tGen.toFixed(3)} ms each; chunk (29,29) y=0 state ${blocks[0]}`);
console.log(`break or place: ${tEdit.toFixed(2)} us per call; column (0,0) top ${top}, state ${before} -> ${after}`);
