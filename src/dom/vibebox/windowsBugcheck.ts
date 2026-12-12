// Era-accurate Windows BugCheck (BSOD) DOM renderer for all 16 Windows editions
// supported by vibeBox (Win 1.x through Win 11). Used when a Windows VM encounters
// a boot, restore, disk, or engine error so failures present as authentic Windows
// stop screens matching the guest OS era.

import type { WindowsBootSplashKind } from './osBootSplash';

export type WindowsBugcheckEra =
	| 'win9x'
	| 'winnt'
	| 'win2k'
	| 'winxp'
	| 'win81'
	| 'win10'
	| 'win11';

export interface WindowsBugcheckInfo {
	readonly stopCodeHex: string;
	readonly stopCodeName: string;
	readonly params: readonly [string, string, string, string];
	readonly detail: string;
	readonly failedModule: string;
	readonly exceptionCode: string;
	readonly exceptionAddr: string;
}

const KNOWN_STOP_CODES: ReadonlyArray<{
	readonly name: string;
	readonly hex: string;
	readonly module: string;
	readonly exc: string;
}> = [
	{ name: 'INACCESSIBLE_BOOT_DEVICE', hex: '0x0000007B', module: 'atapi.sys', exc: '0E' },
	{ name: 'UNMOUNTABLE_BOOT_VOLUME', hex: '0x000000ED', module: 'ntfs.sys', exc: '0E' },
	{ name: 'KERNEL_DATA_INPAGE_ERROR', hex: '0x0000007A', module: 'ntoskrnl.exe', exc: '0E' },
	{ name: 'IRQL_NOT_LESS_OR_EQUAL', hex: '0x0000000A', module: 'ntoskrnl.exe', exc: '0E' },
	{ name: 'PAGE_FAULT_IN_NONPAGED_AREA', hex: '0x00000050', module: 'ntoskrnl.exe', exc: '0E' },
	{ name: 'KMODE_EXCEPTION_NOT_HANDLED', hex: '0x0000001E', module: 'ntoskrnl.exe', exc: '0D' },
	{ name: 'SYSTEM_THREAD_EXCEPTION_NOT_HANDLED', hex: '0x0000007E', module: 'ntoskrnl.exe', exc: '0D' },
	{ name: 'CRITICAL_PROCESS_DIED', hex: '0x000000EF', module: 'ntoskrnl.exe', exc: '0E' },
	{ name: 'MEMORY_MANAGEMENT', hex: '0x0000001A', module: 'ntoskrnl.exe', exc: '0E' },
	{ name: 'BAD_POOL_HEADER', hex: '0x00000019', module: 'ntoskrnl.exe', exc: '0E' },
	{ name: 'BAD_POOL_CALLER', hex: '0x000000C2', module: 'ntoskrnl.exe', exc: '0E' },
	{ name: 'DRIVER_IRQL_NOT_LESS_OR_EQUAL', hex: '0x000000D1', module: 'atapi.sys', exc: '0E' },
	{ name: 'NTFS_FILE_SYSTEM', hex: '0x00000024', module: 'ntfs.sys', exc: '0E' },
	{ name: 'FAT_FILE_SYSTEM', hex: '0x00000023', module: 'fastfat.sys', exc: '0E' },
	{ name: 'UNEXPECTED_KERNEL_MODE_TRAP', hex: '0x0000007F', module: 'ntoskrnl.exe', exc: '06' },
	{ name: 'MACHINE_CHECK_EXCEPTION', hex: '0x0000009C', module: 'hal.dll', exc: '0D' },
	{ name: 'CLOCK_WATCHDOG_TIMEOUT', hex: '0x00000101', module: 'hal.dll', exc: '0D' },
	{ name: 'WHEA_UNCORRECTABLE_ERROR', hex: '0x00000124', module: 'hal.dll', exc: '0D' },
	{ name: 'HAL_INITIALIZATION_FAILED', hex: '0x0000005C', module: 'hal.dll', exc: '0D' },
];

