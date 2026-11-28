// Runs busybox.wasm under the real ProcKernel and KernelFs of a staged
// session directory (tests/oracle/node-kernel.mjs) and compares raw stdout,
// stderr and the encoded wait status with tests/oracle-reference.json.
// Each artifact is skipped when its session directory is not on this host.
// BUSYBOX_ORACLE_RECORD=1 rewrites the reference after two identical runs;
// a case whose two runs differ fails instead of being recorded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { startKernel } from './oracle/node-kernel.mjs';

const here = new URL('.', import.meta.url).pathname;
const refFile = join(here, 'oracle-reference.json');
const record = process.env.BUSYBOX_ORACLE_RECORD === '1';
const artifacts = [
	{ name: 'ref-aefc3ef', root: '/home/dev/src/vibeos/.parity/ref-aefc3ef/native/session' },
	{ name: 'native-current', root: '/home/dev/.cache/vibeos-coord/native-current/session-www' },
];
const enc = (s) => Array.from(Buffer.from(s, 'latin1'));
const cases = [
	{ argv: ['echo', 'hello', 'world'] },
	{ argv: ['sh', '-c', 'echo a; echo b >/tmp/x; cat /tmp/x; ls /tmp; exit 3'] },
	{ argv: ['sh', '-c', 'echo abc def | tr a-z A-Z; id; uname -a'] },
	{ argv: ['cat'], input: enc('line one\nline two\n') },
	{ argv: ['wc', '-l'], input: enc('a\nb\nc\n') },
	{ argv: ['sh', '-c', 'read x; echo "[$x]"; cat'], input: enc('first\nsecond\n') },
];

const reference = existsSync(refFile) ? JSON.parse(readFileSync(refFile, 'utf8')) : { artifacts: {} };
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const plain = (r) => ({ status: r.status, stdout: Array.from(r.stdout), stderr: Array.from(r.stderr) });

for (const a of artifacts) {
	const present = existsSync(join(a.root, 'busybox.wasm'));
	test(`busybox.wasm oracle ${a.name}`, { skip: present ? false : `${a.root} not present`, timeout: 240000 }, async (t) => {
		const wasm = sha(join(a.root, 'busybox.wasm'));
		const want = reference.artifacts[a.name];
		// native-current moves with every staged build: a new wasm is
		// reported as a skip until it is recorded, never compared with old bytes
		if (!record && want && want.wasmSha256 !== wasm) {
			assert.equal(a.name, 'native-current', `${a.name} busybox.wasm changed: ${wasm}`);
			t.skip(`native-current busybox.wasm is ${wasm}, reference has ${want.wasmSha256}`);
			return;
		}
		const k = await startKernel(a.root);
		try {
			// stdin input goes through the kernel's page write of a pipe end
			assert.equal(typeof k.kernel.pageWrite, 'function');
			const got = [];
			for (const c of cases) {
				const one = plain(await k.run(c));
				if (record) {
					const two = plain(await k.run(c));
					assert.deepEqual(two, one, `nondeterministic: ${JSON.stringify(c.argv)}`);
				}
				assert.notEqual(one.status, 'timeout', JSON.stringify(c.argv));
				got.push({ argv: c.argv, input: c.input ?? null, ...one });
			}
			if (record) {
				reference.artifacts[a.name] = { wasmSha256: wasm, cases: got };
				writeFileSync(refFile, JSON.stringify(reference, null, 1) + '\n');
				return;
			}
			assert.ok(want, `no reference for ${a.name}; run with BUSYBOX_ORACLE_RECORD=1`);
			assert.deepEqual(got, want.cases);
		} finally {
			await k.stop();
		}
	});
}
