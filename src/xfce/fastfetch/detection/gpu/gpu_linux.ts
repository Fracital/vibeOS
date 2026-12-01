// fastfetch 2.71.0 src/detection/gpu/gpu_linux.c with the vibeOS patch
// (detectWebGL under __EMSCRIPTEN__). wasm32 is neither __x86_64__ nor
// __aarch64__, so ffGPUDetectWsl2 and the Asahi branch are not compiled.
import type { FF } from '../../common/ff';
import {
	FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendS, ffStrbufEqualS, ffStrbufSetF, ffStrbufSetNS, ffStrbufSetS, ffStrbufSetStatic,
	ffStrbufStartsWithS, ffStrbufSubstrBefore, ffStrbufToDouble, ffStrbufToSInt, ffStrbufToUInt, ffStrbufTrimRightSpace, ffStrbufContainS,
} from '../../common/FFstrbuf';
import { ffOpenDir, ffPathExists, ffReadFileBuffer, FF_PATHTYPE_ANY } from '../../common/impl/io_unix';
import { ffStrCopy, ffStrEquals, ffStrStartsWith } from '../../common/strutil';
import { cstr, isspace, isxdigit, strtoul, toupper } from '../../common/libc';
import { FFGPUDetectionMethod, FFGPUType, type FFGPUOptions } from '../../modules/gpu/option';
import {
	ffGPUDetectTypeByVendorAndName, ffGPUGetVendorString, ffGPUPciAddr2Id, ffGPUPcieSpeed, ffGPUPcieSpeedUnset, ffGPUResultCreate, ffGPUSetVendorStatic, type FFGPUResult,
	FF_GPU_CORE_COUNT_UNSET, FF_GPU_CORE_USAGE_UNSET, FF_GPU_FREQUENCY_UNSET, FF_GPU_INDEX_UNSET, FF_GPU_PCIE_SPEED_UNSET, FF_GPU_TEMP_UNSET, FF_GPU_VMEM_SIZE_UNSET,
	FF_GPU_VENDOR_NAME_AMD, FF_GPU_VENDOR_NAME_INTEL, FF_GPU_VENDOR_NAME_NVIDIA, FF_GPU_VENDOR_NAME_ZHAOXIN,
} from './gpu';
import { ffDrmDetectAmdgpu, ffDrmDetectI915, ffDrmDetectNouveau, ffDrmDetectRadeon, ffDrmDetectXe, ffGPUDetectDriverSpecific } from './gpu_drm';
import { ffGPUFillVendorAndName, ffGPUQueryAmdGpuName } from './gpu_pci';

// one musl sscanf %[width]x conversion at S[I]: [value, next index] or null
// when no digit matched (leading whitespace is skipped and not counted)
function scanHex(s: string, i: number, width: number): [number, number] | null {
	while (i < s.length && isspace(s[i])) i++;
	const limit = width > 0 ? i + width : s.length;
	let neg = false;
	if (i < limit && (s[i] === '+' || s[i] === '-')) { neg = s[i] === '-'; i++; }
	if (i + 1 < limit && s[i] === '0' && (s[i + 1] === 'x' || s[i + 1] === 'X') && i + 2 < limit && isxdigit(s[i + 2] ?? '')) i += 2;
	const digits = i;
	let v = 0n;
	while (i < limit && i < s.length && isxdigit(s[i])) { v = v * 16n + BigInt(parseInt(s[i], 16)); i++; }
	if (i === digits) return null;
	if (neg) v = -v;
	return [Number(BigInt.asUintN(32, v)), i];
}
// sscanf (S, FMT, ...) for formats of literal characters and %[w]x: the
// converted values, as many as matched
function scanHexFormat(s: string, fmt: readonly (string | number)[]): number[] {
	const out: number[] = [];
	let i = 0;
	for (const f of fmt) {
		if (typeof f === 'string') {
			for (const c of f) { if (s[i] !== c) return out; i++; }
		} else {
			const r = scanHex(s, i, f);
			if (!r) return out;
			out.push(r[0]);
			i = r[1];
		}
	}
	return out;
}