export function getBugcheckEra(kind: WindowsBootSplashKind): WindowsBugcheckEra {
	switch (kind) {
		case 'win1':
		case 'win2':
		case 'win30':
		case 'win31':
		case 'win95':
		case 'win98':
		case 'winme':
			return 'win9x';
		case 'winnt31':
		case 'winnt35':
		case 'winnt4':
			return 'winnt';
		case 'win2k':
			return 'win2k';
		case 'winxp':
		case 'win7':
			return 'winxp';
		case 'win81':
			return 'win81';
		case 'win10':
			return 'win10';
		case 'win11':
			return 'win11';
	}
}

function sanitizeErrorDetail(raw: string): string {
	const cleaned = raw
		.replace(/^Boot error:\s*/i, '')
		.replace(/[\r\n]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!cleaned) return 'Boot device or system image could not be initialized.';
	return cleaned.length > 220 ? `${cleaned.slice(0, 217)}...` : cleaned;
}

function hashToHex32(input: string, seed: number): string {
	let h = seed >>> 0;
	for (let i = 0; i < input.length; i++) {
		h = Math.imul(h ^ input.charCodeAt(i), 0x01000193) >>> 0;
	}
	return `0x${h.toString(16).toUpperCase().padStart(8, '0')}`;
}

export function mapBootErrorToBugcheck(errorText: string): WindowsBugcheckInfo {
	const detail = sanitizeErrorDetail(errorText);
	const upper = detail.toUpperCase();
	const lower = detail.toLowerCase();

	let stopCodeName = 'INACCESSIBLE_BOOT_DEVICE';
	let stopCodeHex = '0x0000007B';
	let failedModule = 'atapi.sys';
	let exceptionCode = '0E';

	const explicitName = KNOWN_STOP_CODES.find((entry) => upper.includes(entry.name));
	const hexMatch = detail.match(/\b0x([0-9a-f]{2,8})\b/i);
	const explicitHex = hexMatch
		? `0x${hexMatch[1].toUpperCase().padStart(8, '0')}`
		: null;

	if (explicitName) {
		stopCodeName = explicitName.name;
		stopCodeHex = explicitHex ?? explicitName.hex;
		failedModule = explicitName.module;
		exceptionCode = explicitName.exc;
	} else if (explicitHex) {
		const byHex = KNOWN_STOP_CODES.find((entry) => entry.hex === explicitHex);
		stopCodeHex = explicitHex;
		if (byHex) {
			stopCodeName = byHex.name;
			failedModule = byHex.module;
			exceptionCode = byHex.exc;
		}
	} else if (
		/\b(restore|snapshot|saved\s+state|vds1|corrupt|checksum|brotli|decompress|invalid\s+state)\b/.test(lower)
	) {
		stopCodeName = 'KERNEL_DATA_INPAGE_ERROR';
		stopCodeHex = '0x0000007A';
		failedModule = 'ntoskrnl.exe';
		exceptionCode = '0E';
	} else if (
		/\b(memory|oom|out\s+of\s+memory|alloc|sharedarraybuffer|rangeerror)\b/.test(lower)
	) {
		stopCodeName = 'MEMORY_MANAGEMENT';
		stopCodeHex = '0x0000001A';
		failedModule = 'ntoskrnl.exe';
		exceptionCode = '0E';
	} else if (/\b(timeout|timed\s+out|watchdog|unresponsive)\b/.test(lower)) {
		stopCodeName = 'CLOCK_WATCHDOG_TIMEOUT';
		stopCodeHex = '0x00000101';
		failedModule = 'hal.dll';
		exceptionCode = '0D';
	} else if (
		/\b(worker|wasm|unreachable|panic|abort|trap|exception|crash|terminated)\b/.test(lower)
	) {
		stopCodeName = 'KMODE_EXCEPTION_NOT_HANDLED';
		stopCodeHex = '0x0000001E';
		failedModule = 'ntoskrnl.exe';
		exceptionCode = '0D';
	} else if (
		/\b(disk|vpack|image|sector|volume|storage|boot|iso|cdrom|floppy|fetch|network|http|404|502|503|failed\s+to\s+load)\b/.test(
			lower
		)
	) {
		stopCodeName = 'INACCESSIBLE_BOOT_DEVICE';
		stopCodeHex = '0x0000007B';
		failedModule = /\b(ntfs|volume)\b/.test(lower) ? 'ntfs.sys' : 'atapi.sys';
		exceptionCode = '0E';
	}

	const p1 = hashToHex32(detail, 0xf78d2524);
	const p2 = '0xC0000034';
	const p3 = '0x00000000';
	const p4 = '0x00000000';
	const addrOffset = hashToHex32(detail, 0xc0011e36).slice(2);

	return {
		stopCodeHex,
		stopCodeName,
		params: [p1, p2, p3, p4],
		detail,
		failedModule,
		exceptionCode,
		exceptionAddr: `0028:${addrOffset}`,
	};
}

