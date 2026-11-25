// fastfetch 2.71.0 src/detection/cpu/cpu_linux.c
// wasm32 detectCPUOthers branch. Non-wasm CPUID/SoC, sensors, CPU frequency
// policies and NUMA are not present in the session; those helpers are skipped.
import { property, type Detection, type Guest } from '../../guest';
export interface CPU { cpu: string; vendor: string; packages: null; cores: { physical: number; logical: number; online: number }; frequency: { base: number; max: number }; coreTypes: []; temperature: null; march: null; numaNodes: null }
function parseCpuInfo(cpuinfo: string): string {
	// Upstream tests keys in line order, not property priority across file.
	const keys = ['model name', 'model', 'cpu model', 'hardware', 'processor'];
	for (const line of cpuinfo.split('\n')) {
		for (const key of keys) {
			const value = property(line, key);
			if (value) return value;
		}
	}
	return '';
}
async function detectCPUOthers(guest: Guest): Promise<Detection<CPU>> {
	const cpuinfo = await guest.readText('/proc/cpuinfo');
	if (!cpuinfo) return { error: 'ffReadFileBuffer("/proc/cpuinfo") failed' };
	const logical = [...cpuinfo.matchAll(/^processor\s*:/gm)].length;
	const cpu = parseCpuInfo(cpuinfo);
	if (!cpu) return { error: 'No CPU detected' };
	return { cpu, vendor: '', packages: null, cores: { physical: 0, logical, online: logical }, frequency: { base: 0, max: 0 }, coreTypes: [], temperature: null, march: null, numaNodes: null };
}
export const ffDetectCPUImpl = detectCPUOthers;
