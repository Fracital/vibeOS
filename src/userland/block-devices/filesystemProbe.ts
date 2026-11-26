// Translated libblkid superblock probes. Absence means no supported signature
// matched, not proof that an image has no filesystem.
import type { BlockDevice } from './blockRegistry';
import { probe_ext, type ProbeTags } from './libblkid/superblocks/ext';

import { probe_exfat } from './libblkid/superblocks/exfat';
import { probe_vfat } from './libblkid/superblocks/vfat';

export type { ProbeTags };
export const probeFilesystem = async (device: BlockDevice, low = true): Promise<ProbeTags | null> =>
	await probe_ext(device, low) ?? await probe_exfat(device, low) ?? await probe_vfat(device, low);
