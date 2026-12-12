// Boot accelerator helper for Windows 2000 and XP, which have no delayed auto-start and no
// Image File Execution Options PerfOptions. The boot accelerator plans write this DLL over a
// dead file in the guest and add a Run entry `rundll32.exe <file>,Run`, so explorer starts it
// right after the shell comes up. Its Run export:
//   1. finds the shell process (GetShellWindow, retried for up to 10 s) and raises it to
//      ABOVE_NORMAL_PRIORITY_CLASS for `boostMs`, then puts it back to NORMAL;
//   2. for each group in order: sleeps `delayMs`, then StartServiceA on each named service
//      (the plan has set them to demand start, Start=3).
// The code is position independent (it finds its own base with call/pop) and the DLL has an
// empty relocation block, so the loader can map it anywhere in rundll32. Runs as the logged
// on user: on these guests that is Administrator, which may start services.

import { peChecksum } from './stubDllBuilder';

export interface BootHelperGroup {
	delayMs: number;
	services: string[];
}

export interface BootHelperOptions {
	boostMs: number;
	groups: BootHelperGroup[];
}

const SECTION_RVA = 0x1000;
const FILE_ALIGN = 0x200;
const IMAGE_BASE = 0x6f000000;

const IMPORTS: Record<string, string[]> = {
	'kernel32.dll': ['Sleep', 'OpenProcess', 'SetPriorityClass', 'CloseHandle'],
	'user32.dll': ['GetShellWindow', 'GetWindowThreadProcessId'],
	'advapi32.dll': ['OpenSCManagerA', 'OpenServiceA', 'StartServiceA', 'CloseServiceHandle'],
};

const PROCESS_SET_INFORMATION = 0x200;
const ABOVE_NORMAL_PRIORITY_CLASS = 0x8000;
const NORMAL_PRIORITY_CLASS = 0x20;
const SC_MANAGER_CONNECT = 1;
const SERVICE_START = 0x10;

// tiny x86 emitter: labels resolve to section RVAs, rel32 jumps are patched at the end
class Asm {
	readonly bytes: number[] = [];
	private readonly labels = new Map<string, number>();
	private readonly rel: { at: number; label: string }[] = [];
	private readonly abs: { at: number; label: string }[] = [];

	constructor(readonly baseRva: number) {}

	get rva(): number {
		return this.baseRva + this.bytes.length;
	}

	label(name: string): void {
		this.labels.set(name, this.rva);
	}

	b(...v: number[]): void {
		this.bytes.push(...v);
	}

