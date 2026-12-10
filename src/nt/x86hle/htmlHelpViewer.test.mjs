import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	listBuiltinHelpBookIds,
	normalizeHelpFileKey,
	openWin32HtmlHelp,
	resolveHelpBook,
	searchHelpBook,
} = await import('./htmlHelpViewer.ts');
const { GuestMemory } = await import('./memory.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { X86Cpu } = await import('./cpu.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');
const { NtKernel } = await import('../ntoskrnl.ts');

test('htmlHelpViewer: all 18 built-in Windows XP help books have valid TOC, Index, and cross-topic links', () => {
	const expectedIds = [
		'calc',
		'notepad',
		'winmine',
		'sol',
		'freecell',
		'spider',
		'mshearts',
		'pinball',
		'mspaint',
		'wordpad',
		'taskmgr',
		'regedit',
		'charmap',
		'sndvol32',
		'clipbrd',
		'mplay32',
		'dxdiag',
		'osk',
	];
	const actualIds = listBuiltinHelpBookIds();
	for (const id of expectedIds) {
		assert.ok(actualIds.includes(id), `missing built-in help book: ${id}`);
		const book = resolveHelpBook(`C:\\WINDOWS\\Help\\${id}.chm`);
		assert.equal(book.id, id);
		assert.ok(book.topics[book.defaultTopicId], `${id}: invalid defaultTopicId`);
		assert.ok(book.toc.length > 0, `${id}: empty TOC`);
		assert.ok(book.index.length > 0, `${id}: empty Index`);

		const checkToc = (nodes) => {
			for (const node of nodes) {
				if (node.topicId) {
					assert.ok(book.topics[node.topicId], `${id}: broken TOC topicId ${node.topicId}`);
				}
				if (node.children) checkToc(node.children);
			}
		};
		checkToc(book.toc);

		for (const entry of book.index) {
			assert.ok(book.topics[entry.topicId], `${id}: broken Index topicId ${entry.topicId}`);
		}

		for (const topic of Object.values(book.topics)) {
			for (const match of topic.html.matchAll(/href="#([^"]+)"/g)) {
				const target = match[1];
				assert.ok(book.topics[target], `${id}/${topic.id}: broken cross-topic link #${target}`);
			}
		}
	}
});

test('htmlHelpViewer: normalizeHelpFileKey resolves paths, suffixes, aliases, and fallback', () => {
	assert.equal(normalizeHelpFileKey('C:\\WINDOWS\\Help\\calc.chm::/overview.htm>main'), 'calc');
	assert.equal(normalizeHelpFileKey('paint.hlp'), 'mspaint');
	assert.equal(normalizeHelpFileKey('hearts.chm'), 'mshearts');
	assert.equal(normalizeHelpFileKey('write.chm'), 'wordpad');
	assert.equal(normalizeHelpFileKey('sndvol.chm'), 'sndvol32');

	const fallback = resolveHelpBook('C:\\Program Files\\CustomApp\\custom.chm');
	assert.equal(fallback.id, 'custom');
	assert.equal(fallback.windowTitle, 'Custom Help');
	assert.ok(fallback.topics[fallback.defaultTopicId]);
});

test('htmlHelpViewer: searchHelpBook performs full-text search and ranks title matches first', () => {
	const calcBook = resolveHelpBook('calc.chm');
	const memResults = searchHelpBook(calcBook, 'memory');
	assert.ok(memResults.length > 0);
	assert.equal(memResults[0].topicId, 'calc_memory');

	const hexResults = searchHelpBook(calcBook, 'hexadecimal binary');
	assert.ok(hexResults.some((r) => r.topicId === 'calc_numsys'));

	assert.deepEqual(searchHelpBook(calcBook, 'nonexistent_xyz_term'), []);
});

