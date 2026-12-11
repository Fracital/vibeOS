// src/dos/ahci.ts AhciController for dev_trace.mjs. scenario.drive is
// { sectors, mul, add, shift, readOnly } or absent; byte i of the disk is pattern(drive, i).
import path from 'node:path';
import { fnv, pattern } from './util.mjs';


export default async ({ repo, mem, scenario }) => {
	const { AhciController } = await import(path.join(repo, 'src/dos/ahci.ts'));
	const { MemoryIdeBlockDevice } = await import(path.join(repo, 'src/dos/ide.ts'));
	const dev = new AhciController(scenario.mmioBase ?? 0xFEBF0000, scenario.irq ?? 11);
	dev.attachToMemory(mem);
	const d = scenario.drive;
	if (d) {
		const img = new Uint8Array(d.sectors * 512);
		for (let i = 0; i < img.length; i++) img[i] = pattern(d, i);
		dev.attachDrive(new MemoryIdeBlockDevice(img, !!d.readOnly));
	} else {
		dev.attachDrive(null);
	}
	const call = (op) => {
		switch (op.fn) {
			case 'readback':
				return fnv(dev.device.readSectors(op.lba, op.count));
			case 'relocate':
				dev.relocateMmio(mem, op.base);
				return dev.mmioBase;
			case 'reset':
				dev.reset();
				return null;
			case 'reimport':
				dev.importState(dev.exportState(), mem);
				return null;
			case 'importNull':
				dev.importState(null, mem);
				return null;
		}
		throw new Error(`ahci: unknown call ${op.fn}`);
	};
	return { dev, call };
};
