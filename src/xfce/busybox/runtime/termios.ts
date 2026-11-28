// struct termios and its constants as busybox.wasm's musl has them
// (include/termios.h, arch/generic/bits/termios.h, MIT): the struct is the
// 60 bytes the kernel's TCGETS/TCSETS move (c_iflag, c_oflag, c_cflag,
// c_lflag, c_line, c_cc[32], padding, __c_ispeed, __c_ospeed). Ported:
// the constants, cfgetospeed, cfgetispeed, cfsetospeed, cfsetispeed,
// cfsetspeed, cfmakeraw (musl src/termios).

import { errnoState } from './module.ts';
import { EINVAL } from './errno.ts';

export const VINTR = 0;
export const VQUIT = 1;
export const VERASE = 2;
export const VKILL = 3;
export const VEOF = 4;
export const VTIME = 5;
export const VMIN = 6;
export const VSWTC = 7;
export const VSTART = 8;
export const VSTOP = 9;
export const VSUSP = 10;
export const VEOL = 11;
export const VREPRINT = 12;
export const VDISCARD = 13;
export const VWERASE = 14;
export const VLNEXT = 15;
export const VEOL2 = 16;
export const IGNBRK = 0o000001;
export const BRKINT = 0o000002;
export const IGNPAR = 0o000004;
export const PARMRK = 0o000010;
export const INPCK = 0o000020;
export const ISTRIP = 0o000040;
export const INLCR = 0o000100;
export const IGNCR = 0o000200;
export const ICRNL = 0o000400;
export const IUCLC = 0o001000;
export const IXON = 0o002000;
export const IXANY = 0o004000;
export const IXOFF = 0o010000;
export const IMAXBEL = 0o020000;
export const IUTF8 = 0o040000;
export const OPOST = 0o000001;
export const OLCUC = 0o000002;
export const ONLCR = 0o000004;
export const OCRNL = 0o000010;
export const ONOCR = 0o000020;
export const ONLRET = 0o000040;
export const OFILL = 0o000100;
export const OFDEL = 0o000200;
export const NLDLY = 0o000400;
export const NL0 = 0o000000;
export const NL1 = 0o000400;
export const CRDLY = 0o003000;
export const CR0 = 0o000000;
export const CR1 = 0o001000;
export const CR2 = 0o002000;
export const CR3 = 0o003000;
export const TABDLY = 0o014000;
export const TAB0 = 0o000000;
export const TAB1 = 0o004000;
export const TAB2 = 0o010000;
export const TAB3 = 0o014000;
export const BSDLY = 0o020000;
export const BS0 = 0o000000;
export const BS1 = 0o020000;
export const FFDLY = 0o100000;
export const FF0 = 0o000000;
export const FF1 = 0o100000;
export const VTDLY = 0o040000;
export const VT0 = 0o000000;
export const VT1 = 0o040000;
export const B0 = 0o000000;
export const B50 = 0o000001;
export const B75 = 0o000002;
export const B110 = 0o000003;
export const B134 = 0o000004;
export const B150 = 0o000005;
export const B200 = 0o000006;
export const B300 = 0o000007;
export const B600 = 0o000010;
export const B1200 = 0o000011;
export const B1800 = 0o000012;
export const B2400 = 0o000013;
export const B4800 = 0o000014;
export const B9600 = 0o000015;
export const B19200 = 0o000016;
export const B38400 = 0o000017;
export const B57600 = 0o010001;
export const B115200 = 0o010002;
export const B230400 = 0o010003;
export const B460800 = 0o010004;
export const B500000 = 0o010005;
export const B576000 = 0o010006;
export const B921600 = 0o010007;
export const B1000000 = 0o010010;
export const B1152000 = 0o010011;
export const B1500000 = 0o010012;
export const B2000000 = 0o010013;
export const B2500000 = 0o010014;
export const B3000000 = 0o010015;
export const B3500000 = 0o010016;
export const B4000000 = 0o010017;
export const CSIZE = 0o000060;
export const CS5 = 0o000000;
export const CS6 = 0o000020;
export const CS7 = 0o000040;
export const CS8 = 0o000060;
export const CSTOPB = 0o000100;
export const CREAD = 0o000200;
export const PARENB = 0o000400;
export const PARODD = 0o001000;
export const HUPCL = 0o002000;
export const CLOCAL = 0o004000;
export const ISIG = 0o000001;
export const ICANON = 0o000002;
export const ECHO = 0o000010;
export const ECHOE = 0o000020;
export const ECHOK = 0o000040;
export const ECHONL = 0o000100;
export const NOFLSH = 0o000200;
export const TOSTOP = 0o000400;
export const IEXTEN = 0o100000;
export const TCOOFF = 0;
export const TCOON = 1;
export const TCIOFF = 2;
export const TCION = 3;
export const TCIFLUSH = 0;
export const TCOFLUSH = 1;
export const TCIOFLUSH = 2;
export const TCSANOW = 0;
export const TCSADRAIN = 1;
export const TCSAFLUSH = 2;
export const EXTA = 0o000016;
export const EXTB = 0o000017;
export const CBAUD = 0o010017;
export const CBAUDEX = 0o010000;
export const CIBAUD = 0o02003600000;
export const CMSPAR = 0o10000000000;
export const CRTSCTS = 0o20000000000;
export const XCASE = 0o000004;
export const ECHOCTL = 0o001000;
export const ECHOPRT = 0o002000;
export const ECHOKE = 0o004000;
export const FLUSHO = 0o010000;
export const PENDIN = 0o040000;
export const EXTPROC = 0o200000;
export const XTABS = 0o014000;
export const NCCS = 32;

