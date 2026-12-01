// fastfetch 2.71.0 src/detection/gpu/gpu.h and gpu.c. The EGL_EXT branch
// (detectByEglext) is absent: the wasm build's gpu.c.o has none of its
// strings, so FF_HAVE_EGL_EXT was 0. FF_DEBUG is compiled out (Release).
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufContainS, ffStrbufInitMove, ffStrbufSetStatic, ffStrbufStartsWithIgnCaseS } from '../../common/FFstrbuf';
import { sprintf } from '../../common/libc';
import { DBL_MAX } from '../../common/percent';
import { FFGPUDetectionMethod, FFGPUType, type FFGPUOptions } from '../../modules/gpu/option';
import { ffDetectVulkan } from '../vulkan/vulkan';
import { ffDetectOpenCL } from '../opencl/opencl';
import { ffDetectOpenGL, type FFOpenGLResult } from '../opengl/opengl_linux';
import { ffInitOpenGLOptions } from '../../modules/opengl/option';
import { ffDetectGPUImpl } from './gpu_linux';

export const FF_GPU_TEMP_UNSET = -DBL_MAX;
export const FF_GPU_CORE_COUNT_UNSET = -1;
export const FF_GPU_VMEM_SIZE_UNSET = 0xffffffffffffffffn;
export const FF_GPU_FREQUENCY_UNSET = 0;
export const FF_GPU_PCIE_SPEED_UNSET = 0;
export const FF_GPU_CORE_USAGE_UNSET = -DBL_MAX;
export const FF_GPU_INDEX_UNSET = 0xffffffff;

export const FF_GPU_VENDOR_NAME_APPLE = 'Apple';
export const FF_GPU_VENDOR_NAME_AMD = 'AMD';
export const FF_GPU_VENDOR_NAME_INTEL = 'Intel';
export const FF_GPU_VENDOR_NAME_NVIDIA = 'NVIDIA';
export const FF_GPU_VENDOR_NAME_MTHREADS = 'Moore Threads';
export const FF_GPU_VENDOR_NAME_QUALCOMM = 'Qualcomm';
export const FF_GPU_VENDOR_NAME_MTK = 'MTK';
export const FF_GPU_VENDOR_NAME_VMWARE = 'VMware';
export const FF_GPU_VENDOR_NAME_PARALLELS = 'Parallels';
export const FF_GPU_VENDOR_NAME_MICROSOFT = 'Microsoft';
export const FF_GPU_VENDOR_NAME_REDHAT = 'RedHat';
export const FF_GPU_VENDOR_NAME_ORACLE = 'Oracle';
export const FF_GPU_VENDOR_NAME_BROADCOM = 'Broadcom';
export const FF_GPU_VENDOR_NAME_LOONGSON = 'Loongson';
export const FF_GPU_VENDOR_NAME_JINGJIA_MICRO = 'Jingjia Micro';
export const FF_GPU_VENDOR_NAME_HUAWEI = 'Huawei';
export const FF_GPU_VENDOR_NAME_ZHAOXIN = 'Zhaoxin';
export const FF_GPU_VENDOR_NAME_QEMU = 'QEMU';

export interface FFGPUMemory { total: bigint; used: bigint }
export interface FFGPUPcieSpeed { gen: number; lanes: number }

export interface FFGPUResult {
	index: number;
	type: FFGPUType;
	vendor: FFstrbuf;
	// the C code compares vendor.chars with the FF_GPU_VENDOR_NAME_* pointers:
	// the constant vendor.chars was last set to statically, null after any copy
	vendorStatic: string | null;
	name: FFstrbuf;
	driver: FFstrbuf;
	platformApi: FFstrbuf;
	memoryType: FFstrbuf;
	temperature: number;
	coreUsage: number;
	coreCount: number;
	frequency: number;
	// the union's pcieSpeed is the four uint16 fields together
	psMax: FFGPUPcieSpeed;
	psCurr: FFGPUPcieSpeed;
	dedicated: FFGPUMemory;
	shared: FFGPUMemory;
	deviceId: bigint;
}

