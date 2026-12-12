// comctl32 PropertySheet for 32-bit callers: a #32770 frame that hosts the page dialogs, a
// tab control (property sheets) or Back/Next/Finish buttons (wizards), and the PSN_ and PSM_
// protocol between the frame and its pages. The frame's window procedure is an HLE thunk, so
// button clicks and the PSM_ messages pages send to GetParent(page) come back here.

import type { ParsedDialogControl, ParsedDialogTemplate } from './resources';

export const PROPSHEET_FRAME_PROC = '__vibeos_PropSheetFrameProc';

interface SheetWindow {
	hwnd: number;
	parentHwnd: number;
	text: string;
	x: number;
	y: number;
	width: number;
	height: number;
	style: number;
	visible: boolean;
	enabled: boolean;
	controlId: number;
	wndProc: number;
	extraBytes: Map<number, number>;
	tabs?: { items: string[]; selectedIndex: number };
}

interface SheetMemory {
	readU32(addr: number): number;
	readI32(addr: number): number;
	writeU32(addr: number, value: number): void;
	heapAlloc(size: number, zero?: boolean): number;
	heapFree(addr: number): void;
	copyBlock(dst: number, src: number, size: number): void;
}

export interface PropertySheetHost {
	mem: SheetMemory;
	windows: Map<number, SheetWindow>;
	frameProc: number;
	readStr(addr: number, wide: boolean): string;
	loadString(hInstance: number, id: number, wide: boolean): string;
	loadTemplate(hInstance: number, lpTemplate: number, wide: boolean): ParsedDialogTemplate | null;
	parseTemplateAt(addr: number): ParsedDialogTemplate | null;
	createDialog(hInstance: number, tpl: ParsedDialogTemplate, parent: number, dlgProc: number, initParam: number): SheetWindow;
	center(win: SheetWindow): void;
	invoke(proc: number, hwnd: number, msg: number, wParam: number, lParam: number): Promise<number>;
	post(hwnd: number, msg: number, wParam: number, lParam: number): void;
	end(frame: number, result: number): void;
	emit(): void;
}

const WM_CLOSE = 0x0010;
const WM_NOTIFY = 0x004e;
const WM_INITDIALOG = 0x0110;
const WM_COMMAND = 0x0111;

const WS_POPUP = 0x8000_0000;
const WS_CHILD = 0x4000_0000;
const WS_VISIBLE = 0x1000_0000;
const WS_CAPTION = 0x00c0_0000;
const WS_SYSMENU = 0x0008_0000;
const WS_TABSTOP = 0x0001_0000;
const WS_THICKFRAME = 0x0004_0000;

const PSH_PROPTITLE = 0x1;
const PSH_PROPSHEETPAGE = 0x8;
const PSH_WIZARDHASFINISH = 0x10;
const PSH_WIZARD = 0x20;
const PSH_NOAPPLYNOW = 0x80;
const PSH_USECALLBACK = 0x100;
const PSH_HASHELP = 0x200;
const PSH_MODELESS = 0x400;
const PSH_USEPSTARTPAGE = 0x800;
const PSH_WIZARD97_IE4 = 0x2000;
const PSH_AEROWIZARD = 0x4000;
const PSH_WIZARD97 = 0x0100_0000;

const PSP_DLGINDIRECT = 0x1;
const PSP_USETITLE = 0x8;
const PSP_USECALLBACK = 0x80;

const PSN_SETACTIVE = -200;
const PSN_KILLACTIVE = -201;
const PSN_APPLY = -202;
const PSN_RESET = -203;
const PSN_HELP = -205;
const PSN_WIZBACK = -206;
const PSN_WIZNEXT = -207;
const PSN_WIZFINISH = -208;
const PSN_QUERYCANCEL = -209;
const TCN_SELCHANGE = -551;

const IDOK = 1;
const IDCANCEL = 2;
const IDHELP = 9;
const ID_TAB = 0x3020;
const ID_APPLY = 0x3021;
const ID_BACK = 0x3023;
const ID_NEXT = 0x3024;
const ID_FINISH = 0x3025;
const ID_DIVIDER = 0x3026;

interface SheetPage {
	psp: number;
	hInstance: number;
	tpl: ParsedDialogTemplate;
	dlgProc: number;
	resId: number;
	title: string;
	hwnd: number;
}

