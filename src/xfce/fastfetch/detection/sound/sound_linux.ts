// fastfetch 2.71.0 src/detection/sound/sound.h and sound_linux.c. The build
// has no <sound/asound.h> on its include path (the object has no ALSA
// strings), so FF_SOUND_ALSA is off and detection is the PulseAudio native
// protocol only. Picking the socket path is translated; connecting needs
// socket (AF_UNIX or TCP) and connect, which the Guest lacks, so detection
// stops with a PENDING error there. The handshake and sink list that follow
// run over that socket.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufClear, ffStrbufSetF } from '../../common/FFstrbuf';
import { ffStrSet, ffStrStartsWith } from '../../common/strutil';
import type { FFSoundOptions } from '../../modules/sound/option';

export const FF_SOUND_VOLUME_UNKNOWN = 255;
export interface FFSoundDevice { identifier: FFstrbuf; name: FFstrbuf; platformApi: FFstrbuf; volume: number; type: number }

const FF_SOUND_PA_SOCKET_NAME = 'native';

// connect () of an AF_UNIX socket to a path with no listening socket fails;
// the session kernel's unix sockets are D-Bus and ICE only, so a path that
// exists stops the port instead of guessing what listens there
async function connectUnixSocket(ff: FF, path: string): Promise<number> {
	// sizeof (sockaddr_un.sun_path) is 108
	if (path.length >= 108) return -1;
	if (await ff.guest.stat(path) === null) return -1;
	throw Error('PENDING Guest gap: socket (AF_UNIX) + connect to an existing ' + path + ' in connectUnixSocket (sound_linux.c)');
}
function connectTcpSocket(_address: string, _family: string): number {
	throw Error('PENDING Guest gap: getaddrinfo + socket + connect in connectTcpSocket (sound_linux.c)');
}
async function connectServer(ff: FF, server: string, defaultSocketPath: FFstrbuf): Promise<number> {
	if (ffStrStartsWith(server, 'unix:')) {
		const path = server.slice('unix:'.length);
		return ffStrSet(path) ? connectUnixSocket(ff, path) : connectUnixSocket(ff, defaultSocketPath.chars);
	}
	if (ffStrStartsWith(server, 'tcp4:')) return connectTcpSocket(server.slice('tcp4:'.length), 'AF_INET');
	if (ffStrStartsWith(server, 'tcp6:')) return connectTcpSocket(server.slice('tcp6:'.length), 'AF_INET6');
	if (ffStrStartsWith(server, 'tcp:')) return connectTcpSocket(server.slice('tcp:'.length), 'AF_UNSPEC');
	return connectUnixSocket(ff, server);
}

// $PULSE_RUNTIME_PATH as is, else $XDG_RUNTIME_DIR/pulse, else ~/.pulse; the
// socket is always "native"
function getDefaultSocketPath(ff: FF, path: FFstrbuf): void {
	const runtimePath = ff.guest.env.PULSE_RUNTIME_PATH;
	if (ffStrSet(runtimePath)) { ffStrbufSetF(path, '%s/%s', runtimePath, FF_SOUND_PA_SOCKET_NAME); return; }
	const xdgRuntimeDir = ff.guest.env.XDG_RUNTIME_DIR;
	if (ffStrSet(xdgRuntimeDir)) { ffStrbufSetF(path, '%s/pulse/%s', xdgRuntimeDir, FF_SOUND_PA_SOCKET_NAME); return; }
	const home = ff.guest.env.HOME;
	if (ffStrSet(home)) { ffStrbufSetF(path, '%s/.pulse/%s', home, FF_SOUND_PA_SOCKET_NAME); return; }
	ffStrbufClear(path);
}

async function detectPulseAudio(ff: FF, _options: FFSoundOptions, _devices: FFSoundDevice[]): Promise<string | null> {
	const defaultSocketPath = new FFstrbuf();
	getDefaultSocketPath(ff, defaultSocketPath);
	let fd = -1;
	const serverList = ff.guest.env.PULSE_SERVER;
	if (ffStrSet(serverList)) {
		// several whitespace separated candidates: the first that accepts wins, like libpulse
		const s = serverList!;
		let cursor = 0;
		while (cursor < s.length && fd < 0) {
			while (s[cursor] === ' ' || s[cursor] === '\t') cursor++;
			let end = cursor;
			while (end < s.length && s[end] !== ' ' && s[end] !== '\t') end++;
			if (end === cursor) break;
			fd = await connectServer(ff, s.slice(cursor, end), defaultSocketPath);
			cursor = end;
		}
	} else if (defaultSocketPath.length > 0) fd = await connectUnixSocket(ff, defaultSocketPath.chars);

	if (fd < 0) return 'Failed to connect to the pulseaudio server';
	throw Error('PENDING Guest gap: send / recv on the pulseaudio socket in handshake and fetchSinkList');
}

export async function ffDetectSound(ff: FF, options: FFSoundOptions, devices: FFSoundDevice[]): Promise<string | null> {
	return await detectPulseAudio(ff, options, devices);
}
