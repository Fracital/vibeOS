#!/usr/bin/env node
// Generates public/vibedos-extras/vibeos-net-tools.img:
// A 2.5 MiB MBR-partitioned FAT16 disk image (mountable as D: / IDE slave 0x81)
// containing DOS/Win3.1/Win9x/XP networking configs and a retro browser launchpad.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = resolve(__dirname, '../public/vibedos-extras/vibeos-net-tools.img');

const SECTOR_SIZE = 512;
const SPT = 32;
const HEADS = 8;
const CYLINDERS = 20;
const TOTAL_SECTORS = SPT * HEADS * CYLINDERS; // 5120 sectors = 2.5 MiB
const PART_START = SPT; // LBA 32 (C=0, H=1, S=1)
const PART_SECTORS = TOTAL_SECTORS - PART_START; // 5088 sectors

const RSVD_SECS = 1;
const NUM_FATS = 2;
const FAT_SECS = 20; // 20 * 512 / 2 = 5120 FAT16 entries
const ROOT_ENTRIES = 512;
const ROOT_SECS = (ROOT_ENTRIES * 32) / SECTOR_SIZE; // 32 sectors
const DATA_START_REL = RSVD_SECS + NUM_FATS * FAT_SECS + ROOT_SECS; // 73
const DATA_CLUSTERS = PART_SECTORS - DATA_START_REL; // 5015 clusters (>= 4085 => FAT16)

function toCrlf(lines) {
	return Buffer.from(lines.join('\r\n') + '\r\n', 'ascii');
}