interface Sheet {
	frame: number;
	flags: number;
	wide: boolean;
	wizard: boolean;
	pages: SheetPage[];
	cur: number;
	pageX: number;
	pageY: number;
	result: number | null;
	restart: number;
	changed: Set<number>;
}

const dluX = (v: number): number => Math.round((v * 6) / 4);
const dluY = (v: number): number => Math.round((v * 13) / 8);

function control(className: string, title: string, id: number, x: number, y: number, width: number, height: number, style: number): ParsedDialogControl {
	return { className, title, id, x, y, width, height, style: (WS_CHILD | WS_VISIBLE | style) >>> 0, exStyle: 0, helpId: 0 };
}

export class PropertySheetEngine {
	private readonly sheets = new Map<number, Sheet>();

	constructor(private readonly host: PropertySheetHost) {}

	isFrame(hwnd: number): boolean {
		return this.sheets.has(hwnd);
	}

	isModeless(psh: number): boolean {
		return (this.host.mem.readU32(psh + 4) & PSH_MODELESS) !== 0;
	}

	// the value PropertySheet returns once the frame is gone: 1 after OK or Finish (2 or 3 when
	// a page asked for a restart or reboot), 0 after Cancel
	takeResult(frame: number, fallback: number | null): number {
		const sheet = this.sheets.get(frame);
		this.sheets.delete(frame);
		if (sheet?.result != null) return sheet.result;
		return fallback === IDCANCEL || fallback == null ? 0 : fallback;
	}

