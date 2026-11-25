// fastfetch 2.71.0 src/detection/gpu/gpu_linux.c, vibeOS WebGL modalias patch.
// PCI, Vulkan, physical GPU and vendor-specific branches are skipped.
import type { Guest } from '../../guest';
export async function ffDetectGPUImpl(guest: Guest) {
	const gpus = [];
	for (const card of await guest.readDir('/sys/class/drm') ?? []) {
		if (!/^card\d+$/.test(card)) continue;
		const modalias = (await guest.readText('/sys/class/drm/' + card + '/device/modalias') ?? '').trimEnd();
		const prefix = 'of:NgpuTwebglC';
		if (!modalias.startsWith(prefix) || modalias.length === prefix.length) continue;
		gpus.push({index:null,coreCount:null,coreUsage:null,memory:{dedicated:{total:null,used:null},shared:{total:null,used:null},type:null},driver:'',name:modalias.slice(prefix.length),temperature:null,type:null,vendor:'',platformApi:'WebGL',frequency:null,deviceId:0,pcieSpeed:null});
	}
	return gpus;
}