const FILES = [
	{
		name: 'AUTORUN.INF',
		data: toCrlf([
			'[autorun]',
			'open=SETUP.BAT',
			'shellexecute=BROWSERS.HTM',
			'label=vibeBox Guest Additions',
			'action=Install vibeBox Guest Additions & Networking Pack',
			'shell\\install=Install vibeBox Guest Additions',
			'shell\\install\\command=SETUP.BAT',
			'shell\\browsers=Open Retro Browser Launchpad',
			'shell\\browsers\\command=start BROWSERS.HTM',
		]),
	},
	{
		name: 'SETUP.BAT',
		data: toCrlf([
			'@ECHO OFF',
			'CLS',
			'ECHO ========================================================================',
			'ECHO   vibeBox Guest Additions & Networking Pack (Drive D:)',
			'ECHO ========================================================================',
			'ECHO.',
			'ECHO Virtual Hardware Active:',
			'ECHO   * Display  : VBoxSVGA / Bochs VBE (2D/3D Accelerated)',
			'ECHO   * Network  : NE2000 ISA (0x300 IRQ 11) + RTL8029AS PCI (10.0.2.15)',
			'ECHO   * Gateway  : 10.0.2.2:8080 (TLS 1.3 Offloading HTTP Proxy)',
			'ECHO.',
			'IF EXIST D:\\PROXY.REG IF EXIST %WINDIR%\\REGEDIT.EXE (',
			'  ECHO Applying vibeBox HTTP/TLS Gateway Proxy settings (10.0.2.2:8080)...',
			'  %WINDIR%\\REGEDIT.EXE /S D:\\PROXY.REG',
			'  ECHO Proxy configured for Internet Explorer.',
			')',
			'IF EXIST D:\\PROXY.REG IF EXIST C:\\WINDOWS\\REGEDIT.EXE (',
			'  C:\\WINDOWS\\REGEDIT.EXE /S D:\\PROXY.REG',
			')',
			'ECHO.',
			'ECHO Opening vibeBox Guest Additions & Retro Browser Launchpad...',
			'IF EXIST %WINDIR%\\COMMAND\\START.EXE %WINDIR%\\COMMAND\\START.EXE D:\\BROWSERS.HTM',
			'IF NOT EXIST %WINDIR%\\COMMAND\\START.EXE START D:\\BROWSERS.HTM',
			'ECHO.',
			'ECHO Done! See D:\\README.TXT for DOS, Win 3.1, and Win95-XP instructions.',
			'PAUSE',
		]),
	},
	{
		name: 'README.TXT',
		data: toCrlf([
			'========================================================================',
			'  vibeDOS / vibeBox Networking & Browser Overlay Pack (Drive D:)',
			'========================================================================',
			'',
			'Virtual Hardware Provided by vibeDOS:',
			'  * Legacy ISA NE2000 : I/O 0x300, IRQ 11 (works with DOS & Win 3.1)',
			'  * PCI RTL8029AS     : PCI 10EC:8029, BAR0 0xC100, IRQ 11 (Win95-XP)',
			'  * Virtual Gateway   : 10.0.2.2 (vibeOS Virtual Network)',
			'',
			'Network Addressing (DHCP or Static):',
			'  * Guest IP          : 10.0.2.15',
			'  * Subnet Mask       : 255.255.255.0',
			'  * Default Gateway   : 10.0.2.2',
			'  * DNS Server        : 10.0.2.3 (forwarded to 1.1.1.1 via gateway)',
			'  * HTTP/HTTPS Proxy  : 10.0.2.2:8080 (TLS 1.3 offloading gateway)',
			'',
			'How the 10.0.2.2:8080 Proxy Works:',
			'  Retro browsers (Win 3.1 Netscape/Opera, Win95/98 IE, DOS Lynx) do not',
			'  support modern TLS 1.3. Set your browser HTTP Proxy to 10.0.2.2 port',
			'  8080 and browse using http:// URLs. vibeDOS automatically upgrades',
			'  requests to modern HTTPS via gateway and returns clean HTTP/1.1 HTML.',
			'  Test it by opening http://10.0.2.2:8080/ or D:\\BROWSERS.HTM.',
			'',
			'Included Files on D:\\ :',
			'  BROWSERS.HTM  - Offline browser & driver launchpad (open in browser)',
			'  AUTOEXEC.BAT  - DOS packet driver + mTCP + proxy environment snippet',
			'  MTCP.CFG      - Pre-configured mTCP config (10.0.2.15 / 10.0.2.2)',
			'  TRUMPWSK.INI  - Pre-configured Trumpet Winsock 3.0 config (Win 3.1)',
			'  WATTCP.CFG    - Pre-configured WatTCP config (Lynx / Arachne DOS)',
			'  PROXY.REG     - Double-click on Win95/98/ME/NT4/2K/XP to set IE proxy',
			'  NETTEST.BAT   - Quick DOS connectivity check script',
			'',
			'Quick Setup by OS:',
			'  [DOS 6.22 / FreeDOS]',
			'    1. Load Crynwr packet driver: NE2000.COM 0x60 11 0x300',
			'    2. SET MTCPCFG=D:\\MTCP.CFG  (and SET WATTCP.CFG=D:\\)',
			'    3. Run DHCP or use the pre-set static IP 10.0.2.15.',
			'',
			'  [Windows 3.1 / WfW 3.11]',
			'    Option A (Trumpet Winsock): Load NE2000.COM 0x60 11 0x300 before',
			'      WIN, copy D:\\TRUMPWSK.INI into your Trumpet folder, and run WIN.',
			'    Option B (WfW 3.11 TCP/IP-32): Install "Novell NE2000 Compatible"',
			'      at I/O 300h, IRQ 11, enable DHCP or set 10.0.2.15 / 10.0.2.2.',
			'    In Netscape 4.08 or Opera 3.62, set HTTP Proxy = 10.0.2.2:8080.',
			'',
			'  [Windows 95 / 98 / ME / NT4 / 2000 / XP]',
			'    * PCI Realtek RTL8029(AS) / NE2000 Compatible is detected natively.',
			'    * DHCP assigns 10.0.2.15 automatically.',
			'    * Double-click D:\\PROXY.REG to enable 10.0.2.2:8080 in IE, then',
			'      open D:\\BROWSERS.HTM to grab RetroZilla, Mypal 68, or Supermium.',
		]),
	},
	{
		name: 'AUTOEXEC.BAT',
		data: toCrlf([
			'@ECHO OFF',
			'REM vibeDOS Networking Startup Snippet (ISA NE2000 at 0x300, IRQ 11)',
			'REM Copy NE2000.COM (Crynwr Packet Driver) to C:\\NET\\ or D:\\',
			'IF EXIST C:\\NET\\NE2000.COM C:\\NET\\NE2000.COM 0x60 11 0x300',
			'IF EXIST D:\\NE2000.COM D:\\NE2000.COM 0x60 11 0x300',
			'SET MTCPCFG=D:\\MTCP.CFG',
			'SET WATTCP.CFG=D:\\',
			'SET HTTP_PROXY=http://10.0.2.2:8080',
			'SET HTTPS_PROXY=http://10.0.2.2:8080',
			'ECHO vibeDOS network environment configured (10.0.2.15 / Proxy 10.0.2.2:8080).',
		]),
	},
	{
		name: 'MTCP.CFG',
		data: toCrlf([
			'# Pre-configured mTCP settings for vibeDOS (ISA NE2000 0x300 IRQ 11)',
			'PACKETINT 0x60',
			'HOSTNAME vibedos',
			'IPADDR 10.0.2.15',
			'NETMASK 255.255.255.0',
			'GATEWAY 10.0.2.2',
			'NAMESERVER 10.0.2.3',
			'MTU 1500',
		]),
	},
	{
		name: 'TRUMPWSK.INI',
		data: toCrlf([
			'[Trumpet Winsock]',
			'ip=10.0.2.15',
			'netmask=255.255.255.0',
			'gateway=10.0.2.2',
			'dns=10.0.2.3',
			'domain=vibeos.local',
			'vector=60',
			'mtu=1500',
			'rwin=8192',
			'mss=1460',
			'slip-enabled=0',
			'ppp-enabled=0',
			'use-bootp=0',
			'demand-load=0',
		]),
	},
	{
		name: 'WATTCP.CFG',
		data: toCrlf([
			'# Pre-configured WatTCP settings for DOS Lynx / Arachne / Bobcat',
			'my_ip = 10.0.2.15',
			'netmask = 255.255.255.0',
			'gateway = 10.0.2.2',
			'nameserver = 10.0.2.3',
			'domainslist = "vibeos.local"',
		]),
	},
	{
		name: 'PROXY.REG',
		data: toCrlf([
			'REGEDIT4',
			'',
			'[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings]',
			'"ProxyEnable"=dword:00000001',
			'"ProxyServer"="10.0.2.2:8080"',
			'"ProxyOverride"="<local>"',
		]),
	},
	{
		name: 'NETTEST.BAT',
		data: toCrlf([
			'@ECHO OFF',
			'ECHO === vibeDOS Network Diagnostics ===',
			'ECHO Guest IP : 10.0.2.15',
			'ECHO Gateway  : 10.0.2.2',
			'ECHO DNS      : 10.0.2.3',
			'ECHO Proxy    : http://10.0.2.2:8080',
			'ECHO.',
			'ECHO If mTCP is installed, try:',
			'ECHO   PING 10.0.2.2',
			'ECHO   HTGET -proxy 10.0.2.2:8080 http://10.0.2.2:8080/',
			'ECHO   HTGET -proxy 10.0.2.2:8080 http://example.com/',
		]),
	},
	{
		name: 'BROWSERS.HTM',
		data: toCrlf([
			'<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">',
			'<html>',
			'<head>',
			'<title>vibeDOS Browser &amp; Networking Launchpad (D:\\BROWSERS.HTM)</title>',
			'</head>',
			'<body bgcolor="#f4f4f0" text="#111111" link="#0000bb" vlink="#551a8b">',
			'<h1>vibeDOS Networking &amp; Browser Launchpad</h1>',
			'<p><b>Gateway Proxy:</b> <code>10.0.2.2:8080</code> (vibeOS TLS 1.3 Offloading Gateway)<br>',
			'<b>Guest IP:</b> <code>10.0.2.15</code> | <b>Gateway:</b> <code>10.0.2.2</code> | <b>DNS:</b> <code>10.0.2.3</code></p>',
			'<hr>',
			'<h2>1. Proxy Self-Test &amp; Retro Web</h2>',
			'<ul>',
			'<li><a href="http://10.0.2.2:8080/">vibeDOS Gateway Status Page (10.0.2.2:8080)</a></li>',
			'<li><a href="http://example.com/">Example Domain (HTTPS via 10.0.2.2:8080)</a></li>',
			'<li><a href="http://frogfind.com/">FrogFind Retro Search Engine</a></li>',
			'<li><a href="http://68k.news/">68k.news Minimal News</a></li>',
			'<li><a href="http://theoldnet.com/">The Old Net</a></li>',
			'</ul>',
			'<h2>2. Curated Browsers by Windows / DOS Version</h2>',
			'<p>All links below use plain <code>http://</code> so 16-bit and early 32-bit browsers can download them live through the <code>10.0.2.2:8080</code> TLS gateway proxy.</p>',
			'<table border="1" cellpadding="6" cellspacing="0" bgcolor="#ffffff">',
			'<tr bgcolor="#dddddd"><th>OS Target</th><th>Recommended Browser / Tool</th><th>Direct Download / Project Page</th></tr>',
			'<tr><td><b>Windows XP</b></td><td><b>Supermium</b> (Modern Chromium for XP)</td><td><a href="http://github.com/win32ss/supermium/releases">github.com/win32ss/supermium/releases</a></td></tr>',
			'<tr><td><b>Windows XP / 2000</b></td><td><b>Mypal 68</b> (Firefox 68 Quantum fork)</td><td><a href="http://github.com/Feodor2/Mypal68/releases">github.com/Feodor2/Mypal68/releases</a></td></tr>',
			'<tr><td><b>Win 95 / 98 / ME / NT4</b></td><td><b>RetroZilla 2.2</b> (TLS 1.2 + Gecko)</td><td><a href="http://github.com/rn10950/RetroZilla/releases">github.com/rn10950/RetroZilla/releases</a></td></tr>',
			'<tr><td><b>Windows 3.1 / WfW 3.11</b></td><td><b>Opera 3.62</b> (16-bit Win3.1 browser)</td><td><a href="http://winworldpc.com/product/opera/3x">winworldpc.com/product/opera/3x</a></td></tr>',
			'<tr><td><b>Windows 3.1 / WfW 3.11</b></td><td><b>Netscape Navigator 4.08</b> (16-bit)</td><td><a href="http://winworldpc.com/product/netscape-navigator/4x">winworldpc.com/product/netscape-navigator/4x</a></td></tr>',
			'<tr><td><b>DOS (6.22 / FreeDOS)</b></td><td><b>mTCP</b> (DHCP, HTGET, FTP, Telnet, Ping)</td><td><a href="http://www.brutman.com/mTCP/">www.brutman.com/mTCP/</a></td></tr>',
			'<tr><td><b>DOS (6.22 / FreeDOS)</b></td><td><b>Lynx for DOS</b> (Text Web Browser)</td><td><a href="http://invisible-island.net/lynx/">invisible-island.net/lynx/</a></td></tr>',
			'<tr><td><b>DOS / Win 3.1 Driver</b></td><td><b>Crynwr NE2000.COM</b> (ISA 0x300 IRQ 11)</td><td><a href="http://crynwr.com/drivers/">crynwr.com/drivers/</a></td></tr>',
			'<tr><td><b>Win 3.1 TCP/IP Stack</b></td><td><b>Trumpet Winsock 3.0</b></td><td><a href="http://winworldpc.com/product/trumpet-winsock/30">winworldpc.com/product/trumpet-winsock/30</a></td></tr>',
			'</table>',
			'<h2>3. Quick Setup Notes</h2>',
			'<ul>',
			'<li><b>DOS:</b> Run <code>NE2000.COM 0x60 11 0x300</code>, then copy <code>D:\\MTCP.CFG</code> or <code>D:\\WATTCP.CFG</code>.</li>',
			'<li><b>Win 3.1:</b> Copy <code>D:\\TRUMPWSK.INI</code> into your Trumpet Winsock directory, then set browser HTTP proxy to <code>10.0.2.2</code> port <code>8080</code>.</li>',
			'<li><b>Win 95-XP:</b> Double-click <code>D:\\PROXY.REG</code> to configure Internet Explorer proxy automatically.</li>',
			'</ul>',
			'</body>',
			'</html>',
		]),
	},
];

