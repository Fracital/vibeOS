import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	NETWORK_DRIVERS,
	NdisOid,
	NdisStatus,
	NdisHardwareStatus,
	NdisMediaState,
	NdisPacketFilter,
	EtherType,
	AfdIoctl,
	NsiModuleId,
	NetNtStatus,
	buildEthernetFrame,
	parseMacAddress,
	formatMacAddress,
	createNetworkDriverSuite,
} = await import('./networkDrivers.ts');

const EXPECTED_DRIVERS = [
	'ne2000.sys',
	'e1000.sys',
	'e1i63x64.sys',
	'rtl8139.sys',
	'rt640x64.sys',
	'netvsc.sys',
	'virtio_net.sys',
	'pcntpci5.sys',
	'ne2000.vxd',
	'ndis.sys',
	'tcpip.sys',
	'afd.sys',
	'tdi.sys',
	'tdx.sys',
	'netbt.sys',
	'nsiproxy.sys',
	'http.sys',
	'wfplwfs.sys',
	'ndiswan.sys',
	'raspppoe.sys',
	'vtdi.386',
	'vtcp.386',
	'vnbt.386',
];

test('NETWORK_DRIVERS catalog and createNetworkDriverSuite load all 23 drivers', () => {
	const catalogNames = NETWORK_DRIVERS.map((d) => d.name);
	for (const name of EXPECTED_DRIVERS) {
		assert.ok(catalogNames.includes(name), `missing driver in catalog: ${name}`);
	}
	assert.equal(NETWORK_DRIVERS.length, EXPECTED_DRIVERS.length);

	const suite = createNetworkDriverSuite();
	const loaded = suite.listLoadedDrivers();
	assert.equal(loaded.length, EXPECTED_DRIVERS.length);
	for (const name of EXPECTED_DRIVERS) {
		assert.ok(suite.getDriver(name)?.loaded, `driver not loaded: ${name}`);
	}
	suite.shutdown();
	assert.equal(suite.listLoadedDrivers().length, 0);
});

