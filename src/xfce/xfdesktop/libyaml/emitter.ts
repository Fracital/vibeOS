// libyaml 0.2.5 src/emitter.c, src/writer.c and the emitter part of src/api.c.
// Copyright (c) 2017-2020 Ingy dot Net, (c) 2006-2016 Kirill Simonov.
// SPDX-License-Identifier: MIT
// The vendored C is .parity/xfdesktop-wasm/src/yaml-0.2.5, the copy the wasm
// xfdesktop links. save_icons in xfdesktop-icon-position-configs.c writes
// icons.screen0.yaml through this emitter, so the port keeps its byte buffer
// (16384 bytes, flushed 5 bytes before the end), its event lookahead and its
// scalar analysis: the bytes must match what the wasm build writes.
import { YamlBreak, YamlEncoding, YamlErrorType, YamlEventType, YamlMappingStyle, YamlScalarStyle, YamlSequenceStyle, cString, type YamlEvent, type YamlTagDirective, type YamlVersionDirective } from './yaml.ts';

// yaml_private.h OUTPUT_BUFFER_SIZE
const OUTPUT_BUFFER_SIZE = 16384;

export enum YamlEmitterState {
	STREAM_START = 0,
	FIRST_DOCUMENT_START,
	DOCUMENT_START,
	DOCUMENT_CONTENT,
	DOCUMENT_END,
	FLOW_SEQUENCE_FIRST_ITEM,
	FLOW_SEQUENCE_ITEM,
	FLOW_MAPPING_FIRST_KEY,
	FLOW_MAPPING_KEY,
	FLOW_MAPPING_SIMPLE_VALUE,
	FLOW_MAPPING_VALUE,
	BLOCK_SEQUENCE_FIRST_ITEM,
	BLOCK_SEQUENCE_ITEM,
	BLOCK_MAPPING_FIRST_KEY,
	BLOCK_MAPPING_KEY,
	BLOCK_MAPPING_SIMPLE_VALUE,
	BLOCK_MAPPING_VALUE,
	END,
}

export type YamlWriteHandler = (bytes: Uint8Array) => boolean;

// yaml_string_t over a byte array. Reads at or past end return 0, the NUL
// that terminates every C string and every event value copy.
class YamlString {
	constructor(readonly s: Uint8Array, public pointer: number, readonly end: number, readonly start = pointer) {}
	at(offset: number): number {
		const i = this.pointer + offset;
		return i < this.end ? this.s[i] : 0;
	}
}

function bytesOf(text: string): Uint8Array {
	const out = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
	return out;
}

// yaml_emitter_t; the dumper fields (anchors, opened, closed, last_anchor_id) are not used here.
export class YamlEmitter {
	error = YamlErrorType.NO_ERROR;
	problem: string | null = null;
	writeHandler: YamlWriteHandler | null = null;
	buffer = new Uint8Array(OUTPUT_BUFFER_SIZE);
	bufferPointer = 0;
	bufferLast = 0;
	rawBuffer: number[] = [];
	encoding = YamlEncoding.ANY;
	canonical = false;
	bestIndent = 0;
	bestWidth = 0;
	unicode = false;
	lineBreak = YamlBreak.ANY;
	states: YamlEmitterState[] = [];
	state = YamlEmitterState.STREAM_START;
	events: YamlEvent[] = [];
	eventsHead = 0;
	indents: number[] = [];
	tagDirectives: YamlTagDirective[] = [];
	indent = 0;
	flowLevel = 0;
	rootContext = false;
	sequenceContext = false;
	mappingContext = false;
	simpleKeyContext = false;
	line = 0;
	column = 0;
	whitespace = false;
	indention = false;
	openEnded = 0;
	anchorData = { anchor: null as Uint8Array | null, anchorLength: 0, alias: false };
	tagData = { handle: null as Uint8Array | null, handleLength: 0, suffix: null as Uint8Array | null, suffixLength: 0 };
	scalarData = {
		value: null as Uint8Array | null,
		length: 0,
		multiline: false,
		flowPlainAllowed: false,
		blockPlainAllowed: false,
		singleQuotedAllowed: false,
		blockAllowed: false,
		style: YamlScalarStyle.ANY,
	};
}

// api.c yaml_emitter_initialize
export function yamlEmitterInitialize(): YamlEmitter {
	return new YamlEmitter();
}

// api.c yaml_emitter_delete
export function yamlEmitterDelete(emitter: YamlEmitter): void {
	Object.assign(emitter, new YamlEmitter());
	emitter.buffer = new Uint8Array(0);
}

// api.c yaml_emitter_set_output
export function yamlEmitterSetOutput(emitter: YamlEmitter, handler: YamlWriteHandler): void {
	if (emitter.writeHandler) throw Error('You can set the output only once');
	emitter.writeHandler = handler;
}

// api.c yaml_emitter_set_encoding
export function yamlEmitterSetEncoding(emitter: YamlEmitter, encoding: YamlEncoding): void {
	if (emitter.encoding) throw Error('You can set encoding only once');
	emitter.encoding = encoding;
}

// api.c yaml_emitter_set_canonical
export function yamlEmitterSetCanonical(emitter: YamlEmitter, canonical: boolean | number): void {
	emitter.canonical = canonical !== 0 && canonical !== false;
}

// api.c yaml_emitter_set_indent
export function yamlEmitterSetIndent(emitter: YamlEmitter, indent: number): void {
	emitter.bestIndent = (1 < indent && indent < 10) ? indent : 2;
}

// api.c yaml_emitter_set_width
export function yamlEmitterSetWidth(emitter: YamlEmitter, width: number): void {
	emitter.bestWidth = (width >= 0) ? width : -1;
}

// api.c yaml_emitter_set_unicode
export function yamlEmitterSetUnicode(emitter: YamlEmitter, unicode: boolean | number): void {
	emitter.unicode = unicode !== 0 && unicode !== false;
}

// api.c yaml_emitter_set_break
export function yamlEmitterSetBreak(emitter: YamlEmitter, lineBreak: YamlBreak): void {
	emitter.lineBreak = lineBreak;
}

// writer.c yaml_emitter_set_writer_error
function yamlEmitterSetWriterError(emitter: YamlEmitter, problem: string): boolean {
	emitter.error = YamlErrorType.WRITER_ERROR;
	emitter.problem = problem;
	return false;
}

// writer.c yaml_emitter_flush
export function yamlEmitterFlush(emitter: YamlEmitter): boolean {
	if (!emitter.writeHandler) throw Error('Write handler must be set');
	if (!emitter.encoding) throw Error('Output encoding must be set');
	emitter.bufferLast = emitter.bufferPointer;
	emitter.bufferPointer = 0;
	if (emitter.bufferLast === 0) return true;
	if (emitter.encoding === YamlEncoding.UTF8) {
		if (emitter.writeHandler(emitter.buffer.slice(0, emitter.bufferLast))) {
			emitter.bufferLast = 0;
			emitter.bufferPointer = 0;
			return true;
		}
		return yamlEmitterSetWriterError(emitter, 'write error');
	}
	const low = emitter.encoding === YamlEncoding.UTF16LE ? 0 : 1;
	const high = emitter.encoding === YamlEncoding.UTF16LE ? 1 : 0;
	const raw = emitter.rawBuffer;
	while (emitter.bufferPointer !== emitter.bufferLast) {
		// writer.c assumes the buffer holds valid UTF-8.
		let octet = emitter.buffer[emitter.bufferPointer];
		const width = (octet & 0x80) === 0x00 ? 1 :
			(octet & 0xE0) === 0xC0 ? 2 :
			(octet & 0xF0) === 0xE0 ? 3 :
			(octet & 0xF8) === 0xF0 ? 4 : 0;
		let value = (octet & 0x80) === 0x00 ? octet & 0x7F :
			(octet & 0xE0) === 0xC0 ? octet & 0x1F :
			(octet & 0xF0) === 0xE0 ? octet & 0x0F :
			(octet & 0xF8) === 0xF0 ? octet & 0x07 : 0;
		for (let k = 1; k < width; k++) {
			octet = emitter.buffer[emitter.bufferPointer + k];
			value = ((value << 6) + (octet & 0x3F)) >>> 0;
		}
		emitter.bufferPointer += width;
		const last = raw.length;
		if (value < 0x10000) {
			raw[last + high] = (value >> 8) & 0xFF;
			raw[last + low] = value & 0xFF;
		} else {
			// The low surrogate keeps upstream's (value >> 8) & 0xFF, not & 0x03.
			value -= 0x10000;
			raw[last + high] = (0xD8 + (value >> 18)) & 0xFF;
			raw[last + low] = (value >> 10) & 0xFF;
			raw[last + high + 2] = (0xDC + ((value >> 8) & 0xFF)) & 0xFF;
			raw[last + low + 2] = value & 0xFF;
		}
	}
	if (emitter.writeHandler(Uint8Array.from(raw))) {
		emitter.bufferLast = 0;
		emitter.bufferPointer = 0;
		emitter.rawBuffer = [];
		return true;
	}
	return yamlEmitterSetWriterError(emitter, 'write error');
}

