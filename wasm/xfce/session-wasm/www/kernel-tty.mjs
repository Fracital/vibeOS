// vibeOS process kernel: pseudo-terminals and pipes (the page side of
// wasm/xfce/session-wasm/proc/vibeos-kfd.c, used by proc-kernel.mjs).
//
// A Pty is a master/slave pair with a line discipline modelled on Linux's
// N_TTY: termios input processing (ICRNL, INLCR, IGNCR, ISTRIP), signal
// characters (VINTR, VQUIT, VSUSP) for the foreground process group,
// canonical mode with VERASE, VKILL, VWERASE, VREPRINT, VLNEXT, VEOF and
// VEOL, echo (ECHO, ECHOE, ECHOK, ECHOKE, ECHONL, ECHOCTL), output
// processing (OPOST, ONLCR), the window size with SIGWINCH, packet mode
// for the master (TIOCPKT, data packets) and hangup when either side's last
// holder closes. A Pipe is a 64 KiB byte stream with EOF and EPIPE.
//
// Numbers are those of the processes' libc (Emscripten's musl): Linux
// ioctl and termios values, WASI errno values.

export const E = {
	EAGAIN: 6, EBADF: 8, EINTR: 27, EINVAL: 28, EIO: 29, ENOTTY: 59, ENXIO: 60, EPERM: 63,
	EPIPE: 64, ESRCH: 71, ENOENT: 44, ENOEXEC: 45, EACCES: 2, ENOSYS: 52
};
export const SIG = { HUP: 1, INT: 2, QUIT: 3, PIPE: 13, CHLD: 17, CONT: 18, TSTP: 20, WINCH: 28 };
export const POLL = { IN: 1, OUT: 4, ERR: 8, HUP: 16, RDNORM: 64, WRNORM: 256 };
export const KIND = { PTM: 1, PTS: 2, PIPE_R: 3, PIPE_W: 4 };
export const IOC = {
	TCGETS: 0x5401, TCSETS: 0x5402, TCSETSW: 0x5403, TCSETSF: 0x5404, TCSBRK: 0x5409, TCXONC: 0x540a,
	TCFLSH: 0x540b, TIOCEXCL: 0x540c, TIOCNXCL: 0x540d, TIOCSCTTY: 0x540e, TIOCGPGRP: 0x540f,
	TIOCSPGRP: 0x5410, TIOCOUTQ: 0x5411, TIOCGWINSZ: 0x5413, TIOCSWINSZ: 0x5414, FIONREAD: 0x541b,
	TIOCPKT: 0x5420, TIOCNOTTY: 0x5422, TIOCGSID: 0x5429, TIOCGPTN: 0x80045430 | 0, TIOCSPTLCK: 0x40045431
};

// termios flags
const ISTRIP = 0o40, INLCR = 0o100, IGNCR = 0o200, ICRNL = 0o400, IXON = 0o2000, IUTF8 = 0o40000;
const OPOST = 0o1, ONLCR = 0o4;
const ISIG = 0o1, ICANON = 0o2, ECHO = 0o10, ECHOE = 0o20, ECHOK = 0o40, ECHONL = 0o100, NOFLSH = 0o200,
	ECHOCTL = 0o1000, ECHOKE = 0o4000, IEXTEN = 0o100000;
const VINTR = 0, VQUIT = 1, VERASE = 2, VKILL = 3, VEOF = 4, VTIME = 5, VMIN = 6, VSUSP = 10, VEOL = 11,
	VREPRINT = 12, VWERASE = 14, VLNEXT = 15, VEOL2 = 16;
const B38400 = 0o17, CS8 = 0o60, CREAD = 0o200, HUPCL = 0o2000;
const NCCS = 32;
const termiosSize = 60;
const ccOffset = 17;
const ispeedOffset = 52;
export const queueCap = 65536;
// the bytes of each direction a pty transcript keeps
export const transcriptCap = 1 << 20;

