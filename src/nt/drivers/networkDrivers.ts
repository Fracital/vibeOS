// Windows network driver stack for vibeOS LiberNT.
// Implements NIC miniports (NDIS 3.1 through 6.x and Win9x VxD), NDIS core,
// TCP/IP, AFD Winsock IOCTLs, TDI/TDX, NetBT, NSIProxy, HTTP.sys, WFP LWF,
// NdisWan, RasPPPoE, and Win9x VxD shims (vtdi.386, vtcp.386, vnbt.386).

import { NtStatus, type NtStatusCode } from '../types';

export type WindowsEra =
	| 'win31'
	| 'win95'
	| 'win98'
	| 'winme'
	| 'nt4'
	| 'win2000'
	| 'winxp'
	| 'win7'
	| 'win81'
	| 'win10'
	| 'win11';

export type NetworkDriverCategory =
	| 'nic-miniport'
	| 'ndis-core'
	| 'protocol'
	| 'winsock'
	| 'filter'
	| 'wan'
	| 'vxd';

export type NdisVersion = '3.1' | '4.0' | '5.0' | '5.1' | '6.0' | '6.30' | '6.40' | '6.80';

export interface NetworkDriverDescriptor {
	name: string;
	displayName: string;
	category: NetworkDriverCategory;
	windowsVersions: readonly WindowsEra[];
	ndisVersion: NdisVersion | null;
	deviceName: string;
	serviceName: string;
	loadOrderGroup: string;
	startType: 'boot' | 'system' | 'auto' | 'demand';
	description: string;
}

export const NdisStatus = {
	NDIS_STATUS_SUCCESS: 0x00000000,
	NDIS_STATUS_PENDING: 0x00000103,
	NDIS_STATUS_FAILURE: 0xc0000001,
	NDIS_STATUS_NOT_SUPPORTED: 0xc00000bb,
	NDIS_STATUS_INVALID_OID: 0xc0010017,
	NDIS_STATUS_INVALID_LENGTH: 0xc0010014,
	NDIS_STATUS_BUFFER_TOO_SHORT: 0xc0010016,
	NDIS_STATUS_INVALID_DATA: 0xc0010015,
	NDIS_STATUS_MEDIA_CONNECT: 0x4001000b,
	NDIS_STATUS_MEDIA_DISCONNECT: 0x4001000c,
	NDIS_STATUS_ADAPTER_NOT_READY: 0xc0010011,
	NDIS_STATUS_RESOURCES: 0xc000009a,
} as const;

export type NdisStatusCode = (typeof NdisStatus)[keyof typeof NdisStatus];

export const NetNtStatus = {
	...NtStatus,
	STATUS_INVALID_DEVICE_REQUEST: 0xc0000010,
	STATUS_BUFFER_TOO_SMALL: 0xc0000023,
	STATUS_NOT_SUPPORTED: 0xc00000bb,
	STATUS_CONNECTION_REFUSED: 0xc0000236,
	STATUS_CONNECTION_RESET: 0xc000020d,
	STATUS_CONNECTION_DISCONNECTED: 0xc000020c,
	STATUS_ADDRESS_ALREADY_EXISTS: 0xc000020a,
	STATUS_NETWORK_UNREACHABLE: 0xc000023c,
	STATUS_HOST_UNREACHABLE: 0xc000023d,
	STATUS_PORT_UNREACHABLE: 0xc000023f,
	STATUS_REQUEST_ABORTED: 0xc0000240,
	STATUS_INVALID_ADDRESS: 0xc0000141,
	STATUS_DEVICE_NOT_READY: 0xc00000a3,
} as const;

export type NetNtStatusCode = (typeof NetNtStatus)[keyof typeof NetNtStatus] | NtStatusCode;

export const NdisOid = {
	OID_GEN_SUPPORTED_LIST: 0x00010101,
	OID_GEN_HARDWARE_STATUS: 0x00010102,
	OID_GEN_MEDIA_SUPPORTED: 0x00010103,
	OID_GEN_MEDIA_IN_USE: 0x00010104,
	OID_GEN_MAXIMUM_LOOKAHEAD: 0x00010105,
	OID_GEN_MAXIMUM_FRAME_SIZE: 0x00010106,
	OID_GEN_LINK_SPEED: 0x00010107,
	OID_GEN_TRANSMIT_BUFFER_SPACE: 0x00010108,
	OID_GEN_RECEIVE_BUFFER_SPACE: 0x00010109,
	OID_GEN_VENDOR_ID: 0x0001010c,
	OID_GEN_VENDOR_DESCRIPTION: 0x0001010d,
	OID_GEN_CURRENT_PACKET_FILTER: 0x0001010e,
	OID_GEN_MAXIMUM_TOTAL_SIZE: 0x00010111,
	OID_GEN_MEDIA_CONNECT_STATUS: 0x00010114,
	OID_GEN_XMIT_OK: 0x00020101,
	OID_GEN_RCV_OK: 0x00020102,
	OID_GEN_XMIT_ERROR: 0x00020103,
	OID_GEN_RCV_ERROR: 0x00020104,
	OID_GEN_RCV_NO_BUFFER: 0x00020105,
	OID_GEN_STATISTICS: 0x00020106,
	OID_802_3_PERMANENT_ADDRESS: 0x01010101,
	OID_802_3_CURRENT_ADDRESS: 0x01010102,
	OID_802_3_MULTICAST_LIST: 0x01010103,
	OID_802_3_MAXIMUM_LIST_SIZE: 0x01010104,
} as const;

export type NdisOidCode = (typeof NdisOid)[keyof typeof NdisOid];

export const NdisHardwareStatus = {
	NdisHardwareStatusReady: 0,
	NdisHardwareStatusInitializing: 1,
	NdisHardwareStatusReset: 2,
	NdisHardwareStatusClosing: 3,
	NdisHardwareStatusNotReady: 4,
} as const;

export const NdisMediaState = {
	NdisMediaStateConnected: 0,
	NdisMediaStateDisconnected: 1,
} as const;

export const NdisMedium = {
	NdisMedium802_3: 0,
	NdisMediumWan: 3,
	NdisMediumWirelessWan: 15,
} as const;

export const NdisPacketFilter = {
	NDIS_PACKET_TYPE_DIRECTED: 0x00000001,
	NDIS_PACKET_TYPE_MULTICAST: 0x00000002,
	NDIS_PACKET_TYPE_ALL_MULTICAST: 0x00000004,
	NDIS_PACKET_TYPE_BROADCAST: 0x00000008,
	NDIS_PACKET_TYPE_PROMISCUOUS: 0x00000020,
} as const;

export const EtherType = {
	IPV4: 0x0800,
	ARP: 0x0806,
	IPV6: 0x86dd,
	PPPOE_DISCOVERY: 0x8863,
	PPPOE_SESSION: 0x8864,
} as const;

export const AfdIoctl = {
	IOCTL_AFD_BIND: 0x00012003,
	IOCTL_AFD_CONNECT: 0x00012007,
	IOCTL_AFD_START_LISTEN: 0x0001200b,
	IOCTL_AFD_LISTEN: 0x0001200b,
	IOCTL_AFD_WAIT_FOR_LISTEN: 0x0001200c,
	IOCTL_AFD_ACCEPT: 0x00012010,
	IOCTL_AFD_RECEIVE: 0x00012017,
	IOCTL_AFD_RECV: 0x00012017,
	IOCTL_AFD_RECEIVE_DATAGRAM: 0x0001201b,
	IOCTL_AFD_SEND: 0x0001201f,
	IOCTL_AFD_SEND_DATAGRAM: 0x00012023,
	IOCTL_AFD_POLL: 0x00012024,
	IOCTL_AFD_PARTIAL_DISCONNECT: 0x0001202b,
	IOCTL_AFD_DISCONNECT: 0x0001202b,
	IOCTL_AFD_GET_ADDRESS: 0x0001202f,
	IOCTL_AFD_SET_CONTEXT: 0x00012047,
} as const;

export type AfdIoctlCode = (typeof AfdIoctl)[keyof typeof AfdIoctl];

export const NsiModuleId = {
	NPI_MS_NDIS_MODULEID: 'eb004a11-9b1a-11d4-9123-0050047759bc',
	NPI_MS_IPV4_MODULEID: 'eb004a00-9b1a-11d4-9123-0050047759bc',
	NPI_MS_IPV6_MODULEID: 'eb004a01-9b1a-11d4-9123-0050047759bc',
	NPI_MS_TCP_MODULEID: 'eb004a03-9b1a-11d4-9123-0050047759bc',
	NPI_MS_UDP_MODULEID: 'eb004a02-9b1a-11d4-9123-0050047759bc',
} as const;

export type NsiModuleIdValue = (typeof NsiModuleId)[keyof typeof NsiModuleId];

export type LinkSpeedLabel = '10M' | '100M' | '1G' | '10G';

export const LINK_SPEED_BPS: Record<LinkSpeedLabel, number> = {
	'10M': 10_000_000,
	'100M': 100_000_000,
	'1G': 1_000_000_000,
	'10G': 10_000_000_000,
};

export interface NetBufferList {
	id: number;
	dstMac: Uint8Array;
	srcMac: Uint8Array;
	etherType: number;
	payload: Uint8Array;
	rawFrame: Uint8Array;
	timestampMs: number;
	status: NdisStatusCode;
	metadata?: Record<string, unknown>;
}

export interface NetworkIrp {
	majorFunction: 'CREATE' | 'CLOSE' | 'READ' | 'WRITE' | 'DEVICE_CONTROL';
	ioctl?: number;
	handle?: number;
	input?: unknown;
}

export interface NetworkIrpResult {
	status: NetNtStatusCode;
	information: number;
	output?: unknown;
}

export interface NetworkDriverInstance {
	readonly descriptor: NetworkDriverDescriptor;
	loaded: boolean;
	load(): NetNtStatusCode;
	unload(): NetNtStatusCode;
	dispatchIrp(irp: NetworkIrp): NetworkIrpResult;
}

// ---------------------------------------------------------------------------
// Ethernet & IP helper utilities
// ---------------------------------------------------------------------------

