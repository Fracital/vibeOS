// The xfce4-terminal part of smoke-terminal.mjs (--only=terminal): upstream
// xfce4-terminal 1.2.0 with VTE 0.76.6 on GTK Broadway in the split layout
// (.parity/terminal-wasm/www/terminal.html), every input a real Chromium
// key or mouse event through upstream broadway.js. What the shell received
// and printed is read from the kernel's pty transcripts (the bytes that
// crossed the master: keys and pastes VTE wrote, output VTE read).
//
//  1. the window maps and VTE shows the prompt of BusyBox sh, started by
//     VTE's spawn (vfork () + execve ()) on the slave of a kernel pty;
//  2. "echo hello" typed with key events prints hello;
//  3. "ls /" lists the shell module's file system; "id; whoami" shows the
//     regular user (uid 1000), and 60 typed lines of plain letters open no
//     menu (the Broadway keymap fix);
//  4. Ctrl+C ends "sleep 100" (VINTR, SIGINT to the foreground group);
//  5. maximizing the window resizes the pty: "stty size" changes;
//  6. Edit > Select All, Edit > Copy, Edit > Paste through the menu bar;
//  7. font and colors in the xfce4-terminal xfconf channel apply, and are
//     still there after a page reload (xfconfd's IndexedDB store);
//  8. Ctrl+Shift+T (File > Open Tab) starts a second shell on a second pty.
//
// TERMINAL_DEBUG_HANG=1 saves extra screenshots (each open menu, and the
// screen around a timeout) to .parity/terminal-wasm/screenshots.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const pause = ms => new Promise(done => setTimeout(done, ms));
const shown = s => s.replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\x1b/g, '\\e');
const kernel = 'window.vibeosTerminalGtk.kernel';
const prompt = /[$#] $/;

export async function terminalChecks(cdp, url, {pass, poll, out}) {
	const toplevels = async () => JSON.parse(await cdp.eval('window.vibeosDaemon ? window.vibeosDaemon.UTF8ToString(window.vibeosDaemon._broadway_wasm_toplevels_json()) : "[]"'));
	const gtkLog = async () => (await cdp.eval('(window.vibeosGtkLog || []).join("\\n")')) ?? '';
	// transcripts of the ptys, oldest first
	const transcripts = () => cdp.eval(`window.vibeosTerminalGtk ? ${kernel}.transcripts.map(t => ${kernel}.transcriptText(t)) : []`);
	const events = filter => cdp.eval(`${kernel}.events.filter(${filter})`);
	const mainWindow = async () => (await toplevels()).find(t => t.app_id === 'xfce4-terminal' && /^Terminal/.test(t.title ?? '') && t.visible);
	const diag = async name => {
		await writeFile(join(out, `terminal-${name}.txt`), [
			`toplevels: ${JSON.stringify(await toplevels())}`,
			`transcripts: ${JSON.stringify(await transcripts().catch(() => null))}`,
			`events: ${JSON.stringify(await cdp.eval(`${kernel}.events.slice(-200)`).catch(() => null))}`,
			await gtkLog(),
		].join('\n'));
		return cdp.shot(`terminal-${name}.png`);
	};
	// waits until the output of pty INDEX after offset FROM matches WANT
	const output = async (index, from, want, label, timeout = 30000) => {
		try {
			return await poll(label, async () => ((await transcripts())[index]?.output ?? '').slice(from), s => want.test(s), timeout);
		} catch(err) {
			if(process.env.TERMINAL_DEBUG_HANG){
				const a = await cdp.shot('hang-a.png');
				await pause(1500);
				const b = await cdp.shot('hang-b.png');
				await cdp.typeText('q');
				await pause(2000);
				console.log('DEBUG after q:', JSON.stringify((await transcripts())[index]?.input.slice(-20)), a, b);
			}
			await diag('failure');
			throw err;
		}
	};
	const outLen = async index => ((await transcripts())[index]?.output ?? '').length;
	const command = async (index, text, want, label, timeout) => {
		const from = await outLen(index);
		await cdp.typeText(`${text}\n`);
		return output(index, from, want, label, timeout);
	};
	const ctrl = (key, shift = false) => cdp.key('', {key: shift ? key.toUpperCase() : key, code: `Key${key.toUpperCase()}`, keyCode: key.toUpperCase().charCodeAt(0), modifiers: shift ? 10 : 2});
	const start = async fresh => {
		await cdp.send('Page.navigate', {url: `${url}terminal.html${fresh ? '?fresh=1' : ''}`});
		await poll('the page to start', gtkLog, l => /vibeos-terminal-gtk: (started|FAIL)/.test(l), 60000);
		const log = await gtkLog();
		assert.ok(!/vibeos-terminal-gtk: FAIL/.test(log), log.split('\n').slice(-20).join('\n'));
		const win = await poll('the xfce4-terminal window', mainWindow, Boolean, 90000).catch(async err => {
			await diag('failure');
			throw err;
		});
		const index = (await transcripts()).length - 1;
		return {win, index};
	};
	// the visible frame of a toplevel: GTK draws client-side decorations
	// with a translucent shadow around the frame, which the toplevel's
	// geometry includes (none when maximized)
	const frame = async win => {
		const inset = await cdp.eval(`(() => {
			const s = window.surfaces && window.surfaces[${win.id}];
			if(!s)return null;
			const c = s.canvas, ctx = c.getContext('2d');
			const row = ctx.getImageData(0, c.height >> 1, c.width, 1).data;
			const col = ctx.getImageData(c.width >> 1, 0, 1, c.height).data;
			let left = 0, top = 0, bottom = 0;
			while(left < c.width && row[left * 4 + 3] < 250)left++;
			while(top < c.height && col[top * 4 + 3] < 250)top++;
			while(bottom < c.height && col[(c.height - 1 - bottom) * 4 + 3] < 250)bottom++;
			return {left, top, bottom};
		})()`) ?? {left: 0, top: 0, bottom: 0};
		return {x: win.x + inset.left, y: win.y + inset.top, width: win.width - 2 * inset.left, height: win.height - inset.top - inset.bottom};
	};
	// the terminal area of the window gets the keyboard focus
	const focus = async win => {
		await cdp.click(win.x + Math.round(win.width / 2), win.y + Math.round(win.height / 2));
		await pause(300);
	};
	// a menu of the menu bar, then one of its items, both with mouse clicks;
	// positions are relative to the window frame (the menu bar is at y 48,
	// the Edit menu at x 55 and its items at x 100)
	const menu = async (win, x, itemY, name) => {
		const f = await frame(win);
		await cdp.click(f.x + x, f.y + 48);
		await pause(700);
		if(process.env.TERMINAL_DEBUG_HANG)await cdp.shot(`menu-${name}.png`);
		await cdp.click(f.x + 100, f.y + itemY);
		await pause(700);
	};

	// 1. prompt
	const begin = Date.now();
	let {win, index} = await start(true);
	assert.ok(index >= 0, 'xfce4-terminal opened no pty');
	let s = await output(index, 0, prompt, 'the shell prompt in VTE', 60000);
	const execs = await events('e => e.kind === "exec"');
	const shell = execs.find(e => e.program === 'busybox');
	assert.ok(shell, `VTE's spawn started BusyBox: ${JSON.stringify(execs)}`);
	await pause(800);
	pass(`xfce4-terminal 1.2.0 window "${win.title}" ${win.width}x${win.height} renders a VTE prompt (${Date.now() - begin} ms): VTE's spawn did vfork () + execve () of ${JSON.stringify(shell.argv)} (BusyBox hush, pid ${shell.pid}) on pty ${index}; VTE read ${shown(s.slice(-80))}; screenshot ${await cdp.shot('terminal-prompt.png')}`);

	// 2. echo hello with key events
	await focus(win);
	s = await command(index, 'echo hello', /hello\r\n(?:.*\r\n)?[^\n]*[$#] $/s, 'echo hello');
	const typed = (await transcripts())[index].input;
	assert.ok(typed.includes('echo hello\r'), `VTE wrote the typed keys to the master: ${shown(typed)}`);
	pass(`"echo hello" typed as Chromium key events reached the shell through broadway.js, GTK and VTE (master input ${shown(typed.slice(-12))}) and printed: ${shown(s)}`);

	// 3. ls /
	s = await command(index, 'ls /', /bin.*etc.*home.*[$#] $/s, 'ls /');
	pass(`ls / in xfce4-terminal lists the BusyBox module's file system: ${shown(s).slice(0, 400)}`);

	// 3b. the user: getuid () and getgid () answer the regular user of
	// /etc/passwd (session-wasm/proc/vibeos-user.c), not root; BusyBox id
	// and whoami call them and look the names up through musl's passwd code
	s = await command(index, 'id; whoami', /uid=1000\(xfce\) gid=1000\(xfce\)[^\n]*\r\nxfce\r\n[^\n]*\$ $/s, 'id; whoami');
	assert.doesNotMatch(s, /uid=0\b/, 'a process runs as root');
	pass(`getuid () is not root: "id; whoami" in xfce4-terminal printed ${shown(s.trim())} (the shell prompt ends in $, not #)`);

	// 3c. the keymap: GDK's Broadway keymap used to leave consumed_modifiers
	// unset (patches/gtk-3.24.53-broadway-keymap-consumed-modifiers.patch),
	// so a plain letter could match an <Alt> mnemonic of the menu bar (File,
	// Edit, View, Terminal, Tabs, Help) and open a menu. Each line holds all
	// 26 letters; after each line no other toplevel may be visible and the
	// shell must have received the whole line
	const others = l => l.filter(t => t.visible && t.id !== win.id).map(t => `${t.id}:${t.title ?? ''}:${t.width}x${t.height}`);
	const othersBefore = others(await toplevels());
	const keymapBegin = Date.now();
	let pressed = 0;
	for(let i = 1; i <= 60; i++){
		const line = `: ${String(i).padStart(2, '0')} the five boxing wizards jump quickly`;
		const lineFrom = await outLen(index);
		await cdp.typeText(`${line}\n`);
		pressed += line.length + 1;
		await output(index, lineFrom, /\r\n[^\n]*\$ $/s, `the prompt after typed line ${i}`);
		assert.deepEqual(others(await toplevels()), othersBefore, `typed line ${i} opened another toplevel (a menu or dialog)`);
		assert.ok((await transcripts())[index].input.includes(`${line}\r`), `the shell did not receive typed line ${i}`);
	}
	pass(`keymap: 60 lines of plain letters (${pressed} key presses, each line all 26 letters, the menu bar's mnemonics among them) reached the shell in ${Date.now() - keymapBegin} ms, no menu or dialog opened; screenshot ${await cdp.shot('terminal-typed-lines.png')}`);

	// 4. Ctrl+C on sleep 100
	const t0 = Date.now();
	let from = await outLen(index);
	await cdp.typeText('sleep 100\n');
	await poll('sleep to start', () => events('e => e.kind === "exec" && e.argv && e.argv[0] === "sleep"'), l => l.length > 0, 20000);
	await pause(700);
	await ctrl('c');
	s = await output(index, from, /\^C.*[$#] $/s, 'Ctrl+C to end sleep 100');
	const killed = await events('e => e.kind === "exit" && e.signal === 2');
	assert.ok(killed.length > 0 && Date.now() - t0 < 30000, `sleep was killed by SIGINT: ${JSON.stringify(killed)}`);
	pass(`Ctrl+C (a Chromium key event) interrupts sleep 100 after ${Date.now() - t0} ms: VTE wrote 0x03, the line discipline sent SIGINT to the foreground group (pid ${killed[0].pid} killed by signal 2): ${shown(s)}`);

	// 5. resize: the window's maximize button
	s = await command(index, 'stty size', /(\d+) (\d+)\r\n.*[$#] $/s, 'stty size');
	const before = /(\d+) (\d+)\r\n/.exec(s).slice(1).join(' ');
	const f = await frame(win);
	await cdp.click(f.x + f.width - 52, f.y + 17);
	const bigger = await poll('the window to maximize', mainWindow, w => w && (w.width > win.width + 100 || w.height > win.height + 100), 15000).catch(async err => {
		await diag('failure');
		throw err;
	});
	await pause(1000);
	await focus(bigger);
	s = await command(index, 'stty size', /(\d+) (\d+)\r\n.*[$#] $/s, 'stty size after the resize');
	const after = /(\d+) (\d+)\r\n/.exec(s).slice(1).join(' ');
	assert.notEqual(after, before, 'stty size did not change');
	const winch = await cdp.eval(`(() => { const p = ${kernel}.ptys.get(${index}); return p && p.winsize; })()`);
	assert.equal(`${winch.rows} ${winch.cols}`, after);
	pass(`a window resize updates the pty: ${win.width}x${win.height} -> ${bigger.width}x${bigger.height} (maximize button), VTE set TIOCSWINSZ, stty size ${before} -> ${after}; screenshot ${await cdp.shot('terminal-resized.png')}`);
	win = bigger;

	// 6. copy and paste through the Edit menu: a double click selects the
	// word on the first row (VTE's word characters include "-"), Edit >
	// Copy puts it on GTK's clipboard, Edit > Paste types it at the prompt
	await command(index, 'clear; echo vibeos-copy-test', /vibeos-copy-test\r\n.*[$#] $/s, 'the text to copy');
	await pause(500);
	const wf = await frame(win);
	const word = {x: wf.x + 60, y: wf.y + 71};
	await cdp.mouse('mouseMoved', word.x, word.y);
	for(const clickCount of [1, 2]){
		await cdp.mouse('mousePressed', word.x, word.y, {clickCount});
		await pause(40);
		await cdp.mouse('mouseReleased', word.x, word.y, {clickCount});
		await pause(40);
	}
	await pause(500);
	const selected = await cdp.shot('terminal-selected.png');
	await menu(win, 55, 72, 'copy');	// Edit > Copy
	from = await outLen(index);
	await cdp.typeText('echo pasted:');
	// the menu grabs the keyboard: keys still on their way to GTK when it
	// opens would go to the menu, so wait for the shell's echo first
	await output(index, from, /echo pasted:$/, 'the typed text before the paste', 10000);
	const inputBefore = (await transcripts())[index].input.length;
	from = await outLen(index);
	await menu(win, 55, 121, 'paste');	// Edit > Paste
	const pasted = await poll('the paste to reach the pty', async () => (await transcripts())[index].input.slice(inputBefore), t => t.includes('vibeos-copy-test'), 15000).catch(async err => {
		await diag('failure');
		throw err;
	});
	await cdp.typeText('\n');
	s = await output(index, from, /pasted:vibeos-copy-test\r\n.*[$#] $/s, 'the pasted command');
	pass(`copy and paste via the Edit menu: a double click selected "vibeos-copy-test" (screenshot ${selected}), Edit > Copy and Edit > Paste wrote it to the pty (${shown(pasted)}) after the typed "echo pasted:", and the shell printed ${shown(s.slice(-60))}`);

	// 7. preferences through xfconf, then a page reload
	const font = 'DejaVu Sans Mono 15';
	const background = '#203a5c';
	const q = args => cdp.eval(`window.vibeosTerminalGtk.xfconfQuery(${JSON.stringify(args)}).then(r => r.code)`);
	assert.equal(await q(['-c', 'xfce4-terminal', '-p', '/font-use-system', '-n', '-t', 'bool', '-s', 'false']), 0);
	assert.equal(await q(['-c', 'xfce4-terminal', '-p', '/font-name', '-n', '-t', 'string', '-s', font]), 0);
	assert.equal(await q(['-c', 'xfce4-terminal', '-p', '/color-use-theme', '-n', '-t', 'bool', '-s', 'false']), 0);
	assert.equal(await q(['-c', 'xfce4-terminal', '-p', '/color-background', '-n', '-t', 'string', '-s', background]), 0);
	await pause(1500);
	await focus(win);
	s = await command(index, 'stty size', /(\d+) (\d+)\r\n.*[$#] $/s, 'stty size with the new font');
	const live = /(\d+) (\d+)\r\n/.exec(s).slice(1).join(' ');
	assert.notEqual(live, after, 'the larger font did not change the grid');
	// xfconfd saves the channel file on its own timer, and the page syncs
	// xfconfd's IDBFS mount to IndexedDB every second: wait for the file
	// there before reloading
	const stored = `new Promise((resolve) => {
		const open = indexedDB.open('/home/xfce/.config');
		open.onerror = () => resolve('');
		open.onsuccess = () => {
			try {
				const get = open.result.transaction('FILE_DATA').objectStore('FILE_DATA').get('/home/xfce/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-terminal.xml');
				get.onsuccess = () => {
					open.result.close();
					resolve(get.result && get.result.contents ? new TextDecoder().decode(get.result.contents) : '');
				};
				get.onerror = () => resolve('');
			} catch(e) {
				open.result.close();
				resolve('');
			}
		};
	})`;
	const xml = await poll('xfconfd to store the channel in IndexedDB', () => cdp.eval(stored), x => x.includes(font) && x.includes(background), 30000);
	const reloadBegin = Date.now();
	({win, index} = await start(false));
	await output(index, 0, prompt, 'the shell prompt after the reload', 60000);
	const read = async prop => cdp.eval(`window.vibeosTerminalGtk.xfconfQuery(['-c', 'xfce4-terminal', '-p', '${prop}']).then(r => r.stdout.join('\\n'))`);
	const keptFont = String(await read('/font-name')).trim();
	const keptBg = String(await read('/color-background')).trim();
	assert.ok(keptFont.includes(font) && keptBg.includes(background), `xfconf kept ${keptFont} ${keptBg}`);
	await focus(win);
	s = await command(index, 'stty size', /(\d+) (\d+)\r\n.*[$#] $/s, 'stty size after the reload');
	const reloaded = /(\d+) (\d+)\r\n/.exec(s).slice(1).join(' ');
	const px = await cdp.eval(`(() => {
		const s = window.surfaces && window.surfaces[${win.id}];
		if(!s)return null;
		const c = s.canvas, d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
		let n = 0;
		for(let i = 0; i < d.length; i += 4)if(Math.abs(d[i] - 0x20) < 4 && Math.abs(d[i + 1] - 0x3a) < 4 && Math.abs(d[i + 2] - 0x5c) < 4)n++;
		return n;
	})()`);
	assert.ok(px > 20000, `the terminal background ${background} after the reload: ${px} pixels`);
	pass(`preferences persist via xfconf: font "${font}" and background ${background} set in the xfce4-terminal channel applied live (grid ${after} -> ${live}); after a page reload (${Date.now() - reloadBegin} ms; IndexedDB held xfce4-terminal.xml, ${xml.length} bytes, and xfconfd read it back) xfconf-query reads "${keptFont}" and "${keptBg}", the new terminal opens with ${reloaded} cells in ${win.width}x${win.height} and ${px} background pixels of ${background}; screenshot ${await cdp.shot('terminal-reloaded.png')}`);

	// 8. a second tab
	await focus(win);
	const ptysBefore = (await transcripts()).length;
	const shellExec = 'e => e.kind === "exec" && e.program === "busybox" && /sh$/.test(e.argv[0])';
	const shellsBefore = (await events(shellExec)).length;
	await ctrl('t', true);	// File > Open Tab (Ctrl+Shift+T)
	await poll('a second pty', transcripts, l => l.length > ptysBefore, 20000).catch(async err => {
		await diag('failure');
		throw err;
	});
	const second = (await transcripts()).length - 1;
	await output(second, 0, prompt, 'the second shell prompt', 60000);
	await pause(500);
	s = await command(second, 'echo second $$', /second (\d+)\r\n.*[$#] $/s, 'echo in the second tab');
	const shells = await events(shellExec);
	assert.ok(shells.length > shellsBefore, 'no second shell');
	const [, pid2] = /second (\d+)/.exec(s);
	pass(`a second tab (Ctrl+Shift+T) spawns a second shell: pty ${second}, BusyBox sh pid ${pid2} (the first tab's shell is pid ${shells[shellsBefore - 1]?.pid}): ${shown(s)}; screenshot ${await cdp.shot('terminal-second-tab.png')}`);
}
