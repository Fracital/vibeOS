/*
 * Copyright (C) 2015 David Herrmann <dh.herrmann@gmail.com>
 * Copyright (C) 2018 Christian Persch
 *
 * This library is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Lesser General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This library is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Lesser General Public License for more details.
 *
 * You should have received a copy of the GNU Lesser General Public License
 * along with this library.  If not, see <https://www.gnu.org/licenses/>.
 */

// VTE 0.76.6 src/parser.hh, Parser state and actions.
// Skipped: C++ copy/move/destructor, debug-only asserts and print/debug names;
// sequence pointers become a managed reference.
import { Command } from './parser-seq.ts';
import { Charset } from './parser-charset.ts';
import * as arg from './parser-arg.ts';
import { SeqString } from './parser-string.ts';
import * as host from './parser.ts';
import { UTF8Decoder } from './utf8.ts';

export enum SeqType {
	NONE, IGNORE, GRAPHIC, CONTROL, ESCAPE, CSI, DCS, OSC, SCI, APC, PM, SOS
}
export enum State {
	GROUND, DCS_PASS_ESC, OSC_STRING_ESC, ESC, ESC_INT, CSI_ENTRY,
	CSI_PARAM, CSI_INT, CSI_IGNORE, DCS_ENTRY, DCS_PARAM, DCS_INT,
	DCS_PASS, DCS_IGNORE, OSC_STRING, ST_IGNORE, SCI
}
export const ARG_MAX = 32;

export class Parser {
	readonly seq = {
		type: SeqType.NONE, command: Command.NONE, terminator: 0,
		intermediates: 0, nIntermediates: 0, charset: 0,
		nArgs: 0, nFinalArgs: 0, args: new Int32Array(ARG_MAX),
		argStr: new SeqString(), introducer: 0, st: 0,
	};
	state = State.GROUND;
	private dispatchUnripe = false;

	private transition(raw: number, state: State, action: (raw: number) => SeqType): SeqType {
		this.state = state;
		return action.call(this, raw);
	}

	private transitionNoAction(state: State): SeqType {
		this.state = state;
		return SeqType.NONE;
	}

	feed(raw: number): SeqType {

		switch (true) {
		case raw === 0x18:
			return this.transition(raw, State.GROUND, this.actionIgnore);
		case raw === 0x1a:
			return this.transition(raw, State.GROUND, this.actionExecute);
		case raw === 0x7f:
			return this.actionNop(raw);
		case raw >= 0x80 && raw <= 0x8f:
		case raw >= 0x91 && raw <= 0x97:
		case raw === 0x99:
			return this.transition(raw, State.GROUND, this.actionExecute);
		case raw === 0x98:
		case raw === 0x9e:
		case raw === 0x9f:
			return this.transitionNoAction(State.ST_IGNORE);

		case raw === 0x90:
			return this.transition(raw, State.DCS_ENTRY, this.actionDcsStart);
		case raw === 0x9a:
			return this.transition(raw, State.SCI, this.actionClear);
		case raw === 0x9d:
			return this.transition(raw, State.OSC_STRING, this.actionOscStart);
		case raw === 0x9b:
			return this.transition(raw, State.CSI_ENTRY, this.actionClearIntAndParams);
		default:
			return this.feedToState(raw);
		}
	}

	reset(): void {
		this.transition(0, State.GROUND, this.actionIgnore);
	}

	setDispatchUnripe(enable: boolean): void {
		this.dispatchUnripe = enable;
	}

	ignoreUntilSt(): void {
		if (this.state !== State.DCS_PASS)
			throw new Error('not in DCS_PASS');
		this.transitionNoAction(State.DCS_IGNORE);
	}