async function detectDriverFromSysfs(ff: FF, result: FFstrbuf, pciDir: FFstrbuf, buffer: FFstrbuf, _drmKey: string | null): Promise<boolean> {
	const pciDirLength = pciDir.length;
	ffStrbufAppendS(pciDir, '/driver');
	const pathBuf = await ff.guest.readlink(pciDir.chars);
	if (pathBuf === null || pathBuf.length <= 0) return false;

	const slash = pathBuf.lastIndexOf('/');
	if (slash >= 0) ffStrbufSetNS(result, pathBuf.length - (slash + 1), pathBuf.slice(slash + 1));

	if (ffStrbufEqualS(result, 'nvidia')) {
		if (await ffReadFileBuffer(ff, '/proc/driver/nvidia/version', buffer)) {
			if (ffStrbufContainS(buffer, ' Open ')) ffStrbufAppendS(result, ' (open source)');
			else ffStrbufAppendS(result, ' (proprietary)');
		}
	}

	if (ff.instance.config.general.detectVersion) {
		ffStrbufAppendS(pciDir, '/module/version');
		if (await ffReadFileBuffer(ff, pciDir.chars, buffer)) {
			ffStrbufTrimRightSpace(buffer);
			ffStrbufAppendC(result, ' ');
			ffStrbufAppend(result, buffer);
		} else if (ffStrbufEqualS(result, 'zx')) {
			ffStrbufSubstrBefore(pciDir, pciDirLength);
			ffStrbufAppendS(pciDir, '/zx_info/driver_version');
			if (await ffReadFileBuffer(ff, pciDir.chars, buffer)) {
				ffStrbufTrimRightSpace(buffer);
				ffStrbufAppendC(result, ' ');
				ffStrbufAppend(result, buffer);
			}
		}
	}
	return true;
}

async function drmFindRenderFromCard(ff: FF, drmCardKey: string, result: FFstrbuf): Promise<string | null> {
	const path = '/sys/class/drm/' + drmCardKey + '/device/drm';
	const entries = await ffOpenDir(ff, path);
	if (!entries) return 'Failed to open `/sys/class/drm/{drmCardKey}/device/drm`';
	for (const entry of entries) {
		if (ffStrStartsWith(entry.name, 'render')) {
			ffStrbufSetS(result, '/dev/dri/');
			ffStrbufAppendS(result, entry.name);
			return null;
		}
	}
	return 'Failed to find render device';
}

async function drmDetectAmdSpecific(ff: FF, options: FFGPUOptions, gpu: FFGPUResult, drmKey: string, buffer: FFstrbuf): Promise<string | null> {
	const error = await drmFindRenderFromCard(ff, drmKey, buffer);
	if (error) return error;
	if (ffStrbufEqualS(gpu.driver, 'radeon')) return ffDrmDetectRadeon(options, gpu, buffer.chars);
	else return ffDrmDetectAmdgpu(options, gpu, buffer.chars);
}