test('NIC miniport OIDs, link speeds (10M/100M/1G/10G), MAC addresses, and TX/RX queues', () => {
	const suite = createNetworkDriverSuite();
	const expectedSpeeds = {
		'ne2000.sys': 10_000_000 / 100,
		'ne2000.vxd': 10_000_000 / 100,
		'rtl8139.sys': 100_000_000 / 100,
		'pcntpci5.sys': 100_000_000 / 100,
		'e1000.sys': 1_000_000_000 / 100,
		'e1i63x64.sys': 1_000_000_000 / 100,
		'rt640x64.sys': 1_000_000_000 / 100,
		'netvsc.sys': 10_000_000_000 / 100,
		'virtio_net.sys': 10_000_000_000 / 100,
	};

	for (const [name, expectedOidSpeed] of Object.entries(expectedSpeeds)) {
		const mp = suite.getMiniport(name);
		assert.ok(mp, `miniport missing: ${name}`);
		assert.equal(mp.queryOid(NdisOid.OID_GEN_HARDWARE_STATUS).value, NdisHardwareStatus.NdisHardwareStatusReady);
		assert.equal(mp.queryOid(NdisOid.OID_GEN_MEDIA_CONNECT_STATUS).value, NdisMediaState.NdisMediaStateConnected);
		assert.equal(mp.queryOid(NdisOid.OID_GEN_LINK_SPEED).value, expectedOidSpeed);
		const permMac = mp.queryOid(NdisOid.OID_802_3_PERMANENT_ADDRESS).value;
		assert.ok(permMac instanceof Uint8Array && permMac.length === 6);
	}

	const e1000 = suite.getMiniport('e1000.sys');
	assert.ok(e1000);

	// Change current MAC via OID_802_3_CURRENT_ADDRESS while keeping permanent MAC intact.
	const origPerm = formatMacAddress(e1000.queryOid(NdisOid.OID_802_3_PERMANENT_ADDRESS).value);
	const setMac = e1000.setOid(NdisOid.OID_802_3_CURRENT_ADDRESS, '02-AA-BB-CC-DD-EE');
	assert.equal(setMac.status, NdisStatus.NDIS_STATUS_SUCCESS);
	assert.equal(formatMacAddress(e1000.queryOid(NdisOid.OID_802_3_CURRENT_ADDRESS).value), '02-AA-BB-CC-DD-EE');
	assert.equal(formatMacAddress(e1000.queryOid(NdisOid.OID_802_3_PERMANENT_ADDRESS).value), origPerm);

	// RX indication callback + packet filter enforcement.
	const received = [];
	const unsub = e1000.onReceive((mpName, nbls) => {
		received.push({ mpName, count: nbls.length });
	});

	const foreignFrame = buildEthernetFrame(
		parseMacAddress('02-11-22-33-44-55'),
		parseMacAddress('02-99-88-77-66-55'),
		EtherType.IPV4,
		new Uint8Array([1, 2, 3, 4]),
	);
	// Filtered out when not promiscuous.
	e1000.injectRxFrame(foreignFrame);
	assert.equal(e1000.queryOid(NdisOid.OID_GEN_RCV_OK).value, 0);

	// Enable promiscuous mode via OID_GEN_CURRENT_PACKET_FILTER.
	const filterRes = e1000.setOid(
		NdisOid.OID_GEN_CURRENT_PACKET_FILTER,
		NdisPacketFilter.NDIS_PACKET_TYPE_PROMISCUOUS,
	);
	assert.equal(filterRes.status, NdisStatus.NDIS_STATUS_SUCCESS);
	e1000.injectRxFrame(foreignFrame);
	assert.equal(e1000.queryOid(NdisOid.OID_GEN_RCV_OK).value, 1);
	assert.equal(received.length, 1);
	unsub();

	// TX increments OID_GEN_XMIT_OK and fails when link is down.
	const txRes = e1000.sendNetBufferLists([foreignFrame]);
	assert.equal(txRes, NdisStatus.NDIS_STATUS_SUCCESS);
	assert.equal(e1000.queryOid(NdisOid.OID_GEN_XMIT_OK).value, 1);

	e1000.setLinkState(false);
	assert.equal(e1000.queryOid(NdisOid.OID_GEN_MEDIA_CONNECT_STATUS).value, NdisMediaState.NdisMediaStateDisconnected);
	assert.equal(e1000.sendNetBufferLists([foreignFrame]), NdisStatus.NDIS_STATUS_MEDIA_DISCONNECT);
});

test('ndis.sys binding, RX/TX delivery, and wfplwfs.sys packet filtering', () => {
	const suite = createNetworkDriverSuite();
	const receivedByProto = [];
	suite.ndis.NdisRegisterProtocolDriver({
		name: 'testproto.sys',
		ndisVersion: '6.30',
		onReceiveNetBufferLists: (mp, nbls) => receivedByProto.push({ mp, nbls }),
	});
	const { status, bindingHandle } = suite.ndis.NdisOpenAdapterEx('testproto.sys', 'netvsc.sys');
	assert.equal(status, NdisStatus.NDIS_STATUS_SUCCESS);
	assert.ok(bindingHandle > 0);

	const netvsc = suite.getMiniport('netvsc.sys');
	assert.ok(netvsc);

	// Block inbound packets on remotePort 445 via wfplwfs.sys.
	suite.wfplwfs.addRule({
		id: 'block-smb',
		direction: 'inbound',
		action: 'block',
		protocol: 'tcp',
		remotePort: 445,
		priority: 10,
	});

	const blockedFrame = buildEthernetFrame(
		netvsc.currentMac,
		parseMacAddress('00-15-5D-AA-BB-CC'),
		EtherType.IPV4,
		new Uint8Array([0x45, 0x00]),
		{ protocol: 'tcp', remotePort: 445 },
	);
	netvsc.injectRxFrame(blockedFrame);
	assert.equal(receivedByProto.length, 0);
	assert.equal(suite.wfplwfs.droppedRx, 1);

	const allowedFrame = buildEthernetFrame(
		netvsc.currentMac,
		parseMacAddress('00-15-5D-AA-BB-CC'),
		EtherType.IPV4,
		new Uint8Array([0x45, 0x00]),
		{ protocol: 'tcp', remotePort: 443 },
	);
	netvsc.injectRxFrame(allowedFrame);
	assert.equal(receivedByProto.length, 1);
	assert.equal(suite.wfplwfs.permittedRx, 1);

	// Outbound via NdisSendNetBufferLists.
	const sendStatus = suite.ndis.NdisSendNetBufferLists(bindingHandle, [allowedFrame]);
	assert.equal(sendStatus, NdisStatus.NDIS_STATUS_SUCCESS);
	assert.equal(netvsc.stats.xmitOk, 1);
});

