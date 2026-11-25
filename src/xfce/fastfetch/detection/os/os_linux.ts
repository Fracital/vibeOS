// fastfetch 2.71.0 src/detection/os/os_linux.c
// Other distro-specific helpers (Bedrock, Ubuntu, Debian, Fedora, Mint,
// Deepin, Astra) are not translated here: vibeOS ships ID=vibeos.
import { property, type Guest } from '../../guest';
export interface OS { buildID: string; codename: string; id: string; idLike: string; name: string; prettyName: string; variant: string; variantID: string; version: string; versionID: string }
const empty = (): OS => ({ buildID: '', codename: '', id: '', idLike: '', name: '', prettyName: '', variant: '', variantID: '', version: '', versionID: '' });
function parseLsbRelease(text: string, result: OS): void {
	const pairs = { DISTRIB_ID: 'id', DISTRIB_DESCRIPTION: 'prettyName', DISTRIB_RELEASE: 'version', DISTRIB_CODENAME: 'codename' } as const;
	for (const [key, field] of Object.entries(pairs)) {
		const val = property(text, key, '=');
		if (val) result[field] = val;
	}
}
function parseOsRelease(text: string, result: OS): void {
	const pairs = { PRETTY_NAME: 'prettyName', NAME: 'name', ID: 'id', ID_LIKE: 'idLike', VARIANT: 'variant', VARIANT_ID: 'variantID', VERSION: 'version', VERSION_ID: 'versionID', VERSION_CODENAME: 'codename', CODENAME: 'codename', BUILD_ID: 'buildID' } as const;
	for (const [key, field] of Object.entries(pairs)) {
		const val = property(text, key, '=');
		if (val) result[field] = val;
	}
}
async function detectOS(guest: Guest): Promise<OS> {
	const os = empty();
	parseOsRelease(await guest.readText('/etc/os-release') ?? '', os);
	if (!os.id || !os.version || !os.prettyName || !os.codename) parseLsbRelease(await guest.readText('/etc/lsb-release') ?? '', os);
	if (!os.id || !os.name || !os.prettyName) parseOsRelease(await guest.readText('/usr/lib/os-release') ?? '', os);
	return os;
}
export const ffDetectOSImpl = detectOS;
