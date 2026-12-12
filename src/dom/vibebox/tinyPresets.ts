// Preset definitions for Tiny Windows (7, 8.1, 10, 11) and Windows 2000 SMP images hosted on pages.eli.gift.
// Kept separate from model.ts so the model.ts owner can wire these presets in cleanly.

import type { GraphicsControllerType, VmConfig, VmEngine, VmGroup, VmOsFamily } from './model';

export interface TinyPresetSeed {
	key: string;
	name: string;
	group: VmGroup;
	osFamily: VmOsFamily;
	osLabel: string;
	description: string;
	engine: VmEngine;
	cpuCount: number;
	memoryMb: number;
	vgaMemoryMb: number;
	graphicsController: GraphicsControllerType;
	enable3d: boolean;
	acpi: boolean;
	fastBoot?: boolean;
	bootOrder: ('fda' | 'cdrom' | 'hda')[];
	storage: VmConfig['storage'];
	previewUrl?: string;
	stateImageUrl?: string;
}

const EDGE_VIBEDOS_BASE = 'https://pages.eli.gift/vibedos';
const EDGE_EXTENTS_BASE = `${EDGE_VIBEDOS_BASE}/catalogs/extents`;

export const TINY_WINDOWS_PRESETS: readonly TinyPresetSeed[] = [
	{
		key: 'vibedos-win2k-smp',
		name: 'Windows 2000 (SMP 4-CPU)',
		group: 'Windows',
		osFamily: 'win2k',
		osLabel: 'Windows 2000 Pro SMP (32-bit)',
		description:
			'Windows 2000 Professional SP4 upgraded to MPS Multiprocessor PC HAL (halmps.dll) with patched ntkrnlmp.exe removing the 2-CPU Pro license cap (up to 32 CPUs) and 2 GB RAM.',
		engine: 'vibedos',
		cpuCount: 4,
		memoryMb: 2048,
		vgaMemoryMb: 32,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: true,
		bootOrder: ['hda', 'fda', 'cdrom'],
		previewUrl: '/vibedos-previews/vibedos-win2k-smp.png',
		stateImageUrl: `${EDGE_VIBEDOS_BASE}/states/win2k-smp.vds.br`,
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win2k-smp.vext.br',
				url: `${EDGE_EXTENTS_BASE}/win2k-smp.vext.br`,
				size: 2_147_483_648,
				async: true,
				fixedChunkSize: 262_144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-tiny7',
		name: 'Windows 7 (Tiny 7 x86)',
		group: 'Windows',
		osFamily: 'win7',
		osLabel: 'Windows 7 Tiny7 (32-bit)',
		description:
			'Tiny 7 x86 (eXPerience) pre-installed 96-DPI desktop disk image with IDE and AHCI dual-boot drivers enabled, streamed over HTTP Range requests.',
		engine: 'vibedos',
		cpuCount: 4,
		memoryMb: 2048,
		vgaMemoryMb: 64,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: true,
		fastBoot: true,
		bootOrder: ['hda'],
		previewUrl: '/vibedos-previews/vibedos-tiny7.png',
		stateImageUrl: `${EDGE_VIBEDOS_BASE}/states/tiny7.vds.br`,
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win7.vext.br',
				url: `${EDGE_EXTENTS_BASE}/win7.vext.br`,
				size: 34_359_738_368,
				async: true,
				fixedChunkSize: 262_144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-tiny10',
		name: 'Windows 10 (Tiny 10 x86)',
		group: 'Windows',
		osFamily: 'win10',
		osLabel: 'Windows 10 LTSC Tiny10 (32-bit)',
		description:
			'Tiny 10 x86 (Windows 10 Enterprise LTSC 2019) clean 96-DPI 1024x768 desktop image with pagefile and hibernation disabled, streamed over HTTP Range requests.',
		engine: 'vibedos',
		cpuCount: 4,
		memoryMb: 2048,
		vgaMemoryMb: 64,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: true,
		fastBoot: true,
		bootOrder: ['hda'],
		previewUrl: '/vibedos-previews/vibedos-tiny10.png',
		stateImageUrl: `${EDGE_VIBEDOS_BASE}/states/tiny10.vds.br`,
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win10.vext.br',
				url: `${EDGE_EXTENTS_BASE}/win10.vext.br`,
				size: 4_294_967_296,
				async: true,
				fixedChunkSize: 262_144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-tiny81',
		name: 'Windows 8.1 (Tiny 8.1 x64)',
		group: 'Windows',
		osFamily: 'win81',
		osLabel: 'Windows 8.1 Pro (64-bit)',
		description:
			'Tiny 8.1 x64 (Windows 8.1 Pro Build 9600 64-bit) clean pre-installed 96-DPI 1024x768 desktop image with pagefile and hibernation disabled, streamed over HTTP Range requests.',
		engine: 'vibedos',
		cpuCount: 4,
		memoryMb: 2048,
		vgaMemoryMb: 64,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: true,
		fastBoot: true,
		bootOrder: ['hda'],
		previewUrl: '/vibedos-previews/vibedos-tiny81.png',
		stateImageUrl: `${EDGE_VIBEDOS_BASE}/states/tiny81.vds.br`,
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win81.vext.br',
				url: `${EDGE_EXTENTS_BASE}/win81.vext.br`,
				size: 12_884_901_888,
				async: true,
				fixedChunkSize: 262_144,
				useParts: false,
			},
		},
	},
	{
		key: 'vibedos-tiny11',
		name: 'Windows 11 (Tiny 11 x64)',
		group: 'Windows',
		osFamily: 'win11',
		osLabel: 'Windows 11 Pro Tiny11 (64-bit)',
		description:
			'Tiny 11 x64 (Windows 11 Pro 22H2) clean pre-installed 96-DPI 1024x768 desktop image with pagefile and hibernation disabled, streamed over HTTP Range requests.',
		engine: 'vibedos',
		cpuCount: 4,
		memoryMb: 2048,
		vgaMemoryMb: 64,
		graphicsController: 'VBoxSVGA',
		enable3d: true,
		acpi: true,
		fastBoot: true,
		bootOrder: ['hda'],
		previewUrl: '/vibedos-previews/vibedos-tiny11.png',
		stateImageUrl: `${EDGE_VIBEDOS_BASE}/states/tiny11.vds.br`,
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: 'win11.vext.br',
				url: `${EDGE_EXTENTS_BASE}/win11.vext.br`,
				size: 21_474_836_480,
				async: true,
				fixedChunkSize: 262_144,
				useParts: false,
			},
		},
	},
] as const;

export const VIBEDOS_EXPLORER_URLS = {
	win7: `${EDGE_VIBEDOS_BASE}/explorers/win7/explorer.exe`,
	win81: `${EDGE_VIBEDOS_BASE}/explorers/win81/explorer.exe`,
	win10: `${EDGE_VIBEDOS_BASE}/explorers/win10/explorer.exe`,
	win11: `${EDGE_VIBEDOS_BASE}/explorers/win11/explorer.exe`,
} as const;