// a byte FIFO of chunks
export class ByteQueue {
	constructor() {
		this.chunks = [];
		this.length = 0;
	}

	push(bytes) {
		if(bytes.length === 0)return;
		this.chunks.push(bytes);
		this.length += bytes.length;
	}

	take(max) {
		const n = Math.min(max, this.length);
		const out = new Uint8Array(n);
		let at = 0;
		while(at < n) {
			const chunk = this.chunks[0];
			const k = Math.min(chunk.length, n - at);
			out.set(chunk.subarray(0, k), at);
			at += k;
			if(k === chunk.length)this.chunks.shift();
			else this.chunks[0] = chunk.subarray(k);
		}
		this.length -= n;
		return out;
	}

	clear() {
		this.chunks = [];
		this.length = 0;
	}
}

// the Linux defaults of a new pty (drivers/tty/tty_io.c tty_std_termios,
// with IUTF8 as a UTF-8 system sets it)
function defaultTermios() {
	const cc = new Uint8Array(NCCS);
	cc[VINTR] = 3;
	cc[VQUIT] = 0x1c;
	cc[VERASE] = 0x7f;
	cc[VKILL] = 0x15;
	cc[VEOF] = 4;
	cc[VTIME] = 0;
	cc[VMIN] = 1;
	cc[8] = 0x11;	// VSTART
	cc[9] = 0x13;	// VSTOP
	cc[VSUSP] = 0x1a;
	cc[VREPRINT] = 0x12;
	cc[13] = 0x0f;	// VDISCARD
	cc[VWERASE] = 0x17;
	cc[VLNEXT] = 0x16;
	return {
		iflag: ICRNL | IXON | IUTF8,
		oflag: OPOST | ONLCR,
		cflag: B38400 | CS8 | CREAD | HUPCL,
		lflag: ISIG | ICANON | ECHO | ECHOE | ECHOK | ECHOCTL | ECHOKE | IEXTEN,
		line: 0,
		cc,
		ispeed: B38400,
		ospeed: B38400
	};
}

export function encodeTermios(t) {
	const out = new Uint8Array(termiosSize);
	const v = new DataView(out.buffer);
	v.setUint32(0, t.iflag, true);
	v.setUint32(4, t.oflag, true);
	v.setUint32(8, t.cflag, true);
	v.setUint32(12, t.lflag, true);
	out[16] = t.line;
	out.set(t.cc, ccOffset);
	v.setUint32(ispeedOffset, t.ispeed, true);
	v.setUint32(ispeedOffset + 4, t.ospeed, true);
	return out;
}

export function decodeTermios(bytes) {
	const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	return {
		iflag: v.getUint32(0, true),
		oflag: v.getUint32(4, true),
		cflag: v.getUint32(8, true),
		lflag: v.getUint32(12, true),
		line: bytes[16],
		cc: bytes.slice(ccOffset, ccOffset + NCCS),
		ispeed: v.getUint32(ispeedOffset, true),
		ospeed: v.getUint32(ispeedOffset + 4, true)
	};
}

const int32 = (n)=>new Uint8Array(new Int32Array([n]).buffer);

// one end of a kernel object: what a process fd refers to
export class Endpoint {
	constructor(id, kind, obj) {
		this.id = id;
		this.kind = kind;
		this.obj = obj;
		this.holders = new Set();
		this.everHeld = false;
		this.readers = [];
		this.writers = [];
		this.sent = new Map();
	}
}

export class Pipe {
	constructor(kernel, readId, writeId) {
		this.kernel = kernel;
		this.buf = new ByteQueue();
		this.r = new Endpoint(readId, KIND.PIPE_R, this);
		this.w = new Endpoint(writeId, KIND.PIPE_W, this);
	}

	endpoints() {
		return [this.r, this.w];
	}

