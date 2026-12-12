import assert from 'node:assert/strict';
import { test } from 'node:test';
import { joined, detached, ns } from './fixture.mjs';

const { main } = await import('./hostname.ts');

const io = (snap, etc = null) => ({ snapshot: () => snap, readEtcHostname: async () => etc });

test('hostname reads /etc/hostname, else the network state name', async () => {
	const snap = joined();
	assert.equal((await main([], io(snap, 'box.lab.example\n'))).stdout, 'box.lab.example\n');
	assert.equal((await main(['-s'], io(snap, 'box.lab.example\n'))).stdout, 'box\n');
	assert.equal((await main(['-d'], io(snap, 'box.lab.example\n'))).stdout, 'lab.example\n');
	assert.equal((await main(['--fqdn'], io(snap, 'box.lab.example\n'))).stdout, 'box.lab.example\n');
	ns.setNetworkHostname('DESKTOP-VIBEOS');
	assert.equal((await main([], io(snap))).stdout, 'DESKTOP-VIBEOS\n');
});

test('-i and -I report eth0 and the vLAN address', async () => {
	assert.equal((await main(['-i'], io(joined()))).stdout, '10.0.2.15\n');
	assert.equal((await main(['-I'], io(joined()))).stdout, '10.0.2.15 10.66.1.2 \n');
	assert.equal((await main(['--all-ip-addresses'], io(detached()))).stdout, '10.0.2.15 \n');
});

test('setting the name needs root; bad options and version', async () => {
	assert.deepEqual(await main(['newname'], io(joined())), { status: 1, stdout: '', stderr: 'hostname: you must be root to change the host name\n' });
	const bad = await main(['-q'], io(joined()));
	assert.equal(bad.status, 1);
	assert.match(bad.stderr, /^hostname: invalid option -- 'q'\nUsage: hostname/);
	assert.equal((await main(['-V'], io(joined()))).stdout, 'hostname 3.23\n');
	assert.equal((await main(['-y'], io(joined()))).status, 1);
});
