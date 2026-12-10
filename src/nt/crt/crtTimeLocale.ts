// Complete C99/C11/MSVC CRT time and locale implementations backed by
// GuestMemory for the Unified Windows CRT Library Suite.

import type { X86Cpu } from '../x86hle/cpu';
import type { GuestMemory } from '../x86hle/memory';
import {
	EINVAL,
	ERANGE,
	readArg,
	readArgI32,
	readArgI64,
	returnCdecl,
	returnCdecl64,
	returnCdeclF64,
	type CrtRuntimeContext,
} from './crtTypes';

const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const DAYS_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const MONTHS_FULL = [
	'January', 'February', 'March', 'April', 'May', 'June',
	'July', 'August', 'September', 'October', 'November', 'December',
] as const;

interface TmFields {
	sec: number;
	min: number;
	hour: number;
	mday: number;
	mon: number;
	year: number;
	wday: number;
	yday: number;
	isdst: number;
}

function pad2(n: number): string {
	return String(n).padStart(2, '0');
}

function pad3(n: number): string {
	return String(n).padStart(3, '0');
}

function pad4(n: number): string {
	return String(n).padStart(4, '0');
}

function dayOfYear(year: number, mon: number, mday: number, utc: boolean): number {
	const start = utc ? Date.UTC(year, 0, 1) : new Date(year, 0, 1).getTime();
	const cur = utc ? Date.UTC(year, mon, mday) : new Date(year, mon, mday).getTime();
	return Math.floor((cur - start) / 86_400_000);
}

function dateToTm(epochSec: number, utc: boolean): TmFields {
	const d = new Date(epochSec * 1000);
	if (utc) {
		const year = d.getUTCFullYear();
		const mon = d.getUTCMonth();
		const mday = d.getUTCDate();
		return {
			sec: d.getUTCSeconds(),
			min: d.getUTCMinutes(),
			hour: d.getUTCHours(),
			mday,
			mon,
			year: year - 1900,
			wday: d.getUTCDay(),
			yday: dayOfYear(year, mon, mday, true),
			isdst: 0,
		};
	}
	const year = d.getFullYear();
	const mon = d.getMonth();
	const mday = d.getDate();
	const jan = new Date(year, 0, 1).getTimezoneOffset();
	const jul = new Date(year, 6, 1).getTimezoneOffset();
	const isdst = d.getTimezoneOffset() < Math.max(jan, jul) ? 1 : 0;
	return {
		sec: d.getSeconds(),
		min: d.getMinutes(),
		hour: d.getHours(),
		mday,
		mon,
		year: year - 1900,
		wday: d.getDay(),
		yday: dayOfYear(year, mon, mday, false),
		isdst,
	};
}

function writeTm(mem: GuestMemory, ptr: number, tm: TmFields): void {
	mem.writeU32((ptr + 0) >>> 0, tm.sec >>> 0);
	mem.writeU32((ptr + 4) >>> 0, tm.min >>> 0);
	mem.writeU32((ptr + 8) >>> 0, tm.hour >>> 0);
	mem.writeU32((ptr + 12) >>> 0, tm.mday >>> 0);
	mem.writeU32((ptr + 16) >>> 0, tm.mon >>> 0);
	mem.writeU32((ptr + 20) >>> 0, tm.year >>> 0);
	mem.writeU32((ptr + 24) >>> 0, tm.wday >>> 0);
	mem.writeU32((ptr + 28) >>> 0, tm.yday >>> 0);
	mem.writeU32((ptr + 32) >>> 0, tm.isdst >>> 0);
}

function readTm(mem: GuestMemory, ptr: number): TmFields {
	return {
		sec: mem.readU32((ptr + 0) >>> 0) | 0,
		min: mem.readU32((ptr + 4) >>> 0) | 0,
		hour: mem.readU32((ptr + 8) >>> 0) | 0,
		mday: mem.readU32((ptr + 12) >>> 0) | 0,
		mon: mem.readU32((ptr + 16) >>> 0) | 0,
		year: mem.readU32((ptr + 20) >>> 0) | 0,
		wday: mem.readU32((ptr + 24) >>> 0) | 0,
		yday: mem.readU32((ptr + 28) >>> 0) | 0,
		isdst: mem.readU32((ptr + 32) >>> 0) | 0,
	};
}

