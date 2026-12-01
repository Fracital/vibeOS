// fastfetch 2.71.0 src/detection/cpucache/cpucache.h and cpucache_linux.c.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendS, ffStrbufClear, ffStrbufContain, ffStrbufSubstrBefore, ffStrbufToUInt, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffAppendFileBuffer, ffReadFileBuffer } from '../../common/impl/io_unix';
import { ffCharIsDigit, ffStrStartsWith } from '../../common/strutil';

export const FF_CPU_CACHE_TYPE_UNIFIED = 0;
export const FF_CPU_CACHE_TYPE_INSTRUCTION = 1;
export const FF_CPU_CACHE_TYPE_DATA = 2;
export const FF_CPU_CACHE_TYPE_TRACE = 3;
export interface FFCPUCache { size: number; num: number; lineSize: number; type: number }
// caches[0..3]: L1, L2, L3, L4
export interface FFCPUCacheResult { caches: FFCPUCache[][] }

const u32 = (v: bigint): number => Number(BigInt.asUintN(32, v));

export function ffCPUCacheAddItem(result: FFCPUCacheResult, level: number, size: number, lineSize: number, type: number): FFCPUCache {
	const cacheLevel = result.caches[level - 1];
	for (const item of cacheLevel) {
		if (item.type === type && item.size === size && item.lineSize === lineSize) {
			item.num = (item.num + 1) >>> 0;
			return item;
		}
	}
	const item: FFCPUCache = { size, num: 1, lineSize, type };
	cacheLevel.push(item);
	return item;
}

async function parseCpuCacheIndex(ff: FF, path: FFstrbuf, result: FFCPUCacheResult, buffer: FFstrbuf, added: FFstrbuf): Promise<string | null> {
	const baseLen = path.length;
	ffStrbufAppendS(path, '/level');
	if (!(await ffReadFileBuffer(ff, path.chars, buffer))) return 'ffReadFileBuffer("/sys/devices/system/cpu/cpuX/cache/indexX/level") == nullptr';
	const level = u32(ffStrbufToUInt(buffer, 0));
	if (level < 1 || level > 4) return 'level < 1 || level > 4';

	ffStrbufSubstrBefore(path, baseLen);
	ffStrbufAppendS(path, '/size');
	if (!(await ffReadFileBuffer(ff, path.chars, buffer))) return 'ffReadFileBuffer("/sys/devices/system/cpu/cpuX/cache/indexX/size") == nullptr';
	const sizeKb = u32(ffStrbufToUInt(buffer, 0));
	if (sizeKb === 0) return 'size == 0';

	ffStrbufSubstrBefore(path, baseLen);
	ffStrbufAppendS(path, '/type');
	if (!(await ffReadFileBuffer(ff, path.chars, buffer))) return 'ffReadFileBuffer("/sys/devices/system/cpu/cpuX/cache/indexX/type") == nullptr';
	ffStrbufTrimRightSpace(buffer);
	let cacheType: number;
	switch (buffer.chars[0] ?? '\0') {
		case 'I': cacheType = FF_CPU_CACHE_TYPE_INSTRUCTION; break;
		case 'D': cacheType = FF_CPU_CACHE_TYPE_DATA; break;
		case 'U': cacheType = FF_CPU_CACHE_TYPE_UNIFIED; break;
		case 'T': cacheType = FF_CPU_CACHE_TYPE_TRACE; break;
		default: return 'unknown cache type';
	}

	let lineSize = 0;
	ffStrbufSubstrBefore(path, baseLen);
	ffStrbufAppendS(path, '/coherency_line_size');
	if (await ffReadFileBuffer(ff, path.chars, buffer)) lineSize = u32(ffStrbufToUInt(buffer, 0));

	ffStrbufSubstrBefore(path, baseLen);
	ffStrbufAppendS(path, '/shared_cpu_list');
	ffStrbufClear(buffer);
	ffStrbufAppendC(buffer, '[');
	if (!(await ffAppendFileBuffer(ff, path.chars, buffer))) return 'ffAppendFileBuffer("/sys/devices/system/cpu/cpuX/cache/indexX/shared_cpu_list") == nullptr';
	ffStrbufTrimRightSpace(buffer);
	ffStrbufAppendF(buffer, '_%u_%u_%u_%u]', level, sizeKb, lineSize, cacheType);
	if (ffStrbufContain(added, buffer)) return null;
	ffStrbufAppend(added, buffer);
	ffCPUCacheAddItem(result, level, (sizeKb * 1024) >>> 0, lineSize, cacheType);
	return null;
}

async function parseCpuCache(ff: FF, path: FFstrbuf, result: FFCPUCacheResult, buffer: FFstrbuf, added: FFstrbuf): Promise<string | null> {
	ffStrbufAppendS(path, '/cache/');
	const baseLen = path.length;
	const entries = await ff.guest.readDir(path.chars);
	if (!entries) return 'opendir("/sys/devices/system/cpu/cpuX/cache/") == nullptr';
	for (const entry of entries) {
		if (!ffStrStartsWith(entry.name, 'index') || !ffCharIsDigit(entry.name['index'.length])) continue;
		ffStrbufAppendS(path, entry.name);
		const error = await parseCpuCacheIndex(ff, path, result, buffer, added);
		if (error) return error;
		ffStrbufSubstrBefore(path, baseLen);
	}
	return null;
}

export async function ffDetectCPUCache(ff: FF, result: FFCPUCacheResult): Promise<string | null> {
	const path = new FFstrbuf('/sys/devices/system/cpu/');
	const baseLen = path.length;
	const entries = await ff.guest.readDir(path.chars);
	if (!entries) return 'opendir("/sys/devices/system/cpu/") == nullptr';
	const buffer = new FFstrbuf();
	const added = new FFstrbuf();
	for (const entry of entries) {
		if (!ffStrStartsWith(entry.name, 'cpu') || !ffCharIsDigit(entry.name['cpu'.length])) continue;
		ffStrbufAppendS(path, entry.name);
		const error = await parseCpuCache(ff, path, result, buffer, added);
		if (error) return error;
		ffStrbufSubstrBefore(path, baseLen);
	}
	return null;
}