test('tcpip.sys interfaces, ARP learning, routing, DHCP, ICMP echo, and DNS hook', () => {
	const suite = createNetworkDriverSuite({ primaryMiniport: 'e1i63x64.sys' });
	const { tcpip } = suite;

	// Loopback (1) + Ethernet (2).
	assert.equal(tcpip.interfaces.size, 2);
	const eth = tcpip.interfaces.get(2);
	assert.ok(eth);
	assert.equal(eth.ipv4Addresses[0].address, '10.0.2.15');
	assert.equal(eth.dhcp.state, 'bound');

	// Longest-prefix route lookup.
	const localRoute = tcpip.lookupRoute('10.0.2.50');
	assert.equal(localRoute?.prefixLength, 24);
	const defaultRoute = tcpip.lookupRoute('8.8.8.8');
	assert.equal(defaultRoute?.prefixLength, 0);
	assert.equal(defaultRoute?.nextHop, '10.0.2.2');

	// ARP learning from an injected ARP Ethernet frame.
	const arpPayload = new Uint8Array(28);
	arpPayload.set(parseMacAddress('DE-AD-BE-EF-00-01'), 8);
	arpPayload.set([10, 0, 2, 99], 14);
	const nic = suite.getMiniport('e1i63x64.sys');
	assert.ok(nic);
	nic.injectRxFrame(
		buildEthernetFrame(
			parseMacAddress('FF-FF-FF-FF-FF-FF'),
			parseMacAddress('DE-AD-BE-EF-00-01'),
			EtherType.ARP,
			arpPayload,
		),
	);
	assert.equal(tcpip.getArpEntry('10.0.2.99')?.macAddress, 'DE-AD-BE-EF-00-01');

	// DHCP release & renew.
	assert.equal(tcpip.dhcpRelease(2), NetNtStatus.STATUS_SUCCESS);
	assert.equal(eth.dhcp.state, 'released');
	assert.equal(eth.ipv4Addresses.length, 0);
	assert.equal(tcpip.dhcpRenew(2, '10.0.2.42'), NetNtStatus.STATUS_SUCCESS);
	assert.equal(eth.dhcp.state, 'bound');
	assert.equal(eth.ipv4Addresses[0].address, '10.0.2.42');

	// ICMP echo: loopback and external via default route.
	const loPing = tcpip.sendIcmpEcho('127.0.0.1');
	assert.equal(loPing.success, true);
	const extPing = tcpip.sendIcmpEcho('1.1.1.1');
	assert.equal(extPing.success, true);
	assert.equal(extPing.ttl, 127);

	// DNS hosts & resolver hook.
	assert.deepEqual(tcpip.resolveDns('localhost', 'A').addresses, ['127.0.0.1']);
	assert.deepEqual(tcpip.resolveDns('localhost', 'AAAA').addresses, ['::1']);
	tcpip.setDnsResolver((host, type) => (host === 'example.com' && type === 'A' ? ['93.184.216.34'] : null));
	const dnsRes = tcpip.resolveDns('example.com', 'A');
	assert.equal(dnsRes.source, 'hook');
	assert.deepEqual(dnsRes.addresses, ['93.184.216.34']);
});