	mask(ep) {
		if(ep === this.r) {
			let m = 0;
			if(this.buf.length > 0)m |= POLL.IN | POLL.RDNORM;
			if(this.w.holders.size === 0 && this.w.everHeld)m |= POLL.HUP | POLL.IN;
			return m;
		}
		let m = 0;
		if(this.r.holders.size === 0)m |= POLL.ERR | POLL.OUT | POLL.WRNORM;
		else if(this.buf.length < queueCap)m |= POLL.OUT | POLL.WRNORM;
		return m;
	}

	// returns { value, bytes } or null (would block)
	read(ep, max, nonblock) {
		if(ep !== this.r)return { value: -E.EBADF };
		if(max===0)return {value:0,bytes:new Uint8Array()};
		if(this.buf.length > 0) {
			const bytes = this.buf.take(max);
			return { value: bytes.length, bytes };
		}
		if(this.w.holders.size === 0)return { value: 0 };
		return nonblock ? { value: -E.EAGAIN } : null;
	}

	write(ep, bytes, nonblock, writer) {
		if(ep !== this.w)return { value: -E.EBADF };
		if(this.r.holders.size === 0) {
			this.kernel.deliverTo(writer, SIG.PIPE);
			return { value: -E.EPIPE };
		}
		const room = queueCap - this.buf.length;
		if(room <= 0)return nonblock ? { value: -E.EAGAIN } : null;
		const n = Math.min(room, bytes.length);
		this.buf.push(bytes.slice(0, n));
		return { value: n };
	}

	ioctl(ep, req) {
		if(req === IOC.FIONREAD)return { value: 0, bytes: int32(ep === this.r ? this.buf.length : 0) };
		return { value: -E.ENOTTY };
	}

	released() {}
}

export class Pty {
	constructor(kernel, index, masterId, slaveId) {
		this.kernel = kernel;
		this.index = index;
		this.m = new Endpoint(masterId, KIND.PTM, this);
		this.s = new Endpoint(slaveId, KIND.PTS, this);
		this.termios = defaultTermios();
		this.winsize = { rows: 24, cols: 80, xpixel: 0, ypixel: 0 };
		this.lines = [];		// canonical mode: complete lines for the slave
		this.canon = [];		// the line being edited
		this.raw = new ByteQueue();	// non-canonical input
		this.out = new ByteQueue();	// slave output and echo for the master
		this.lnext = false;
		this.session = 0;
		this.fg = 0;
		this.locked = true;
		this.packet = false;
		this.hungUp = false;
		// what crossed the master side, for tests and debugging (the
		// kernel keeps it after the pty is gone): input written to the
		// master (keys, pastes), output the master read (what the
		// terminal shows), each bounded to the last transcriptCap bytes
		this.transcript = { pty: index, input: [], inputBytes: 0, output: [], outputBytes: 0 };
	}

	record(dir, bytes) {
		const t = this.transcript, list = t[dir], key = `${dir}Bytes`;
		list.push(bytes.slice());
		t[key] += bytes.length;
		while(t[key] > transcriptCap && list.length > 1)t[key] -= list.shift().length;
		this.kernel.onTranscript?.(t, dir, list[list.length - 1]);
	}

	endpoints() {
		return [this.m, this.s];
	}

	get masterOpen() {
		return this.m.holders.size > 0;
	}

	get slaveClosed() {
		return this.s.everHeld && this.s.holders.size === 0;
	}

	slaveReadable() {
		if(this.termios.lflag & ICANON)return this.lines.length > 0;
		const min = this.termios.cc[VMIN];
		return this.raw.length >= Math.max(1, min) || (min === 0 && this.raw.length > 0);
	}

	mask(ep) {
		let m = 0;
		if(ep === this.m) {
			if(this.out.length > 0)m |= POLL.IN | POLL.RDNORM;
			if(this.slaveClosed)m |= POLL.HUP | POLL.IN;
			if(!this.slaveClosed && this.inputRoom()>0)m |= POLL.OUT | POLL.WRNORM;
			return m;
		}
		if(this.slaveReadable())m |= POLL.IN | POLL.RDNORM;
		if(!this.masterOpen) {
			m |= POLL.HUP | POLL.IN;
			return m;
		}
		if(this.out.length < queueCap)m |= POLL.OUT | POLL.WRNORM;
		return m;
	}