	// PROPSHEETHEADER (32-bit): dwSize, dwFlags, hwndParent, hInstance, hIcon, pszCaption,
	// nPages, nStartPage or pStartPage, ppsp or phpage, pfnCallback; returns the frame or 0
	async create(psh: number, wide: boolean): Promise<number> {
		const { mem } = this.host;
		const flags = mem.readU32(psh + 4);
		const hwndParent = mem.readU32(psh + 8);
		const hInstance = mem.readU32(psh + 12);
		const pszCaption = mem.readU32(psh + 20);
		const nPages = Math.min(64, mem.readU32(psh + 24));
		const startRaw = mem.readU32(psh + 28);
		const pagesPtr = mem.readU32(psh + 32);
		const pfnCallback = (flags & PSH_USECALLBACK) !== 0 ? mem.readU32(psh + 36) : 0;
		const wizard = (flags & (PSH_WIZARD | PSH_WIZARD97 | PSH_WIZARD97_IE4 | PSH_AEROWIZARD)) !== 0;

		const pages: SheetPage[] = [];
		let at = pagesPtr;
		for (let i = 0; i < nPages && pagesPtr !== 0; i++) {
			let psp: number;
			if ((flags & PSH_PROPSHEETPAGE) !== 0) {
				// the sheet works on its own copy, as comctl32 does
				const size = mem.readU32(at);
				if (size < 40 || size > 0x1000) break;
				psp = mem.heapAlloc(size, true);
				mem.copyBlock(psp, at, size);
				at += size;
			} else {
				psp = mem.readU32(pagesPtr + 4 * i);
				const size = psp !== 0 ? mem.readU32(psp) : 0;
				if (size < 40 || size > 0x1000) continue;
			}
			const page = this.readPage(psp, wide);
			if (page) pages.push(page);
		}
		if (pages.length === 0) return 0;

		let cur = 0;
		if ((flags & PSH_USEPSTARTPAGE) !== 0 && startRaw !== 0) {
			const want = startRaw < 0x10000 ? String(startRaw) : this.host.readStr(startRaw, wide);
			const hit = pages.findIndex((p) => p.title === want || (startRaw < 0x10000 && p.resId === startRaw));
			if (hit >= 0) cur = hit;
		} else if (startRaw < pages.length) {
			cur = startRaw;
		}

		let caption = pszCaption === 0 ? '' : pszCaption < 0x10000 ? this.host.loadString(hInstance, pszCaption, wide) : this.host.readStr(pszCaption, wide);
		if (wizard && !caption) caption = pages[cur].title;
		if (!wizard && (flags & PSH_PROPTITLE) !== 0) caption = `${caption} Properties`;

		// page area: the largest page, in dialog units
		const pw = Math.max(...pages.map((p) => p.tpl.width), 120);
		const ph = Math.max(...pages.map((p) => p.tpl.height), 60);
		const controls: ParsedDialogControl[] = [];
		let frameW: number;
		let frameH: number;
		let pageX: number;
		let pageY: number;
		if (wizard) {
			pageX = 0;
			pageY = 0;
			const by = ph + 11;
			frameW = Math.max(pw, 212);
			controls.push(control('STATIC', '', ID_DIVIDER, 0, ph + 4, frameW, 1, 0x10 /* SS_ETCHEDHORZ */));
			const cancelX = frameW - 7 - 50;
			const nextX = cancelX - 7 - 50;
			controls.push(control('BUTTON', '< &Back', ID_BACK, nextX - 50, by, 50, 14, WS_TABSTOP));
			controls.push(control('BUTTON', '&Next >', ID_NEXT, nextX, by, 50, 14, WS_TABSTOP | 1 /* BS_DEFPUSHBUTTON */));
			controls.push(control('BUTTON', 'Finish', ID_FINISH, nextX, by, 50, 14, WS_TABSTOP));
			controls.push(control('BUTTON', 'Cancel', IDCANCEL, cancelX, by, 50, 14, WS_TABSTOP));
			if ((flags & PSH_HASHELP) !== 0) controls.push(control('BUTTON', '&Help', IDHELP, 7, by, 50, 14, WS_TABSTOP));
			frameH = by + 14 + 7;
		} else {
			const tabW = pw + 8;
			const tabH = ph + 20;
			pageX = 4 + 4;
			pageY = 4 + 16;
			controls.push(control('SysTabControl32', '', ID_TAB, 4, 4, tabW, tabH, WS_TABSTOP));
			const by = 4 + tabH + 6;
			const ids = [IDOK, IDCANCEL, ...((flags & PSH_NOAPPLYNOW) === 0 ? [ID_APPLY] : []), ...((flags & PSH_HASHELP) !== 0 ? [IDHELP] : [])];
			const names: Record<number, string> = { [IDOK]: 'OK', [IDCANCEL]: 'Cancel', [ID_APPLY]: '&Apply', [IDHELP]: 'Help' };
			let x = 4 + tabW - ids.length * 50 - (ids.length - 1) * 4;
			for (const id of ids) {
				controls.push(control('BUTTON', names[id], id, x, by, 50, 14, WS_TABSTOP | (id === IDOK ? 1 : 0)));
				x += 54;
			}
			frameW = tabW + 8;
			frameH = by + 14 + 6;
		}

		const frameTpl: ParsedDialogTemplate = {
			isExtended: false,
			title: caption,
			className: '#32770',
			menuName: null,
			x: 0,
			y: 0,
			width: frameW,
			height: frameH,
			style: (WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_VISIBLE | 0x80 /* DS_MODALFRAME */ | 0x4 /* DS_3DLOOK */) >>> 0,
			exStyle: 0x1_0001, // WS_EX_DLGMODALFRAME | WS_EX_CONTROLPARENT
			helpId: 0,
			fontName: 'MS Shell Dlg',
			fontSize: 8,
			controls,
		};
		if (pfnCallback !== 0) {
			// PSCB_PRECREATE hands over a DLGTEMPLATE the callback may restyle
			const dlg = mem.heapAlloc(32, true);
			mem.writeU32(dlg, frameTpl.style);
			mem.writeU32(dlg + 4, frameTpl.exStyle);
			await this.host.invoke(pfnCallback, 0, 2, dlg, 0);
			const style = mem.readU32(dlg);
			frameTpl.style = (style | WS_VISIBLE) & ~WS_CHILD & ~WS_THICKFRAME;
			mem.heapFree(dlg);
		}
		const frameWin = this.host.createDialog(hInstance, frameTpl, hwndParent, 0, 0);
		frameWin.wndProc = this.host.frameProc;
		frameWin.extraBytes.delete(4);
		this.host.center(frameWin);
		const sheet: Sheet = { frame: frameWin.hwnd, flags, wide, wizard, pages, cur: -1, pageX: dluX(pageX), pageY: dluY(pageY), result: null, restart: 0, changed: new Set() };
		this.sheets.set(sheet.frame, sheet);

		const tab = this.child(sheet, ID_TAB);
		if (tab) tab.tabs = { items: pages.map((p) => p.title), selectedIndex: cur };
		const apply = this.child(sheet, ID_APPLY);
		if (apply) apply.enabled = false;
		const finish = this.child(sheet, ID_FINISH);
		if (finish) finish.visible = (flags & PSH_WIZARDHASFINISH) !== 0;
		if (finish && (flags & PSH_WIZARDHASFINISH) !== 0) this.moveFinishBeside(sheet);

		if (pfnCallback !== 0) await this.host.invoke(pfnCallback, sheet.frame, 1 /* PSCB_INITIALIZED */, 0, 0);
		if (!(await this.activate(sheet, cur, 1))) await this.activate(sheet, 0, 1);
		this.host.emit();
		return sheet.frame;
	}

