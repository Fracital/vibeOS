// fastfetch 2.71.0 src/detection/host/host_linux.c
// Skipped: x86 Mac, Asahi, WSL/FreeBSD, device-tree fallbacks absent in session.
import type { Guest, Detection } from '../../guest';
export interface Host { family: string; name: string; version: string; sku: string; vendor: string; serial: string; uuid: string }
async function ffGetSmbiosValue(guest: Guest, name: string): Promise<string> {
	const value = (await guest.readText('/sys/devices/virtual/dmi/id/' + name) ?? await guest.readText('/sys/class/dmi/id/' + name) ?? '').trim();
	return /^(?:none|not specified|not applicable|to be filled by o\.e\.m\.|default string|unknown)$/i.test(value) ? '' : value;
}
export async function ffDetectHost(guest: Guest): Promise<Detection<Host>> {
	let name = await ffGetSmbiosValue(guest, 'product_name');
	const family = await ffGetSmbiosValue(guest, 'product_family');
	if (!name && !family) return { error: 'neither product_family nor product_name is set by O.E.M.' };
	const version = await ffGetSmbiosValue(guest, 'product_version');
	const sku = await ffGetSmbiosValue(guest, 'product_sku');
	const serial = await ffGetSmbiosValue(guest, 'product_serial');
	const vendor = await ffGetSmbiosValue(guest, 'sys_vendor');
	if (name.startsWith('Standard PC')) name = 'KVM/QEMU ' + name;
	return { family, name, version, sku, vendor, serial, uuid: '' };
}
