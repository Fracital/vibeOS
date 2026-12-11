// src/dos/hpet.ts HpetDevice for dev_trace.mjs. onIrq records ['gsi', n] in the interrupt
// log; scenario.readTick installs vibeDos's onReadMainCounter (tick 100 ns when enabled).
import path from 'node:path';

export default async ({ repo, mem, scenario }) => {
	const { HpetDevice, HPET_BASE, HPET_SIZE } = await import(path.join(repo, 'src/dos/hpet.ts'));
	const dev = new HpetDevice({ onIrq: (gsi) => mem.irq.push(['gsi', gsi]) });
	if (scenario.readTick) {
		dev.onReadMainCounter = () => {
			if (dev.isEnabled()) dev.tick(100);
		};
	}
	mem.registerMmio(HPET_BASE, HPET_SIZE, dev);
	const call = (op) => {
		switch (op.fn) {
			case 'tick':
				dev.tick(op.ns);
				return null;
			case 'read64':
				return dev.read64(op.offset);
			case 'write64':
				dev.write64(op.offset, BigInt('0x' + op.value));
				return null;
			case 'info':
				return [dev.isEnabled(), dev.isLegacyRoute(), dev.getInterruptStatus(), dev.getMainCounter().toString(16), dev.getTimerGsi(0), dev.getTimerGsi(1), dev.getTimerGsi(2)];
			case 'import':
				dev.importState(op.state);
				return null;
			case 'reset':
				dev.reset();
				return null;
		}
		throw new Error(`hpet: unknown call ${op.fn}`);
	};
	return { dev, call };
};
