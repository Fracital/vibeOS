#!/usr/bin/env node
// Regenerates the Minecraft 1.12.2 title screen snapshot the TS JVM worker restores
// (src/nt/java/javaWorker.ts, mc-1122-menu.jvmsnap.gz). It boots the client headless on the TS
// JVM with Mojang's 1.12 asset index and objects fetched from Mojang (as src/dom/mcAssets.ts does
// in the page), so the snapshot carries the loaded sound registry, then exports the heap and GL
// state at a settled title screen. Sound buffers and decoders are cleared first: the worker
// starts the sound engine again after a restore, and no asset bytes belong in the file.
//
// Usage: node tooling/build-mc-snapshot.mjs --cp <file with a colon separated jar list>
//   --out <file.jvmsnap.gz> [--frames=300] [--assets-cache=<dir>]

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(`${specifier}.ts`, context);
		return next(specifier, context);
	},
});
const { JarClassPath } = await import('../src/nt/java/jarLoader.ts');
const { JavaVm } = await import('../src/nt/java/jvm.ts');
const { LwjglBridge } = await import('../src/nt/java/lwjglBridge.ts');
const { exportJvmSnapshot } = await import('../src/nt/java/jvmSnapshot.ts');

const args = process.argv.slice(2);
const opt = (k, d) => {
	const hit = args.find((a) => a.startsWith(`--${k}=`));
	if (hit) return hit.slice(k.length + 3);
	const i = args.indexOf(`--${k}`);
	return i >= 0 ? args[i + 1] : d;
};
const cpFile = opt('cp', null);
const out = opt('out', null);
const frames = Number(opt('frames', '300'));
const cacheDir = opt('assets-cache', null);
if (!cpFile || !out) throw Error('usage: build-mc-snapshot.mjs --cp <list> --out <file>');

const INDEX = {
	id: '1.12',
	sha1: 'a21e1ded1a24ea1548dd8db0cf30b6acb02655a9',
	url: 'https://piston-meta.mojang.com/v1/packages/a21e1ded1a24ea1548dd8db0cf30b6acb02655a9/1.12.json',
};
const MC = 'C:\\Users\\Player\\.minecraft';

async function verified(url, sha1) {
	const cached = cacheDir ? join(cacheDir, sha1) : null;
	if (cached && existsSync(cached)) return new Uint8Array(readFileSync(cached));
	const res = await fetch(url);
	if (!res.ok) throw Error(`HTTP ${res.status} for ${url}`);
	const bytes = new Uint8Array(await res.arrayBuffer());
	const got = createHash('sha1').update(bytes).digest('hex');
	if (got !== sha1) throw Error(`${url}: SHA-1 ${got}, expected ${sha1}`);
	if (cached) {
		mkdirSync(cacheDir, { recursive: true });
		writeFileSync(cached, bytes);
	}
	return bytes;
}

const cp = new JarClassPath();
for (const p of readFileSync(cpFile, 'utf8').trim().split(':').filter(Boolean)) cp.addJar(new Uint8Array(readFileSync(p)), p.split('/').pop());
const vm = new JavaVm(cp, { jitThreshold: 16, maxInstructions: 1e13, stdout: () => {}, stderr: () => {} });
const bridge = new LwjglBridge();
bridge.recordSnapshots = true;
vm.attachLwjgl(bridge);

// the same objects the page fetches before boot (src/dom/mcAssets.ts EAGER_MAX_BYTES); music
// stays out, the title screen only opens it
const index = await verified(INDEX.url, INDEX.sha1);
const objects = Object.values(JSON.parse(new TextDecoder().decode(index)).objects);
vm.virtualFiles.set(`${MC}\\assets\\indexes\\${INDEX.id}.json`, index);
vm.virtualDirs.add(`${MC}\\assets\\indexes`);
let fetched = 0;
const small = objects.filter((o) => o.size <= 512 * 1024);
await Promise.all(
	Array.from({ length: 16 }, async () => {
		while (small.length > 0) {
			const o = small.pop();
			const bytes = await verified(`https://resources.download.minecraft.net/${o.hash.slice(0, 2)}/${o.hash}`, o.hash);
			vm.virtualDirs.add(`${MC}\\assets\\objects\\${o.hash.slice(0, 2)}`);
			vm.virtualFiles.set(`${MC}\\assets\\objects\\${o.hash.slice(0, 2)}\\${o.hash}`, bytes);
			fetched++;
		}
	})
);
console.error(`assets: index + ${fetched} objects`);

// the worker's restartSoundEngine clears the same collections of SoundManager (chm)
function clearSoundState(mc) {
	const manager = mc.fields.get('aL:Lcho;')?.fields.get('f:Lchm;');
	if (!manager) return;
	for (const key of ['i:Ljava/util/Map;', 'm:Ljava/util/Map;', 'n:Ljava/util/Map;', 'l:Ljava/util/List;', 'k:Lcom/google/common/collect/Multimap;']) {
		const coll = manager.fields.get(key);
		if (coll) vm.invokeVirtual(coll.cls.name, 'clear', '()V', [coll]);
	}
	manager.fields.set('g:Z', 0);
	manager.fields.set('f:Lchm$a;', null);
}

let result = null;
const t0 = performance.now();
bridge.onFrame = () => {
	if (bridge.frameCount < frames) return;
	const mc = vm.getStaticField('bib', 'R', 'Lbib;');
	if (!mc) throw Error('no Minecraft instance');
	clearSoundState(mc);
	const raw = exportJvmSnapshot(vm, bridge, { rootObj: mc, runLoopClass: 'bib', runLoopMethod: 'az', runLoopDesc: '()V' });
	result = gzipSync(raw, { level: 9 });
	throw Error('snapshot taken');
};
try {
	vm.runMain('net.minecraft.client.main.Main', [
		'--username', 'Player', '--version', '1.12.2', '--gameDir', MC, '--assetsDir', `${MC}\\assets`, '--assetIndex', INDEX.id,
		'--accessToken', 'offline', '--width', '854', '--height', '480',
	]);
} catch (err) {
	if (!result) throw err;
}
writeFileSync(out, result);
console.log(JSON.stringify({ out, bytes: result.length, frames: bridge.frameCount, ms: Math.round(performance.now() - t0) }));