export function parseMacAddress(mac: string): Uint8Array {
	const clean = mac.replace(/[:-]/g, '');
	if (clean.length !== 12 || !/^[0-9a-fA-F]{12}$/.test(clean)) {
		throw new Error(`Invalid MAC address: ${mac}`);
	}
	const out = new Uint8Array(6);
	for (let i = 0; i < 6; i++) {
		out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

export function formatMacAddress(mac: Uint8Array): string {
	return Array.from(mac)
		.map((b) => b.toString(16).padStart(2, '0').toUpperCase())
		.join('-');
}

export function macEquals(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== 6 || b.length !== 6) return false;
	for (let i = 0; i < 6; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

export function isBroadcastMac(mac: Uint8Array): boolean {
	return (
		mac.length === 6 &&
		mac[0] === 0xff &&
		mac[1] === 0xff &&
		mac[2] === 0xff &&
		mac[3] === 0xff &&
		mac[4] === 0xff &&
		mac[5] === 0xff
	);
}

export function isMulticastMac(mac: Uint8Array): boolean {
	return mac.length === 6 && (mac[0] & 0x01) !== 0 && !isBroadcastMac(mac);
}

let nextNblId = 1;

export function buildEthernetFrame(
	dstMac: Uint8Array,
	srcMac: Uint8Array,
	etherType: number,
	payload: Uint8Array,
	metadata?: Record<string, unknown>,
): NetBufferList {
	const rawFrame = new Uint8Array(14 + payload.length);
	rawFrame.set(dstMac.subarray(0, 6), 0);
	rawFrame.set(srcMac.subarray(0, 6), 6);
	rawFrame[12] = (etherType >>> 8) & 0xff;
	rawFrame[13] = etherType & 0xff;
	rawFrame.set(payload, 14);
	return {
		id: nextNblId++,
		dstMac: new Uint8Array(dstMac.subarray(0, 6)),
		srcMac: new Uint8Array(srcMac.subarray(0, 6)),
		etherType: etherType & 0xffff,
		payload: new Uint8Array(payload),
		rawFrame,
		timestampMs: Date.now(),
		status: NdisStatus.NDIS_STATUS_SUCCESS,
		metadata,
	};
}

export function parseEthernetFrame(rawFrame: Uint8Array): NetBufferList | null {
	if (rawFrame.length < 14) return null;
	const dstMac = rawFrame.slice(0, 6);
	const srcMac = rawFrame.slice(6, 12);
	const etherType = (rawFrame[12] << 8) | rawFrame[13];
	const payload = rawFrame.slice(14);
	return {
		id: nextNblId++,
		dstMac,
		srcMac,
		etherType,
		payload,
		rawFrame: new Uint8Array(rawFrame),
		timestampMs: Date.now(),
		status: NdisStatus.NDIS_STATUS_SUCCESS,
	};
}

export function ipv4ToUint32(ip: string): number | null {
	const parts = ip.split('.');
	if (parts.length !== 4) return null;
	let value = 0;
	for (const part of parts) {
		if (!/^\d+$/.test(part)) return null;
		const octet = Number(part);
		if (octet < 0 || octet > 255) return null;
		value = ((value << 8) | octet) >>> 0;
	}
	return value;
}

export function uint32ToIpv4(value: number): string {
	const v = value >>> 0;
	return `${(v >>> 24) & 0xff}.${(v >>> 16) & 0xff}.${(v >>> 8) & 0xff}.${v & 0xff}`;
}

export function prefixToNetmask(prefixLength: number): string {
	if (prefixLength <= 0) return '0.0.0.0';
	if (prefixLength >= 32) return '255.255.255.255';
	const mask = (0xffffffff << (32 - prefixLength)) >>> 0;
	return uint32ToIpv4(mask);
}

export function ipv4MatchesCidr(ip: string, cidrDest: string, prefixLength: number): boolean {
	const ipNum = ipv4ToUint32(ip);
	const destNum = ipv4ToUint32(cidrDest);
	if (ipNum === null || destNum === null) return false;
	if (prefixLength <= 0) return true;
	const mask = prefixLength >= 32 ? 0xffffffff : (0xffffffff << (32 - prefixLength)) >>> 0;
	return (ipNum & mask) >>> 0 === (destNum & mask) >>> 0;
}

// ---------------------------------------------------------------------------
// Driver catalog (all 23 Windows network drivers)
// ---------------------------------------------------------------------------

export const NETWORK_DRIVERS: readonly NetworkDriverDescriptor[] = [
	// NIC Miniport Drivers
	{
		name: 'ne2000.sys',
		displayName: 'Novell NE2000 Compatible Ethernet Miniport',
		category: 'nic-miniport',
		windowsVersions: ['nt4', 'win2000', 'winxp'],
		ndisVersion: '5.1',
		deviceName: '\\Device\\NE2000',
		serviceName: 'NE2000',
		loadOrderGroup: 'NDIS',
		startType: 'demand',
		description: 'DP8390 / NE2000 ISA/PCI 10 Mbps Ethernet NDIS miniport driver.',
	},
	{
		name: 'e1000.sys',
		displayName: 'Intel PRO/1000 MT Network Connection (82540EM)',
		category: 'nic-miniport',
		windowsVersions: ['win2000', 'winxp'],
		ndisVersion: '5.1',
		deviceName: '\\Device\\E1000',
		serviceName: 'E1000',
		loadOrderGroup: 'NDIS',
		startType: 'demand',
		description: 'Intel 82540EM / PRO/1000 1 Gbps Gigabit Ethernet NDIS 5.1 miniport.',
	},
	{
		name: 'e1i63x64.sys',
		displayName: 'Intel Ethernet Connection I217/I219 (NDIS 6.30 x64)',
		category: 'nic-miniport',
		windowsVersions: ['win7', 'win81', 'win10', 'win11'],
		ndisVersion: '6.30',
		deviceName: '\\Device\\e1iexpress',
		serviceName: 'e1iexpress',
		loadOrderGroup: 'NDIS',
		startType: 'demand',
		description: 'Intel Gigabit PCIe Ethernet NDIS 6.30 64-bit miniport driver.',
	},
	{
		name: 'rtl8139.sys',
		displayName: 'Realtek RTL8139 Family PCI Fast Ethernet NIC',
		category: 'nic-miniport',
		windowsVersions: ['win98', 'winme', 'win2000', 'winxp'],
		ndisVersion: '5.1',
		deviceName: '\\Device\\RTL8139',
		serviceName: 'RTL8139',
		loadOrderGroup: 'NDIS',
		startType: 'demand',
		description: 'Realtek RTL8139 100 Mbps Fast Ethernet NDIS 5.1 miniport driver.',
	},
	{
		name: 'rt640x64.sys',
		displayName: 'Realtek PCIe GbE Family Controller (NDIS 6.40 x64)',
		category: 'nic-miniport',
		windowsVersions: ['win81', 'win10', 'win11'],
		ndisVersion: '6.40',
		deviceName: '\\Device\\rt640x64',
		serviceName: 'rt640x64',
		loadOrderGroup: 'NDIS',
		startType: 'demand',
		description: 'Realtek RTL8168/RTL8111 1 Gbps PCIe NDIS 6.40 x64 miniport.',
	},
	{
		name: 'netvsc.sys',
		displayName: 'Microsoft Hyper-V Network Adapter (NetVSC)',
		category: 'nic-miniport',
		windowsVersions: ['win7', 'win81', 'win10', 'win11'],
		ndisVersion: '6.80',
		deviceName: '\\Device\\NetVSC',
		serviceName: 'netvsc',
		loadOrderGroup: 'NDIS',
		startType: 'demand',
		description: 'Hyper-V VMBus synthetic 10 Gbps network miniport driver.',
	},
	{
		name: 'virtio_net.sys',
		displayName: 'Red Hat VirtIO Ethernet Adapter (NetKVM)',
		category: 'nic-miniport',
		windowsVersions: ['win7', 'win81', 'win10', 'win11'],
		ndisVersion: '6.40',
		deviceName: '\\Device\\VirtioNet',
		serviceName: 'netkvm',
		loadOrderGroup: 'NDIS',
		startType: 'demand',
		description: 'VirtIO paravirtualized 10 Gbps Ethernet NDIS 6.x miniport driver.',
	},
	{
		name: 'pcntpci5.sys',
		displayName: 'AMD PCNET Family PCI Ethernet Adapter',
		category: 'nic-miniport',
		windowsVersions: ['nt4', 'win2000', 'winxp'],
		ndisVersion: '5.1',
		deviceName: '\\Device\\PCNTPCI5',
		serviceName: 'PCNTPCI5',
		loadOrderGroup: 'NDIS',
		startType: 'demand',
		description: 'AMD Am79C970A PCnet-PCI II 100 Mbps Ethernet miniport driver.',
	},
	{
		name: 'ne2000.vxd',
		displayName: 'Novell NE2000 Compatible Virtual Device Driver (VxD)',
		category: 'vxd',
		windowsVersions: ['win31', 'win95', 'win98', 'winme'],
		ndisVersion: '3.1',
		deviceName: '\\Device\\NE2000VxD',
		serviceName: 'NE2000VXD',
		loadOrderGroup: 'NDIS',
		startType: 'system',
		description: 'Windows 3.1/95/98/ME protected-mode VxD NE2000 10 Mbps NIC driver.',
	},
	// NDIS & Core Protocol Drivers
	{
		name: 'ndis.sys',
		displayName: 'NDIS System Driver',
		category: 'ndis-core',
		windowsVersions: ['nt4', 'win2000', 'winxp', 'win7', 'win81', 'win10', 'win11'],
		ndisVersion: '6.80',
		deviceName: '\\Device\\NDIS',
		serviceName: 'NDIS',
		loadOrderGroup: 'NDIS Wrapper',
		startType: 'boot',
		description: 'Network Driver Interface Specification wrapper (NDIS 3.1/4.0/5.1/6.x).',
	},
	{
		name: 'tcpip.sys',
		displayName: 'TCP/IP Protocol Driver',
		category: 'protocol',
		windowsVersions: ['nt4', 'win2000', 'winxp', 'win7', 'win81', 'win10', 'win11'],
		ndisVersion: '6.80',
		deviceName: '\\Device\\Tcp',
		serviceName: 'Tcpip',
		loadOrderGroup: 'PNP_TDI',
		startType: 'boot',
		description: 'IPv4/IPv6, ARP, ICMP, routing, DHCP lease, TCP/UDP stack and DNS hook.',
	},
	{
		name: 'afd.sys',
		displayName: 'Ancillary Function Driver for Winsock',
		category: 'winsock',
		windowsVersions: ['nt4', 'win2000', 'winxp', 'win7', 'win81', 'win10', 'win11'],
		ndisVersion: null,
		deviceName: '\\Device\\Afd',
		serviceName: 'AFD',
		loadOrderGroup: 'TDI',
		startType: 'system',
		description: 'Kernel-mode Winsock IRP/IOCTL provider (bind, connect, listen, accept, send, recv).',
	},
	{
		name: 'tdi.sys',
		displayName: 'TDI Support Driver',
		category: 'protocol',
		windowsVersions: ['nt4', 'win2000', 'winxp', 'win7'],
		ndisVersion: null,
		deviceName: '\\Device\\Tdi',
		serviceName: 'TDI',
		loadOrderGroup: 'PNP_TDI',
		startType: 'system',
		description: 'Legacy Transport Driver Interface helper library.',
	},
	{
		name: 'tdx.sys',
		displayName: 'NetIO Legacy TDI Support Driver',
		category: 'protocol',
		windowsVersions: ['win7', 'win81', 'win10', 'win11'],
		ndisVersion: null,
		deviceName: '\\Device\\Tdx',
		serviceName: 'tdx',
		loadOrderGroup: 'PNP_TDI',
		startType: 'system',
		description: 'Translates legacy TDI requests to NetIO / tcpip.sys.',
	},
	{
		name: 'netbt.sys',
		displayName: 'NetBIOS over TCP/IP Driver',
		category: 'protocol',
		windowsVersions: ['nt4', 'win2000', 'winxp', 'win7', 'win81', 'win10', 'win11'],
		ndisVersion: null,
		deviceName: '\\Device\\NetBT_Tcpip',
		serviceName: 'NetBT',
		loadOrderGroup: 'PNP_TDI',
		startType: 'system',
		description: 'RFC 1001/1002 NetBIOS name registration, resolution, session and datagram service.',
	},
	{
		name: 'nsiproxy.sys',
		displayName: 'NSI Proxy Service Driver',
		category: 'protocol',
		windowsVersions: ['win7', 'win81', 'win10', 'win11'],
		ndisVersion: null,
		deviceName: '\\Device\\Nsi',
		serviceName: 'nsiproxy',
		loadOrderGroup: 'Network',
		startType: 'system',
		description: 'Network Store Interface proxy for ipconfig, netstat, and Task Manager queries.',
	},
	{
		name: 'http.sys',
		displayName: 'HTTP Service Kernel Driver',
		category: 'protocol',
		windowsVersions: ['winxp', 'win7', 'win81', 'win10', 'win11'],
		ndisVersion: null,
		deviceName: '\\Device\\Http',
		serviceName: 'HTTP',
		loadOrderGroup: 'Network',
		startType: 'demand',
		description: 'Kernel-mode HTTP/1.1 listener, URL prefix router, and response cache.',
	},
	{
		name: 'wfplwfs.sys',
		displayName: 'Microsoft Windows Filtering Platform NDIS 6.x LWF',
		category: 'filter',
		windowsVersions: ['win7', 'win81', 'win10', 'win11'],
		ndisVersion: '6.80',
		deviceName: '\\Device\\WfpLwfs',
		serviceName: 'WfpLwf',
		loadOrderGroup: 'NDIS',
		startType: 'system',
		description: 'NDIS 6.x lightweight packet filter implementing WFP firewall callouts.',
	},
	{
		name: 'ndiswan.sys',
		displayName: 'Remote Access NDIS WAN Driver',
		category: 'wan',
		windowsVersions: ['nt4', 'win2000', 'winxp', 'win7', 'win81', 'win10', 'win11'],
		ndisVersion: '6.0',
		deviceName: '\\Device\\NdisWan',
		serviceName: 'NdisWan',
		loadOrderGroup: 'NDIS',
		startType: 'demand',
		description: 'PPP/WAN framing and CoNDIS link manager for dial-up, VPN, and PPPoE.',
	},
	{
		name: 'raspppoe.sys',
		displayName: 'Remote Access PPPOE Driver',
		category: 'wan',
		windowsVersions: ['winxp', 'win7', 'win81', 'win10', 'win11'],
		ndisVersion: '6.0',
		deviceName: '\\Device\\RasPppoe',
		serviceName: 'RasPppoe',
		loadOrderGroup: 'NDIS',
		startType: 'demand',
		description: 'RFC 2516 PPP over Ethernet discovery and session encapsulation driver.',
	},
	{
		name: 'vtdi.386',
		displayName: 'Windows 9x Virtual Transport Driver Interface (VxD)',
		category: 'vxd',
		windowsVersions: ['win31', 'win95', 'win98', 'winme'],
		ndisVersion: '3.1',
		deviceName: '\\Device\\VTDI',
		serviceName: 'VTDI',
		loadOrderGroup: 'NDIS',
		startType: 'system',
		description: 'Windows 3.1/95/98/ME VxD TDI provider shim.',
	},
	{
		name: 'vtcp.386',
		displayName: 'Windows 9x Virtual TCP/IP Driver (VxD)',
		category: 'vxd',
		windowsVersions: ['win31', 'win95', 'win98', 'winme'],
		ndisVersion: '3.1',
		deviceName: '\\Device\\VTCP',
		serviceName: 'VTCP',
		loadOrderGroup: 'NDIS',
		startType: 'system',
		description: 'Windows 3.1/95/98/ME VxD TCP/IP protocol shim.',
	},
	{
		name: 'vnbt.386',
		displayName: 'Windows 9x Virtual NetBIOS over TCP/IP Driver (VxD)',
		category: 'vxd',
		windowsVersions: ['win31', 'win95', 'win98', 'winme'],
		ndisVersion: '3.1',
		deviceName: '\\Device\\VNBT',
		serviceName: 'VNBT',
		loadOrderGroup: 'NDIS',
		startType: 'system',
		description: 'Windows 3.1/95/98/ME VxD NetBIOS over TCP/IP shim.',
	},
];

// ---------------------------------------------------------------------------
// NIC Miniport Driver implementation
// ---------------------------------------------------------------------------

export interface NicMiniportConfig {
	descriptor: NetworkDriverDescriptor;
	macAddress: string;
	speed: LinkSpeedLabel;
	pciVendorId: number;
	pciDeviceId: number;
	vendorDescription: string;
	mtu?: number;
	maxQueueDepth?: number;
	linkUp?: boolean;
}

export interface NicStatistics {
	xmitOk: number;
	rcvOk: number;
	xmitError: number;
	rcvError: number;
	rcvNoBuffer: number;
	txBytes: number;
	rxBytes: number;
}

export interface OidRequestResult {
	status: NdisStatusCode;
	value?: unknown;
}

export type RxIndicationCallback = (miniportName: string, nbls: NetBufferList[]) => void;

export class NicMiniportDriver implements NetworkDriverInstance {
	readonly descriptor: NetworkDriverDescriptor;
	readonly pciVendorId: number;
	readonly pciDeviceId: number;
	readonly vendorDescription: string;
	readonly mtu: number;
	readonly maxQueueDepth: number;

	loaded = false;
	hardwareStatus: number = NdisHardwareStatus.NdisHardwareStatusNotReady;
	mediaConnectStatus: number = NdisMediaState.NdisMediaStateDisconnected;
	speedLabel: LinkSpeedLabel;
	linkSpeedBps: number;
	packetFilter: number =
		NdisPacketFilter.NDIS_PACKET_TYPE_DIRECTED |
		NdisPacketFilter.NDIS_PACKET_TYPE_BROADCAST |
		NdisPacketFilter.NDIS_PACKET_TYPE_MULTICAST;

	readonly permanentMac: Uint8Array;
	currentMac: Uint8Array;
	multicastList: Uint8Array[] = [];
	readonly txQueue: NetBufferList[] = [];
	readonly rxQueue: NetBufferList[] = [];
	readonly stats: NicStatistics = {
		xmitOk: 0,
		rcvOk: 0,
		xmitError: 0,
		rcvError: 0,
		rcvNoBuffer: 0,
		txBytes: 0,
		rxBytes: 0,
	};

	private readonly rxCallbacks = new Set<RxIndicationCallback>();
	private ndisHost: NdisCoreDriver | null = null;
	private txWireHandler: ((frame: NetBufferList) => void) | null = null;

	constructor(config: NicMiniportConfig) {
		this.descriptor = config.descriptor;
		this.pciVendorId = config.pciVendorId;
		this.pciDeviceId = config.pciDeviceId;
		this.vendorDescription = config.vendorDescription;
		this.mtu = config.mtu ?? 1500;
		this.maxQueueDepth = config.maxQueueDepth ?? 256;
		this.speedLabel = config.speed;
		this.linkSpeedBps = LINK_SPEED_BPS[config.speed];
		this.permanentMac = parseMacAddress(config.macAddress);
		this.currentMac = new Uint8Array(this.permanentMac);
		if (config.linkUp ?? true) {
			this.mediaConnectStatus = NdisMediaState.NdisMediaStateConnected;
		}
	}

	attachNdis(ndis: NdisCoreDriver): void {
		this.ndisHost = ndis;
	}

	setTxWireHandler(handler: ((frame: NetBufferList) => void) | null): void {
		this.txWireHandler = handler;
	}

	onReceive(cb: RxIndicationCallback): () => void {
		this.rxCallbacks.add(cb);
		return () => {
			this.rxCallbacks.delete(cb);
		};
	}

	load(): NetNtStatusCode {
		this.loaded = true;
		this.hardwareStatus = NdisHardwareStatus.NdisHardwareStatusReady;
		if (this.ndisHost) {
			this.ndisHost.NdisRegisterMiniportDriver(this);
		}
		return NetNtStatus.STATUS_SUCCESS;
	}

	unload(): NetNtStatusCode {
		this.hardwareStatus = NdisHardwareStatus.NdisHardwareStatusClosing;
		if (this.ndisHost) {
			this.ndisHost.NdisDeregisterMiniportDriver(this.descriptor.name);
		}
		this.loaded = false;
		this.hardwareStatus = NdisHardwareStatus.NdisHardwareStatusNotReady;
		return NetNtStatus.STATUS_SUCCESS;
	}

	setLinkState(connected: boolean, speed?: LinkSpeedLabel): void {
		this.mediaConnectStatus = connected
			? NdisMediaState.NdisMediaStateConnected
			: NdisMediaState.NdisMediaStateDisconnected;
		if (speed) {
			this.speedLabel = speed;
			this.linkSpeedBps = LINK_SPEED_BPS[speed];
		}
		if (this.ndisHost) {
			this.ndisHost.notifyLinkStatus(
				this.descriptor.name,
				connected ? NdisStatus.NDIS_STATUS_MEDIA_CONNECT : NdisStatus.NDIS_STATUS_MEDIA_DISCONNECT,
			);
		}
	}

	sendNetBufferLists(nbls: NetBufferList[]): NdisStatusCode {
		if (!this.loaded || this.hardwareStatus !== NdisHardwareStatus.NdisHardwareStatusReady) {
			this.stats.xmitError += nbls.length;
			return NdisStatus.NDIS_STATUS_ADAPTER_NOT_READY;
		}
		if (this.mediaConnectStatus !== NdisMediaState.NdisMediaStateConnected) {
			this.stats.xmitError += nbls.length;
			return NdisStatus.NDIS_STATUS_MEDIA_DISCONNECT;
		}
		for (const nbl of nbls) {
			if (nbl.payload.length > this.mtu) {
				this.stats.xmitError++;
				nbl.status = NdisStatus.NDIS_STATUS_INVALID_LENGTH;
				continue;
			}
			if (this.txQueue.length >= this.maxQueueDepth) {
				this.txQueue.shift();
			}
			this.txQueue.push(nbl);
			this.stats.xmitOk++;
			this.stats.txBytes += nbl.rawFrame.length;
			nbl.status = NdisStatus.NDIS_STATUS_SUCCESS;
			if (this.txWireHandler) {
				this.txWireHandler(nbl);
			}
		}
		return NdisStatus.NDIS_STATUS_SUCCESS;
	}

	private acceptsFrame(frame: NetBufferList): boolean {
		if ((this.packetFilter & NdisPacketFilter.NDIS_PACKET_TYPE_PROMISCUOUS) !== 0) {
			return true;
		}
		if (isBroadcastMac(frame.dstMac)) {
			return (this.packetFilter & NdisPacketFilter.NDIS_PACKET_TYPE_BROADCAST) !== 0;
		}
		if (isMulticastMac(frame.dstMac)) {
			if ((this.packetFilter & NdisPacketFilter.NDIS_PACKET_TYPE_ALL_MULTICAST) !== 0) {
				return true;
			}
			if ((this.packetFilter & NdisPacketFilter.NDIS_PACKET_TYPE_MULTICAST) !== 0) {
				return (
					this.multicastList.length === 0 ||
					this.multicastList.some((m) => macEquals(m, frame.dstMac))
				);
			}
			return false;
		}
		if ((this.packetFilter & NdisPacketFilter.NDIS_PACKET_TYPE_DIRECTED) !== 0) {
			return macEquals(frame.dstMac, this.currentMac);
		}
		return false;
	}

	injectRxFrame(frame: NetBufferList): NdisStatusCode {
		if (!this.loaded || this.hardwareStatus !== NdisHardwareStatus.NdisHardwareStatusReady) {
			this.stats.rcvError++;
			return NdisStatus.NDIS_STATUS_ADAPTER_NOT_READY;
		}
		if (this.mediaConnectStatus !== NdisMediaState.NdisMediaStateConnected) {
			this.stats.rcvError++;
			return NdisStatus.NDIS_STATUS_MEDIA_DISCONNECT;
		}
		if (!this.acceptsFrame(frame)) {
			return NdisStatus.NDIS_STATUS_SUCCESS;
		}
		if (this.rxQueue.length >= this.maxQueueDepth) {
			this.stats.rcvNoBuffer++;
			return NdisStatus.NDIS_STATUS_RESOURCES;
		}
		this.rxQueue.push(frame);
		this.stats.rcvOk++;
		this.stats.rxBytes += frame.rawFrame.length;
		for (const cb of this.rxCallbacks) {
			cb(this.descriptor.name, [frame]);
		}
		if (this.ndisHost) {
			this.ndisHost.NdisMIndicateReceiveNetBufferLists(this.descriptor.name, [frame]);
		}
		return NdisStatus.NDIS_STATUS_SUCCESS;
	}

	queryOid(oid: number): OidRequestResult {
		switch (oid) {
			case NdisOid.OID_GEN_SUPPORTED_LIST:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: Object.values(NdisOid) };
			case NdisOid.OID_GEN_HARDWARE_STATUS:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: this.hardwareStatus };
			case NdisOid.OID_GEN_MEDIA_SUPPORTED:
			case NdisOid.OID_GEN_MEDIA_IN_USE:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: [NdisMedium.NdisMedium802_3] };
			case NdisOid.OID_GEN_MAXIMUM_LOOKAHEAD:
			case NdisOid.OID_GEN_MAXIMUM_FRAME_SIZE:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: this.mtu };
			case NdisOid.OID_GEN_MAXIMUM_TOTAL_SIZE:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: this.mtu + 14 };
			case NdisOid.OID_GEN_LINK_SPEED:
				// NDIS reports OID_GEN_LINK_SPEED in units of 100 bps.
				return {
					status: NdisStatus.NDIS_STATUS_SUCCESS,
					value: Math.floor(this.linkSpeedBps / 100),
				};
			case NdisOid.OID_GEN_TRANSMIT_BUFFER_SPACE:
			case NdisOid.OID_GEN_RECEIVE_BUFFER_SPACE:
				return {
					status: NdisStatus.NDIS_STATUS_SUCCESS,
					value: this.maxQueueDepth * (this.mtu + 14),
				};
			case NdisOid.OID_GEN_VENDOR_ID:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: this.pciVendorId };
			case NdisOid.OID_GEN_VENDOR_DESCRIPTION:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: this.vendorDescription };
			case NdisOid.OID_GEN_CURRENT_PACKET_FILTER:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: this.packetFilter };
			case NdisOid.OID_GEN_MEDIA_CONNECT_STATUS:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: this.mediaConnectStatus };
			case NdisOid.OID_GEN_XMIT_OK:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: this.stats.xmitOk };
			case NdisOid.OID_GEN_RCV_OK:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: this.stats.rcvOk };
			case NdisOid.OID_GEN_XMIT_ERROR:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: this.stats.xmitError };
			case NdisOid.OID_GEN_RCV_ERROR:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: this.stats.rcvError };
			case NdisOid.OID_GEN_RCV_NO_BUFFER:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: this.stats.rcvNoBuffer };
			case NdisOid.OID_GEN_STATISTICS:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: { ...this.stats } };
			case NdisOid.OID_802_3_PERMANENT_ADDRESS:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: new Uint8Array(this.permanentMac) };
			case NdisOid.OID_802_3_CURRENT_ADDRESS:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: new Uint8Array(this.currentMac) };
			case NdisOid.OID_802_3_MULTICAST_LIST:
				return {
					status: NdisStatus.NDIS_STATUS_SUCCESS,
					value: this.multicastList.map((m) => new Uint8Array(m)),
				};
			case NdisOid.OID_802_3_MAXIMUM_LIST_SIZE:
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: 32 };
			default:
				return { status: NdisStatus.NDIS_STATUS_INVALID_OID };
		}
	}

	setOid(oid: number, value: unknown): OidRequestResult {
		switch (oid) {
			case NdisOid.OID_GEN_CURRENT_PACKET_FILTER: {
				if (typeof value !== 'number' || value < 0) {
					return { status: NdisStatus.NDIS_STATUS_INVALID_DATA };
				}
				this.packetFilter = value >>> 0;
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: this.packetFilter };
			}
			case NdisOid.OID_802_3_CURRENT_ADDRESS: {
				if (value instanceof Uint8Array && value.length === 6) {
					this.currentMac = new Uint8Array(value);
					return { status: NdisStatus.NDIS_STATUS_SUCCESS, value: new Uint8Array(this.currentMac) };
				}
				if (typeof value === 'string') {
					try {
						this.currentMac = parseMacAddress(value);
						return {
							status: NdisStatus.NDIS_STATUS_SUCCESS,
							value: new Uint8Array(this.currentMac),
						};
					} catch {
						return { status: NdisStatus.NDIS_STATUS_INVALID_DATA };
					}
				}
				return { status: NdisStatus.NDIS_STATUS_INVALID_LENGTH };
			}
			case NdisOid.OID_802_3_MULTICAST_LIST: {
				if (!Array.isArray(value)) {
					return { status: NdisStatus.NDIS_STATUS_INVALID_DATA };
				}
				const next: Uint8Array[] = [];
				for (const item of value) {
					if (item instanceof Uint8Array && item.length === 6) {
						next.push(new Uint8Array(item));
					} else if (typeof item === 'string') {
						next.push(parseMacAddress(item));
					} else {
						return { status: NdisStatus.NDIS_STATUS_INVALID_DATA };
					}
				}
				this.multicastList = next;
				return { status: NdisStatus.NDIS_STATUS_SUCCESS };
			}
			default:
				return { status: NdisStatus.NDIS_STATUS_INVALID_OID };
		}
	}

	dispatchIrp(irp: NetworkIrp): NetworkIrpResult {
		if (irp.majorFunction === 'CREATE' || irp.majorFunction === 'CLOSE') {
			return { status: NetNtStatus.STATUS_SUCCESS, information: 0 };
		}
		if (irp.majorFunction === 'DEVICE_CONTROL' && typeof irp.input === 'object' && irp.input !== null) {
			const req = irp.input as { oid?: number; set?: boolean; value?: unknown };
			if (typeof req.oid === 'number') {
				const res = req.set ? this.setOid(req.oid, req.value) : this.queryOid(req.oid);
				return {
					status:
						res.status === NdisStatus.NDIS_STATUS_SUCCESS
							? NetNtStatus.STATUS_SUCCESS
							: NetNtStatus.STATUS_UNSUCCESSFUL,
					information: 0,
					output: res,
				};
			}
		}
		return { status: NetNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
	}
}