	private feedToState(raw: number): SeqType {
		switch (this.state) {
		case State.GROUND:
			switch (true) {
			case raw >= 0x00 && raw <= 0x1a:
			case raw >= 0x1c && raw <= 0x1f:
			case raw >= 0x80 && raw <= 0x9f:
				return this.actionExecute(raw);
			case raw === 0x1b:
				return this.transition(raw, State.ESC, this.actionClearInt);
			default:
				return this.actionPrint(raw);
			}

		case State.DCS_PASS_ESC:
		case State.OSC_STRING_ESC:
			if (raw === 0x5c) {
				switch (this.state) {
				case State.DCS_PASS_ESC:
					return this.transition(raw, State.GROUND, this.actionDcsDispatch);
				case State.OSC_STRING_ESC:
					return this.transition(raw, State.GROUND, this.actionOscDispatch);
				}
			}


			this.transition(0x1b, State.ESC, this.actionClearInt);


		case State.ESC:
			switch (true) {
			case raw >= 0x00 && raw <= 0x1a:
			case raw >= 0x1c && raw <= 0x1f:
				return this.actionExecute(raw);
			case raw === 0x1b:
				return this.transition(raw, State.ESC, this.actionClearInt);
			case raw >= 0x20 && raw <= 0x2f:
				return this.transition(raw, State.ESC_INT, this.actionCollectEsc);
			case raw >= 0x30 && raw <= 0x4f:
			case raw >= 0x51 && raw <= 0x57:
			case raw === 0x59:
			case raw === 0x5c:
			case raw >= 0x60 && raw <= 0x7e:
				return this.transition(raw, State.GROUND, this.actionEscDispatch);
			case raw === 0x50:
				return this.transition(raw, State.DCS_ENTRY, this.actionDcsStart);
			case raw === 0x5a:
				return this.transition(raw, State.SCI, this.actionClear);
			case raw === 0x5b:
				return this.transition(raw, State.CSI_ENTRY, this.actionClearParams);
			case raw === 0x5d:
				return this.transition(raw, State.OSC_STRING, this.actionOscStart);
			case raw === 0x58:
			case raw === 0x5e:
			case raw === 0x5f:
				return this.transitionNoAction(State.ST_IGNORE);
			case raw === 0x9c:
				return this.transition(raw, State.GROUND, this.actionIgnore);
			}

			return this.transition(raw, State.GROUND, this.actionIgnore);
		case State.ESC_INT:
			switch (true) {
			case raw >= 0x00 && raw <= 0x1a:
			case raw >= 0x1c && raw <= 0x1f:
				return this.actionExecute(raw);
			case raw === 0x1b:
				return this.transition(raw, State.ESC, this.actionClearInt);
			case raw >= 0x20 && raw <= 0x2f:
				return this.actionCollectEsc(raw);
			case raw >= 0x30 && raw <= 0x7e:
				return this.transition(raw, State.GROUND, this.actionEscDispatch);
			case raw === 0x9c:
				return this.transition(raw, State.GROUND, this.actionIgnore);
			}

			return this.transition(raw, State.GROUND, this.actionIgnore);
		case State.CSI_ENTRY:
			switch (true) {
			case raw >= 0x00 && raw <= 0x1a:
			case raw >= 0x1c && raw <= 0x1f:
				return this.actionExecute(raw);
			case raw === 0x1b:
				return this.transition(raw, State.ESC, this.actionClearInt);
			case raw >= 0x20 && raw <= 0x2f:
				return this.transition(raw, State.CSI_INT, this.actionCollectCsi);
			case raw >= 0x30 && raw <= 0x39:
				return this.transition(raw, State.CSI_PARAM, this.actionParam);
			case raw === 0x3a:
				return this.transition(raw, State.CSI_PARAM, this.actionFinishSubparam);
			case raw === 0x3b:
				return this.transition(raw, State.CSI_PARAM, this.actionFinishParam);
			case raw >= 0x3c && raw <= 0x3f:
				return this.transition(raw, State.CSI_PARAM, this.actionCollectParameter);
			case raw >= 0x40 && raw <= 0x7e:
				return this.transition(raw, State.GROUND, this.actionCsiDispatch);
			case raw === 0x9c:
				return this.transition(raw, State.GROUND, this.actionIgnore);
			}

			return this.transitionNoAction(State.CSI_IGNORE);
		case State.CSI_PARAM:
			switch (true) {
			case raw >= 0x00 && raw <= 0x1a:
			case raw >= 0x1c && raw <= 0x1f:
				return this.actionExecute(raw);
			case raw === 0x1b:
				return this.transition(raw, State.ESC, this.actionClearInt);
			case raw >= 0x20 && raw <= 0x2f:
				return this.transition(raw, State.CSI_INT, this.actionCollectCsi);
			case raw >= 0x30 && raw <= 0x39:
				return this.actionParam(raw);
			case raw === 0x3a:
				return this.actionFinishSubparam(raw);
			case raw === 0x3b:
				return this.actionFinishParam(raw);
			case raw >= 0x3c && raw <= 0x3f:
				return this.transitionNoAction(State.CSI_IGNORE);
			case raw >= 0x40 && raw <= 0x7e:
				return this.transition(raw, State.GROUND, this.actionCsiDispatch);
			case raw === 0x9c:
				return this.transition(raw, State.GROUND, this.actionIgnore);
			}

			return this.transitionNoAction(State.CSI_IGNORE);
		case State.CSI_INT:
			switch (true) {
			case raw >= 0x00 && raw <= 0x1a:
			case raw >= 0x1c && raw <= 0x1f:
				return this.actionExecute(raw);
			case raw === 0x1b:
				return this.transition(raw, State.ESC, this.actionClearInt);
			case raw >= 0x20 && raw <= 0x2f:
				return this.actionCollectCsi(raw);
			case raw >= 0x30 && raw <= 0x3f:
				return this.transitionNoAction(State.CSI_IGNORE);
			case raw >= 0x40 && raw <= 0x7e:
				return this.transition(raw, State.GROUND, this.actionCsiDispatch);
			case raw === 0x9c:
				return this.transition(raw, State.GROUND, this.actionIgnore);
			}

			return this.transitionNoAction(State.CSI_IGNORE);
		case State.CSI_IGNORE:
			switch (true) {
			case raw >= 0x00 && raw <= 0x1a:
			case raw >= 0x1c && raw <= 0x1f:
				return this.actionExecute(raw);
			case raw === 0x1b:
				return this.transition(raw, State.ESC, this.actionClearInt);
			case raw >= 0x20 && raw <= 0x3f:
				return this.actionNop(raw);
			case raw >= 0x40 && raw <= 0x7e:
				return this.transitionNoAction(State.GROUND);
			case raw === 0x9c:
				return this.transition(raw, State.GROUND, this.actionIgnore);
			}

			return this.actionNop(raw);
		case State.DCS_ENTRY:
			switch (true) {
			case raw >= 0x00 && raw <= 0x1a:
			case raw >= 0x1c && raw <= 0x1f:
				return this.actionIgnore(raw);
			case raw === 0x1b:
				return this.transition(raw, State.ESC, this.actionClearInt);
			case raw >= 0x20 && raw <= 0x2f:
				return this.transition(raw, State.DCS_INT, this.actionCollectCsi);
			case raw >= 0x30 && raw <= 0x39:
				return this.transition(raw, State.DCS_PARAM, this.actionParam);
			case raw === 0x3a:
				return this.transition(raw, State.DCS_PARAM, this.actionFinishSubparam);
			case raw === 0x3b:
				return this.transition(raw, State.DCS_PARAM, this.actionFinishParam);
			case raw >= 0x3c && raw <= 0x3f:
				return this.transition(raw, State.DCS_PARAM, this.actionCollectParameter);
			case raw >= 0x40 && raw <= 0x7e:
				return this.transition(raw, State.DCS_PASS, this.actionDcsConsume);
			case raw === 0x9c:
				return this.transition(raw, State.GROUND, this.actionIgnore);
			}

			return this.transition(raw, State.DCS_PASS, this.actionDcsConsume);
		case State.DCS_PARAM:
			switch (true) {
			case raw >= 0x00 && raw <= 0x1a:
			case raw >= 0x1c && raw <= 0x1f:
				return this.actionIgnore(raw);
			case raw === 0x1b:
				return this.transition(raw, State.ESC, this.actionClearInt);
			case raw >= 0x20 && raw <= 0x2f:
				return this.transition(raw, State.DCS_INT, this.actionCollectCsi);
			case raw >= 0x30 && raw <= 0x39:
				return this.actionParam(raw);
			case raw === 0x3a:
				return this.actionFinishSubparam(raw);
			case raw === 0x3b:
				return this.actionFinishParam(raw);
			case raw >= 0x3c && raw <= 0x3f:
				return this.transitionNoAction(State.DCS_IGNORE);
			case raw >= 0x40 && raw <= 0x7e:
				return this.transition(raw, State.DCS_PASS, this.actionDcsConsume);
			case raw === 0x9c:
				return this.transition(raw, State.GROUND, this.actionIgnore);
			}

			return this.transition(raw, State.DCS_PASS, this.actionDcsConsume);
		case State.DCS_INT:
			switch (true) {
			case raw >= 0x00 && raw <= 0x1a:
			case raw >= 0x1c && raw <= 0x1f:
				return this.actionIgnore(raw);
			case raw === 0x1b:
				return this.transition(raw, State.ESC, this.actionClearInt);
			case raw >= 0x20 && raw <= 0x2f:
				return this.actionCollectCsi(raw);
			case raw >= 0x30 && raw <= 0x3f:
				return this.transitionNoAction(State.DCS_IGNORE);
			case raw >= 0x40 && raw <= 0x7e:
				return this.transition(raw, State.DCS_PASS, this.actionDcsConsume);
			case raw === 0x9c:
				return this.transition(raw, State.GROUND, this.actionIgnore);
			}

			return this.transition(raw, State.DCS_PASS, this.actionDcsConsume);
		case State.DCS_PASS:
			switch (true) {
			case raw >= 0x00 && raw <= 0x1a:
			case raw >= 0x1c && raw <= 0x7f:
				return this.actionDcsCollect(raw);
			case raw === 0x1b:
				return this.transitionNoAction(State.DCS_PASS_ESC);
			case raw === 0x9c:
				return this.transition(raw, State.GROUND, this.actionDcsDispatch);
			}

			return this.actionDcsCollect(raw);
		case State.DCS_IGNORE:
			switch (true) {
			case raw >= 0x00 && raw <= 0x1a:
			case raw >= 0x1c && raw <= 0x7f:
				return this.actionNop(raw);
			case raw === 0x1b:
				return this.transition(raw, State.ESC, this.actionClearInt);
			case raw === 0x9c:
				return this.transitionNoAction(State.GROUND);
			}

			return this.actionNop(raw);
		case State.OSC_STRING:
			switch (true) {
			case raw >= 0x00 && raw <= 0x06:
			case raw >= 0x08 && raw <= 0x1a:
			case raw >= 0x1c && raw <= 0x1f:
				return this.actionNop(raw);
			case raw === 0x1b:
				return this.transitionNoAction(State.OSC_STRING_ESC);
			case raw >= 0x20 && raw <= 0x7f:
				return this.actionOscCollect(raw);
			case raw === 0x07:
			case raw === 0x9c:
				return this.transition(raw, State.GROUND, this.actionOscDispatch);
			}

			return this.actionOscCollect(raw);
		case State.ST_IGNORE:
			switch (true) {
			case raw >= 0x00 && raw <= 0x1a:
			case raw >= 0x1c && raw <= 0x7f:
				return this.actionNop(raw);
			case raw === 0x1b:
				return this.transition(raw, State.ESC, this.actionClearInt);
			case raw === 0x9c:
				return this.transition(raw, State.GROUND, this.actionIgnore);
			}

			return this.actionNop(raw);
		case State.SCI:
			switch (true) {
			case raw === 0x1b:
				return this.transition(raw, State.ESC, this.actionClearInt);
			case raw >= 0x08 && raw <= 0x0d:
			case raw >= 0x20 && raw <= 0x7e:
				return this.transition(raw, State.GROUND, this.actionSciDispatch);
			}

			return this.transition(raw, State.GROUND, this.actionIgnore);
		}

		throw new Error('unreachable parser state');
	}