// emitter.c FLUSH
function flush(emitter: YamlEmitter): boolean {
	return emitter.bufferPointer + 5 < emitter.buffer.length || yamlEmitterFlush(emitter);
}

// emitter.c PUT
function put(emitter: YamlEmitter, value: number): boolean {
	if (!flush(emitter)) return false;
	emitter.buffer[emitter.bufferPointer++] = value & 0xFF;
	emitter.column++;
	return true;
}

// emitter.c PUT_BREAK
function putBreak(emitter: YamlEmitter): boolean {
	if (!flush(emitter)) return false;
	if (emitter.lineBreak === YamlBreak.CR) emitter.buffer[emitter.bufferPointer++] = 0x0D;
	else if (emitter.lineBreak === YamlBreak.LN) emitter.buffer[emitter.bufferPointer++] = 0x0A;
	else if (emitter.lineBreak === YamlBreak.CRLN) {
		emitter.buffer[emitter.bufferPointer++] = 0x0D;
		emitter.buffer[emitter.bufferPointer++] = 0x0A;
	}
	emitter.column = 0;
	emitter.line++;
	return true;
}

// yaml_private.h COPY into the output buffer
function copy(emitter: YamlEmitter, string: YamlString): void {
	const width = WIDTH(string, 0);
	// Event initializers validate UTF-8; C would loop forever here.
	if (!width) throw Error('libyaml emitter: invalid UTF-8 in scalar');
	for (let k = 0; k < width; k++) emitter.buffer[emitter.bufferPointer++] = string.s[string.pointer++];
}

// emitter.c WRITE
function write(emitter: YamlEmitter, string: YamlString): boolean {
	if (!flush(emitter)) return false;
	copy(emitter, string);
	emitter.column++;
	return true;
}

// emitter.c WRITE_BREAK
function writeBreak(emitter: YamlEmitter, string: YamlString): boolean {
	if (!flush(emitter)) return false;
	if (CHECK(string, 0x0A)) {
		putBreak(emitter);
		string.pointer++;
		return true;
	}
	copy(emitter, string);
	emitter.column = 0;
	emitter.line++;
	return true;
}

// yaml_private.h character classes
function CHECK(string: YamlString, octet: number, offset = 0): boolean {
	return string.at(offset) === octet;
}

function IS_ALPHA(string: YamlString, offset = 0): boolean {
	const c = string.at(offset);
	return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A) || c === 0x5F || c === 0x2D;
}

function IS_ASCII(string: YamlString, offset = 0): boolean {
	return string.at(offset) <= 0x7F;
}

function IS_PRINTABLE(string: YamlString, offset = 0): boolean {
	const c = string.at(offset);
	const c1 = string.at(offset + 1);
	const c2 = string.at(offset + 2);
	return c === 0x0A
		|| (c >= 0x20 && c <= 0x7E)
		|| (c === 0xC2 && c1 >= 0xA0)
		|| (c > 0xC2 && c < 0xED)
		|| (c === 0xED && c1 < 0xA0)
		|| c === 0xEE
		|| (c === 0xEF && !(c1 === 0xBB && c2 === 0xBF) && !(c1 === 0xBF && (c2 === 0xBE || c2 === 0xBF)));
}

function IS_BOM(string: YamlString, offset = 0): boolean {
	return CHECK(string, 0xEF, offset) && CHECK(string, 0xBB, offset + 1) && CHECK(string, 0xBF, offset + 2);
}

function IS_SPACE(string: YamlString, offset = 0): boolean {
	return CHECK(string, 0x20, offset);
}

function IS_BLANK(string: YamlString, offset = 0): boolean {
	return CHECK(string, 0x20, offset) || CHECK(string, 0x09, offset);
}

function IS_BREAK(string: YamlString, offset = 0): boolean {
	return CHECK(string, 0x0D, offset)
		|| CHECK(string, 0x0A, offset)
		|| (CHECK(string, 0xC2, offset) && CHECK(string, 0x85, offset + 1))
		|| (CHECK(string, 0xE2, offset) && CHECK(string, 0x80, offset + 1) && CHECK(string, 0xA8, offset + 2))
		|| (CHECK(string, 0xE2, offset) && CHECK(string, 0x80, offset + 1) && CHECK(string, 0xA9, offset + 2));
}

function IS_BLANKZ(string: YamlString, offset = 0): boolean {
	return IS_BLANK(string, offset) || IS_BREAK(string, offset) || CHECK(string, 0x00, offset);
}

function WIDTH(string: YamlString, offset = 0): number {
	const c = string.at(offset);
	return (c & 0x80) === 0x00 ? 1 : (c & 0xE0) === 0xC0 ? 2 : (c & 0xF0) === 0xE0 ? 3 : (c & 0xF8) === 0xF0 ? 4 : 0;
}

function MOVE(string: YamlString): void {
	string.pointer += WIDTH(string);
}

function stringAssign(value: Uint8Array, length: number, offset = 0): YamlString {
	return new YamlString(value, offset, offset + length);
}

// emitter.c yaml_emitter_set_emitter_error
function yamlEmitterSetEmitterError(emitter: YamlEmitter, problem: string): boolean {
	emitter.error = YamlErrorType.EMITTER_ERROR;
	emitter.problem = problem;
	return false;
}

// emitter.c yaml_emitter_emit
export function yamlEmitterEmit(emitter: YamlEmitter, event: YamlEvent): boolean {
	emitter.events.push(event);
	while (!yamlEmitterNeedMoreEvents(emitter)) {
		const head = emitter.events[emitter.eventsHead];
		if (!yamlEmitterAnalyzeEvent(emitter, head)) return false;
		if (!yamlEmitterStateMachine(emitter, head)) return false;
		emitter.eventsHead++;
		// Drop consumed events so a long stream does not keep them all.
		if (emitter.eventsHead === emitter.events.length) {
			emitter.events = [];
			emitter.eventsHead = 0;
		}
	}
	return true;
}

function queueLength(emitter: YamlEmitter): number {
	return emitter.events.length - emitter.eventsHead;
}

// emitter.c yaml_emitter_need_more_events
function yamlEmitterNeedMoreEvents(emitter: YamlEmitter): boolean {
	let level = 0;
	let accumulate = 0;
	if (queueLength(emitter) === 0) return true;
	switch (emitter.events[emitter.eventsHead].type) {
		case YamlEventType.DOCUMENT_START:
			accumulate = 1;
			break;
		case YamlEventType.SEQUENCE_START:
			accumulate = 2;
			break;
		case YamlEventType.MAPPING_START:
			accumulate = 3;
			break;
		default:
			return false;
	}
	if (queueLength(emitter) > accumulate) return false;
	for (let i = emitter.eventsHead; i < emitter.events.length; i++) {
		switch (emitter.events[i].type) {
			case YamlEventType.STREAM_START:
			case YamlEventType.DOCUMENT_START:
			case YamlEventType.SEQUENCE_START:
			case YamlEventType.MAPPING_START:
				level += 1;
				break;
			case YamlEventType.STREAM_END:
			case YamlEventType.DOCUMENT_END:
			case YamlEventType.SEQUENCE_END:
			case YamlEventType.MAPPING_END:
				level -= 1;
				break;
			default:
				break;
		}
		if (!level) return false;
	}
	return true;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}

// emitter.c yaml_emitter_append_tag_directive
function yamlEmitterAppendTagDirective(emitter: YamlEmitter, value: YamlTagDirective, allowDuplicates: boolean): boolean {
	const handle = cString(value.handle);
	for (const tagDirective of emitter.tagDirectives) {
		if (bytesEqual(handle, tagDirective.handle)) {
			if (allowDuplicates) return true;
			return yamlEmitterSetEmitterError(emitter, 'duplicate %TAG directive');
		}
	}
	emitter.tagDirectives.push({ handle: handle.slice(), prefix: cString(value.prefix).slice() });
	return true;
}