function encodeShortName(filename) {
	const [rawBase, rawExt = ''] = filename.toUpperCase().split('.');
	const base = rawBase.padEnd(8, ' ').slice(0, 8);
	const ext = rawExt.padEnd(3, ' ').slice(0, 3);
	return Buffer.from(base + ext, 'ascii');
}

function lbaToChs(lba) {
	const cyl = Math.floor(lba / (HEADS * SPT));
	const rem = lba % (HEADS * SPT);
	const head = Math.floor(rem / SPT);
	const sec = (rem % SPT) + 1;
	return [head & 0xFF, (sec & 0x3F) | ((cyl >> 2) & 0xC0), cyl & 0xFF];
}

function buildFat16Image() {
	const img = Buffer.alloc(TOTAL_SECTORS * SECTOR_SIZE, 0);

	// 1. MBR at LBA 0
	const partOff = 0x1BE;
	const startChs = lbaToChs(PART_START);
	const endChs = lbaToChs(TOTAL_SECTORS - 1);
	img[partOff + 0] = 0x00; // non-bootable data partition
	img[partOff + 1] = startChs[0];
	img[partOff + 2] = startChs[1];
	img[partOff + 3] = startChs[2];
	img[partOff + 4] = 0x04; // FAT16 < 32 MiB
	img[partOff + 5] = endChs[0];
	img[partOff + 6] = endChs[1];
	img[partOff + 7] = endChs[2];
	img.writeUInt32LE(PART_START, partOff + 8);
	img.writeUInt32LE(PART_SECTORS, partOff + 12);
	img[0x1FE] = 0x55;
	img[0x1FF] = 0xAA;

	// 2. FAT16 Boot Sector (VBR) at PART_START
	const vbrOff = PART_START * SECTOR_SIZE;
	img[vbrOff + 0] = 0xEB;
	img[vbrOff + 1] = 0x3C;
	img[vbrOff + 2] = 0x90;
	img.write('VIBEOS  ', vbrOff + 3, 8, 'ascii');
	img.writeUInt16LE(SECTOR_SIZE, vbrOff + 11); // BPB_BytsPerSec
	img[vbrOff + 13] = 1; // BPB_SecPerClus = 1 (512B clusters => 5015 clusters => FAT16)
	img.writeUInt16LE(RSVD_SECS, vbrOff + 14);
	img[vbrOff + 16] = NUM_FATS;
	img.writeUInt16LE(ROOT_ENTRIES, vbrOff + 17);
	img.writeUInt16LE(PART_SECTORS, vbrOff + 19);
	img[vbrOff + 21] = 0xF8; // Fixed disk
	img.writeUInt16LE(FAT_SECS, vbrOff + 22);
	img.writeUInt16LE(SPT, vbrOff + 24);
	img.writeUInt16LE(HEADS, vbrOff + 26);
	img.writeUInt32LE(PART_START, vbrOff + 28); // Hidden sectors
	img.writeUInt32LE(0, vbrOff + 32); // TotSec32
	img[vbrOff + 36] = 0x81; // Drive number (D:)
	img[vbrOff + 38] = 0x29; // Extended boot signature
	img.writeUInt32LE(0x56494245, vbrOff + 39); // Volume serial
	img.write('VIBEBOX_ADD', vbrOff + 43, 11, 'ascii');
	img.write('FAT16   ', vbrOff + 54, 8, 'ascii');
	img[vbrOff + 0x1FE] = 0x55;
	img[vbrOff + 0x1FF] = 0xAA;

	// 3. FAT tables
	const fat1Off = (PART_START + RSVD_SECS) * SECTOR_SIZE;
	const fat2Off = (PART_START + RSVD_SECS + FAT_SECS) * SECTOR_SIZE;
	const setFat = (cluster, val) => {
		img.writeUInt16LE(val & 0xFFFF, fat1Off + cluster * 2);
		img.writeUInt16LE(val & 0xFFFF, fat2Off + cluster * 2);
	};
	setFat(0, 0xFFF8);
	setFat(1, 0xFFFF);

	// 4. Root directory + Data clusters
	const rootOff = (PART_START + RSVD_SECS + NUM_FATS * FAT_SECS) * SECTOR_SIZE;
	const dataOff = (PART_START + DATA_START_REL) * SECTOR_SIZE;

	// Fixed DOS timestamp: 2026-12-10 12:00:00
	const dosTime = (12 << 11) | (0 << 5) | 0;
	const dosDate = ((2026 - 1980) << 9) | (12 << 5) | 10;

	// Entry 0: Volume label
	img.write('VIBEBOX_ADD', rootOff, 11, 'ascii');
	img[rootOff + 11] = 0x08; // Volume ID
	img.writeUInt16LE(dosTime, rootOff + 22);
	img.writeUInt16LE(dosDate, rootOff + 24);

	let dirIndex = 1;
	let nextCluster = 2;

	for (const file of FILES) {
		const size = file.data.length;
		const clustersNeeded = Math.max(1, Math.ceil(size / SECTOR_SIZE));
		if (nextCluster + clustersNeeded > DATA_CLUSTERS + 2) {
			throw new Error(`Image full while adding ${file.name}`);
		}
		const startCluster = nextCluster;
		for (let i = 0; i < clustersNeeded; i++) {
			const c = startCluster + i;
			setFat(c, i === clustersNeeded - 1 ? 0xFFFF : c + 1);
		}
		file.data.copy(img, dataOff + (startCluster - 2) * SECTOR_SIZE);

		const entOff = rootOff + dirIndex * 32;
		encodeShortName(file.name).copy(img, entOff);
		img[entOff + 11] = 0x20; // Archive
		img.writeUInt16LE(dosTime, entOff + 14);
		img.writeUInt16LE(dosDate, entOff + 16);
		img.writeUInt16LE(dosDate, entOff + 18);
		img.writeUInt16LE(dosTime, entOff + 22);
		img.writeUInt16LE(dosDate, entOff + 24);
		img.writeUInt16LE(startCluster, entOff + 26);
		img.writeUInt32LE(size, entOff + 28);

		dirIndex++;
		nextCluster += clustersNeeded;
	}

	return img;
}

const image = buildFat16Image();
mkdirSync(dirname(OUT_PATH), { recursive: true });
writeFileSync(OUT_PATH, image);
console.log(
	`Generated ${OUT_PATH} (${image.length} bytes, ${DATA_CLUSTERS} FAT16 clusters, ${FILES.length} files).`
);