	// PROPSHEETPAGE (32-bit): dwSize, dwFlags, hInstance, pszTemplate or pResource, hIcon,
	// pszTitle, pfnDlgProc, lParam, pfnCallback
	private readPage(psp: number, wide: boolean): SheetPage | null {
		const { mem } = this.host;
		const flags = mem.readU32(psp + 4);
		const hInstance = mem.readU32(psp + 8);
		const tplRef = mem.readU32(psp + 12);
		const tpl = (flags & PSP_DLGINDIRECT) !== 0 ? this.host.parseTemplateAt(tplRef) : this.host.loadTemplate(hInstance, tplRef, wide);
		if (!tpl) return null;
		const pszTitle = mem.readU32(psp + 20);
		let title = tpl.title;
		if ((flags & PSP_USETITLE) !== 0 && pszTitle !== 0) {
			title = pszTitle < 0x10000 ? this.host.loadString(hInstance, pszTitle, wide) || title : this.host.readStr(pszTitle, wide);
		}
		return { psp, hInstance, tpl, dlgProc: mem.readU32(psp + 24), resId: (flags & PSP_DLGINDIRECT) === 0 && tplRef < 0x10000 ? tplRef : 0, title, hwnd: 0 };
	}

	private child(sheet: Sheet, id: number): SheetWindow | undefined {
		for (const w of this.host.windows.values()) if (w.parentHwnd === sheet.frame && w.controlId === id && !sheet.pages.some((p) => p.hwnd === w.hwnd)) return w;
		return undefined;
	}

	private moveFinishBeside(sheet: Sheet): void {
		// PSH_WIZARDHASFINISH: Finish sits left of Cancel and Back/Next move left of it
		const finish = this.child(sheet, ID_FINISH);
		const next = this.child(sheet, ID_NEXT);
		const back = this.child(sheet, ID_BACK);
		if (!finish || !next || !back) return;
		const step = next.width + dluX(4);
		next.x -= step;
		back.x -= step;
	}

	private async ensurePage(sheet: Sheet, page: SheetPage): Promise<boolean> {
		if (page.hwnd !== 0) return true;
		const { mem } = this.host;
		const pspFlags = mem.readU32(page.psp + 4);
		const cb = (pspFlags & PSP_USECALLBACK) !== 0 ? mem.readU32(page.psp + 32) : 0;
		if (cb !== 0 && (await this.host.invoke(cb, 0, 2 /* PSPCB_CREATE */, page.psp, 0)) === 0) return false;
		const tpl: ParsedDialogTemplate = { ...page.tpl, x: 0, y: 0, style: ((page.tpl.style & ~(WS_POPUP | WS_CAPTION | WS_THICKFRAME | WS_VISIBLE)) | WS_CHILD) >>> 0 };
		const win = this.host.createDialog(page.hInstance, tpl, sheet.frame, page.dlgProc, page.psp);
		win.x = sheet.pageX;
		win.y = sheet.pageY;
		win.visible = false;
		page.hwnd = win.hwnd;
		if (page.dlgProc !== 0) await this.host.invoke(page.dlgProc, page.hwnd, WM_INITDIALOG, 0, page.psp);
		return true;
	}