	private checkMatchingControls(introducer: number, terminator: number): boolean {
		return ((introducer ^ terminator) & 0x80) === 0;
	}

	private paramsOverflow(_raw: number): void {
		this.transitionNoAction(this.state === State.CSI_PARAM ? State.CSI_IGNORE : State.DCS_IGNORE);
	}

	private actionClear(_raw: number): SeqType {
		return SeqType.NONE;
	}

	private actionClearInt(raw: number): SeqType {
		this.seq.intermediates = 0;
		this.seq.nIntermediates = 0;
		return this.actionClear(raw);
	}

	private actionClearParams(_raw: number): SeqType {
		const s = this.seq;
		const n = s.nArgs >= ARG_MAX ? ARG_MAX : s.nArgs + 1;
		s.args.fill(0, 0, n);
		s.nArgs = 0;
		s.nFinalArgs = 0;
		return SeqType.NONE;
	}

	private actionClearIntAndParams(raw: number): SeqType {
		this.actionClearInt(raw);
		return this.actionClearParams(raw);
	}

	private actionCollectCsi(raw: number): SeqType {
		const s = this.seq;
		s.intermediates = (s.intermediates | ((raw - 0x20 + 1) << (3 + 5 * s.nIntermediates++))) >>> 0;
		return SeqType.NONE;
	}

