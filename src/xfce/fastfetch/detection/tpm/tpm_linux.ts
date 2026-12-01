// fastfetch 2.71.0 src/detection/tpm/tpm.h and tpm_linux.c
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufEqualS, ffStrbufSetStatic, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffPathExists, ffReadFileBuffer, FF_PATHTYPE_DIRECTORY } from '../../common/impl/io_unix';

export interface FFTPMResult { version: FFstrbuf; description: FFstrbuf }

export async function ffDetectTPM(ff: FF, result: FFTPMResult): Promise<string | null> {
	if (!(await ffPathExists(ff, '/sys/class/tpm/tpm0/', FF_PATHTYPE_DIRECTORY))) {
		if (!(await ffPathExists(ff, '/sys/class/tpm/', FF_PATHTYPE_DIRECTORY))) return 'TPM is not supported by kernel';
		return 'TPM device is not found';
	}
	if (await ffReadFileBuffer(ff, '/sys/class/tpm/tpm0/tpm_version_major', result.version)) {
		ffStrbufTrimRightSpace(result.version);
		if (ffStrbufEqualS(result.version, '2')) ffStrbufSetStatic(result.version, '2.0');
	}
	if (await ffReadFileBuffer(ff, '/sys/class/tpm/tpm0/device/description', result.description)) ffStrbufTrimRightSpace(result.description);
	return null;
}