function makeDiv(className: string, text?: string): HTMLDivElement {
	const el = document.createElement('div');
	el.className = className;
	if (text !== undefined) el.textContent = text;
	return el;
}

function makeSpan(className: string, text: string): HTMLSpanElement {
	const el = document.createElement('span');
	el.className = className;
	el.textContent = text;
	return el;
}

function makeSvgNode(tag: string): Element {
	if (typeof document.createElementNS === 'function') {
		return document.createElementNS('http://www.w3.org/2000/svg', tag);
	}
	return document.createElement(tag);
}

// 21x21 version-1 QR pattern (white background with #0078D7 modules) matching real
// Windows 10/11 stop screen QR code proportions and finder patterns.
const QR_SIZE = 21;
const QR_DATA_ROWS: readonly string[] = [
	'111111101011001111111',
	'100000100100101000001',
	'101110101101001011101',
	'101110100011101011101',
	'101110101001001011101',
	'100000100110101000001',
	'111111101010101111111',
	'000000001101000000000',
	'101101110010110110010',
	'010010001101001001101',
	'110110110110110110100',
	'001001001001001001011',
	'101110111011101110110',
	'000000001010010001001',
	'111111100101101100110',
	'100000101010010011001',
	'101110101101101110100',
	'101110100010010001011',
	'101110101101101010110',
	'100000100010010101001',
	'111111101101101100101',
];

function createModernQrSvg(): Element {
	const svg = makeSvgNode('svg');
	svg.setAttribute('class', 'vb-bsod-qr-svg');
	svg.setAttribute('viewBox', `0 0 ${QR_SIZE + 2} ${QR_SIZE + 2}`);
	svg.setAttribute('width', '96');
	svg.setAttribute('height', '96');
	svg.setAttribute('role', 'img');
	svg.setAttribute('aria-label', 'Windows stop code QR code');

	const bg = makeSvgNode('rect');
	bg.setAttribute('x', '0');
	bg.setAttribute('y', '0');
	bg.setAttribute('width', String(QR_SIZE + 2));
	bg.setAttribute('height', String(QR_SIZE + 2));
	bg.setAttribute('fill', '#ffffff');
	svg.appendChild(bg);

	const parts: string[] = [];
	for (let y = 0; y < QR_SIZE; y++) {
		const row = QR_DATA_ROWS[y];
		for (let x = 0; x < QR_SIZE; x++) {
			if (row[x] === '1') {
				parts.push(`M${x + 1} ${y + 1}h1v1h-1z`);
			}
		}
	}
	const path = makeSvgNode('path');
	path.setAttribute('d', parts.join(''));
	path.setAttribute('fill', '#0078D7');
	svg.appendChild(path);
	return svg;
}

function buildWin9xBugcheck(root: HTMLDivElement, info: WindowsBugcheckInfo): void {
	const inner = makeDiv('vb-bsod-win9x-inner');

	const header = makeDiv('vb-bsod-win9x-header');
	header.appendChild(makeSpan('vb-bsod-win9x-badge', ' Windows '));

	const body = makeDiv('vb-bsod-win9x-body');
	body.append(
		makeDiv(
			'vb-bsod-line',
			`A fatal exception ${info.exceptionCode} has occurred at ${info.exceptionAddr} in VXD VMM(01) + 00010E36. The current application will be terminated.`
		),
		makeDiv('vb-bsod-line vb-bsod-gap', '*  Press any key to terminate the current application.'),
		makeDiv(
			'vb-bsod-line',
			'*  Press CTRL+ALT+DEL again to restart your computer. You will lose any unsaved information in all applications.'
		),
		makeDiv(
			'vb-bsod-line vb-bsod-gap vb-bsod-detail',
			`STOP: ${info.stopCodeHex} ${info.stopCodeName} - ${info.detail}`
		)
	);

	const footer = makeDiv('vb-bsod-win9x-footer');
	footer.append(
		makeSpan('vb-bsod-prompt', 'Press any key to continue '),
		makeSpan('vb-bsod-cursor', '_')
	);

	inner.append(header, body, footer);
	root.appendChild(inner);
}

