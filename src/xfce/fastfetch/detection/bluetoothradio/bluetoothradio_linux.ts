// fastfetch 2.71.0 src/detection/bluetoothradio/bluetoothradio.h and
// bluetoothradio_linux.c. FF_HAVE_DBUS is 0, so the DBus path is compiled out
// (#else) and detection returns the "compiled without DBus" error.
// ffBluetoothRadioGetVendor (bluetoothradio.c) is only called from the
// compiled-out branch, so it is not translated.
import type { FF } from '../../common/ff';
import type { FFstrbuf } from '../../common/FFstrbuf';

export interface FFBluetoothRadioResult {
	name: FFstrbuf; address: FFstrbuf; vendor: FFstrbuf; lmpVersion: number; lmpSubversion: number; enabled: boolean; discoverable: boolean; connectable: boolean;
}

export function ffDetectBluetoothRadio(_ff: FF, _devices: FFBluetoothRadioResult[]): Promise<string | null> {
	return Promise.resolve('Fastfetch was compiled without DBus support');
}
