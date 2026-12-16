// 100% Rust zero-emulation NativeWinEngine session for desktop vibeBox Native UI.
// Keep the pure metadata helpers inline so the native UI bundle does not drag in src/nt/ or src/dom/win32Runner.ts.
import type { VmConfig } from '../../../../../src/dom/vibebox/model';
import { NativeVmSession } from './nativeSession';

export function nativeWinEditionIdForVm(vm: Pick<VmConfig, 'presetKey' | 'osFamily' | 'name'>): number {
	const text = `${vm.presetKey ?? ''} ${vm.osFamily ?? ''} ${vm.name ?? ''}`.toLowerCase();
	if (
		text.includes('win101') ||
		text.includes('windows 1.') ||
		text.includes('win203') ||
		text.includes('windows 2.') ||
		text.includes('win30') ||
		text.includes('win31') ||
		text.includes('windows 3')
	) {
		return 0;
	}
	if (text.includes('win95') || text.includes('windows 95')) return 1;
	if (text.includes('win98') || text.includes('windows 98')) return 2;
	if (text.includes('winme') || text.includes('windows me')) return 3;
	if (text.includes('winnt4') || text.includes('winnt3') || text.includes('winnt') || text.includes('windows nt')) return 4;
	if (text.includes('win2k') || text.includes('windows 2000')) return 5;
	if (text.includes('winxp') || text.includes('windows xp') || text.includes('sandboxp')) return 6;
	if (text.includes('vista')) return 7;
	if (text.includes('tiny7') || text.includes('win7') || text.includes('windows 7')) return 8;
	if (text.includes('tiny81') || text.includes('win81') || text.includes('windows 8.1')) return 10;
	if (text.includes('win8') || text.includes('windows 8')) return 9;
	if (text.includes('tiny11') || text.includes('win11') || text.includes('windows 11')) return 12;
	if (text.includes('tiny10') || text.includes('win10') || text.includes('windows 10')) return 11;
	return 11;
}

export function wallpaperUrlForEdition(editionId: number): string | null {
	switch (editionId) {
		case 6:
			return '/icons/windows-real/wallpapers/winxp-bliss.jpg';
		case 7:
		case 8:
			return '/icons/windows-real/wallpapers/win7-img0.jpg';
		case 9:
		case 10:
			return '/icons/windows-real/wallpapers/win81-img0.jpg';
		case 11:
			return '/icons/windows-real/wallpapers/win10-img0.jpg';
		case 12:
			return '/icons/windows-real/wallpapers/win11-img0.jpg';
		default:
			return null;
	}
}

export function wallpaperThumbnailUrlForEdition(editionId: number): string | null {
	switch (editionId) {
		case 6:
			return '/icons/windows-real/thumbnails/winxp-bliss-256.jpg';
		case 7:
		case 8:
			return '/icons/windows-real/thumbnails/win7-img0-256.jpg';
		case 9:
		case 10:
			return '/icons/windows-real/thumbnails/win81-img0-256.jpg';
		case 11:
			return '/icons/windows-real/thumbnails/win10-img0-256.jpg';
		case 12:
			return '/icons/windows-real/thumbnails/win11-img0-256.jpg';
		default:
			return null;
	}
}

export function isNativeWinPreset(vm: Pick<VmConfig, 'presetKey' | 'osFamily' | 'name'>): boolean {
	if (vm.presetKey === 'vibedos-native') return true;
	const text = `${vm.presetKey ?? ''} ${vm.osFamily ?? ''} ${vm.name ?? ''}`.toLowerCase();
	if (/(reactos|freedos|msdos|linux|ubuntu|debian|alpine|kolibri|haiku|serenity|redox|bsd|minix|plan9)/.test(text)) {
		return false;
	}
	return /^(win101|win203|win30|win31|win95|win98|winme|winnt|winnt3|winnt4|win2k|winxp|winvista|win7|win8|win81|win10|win11)$/.test(
		vm.osFamily
	) || /(windows|win101|win203|win30|win31|win95|win98|winme|winnt|win2k|winxp|vista|tiny7|tiny81|tiny10|tiny11)/.test(text);
}

export class VibeNativeWinSession extends NativeVmSession {
	constructor(config: VmConfig) {
		super(config, 'native');
	}
}