	private actionCollectEsc(raw: number): SeqType {
		const s = this.seq;
		s.intermediates = (s.intermediates | ((raw - 0x20 + 1) << (5 * s.nIntermediates++))) >>> 0;
		return SeqType.NONE;
	}

	private actionCollectParameter(raw: number): SeqType {
		this.seq.intermediates |= 0x3f - raw + 1;
		return SeqType.NONE;
	}

	private actionCsiDispatch(raw: number): SeqType {
		const s = this.seq;
		if (s.nArgs < ARG_MAX) {
			if (s.nArgs > 0 || arg.started(s.args[s.nArgs])) {
				s.args[s.nArgs] = arg.finish(s.args[s.nArgs], false);
				++s.nArgs;
				++s.nFinalArgs;
			}
		}
		s.type = SeqType.CSI;
		s.terminator = raw;
		s.command = host.parseHostCsi(raw, s.intermediates);
		return SeqType.CSI;
	}

	private actionDcsDispatch(raw: number): SeqType {
		const s = this.seq;
		s.st = raw;
		s.argStr.finish();
		if (!this.checkMatchingControls(s.introducer, raw))
			return SeqType.IGNORE;
		return s.type;
	}

	private actionDcsCollect(raw: number): SeqType {
		if (!this.seq.argStr.push(raw))
			this.state = State.DCS_IGNORE;
		return SeqType.NONE;
	}