// ---------------------------------------------------------------------------
// ndis.sys: NDIS 3.1 / 4.0 / 5.1 / 6.x core wrapper
// ---------------------------------------------------------------------------

export interface NdisProtocolHandler {
	name: string;
	ndisVersion: NdisVersion;
	onReceiveNetBufferLists(miniportName: string, nbls: NetBufferList[]): void;
	onStatusIndication?(miniportName: string, status: NdisStatusCode): void;
}

export interface NdisFilterHandler {
	name: string;
	priority: number;
	filterSend(miniportName: string, nbls: NetBufferList[]): NetBufferList[];
	filterReceive(miniportName: string, nbls: NetBufferList[]): NetBufferList[];
}

export interface NdisBinding {
	bindingHandle: number;
	protocolName: string;
	miniportName: string;
	openAt: number;
}

export class NdisCoreDriver implements NetworkDriverInstance {
	readonly descriptor: NetworkDriverDescriptor;
	loaded = false;
	readonly supportedVersions: readonly NdisVersion[] = [
		'3.1',
		'4.0',
		'5.0',
		'5.1',
		'6.0',
		'6.30',
		'6.40',
		'6.80',
	];

	private readonly miniports = new Map<string, NicMiniportDriver>();
	private readonly protocols = new Map<string, NdisProtocolHandler>();
	private readonly filters: NdisFilterHandler[] = [];
	private readonly bindings = new Map<number, NdisBinding>();
	private nextBindingHandle = 1;

	constructor(descriptor: NetworkDriverDescriptor) {
		this.descriptor = descriptor;
	}

	load(): NetNtStatusCode {
		this.loaded = true;
		return NetNtStatus.STATUS_SUCCESS;
	}

	unload(): NetNtStatusCode {
		this.bindings.clear();
		this.loaded = false;
		return NetNtStatus.STATUS_SUCCESS;
	}

	NdisRegisterMiniportDriver(miniport: NicMiniportDriver): NdisStatusCode {
		this.miniports.set(miniport.descriptor.name, miniport);
		miniport.attachNdis(this);
		return NdisStatus.NDIS_STATUS_SUCCESS;
	}

	NdisDeregisterMiniportDriver(miniportName: string): NdisStatusCode {
		this.miniports.delete(miniportName);
		for (const [handle, binding] of this.bindings.entries()) {
			if (binding.miniportName === miniportName) {
				this.bindings.delete(handle);
			}
		}
		return NdisStatus.NDIS_STATUS_SUCCESS;
	}

	NdisRegisterProtocolDriver(protocol: NdisProtocolHandler): NdisStatusCode {
		this.protocols.set(protocol.name, protocol);
		return NdisStatus.NDIS_STATUS_SUCCESS;
	}

	NdisDeregisterProtocolDriver(protocolName: string): NdisStatusCode {
		this.protocols.delete(protocolName);
		for (const [handle, binding] of this.bindings.entries()) {
			if (binding.protocolName === protocolName) {
				this.bindings.delete(handle);
			}
		}
		return NdisStatus.NDIS_STATUS_SUCCESS;
	}

	NdisRegisterFilterDriver(filter: NdisFilterHandler): NdisStatusCode {
		const idx = this.filters.findIndex((f) => f.name === filter.name);
		if (idx >= 0) this.filters.splice(idx, 1);
		this.filters.push(filter);
		this.filters.sort((a, b) => a.priority - b.priority);
		return NdisStatus.NDIS_STATUS_SUCCESS;
	}

	NdisDeregisterFilterDriver(filterName: string): NdisStatusCode {
		const idx = this.filters.findIndex((f) => f.name === filterName);
		if (idx >= 0) this.filters.splice(idx, 1);
		return NdisStatus.NDIS_STATUS_SUCCESS;
	}

