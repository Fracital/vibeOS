// fastfetch 2.71.0 src/detection/bluetooth/bluetooth.h and bluetooth_linux.c.
// FF_HAVE_DBUS is 0 in the wasm build, so the whole DBus path is compiled out
// (#else) and detection returns the "compiled without DBus" error.
import type { FF } from '../../common/ff';
import type { FFstrbuf } from '../../common/FFstrbuf';
import type { FFBluetoothOptions } from '../../modules/bluetooth/bluetooth';

export interface FFBluetoothResult {
	name: FFstrbuf; address: FFstrbuf; type: FFstrbuf; deviceType: number; battery: number; signalQuality: number; connected: boolean;
}

export function ffDetectBluetooth(_ff: FF, _options: FFBluetoothOptions, _devices: FFBluetoothResult[]): Promise<string | null> {
	return Promise.resolve('Fastfetch was compiled without DBus support');
}
