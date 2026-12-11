// src/dos/usbTablet.ts UsbHidTablet (UHCI with HID tablet and boot keyboard) for dev_trace.mjs.
import path from 'node:path';

export default async ({ repo, mem }) => {
	const { UsbHidTablet } = await import(path.join(repo, 'src/dos/usbTablet.ts'));
	const dev = new UsbHidTablet();
	dev.attachToMemory(mem);
	const call = (op) => {
		switch (op.fn) {
			case 'move':
				dev.setAbsolutePosition(op.x, op.y, op.w, op.h, op.buttons ?? 0, op.wheel ?? 0);
				return null;
			case 'key':
				dev.injectUsbKeyScancode(op.sc, Boolean(op.ext));
				return null;
			case 'frame':
				dev.processFrame();
				return null;
			case 'relocate':
				dev.relocateIoBase(mem, op.base);
				return dev.ioBase;
			case 'keyboard':
				dev.setKeyboardEnabled(Boolean(op.on));
				return null;
			case 'import':
				dev.importState(op.state, mem);
				return null;
			case 'roundtrip':
				dev.importState(JSON.parse(JSON.stringify(dev.exportState(), (k, v) => (ArrayBuffer.isView(v) ? Array.from(v) : v))), mem);
				return null;
			case 'info':
				return [
					dev.isRunning(), dev.isActive(), dev.isConfigured(), dev.isKeyboardActive(), dev.isKeyboardEnabled(),
					dev.getDeviceAddress(), dev.getKeyboardDeviceAddress(), dev.getKeyboardLeds(),
					Array.from(dev.getReportBytes()), Array.from(dev.getKeyboardReportBytes()),
				];
		}
		throw new Error(`usbtablet: unknown call ${op.fn}`);
	};
	return { dev, call };
};
