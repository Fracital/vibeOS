// Live VM Disk Registry and Mount Bridge for vibeOS.
// Every vibeBox VM appears under /mnt/vm: its primary volume at /mnt/vm/<vmId> and each other
// disk or partition at /mnt/vm/<vmId>.<suffix> (supporting FAT12/16/32, NTFS, exFAT,
// ext2/3/4 over cached BlockDevice reads). Routes .exe launches to vibeDOS Suite (Win32 HLE)
// with C:\ = VM disk and Z:\ = vibeOS root (/), and stages non-EXE files to native vibeOS apps.
//
// What a volume shows: a stopped VM's disk as its next start will see it, the base image
// with the sectors the guest wrote laid over it, taken from the saved state that start
// restores (vmSnapshotOverlay.ts). A running VM's primary disk reads through the live disk
// bridge of its worker, copy-on-write sectors included; its other disks show the stopped view.
// Nothing is read from a disk until a listing or a file read needs it.
//
// Write policy: VM volumes are read-only to the desktop (GVfs, the file manager, copy and
// drag), running or stopped. The VM reads only base + sector overlay, and there is no NTFS
// or FAT writer that could put host files into that sector overlay, so a host-side file
// overlay would show files the guest never sees. The in-memory file overlay on the mount
// object stays for the Win32 HLE prefix sync (prefixManager.ts), which runs programs against
// it and never claims the guest sees those files.

import type { DesktopAPI } from './types';
import {
	emitVmMountsChanged,
	vibeBoxStore,
	type VmConfig,
	type VmOsFamily,
	type VmState,
	type VmStorageSlot,
} from './vibebox/model';
import type { VmSession } from './vibebox/session';
import type { BlockDevice, DiskFilesystem, DiskStat, DiskStatfs } from '../storage/fs/blockDevice';
import type { CatalogExtentBlockDevice } from './vibebox/core/catalogExtentBlockDevice';
import type { DwmStyleProfile } from '../nt/x86hle/dwmCompositor';
import type { Win32WindowsTheme } from '../nt/x86hle/htmlRenderer';
import type { NtFsLike, NtFsStat } from '../nt/types';
import {
	DEFAULT_PE_STUB_PACK_URL,
	PE_IMAGE_FILE_DLL,
	getLoadedPeStubRegistry,
	getPeStubRegistry,
	type PeStubEntry,
	type PeStubExportTuple,
	type PeStubRegistry,
	type PeStubVersionInfo,
} from '../nt/peStubPack';
import { gvfsManager } from '../gvfs/manager';
import type { GVfsBackend, GVfsChangeEvent, GVfsStat, GVfsStatFs } from '../gvfs/types';
import { brotliDecode } from './vibebox/core/brotliDecode';
import {
	OverlayBlockDevice,
	loadSidecarDirs,
	loadVmSectorOverlay,
	sidecarIcon,
	vmResumeState,
	vmStateSidecar,
	type SidecarDirs,
	type VmStateSidecar,
} from './vmSnapshotOverlay';

export const VM_MOUNT_ROOT = '/mnt/vm';
export const DEFAULT_VM_DISK_ICON = 'devices/16/drive-harddisk.png';
const DEFAULT_REMOTE_CHUNK_SIZE = 262_144;
const REMOTE_CACHE_MAX_CHUNKS = 256;
const LIVE_DISK_CHUNK_SIZE = 65_536;
const LIVE_DISK_MAX_RPC_BYTES = 262_144;
const LIVE_DISK_CACHE_MAX_CHUNKS = 128;
const DEFAULT_WINE_PREFIX = '/home/user/.wine';

export interface VmDiskStat {
	isFile: boolean;
	isDirectory: boolean;
	size: number;
	mtimeMs: number;
}

export interface VmDiskDirEntry {
	name: string;
	path: string;
	relPath: string;
	directory: boolean;
	size: number;
	modified: number;
}

// one disk or partition of a VM. The primary volume (the boot disk's OS partition) keeps the
// VM id as its key, so /mnt/vm/<vmId> and C:\ mean what they always did
export interface VmVolumeInfo {
	readonly key: string;
	readonly ownerVmId: string;
	readonly slotKind: 'fda' | 'hda' | 'cdrom';
	// index in the disk's partition table, null for the whole disk or the automatic choice
	readonly partitionIndex: number | null;
	readonly primary: boolean;
	readonly letter: string | null;
	readonly label: string;
}

export interface VmDiskListOptions {
	// the pre-baked index of the base image when it has the path: a fast first answer that
	// can miss what the guest wrote; the file manager follows it with an exact listing
	fast?: boolean;
}

export interface MountedVmDisk {
	readonly vmId: string;
	readonly ownerVmId: string;
	readonly volume: VmVolumeInfo;
	// identity of the bytes behind the volume, for caches keyed by disk content
	readonly diskId: string;
	// the disk has been opened (filesystem read); eject() closes it again
	readonly isOpen: boolean;
	// listings and reads can differ from the pre-baked base image index
	readonly mayDifferFromIndex: boolean;
	readonly readOnly: true;
	readonly name: string;
	readonly displayLabel: string;
	readonly mountPath: string;
	readonly osFamily: VmOsFamily;
	readonly osLabel: string;
	readonly dwmStyle: DwmStyleProfile;
	readonly winTheme: Win32WindowsTheme;
	readonly icon: string;
	readonly dimmedIcon?: string;
	readonly slot?: VmStorageSlot;
	readonly liveBridge?: boolean;
	fsType?: string;
	listDir(relPath?: string, options?: VmDiskListOptions): Promise<VmDiskDirEntry[]>;
	stat(relPath?: string, options?: VmDiskListOptions): Promise<VmDiskStat>;
	readFile(relPath: string): Promise<Uint8Array>;
	readFileRange(relPath: string, offset: number, length: number): Promise<Uint8Array>;
	// the program icon prebuilt for the state the VM resumes (PNG bytes, null when the
	// program has none, undefined when not prebuilt)
	prebuiltIcon?(relPath: string): Promise<Uint8Array | null | undefined>;
	eject(): void;
	writeFile?(relPath: string, data: Uint8Array): Promise<void>;
	mkdir?(relPath: string): Promise<void>;
	rm?(relPath: string, recursive?: boolean): Promise<void>;
	rename?(fromRelPath: string, toRelPath: string): Promise<void>;
	statfs?(): Promise<DiskStatfs>;
	invalidateCache?(): void;
	exists(relPath: string): Promise<boolean>;
}

export interface RegisterRunningVmDiskOptions {
	blockDevice?: BlockDevice;
	fs?: DiskFilesystem;
	session?: VmSession;
	icon?: string;
	volume?: VmVolumeInfo;
}

export interface ParsedVmMountPath {
	vmId: string;
	relPath: string;
	mount: MountedVmDisk | undefined;
}

export type VmDiskOpenRoute =
	| { kind: 'win32-exe'; vmId: string; relPath: string; winPath: string }
	| { kind: 'image'; vmId: string; relPath: string }
	| { kind: 'html'; vmId: string; relPath: string }
	| { kind: 'text'; vmId: string; relPath: string }
	| { kind: 'open-with'; vmId: string; relPath: string };

export interface OpenVmDiskFileHandlers {
	launchWin32Exe?: (api: DesktopAPI, mount: MountedVmDisk, relPath: string) => unknown | Promise<unknown>;
	openStagedApp?: (appId: string, args: string[]) => boolean | Promise<boolean>;
	openWith?: (api: DesktopAPI, stagedPath: string) => unknown | Promise<unknown>;
	stageFile?: (mount: MountedVmDisk, relPath: string) => Promise<string>;
}

const WIN32_EXEC_RE = /\.(exe|com|bat|scr)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|bmp|webp|svg|ico)$/i;
const HTML_EXT_RE = /\.(html?|xhtml)$/i;
const TEXT_EXT_RE = /\.(txt|ini|cfg|conf|inf|log|md|json|xml|csv|reg|cmd|ps1|sh|c|h|cpp|hpp|js|mjs|ts|css|py|yml|yaml)$/i;

export function normalizePosix(path: string): string {
	const raw = path.replace(/\\/g, '/');
	const parts = raw.split('/');
	const out: string[] = [];
	for (const part of parts) {
		if (!part || part === '.') continue;
		if (part === '..') {
			out.pop();
		} else {
			out.push(part);
		}
	}
	return '/' + out.join('/');
}

export function normalizeVmRelPath(relPath = '/'): string {
	const cleaned = relPath.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '');
	return normalizePosix(cleaned);
}

export function isWin32ExecutableName(name: string): boolean {
	return WIN32_EXEC_RE.test(name.trim());
}

export function isVmMountPath(path: string): boolean {
	const norm = normalizePosix(path);
	return norm === VM_MOUNT_ROOT || norm.startsWith(`${VM_MOUNT_ROOT}/`);
}

export function parseVmMountPath(path: string): ParsedVmMountPath | null {
	const norm = normalizePosix(path);
	if (!norm.startsWith(`${VM_MOUNT_ROOT}/`)) return null;
	const rest = norm.slice(VM_MOUNT_ROOT.length + 1);
	if (!rest) return null;
	const slash = rest.indexOf('/');
	const vmId = slash >= 0 ? rest.slice(0, slash) : rest;
	const relPath = slash >= 0 ? normalizePosix(rest.slice(slash)) : '/';
	if (!vmId) return null;
	return {
		vmId,
		relPath,
		mount: mountedDisks.get(vmId),
	};
}

export function vmMountPathToWinPath(mountPathOrVmId: string, relPath?: string): string {
	let rel: string;
	if (relPath !== undefined) {
		rel = normalizeVmRelPath(relPath);
	} else {
		const parsed = parseVmMountPath(mountPathOrVmId);
		rel = parsed ? parsed.relPath : normalizeVmRelPath(mountPathOrVmId);
	}
	if (rel === '/') return 'C:\\';
	return `C:\\${rel.slice(1).replace(/\//g, '\\')}`;
}

export function winPathToVmMountPath(vmId: string, winPath: string): string {
	const stripped = winPath
		.trim()
		.replace(/^\\\\\?\\|^\\\?\?\\/, '')
		.replace(/^[A-Za-z]:/, '')
		.replace(/\\/g, '/');
	const rel = normalizePosix(stripped);
	return rel === '/' ? `${VM_MOUNT_ROOT}/${vmId}` : `${VM_MOUNT_ROOT}/${vmId}${rel}`;
}

export function posixToZDrivePath(posixPath: string): string {
	const norm = normalizePosix(posixPath);
	if (norm === '/') return 'Z:\\';
	return `Z:\\${norm.slice(1).replace(/\//g, '\\')}`;
}

export function zDrivePathToPosix(winPath: string): string | null {
	const cleaned = winPath.trim().replace(/^\\\\\?\\|^\\\?\?\\/, '');
	const match = /^([A-Za-z]):(.*)$/.exec(cleaned);
	if (!match || match[1].toUpperCase() !== 'Z') return null;
	const rest = match[2].replace(/\\/g, '/');
	return normalizePosix(rest || '/');
}

export function cleanVmLabel(name: string): string {
	return (
		name
			.replace(/\s*\((?:vibeDOS|v86|Tiny[^)]*|x86|x64|32-bit|64-bit|SMP)\)\s*/gi, ' ')
			.replace(/\s+\b(?:Professional|Workstation|Home Edition|Enterprise)\b\s*$/i, '')
			.replace(/\s{2,}/g, ' ')
			.trim() ||
		name.trim() ||
		'Windows VM'
	);
}

// High-resolution crisp 64x64 vector OS logo icons that scale cleanly at 16px, 24px, 32px, and 64px
// in Thunar's Devices sidebar and vibeBox without pixelation or muddy downsampling.
const wrapOsIconSvg = (body: string, dimmed: boolean): string => {
	const filter = dimmed ? '<defs><filter id="d"><feColorMatrix type="saturate" values="0.25"/></filter></defs>' : '';
	const content = dimmed ? `<g opacity="0.46" filter="url(#d)">${body}</g>` : body;
	return (
		'data:image/svg+xml,' +
		encodeURIComponent(
			`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">${filter}${content}</svg>`
		)
	);
};

// Windows 1.01: classic teal asymmetric 4-pane perspective window logo (#00A8B8).
const WIN101_ICON_BODY =
	'<defs><linearGradient id="w1" x1="0" y1="0" x2="1" y2="1">' +
	'<stop offset="0%" stop-color="#22c8d8"/><stop offset="100%" stop-color="#008fa0"/>' +
	'</linearGradient></defs>' +
	'<rect x="5" y="9" width="54" height="46" rx="2" fill="#004d58"/>' +
	'<rect x="8" y="12" width="17" height="20" fill="url(#w1)"/>' +
	'<rect x="28" y="12" width="28" height="20" fill="url(#w1)"/>' +
	'<rect x="8" y="35" width="17" height="17" fill="#0094a4"/>' +
	'<rect x="28" y="35" width="28" height="17" fill="#0aa8b8"/>';

// Windows 2.03: authentic light-blue asymmetric 4-pane window logo (#38A8E8).
const WIN203_ICON_BODY =
	'<defs><linearGradient id="w2" x1="0" y1="0" x2="1" y2="1">' +
	'<stop offset="0%" stop-color="#5cc4ff"/><stop offset="100%" stop-color="#228cd0"/>' +
	'</linearGradient></defs>' +
	'<rect x="5" y="9" width="54" height="46" rx="2" fill="#134a78"/>' +
	'<rect x="8" y="12" width="19" height="17" fill="url(#w2)"/>' +
	'<rect x="30" y="12" width="26" height="17" fill="url(#w2)"/>' +
	'<rect x="8" y="32" width="19" height="20" fill="#2c98dc"/>' +
	'<rect x="30" y="32" width="26" height="20" fill="#3eb0f2"/>';

// Windows 3.0: classic blue-and-white 4-pane window frame logo with navy title bar.
const WIN30_ICON_BODY =
	'<rect x="5" y="8" width="54" height="48" rx="2" fill="#184a8c"/>' +
	'<rect x="8" y="11" width="48" height="8" fill="#000080"/>' +
	'<rect x="10" y="13" width="4" height="4" fill="#ffffff"/>' +
	'<rect x="49" y="13" width="4" height="4" fill="#ffffff"/>' +
	'<rect x="8" y="22" width="22" height="14" fill="#ffffff"/>' +
	'<rect x="33" y="22" width="23" height="14" fill="#bfe6ff"/>' +
	'<rect x="8" y="39" width="22" height="14" fill="#bfe6ff"/>' +
	'<rect x="33" y="39" width="23" height="14" fill="#ffffff"/>';

// Windows 3.1: classic waving 4-color flag with crisp black frame and left pixel trail.
const WIN31_ICON_BODY =
	'<rect x="5" y="17" width="4" height="4" fill="#111"/>' +
	'<rect x="10" y="23" width="4" height="4" fill="#e02020"/>' +
	'<rect x="5" y="34" width="4" height="4" fill="#111"/>' +
	'<rect x="10" y="40" width="4" height="4" fill="#0078d4"/>' +
	'<path d="M18 11 C28 6 44 16 57 12 L54 50 C42 54 26 44 15 49 Z" fill="#111"/>' +
	'<path d="M21 15 C27 12 32 13 36 15 L35 28 C30 26 25 26 20 28 Z" fill="#e02020"/>' +
	'<path d="M39 16 C44 18 49 18 53 16 L52 30 C47 31 42 30 38 29 Z" fill="#20a820"/>' +
	'<path d="M19 32 C25 30 30 30 34 32 L33 45 C28 43 23 43 18 45 Z" fill="#0080c8"/>' +
	'<path d="M37 33 C42 35 47 35 51 34 L50 47 C45 48 40 47 36 46 Z" fill="#f0d000"/>';

// Windows 95: iconic Start-button 4-color flying flag with crisp black outline & detached pixel trail.
const WIN95_ICON_BODY =
	'<rect x="4" y="13" width="4" height="4" fill="#000"/>' +
	'<rect x="11" y="13" width="4" height="4" fill="#e02010"/>' +
	'<rect x="7" y="19" width="4" height="4" fill="#000"/>' +
	'<rect x="4" y="25" width="4" height="4" fill="#000"/>' +
	'<rect x="11" y="25" width="4" height="4" fill="#e02010"/>' +
	'<rect x="4" y="34" width="4" height="4" fill="#000"/>' +
	'<rect x="11" y="34" width="4" height="4" fill="#0070e8"/>' +
	'<rect x="7" y="40" width="4" height="4" fill="#000"/>' +
	'<rect x="4" y="46" width="4" height="4" fill="#000"/>' +
	'<rect x="11" y="46" width="4" height="4" fill="#0070e8"/>' +
	'<path d="M22 9 C32 4 46 15 60 11 L54 53 C42 57 28 46 16 51 Z" fill="#000"/>' +
	'<path d="M25 13 C31 10 35 12 39 14 L36 28 C31 26 27 25 22 27 Z" fill="#ff2414"/>' +
	'<path d="M42 15 C47 17 51 17 56 15 L53 30 C48 31 44 30 39 29 Z" fill="#00b422"/>' +
	'<path d="M21 31 C27 29 31 30 35 32 L32 46 C27 44 23 44 19 46 Z" fill="#0074ec"/>' +
	'<path d="M38 33 C43 35 47 35 52 34 L49 48 C44 49 40 48 35 47 Z" fill="#ffd800"/>';

// Windows 98: crisp pixel-art arched black-framed 4-color flag with bold red/blue/black left trailing bars
// (directly inspired by the Win98 pixel-flag reference).
const WIN98_ICON_BODY =
	// Detached vertical black ticks on far left
	'<rect x="4" y="14" width="4" height="8" fill="#000"/>' +
	'<rect x="4" y="26" width="4" height="8" fill="#000"/>' +
	'<rect x="4" y="38" width="4" height="8" fill="#000"/>' +
	'<rect x="4" y="48" width="4" height="6" fill="#000"/>' +
	// Bold horizontal trailing bars (black top, vivid red, vivid blue, black bottom)
	'<path d="M11 16 h14 v5 h-14 z" fill="#000"/>' +
	'<path d="M11 25 h14 v7 h-14 z" fill="#ff1810"/>' +
	'<path d="M11 36 h14 v7 h-14 z" fill="#1028ff"/>' +
	'<path d="M11 47 h14 v5 h-14 z" fill="#000"/>' +
	// Arched black pixel frame
	'<path d="M34 8 h14 v4 h6 v4 h4 v38 h-6 v-4 h-26 v4 h-4 v-38 h4 v-4 h8 z" fill="#000"/>' +
	// 4 crisp stepped panes: red, neon green, electric blue, bright yellow
	'<path d="M30 16 h9 v11 h-5 v3 h-4 z" fill="#ff1810"/>' +
	'<path d="M44 16 h9 v14 h-5 v-3 h-4 z" fill="#14ee18"/>' +
	'<path d="M30 33 h9 v12 h-5 v2 h-4 z" fill="#1038ff"/>' +
	'<path d="M44 33 h9 v14 h-5 v-2 h-4 z" fill="#fff010"/>';