// emitter.c yaml_emitter_increase_indent
function yamlEmitterIncreaseIndent(emitter: YamlEmitter, flow: boolean, indentless: boolean): boolean {
	emitter.indents.push(emitter.indent);
	if (emitter.indent < 0) {
		emitter.indent = flow ? emitter.bestIndent : 0;
	} else if (!indentless) {
		emitter.indent += emitter.bestIndent;
	}
	return true;
}

// STACK POP; upstream never pops an empty stack on these paths.
function pop<T>(stack: T[]): T {
	return stack.pop() as T;
}

// emitter.c yaml_emitter_state_machine
function yamlEmitterStateMachine(emitter: YamlEmitter, event: YamlEvent): boolean {
	switch (emitter.state) {
		case YamlEmitterState.STREAM_START:
			return yamlEmitterEmitStreamStart(emitter, event);
		case YamlEmitterState.FIRST_DOCUMENT_START:
			return yamlEmitterEmitDocumentStart(emitter, event, true);
		case YamlEmitterState.DOCUMENT_START:
			return yamlEmitterEmitDocumentStart(emitter, event, false);
		case YamlEmitterState.DOCUMENT_CONTENT:
			return yamlEmitterEmitDocumentContent(emitter, event);
		case YamlEmitterState.DOCUMENT_END:
			return yamlEmitterEmitDocumentEnd(emitter, event);
		case YamlEmitterState.FLOW_SEQUENCE_FIRST_ITEM:
			return yamlEmitterEmitFlowSequenceItem(emitter, event, true);
		case YamlEmitterState.FLOW_SEQUENCE_ITEM:
			return yamlEmitterEmitFlowSequenceItem(emitter, event, false);
		case YamlEmitterState.FLOW_MAPPING_FIRST_KEY:
			return yamlEmitterEmitFlowMappingKey(emitter, event, true);
		case YamlEmitterState.FLOW_MAPPING_KEY:
			return yamlEmitterEmitFlowMappingKey(emitter, event, false);
		case YamlEmitterState.FLOW_MAPPING_SIMPLE_VALUE:
			return yamlEmitterEmitFlowMappingValue(emitter, event, true);
		case YamlEmitterState.FLOW_MAPPING_VALUE:
			return yamlEmitterEmitFlowMappingValue(emitter, event, false);
		case YamlEmitterState.BLOCK_SEQUENCE_FIRST_ITEM:
			return yamlEmitterEmitBlockSequenceItem(emitter, event, true);
		case YamlEmitterState.BLOCK_SEQUENCE_ITEM:
			return yamlEmitterEmitBlockSequenceItem(emitter, event, false);
		case YamlEmitterState.BLOCK_MAPPING_FIRST_KEY:
			return yamlEmitterEmitBlockMappingKey(emitter, event, true);
		case YamlEmitterState.BLOCK_MAPPING_KEY:
			return yamlEmitterEmitBlockMappingKey(emitter, event, false);
		case YamlEmitterState.BLOCK_MAPPING_SIMPLE_VALUE:
			return yamlEmitterEmitBlockMappingValue(emitter, event, true);
		case YamlEmitterState.BLOCK_MAPPING_VALUE:
			return yamlEmitterEmitBlockMappingValue(emitter, event, false);
		case YamlEmitterState.END:
			return yamlEmitterSetEmitterError(emitter, 'expected nothing after STREAM-END');
		default:
			break;
	}
	return false;
}

// emitter.c yaml_emitter_emit_stream_start
function yamlEmitterEmitStreamStart(emitter: YamlEmitter, event: YamlEvent): boolean {
	emitter.openEnded = 0;
	if (event.type === YamlEventType.STREAM_START) {
		if (!emitter.encoding) emitter.encoding = event.encoding;
		if (!emitter.encoding) emitter.encoding = YamlEncoding.UTF8;
		if (emitter.bestIndent < 2 || emitter.bestIndent > 9) emitter.bestIndent = 2;
		if (emitter.bestWidth >= 0 && emitter.bestWidth <= emitter.bestIndent * 2) emitter.bestWidth = 80;
		if (emitter.bestWidth < 0) emitter.bestWidth = 2147483647;
		if (!emitter.lineBreak) emitter.lineBreak = YamlBreak.LN;
		emitter.indent = -1;
		emitter.line = 0;
		emitter.column = 0;
		emitter.whitespace = true;
		emitter.indention = true;
		if (emitter.encoding !== YamlEncoding.UTF8) {
			if (!yamlEmitterWriteBom(emitter)) return false;
		}
		emitter.state = YamlEmitterState.FIRST_DOCUMENT_START;
		return true;
	}
	return yamlEmitterSetEmitterError(emitter, 'expected STREAM-START');
}

const DEFAULT_TAG_DIRECTIVES: YamlTagDirective[] = [
	{ handle: bytesOf('!'), prefix: bytesOf('!') },
	{ handle: bytesOf('!!'), prefix: bytesOf('tag:yaml.org,2002:') },
];

// emitter.c yaml_emitter_emit_document_start
function yamlEmitterEmitDocumentStart(emitter: YamlEmitter, event: YamlEvent, first: boolean): boolean {
	if (event.type === YamlEventType.DOCUMENT_START) {
		const versionDirective: YamlVersionDirective | null = event.versionDirective;
		const tagDirectives = event.tagDirectives;
		if (versionDirective) {
			if (!yamlEmitterAnalyzeVersionDirective(emitter, versionDirective)) return false;
		}
		for (const tagDirective of tagDirectives) {
			if (!yamlEmitterAnalyzeTagDirective(emitter, tagDirective)) return false;
			if (!yamlEmitterAppendTagDirective(emitter, tagDirective, false)) return false;
		}
		for (const tagDirective of DEFAULT_TAG_DIRECTIVES) {
			if (!yamlEmitterAppendTagDirective(emitter, tagDirective, true)) return false;
		}
		let implicit = event.implicit;
		if (!first || emitter.canonical) implicit = false;
		if ((versionDirective || tagDirectives.length) && emitter.openEnded) {
			if (!yamlEmitterWriteIndicator(emitter, '...', true, false, false)) return false;
			if (!yamlEmitterWriteIndent(emitter)) return false;
		}
		emitter.openEnded = 0;
		if (versionDirective) {
			implicit = false;
			if (!yamlEmitterWriteIndicator(emitter, '%YAML', true, false, false)) return false;
			if (versionDirective.minor === 1) {
				if (!yamlEmitterWriteIndicator(emitter, '1.1', true, false, false)) return false;
			} else {
				if (!yamlEmitterWriteIndicator(emitter, '1.2', true, false, false)) return false;
			}
			if (!yamlEmitterWriteIndent(emitter)) return false;
		}
		if (tagDirectives.length) {
			implicit = false;
			for (const tagDirective of tagDirectives) {
				const handle = cString(tagDirective.handle);
				const prefix = cString(tagDirective.prefix);
				if (!yamlEmitterWriteIndicator(emitter, '%TAG', true, false, false)) return false;
				if (!yamlEmitterWriteTagHandle(emitter, handle, handle.length)) return false;
				if (!yamlEmitterWriteTagContent(emitter, prefix, prefix.length, true)) return false;
				if (!yamlEmitterWriteIndent(emitter)) return false;
			}
		}
		if (yamlEmitterCheckEmptyDocument(emitter)) implicit = false;
		if (!implicit) {
			if (!yamlEmitterWriteIndent(emitter)) return false;
			if (!yamlEmitterWriteIndicator(emitter, '---', true, false, false)) return false;
			if (emitter.canonical) {
				if (!yamlEmitterWriteIndent(emitter)) return false;
			}
		}
		emitter.state = YamlEmitterState.DOCUMENT_CONTENT;
		emitter.openEnded = 0;
		return true;
	} else if (event.type === YamlEventType.STREAM_END) {
		// A block scalar with trailing empty lines at the end of the stream.
		if (emitter.openEnded === 2) {
			if (!yamlEmitterWriteIndicator(emitter, '...', true, false, false)) return false;
			emitter.openEnded = 0;
			if (!yamlEmitterWriteIndent(emitter)) return false;
		}
		if (!yamlEmitterFlush(emitter)) return false;
		emitter.state = YamlEmitterState.END;
		return true;
	}
	return yamlEmitterSetEmitterError(emitter, 'expected DOCUMENT-START or STREAM-END');
}

