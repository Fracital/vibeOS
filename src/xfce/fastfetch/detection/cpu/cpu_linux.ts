// fastfetch 2.71.0 src/detection/cpu/cpu.h, cpu.c and cpu_linux.c: the
// branches a wasm32 build compiles (no __x86_64__, __arm__, __aarch64__,
// __riscv, __ANDROID__ ...): detectCPUOthers with the generic cpuinfo keys,
// and ffCPUDetectByCpuid's "Unsupported architecture" no-op. openat on a
// directory fd is a read of the joined path; O_DIRECTORY opens are a stat
// for a directory.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendS, ffStrbufCountC, ffStrbufFirstIndexS, ffStrbufRemoveDupWhitespaces, ffStrbufRemoveStrings, ffStrbufSetS, ffStrbufSetStatic, ffStrbufStartsWithS, ffStrbufContainS, ffStrbufLines, ffStrbufSubstrBefore, ffStrbufSubstrBeforeFirstC, ffStrbufToDouble, ffStrbufToUInt, ffStrbufTrimRight, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffReadFileBuffer, ffReadFileData, S_ISDIR, DT_DIR, DT_UNKNOWN } from '../../common/impl/io_unix';
import { ffParsePropLine } from '../../common/impl/properties';
import { ffCharIsDigit, ffStrEndsWith, ffStrEquals, ffStrStartsWith } from '../../common/strutil';
import { cstr, strtoul, strtoull, toupper } from '../../common/libc';
import type { FFCPUOptions } from '../../modules/cpu/cpu';

export const FF_CPU_TEMP_UNSET = -Number.MAX_VALUE;
export interface FFCPUCore { freq: number; count: number }
export interface FFCPUResult {
	name: FFstrbuf; vendor: FFstrbuf; march: string | null;
	packages: number; coresPhysical: number; coresLogical: number; coresOnline: number; numaNodes: number;
	frequencyBase: number; frequencyMax: number;
	coreTypes: FFCPUCore[];
	temperature: number;
}
export function ffCPUResultCreate(): FFCPUResult {
	return {
		name: new FFstrbuf(), vendor: new FFstrbuf(), march: null, packages: 0, coresPhysical: 0, coresLogical: 0, coresOnline: 0, numaNodes: 0,
		frequencyBase: 0, frequencyMax: 0, coreTypes: Array.from({ length: 16 }, () => ({ freq: 0, count: 0 })), temperature: FF_CPU_TEMP_UNSET,
	};
}

const FF_CPUINFO_PATH = '/proc/cpuinfo';

// get_nprocs_conf () and get_nprocs (): Emscripten's sysconf answers
// _SC_NPROCESSORS_CONF and _SC_NPROCESSORS_ONLN with
// emscripten_num_logical_cores () (navigator.hardwareConcurrency), which
// the Guest interface does not carry
function get_nprocs_conf(ff: FF): number { return ff.guest.nprocs(); }
function get_nprocs(ff: FF): number { return ff.guest.nprocs(); }

const isDir = async (ff: FF, path: string): Promise<boolean> => { const st = await ff.guest.stat(path); return st !== null && S_ISDIR(st.mode); };

// readTempFile: FILENAME null reads the opened file itself
async function readTempFile(ff: FF, dir: string, filename: string | null, buffer: FFstrbuf): Promise<number> {
	if (!(await ffReadFileBuffer(ff, filename ? dir + '/' + filename : dir, buffer))) return FF_CPU_TEMP_UNSET;
	const value = ffStrbufToDouble(buffer, FF_CPU_TEMP_UNSET);
	if (value === FF_CPU_TEMP_UNSET) return FF_CPU_TEMP_UNSET;
	return value / 1000;
}
async function parseTZDir(ff: FF, dir: string, buffer: FFstrbuf): Promise<number> {
	if (!(await ffReadFileBuffer(ff, dir + '/type', buffer))) return FF_CPU_TEMP_UNSET;
	if (!ffStrbufStartsWithS(buffer, 'cpu') && !ffStrbufStartsWithS(buffer, 'soc')) return FF_CPU_TEMP_UNSET;
	return await readTempFile(ff, dir, 'temp', buffer);
}
async function parseHwmonDir(ff: FF, dir: string, buffer: FFstrbuf): Promise<number> {
	if (!(await ffReadFileBuffer(ff, dir + '/name', buffer))) return FF_CPU_TEMP_UNSET;
	ffStrbufTrimRightSpace(buffer);
	if (!ffStrbufContainS(buffer, 'cpu')) return FF_CPU_TEMP_UNSET;
	return await readTempFile(ff, dir, 'temp1_input', buffer);
}