	private actionEscDispatch(raw: number): SeqType {
		const s = this.seq;
		s.type = SeqType.ESCAPE;
		s.terminator = raw;
		s.charset = Charset.NONE;
		[s.command, s.charset] = host.parseHostEscape(raw, s.intermediates);
		return SeqType.ESCAPE;
	}

	private actionExecute(raw: number): SeqType {
		const s = this.seq;
		s.type = SeqType.CONTROL;
		s.terminator = raw;
		s.command = host.parseHostControl(raw);
		return SeqType.CONTROL;
	}

	private actionDcsConsume(raw: number): SeqType {
		const s = this.seq;
		if (s.nArgs < ARG_MAX) {
			if (s.nArgs > 0 || arg.started(s.args[s.nArgs])) {
				s.args[s.nArgs] = arg.finish(s.args[s.nArgs], false);
				++s.nArgs;
				++s.nFinalArgs;
			}
		}
		s.type = SeqType.DCS;
		s.terminator = raw;
		s.st = 0;
		const [command, flags] = host.parseHostDcs(raw, s.intermediates);
		s.command = command;
		return (flags & 1) && this.dispatchUnripe ? SeqType.DCS : SeqType.NONE;
	}

	private actionDcsStart(raw: number): SeqType {
		this.actionClearIntAndParams(raw);
		this.seq.argStr.reset();
		this.seq.introducer = raw;
		return SeqType.NONE;
	}

	private actionFinishParam(raw: number): SeqType {
		const s = this.seq;
		if (s.nArgs < ARG_MAX - 1) {
			s.args[s.nArgs] = arg.finish(s.args[s.nArgs], false);
			++s.nArgs;
			++s.nFinalArgs;
		} else {
			this.paramsOverflow(raw);
		}
		return SeqType.NONE;
	}

