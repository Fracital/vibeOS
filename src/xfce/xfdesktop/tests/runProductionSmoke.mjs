// Run the existing project smoke unchanged against the real native desktop
// candidate, with private loopback server and browser debug port.
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer as createTcpServer } from 'node:net';

const root = resolve(process.argv[2] ?? 'dist');
const script = resolve(process.argv[3] ?? 'tooling/smoke-gtk-wm.mjs');
const browser = process.argv[4] ?? 'chromium';
const mime = {
	'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
	'.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
	'.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
	'.ttf': 'font/ttf', '.otf': 'font/otf',
};
const server = createServer(async (request, response) => {
	try {
		const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
		let file = resolve(root, '.' + pathname);
		if (file !== root && !file.startsWith(root + sep)) throw Error('outside dist');
		if ((await stat(file)).isDirectory()) file = resolve(file, 'index.html');
		const { size } = await stat(file);
		response.writeHead(200, {
			'Content-Type': mime[extname(file)] ?? 'application/octet-stream',
			'Content-Length': size, 'Cross-Origin-Opener-Policy': 'same-origin',
			'Cross-Origin-Embedder-Policy': 'require-corp',
			'Cross-Origin-Resource-Policy': 'same-origin',
			'Cache-Control': 'no-store',
		});
		createReadStream(file).pipe(response);
	} catch {
		response.writeHead(404);
		response.end('not found');
	}
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const reservation = createTcpServer();
await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
const debugPort = String(reservation.address().port);
await new Promise(resolve => reservation.close(resolve));
if (['9357','4321'].includes(debugPort)) throw Error('reserved debug port');
const origin = 'http://127.0.0.1:' + server.address().port + '/?native-xfdesktop=1';
console.log('Real native smoke:', script, browser, origin, 'private debug port', debugPort);
// The official Firefox helper performs an X11 click and asserts real content
// focus. Never borrow the interactive developer's DISPLAY.
const headed = browser === 'firefox';
const child = spawn(headed ? 'xvfb-run' : process.execPath, headed ? ['-a', '-s', '-screen 0 1600x1000x24', process.execPath, script] : [script], { stdio: 'inherit', env: {
	...process.env, VIBEOS_TEST_URL: origin, VIBEOS_WM_CDP_PORT: debugPort,
	VIBEOS_CDP_PORT: debugPort, VIBEOS_WM_BROWSER: browser,
	VIBEOS_FIREFOX_HEADED: headed ? '1' : '0',
}});
const timeout = setTimeout(() => child.kill('SIGTERM'), 240_000);
try {
	const status = await new Promise((resolve, reject) => {
		child.once('error', reject);
		child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
	});
	process.exitCode = status;
} finally {
	clearTimeout(timeout);
	await new Promise(resolve => server.close(resolve));
}
