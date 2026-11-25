// fastfetch 2.71.0 src/detection/locale/locale_linux.c
import type { Detection, Guest } from '../../guest';
export function ffDetectLocale(guest: Guest): Detection<{ locale: string }> {
	const locale = guest.env.LC_ALL || guest.env.LANG;
	return locale ? { locale } : { error: 'Failed to detect locale' };
}