async function detectCPUTemp(ff: FF, options: FFCPUOptions): Promise<number> {
	const buffer = new FFstrbuf();
	if (options.tempSensor.length > 0) {
		const sensor = options.tempSensor.chars;
		let path: string | null = null;
		let fileName: string | null = null;
		const probe = async (base: string, file: string): Promise<void> => {
			path = base + sensor;
			if (await isDir(ff, path)) fileName = file;
		};
		if (ffStrbufStartsWithS(options.tempSensor, 'hwmon') && ffCharIsDigit(sensor['hwmon'.length])) await probe('/sys/class/hwmon/', 'temp1_input');
		else if (ffStrbufStartsWithS(options.tempSensor, 'thermal_zone') && ffCharIsDigit(sensor['thermal_zone'.length])) await probe('/sys/class/thermal/', 'temp');
		else if (ffStrbufStartsWithS(options.tempSensor, 'cputemp.') && ffCharIsDigit(sensor['cputemp.'.length])) await probe('/sys/class/platform/', 'temp1_input');
		else if (sensor[0] === '/') await probe('', 'temp1_input');
		// an fd that fails to open and a read that fails both give FF_CPU_TEMP_UNSET
		if (path === null) return FF_CPU_TEMP_UNSET;
		return await readTempFile(ff, path, fileName, buffer);
	}
	for (const [base, prefix, parse] of [
		['/sys/class/hwmon/', null, parseHwmonDir],
		['/sys/class/thermal/', 'thermal_zone', parseTZDir],
		['/sys/devices/platform/', 'cputemp.', parseHwmonDir],
	] as const) {
		const entries = await ff.guest.readDir(base);
		if (!entries) continue;
		for (const entry of entries) {
			if (entry.name[0] === '.') continue;
			if (prefix !== null && !ffStrStartsWith(entry.name, prefix)) continue;
			if (!(await isDir(ff, base + entry.name))) continue;
			const result = await parse(ff, base + entry.name, buffer);
			if (result !== FF_CPU_TEMP_UNSET) return result;
		}
	}
	return FF_CPU_TEMP_UNSET;
}

async function detectNumaNodes(ff: FF, cpu: FFCPUResult): Promise<void> {
	const entries = await ff.guest.readDir('/sys/devices/system/node/');
	if (!entries) return;
	for (const entry of entries) {
		if (entry.type !== DT_DIR && entry.type !== DT_UNKNOWN) continue;
		if (ffStrStartsWith(entry.name, 'node') && ffCharIsDigit(entry.name['node'.length])) cpu.numaNodes = (cpu.numaNodes + 1) & 0xffff;
	}
}

function parseCpuInfo(cpuinfo: FFstrbuf, cpu: FFCPUResult): string | null {
	for (const line of ffStrbufLines(cpuinfo)) {
		if ((line[0] === undefined || line[0] === '\0' || line[0] === '\n') && cpu.name.length > 0) break;
		void ((cpu.name.length === 0 && ffParsePropLine(line, 'model name :', cpu.name)) ||
			(cpu.name.length === 0 && ffParsePropLine(line, 'model :', cpu.name)) ||
			(cpu.name.length === 0 && ffParsePropLine(line, 'cpu model :', cpu.name)) ||
			(cpu.name.length === 0 && ffParsePropLine(line, 'hardware :', cpu.name)) ||
			(cpu.name.length === 0 && ffParsePropLine(line, 'processor :', cpu.name)) ||
			false);
	}
	return null;
}