	NdisOpenAdapterEx(
		protocolName: string,
		miniportName: string,
	): { status: NdisStatusCode; bindingHandle: number } {
		if (!this.protocols.has(protocolName) || !this.miniports.has(miniportName)) {
			return { status: NdisStatus.NDIS_STATUS_FAILURE, bindingHandle: 0 };
		}
		for (const existing of this.bindings.values()) {
			if (existing.protocolName === protocolName && existing.miniportName === miniportName) {
				return { status: NdisStatus.NDIS_STATUS_SUCCESS, bindingHandle: existing.bindingHandle };
			}
		}
		const bindingHandle = this.nextBindingHandle++;
		this.bindings.set(bindingHandle, {
			bindingHandle,
			protocolName,
			miniportName,
			openAt: Date.now(),
		});
		return { status: NdisStatus.NDIS_STATUS_SUCCESS, bindingHandle };
	}

	NdisCloseAdapterEx(bindingHandle: number): NdisStatusCode {
		return this.bindings.delete(bindingHandle)
			? NdisStatus.NDIS_STATUS_SUCCESS
			: NdisStatus.NDIS_STATUS_FAILURE;
	}

	NdisSendNetBufferLists(bindingHandle: number, nbls: NetBufferList[]): NdisStatusCode {
		const binding = this.bindings.get(bindingHandle);
		if (!binding) return NdisStatus.NDIS_STATUS_FAILURE;
		const miniport = this.miniports.get(binding.miniportName);
		if (!miniport) return NdisStatus.NDIS_STATUS_ADAPTER_NOT_READY;

		let current = nbls;
		for (const filter of this.filters) {
			current = filter.filterSend(binding.miniportName, current);
			if (current.length === 0) return NdisStatus.NDIS_STATUS_SUCCESS;
		}
		return miniport.sendNetBufferLists(current);
	}

	NdisMIndicateReceiveNetBufferLists(miniportName: string, nbls: NetBufferList[]): void {
		let current = nbls;
		for (const filter of this.filters) {
			current = filter.filterReceive(miniportName, current);
			if (current.length === 0) return;
		}
		for (const binding of this.bindings.values()) {
			if (binding.miniportName !== miniportName) continue;
			const proto = this.protocols.get(binding.protocolName);
			if (proto) {
				proto.onReceiveNetBufferLists(miniportName, current);
			}
		}
	}

	NdisOidRequest(
		miniportName: string,
		oid: number,
		set = false,
		value?: unknown,
	): OidRequestResult {
		const miniport = this.miniports.get(miniportName);
		if (!miniport) return { status: NdisStatus.NDIS_STATUS_ADAPTER_NOT_READY };
		return set ? miniport.setOid(oid, value) : miniport.queryOid(oid);
	}

	notifyLinkStatus(miniportName: string, status: NdisStatusCode): void {
		for (const binding of this.bindings.values()) {
			if (binding.miniportName !== miniportName) continue;
			const proto = this.protocols.get(binding.protocolName);
			proto?.onStatusIndication?.(miniportName, status);
		}
	}

	listMiniports(): NicMiniportDriver[] {
		return [...this.miniports.values()];
	}

	getMiniport(name: string): NicMiniportDriver | undefined {
		return this.miniports.get(name);
	}

	listBindings(): NdisBinding[] {
		return [...this.bindings.values()];
	}

	dispatchIrp(irp: NetworkIrp): NetworkIrpResult {
		if (irp.majorFunction === 'CREATE' || irp.majorFunction === 'CLOSE') {
			return { status: NetNtStatus.STATUS_SUCCESS, information: 0 };
		}
		return {
			status: NetNtStatus.STATUS_SUCCESS,
			information: this.miniports.size,
			output: {
				miniports: [...this.miniports.keys()],
				protocols: [...this.protocols.keys()],
				filters: this.filters.map((f) => f.name),
				bindings: this.listBindings(),
			},
		};
	}
}

// ---------------------------------------------------------------------------
// wfplwfs.sys: Windows Filtering Platform NDIS 6.x Lightweight Filter
// ---------------------------------------------------------------------------

export interface WfpFirewallRule {
	id: string;
	direction: 'inbound' | 'outbound' | 'both';
	action: 'allow' | 'block';
	etherType?: number;
	protocol?: 'tcp' | 'udp' | 'icmp' | 'any';
	remoteIp?: string;
	localPort?: number;
	remotePort?: number;
	priority: number;
}

export class WfpLwfDriver implements NetworkDriverInstance {
	readonly descriptor: NetworkDriverDescriptor;
	loaded = false;
	readonly rules: WfpFirewallRule[] = [];
	inspectedTx = 0;
	inspectedRx = 0;
	droppedTx = 0;
	droppedRx = 0;
	permittedTx = 0;
	permittedRx = 0;

	private readonly ndis: NdisCoreDriver;

	constructor(descriptor: NetworkDriverDescriptor, ndis: NdisCoreDriver) {
		this.descriptor = descriptor;
		this.ndis = ndis;
	}

	load(): NetNtStatusCode {
		this.loaded = true;
		this.ndis.NdisRegisterFilterDriver({
			name: this.descriptor.name,
			priority: 100,
			filterSend: (_miniport, nbls) => this.inspectBatch('outbound', nbls),
			filterReceive: (_miniport, nbls) => this.inspectBatch('inbound', nbls),
		});
		return NetNtStatus.STATUS_SUCCESS;
	}

	unload(): NetNtStatusCode {
		this.ndis.NdisDeregisterFilterDriver(this.descriptor.name);
		this.loaded = false;
		return NetNtStatus.STATUS_SUCCESS;
	}

	addRule(rule: WfpFirewallRule): void {
		this.removeRule(rule.id);
		this.rules.push(rule);
		this.rules.sort((a, b) => a.priority - b.priority);
	}

	removeRule(id: string): boolean {
		const idx = this.rules.findIndex((r) => r.id === id);
		if (idx < 0) return false;
		this.rules.splice(idx, 1);
		return true;
	}

	private matchesRule(
		rule: WfpFirewallRule,
		direction: 'inbound' | 'outbound',
		nbl: NetBufferList,
	): boolean {
		if (rule.direction !== 'both' && rule.direction !== direction) return false;
		if (rule.etherType !== undefined && rule.etherType !== nbl.etherType) return false;
		const meta = nbl.metadata ?? {};
		if (rule.protocol && rule.protocol !== 'any' && meta.protocol !== rule.protocol) return false;
		if (rule.remoteIp && meta.remoteIp !== rule.remoteIp) return false;
		if (rule.localPort !== undefined && meta.localPort !== rule.localPort) return false;
		if (rule.remotePort !== undefined && meta.remotePort !== rule.remotePort) return false;
		return true;
	}

	private inspectBatch(direction: 'inbound' | 'outbound', nbls: NetBufferList[]): NetBufferList[] {
		const passed: NetBufferList[] = [];
		for (const nbl of nbls) {
			if (direction === 'outbound') this.inspectedTx++;
			else this.inspectedRx++;

			let blocked = false;
			for (const rule of this.rules) {
				if (this.matchesRule(rule, direction, nbl)) {
					blocked = rule.action === 'block';
					break;
				}
			}
			if (blocked) {
				if (direction === 'outbound') this.droppedTx++;
				else this.droppedRx++;
			} else {
				if (direction === 'outbound') this.permittedTx++;
				else this.permittedRx++;
				passed.push(nbl);
			}
		}
		return passed;
	}

	dispatchIrp(irp: NetworkIrp): NetworkIrpResult {
		if (irp.majorFunction === 'CREATE' || irp.majorFunction === 'CLOSE') {
			return { status: NetNtStatus.STATUS_SUCCESS, information: 0 };
		}
		return {
			status: NetNtStatus.STATUS_SUCCESS,
			information: this.rules.length,
			output: {
				rules: [...this.rules],
				inspectedTx: this.inspectedTx,
				inspectedRx: this.inspectedRx,
				droppedTx: this.droppedTx,
				droppedRx: this.droppedRx,
			},
		};
	}
}

// ---------------------------------------------------------------------------
// tcpip.sys: IPv4/IPv6 interfaces, ARP, Routing, DHCP, TCP/UDP, ICMP, DNS
// ---------------------------------------------------------------------------

export interface DhcpLeaseState {
	enabled: boolean;
	state: 'init' | 'bound' | 'renewing' | 'released';
	serverIp: string;
	leasedIp: string;
	subnetMask: string;
	gateway: string;
	dnsServers: string[];
	leaseObtainedMs: number;
	leaseExpiresMs: number;
}

export interface TcpIpInterface {
	ifIndex: number;
	luid: string;
	alias: string;
	description: string;
	miniportName: string | null;
	bindingHandle: number;
	macAddress: string;
	mtu: number;
	linkSpeedBps: number;
	operStatus: 'up' | 'down';
	ipv4Addresses: Array<{ address: string; prefixLength: number; subnetMask: string }>;
	ipv6Addresses: Array<{ address: string; prefixLength: number }>;
	defaultGateway: string | null;
	dnsServers: string[];
	dhcp: DhcpLeaseState;
}

export interface ArpEntry {
	ipAddress: string;
	macAddress: string;
	ifIndex: number;
	type: 'static' | 'dynamic';
	state: 'reachable' | 'stale' | 'incomplete';
	updatedAtMs: number;
}

export interface RouteEntry {
	family: 'ipv4' | 'ipv6';
	destination: string;
	prefixLength: number;
	netmask: string;
	nextHop: string;
	ifIndex: number;
	metric: number;
	protocol: 'local' | 'static' | 'dhcp' | 'netmgmt';
}

export type TcpState =
	| 'CLOSED'
	| 'LISTEN'
	| 'SYN_SENT'
	| 'SYN_RECEIVED'
	| 'ESTABLISHED'
	| 'FIN_WAIT_1'
	| 'FIN_WAIT_2'
	| 'CLOSE_WAIT'
	| 'CLOSING'
	| 'LAST_ACK'
	| 'TIME_WAIT';

export interface TcpSocketRecord {
	id: number;
	localAddress: string;
	localPort: number;
	remoteAddress: string;
	remotePort: number;
	state: TcpState;
	owningPid: number;
	peerId: number | null;
	backlog: number[];
	recvQueue: Uint8Array[];
	bytesSent: number;
	bytesReceived: number;
}

export interface UdpSocketRecord {
	id: number;
	localAddress: string;
	localPort: number;
	owningPid: number;
	recvQueue: Array<{ fromAddress: string; fromPort: number; data: Uint8Array }>;
	bytesSent: number;
	bytesReceived: number;
}

export interface IcmpEchoReply {
	success: boolean;
	targetIp: string;
	replyFrom: string;
	sequence: number;
	ttl: number;
	rttMs: number;
	bytes: number;
	status: NetNtStatusCode;
	error?: string;
}

export interface DnsQueryResult {
	hostname: string;
	addresses: string[];
	recordType: 'A' | 'AAAA';
	ttl: number;
	source: 'hosts' | 'hook' | 'nxdomain';
}

export type DnsResolverHook = (
	hostname: string,
	recordType: 'A' | 'AAAA',
) => string[] | null | undefined;

export class TcpIpDriver implements NetworkDriverInstance {
	readonly descriptor: NetworkDriverDescriptor;
	loaded = false;

	readonly interfaces = new Map<number, TcpIpInterface>();
	readonly arpTable = new Map<string, ArpEntry>();
	readonly routes: RouteEntry[] = [];
	readonly tcpSockets = new Map<number, TcpSocketRecord>();
	readonly udpSockets = new Map<number, UdpSocketRecord>();
	readonly hostsTable = new Map<string, { ipv4: string[]; ipv6: string[] }>();
	readonly receivedFrames: NetBufferList[] = [];

	private readonly ndis: NdisCoreDriver;
	private nextIfIndex = 1;
	private nextSocketId = 1;
	private nextEphemeralPort = 49152;
	private dnsHook: DnsResolverHook | null = null;

	constructor(descriptor: NetworkDriverDescriptor, ndis: NdisCoreDriver) {
		this.descriptor = descriptor;
		this.ndis = ndis;
		this.hostsTable.set('localhost', { ipv4: ['127.0.0.1'], ipv6: ['::1'] });
		this.hostsTable.set('vibeos', { ipv4: ['10.0.2.15'], ipv6: ['fe80::215:5dff:fe00:1'] });
	}

	load(): NetNtStatusCode {
		this.loaded = true;
		this.ndis.NdisRegisterProtocolDriver({
			name: this.descriptor.name,
			ndisVersion: '6.80',
			onReceiveNetBufferLists: (miniportName, nbls) => this.handleRxFrames(miniportName, nbls),
			onStatusIndication: (miniportName, status) => this.handleLinkStatus(miniportName, status),
		});
		if (!this.interfaces.has(1)) {
			this.createLoopbackInterface();
		}
		return NetNtStatus.STATUS_SUCCESS;
	}

	unload(): NetNtStatusCode {
		this.ndis.NdisDeregisterProtocolDriver(this.descriptor.name);
		this.loaded = false;
		return NetNtStatus.STATUS_SUCCESS;
	}

	private createLoopbackInterface(): TcpIpInterface {
		const ifIndex = this.nextIfIndex++;
		const iface: TcpIpInterface = {
			ifIndex,
			luid: `0x001800000000000${ifIndex}`,
			alias: 'Loopback Pseudo-Interface 1',
			description: 'Software Loopback Interface 1',
			miniportName: null,
			bindingHandle: 0,
			macAddress: '00-00-00-00-00-00',
			mtu: 65535,
			linkSpeedBps: 1_073_741_824,
			operStatus: 'up',
			ipv4Addresses: [{ address: '127.0.0.1', prefixLength: 8, subnetMask: '255.0.0.0' }],
			ipv6Addresses: [{ address: '::1', prefixLength: 128 }],
			defaultGateway: null,
			dnsServers: [],
			dhcp: {
				enabled: false,
				state: 'init',
				serverIp: '',
				leasedIp: '',
				subnetMask: '',
				gateway: '',
				dnsServers: [],
				leaseObtainedMs: 0,
				leaseExpiresMs: 0,
			},
		};
		this.interfaces.set(ifIndex, iface);
		this.addRoute({
			family: 'ipv4',
			destination: '127.0.0.0',
			prefixLength: 8,
			netmask: '255.0.0.0',
			nextHop: '0.0.0.0',
			ifIndex,
			metric: 1,
			protocol: 'local',
		});
		this.addRoute({
			family: 'ipv6',
			destination: '::1',
			prefixLength: 128,
			netmask: '',
			nextHop: '::',
			ifIndex,
			metric: 1,
			protocol: 'local',
		});
		return iface;
	}

