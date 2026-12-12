import assert from 'node:assert/strict';
import { test } from 'node:test';
import { joined, detached, io } from './fixture.mjs';

const { main } = await import('./ip.ts');

test('ip addr shows lo, eth0 and vlan0 in iproute2 6.1 layout', () => {
	const r = main(['addr'], io(joined()));
	assert.equal(r.status, 0);
	assert.equal(
		r.stdout,
		'1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN group default qlen 1000\n' +
			'    link/loopback 00:00:00:00:00:00 brd 00:00:00:00:00:00\n' +
			'    inet 127.0.0.1/8 scope host lo\n' +
			'       valid_lft forever preferred_lft forever\n' +
			'    inet6 ::1/128 scope host \n' +
			'       valid_lft forever preferred_lft forever\n' +
			'2: eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc fq_codel state UP group default qlen 1000\n' +
			'    link/ether 52:54:00:12:34:56 brd ff:ff:ff:ff:ff:ff\n' +
			'    inet 10.0.2.15/24 brd 10.0.2.255 scope global dynamic eth0\n' +
			'       valid_lft 86400sec preferred_lft 86400sec\n' +
			'    inet6 fe80::5054:ff:fe12:3456/64 scope link \n' +
			'       valid_lft forever preferred_lft forever\n' +
			'3: vlan0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1400 qdisc noqueue state UP group default qlen 1000\n' +
			'    link/ether 02:76:01:23:45:67 brd ff:ff:ff:ff:ff:ff\n' +
			'    inet 10.66.1.2/16 brd 10.66.255.255 scope global vlan0\n' +
			'       valid_lft forever preferred_lft forever\n' +
			'    inet6 fe80::76:1ff:fe23:4567/64 scope link \n' +
			'       valid_lft forever preferred_lft forever\n',
	);
	assert.equal(main(['a'], io(joined())).stdout, r.stdout);
	assert.equal(main(['address', 'show'], io(joined())).stdout, r.stdout);
});

test('family filters, dev selection, brief and oneline forms', () => {
	const snap = joined();
	const v4 = main(['-4', 'a'], io(snap)).stdout;
	assert.doesNotMatch(v4, /inet6/);
	assert.match(v4, /inet 10\.66\.1\.2\/16/);
	assert.doesNotMatch(main(['-6', 'a'], io(snap)).stdout, /inet /);
	assert.match(main(['addr', 'show', 'dev', 'eth0'], io(snap)).stdout, /^2: eth0:/);
	assert.deepEqual(main(['addr', 'show', 'wlan0'], io(snap)), { status: 1, stdout: '', stderr: 'Device "wlan0" does not exist.\n' });
	assert.equal(
		main(['-br', 'a'], io(snap)).stdout,
		'lo               UNKNOWN        127.0.0.1/8 ::1/128 \n' +
			'eth0             UP             10.0.2.15/24 fe80::5054:ff:fe12:3456/64 \n' +
			'vlan0            UP             10.66.1.2/16 fe80::76:1ff:fe23:4567/64 \n',
	);
	assert.equal(
		main(['-br', 'link'], io(detached())).stdout,
		'lo               UNKNOWN        00:00:00:00:00:00 <LOOPBACK,UP,LOWER_UP> \n' +
			'eth0             UP             52:54:00:12:34:56 <BROADCAST,MULTICAST,UP,LOWER_UP> \n' +
			'vlan0            DOWN           02:76:00:00:00:00 <NO-CARRIER,BROADCAST,MULTICAST,UP> \n',
	);
	assert.match(main(['-o', '-4', 'a'], io(snap)).stdout, /^1: lo    inet 127\.0\.0\.1\/8 scope host lo\\       valid_lft forever preferred_lft forever\n/);
});

test('ip link and a down vlan0', () => {
	const r = main(['link', 'show', 'vlan0'], io(detached()));
	assert.equal(
		r.stdout,
		'3: vlan0: <NO-CARRIER,BROADCAST,MULTICAST,UP> mtu 1400 qdisc noqueue state DOWN group default qlen 1000\n' +
			'    link/ether 02:76:00:00:00:00 brd ff:ff:ff:ff:ff:ff\n',
	);
	assert.doesNotMatch(main(['addr', 'show', 'vlan0'], io(detached())).stdout, /inet/);
});

