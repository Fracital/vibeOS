// fastfetch 2.71.0 src/detection/swap/swap_linux.c
import { failed, property, type Detection, type Guest } from '../../guest';
export interface Swap { name: string; bytesTotal: number; bytesUsed: number }
async function detectByProcMeminfo(guest: Guest): Promise<Detection<Swap[]>> {
	const buf = await guest.readText('/proc/meminfo');
	if (buf === undefined) return { error: 'ffReadFileData("/proc/meminfo", ARRAY_SIZE(buf)-1, buf)' };
	const swapTotal = Number.parseInt(property(buf, 'SwapTotal'), 10) || 0;
	const swapFree = Number.parseInt(property(buf, 'SwapFree'), 10) || 0;
	return [{ name: 'Total', bytesTotal: swapTotal * 1024, bytesUsed: (swapTotal - swapFree) * 1024 }];
}
async function detectByProcSwaps(guest: Guest): Promise<Detection<Swap[]>> {
	const buf = await guest.readText('/proc/swaps');
	if (!buf) return { error: 'ffReadFileData("/proc/swaps", ARRAY_SIZE(buf)-1, buf) failed' };
	const result: Swap[] = [];
	for (const line of buf.split('\n').slice(1)) {
		if (!line) continue;
		const match = /^(\S+)\s+\S+\s+(\d+)\s+(\d+)/.exec(line);
		if (!match) return { error: 'Invalid /proc/swaps format found' };
		result.push({ name: match[1].replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8))), bytesTotal: Number(match[2]) * 1024, bytesUsed: Number(match[3]) * 1024 });
	}
	return result;
}
export async function ffDetectSwap(guest: Guest): Promise<Detection<Swap[]>> {
	const result = await detectByProcSwaps(guest);
	return failed(result) ? detectByProcMeminfo(guest) : result;
}