test('win32Hle: HtmlHelpW delegates to onOpenHelp and ShellAboutW uses authentic XP SP3 wording', async () => {
	const mem = new GuestMemory();
	const imports = new HleImportRegistry();
	const kernel = new NtKernel();
	const helpCalls = [];
	const msgBoxes = [];
	const win32 = new Win32HleSubsystem(kernel, mem, imports, {
		callbacks: {
			onOpenHelp: (req) => helpCalls.push(req),
			onMessageBox: (ev) => {
				msgBoxes.push(ev);
				return 1;
			},
		},
	});
	const cpu = new X86Cpu(mem);
	const pushStdcall = (args) => {
		let sp = 0x0020_0000;
		for (let i = args.length - 1; i >= 0; i--) {
			sp -= 4;
			mem.writeU32(sp, args[i]);
		}
		sp -= 4;
		mem.writeU32(sp, 0x0040_1234); // return address
		cpu.regs[4] = sp >>> 0; // ESP
	};

	// Call hhctrl.ocx!HtmlHelpW(0, L"calc.chm", 0, 0)
	const hhThunk = imports.register('hhctrl.ocx', 'HtmlHelpW').thunkAddr;
	const calcStr = mem.allocStaticStringW('calc.chm');
	pushStdcall([0, calcStr, 0, 0]);
	await win32.dispatch(cpu, hhThunk);
	assert.equal(helpCalls.length, 1);
	assert.equal(helpCalls[0].helpFile, 'calc.chm');
	assert.equal(helpCalls[0].command, 0);
	assert.equal(cpu.regs[0], 1);

	// Call shell32.dll!ShellAboutW(0, L"Windows#Microsoft (R) Windows", L"", 0)
	const aboutThunk = imports.register('shell32.dll', 'ShellAboutW').thunkAddr;
	const appStr = mem.allocStaticStringW('Windows#Microsoft (R) Windows');
	const otherStr = mem.allocStaticStringW('');
	pushStdcall([0, appStr, otherStr, 0]);
	await win32.dispatch(cpu, aboutThunk);
	assert.equal(msgBoxes.length, 0);
	assert.equal(win32.messageBoxes.length, 1);
	assert.equal(win32.messageBoxes[0].caption, 'About Windows');
	assert.ok(win32.messageBoxes[0].text.includes('Version 5.1 (Build 2600.xpsp_sp3_gdr.100427-1636 : Service Pack 3)'));
	assert.ok(win32.messageBoxes[0].text.includes('Copyright (C) 1981-2001 Microsoft Corporation'));
	assert.ok(win32.messageBoxes[0].text.includes('End-User License Agreement'));
	assert.ok(!win32.messageBoxes[0].text.includes('LiberNT'));

	const treeBefore = win32.getWindowTreeSnapshot();
	assert.equal(treeBefore.windows.length, 1);
	assert.equal(treeBefore.windows[0].className, 'ShellAboutDialog');

	// Clicking OK (WM_COMMAND with IDOK = 1) immediately closes the ShellAboutDialog.
	win32.postMessage({
		hwnd: treeBefore.windows[0].hwnd,
		message: 0x0111, // WM_COMMAND
		wParam: 1, // IDOK
		lParam: 0,
		time: 0,
		ptX: 0,
		ptY: 0,
	});
	const treeAfter = win32.getWindowTreeSnapshot();
	assert.equal(treeAfter.windows.length, 0);
});

test('htmlHelpViewer: openWin32HtmlHelp renders synchronously without TDZ ReferenceError', () => {
	const makeEl = (tag) => {
		const el = {
			tagName: tag.toUpperCase(),
			id: '',
			className: '',
			textContent: '',
			innerHTML: '',
			value: '',
			type: '',
			tabIndex: 0,
			disabled: false,
			scrollTop: 0,
			style: {},
			children: [],
			classList: {
				add() {},
				remove() {},
				toggle() {},
			},
			append(...nodes) {
				this.children.push(...nodes);
			},
			appendChild(node) {
				this.children.push(node);
				return node;
			},
			addEventListener() {},
			removeEventListener() {},
			focus() {},
			getBoundingClientRect() {
				return { width: 220, height: 400 };
			},
		};
		return el;
	};
	const prevDoc = globalThis.document;
	const prevWin = globalThis.window;
	globalThis.document = {
		head: makeEl('head'),
		body: makeEl('body'),
		getElementById: () => null,
		createElement: (tag) => makeEl(tag),
	};
	globalThis.window = {
		addEventListener() {},
		removeEventListener() {},
	};
	try {
		let cleanup = null;
		let openedOpts = null;
		const content = makeEl('div');
		const mockWin = {
			content,
			focus() {},
			close() {
				if (cleanup) cleanup();
			},
		};
		const api = {
			openWindow(opts) {
				openedOpts = opts;
				// Invoke render synchronously before openWindow returns (exact vibeOS DesktopAPI behavior).
				cleanup = opts.render(mockWin) ?? null;
				return mockWin;
			},
		};
		const opened = openWin32HtmlHelp(api, 'pinball.chm', 0);
		assert.equal(opened, mockWin);
		assert.equal(openedOpts.icon, '/icons/windows-xp/help-browser.png');
		assert.equal(content.children.length, 1);
		const rootEl = content.children[0];
		assert.equal(rootEl.className, 'vo-hh-root');
		// Toolbar, split body, and XP sunken status bar
		assert.equal(rootEl.children.length, 3);
		assert.equal(rootEl.children[0].className, 'vo-hh-toolbar');
		assert.equal(rootEl.children[1].className, 'vo-hh-body');
		assert.equal(rootEl.children[2].className, 'vo-hh-statusbar');
		// Toolbar has Hide, Back, Forward, separator, Print, Options wrapper
		assert.equal(rootEl.children[0].children.length, 6);
		assert.equal(rootEl.children[0].children[5].className, 'vo-hh-options-wrap');
		// Verify XP Luna CSS was injected into document.head
		assert.equal(globalThis.document.head.children.length, 1);
		const css = globalThis.document.head.children[0].textContent;
		assert.ok(css.includes('-webkit-font-smoothing: none;'));
		assert.ok(css.includes('font-smooth: never;'));
		assert.ok(css.includes('#E68B2C'));
		assert.ok(css.includes('#316AC5'));
		assert.ok(css.includes('#F5F5E5'));
		assert.ok(css.includes('font-size: 14px;'));
		mockWin.close();
	} finally {
		globalThis.document = prevDoc;
		globalThis.window = prevWin;
	}
});
