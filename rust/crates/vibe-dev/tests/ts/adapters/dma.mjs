// src/dos/dma.ts DualDmaController for dev_trace.mjs.
import path from 'node:path';

export default async ({ repo, mem }) => {
	const { DualDmaController } = await import(path.join(repo, 'src/dos/dma.ts'));
	const dev = new DualDmaController();
	dev.attachToMemory(mem);
	const call = (op) => {
		switch (op.fn) {
			case 'read':
				return Array.from(dev.readChannelBytes(op.ch, op.count, mem));
			case 'write':
				return dev.writeChannelBytes(op.ch, Uint8Array.from(op.data), mem);
			case 'info':
				return [dev.getPhysicalAddress(op.ch), dev.getRemainingBytes(op.ch), dev.isChannelMasked(op.ch), dev.isChannelAutoInit(op.ch), dev.isTerminalCount(op.ch)];
			case 'reset':
				dev.reset();
				return null;
		}
		throw new Error(`dma: unknown call ${op.fn}`);
	};
	return { dev, call };
};
