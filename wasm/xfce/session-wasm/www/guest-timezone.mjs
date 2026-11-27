// The frozen native XFCE panel uses UTC, even when the browser's local
// zone is different. Keep that oracle and make it the guest system zone.
// The host/browser clock (and the lite desktop) remain browser-local.
export const GUEST_TIME_ZONE = 'UTC';

// A valid TZif v1 file: no transitions or leap seconds, one standard type
// with UTC offset zero and the abbreviation "UTC". Generated from the
// format rather than the build host's /etc/localtime.
export function guestLocaltimeBytes() {
	const bytes = new Uint8Array(54);
	bytes.set([84, 90, 105, 102]); // TZif
	const view = new DataView(bytes.buffer);
	view.setUint32(36, 1); // typecnt
	view.setUint32(40, 4); // charcnt
	bytes.set([85, 84, 67, 0], 50);
	return bytes;
}

// One read-only file in the shared packed root. Preserve every existing
// data offset; replace a previous localtime file or symlink if present.
export function packGuestLocaltime(index, data) {
	const path = '/etc/localtime';
	const localtime = guestLocaltimeBytes();
	const buffer = new SharedArrayBuffer(data.byteLength + localtime.byteLength);
	const bytes = new Uint8Array(buffer);
	bytes.set(new Uint8Array(data));
	bytes.set(localtime, data.byteLength);
	const files = index.files.filter(([p])=>p!==path);
	files.push([path, 0o100444, data.byteLength, buffer.byteLength]);
	return {
		buffer,
		index: { ...index, size: buffer.byteLength, files, links: index.links.filter(([p])=>p!==path) },
		byPath: new Map(files.map(f=>[f[0], f]))
	};
}