	// WM_NOTIFY with a PSHNOTIFY; the page answers through DWL_MSGRESULT
	private async notify(sheet: Sheet, page: SheetPage, code: number, lParam = 0): Promise<number> {
		const win = this.host.windows.get(page.hwnd);
		if (!win || page.dlgProc === 0) return 0;
		const { mem } = this.host;
		const nm = mem.heapAlloc(16, true);
		mem.writeU32(nm, sheet.frame);
		mem.writeU32(nm + 4, 0);
		mem.writeU32(nm + 8, code >>> 0);
		mem.writeU32(nm + 12, lParam >>> 0);
		win.extraBytes.set(0, 0);
		await this.host.invoke(page.dlgProc, page.hwnd, WM_NOTIFY, 0, nm);
		mem.heapFree(nm);
		return (win.extraBytes.get(0) ?? 0) | 0;
	}

	// shows page index (or the next one PSN_SETACTIVE accepts, walking in dir)
	private async activate(sheet: Sheet, index: number, dir: number): Promise<boolean> {
		let i = index;
		for (let guard = 0; guard < sheet.pages.length * 2 && i >= 0 && i < sheet.pages.length; guard++) {
			const page = sheet.pages[i];
			if (!(await this.ensurePage(sheet, page))) {
				i += dir;
				continue;
			}
			const r = await this.notify(sheet, page, PSN_SETACTIVE);
			if (r === 0) {
				const old = sheet.pages[sheet.cur];
				if (old && old !== page) {
					const w = this.host.windows.get(old.hwnd);
					if (w) w.visible = false;
				}
				const w = this.host.windows.get(page.hwnd);
				if (w) w.visible = true;
				sheet.cur = i;
				const tab = this.child(sheet, ID_TAB);
				if (tab?.tabs) tab.tabs.selectedIndex = i;
				this.host.emit();
				return true;
			}
			const target = r === -1 ? -1 : sheet.pages.findIndex((p) => p.resId === r);
			i = target >= 0 && target !== i ? target : i + dir;
		}
		return false;
	}

	private finish(sheet: Sheet, result: number): void {
		sheet.result = result > 0 && sheet.restart > 0 ? sheet.restart : result;
		this.host.end(sheet.frame, sheet.result);
	}

	private async wizardStep(sheet: Sheet, code: number, dir: number): Promise<void> {
		const page = sheet.pages[sheet.cur];
		if (!page) return;
		const r = await this.notify(sheet, page, code);
		if (r === -1) return;
		const target = r !== 0 ? sheet.pages.findIndex((p) => p.resId === r) : -1;
		await this.activate(sheet, target >= 0 ? target : sheet.cur + dir, dir);
	}

	private async apply(sheet: Sheet, closing: boolean): Promise<boolean> {
		const cur = sheet.pages[sheet.cur];
		if (cur && (await this.notify(sheet, cur, PSN_KILLACTIVE)) !== 0) return false;
		for (const page of sheet.pages) {
			if (page.hwnd === 0) continue;
			if ((await this.notify(sheet, page, PSN_APPLY, closing ? 1 : 0)) !== 0) return false;
		}
		sheet.changed.clear();
		const apply = this.child(sheet, ID_APPLY);
		if (apply) apply.enabled = false;
		return true;
	}

	private async cancel(sheet: Sheet): Promise<void> {
		const cur = sheet.pages[sheet.cur];
		if (cur && (await this.notify(sheet, cur, PSN_QUERYCANCEL)) !== 0) return;
		for (const page of sheet.pages) if (page.hwnd !== 0) await this.notify(sheet, page, PSN_RESET);
		this.finish(sheet, 0);
	}

	private async command(sheet: Sheet, id: number): Promise<void> {
		switch (id) {
			case ID_BACK:
				return this.wizardStep(sheet, PSN_WIZBACK, -1);
			case ID_NEXT:
				return this.wizardStep(sheet, PSN_WIZNEXT, 1);
			case ID_FINISH: {
				const page = sheet.pages[sheet.cur];
				if (page && (await this.notify(sheet, page, PSN_WIZFINISH)) !== 0) return;
				return this.finish(sheet, 1);
			}
			case IDOK:
				if (await this.apply(sheet, true)) this.finish(sheet, 1);
				return;
			case ID_APPLY:
				await this.apply(sheet, false);
				return;
			case IDCANCEL:
				return this.cancel(sheet);
			case IDHELP: {
				const page = sheet.pages[sheet.cur];
				if (page) await this.notify(sheet, page, PSN_HELP);
				return;
			}
		}
	}