// emitter.c yaml_emitter_emit_document_content
function yamlEmitterEmitDocumentContent(emitter: YamlEmitter, event: YamlEvent): boolean {
	emitter.states.push(YamlEmitterState.DOCUMENT_END);
	return yamlEmitterEmitNode(emitter, event, true, false, false, false);
}

// emitter.c yaml_emitter_emit_document_end
function yamlEmitterEmitDocumentEnd(emitter: YamlEmitter, event: YamlEvent): boolean {
	if (event.type === YamlEventType.DOCUMENT_END) {
		if (!yamlEmitterWriteIndent(emitter)) return false;
		if (!event.implicit) {
			if (!yamlEmitterWriteIndicator(emitter, '...', true, false, false)) return false;
			emitter.openEnded = 0;
			if (!yamlEmitterWriteIndent(emitter)) return false;
		} else if (!emitter.openEnded) emitter.openEnded = 1;
		if (!yamlEmitterFlush(emitter)) return false;
		emitter.state = YamlEmitterState.DOCUMENT_START;
		emitter.tagDirectives = [];
		return true;
	}
	return yamlEmitterSetEmitterError(emitter, 'expected DOCUMENT-END');
}

// emitter.c yaml_emitter_emit_flow_sequence_item
function yamlEmitterEmitFlowSequenceItem(emitter: YamlEmitter, event: YamlEvent, first: boolean): boolean {
	if (first) {
		if (!yamlEmitterWriteIndicator(emitter, '[', true, true, false)) return false;
		if (!yamlEmitterIncreaseIndent(emitter, true, false)) return false;
		emitter.flowLevel++;
	}
	if (event.type === YamlEventType.SEQUENCE_END) {
		emitter.flowLevel--;
		emitter.indent = pop(emitter.indents);
		if (emitter.canonical && !first) {
			if (!yamlEmitterWriteIndicator(emitter, ',', false, false, false)) return false;
			if (!yamlEmitterWriteIndent(emitter)) return false;
		}
		if (!yamlEmitterWriteIndicator(emitter, ']', false, false, false)) return false;
		emitter.state = pop(emitter.states);
		return true;
	}
	if (!first) {
		if (!yamlEmitterWriteIndicator(emitter, ',', false, false, false)) return false;
	}
	if (emitter.canonical || emitter.column > emitter.bestWidth) {
		if (!yamlEmitterWriteIndent(emitter)) return false;
	}
	emitter.states.push(YamlEmitterState.FLOW_SEQUENCE_ITEM);
	return yamlEmitterEmitNode(emitter, event, false, true, false, false);
}

// emitter.c yaml_emitter_emit_flow_mapping_key
function yamlEmitterEmitFlowMappingKey(emitter: YamlEmitter, event: YamlEvent, first: boolean): boolean {
	if (first) {
		if (!yamlEmitterWriteIndicator(emitter, '{', true, true, false)) return false;
		if (!yamlEmitterIncreaseIndent(emitter, true, false)) return false;
		emitter.flowLevel++;
	}
	if (event.type === YamlEventType.MAPPING_END) {
		emitter.flowLevel--;
		emitter.indent = pop(emitter.indents);
		if (emitter.canonical && !first) {
			if (!yamlEmitterWriteIndicator(emitter, ',', false, false, false)) return false;
			if (!yamlEmitterWriteIndent(emitter)) return false;
		}
		if (!yamlEmitterWriteIndicator(emitter, '}', false, false, false)) return false;
		emitter.state = pop(emitter.states);
		return true;
	}
	if (!first) {
		if (!yamlEmitterWriteIndicator(emitter, ',', false, false, false)) return false;
	}
	if (emitter.canonical || emitter.column > emitter.bestWidth) {
		if (!yamlEmitterWriteIndent(emitter)) return false;
	}
	if (!emitter.canonical && yamlEmitterCheckSimpleKey(emitter)) {
		emitter.states.push(YamlEmitterState.FLOW_MAPPING_SIMPLE_VALUE);
		return yamlEmitterEmitNode(emitter, event, false, false, true, true);
	}
	if (!yamlEmitterWriteIndicator(emitter, '?', true, false, false)) return false;
	emitter.states.push(YamlEmitterState.FLOW_MAPPING_VALUE);
	return yamlEmitterEmitNode(emitter, event, false, false, true, false);
}

// emitter.c yaml_emitter_emit_flow_mapping_value
function yamlEmitterEmitFlowMappingValue(emitter: YamlEmitter, event: YamlEvent, simple: boolean): boolean {
	if (simple) {
		if (!yamlEmitterWriteIndicator(emitter, ':', false, false, false)) return false;
	} else {
		if (emitter.canonical || emitter.column > emitter.bestWidth) {
			if (!yamlEmitterWriteIndent(emitter)) return false;
		}
		if (!yamlEmitterWriteIndicator(emitter, ':', true, false, false)) return false;
	}
	emitter.states.push(YamlEmitterState.FLOW_MAPPING_KEY);
	return yamlEmitterEmitNode(emitter, event, false, false, true, false);
}

// emitter.c yaml_emitter_emit_block_sequence_item
function yamlEmitterEmitBlockSequenceItem(emitter: YamlEmitter, event: YamlEvent, first: boolean): boolean {
	if (first) {
		if (!yamlEmitterIncreaseIndent(emitter, false, emitter.mappingContext && !emitter.indention)) return false;
	}
	if (event.type === YamlEventType.SEQUENCE_END) {
		emitter.indent = pop(emitter.indents);
		emitter.state = pop(emitter.states);
		return true;
	}
	if (!yamlEmitterWriteIndent(emitter)) return false;
	if (!yamlEmitterWriteIndicator(emitter, '-', true, false, true)) return false;
	emitter.states.push(YamlEmitterState.BLOCK_SEQUENCE_ITEM);
	return yamlEmitterEmitNode(emitter, event, false, true, false, false);
}

// emitter.c yaml_emitter_emit_block_mapping_key
function yamlEmitterEmitBlockMappingKey(emitter: YamlEmitter, event: YamlEvent, first: boolean): boolean {
	if (first) {
		if (!yamlEmitterIncreaseIndent(emitter, false, false)) return false;
	}
	if (event.type === YamlEventType.MAPPING_END) {
		emitter.indent = pop(emitter.indents);
		emitter.state = pop(emitter.states);
		return true;
	}
	if (!yamlEmitterWriteIndent(emitter)) return false;
	if (yamlEmitterCheckSimpleKey(emitter)) {
		emitter.states.push(YamlEmitterState.BLOCK_MAPPING_SIMPLE_VALUE);
		return yamlEmitterEmitNode(emitter, event, false, false, true, true);
	}
	if (!yamlEmitterWriteIndicator(emitter, '?', true, false, true)) return false;
	emitter.states.push(YamlEmitterState.BLOCK_MAPPING_VALUE);
	return yamlEmitterEmitNode(emitter, event, false, false, true, false);
}

// emitter.c yaml_emitter_emit_block_mapping_value
function yamlEmitterEmitBlockMappingValue(emitter: YamlEmitter, event: YamlEvent, simple: boolean): boolean {
	if (simple) {
		if (!yamlEmitterWriteIndicator(emitter, ':', false, false, false)) return false;
	} else {
		if (!yamlEmitterWriteIndent(emitter)) return false;
		if (!yamlEmitterWriteIndicator(emitter, ':', true, false, true)) return false;
	}
	emitter.states.push(YamlEmitterState.BLOCK_MAPPING_KEY);
	return yamlEmitterEmitNode(emitter, event, false, false, true, false);
}

// emitter.c yaml_emitter_emit_node
function yamlEmitterEmitNode(emitter: YamlEmitter, event: YamlEvent, root: boolean, sequence: boolean, mapping: boolean, simpleKey: boolean): boolean {
	emitter.rootContext = root;
	emitter.sequenceContext = sequence;
	emitter.mappingContext = mapping;
	emitter.simpleKeyContext = simpleKey;
	switch (event.type) {
		case YamlEventType.ALIAS:
			return yamlEmitterEmitAlias(emitter);
		case YamlEventType.SCALAR:
			return yamlEmitterEmitScalar(emitter, event);
		case YamlEventType.SEQUENCE_START:
			return yamlEmitterEmitSequenceStart(emitter, event);
		case YamlEventType.MAPPING_START:
			return yamlEmitterEmitMappingStart(emitter, event);
		default:
			return yamlEmitterSetEmitterError(emitter, 'expected SCALAR, SEQUENCE-START, MAPPING-START, or ALIAS');
	}
}

