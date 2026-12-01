// fastfetch 2.71.0 src/detection/vulkan/vulkan.h and vulkan.c: ENABLE_VULKAN
// is OFF in the wasm build, so FF_HAVE_VULKAN is undefined. The result is a
// function-local static, shared by GPU and Vulkan within one process.
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import type { FFGPUResult } from '../gpu/gpu';

export interface FFVulkanResult {
	driver: FFstrbuf;
	apiVersion: FFstrbuf;
	conformanceVersion: FFstrbuf;
	instanceVersion: FFstrbuf;
	gpus: FFGPUResult[];
	error: string | null;
}

export function ffDetectVulkan(ff: FF): FFVulkanResult {
	return ff.once('vulkan.result', () => {
		const result: FFVulkanResult = { driver: new FFstrbuf(), apiVersion: new FFstrbuf(), conformanceVersion: new FFstrbuf(), instanceVersion: new FFstrbuf(), gpus: [], error: null };
		result.error = 'fastfetch was compiled without vulkan support';
		return result;
	});
}