	private setWizButtons(sheet: Sheet, flags: number): void {
		const back = this.child(sheet, ID_BACK);
		const next = this.child(sheet, ID_NEXT);
		const finish = this.child(sheet, ID_FINISH);
		if (back) back.enabled = (flags & 1) !== 0;
		const wantsFinish = (flags & (4 | 8)) !== 0; // PSWIZB_FINISH | PSWIZB_DISABLEDFINISH
		const always = (sheet.flags & PSH_WIZARDHASFINISH) !== 0;
		if (next) {
			next.visible = always || !wantsFinish;
			next.enabled = (flags & 2) !== 0;
		}
		if (finish) {
			finish.visible = always || wantsFinish;
			finish.enabled = always ? (flags & 8) === 0 : (flags & 4) !== 0;
		}
		this.host.emit();
	}

	private pageFromHandle(sheet: Sheet, hpage: number): number {
		return sheet.pages.findIndex((p) => p.psp === hpage);
	}

	private async removePage(sheet: Sheet, index: number): Promise<void> {
		const page = sheet.pages[index];
		if (!page) return;
		if (page.hwnd !== 0) this.host.windows.delete(page.hwnd);
		sheet.pages.splice(index, 1);
		const tab = this.child(sheet, ID_TAB);
		if (tab?.tabs) tab.tabs.items.splice(index, 1);
		if (index === sheet.cur) {
			sheet.cur = -1;
			await this.activate(sheet, Math.min(index, sheet.pages.length - 1), 1);
		} else if (index < sheet.cur) {
			sheet.cur--;
		}
		this.host.emit();
	}