async function pciDetectAmdSpecific(ff: FF, options: FFGPUOptions, gpu: FFGPUResult, pciDir: FFstrbuf, buffer: FFstrbuf): Promise<void> {
	const pciDirLen = pciDir.length;
	ffStrbufAppendS(pciDir, '/hwmon/');
	const entries = await ffOpenDir(ff, pciDir.chars);
	if (!entries) { ffStrbufSubstrBefore(pciDir, pciDirLen); return; }
	// readdir also yields "." and "..", which the loop skips
	const entry = entries.find(e => e.name[0] !== '.');
	if (!entry) { ffStrbufSubstrBefore(pciDir, pciDirLen); return; }
	ffStrbufAppendS(pciDir, entry.name);
	ffStrbufAppendC(pciDir, '/');

	const hwmonLen = pciDir.length;
	let value = 0n;
	if (options.temp) {
		ffStrbufAppendS(pciDir, 'temp1_input'); // The on die GPU temperature in millidegrees Celsius
		if (await ffReadFileBuffer(ff, pciDir.chars, buffer) && (value = ffStrbufToUInt(buffer, 0))) gpu.temperature = Number(value) / 1000;
	}

	if (ffStrbufEqualS(gpu.driver, 'amdgpu')) { // Ancient radeon drivers don't have these files
		ffStrbufSubstrBefore(pciDir, hwmonLen);
		ffStrbufAppendS(pciDir, 'in1_input'); // Northbridge voltage in millivolts (APUs only)
		if (await ffPathExists(ff, pciDir.chars, FF_PATHTYPE_ANY)) gpu.type = FFGPUType.INTEGRATED;
		else gpu.type = FFGPUType.DISCRETE;

		if (options.driverSpecific) {
			ffStrbufSubstrBefore(pciDir, pciDirLen);
			ffStrbufAppendS(pciDir, '/mem_info_vis_vram_total');
			if (await ffReadFileBuffer(ff, pciDir.chars, buffer) && (value = ffStrbufToUInt(buffer, 0))) {
				if (gpu.type === FFGPUType.DISCRETE) gpu.dedicated.total = value;
				else gpu.shared.total = value;
			}
			ffStrbufSubstrBefore(pciDir, pciDir.length - '/mem_info_vis_vram_total'.length);
			ffStrbufAppendS(pciDir, '/mem_info_vis_vram_used');
			if (await ffReadFileBuffer(ff, pciDir.chars, buffer) && (value = ffStrbufToUInt(buffer, 0))) {
				if (gpu.type === FFGPUType.DISCRETE) gpu.dedicated.used = value;
				else gpu.shared.used = value;
			}
		}

		ffStrbufSubstrBefore(pciDir, pciDirLen);
		ffStrbufAppendS(pciDir, '/gpu_busy_percent');
		if (await ffReadFileBuffer(ff, pciDir.chars, buffer) && (value = ffStrbufToUInt(buffer, 0))) gpu.coreUsage = Number(value);
	}
}

async function pciDetectIntelSpecific(ff: FF, options: FFGPUOptions, gpu: FFGPUResult, pciDir: FFstrbuf, buffer: FFstrbuf, drmKey: string | null): Promise<void> {
	// 0000:00:02.0 is reserved for Intel integrated graphics
	gpu.type = gpu.deviceId === ffGPUPciAddr2Id(0, 0, 2, 0) ? FFGPUType.INTEGRATED : FFGPUType.DISCRETE;
	if (!drmKey) return;

	const pciDirLen = pciDir.length;
	const isXE = ffStrbufEqualS(gpu.driver, 'xe');
	if (isXE) ffStrbufAppendS(pciDir, '/tile0/gt0/freq0/max_freq');
	else ffStrbufAppendF(pciDir, '/drm/%s/gt_max_freq_mhz', drmKey);
	if (await ffReadFileBuffer(ff, pciDir.chars, buffer)) gpu.frequency = Number(BigInt.asUintN(32, ffStrbufToUInt(buffer, 0)));
	ffStrbufSubstrBefore(pciDir, pciDirLen);

	if (options.temp) {
		ffStrbufAppendS(pciDir, '/hwmon/');
		const entries = await ffOpenDir(ff, pciDir.chars);
		if (entries) {
			for (const entry of entries) {
				if (entry.name[0] === '.') continue;
				ffStrbufSubstrBefore(pciDir, pciDirLen + '/hwmon/'.length);
				ffStrbufAppendS(pciDir, entry.name);
				// nvtop src/extract_gpuinfo_intel.c: xe reports the die on temp2
				ffStrbufAppendS(pciDir, isXE ? '/temp2_input' : '/temp1_input');
				if (await ffReadFileBuffer(ff, pciDir.chars, buffer)) {
					const value = ffStrbufToUInt(buffer, 0);
					if (value > 0n) { gpu.temperature = Number(value) / 1000; break; }
				}
			}
		}
		ffStrbufSubstrBefore(pciDir, pciDirLen);
	}
}