// Windows ME: vivid Millennium waving flag with bold diagonal 4-color comet speed trail.
const WINME_ICON_BODY =
	'<path d="M4 16 L17 13 L15 18 L5 20 Z" fill="#ff2818"/>' +
	'<path d="M7 26 L18 24 L17 29 L6 31 Z" fill="#18c830"/>' +
	'<path d="M4 37 L16 34 L15 39 L4 42 Z" fill="#1888ff"/>' +
	'<path d="M7 47 L17 45 L16 50 L6 52 Z" fill="#ffe010"/>' +
	'<path d="M21 8 C33 3 47 14 60 9 L55 53 C42 58 28 47 16 52 Z" fill="#121822"/>' +
	'<path d="M24 12 C31 9 35 11 39 13 L37 28 C32 26 27 25 22 27 Z" fill="#ff2c1c"/>' +
	'<path d="M42 14 C47 16 51 16 56 13 L54 29 C49 30 44 29 40 28 Z" fill="#1cd034"/>' +
	'<path d="M21 31 C27 29 31 30 36 32 L33 46 C28 44 24 44 19 46 Z" fill="#188eff"/>' +
	'<path d="M39 33 C44 34 48 34 53 33 L50 48 C45 49 41 48 36 47 Z" fill="#ffe014"/>';

// Windows NT 3.1: compact navy-framed vintage 4-color flag with stepped left tail.
const WINNT31_ICON_BODY =
	'<rect x="5" y="20" width="9" height="4" fill="#000080"/>' +
	'<rect x="5" y="38" width="9" height="4" fill="#000080"/>' +
	'<rect x="17" y="10" width="42" height="44" rx="2" fill="#000080"/>' +
	'<rect x="21" y="14" width="15" height="16" fill="#dc2420"/>' +
	'<rect x="40" y="14" width="15" height="16" fill="#209e24"/>' +
	'<rect x="21" y="34" width="15" height="16" fill="#0074cc"/>' +
	'<rect x="40" y="34" width="15" height="16" fill="#ecc808"/>';

// Windows NT 3.51: workstation waving 4-color flag with steel-blue frame & stepped trail.
const WINNT351_ICON_BODY =
	'<rect x="5" y="15" width="5" height="4" fill="#3a5a78"/>' +
	'<rect x="11" y="21" width="6" height="4" fill="#e03020"/>' +
	'<rect x="5" y="33" width="5" height="4" fill="#3a5a78"/>' +
	'<rect x="11" y="39" width="6" height="4" fill="#1880d0"/>' +
	'<path d="M20 10 C31 6 45 15 58 11 L54 52 C42 56 28 47 17 51 Z" fill="#1e3148"/>' +
	'<path d="M23 14 C29 12 34 13 38 15 L36 28 C31 27 26 26 22 28 Z" fill="#e83222"/>' +
	'<path d="M41 16 C46 18 50 17 54 15 L52 29 C48 31 43 30 39 29 Z" fill="#28ac32"/>' +
	'<path d="M21 32 C26 30 31 31 35 32 L33 46 C28 44 24 44 20 46 Z" fill="#1a82d4"/>' +
	'<path d="M38 33 C43 35 47 35 51 34 L49 48 C45 49 40 48 36 47 Z" fill="#f2ca12"/>';

// Windows NT 4.0: classic NT 4.0 waving 4-color flag with teal-accented left trail.
const WINNT4_ICON_BODY =
	'<rect x="4" y="14" width="8" height="4" fill="#008080"/>' +
	'<rect x="8" y="22" width="7" height="4" fill="#111"/>' +
	'<rect x="4" y="34" width="8" height="4" fill="#008080"/>' +
	'<rect x="8" y="42" width="7" height="4" fill="#111"/>' +
	'<path d="M20 9 C32 4 46 15 59 10 L55 53 C42 58 28 47 16 52 Z" fill="#0d0d0d"/>' +
	'<path d="M23 13 C30 10 34 12 38 14 L36 28 C31 26 26 26 21 28 Z" fill="#e82418"/>' +
	'<path d="M41 15 C46 17 50 17 55 15 L53 30 C48 31 43 30 39 29 Z" fill="#18a828"/>' +
	'<path d="M21 31 C26 29 31 30 35 32 L33 46 C28 44 23 44 19 46 Z" fill="#1078d8"/>' +
	'<path d="M38 33 C43 35 47 35 52 34 L50 48 C45 49 40 48 36 47 Z" fill="#f8d010"/>';

// Windows 2000: sleek waving 4-color flag with crisp dark outline and multicolored left pixel trail.
const WIN2K_ICON_BODY =
	'<rect x="5" y="16" width="5" height="4" fill="#98adc4"/>' +
	'<rect x="11" y="21" width="5" height="4" fill="#ef3822"/>' +
	'<rect x="6" y="29" width="5" height="4" fill="#38b828"/>' +
	'<rect x="5" y="37" width="5" height="4" fill="#98adc4"/>' +
	'<rect x="11" y="42" width="5" height="4" fill="#2090f0"/>' +
	'<path d="M20 9 C32 4 46 15 59 10 L55 53 C42 58 28 47 16 52 Z" fill="#1a222d"/>' +
	'<path d="M23 13 C30 10 34 12 38 14 L36 28 C31 26 26 26 21 28 Z" fill="#f23c22"/>' +
	'<path d="M41 15 C46 17 50 17 55 15 L53 30 C48 31 43 30 39 29 Z" fill="#3cc02c"/>' +
	'<path d="M21 31 C26 29 31 30 35 32 L33 46 C28 44 23 44 19 46 Z" fill="#2294f2"/>' +
	'<path d="M38 33 C43 35 47 35 52 34 L50 48 C45 49 40 48 36 47 Z" fill="#ffd418"/>';

// Windows XP: classic vibrant slanted 4-color Luna waving flag with smooth curves & bright highlights.
const WINXP_ICON_BODY =
	'<defs>' +
	'<linearGradient id="xpr" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#ff6b3d"/><stop offset="100%" stop-color="#e02b10"/></linearGradient>' +
	'<linearGradient id="xpg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#9be024"/><stop offset="100%" stop-color="#58a800"/></linearGradient>' +
	'<linearGradient id="xpb" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#48b8ff"/><stop offset="100%" stop-color="#0074e0"/></linearGradient>' +
	'<linearGradient id="xpy" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#ffe040"/><stop offset="100%" stop-color="#f2a400"/></linearGradient>' +
	'</defs>' +
	'<path d="M12 13 C20 8 27 9 33 12 L29 30 C23 27 16 27 8 31 Z" fill="url(#xpr)"/>' +
	'<path d="M37 14 C44 17 51 17 58 13 L54 31 C47 35 40 35 33 32 Z" fill="url(#xpg)"/>' +
	'<path d="M7 35 C15 31 22 31 28 34 L24 52 C18 49 11 49 4 53 Z" fill="url(#xpb)"/>' +
	'<path d="M32 36 C39 39 46 39 53 35 L49 53 C42 57 35 57 28 54 Z" fill="url(#xpy)"/>';

// Windows 7: glossy 4-color waving Aero flag with specular highlight sheen.
const WIN7_ICON_BODY =
	'<defs>' +
	'<linearGradient id="w7r" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ff7448"/><stop offset="50%" stop-color="#f25022"/><stop offset="100%" stop-color="#c42b08"/></linearGradient>' +
	'<linearGradient id="w7g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#a8e430"/><stop offset="50%" stop-color="#7fba00"/><stop offset="100%" stop-color="#548400"/></linearGradient>' +
	'<linearGradient id="w7b" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#58ccff"/><stop offset="50%" stop-color="#00a4ef"/><stop offset="100%" stop-color="#006ec4"/></linearGradient>' +
	'<linearGradient id="w7y" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ffe460"/><stop offset="50%" stop-color="#ffb900"/><stop offset="100%" stop-color="#d88800"/></linearGradient>' +
	'</defs>' +
	'<path d="M11 14 C19 8 27 9 33 13 L29 30 C23 27 16 27 8 31 Z" fill="url(#w7r)"/>' +
	'<path d="M37 15 C44 19 52 18 59 13 L55 31 C48 35 40 35 33 32 Z" fill="url(#w7g)"/>' +
	'<path d="M7 35 C15 31 22 31 28 34 L24 52 C18 49 11 49 4 54 Z" fill="url(#w7b)"/>' +
	'<path d="M32 36 C39 40 47 39 54 35 L50 53 C43 57 35 57 28 53 Z" fill="url(#w7y)"/>' +
	'<path d="M12 15 C19 10 26 11 31 14 L30 18 C24 15 18 15 11 19 Z" fill="#ffffff" opacity="0.28"/>' +
	'<path d="M38 16 C44 20 51 19 57 15 L56 19 C50 23 43 23 37 20 Z" fill="#ffffff" opacity="0.28"/>';

// Windows 8.1: sharp perspective-tilted royal blue 4-pane window (#0078D7).
const WIN81_ICON_BODY =
	'<defs><linearGradient id="w81" x1="0" y1="0" x2="1" y2="1">' +
	'<stop offset="0%" stop-color="#1c8ce8"/><stop offset="100%" stop-color="#005ba1"/>' +
	'</linearGradient></defs>' +
	'<polygon points="6,15 29,12 29,30 6,30" fill="url(#w81)"/>' +
	'<polygon points="32,11.5 58,8 58,30 32,30" fill="url(#w81)"/>' +
	'<polygon points="6,33 29,33 29,51 6,48" fill="url(#w81)"/>' +
	'<polygon points="32,33 58,33 58,55 32,51.5" fill="url(#w81)"/>';

// Windows 10: sharp perspective-tilted bright cyan 4-pane window (#00ADEF).
const WIN10_ICON_BODY =
	'<defs><linearGradient id="w10" x1="0" y1="0" x2="1" y2="1">' +
	'<stop offset="0%" stop-color="#1cc4ff"/><stop offset="100%" stop-color="#0094d8"/>' +
	'</linearGradient></defs>' +
	'<polygon points="6,15 29,12 29,30 6,30" fill="url(#w10)"/>' +
	'<polygon points="32,11.5 58,8 58,30 32,30" fill="url(#w10)"/>' +
	'<polygon points="6,33 29,33 29,51 6,48" fill="url(#w10)"/>' +
	'<polygon points="32,33 58,33 58,55 32,51.5" fill="url(#w10)"/>';

// Windows 11: crisp 4-tile modern blue gradient (#50E6FF -> #0078D4) with subtle rounded corners.
const WIN11_ICON_BODY =
	'<defs><linearGradient id="w11" x1="0" y1="0" x2="1" y2="1">' +
	'<stop offset="0%" stop-color="#50e6ff"/><stop offset="55%" stop-color="#1ca2f2"/><stop offset="100%" stop-color="#0078d4"/>' +
	'</linearGradient></defs>' +
	'<rect x="7" y="7" width="23" height="23" rx="1.8" fill="url(#w11)"/>' +
	'<rect x="34" y="7" width="23" height="23" rx="1.8" fill="url(#w11)"/>' +
	'<rect x="7" y="34" width="23" height="23" rx="1.8" fill="url(#w11)"/>' +
	'<rect x="34" y="34" width="23" height="23" rx="1.8" fill="url(#w11)"/>';

// ReactOS: authentic silver-blue orbital atom with glowing nucleus and 3 smooth elliptical orbits.
const REACTOS_ICON_BODY =
	'<defs><radialGradient id="rosCore" cx="50%" cy="50%" r="50%">' +
	'<stop offset="0%" stop-color="#ffffff"/><stop offset="55%" stop-color="#60d4ff"/><stop offset="100%" stop-color="#0064b4"/>' +
	'</radialGradient></defs>' +
	'<ellipse cx="32" cy="32" rx="26" ry="10.5" fill="none" stroke="#9ec4dc" stroke-width="3.2"/>' +
	'<ellipse cx="32" cy="32" rx="26" ry="10.5" transform="rotate(60 32 32)" fill="none" stroke="#b8d8ec" stroke-width="3.2"/>' +
	'<ellipse cx="32" cy="32" rx="26" ry="10.5" transform="rotate(-60 32 32)" fill="none" stroke="#78b8e0" stroke-width="3.2"/>' +
	'<circle cx="32" cy="32" r="7.5" fill="url(#rosCore)"/>' +
	'<circle cx="57" cy="32" r="3" fill="#c8e8ff"/>' +
	'<circle cx="19" cy="11" r="3" fill="#c8e8ff"/>' +
	'<circle cx="19" cy="53" r="3" fill="#c8e8ff"/>';

// MS-DOS / FreeDOS crisp retro terminal icon.
const DOS_ICON_BODY =
	'<rect x="5" y="9" width="54" height="42" rx="4" fill="#3a3f47"/>' +
	'<rect x="9" y="13" width="46" height="34" rx="2" fill="#0d1117"/>' +
	'<path d="M15 24 L23 30 L15 36" fill="none" stroke="#38ff6c" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>' +
	'<rect x="27" y="34" width="14" height="3.5" rx="1" fill="#38ff6c"/>' +
	'<rect x="20" y="53" width="24" height="4" rx="1.5" fill="#6a737d"/>';

// Linux crisp penguin icon.
const LINUX_ICON_BODY =
	'<ellipse cx="32" cy="36" rx="16" ry="19" fill="#1e2228"/>' +
	'<circle cx="32" cy="18" r="11" fill="#1e2228"/>' +
	'<ellipse cx="32" cy="39" rx="10" ry="13" fill="#f4f6f8"/>' +
	'<circle cx="28" cy="16" r="2.2" fill="#ffffff"/>' +
	'<circle cx="36" cy="16" r="2.2" fill="#ffffff"/>' +
	'<polygon points="27,20 37,20 32,25" fill="#f5a623"/>' +
	'<ellipse cx="24" cy="54" rx="6" ry="3.2" fill="#f5a623"/>' +
	'<ellipse cx="40" cy="54" rx="6" ry="3.2" fill="#f5a623"/>';

// Generic VM crisp display icon.
const GENERIC_VM_ICON_BODY =
	'<rect x="6" y="9" width="52" height="38" rx="4" fill="#526072"/>' +
	'<rect x="10" y="13" width="44" height="30" rx="2" fill="#1c548c"/>' +
	'<rect x="15" y="18" width="18" height="3.5" rx="1" fill="#7cc0ff"/>' +
	'<rect x="15" y="25" width="26" height="3.5" rx="1" fill="#b4dcff"/>' +
	'<rect x="26" y="47" width="12" height="5" fill="#465260"/>' +
	'<rect x="18" y="52" width="28" height="4" rx="1.5" fill="#3a4450"/>';

export function getVmOsIconDataUri(
	osFamily: VmOsFamily | string,
	osLabel = '',
	vmId = '',
	dimmed = false,
): string {
	const hay = `${vmId} ${osLabel} ${osFamily}`.toLowerCase();
	let body: string;
	if (osFamily === 'reactos' || /reactos/.test(hay)) body = REACTOS_ICON_BODY;
	else if (osFamily === 'win11' || /win11|windows\s*11|tiny11/.test(hay)) body = WIN11_ICON_BODY;
	else if (osFamily === 'win81' || /win81|tiny81|win8\b|windows\s*8/.test(hay)) body = WIN81_ICON_BODY;
	else if (osFamily === 'win10' || /win10(?!\d)|windows\s*10(?!\d)|tiny10/.test(hay)) body = WIN10_ICON_BODY;
	else if (osFamily === 'win7' || /win7|tiny7|windows\s*7|vista/.test(hay)) body = WIN7_ICON_BODY;
	else if (/winxp|windows\s*xp|sandboxp/.test(hay)) body = WINXP_ICON_BODY;
	else if (/win101|windows\s*1\.0|windows\s*1(?!\d)/.test(hay)) body = WIN101_ICON_BODY;
	else if (/win203|win20\b|win2\b|windows\s*2\.0|windows\s*2(?!\d)/.test(hay)) body = WIN203_ICON_BODY;
	else if (/win30|windows\s*3\.0/.test(hay)) body = WIN30_ICON_BODY;
	else if (/winnt31|nt\s*3\.1/.test(hay)) body = WINNT31_ICON_BODY;
	else if (/winnt35|nt\s*3\.5/.test(hay)) body = WINNT351_ICON_BODY;
	else if (/winnt4|nt\s*4/.test(hay)) body = WINNT4_ICON_BODY;
	else if (/win31|windows\s*3\.1|windows\s*3(?!\d)/.test(hay)) body = WIN31_ICON_BODY;
	else if (/winme|windows\s*me/.test(hay)) body = WINME_ICON_BODY;
	else if (/win98|windows\s*98/.test(hay)) body = WIN98_ICON_BODY;
	else if (osFamily === 'win2k' || /win2k|windows\s*2000/.test(hay)) body = WIN2K_ICON_BODY;
	else if (osFamily === 'win95' || /win95|windows\s*95/.test(hay)) body = WIN95_ICON_BODY;
	else if (osFamily === 'win98') body = WIN98_ICON_BODY;
	else if (osFamily === 'win31') body = WIN31_ICON_BODY;
	else if (/windows/.test(hay)) body = WIN95_ICON_BODY;
	else if (/linux|ubuntu|debian|arch|alpine|fedora|dsl|buildroot|kolibri/.test(hay)) body = LINUX_ICON_BODY;
	else if (/dos|freedos|ms-dos/.test(hay)) body = DOS_ICON_BODY;
	else body = GENERIC_VM_ICON_BODY;
	return wrapOsIconSvg(body, dimmed);
}

// Version-dependent crisp icon URL for a VM in Thunar's Devices sidebar and vibeBox.
export function vmDeviceIconUrl(
	vm: { id?: string; name?: string; osFamily: VmOsFamily | string; osLabel?: string },
	dimmed = false,
): string {
	return getVmOsIconDataUri(vm.osFamily, vm.osLabel ?? vm.name ?? '', vm.id ?? '', dimmed);
}

// Canonical Thunar Devices sidebar ordering for the 17 Windows + ReactOS editions (newest to oldest).
const CANONICAL_VM_DEVICE_ORDER: readonly string[] = [
	'vibedos-tiny11',
	'vibedos-tiny10',
	'vibedos-tiny81',
	'vibedos-tiny7',
	'vibedos-winxp',
	'vibedos-win2k',
	'vibedos-winnt4',
	'vibedos-winnt35',
	'vibedos-winnt31',
	'vibedos-reactos',
	'vibedos-winme',
	'vibedos-win98',
	'vibedos-win95',
	'vibedos-win31',
	'vibedos-win30',
	'vibedos-win203',
	'vibedos-win101',
];

const CANONICAL_VM_ORDER_MAP = new Map<string, number>(
	CANONICAL_VM_DEVICE_ORDER.map((id, idx) => [id, idx]),
);