async function getFrequency(ff: FF, policyDir: string, cpuinfoFileName: string, scalingFileName: string | null, buffer: FFstrbuf): Promise<number> {
	let ok = await ffReadFileBuffer(ff, policyDir + '/' + cpuinfoFileName, buffer);
	if (ok) return Number(BigInt.asUintN(32, ffStrbufToUInt(buffer, 0) / 1000n));
	if (scalingFileName) {
		ok = await ffReadFileBuffer(ff, policyDir + '/' + scalingFileName, buffer);
		if (ok) return Number(BigInt.asUintN(32, ffStrbufToUInt(buffer, 0) / 1000n));
	}
	return 0;
}

async function detectFrequency(ff: FF, cpu: FFCPUResult, options: FFCPUOptions): Promise<boolean> {
	const basePath = '/sys/devices/system/cpu/cpufreq/';
	const entries = await ff.guest.readDir(basePath);
	if (!entries) return false;
	const buffer = new FFstrbuf();
	for (const entry of entries) {
		if (ffStrStartsWith(entry.name, 'policy') && ffCharIsDigit(entry.name['policy'.length])) {
			const policyDir = basePath + entry.name;
			if (!(await isDir(ff, policyDir))) continue;
			const fmax = await getFrequency(ff, policyDir, 'cpuinfo_max_freq', 'scaling_max_freq', buffer);
			if (fmax === 0) continue;
			if (cpu.frequencyMax >= fmax) {
				if (!options.showPeCoreCount) continue;
			} else cpu.frequencyMax = fmax;
			const fbase = await getFrequency(ff, policyDir, 'base_frequency', null, buffer);
			if (fbase > 0) cpu.frequencyBase = cpu.frequencyBase > fbase ? cpu.frequencyBase : fbase;
			if (options.showPeCoreCount) {
				const freq = fbase === 0 ? fmax : fbase;
				let ifreq = 0;
				while (cpu.coreTypes[ifreq].freq !== freq && cpu.coreTypes[ifreq].freq > 0) ++ifreq;
				if (cpu.coreTypes[ifreq].freq === 0) cpu.coreTypes[ifreq].freq = freq;
				if (await ffReadFileBuffer(ff, policyDir + '/affected_cpus', buffer)) cpu.coreTypes[ifreq].count = (cpu.coreTypes[ifreq].count + ffStrbufCountC(buffer, ' ') + 1) >>> 0;
			}
		}
	}
	return true;
}

export function ffCPUQualcommCodeToName(code: number): string | null {
	switch (code) {
		case 7180: return 'Qualcomm Snapdragon 7c';
		case 7280: return 'Qualcomm Snapdragon 7c+ Gen 3';
		case 8180: return 'Qualcomm Snapdragon 8cx Gen 2 5G';
		case 8280: return 'Qualcomm Snapdragon 8cx Gen 3';
		default: return null;
	}
}

// COMPATIBLES: NUL separated strings, ending at an empty one
async function ffCPUQualcommSnapdragonToName(ff: FF, name: FFstrbuf, compatibles: string): Promise<boolean> {
	for (let p = 0; (compatibles[p] ?? '\0') !== '\0'; p += cstr(compatibles.slice(p)).length + 1) {
		if (cstr(compatibles.slice(p)).includes('x1e001de')) { ffStrbufSetS(name, 'Qualcomm Snapdragon X Elite X1E-00-1DE'); return true; }
	}
	const content = await ffReadFileData(ff, '/sys/devices/soc0/soc_id', 16);
	if (content === null || content.length < 1) return false;
	if (content[content.length - 1] !== '\n') return false;
	const soc_id = strtoull(content, 0, 10)[0];
	let soc: string | null = null;
	switch (soc_id) {
		case 662n: soc = 'X2 Elite Extreme X2E-94/96-100'; break;
		case 698n: soc = 'X2 Elite X2E-88/90-100'; break;
		case 699n: soc = 'X2 Elite X2E-80/84-100'; break;
		case 693n: soc = 'X2 Elite X2E-78-100'; break;
		case 728n: soc = 'X2 Plus X2P-64-100'; break;
		case 719n: soc = 'X2 Plus X2P-42-100'; break;
		case 555n: soc = 'X Elite X1E-78/80/84-100'; break;
		case 615n: soc = 'X Plus X1P-64/66-100'; break;
		case 616n: soc = 'X X1-26-101'; break;
		case 635n: soc = 'X X1-26-100 / X Plus X1P-42/46-100'; break;
	}
	if (soc) {
		ffStrbufSetS(name, 'Qualcomm Snapdragon ');
		ffStrbufAppendS(name, soc);
		return true;
	}
	return false;
}