function drmDetectIntelSpecific(gpu: FFGPUResult, _drmKey: string, _buffer: FFstrbuf): string | null {
	if (ffStrbufEqualS(gpu.driver, 'xe')) return ffDrmDetectXe(gpu);
	else if (ffStrbufEqualS(gpu.driver, 'i915')) return ffDrmDetectI915(gpu);
	// the C code opens /dev/dri/<drmKey> first; without ioctl the open alone has no effect
	return 'Unknown Intel GPU driver';
}

async function pciDetectTempGeneral(ff: FF, options: FFGPUOptions, gpu: FFGPUResult, pciDir: FFstrbuf, buffer: FFstrbuf): Promise<string | null> {
	if (options.temp) {
		const pciDirLen = pciDir.length;
		ffStrbufAppendS(pciDir, '/hwmon/');
		const entries = await ffOpenDir(ff, pciDir.chars);
		if (entries) {
			for (const entry of entries) {
				if (entry.name[0] === '.') continue;
				ffStrbufAppendS(pciDir, entry.name);
				ffStrbufAppendS(pciDir, '/temp1_input');
				if (await ffReadFileBuffer(ff, pciDir.chars, buffer)) {
					const value = ffStrbufToUInt(buffer, 0);
					if (value > 0n) gpu.temperature = Number(value) / 1000.0;
				}
				break;
			}
		}
		ffStrbufSubstrBefore(pciDir, pciDirLen);
	}
	return null;
}

function drmDetectNouveauSpecific(gpu: FFGPUResult, _drmKey: string, _buffer: FFstrbuf): string | null {
	return ffDrmDetectNouveau(gpu);
}

async function pciDetectZxSpecific(ff: FF, options: FFGPUOptions, gpu: FFGPUResult, pciDir: FFstrbuf, buffer: FFstrbuf): Promise<string | null> {
	gpu.type = FFGPUType.INTEGRATED;
	const pciDirLen = pciDir.length;
	ffStrbufAppendS(pciDir, '/zx_info/eclk');
	if (await ffReadFileBuffer(ff, pciDir.chars, buffer)) gpu.frequency = Number(BigInt.asUintN(32, ffStrbufToUInt(buffer, FF_GPU_FREQUENCY_UNSET)));
	ffStrbufSubstrBefore(pciDir, pciDirLen);

	if (options.driverSpecific) {
		ffStrbufAppendS(pciDir, '/zx_info/engine_3d_usage');
		if (await ffReadFileBuffer(ff, pciDir.chars, buffer)) gpu.coreUsage = ffStrbufToDouble(buffer, FF_GPU_CORE_USAGE_UNSET);
		ffStrbufSubstrBefore(pciDir, pciDirLen);

		ffStrbufAppendS(pciDir, '/zx_info/fb_size');
		if (await ffReadFileBuffer(ff, pciDir.chars, buffer)) gpu.shared.total = ffStrbufToUInt(buffer, FF_GPU_VMEM_SIZE_UNSET);
		ffStrbufSubstrBefore(pciDir, pciDirLen);

		if (gpu.shared.total !== FF_GPU_VMEM_SIZE_UNSET) {
			gpu.shared.total = BigInt.asUintN(64, gpu.shared.total * 1024n * 1024n);
			ffStrbufAppendS(pciDir, '/zx_info/free_fb_mem');
			if (await ffReadFileBuffer(ff, pciDir.chars, buffer)) gpu.shared.used = ffStrbufToUInt(buffer, FF_GPU_VMEM_SIZE_UNSET);
			ffStrbufSubstrBefore(pciDir, pciDirLen);
			if (gpu.shared.used !== FF_GPU_VMEM_SIZE_UNSET) {
				gpu.shared.used = BigInt.asUintN(64, gpu.shared.used * 1024n * 1024n);
				gpu.shared.used = BigInt.asUintN(64, gpu.shared.total - gpu.shared.used);
			}
		}
	}
	return null;
}