	// ---- output side (slave writes, echo) ----

	opost(bytes) {
		const t = this.termios;
		if(!(t.oflag & OPOST) || !(t.oflag & ONLCR) || bytes.indexOf(10) < 0)return bytes;
		const out = [];
		bytes.forEach((c)=>{
			if(c === 10)out.push(13, 10);
			else out.push(c);
		});
		return Uint8Array.from(out);
	}

	emit(bytes) {
		this.out.push(this.opost(bytes));
	}

	echoChar(c) {
		const t = this.termios;
		if(!(t.lflag & ECHO)) {
			if(c === 10 && (t.lflag & ECHONL) && (t.lflag & ICANON))this.emit(Uint8Array.of(10));
			return;
		}
		if((t.lflag & ECHOCTL) && (c < 32 || c === 127) && c !== 9 && c !== 10)this.emit(Uint8Array.of(94, c === 127 ? 63 : c + 64));
		else this.emit(Uint8Array.of(c));
	}

	// columns a character took when echoed
	width(ch) {
		const c = ch[0];
		if(c === 9)return 1;
		if((c < 32 || c === 127) && (this.termios.lflag & ECHOCTL))return 2;
		return 1;
	}

	// the last character of the line being edited (UTF-8 aware with IUTF8)
	popChar() {
		if(this.canon.length === 0)return null;
		let at = this.canon.length - 1;
		if(this.termios.iflag & IUTF8)while(at > 0 && (this.canon[at] & 0xc0) === 0x80)at--;
		return this.canon.splice(at);
	}

	eraseChar(visual) {
		const ch = this.popChar();
		if(ch == null)return false;
		const t = this.termios;
		if((t.lflag & ECHO) && visual) {
			const w = this.width(ch);
			for(let i = 0; i < w; i++)this.emit(Uint8Array.of(8, 32, 8));
		}
		return true;
	}

	pushLine(withChar) {
		const line = Uint8Array.from(withChar == null ? this.canon : [...this.canon, withChar]);
		this.canon = [];
		this.lines.push(line);
	}

	flushInput() {
		this.lines = [];
		this.canon = [];
		this.raw.clear();
	}

	// ---- input side (master writes) ----

