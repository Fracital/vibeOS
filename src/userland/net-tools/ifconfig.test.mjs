import assert from 'node:assert/strict';
import { test } from 'node:test';
import { joined, detached, io } from './fixture.mjs';

const { main } = await import('./ifconfig.ts');

test('ifconfig prints eth0, lo and vlan0 in net-tools 2.10 layout', () => {
	const r = main([], io(joined()));
	assert.equal(r.status, 0);
	assert.equal(
		r.stdout,
		'eth0: flags=4163<UP,BROADCAST,RUNNING,MULTICAST>  mtu 1500\n' +
			'        inet 10.0.2.15  netmask 255.255.255.0  broadcast 10.0.2.255\n' +
			'        inet6 fe80::5054:ff:fe12:3456  prefixlen 64  scopeid 0x20<link>\n' +
			'        ether 52:54:00:12:34:56  txqueuelen 1000  (Ethernet)\n' +
			'        RX packets 900  bytes 1234567 (1.2 MB)\n' +
			'        RX errors 0  dropped 0  overruns 0  frame 0\n' +
			'        TX packets 61  bytes 5964 (5.9 KB)\n' +
			'        TX errors 0  dropped 0 overruns 0  carrier 0  collisions 0\n\n' +
			'lo: flags=73<UP,LOOPBACK,RUNNING>  mtu 65536\n' +
			'        inet 127.0.0.1  netmask 255.0.0.0\n' +
			'        inet6 ::1  prefixlen 128  scopeid 0x10<host>\n' +
			'        loop  txqueuelen 1000  (Local Loopback)\n' +
			'        RX packets 0  bytes 0 (0.0 B)\n' +
			'        RX errors 0  dropped 0  overruns 0  frame 0\n' +
			'        TX packets 0  bytes 0 (0.0 B)\n' +
			'        TX errors 0  dropped 0 overruns 0  carrier 0  collisions 0\n\n' +
			'vlan0: flags=4163<UP,BROADCAST,RUNNING,MULTICAST>  mtu 1400\n' +
			'        inet 10.66.1.2  netmask 255.255.0.0  broadcast 10.66.255.255\n' +
			'        inet6 fe80::76:1ff:fe23:4567  prefixlen 64  scopeid 0x20<link>\n' +
			'        ether 02:76:01:23:45:67  txqueuelen 1000  (Ethernet)\n' +
			'        RX packets 3  bytes 999 (999.0 B)\n' +
			'        RX errors 0  dropped 0  overruns 0  frame 0\n' +
			'        TX packets 4  bytes 1000 (1000.0 B)\n' +
			'        TX errors 0  dropped 0 overruns 0  carrier 0  collisions 0\n\n',
	);
});

test('vlan0 without a join is UP but not RUNNING and has no address', () => {
	const r = main(['vlan0'], io(detached()));
	assert.equal(r.status, 0);
	assert.match(r.stdout, /^vlan0: flags=4099<UP,BROADCAST,MULTICAST>  mtu 1400\n {8}ether 02:76:/);
	assert.doesNotMatch(r.stdout, /inet /);
});

test('-s table, unknown device, privileged changes, help', () => {
	const s = main(['-s'], io(joined()));
	assert.equal(
		s.stdout,
		'Iface      MTU    RX-OK RX-ERR RX-DRP RX-OVR    TX-OK TX-ERR TX-DRP TX-OVR Flg\n' +
			'eth0      1500      900      0      0 0            61      0      0      0 BMRU\n' +
			'lo       65536        0      0      0 0             0      0      0      0 LRU\n' +
			'vlan0     1400        3      0      0 0             4      0      0      0 BMRU\n',
	);
	const missing = main(['wlan0'], io(joined()));
	assert.deepEqual(missing, { status: 1, stdout: '', stderr: 'wlan0: error fetching interface information: Device not found\n' });
	assert.equal(main(['eth0', 'down'], io(joined())).stderr, 'SIOCSIFFLAGS: Operation not permitted\n');
	assert.equal(main(['eth0', 'mtu', '9000'], io(joined())).stderr, 'SIOCSIFMTU: Operation not permitted\n');
	assert.match(main(['--help'], io(joined())).stderr, /^Usage:\n {2}ifconfig \[-a\]/);
});

test('colour on a terminal only, off with NO_COLOR or --color=never', () => {
	const snap = joined();
	assert.doesNotMatch(main([], io(snap, false)).stdout, /\x1b/);
	const tty = main(['eth0'], io(snap, true)).stdout;
	assert.match(tty, /^\x1b\[1;36meth0\x1b\[0m: flags=/);
	assert.match(tty, /inet \x1b\[35m10\.0\.2\.15\x1b\[0m/);
	assert.match(tty, /ether \x1b\[33m52:54:00:12:34:56\x1b\[0m/);
	assert.doesNotMatch(main([], io(snap, true), { NO_COLOR: '1' }).stdout, /\x1b/);
	assert.doesNotMatch(main(['--color=never'], io(snap, true)).stdout, /\x1b/);
	assert.match(main(['--color=always'], io(snap, false)).stdout, /\x1b\[1;36m/);
});