export interface VmDeviceSidebarEntry {
	vmId: string;
	name: string;
	osFamily: VmOsFamily;
	osLabel: string;
	iconUrl: string;
	mountPath: string;
	mounted: boolean;
	volumes: MountedVmDisk[];
	vm?: VmConfig;
}

// Returns ALL VMs (always including all 17 Windows + ReactOS VMs + any user VMs in vibeBoxStore)
// for immediate display in Thunar's Devices sidebar, sorted newest-to-oldest with distinct per-edition icons.
export function listVmDeviceEntries(
	vms?: readonly VmConfig[],
	disks?: readonly MountedVmDisk[],
): VmDeviceSidebarEntry[] {
	if (!vms && !disks) {
		registerAllWindowsVmDisks();
	}
	const allVms = vms ?? vibeBoxStore.getVms();
	const allDisks = disks ?? listMountedVmDisks();
	const byVm = new Map<string, MountedVmDisk[]>();
	for (const disk of allDisks) {
		const list = byVm.get(disk.ownerVmId) ?? [];
		list.push(disk);
		byVm.set(disk.ownerVmId, list);
	}
	const slotOrder = { fda: 0, hda: 1, cdrom: 2 } as const;
	const entries: VmDeviceSidebarEntry[] = [];
	const seenIds = new Set<string>();

	const makeEntry = (vm: VmConfig, volumes: MountedVmDisk[]): VmDeviceSidebarEntry => {
		const sorted = [...volumes].sort(
			(x, y) =>
				slotOrder[x.volume.slotKind] - slotOrder[y.volume.slotKind] ||
				(x.volume.primary ? -1 : y.volume.primary ? 1 : 0) ||
				(x.volume.partitionIndex ?? -1) - (y.volume.partitionIndex ?? -1),
		);
		const primary = sorted.find((v) => v.volume.primary) ?? sorted[0];
		return {
			vmId: vm.id,
			name: cleanVmLabel(vm.name),
			osFamily: vm.osFamily,
			osLabel: vm.osLabel,
			iconUrl: vmDeviceIconUrl(vm, false),
			mountPath: primary?.mountPath ?? `${VM_MOUNT_ROOT}/${vm.id}`,
			mounted: Boolean(primary),
			volumes: sorted,
			vm,
		};
	};

	for (const vm of allVms) {
		seenIds.add(vm.id);
		entries.push(makeEntry(vm, byVm.get(vm.id) ?? []));
	}
	for (const [vmId, volumes] of byVm) {
		if (seenIds.has(vmId) || volumes.length === 0) continue;
		const primary = volumes.find((v) => v.volume.primary) ?? volumes[0]!;
		entries.push({
			vmId,
			name: primary.name,
			osFamily: primary.osFamily,
			osLabel: primary.osLabel,
			iconUrl: vmDeviceIconUrl(
				{ id: vmId, name: primary.name, osFamily: primary.osFamily, osLabel: primary.osLabel },
				false,
			),
			mountPath: primary.mountPath,
			mounted: true,
			volumes,
		});
	}

	const storeOrder = new Map(allVms.map((vm, idx) => [vm.id, idx]));
	entries.sort((a, b) => {
		const ca = CANONICAL_VM_ORDER_MAP.get(a.vmId);
		const cb = CANONICAL_VM_ORDER_MAP.get(b.vmId);
		if (ca !== undefined && cb !== undefined) return ca - cb;
		if (ca !== undefined) return -1;
		if (cb !== undefined) return 1;
		return (storeOrder.get(a.vmId) ?? 1e9) - (storeOrder.get(b.vmId) ?? 1e9);
	});
	return entries;
}

export function inferVmDwmStyle(
	vm: Pick<VmConfig, 'id' | 'name' | 'osFamily' | 'osLabel'>,
): DwmStyleProfile {
	const hay = `${vm.id} ${vm.name} ${vm.osLabel} ${vm.osFamily}`.toLowerCase();
	if (vm.osFamily === 'reactos' || /reactos/.test(hay)) return 'classic2k';
	if (vm.osFamily === 'win11' || /win11|windows\s*11|tiny11/.test(hay)) return 'mica-11';
	if (
		/win101|windows\s*1\.0|win203|win20\b|win2\b|windows\s*2(?!\d)|win31|win30|windows\s*3(?!\d)|winnt31|winnt351?|nt\s*3(?:\.[15])?|windows\s*1(?!\d)/.test(
			hay,
		)
	)
		return 'classic95';
	if (vm.osFamily === 'win81' || /win81|tiny81|win8\b|windows\s*8/.test(hay)) return 'metro-81';
	if (vm.osFamily === 'win10' || /win10(?!\d)|windows\s*10(?!\d)|tiny10/.test(hay)) return 'fluent-10';
	if (vm.osFamily === 'win7' || /win7|tiny7|windows\s*7|vista/.test(hay)) return 'aero-glass';
	if (/winxp|windows\s*xp|sandboxp/.test(hay)) return 'luna-blue';
	if (/win2k|windows\s*2000|winnt4|nt\s*4/.test(hay)) return 'classic2k';
	if (/win98|windows\s*98|winme|windows\s*me/.test(hay)) return 'classic98';
	if (/win95|windows\s*95|win31|windows\s*3(?!\d)|dos/.test(hay)) return 'classic95';
	if (vm.osFamily === 'win2k') return 'classic2k';
	if (vm.osFamily === 'win98') return 'classic98';
	if (vm.osFamily === 'win95' || vm.osFamily === 'win31' || vm.osFamily === 'dos') return 'classic95';
	return 'luna-blue';
}

export function dwmStyleToWin32HtmlTheme(style: DwmStyleProfile): Win32WindowsTheme {
	switch (style) {
		case 'classic95':
		case 'classic98':
		case 'classic2k':
			return 'classic';
		case 'luna-blue':
		case 'luna-olive':
		case 'luna-silver':
			return 'luna-blue';
		case 'aero-glass':
		case 'metro-81':
			return 'aero';
		case 'fluent-10':
			return 'fluent10';
		case 'mica-11':
			return 'mica11';
		default:
			return 'luna-blue';
	}
}

export function classifyVmDiskFileRoute(vmId: string, relPath: string): VmDiskOpenRoute {
	const normRel = normalizeVmRelPath(relPath);
	const base = normRel.slice(normRel.lastIndexOf('/') + 1);
	if (isWin32ExecutableName(base)) {
		return {
			kind: 'win32-exe',
			vmId,
			relPath: normRel,
			winPath: vmMountPathToWinPath(vmId, normRel),
		};
	}
	if (IMAGE_EXT_RE.test(base)) {
		return { kind: 'image', vmId, relPath: normRel };
	}
	if (HTML_EXT_RE.test(base)) {
		return { kind: 'html', vmId, relPath: normRel };
	}
	if (TEXT_EXT_RE.test(base)) {
		return { kind: 'text', vmId, relPath: normRel };
	}
	return { kind: 'open-with', vmId, relPath: normRel };
}

// ---------------------------------------------------------------------------
// Lazy caching BlockDevice for remote / preset / uploaded VM storage slots
// ---------------------------------------------------------------------------

function needsStompRelay(url: string): boolean {
	try {
		if (typeof location === 'undefined') return false;
		const parsed = new URL(url, location.href);
		if (parsed.origin === location.origin) return false;
		if (parsed.origin === 'https://pages.eli.gift' && parsed.pathname.startsWith('/vibedos/')) {
			return false;
		}
		return true;
	} catch {
		return true;
	}
}

function inferPartfileFormat(slot: VmStorageSlot): 'range' | 'start' {
	if (slot.partfileFormat) return slot.partfileFormat;
	if (slot.url && /pixelsuft\.github\.io\/SandboXP\//i.test(slot.url)) {
		return 'start';
	}
	return 'range';
}

function buildPartUrl(
	baseUrl: string,
	chunkIndex: number,
	chunkSize: number,
	partfileFormat: 'range' | 'start',
): string {
	const start = chunkIndex * chunkSize;
	const end = start + chunkSize;
	if (partfileFormat === 'start') {
		const trimmed = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
		return `${trimmed}/xp-${start}.img`;
	}
	const prefix = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
	return `${prefix}${start}-${end}.img`;
}

