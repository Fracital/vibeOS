// Shared per-OS classic pixel-art icon resolver used by Thunar's Devices sidebar,
// vibeBox VM window titlebar corners, and docklike taskbar buttons.
// Zero runtime dependencies so both browser bundles and native vibeBox UI bundles can import it directly.
import type { VmOsFamily } from './vibebox/model';

export const VM_OS_ICON_PATH_PREFIX = '/icons/vm-os/';

export type VmOsIconSlug =
	| 'win11'
	| 'win10'
	| 'winxp'
	| 'win95'
	| 'reactos'
	| 'win101'
	| 'wince'
	| 'dos'
	| 'psychdos'
	| 'freebsd'
	| 'netbsd'
	| 'openbsd'
	| 'linux'
	| 'generic';

/** Resolves a VM's canonical classic 16x16 icon slug matching the Thunar Devices concept. */
export function resolveVmOsIconSlug(
	osFamily: VmOsFamily | string,
	osLabel = '',
	vmId = '',
): VmOsIconSlug {
	// Strip the vibedos- prefix so non-DOS IDs like vibedos-netbsd do not match /dos/.
	const cleanId = vmId.toLowerCase().replace(/^vibedos-/, '');
	const hay = `${cleanId} ${osLabel} ${osFamily}`.toLowerCase();
	if (osFamily === 'reactos' || /reactos/.test(hay)) return 'reactos';
	if (/wince|windows\s*ce|embedded\s*compact/.test(hay)) return 'wince';
	if (/netbsd/.test(hay)) return 'netbsd';
	if (/openbsd/.test(hay)) return 'openbsd';
	if (osFamily === 'freebsd' || /freebsd/.test(hay)) return 'freebsd';
	if (/psychdos/.test(hay)) return 'psychdos';
	if (osFamily === 'win11' || /win11|windows\s*11|tiny11/.test(hay)) return 'win11';
	if (
		osFamily === 'win10' ||
		osFamily === 'win81' ||
		/win10(?!\d)|windows\s*10(?!\d)|tiny10|win81|tiny81|win8\b|windows\s*8/.test(hay)
	) {
		return 'win10';
	}
	if (osFamily === 'win7' || /win7|tiny7|windows\s*7|vista|winxp|windows\s*xp|sandboxp/.test(hay)) {
		return 'winxp';
	}
	if (/win101|windows\s*1\.0|windows\s*1(?!\d)|win203|win20\b|win2\b|windows\s*2\.0|windows\s*2(?!\d)/.test(hay)) {
		return 'win101';
	}
	if (
		osFamily === 'win2k' ||
		osFamily === 'win98' ||
		osFamily === 'win95' ||
		osFamily === 'win31' ||
		/win2k|windows\s*2000|winnt|nt\s*3|nt\s*4|winme|windows\s*me|win98|windows\s*98|win95|windows\s*95|win31|win30|windows\s*3|windows/.test(
			hay,
		)
	) {
		return 'win95';
	}
	if (/linux|ubuntu|debian|arch|alpine|fedora|dsl|buildroot|kolibri/.test(hay)) return 'linux';
	if (osFamily === 'dos' || /\bdos\b|freedos|ms-dos|msdos|drdos|dr-dos|freegem|86-dos|86dos|cp\/m/.test(hay)) {
		return 'dos';
	}
	return 'generic';
}

/** Returns the canonical 16x16 authentic classic PNG icon URL for a VM. */
export function getVmOsIconDataUri(
	osFamily: VmOsFamily | string,
	osLabel = '',
	vmId = '',
	dimmed = false,
): string {
	const slug = resolveVmOsIconSlug(osFamily, osLabel, vmId);
	return `${VM_OS_ICON_PATH_PREFIX}${slug}${dimmed ? '-dimmed' : ''}.png`;
}

/** Canonical 16x16 authentic classic icon URL for a VM in Thunar's Devices sidebar and vibeBox windows. */
export function vmDeviceIconUrl(
	vm: { id?: string; name?: string; osFamily: VmOsFamily | string; osLabel?: string },
	dimmed = false,
): string {
	return getVmOsIconDataUri(vm.osFamily, vm.osLabel ?? vm.name ?? '', vm.id ?? '', dimmed);
}