// emitter.c yaml_emitter_emit_alias
function yamlEmitterEmitAlias(emitter: YamlEmitter): boolean {
	if (!yamlEmitterProcessAnchor(emitter)) return false;
	if (emitter.simpleKeyContext) {
		if (!put(emitter, 0x20)) return false;
	}
	emitter.state = pop(emitter.states);
	return true;
}

// emitter.c yaml_emitter_emit_scalar
function yamlEmitterEmitScalar(emitter: YamlEmitter, event: YamlEvent): boolean {
	if (!yamlEmitterSelectScalarStyle(emitter, event)) return false;
	if (!yamlEmitterProcessAnchor(emitter)) return false;
	if (!yamlEmitterProcessTag(emitter)) return false;
	if (!yamlEmitterIncreaseIndent(emitter, true, false)) return false;
	if (!yamlEmitterProcessScalar(emitter)) return false;
	emitter.indent = pop(emitter.indents);
	emitter.state = pop(emitter.states);
	return true;
}

// emitter.c yaml_emitter_emit_sequence_start
function yamlEmitterEmitSequenceStart(emitter: YamlEmitter, event: YamlEvent): boolean {
	if (!yamlEmitterProcessAnchor(emitter)) return false;
	if (!yamlEmitterProcessTag(emitter)) return false;
	if (emitter.flowLevel || emitter.canonical || event.style === YamlSequenceStyle.FLOW || yamlEmitterCheckEmptySequence(emitter)) {
		emitter.state = YamlEmitterState.FLOW_SEQUENCE_FIRST_ITEM;
	} else {
		emitter.state = YamlEmitterState.BLOCK_SEQUENCE_FIRST_ITEM;
	}
	return true;
}

// emitter.c yaml_emitter_emit_mapping_start
function yamlEmitterEmitMappingStart(emitter: YamlEmitter, event: YamlEvent): boolean {
	if (!yamlEmitterProcessAnchor(emitter)) return false;
	if (!yamlEmitterProcessTag(emitter)) return false;
	if (emitter.flowLevel || emitter.canonical || event.style === YamlMappingStyle.FLOW || yamlEmitterCheckEmptyMapping(emitter)) {
		emitter.state = YamlEmitterState.FLOW_MAPPING_FIRST_KEY;
	} else {
		emitter.state = YamlEmitterState.BLOCK_MAPPING_FIRST_KEY;
	}
	return true;
}

// emitter.c yaml_emitter_check_empty_document
function yamlEmitterCheckEmptyDocument(_emitter: YamlEmitter): boolean {
	return false;
}

// emitter.c yaml_emitter_check_empty_sequence
function yamlEmitterCheckEmptySequence(emitter: YamlEmitter): boolean {
	if (queueLength(emitter) < 2) return false;
	return emitter.events[emitter.eventsHead].type === YamlEventType.SEQUENCE_START
		&& emitter.events[emitter.eventsHead + 1].type === YamlEventType.SEQUENCE_END;
}

// emitter.c yaml_emitter_check_empty_mapping
function yamlEmitterCheckEmptyMapping(emitter: YamlEmitter): boolean {
	if (queueLength(emitter) < 2) return false;
	return emitter.events[emitter.eventsHead].type === YamlEventType.MAPPING_START
		&& emitter.events[emitter.eventsHead + 1].type === YamlEventType.MAPPING_END;
}

// emitter.c yaml_emitter_check_simple_key
function yamlEmitterCheckSimpleKey(emitter: YamlEmitter): boolean {
	const event = emitter.events[emitter.eventsHead];
	let length = 0;
	switch (event.type) {
		case YamlEventType.ALIAS:
			length += emitter.anchorData.anchorLength;
			break;
		case YamlEventType.SCALAR:
			if (emitter.scalarData.multiline) return false;
			length += emitter.anchorData.anchorLength
				+ emitter.tagData.handleLength
				+ emitter.tagData.suffixLength
				+ emitter.scalarData.length;
			break;
		case YamlEventType.SEQUENCE_START:
			if (!yamlEmitterCheckEmptySequence(emitter)) return false;
			length += emitter.anchorData.anchorLength
				+ emitter.tagData.handleLength
				+ emitter.tagData.suffixLength;
			break;
		case YamlEventType.MAPPING_START:
			if (!yamlEmitterCheckEmptyMapping(emitter)) return false;
			length += emitter.anchorData.anchorLength
				+ emitter.tagData.handleLength
				+ emitter.tagData.suffixLength;
			break;
		default:
			return false;
	}
	if (length > 128) return false;
	return true;
}

// emitter.c yaml_emitter_select_scalar_style
function yamlEmitterSelectScalarStyle(emitter: YamlEmitter, event: YamlEvent): boolean {
	let style = event.style as YamlScalarStyle;
	const noTag = !emitter.tagData.handle && !emitter.tagData.suffix;
	if (noTag && !event.plainImplicit && !event.quotedImplicit) {
		return yamlEmitterSetEmitterError(emitter, 'neither tag nor implicit flags are specified');
	}
	if (style === YamlScalarStyle.ANY) style = YamlScalarStyle.PLAIN;
	if (emitter.canonical) style = YamlScalarStyle.DOUBLE_QUOTED;
	if (emitter.simpleKeyContext && emitter.scalarData.multiline) style = YamlScalarStyle.DOUBLE_QUOTED;
	if (style === YamlScalarStyle.PLAIN) {
		if ((emitter.flowLevel && !emitter.scalarData.flowPlainAllowed)
			|| (!emitter.flowLevel && !emitter.scalarData.blockPlainAllowed)) style = YamlScalarStyle.SINGLE_QUOTED;
		if (!emitter.scalarData.length && (emitter.flowLevel || emitter.simpleKeyContext)) style = YamlScalarStyle.SINGLE_QUOTED;
		if (noTag && !event.plainImplicit) style = YamlScalarStyle.SINGLE_QUOTED;
	}
	if (style === YamlScalarStyle.SINGLE_QUOTED) {
		if (!emitter.scalarData.singleQuotedAllowed) style = YamlScalarStyle.DOUBLE_QUOTED;
	}
	if (style === YamlScalarStyle.LITERAL || style === YamlScalarStyle.FOLDED) {
		if (!emitter.scalarData.blockAllowed || emitter.flowLevel || emitter.simpleKeyContext) style = YamlScalarStyle.DOUBLE_QUOTED;
	}
	if (noTag && !event.quotedImplicit && style !== YamlScalarStyle.PLAIN) {
		emitter.tagData.handle = bytesOf('!');
		emitter.tagData.handleLength = 1;
	}
	emitter.scalarData.style = style;
	return true;
}

// emitter.c yaml_emitter_process_anchor
function yamlEmitterProcessAnchor(emitter: YamlEmitter): boolean {
	if (!emitter.anchorData.anchor) return true;
	if (!yamlEmitterWriteIndicator(emitter, emitter.anchorData.alias ? '*' : '&', true, false, false)) return false;
	return yamlEmitterWriteAnchor(emitter, emitter.anchorData.anchor, emitter.anchorData.anchorLength);
}

// emitter.c yaml_emitter_process_tag
function yamlEmitterProcessTag(emitter: YamlEmitter): boolean {
	if (!emitter.tagData.handle && !emitter.tagData.suffix) return true;
	if (emitter.tagData.handle) {
		if (!yamlEmitterWriteTagHandle(emitter, emitter.tagData.handle, emitter.tagData.handleLength)) return false;
		if (emitter.tagData.suffix) {
			if (!yamlEmitterWriteTagContent(emitter, emitter.tagData.suffix, emitter.tagData.suffixLength, false)) return false;
		}
	} else {
		if (!yamlEmitterWriteIndicator(emitter, '!<', true, false, false)) return false;
		if (!yamlEmitterWriteTagContent(emitter, emitter.tagData.suffix!, emitter.tagData.suffixLength, false)) return false;
		if (!yamlEmitterWriteIndicator(emitter, '>', false, false, false)) return false;
	}
	return true;
}