	input(bytes) {
		const t = this.termios;
		const cc = t.cc;
		const is = (c, v)=>cc[v] !== 0 && c === cc[v];
		for(let i = 0; i < bytes.length; i++) {
			let c = bytes[i];
			if(t.iflag & ISTRIP)c &= 0x7f;
			if(this.lnext) {
				this.lnext = false;
				if(t.lflag & ICANON)this.canon.push(c);
				else this.raw.push(Uint8Array.of(c));
				this.echoChar(c);
				continue;
			}
			if(c === 13) {
				if(t.iflag & IGNCR)continue;
				if(t.iflag & ICRNL)c = 10;
			} else if(c === 10 && (t.iflag & INLCR)) {
				c = 13;
			}
			if(t.lflag & ISIG) {
				const sig = is(c, VINTR) ? SIG.INT : is(c, VQUIT) ? SIG.QUIT : is(c, VSUSP) ? SIG.TSTP : 0;
				if(sig) {
					if(!(t.lflag & NOFLSH)) {
						this.flushInput();
						this.out.clear();
					}
					this.echoChar(c);
					if(this.fg)this.kernel.killpg(this.fg, sig);
					continue;
				}
			}
			if(t.lflag & ICANON) {
				if((t.lflag & IEXTEN) && is(c, VLNEXT)) {
					this.lnext = true;
					if((t.lflag & ECHO) && (t.lflag & ECHOCTL))this.emit(Uint8Array.of(94, 8));
					continue;
				}
				if(is(c, VERASE)) {
					this.eraseChar(t.lflag & ECHOE);
					if(!(t.lflag & ECHOE))this.echoChar(c);
					continue;
				}
				if(is(c, VKILL)) {
					if(t.lflag & ECHOKE) {
						while(this.eraseChar(true));
					} else {
						this.canon = [];
						this.echoChar(c);
						if(t.lflag & ECHOK)this.emit(Uint8Array.of(10));
					}
					continue;
				}
				if((t.lflag & IEXTEN) && is(c, VWERASE)) {
					while(this.canon.length > 0 && (this.canon[this.canon.length - 1] === 32 || this.canon[this.canon.length - 1] === 9))this.eraseChar(true);
					while(this.canon.length > 0 && this.canon[this.canon.length - 1] !== 32 && this.canon[this.canon.length - 1] !== 9)this.eraseChar(true);
					continue;
				}
				if((t.lflag & IEXTEN) && is(c, VREPRINT)) {
					this.echoChar(c);
					this.emit(Uint8Array.of(10));
					if(t.lflag & ECHO)this.emit(Uint8Array.from(this.canon));
					continue;
				}
				if(is(c, VEOF)) {
					// the line so far without the EOF character; an empty one
					// reads as end of file
					this.pushLine(null);
					continue;
				}
				if(c === 10 || is(c, VEOL) || ((t.lflag & IEXTEN) && is(c, VEOL2))) {
					this.pushLine(c);
					this.echoChar(c);
					continue;
				}
				this.canon.push(c);
				this.echoChar(c);
				continue;
			}
			this.raw.push(Uint8Array.of(c));
			this.echoChar(c);
		}
	}

	// ---- reads and writes ----

	read(ep, max, nonblock) {
		if(max===0)return {value:0,bytes:new Uint8Array()};
		if(ep === this.m) {
			const room = this.packet ? max - 1 : max;
			if(this.out.length > 0 && room > 0) {
				const data = this.out.take(room);
				this.record('output', data);
				if(!this.packet)return { value: data.length, bytes: data };
				const bytes = new Uint8Array(data.length + 1);
				bytes.set(data, 1);
				return { value: bytes.length, bytes };
			}
			if(this.slaveClosed)return { value: -E.EIO };
			return nonblock ? { value: -E.EAGAIN } : null;
		}
		if(this.termios.lflag & ICANON) {
			if(this.lines.length > 0) {
				const line = this.lines[0];
				if(line.length <= max) {
					this.lines.shift();
					return { value: line.length, bytes: line };
				}
				this.lines[0] = line.subarray(max);
				return { value: max, bytes: line.slice(0, max) };
			}
		} else if(this.raw.length > 0 && (this.raw.length >= this.termios.cc[VMIN] || this.termios.cc[VMIN] <= 1)) {
			const bytes = this.raw.take(max);
			return { value: bytes.length, bytes };
		}
		if(!this.masterOpen)return { value: 0 };
		if(!(this.termios.lflag & ICANON) && this.termios.cc[VMIN] === 0 && this.termios.cc[VTIME] === 0)return { value: 0 };
		return nonblock ? { value: -E.EAGAIN } : null;
	}

	inputRoom() {
		const queued=this.raw.length+this.canon.length+this.lines.reduce((n,line)=>n+Math.max(1,line.length),0);
		// Echo may expand a single control or erase byte. Leave room for
		// echo and its line-ending conversion, with a bounded input queue.
		const echo=(this.termios.lflag&(ECHO|ECHONL))?Math.floor((queueCap-this.out.length)/6):queueCap;
		return Math.max(0,Math.min(queueCap-queued,echo));
	}