// gpu->pcieSpeed (the 64-bit view of psMax and psCurr)
export const ffGPUPcieSpeed = (gpu: FFGPUResult): number => (gpu.psMax.gen | gpu.psMax.lanes | gpu.psCurr.gen | gpu.psCurr.lanes) === 0 ? FF_GPU_PCIE_SPEED_UNSET : 1;
// gpu->pcieSpeed = FF_GPU_PCIE_SPEED_UNSET
export function ffGPUPcieSpeedUnset(gpu: FFGPUResult): void { gpu.psMax = { gen: 0, lanes: 0 }; gpu.psCurr = { gen: 0, lanes: 0 }; }
// ffStrbufInitStatic / ffStrbufSetStatic (&gpu->vendor, VENDOR)
export function ffGPUSetVendorStatic(gpu: FFGPUResult, vendor: string | null): void { ffStrbufSetStatic(gpu.vendor, vendor); gpu.vendorStatic = vendor; }
// FF_LIST_ADD (FFGPUResult, ...): the fields the C caller initializes next
export function ffGPUResultCreate(): FFGPUResult {
	return {
		index: 0, type: FFGPUType.NONE, vendor: new FFstrbuf(), vendorStatic: null, name: new FFstrbuf(), driver: new FFstrbuf(), platformApi: new FFstrbuf(), memoryType: new FFstrbuf(),
		temperature: 0, coreUsage: 0, coreCount: 0, frequency: 0, psMax: { gen: 0, lanes: 0 }, psCurr: { gen: 0, lanes: 0 },
		dedicated: { total: 0n, used: 0n }, shared: { total: 0n, used: 0n }, deviceId: 0n,
	};
}

export function ffGPUPciAddr2Id(domain: number | bigint, bus: number | bigint, device: number | bigint, func: number | bigint): bigint {
	return BigInt.asUintN(64, (BigInt(domain) << 16n) | (BigInt(bus) << 8n) | (BigInt(device) << 3n) | BigInt(func));
}
export const ffGPUGeneral2Id = (originalId: bigint): bigint => BigInt.asUintN(64, (1n << 63n) | originalId);

export function ffGPUGetVendorString(vendorId: number): string | null {
	switch (vendorId >>> 0) {
		case 0x106b: return FF_GPU_VENDOR_NAME_APPLE;
		case 0x1002: case 0x1022: case 0x1dd8: return FF_GPU_VENDOR_NAME_AMD;
		case 0x8086: case 0x8087: case 0x03e7: return FF_GPU_VENDOR_NAME_INTEL;
		case 0x0955: case 0x10de: case 0x12d2: return FF_GPU_VENDOR_NAME_NVIDIA;
		case 0x1ed5: return FF_GPU_VENDOR_NAME_MTHREADS;
		case 0x17cb: case 0x5143: return FF_GPU_VENDOR_NAME_QUALCOMM;
		case 0x14c3: return FF_GPU_VENDOR_NAME_MTK;
		case 0x15ad: return FF_GPU_VENDOR_NAME_VMWARE;
		case 0x1af4: return FF_GPU_VENDOR_NAME_REDHAT;
		case 0x1ab8: case 0x05404c42: return FF_GPU_VENDOR_NAME_PARALLELS;
		case 0x1414: return FF_GPU_VENDOR_NAME_MICROSOFT;
		case 0x108e: return FF_GPU_VENDOR_NAME_ORACLE;
		case 0x182f: case 0x14e4: return FF_GPU_VENDOR_NAME_BROADCOM;
		case 0x0014: return FF_GPU_VENDOR_NAME_LOONGSON;
		case 0x0731: return FF_GPU_VENDOR_NAME_JINGJIA_MICRO;
		case 0x19e5: return FF_GPU_VENDOR_NAME_HUAWEI;
		case 0x1d17: return FF_GPU_VENDOR_NAME_ZHAOXIN;
		case 0x1234: return FF_GPU_VENDOR_NAME_QEMU;
		default: return null;
	}
}

function normalizeVendorName(gpu: FFGPUResult): boolean {
	if (ffStrbufContainS(gpu.name, 'Apple')) {
		ffGPUSetVendorStatic(gpu, FF_GPU_VENDOR_NAME_APPLE);
		gpu.type = FFGPUType.INTEGRATED;
	} else if (ffStrbufContainS(gpu.name, 'Intel')) ffGPUSetVendorStatic(gpu, FF_GPU_VENDOR_NAME_INTEL);
	else if (ffStrbufContainS(gpu.name, 'AMD') || ffStrbufContainS(gpu.name, 'ATI')) ffGPUSetVendorStatic(gpu, FF_GPU_VENDOR_NAME_AMD);
	else if (ffStrbufContainS(gpu.name, 'NVIDIA')) ffGPUSetVendorStatic(gpu, FF_GPU_VENDOR_NAME_NVIDIA);
	else if (ffStrbufContainS(gpu.name, 'MTT')) ffGPUSetVendorStatic(gpu, FF_GPU_VENDOR_NAME_MTHREADS);
	else return false;
	return true;
}

