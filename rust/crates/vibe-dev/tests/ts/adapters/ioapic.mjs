// src/dos/apic.ts IoApic for dev_trace.mjs; onDeliverVector calls come back from 'drain'.
import path from 'node:path';

export default async ({ repo, mem, scenario }) => {
	const { IoApic } = await import(path.join(repo, 'src/dos/apic.ts'));
	let delivered = [];
	const dev = new IoApic(scenario.ioApicId ?? 0, (vector, dest, destMode, deliveryMode, level) => delivered.push([vector, dest, destMode, deliveryMode, level]));
	dev.attachToMemory(mem);
	const call = (op) => {
		switch (op.fn) {
			case 'drain': {
				const out = delivered;
				delivered = [];
				return out;
			}
			case 'raise':
				dev.raiseIrq(op.gsi);
				return null;
			case 'lower':
				dev.lowerIrq(op.gsi);
				return null;
			case 'level':
				dev.setIrqLevel(op.gsi, op.high);
				return null;
			case 'eoi':
				dev.handleEoi(op.vector);
				return null;
			case 'import':
				dev.importState(op.state);
				return null;
			case 'reset':
				dev.reset();
				return null;
		}
		throw new Error(`ioapic: unknown call ${op.fn}`);
	};
	return { dev, call };
};