function formatAsctime(tm: TmFields): string {
	const wday = DAYS_SHORT[((tm.wday % 7) + 7) % 7];
	const mon = MONTHS_SHORT[((tm.mon % 12) + 12) % 12];
	const mday = String(tm.mday).padStart(2, ' ');
	return `${wday} ${mon} ${mday} ${pad2(tm.hour)}:${pad2(tm.min)}:${pad2(tm.sec)} ${pad4(tm.year + 1900)}\n`;
}

function formatStrftime(fmt: string, tm: TmFields): string {
	const fullYear = tm.year + 1900;
	const wday = ((tm.wday % 7) + 7) % 7;
	const mon = ((tm.mon % 12) + 12) % 12;
	const hour12 = tm.hour % 12 === 0 ? 12 : tm.hour % 12;
	let out = '';

	for (let i = 0; i < fmt.length; i++) {
		const ch = fmt[i];
		if (ch !== '%' || i + 1 >= fmt.length) {
			out += ch;
			continue;
		}
		i++;
		let spec = fmt[i];
		if ((spec === '#' || spec === 'E' || spec === 'O') && i + 1 < fmt.length) {
			i++;
			spec = fmt[i];
		}
		switch (spec) {
			case '%': out += '%'; break;
			case 'a': out += DAYS_SHORT[wday]; break;
			case 'A': out += DAYS_FULL[wday]; break;
			case 'b':
			case 'h': out += MONTHS_SHORT[mon]; break;
			case 'B': out += MONTHS_FULL[mon]; break;
			case 'c':
				out += `${DAYS_SHORT[wday]} ${MONTHS_SHORT[mon]} ${String(tm.mday).padStart(2, ' ')} ${pad2(tm.hour)}:${pad2(tm.min)}:${pad2(tm.sec)} ${pad4(fullYear)}`;
				break;
			case 'C': out += pad2(Math.floor(fullYear / 100)); break;
			case 'd': out += pad2(tm.mday); break;
			case 'D': out += `${pad2(mon + 1)}/${pad2(tm.mday)}/${pad2(fullYear % 100)}`; break;
			case 'e': out += String(tm.mday).padStart(2, ' '); break;
			case 'F': out += `${pad4(fullYear)}-${pad2(mon + 1)}-${pad2(tm.mday)}`; break;
			case 'H': out += pad2(tm.hour); break;
			case 'I': out += pad2(hour12); break;
			case 'j': out += pad3(tm.yday + 1); break;
			case 'm': out += pad2(mon + 1); break;
			case 'M': out += pad2(tm.min); break;
			case 'n': out += '\n'; break;
			case 'p': out += tm.hour < 12 ? 'AM' : 'PM'; break;
			case 'r': out += `${pad2(hour12)}:${pad2(tm.min)}:${pad2(tm.sec)} ${tm.hour < 12 ? 'AM' : 'PM'}`; break;
			case 'R': out += `${pad2(tm.hour)}:${pad2(tm.min)}`; break;
			case 'S': out += pad2(tm.sec); break;
			case 't': out += '\t'; break;
			case 'T': out += `${pad2(tm.hour)}:${pad2(tm.min)}:${pad2(tm.sec)}`; break;
			case 'u': out += String(wday === 0 ? 7 : wday); break;
			case 'U': out += pad2(Math.floor((tm.yday + 7 - wday) / 7)); break;
			case 'w': out += String(wday); break;
			case 'W': {
				const monWday = (wday + 6) % 7;
				out += pad2(Math.floor((tm.yday + 7 - monWday) / 7));
				break;
			}
			case 'x': out += `${pad2(mon + 1)}/${pad2(tm.mday)}/${pad2(fullYear % 100)}`; break;
			case 'X': out += `${pad2(tm.hour)}:${pad2(tm.min)}:${pad2(tm.sec)}`; break;
			case 'y': out += pad2(((fullYear % 100) + 100) % 100); break;
			case 'Y': out += pad4(fullYear); break;
			case 'z': {
				const offsetMin = -new Date().getTimezoneOffset();
				const sign = offsetMin >= 0 ? '+' : '-';
				const absMin = Math.abs(offsetMin);
				out += `${sign}${pad2(Math.floor(absMin / 60))}${pad2(absMin % 60)}`;
				break;
			}
			case 'Z': out += 'UTC'; break;
			default: out += '%' + spec; break;
		}
	}
	return out;
}