	bindMiniport(
		miniportName: string,
		opts?: {
			alias?: string;
			ipv4?: string;
			prefixLength?: number;
			ipv6?: string;
			gateway?: string;
			dnsServers?: string[];
			dhcpEnabled?: boolean;
			dhcpServer?: string;
		},
	): TcpIpInterface | null {
		const miniport = this.ndis.getMiniport(miniportName);
		if (!miniport) return null;
		const { status, bindingHandle } = this.ndis.NdisOpenAdapterEx(this.descriptor.name, miniportName);
		if (status !== NdisStatus.NDIS_STATUS_SUCCESS) return null;

		const ifIndex = this.nextIfIndex++;
		const ipv4 = opts?.ipv4 ?? `10.0.2.${14 + ifIndex}`;
		const prefixLength = opts?.prefixLength ?? 24;
		const subnetMask = prefixToNetmask(prefixLength);
		const gateway = opts?.gateway ?? '10.0.2.2';
		const dnsServers = opts?.dnsServers ?? ['10.0.2.3', '1.1.1.1'];
		const dhcpEnabled = opts?.dhcpEnabled ?? true;
		const now = Date.now();
		const macStr = formatMacAddress(miniport.currentMac);

		const iface: TcpIpInterface = {
			ifIndex,
			luid: `0x000600000000000${ifIndex}`,
			alias: opts?.alias ?? `Ethernet ${ifIndex - 1}`,
			description: miniport.vendorDescription,
			miniportName,
			bindingHandle,
			macAddress: macStr,
			mtu: miniport.mtu,
			linkSpeedBps: miniport.linkSpeedBps,
			operStatus:
				miniport.mediaConnectStatus === NdisMediaState.NdisMediaStateConnected ? 'up' : 'down',
			ipv4Addresses: [{ address: ipv4, prefixLength, subnetMask }],
			ipv6Addresses: [{ address: opts?.ipv6 ?? `fe80::215:5dff:fe00:${ifIndex}`, prefixLength: 64 }],
			defaultGateway: gateway,
			dnsServers: [...dnsServers],
			dhcp: {
				enabled: dhcpEnabled,
				state: dhcpEnabled ? 'bound' : 'init',
				serverIp: dhcpEnabled ? (opts?.dhcpServer ?? gateway) : '',
				leasedIp: dhcpEnabled ? ipv4 : '',
				subnetMask: dhcpEnabled ? subnetMask : '',
				gateway: dhcpEnabled ? gateway : '',
				dnsServers: dhcpEnabled ? [...dnsServers] : [],
				leaseObtainedMs: dhcpEnabled ? now : 0,
				leaseExpiresMs: dhcpEnabled ? now + 86_400_000 : 0,
			},
		};
		this.interfaces.set(ifIndex, iface);

		const ipNum = ipv4ToUint32(ipv4);
		if (ipNum !== null) {
			const maskNum = (0xffffffff << (32 - prefixLength)) >>> 0;
			const netAddr = uint32ToIpv4((ipNum & maskNum) >>> 0);
			this.addRoute({
				family: 'ipv4',
				destination: netAddr,
				prefixLength,
				netmask: subnetMask,
				nextHop: '0.0.0.0',
				ifIndex,
				metric: 25,
				protocol: 'local',
			});
		}
		if (gateway) {
			this.addRoute({
				family: 'ipv4',
				destination: '0.0.0.0',
				prefixLength: 0,
				netmask: '0.0.0.0',
				nextHop: gateway,
				ifIndex,
				metric: 35,
				protocol: dhcpEnabled ? 'dhcp' : 'static',
			});
			this.setArpEntry(gateway, '52-55-0A-00-02-02', ifIndex, 'dynamic');
		}
		return iface;
	}

	private handleLinkStatus(miniportName: string, status: NdisStatusCode): void {
		for (const iface of this.interfaces.values()) {
			if (iface.miniportName === miniportName) {
				iface.operStatus = status === NdisStatus.NDIS_STATUS_MEDIA_CONNECT ? 'up' : 'down';
			}
		}
	}

	private handleRxFrames(miniportName: string, nbls: NetBufferList[]): void {
		const iface = [...this.interfaces.values()].find((i) => i.miniportName === miniportName);
		for (const nbl of nbls) {
			this.receivedFrames.push(nbl);
			if (nbl.etherType === EtherType.ARP && iface && nbl.payload.length >= 28) {
				// Standard Ethernet/IPv4 ARP packet: sender MAC at [8..13], sender IP at [14..17].
				const senderMac = formatMacAddress(nbl.payload.subarray(8, 14));
				const senderIp = `${nbl.payload[14]}.${nbl.payload[15]}.${nbl.payload[16]}.${nbl.payload[17]}`;
				this.setArpEntry(senderIp, senderMac, iface.ifIndex, 'dynamic');
			}
		}
	}

	setArpEntry(
		ipAddress: string,
		macAddress: string,
		ifIndex: number,
		type: 'static' | 'dynamic' = 'dynamic',
	): ArpEntry {
		const entry: ArpEntry = {
			ipAddress,
			macAddress: macAddress.toUpperCase(),
			ifIndex,
			type,
			state: 'reachable',
			updatedAtMs: Date.now(),
		};
		this.arpTable.set(ipAddress, entry);
		return entry;
	}

	getArpEntry(ipAddress: string): ArpEntry | undefined {
		return this.arpTable.get(ipAddress);
	}

	deleteArpEntry(ipAddress: string): boolean {
		return this.arpTable.delete(ipAddress);
	}

	addRoute(route: RouteEntry): void {
		const exists = this.routes.findIndex(
			(r) =>
				r.family === route.family &&
				r.destination === route.destination &&
				r.prefixLength === route.prefixLength &&
				r.ifIndex === route.ifIndex,
		);
		if (exists >= 0) this.routes.splice(exists, 1);
		this.routes.push(route);
	}

	lookupRoute(destIp: string): RouteEntry | null {
		const isV6 = destIp.includes(':');
		if (isV6) {
			const v6Routes = this.routes
				.filter((r) => r.family === 'ipv6')
				.sort((a, b) => b.prefixLength - a.prefixLength || a.metric - b.metric);
			const exact = v6Routes.find((r) => r.destination === destIp);
			if (exact) return exact;
			return v6Routes.find((r) => r.prefixLength === 0) ?? null;
		}
		const matches = this.routes
			.filter((r) => r.family === 'ipv4' && ipv4MatchesCidr(destIp, r.destination, r.prefixLength))
			.sort((a, b) => b.prefixLength - a.prefixLength || a.metric - b.metric);
		return matches[0] ?? null;
	}

	dhcpRelease(ifIndex: number): NetNtStatusCode {
		const iface = this.interfaces.get(ifIndex);
		if (!iface || !iface.dhcp.enabled) return NetNtStatus.STATUS_INVALID_PARAMETER;
		iface.dhcp.state = 'released';
		iface.dhcp.leasedIp = '';
		iface.ipv4Addresses = [];
		iface.defaultGateway = null;
		return NetNtStatus.STATUS_SUCCESS;
	}

	dhcpRenew(ifIndex: number, assignedIp?: string): NetNtStatusCode {
		const iface = this.interfaces.get(ifIndex);
		if (!iface || !iface.dhcp.enabled) return NetNtStatus.STATUS_INVALID_PARAMETER;
		const ip = assignedIp ?? (iface.dhcp.leasedIp || `10.0.2.${14 + ifIndex}`);
		const mask = iface.dhcp.subnetMask || '255.255.255.0';
		const gw = iface.dhcp.gateway || '10.0.2.2';
		const now = Date.now();
		iface.dhcp.state = 'bound';
		iface.dhcp.leasedIp = ip;
		iface.dhcp.subnetMask = mask;
		iface.dhcp.gateway = gw;
		iface.dhcp.leaseObtainedMs = now;
		iface.dhcp.leaseExpiresMs = now + 86_400_000;
		iface.ipv4Addresses = [{ address: ip, prefixLength: 24, subnetMask: mask }];
		iface.defaultGateway = gw;
		return NetNtStatus.STATUS_SUCCESS;
	}

	sendIcmpEcho(targetIp: string, opts?: { sequence?: number; bytes?: number; ttl?: number }): IcmpEchoReply {
		const sequence = opts?.sequence ?? 1;
		const bytes = opts?.bytes ?? 32;
		const ttl = opts?.ttl ?? 128;

		// Loopback or any local interface IP responds immediately.
		const isLocal =
			targetIp === '127.0.0.1' ||
			targetIp === '::1' ||
			[...this.interfaces.values()].some(
				(i) =>
					i.ipv4Addresses.some((a) => a.address === targetIp) ||
					i.ipv6Addresses.some((a) => a.address === targetIp),
			);
		if (isLocal) {
			return {
				success: true,
				targetIp,
				replyFrom: targetIp,
				sequence,
				ttl,
				rttMs: 0.1,
				bytes,
				status: NetNtStatus.STATUS_SUCCESS,
			};
		}

		const route = this.lookupRoute(targetIp);
		if (!route) {
			return {
				success: false,
				targetIp,
				replyFrom: '',
				sequence,
				ttl: 0,
				rttMs: 0,
				bytes: 0,
				status: NetNtStatus.STATUS_NETWORK_UNREACHABLE,
				error: 'Destination net unreachable',
			};
		}
		const iface = this.interfaces.get(route.ifIndex);
		if (!iface || iface.operStatus !== 'up') {
			return {
				success: false,
				targetIp,
				replyFrom: '',
				sequence,
				ttl: 0,
				rttMs: 0,
				bytes: 0,
				status: NetNtStatus.STATUS_HOST_UNREACHABLE,
				error: 'Interface is down',
			};
		}

		// Transmit an Ethernet frame through NDIS/WFP if bound to a miniport.
		if (iface.miniportName && iface.bindingHandle > 0) {
			const dstMacStr = this.arpTable.get(route.nextHop || targetIp)?.macAddress ?? 'FF-FF-FF-FF-FF-FF';
			const frame = buildEthernetFrame(
				parseMacAddress(dstMacStr),
				parseMacAddress(iface.macAddress),
				targetIp.includes(':') ? EtherType.IPV6 : EtherType.IPV4,
				new Uint8Array(bytes),
				{ protocol: 'icmp', remoteIp: targetIp },
			);
			this.ndis.NdisSendNetBufferLists(iface.bindingHandle, [frame]);
		}

		return {
			success: true,
			targetIp,
			replyFrom: targetIp,
			sequence,
			ttl: Math.max(1, ttl - 1),
			rttMs: 1.2,
			bytes,
			status: NetNtStatus.STATUS_SUCCESS,
		};
	}

	setDnsResolver(hook: DnsResolverHook | null): void {
		this.dnsHook = hook;
	}

	addHostRecord(hostname: string, ipv4: string[] = [], ipv6: string[] = []): void {
		this.hostsTable.set(hostname.toLowerCase(), { ipv4: [...ipv4], ipv6: [...ipv6] });
	}

	resolveDns(hostname: string, recordType: 'A' | 'AAAA' = 'A'): DnsQueryResult {
		const lower = hostname.toLowerCase();
		const hostRec = this.hostsTable.get(lower);
		if (hostRec) {
			const addrs = recordType === 'A' ? hostRec.ipv4 : hostRec.ipv6;
			if (addrs.length > 0) {
				return { hostname, addresses: [...addrs], recordType, ttl: 300, source: 'hosts' };
			}
		}
		if (this.dnsHook) {
			const resolved = this.dnsHook(hostname, recordType);
			if (resolved && resolved.length > 0) {
				return { hostname, addresses: [...resolved], recordType, ttl: 60, source: 'hook' };
			}
		}
		return { hostname, addresses: [], recordType, ttl: 0, source: 'nxdomain' };
	}

	allocateEphemeralPort(): number {
		const port = this.nextEphemeralPort++;
		if (this.nextEphemeralPort > 65535) this.nextEphemeralPort = 49152;
		return port;
	}

	createTcpSocket(owningPid = 4): TcpSocketRecord {
		const rec: TcpSocketRecord = {
			id: this.nextSocketId++,
			localAddress: '0.0.0.0',
			localPort: 0,
			remoteAddress: '0.0.0.0',
			remotePort: 0,
			state: 'CLOSED',
			owningPid,
			peerId: null,
			backlog: [],
			recvQueue: [],
			bytesSent: 0,
			bytesReceived: 0,
		};
		this.tcpSockets.set(rec.id, rec);
		return rec;
	}

	createUdpSocket(owningPid = 4): UdpSocketRecord {
		const rec: UdpSocketRecord = {
			id: this.nextSocketId++,
			localAddress: '0.0.0.0',
			localPort: 0,
			owningPid,
			recvQueue: [],
			bytesSent: 0,
			bytesReceived: 0,
		};
		this.udpSockets.set(rec.id, rec);
		return rec;
	}

	dispatchIrp(irp: NetworkIrp): NetworkIrpResult {
		if (irp.majorFunction === 'CREATE' || irp.majorFunction === 'CLOSE') {
			return { status: NetNtStatus.STATUS_SUCCESS, information: 0 };
		}
		return {
			status: NetNtStatus.STATUS_SUCCESS,
			information: this.interfaces.size,
			output: {
				interfaces: [...this.interfaces.values()],
				routes: [...this.routes],
				arp: [...this.arpTable.values()],
			},
		};
	}
}

// ---------------------------------------------------------------------------
// afd.sys: Ancillary Function Driver for Winsock (IRP/IOCTL layer)
// ---------------------------------------------------------------------------

export interface AfdEndpoint {
	handle: number;
	protocol: 'tcp' | 'udp';
	socketId: number;
	bound: boolean;
	context: Uint8Array | null;
	owningPid: number;
}

export class AfdDriver implements NetworkDriverInstance {
	readonly descriptor: NetworkDriverDescriptor;
	loaded = false;

	private readonly tcpip: TcpIpDriver;
	private readonly endpoints = new Map<number, AfdEndpoint>();
	private nextHandle = 0x100;

	constructor(descriptor: NetworkDriverDescriptor, tcpip: TcpIpDriver) {
		this.descriptor = descriptor;
		this.tcpip = tcpip;
	}

	load(): NetNtStatusCode {
		this.loaded = true;
		return NetNtStatus.STATUS_SUCCESS;
	}

	unload(): NetNtStatusCode {
		this.endpoints.clear();
		this.loaded = false;
		return NetNtStatus.STATUS_SUCCESS;
	}

	createEndpoint(protocol: 'tcp' | 'udp' = 'tcp', owningPid = 4): number {
		const handle = this.nextHandle;
		this.nextHandle += 4;
		const socketId =
			protocol === 'tcp'
				? this.tcpip.createTcpSocket(owningPid).id
				: this.tcpip.createUdpSocket(owningPid).id;
		this.endpoints.set(handle, {
			handle,
			protocol,
			socketId,
			bound: false,
			context: null,
			owningPid,
		});
		return handle;
	}

	closeEndpoint(handle: number): NetNtStatusCode {
		const ep = this.endpoints.get(handle);
		if (!ep) return NetNtStatus.STATUS_INVALID_HANDLE;
		if (ep.protocol === 'tcp') {
			const sock = this.tcpip.tcpSockets.get(ep.socketId);
			if (sock) {
				if (sock.peerId !== null) {
					const peer = this.tcpip.tcpSockets.get(sock.peerId);
					if (peer && peer.state === 'ESTABLISHED') {
						peer.state = 'CLOSE_WAIT';
					}
				}
				sock.state = 'CLOSED';
				this.tcpip.tcpSockets.delete(ep.socketId);
			}
		} else {
			this.tcpip.udpSockets.delete(ep.socketId);
		}
		this.endpoints.delete(handle);
		return NetNtStatus.STATUS_SUCCESS;
	}

