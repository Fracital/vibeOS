// src/dos/ide.ts IdeController for dev_trace.mjs. scenario.drives lists up to two drives,
// each { sectors, mul, add, shift, readOnly, copyOnWrite, model } or null; drive byte i is
// pattern(drive, i), the same generator the Rust side uses.
import path from 'node:path';
import { fnv, pattern } from './util.mjs';


export default async ({ repo, mem, scenario }) => {
	const { IdeController } = await import(path.join(repo, 'src/dos/ide.ts'));
	const dev = new IdeController();
	dev.attachToMemory(mem);
	(scenario.drives ?? []).forEach((d, slot) => {
		if (!d) return;
		const img = new Uint8Array(d.sectors * 512);
		for (let i = 0; i < img.length; i++) img[i] = pattern(d, i);
		const opts = { readOnly: !!d.readOnly, copyOnWrite: !!d.copyOnWrite };
		if (d.model) opts.model = d.model;
		dev.attachDrive(slot, img, opts);
	});
	const call = (op) => {
		switch (op.fn) {
			case 'readback': {
				// private in TS only; the runtime method is reachable
				const drive = dev.drives[op.slot];
				const buf = new Uint8Array(op.count * 512);
				dev.readDriveSectors(drive, op.lba, op.count, buf);
				return fnv(buf);
			}
			case 'pending':
				return [dev.isIrqPending(), dev.getCowSectorCount(0), dev.getCowSectorCount(1)];
			case 'reimport':
				dev.importState(dev.exportState());
				return null;
			case 'detach':
				dev.detachDrive(op.slot);
				return null;
		}
		throw new Error(`ide: unknown call ${op.fn}`);
	};
	return { dev, call };
};