export function isVextUrl(url: string | undefined): boolean {
	if (!url) return false;
	const clean = url.split(/[?#]/, 1)[0].toLowerCase();
	return clean.endsWith('.vext.br') || clean.endsWith('.vext');
}

function resolveExtentPackUrl(packUrl: string, extentUrl: string): string {
	if (/^https?:\/\//i.test(packUrl)) return packUrl;
	try {
		return new URL(packUrl, extentUrl).href;
	} catch {
		return packUrl;
	}
}

export class ExtentSlotBlockDevice implements BlockDevice {
	size: number;
	sectorSize = 512;
	private readonly slot: VmStorageSlot;
	private readonly fetcher?: (url: string) => Promise<Uint8Array>;
	private vextDevice: CatalogExtentBlockDevice | null = null;
	private initPromise: Promise<CatalogExtentBlockDevice> | null = null;
	private readonly packInFlight = new Map<number, Promise<void>>();

	constructor(
		slot: VmStorageSlot,
		options?: { fetcher?: (url: string) => Promise<Uint8Array> },
	) {
		this.slot = slot;
		this.fetcher = options?.fetcher;
		this.size = slot.size && slot.size > 0 ? slot.size : 0;
	}

	private async fetchBytes(url: string): Promise<Uint8Array> {
		if (this.fetcher) {
			return this.fetcher(url);
		}
		const response = needsStompRelay(url)
			? await (await import('./browser')).stompFetch(url)
			: await fetch(url);
		if (!response.ok) {
			throw new Error(`HTTP ${response.status} fetching catalog extent data (${url})`);
		}
		return new Uint8Array(await response.arrayBuffer());
	}

	private async ensureDevice(): Promise<CatalogExtentBlockDevice> {
		if (this.vextDevice) return this.vextDevice;
		if (this.initPromise) return this.initPromise;
		const url = this.slot.url;
		if (!url) {
			throw new Error(`VM extent slot "${this.slot.label}" has no URL`);
		}
		this.initPromise = (async () => {
			const [{ CatalogExtentBlockDevice: VextDev }, raw] = await Promise.all([
				import('./vibebox/core/catalogExtentBlockDevice'),
				this.fetchBytes(url),
			]);
			const dev = VextDev.fromExtentMapBytes(raw, { readOnly: true });
			this.vextDevice = dev;
			this.sectorSize = dev.sectorSize;
			this.size = dev.sizeBytes;
			return dev;
		})().catch((err) => {
			this.initPromise = null;
			throw err;
		});
		return this.initPromise;
	}

	private async loadPack(dev: CatalogExtentBlockDevice, packId: number): Promise<void> {
		if (dev.isPackLoaded(packId)) return;
		const pending = this.packInFlight.get(packId);
		if (pending) return pending;
		const packUrl = resolveExtentPackUrl(dev.packUrls[packId], this.slot.url ?? '');
		const task = (async () => {
			const bytes = await this.fetchBytes(packUrl);
			const cleanUrl = packUrl.split(/[?#]/, 1)[0].toLowerCase();
			dev.setPackData(packId, bytes, cleanUrl.endsWith('.br'));
		})().finally(() => {
			this.packInFlight.delete(packId);
		});
		this.packInFlight.set(packId, task);
		return task;
	}

	async read(offset: number, length: number): Promise<Uint8Array> {
		if (offset < 0 || length < 0) throw new RangeError('negative read offset or length');
		if (length === 0) return new Uint8Array(0);
		const dev = await this.ensureDevice();
		if (offset >= dev.sizeBytes) return new Uint8Array(0);

		const clampedLen = Math.min(length, dev.sizeBytes - offset);
		const secSize = dev.sectorSize;
		const startLba = Math.floor(offset / secSize);
		const endLba = Math.ceil((offset + clampedLen) / secSize);
		const sectorCount = endLba - startLba;

		const missing = dev.collectMissingPackIdsForRange(startLba, sectorCount);
		if (missing.length > 0) {
			await Promise.all(missing.map((packId) => this.loadPack(dev, packId)));
		}

		const sectorBuf = new Uint8Array(sectorCount * secSize);
		dev.readSectorsInto(startLba, sectorCount, sectorBuf, 0);
		const relStart = offset - startLba * secSize;
		if (relStart === 0 && clampedLen === sectorBuf.byteLength) {
			return sectorBuf;
		}
		return sectorBuf.subarray(relStart, relStart + clampedLen);
	}
}

class RemoteSlotBlockDevice implements BlockDevice {
	size: number;
	readonly sectorSize = 512;
	private readonly slot: VmStorageSlot;
	private readonly chunkSize: number;
	private readonly useParts: boolean;
	private readonly partfileFormat: 'range' | 'start';
	private readonly useRelay: boolean;
	private readonly cache = new Map<number, Uint8Array>();
	private readonly inFlight = new Map<number, Promise<Uint8Array>>();
	private fullBuffer: Uint8Array | null = null;

	constructor(slot: VmStorageSlot) {
		this.slot = slot;
		this.chunkSize =
			slot.fixedChunkSize && slot.fixedChunkSize >= 512
				? slot.fixedChunkSize
				: DEFAULT_REMOTE_CHUNK_SIZE;
		this.useParts = Boolean(slot.useParts);
		this.partfileFormat = inferPartfileFormat(slot);
		this.useRelay = slot.url ? needsStompRelay(slot.url) : false;
		this.size = slot.size && slot.size > 0 ? slot.size : 2 * 1024 * 1024 * 1024;
	}

	private putCache(idx: number, data: Uint8Array): void {
		if (this.cache.has(idx)) this.cache.delete(idx);
		this.cache.set(idx, data);
		while (this.cache.size > REMOTE_CACHE_MAX_CHUNKS) {
			const oldest = this.cache.keys().next().value;
			if (oldest === undefined || oldest === 0) break;
			this.cache.delete(oldest);
		}
	}

	private async doFetch(url: string, headers: Record<string, string>): Promise<Response> {
		if (this.useRelay) {
			const { stompFetch } = await import('./browser');
			return stompFetch(url, { headers });
		}
		return fetch(url, { headers });
	}

	private async fetchChunk(chunkIndex: number): Promise<Uint8Array> {
		const hit = this.cache.get(chunkIndex);
		if (hit) {
			this.cache.delete(chunkIndex);
			this.cache.set(chunkIndex, hit);
			return hit;
		}
		const pending = this.inFlight.get(chunkIndex);
		if (pending) return pending;

		const task = this.fetchChunkInternal(chunkIndex).finally(() => {
			this.inFlight.delete(chunkIndex);
		});
		this.inFlight.set(chunkIndex, task);
		return task;
	}

	private async fetchChunkInternal(chunkIndex: number): Promise<Uint8Array> {
		const url = this.slot.url;
		if (!url) throw new Error(`VM disk slot "${this.slot.label}" has no URL`);
		const start = chunkIndex * this.chunkSize;
		const headers: Record<string, string> = {};
		let requestUrl = url;

		if (this.useParts) {
			requestUrl = buildPartUrl(url, chunkIndex, this.chunkSize, this.partfileFormat);
			if (this.useRelay) headers['Accept-Encoding'] = 'identity';
		} else {
			if (this.useRelay) headers['Accept-Encoding'] = 'identity';
			const end = Math.min(this.size - 1, start + this.chunkSize - 1);
			headers.Range = `bytes=${start}-${end}`;
		}

		const response = await this.doFetch(requestUrl, headers);
		if (!response.ok) {
			throw new Error(`HTTP ${response.status} reading VM disk chunk ${chunkIndex} (${this.slot.label})`);
		}

		const contentRange = response.headers.get('content-range');
		const rangeMatch = contentRange?.match(/\/(\d+)$/);
		if (rangeMatch) {
			const total = Number(rangeMatch[1]);
			if (total > 0) this.size = total;
		}

		let raw = new Uint8Array(await response.arrayBuffer());
		if (!this.useParts && response.status === 200 && chunkIndex === 0 && raw.byteLength > this.chunkSize) {
			this.fullBuffer = raw;
			this.size = raw.byteLength;
			return raw.subarray(0, Math.min(this.chunkSize, raw.byteLength));
		}

		if (this.useParts && this.size > start) {
			const expectedLen = Math.min(this.chunkSize, this.size - start);
			if (raw.byteLength < expectedLen) {
				const padded = new Uint8Array(expectedLen);
				padded.set(raw, 0);
				raw = padded;
			}
		}

		this.putCache(chunkIndex, raw);
		return raw;
	}

	async read(offset: number, length: number): Promise<Uint8Array> {
		if (offset < 0 || length < 0) throw new RangeError('negative read offset or length');
		if (length === 0 || offset >= this.size) return new Uint8Array(0);
		if (this.fullBuffer) {
			const end = Math.min(this.fullBuffer.byteLength, offset + length);
			return this.fullBuffer.subarray(offset, end);
		}

		const clampedLen = Math.min(length, this.size - offset);
		const firstChunk = Math.floor(offset / this.chunkSize);
		const lastChunk = Math.floor((offset + clampedLen - 1) / this.chunkSize);

		if (firstChunk === lastChunk) {
			const chunk = await this.fetchChunk(firstChunk);
			const rel = offset - firstChunk * this.chunkSize;
			return chunk.subarray(rel, Math.min(chunk.byteLength, rel + clampedLen));
		}

		const out = new Uint8Array(clampedLen);
		const chunks = await Promise.all(
			Array.from({ length: lastChunk - firstChunk + 1 }, (_, i) => this.fetchChunk(firstChunk + i)),
		);
		let outPos = 0;
		for (let i = 0; i < chunks.length; i++) {
			const chunkIdx = firstChunk + i;
			const chunkStart = chunkIdx * this.chunkSize;
			const copyStart = Math.max(0, offset - chunkStart);
			const copyEnd = Math.min(chunks[i].byteLength, offset + clampedLen - chunkStart);
			if (copyEnd > copyStart) {
				out.set(chunks[i].subarray(copyStart, copyEnd), outPos);
				outPos += copyEnd - copyStart;
			}
		}
		return out;
	}
}

export class LiveSessionBlockDevice implements BlockDevice {
	size: number;
	readonly sectorSize: number;
	readonly chunkSize: number;
	readonly maxRpcBytes: number;
	readonly maxCachedChunks: number;
	private readonly session: Pick<VmSession, 'readLiveDisk' | 'writeLiveDisk'>;
	private readonly cache = new Map<number, Uint8Array>();
	private readonly inFlight = new Map<number, Promise<Uint8Array>>();
	private generation = 0;

	constructor(
		session: Pick<VmSession, 'readLiveDisk' | 'writeLiveDisk'>,
		size: number,
		sectorSize = 512,
		options?: { chunkSize?: number; maxRpcBytes?: number; maxCachedChunks?: number },
	) {
		this.session = session;
		this.size = size;
		this.sectorSize = sectorSize;
		this.chunkSize = Math.max(sectorSize, options?.chunkSize ?? LIVE_DISK_CHUNK_SIZE);
		this.maxRpcBytes = Math.max(this.chunkSize, options?.maxRpcBytes ?? LIVE_DISK_MAX_RPC_BYTES);
		this.maxCachedChunks = Math.max(4, options?.maxCachedChunks ?? LIVE_DISK_CACHE_MAX_CHUNKS);
	}

	private getCached(chunkIdx: number): Uint8Array | undefined {
		const hit = this.cache.get(chunkIdx);
		if (hit) {
			this.cache.delete(chunkIdx);
			this.cache.set(chunkIdx, hit);
		}
		return hit;
	}

	private putCache(chunkIdx: number, data: Uint8Array): void {
		if (this.cache.has(chunkIdx)) {
			this.cache.delete(chunkIdx);
		}
		this.cache.set(chunkIdx, data);
		while (this.cache.size > this.maxCachedChunks) {
			const oldest = this.cache.keys().next().value;
			if (oldest === undefined) break;
			this.cache.delete(oldest);
		}
	}

	invalidateCache(offset?: number, length?: number): void {
		this.generation++;
		if (offset !== undefined && length !== undefined && length > 0) {
			const first = Math.floor(Math.max(0, offset) / this.chunkSize);
			const last = Math.floor(Math.max(0, offset + length - 1) / this.chunkSize);
			for (let idx = first; idx <= last; idx++) {
				this.cache.delete(idx);
				this.inFlight.delete(idx);
			}
			return;
		}
		this.cache.clear();
		this.inFlight.clear();
	}

	private startCoalescedFetch(startChunk: number, chunkCount: number): void {
		if (!this.session.readLiveDisk) return;
		const startByte = startChunk * this.chunkSize;
		const readLen = Math.min(chunkCount * this.chunkSize, Math.max(0, this.size - startByte));
		const fetchGen = this.generation;

		const batchPromise = this.session.readLiveDisk(startByte, readLen).then((raw) => {
			const chunks: Uint8Array[] = [];
			for (let i = 0; i < chunkCount; i++) {
				const relStart = i * this.chunkSize;
				const relEnd = Math.min(raw.byteLength, relStart + this.chunkSize);
				const slice = relStart < raw.byteLength ? raw.subarray(relStart, relEnd) : new Uint8Array(0);
				chunks.push(slice);
				if (this.generation === fetchGen) {
					this.putCache(startChunk + i, slice);
				}
			}
			return chunks;
		});

		for (let i = 0; i < chunkCount; i++) {
			const idx = startChunk + i;
			const chunkPromise = batchPromise
				.then((chunks) => chunks[i] ?? new Uint8Array(0))
				.finally(() => {
					if (this.inFlight.get(idx) === chunkPromise) {
						this.inFlight.delete(idx);
					}
				});
			this.inFlight.set(idx, chunkPromise);
		}
	}

	async read(offset: number, length: number): Promise<Uint8Array> {
		if (!this.session.readLiveDisk) {
			throw new Error('Running VM session does not expose a live disk bridge');
		}
		if (offset < 0 || length < 0) throw new RangeError('negative read offset or length');
		if (length === 0 || offset >= this.size) return new Uint8Array(0);

		const clampedLen = Math.min(length, this.size - offset);
		const firstChunk = Math.floor(offset / this.chunkSize);
		const lastChunk = Math.floor((offset + clampedLen - 1) / this.chunkSize);

		// Fast path: single-chunk cache hit avoids all Promise/array overhead.
		if (firstChunk === lastChunk) {
			const cached = this.getCached(firstChunk);
			if (cached) {
				const rel = offset - firstChunk * this.chunkSize;
				return cached.subarray(rel, Math.min(cached.byteLength, rel + clampedLen));
			}
		}

		// Coalesce contiguous uncached chunks into batched RPCs (up to maxRpcBytes each).
		const maxBatchChunks = Math.max(1, Math.floor(this.maxRpcBytes / this.chunkSize));
		let idx = firstChunk;
		while (idx <= lastChunk) {
			if (this.cache.has(idx) || this.inFlight.has(idx)) {
				idx++;
				continue;
			}
			const runStart = idx;
			let runCount = 0;
			while (
				idx <= lastChunk &&
				runCount < maxBatchChunks &&
				!this.cache.has(idx) &&
				!this.inFlight.has(idx)
			) {
				runCount++;
				idx++;
			}
			this.startCoalescedFetch(runStart, runCount);
		}

		if (firstChunk === lastChunk) {
			const cached = this.getCached(firstChunk);
			const chunk = cached ?? (await this.inFlight.get(firstChunk)!);
			const rel = offset - firstChunk * this.chunkSize;
			return chunk.subarray(rel, Math.min(chunk.byteLength, rel + clampedLen));
		}

		const chunkPromises: Array<Promise<Uint8Array>> = [];
		for (let c = firstChunk; c <= lastChunk; c++) {
			const cached = this.getCached(c);
			if (cached) {
				chunkPromises.push(Promise.resolve(cached));
			} else {
				const pending = this.inFlight.get(c);
				if (pending) {
					chunkPromises.push(pending);
				} else {
					this.startCoalescedFetch(c, 1);
					chunkPromises.push(this.inFlight.get(c)!);
				}
			}
		}

		const chunks = await Promise.all(chunkPromises);
		const out = new Uint8Array(clampedLen);
		let outPos = 0;
		for (let i = 0; i < chunks.length; i++) {
			const chunkStart = (firstChunk + i) * this.chunkSize;
			const copyStart = Math.max(0, offset - chunkStart);
			const copyEnd = Math.min(chunks[i].byteLength, offset + clampedLen - chunkStart);
			if (copyEnd > copyStart) {
				out.set(chunks[i].subarray(copyStart, copyEnd), outPos);
				outPos += copyEnd - copyStart;
			}
		}
		return outPos === clampedLen ? out : out.subarray(0, outPos);
	}

	async write(offset: number, data: Uint8Array): Promise<void> {
		if (!this.session.writeLiveDisk) {
			throw new Error('Running VM session does not expose a live disk write bridge');
		}
		if (offset < 0) throw new RangeError('negative write offset');
		if (data.byteLength === 0 || offset >= this.size) return;
		this.invalidateCache(offset, data.byteLength);
		try {
			await this.session.writeLiveDisk(offset, data);
		} finally {
			this.invalidateCache(offset, data.byteLength);
		}
	}
}

async function createBlockDeviceForSlot(slot: VmStorageSlot): Promise<BlockDevice> {
	const { MemoryBlockDevice } = await import('../storage/fs/blockDevice');

	if (slot.source === 'upload' && slot.uploadId) {
		const { vibeBoxStore } = await import('./vibebox/model');
		const uploaded = vibeBoxStore.uploadedFiles.get(slot.uploadId);
		if (!uploaded) {
			throw new Error(`Uploaded disk "${slot.label}" is not available in memory`);
		}
		return new MemoryBlockDevice(new Uint8Array(uploaded.buffer));
	}

	if (slot.source === 'preset') {
		const { assetUrl } = await import('./types');
		const imageName = slot.image || slot.label;
		const url = slot.url ? assetUrl(slot.url) : assetUrl(`/scripts/v86/images/${imageName}`);
		const res = await fetch(url);
		if (!res.ok) throw new Error(`Failed to fetch preset VM disk "${imageName}": HTTP ${res.status}`);
		return new MemoryBlockDevice(new Uint8Array(await res.arrayBuffer()));
	}

	if (slot.source === 'remote' && slot.url) {
		if (isVextUrl(slot.url)) {
			return new ExtentSlotBlockDevice(slot);
		}
		return new RemoteSlotBlockDevice(slot);
	}

	throw new Error(`VM disk slot "${slot.label}" has unsupported source "${slot.source}"`);
}

// ---------------------------------------------------------------------------
// FAT12 filesystem reader (raw superfloppy and partitioned FAT12 volumes)
// ---------------------------------------------------------------------------

interface Fat12DirEntry {
	name: string;
	isDirectory: boolean;
	firstCluster: number;
	size: number;
	mtimeMs: number;
}

const fat12Ascii = (bytes: Uint8Array, start: number, len: number): string => {
	let out = '';
	for (let i = 0; i < len; i++) {
		const b = bytes[start + i];
		if (b === 0) break;
		out += String.fromCharCode(b);
	}
	return out.trim();
};

const decodeFat12DosDateTime = (date: number, time: number): number => {
	if (date === 0) return 0;
	const year = ((date >>> 9) & 0x7f) + 1980;
	const month = Math.max(1, (date >>> 5) & 0x0f) - 1;
	const day = Math.max(1, date & 0x1f);
	const hour = (time >>> 11) & 0x1f;
	const min = (time >>> 5) & 0x3f;
	const sec = (time & 0x1f) * 2;
	return Date.UTC(year, month, day, hour, min, sec);
};

const decodeFat12ShortName = (entry: Uint8Array, offset: number): string => {
	const base = fat12Ascii(entry, offset, 8);
	const ext = fat12Ascii(entry, offset + 8, 3);
	const ntFlags = entry[offset + 12];
	const baseOut = (ntFlags & 0x08) !== 0 ? base.toLowerCase() : base;
	const extOut = (ntFlags & 0x10) !== 0 ? ext.toLowerCase() : ext;
	return extOut ? `${baseOut}.${extOut}` : baseOut;
};

const fat12ShortNameChecksum = (entry: Uint8Array, offset: number): number => {
	let sum = 0;
	for (let i = 0; i < 11; i++) {
		sum = (((sum & 1) << 7) + (sum >>> 1) + entry[offset + i]) & 0xff;
	}
	return sum;
};

const decodeFat12LfnSegment = (entry: Uint8Array, offset: number): string => {
	const view = new DataView(entry.buffer, entry.byteOffset + offset, 32);
	const positions = [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30];
	let out = '';
	for (const pos of positions) {
		const code = view.getUint16(pos, true);
		if (code === 0x0000 || code === 0xffff) break;
		out += String.fromCharCode(code);
	}
	return out;
};

export async function probeFat12(dev: BlockDevice): Promise<boolean> {
	if (dev.size < 512) return false;
	const bpb = await dev.read(0, 512);
	if (bpb.length < 512 || bpb[510] !== 0x55 || bpb[511] !== 0xaa) return false;

	const oem = fat12Ascii(bpb, 3, 8);
	if (oem === 'NTFS' || oem === 'EXFAT') return false;

	const view = new DataView(bpb.buffer, bpb.byteOffset, 512);
	const bytesPerSector = view.getUint16(11, true);
	const sectorsPerCluster = bpb[13];
	const reservedSectors = view.getUint16(14, true);
	const numFats = bpb[16];
	const rootEntryCount = view.getUint16(17, true);
	const totalSectors16 = view.getUint16(19, true);
	const media = bpb[21];
	const fatSize16 = view.getUint16(22, true);
	const totalSectors32 = view.getUint32(32, true);
	const totalSectors = totalSectors16 !== 0 ? totalSectors16 : totalSectors32;

	if (
		![512, 1024, 2048, 4096].includes(bytesPerSector) ||
		sectorsPerCluster === 0 ||
		(sectorsPerCluster & (sectorsPerCluster - 1)) !== 0 ||
		reservedSectors === 0 ||
		numFats === 0 ||
		numFats > 4 ||
		rootEntryCount === 0 ||
		totalSectors === 0 ||
		fatSize16 === 0 ||
		media < 0xf0
	) {
		return false;
	}

	const fsType32 = fat12Ascii(bpb, 82, 8);
	const fsType16 = fat12Ascii(bpb, 54, 8);
	if (fsType32.startsWith('FAT32') || fsType16.startsWith('FAT16')) return false;

	const rootDirSectors = Math.ceil((rootEntryCount * 32) / bytesPerSector);
	const firstDataSector = reservedSectors + numFats * fatSize16 + rootDirSectors;
	const dataSectors = totalSectors - firstDataSector;
	if (dataSectors <= 0) return false;

	const clusterCount = Math.floor(dataSectors / sectorsPerCluster);
	if (clusterCount <= 0 || clusterCount >= 4085) return false;
	return true;
}

class Fat12Filesystem implements DiskFilesystem {
	// DiskFilesystem['fsType'] omits 'fat12' in blockDevice.ts; expose actualFsType for UI metadata.
	readonly fsType = 'fat16' as const;
	readonly actualFsType = 'fat12' as const;
	readonly label: string;
	private readonly dev: BlockDevice;
	private readonly bytesPerCluster: number;
	private readonly fatOffset: number;
	private readonly fatBytes: number;
	private readonly rootDirOffset: number;
	private readonly rootDirBytes: number;
	private readonly dataOffset: number;
	private readonly totalClusters: number;
	private fatCache: Uint8Array | null = null;

	invalidateCache(): void {
		this.fatCache = null;
	}

	private constructor(
		dev: BlockDevice,
		label: string,
		params: {
			bytesPerCluster: number;
			fatOffset: number;
			fatBytes: number;
			rootDirOffset: number;
			rootDirBytes: number;
			dataOffset: number;
			totalClusters: number;
		},
	) {
		this.dev = dev;
		this.label = label;
		this.bytesPerCluster = params.bytesPerCluster;
		this.fatOffset = params.fatOffset;
		this.fatBytes = params.fatBytes;
		this.rootDirOffset = params.rootDirOffset;
		this.rootDirBytes = params.rootDirBytes;
		this.dataOffset = params.dataOffset;
		this.totalClusters = params.totalClusters;
	}

	static async open(dev: BlockDevice): Promise<Fat12Filesystem> {
		if (!(await probeFat12(dev))) {
			throw new Error('Not a valid FAT12 filesystem');
		}
		const bpb = await dev.read(0, 512);
		const view = new DataView(bpb.buffer, bpb.byteOffset, 512);
		const bytesPerSector = view.getUint16(11, true);
		const sectorsPerCluster = bpb[13];
		const reservedSectors = view.getUint16(14, true);
		const numFats = bpb[16];
		const rootEntryCount = view.getUint16(17, true);
		const totalSectors = view.getUint16(19, true) || view.getUint32(32, true);
		const fatSize = view.getUint16(22, true);
		const rootDirSectors = Math.ceil((rootEntryCount * 32) / bytesPerSector);
		const firstDataSector = reservedSectors + numFats * fatSize + rootDirSectors;
		const dataSectors = Math.max(0, totalSectors - firstDataSector);
		const totalClusters = Math.floor(dataSectors / sectorsPerCluster);
		const rootDirOffset = (reservedSectors + numFats * fatSize) * bytesPerSector;
		const rootDirBytes = rootDirSectors * bytesPerSector;

		// DOS 3.3 and earlier lack the 0x29 Extended BPB signature at offset 38.
		let label = bpb[38] === 0x29 ? fat12Ascii(bpb, 43, 11) : '';
		if (!label || label === 'NO NAME') {
			const rootBytes = await dev.read(rootDirOffset, rootDirBytes);
			for (let off = 0; off + 32 <= rootBytes.length; off += 32) {
				const first = rootBytes[off];
				if (first === 0x00) break;
				if (first === 0xe5) continue;
				const attr = rootBytes[off + 11];
				if ((attr & 0x0f) !== 0x0f && (attr & 0x08) !== 0) {
					const vol = fat12Ascii(rootBytes, off, 11);
					if (vol) {
						label = vol;
						break;
					}
				}
			}
		}

		return new Fat12Filesystem(dev, label || 'FAT12 Volume', {
			bytesPerCluster: bytesPerSector * sectorsPerCluster,
			fatOffset: reservedSectors * bytesPerSector,
			fatBytes: fatSize * bytesPerSector,
			rootDirOffset,
			rootDirBytes,
			dataOffset: firstDataSector * bytesPerSector,
			totalClusters,
		});
	}

	private async loadFat(): Promise<Uint8Array> {
		if (this.fatCache) return this.fatCache;
		this.fatCache = await this.dev.read(this.fatOffset, this.fatBytes);
		return this.fatCache;
	}

	private readFat12Entry(fat: Uint8Array, cluster: number): number {
		const byteOff = Math.floor((cluster * 3) / 2);
		if (byteOff + 1 >= fat.length) return 0x0fff;
		const pair = fat[byteOff] | (fat[byteOff + 1] << 8);
		return (cluster & 1) === 0 ? pair & 0x0fff : (pair >>> 4) & 0x0fff;
	}

	private async nextCluster(cluster: number): Promise<number | null> {
		const fat = await this.loadFat();
		const val = this.readFat12Entry(fat, cluster);
		if (val < 2 || val >= 0x0ff8) return null;
		return val;
	}

	private async readClusterChain(startCluster: number, maxBytes?: number): Promise<Uint8Array> {
		if (startCluster < 2) return new Uint8Array(0);
		const chunks: Uint8Array[] = [];
		let total = 0;
		let cluster: number | null = startCluster;
		const visited = new Set<number>();
		while (cluster !== null && !visited.has(cluster)) {
			visited.add(cluster);
			const offset = this.dataOffset + (cluster - 2) * this.bytesPerCluster;
			const toRead =
				maxBytes !== undefined
					? Math.min(this.bytesPerCluster, Math.max(0, maxBytes - total))
					: this.bytesPerCluster;
			if (toRead === 0) break;
			const chunk = await this.dev.read(offset, toRead);
			chunks.push(chunk);
			total += chunk.length;
			if (maxBytes !== undefined && total >= maxBytes) break;
			cluster = await this.nextCluster(cluster);
		}
		const out = new Uint8Array(total);
		let pos = 0;
		for (const c of chunks) {
			out.set(c, pos);
			pos += c.length;
		}
		return out;
	}

	private parseDirectoryBytes(buf: Uint8Array): Fat12DirEntry[] {
		const entries: Fat12DirEntry[] = [];
		let lfnParts: { seq: number; text: string; checksum: number }[] = [];

		for (let off = 0; off + 32 <= buf.length; off += 32) {
			const first = buf[off];
			if (first === 0x00) break;
			if (first === 0xe5) {
				lfnParts = [];
				continue;
			}
			const attr = buf[off + 11];
			if ((attr & 0x0f) === 0x0f) {
				const seq = first & 0x1f;
				const checksum = buf[off + 13];
				lfnParts.push({ seq, text: decodeFat12LfnSegment(buf, off), checksum });
				continue;
			}
			if ((attr & 0x08) !== 0) {
				lfnParts = [];
				continue;
			}

			let name = decodeFat12ShortName(buf, off);
			if (lfnParts.length > 0) {
				const csum = fat12ShortNameChecksum(buf, off);
				if (lfnParts.every((p) => p.checksum === csum)) {
					lfnParts.sort((a, b) => a.seq - b.seq);
					const joined = lfnParts.map((p) => p.text).join('').trim();
					if (joined) name = joined;
				}
			}
			lfnParts = [];
			if (!name || name === '.' || name === '..') continue;

			const view = new DataView(buf.buffer, buf.byteOffset + off, 32);
			const firstCluster = view.getUint16(26, true);
			const size = view.getUint32(28, true);
			const mtime = view.getUint16(22, true);
			const mdate = view.getUint16(24, true);

			entries.push({
				name,
				isDirectory: (attr & 0x10) !== 0,
				firstCluster,
				size,
				mtimeMs: decodeFat12DosDateTime(mdate, mtime),
			});
		}
		return entries;
	}

	private async readDirectory(cluster: number): Promise<Fat12DirEntry[]> {
		const raw =
			cluster === 0
				? await this.dev.read(this.rootDirOffset, this.rootDirBytes)
				: await this.readClusterChain(cluster);
		return this.parseDirectoryBytes(raw);
	}

	private async resolvePath(path: string): Promise<Fat12DirEntry | null> {
		const norm = normalizeVmRelPath(path);
		if (norm === '/') {
			return { name: '/', isDirectory: true, firstCluster: 0, size: 0, mtimeMs: 0 };
		}
		const parts = norm.slice(1).split('/');
		let cluster = 0;
		let current: Fat12DirEntry | null = null;
		for (const part of parts) {
			const list = await this.readDirectory(cluster);
			const needle = part.toLowerCase();
			const match = list.find((e) => e.name.toLowerCase() === needle);
			if (!match) return null;
			current = match;
			cluster = match.firstCluster;
		}
		return current;
	}

	async stat(path: string): Promise<DiskStat> {
		const entry = await this.resolvePath(path);
		if (!entry) {
			throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
		}
		return {
			isFile: !entry.isDirectory,
			isDirectory: entry.isDirectory,
			size: entry.isDirectory ? 0 : entry.size,
			mtimeMs: entry.mtimeMs,
		};
	}

	async readdir(path: string): Promise<string[]> {
		const entry = await this.resolvePath(path);
		if (!entry) {
			throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
		}
		if (!entry.isDirectory) {
			throw Object.assign(new Error(`ENOTDIR: ${path}`), { code: 'ENOTDIR' });
		}
		const list = await this.readDirectory(entry.firstCluster);
		return list.map((e) => e.name);
	}

	async readFile(path: string): Promise<Uint8Array> {
		const entry = await this.resolvePath(path);
		if (!entry) {
			throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
		}
		if (entry.isDirectory) {
			throw Object.assign(new Error(`EISDIR: ${path}`), { code: 'EISDIR' });
		}
		if (entry.size === 0 || entry.firstCluster < 2) return new Uint8Array(0);
		return this.readClusterChain(entry.firstCluster, entry.size);
	}

	async statfs(): Promise<DiskStatfs> {
		const fat = await this.loadFat();
		let freeClusters = 0;
		const limit = Math.min(this.totalClusters + 2, Math.floor((fat.length * 2) / 3));
		for (let c = 2; c < limit; c++) {
			if (this.readFat12Entry(fat, c) === 0) freeClusters++;
		}
		return {
			fsType: 'fat16',
			label: this.label,
			totalBytes: this.totalClusters * this.bytesPerCluster,
			freeBytes: freeClusters * this.bytesPerCluster,
			blockSize: this.bytesPerCluster,
		};
	}
}

async function openSingleVolumeFilesystem(dev: BlockDevice): Promise<DiskFilesystem | null> {
	// Check FAT12 before diskMountManager.openFilesystem because fat32.ts treats
	// "FAT12   " headers as 16-bit FAT and rejects DOS 3.3 floppies without an Extended BPB.
	if (await probeFat12(dev)) {
		return Fat12Filesystem.open(dev);
	}
	const { openFilesystem } = await import('../storage/fs/diskMountManager');
	return openFilesystem(dev);
}

export interface VmDiskPartition {
	index: number;
	offsetBytes: number;
	sizeBytes: number;
}

export interface OpenedVmVolume {
	fs: DiskFilesystem;
	partitions: VmDiskPartition[];
	// the partition the filesystem came from, null for an unpartitioned disk
	partitionIndex: number | null;
}

// partitionIndex null: the largest partition with a filesystem this module reads, so a
// Windows disk opens its OS volume rather than System Reserved or the EFI partition
export async function openVmVolumeFromDevice(dev: BlockDevice, partitionIndex: number | null = null): Promise<OpenedVmVolume> {
	const { SliceBlockDevice } = await import('../storage/fs/blockDevice');
	const { parsePartitionTable } = await import('../storage/fs/partitionTable');

	const table = await parsePartitionTable(dev);
	const partitions: VmDiskPartition[] = table.partitions.map((part, index) => ({
		index,
		offsetBytes: part.offsetBytes,
		sizeBytes: part.sizeBytes,
	}));
	if (partitions.length > 0) {
		const ordered =
			partitionIndex !== null
				? partitions.filter((p) => p.index === partitionIndex)
				: [...partitions].sort((a, b) => b.sizeBytes - a.sizeBytes);
		for (const part of ordered) {
			const slice = new SliceBlockDevice(dev, part.offsetBytes, part.sizeBytes);
			try {
				const fs = await openSingleVolumeFilesystem(slice);
				if (fs) return { fs, partitions, partitionIndex: part.index };
			} catch {
				// Try next partition.
			}
		}
		if (partitionIndex !== null) throw new Error(`No filesystem this reader knows on partition ${partitionIndex + 1}`);
	}

	const rawFs = await openSingleVolumeFilesystem(dev);
	if (rawFs) return { fs: rawFs, partitions, partitionIndex: null };
	throw new Error('Could not recognize a FAT12/FAT16/FAT32/NTFS/ext filesystem on this VM disk');
}

export async function openVmFilesystemFromDevice(dev: BlockDevice): Promise<DiskFilesystem> {
	return (await openVmVolumeFromDevice(dev)).fs;
}

export function doesLiveDiskMatchSlot(
	slot: VmStorageSlot | undefined,
	info: { size: number; drive: number },
): boolean {
	if (!slot) return true;
	if (slot.kind === 'fda') return info.drive === 0x00;
	if (slot.kind === 'hda') return info.drive === 0x80;
	return false;
}

export function selectPrimaryVmSlot(vm: VmConfig): VmStorageSlot | undefined {
	const order: ReadonlyArray<'hda' | 'fda' | 'cdrom'> =
		vm.bootOrder && vm.bootOrder.length > 0 ? vm.bootOrder : ['hda', 'fda', 'cdrom'];
	for (const kind of order) {
		const slot = vm.storage[kind];
		if (slot && slot.source !== 'none') return slot;
	}
	if (vm.storage.hda && vm.storage.hda.source !== 'none') return vm.storage.hda;
	if (vm.storage.fda && vm.storage.fda.source !== 'none') return vm.storage.fda;
	if (vm.storage.cdrom && vm.storage.cdrom.source !== 'none') return vm.storage.cdrom;
	return undefined;
}

// ---------------------------------------------------------------------------
// Live Registry
// ---------------------------------------------------------------------------

export interface VmDiskWriteEvent {
	vmId: string;
	relPath?: string;
	op: 'write' | 'delete' | 'rename' | 'disk-write';
	source: 'vm' | 'host';
}

const mountedDisks = new Map<string, MountedVmDisk>();
const listeners = new Set<(disks: MountedVmDisk[]) => void>();
const diskChangeNotifiers = new Map<string, (event: GVfsChangeEvent) => void>();
const diskOverlayInvalidators = new Map<string, (relPath?: string) => void>();
const diskDirtyMarkers = new Map<string, (relPath?: string) => void>();
const vmDiskWriteListeners = new Map<string, Set<(event: VmDiskWriteEvent) => void>>();

function notifyListeners(): void {
	const snapshot = listMountedVmDisks();
	for (const cb of listeners) {
		try {
			cb(snapshot);
		} catch {
			// Listener errors must not break registry updates.
		}
	}
	emitVmMountsChanged();
}

function emitVmDiskWriteEvent(event: VmDiskWriteEvent): void {
	const set = vmDiskWriteListeners.get(event.vmId);
	if (!set || set.size === 0) return;
	for (const cb of set) {
		try {
			cb(event);
		} catch {
			// Isolate write listener errors.
		}
	}
}

export function listMountedVmDisks(): MountedVmDisk[] {
	return [...mountedDisks.values()];
}

export function getMountedVmDisk(vmId: string): MountedVmDisk | undefined {
	return mountedDisks.get(vmId);
}

export function onMountedVmDisksChanged(cb: (disks: MountedVmDisk[]) => void): () => void {
	ensureStoreSync();
	listeners.add(cb);
	return () => {
		listeners.delete(cb);
	};
}

export function onVmDiskWrite(
	vmId: string,
	listener: (event: VmDiskWriteEvent) => void,
): () => void {
	let set = vmDiskWriteListeners.get(vmId);
	if (!set) {
		set = new Set();
		vmDiskWriteListeners.set(vmId, set);
	}
	set.add(listener);
	return () => {
		const cur = vmDiskWriteListeners.get(vmId);
		if (!cur) return;
		cur.delete(listener);
		if (cur.size === 0) {
			vmDiskWriteListeners.delete(vmId);
		}
	};
}

export function notifyVmDiskWrite(vmId: string, relPath?: string): void {
	const disk = mountedDisks.get(vmId);
	if (!disk) return;
	const normRel = relPath ? normalizeVmRelPath(relPath) : undefined;
	diskDirtyMarkers.get(vmId)?.(normRel);
	diskOverlayInvalidators.get(vmId)?.(normRel);
	disk.invalidateCache?.();
	diskChangeNotifiers.get(vmId)?.({ type: 'modify', path: normRel ?? '/' });
	emitVmDiskWriteEvent({
		vmId,
		relPath: normRel,
		op: 'disk-write',
		source: 'vm',
	});
}

const hashVmIno = (vmId: string, relPath: string): number => {
	const text = vmId + ':' + relPath;
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
	}
	return hash || 1;
};

export function registerRunningVmDisk(
	vm: VmConfig,
	options: RegisterRunningVmDiskOptions = {},
): MountedVmDisk {
	const volume = options.volume ?? primaryVmVolume(vm);
	const slot = vm.storage[volume.slotKind] ?? selectPrimaryVmSlot(vm);
	const cleanName = cleanVmLabel(vm.name);
	const mountPath = `${VM_MOUNT_ROOT}/${volume.key}`;
	const dwmStyle = inferVmDwmStyle(vm);
	const winTheme = dwmStyleToWin32HtmlTheme(dwmStyle);
	const iconUri = options.icon ?? getVmOsIconDataUri(vm.osFamily, vm.osLabel, vm.id, false);
	const dimmedIconUri = getVmOsIconDataUri(vm.osFamily, vm.osLabel, vm.id, true);
	// the live bridge exposes the boot disk only
	const session = volume.primary ? options.session : undefined;
	const hasLiveBridge = Boolean(session?.readLiveDisk);
	const biosDrive = volume.slotKind === 'hda' ? 0x80 : volume.slotKind === 'fda' ? 0x00 : -1;

	let fsInstance: DiskFilesystem | null = options.fs ?? null;
	let fsPromise: Promise<DiskFilesystem> | null = null;
	let usingLiveBridge = false;
	let liveBlockDevice: LiveSessionBlockDevice | null = null;
	let openGeneration = 0;
	// sectors of the saved state laid over the base image; null until known
	let overlaySectorCount: number | null = options.fs || options.blockDevice || biosDrive < 0 ? 0 : null;
	let overlayCountPromise: Promise<number> | null = null;
	let resumeKey = vmResumeState(vm, vibeBoxStore).key;
	// the prebuilt directory tree of the state a stopped VM resumes, exact for what the
	// guest sees; settled is set once the lookup finished
	const sidecarAllowed = !session && volume.primary && biosDrive >= 0 && !options.fs && !options.blockDevice;
	let sidecarPromise: Promise<VmStateSidecar | null> | null = null;
	let sidecarDirsPromise: Promise<SidecarDirs | null> | null = null;
	let sidecarDirsReady: SidecarDirs | null | undefined;
	const sidecar = (): Promise<VmStateSidecar | null> => {
		if (!sidecarAllowed) return Promise.resolve(null);
		sidecarPromise ??= vmStateSidecar(vmResumeState(vm, vibeBoxStore), biosDrive);
		return sidecarPromise;
	};
	const sidecarDirs = (): Promise<SidecarDirs | null> => {
		sidecarDirsPromise ??= sidecar()
			.then((sc) => (sc ? loadSidecarDirs(sc) : null))
			.then((dirs) => {
				sidecarDirsReady = dirs;
				return dirs;
			});
		return sidecarDirsPromise;
	};
	const sidecarStat = (dirs: SidecarDirs, normRel: string): VmDiskStat | null => {
		if (normRel === '/') return { isFile: false, isDirectory: true, size: 0, mtimeMs: 0 };
		const slash = normRel.lastIndexOf('/');
		const parent = slash <= 0 ? '/' : normRel.slice(0, slash);
		const name = normRel.slice(slash + 1).toLowerCase();
		const t = dirs.dirs.get(parent.toLowerCase())?.find((e) => e[0].toLowerCase() === name);
		if (!t) return null;
		return { isFile: t[2] !== 1, isDirectory: t[2] === 1, size: t[2] === 1 ? 0 : t[1], mtimeMs: t[3] * 1000 };
	};
	// the exact answer without touching the disk, when the prebuilt tree covers it
	const exactFromSidecar = async (fast: boolean | undefined): Promise<SidecarDirs | null> => {
		if (!sidecarAllowed || dirtyAll || dirtyPaths.size > 0) return null;
		if (fast && sidecarDirsReady === undefined) {
			void sidecarDirs();
			return null;
		}
		return sidecarDirs();
	};

	// Live write overlay for host-initiated edits/creations/deletes on top of the
	// running VM's live disk state.
	const overlayFiles = new Map<string, { data: Uint8Array; mtimeMs: number }>();
	const overlayDirs = new Map<string, { mtimeMs: number }>();
	const overlayDeleted = new Set<string>();

	// Track live VM guest writes so clean paths are served in <1 ms from the
	// pre-baked vm-dir-index.json.br while dirty paths fall through to the live disk.
	const useBakedIndex = !options.fs && !options.blockDevice && volume.primary;
	let dirtyAll = false;
	const dirtyPaths = new Set<string>();
	const dirtyDirs = new Set<string>();

	const isPathDirty = (normRel: string): boolean => {
		if (dirtyAll) return true;
		const lower = normRel.toLowerCase();
		if (dirtyPaths.has(lower)) return true;
		let cur = lower;
		while (cur.length > 1) {
			const slash = cur.lastIndexOf('/');
			cur = slash <= 0 ? '/' : cur.slice(0, slash);
			if (cur === '/') break;
			if (dirtyPaths.has(cur)) return true;
		}
		return false;
	};

	const isDirDirty = (normRel: string): boolean => {
		if (dirtyAll) return true;
		const lower = normRel.toLowerCase();
		return dirtyDirs.has(lower) || dirtyPaths.has(lower);
	};

	// how many guest sectors the saved state lays over the base image (reads only the
	// state's metadata, never the disk)
	const sectorOverlayCount = async (): Promise<number> => {
		if (overlaySectorCount !== null) return overlaySectorCount;
		if (!overlayCountPromise) {
			const state = vmResumeState(vm, vibeBoxStore);
			overlayCountPromise = loadVmSectorOverlay(vm.id, state, biosDrive).then((map) => {
				overlaySectorCount = map.size;
				return map.size;
			});
		}
		return overlayCountPromise;
	};

	const getBakedIndexIfClean = async (
		normRel: string,
		forDir: boolean,
		fast = false,
	): Promise<VmDirIndexRegistry | null> => {
		if (!useBakedIndex) return null;
		if (forDir ? isDirDirty(normRel) : isPathDirty(normRel)) return null;
		if (!fast) {
			// a running VM, or one resuming a state with guest writes, can differ anywhere
			if (session) return null;
			if ((await sectorOverlayCount()) > 0) return null;
		}
		const idx = getLoadedVmDirIndex() ?? (await ensureAutoPreloadedVmDirIndex());
		if (!idx || !idx.hasOs(mount)) return null;
		return idx;
	};

	const isDeleted = (normRel: string): boolean => {
		if (overlayDeleted.has(normRel)) return true;
		let cur = normRel;
		while (cur.length > 1) {
			const slash = cur.lastIndexOf('/');
			cur = slash <= 0 ? '/' : cur.slice(0, slash);
			if (cur === '/') break;
			if (overlayDeleted.has(cur)) return true;
		}
		return false;
	};

	const ensureOverlayParents = (normRel: string): void => {
		const now = Date.now();
		let cur = normRel;
		while (cur.length > 1) {
			const slash = cur.lastIndexOf('/');
			cur = slash <= 0 ? '/' : cur.slice(0, slash);
			if (cur === '/') break;
			overlayDeleted.delete(cur);
			if (!overlayDirs.has(cur)) overlayDirs.set(cur, { mtimeMs: now });
		}
	};

	const ensureFs = async (): Promise<DiskFilesystem> => {
		if (fsInstance) return fsInstance;
		if (!fsPromise) {
			const generation = openGeneration;
			fsPromise = (async () => {
				let dev: BlockDevice | null = options.blockDevice ?? null;
				if (!dev && session?.getLiveDiskInfo && session.readLiveDisk) {
					try {
						const info = await session.getLiveDiskInfo();
						// Only use the live worker disk bridge if its BIOS drive matches the VM's
						// primary boot slot (e.g. Windows 1.01 boots fda=0x00, while the worker
						// bridge reports hda=0x80 when an extras hard disk is also attached).
						if (info && info.size > 0 && doesLiveDiskMatchSlot(slot, info)) {
							liveBlockDevice = new LiveSessionBlockDevice(session, info.size, info.sectorSize || 512);
							dev = liveBlockDevice;
							usingLiveBridge = true;
						}
					} catch {
						// Fall back to slot device if the VM worker is still booting.
					}
				}
				if (!dev && slot) {
					dev = await createBlockDeviceForSlot(slot);
					if (biosDrive >= 0) {
						const state = vmResumeState(vm, vibeBoxStore);
						resumeKey = state.key;
						const sectors = await loadVmSectorOverlay(vm.id, state, biosDrive);
						overlaySectorCount = sectors.size;
						if (sectors.size > 0) dev = new OverlayBlockDevice(dev, sectors);
					}
				}
				if (!dev) {
					throw new Error(`VM "${cleanName}" has no attached disk in ${volume.slotKind}`);
				}
				const opened = await openVmVolumeFromDevice(dev, volume.partitionIndex);
				if (generation !== openGeneration) throw new Error(`${mountPath} was ejected`);
				fsInstance = opened.fs;
				mount.fsType = opened.fs instanceof Fat12Filesystem ? opened.fs.actualFsType : opened.fs.fsType;
				if (volume.primary && volume.slotKind === 'hda' && opened.partitions.length > 1) {
					registerSiblingPartitions(vm, opened.partitions, opened.partitionIndex);
				}
				notifyListeners();
				return opened.fs;
			})().catch((err) => {
				fsPromise = null;
				throw err;
			});
		}
		return fsPromise;
	};

	const gvfsSubscribers = new Set<(event: GVfsChangeEvent) => void>();
	const emitGvfsChange = (event: GVfsChangeEvent): void => {
		for (const listener of gvfsSubscribers) {
			try {
				listener(event);
			} catch {
				// isolate subscriber errors
			}
		}
	};
	diskChangeNotifiers.set(volume.key, emitGvfsChange);
	diskDirtyMarkers.set(volume.key, (relPath?: string) => {
		if (!relPath || relPath === '/') {
			dirtyAll = true;
			return;
		}
		const lower = relPath.toLowerCase();
		dirtyPaths.add(lower);
		const slash = lower.lastIndexOf('/');
		const parent = slash <= 0 ? '/' : lower.slice(0, slash);
		dirtyDirs.add(parent);
		dirtyDirs.add(lower);
	});
	diskOverlayInvalidators.set(volume.key, (relPath?: string) => {
		if (!relPath || relPath === '/') return;
		overlayFiles.delete(relPath);
		overlayDeleted.delete(relPath);
	});

	// closes the disk: the next listing opens it again, with the saved state of that moment
	const closeDisk = (): void => {
		openGeneration++;
		fsInstance = options.fs ?? null;
		fsPromise = null;
		liveBlockDevice = null;
		usingLiveBridge = false;
		if (!options.fs && !options.blockDevice && biosDrive >= 0) {
			overlaySectorCount = null;
			overlayCountPromise = null;
		}
		sidecarPromise = null;
		sidecarDirsPromise = null;
		sidecarDirsReady = undefined;
	};
	resumeStateWatchers.set(volume.key, () => {
		if (session) return;
		const next = vmResumeState(vm, vibeBoxStore).key;
		if (next === resumeKey) return;
		resumeKey = next;
		const wasOpen = fsInstance !== null || overlaySectorCount !== null;
		closeDisk();
		if (wasOpen) emitGvfsChange({ type: 'modify', path: '/' });
	});

	const fallbackLetter = volume.letter ?? (slot?.kind === 'fda' ? 'A:' : 'C:');
	const mount: MountedVmDisk = {
		vmId: volume.key,
		ownerVmId: vm.id,
		volume,
		name: cleanName,
		displayLabel: `${cleanName} (${fallbackLetter})`,
		mountPath,
		osFamily: vm.osFamily,
		osLabel: vm.osLabel,
		dwmStyle,
		winTheme,
		icon: iconUri,
		dimmedIcon: dimmedIconUri,
		slot,
		liveBridge: hasLiveBridge,
		fsType: options.fs?.fsType,
		readOnly: true,
		get diskId(): string {
			return `${volume.key}|${slot?.url ?? slot?.image ?? slot?.uploadId ?? ''}`;
		},
		get isOpen(): boolean {
			return fsInstance !== null && !options.fs;
		},
		get mayDifferFromIndex(): boolean {
			if (sidecarDirsReady && !dirtyAll && dirtyPaths.size === 0) return false;
			return Boolean(session) || dirtyAll || overlaySectorCount !== 0;
		},

		async prebuiltIcon(relPath: string): Promise<Uint8Array | null | undefined> {
			const sc = await sidecar();
			return sc ? sidecarIcon(sc, normalizeVmRelPath(relPath)) : undefined;
		},

		invalidateCache(): void {
			liveBlockDevice?.invalidateCache();
			if (fsInstance) {
				fsInstance.invalidateCache?.();
			}
		},

		eject(): void {
			const wasOpen = fsInstance !== null;
			closeDisk();
			gvfsMounted = false;
			if (wasOpen) emitGvfsChange({ type: 'modify', path: '/' });
			notifyListeners();
		},

		async listDir(relPath = '/', listOptions: VmDiskListOptions = {}): Promise<VmDiskDirEntry[]> {
			const normRel = normalizeVmRelPath(relPath);
			const byName = new Map<string, VmDiskDirEntry>();
			gvfsMounted = true;

			const prebuilt = isDeleted(normRel) ? null : await exactFromSidecar(listOptions.fast);
			if (prebuilt) {
				const tuples = prebuilt.dirs.get(normRel.toLowerCase());
				if (!tuples && (normRel !== '/' ? !overlayDirs.has(normRel) : overlayDirs.size === 0 && overlayFiles.size === 0)) {
					throw Object.assign(new Error(`ENOENT: no such file or directory, scandir '${normRel}'`), { code: 'ENOENT' });
				}
				if (!mount.fsType) mount.fsType = prebuilt.fsType;
				for (const t of tuples ?? []) {
					const childRel = normRel === '/' ? `/${t[0]}` : `${normRel}/${t[0]}`;
					if (isDeleted(childRel)) continue;
					byName.set(t[0], {
						name: t[0],
						relPath: childRel,
						path: `${mountPath}${childRel}`,
						directory: t[2] === 1,
						size: t[2] === 1 ? 0 : t[1],
						modified: t[3] * 1000,
					});
				}
			} else if (!isDeleted(normRel)) {
				const bakedIdx = await getBakedIndexIfClean(normRel, true, listOptions.fast);
				const tuples = bakedIdx ? bakedIdx.listDir(mount, normRel) : null;
				if (bakedIdx && (tuples !== null || !listOptions.fast)) {
					const tree = bakedIdx.getOsTree(mount);
					if (tree?.fsType && !mount.fsType) {
						mount.fsType = tree.fsType;
					}
					if (tuples !== null) {
						for (const tuple of tuples) {
							const name = tuple[0];
							if (!name || name === '.' || name === '..') continue;
							const childRel = normRel === '/' ? `/${name}` : `${normRel}/${name}`;
							if (isDeleted(childRel)) continue;
							const isDir = tuple[2] === 1;
							byName.set(name, {
								name,
								relPath: childRel,
								path: `${mountPath}${childRel}`,
								directory: isDir,
								size: isDir ? 0 : tuple[1],
								modified: (tuple[3] ?? 0) * 1000,
							});
						}
					} else if (normRel !== '/' ? !overlayDirs.has(normRel) : overlayDirs.size === 0 && overlayFiles.size === 0) {
						throw Object.assign(new Error(`ENOENT: no such file or directory, scandir '${normRel}'`), {
							code: 'ENOENT',
						});
					}
				} else {
					try {
						const fs = await ensureFs();
						if (fs.readdirStat) {
							for (const st of await fs.readdirStat(normRel)) {
								const name = st.name;
								if (!name || name === '.' || name === '..') continue;
								const childRel = normRel === '/' ? `/${name}` : `${normRel}/${name}`;
								if (isDeleted(childRel)) continue;
								byName.set(name, {
									name,
									relPath: childRel,
									path: `${mountPath}${childRel}`,
									directory: st.isDirectory,
									size: st.size,
									modified: st.mtimeMs,
								});
							}
						} else {
							const names = await fs.readdir(normRel);
							for (const name of names) {
								if (!name || name === '.' || name === '..') continue;
								const childRel = normRel === '/' ? `/${name}` : `${normRel}/${name}`;
								if (isDeleted(childRel)) continue;
								try {
									const st = await fs.stat(childRel);
									byName.set(name, {
										name,
										relPath: childRel,
										path: `${mountPath}${childRel}`,
										directory: st.isDirectory,
										size: st.size,
										modified: st.mtimeMs,
									});
								} catch {
									byName.set(name, {
										name,
										relPath: childRel,
										path: `${mountPath}${childRel}`,
										directory: false,
										size: 0,
										modified: 0,
									});
								}
							}
						}
					} catch (err) {
						if (normRel !== '/' ? !overlayDirs.has(normRel) : overlayDirs.size === 0 && overlayFiles.size === 0) {
							throw err;
						}
					}
				}
			}

			const prefix = normRel === '/' ? '/' : `${normRel}/`;
			for (const [dirPath, info] of overlayDirs) {
				if (!dirPath.startsWith(prefix)) continue;
				const rest = dirPath.slice(prefix.length);
				if (!rest || rest.includes('/')) continue;
				byName.set(rest, {
					name: rest,
					relPath: dirPath,
					path: `${mountPath}${dirPath}`,
					directory: true,
					size: 0,
					modified: info.mtimeMs,
				});
			}
			for (const [filePath, info] of overlayFiles) {
				if (!filePath.startsWith(prefix)) continue;
				const rest = filePath.slice(prefix.length);
				if (!rest || rest.includes('/')) continue;
				byName.set(rest, {
					name: rest,
					relPath: filePath,
					path: `${mountPath}${filePath}`,
					directory: false,
					size: info.data.byteLength,
					modified: info.mtimeMs,
				});
			}

			return [...byName.values()];
		},

		async stat(relPath = '/', statOptions: VmDiskListOptions = {}): Promise<VmDiskStat> {
			const normRel = normalizeVmRelPath(relPath);
			if (normRel === '/') {
				return { isFile: false, isDirectory: true, size: 0, mtimeMs: Date.now() };
			}
			const ovFile = overlayFiles.get(normRel);
			if (ovFile) {
				return { isFile: true, isDirectory: false, size: ovFile.data.byteLength, mtimeMs: ovFile.mtimeMs };
			}
			const ovDir = overlayDirs.get(normRel);
			if (ovDir) {
				return { isFile: false, isDirectory: true, size: 0, mtimeMs: ovDir.mtimeMs };
			}
			if (isDeleted(normRel)) {
				throw Object.assign(new Error(`ENOENT: no such file or directory, stat '${normRel}'`), { code: 'ENOENT' });
			}
			const prebuilt = await exactFromSidecar(statOptions.fast);
			if (prebuilt) {
				const st = sidecarStat(prebuilt, normRel);
				if (st) return st;
				throw Object.assign(new Error(`ENOENT: no such file or directory, stat '${normRel}'`), { code: 'ENOENT' });
			}
			const bakedIdx = await getBakedIndexIfClean(normRel, false, statOptions.fast);
			if (bakedIdx) {
				const st = bakedIdx.stat(mount, normRel);
				if (st) return st;
				if (!statOptions.fast) {
					throw Object.assign(new Error(`ENOENT: no such file or directory, stat '${normRel}'`), { code: 'ENOENT' });
				}
			}
			const fs = await ensureFs();
			const st = await fs.stat(normRel);
			return {
				isFile: st.isFile,
				isDirectory: st.isDirectory,
				size: st.size,
				mtimeMs: st.mtimeMs,
			};
		},

		async readFile(relPath: string): Promise<Uint8Array> {
			const normRel = normalizeVmRelPath(relPath);
			const ovFile = overlayFiles.get(normRel);
			if (ovFile) return ovFile.data.slice();
			if (isDeleted(normRel)) {
				throw Object.assign(new Error(`ENOENT: no such file or directory, open '${normRel}'`), { code: 'ENOENT' });
			}
			const fs = await ensureFs();
			return fs.readFile(normRel);
		},

		async readFileRange(relPath: string, offset: number, length: number): Promise<Uint8Array> {
			const normRel = normalizeVmRelPath(relPath);
			const ovFile = overlayFiles.get(normRel);
			if (ovFile) return ovFile.data.slice(offset, offset + length);
			if (isDeleted(normRel)) {
				throw Object.assign(new Error(`ENOENT: no such file or directory, open '${normRel}'`), { code: 'ENOENT' });
			}
			const fs = await ensureFs();
			if (fs.readRange) return fs.readRange(normRel, offset, length);
			return (await fs.readFile(normRel)).slice(offset, offset + length);
		},

		async writeFile(relPath: string, data: Uint8Array): Promise<void> {
			const normRel = normalizeVmRelPath(relPath);
			ensureOverlayParents(normRel);
			overlayDeleted.delete(normRel);
			overlayDirs.delete(normRel);
			overlayFiles.set(normRel, { data: data.slice(), mtimeMs: Date.now() });
			emitGvfsChange({ type: 'modify', path: normRel });
		},

		async mkdir(relPath: string): Promise<void> {
			const normRel = normalizeVmRelPath(relPath);
			if (normRel === '/') return;
			ensureOverlayParents(normRel);
			overlayDeleted.delete(normRel);
			overlayDirs.set(normRel, { mtimeMs: Date.now() });
			emitGvfsChange({ type: 'create', path: normRel });
		},

		async rm(relPath: string, recursive = false): Promise<void> {
			const normRel = normalizeVmRelPath(relPath);
			if (normRel === '/') return;
			overlayFiles.delete(normRel);
			overlayDirs.delete(normRel);
			overlayDeleted.add(normRel);
			if (recursive) {
				const prefix = `${normRel}/`;
				for (const key of [...overlayFiles.keys()]) {
					if (key.startsWith(prefix)) overlayFiles.delete(key);
				}
				for (const key of [...overlayDirs.keys()]) {
					if (key.startsWith(prefix)) overlayDirs.delete(key);
				}
			}
			emitGvfsChange({ type: 'delete', path: normRel });
		},

		async rename(fromRelPath: string, toRelPath: string): Promise<void> {
			const fromNorm = normalizeVmRelPath(fromRelPath);
			const toNorm = normalizeVmRelPath(toRelPath);
			if (fromNorm === toNorm) return;
			const st = await mount.stat(fromNorm);
			if (st.isDirectory) {
				await mount.mkdir!(toNorm);
				await mount.rm!(fromNorm, true);
			} else {
				const bytes = await mount.readFile(fromNorm);
				await mount.writeFile!(toNorm, bytes);
				await mount.rm!(fromNorm, false);
			}
			emitGvfsChange({ type: 'rename', path: toNorm });
		},

		async statfs(): Promise<DiskStatfs> {
			if (!fsInstance) {
				const bakedIdx = await getBakedIndexIfClean('/', true, true);
				if (bakedIdx) {
					const tree = bakedIdx.getOsTree(mount);
					const fallbackSize = slot?.size && slot.size > 0 ? slot.size : 512 * 1024 * 1024;
					const fsType: DiskStatfs['fsType'] =
						tree?.fsType === 'ntfs'
							? 'ntfs'
							: tree?.fsType === 'fat16' || tree?.fsType === 'fat12'
								? 'fat16'
								: 'fat32';
					return {
						fsType,
						label: cleanName,
						totalBytes: fallbackSize,
						freeBytes: Math.floor(fallbackSize * 0.5),
						blockSize: 4096,
					};
				}
			}
			try {
				const fs = await ensureFs();
				return await fs.statfs();
			} catch {
				const fallbackSize = slot?.size && slot.size > 0 ? slot.size : 0;
				return {
					fsType: 'fat32',
					label: cleanName,
					totalBytes: fallbackSize,
					freeBytes: Math.floor(fallbackSize * 0.5),
					blockSize: 4096,
				};
			}
		},

		async exists(relPath: string): Promise<boolean> {
			const normRel = normalizeVmRelPath(relPath);
			if (normRel === '/') return true;
			if (overlayFiles.has(normRel) || overlayDirs.has(normRel)) return true;
			if (isDeleted(normRel)) return false;
			const prebuilt = await exactFromSidecar(false);
			if (prebuilt) return sidecarStat(prebuilt, normRel) !== null;
			const bakedIdx = await getBakedIndexIfClean(normRel, false);
			if (bakedIdx) {
				return bakedIdx.stat(mount, normRel) !== null;
			}
			try {
				const fs = await ensureFs();
				await fs.stat(normRel);
				return true;
			} catch {
				return false;
			}
		},
	};

	// Register the volume into the real GVfsManager so /mnt/vm/<key> and Thunar's
	// Devices sidebar expose it live (and allow unmounting/remounting without shutting
	// down the VM). Read-only: see the write policy at the top of this file.
	let gvfsMounted = true;
	const readOnlyError = (syscall: string, relPath: string): Error =>
		Object.assign(new Error(`EROFS: read-only VM disk, ${syscall} '${mountPath}${normalizeVmRelPath(relPath)}'`), {
			code: 'EROFS',
			syscall,
		});
	const gvfsBackend: GVfsBackend = {
		scheme: 'vm',
		id: volume.key,
		label: volume.primary ? cleanName : `${cleanName} ${volume.label}`,
		iconName: 'computer',
		iconUrl: iconUri,
		dimmedIconUrl: dimmedIconUri,
		pixelatedIcon: false,
		get mounted() {
			return gvfsMounted;
		},
		removable: false,
		canEject: true,
		keepWhenUnmounted: true,
		readOnly: true,
		friendlyMountPath: mountPath,
		get metadata() {
			const vmState = vibeBoxStore.getState(vm.id);
			const isLive = Boolean(session) || vmState === 'running' || vmState === 'paused';
			return {
				vmId: vm.id,
				vmName: cleanName,
				volume: volume.label,
				osFamily: vm.osFamily,
				osLabel: vm.osLabel,
				vmState,
				isLive,
				protocol: 'mtp',
				engine: session?.engine ?? vm.engine ?? 'vibedos',
				bridgeMode:
					usingLiveBridge || hasLiveBridge
						? 'Live VM Kernel Bridge'
						: isLive
							? 'Live VM MTP Bridge'
							: slot?.url && isVextUrl(slot.url)
								? 'Lazy Extent Catalog Bridge'
								: 'Disk Image Bridge',
				fsType: mount.fsType ?? 'Auto',
			};
		},
		async stat(relPath: string): Promise<GVfsStat> {
			const normRel = normalizeVmRelPath(relPath);
			// the root is a directory even when the image cannot be read yet, so a file
			// manager can open it and show what the listing returns
			const st =
				normRel === '/'
					? await guardVmFs('stat', mountPath, () => mount.stat(normRel)).catch(() => ({
							isFile: false,
							isDirectory: true,
							size: 0,
							mtimeMs: 0,
						}))
					: await guardVmFs('stat', mountPath + normRel, () => mount.stat(normRel));
			const mtime = st.mtimeMs || Date.now();
			return {
				isFile: st.isFile,
				isDirectory: st.isDirectory,
				isSymlink: false,
				size: st.size,
				mtimeMs: mtime,
				atimeMs: mtime,
				ctimeMs: mtime,
				mode: st.isDirectory ? 0o040555 : 0o100444,
				uid: 1000,
				gid: 1000,
				ino: hashVmIno(volume.key, normRel),
				nlink: st.isDirectory ? 2 : 1,
				rdev: 0,
				blksize: 4096,
				blocks: Math.ceil(st.size / 512),
			};
		},
		async readdir(relPath: string): Promise<string[]> {
			const normRel = normalizeVmRelPath(relPath);
			const listing = guardVmFs('scandir', mountPath + (normRel === '/' ? '' : normRel), () => mount.listDir(normRel));
			// an image with no filesystem this reader knows lists as empty, not as an error
			const entries = normRel === '/' ? await listing.catch(() => []) : await listing;
			return entries.map((e) => e.name);
		},
		async readFile(relPath: string): Promise<Uint8Array> {
			return guardVmFs('open', mountPath + normalizeVmRelPath(relPath), () => mount.readFile(relPath));
		},
		async writeFile(relPath: string): Promise<void> {
			throw readOnlyError('open', relPath);
		},
		async mkdir(relPath: string): Promise<void> {
			throw readOnlyError('mkdir', relPath);
		},
		async unlink(relPath: string): Promise<void> {
			throw readOnlyError('unlink', relPath);
		},
		async rm(relPath: string): Promise<void> {
			throw readOnlyError('rm', relPath);
		},
		async rename(fromRelPath: string): Promise<void> {
			throw readOnlyError('rename', fromRelPath);
		},
		async statfs(): Promise<GVfsStatFs> {
			const sf = await mount.statfs!();
			const used = Math.max(0, sf.totalBytes - sf.freeBytes);
			return {
				type: sf.fsType,
				totalBytes: sf.totalBytes,
				freeBytes: sf.freeBytes,
				availableBytes: sf.freeBytes,
				usedBytes: used,
				filesystemId: `vm:${volume.key}`,
				maxNameLength: 255,
				capacityScope: 'mount',
			};
		},
		mount(): void {
			gvfsMounted = true;
			mount.invalidateCache?.();
		},
		unmount(): void {
			gvfsMounted = false;
			closeDisk();
			// an unregistered volume already told its listeners it went away
			if (mountedDisks.get(volume.key) === mount) notifyListeners();
		},
		subscribe(listener: (event: GVfsChangeEvent) => void): () => void {
			gvfsSubscribers.add(listener);
			return () => {
				gvfsSubscribers.delete(listener);
			};
		},
	};

	mountedDisks.set(volume.key, mount);
	gvfsManager.mount(gvfsBackend, { friendlyPath: mountPath });
	notifyListeners();
	return mount;
}

// stat, readdir and readFile on a VM disk: a missing path, an unreadable image or a
// failed fetch reaches the file manager as ENOENT, and a fetch that stalls as EIO
// after VM_FS_TIMEOUT_MS, so a stopped or broken VM never leaves a view hanging
const VM_FS_TIMEOUT_MS = 20_000;

function vmFsError(code: 'ENOENT' | 'EIO', syscall: string, path: string): Error {
	return Object.assign(new Error(`${code}: ${syscall} '${path}'`), { code, syscall, path });
}

async function guardVmFs<T>(syscall: string, path: string, op: () => Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			op(),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(vmFsError('EIO', syscall, path)), VM_FS_TIMEOUT_MS);
			}),
		]);
	} catch (err) {
		if ((err as { code?: string } | null)?.code === 'EIO') throw err;
		throw vmFsError('ENOENT', syscall, path);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

const LETTER_FAMILIES: ReadonlySet<VmOsFamily> = new Set([
	'dos',
	'win31',
	'win95',
	'win98',
	'win2k',
	'win7',
	'win81',
	'win10',
	'win11',
	'reactos',
]);

const usesDriveLetters = (vm: VmConfig): boolean =>
	LETTER_FAMILIES.has(vm.osFamily) || vm.group === 'Windows' || vm.group === 'DOS';

const slotHasMedia = (slot: VmStorageSlot | undefined): slot is VmStorageSlot =>
	Boolean(slot && slot.source !== 'none' && (slot.url || slot.image || slot.uploadId || slot.source === 'preset'));

const SLOT_NAMES = {
	letters: { fda: 'Floppy Disk', hda: 'Local Disk', cdrom: 'CD Drive' },
	plain: { fda: 'Floppy Disk', hda: 'Hard Disk', cdrom: 'CD-ROM' },
} as const;

// the boot disk volume: hda unless the VM boots a floppy with no hard disk
export function primaryVmVolume(vm: VmConfig): VmVolumeInfo {
	const slot = selectPrimaryVmSlot(vm);
	const kind = slot?.kind === 'fda' && !slotHasMedia(vm.storage.hda) ? 'fda' : slotHasMedia(vm.storage.hda) ? 'hda' : (slot?.kind ?? 'hda');
	const letters = usesDriveLetters(vm);
	const letter = letters ? (kind === 'fda' ? 'A:' : kind === 'cdrom' ? 'D:' : 'C:') : null;
	const name = (letters ? SLOT_NAMES.letters : SLOT_NAMES.plain)[kind];
	return {
		key: vm.id,
		ownerVmId: vm.id,
		slotKind: kind,
		partitionIndex: null,
		primary: true,
		letter,
		label: letter ? `${name} (${letter})` : name,
	};
}

// every disk of a VM from its configuration alone, so the side pane lists them without
// reading anything; partitions beyond the OS one join once the disk has been opened
export function vmVolumeSpecs(vm: VmConfig): VmVolumeInfo[] {
	const primary = primaryVmVolume(vm);
	const letters = usesDriveLetters(vm);
	const names = letters ? SLOT_NAMES.letters : SLOT_NAMES.plain;
	const out: VmVolumeInfo[] = [];
	for (const kind of ['fda', 'hda', 'cdrom'] as const) {
		if (!slotHasMedia(vm.storage[kind])) continue;
		if (kind === primary.slotKind) {
			out.push(primary);
			continue;
		}
		const letter = letters ? (kind === 'fda' ? 'A:' : kind === 'hda' ? 'C:' : 'D:') : null;
		out.push({
			key: `${vm.id}.${kind}`,
			ownerVmId: vm.id,
			slotKind: kind,
			partitionIndex: null,
			primary: false,
			letter,
			label: letter ? `${names[kind]} (${letter})` : names[kind],
		});
	}
	if (out.length === 0) out.push(primary);
	for (const [key, mount] of mountedDisks) {
		if (mount.ownerVmId === vm.id && mount.volume.partitionIndex !== null && !out.some((v) => v.key === key)) {
			out.push(mount.volume);
		}
	}
	return out;
}

// the other partitions of an opened boot disk, as volumes of their own without letters
// (the OS volume keeps C:, as System Reserved has none in the guest)
function registerSiblingPartitions(vm: VmConfig, partitions: VmDiskPartition[], chosen: number | null): void {
	const current = vibeBoxStore.getVms().find((v) => v.id === vm.id);
	if (!current) return;
	for (const part of partitions) {
		if (part.index === chosen) continue;
		const key = `${vm.id}.p${part.index + 1}`;
		if (mountedDisks.has(key)) continue;
		registerRunningVmDisk(current, {
			volume: {
				key,
				ownerVmId: vm.id,
				slotKind: 'hda',
				partitionIndex: part.index,
				primary: false,
				letter: null,
				label: `Partition ${part.index + 1}`,
			},
		});
	}
}

// Mounts a stopped VM preset lazily under /mnt/vm/<vm.id>. No disk image or
// extent map is fetched until a caller lists a directory or reads a file.
// If the VM is already mounted with an active live session bridge, keep it.
export function registerPresetVmDisk(
	vm: VmConfig,
	options: RegisterRunningVmDiskOptions = {},
): MountedVmDisk {
	const key = options.volume?.key ?? vm.id;
	const existing = mountedDisks.get(key);
	if (existing?.liveBridge && !options.session && !options.fs && !options.blockDevice) {
		return existing;
	}
	return registerRunningVmDisk(vm, options);
}

// Mounts every disk of every vibeBox VM lazily under /mnt/vm, without fetching anything.
// The name stays from when only Windows presets were mounted.
export function registerAllWindowsVmDisks(vms?: readonly VmConfig[]): MountedVmDisk[] {
	if (typeof location !== 'undefined' && !loadedVmDirIndex) {
		void preloadVmDirIndex();
	}
	ensureStoreSync();
	const candidates = vms ?? vibeBoxStore.getVms();
	const mounted: MountedVmDisk[] = [];
	for (const vm of candidates) {
		if (!isOfflineBrowsableVm(vm)) continue;
		for (const volume of vmVolumeSpecs(vm)) {
			// a running VM keeps its live mount
			mounted.push(mountedDisks.get(volume.key) ?? registerPresetVmDisk(vm, { volume }));
		}
	}
	return mounted;
}

export const registerAllVmDisks = registerAllWindowsVmDisks;

// VMs with at least one disk this module can try to read while the VM is stopped
function isOfflineBrowsableVm(vm: VmConfig): boolean {
	return ['fda', 'hda', 'cdrom'].some((k) => slotHasMedia(vm.storage[k as 'fda' | 'hda' | 'cdrom']));
}

const resumeStateWatchers = new Map<string, () => void>();
let storeSyncStarted = false;

function dropVolume(key: string): void {
	mountedDisks.delete(key);
	diskChangeNotifiers.delete(key);
	diskOverlayInvalidators.delete(key);
	diskDirtyMarkers.delete(key);
	resumeStateWatchers.delete(key);
	void gvfsManager.unmount(`vm:${key}`, { remove: true });
}

// new VMs appear and deleted ones disappear without a reload; a stopped VM whose saved
// state changed (Save State, Discard) reopens its disks against the new state
function syncWithStore(): void {
	const vms = vibeBoxStore.getVms();
	const byId = new Map(vms.map((vm) => [vm.id, vm]));
	let changed = false;
	for (const [key, mount] of [...mountedDisks]) {
		const vm = byId.get(mount.ownerVmId);
		const stillThere = vm && isOfflineBrowsableVm(vm) && (mount.volume.partitionIndex !== null || vmVolumeSpecs(vm).some((v) => v.key === key));
		if (!stillThere) {
			dropVolume(key);
			changed = true;
		}
	}
	for (const vm of vms) {
		if (!isOfflineBrowsableVm(vm)) continue;
		for (const volume of vmVolumeSpecs(vm)) {
			if (mountedDisks.has(volume.key)) continue;
			registerRunningVmDisk(vm, { volume });
			changed = true;
		}
	}
	for (const watch of resumeStateWatchers.values()) watch();
	if (changed) notifyListeners();
}

function ensureStoreSync(): void {
	if (storeSyncStarted) return;
	storeSyncStarted = true;
	vibeBoxStore.subscribe(() => syncWithStore());
}

// Takes the live mount of a VM down when it stops. A VM whose image is readable
// stays under /mnt/vm/<vmId>, read from the image as a mounted disk image is, unless
// keepOffline is false.
export function unregisterRunningVmDisk(vmId: string, options: { keepOffline?: boolean } = {}): boolean {
	const removed = mountedDisks.delete(vmId);
	diskChangeNotifiers.delete(vmId);
	diskOverlayInvalidators.delete(vmId);
	diskDirtyMarkers.delete(vmId);
	resumeStateWatchers.delete(vmId);
	const unmounted = gvfsManager.unmount(`vm:${vmId}`, { remove: true });
	if (removed) {
		notifyListeners();
	}
	const vm = options.keepOffline === false ? undefined : vibeBoxStore.getVms().find((v) => v.id === vmId);
	if (vm && isOfflineBrowsableVm(vm)) {
		// after the unmount's own events, so the file manager sees unmount then mount
		void unmounted.finally(() => {
			if (!mountedDisks.has(vmId)) registerPresetVmDisk(vm);
		});
	}
	return removed;
}

// One file from a VM preset's disk image, read whether the VM runs or not: the
// Win32 HLE takes system files the OS catalogs list but serve no bytes for
// (aero.msstyles, atl.dll, mfc42.dll) from the image of the same Windows release.
// null when the VM, the file or the image cannot be read.
export async function readVmPresetFile(vmId: string, relPath: string): Promise<Uint8Array | null> {
	let mount = mountedDisks.get(vmId);
	if (!mount) {
		const vm = vibeBoxStore.getVms().find((v) => v.id === vmId);
		if (!vm || !isOfflineBrowsableVm(vm)) return null;
		mount = registerPresetVmDisk(vm);
	}
	try {
		return await guardVmFs('open', `${mount.mountPath}${normalizeVmRelPath(relPath)}`, () => mount.readFile(normalizeVmRelPath(relPath)));
	} catch {
		return null;
	}
}

// every readable VM disk appears under /mnt/vm the first time anything looks there
gvfsManager.registerLazyMountRoot(VM_MOUNT_ROOT, () => {
	registerAllWindowsVmDisks();
});

const trackedVmStates = new Map<string, VmState>();

// Ensure every browsable vibeBox VM is immediately registered in GVfsManager
// so Thunar's Devices sidebar always shows all VMs at once (not just the open one).
export function syncLiveVmMounts(): void {
	const vms = vibeBoxStore.getVms();
	const beforeCount = mountedDisks.size;
	for (const vm of vms) {
		trackedVmStates.set(vm.id, vibeBoxStore.getState(vm.id));
	}
	registerAllWindowsVmDisks(vms);
	if (mountedDisks.size === beforeCount) {
		gvfsManager.refreshMounts();
	}
}
(globalThis as { __vibeosSyncLiveVmMounts?: () => void }).__vibeosSyncLiveVmMounts = syncLiveVmMounts;

vibeBoxStore.subscribe(() => {
	const vms = vibeBoxStore.getVms();
	const currentIds = new Set<string>();
	let stateChanged = false;
	for (const vm of vms) {
		currentIds.add(vm.id);
		const nextState = vibeBoxStore.getState(vm.id);
		const prevState = trackedVmStates.get(vm.id);
		if (prevState !== nextState) {
			trackedVmStates.set(vm.id, nextState);
			stateChanged = true;
		}
	}
	for (const id of [...trackedVmStates.keys()]) {
		if (!currentIds.has(id)) {
			trackedVmStates.delete(id);
			stateChanged = true;
		}
	}
	if (stateChanged) {
		syncLiveVmMounts();
	}
});

export function clearMountedVmDisks(): void {
	const ids = [...mountedDisks.keys()];
	diskChangeNotifiers.clear();
	diskOverlayInvalidators.clear();
	diskDirtyMarkers.clear();
	resumeStateWatchers.clear();
	vmDiskWriteListeners.clear();
	for (const id of ids) {
		void gvfsManager.unmount(`vm:${id}`, { remove: true });
	}
	if (mountedDisks.size === 0) return;
	mountedDisks.clear();
	notifyListeners();
}

// ---------------------------------------------------------------------------
// Composite NtFsLike adapter: C:\ -> mounted VM disk (with write overlay),
// Z:\ (and any POSIX path outside drive_c) -> real vibeOS VFS (including /mnt/vm/...)
// ---------------------------------------------------------------------------

export function createVmMountedNtFs(
	baseFs: NtFsLike,
	mount: MountedVmDisk,
	prefix = DEFAULT_WINE_PREFIX,
): NtFsLike {
	const driveCRoot = `${normalizePosix(prefix)}/drive_c`;
	const overlayFiles = new Map<string, Uint8Array>();
	const overlayDirs = new Set<string>([driveCRoot]);

	const toDriveCRel = (posixPath: string): string | null => {
		const norm = normalizePosix(posixPath);
		if (norm === driveCRoot) return '/';
		if (norm.startsWith(`${driveCRoot}/`)) {
			return norm.slice(driveCRoot.length);
		}
		return null;
	};

	const ensureOverlayParentDirs = (normPath: string): void => {
		let cur = normPath;
		while (cur.length > driveCRoot.length) {
			const slash = cur.lastIndexOf('/');
			if (slash <= 0) break;
			cur = cur.slice(0, slash);
			if (cur.startsWith(driveCRoot)) {
				overlayDirs.add(cur);
			}
		}
	};

	const decodeUtf8 = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
	const encodeUtf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

	return {
		async exists(path: string): Promise<boolean> {
			const norm = normalizePosix(path);
			const relC = toDriveCRel(norm);
			if (relC !== null) {
				if (overlayFiles.has(norm) || overlayDirs.has(norm)) return true;
				if (await mount.exists(relC)) return true;
				return baseFs.exists(norm);
			}
			const vmParsed = parseVmMountPath(norm);
			if (vmParsed?.mount) {
				return vmParsed.mount.exists(vmParsed.relPath);
			}
			if (norm === VM_MOUNT_ROOT) return true;
			return baseFs.exists(norm);
		},

		async stat(path: string): Promise<NtFsStat> {
			const norm = normalizePosix(path);
			const relC = toDriveCRel(norm);
			if (relC !== null) {
				const ov = overlayFiles.get(norm);
				if (ov) {
					return { isFile: true, isDirectory: false, size: ov.byteLength, mtimeMs: Date.now() };
				}
				if (overlayDirs.has(norm)) {
					return { isFile: false, isDirectory: true, size: 0, mtimeMs: Date.now() };
				}
				try {
					return await mount.stat(relC);
				} catch {
					return baseFs.stat(norm);
				}
			}
			if (norm === VM_MOUNT_ROOT) {
				return { isFile: false, isDirectory: true, size: 0, mtimeMs: Date.now() };
			}
			const vmParsed = parseVmMountPath(norm);
			if (vmParsed?.mount) {
				return vmParsed.mount.stat(vmParsed.relPath);
			}
			return baseFs.stat(norm);
		},

		async readdir(path: string): Promise<string[]> {
			const norm = normalizePosix(path);
			const relC = toDriveCRel(norm);
			if (relC !== null) {
				const names = new Set<string>();
				try {
					const entries = await mount.listDir(relC);
					for (const e of entries) names.add(e.name);
				} catch {
					// Directory might exist only in overlay or baseFs.
				}
				try {
					if (await baseFs.exists(norm)) {
						for (const n of await baseFs.readdir(norm)) names.add(n);
					}
				} catch {
					// Ignore missing baseFs directory.
				}
				const prefixDir = norm === '/' ? '/' : `${norm}/`;
				for (const key of [...overlayFiles.keys(), ...overlayDirs.values()]) {
					if (key.startsWith(prefixDir)) {
						const rest = key.slice(prefixDir.length);
						const first = rest.split('/')[0];
						if (first) names.add(first);
					}
				}
				return [...names].sort((a, b) => a.localeCompare(b));
			}
			if (norm === VM_MOUNT_ROOT) {
				return listMountedVmDisks().map((d) => d.vmId);
			}
			const vmParsed = parseVmMountPath(norm);
			if (vmParsed?.mount) {
				const entries = await vmParsed.mount.listDir(vmParsed.relPath);
				return entries.map((e) => e.name);
			}
			return baseFs.readdir(norm);
		},

		async readFileBytes(path: string): Promise<Uint8Array> {
			const norm = normalizePosix(path);
			const relC = toDriveCRel(norm);
			if (relC !== null) {
				const ov = overlayFiles.get(norm);
				if (ov) return ov.slice();
				try {
					return await mount.readFile(relC);
				} catch {
					return baseFs.readFileBytes(norm);
				}
			}
			const vmParsed = parseVmMountPath(norm);
			if (vmParsed?.mount) {
				return vmParsed.mount.readFile(vmParsed.relPath);
			}
			return baseFs.readFileBytes(norm);
		},

		async readFile(path: string): Promise<string> {
			const bytes = await this.readFileBytes(path);
			return decodeUtf8(bytes);
		},

		async writeFileBytes(path: string, data: Uint8Array): Promise<void> {
			const norm = normalizePosix(path);
			const relC = toDriveCRel(norm);
			if (relC !== null) {
				ensureOverlayParentDirs(norm);
				overlayFiles.set(norm, data.slice());
				return;
			}
			await baseFs.writeFileBytes(norm, data);
		},

		async writeFile(path: string, data: string): Promise<void> {
			await this.writeFileBytes(path, encodeUtf8(data));
		},

		async mkdir(path: string, opts?: { recursive?: boolean }): Promise<void> {
			const norm = normalizePosix(path);
			const relC = toDriveCRel(norm);
			if (relC !== null) {
				ensureOverlayParentDirs(norm);
				overlayDirs.add(norm);
				return;
			}
			await baseFs.mkdir(norm, opts);
		},

		async rm(path: string, opts?: { recursive?: boolean }): Promise<void> {
			const norm = normalizePosix(path);
			const relC = toDriveCRel(norm);
			if (relC !== null) {
				overlayFiles.delete(norm);
				overlayDirs.delete(norm);
				return;
			}
			await baseFs.rm(norm, opts);
		},

		async rename(from: string, to: string): Promise<void> {
			const normFrom = normalizePosix(from);
			const normTo = normalizePosix(to);
			if (toDriveCRel(normFrom) !== null || toDriveCRel(normTo) !== null) {
				const bytes = await this.readFileBytes(normFrom);
				await this.writeFileBytes(normTo, bytes);
				await this.rm(normFrom);
				return;
			}
			await baseFs.rename(normFrom, normTo);
		},
	};
}

// ---------------------------------------------------------------------------
// File opening bridge (EXE -> vibeDOS Suite Win32 HLE; non-EXE -> native apps)
// ---------------------------------------------------------------------------

async function defaultStageVmFile(mount: MountedVmDisk, relPath: string): Promise<string> {
	const fs = await import('./fsPromises');
	const normRel = normalizeVmRelPath(relPath);
	const base = normRel.slice(normRel.lastIndexOf('/') + 1) || 'file';
	const stageDir = `/tmp/vm-open/${mount.vmId}`;
	await fs.mkdir(stageDir, { recursive: true });
	const stagedPath = `${stageDir}/${base}`;
	const bytes = await mount.readFile(normRel);
	await fs.writeFile(stagedPath, bytes);
	return stagedPath;
}

export async function openVmDiskFile(
	api: DesktopAPI,
	mount: MountedVmDisk,
	relPath: string,
	handlers: OpenVmDiskFileHandlers = {},
): Promise<VmDiskOpenRoute> {
	const route = classifyVmDiskFileRoute(mount.vmId, relPath);

	if (route.kind === 'win32-exe') {
		if (handlers.launchWin32Exe) {
			await handlers.launchWin32Exe(api, mount, route.relPath);
		} else {
			const { openWin32ExeFromVmDisk } = await import('./win32Runner');
			openWin32ExeFromVmDisk(api, mount, route.relPath);
		}
		return route;
	}

	const stage = handlers.stageFile ?? defaultStageVmFile;
	const stagedPath = await stage(mount, route.relPath);

	if (route.kind === 'html') {
		const bytes = await mount.readFile(route.relPath);
		const blob = new Blob([bytes.slice()], { type: 'text/html' });
		const url = URL.createObjectURL(blob);
		api.openBrowser(url);
		return route;
	}

	const openApp =
		handlers.openStagedApp ??
		(async (appId: string, args: string[]) => {
			const { openVibeosApp } = await import('./appRegistry');
			return openVibeosApp(appId, args);
		});

	if (route.kind === 'image') {
		const launched = await openApp('ristretto', [stagedPath]);
		if (launched) return route;
	}

	if (route.kind === 'text') {
		const launched = await openApp('org.xfce.mousepad', [stagedPath]);
		if (launched) return route;
		const launchedFallback = await openApp('text-editor', [stagedPath]);
		if (launchedFallback) return route;
	}

	if (handlers.openWith) {
		await handlers.openWith(api, stagedPath);
	} else {
		const { openWithDialog } = await import('./xfceLauncherDialog');
		await openWithDialog(api, stagedPath);
	}
	return route;
}

// ---------------------------------------------------------------------------
// Instant PE Stub Metadata / Header Lookup (zero .vpack.br wait for Explorer)
// ---------------------------------------------------------------------------

export interface VmPeStubMetadata {
	readonly name: string;
	readonly osId: string;
	readonly path: string;
	readonly fileSize: number;
	readonly machine: number;
	readonly subsystem: number;
	readonly isDll: boolean;
	readonly versionInfo?: PeStubVersionInfo;
	readonly iconDataUrl?: string;
	readonly previewId?: string;
	readonly exports: readonly PeStubExportTuple[];
	readonly imports: Record<string, string[]>;
	readonly entry: PeStubEntry;
}

const PE_STUB_EXT_RE = /\.(exe|dll|cpl|sys)$/i;

export function inferCatalogOsIdForVm(vmIdOrMount: string | MountedVmDisk): string | undefined {
	const hay =
		typeof vmIdOrMount === 'string'
			? vmIdOrMount.toLowerCase()
			: `${vmIdOrMount.vmId} ${vmIdOrMount.osFamily} ${vmIdOrMount.osLabel}`.toLowerCase();
	if (/win11|tiny11|windows\s*11/.test(hay)) return 'win11';
	if (/win10(?!\d)|tiny10|windows\s*10(?!\d)/.test(hay)) return 'win10';
	if (/win81|tiny81|win8\b|windows\s*8/.test(hay)) return 'win81';
	if (/win7|tiny7|windows\s*7|vista/.test(hay)) return 'win7';
	if (/winxp|sandboxp|windows\s*xp/.test(hay)) return 'winxp';
	if (/win2k|windows\s*2000/.test(hay)) return 'win2k';
	if (/winnt4|nt\s*4/.test(hay)) return 'winnt4';
	if (/winnt351|nt\s*3\.51/.test(hay)) return 'winnt351';
	if (/winnt31|nt\s*3\.1/.test(hay)) return 'winnt31';
	if (/winme|windows\s*me/.test(hay)) return 'winme';
	if (/win98|windows\s*98/.test(hay)) return 'win98';
	if (/win95|windows\s*95/.test(hay)) return 'win95';
	return undefined;
}

export async function preloadVmPeStubs(
	url = DEFAULT_PE_STUB_PACK_URL,
): Promise<PeStubRegistry | null> {
	try {
		return await getPeStubRegistry(url);
	} catch {
		return null;
	}
}

function toVmPeStubMetadata(entry: PeStubEntry, registry: PeStubRegistry): VmPeStubMetadata {
	const canonical = entry.exports.length > 0 ? entry : (registry.getEntry(entry.name) ?? entry);
	return {
		name: entry.name,
		osId: entry.osId,
		path: entry.path,
		fileSize: entry.fileSize,
		machine: entry.machine,
		subsystem: entry.subsystem,
		isDll: (entry.characteristics & PE_IMAGE_FILE_DLL) !== 0,
		versionInfo: entry.versionInfo,
		iconDataUrl: entry.iconDataUrl,
		previewId: entry.previewId ?? canonical.previewId,
		exports: canonical.exports,
		imports: entry.imports,
		entry,
	};
}

/**
 * Synchronous O(1) PE stub metadata lookup for a file inside a mounted VM disk
 * (e.g. /mnt/vm/winxp/WINDOWS/system32/notepad.exe). Returns null if the stub
 * pack is not yet loaded or the path is not a cataloged/core PE binary.
 */
export function lookupVmPeStub(
	vmIdOrMount: string | MountedVmDisk,
	relPath: string,
	registry: PeStubRegistry | null = getLoadedPeStubRegistry(),
): VmPeStubMetadata | null {
	if (!registry) return null;
	const normRel = normalizeVmRelPath(relPath);
	const trimmed = normRel.startsWith('/') ? normRel.slice(1) : normRel;
	if (!trimmed || !PE_STUB_EXT_RE.test(trimmed)) return null;

	const osId = inferCatalogOsIdForVm(vmIdOrMount);
	const entry = registry.getEntry(trimmed, osId);
	if (!entry) return null;
	return toVmPeStubMetadata(entry, registry);
}

/**
 * Async variant of lookupVmPeStub that ensures pe-stubs.json.br is loaded first.
 */
export async function lookupVmPeStubAsync(
	vmIdOrMount: string | MountedVmDisk,
	relPath: string,
	url = DEFAULT_PE_STUB_PACK_URL,
): Promise<VmPeStubMetadata | null> {
	const registry = getLoadedPeStubRegistry() ?? (await preloadVmPeStubs(url));
	return lookupVmPeStub(vmIdOrMount, relPath, registry);
}

/**
 * Returns exact PE header bytes (DOS + PE + OptionalHeader + Section Table) for
 * a stubbed VM PE file instantaneously without fetching any .vpack.br pack.
 */
export function readVmPeStubHeaderBytes(
	vmIdOrMount: string | MountedVmDisk,
	relPath: string,
	maxBytes?: number,
	registry: PeStubRegistry | null = getLoadedPeStubRegistry(),
): Uint8Array | null {
	const meta = lookupVmPeStub(vmIdOrMount, relPath, registry);
	if (!meta || !registry) return null;
	const headers = registry.getHeadersBytes(meta.entry);
	if (maxBytes !== undefined && maxBytes >= 0 && maxBytes < headers.byteLength) {
		return headers.subarray(0, maxBytes);
	}
	return headers;
}

/**
 * Zero-full-file-allocation range read against a stubbed VM PE binary.
 */
export function readVmPeStubRange(
	vmIdOrMount: string | MountedVmDisk,
	relPath: string,
	offset: number,
	length: number,
	registry: PeStubRegistry | null = getLoadedPeStubRegistry(),
): Uint8Array | null {
	const meta = lookupVmPeStub(vmIdOrMount, relPath, registry);
	if (!meta || !registry) return null;
	return registry.readVirtualPeRange(meta.entry, offset, length);
}

// ---------------------------------------------------------------------------
// Zero-Network Pre-Baked VM Directory Tree Index (vm-dir-index.json.br)
// ---------------------------------------------------------------------------

export const DEFAULT_VM_DIR_INDEX_URL = '/catalogs/vm-dir-index.json.br';

// Compact tuple: [name, size, isDir (0|1), mtimeSec?]
export type VmDirIndexEntryTuple =
	| readonly [name: string, size: number, isDir: 0 | 1]
	| readonly [name: string, size: number, isDir: 0 | 1, mtimeSec: number];

export interface VmDirIndexOsTree {
	osName: string;
	fsType?: string;
	dirCount: number;
	fileCount: number;
	dirs: Record<string, VmDirIndexEntryTuple[]>;
}

export interface VmDirIndexDocument {
	schemaVersion: number;
	generatedAt: string;
	osCount: number;
	totalDirs: number;
	totalFiles: number;
	aliases: Record<string, string>;
	oses: Record<string, VmDirIndexOsTree>;
}

export type VmDirIndexTarget = string | Pick<MountedVmDisk, 'vmId' | 'osFamily' | 'osLabel'>;

function normalizeDirIndexKey(relPath = '/'): string {
	const norm = normalizeVmRelPath(relPath);
	if (norm === '/') return '';
	return norm.slice(1).toLowerCase();
}

export class VmDirIndexRegistry {
	readonly doc: VmDirIndexDocument;
	private readonly aliases: Record<string, string>;
	private readonly oses: Record<string, VmDirIndexOsTree>;
	private readonly entryMaps = new Map<string, Map<string, Map<string, VmDirIndexEntryTuple>>>();

	constructor(doc: VmDirIndexDocument) {
		this.doc = doc;
		this.aliases = doc.aliases ?? {};
		this.oses = doc.oses ?? {};
	}

	get osCount(): number {
		return Object.keys(this.oses).length;
	}

	resolveOsId(vmIdOrMount: VmDirIndexTarget): string | null {
		const rawId = typeof vmIdOrMount === 'string' ? vmIdOrMount : vmIdOrMount.vmId;
		const lower = rawId.trim().toLowerCase();
		if (lower) {
			if (this.oses[lower]) return lower;
			const aliased = this.aliases[lower];
			if (aliased && this.oses[aliased]) return aliased;
			if (lower.startsWith('vibedos-')) {
				const stripped = lower.slice('vibedos-'.length);
				if (this.oses[stripped]) return stripped;
				const strippedAlias = this.aliases[stripped];
				if (strippedAlias && this.oses[strippedAlias]) return strippedAlias;
			}
		}

		const hay =
			typeof vmIdOrMount === 'string'
				? lower
				: `${vmIdOrMount.vmId} ${vmIdOrMount.osFamily} ${vmIdOrMount.osLabel}`.toLowerCase();

		if (/win101|windows\s*1\.0/.test(hay) && this.oses.win101) return 'win101';
		if (/win203|win20\b|win2\b|windows\s*2(?!\d)/.test(hay) && this.oses.win2) return 'win2';
		if (/win30|windows\s*3\.0/.test(hay) && this.oses.win30) return 'win30';
		if (/win31|windows\s*3\.1/.test(hay) && this.oses.win31) return 'win31';
		if (/msdos622|ms-dos\s*6/.test(hay) && this.oses.msdos) return 'msdos';
		if (/msdos4|ms-dos\s*4/.test(hay) && this.oses.msdos4) return 'msdos4';
		if (/drdos|dr-dos/.test(hay) && this.oses.drdos9) return 'drdos9';
		if (/freedos/.test(hay) && this.oses.freedos) return 'freedos';
		if (/kolibri/.test(hay) && this.oses.kolibri) return 'kolibri';

		const inferred = inferCatalogOsIdForVm(
			typeof vmIdOrMount === 'string' ? vmIdOrMount : (vmIdOrMount as MountedVmDisk),
		);
		if (inferred && this.oses[inferred]) return inferred;
		return null;
	}

	hasOs(vmIdOrMount: VmDirIndexTarget): boolean {
		return this.resolveOsId(vmIdOrMount) !== null;
	}

	getOsTree(vmIdOrMount: VmDirIndexTarget): VmDirIndexOsTree | null {
		const osId = this.resolveOsId(vmIdOrMount);
		if (!osId) return null;
		return this.oses[osId] ?? null;
	}

	listDir(vmIdOrMount: VmDirIndexTarget, relPath = '/'): VmDirIndexEntryTuple[] | null {
		const tree = this.getOsTree(vmIdOrMount);
		if (!tree) return null;
		const key = normalizeDirIndexKey(relPath);
		const entries = tree.dirs[key];
		return entries ?? null;
	}

	private getChildLookupMap(osId: string, dirKey: string, tuples: readonly VmDirIndexEntryTuple[]): Map<string, VmDirIndexEntryTuple> {
		let osMaps = this.entryMaps.get(osId);
		if (!osMaps) {
			osMaps = new Map();
			this.entryMaps.set(osId, osMaps);
		}
		let dirMap = osMaps.get(dirKey);
		if (!dirMap) {
			dirMap = new Map();
			for (const tuple of tuples) {
				dirMap.set(tuple[0].toLowerCase(), tuple);
			}
			osMaps.set(dirKey, dirMap);
		}
		return dirMap;
	}

	stat(vmIdOrMount: VmDirIndexTarget, relPath = '/'): VmDiskStat | null {
		const osId = this.resolveOsId(vmIdOrMount);
		if (!osId) return null;
		const tree = this.oses[osId];
		if (!tree) return null;

		const norm = normalizeVmRelPath(relPath);
		if (norm === '/') {
			return { isFile: false, isDirectory: true, size: 0, mtimeMs: 0 };
		}

		const trimmed = norm.slice(1).toLowerCase();
		const slash = trimmed.lastIndexOf('/');
		const parentKey = slash >= 0 ? trimmed.slice(0, slash) : '';
		const childLower = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;

		const tuples = tree.dirs[parentKey];
		if (!tuples) return null;
		const childMap = this.getChildLookupMap(osId, parentKey, tuples);
		const entry = childMap.get(childLower);
		if (!entry) return null;

		const isDir = entry[2] === 1;
		return {
			isFile: !isDir,
			isDirectory: isDir,
			size: isDir ? 0 : entry[1],
			mtimeMs: (entry[3] ?? 0) * 1000,
		};
	}

	exists(vmIdOrMount: VmDirIndexTarget, relPath: string): boolean {
		return this.stat(vmIdOrMount, relPath) !== null;
	}
}

let loadedVmDirIndex: VmDirIndexRegistry | null = null;
let vmDirIndexLoadPromise: Promise<VmDirIndexRegistry | null> | null = null;
let autoPreloadAttempted = false;

export function parseVmDirIndexBytes(bytes: Uint8Array): VmDirIndexRegistry {
	const raw = bytes.byteLength > 0 && bytes[0] === 0x7b ? bytes : brotliDecode(bytes);
	const json = new TextDecoder('utf-8').decode(raw);
	const doc = JSON.parse(json) as VmDirIndexDocument;
	return new VmDirIndexRegistry(doc);
}

export function getLoadedVmDirIndex(): VmDirIndexRegistry | null {
	return loadedVmDirIndex;
}

export function setLoadedVmDirIndex(registry: VmDirIndexRegistry | null): void {
	loadedVmDirIndex = registry;
	vmDirIndexLoadPromise = null;
	autoPreloadAttempted = registry !== null;
}

export async function preloadVmDirIndex(
	url = DEFAULT_VM_DIR_INDEX_URL,
	fetcher?: (url: string) => Promise<Uint8Array>,
): Promise<VmDirIndexRegistry | null> {
	if (loadedVmDirIndex && !fetcher && url === DEFAULT_VM_DIR_INDEX_URL) {
		return loadedVmDirIndex;
	}
	if (vmDirIndexLoadPromise && !fetcher && url === DEFAULT_VM_DIR_INDEX_URL) {
		return vmDirIndexLoadPromise;
	}

	const isDefaultLoad = !fetcher && url === DEFAULT_VM_DIR_INDEX_URL;
	const task = (async (): Promise<VmDirIndexRegistry | null> => {
		try {
			let bytes: Uint8Array;
			if (fetcher) {
				bytes = await fetcher(url);
			} else {
				if (typeof fetch !== 'function') return null;
				let resolvedUrl = url;
				if (typeof location !== 'undefined') {
					const { assetUrl } = await import('./types');
					resolvedUrl = assetUrl(url);
				}
				const res = await fetch(resolvedUrl);
				if (!res.ok) return null;
				bytes = new Uint8Array(await res.arrayBuffer());
			}
			const registry = parseVmDirIndexBytes(bytes);
			loadedVmDirIndex = registry;
			return registry;
		} catch {
			return null;
		}
	})();

	if (isDefaultLoad) {
		vmDirIndexLoadPromise = task;
		void task.finally(() => {
			if (vmDirIndexLoadPromise === task) {
				vmDirIndexLoadPromise = null;
			}
		});
	}
	return task;
}

async function ensureAutoPreloadedVmDirIndex(): Promise<VmDirIndexRegistry | null> {
	if (loadedVmDirIndex) return loadedVmDirIndex;
	if (autoPreloadAttempted) return null;
	autoPreloadAttempted = true;
	if (typeof location === 'undefined') return null;
	return preloadVmDirIndex();
}

// Eagerly register all preset VM disks in browser sessions after all module-level
// state (including loadedVmDirIndex and DEFAULT_VM_DIR_INDEX_URL) is initialized.
if (typeof window !== 'undefined') {
	syncLiveVmMounts();
}
