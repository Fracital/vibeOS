// fastfetch 2.71.0 src/detection/displayserver/linux/drm.c.
// sysfs fallback only; EDID, libdrm and physical connector data not ported.
import type { Guest } from '../../../guest';
export async function ffConnectDisplayServerImpl(guest: Guest) {
	const displays = [];
	for (const entry of await guest.readDir('/sys/class/drm') ?? []) {
		const name = /^card\d+-(.+)$/.exec(entry)?.[1];
		if (!name) continue;
		const path = '/sys/class/drm/' + entry + '/';
		if ((await guest.readText(path + 'status'))?.trim() !== 'connected') continue;
		const mode = /^(\d+)x(\d+)/.exec(await guest.readText(path + 'modes') ?? '');
		if (!mode) continue;
		const width = +mode[1], height = +mode[2];
		displays.push({id:0,name,primary:false,output:{width,height,refreshRate:0,drrStatus:null,dpi:96},scaled:{width,height},preferred:{width:0,height:0,refreshRate:0},physical:{width:0,height:0},rotation:0,bitDepth:0,hdrStatus:null,type:'Unknown',manufactureDate:null,serial:null,platformApi:'sysfs-drm'});
	}
	return displays;
}