// emitter.c yaml_emitter_process_scalar
function yamlEmitterProcessScalar(emitter: YamlEmitter): boolean {
	const value = emitter.scalarData.value!;
	const length = emitter.scalarData.length;
	switch (emitter.scalarData.style) {
		case YamlScalarStyle.PLAIN:
			return yamlEmitterWritePlainScalar(emitter, value, length, !emitter.simpleKeyContext);
		case YamlScalarStyle.SINGLE_QUOTED:
			return yamlEmitterWriteSingleQuotedScalar(emitter, value, length, !emitter.simpleKeyContext);
		case YamlScalarStyle.DOUBLE_QUOTED:
			return yamlEmitterWriteDoubleQuotedScalar(emitter, value, length, !emitter.simpleKeyContext);
		case YamlScalarStyle.LITERAL:
			return yamlEmitterWriteLiteralScalar(emitter, value, length);
		case YamlScalarStyle.FOLDED:
			return yamlEmitterWriteFoldedScalar(emitter, value, length);
		default:
			break;
	}
	return false;
}

// emitter.c yaml_emitter_analyze_version_directive
function yamlEmitterAnalyzeVersionDirective(emitter: YamlEmitter, versionDirective: YamlVersionDirective): boolean {
	if (versionDirective.major !== 1 || (versionDirective.minor !== 1 && versionDirective.minor !== 2)) {
		return yamlEmitterSetEmitterError(emitter, 'incompatible %YAML directive');
	}
	return true;
}

// emitter.c yaml_emitter_analyze_tag_directive
function yamlEmitterAnalyzeTagDirective(emitter: YamlEmitter, tagDirective: YamlTagDirective): boolean {
	const handleBytes = cString(tagDirective.handle);
	const prefixBytes = cString(tagDirective.prefix);
	const handle = stringAssign(handleBytes, handleBytes.length);
	if (handle.start === handle.end) return yamlEmitterSetEmitterError(emitter, 'tag handle must not be empty');
	if (handleBytes[0] !== 0x21) return yamlEmitterSetEmitterError(emitter, 'tag handle must start with \'!\'');
	if (handleBytes[handle.end - 1] !== 0x21) return yamlEmitterSetEmitterError(emitter, 'tag handle must end with \'!\'');
	handle.pointer++;
	while (handle.pointer < handle.end - 1) {
		if (!IS_ALPHA(handle)) return yamlEmitterSetEmitterError(emitter, 'tag handle must contain alphanumerical characters only');
		MOVE(handle);
	}
	if (prefixBytes.length === 0) return yamlEmitterSetEmitterError(emitter, 'tag prefix must not be empty');
	return true;
}

// emitter.c yaml_emitter_analyze_anchor
function yamlEmitterAnalyzeAnchor(emitter: YamlEmitter, anchor: Uint8Array, alias: boolean): boolean {
	const bytes = cString(anchor);
	const string = stringAssign(bytes, bytes.length);
	if (string.start === string.end) {
		return yamlEmitterSetEmitterError(emitter, alias ? 'alias value must not be empty' : 'anchor value must not be empty');
	}
	while (string.pointer !== string.end) {
		if (!IS_ALPHA(string)) {
			return yamlEmitterSetEmitterError(emitter, alias ?
				'alias value must contain alphanumerical characters only' :
				'anchor value must contain alphanumerical characters only');
		}
		MOVE(string);
	}
	emitter.anchorData.anchor = bytes;
	emitter.anchorData.anchorLength = bytes.length;
	emitter.anchorData.alias = alias;
	return true;
}

// emitter.c yaml_emitter_analyze_tag
function yamlEmitterAnalyzeTag(emitter: YamlEmitter, tag: Uint8Array): boolean {
	const bytes = cString(tag);
	if (bytes.length === 0) return yamlEmitterSetEmitterError(emitter, 'tag value must not be empty');
	for (const tagDirective of emitter.tagDirectives) {
		const prefixLength = tagDirective.prefix.length;
		if (prefixLength < bytes.length && bytesEqual(tagDirective.prefix, bytes.subarray(0, prefixLength))) {
			emitter.tagData.handle = tagDirective.handle;
			emitter.tagData.handleLength = tagDirective.handle.length;
			emitter.tagData.suffix = bytes.subarray(prefixLength);
			emitter.tagData.suffixLength = bytes.length - prefixLength;
			return true;
		}
	}
	emitter.tagData.suffix = bytes;
	emitter.tagData.suffixLength = bytes.length;
	return true;
}

// emitter.c yaml_emitter_analyze_scalar
function yamlEmitterAnalyzeScalar(emitter: YamlEmitter, value: Uint8Array, length: number): boolean {
	let blockIndicators = false;
	let flowIndicators = false;
	let lineBreaks = false;
	let specialCharacters = false;
	let leadingSpace = false;
	let leadingBreak = false;
	let trailingSpace = false;
	let trailingBreak = false;
	let breakSpace = false;
	let spaceBreak = false;
	let precededByWhitespace = false;
	let followedByWhitespace = false;
	let previousSpace = false;
	let previousBreak = false;
	const string = stringAssign(value, length);
	const data = emitter.scalarData;
	data.value = value;
	data.length = length;
	if (string.start === string.end) {
		data.multiline = false;
		data.flowPlainAllowed = false;
		data.blockPlainAllowed = true;
		data.singleQuotedAllowed = true;
		data.blockAllowed = false;
		return true;
	}
	if ((CHECK(string, 0x2D, 0) && CHECK(string, 0x2D, 1) && CHECK(string, 0x2D, 2))
		|| (CHECK(string, 0x2E, 0) && CHECK(string, 0x2E, 1) && CHECK(string, 0x2E, 2))) {
		blockIndicators = true;
		flowIndicators = true;
	}
	precededByWhitespace = true;
	followedByWhitespace = IS_BLANKZ(string, WIDTH(string));
	while (string.pointer !== string.end) {
		if (string.start === string.pointer) {
			if (CHECK(string, 0x23) || CHECK(string, 0x2C)
				|| CHECK(string, 0x5B) || CHECK(string, 0x5D)
				|| CHECK(string, 0x7B) || CHECK(string, 0x7D)
				|| CHECK(string, 0x26) || CHECK(string, 0x2A)
				|| CHECK(string, 0x21) || CHECK(string, 0x7C)
				|| CHECK(string, 0x3E) || CHECK(string, 0x27)
				|| CHECK(string, 0x22) || CHECK(string, 0x25)
				|| CHECK(string, 0x40) || CHECK(string, 0x60)) {
				flowIndicators = true;
				blockIndicators = true;
			}
			if (CHECK(string, 0x3F) || CHECK(string, 0x3A)) {
				flowIndicators = true;
				if (followedByWhitespace) blockIndicators = true;
			}
			if (CHECK(string, 0x2D) && followedByWhitespace) {
				flowIndicators = true;
				blockIndicators = true;
			}
		} else {
			if (CHECK(string, 0x2C) || CHECK(string, 0x3F)
				|| CHECK(string, 0x5B) || CHECK(string, 0x5D)
				|| CHECK(string, 0x7B) || CHECK(string, 0x7D)) {
				flowIndicators = true;
			}
			if (CHECK(string, 0x3A)) {
				flowIndicators = true;
				if (followedByWhitespace) blockIndicators = true;
			}
			if (CHECK(string, 0x23) && precededByWhitespace) {
				flowIndicators = true;
				blockIndicators = true;
			}
		}
		if (!IS_PRINTABLE(string) || (!IS_ASCII(string) && !emitter.unicode)) specialCharacters = true;
		if (IS_BREAK(string)) lineBreaks = true;
		if (IS_SPACE(string)) {
			if (string.start === string.pointer) leadingSpace = true;
			if (string.pointer + WIDTH(string) === string.end) trailingSpace = true;
			if (previousBreak) breakSpace = true;
			previousSpace = true;
			previousBreak = false;
		} else if (IS_BREAK(string)) {
			if (string.start === string.pointer) leadingBreak = true;
			if (string.pointer + WIDTH(string) === string.end) trailingBreak = true;
			if (previousSpace) spaceBreak = true;
			previousSpace = false;
			previousBreak = true;
		} else {
			previousSpace = false;
			previousBreak = false;
		}
		precededByWhitespace = IS_BLANKZ(string);
		MOVE(string);
		if (string.pointer !== string.end) followedByWhitespace = IS_BLANKZ(string, WIDTH(string));
	}
	data.multiline = lineBreaks;
	data.flowPlainAllowed = true;
	data.blockPlainAllowed = true;
	data.singleQuotedAllowed = true;
	data.blockAllowed = true;
	if (leadingSpace || leadingBreak || trailingSpace || trailingBreak) {
		data.flowPlainAllowed = false;
		data.blockPlainAllowed = false;
	}
	if (trailingSpace) data.blockAllowed = false;
	if (breakSpace) {
		data.flowPlainAllowed = false;
		data.blockPlainAllowed = false;
		data.singleQuotedAllowed = false;
	}
	if (spaceBreak || specialCharacters) {
		data.flowPlainAllowed = false;
		data.blockPlainAllowed = false;
		data.singleQuotedAllowed = false;
		data.blockAllowed = false;
	}
	if (lineBreaks) {
		data.flowPlainAllowed = false;
		data.blockPlainAllowed = false;
	}
	if (flowIndicators) data.flowPlainAllowed = false;
	if (blockIndicators) data.blockPlainAllowed = false;
	return true;
}