async function detectPhysicalCores(ff: FF, cpu: FFCPUResult): Promise<string | null> {
	if (!(await isDir(ff, '/sys/devices/system/cpu/'))) return 'open("/sys/devices/system/cpu/") failed';
	const entries = await ff.guest.readDir('/sys/devices/system/cpu/');
	if (!entries) return 'fdopendir(dfd) failed';
	let pkgLow = 0n, pkgHigh = 0n;
	const cpuList: number[] = [];
	for (const entry of entries) {
		if (entry.type !== DT_DIR || !ffStrStartsWith(entry.name, 'cpu') || !ffCharIsDigit(entry.name['cpu'.length])) continue;
		const cpux = '/sys/devices/system/cpu/' + entry.name;
		if (!(await isDir(ff, cpux))) continue;
		// char buf[128]
		let buf = await ffReadFileData(ff, cpux + '/topology/physical_package_id', 127);
		if (buf !== null && buf.length > 0) {
			const id = strtoull(cstr(buf), 0, 10)[0];
			if (id < 128n) {
				if (id >= 64n) pkgHigh |= 1n << (id - 64n);
				else pkgLow |= 1n << id;
			}
		}
		buf = await ffReadFileData(ff, cpux + '/topology/core_cpus_list', 127);
		if (buf !== null && buf.length > 0) {
			const [coreId, pend] = strtoul(cstr(buf), 0, 10);
			if (pend === 0) break;
			if (!cpuList.includes(coreId)) cpuList.push(coreId);
		}
	}
	const popcount = (v: bigint): number => { let n = 0; for (; v; v >>= 1n) if (v & 1n) n++; return n; };
	cpu.coresPhysical = cpuList.length & 0xffff;
	cpu.packages = (popcount(pkgLow) + popcount(pkgHigh)) & 0xffff;
	return null;
}

async function detectSocName(ff: FF, cpu: FFCPUResult): Promise<void> {
	if (cpu.name.length > 0) return;
	// char content[512]: bytes past the read are taken as NUL
	const data = await ffReadFileData(ff, '/sys/firmware/devicetree/base/compatible', 512);
	if (data === null || data.length < 4) return;
	let length = data.length;
	if (data[length - 1] !== '\0') return;
	--length;
	const content = data.split('');
	let vendor = -1, model = -1;
	for (let p = -1; length > 0; length = p >= 0 ? p - 1 : 0) {
		p = -1;
		for (let i = length - 1; i >= 0; i--) if (content[i] === '\0') { p = i; break; }
		vendor = p >= 0 ? p + 1 : 0;
		const partLen = length - vendor;
		if (partLen < 3) continue;
		let comma = -1;
		for (let i = vendor; i < vendor + partLen; i++) if (content[i] === ',') { comma = i; break; }
		if (comma < 0) continue;
		const vendorLen = comma - vendor;
		if (vendorLen === 0) continue;
		model = comma + 1;
		const modelLen = partLen - (model - vendor);
		if (modelLen === 0) continue;
		const modelStr = cstr(content.slice(model).join(''));
		if ((modelLen >= '-platform'.length && ffStrEndsWith(modelStr, '-platform')) || (modelLen >= '-soc'.length && ffStrEndsWith(modelStr, '-soc'))) continue;
		content[comma] = '\0';
		break;
	}
	if (!length) return;
	const all = content.join('');
	const vendorStr = cstr(all.slice(vendor));
	const modelStr = cstr(all.slice(model));
	if (ffStrEquals(vendorStr, 'qcom')) {
		if (!(await ffCPUQualcommSnapdragonToName(ff, cpu.name, all))) {
			if (ffStrStartsWith(modelStr, 'sc')) {
				const code = modelStr.slice(2);
				const deviceId = strtoul(code, 0, 10)[0];
				ffStrbufSetStatic(cpu.name, ffCPUQualcommCodeToName(deviceId));
				if (!cpu.name.length) {
					ffStrbufAppendS(cpu.name, 'Qualcomm Snapdragon SC');
					ffStrbufAppendS(cpu.name, code);
				}
			} else ffStrbufSetS(cpu.name, modelStr);
		}
		ffStrbufSetStatic(cpu.vendor, 'Qualcomm');
	} else if (ffStrEquals(vendorStr, 'brcm')) {
		ffStrbufSetStatic(cpu.vendor, 'Broadcom');
		for (const c of modelStr) ffStrbufAppendC(cpu.name, toupper(c));
	} else if (ffStrEquals(vendorStr, 'thead')) {
		ffStrbufSetStatic(cpu.vendor, 'T-Head');
		for (const c of modelStr) ffStrbufAppendC(cpu.name, toupper(c));
	} else {
		ffStrbufSetS(cpu.name, modelStr);
		ffStrbufSetS(cpu.vendor, vendorStr);
		cpu.vendor.chars = toupper(vendorStr[0] ?? '\0') + cpu.vendor.chars.slice(1);
	}
}

