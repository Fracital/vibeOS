// src/dos/ne2000.ts Ne2000Nic for dev_trace.mjs.
import path from 'node:path';

export default async ({ repo, mem }) => {
	const { Ne2000Nic } = await import(path.join(repo, 'src/dos/ne2000.ts'));
	let tx = [];
	let wakes = 0;
	let freed = 0;
	const dev = new Ne2000Nic({ onTxFrame: (f) => tx.push(Array.from(f)), onRxIrq: () => wakes++ });
	dev.onRxRingFreed = () => freed++;
	dev.attachToMemory(mem);
	const call = (op) => {
		switch (op.fn) {
			case 'receive':
				return dev.receiveFrame(Uint8Array.from(op.frame), Boolean(op.defer));
			case 'flush':
				dev.flushRxIrq();
				return null;
			case 'tx': {
				const out = tx;
				tx = [];
				return out;
			}
			case 'counters':
				return [wakes, freed];
			case 'relocate':
				dev.relocatePciBase(mem, op.base);
				return dev.pciIoBase;
			case 'roundtrip':
				{
					// importState reads sram with subarray, so it gets a Uint8Array back
					const st = dev.exportState();
					dev.importState({ ...st, sram: new Uint8Array(st.sram) }, mem);
				}
				return null;
			case 'reset':
				dev.reset();
				return null;
		}
		throw new Error(`ne2000: unknown call ${op.fn}`);
	};
	return { dev, call };
};
