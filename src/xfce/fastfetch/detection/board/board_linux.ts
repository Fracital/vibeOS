// fastfetch 2.71.0 src/detection/board/board.h and board_linux.c.
// ffGetSmbiosValue comes from the inlined smbios helper in detection/host.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufFirstIndexC, ffStrbufSetS, ffStrbufSubstrBefore, ffStrbufTrimRight, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { ffReadFileBuffer } from '../../common/impl/io_unix';
import { ffGetSmbiosValue } from '../host/host_linux';

export interface FFBoardResult { name: FFstrbuf; vendor: FFstrbuf; version: FFstrbuf; serial: FFstrbuf }

export async function ffDetectBoard(ff: FF, board: FFBoardResult): Promise<string | null> {
	if (await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/board_name', '/sys/class/dmi/id/board_name', board.name)) {
		await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/board_serial', '/sys/class/dmi/id/board_serial', board.serial);
		await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/board_vendor', '/sys/class/dmi/id/board_vendor', board.vendor);
		await ffGetSmbiosValue(ff, '/sys/devices/virtual/dmi/id/board_version', '/sys/class/dmi/id/board_version', board.version);
	} else if (await ffReadFileBuffer(ff, '/sys/firmware/devicetree/base/smbios/smbios/baseboard/product', board.name)) {
		ffStrbufTrimRight(board.name, '\0');
		if (await ffReadFileBuffer(ff, '/sys/firmware/devicetree/base/smbios/smbios/baseboard/manufacturer', board.vendor)) ffStrbufTrimRight(board.vendor, '\0');
	} else if (await ffReadFileBuffer(ff, '/sys/firmware/devicetree/base/board', board.name)) {
		ffStrbufTrimRightSpace(board.name);
	} else if (await ffReadFileBuffer(ff, '/sys/firmware/devicetree/base/compatible', board.vendor)) {
		const comma = ffStrbufFirstIndexC(board.vendor, ',');
		if (comma < board.vendor.length) {
			ffStrbufSetS(board.name, board.vendor.chars.slice(comma + 1));
			ffStrbufTrimRightSpace(board.name);
			ffStrbufSubstrBefore(board.vendor, comma);
		}
	}
	return null;
}