// emitter.c yaml_emitter_analyze_event
function yamlEmitterAnalyzeEvent(emitter: YamlEmitter, event: YamlEvent): boolean {
	emitter.anchorData.anchor = null;
	emitter.anchorData.anchorLength = 0;
	emitter.tagData.handle = null;
	emitter.tagData.handleLength = 0;
	emitter.tagData.suffix = null;
	emitter.tagData.suffixLength = 0;
	emitter.scalarData.value = null;
	emitter.scalarData.length = 0;
	switch (event.type) {
		case YamlEventType.ALIAS:
			if (!yamlEmitterAnalyzeAnchor(emitter, event.anchor!, true)) return false;
			return true;
		case YamlEventType.SCALAR:
			if (event.anchor) {
				if (!yamlEmitterAnalyzeAnchor(emitter, event.anchor, false)) return false;
			}
			if (event.tag && (emitter.canonical || (!event.plainImplicit && !event.quotedImplicit))) {
				if (!yamlEmitterAnalyzeTag(emitter, event.tag)) return false;
			}
			if (!yamlEmitterAnalyzeScalar(emitter, event.value, event.value.length)) return false;
			return true;
		case YamlEventType.SEQUENCE_START:
		case YamlEventType.MAPPING_START:
			if (event.anchor) {
				if (!yamlEmitterAnalyzeAnchor(emitter, event.anchor, false)) return false;
			}
			if (event.tag && (emitter.canonical || !event.implicit)) {
				if (!yamlEmitterAnalyzeTag(emitter, event.tag)) return false;
			}
			return true;
		default:
			return true;
	}
}

// emitter.c yaml_emitter_write_bom
function yamlEmitterWriteBom(emitter: YamlEmitter): boolean {
	if (!flush(emitter)) return false;
	emitter.buffer[emitter.bufferPointer++] = 0xEF;
	emitter.buffer[emitter.bufferPointer++] = 0xBB;
	emitter.buffer[emitter.bufferPointer++] = 0xBF;
	return true;
}

// emitter.c yaml_emitter_write_indent
function yamlEmitterWriteIndent(emitter: YamlEmitter): boolean {
	const indent = (emitter.indent >= 0) ? emitter.indent : 0;
	if (!emitter.indention || emitter.column > indent || (emitter.column === indent && !emitter.whitespace)) {
		if (!putBreak(emitter)) return false;
	}
	while (emitter.column < indent) {
		if (!put(emitter, 0x20)) return false;
	}
	emitter.whitespace = true;
	emitter.indention = true;
	return true;
}

// emitter.c yaml_emitter_write_indicator
function yamlEmitterWriteIndicator(emitter: YamlEmitter, indicator: string, needWhitespace: boolean, isWhitespace: boolean, isIndention: boolean): boolean {
	const bytes = bytesOf(indicator);
	const string = stringAssign(bytes, bytes.length);
	if (needWhitespace && !emitter.whitespace) {
		if (!put(emitter, 0x20)) return false;
	}
	while (string.pointer !== string.end) {
		if (!write(emitter, string)) return false;
	}
	emitter.whitespace = isWhitespace;
	emitter.indention = emitter.indention && isIndention;
	return true;
}

// emitter.c yaml_emitter_write_anchor
function yamlEmitterWriteAnchor(emitter: YamlEmitter, value: Uint8Array, length: number): boolean {
	const string = stringAssign(value, length);
	while (string.pointer !== string.end) {
		if (!write(emitter, string)) return false;
	}
	emitter.whitespace = false;
	emitter.indention = false;
	return true;
}

// emitter.c yaml_emitter_write_tag_handle
function yamlEmitterWriteTagHandle(emitter: YamlEmitter, value: Uint8Array, length: number): boolean {
	const string = stringAssign(value, length);
	if (!emitter.whitespace) {
		if (!put(emitter, 0x20)) return false;
	}
	while (string.pointer !== string.end) {
		if (!write(emitter, string)) return false;
	}
	emitter.whitespace = false;
	emitter.indention = false;
	return true;
}

// emitter.c yaml_emitter_write_tag_content
function yamlEmitterWriteTagContent(emitter: YamlEmitter, value: Uint8Array, length: number, needWhitespace: boolean): boolean {
	const string = stringAssign(value, length);
	if (needWhitespace && !emitter.whitespace) {
		if (!put(emitter, 0x20)) return false;
	}
	const hex = (n: number) => n + (n < 10 ? 0x30 : 0x41 - 10);
	while (string.pointer !== string.end) {
		if (IS_ALPHA(string)
			|| CHECK(string, 0x3B) || CHECK(string, 0x2F)
			|| CHECK(string, 0x3F) || CHECK(string, 0x3A)
			|| CHECK(string, 0x40) || CHECK(string, 0x26)
			|| CHECK(string, 0x3D) || CHECK(string, 0x2B)
			|| CHECK(string, 0x24) || CHECK(string, 0x2C)
			|| CHECK(string, 0x5F) || CHECK(string, 0x2E)
			|| CHECK(string, 0x7E) || CHECK(string, 0x2A)
			|| CHECK(string, 0x27) || CHECK(string, 0x28)
			|| CHECK(string, 0x29) || CHECK(string, 0x5B)
			|| CHECK(string, 0x5D)) {
			if (!write(emitter, string)) return false;
		} else {
			let width = WIDTH(string);
			while (width--) {
				const octet = string.s[string.pointer++];
				if (!put(emitter, 0x25)) return false;
				if (!put(emitter, hex(octet >> 4))) return false;
				if (!put(emitter, hex(octet & 0x0F))) return false;
			}
		}
	}
	emitter.whitespace = false;
	emitter.indention = false;
	return true;
}

// emitter.c yaml_emitter_write_plain_scalar
function yamlEmitterWritePlainScalar(emitter: YamlEmitter, value: Uint8Array, length: number, allowBreaks: boolean): boolean {
	let spaces = false;
	let breaks = false;
	const string = stringAssign(value, length);
	// Upstream avoids a trailing space for empty values in block mode.
	if (!emitter.whitespace && (length || emitter.flowLevel)) {
		if (!put(emitter, 0x20)) return false;
	}
	while (string.pointer !== string.end) {
		if (IS_SPACE(string)) {
			if (allowBreaks && !spaces && emitter.column > emitter.bestWidth && !IS_SPACE(string, 1)) {
				if (!yamlEmitterWriteIndent(emitter)) return false;
				MOVE(string);
			} else {
				if (!write(emitter, string)) return false;
			}
			spaces = true;
		} else if (IS_BREAK(string)) {
			if (!breaks && CHECK(string, 0x0A)) {
				if (!putBreak(emitter)) return false;
			}
			if (!writeBreak(emitter, string)) return false;
			emitter.indention = true;
			breaks = true;
		} else {
			if (breaks) {
				if (!yamlEmitterWriteIndent(emitter)) return false;
			}
			if (!write(emitter, string)) return false;
			emitter.indention = false;
			spaces = false;
			breaks = false;
		}
	}
	emitter.whitespace = false;
	emitter.indention = false;
	return true;
}

// emitter.c yaml_emitter_write_single_quoted_scalar
function yamlEmitterWriteSingleQuotedScalar(emitter: YamlEmitter, value: Uint8Array, length: number, allowBreaks: boolean): boolean {
	let spaces = false;
	let breaks = false;
	const string = stringAssign(value, length);
	if (!yamlEmitterWriteIndicator(emitter, '\'', true, false, false)) return false;
	while (string.pointer !== string.end) {
		if (IS_SPACE(string)) {
			if (allowBreaks && !spaces && emitter.column > emitter.bestWidth
				&& string.pointer !== string.start
				&& string.pointer !== string.end - 1
				&& !IS_SPACE(string, 1)) {
				if (!yamlEmitterWriteIndent(emitter)) return false;
				MOVE(string);
			} else {
				if (!write(emitter, string)) return false;
			}
			spaces = true;
		} else if (IS_BREAK(string)) {
			if (!breaks && CHECK(string, 0x0A)) {
				if (!putBreak(emitter)) return false;
			}
			if (!writeBreak(emitter, string)) return false;
			emitter.indention = true;
			breaks = true;
		} else {
			if (breaks) {
				if (!yamlEmitterWriteIndent(emitter)) return false;
			}
			if (CHECK(string, 0x27)) {
				if (!put(emitter, 0x27)) return false;
			}
			if (!write(emitter, string)) return false;
			emitter.indention = false;
			spaces = false;
			breaks = false;
		}
	}
	if (breaks) {
		if (!yamlEmitterWriteIndent(emitter)) return false;
	}
	if (!yamlEmitterWriteIndicator(emitter, '\'', false, false, false)) return false;
	emitter.whitespace = false;
	emitter.indention = false;
	return true;
}