	async frameProc(hwnd: number, msg: number, wParam: number, lParam: number): Promise<number> {
		const sheet = this.sheets.get(hwnd);
		if (!sheet || sheet.result !== null) return 0;
		const { mem } = this.host;
		switch (msg) {
			case WM_COMMAND:
				await this.command(sheet, wParam & 0xffff);
				return 0;
			case WM_CLOSE:
				await this.cancel(sheet);
				return 0;
			case WM_NOTIFY: {
				if (lParam === 0 || (mem.readI32(lParam + 8) | 0) !== TCN_SELCHANGE) return 0;
				const tab = this.child(sheet, ID_TAB);
				const want = tab?.tabs?.selectedIndex ?? sheet.cur;
				if (want === sheet.cur) return 0;
				const cur = sheet.pages[sheet.cur];
				if (cur && (await this.notify(sheet, cur, PSN_KILLACTIVE)) !== 0) {
					if (tab?.tabs) tab.tabs.selectedIndex = sheet.cur;
					this.host.emit();
					return 0;
				}
				if (!(await this.activate(sheet, want, 1)) && tab?.tabs) tab.tabs.selectedIndex = sheet.cur;
				return 0;
			}
			case 0x0465: { // PSM_SETCURSEL
				const index = lParam !== 0 ? this.pageFromHandle(sheet, lParam) : wParam | 0;
				return (await this.activate(sheet, index, 1)) ? 1 : 0;
			}
			case 0x0466: // PSM_REMOVEPAGE
				await this.removePage(sheet, lParam !== 0 ? this.pageFromHandle(sheet, lParam) : wParam | 0);
				return 0;
			case 0x0467: // PSM_ADDPAGE
			case 0x0477: { // PSM_INSERTPAGE
				const page = lParam !== 0 && mem.readU32(lParam) >= 40 ? this.readPage(lParam, sheet.wide) : null;
				if (!page) return 0;
				const at = msg === 0x0477 ? Math.min(sheet.pages.length, wParam < 0x10000 ? wParam : this.pageFromHandle(sheet, wParam) + 1) : sheet.pages.length;
				sheet.pages.splice(at, 0, page);
				const tab = this.child(sheet, ID_TAB);
				if (tab?.tabs) tab.tabs.items.splice(at, 0, page.title);
				if (at <= sheet.cur) sheet.cur++;
				this.host.emit();
				return 1;
			}
			case 0x0468: { // PSM_CHANGED
				sheet.changed.add(wParam);
				const apply = this.child(sheet, ID_APPLY);
				if (apply) apply.enabled = true;
				this.host.emit();
				return 0;
			}
			case 0x046d: { // PSM_UNCHANGED
				sheet.changed.delete(wParam);
				const apply = this.child(sheet, ID_APPLY);
				if (apply && sheet.changed.size === 0) apply.enabled = false;
				this.host.emit();
				return 0;
			}
			case 0x0469: // PSM_RESTARTWINDOWS
				sheet.restart = Math.max(sheet.restart, 2);
				return 0;
			case 0x046a: // PSM_REBOOTSYSTEM
				sheet.restart = 3;
				return 0;
			case 0x046b: { // PSM_CANCELTOCLOSE
				const cancel = this.child(sheet, IDCANCEL);
				if (cancel) cancel.text = 'Close';
				const ok = this.child(sheet, IDOK);
				if (ok) ok.enabled = false;
				this.host.emit();
				return 0;
			}
			case 0x046c: { // PSM_QUERYSIBLINGS
				for (const page of sheet.pages) {
					if (page.hwnd === 0 || page.dlgProc === 0) continue;
					const r = await this.host.invoke(page.dlgProc, page.hwnd, msg, wParam, lParam);
					if (r !== 0) return r;
				}
				return 0;
			}
			case 0x046e: // PSM_APPLY
				return (await this.apply(sheet, false)) ? 1 : 0;
			case 0x046f: // PSM_SETTITLEA
			case 0x0478: { // PSM_SETTITLEW
				const frame = this.host.windows.get(sheet.frame);
				const text = lParam < 0x10000 ? '' : this.host.readStr(lParam, msg === 0x0478);
				if (frame) frame.text = (wParam & PSH_PROPTITLE) !== 0 ? `${text} Properties` : text;
				this.host.emit();
				return 0;
			}
			case 0x0470: // PSM_SETWIZBUTTONS
				this.setWizButtons(sheet, lParam);
				return 0;
			case 0x0471: { // PSM_PRESSBUTTON
				const ids = [ID_BACK, ID_NEXT, ID_FINISH, IDOK, ID_APPLY, IDCANCEL, IDHELP];
				const id = ids[wParam];
				if (id !== undefined) this.host.post(sheet.frame, WM_COMMAND, id, 0);
				return 0;
			}
			case 0x0472: { // PSM_SETCURSELID
				const index = sheet.pages.findIndex((p) => p.resId === lParam);
				return index >= 0 && (await this.activate(sheet, index, 1)) ? 1 : 0;
			}
			case 0x0473: // PSM_SETFINISHTEXTA
			case 0x0479: { // PSM_SETFINISHTEXTW
				const finish = this.child(sheet, ID_FINISH);
				const back = this.child(sheet, ID_BACK);
				const next = this.child(sheet, ID_NEXT);
				if (finish) {
					finish.text = lParam >= 0x10000 ? this.host.readStr(lParam, msg === 0x0479) : finish.text;
					finish.visible = true;
					finish.enabled = true;
				}
				if (back) back.visible = false;
				if (next) next.visible = false;
				this.host.emit();
				return 0;
			}
			case 0x0474: // PSM_GETTABCONTROL
				return this.child(sheet, ID_TAB)?.hwnd ?? 0;
			case 0x0476: // PSM_GETCURRENTPAGEHWND
				return sheet.pages[sheet.cur]?.hwnd ?? 0;
			case 0x0481: // PSM_HWNDTOINDEX
				return sheet.pages.findIndex((p) => p.hwnd === wParam);
			case 0x0482: // PSM_INDEXTOHWND
				return sheet.pages[wParam]?.hwnd ?? 0;
			case 0x0483: // PSM_PAGETOINDEX
				return this.pageFromHandle(sheet, lParam);
			case 0x0484: // PSM_INDEXTOPAGE
				return sheet.pages[wParam]?.psp ?? 0;
			case 0x0485: // PSM_IDTOINDEX
				return sheet.pages.findIndex((p) => p.resId === lParam);
			case 0x0486: // PSM_INDEXTOID
				return sheet.pages[wParam]?.resId ?? 0;
			case 0x0487: // PSM_GETRESULT
				return sheet.result ?? -1;
		}
		return 0;
	}
}