function pcieLinkSpeedToGen(buffer: FFstrbuf): number {
	const speed = ffStrbufToSInt(buffer, FF_GPU_PCIE_SPEED_UNSET);
	if (speed >= 64n) return 6;
	else if (speed >= 32n) return 5;
	else if (speed >= 16n) return 4;
	else if (speed >= 8n) return 3;
	else if (speed >= 5n) return 2;
	else if (speed >= 2n) return 1; // 2.5
	return FF_GPU_PCIE_SPEED_UNSET;
}
function pcieWidthToLanes(buffer: FFstrbuf): number {
	const width = ffStrbufToSInt(buffer, FF_GPU_PCIE_SPEED_UNSET);
	if (width > 0n && width < 255n) return Number(width); // kernel returns 255 if the value is unknown
	return FF_GPU_PCIE_SPEED_UNSET;
}

async function detectPci(ff: FF, options: FFGPUOptions, gpus: FFGPUResult[], buffer: FFstrbuf, deviceDir: FFstrbuf, drmKey: string | null): Promise<string | null> {
	const drmDirPathLength = deviceDir.length;
	// "v%8x d%8x sv%8x sd%8x bc%2hhx sc%2hhx"
	const ids = scanHexFormat(cstr(buffer.chars).slice('pci:'.length), ['v', 8, 'd', 8, 'sv', 8, 'sd', 8, 'bc', 2, 'sc', 2]);
	if (ids.length !== 6) return 'Failed to parse pci modalias';
	const [vendorId, deviceId, , , classIdRaw, subclassIdRaw] = ids;
	const classId = classIdRaw & 0xff, subclassId = subclassIdRaw & 0xff;

	if (classId !== 0x03 /*PCI_BASE_CLASS_DISPLAY*/) return 'Not a GPU device';

	let pPciPath: string;
	if (drmKey) {
		// readlink into a PATH_MAX buffer, at most PATH_MAX - 1 bytes
		let pciPath = await ff.guest.readlink(deviceDir.chars);
		if (pciPath === null || pciPath.length <= 0) return 'Unable to get PCI device path';
		pciPath = cstr(pciPath.slice(0, 4095));
		const slash = pciPath.lastIndexOf('/');
		pPciPath = slash >= 0 ? pciPath.slice(slash + 1) : pciPath;
	} else {
		pPciPath = cstr(deviceDir.chars.slice(deviceDir.chars.lastIndexOf('/') + 1));
	}

	const addr = scanHexFormat(pPciPath, [0, ':', 0, ':', 0, '.', 0]);
	if (addr.length !== 4) return 'Invalid PCI device path';
	const [pciDomain, pciBus, pciDevice, pciFunc] = addr;

	if (pciFunc > 0 && subclassId === 0x80 /*PCI_CLASS_DISPLAY_OTHER*/) return 'Likely an auxiliary display controller'; // #2034

	const gpu = ffGPUResultCreate();
	gpus.push(gpu);
	ffGPUSetVendorStatic(gpu, ffGPUGetVendorString(vendorId & 0xffff));
	gpu.index = FF_GPU_INDEX_UNSET;
	gpu.temperature = FF_GPU_TEMP_UNSET;
	gpu.coreUsage = FF_GPU_CORE_USAGE_UNSET;
	gpu.coreCount = FF_GPU_CORE_COUNT_UNSET;
	gpu.type = FFGPUType.UNKNOWN;
	gpu.dedicated.total = gpu.dedicated.used = gpu.shared.total = gpu.shared.used = FF_GPU_VMEM_SIZE_UNSET;
	gpu.deviceId = ffGPUPciAddr2Id(pciDomain, pciBus, pciDevice, pciFunc);
	gpu.frequency = FF_GPU_FREQUENCY_UNSET;
	ffGPUPcieSpeedUnset(gpu);

	if (!drmKey) {
		ffStrbufAppendS(deviceDir, '/drm');
		const entries = await ffOpenDir(ff, deviceDir.chars);
		if (entries) {
			for (const entry of entries) {
				if (ffStrStartsWith(entry.name, 'card')) {
					drmKey = ffStrCopy(entry.name, 8);
					break;
				}
			}
		}
		ffStrbufSubstrBefore(deviceDir, drmDirPathLength);
	}

	if (drmKey) ffStrbufSetF(gpu.platformApi, 'DRM (%s)', drmKey);

	await detectDriverFromSysfs(ff, gpu.driver, deviceDir, buffer, drmKey);
	ffStrbufSubstrBefore(deviceDir, drmDirPathLength);

	if (gpu.vendorStatic === FF_GPU_VENDOR_NAME_AMD) {
		let ok = false;
		if (drmKey && options.driverSpecific) ok = (await drmDetectAmdSpecific(ff, options, gpu, drmKey, buffer)) === null;
		if (!ok) {
			await pciDetectAmdSpecific(ff, options, gpu, deviceDir, buffer);
			ffStrbufSubstrBefore(deviceDir, drmDirPathLength);
		}
		ffStrbufAppendS(deviceDir, '/revision');
		if (await ffReadFileBuffer(ff, deviceDir.chars, buffer)) {
			const [revision, pend] = strtoul(buffer.chars, 0, 16);
			if (pend !== 0) await ffGPUQueryAmdGpuName(ff, deviceId & 0xffff, revision & 0xff, gpu);
		}
		ffStrbufSubstrBefore(deviceDir, drmDirPathLength);
	} else if (gpu.vendorStatic === FF_GPU_VENDOR_NAME_INTEL) {
		await pciDetectIntelSpecific(ff, options, gpu, deviceDir, buffer, drmKey);
		ffStrbufSubstrBefore(deviceDir, drmDirPathLength);
		if (options.driverSpecific && drmKey) drmDetectIntelSpecific(gpu, drmKey, buffer);
	} else if (gpu.vendorStatic === FF_GPU_VENDOR_NAME_NVIDIA && ffStrbufEqualS(gpu.driver, 'nouveau')) {
		await pciDetectTempGeneral(ff, options, gpu, deviceDir, buffer);
		if (options.driverSpecific && drmKey) drmDetectNouveauSpecific(gpu, drmKey, buffer);
	} else if (gpu.vendorStatic === FF_GPU_VENDOR_NAME_ZHAOXIN && ffStrbufStartsWithS(gpu.driver, 'zx')) {
		await pciDetectTempGeneral(ff, options, gpu, deviceDir, buffer);
		await pciDetectZxSpecific(ff, options, gpu, deviceDir, buffer);
	} else {
		ffGPUDetectDriverSpecific(ff, options, gpu, { domain: pciDomain, bus: pciBus, device: pciDevice, func: pciFunc });
	}

	if (gpu.name.length === 0) await ffGPUFillVendorAndName(ff, subclassId, vendorId & 0xffff, deviceId & 0xffff, gpu);

	ffGPUDetectTypeByVendorAndName(gpu);

	if (options.driverSpecific && ffGPUPcieSpeed(gpu) === FF_GPU_PCIE_SPEED_UNSET) {
		ffStrbufAppendS(deviceDir, '/max_link_speed');
		if (await ffReadFileBuffer(ff, deviceDir.chars, buffer)) gpu.psMax.gen = pcieLinkSpeedToGen(buffer);
		ffStrbufSubstrBefore(deviceDir, drmDirPathLength);

		if (gpu.psMax.gen !== FF_GPU_PCIE_SPEED_UNSET) {
			ffStrbufAppendS(deviceDir, '/max_link_width');
			if (await ffReadFileBuffer(ff, deviceDir.chars, buffer)) gpu.psMax.lanes = pcieWidthToLanes(buffer);
			ffStrbufSubstrBefore(deviceDir, drmDirPathLength);
		}

		ffStrbufAppendS(deviceDir, '/current_link_speed');
		if (await ffReadFileBuffer(ff, deviceDir.chars, buffer)) gpu.psCurr.gen = pcieLinkSpeedToGen(buffer);
		ffStrbufSubstrBefore(deviceDir, drmDirPathLength);

		if (gpu.psCurr.gen !== FF_GPU_PCIE_SPEED_UNSET) {
			ffStrbufAppendS(deviceDir, '/current_link_width');
			if (await ffReadFileBuffer(ff, deviceDir.chars, buffer)) gpu.psCurr.lanes = pcieWidthToLanes(buffer);
			ffStrbufSubstrBefore(deviceDir, drmDirPathLength);
		}
	}
	return null;
}

