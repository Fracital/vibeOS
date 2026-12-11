// src/dos/serialMouse.ts InPortMouse (0x23C, IRQ 5) for dev_trace.mjs. The TS clears
// picMaster.irr bits directly when a driver drops the IRQ line; the stub logs that as a
// 'lower' event, the event the Rust port emits for the same write.
import path from 'node:path';

export default async ({ repo, mem }) => {
	const { InPortMouse } = await import(path.join(repo, 'src/dos/serialMouse.ts'));
	// irr reads as all set, so `irr &= ~(1 << irq)` writes exactly the one cleared bit
	mem.picMaster = { isr: 0 };
	Object.defineProperty(mem.picMaster, 'irr', {
		get: () => 0xFF,
		set: (v) => {
			for (let i = 0; i < 8; i++) if ((v & (1 << i)) === 0) mem.irq.push(['lower', i]);
		},
	});
	const dev = new InPortMouse();
	dev.attachToMemory(mem);
	const call = (o) => {
		switch (o.fn) {
			case 'move':
				dev.onPointerMove(o.dx, o.dy, o.buttons);
				return null;
			case 'tick':
				mem.picMaster.isr = o.isr;
				dev.tick();
				return null;
			case 'info':
				return dev.isListening();
			case 'reset':
				dev.reset();
				return null;
		}
		throw new Error(`inportmouse: unknown call ${o.fn}`);
	};
	return { dev, call };
};