async function detectCPUOthers(ff: FF, options: FFCPUOptions, cpu: FFCPUResult): Promise<string | null> {
	cpu.coresLogical = get_nprocs_conf(ff) & 0xffff;
	cpu.coresOnline = get_nprocs(ff) & 0xffff;
	await detectSocName(ff, cpu);
	await detectFrequency(ff, cpu, options);
	if (cpu.name.length === 0) {
		const cpuinfo = new FFstrbuf();
		if (!(await ffReadFileBuffer(ff, FF_CPUINFO_PATH, cpuinfo)) || cpuinfo.length === 0) return 'ffReadFileBuffer("' + FF_CPUINFO_PATH + '") failed';
		// the generic branch of parseCpuInfo reads no "cpu MHz" key, so cpuMHz stays empty
		const cpuMHz = new FFstrbuf();
		const error = parseCpuInfo(cpuinfo, cpu);
		if (error) return error;
		if (cpu.frequencyBase === 0) cpu.frequencyBase = Number(BigInt.asUintN(32, ffStrbufToUInt(cpuMHz, 0)));
	}
	if (cpu.coresPhysical === 0) await detectPhysicalCores(ff, cpu);
	// ffCPUDetectByCpuid: "Unsupported architecture"
	await detectNumaNodes(ff, cpu);
	return null;
}

async function ffDetectCPUImpl(ff: FF, options: FFCPUOptions, cpu: FFCPUResult): Promise<string | null> {
	cpu.temperature = options.temp ? await detectCPUTemp(ff, options) : FF_CPU_TEMP_UNSET;
	return await detectCPUOthers(ff, options, cpu);
}

export async function ffDetectCPU(ff: FF, options: FFCPUOptions, cpu: FFCPUResult): Promise<string | null> {
	const error = await ffDetectCPUImpl(ff, options, cpu);
	if (error) return error;
	ffStrbufRemoveStrings(cpu.name, [
		' CPU', ' FPU', ' APU', ' Processor', ' Dual-Core', ' Quad-Core', ' Six-Core', ' Eight-Core', ' Ten-Core', ' 2-Core', ' 4-Core', ' 6-Core', ' 8-Core', ' 10-Core', ' 12-Core', ' 14-Core', ' 16-Core',
	]);
	let radeonGraphics = ffStrbufFirstIndexS(cpu.name, ' w/ Radeon ');
	if (radeonGraphics >= cpu.name.length) radeonGraphics = ffStrbufFirstIndexS(cpu.name, ' with Radeon ');
	if (radeonGraphics < cpu.name.length) ffStrbufSubstrBefore(cpu.name, radeonGraphics);
	ffStrbufSubstrBeforeFirstC(cpu.name, '@');
	ffStrbufTrimRight(cpu.name, ' ');
	ffStrbufRemoveDupWhitespaces(cpu.name);
	return null;
}