test('afd.sys Winsock IOCTLs (TCP bind/listen/connect/accept/send/recv/disconnect + UDP)', () => {
	const suite = createNetworkDriverSuite();
	const { afd } = suite;

	const srv = afd.createEndpoint('tcp', 1000);
	assert.equal(
		afd.deviceIoControl(AfdIoctl.IOCTL_AFD_BIND, srv, { address: '127.0.0.1', port: 8080 }).status,
		NetNtStatus.STATUS_SUCCESS,
	);
	assert.equal(afd.deviceIoControl(AfdIoctl.IOCTL_AFD_LISTEN, srv).status, NetNtStatus.STATUS_SUCCESS);

	// Duplicate bind on same port fails.
	const dup = afd.createEndpoint('tcp', 1000);
	assert.equal(
		afd.deviceIoControl(AfdIoctl.IOCTL_AFD_BIND, dup, { address: '127.0.0.1', port: 8080 }).status,
		NetNtStatus.STATUS_ADDRESS_ALREADY_EXISTS,
	);
	afd.closeEndpoint(dup);

	const cli = afd.createEndpoint('tcp', 2000);
	const connRes = afd.deviceIoControl(AfdIoctl.IOCTL_AFD_CONNECT, cli, {
		address: '127.0.0.1',
		port: 8080,
	});
	assert.equal(connRes.status, NetNtStatus.STATUS_SUCCESS);

	const accRes = afd.deviceIoControl(AfdIoctl.IOCTL_AFD_ACCEPT, srv);
	assert.equal(accRes.status, NetNtStatus.STATUS_SUCCESS);
	const acceptedHandle = accRes.output.handle;

	const sendRes = afd.deviceIoControl(AfdIoctl.IOCTL_AFD_SEND, cli, { data: 'hello winsock' });
	assert.equal(sendRes.status, NetNtStatus.STATUS_SUCCESS);
	assert.equal(sendRes.information, 13);

	const recvRes = afd.deviceIoControl(AfdIoctl.IOCTL_AFD_RECV, acceptedHandle);
	assert.equal(recvRes.status, NetNtStatus.STATUS_SUCCESS);
	assert.equal(new TextDecoder().decode(recvRes.output), 'hello winsock');

	assert.equal(afd.deviceIoControl(AfdIoctl.IOCTL_AFD_DISCONNECT, cli).status, NetNtStatus.STATUS_SUCCESS);

	// UDP datagram roundtrip.
	const uSrv = afd.createEndpoint('udp', 3000);
	const uCli = afd.createEndpoint('udp', 3004);
	assert.equal(
		afd.deviceIoControl(AfdIoctl.IOCTL_AFD_BIND, uSrv, { address: '127.0.0.1', port: 5353 }).status,
		NetNtStatus.STATUS_SUCCESS,
	);
	assert.equal(
		afd.deviceIoControl(AfdIoctl.IOCTL_AFD_SEND_DATAGRAM, uCli, {
			address: '127.0.0.1',
			port: 5353,
			data: 'mdns-query',
		}).status,
		NetNtStatus.STATUS_SUCCESS,
	);
	const uRecv = afd.deviceIoControl(AfdIoctl.IOCTL_AFD_RECEIVE_DATAGRAM, uSrv);
	assert.equal(uRecv.status, NetNtStatus.STATUS_SUCCESS);
	assert.equal(new TextDecoder().decode(uRecv.output.data), 'mdns-query');
});