async function detectByOpenGL(ff: FF, gpus: FFGPUResult[]): Promise<string | null> {
	const result: FFOpenGLResult = { version: new FFstrbuf(), renderer: new FFstrbuf(), vendor: new FFstrbuf(), slv: new FFstrbuf(), library: new FFstrbuf() };
	const options = ffInitOpenGLOptions(ff);
	const error = await ffDetectOpenGL(ff, options, result);
	if (!error) {
		const gpu = ffGPUResultCreate();
		gpus.push(gpu);
		gpu.type = FFGPUType.UNKNOWN;
		ffStrbufInitMove(gpu.vendor, result.vendor);
		ffStrbufInitMove(gpu.name, result.renderer);
		gpu.platformApi.chars = sprintf('OpenGL %s', result.version.chars);
		gpu.index = FF_GPU_INDEX_UNSET;
		gpu.temperature = FF_GPU_TEMP_UNSET;
		gpu.coreCount = FF_GPU_CORE_COUNT_UNSET;
		gpu.frequency = FF_GPU_FREQUENCY_UNSET;
		gpu.coreUsage = FF_GPU_CORE_USAGE_UNSET;
		gpu.dedicated.total = gpu.dedicated.used = gpu.shared.total = gpu.shared.used = FF_GPU_VMEM_SIZE_UNSET;
		gpu.deviceId = 0n;
		ffGPUPcieSpeedUnset(gpu);
		normalizeVendorName(gpu);
	}
	return error;
}

export async function ffDetectGPU(ff: FF, options: FFGPUOptions, result: FFGPUResult[]): Promise<string | null> {
	if (options.detectionMethod <= FFGPUDetectionMethod.PCI) {
		const error = await ffDetectGPUImpl(ff, options, result);
		if (!error && result.length > 0) return null;
	}
	if (options.detectionMethod <= FFGPUDetectionMethod.VULKAN) {
		const vulkan = ffDetectVulkan(ff);
		if (!vulkan.error && vulkan.gpus.length > 0) {
			// ffListDestroy (result); ffListInitMove (result, &vulkan->gpus)
			result.length = 0;
			result.push(...vulkan.gpus.splice(0));
			return null;
		}
	}
	if (options.detectionMethod <= FFGPUDetectionMethod.OPENCL) {
		const opencl = ffDetectOpenCL(ff);
		if (!opencl.error && opencl.gpus.length > 0) {
			result.length = 0;
			result.push(...opencl.gpus.splice(0));
			return null;
		}
	}
	// FF_GPU_DETECTION_METHOD_EGL_EXT: FF_HAVE_EGL_EXT is 0, so nothing is tried
	if (options.detectionMethod <= FFGPUDetectionMethod.OPENGL) {
		const error = await detectByOpenGL(ff, result);
		if (error === null) return null;
	}
	return 'GPU detection failed';
}

export function ffGPUDetectTypeByVendorAndName(gpu: FFGPUResult): boolean {
	if (gpu.type !== FFGPUType.UNKNOWN) return true;
	if (gpu.vendorStatic === FF_GPU_VENDOR_NAME_NVIDIA) {
		if (ffStrbufStartsWithIgnCaseS(gpu.name, 'GeForce') || ffStrbufStartsWithIgnCaseS(gpu.name, 'Quadro') || ffStrbufStartsWithIgnCaseS(gpu.name, 'Tesla')) gpu.type = FFGPUType.DISCRETE;
	} else if (gpu.vendorStatic === FF_GPU_VENDOR_NAME_MTHREADS) {
		if (ffStrbufStartsWithIgnCaseS(gpu.name, 'MTT ')) gpu.type = FFGPUType.DISCRETE;
	} else if (gpu.vendorStatic === FF_GPU_VENDOR_NAME_INTEL) {
		// 0000:00:02.0 is reserved for Intel integrated graphics
		gpu.type = gpu.deviceId === ffGPUPciAddr2Id(0, 0, 2, 0) ? FFGPUType.INTEGRATED : FFGPUType.DISCRETE;
	} else if (gpu.vendorStatic === FF_GPU_VENDOR_NAME_VMWARE || gpu.vendorStatic === FF_GPU_VENDOR_NAME_PARALLELS) {
		gpu.type = FFGPUType.INTEGRATED;
	}
	return gpu.type !== FFGPUType.UNKNOWN;
}
