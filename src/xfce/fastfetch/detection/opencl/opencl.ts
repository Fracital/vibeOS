// fastfetch 2.71.0 src/detection/opencl/opencl.h and opencl.c: ENABLE_OPENCL
// is OFF in the wasm build, so FF_HAVE_OPENCL is undefined. The result is a
// function-local static, shared by GPU and OpenCL within one process.
import type { FF } from '../../common/ff';
import { FFstrbuf } from '../../common/FFstrbuf';
import type { FFGPUResult } from '../gpu/gpu';

export interface FFOpenCLResult {
	version: FFstrbuf;
	name: FFstrbuf;
	vendor: FFstrbuf;
	gpus: FFGPUResult[];
	error: string | null;
}

export function ffDetectOpenCL(ff: FF): FFOpenCLResult {
	return ff.once('opencl.result', () => {
		const result: FFOpenCLResult = { version: new FFstrbuf(), name: new FFstrbuf(), vendor: new FFstrbuf(), gpus: [], error: null };
		result.error = 'fastfetch was compiled without OpenCL support';
		return result;
	});
}
