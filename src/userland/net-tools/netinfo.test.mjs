import assert from 'node:assert/strict';
import { test } from 'node:test';
import { joined, detached } from './fixture.mjs';

const { procNetDev, procNetRoute, procNetIfInet6, procNetArp, procNetFiles, sysClassNet } = await import('./netinfo.ts');

test('/proc/net/dev uses the kernel header and column widths', () => {
	assert.equal(
		procNetDev(joined()),
		'Inter-|   Receive                                                |  Transmit\n' +
			' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n' +
			'    lo:       0       0    0    0    0     0          0         0        0       0    0    0    0     0       0          0\n' +
			'  eth0: 1234567     900    0    0    0     0          0         0     5964      61    0    0    0     0       0          0\n' +
			' vlan0:     999       3    0    0    0     0          0         0     1000       4    0    0    0     0       0          0\n',
	);
});

test('/proc/net/route is little-endian hex padded to 127 columns', () => {
	const lines = procNetRoute(joined()).split('\n');
	assert.equal(lines[0], 'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT'.padEnd(127));
	assert.equal(lines[1].trimEnd(), 'eth0\t00000000\t0202000A\t0003\t0\t0\t100\t00000000\t0\t0\t0');
	assert.equal(lines[2].trimEnd(), 'eth0\t0002000A\t00000000\t0001\t0\t0\t100\t00FFFFFF\t0\t0\t0');
	assert.equal(lines[3].trimEnd(), 'vlan0\t0000420A\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0');
	assert.ok(lines.slice(0, 4).every((l) => l.length === 127));
	assert.equal(procNetRoute(detached()).split('\n').length, 4);
});

test('/proc/net/if_inet6, arp, tcp headers and the /proc/net file list', () => {
	assert.equal(
		procNetIfInet6(joined()),
		'00000000000000000000000000000001 01 80 10 80       lo\n' +
			'fe80000000000000505400fffe123456 02 40 20 80     eth0\n' +
			'fe80000000000000007601fffe234567 03 40 20 80    vlan0\n',
	);
	assert.equal(
		procNetArp(joined()),
		'IP address       HW type     Flags       HW address            Mask     Device\n' +
			'10.0.2.2         0x1         0x2         52:55:0a:00:02:02     *        eth0\n' +
			'10.66.1.3        0x1         0x2         02:76:fe:dc:ba:98     *        vlan0\n',
	);
	const files = procNetFiles(joined);
	assert.deepEqual(Object.keys(files).sort(), ['arp', 'dev', 'if_inet6', 'route', 'tcp', 'tcp6', 'udp', 'udp6']);
	assert.match(files.tcp(), /^ {2}sl {2}local_address rem_address {3}st /);
});

test('/sys/class/net entries for each interface', () => {
	const t = sysClassNet(joined());
	assert.equal(t['/sys/class/net/eth0'], null);
	assert.equal(t['/sys/class/net/eth0/address'], '52:54:00:12:34:56\n');
	assert.equal(t['/sys/class/net/eth0/flags'], '0x1003\n');
	assert.equal(t['/sys/class/net/lo/flags'], '0x9\n');
	assert.equal(t['/sys/class/net/lo/type'], '772\n');
	assert.equal(t['/sys/class/net/vlan0/operstate'], 'up\n');
	assert.equal(t['/sys/class/net/vlan0/statistics/rx_bytes'], '999\n');
	assert.equal(sysClassNet(detached())['/sys/class/net/vlan0/carrier'], '0\n');
});