	private actionFinishSubparam(raw: number): SeqType {
		const s = this.seq;
		if (s.nArgs < ARG_MAX - 1) {
			s.args[s.nArgs] = arg.finish(s.args[s.nArgs], true);
			++s.nArgs;
		} else {
			this.paramsOverflow(raw);
		}
		return SeqType.NONE;
	}

	private actionIgnore(raw: number): SeqType {
		const s = this.seq;
		s.type = SeqType.IGNORE;
		s.command = Command.NONE;
		s.terminator = raw;
		return SeqType.IGNORE;
	}

	private actionNop(_raw: number): SeqType {
		return SeqType.NONE;
	}

	private actionOscCollect(raw: number): SeqType {
		if (!this.seq.argStr.push(raw))
			this.state = State.ST_IGNORE;
		return SeqType.NONE;
	}

	private actionOscDispatch(raw: number): SeqType {
		const s = this.seq;
		s.argStr.finish();
		if (!this.checkMatchingControls(s.introducer, raw))
			return SeqType.IGNORE;
		s.type = SeqType.OSC;
		s.command = Command.OSC;
		s.st = raw;
		return SeqType.OSC;
	}

	private actionOscStart(raw: number): SeqType {
		this.actionClear(raw);
		this.seq.argStr.reset();
		this.seq.introducer = raw;
		return SeqType.NONE;
	}

	private actionParam(raw: number): SeqType {
		const s = this.seq;
		if (s.nArgs < ARG_MAX)
			s.args[s.nArgs] = arg.push(s.args[s.nArgs], raw);
		else
			this.paramsOverflow(raw);
		return SeqType.NONE;
	}

	private actionPrint(raw: number): SeqType {
		const s = this.seq;
		s.type = SeqType.GRAPHIC;
		s.command = Command.GRAPHIC;
		s.terminator = raw;
		return SeqType.GRAPHIC;
	}

	private actionSciDispatch(raw: number): SeqType {
		const s = this.seq;
		s.type = SeqType.SCI;
		s.terminator = raw;
		s.command = host.parseHostSci(raw);
		return SeqType.SCI;
	}
}

// Sequence, src/parser.hh. Like the upstream Sequence, this is a view of
// mutable parser storage and is only valid until the next parser feed.
export class Sequence {
	private readonly s: Parser['seq'];

	constructor(parser: Parser) {
		this.s = parser.seq;
	}

	type(): SeqType { return this.s.type; }
	command(): Command { return this.s.command; }
	charset(): number { return this.s.charset & 0xffff; }
	slot(): number { return this.s.charset >>> 16; }
	introducer(): number { return this.s.introducer; }
	terminator(): number { return this.s.terminator; }
	st(): number { return this.s.st; }
	isC1(): boolean { return Boolean(this.introducer() & 0x80); }
	isStC1(): boolean { return Boolean(this.st() & 0x80); }
	isRipe(): boolean { return this.st() !== 0; }
	isUnripe(): boolean { return !this.isRipe(); }
	intermediates(): number { return this.s.intermediates; }
	string(): Uint32Array { return this.s.argStr.get().slice(); }
	stringUtf8(): string { return String.fromCodePoint(...this.s.argStr.get()); }
	stringParam(): string { return this.stringUtf8(); }
	size(): number { return this.s.nArgs; }
	sizeFinal(): number { return this.s.nFinalArgs; }
	capacity(): number { return ARG_MAX; }

	param(idx: number, defaultValue = -1, min?: number, max?: number): number {
		const v = idx >= 0 && idx < this.size() ? arg.value(this.s.args[idx], defaultValue) : defaultValue;
		return min === undefined || max === undefined ? v : Math.max(Math.min(v, max), min);
	}

	paramRange(idx: number, defaultValue: number, min: number, max: number, oor: number): number {
		const v = this.param(idx, defaultValue);
		return v >= min && v <= max ? v : oor;
	}

	paramNonfinal(idx: number): boolean {
		return idx >= 0 && idx < this.size() ? Boolean(arg.nonfinal(this.s.args[idx])) : false;
	}