function ntVersionMeta(kind: WindowsBootSplashKind): { header: string; sysver: string } {
	if (kind === 'winnt31') {
		return {
			header: 'Windows NT Version 3.1 (Build 528)',
			sysver: '0xf0000210',
		};
	}
	if (kind === 'winnt35') {
		return {
			header: 'Windows NT Version 3.51 (Build 1057: Service Pack 5)',
			sysver: '0xf0000421',
		};
	}
	return {
		header: 'Windows NT Version 4.0 (Build 1381: Service Pack 6)',
		sysver: '0xf0000565',
	};
}

function buildWinNtBugcheck(
	root: HTMLDivElement,
	kind: WindowsBootSplashKind,
	info: WindowsBugcheckInfo
): void {
	const meta = ntVersionMeta(kind);
	const inner = makeDiv('vb-bsod-nt-inner');

	const driverTable = [
		'Dll Base DateStmp - Name               Dll Base DateStmp - Name',
		'80100000 384d9b17 - ntoskrnl.exe       80001000 37d8c520 - hal.dll',
		'80010000 37b1a402 - atapi.sys          80018000 37b1a418 - scsiport.sys',
		'80024000 37b1a440 - disk.sys           8002c000 37b1a464 - class2.sys',
	].join('\n');

	const pre = document.createElement('pre');
	pre.className = 'vb-bsod-nt-table';
	pre.textContent = driverTable;

	inner.append(
		makeDiv('vb-bsod-line', `*** STOP: ${info.stopCodeHex} (${info.params.join(',')})`),
		makeDiv('vb-bsod-line', info.stopCodeName),
		makeDiv('vb-bsod-line vb-bsod-detail', `*** ${info.failedModule} - ${info.detail}`),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			`CPUID:GenuineIntel 6.8.1 irql:1f  SYSVER ${meta.sysver}  (${meta.header})`
		),
		pre,
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			'Restart and set the recovery options in the system control panel or the /CRASHDEBUG system start option.'
		)
	);

	root.appendChild(inner);
}

function buildWin2kBugcheck(root: HTMLDivElement, info: WindowsBugcheckInfo): void {
	const inner = makeDiv('vb-bsod-win2k-inner');
	inner.append(
		makeDiv('vb-bsod-line', `*** STOP: ${info.stopCodeHex} (${info.params.join(',')})`),
		makeDiv('vb-bsod-line', info.stopCodeName),
		makeDiv('vb-bsod-line vb-bsod-gap vb-bsod-detail', `*** ${info.failedModule} - ${info.detail}`),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			"If this is the first time you've seen this Stop error screen, restart your computer. If this screen appears again, follow these steps:"
		),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			'Check for viruses on your computer. Remove any newly installed hard drives or hard drive controllers. Check your hard drive to make sure it is properly configured and terminated. Run CHKDSK /F to check for hard drive corruption, and then restart your computer.'
		),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			'Refer to your Getting Started manual for more information on troubleshooting Stop errors.'
		),
		makeDiv('vb-bsod-line vb-bsod-gap', 'Beginning dump of physical memory')
	);
	root.appendChild(inner);
}