function readTimeArg(mem: GuestMemory, ptr: number, is64: boolean): number {
	if (ptr === 0) return Math.floor(Date.now() / 1000);
	if (is64) {
		const lo = BigInt(mem.readU32(ptr));
		const hi = BigInt(mem.readU32((ptr + 4) >>> 0));
		return Number(BigInt.asIntN(64, (hi << 32n) | lo));
	}
	return mem.readU32(ptr) | 0;
}

export class CrtTimeLocaleState {
	private tmBufAddr = 0;
	private asctimeBufAddr = 0;
	private wasctimeBufAddr = 0;
	private lconvAddr = 0;
	private localeName = 'C';
	private localeNameAddr = 0;
	private wlocaleNameAddr = 0;
	private currentLocaleAddr = 0;
	private threadLocaleMode = 0x2; // _DISABLE_PER_THREAD_LOCALE
	private readonly allocatedLocales = new Set<number>();

	getTmBuf(mem: GuestMemory): number {
		if (this.tmBufAddr === 0) this.tmBufAddr = mem.heapAlloc(64, true);
		return this.tmBufAddr;
	}

	getAsctimeBuf(mem: GuestMemory): number {
		if (this.asctimeBufAddr === 0) this.asctimeBufAddr = mem.heapAlloc(64, true);
		return this.asctimeBufAddr;
	}

	getWasctimeBuf(mem: GuestMemory): number {
		if (this.wasctimeBufAddr === 0) this.wasctimeBufAddr = mem.heapAlloc(128, true);
		return this.wasctimeBufAddr;
	}

	getLocaleNameAddr(mem: GuestMemory): number {
		if (this.localeNameAddr === 0) this.localeNameAddr = mem.heapAlloc(128, true);
		mem.writeCString(this.localeNameAddr, this.localeName);
		return this.localeNameAddr;
	}

	getWLocaleNameAddr(mem: GuestMemory): number {
		if (this.wlocaleNameAddr === 0) this.wlocaleNameAddr = mem.heapAlloc(256, true);
		mem.writeWString(this.wlocaleNameAddr, this.localeName);
		return this.wlocaleNameAddr;
	}

	setLocaleName(name: string): void {
		this.localeName = name === '' ? 'C' : name;
	}

	getLocaleName(): string {
		return this.localeName;
	}

	getThreadLocaleMode(): number {
		return this.threadLocaleMode;
	}

	setThreadLocaleMode(mode: number): number {
		const prev = this.threadLocaleMode;
		if (mode !== 0) this.threadLocaleMode = mode;
		return prev;
	}

	getLconvAddr(mem: GuestMemory): number {
		if (this.lconvAddr !== 0) return this.lconvAddr;
		// MSVC struct lconv (32-bit): 10 char* pointers (40 bytes) + 8 char fields (8 bytes) + wide pointers
		const addr = mem.heapAlloc(96, true);
		const dot = mem.allocStaticStringA('.');
		const empty = mem.allocStaticStringA('');
		const wdot = mem.allocStaticStringW('.');
		const wempty = mem.allocStaticStringW('');

		mem.writeU32(addr + 0, dot); // decimal_point
		mem.writeU32(addr + 4, empty); // thousands_sep
		mem.writeU32(addr + 8, empty); // grouping
		mem.writeU32(addr + 12, empty); // int_curr_symbol
		mem.writeU32(addr + 16, empty); // currency_symbol
		mem.writeU32(addr + 20, empty); // mon_decimal_point
		mem.writeU32(addr + 24, empty); // mon_thousands_sep
		mem.writeU32(addr + 28, empty); // mon_grouping
		mem.writeU32(addr + 32, empty); // positive_sign
		mem.writeU32(addr + 36, empty); // negative_sign
		// CHAR_MAX (127) for all 8 numeric formatting char fields
		for (let i = 40; i < 48; i++) mem.writeU8(addr + i, 127);
		// MSVC UCRT wide pointers appended after standard lconv
		mem.writeU32(addr + 48, wdot); // _W_decimal_point
		mem.writeU32(addr + 52, wempty); // _W_thousands_sep
		mem.writeU32(addr + 56, wempty); // _W_int_curr_symbol
		mem.writeU32(addr + 60, wempty); // _W_currency_symbol
		mem.writeU32(addr + 64, wempty); // _W_mon_decimal_point
		mem.writeU32(addr + 68, wempty); // _W_mon_thousands_sep
		mem.writeU32(addr + 72, wempty); // _W_positive_sign
		mem.writeU32(addr + 76, wempty); // _W_negative_sign

		this.lconvAddr = addr;
		return addr;
	}