	deviceIoControl(ioctl: number, handle: number, input?: Record<string, unknown>): NetworkIrpResult {
		const ep = this.endpoints.get(handle);
		if (!ep) {
			return { status: NetNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		}

		switch (ioctl) {
			case AfdIoctl.IOCTL_AFD_BIND:
				return this.handleBind(ep, input);
			case AfdIoctl.IOCTL_AFD_START_LISTEN:
				return this.handleListen(ep);
			case AfdIoctl.IOCTL_AFD_CONNECT:
				return this.handleConnect(ep, input);
			case AfdIoctl.IOCTL_AFD_ACCEPT:
				return this.handleAccept(ep);
			case AfdIoctl.IOCTL_AFD_SEND:
				return this.handleSend(ep, input);
			case AfdIoctl.IOCTL_AFD_RECEIVE:
				return this.handleReceive(ep, input);
			case AfdIoctl.IOCTL_AFD_SEND_DATAGRAM:
				return this.handleSendDatagram(ep, input);
			case AfdIoctl.IOCTL_AFD_RECEIVE_DATAGRAM:
				return this.handleReceiveDatagram(ep);
			case AfdIoctl.IOCTL_AFD_DISCONNECT:
				return this.handleDisconnect(ep);
			case AfdIoctl.IOCTL_AFD_GET_ADDRESS:
				return this.handleGetAddress(ep);
			case AfdIoctl.IOCTL_AFD_SET_CONTEXT: {
				const ctx = input?.context;
				ep.context = ctx instanceof Uint8Array ? new Uint8Array(ctx) : new Uint8Array(0);
				return { status: NetNtStatus.STATUS_SUCCESS, information: ep.context.length };
			}
			default:
				return { status: NetNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
		}
	}

	private handleBind(ep: AfdEndpoint, input?: Record<string, unknown>): NetworkIrpResult {
		const address = typeof input?.address === 'string' ? input.address : '0.0.0.0';
		const requestedPort = typeof input?.port === 'number' ? input.port : 0;
		const port = requestedPort === 0 ? this.tcpip.allocateEphemeralPort() : requestedPort;

		if (ep.protocol === 'tcp') {
			for (const other of this.tcpip.tcpSockets.values()) {
				if (
					other.id !== ep.socketId &&
					other.state !== 'CLOSED' &&
					other.localPort === port &&
					(other.localAddress === address ||
						other.localAddress === '0.0.0.0' ||
						address === '0.0.0.0')
				) {
					return { status: NetNtStatus.STATUS_ADDRESS_ALREADY_EXISTS, information: 0 };
				}
			}
			const sock = this.tcpip.tcpSockets.get(ep.socketId);
			if (!sock) return { status: NetNtStatus.STATUS_INVALID_HANDLE, information: 0 };
			sock.localAddress = address;
			sock.localPort = port;
			ep.bound = true;
			return { status: NetNtStatus.STATUS_SUCCESS, information: 0, output: { address, port } };
		}

		const udp = this.tcpip.udpSockets.get(ep.socketId);
		if (!udp) return { status: NetNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		udp.localAddress = address;
		udp.localPort = port;
		ep.bound = true;
		return { status: NetNtStatus.STATUS_SUCCESS, information: 0, output: { address, port } };
	}

	private handleListen(ep: AfdEndpoint): NetworkIrpResult {
		if (ep.protocol !== 'tcp' || !ep.bound) {
			return { status: NetNtStatus.STATUS_INVALID_PARAMETER, information: 0 };
		}
		const sock = this.tcpip.tcpSockets.get(ep.socketId);
		if (!sock) return { status: NetNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		sock.state = 'LISTEN';
		return { status: NetNtStatus.STATUS_SUCCESS, information: 0 };
	}

	private handleConnect(ep: AfdEndpoint, input?: Record<string, unknown>): NetworkIrpResult {
		if (ep.protocol !== 'tcp') {
			return { status: NetNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
		}
		const remoteAddress = typeof input?.address === 'string' ? input.address : '';
		const remotePort = typeof input?.port === 'number' ? input.port : 0;
		if (!remoteAddress || remotePort <= 0) {
			return { status: NetNtStatus.STATUS_INVALID_ADDRESS, information: 0 };
		}
		const client = this.tcpip.tcpSockets.get(ep.socketId);
		if (!client) return { status: NetNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		if (!ep.bound) {
			client.localAddress = remoteAddress === '127.0.0.1' ? '127.0.0.1' : '10.0.2.15';
			client.localPort = this.tcpip.allocateEphemeralPort();
			ep.bound = true;
		}

		// Find a listening socket on the target port.
		const listener = [...this.tcpip.tcpSockets.values()].find(
			(s) =>
				s.state === 'LISTEN' &&
				s.localPort === remotePort &&
				(s.localAddress === '0.0.0.0' || s.localAddress === remoteAddress),
		);
		if (!listener) {
			return { status: NetNtStatus.STATUS_CONNECTION_REFUSED, information: 0 };
		}

		const serverSide = this.tcpip.createTcpSocket(listener.owningPid);
		serverSide.localAddress = remoteAddress;
		serverSide.localPort = listener.localPort;
		serverSide.remoteAddress = client.localAddress;
		serverSide.remotePort = client.localPort;
		serverSide.state = 'ESTABLISHED';
		serverSide.peerId = client.id;

		client.remoteAddress = remoteAddress;
		client.remotePort = remotePort;
		client.state = 'ESTABLISHED';
		client.peerId = serverSide.id;

		listener.backlog.push(serverSide.id);
		return {
			status: NetNtStatus.STATUS_SUCCESS,
			information: 0,
			output: { localPort: client.localPort, remoteAddress, remotePort },
		};
	}

	private handleAccept(ep: AfdEndpoint): NetworkIrpResult {
		if (ep.protocol !== 'tcp') {
			return { status: NetNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
		}
		const listener = this.tcpip.tcpSockets.get(ep.socketId);
		if (!listener || listener.state !== 'LISTEN') {
			return { status: NetNtStatus.STATUS_INVALID_PARAMETER, information: 0 };
		}
		const acceptedSocketId = listener.backlog.shift();
		if (acceptedSocketId === undefined) {
			return { status: NetNtStatus.STATUS_PENDING, information: 0 };
		}
		const acceptedHandle = this.nextHandle;
		this.nextHandle += 4;
		this.endpoints.set(acceptedHandle, {
			handle: acceptedHandle,
			protocol: 'tcp',
			socketId: acceptedSocketId,
			bound: true,
			context: null,
			owningPid: ep.owningPid,
		});
		const sock = this.tcpip.tcpSockets.get(acceptedSocketId);
		return {
			status: NetNtStatus.STATUS_SUCCESS,
			information: 0,
			output: {
				handle: acceptedHandle,
				remoteAddress: sock?.remoteAddress ?? '',
				remotePort: sock?.remotePort ?? 0,
			},
		};
	}

	private handleSend(ep: AfdEndpoint, input?: Record<string, unknown>): NetworkIrpResult {
		if (ep.protocol !== 'tcp') {
			return { status: NetNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
		}
		const sock = this.tcpip.tcpSockets.get(ep.socketId);
		if (!sock || sock.state !== 'ESTABLISHED' || sock.peerId === null) {
			return { status: NetNtStatus.STATUS_CONNECTION_DISCONNECTED, information: 0 };
		}
		const peer = this.tcpip.tcpSockets.get(sock.peerId);
		if (!peer) {
			return { status: NetNtStatus.STATUS_CONNECTION_RESET, information: 0 };
		}
		const raw = input?.data;
		const payload =
			raw instanceof Uint8Array
				? new Uint8Array(raw)
				: typeof raw === 'string'
					? new TextEncoder().encode(raw)
					: new Uint8Array(0);
		peer.recvQueue.push(payload);
		sock.bytesSent += payload.length;
		return { status: NetNtStatus.STATUS_SUCCESS, information: payload.length };
	}

	private handleReceive(ep: AfdEndpoint, input?: Record<string, unknown>): NetworkIrpResult {
		if (ep.protocol !== 'tcp') {
			return { status: NetNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
		}
		const sock = this.tcpip.tcpSockets.get(ep.socketId);
		if (!sock) return { status: NetNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		const chunk = sock.recvQueue.shift();
		if (!chunk) {
			if (sock.state === 'CLOSE_WAIT' || sock.state === 'CLOSED') {
				return { status: NetNtStatus.STATUS_SUCCESS, information: 0, output: new Uint8Array(0) };
			}
			return { status: NetNtStatus.STATUS_PENDING, information: 0, output: new Uint8Array(0) };
		}
		const maxLen = typeof input?.maxLength === 'number' ? input.maxLength : chunk.length;
		const out = chunk.length > maxLen ? chunk.slice(0, maxLen) : chunk;
		if (chunk.length > maxLen) {
			sock.recvQueue.unshift(chunk.slice(maxLen));
		}
		sock.bytesReceived += out.length;
		return { status: NetNtStatus.STATUS_SUCCESS, information: out.length, output: out };
	}

	private handleSendDatagram(ep: AfdEndpoint, input?: Record<string, unknown>): NetworkIrpResult {
		if (ep.protocol !== 'udp') {
			return { status: NetNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
		}
		const src = this.tcpip.udpSockets.get(ep.socketId);
		if (!src) return { status: NetNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		if (!ep.bound) {
			src.localAddress = '127.0.0.1';
			src.localPort = this.tcpip.allocateEphemeralPort();
			ep.bound = true;
		}
		const toAddress = typeof input?.address === 'string' ? input.address : '127.0.0.1';
		const toPort = typeof input?.port === 'number' ? input.port : 0;
		const raw = input?.data;
		const payload =
			raw instanceof Uint8Array
				? new Uint8Array(raw)
				: typeof raw === 'string'
					? new TextEncoder().encode(raw)
					: new Uint8Array(0);

		const target = [...this.tcpip.udpSockets.values()].find(
			(u) =>
				u.localPort === toPort && (u.localAddress === '0.0.0.0' || u.localAddress === toAddress),
		);
		if (target) {
			target.recvQueue.push({
				fromAddress: src.localAddress,
				fromPort: src.localPort,
				data: payload,
			});
		}
		src.bytesSent += payload.length;
		return { status: NetNtStatus.STATUS_SUCCESS, information: payload.length };
	}

	private handleReceiveDatagram(ep: AfdEndpoint): NetworkIrpResult {
		if (ep.protocol !== 'udp') {
			return { status: NetNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
		}
		const udp = this.tcpip.udpSockets.get(ep.socketId);
		if (!udp) return { status: NetNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		const pkt = udp.recvQueue.shift();
		if (!pkt) return { status: NetNtStatus.STATUS_PENDING, information: 0 };
		udp.bytesReceived += pkt.data.length;
		return { status: NetNtStatus.STATUS_SUCCESS, information: pkt.data.length, output: pkt };
	}

	private handleDisconnect(ep: AfdEndpoint): NetworkIrpResult {
		if (ep.protocol !== 'tcp') {
			return { status: NetNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
		}
		const sock = this.tcpip.tcpSockets.get(ep.socketId);
		if (!sock) return { status: NetNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		if (sock.peerId !== null) {
			const peer = this.tcpip.tcpSockets.get(sock.peerId);
			if (peer && peer.state === 'ESTABLISHED') {
				peer.state = 'CLOSE_WAIT';
			}
		}
		sock.state = 'FIN_WAIT_2';
		return { status: NetNtStatus.STATUS_SUCCESS, information: 0 };
	}

	private handleGetAddress(ep: AfdEndpoint): NetworkIrpResult {
		if (ep.protocol === 'tcp') {
			const sock = this.tcpip.tcpSockets.get(ep.socketId);
			if (!sock) return { status: NetNtStatus.STATUS_INVALID_HANDLE, information: 0 };
			return {
				status: NetNtStatus.STATUS_SUCCESS,
				information: 0,
				output: { address: sock.localAddress, port: sock.localPort },
			};
		}
		const udp = this.tcpip.udpSockets.get(ep.socketId);
		if (!udp) return { status: NetNtStatus.STATUS_INVALID_HANDLE, information: 0 };
		return {
			status: NetNtStatus.STATUS_SUCCESS,
			information: 0,
			output: { address: udp.localAddress, port: udp.localPort },
		};
	}

	dispatchIrp(irp: NetworkIrp): NetworkIrpResult {
		if (irp.majorFunction === 'CREATE') {
			const proto =
				typeof irp.input === 'object' && irp.input !== null && (irp.input as { protocol?: string }).protocol === 'udp'
					? 'udp'
					: 'tcp';
			const handle = this.createEndpoint(proto);
			return { status: NetNtStatus.STATUS_SUCCESS, information: handle, output: { handle } };
		}
		if (irp.majorFunction === 'CLOSE' && typeof irp.handle === 'number') {
			return { status: this.closeEndpoint(irp.handle), information: 0 };
		}
		if (irp.majorFunction === 'DEVICE_CONTROL' && typeof irp.ioctl === 'number' && typeof irp.handle === 'number') {
			return this.deviceIoControl(
				irp.ioctl,
				irp.handle,
				typeof irp.input === 'object' && irp.input !== null
					? (irp.input as Record<string, unknown>)
					: undefined,
			);
		}
		return { status: NetNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
	}
}

// ---------------------------------------------------------------------------
// tdi.sys & tdx.sys: Transport Driver Interface & NetIO Legacy TDI bridge
// ---------------------------------------------------------------------------

export interface TdiAddressObject {
	id: number;
	transport: 'tcp' | 'udp';
	address: string;
	port: number;
	afdHandle: number;
}

export class TdiDriver implements NetworkDriverInstance {
	readonly descriptor: NetworkDriverDescriptor;
	loaded = false;
	readonly providers = new Set<string>();
	readonly addressObjects = new Map<number, TdiAddressObject>();

	private readonly afd: AfdDriver;
	private nextId = 1;

	constructor(descriptor: NetworkDriverDescriptor, afd: AfdDriver) {
		this.descriptor = descriptor;
		this.afd = afd;
	}

	load(): NetNtStatusCode {
		this.loaded = true;
		this.providers.add('\\Device\\Tcp');
		this.providers.add('\\Device\\Udp');
		return NetNtStatus.STATUS_SUCCESS;
	}

	unload(): NetNtStatusCode {
		this.addressObjects.clear();
		this.loaded = false;
		return NetNtStatus.STATUS_SUCCESS;
	}

	TdiRegisterProvider(deviceName: string): NetNtStatusCode {
		this.providers.add(deviceName);
		return NetNtStatus.STATUS_SUCCESS;
	}

	TdiOpenAddress(transport: 'tcp' | 'udp', address: string, port: number): TdiAddressObject | null {
		const afdHandle = this.afd.createEndpoint(transport);
		const res = this.afd.deviceIoControl(AfdIoctl.IOCTL_AFD_BIND, afdHandle, { address, port });
		if (res.status !== NetNtStatus.STATUS_SUCCESS) {
			this.afd.closeEndpoint(afdHandle);
			return null;
		}
		const boundPort = (res.output as { port?: number } | undefined)?.port ?? port;
		const obj: TdiAddressObject = {
			id: this.nextId++,
			transport,
			address,
			port: boundPort,
			afdHandle,
		};
		this.addressObjects.set(obj.id, obj);
		return obj;
	}

	TdiCloseAddress(id: number): NetNtStatusCode {
		const obj = this.addressObjects.get(id);
		if (!obj) return NetNtStatus.STATUS_INVALID_HANDLE;
		this.afd.closeEndpoint(obj.afdHandle);
		this.addressObjects.delete(id);
		return NetNtStatus.STATUS_SUCCESS;
	}

	dispatchIrp(irp: NetworkIrp): NetworkIrpResult {
		if (irp.majorFunction === 'CREATE' || irp.majorFunction === 'CLOSE') {
			return { status: NetNtStatus.STATUS_SUCCESS, information: 0 };
		}
		return {
			status: NetNtStatus.STATUS_SUCCESS,
			information: this.providers.size,
			output: { providers: [...this.providers], openAddresses: this.addressObjects.size },
		};
	}
}

export class TdxDriver implements NetworkDriverInstance {
	readonly descriptor: NetworkDriverDescriptor;
	loaded = false;

	private readonly tdi: TdiDriver;

	constructor(descriptor: NetworkDriverDescriptor, tdi: TdiDriver) {
		this.descriptor = descriptor;
		this.tdi = tdi;
	}

	load(): NetNtStatusCode {
		this.loaded = true;
		return NetNtStatus.STATUS_SUCCESS;
	}

	unload(): NetNtStatusCode {
		this.loaded = false;
		return NetNtStatus.STATUS_SUCCESS;
	}

	openLegacyEndpoint(transport: 'tcp' | 'udp', address: string, port: number): TdiAddressObject | null {
		return this.tdi.TdiOpenAddress(transport, address, port);
	}

	dispatchIrp(irp: NetworkIrp): NetworkIrpResult {
		return this.tdi.dispatchIrp(irp);
	}
}

// ---------------------------------------------------------------------------
// netbt.sys: NetBIOS over TCP/IP (RFC 1001/1002)
// ---------------------------------------------------------------------------

export interface NetBiosNameEntry {
	name: string;
	suffix: number;
	type: 'unique' | 'group';
	ipAddress: string;
	registeredAtMs: number;
}

export class NetBtDriver implements NetworkDriverInstance {
	readonly descriptor: NetworkDriverDescriptor;
	loaded = false;
	readonly nameTable = new Map<string, NetBiosNameEntry>();

	private readonly tcpip: TcpIpDriver;

	constructor(descriptor: NetworkDriverDescriptor, tcpip: TcpIpDriver) {
		this.descriptor = descriptor;
		this.tcpip = tcpip;
	}

	load(): NetNtStatusCode {
		this.loaded = true;
		this.registerName('VIBEOS', 0x00, 'unique', '10.0.2.15');
		this.registerName('VIBEOS', 0x20, 'unique', '10.0.2.15');
		this.registerName('WORKGROUP', 0x00, 'group', '10.0.2.15');
		return NetNtStatus.STATUS_SUCCESS;
	}

	unload(): NetNtStatusCode {
		this.nameTable.clear();
		this.loaded = false;
		return NetNtStatus.STATUS_SUCCESS;
	}

	private makeKey(name: string, suffix: number): string {
		return `${name.toUpperCase().slice(0, 15).padEnd(15, ' ')}<${suffix.toString(16).padStart(2, '0')}>`;
	}

	registerName(
		name: string,
		suffix: number,
		type: 'unique' | 'group',
		ipAddress: string,
	): NetBiosNameEntry {
		const key = this.makeKey(name, suffix);
		const entry: NetBiosNameEntry = {
			name: name.toUpperCase().slice(0, 15),
			suffix: suffix & 0xff,
			type,
			ipAddress,
			registeredAtMs: Date.now(),
		};
		this.nameTable.set(key, entry);
		return entry;
	}

	resolveName(name: string, suffix = 0x00): NetBiosNameEntry | null {
		const key = this.makeKey(name, suffix);
		const hit = this.nameTable.get(key);
		if (hit) return hit;
		const dns = this.tcpip.resolveDns(name, 'A');
		if (dns.addresses.length > 0) {
			return {
				name: name.toUpperCase().slice(0, 15),
				suffix,
				type: 'unique',
				ipAddress: dns.addresses[0],
				registeredAtMs: Date.now(),
			};
		}
		return null;
	}

	dispatchIrp(irp: NetworkIrp): NetworkIrpResult {
		if (irp.majorFunction === 'CREATE' || irp.majorFunction === 'CLOSE') {
			return { status: NetNtStatus.STATUS_SUCCESS, information: 0 };
		}
		return {
			status: NetNtStatus.STATUS_SUCCESS,
			information: this.nameTable.size,
			output: [...this.nameTable.values()],
		};
	}
}

// ---------------------------------------------------------------------------
// nsiproxy.sys: Network Store Interface Proxy (ipconfig / netstat / TaskMgr)
// ---------------------------------------------------------------------------

export type NsiTableKind =
	| 'interfaces'
	| 'ipv4-unicast'
	| 'ipv6-unicast'
	| 'ipv4-routes'
	| 'ipv6-routes'
	| 'ipv4-neighbors'
	| 'tcp-connections'
	| 'udp-endpoints';

export class NsiProxyDriver implements NetworkDriverInstance {
	readonly descriptor: NetworkDriverDescriptor;
	loaded = false;

	private readonly ndis: NdisCoreDriver;
	private readonly tcpip: TcpIpDriver;

	constructor(descriptor: NetworkDriverDescriptor, ndis: NdisCoreDriver, tcpip: TcpIpDriver) {
		this.descriptor = descriptor;
		this.ndis = ndis;
		this.tcpip = tcpip;
	}

	load(): NetNtStatusCode {
		this.loaded = true;
		return NetNtStatus.STATUS_SUCCESS;
	}

	unload(): NetNtStatusCode {
		this.loaded = false;
		return NetNtStatus.STATUS_SUCCESS;
	}

	NsiEnumerateObjectsAllParameters(
		moduleId: NsiModuleIdValue,
		table: NsiTableKind,
	): { status: NetNtStatusCode; rows: unknown[] } {
		if (!this.loaded) {
			return { status: NetNtStatus.STATUS_DEVICE_NOT_READY, rows: [] };
		}

		if (moduleId === NsiModuleId.NPI_MS_NDIS_MODULEID && table === 'interfaces') {
			const rows = [...this.tcpip.interfaces.values()].map((iface) => {
				const mp = iface.miniportName ? this.ndis.getMiniport(iface.miniportName) : undefined;
				return {
					ifIndex: iface.ifIndex,
					luid: iface.luid,
					alias: iface.alias,
					description: iface.description,
					macAddress: iface.macAddress,
					mtu: iface.mtu,
					linkSpeedBps: mp ? mp.linkSpeedBps : iface.linkSpeedBps,
					operStatus: iface.operStatus,
					txBytes: mp ? mp.stats.txBytes : 0,
					rxBytes: mp ? mp.stats.rxBytes : 0,
					xmitOk: mp ? mp.stats.xmitOk : 0,
					rcvOk: mp ? mp.stats.rcvOk : 0,
				};
			});
			return { status: NetNtStatus.STATUS_SUCCESS, rows };
		}

		if (moduleId === NsiModuleId.NPI_MS_IPV4_MODULEID) {
			if (table === 'ipv4-unicast') {
				const rows = [...this.tcpip.interfaces.values()].flatMap((iface) =>
					iface.ipv4Addresses.map((a) => ({
						ifIndex: iface.ifIndex,
						alias: iface.alias,
						address: a.address,
						prefixLength: a.prefixLength,
						subnetMask: a.subnetMask,
						defaultGateway: iface.defaultGateway,
						dnsServers: iface.dnsServers,
						dhcpEnabled: iface.dhcp.enabled,
					})),
				);
				return { status: NetNtStatus.STATUS_SUCCESS, rows };
			}
			if (table === 'ipv4-routes') {
				return {
					status: NetNtStatus.STATUS_SUCCESS,
					rows: this.tcpip.routes.filter((r) => r.family === 'ipv4'),
				};
			}
			if (table === 'ipv4-neighbors') {
				return { status: NetNtStatus.STATUS_SUCCESS, rows: [...this.tcpip.arpTable.values()] };
			}
		}

		if (moduleId === NsiModuleId.NPI_MS_IPV6_MODULEID) {
			if (table === 'ipv6-unicast') {
				const rows = [...this.tcpip.interfaces.values()].flatMap((iface) =>
					iface.ipv6Addresses.map((a) => ({
						ifIndex: iface.ifIndex,
						alias: iface.alias,
						address: a.address,
						prefixLength: a.prefixLength,
					})),
				);
				return { status: NetNtStatus.STATUS_SUCCESS, rows };
			}
			if (table === 'ipv6-routes') {
				return {
					status: NetNtStatus.STATUS_SUCCESS,
					rows: this.tcpip.routes.filter((r) => r.family === 'ipv6'),
				};
			}
		}

		if (moduleId === NsiModuleId.NPI_MS_TCP_MODULEID && table === 'tcp-connections') {
			const rows = [...this.tcpip.tcpSockets.values()].map((s) => ({
				localAddress: s.localAddress,
				localPort: s.localPort,
				remoteAddress: s.remoteAddress,
				remotePort: s.remotePort,
				state: s.state,
				owningPid: s.owningPid,
			}));
			return { status: NetNtStatus.STATUS_SUCCESS, rows };
		}

		if (moduleId === NsiModuleId.NPI_MS_UDP_MODULEID && table === 'udp-endpoints') {
			const rows = [...this.tcpip.udpSockets.values()].map((u) => ({
				localAddress: u.localAddress,
				localPort: u.localPort,
				owningPid: u.owningPid,
			}));
			return { status: NetNtStatus.STATUS_SUCCESS, rows };
		}

		return { status: NetNtStatus.STATUS_INVALID_PARAMETER, rows: [] };
	}

	dispatchIrp(irp: NetworkIrp): NetworkIrpResult {
		if (irp.majorFunction === 'CREATE' || irp.majorFunction === 'CLOSE') {
			return { status: NetNtStatus.STATUS_SUCCESS, information: 0 };
		}
		if (irp.majorFunction === 'DEVICE_CONTROL' && typeof irp.input === 'object' && irp.input !== null) {
			const req = irp.input as { moduleId?: NsiModuleIdValue; table?: NsiTableKind };
			if (req.moduleId && req.table) {
				const res = this.NsiEnumerateObjectsAllParameters(req.moduleId, req.table);
				return { status: res.status, information: res.rows.length, output: res.rows };
			}
		}
		return { status: NetNtStatus.STATUS_INVALID_DEVICE_REQUEST, information: 0 };
	}
}

// ---------------------------------------------------------------------------
// http.sys: Kernel-mode HTTP protocol stack
// ---------------------------------------------------------------------------

export interface HttpKernelRequest {
	method: string;
	url: string;
	headers?: Record<string, string>;
	body?: Uint8Array;
}

export interface HttpKernelResponse {
	statusCode: number;
	reason: string;
	headers: Record<string, string>;
	body: Uint8Array;
	fromCache?: boolean;
}

export type HttpQueueHandler = (req: HttpKernelRequest) => HttpKernelResponse;

export class HttpSysDriver implements NetworkDriverInstance {
	readonly descriptor: NetworkDriverDescriptor;
	loaded = false;

	private readonly queues = new Map<string, HttpQueueHandler>();
	private readonly urlPrefixes = new Map<string, string>();
	private readonly responseCache = new Map<string, HttpKernelResponse>();

	constructor(descriptor: NetworkDriverDescriptor) {
		this.descriptor = descriptor;
	}

	load(): NetNtStatusCode {
		this.loaded = true;
		return NetNtStatus.STATUS_SUCCESS;
	}

	unload(): NetNtStatusCode {
		this.queues.clear();
		this.urlPrefixes.clear();
		this.responseCache.clear();
		this.loaded = false;
		return NetNtStatus.STATUS_SUCCESS;
	}

	HttpCreateRequestQueue(queueName: string, handler: HttpQueueHandler): NetNtStatusCode {
		this.queues.set(queueName, handler);
		return NetNtStatus.STATUS_SUCCESS;
	}

	HttpAddUrl(queueName: string, urlPrefix: string): NetNtStatusCode {
		if (!this.queues.has(queueName)) return NetNtStatus.STATUS_OBJECT_NAME_NOT_FOUND;
		this.urlPrefixes.set(urlPrefix, queueName);
		return NetNtStatus.STATUS_SUCCESS;
	}

	HttpRemoveUrl(urlPrefix: string): NetNtStatusCode {
		return this.urlPrefixes.delete(urlPrefix)
			? NetNtStatus.STATUS_SUCCESS
			: NetNtStatus.STATUS_OBJECT_NAME_NOT_FOUND;
	}

	cacheResponse(url: string, response: HttpKernelResponse): void {
		this.responseCache.set(url, response);
	}

	handleRequest(req: HttpKernelRequest): HttpKernelResponse {
		if (req.method.toUpperCase() === 'GET') {
			const cached = this.responseCache.get(req.url);
			if (cached) {
				return { ...cached, fromCache: true };
			}
		}
		// Longest matching registered URL prefix wins, matching http.sys behavior.
		let bestPrefix = '';
		let bestQueue = '';
		for (const [prefix, queueName] of this.urlPrefixes.entries()) {
			if (req.url.startsWith(prefix) && prefix.length > bestPrefix.length) {
				bestPrefix = prefix;
				bestQueue = queueName;
			}
		}
		const handler = bestQueue ? this.queues.get(bestQueue) : undefined;
		if (!handler) {
			return {
				statusCode: 404,
				reason: 'Not Found',
				headers: { Server: 'Microsoft-HTTPAPI/2.0' },
				body: new TextEncoder().encode('404 Not Found'),
			};
		}
		const res = handler(req);
		return {
			...res,
			headers: { Server: 'Microsoft-HTTPAPI/2.0', ...res.headers },
		};
	}

	dispatchIrp(irp: NetworkIrp): NetworkIrpResult {
		if (irp.majorFunction === 'CREATE' || irp.majorFunction === 'CLOSE') {
			return { status: NetNtStatus.STATUS_SUCCESS, information: 0 };
		}
		return {
			status: NetNtStatus.STATUS_SUCCESS,
			information: this.urlPrefixes.size,
			output: { queues: [...this.queues.keys()], prefixes: [...this.urlPrefixes.keys()] },
		};
	}
}

// ---------------------------------------------------------------------------
// ndiswan.sys & raspppoe.sys: WAN / PPP / PPPoE drivers
// ---------------------------------------------------------------------------

export interface WanLinkSession {
	sessionId: number;
	protocol: 'ppp' | 'pppoe' | 'l2tp' | 'pptp';
	state: 'disconnected' | 'lcp-negotiating' | 'ipcp-negotiating' | 'connected';
	mtu: number;
	localIp: string;
	peerIp: string;
	txFrames: number;
	rxFrames: number;
}

export class NdisWanDriver implements NetworkDriverInstance {
	readonly descriptor: NetworkDriverDescriptor;
	loaded = false;
	readonly sessions = new Map<number, WanLinkSession>();

	private nextSessionId = 1;

	constructor(descriptor: NetworkDriverDescriptor) {
		this.descriptor = descriptor;
	}

	load(): NetNtStatusCode {
		this.loaded = true;
		return NetNtStatus.STATUS_SUCCESS;
	}

	unload(): NetNtStatusCode {
		this.sessions.clear();
		this.loaded = false;
		return NetNtStatus.STATUS_SUCCESS;
	}

	openWanSession(
		protocol: WanLinkSession['protocol'],
		opts?: { localIp?: string; peerIp?: string; mtu?: number },
	): WanLinkSession {
		const session: WanLinkSession = {
			sessionId: this.nextSessionId++,
			protocol,
			state: 'connected',
			mtu: opts?.mtu ?? (protocol === 'pppoe' ? 1492 : 1500),
			localIp: opts?.localIp ?? '100.64.0.2',
			peerIp: opts?.peerIp ?? '100.64.0.1',
			txFrames: 0,
			rxFrames: 0,
		};
		this.sessions.set(session.sessionId, session);
		return session;
	}

	closeWanSession(sessionId: number): NetNtStatusCode {
		const s = this.sessions.get(sessionId);
		if (!s) return NetNtStatus.STATUS_INVALID_HANDLE;
		s.state = 'disconnected';
		this.sessions.delete(sessionId);
		return NetNtStatus.STATUS_SUCCESS;
	}

	dispatchIrp(irp: NetworkIrp): NetworkIrpResult {
		if (irp.majorFunction === 'CREATE' || irp.majorFunction === 'CLOSE') {
			return { status: NetNtStatus.STATUS_SUCCESS, information: 0 };
		}
		return {
			status: NetNtStatus.STATUS_SUCCESS,
			information: this.sessions.size,
			output: [...this.sessions.values()],
		};
	}
}

export interface PppoeSession {
	pppoeSessionId: number;
	miniportName: string;
	serviceName: string;
	acMac: string;
	state: 'PADI' | 'PADO' | 'PADR' | 'PADS' | 'SESSION' | 'PADT';
	wanSessionId: number;
}

export class RasPppoeDriver implements NetworkDriverInstance {
	readonly descriptor: NetworkDriverDescriptor;
	loaded = false;
	readonly sessions = new Map<number, PppoeSession>();

	private readonly ndis: NdisCoreDriver;
	private readonly ndisWan: NdisWanDriver;
	private nextPppoeId = 0x0010;

	constructor(descriptor: NetworkDriverDescriptor, ndis: NdisCoreDriver, ndisWan: NdisWanDriver) {
		this.descriptor = descriptor;
		this.ndis = ndis;
		this.ndisWan = ndisWan;
	}

	load(): NetNtStatusCode {
		this.loaded = true;
		return NetNtStatus.STATUS_SUCCESS;
	}

	unload(): NetNtStatusCode {
		this.sessions.clear();
		this.loaded = false;
		return NetNtStatus.STATUS_SUCCESS;
	}

	dial(miniportName: string, serviceName = 'isp-broadband'): PppoeSession | null {
		const mp = this.ndis.getMiniport(miniportName);
		if (!mp || mp.mediaConnectStatus !== NdisMediaState.NdisMediaStateConnected) {
			return null;
		}
		const pppoeSessionId = this.nextPppoeId++;
		const wanSession = this.ndisWan.openWanSession('pppoe', { mtu: 1492 });
		const session: PppoeSession = {
			pppoeSessionId,
			miniportName,
			serviceName,
			acMac: '00-90-1A-A0-01-01',
			state: 'SESSION',
			wanSessionId: wanSession.sessionId,
		};
		this.sessions.set(pppoeSessionId, session);
		return session;
	}

	hangup(pppoeSessionId: number): NetNtStatusCode {
		const s = this.sessions.get(pppoeSessionId);
		if (!s) return NetNtStatus.STATUS_INVALID_HANDLE;
		s.state = 'PADT';
		this.ndisWan.closeWanSession(s.wanSessionId);
		this.sessions.delete(pppoeSessionId);
		return NetNtStatus.STATUS_SUCCESS;
	}

	dispatchIrp(irp: NetworkIrp): NetworkIrpResult {
		if (irp.majorFunction === 'CREATE' || irp.majorFunction === 'CLOSE') {
			return { status: NetNtStatus.STATUS_SUCCESS, information: 0 };
		}
		return {
			status: NetNtStatus.STATUS_SUCCESS,
			information: this.sessions.size,
			output: [...this.sessions.values()],
		};
	}
}

// ---------------------------------------------------------------------------
// Win9x VxD protocol shims: vtdi.386, vtcp.386, vnbt.386
// ---------------------------------------------------------------------------

export class Win9xVxdShimDriver implements NetworkDriverInstance {
	readonly descriptor: NetworkDriverDescriptor;
	readonly vxdDeviceId: number;
	loaded = false;

	private readonly delegate: NetworkDriverInstance;

	constructor(descriptor: NetworkDriverDescriptor, vxdDeviceId: number, delegate: NetworkDriverInstance) {
		this.descriptor = descriptor;
		this.vxdDeviceId = vxdDeviceId;
		this.delegate = delegate;
	}

	load(): NetNtStatusCode {
		this.loaded = true;
		return NetNtStatus.STATUS_SUCCESS;
	}

	unload(): NetNtStatusCode {
		this.loaded = false;
		return NetNtStatus.STATUS_SUCCESS;
	}

	dispatchIrp(irp: NetworkIrp): NetworkIrpResult {
		if (!this.loaded) return { status: NetNtStatus.STATUS_DEVICE_NOT_READY, information: 0 };
		return this.delegate.dispatchIrp(irp);
	}
}

// ---------------------------------------------------------------------------
// Suite factory
// ---------------------------------------------------------------------------

export interface NetworkDriverSuite {
	readonly catalog: readonly NetworkDriverDescriptor[];
	readonly drivers: ReadonlyMap<string, NetworkDriverInstance>;
	readonly miniports: ReadonlyMap<string, NicMiniportDriver>;
	readonly ndis: NdisCoreDriver;
	readonly wfplwfs: WfpLwfDriver;
	readonly tcpip: TcpIpDriver;
	readonly afd: AfdDriver;
	readonly tdi: TdiDriver;
	readonly tdx: TdxDriver;
	readonly netbt: NetBtDriver;
	readonly nsiproxy: NsiProxyDriver;
	readonly http: HttpSysDriver;
	readonly ndiswan: NdisWanDriver;
	readonly raspppoe: RasPppoeDriver;
	readonly vtdi: Win9xVxdShimDriver;
	readonly vtcp: Win9xVxdShimDriver;
	readonly vnbt: Win9xVxdShimDriver;
	getDriver(name: string): NetworkDriverInstance | undefined;
	getMiniport(name: string): NicMiniportDriver | undefined;
	listLoadedDrivers(): string[];
	shutdown(): void;
}

const NIC_HARDWARE_SPECS: Record<
	string,
	{ mac: string; speed: LinkSpeedLabel; vendorId: number; deviceId: number; desc: string }
> = {
	'ne2000.sys': {
		mac: '52-54-00-12-34-01',
		speed: '10M',
		vendorId: 0x10ec,
		deviceId: 0x8029,
		desc: 'Novell NE2000 Compatible 10Mbps Adapter',
	},
	'e1000.sys': {
		mac: '52-54-00-12-34-02',
		speed: '1G',
		vendorId: 0x8086,
		deviceId: 0x100e,
		desc: 'Intel(R) PRO/1000 MT Desktop Adapter',
	},
	'e1i63x64.sys': {
		mac: '52-54-00-12-34-03',
		speed: '1G',
		vendorId: 0x8086,
		deviceId: 0x15b8,
		desc: 'Intel(R) Ethernet Connection (2) I219-V',
	},
	'rtl8139.sys': {
		mac: '52-54-00-12-34-04',
		speed: '100M',
		vendorId: 0x10ec,
		deviceId: 0x8139,
		desc: 'Realtek RTL8139C+ Fast Ethernet NIC',
	},
	'rt640x64.sys': {
		mac: '52-54-00-12-34-05',
		speed: '1G',
		vendorId: 0x10ec,
		deviceId: 0x8168,
		desc: 'Realtek PCIe GbE Family Controller',
	},
	'netvsc.sys': {
		mac: '00-15-5D-01-02-06',
		speed: '10G',
		vendorId: 0x1414,
		deviceId: 0x0001,
		desc: 'Microsoft Hyper-V Network Adapter',
	},
	'virtio_net.sys': {
		mac: '52-54-00-12-34-07',
		speed: '10G',
		vendorId: 0x1af4,
		deviceId: 0x1000,
		desc: 'Red Hat VirtIO Ethernet Adapter',
	},
	'pcntpci5.sys': {
		mac: '52-54-00-12-34-08',
		speed: '100M',
		vendorId: 0x1022,
		deviceId: 0x2000,
		desc: 'AMD PCNET Family PCI Ethernet Adapter',
	},
	'ne2000.vxd': {
		mac: '52-54-00-12-34-09',
		speed: '10M',
		vendorId: 0x10ec,
		deviceId: 0x8029,
		desc: 'NE2000 Compatible VxD Ethernet Adapter',
	},
};

function requireDescriptor(name: string): NetworkDriverDescriptor {
	const found = NETWORK_DRIVERS.find((d) => d.name === name);
	if (!found) throw new Error(`Missing network driver descriptor: ${name}`);
	return found;
}

export interface CreateNetworkDriverSuiteOptions {
	autoLoad?: boolean;
	primaryMiniport?: string;
}

export function createNetworkDriverSuite(
	options?: CreateNetworkDriverSuiteOptions,
): NetworkDriverSuite {
	const autoLoad = options?.autoLoad ?? true;
	const primaryMiniport = options?.primaryMiniport ?? 'e1i63x64.sys';

	const ndis = new NdisCoreDriver(requireDescriptor('ndis.sys'));
	const wfplwfs = new WfpLwfDriver(requireDescriptor('wfplwfs.sys'), ndis);
	const tcpip = new TcpIpDriver(requireDescriptor('tcpip.sys'), ndis);
	const afd = new AfdDriver(requireDescriptor('afd.sys'), tcpip);
	const tdi = new TdiDriver(requireDescriptor('tdi.sys'), afd);
	const tdx = new TdxDriver(requireDescriptor('tdx.sys'), tdi);
	const netbt = new NetBtDriver(requireDescriptor('netbt.sys'), tcpip);
	const nsiproxy = new NsiProxyDriver(requireDescriptor('nsiproxy.sys'), ndis, tcpip);
	const http = new HttpSysDriver(requireDescriptor('http.sys'));
	const ndiswan = new NdisWanDriver(requireDescriptor('ndiswan.sys'));
	const raspppoe = new RasPppoeDriver(requireDescriptor('raspppoe.sys'), ndis, ndiswan);
	const vtdi = new Win9xVxdShimDriver(requireDescriptor('vtdi.386'), 0x0488, tdi);
	const vtcp = new Win9xVxdShimDriver(requireDescriptor('vtcp.386'), 0x048a, tcpip);
	const vnbt = new Win9xVxdShimDriver(requireDescriptor('vnbt.386'), 0x0489, netbt);

	const miniports = new Map<string, NicMiniportDriver>();
	for (const [name, spec] of Object.entries(NIC_HARDWARE_SPECS)) {
		const mp = new NicMiniportDriver({
			descriptor: requireDescriptor(name),
			macAddress: spec.mac,
			speed: spec.speed,
			pciVendorId: spec.vendorId,
			pciDeviceId: spec.deviceId,
			vendorDescription: spec.desc,
		});
		mp.attachNdis(ndis);
		miniports.set(name, mp);
	}

	const drivers = new Map<string, NetworkDriverInstance>();
	drivers.set(ndis.descriptor.name, ndis);
	for (const [name, mp] of miniports.entries()) {
		drivers.set(name, mp);
	}
	drivers.set(wfplwfs.descriptor.name, wfplwfs);
	drivers.set(tcpip.descriptor.name, tcpip);
	drivers.set(afd.descriptor.name, afd);
	drivers.set(tdi.descriptor.name, tdi);
	drivers.set(tdx.descriptor.name, tdx);
	drivers.set(netbt.descriptor.name, netbt);
	drivers.set(nsiproxy.descriptor.name, nsiproxy);
	drivers.set(http.descriptor.name, http);
	drivers.set(ndiswan.descriptor.name, ndiswan);
	drivers.set(raspppoe.descriptor.name, raspppoe);
	drivers.set(vtdi.descriptor.name, vtdi);
	drivers.set(vtcp.descriptor.name, vtcp);
	drivers.set(vnbt.descriptor.name, vnbt);

	if (autoLoad) {
		for (const drv of drivers.values()) {
			drv.load();
		}
		if (miniports.has(primaryMiniport)) {
			tcpip.bindMiniport(primaryMiniport, {
				alias: 'Ethernet',
				ipv4: '10.0.2.15',
				prefixLength: 24,
				gateway: '10.0.2.2',
				dnsServers: ['10.0.2.3', '1.1.1.1'],
				dhcpEnabled: true,
			});
		}
	}

	return {
		catalog: NETWORK_DRIVERS,
		drivers,
		miniports,
		ndis,
		wfplwfs,
		tcpip,
		afd,
		tdi,
		tdx,
		netbt,
		nsiproxy,
		http,
		ndiswan,
		raspppoe,
		vtdi,
		vtcp,
		vnbt,
		getDriver(name: string) {
			return drivers.get(name.toLowerCase());
		},
		getMiniport(name: string) {
			return miniports.get(name.toLowerCase());
		},
		listLoadedDrivers() {
			return [...drivers.values()].filter((d) => d.loaded).map((d) => d.descriptor.name);
		},
		shutdown() {
			for (const drv of [...drivers.values()].reverse()) {
				if (drv.loaded) drv.unload();
			}
		},
	};
}