function buildWinXpBugcheck(root: HTMLDivElement, info: WindowsBugcheckInfo): void {
	const inner = makeDiv('vb-bsod-winxp-inner');
	inner.append(
		makeDiv(
			'vb-bsod-line',
			'A problem has been detected and Windows has been shut down to prevent damage to your computer.'
		),
		makeDiv('vb-bsod-line vb-bsod-gap', info.stopCodeName),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			"If this is the first time you've seen this Stop error screen, restart your computer. If this screen appears again, follow these steps:"
		),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			'Check to make sure any new hardware or software is properly installed. If this is a new installation, ask your hardware or software manufacturer for any Windows updates you might need.'
		),
		makeDiv(
			'vb-bsod-line vb-bsod-gap',
			'If problems continue, disable or remove any newly installed hardware or software. Disable BIOS memory options such as caching or shadowing.'
		),
		makeDiv('vb-bsod-line vb-bsod-gap', 'Technical information:'),
		makeDiv('vb-bsod-line', `*** STOP: ${info.stopCodeHex} (${info.params.join(', ')})`),
		makeDiv('vb-bsod-line vb-bsod-detail', `*** ${info.failedModule} - ${info.detail}`),
		makeDiv('vb-bsod-line vb-bsod-gap', 'Collecting data for crash dump ...')
	);
	root.appendChild(inner);
}

function buildWin81Bugcheck(root: HTMLDivElement, info: WindowsBugcheckInfo): void {
	const inner = makeDiv('vb-bsod-modern-inner vb-bsod-win81-inner');
	inner.append(
		makeDiv('vb-bsod-sad', ':('),
		makeDiv(
			'vb-bsod-modern-lead',
			"Your PC ran into a problem and needs to restart. We're just collecting some error info, and then we'll restart for you."
		),
		makeDiv('vb-bsod-modern-progress', '0% complete'),
		makeDiv(
			'vb-bsod-win81-stop',
			`If you'd like to know more, you can search online later for this error: ${info.stopCodeName}`
		),
		makeDiv('vb-bsod-modern-detail vb-bsod-detail', info.detail)
	);
	root.appendChild(inner);
}

function buildWin10Or11Bugcheck(
	root: HTMLDivElement,
	era: 'win10' | 'win11',
	info: WindowsBugcheckInfo
): void {
	const inner = makeDiv(`vb-bsod-modern-inner vb-bsod-${era}-inner`);
	const subject = era === 'win11' ? 'Your device' : 'Your PC';

	const qrRow = makeDiv('vb-bsod-qr-row');
	const qrWrap = makeDiv('vb-bsod-qr-wrap');
	qrWrap.appendChild(createModernQrSvg());

	const qrText = makeDiv('vb-bsod-qr-text');
	qrText.append(
		makeDiv(
			'vb-bsod-qr-link',
			'For more information about this issue and possible fixes, visit https://www.windows.com/stopcode'
		),
		makeDiv('vb-bsod-qr-support', 'If you call a support person, give them this info:'),
		makeDiv('vb-bsod-qr-stop', `Stop code: ${info.stopCodeName}`),
		makeDiv('vb-bsod-qr-failed vb-bsod-detail', `What failed: ${info.detail}`)
	);

	qrRow.append(qrWrap, qrText);

	inner.append(
		makeDiv('vb-bsod-sad', ':('),
		makeDiv(
			'vb-bsod-modern-lead',
			`${subject} ran into a problem and needs to restart. We're just collecting some error info, and then we'll restart for you.`
		),
		makeDiv('vb-bsod-modern-progress', '0% complete'),
		qrRow
	);
	root.appendChild(inner);
}

export function renderWindowsBugcheck(
	kind: WindowsBootSplashKind,
	errorText: string
): HTMLDivElement {
	const era = getBugcheckEra(kind);
	const info = mapBootErrorToBugcheck(errorText);

	const root = document.createElement('div');
	root.className = `vb-bsod vb-bsod-era-${era} vb-bsod-kind-${kind}`;
	root.setAttribute('data-era', era);
	root.setAttribute('data-kind', kind);
	root.setAttribute('data-stop-code', info.stopCodeName);
	root.setAttribute('data-stop-hex', info.stopCodeHex);
	root.style.pointerEvents = 'none';
	root.style.cursor = 'inherit';

	switch (era) {
		case 'win9x':
			buildWin9xBugcheck(root, info);
			break;
		case 'winnt':
			buildWinNtBugcheck(root, kind, info);
			break;
		case 'win2k':
			buildWin2kBugcheck(root, info);
			break;
		case 'winxp':
			buildWinXpBugcheck(root, info);
			break;
		case 'win81':
			buildWin81Bugcheck(root, info);
			break;
		case 'win10':
		case 'win11':
			buildWin10Or11Bugcheck(root, era, info);
			break;
	}

	return root;
}
