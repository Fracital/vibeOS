// fastfetch 2.71.0 src/detection/gpu/gpu_pci.c. The wasm build embeds neither
// pci.ids nor amdgpu.ids (ENABLE_EMBEDDED_PCIIDS and ENABLE_EMBEDDED_AMDGPUIDS
// are OFF) and sets no custom path, so both come from the files: pci.ids
// under FASTFETCH_TARGET_DIR_USR ("/usr"), amdgpu.ids from the data dirs.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufSetNS, ffStrbufSetStatic } from '../../common/FFstrbuf';
import { ffReadFileBuffer } from '../../common/impl/io_unix';
import { ffParsePropFileListValues } from '../../common/impl/properties';
import { sprintf } from '../../common/libc';
import type { FFGPUResult } from './gpu';

// the function-local static: loaded once per process
async function loadPciIds(ff: FF): Promise<FFstrbuf> {
	return await ff.onceAsync('gpu_pci.pciids', async () => {
		const pciids = new FFstrbuf();
		await ffReadFileBuffer(ff, '/usr/share/hwdata/pci.ids', pciids);
		if (pciids.length === 0) {
			await ffReadFileBuffer(ff, '/usr/share/misc/pci.ids', pciids); // debian?
			if (pciids.length === 0) await ffReadFileBuffer(ff, '/usr/local/share/hwdata/pci.ids', pciids);
		}
		return pciids;
	});
}

export function ffGPUParsePciIdsFile(content: FFstrbuf, subclass: number, vendor: number, device: number, gpu: FFGPUResult): void {
	if (content.length) {
		const s = content.chars;
		const fileEnd = s.length;
		const needle = sprintf('\n%04x  ', vendor & 0xffff);
		let start = s.indexOf(needle);
		if (start >= 0) {
			start += needle.length;
			let vendorEnd = s.indexOf('\n', start);
			if (vendorEnd < 0) vendorEnd = fileEnd;
			if (!gpu.vendor.length) { ffStrbufSetNS(gpu.vendor, vendorEnd - start, s.slice(start)); gpu.vendorStatic = null; }

			// device lines `\tXXXX  name` are sorted inside a vendor block: stop
			// at the next vendor line or right after the first greater id
			const deviceId = sprintf('%04x', device & 0xffff);
			for (let p = vendorEnd < fileEnd ? vendorEnd + 1 : fileEnd; p < fileEnd && (s[p] === '\t' || s[p] === '#');) {
				if (s[p] === '\t' && fileEnd - p >= 7) {
					const cand = s.slice(p + 1, p + 5);
					const order = cand < deviceId ? -1 : cand > deviceId ? 1 : 0;
					if (order > 0) break;
					if (order === 0 && s[p + 5] === ' ' && s[p + 6] === ' ') {
						start = p + 7;
						let end = s.indexOf('\n', start);
						if (end < 0) end = fileEnd;
						const closingBracket = end - 1;
						if (s[closingBracket] === ']') {
							// memrchr (start, '[', closingBracket - start)
							const openingBracket = closingBracket > start ? s.lastIndexOf('[', closingBracket - 1) : -1;
							if (openingBracket >= start) ffStrbufSetNS(gpu.name, closingBracket - (openingBracket + 1), s.slice(openingBracket + 1));
						}
						if (!gpu.name.length) ffStrbufSetNS(gpu.name, end - start, s.slice(start));
						break;
					}
				}
				const nl = s.indexOf('\n', p);
				if (nl < 0) break;
				p = nl + 1;
			}
		}
	}

	if (!gpu.name.length) {
		let subclassStr: string;
		switch (subclass) {
			case 0: subclassStr = ' (VGA compatible)'; break;
			case 1: subclassStr = ' (XGA compatible)'; break;
			case 2: subclassStr = ' (3D)'; break;
			default: subclassStr = ''; break;
		}
		gpu.name.chars = sprintf('%s Device %04X%s', gpu.vendor.length ? gpu.vendor.chars : 'Unknown', device & 0xffff, subclassStr);
	}
}

export async function ffGPUFillVendorAndName(ff: FF, subclass: number, vendor: number, device: number, gpu: FFGPUResult): Promise<void> {
	if (vendor === 0x1234 && device === 0x1111 && subclass === 0) { // Not exist in pci.ids
		ffStrbufSetStatic(gpu.name, 'Virtual Video Controller');
		return;
	}
	ffGPUParsePciIdsFile(await loadPciIds(ff), subclass, vendor, device, gpu);
}

async function parseAmdGpuIdsFile(ff: FF, deviceId: number, revision: number, gpu: FFGPUResult): Promise<void> {
	const query = sprintf('%04X,\t%02X,', deviceId & 0xffff, revision & 0xff);
	await ffParsePropFileListValues(ff, ff.instance.state.platform.dataDirs, 'libdrm/amdgpu.ids', [{ start: query, buffer: gpu.name }]);
}

export async function ffGPUQueryAmdGpuName(ff: FF, deviceId: number, revisionId: number, gpu: FFGPUResult): Promise<void> {
	await parseAmdGpuIdsFile(ff, deviceId, revisionId, gpu);
}
