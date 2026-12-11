// Runs Wisp network stack scenarios against src/dos/wispNet.ts and prints, per scenario, one
// record per step: every frame handed to the guest NIC, every Wisp packet sent to the relay
// (with relay connection opens and closes, in order), the HTTP fetches the proxy asked for,
// and the step's value. tests/wisp_parity.rs replays the same steps on vibe_dev::wisp_net.
//
// usage: node wisp_trace.mjs <scenarios.json>
//
// The stack runs on a fake NIC (a receive ring of `nicCapacity` frames), a fake WebSocket
// factory and a fake clock: setTimeout, Date.now and the stack's `now` all read the
// scenario clock, and an `advance` step fires due timers in (due, creation) order, each at
// its due time. src/dos/retroProxy.ts is replaced by a pass-through fetchForGuest (the host
// owns that transform on the Rust side), and src/dom/relayEndpoints.ts is loaded fresh per
// scenario, with no WebSocket global so its background probe never opens anything.
//
// Steps: guest {frame}, open {sock}, msg {data, sock}, wsclose {sock}, advance {ms},
// ringfree {n}, httpok {id, status, statusText, headers, body}, httperr {id, message},
// close, stats, cleardns, synth {ip}. Byte strings are hex; `sock` defaults to the newest.

import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RETRO_STUB = 'data:text/javascript,export const fetchForGuest = (req, fetcher) => fetcher(req);';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.endsWith('/retroProxy') || specifier.endsWith('/retroProxy.ts')) {
			return { url: RETRO_STUB, shortCircuit: true };
		}
		const tsSpec = specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier) ? specifier + '.ts' : specifier;
		const r = next(tsSpec, context);
		// a fresh relayEndpoints module per scenario: carry the importer's ?s= query along
		const q = context.parentURL ? new URL(context.parentURL).search : '';
		if (q && r.url.includes('relayEndpoints')) return { ...r, url: r.url + q };
		return r;
	},
});

const here = path.dirname(fileURLToPath(import.meta.url));
// VIBEOS_ROOT: the crate may be built from a copy outside the repository
const repo = process.env.VIBEOS_ROOT ? path.resolve(process.env.VIBEOS_ROOT) : path.resolve(here, '../../../../..');
const wispPath = pathToFileURL(path.join(repo, 'src/dos/wispNet.ts')).href;

const hex = (b) => Buffer.from(b).toString('hex');
const unhex = (s) => new Uint8Array(Buffer.from(s, 'hex'));

let clock = 0;
let timerSeq = 0;
let timers = [];
globalThis.setTimeout = (fn, ms) => {
	const t = { due: clock + (ms ?? 0), seq: ++timerSeq, fn };
	timers.push(t);
	return t;
};
globalThis.clearTimeout = (t) => {
	timers = timers.filter((x) => x !== t);
};
Date.now = () => clock;
delete globalThis.WebSocket;

function advance(to) {
	for (;;) {
		let best = null;
		for (const t of timers) {
			if (t.due <= to && (!best || t.due < best.due || (t.due === best.due && t.seq < best.seq))) best = t;
		}
		if (!best) break;
		timers = timers.filter((x) => x !== best);
		if (best.due > clock) clock = best.due;
		best.fn();
	}
	if (to > clock) clock = to;
}

function normalize(v) {
	if (v === undefined) return null;
	if (v === null || typeof v !== 'object') return v;
	if (ArrayBuffer.isView(v)) return hex(v);
	if (Array.isArray(v)) return v.map(normalize);
	const out = {};
	for (const k of Object.keys(v)) out[k] = normalize(v[k]);
	return out;
}

async function runScenario(sc, index) {
	clock = sc.startMs ?? 0;
	timerSeq = 0;
	timers = [];
	const { WispNetworkStack } = await import(`${wispPath}?s=${index}`);
	let log = [];
	let http = [];
	let used = 0;
	let capacity = sc.nicCapacity ?? 1000000;
	const nic = {
		mac: Uint8Array.from(sc.mac ?? [0x52, 0x54, 0x00, 0x12, 0x34, 0x56]),
		onTxFrame: null,
		onRxRingFreed: null,
		receiveFrame(frame, defer = false) {
			const ok = used < capacity;
			if (ok) used++;
			log.push(['rx', hex(frame), defer, ok]);
			return ok;
		},
		flushRxIrq() {
			log.push(['flush']);
		},
	};
	const sockets = [];
	const factory = (url) => {
		const ws = {
			id: sockets.length + 1,
			binaryType: '',
			readyState: sc.initialReadyState ?? 0,
			onopen: null,
			onmessage: null,
			onerror: null,
			onclose: null,
			send(d) {
				log.push(['send', ws.id, hex(d)]);
			},
			close() {
				log.push(['close', ws.id]);
				if (ws.readyState < 2) ws.readyState = 2;
			},
		};
		sockets.push(ws);
		log.push(['open', ws.id, url]);
		return ws;
	};
	const pending = new Map();
	let nextHttp = 1;
	const httpFetcher = (req) =>
		new Promise((resolve, reject) => {
			const id = nextHttp++;
			pending.set(id, { resolve, reject });
			http.push({ id, method: req.method, url: req.url, headers: Object.entries(req.headers), body: req.body ? hex(req.body) : null });
		});
	const stack = new WispNetworkStack(nic, {
		wispUrl: sc.wispUrl,
		webSocketFactory: factory,
		httpFetcher,
		now: () => clock,
		interceptHttp: sc.interceptHttp ?? true,
		syntheticDns: sc.syntheticDns ?? true,
	});
	const sock = (st) => sockets[(st.sock ?? sockets.length) - 1];
	const out = [];
	for (const st of sc.steps) {
		let value = null;
		switch (st.t) {
			case 'guest':
				nic.onTxFrame?.(unhex(st.frame));
				break;
			case 'open': {
				const ws = sock(st);
				ws.readyState = 1;
				ws.onopen?.();
				break;
			}
			case 'msg': {
				const d = unhex(st.data);
				sock(st).onmessage?.({ data: d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) });
				break;
			}
			case 'wsclose': {
				const ws = sock(st);
				ws.readyState = 3;
				ws.onclose?.();
				break;
			}
			case 'advance':
				advance(clock + st.ms);
				break;
			case 'ringfree':
				used = Math.max(0, used - st.n);
				nic.onRxRingFreed?.();
				break;
			case 'httpok':
				pending.get(st.id).resolve({ status: st.status, statusText: st.statusText, headers: Object.fromEntries(st.headers), body: unhex(st.body) });
				break;
			case 'httperr':
				pending.get(st.id).reject(new Error(st.message));
				break;
			case 'close':
				stack.close();
				break;
			case 'stats':
				value = { stats: stack.getStats(), dns: stack.dnsCacheSize };
				break;
			case 'cleardns':
				stack.clearDnsCache();
				break;
			case 'synth':
				value = stack.syntheticHostForIp(st.ip);
				break;
			default:
				throw new Error(`unknown step ${st.t}`);
		}
		// let promise reactions (fetch answers) run inside the step that caused them
		await new Promise((r) => setImmediate(r));
		out.push(normalize({ t: st.t, log, http, value }));
		log = [];
		http = [];
	}
	return out;
}

// realpath: cargo may start this through a symlinked crate directory
if (fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const scenarios = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
	const result = {};
	for (let i = 0; i < scenarios.length; i++) {
		result[scenarios[i].name] = await runScenario(scenarios[i], i);
	}
	process.stdout.write(JSON.stringify(result));
}
