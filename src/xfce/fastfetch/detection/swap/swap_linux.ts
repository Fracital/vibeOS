// fastfetch 2.71.0 src/detection/swap/swap.h and swap_linux.c.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC } from '../../common/FFstrbuf';
import { ffReadFileData } from '../../common/impl/io_unix';
import { isspace, strtol, strtoull, strstr } from '../../common/libc';
import { PROC_FILE_BUFFSIZ } from '../memory/memory_linux';

export interface FFSwapResult { name: FFstrbuf; bytesUsed: bigint; bytesTotal: bigint }
const u64 = (v: bigint): bigint => BigInt.asUintN(64, v);

async function detectByProcMeminfo(ff: FF, result: FFSwapResult[]): Promise<string | null> {
	const buf = await ffReadFileData(ff, '/proc/meminfo', PROC_FILE_BUFFSIZ - 1);
	if (buf === null) return 'ffReadFileData("/proc/meminfo", ARRAY_SIZE(buf)-1, buf)';
	let swapTotal = 0n, swapFree = 0n;
	let token = strstr(buf, 'SwapTotal:');
	if (token >= 0) swapTotal = strtoull(buf, token + 'SwapTotal:'.length, 10)[0];
	token = strstr(buf, 'SwapFree:');
	if (token >= 0) swapFree = strtoull(buf, token + 'SwapFree:'.length, 10)[0];
	result.push({ name: new FFstrbuf('Total'), bytesTotal: u64(swapTotal * 1024n), bytesUsed: u64((swapTotal - swapFree) * 1024n) });
	return null;
}

// musl %llu: leading white space, an optional sign, decimal digits; null on a matching failure
function scanU64(s: string, i: number): [bigint, number] | null {
	while (isspace(s[i])) i++;
	let j = i;
	if (s[j] === '+' || s[j] === '-') j++;
	if (!(s[j] >= '0' && s[j] <= '9')) return null;
	const [v, end] = strtoull(s, i, 10);
	return [v, end];
}
// sscanf (line, "%255s %*[^\t]%" SCNu64 "%" SCNu64, name, &total, &used): [count, name, total, used]
function scanSwapLine(s: string, i: number): [number, string, bigint, bigint] {
	while (isspace(s[i])) i++;
	if (s[i] === undefined || s[i] === '\0') return [-1, '', 0n, 0n];
	let name = '';
	while (name.length < 255 && s[i] !== undefined && s[i] !== '\0' && !isspace(s[i])) name += s[i++];
	while (isspace(s[i])) i++;
	const start = i;
	while (s[i] !== undefined && s[i] !== '\0' && s[i] !== '\t') i++;
	if (i === start) return [1, name, 0n, 0n];
	const total = scanU64(s, i);
	if (!total) return [1, name, 0n, 0n];
	const used = scanU64(s, total[1]);
	if (!used) return [2, name, total[0], 0n];
	return [3, name, total[0], used[0]];
}

async function detectByProcSwaps(ff: FF, result: FFSwapResult[]): Promise<string | null> {
	const buf = await ffReadFileData(ff, '/proc/swaps', PROC_FILE_BUFFSIZ - 1);
	if (buf === null || buf.length === 0) return 'ffReadFileData("/proc/swaps", ARRAY_SIZE(buf)-1, buf) failed';
	// skip the header
	let line = buf.indexOf('\n');
	while (line >= 0 && buf[++line] !== undefined && buf[line] !== '\0') {
		const [n, name, total, used] = scanSwapLine(buf, line);
		if (n !== 3) return 'Invalid /proc/swaps format found';
		const swap: FFSwapResult = { name: new FFstrbuf(), bytesTotal: 0n, bytesUsed: 0n };
		result.push(swap);
		for (let i = 0; i < name.length; ++i) {
			if (name[i] === '\\') {
				// char octal[4] = { name[i + 1], name[i + 2], name[i + 3], '\0' }: name ends at its NUL
				const octal = name.slice(i + 1, i + 4);
				ffStrbufAppendC(swap.name, String.fromCharCode(strtol(octal, 0, 8)[0] & 0xff));
				i += 3;
			} else ffStrbufAppendC(swap.name, name[i]);
		}
		swap.bytesTotal = u64(total * 1024n);
		swap.bytesUsed = u64(used * 1024n);
		line = buf.indexOf('\n', line);
	}
	return null;
}

export async function ffDetectSwap(ff: FF, result: FFSwapResult[]): Promise<string | null> {
	if ((await detectByProcSwaps(ff, result)) === null) return null;
	return await detectByProcMeminfo(ff, result);
}