// vibeOS: the kernel's card0 is the browser's WebGL renderer
// (session-wasm/www/kernel-proc.mjs), "of:NgpuTwebglC" and the renderer as
// the browser names it. Whether the GPU is integrated is not known.
function detectWebGL(gpus: FFGPUResult[], buffer: FFstrbuf): string | null {
	ffStrbufTrimRightSpace(buffer);
	const name = cstr(buffer.chars).slice('of:NgpuTwebglC'.length);
	if (name === '') return 'No WebGL renderer';

	const gpu = ffGPUResultCreate();
	gpus.push(gpu);
	gpu.index = FF_GPU_INDEX_UNSET;
	gpu.deviceId = 0n;
	ffStrbufSetS(gpu.name, name);
	ffStrbufSetStatic(gpu.platformApi, 'WebGL');
	gpu.temperature = FF_GPU_TEMP_UNSET;
	gpu.coreCount = FF_GPU_CORE_COUNT_UNSET;
	gpu.coreUsage = FF_GPU_CORE_USAGE_UNSET;
	gpu.type = FFGPUType.UNKNOWN;
	gpu.dedicated.total = gpu.dedicated.used = gpu.shared.total = gpu.shared.used = FF_GPU_VMEM_SIZE_UNSET;
	gpu.frequency = FF_GPU_FREQUENCY_UNSET;
	ffGPUPcieSpeedUnset(gpu);
	return null;
}

