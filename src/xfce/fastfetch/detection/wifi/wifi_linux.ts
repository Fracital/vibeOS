// fastfetch 2.71.0 src/detection/wifi/wifi.h and wifi_linux.c. Detection
// starts with if_nameindex (), which the Guest lacks; the per-interface work
// after it needs nl80211 netlink sockets and SIOCGIW* ioctls, which it lacks
// too. ffDetectWifi stops with a PENDING error at the first call.
import type { FF } from '../../common/ff';
import type { FFstrbuf } from '../../common/FFstrbuf';

export interface FFWifiInterface { description: FFstrbuf; status: FFstrbuf }
export interface FFWifiConnection {
	status: FFstrbuf; ssid: FFstrbuf; bssid: FFstrbuf; protocol: FFstrbuf; security: FFstrbuf;
	signalQuality: number; rxRate: number; txRate: number; channel: number; channelWidth: number; frequency: number;
}
export interface FFWifiResult { inf: FFWifiInterface; conn: FFWifiConnection }

export function ffDetectWifi(ff: FF, _result: FFWifiResult[]): Promise<string | null> {
	// musl's if_nameindex () enumerates links over netlink and returns NULL
	// when the socket cannot be opened
	if (!ff.guest.netlinkSocket()) return Promise.resolve('if_nameindex() failed');
	throw Error('PENDING Guest gap: if_nameindex in ffDetectWifi');
}
