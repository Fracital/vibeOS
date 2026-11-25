// fastfetch 2.71.0 src/detection/de/de_linux.c, Xfce branch.
// Other desktop-specific version detection is skipped.
import type { Guest } from '../../guest';
export async function ffDetectDEVersion(guest: Guest) {
	const r = await guest.run(['xfce4-session','--version']);
	const version = r.stdout.split(')')[0].trim().split(/\s+/).at(-1) ?? '';
	return r.code === 0 ? version : '';
}