async function detectOf(ff: FF, gpus: FFGPUResult[], buffer: FFstrbuf, drmDir: FFstrbuf, drmKey: string): Promise<string | null> {
	if (ffStrbufStartsWithS(buffer, 'of:NgpuTwebglC')) return detectWebGL(gpus, buffer);

	// sscanf ("NgpuT%*[^C]C%255[^C]")
	const m = /^NgpuT[^C]+C([^C]{1,255})/.exec(cstr(buffer.chars).slice('of:'.length));
	if (!m) return 'Failed to parse of modalias or not a GPU device';
	let compatible = m[1];
	let name: string | null = null;
	const comma = compatible.indexOf(',');
	if (comma >= 0) { name = compatible.slice(comma + 1); compatible = compatible.slice(0, comma); }

	const gpu = ffGPUResultCreate();
	gpus.push(gpu);
	gpu.index = FF_GPU_INDEX_UNSET;
	gpu.deviceId = 0n;
	ffStrbufSetF(gpu.platformApi, 'DRM (%s)', drmKey);
	gpu.temperature = FF_GPU_TEMP_UNSET;
	gpu.coreCount = FF_GPU_CORE_COUNT_UNSET;
	gpu.coreUsage = FF_GPU_CORE_USAGE_UNSET;
	gpu.type = FFGPUType.INTEGRATED; // Open Firmware is only used on integrated GPUs
	gpu.dedicated.total = gpu.dedicated.used = gpu.shared.total = gpu.shared.used = FF_GPU_VMEM_SIZE_UNSET;
	gpu.frequency = FF_GPU_FREQUENCY_UNSET;
	ffGPUPcieSpeedUnset(gpu);

	await detectDriverFromSysfs(ff, gpu.driver, drmDir, buffer, drmKey);

	if (!gpu.name.length) {
		ffStrbufSetS(gpu.name, name ?? compatible);
		ffStrbufTrimRightSpace(gpu.name);
	}
	if (!gpu.vendor.length && name !== null) {
		if (ffStrEquals(compatible, 'brcm')) ffGPUSetVendorStatic(gpu, 'Broadcom'); // Raspberry Pi
		else {
			ffStrbufSetS(gpu.vendor, compatible);
			gpu.vendorStatic = null;
			if (gpu.vendor.length) gpu.vendor.chars = toupper(compatible[0]) + gpu.vendor.chars.slice(1);
		}
	}
	return null;
}