test('ip route, route get, neigh and rule', () => {
	const snap = joined();
	assert.equal(
		main(['route'], io(snap)).stdout,
		'default via 10.0.2.2 dev eth0 proto dhcp src 10.0.2.15 metric 100 \n' +
			'10.0.2.0/24 dev eth0 proto kernel scope link src 10.0.2.15 metric 100 \n' +
			'10.66.0.0/16 dev vlan0 proto kernel scope link src 10.66.1.2 \n',
	);
	assert.equal(main(['r'], io(snap)).stdout, main(['route', 'show'], io(snap)).stdout);
	assert.equal(main(['route', 'get', '1.1.1.1'], io(snap)).stdout, '1.1.1.1 via 10.0.2.2 dev eth0 src 10.0.2.15 uid 1000 \n    cache \n');
	assert.equal(main(['route', 'get', '10.66.1.3'], io(snap)).stdout, '10.66.1.3 dev vlan0 src 10.66.1.2 uid 1000 \n    cache \n');
	assert.equal(main(['route', 'get', '127.0.0.1'], io(snap)).stdout, 'local 127.0.0.1 dev lo src 127.0.0.1 uid 1000 \n    cache <local> \n');
	assert.equal(main(['route', 'get', 'nope'], io(snap)).status, 1);
	assert.doesNotMatch(main(['route'], io(detached())).stdout, /vlan0/);
	// getNetworkState() is the live object, so detached() changed snap: join again
	joined();
	assert.equal(
		main(['neigh'], io(snap)).stdout,
		'10.0.2.2 dev eth0 lladdr 52:55:0a:00:02:02 REACHABLE\n10.66.1.3 dev vlan0 lladdr 02:76:fe:dc:ba:98 REACHABLE\n',
	);
	assert.equal(main(['rule'], io(snap)).stdout, '0:\tfrom all lookup local\n32766:\tfrom all lookup main\n32767:\tfrom all lookup default\n');
	assert.equal(main(['-6', 'route'], io(snap)).stdout, 'fe80::/64 dev eth0 proto kernel metric 256 pref medium\nfe80::/64 dev vlan0 proto kernel metric 256 pref medium\n');
});

test('json, pretty json, errors and exit codes', () => {
	const snap = joined();
	const j = JSON.parse(main(['-j', 'addr', 'show', 'eth0'], io(snap)).stdout);
	assert.equal(j[0].ifname, 'eth0');
	assert.deepEqual(j[0].addr_info[0], { family: 'inet', local: '10.0.2.15', prefixlen: 24, broadcast: '10.0.2.255', scope: 'global', dynamic: true, label: 'eth0', valid_life_time: 86400, preferred_life_time: 86400 });
	assert.match(main(['-j', '-p', 'route'], io(snap)).stdout, /^\[\n {4}\{\n {8}"dst": "default",/);
	assert.deepEqual(JSON.parse(main(['-j', 'link'], io(snap)).stdout).map((l) => l.ifname), ['lo', 'eth0', 'vlan0']);
	assert.deepEqual(main(['foo'], io(snap)), { status: 1, stdout: '', stderr: 'Object "foo" is unknown, try "ip help".\n' });
	assert.equal(main(['help'], io(snap)).status, 255);
	assert.match(main(['help'], io(snap)).stderr, /^Usage: ip \[ OPTIONS \] OBJECT/);
	assert.deepEqual(main(['addr', 'add', '10.0.0.1/24', 'dev', 'eth0'], io(snap)), { status: 2, stdout: '', stderr: 'RTNETLINK answers: Operation not permitted\n' });
	assert.equal(main(['-V'], io(snap)).stdout, 'ip utility, iproute2-6.1.0, libbpf 1.1.0\n');
});

test('colour only with -c, in the lib/color.c light palette', () => {
	const snap = joined();
	assert.doesNotMatch(main(['addr'], io(snap, true)).stdout, /\x1b/);
	const c = main(['-c', 'addr', 'show', 'eth0'], io(snap, false)).stdout;
	assert.match(c, /^2: \x1b\[36meth0\x1b\[0m: <BROADCAST,MULTICAST,UP,LOWER_UP> .* state \x1b\[32mUP\x1b\[0m /);
	assert.match(c, /link\/ether \x1b\[33m52:54:00:12:34:56\x1b\[0m brd \x1b\[33mff:ff:ff:ff:ff:ff\x1b\[0m/);
	assert.match(c, /inet \x1b\[35m10\.0\.2\.15\x1b\[0m\/24 brd \x1b\[35m10\.0\.2\.255\x1b\[0m/);
	assert.match(c, /inet6 \x1b\[34mfe80::5054:ff:fe12:3456\x1b\[0m\/64/);
	assert.match(main(['-c', 'link', 'show', 'vlan0'], io(detached())).stdout, /state \x1b\[31mDOWN\x1b\[0m/);
	assert.doesNotMatch(main(['-c=auto', 'addr'], io(snap, false)).stdout, /\x1b/);
	assert.match(main(['-c=auto', 'addr'], io(snap, true)).stdout, /\x1b/);
	assert.doesNotMatch(main(['-c', '-j', 'addr'], io(snap)).stdout, /\x1b/);
});