// emitter.c yaml_emitter_write_double_quoted_scalar
function yamlEmitterWriteDoubleQuotedScalar(emitter: YamlEmitter, value: Uint8Array, length: number, allowBreaks: boolean): boolean {
	let spaces = false;
	const string = stringAssign(value, length);
	if (!yamlEmitterWriteIndicator(emitter, '"', true, false, false)) return false;
	while (string.pointer !== string.end) {
		if (!IS_PRINTABLE(string) || (!emitter.unicode && !IS_ASCII(string))
			|| IS_BOM(string) || IS_BREAK(string)
			|| CHECK(string, 0x22) || CHECK(string, 0x5C)) {
			let octet = string.at(0);
			let width = (octet & 0x80) === 0x00 ? 1 :
				(octet & 0xE0) === 0xC0 ? 2 :
				(octet & 0xF0) === 0xE0 ? 3 :
				(octet & 0xF8) === 0xF0 ? 4 : 0;
			let code = (octet & 0x80) === 0x00 ? octet & 0x7F :
				(octet & 0xE0) === 0xC0 ? octet & 0x1F :
				(octet & 0xF0) === 0xE0 ? octet & 0x0F :
				(octet & 0xF8) === 0xF0 ? octet & 0x07 : 0;
			for (let k = 1; k < width; k++) {
				octet = string.at(k);
				code = ((code << 6) + (octet & 0x3F)) >>> 0;
			}
			string.pointer += width;
			if (!put(emitter, 0x5C)) return false;
			switch (code) {
				case 0x00: if (!put(emitter, 0x30)) return false; break;
				case 0x07: if (!put(emitter, 0x61)) return false; break;
				case 0x08: if (!put(emitter, 0x62)) return false; break;
				case 0x09: if (!put(emitter, 0x74)) return false; break;
				case 0x0A: if (!put(emitter, 0x6E)) return false; break;
				case 0x0B: if (!put(emitter, 0x76)) return false; break;
				case 0x0C: if (!put(emitter, 0x66)) return false; break;
				case 0x0D: if (!put(emitter, 0x72)) return false; break;
				case 0x1B: if (!put(emitter, 0x65)) return false; break;
				case 0x22: if (!put(emitter, 0x22)) return false; break;
				case 0x5C: if (!put(emitter, 0x5C)) return false; break;
				case 0x85: if (!put(emitter, 0x4E)) return false; break;
				case 0xA0: if (!put(emitter, 0x5F)) return false; break;
				case 0x2028: if (!put(emitter, 0x4C)) return false; break;
				case 0x2029: if (!put(emitter, 0x50)) return false; break;
				default:
					if (code <= 0xFF) {
						if (!put(emitter, 0x78)) return false;
						width = 2;
					} else if (code <= 0xFFFF) {
						if (!put(emitter, 0x75)) return false;
						width = 4;
					} else {
						if (!put(emitter, 0x55)) return false;
						width = 8;
					}
					for (let k = (width - 1) * 4; k >= 0; k -= 4) {
						const digit = (code >>> k) & 0x0F;
						if (!put(emitter, digit + (digit < 10 ? 0x30 : 0x41 - 10))) return false;
					}
			}
			spaces = false;
		} else if (IS_SPACE(string)) {
			if (allowBreaks && !spaces && emitter.column > emitter.bestWidth
				&& string.pointer !== string.start
				&& string.pointer !== string.end - 1) {
				if (!yamlEmitterWriteIndent(emitter)) return false;
				if (IS_SPACE(string, 1)) {
					if (!put(emitter, 0x5C)) return false;
				}
				MOVE(string);
			} else {
				if (!write(emitter, string)) return false;
			}
			spaces = true;
		} else {
			if (!write(emitter, string)) return false;
			spaces = false;
		}
	}
	if (!yamlEmitterWriteIndicator(emitter, '"', false, false, false)) return false;
	emitter.whitespace = false;
	emitter.indention = false;
	return true;
}

// emitter.c yaml_emitter_write_block_scalar_hints
function yamlEmitterWriteBlockScalarHints(emitter: YamlEmitter, original: YamlString): boolean {
	const string = new YamlString(original.s, original.pointer, original.end, original.start);
	let chompHint: string | null = null;
	if (IS_SPACE(string) || IS_BREAK(string)) {
		const indentHint = String.fromCharCode(0x30 + emitter.bestIndent);
		if (!yamlEmitterWriteIndicator(emitter, indentHint, false, false, false)) return false;
	}
	emitter.openEnded = 0;
	string.pointer = string.end;
	if (string.start === string.pointer) {
		chompHint = '-';
	} else {
		do {
			string.pointer--;
		} while ((string.s[string.pointer] & 0xC0) === 0x80);
		if (!IS_BREAK(string)) {
			chompHint = '-';
		} else if (string.start === string.pointer) {
			chompHint = '+';
			emitter.openEnded = 2;
		} else {
			do {
				string.pointer--;
			} while ((string.s[string.pointer] & 0xC0) === 0x80);
			if (IS_BREAK(string)) {
				chompHint = '+';
				emitter.openEnded = 2;
			}
		}
	}
	if (chompHint) {
		if (!yamlEmitterWriteIndicator(emitter, chompHint, false, false, false)) return false;
	}
	return true;
}

// emitter.c yaml_emitter_write_literal_scalar
function yamlEmitterWriteLiteralScalar(emitter: YamlEmitter, value: Uint8Array, length: number): boolean {
	let breaks = true;
	const string = stringAssign(value, length);
	if (!yamlEmitterWriteIndicator(emitter, '|', true, false, false)) return false;
	if (!yamlEmitterWriteBlockScalarHints(emitter, string)) return false;
	if (!putBreak(emitter)) return false;
	emitter.indention = true;
	emitter.whitespace = true;
	while (string.pointer !== string.end) {
		if (IS_BREAK(string)) {
			if (!writeBreak(emitter, string)) return false;
			emitter.indention = true;
			breaks = true;
		} else {
			if (breaks) {
				if (!yamlEmitterWriteIndent(emitter)) return false;
			}
			if (!write(emitter, string)) return false;
			emitter.indention = false;
			breaks = false;
		}
	}
	return true;
}

// emitter.c yaml_emitter_write_folded_scalar
function yamlEmitterWriteFoldedScalar(emitter: YamlEmitter, value: Uint8Array, length: number): boolean {
	let breaks = true;
	let leadingSpaces = true;
	const string = stringAssign(value, length);
	if (!yamlEmitterWriteIndicator(emitter, '>', true, false, false)) return false;
	if (!yamlEmitterWriteBlockScalarHints(emitter, string)) return false;
	if (!putBreak(emitter)) return false;
	emitter.indention = true;
	emitter.whitespace = true;
	while (string.pointer !== string.end) {
		if (IS_BREAK(string)) {
			if (!breaks && !leadingSpaces && CHECK(string, 0x0A)) {
				let k = 0;
				while (IS_BREAK(string, k)) k += WIDTH(string, k);
				if (!IS_BLANKZ(string, k)) {
					if (!putBreak(emitter)) return false;
				}
			}
			if (!writeBreak(emitter, string)) return false;
			emitter.indention = true;
			breaks = true;
		} else {
			if (breaks) {
				if (!yamlEmitterWriteIndent(emitter)) return false;
				leadingSpaces = IS_BLANK(string);
			}
			if (!breaks && IS_SPACE(string) && !IS_SPACE(string, 1) && emitter.column > emitter.bestWidth) {
				if (!yamlEmitterWriteIndent(emitter)) return false;
				MOVE(string);
			} else {
				if (!write(emitter, string)) return false;
			}
			emitter.indention = false;
			breaks = false;
		}
	}
	return true;
}