	write(ep, bytes, nonblock) {
		if(ep === this.m) {
			if(this.slaveClosed)return {value:-E.EIO};
			if(!bytes.length)return {value:0};
			const n=Math.min(bytes.length,this.inputRoom());
			if(!n)return nonblock?{value:-E.EAGAIN}:null;
			const accepted=bytes.subarray(0,n);
			this.record('input', accepted);
			this.input(accepted);
			return { value: n };
		}
		if(!this.masterOpen)return { value: -E.EIO };
		const room = queueCap - this.out.length;
		if(room <= 0)return nonblock ? { value: -E.EAGAIN } : null;
		let n=Math.min(room,bytes.length);
		if((this.termios.oflag&(OPOST|ONLCR))===(OPOST|ONLCR)) {
			let cost=0,i=0;
			for(;i<n;i++){cost+=bytes[i]===10?2:1;if(cost>room)break;}
			n=i;
		}
		if(!n&&bytes.length)return nonblock?{value:-E.EAGAIN}:null;
		this.emit(bytes.subarray(0, n));
		return { value: n };
	}

	// the canonical/raw switch keeps what was typed
	setTermios(t) {
		const wasCanon = this.termios.lflag & ICANON;
		this.termios = t;
		const isCanon = t.lflag & ICANON;
		if(wasCanon && !isCanon) {
			this.lines.forEach((line)=>this.raw.push(line));
			if(this.canon.length)this.raw.push(Uint8Array.from(this.canon));
			this.lines = [];
			this.canon = [];
		} else if(!wasCanon && isCanon && this.raw.length > 0) {
			const pending = this.raw.take(this.raw.length);
			this.raw.clear();
			let start = 0;
			pending.forEach((c, i)=>{
				if(c === 10) {
					this.lines.push(pending.slice(start, i + 1));
					start = i + 1;
				}
			});
			this.canon = Array.from(pending.subarray(start));
		}
	}