	d32(v: number): void {
		this.b(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
	}

	// a 32-bit field holding the RVA of `label` (used as [ebx + rva] with ebx = image base)
	rvaOf(label: string): void {
		this.abs.push({ at: this.bytes.length, label });
		this.d32(0);
	}

	jcc(op: number, label: string): void {
		this.b(0x0f, op);
		this.rel.push({ at: this.bytes.length, label });
		this.d32(0);
	}

	jmp(label: string): void {
		this.b(0xe9);
		this.rel.push({ at: this.bytes.length, label });
		this.d32(0);
	}

	// call dword [ebx + rva(label)]
	callIat(fn: string): void {
		this.b(0xff, 0x93);
		this.rvaOf(`iat:${fn}`);
	}

	define(name: string, rva: number): void {
		this.labels.set(name, rva);
	}

	addr(name: string): number {
		const v = this.labels.get(name);
		if (v === undefined) throw new Error(`bootHelperDll: undefined label ${name}`);
		return v;
	}

	resolve(): void {
		const put = (at: number, v: number) => {
			this.bytes[at] = v & 0xff;
			this.bytes[at + 1] = (v >>> 8) & 0xff;
			this.bytes[at + 2] = (v >>> 16) & 0xff;
			this.bytes[at + 3] = (v >>> 24) & 0xff;
		};
		for (const r of this.rel) put(r.at, this.addr(r.label) - (this.baseRva + r.at + 4));
		for (const r of this.abs) put(r.at, this.addr(r.label));
	}
}

function emitCode(a: Asm, boostMs: number): void {
	// DllMain: return TRUE
	a.label('DllMain');
	a.b(0xb8);
	a.d32(1);
	a.b(0xc2, 0x0c, 0x00);

	// void CALLBACK Run(HWND, HINSTANCE, LPSTR, int)
	a.label('Run');
	a.b(0x53, 0x56, 0x57, 0x55); // push ebx, esi, edi, ebp
	a.b(0xe8);
	a.d32(0); // call next
	a.label('next');
	a.b(0x5b); // pop ebx
	a.b(0x81, 0xeb); // sub ebx, rva(next)  -> ebx = image base
	a.rvaOf('next');

	a.b(0xbf);
	a.d32(20); // mov edi, 20 tries
	a.label('wait');
	a.callIat('GetShellWindow');
	a.b(0x85, 0xc0); // test eax, eax
	a.jcc(0x85, 'gotShell');
	a.b(0x68);
	a.d32(500);
	a.callIat('Sleep');
	a.b(0x4f); // dec edi
	a.jcc(0x85, 'wait');
	a.jmp('services');

	a.label('gotShell');
	a.b(0x8d, 0x8b); // lea ecx, [ebx + rva(pid)]
	a.rvaOf('pid');
	a.b(0x51, 0x50); // push ecx; push eax
	a.callIat('GetWindowThreadProcessId');
	a.b(0xff, 0xb3); // push dword [ebx + rva(pid)]
	a.rvaOf('pid');
	a.b(0x6a, 0x00); // push FALSE
	a.b(0x68);
	a.d32(PROCESS_SET_INFORMATION);
	a.callIat('OpenProcess');
	a.b(0x8b, 0xf0); // mov esi, eax
	a.b(0x85, 0xc0);
	a.jcc(0x84, 'services');
	a.b(0x68);
	a.d32(ABOVE_NORMAL_PRIORITY_CLASS);
	a.b(0x56); // push esi
	a.callIat('SetPriorityClass');
	a.b(0x68);
	a.d32(boostMs);
	a.callIat('Sleep');
	a.b(0x68);
	a.d32(NORMAL_PRIORITY_CLASS);
	a.b(0x56);
	a.callIat('SetPriorityClass');
	a.b(0x56);
	a.callIat('CloseHandle');

	a.label('services');
	a.b(0x8d, 0xb3); // lea esi, [ebx + rva(table)]
	a.rvaOf('table');
	a.label('group');
	a.b(0xad); // lodsd: delay
	a.b(0x83, 0xf8, 0xff); // cmp eax, -1
	a.jcc(0x84, 'done');
	a.b(0x50); // push eax
	a.callIat('Sleep');
	a.label('name');
	a.b(0x80, 0x3e, 0x00); // cmp byte [esi], 0
	a.jcc(0x84, 'endGroup');
	a.b(0x6a, SC_MANAGER_CONNECT, 0x6a, 0x00, 0x6a, 0x00);
	a.callIat('OpenSCManagerA');
	a.b(0x8b, 0xe8); // mov ebp, eax
	a.b(0x85, 0xc0);
	a.jcc(0x84, 'skipName');
	a.b(0x6a, SERVICE_START, 0x56, 0x55); // push SERVICE_START; push esi; push ebp
	a.callIat('OpenServiceA');
	a.b(0x8b, 0xf8); // mov edi, eax
	a.b(0x85, 0xc0);
	a.jcc(0x84, 'closeScm');
	a.b(0x6a, 0x00, 0x6a, 0x00, 0x57); // StartServiceA(svc, 0, NULL)
	a.callIat('StartServiceA');
	a.b(0x57);
	a.callIat('CloseServiceHandle');
	a.label('closeScm');
	a.b(0x55);
	a.callIat('CloseServiceHandle');
	a.label('skipName');
	a.label('skipLoop');
	a.b(0xac, 0x84, 0xc0); // lodsb; test al, al
	a.jcc(0x85, 'skipLoop');
	a.jmp('name');
	a.label('endGroup');
	a.b(0x46); // inc esi past the empty name
	a.jmp('group');
	a.label('done');
	a.b(0x5d, 0x5f, 0x5e, 0x5b); // pop ebp, edi, esi, ebx
	a.b(0xc2, 0x10, 0x00); // ret 16
}

function w16(b: Uint8Array, o: number, v: number): void {
	b[o] = v & 0xff;
	b[o + 1] = (v >>> 8) & 0xff;
}

function w32(b: Uint8Array, o: number, v: number): void {
	w16(b, o, v & 0xffff);
	w16(b, o + 2, (v >>> 16) & 0xffff);
}

function ascii(s: string): number[] {
	const out: number[] = [];
	for (const c of s) {
		const x = c.charCodeAt(0);
		if (x < 0x20 || x > 0x7e) throw new Error(`bootHelperDll: non-ASCII name ${JSON.stringify(s)}`);
		out.push(x);
	}
	out.push(0);
	return out;
}

export function buildBootHelperDll(options: BootHelperOptions): Uint8Array {
	const a = new Asm(SECTION_RVA);
	emitCode(a, options.boostMs);
	const align4 = () => {
		while (a.bytes.length % 4) a.b(0);
	};
	align4();

	// data: the shell pid and the service table (u32 delay, names, empty name; u32 -1 ends it)
	a.label('pid');
	a.d32(0);
	a.label('table');
	for (const g of options.groups) {
		a.d32(g.delayMs >>> 0);
		for (const s of g.services) a.b(...ascii(s));
		a.b(0);
	}
	a.d32(0xffffffff);
	align4();

	// import directory: descriptors, then per DLL the lookup table, IAT, hint/name entries
	const dlls = Object.keys(IMPORTS);
	const descRva = a.rva;
	const desc = a.bytes.length;
	for (let i = 0; i <= dlls.length; i++) for (let j = 0; j < 20; j++) a.b(0);
	const iatStart = a.rva;
	const thunks: { dll: number; ilt: number; iat: number }[] = [];
	for (let d = 0; d < dlls.length; d++) {
		const fns = IMPORTS[dlls[d]];
		const ilt = a.bytes.length;
		for (let i = 0; i <= fns.length; i++) a.d32(0);
		const iat = a.bytes.length;
		fns.forEach((fn, i) => a.define(`iat:${fn}`, a.baseRva + iat + i * 4));
		for (let i = 0; i <= fns.length; i++) a.d32(0);
		thunks.push({ dll: d, ilt, iat });
	}
	const iatEnd = a.rva;
	const put = (at: number, v: number) => {
		a.bytes[at] = v & 0xff;
		a.bytes[at + 1] = (v >>> 8) & 0xff;
		a.bytes[at + 2] = (v >>> 16) & 0xff;
		a.bytes[at + 3] = (v >>> 24) & 0xff;
	};
	for (const t of thunks) {
		const fns = IMPORTS[dlls[t.dll]];
		fns.forEach((fn, i) => {
			if (a.bytes.length % 2) a.b(0);
			const hint = a.rva;
			a.b(0, 0, ...ascii(fn));
			put(t.ilt + i * 4, hint);
			put(t.iat + i * 4, hint);
		});
		const nameRva = a.rva;
		a.b(...ascii(dlls[t.dll]));
		const d = desc + t.dll * 20;
		put(d, a.baseRva + t.ilt);
		put(d + 12, nameRva);
		put(d + 16, a.baseRva + t.iat);
	}
	align4();

	// export directory with the one Run export
	const expRva = a.rva;
	const exp = a.bytes.length;
	for (let i = 0; i < 40; i++) a.b(0);
	const funcs = a.rva;
	a.rvaOf('Run');
	const names = a.rva;
	a.d32(0);
	const ords = a.rva;
	a.b(0, 0);
	const runName = a.rva;
	a.b(...ascii('Run'));
	const dllName = a.rva;
	a.b(...ascii('vibeboot.dll'));
	put(exp + 12, dllName);
	put(exp + 16, 1); // ordinal base
	put(exp + 20, 1);
	put(exp + 24, 1);
	put(exp + 28, funcs);
	put(exp + 32, names);
	put(exp + 36, ords);
	put(names - a.baseRva, runName);
	const expSize = a.rva - expRva;
	align4();

	// an empty relocation block: the code needs no fixups, but an image without a relocation
	// directory fails to load when its preferred base is taken
	const relocRva = a.rva;
	a.d32(SECTION_RVA);
	a.d32(8);

	a.resolve();
	const raw = Math.ceil(a.bytes.length / FILE_ALIGN) * FILE_ALIGN;
	const out = new Uint8Array(FILE_ALIGN + raw);
	out.set(a.bytes, FILE_ALIGN);

	// DOS header, PE signature, COFF header
	out[0] = 0x4d;
	out[1] = 0x5a;
	w32(out, 0x3c, 0x40);
	const pe = 0x40;
	out.set([0x50, 0x45, 0, 0], pe);
	w16(out, pe + 4, 0x14c);
	w16(out, pe + 6, 1);
	w16(out, pe + 20, 0xe0);
	// executable image, 32-bit machine, DLL
	w16(out, pe + 22, 0x2102);
	const opt = pe + 24;
	w16(out, opt, 0x10b);
	out[opt + 2] = 6;
	w32(out, opt + 4, raw);
	w32(out, opt + 16, a.addr('DllMain'));
	w32(out, opt + 20, SECTION_RVA);
	w32(out, opt + 24, SECTION_RVA);
	w32(out, opt + 28, IMAGE_BASE);
	w32(out, opt + 32, 0x1000);
	w32(out, opt + 36, FILE_ALIGN);
	w16(out, opt + 40, 4);
	w16(out, opt + 48, 4);
	const imageSize = SECTION_RVA + Math.ceil(a.bytes.length / 0x1000) * 0x1000;
	w32(out, opt + 56, imageSize);
	w32(out, opt + 60, FILE_ALIGN);
	w16(out, opt + 68, 2); // GUI subsystem
	w32(out, opt + 72, 0x100000);
	w32(out, opt + 76, 0x1000);
	w32(out, opt + 80, 0x100000);
	w32(out, opt + 84, 0x1000);
	w32(out, opt + 92, 16);
	const dir = (i: number, rva: number, size: number) => {
		w32(out, opt + 96 + i * 8, rva);
		w32(out, opt + 100 + i * 8, size);
	};
	dir(0, expRva, expSize);
	dir(1, descRva, (dlls.length + 1) * 20);
	dir(5, relocRva, 8);
	dir(12, iatStart, iatEnd - iatStart);
	const sec = opt + 0xe0;
	out.set([0x2e, 0x74, 0x65, 0x78, 0x74], sec);
	w32(out, sec + 8, a.bytes.length);
	w32(out, sec + 12, SECTION_RVA);
	w32(out, sec + 16, raw);
	w32(out, sec + 20, FILE_ALIGN);
	// code, initialized data, execute, read, write (the IAT and the pid live here)
	w32(out, sec + 36, 0xe0000060);
	w32(out, opt + 64, peChecksum(out, opt + 64));
	return out;
}