async function drmDetectGPUs(ff: FF, options: FFGPUOptions, gpus: FFGPUResult[]): Promise<string | null> {
	const drmDir = new FFstrbuf();
	ffStrbufAppendS(drmDir, '/sys/class/drm/');
	const drmDirLength = drmDir.length;

	const entries = await ffOpenDir(ff, drmDir.chars);
	if (entries === null) return 'Failed to open `/sys/class/drm/`';

	const buffer = new FFstrbuf();
	for (const entry of entries) {
		if (!ffStrStartsWith(entry.name, 'card') || entry.name.indexOf('-', 4) >= 0) continue;

		ffStrbufAppendS(drmDir, entry.name);
		ffStrbufAppendS(drmDir, '/device/modalias');
		await ffReadFileBuffer(ff, drmDir.chars, buffer);
		ffStrbufSubstrBefore(drmDir, drmDir.length - '/modalias'.length);
		if (!buffer.length) continue;

		if (ffStrbufStartsWithS(buffer, 'pci:')) await detectPci(ff, options, gpus, buffer, drmDir, entry.name);
		else if (ffStrbufStartsWithS(buffer, 'of:')) await detectOf(ff, gpus, buffer, drmDir, entry.name); // Open Firmware

		ffStrbufSubstrBefore(drmDir, drmDirLength);
	}
	return null;
}

async function pciDetectGPUs(ff: FF, options: FFGPUOptions, gpus: FFGPUResult[]): Promise<string | null> {
	// https://www.kernel.org/doc/Documentation/ABI/testing/sysfs-bus-pci
	const pciDirPath = '/sys/bus/pci/devices/';
	const entries = await ffOpenDir(ff, pciDirPath);
	if (entries === null) return 'Failed to open `/sys/bus/pci/devices/`';

	const pciDir = new FFstrbuf();
	ffStrbufAppendS(pciDir, pciDirPath);
	const pciBaseDirLength = pciDir.length;
	const buffer = new FFstrbuf();

	for (const entry of entries) {
		if (entry.name[0] === '.') continue;
		ffStrbufSubstrBefore(pciDir, pciBaseDirLength);
		ffStrbufAppendS(pciDir, entry.name);
		const pciDevDirLength = pciDir.length;

		ffStrbufAppendS(pciDir, '/modalias');
		if (!(await ffReadFileBuffer(ff, pciDir.chars, buffer))) continue;
		ffStrbufSubstrBefore(pciDir, pciDevDirLength);

		await detectPci(ff, options, gpus, buffer, pciDir, null);
		ffStrbufSubstrBefore(pciDir, pciBaseDirLength);
	}
	return null;
}

export async function ffDetectGPUImpl(ff: FF, options: FFGPUOptions, gpus: FFGPUResult[]): Promise<string | null> {
	if (options.detectionMethod === FFGPUDetectionMethod.AUTO) {
		if ((await drmDetectGPUs(ff, options, gpus)) === null && gpus.length > 0) return null;
	}
	return await pciDetectGPUs(ff, options, gpus);
}
