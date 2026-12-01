// fastfetch 2.71.0 src/detection/bootmgr/bootmgr_linux.c
import type { FF } from '../../common/ff';
import { ffReadFileData } from '../../common/impl/io_unix';
import { binaryToBytes, sprintf } from '../../common/libc';
import { ffEfiFillLoadOption, type FFBootmgrResult } from './bootmgr';

const FF_EFIVARS_PATH_PREFIX = '/sys/firmware/efi/efivars/';
const FF_EFI_GLOBAL_GUID = '8be4df61-93ca-11d2-aa0d-00e098032b8c';

export async function ffDetectBootmgr(ff: FF, result: FFBootmgrResult): Promise<string | null> {
	const bootCurrent = await ffReadFileData(ff, FF_EFIVARS_PATH_PREFIX + 'BootCurrent-' + FF_EFI_GLOBAL_GUID, 2048);
	if (bootCurrent === null || bootCurrent.length !== 6) return 'Failed to read efivar: BootCurrent';
	const bc = binaryToBytes(bootCurrent);
	result.order = bc[4] | (bc[5] << 8);
	const bootPath = sprintf(FF_EFIVARS_PATH_PREFIX + 'Boot%04X-' + FF_EFI_GLOBAL_GUID, result.order);
	const bootData = await ffReadFileData(ff, bootPath, 2048);
	// FFEfiLoadOption is 6 bytes; 5 + sizeof + the 4 byte efivar attribute prefix
	if (bootData === null || bootData.length < 5 + 6 || bootData.length === 2048) return 'Failed to read efivar: Boot####';
	const bytes = binaryToBytes(bootData);
	ffEfiFillLoadOption(bytes, 4, result);
	const secureBoot = await ffReadFileData(ff, FF_EFIVARS_PATH_PREFIX + 'SecureBoot-' + FF_EFI_GLOBAL_GUID, 2048);
	if (secureBoot !== null && secureBoot.length >= 5) result.secureBoot = binaryToBytes(secureBoot)[4] === 1;
	return null;
}
