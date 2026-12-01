// fastfetch 2.71.0 src/detection/zpool/zpool.h and zpool.c: ENABLE_LIBZFS is
// OFF in the wasm build, so FF_HAVE_LIBZFS is 0 (#else branch).
import type { FF } from '../../common/ff';
import type { FFstrbuf } from '../../common/FFstrbuf';

export interface FFZpoolResult { name: FFstrbuf; state: FFstrbuf; guid: bigint; used: bigint; total: bigint; allocated: bigint; fragmentation: number; readOnly: boolean }

export function ffDetectZpool(_ff: FF, _result: FFZpoolResult[]): Promise<string | null> {
	return Promise.resolve('fastfetch was compiled without libzfs support');
}
