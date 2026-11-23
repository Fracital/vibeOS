// The live xfce4-session scenario for smoke-session-browser.mjs --only=session.
//
// 1. session.html starts broadwayd, the D-Bus bus and xfconfd on the page,
//    then xfce4-session in a worker. xfce4-session reads its channel from
//    xfconfd, listens for XSMP clients over the wasm ICE transport,
//    publishes its cookies with iceauth (a child process) and starts the
//    minimal session: one XSMP client in another worker.
// 2. The client registers and answers the initial SaveYourself.
// 3. xfce4-session-logout (another GTK process) asks for a logout over D-Bus;
//    xfce4-session shows its real logout dialog on the Broadway display.
// 4. The smoke clicks "Log Out" in that dialog: the client gets SaveYourself
//    (shutdown) and Die, closes, and xfce4-session exits.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// the dialog's Log Out button relative to the dialog, found in the
// screenshot of the dialog; the dialog itself is found in broadwayd's
// toplevel registry (GTK centers it on the monitor)
const logoutButton = { x: Number(process.env.XFCE_SESSION_LOGOUT_X ?? 65), y: Number(process.env.XFCE_SESSION_LOGOUT_Y ?? 92) };
const toplevels = 'JSON.parse(window.vibeosDaemon ? window.vibeosDaemon.UTF8ToString(window.vibeosDaemon._broadway_wasm_toplevels_json()) : "[]")';

export async function smokeSession({ openPage, logOf, pass, fail, base, out, pause }) {
	const cdp = await openPage(`${base}/session.html`);
	const has = (re) => `window.vibeosSessionLog && window.vibeosSessionLog.some((l) => ${re}.test(l))`;
	const step = async (re, label, timeout) => {
		try {
			await cdp.until(has(re), label, timeout);
			return true;
		} catch (err) {
			fail(`session: ${err.message}`);
			return false;
		}
	};
	const dump = async () => {
		const log = await logOf(cdp);
		const gtk = await cdp.eval('(window.vibeosGtkLog || []).join("\\n")');
		await writeFile(join(out, 'session-browser-log.txt'), `${log}\n`);
		await writeFile(join(out, 'session-display-log.txt'), `${gtk}\n`);
		// xfce4-session's own XFSM_VERBOSE log, collected from the running
		// session (or as it handed its home directory over at its exit)
		await cdp.eval('window.vibeosSession.pid && window.vibeosSession.kernel.collect(window.vibeosSession.pid)');
		await pause(500);
		const verbose = await cdp.eval(`(() => {
			const bytes = window.vibeosSession.kernel.sharedFiles.get('/home/xfce/.xfce4-session.verbose-log');
			return bytes ? new TextDecoder().decode(bytes) : '';
		})()`);
		await writeFile(join(out, 'session-verbose-log.txt'), verbose);
		return log;
	};
	try {
		if (await step(/xfconfd ready/, 'xfconfd', 60000)) pass('session: xfconfd serves the xfce4-session channel (vibeOS layer over upstream defaults)');
		if (await step(/started xfce4-session as pid/, 'xfce4-session start', 30000)) pass('session: xfce4-session started in its own worker');
		if (await step(/^xsmp-client\[\d+\]: client: SaveYourself 1 /, 'the session client to register', 120000)) {
			pass('session: xfce4-session started its session client; it registered over XSMP and answered the initial SaveYourself');
		}
		await pause(1500);
		await cdp.shot('session-running.png');
		await cdp.eval('window.vibeosSession.logout()');
		await pause(Number(process.env.XFCE_SESSION_DIALOG_WAIT ?? 8000));
		await cdp.shot('session-logout-dialog.png');
		// click once the dialog is mapped and focused and its geometry has
		// held for a second (GTK maps it, then centers it)
		let dialog = null;
		let last = null;
		let since = 0;
		for (const end = Date.now() + 30000; Date.now() < end && dialog == null; await pause(150)) {
			const d = (await cdp.eval(toplevels)).find((t) => t.visible && t.width > 200 && t.height > 100);
			const key = d && `${d.x},${d.y},${d.width},${d.height},${d.focused}`;
			if (key !== last) {
				last = key;
				since = Date.now();
			} else if (d && d.focused && Date.now() - since >= 1000) dialog = d;
		}
		if (dialog == null) fail('session: no logout dialog among broadwayd\'s toplevels');
		else pass(`session: xfce4-session shows its logout dialog (${dialog.width}x${dialog.height} at (${dialog.x},${dialog.y}))`);
		if (dialog != null && logoutButton.x > 0) {
			await cdp.click(dialog.x + logoutButton.x, dialog.y + logoutButton.y);
			if (await step(/^xsmp-client\[\d+\]: client: SaveYourself 2 .*shutdown 1/, 'SaveYourself (shutdown)', 60000)) pass('session: the client received SaveYourself (shutdown) after Log Out in the dialog');
			if (await step(/^xsmp-client\[\d+\]: client: Die after 2 saves/, 'Die', 60000)) pass('session: the client received Die and closed its connection');
			if (await step(/xfce4-session exited with wait status/, 'xfce4-session exit', 60000)) {
				const done = await cdp.eval('window.vibeosSession.done');
				if (done && done.status === 0) pass('session: xfce4-session exited with status 0 after the logout');
				else fail(`session: xfce4-session ended with ${JSON.stringify(done)}`);
			}
			await pause(1000);
			await cdp.shot('session-after-logout.png');
		}
	} finally {
		const log = await dump();
		const fails = log.split('\n').filter((l) => /\bFAIL\b/.test(l));
		fails.forEach((l) => fail(`session: ${l}`));
		if (cdp.errors.length) fail(`session: page errors ${JSON.stringify(cdp.errors)}`);
		cdp.socket.close();
	}
}