	// IOCTL on endpoint EP by process CALLER ({ pid, sid, pgid, ctty });
	// returns { value, bytes }
	ioctl(ep, caller, req, arg, bytes) {
		const k = this.kernel;
		const isSlave = ep === this.s;
		switch(req) {
		case IOC.TCGETS:
			return { value: 0, bytes: encodeTermios(this.termios) };
		case IOC.TCSETSF:
			this.flushInput();
			this.setTermios(decodeTermios(bytes));
			return { value: 0 };
		case IOC.TCSETS:
		case IOC.TCSETSW:
			this.setTermios(decodeTermios(bytes));
			return { value: 0 };
		case IOC.TIOCGWINSZ: {
			const out = new Uint16Array([this.winsize.rows, this.winsize.cols, this.winsize.xpixel, this.winsize.ypixel]);
			return { value: 0, bytes: new Uint8Array(out.buffer) };
		}
		case IOC.TIOCSWINSZ: {
			const v = new Uint16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + 8));
			const next = { rows: v[0], cols: v[1], xpixel: v[2], ypixel: v[3] };
			const changed = next.rows !== this.winsize.rows || next.cols !== this.winsize.cols ||
				next.xpixel !== this.winsize.xpixel || next.ypixel !== this.winsize.ypixel;
			this.winsize = next;
			if(changed) {
				k.event('winsize', { pty: this.index, rows: next.rows, cols: next.cols });
				if(this.fg)k.killpg(this.fg, SIG.WINCH);
			}
			return { value: 0 };
		}
		case IOC.TIOCGPGRP:
			if(isSlave && caller.ctty !== this)return { value: -E.ENOTTY };
			return { value: 0, bytes: int32(this.fg) };
		case IOC.TIOCSPGRP: {
			if(!isSlave || caller.ctty !== this || this.session !== caller.sid)return { value: -E.ENOTTY };
			const pgrp = new Int32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + 4))[0];
			if(pgrp <= 0)return { value: -E.EINVAL };
			if(!k.groupInSession(pgrp, this.session))return { value: -E.EPERM };
			this.fg = pgrp;
			k.event('tcsetpgrp', { pty: this.index, pgrp });
			return { value: 0 };
		}
		case IOC.TIOCGSID:
			if(isSlave && caller.ctty !== this)return { value: -E.ENOTTY };
			if(!this.session)return { value: -E.ENOTTY };
			return { value: 0, bytes: int32(this.session) };
		case IOC.TIOCSCTTY:
			if(!isSlave)return { value: -E.EINVAL };
			if(caller.ctty === this)return { value: 0 };
			if(caller.pid !== caller.sid || caller.ctty)return { value: -E.EPERM };
			if(this.session && this.session !== caller.sid && arg !== 1)return { value: -E.EPERM };
			k.acquireCtty(caller, this);
			return { value: 0 };
		case IOC.TIOCNOTTY:
			if(caller.ctty !== this)return { value: -E.ENOTTY };
			k.dropCtty(caller, this);
			return { value: 0 };
		case IOC.TIOCGPTN:
			if(isSlave)return { value: -E.ENOTTY };
			return { value: 0, bytes: int32(this.index) };
		case IOC.TIOCSPTLCK:
			if(isSlave)return { value: -E.ENOTTY };
			this.locked = new Int32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + 4))[0] !== 0;
			return { value: 0 };
		case IOC.TIOCPKT:
			if(isSlave)return { value: -E.ENOTTY };
			this.packet = new Int32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + 4))[0] !== 0;
			return { value: 0 };
		case IOC.FIONREAD: {
			let n = 0;
			if(!isSlave)n = this.out.length;
			else if(this.termios.lflag & ICANON)this.lines.forEach((line)=>n += line.length);
			else n = this.raw.length;
			return { value: 0, bytes: int32(n) };
		}
		case IOC.TIOCOUTQ:
			return { value: 0, bytes: int32(isSlave ? this.out.length : 0) };
		case IOC.TCFLSH:
			if(arg === 0 || arg === 2)(isSlave ? this.flushInput() : this.out.clear());
			if(arg === 1 || arg === 2)(isSlave ? this.out.clear() : this.flushInput());
			return { value: 0 };
		case IOC.TCXONC:
		case IOC.TCSBRK:
		case IOC.TIOCEXCL:
		case IOC.TIOCNXCL:
			return { value: 0 };
		default:
			return { value: -E.ENOTTY };
		}
	}

	// the last holder of an end let go of it
	released(ep) {
		if(ep === this.m && !this.hungUp) {
			// hangup: the session hears SIGHUP, reads see end of file
			this.hungUp = true;
			this.kernel.hangup(this);
		}
	}
}

// Nice controls access to the cooperative kernel service queue, not the
// browser scheduler. Default priority takes the fast path when uncontended.
export class NiceScheduler {
	constructor(schedule = run=>setTimeout(run,0)) {
		this.schedule=schedule;
		this.queues=new Map();
		this.clock=0;
		this.pending=false;
	}
	run(pid,nice,action) {
		if(!this.pending && nice===0 && !this.queues.size)return this.execute(pid,action);
		let queue=this.queues.get(pid);
		if(!queue){queue={finish:this.clock,items:[]};this.queues.set(pid,queue);}
		const finish=Math.max(queue.finish,this.clock)+Math.pow(1.25,nice);
		queue.finish=finish;
		queue.items.push({finish,action});
		if(!this.pending){this.pending=true;this.schedule(()=>this.drain());}
	}
	execute(pid,action) {
		const before=this.activePid;
		this.activePid=pid;
		try{return action();}
		finally{this.activePid=before;}
	}
	drain() {
		let best=null,finish=Infinity;
		for(const [pid,q] of this.queues) {
			const f=q.items[0].finish;
			if(f<finish){finish=f;best=pid;}
		}
		if(best===null){this.pending=false;return;}
		const q=this.queues.get(best),item=q.items.shift();
		this.clock=finish;
		if(!q.items.length)this.queues.delete(best);
		try{this.execute(best,item.action);}
		finally{
			if(this.queues.size)this.schedule(()=>this.drain());
			else this.pending=false;
		}
	}
}