	getCurrentLocaleStruct(mem: GuestMemory): number {
		if (this.currentLocaleAddr !== 0) return this.currentLocaleAddr;
		// _locale_tstruct { pthreadlocinfo locinfo; pthreadmbcinfo mbcinfo; }
		const locinfo = mem.heapAlloc(64, true);
		const mbcinfo = mem.heapAlloc(64, true);
		mem.writeU32(locinfo + 4, 0); // lc_codepage = CP_ACP / C locale
		mem.writeU32(locinfo + 12, 1); // mb_cur_max = 1
		const loc = mem.heapAlloc(8, true);
		mem.writeU32(loc + 0, locinfo);
		mem.writeU32(loc + 4, mbcinfo);
		this.currentLocaleAddr = loc;
		return loc;
	}

	createLocaleStruct(mem: GuestMemory): number {
		const loc = mem.heapAlloc(16, true);
		const base = this.getCurrentLocaleStruct(mem);
		mem.writeU32(loc + 0, mem.readU32(base + 0));
		mem.writeU32(loc + 4, mem.readU32(base + 4));
		this.allocatedLocales.add(loc);
		return loc;
	}

	freeLocaleStruct(mem: GuestMemory, loc: number): void {
		if (loc !== 0 && this.allocatedLocales.has(loc)) {
			this.allocatedLocales.delete(loc);
			mem.heapFree(loc);
		}
	}
}

// =============================================================================
// Exported list of supported time/locale CRT function names
// =============================================================================

export const CRT_TIME_LOCALE_FUNCTIONS: readonly string[] = [
	// Time
	'time', '_time32', '_time64',
	'clock', 'timespec_get', '_timespec32_get', '_timespec64_get',
	'difftime', '_difftime32', '_difftime64',
	'mktime', '_mktime32', '_mktime64', '_mkgmtime', '_mkgmtime32', '_mkgmtime64',
	'gmtime', '_gmtime32', '_gmtime64', 'gmtime_s', '_gmtime32_s', '_gmtime64_s',
	'localtime', '_localtime32', '_localtime64', 'localtime_s', '_localtime32_s', '_localtime64_s',
	'strftime', '_strftime_l', 'wcsftime', '_wcsftime_l',
	'asctime', 'asctime_s', '_wasctime', '_wasctime_s',
	'ctime', '_ctime32', '_ctime64', '_ctime32_s', '_ctime64_s',
	'_wctime', '_wctime32', '_wctime64', '_wctime32_s', '_wctime64_s',
	'_ftime', '_ftime32', '_ftime64', '_ftime32_s', '_ftime64_s',
	'_tzset', 'tzset', '_get_timezone', '_get_daylight', '_get_tzname',
	// Locale & collation
	'setlocale', '_wsetlocale', 'localeconv',
	'_create_locale', '_wcreate_locale', '_free_locale', '_get_current_locale', '_configthreadlocale',
	'___lc_codepage_func', '___lc_collate_cp_func', '___lc_handle_func', '___mb_cur_max_func',
	'strcoll', '_strcoll_l', '_stricoll', '_strncoll', '_strnicoll',
	'wcscoll', '_wcscoll_l', '_wcsicoll', '_wcsncoll', '_wcsnicoll',
	'strxfrm', '_strxfrm_l', 'wcsxfrm', '_wcsxfrm_l',
];

// =============================================================================
// Dispatcher
// =============================================================================

