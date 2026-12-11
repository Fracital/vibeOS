// src/dos/serialMouse.ts SerialMouse (COM1, IRQ 4) for dev_trace.mjs.
import path from 'node:path';

export default async ({ repo, mem }) => {
	const { SerialMouse } = await import(path.join(repo, 'src/dos/serialMouse.ts'));
	const dev = new SerialMouse();
	dev.attachToMemory(mem);
	const call = (o) => {
		switch (o.fn) {
			// attachToMemory already wrote the BDA when the device was built; the Rust side
			// does it on this op, so both RAMs agree from here on
			case 'attach_bda':
				return null;
			case 'move':
				dev.onPointerMove(o.dx, o.dy, o.buttons, o.maxStep);
				return null;
			case 'info':
				return [dev.isListening(), dev.hasPendingPacket(), dev.getInitEpoch()];
			case 'reset':
				dev.reset();
				return null;
			case 'import':
				dev.importState(o.state);
				return null;
		}
		throw new Error(`serialmouse: unknown call ${o.fn}`);
	};
	return { dev, call };
};
