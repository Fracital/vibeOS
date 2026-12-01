// fastfetch 2.71.0 src/detection/gpu/gpu_drm.c (compiled: the build's uapi
// tree has <drm/drm.h>) and the dispatch of gpu_driver_specific.h. The DRM
// queries are ioctls on /dev/dri/* and the NVIDIA / Moore Threads queries
// dlopen libnvidia-ml.so / libmtml.so; the Guest has neither ioctl nor
// dlopen, so those paths stop with a PENDING error instead of guessing what
// the wasm libc answers. They are reached only for AMD, Intel, nouveau,
// NVIDIA or Moore Threads PCI GPUs with `temp` or `driverSpecific` set.
import type { FF } from '../../common/ff';
import type { FFGPUOptions } from '../../modules/gpu/option';
import { FF_GPU_VENDOR_NAME_MTHREADS, FF_GPU_VENDOR_NAME_NVIDIA, type FFGPUResult } from './gpu';

export interface FFGpuDriverPciBusId { domain: number; bus: number; device: number; func: number }

const gap = (what: string): never => { throw Error('PENDING Guest gap: ' + what); };

export function ffDrmDetectRadeon(_options: FFGPUOptions, _gpu: FFGPUResult, _renderPath: string): string | null { return gap('open + ioctl (DRM_IOCTL_RADEON_INFO) in ffDrmDetectRadeon'); }
export function ffDrmDetectAmdgpu(_options: FFGPUOptions, _gpu: FFGPUResult, _renderPath: string): string | null { return gap('open + ioctl (DRM_IOCTL_AMDGPU_INFO) in ffDrmDetectAmdgpu'); }
export function ffDrmDetectI915(_gpu: FFGPUResult): string | null { return gap('open + ioctl (DRM_IOCTL_I915_QUERY) in drmDetectIntelSpecific'); }
export function ffDrmDetectXe(_gpu: FFGPUResult): string | null { return gap('open + ioctl (DRM_IOCTL_XE_DEVICE_QUERY) in drmDetectIntelSpecific'); }
export function ffDrmDetectNouveau(_gpu: FFGPUResult): string | null { return gap('open + ioctl (DRM_IOCTL_NOUVEAU_GETPARAM) in drmDetectNouveauSpecific'); }

export function ffGPUDetectDriverSpecific(_ff: FF, options: FFGPUOptions, gpu: FFGPUResult, _pciBusId: FFGpuDriverPciBusId): string | null {
	// getDriverSpecificDetectionFn: NVIDIA and Moore Threads only off Windows
	const vendor = gpu.vendorStatic;
	if ((vendor === FF_GPU_VENDOR_NAME_NVIDIA || vendor === FF_GPU_VENDOR_NAME_MTHREADS) && (options.temp || options.driverSpecific)) {
		return gap(vendor === FF_GPU_VENDOR_NAME_NVIDIA ? 'dlopen (libnvidia-ml.so) in ffDetectNvidiaGpuInfo' : 'dlopen (libmtml.so) in ffDetectMthreadsGpuInfo');
	}
	return 'No driver-specific detection function found for the GPU vendor';
}