export function dispatchCrtTimeLocale(
	ctx: CrtRuntimeContext,
	state: CrtTimeLocaleState,
	cpu: X86Cpu,
	fn: string,
): boolean {
	const mem = ctx.mem;

	switch (fn) {
		// ---------------------------------------------------------------------
		// Time functions
		// ---------------------------------------------------------------------
		case 'time':
		case '_time32': {
			const pTimer = readArg(cpu, mem, 0);
			const now = Math.floor(Date.now() / 1000) >>> 0;
			if (pTimer !== 0) mem.writeU32(pTimer, now);
			returnCdecl(cpu, mem, now);
			return true;
		}

		case '_time64': {
			const pTimer = readArg(cpu, mem, 0);
			const now = BigInt(Math.floor(Date.now() / 1000));
			if (pTimer !== 0) {
				mem.writeU32(pTimer, Number(now & 0xffff_ffffn));
				mem.writeU32((pTimer + 4) >>> 0, Number((now >> 32n) & 0xffff_ffffn));
			}
			returnCdecl64(cpu, mem, now);
			return true;
		}

		case 'clock': {
			const elapsedMs = Math.max(0, Date.now() - ctx.getStartTimeMs()) >>> 0;
			returnCdecl(cpu, mem, elapsedMs);
			return true;
		}

		case 'timespec_get':
		case '_timespec32_get':
		case '_timespec64_get': {
			const pTs = readArg(cpu, mem, 0);
			const base = readArgI32(cpu, mem, 1);
			if (pTs === 0 || base !== 1) {
				returnCdecl(cpu, mem, 0);
				return true;
			}
			const nowMs = Date.now();
			const sec = BigInt(Math.floor(nowMs / 1000));
			const nsec = ((nowMs % 1000) * 1_000_000) >>> 0;
			if (fn === '_timespec32_get') {
				mem.writeU32(pTs, Number(sec & 0xffff_ffffn));
				mem.writeU32((pTs + 4) >>> 0, nsec);
			} else {
				mem.writeU32(pTs, Number(sec & 0xffff_ffffn));
				mem.writeU32((pTs + 4) >>> 0, Number((sec >> 32n) & 0xffff_ffffn));
				mem.writeU32((pTs + 8) >>> 0, nsec);
			}
			returnCdecl(cpu, mem, base);
			return true;
		}

		case 'difftime':
		case '_difftime32': {
			const t1 = readArgI32(cpu, mem, 0);
			const t0 = readArgI32(cpu, mem, 1);
			returnCdeclF64(cpu, mem, t1 - t0);
			return true;
		}

		case '_difftime64': {
			const t1 = Number(readArgI64(cpu, mem, 0));
			const t0 = Number(readArgI64(cpu, mem, 8));
			returnCdeclF64(cpu, mem, t1 - t0);
			return true;
		}

		case 'mktime':
		case '_mktime32':
		case '_mktime64':
		case '_mkgmtime':
		case '_mkgmtime32':
		case '_mkgmtime64': {
			const pTm = readArg(cpu, mem, 0);
			const isUtc = fn.startsWith('_mkgmtime');
			const is64 = fn.endsWith('64');
			if (pTm === 0) {
				if (is64) returnCdecl64(cpu, mem, -1n);
				else returnCdecl(cpu, mem, 0xffff_ffff);
				return true;
			}
			const tm = readTm(mem, pTm);
			const ms = isUtc
				? Date.UTC(tm.year + 1900, tm.mon, tm.mday, tm.hour, tm.min, tm.sec)
				: new Date(tm.year + 1900, tm.mon, tm.mday, tm.hour, tm.min, tm.sec).getTime();
			if (Number.isNaN(ms)) {
				if (is64) returnCdecl64(cpu, mem, -1n);
				else returnCdecl(cpu, mem, 0xffff_ffff);
				return true;
			}
			const epochSec = Math.floor(ms / 1000);
			writeTm(mem, pTm, dateToTm(epochSec, isUtc));
			if (is64) returnCdecl64(cpu, mem, BigInt(epochSec));
			else returnCdecl(cpu, mem, epochSec | 0);
			return true;
		}

		case 'gmtime':
		case '_gmtime32':
		case '_gmtime64':
		case 'localtime':
		case '_localtime32':
		case '_localtime64': {
			const pTimer = readArg(cpu, mem, 0);
			const isUtc = fn.includes('gmtime');
			const is64 = fn.endsWith('64');
			if (pTimer === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, 0);
				return true;
			}
			const epochSec = readTimeArg(mem, pTimer, is64);
			const buf = state.getTmBuf(mem);
			writeTm(mem, buf, dateToTm(epochSec, isUtc));
			returnCdecl(cpu, mem, buf);
			return true;
		}

		case 'gmtime_s':
		case '_gmtime32_s':
		case '_gmtime64_s':
		case 'localtime_s':
		case '_localtime32_s':
		case '_localtime64_s': {
			// MSVC signature: errno_t _gmtime64_s(struct tm *tmDest, const __time64_t *sourceTime)
			const pTm = readArg(cpu, mem, 0);
			const pTimer = readArg(cpu, mem, 1);
			const isUtc = fn.includes('gmtime');
			const is64 = fn.includes('64');
			if (pTm === 0 || pTimer === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const epochSec = readTimeArg(mem, pTimer, is64);
			writeTm(mem, pTm, dateToTm(epochSec, isUtc));
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case 'strftime':
		case '_strftime_l': {
			const dst = readArg(cpu, mem, 0);
			const maxSize = readArg(cpu, mem, 1);
			const fmtPtr = readArg(cpu, mem, 2);
			const pTm = readArg(cpu, mem, 3);
			if (dst === 0 || maxSize === 0 || fmtPtr === 0 || pTm === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, 0);
				return true;
			}
			const formatted = formatStrftime(mem.readCString(fmtPtr), readTm(mem, pTm));
			if (formatted.length >= maxSize) {
				mem.writeU8(dst, 0);
				returnCdecl(cpu, mem, 0);
				return true;
			}
			mem.writeCString(dst, formatted);
			returnCdecl(cpu, mem, formatted.length);
			return true;
		}

		case 'wcsftime':
		case '_wcsftime_l': {
			const dst = readArg(cpu, mem, 0);
			const maxSize = readArg(cpu, mem, 1);
			const fmtPtr = readArg(cpu, mem, 2);
			const pTm = readArg(cpu, mem, 3);
			if (dst === 0 || maxSize === 0 || fmtPtr === 0 || pTm === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, 0);
				return true;
			}
			const formatted = formatStrftime(mem.readWString(fmtPtr), readTm(mem, pTm));
			if (formatted.length >= maxSize) {
				mem.writeU16(dst, 0);
				returnCdecl(cpu, mem, 0);
				return true;
			}
			mem.writeWString(dst, formatted);
			returnCdecl(cpu, mem, formatted.length);
			return true;
		}

		case 'asctime':
		case '_wasctime': {
			const pTm = readArg(cpu, mem, 0);
			if (pTm === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, 0);
				return true;
			}
			const str = formatAsctime(readTm(mem, pTm));
			if (fn === '_wasctime') {
				const buf = state.getWasctimeBuf(mem);
				mem.writeWString(buf, str);
				returnCdecl(cpu, mem, buf);
			} else {
				const buf = state.getAsctimeBuf(mem);
				mem.writeCString(buf, str);
				returnCdecl(cpu, mem, buf);
			}
			return true;
		}

		case 'asctime_s':
		case '_wasctime_s': {
			const dst = readArg(cpu, mem, 0);
			const sizeInElems = readArg(cpu, mem, 1);
			const pTm = readArg(cpu, mem, 2);
			if (dst === 0 || sizeInElems < 26 || pTm === 0) {
				if (dst !== 0 && sizeInElems > 0) {
					if (fn === '_wasctime_s') mem.writeU16(dst, 0);
					else mem.writeU8(dst, 0);
				}
				const err = dst === 0 || pTm === 0 ? EINVAL : ERANGE;
				ctx.setErrno(err);
				returnCdecl(cpu, mem, err);
				return true;
			}
			const str = formatAsctime(readTm(mem, pTm));
			if (fn === '_wasctime_s') mem.writeWString(dst, str);
			else mem.writeCString(dst, str);
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case 'ctime':
		case '_ctime32':
		case '_ctime64':
		case '_wctime':
		case '_wctime32':
		case '_wctime64': {
			const pTimer = readArg(cpu, mem, 0);
			if (pTimer === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, 0);
				return true;
			}
			const is64 = fn.endsWith('64');
			const isWide = fn.startsWith('_w');
			const str = formatAsctime(dateToTm(readTimeArg(mem, pTimer, is64), false));
			if (isWide) {
				const buf = state.getWasctimeBuf(mem);
				mem.writeWString(buf, str);
				returnCdecl(cpu, mem, buf);
			} else {
				const buf = state.getAsctimeBuf(mem);
				mem.writeCString(buf, str);
				returnCdecl(cpu, mem, buf);
			}
			return true;
		}

		case '_ctime32_s':
		case '_ctime64_s':
		case '_wctime32_s':
		case '_wctime64_s': {
			const dst = readArg(cpu, mem, 0);
			const sizeInElems = readArg(cpu, mem, 1);
			const pTimer = readArg(cpu, mem, 2);
			const isWide = fn.startsWith('_w');
			if (dst === 0 || sizeInElems < 26 || pTimer === 0) {
				if (dst !== 0 && sizeInElems > 0) {
					if (isWide) mem.writeU16(dst, 0);
					else mem.writeU8(dst, 0);
				}
				const err = dst === 0 || pTimer === 0 ? EINVAL : ERANGE;
				ctx.setErrno(err);
				returnCdecl(cpu, mem, err);
				return true;
			}
			const is64 = fn.includes('64');
			const str = formatAsctime(dateToTm(readTimeArg(mem, pTimer, is64), false));
			if (isWide) mem.writeWString(dst, str);
			else mem.writeCString(dst, str);
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case '_ftime':
		case '_ftime32':
		case '_ftime64':
		case '_ftime32_s':
		case '_ftime64_s': {
			const pTimeb = readArg(cpu, mem, 0);
			const isSafe = fn.endsWith('_s');
			if (pTimeb === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, isSafe ? EINVAL : 0);
				return true;
			}
			const nowMs = Date.now();
			const sec = BigInt(Math.floor(nowMs / 1000));
			const millitm = nowMs % 1000;
			const tz = new Date().getTimezoneOffset();
			const is64 = fn.includes('64');
			if (is64) {
				// struct __timeb64: time64(8), millitm(2), timezone(2), dstflag(2), pad(2)
				mem.writeU32(pTimeb + 0, Number(sec & 0xffff_ffffn));
				mem.writeU32(pTimeb + 4, Number((sec >> 32n) & 0xffff_ffffn));
				mem.writeU16(pTimeb + 8, millitm & 0xffff);
				mem.writeU16(pTimeb + 10, tz & 0xffff);
				mem.writeU16(pTimeb + 12, 0);
			} else {
				// struct __timeb32: time32(4), millitm(2), timezone(2), dstflag(2), pad(2)
				mem.writeU32(pTimeb + 0, Number(sec & 0xffff_ffffn));
				mem.writeU16(pTimeb + 4, millitm & 0xffff);
				mem.writeU16(pTimeb + 6, tz & 0xffff);
				mem.writeU16(pTimeb + 8, 0);
			}
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case '_tzset':
		case 'tzset': {
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case '_get_timezone': {
			const pSec = readArg(cpu, mem, 0);
			if (pSec === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			mem.writeU32(pSec, (new Date().getTimezoneOffset() * 60) >>> 0);
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case '_get_daylight': {
			const pHours = readArg(cpu, mem, 0);
			if (pHours === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			mem.writeU32(pHours, 0);
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case '_get_tzname': {
			const pRet = readArg(cpu, mem, 0);
			const buf = readArg(cpu, mem, 1);
			const bufsz = readArg(cpu, mem, 2);
			if (pRet === 0) {
				ctx.setErrno(EINVAL);
				returnCdecl(cpu, mem, EINVAL);
				return true;
			}
			const name = 'UTC';
			mem.writeU32(pRet, name.length + 1);
			if (buf !== 0 && bufsz > name.length) {
				mem.writeCString(buf, name);
			}
			returnCdecl(cpu, mem, 0);
			return true;
		}

		// ---------------------------------------------------------------------
		// Locale & collation functions
		// ---------------------------------------------------------------------
		case 'setlocale': {
			const localePtr = readArg(cpu, mem, 1);
			if (localePtr !== 0) {
				state.setLocaleName(mem.readCString(localePtr));
			}
			returnCdecl(cpu, mem, state.getLocaleNameAddr(mem));
			return true;
		}

		case '_wsetlocale': {
			const localePtr = readArg(cpu, mem, 1);
			if (localePtr !== 0) {
				state.setLocaleName(mem.readWString(localePtr));
			}
			returnCdecl(cpu, mem, state.getWLocaleNameAddr(mem));
			return true;
		}

		case 'localeconv': {
			returnCdecl(cpu, mem, state.getLconvAddr(mem));
			return true;
		}

		case '_create_locale':
		case '_wcreate_locale': {
			returnCdecl(cpu, mem, state.createLocaleStruct(mem));
			return true;
		}

		case '_free_locale': {
			state.freeLocaleStruct(mem, readArg(cpu, mem, 0));
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case '_get_current_locale': {
			returnCdecl(cpu, mem, state.getCurrentLocaleStruct(mem));
			return true;
		}

		case '_configthreadlocale': {
			const mode = readArgI32(cpu, mem, 0);
			returnCdecl(cpu, mem, state.setThreadLocaleMode(mode));
			return true;
		}

		case '___lc_codepage_func':
		case '___lc_collate_cp_func': {
			returnCdecl(cpu, mem, 0); // C locale (CP 0)
			return true;
		}

		case '___lc_handle_func': {
			returnCdecl(cpu, mem, 0);
			return true;
		}

		case '___mb_cur_max_func': {
			returnCdecl(cpu, mem, 1);
			return true;
		}

		case 'strcoll':
		case '_strcoll_l':
		case '_stricoll': {
			const s1 = mem.readCString(readArg(cpu, mem, 0));
			const s2 = mem.readCString(readArg(cpu, mem, 1));
			const a = fn === '_stricoll' ? s1.toLowerCase() : s1;
			const b = fn === '_stricoll' ? s2.toLowerCase() : s2;
			const cmp = a < b ? -1 : a > b ? 1 : 0;
			returnCdecl(cpu, mem, cmp);
			return true;
		}

		case '_strncoll':
		case '_strnicoll': {
			const maxLen = readArg(cpu, mem, 2);
			let a = mem.readCString(readArg(cpu, mem, 0), maxLen);
			let b = mem.readCString(readArg(cpu, mem, 1), maxLen);
			if (fn === '_strnicoll') {
				a = a.toLowerCase();
				b = b.toLowerCase();
			}
			const cmp = a < b ? -1 : a > b ? 1 : 0;
			returnCdecl(cpu, mem, cmp);
			return true;
		}

		case 'wcscoll':
		case '_wcscoll_l':
		case '_wcsicoll': {
			const s1 = mem.readWString(readArg(cpu, mem, 0));
			const s2 = mem.readWString(readArg(cpu, mem, 1));
			const a = fn === '_wcsicoll' ? s1.toLowerCase() : s1;
			const b = fn === '_wcsicoll' ? s2.toLowerCase() : s2;
			const cmp = a < b ? -1 : a > b ? 1 : 0;
			returnCdecl(cpu, mem, cmp);
			return true;
		}

		case '_wcsncoll':
		case '_wcsnicoll': {
			const maxLen = readArg(cpu, mem, 2);
			let a = mem.readWString(readArg(cpu, mem, 0), maxLen);
			let b = mem.readWString(readArg(cpu, mem, 1), maxLen);
			if (fn === '_wcsnicoll') {
				a = a.toLowerCase();
				b = b.toLowerCase();
			}
			const cmp = a < b ? -1 : a > b ? 1 : 0;
			returnCdecl(cpu, mem, cmp);
			return true;
		}

		case 'strxfrm':
		case '_strxfrm_l': {
			const dst = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const count = readArg(cpu, mem, 2);
			const str = mem.readCString(src);
			if (dst !== 0 && count > 0) {
				const n = Math.min(str.length, count - 1);
				mem.writeCString(dst, str.slice(0, n));
			}
			returnCdecl(cpu, mem, str.length);
			return true;
		}

		case 'wcsxfrm':
		case '_wcsxfrm_l': {
			const dst = readArg(cpu, mem, 0);
			const src = readArg(cpu, mem, 1);
			const count = readArg(cpu, mem, 2);
			const str = mem.readWString(src);
			if (dst !== 0 && count > 0) {
				const n = Math.min(str.length, count - 1);
				mem.writeWString(dst, str.slice(0, n));
			}
			returnCdecl(cpu, mem, str.length);
			return true;
		}

		default:
			return false;
	}
}