	paramDefault(idx: number): boolean {
		return idx >= 0 && idx < this.size() ? arg.isDefault(this.s.args[idx]) : true;
	}

	next(idx: number): number {
		while (this.paramNonfinal(idx))
			++idx;
		return ++idx;
	}

	cbegin(): number { return 0; }
	cend(): number { return this.size(); }

	collect(startIdx: number, count: number, defaultValue = -1): { values: number[]; ok: boolean } {
		let idx = startIdx;
		const values: number[] = [];
		for (let i = 0; i < count; i++) {
			values.push(this.param(idx, defaultValue));
			idx = this.next(idx);
		}
		return { values, ok: idx - startIdx === count };
	}

	collect1(idx: number, defaultValue = -1, min?: number, max?: number): number {
		const v = idx >= 0 && idx < this.size() ? arg.valueFinal(this.s.args[idx], defaultValue) : defaultValue;
		return min === undefined || max === undefined ? v : Math.max(Math.min(v, max), min);
	}

	collectSubparams(startIdx: number, count: number, defaultValue = -1): { values: number[]; ok: boolean } {
		let idx = startIdx;
		const values: number[] = [];
		for (let i = 0; i < count; i++)
			values.push(this.param(idx++, defaultValue));
		return { values, ok: idx <= this.next(startIdx) };
	}
}

// Byte entry point for the future Terminal::processIncomingUtf8 consumer.
// VTE 0.76.6 src/vte.cc: process_incoming_utf8, decode/rewind only.
// Screen dispatch and EOS insertion are deliberately delegated to the caller.
export class ParserInput {
	readonly parser = new Parser();
	readonly sequence = new Sequence(this.parser);
	private readonly decoder = new UTF8Decoder();
	private textDecoder: TextDecoder | null = null;
	private textDecoderLabel: string | null = null;

	// Null selects the VTE UTF-8 decoder; any other label installs a streaming TextDecoder.
	setDecoder(label: string | null): void {
		if (label === null) {
			this.textDecoder = null;
			this.textDecoderLabel = null;
			this.decoder.reset();
			return;
		}
		const next = new TextDecoder(label, { fatal: false, ignoreBOM: true });
		this.textDecoder = next;
		this.textDecoderLabel = label;
		this.decoder.reset();
	}

	feed(bytes: Uint8Array, dispatch: (result: SeqType, seq: Sequence) => void): void {
		if (this.textDecoder !== null) {
			const text = this.textDecoder.decode(bytes, { stream: true });
			for (let i = 0; i < text.length;) {
				const cp = text.codePointAt(i)!;
				i += cp > 0xffff ? 2 : 1;
				const result = this.parser.feed(cp);
				if (result !== SeqType.NONE)
					dispatch(result, this.sequence);
			}
			return;
		}
		for (let i = 0; i < bytes.length;) {
			switch (this.decoder.decode(bytes[i++])) {
				case UTF8Decoder.REJECT_REWIND:
					--i;
					// fall through: reset and insert U+FFFD before retrying the byte.
				case UTF8Decoder.REJECT:
					this.decoder.reset();
					// fall through
				case UTF8Decoder.ACCEPT: {
					const result = this.parser.feed(this.decoder.codepoint());
					if (result !== SeqType.NONE)
						dispatch(result, this.sequence);
					break;
				}
			}
		}
	}

	// Upstream inserts the unfinished character directly into the screen,
	// not through the control parser. Keep that distinction at end of stream.
	flush(insert: (codepoint: number) => void): void {
		if (this.textDecoder !== null) {
			const tail = this.textDecoder.decode();
			for (let i = 0; i < tail.length;) {
				const cp = tail.codePointAt(i)!;
				i += cp > 0xffff ? 2 : 1;
				insert(cp);
			}
			return;
		}
		if (this.decoder.flush())
			insert(this.decoder.codepoint());
	}

	reset(): void {
		this.decoder.reset();
		if (this.textDecoderLabel !== null)
			this.textDecoder = new TextDecoder(this.textDecoderLabel, { fatal: false, ignoreBOM: true });
		this.parser.reset();
	}
}