export class Termios {
	b: Uint8Array;
	dv: DataView;
	constructor(bytes?: Uint8Array) {
		this.b = bytes ?? new Uint8Array(60);
		this.dv = new DataView(this.b.buffer, this.b.byteOffset, 60);
	}
	get c_iflag(): number { return this.dv.getUint32(0, true); }
	set c_iflag(v: number) { this.dv.setUint32(0, v >>> 0, true); }
	get c_oflag(): number { return this.dv.getUint32(4, true); }
	set c_oflag(v: number) { this.dv.setUint32(4, v >>> 0, true); }
	get c_cflag(): number { return this.dv.getUint32(8, true); }
	set c_cflag(v: number) { this.dv.setUint32(8, v >>> 0, true); }
	get c_lflag(): number { return this.dv.getUint32(12, true); }
	set c_lflag(v: number) { this.dv.setUint32(12, v >>> 0, true); }
	get c_line(): number { return this.b[16]; }
	set c_line(v: number) { this.b[16] = v; }
	// c_cc[i]
	cc(i: number): number { return this.b[17 + i]; }
	setCc(i: number, v: number): void { this.b[17 + i] = v; }
	get ispeed(): number { return this.dv.getUint32(52, true); }
	set ispeed(v: number) { this.dv.setUint32(52, v >>> 0, true); }
	get ospeed(): number { return this.dv.getUint32(56, true); }
	set ospeed(v: number) { this.dv.setUint32(56, v >>> 0, true); }
	copy(): Termios { return new Termios(this.b.slice()); }
	assign(o: Termios): void { this.b.set(o.b); }
}

export function cfgetospeed(tio: Termios): number {
	return tio.c_cflag & CBAUD;
}

export function cfgetispeed(tio: Termios): number {
	return Math.floor((tio.c_cflag & CIBAUD) / (CIBAUD / CBAUD));
}

export function cfsetospeed(tio: Termios, speed: number): number {
	if (speed & ~CBAUD) {
		errnoState.errno = EINVAL;
		return -1;
	}
	tio.c_cflag = (tio.c_cflag & ~CBAUD) | speed;
	return 0;
}

export function cfsetispeed(tio: Termios, speed: number): number {
	if (speed & ~CBAUD) {
		errnoState.errno = EINVAL;
		return -1;
	}
	tio.c_cflag = (tio.c_cflag & ~CIBAUD) | (speed * (CIBAUD / CBAUD));
	return 0;
}

export const cfsetspeed = cfsetospeed;

export function cfmakeraw(t: Termios): void {
	t.c_iflag &= ~(IGNBRK | BRKINT | PARMRK | ISTRIP | INLCR | IGNCR | ICRNL | IXON);
	t.c_oflag &= ~OPOST;
	t.c_lflag &= ~(ECHO | ECHONL | ICANON | ISIG | IEXTEN);
	t.c_cflag &= ~(CSIZE | PARENB);
	t.c_cflag |= CS8;
	t.setCc(VMIN, 1);
	t.setCc(VTIME, 0);
}