test('nsiproxy.sys, tdi.sys, tdx.sys, netbt.sys, http.sys, ndiswan.sys, raspppoe.sys, and Win9x VxDs', () => {
	const suite = createNetworkDriverSuite();

	// Open a TCP listener so NSIProxy reports it for netstat.
	const h = suite.afd.createEndpoint('tcp', 4444);
	suite.afd.deviceIoControl(AfdIoctl.IOCTL_AFD_BIND, h, { address: '0.0.0.0', port: 443 });
	suite.afd.deviceIoControl(AfdIoctl.IOCTL_AFD_LISTEN, h);

	const ifRows = suite.nsiproxy.NsiEnumerateObjectsAllParameters(
		NsiModuleId.NPI_MS_NDIS_MODULEID,
		'interfaces',
	);
	assert.equal(ifRows.status, NetNtStatus.STATUS_SUCCESS);
	assert.ok(ifRows.rows.length >= 2);

	const tcpRows = suite.nsiproxy.NsiEnumerateObjectsAllParameters(
		NsiModuleId.NPI_MS_TCP_MODULEID,
		'tcp-connections',
	);
	assert.equal(tcpRows.status, NetNtStatus.STATUS_SUCCESS);
	assert.ok(tcpRows.rows.some((r) => r.localPort === 443 && r.state === 'LISTEN'));

	// TDI + TDX legacy address open.
	const tdiObj = suite.tdx.openLegacyEndpoint('udp', '127.0.0.1', 0);
	assert.ok(tdiObj && tdiObj.port >= 49152);
	assert.equal(suite.tdi.TdiCloseAddress(tdiObj.id), NetNtStatus.STATUS_SUCCESS);

	// NetBT name registration & resolution.
	suite.netbt.registerName('FILESRV', 0x20, 'unique', '10.0.2.20');
	assert.equal(suite.netbt.resolveName('filesrv', 0x20)?.ipAddress, '10.0.2.20');

	// http.sys queue, prefix routing, and kernel response cache.
	assert.equal(
		suite.http.HttpCreateRequestQueue('iis-w3svc', (req) => ({
			statusCode: 200,
			reason: 'OK',
			headers: { 'Content-Type': 'text/plain' },
			body: new TextEncoder().encode(`echo:${req.url}`),
		})),
		NetNtStatus.STATUS_SUCCESS,
	);
	assert.equal(suite.http.HttpAddUrl('iis-w3svc', 'http://localhost:80/api/'), NetNtStatus.STATUS_SUCCESS);
	const httpRes = suite.http.handleRequest({ method: 'GET', url: 'http://localhost:80/api/ping' });
	assert.equal(httpRes.statusCode, 200);
	assert.equal(httpRes.headers.Server, 'Microsoft-HTTPAPI/2.0');
	assert.equal(new TextDecoder().decode(httpRes.body), 'echo:http://localhost:80/api/ping');

	suite.http.cacheResponse('http://localhost:80/api/ping', httpRes);
	const cachedRes = suite.http.handleRequest({ method: 'GET', url: 'http://localhost:80/api/ping' });
	assert.equal(cachedRes.fromCache, true);

	// RasPPPoE + NdisWan session.
	const pppoe = suite.raspppoe.dial('e1i63x64.sys', 'fiber-isp');
	assert.ok(pppoe && pppoe.state === 'SESSION');
	assert.equal(suite.ndiswan.sessions.get(pppoe.wanSessionId)?.mtu, 1492);
	assert.equal(suite.raspppoe.hangup(pppoe.pppoeSessionId), NetNtStatus.STATUS_SUCCESS);

	// Win9x VxD shims: vtdi.386, vtcp.386, vnbt.386.
	assert.equal(suite.vtdi.dispatchIrp({ majorFunction: 'DEVICE_CONTROL' }).status, NetNtStatus.STATUS_SUCCESS);
	assert.equal(suite.vtcp.dispatchIrp({ majorFunction: 'DEVICE_CONTROL' }).status, NetNtStatus.STATUS_SUCCESS);
	assert.equal(suite.vnbt.dispatchIrp({ majorFunction: 'DEVICE_CONTROL' }).status, NetNtStatus.STATUS_SUCCESS);
});
