// libyaml 0.2.5 src/reader.c, the yaml_parser_t struct of include/yaml.h,
// the buffer macros of src/yaml_private.h and the parser part of src/api.c.
// Copyright (c) 2017-2020 Ingy dot Net, (c) 2006-2016 Kirill Simonov.
// SPDX-License-Identifier: MIT
// The vendored C is .parity/xfdesktop-wasm/src/yaml-0.2.5. The buffers keep
// C's sizes and memmove points so reader errors surface at the same token.
import { YamlEncoding, YamlErrorType, yamlMark, type YamlMark, type YamlTagDirective, type YamlToken } from './yaml.ts';

export const INPUT_RAW_BUFFER_SIZE = 16384;
export const INPUT_BUFFER_SIZE = INPUT_RAW_BUFFER_SIZE * 3;

// yaml_read_handler_t: fill buffer[0, size) and return the byte count, or
// null for a read error.
export type YamlReadHandler = (buffer: Uint8Array, size: number) => number | null;

export interface YamlSimpleKey {
	possible: boolean;
	required: boolean;
	tokenNumber: number;
	mark: YamlMark;
}

export enum YamlParserState {
	STREAM_START = 0,
	IMPLICIT_DOCUMENT_START,
	DOCUMENT_START,
	DOCUMENT_CONTENT,
	DOCUMENT_END,
	BLOCK_NODE,
	BLOCK_NODE_OR_INDENTLESS_SEQUENCE,
	FLOW_NODE,
	BLOCK_SEQUENCE_FIRST_ENTRY,
	BLOCK_SEQUENCE_ENTRY,
	INDENTLESS_SEQUENCE_ENTRY,
	BLOCK_MAPPING_FIRST_KEY,
	BLOCK_MAPPING_KEY,
	BLOCK_MAPPING_VALUE,
	FLOW_SEQUENCE_FIRST_ENTRY,
	FLOW_SEQUENCE_ENTRY,
	FLOW_SEQUENCE_ENTRY_MAPPING_KEY,
	FLOW_SEQUENCE_ENTRY_MAPPING_VALUE,
	FLOW_SEQUENCE_ENTRY_MAPPING_END,
	FLOW_MAPPING_FIRST_KEY,
	FLOW_MAPPING_KEY,
	FLOW_MAPPING_VALUE,
	FLOW_MAPPING_EMPTY_VALUE,
	END,
}

// yaml_parser_t. buffer.start and raw_buffer.start are index 0.
export class YamlParser {
	error = YamlErrorType.NO_ERROR;
	problem: string | null = null;
	problemOffset = 0;
	problemValue = 0;
	problemMark = yamlMark();
	context: string | null = null;
	contextMark = yamlMark();

	readHandler: YamlReadHandler | null = null;
	eof = false;
	buffer = new Uint8Array(INPUT_BUFFER_SIZE);
	bufferPointer = 0;
	bufferLast = 0;
	unread = 0;
	rawBuffer = new Uint8Array(INPUT_RAW_BUFFER_SIZE);
	rawPointer = 0;
	rawLast = 0;
	encoding = YamlEncoding.ANY;
	offset = 0;
	mark = yamlMark();

	streamStartProduced = false;
	streamEndProduced = false;
	flowLevel = 0;
	tokens: YamlToken[] = [];
	tokensParsed = 0;
	tokenAvailable = false;
	indents: number[] = [];
	indent = 0;
	simpleKeyAllowed = false;
	simpleKeys: YamlSimpleKey[] = [];

	states: YamlParserState[] = [];
	state = YamlParserState.STREAM_START;
	marks: YamlMark[] = [];
	tagDirectives: YamlTagDirective[] = [];
}

// api.c yaml_parser_initialize: the constructor allocates the buffers.
export function yamlParserInitialize(): YamlParser {
	return new YamlParser();
}

// api.c yaml_parser_set_input_string
export function yamlParserSetInputString(parser: YamlParser, input: Uint8Array): void {
	let current = 0;
	parser.readHandler = (buffer, size) => {
		if (current === input.length) return 0;
		if (size > input.length - current) size = input.length - current;
		buffer.set(input.subarray(current, current + size));
		current += size;
		return size;
	};
}

// api.c yaml_parser_set_input
export function yamlParserSetInput(parser: YamlParser, handler: YamlReadHandler): void {
	parser.readHandler = handler;
}

// api.c yaml_parser_set_encoding
export function yamlParserSetEncoding(parser: YamlParser, encoding: YamlEncoding): void {
	parser.encoding = encoding;
}

// yaml_private.h character class macros on parser->buffer.
export function at(parser: YamlParser, offset: number): number {
	return parser.buffer[parser.bufferPointer + offset] ?? 0;
}
export function checkAt(parser: YamlParser, octet: number, offset: number): boolean {
	return at(parser, offset) === octet;
}
export function check(parser: YamlParser, ch: string): boolean {
	return at(parser, 0) === ch.charCodeAt(0);
}
export function isAlphaAt(parser: YamlParser, offset: number): boolean {
	const c = at(parser, offset);
	return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A) || c === 0x5F || c === 0x2D;
}
export function isDigitAt(parser: YamlParser, offset: number): boolean {
	const c = at(parser, offset);
	return c >= 0x30 && c <= 0x39;
}
export function asDigitAt(parser: YamlParser, offset: number): number {
	return at(parser, offset) - 0x30;
}
export function isHexAt(parser: YamlParser, offset: number): boolean {
	const c = at(parser, offset);
	return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
}
export function asHexAt(parser: YamlParser, offset: number): number {
	const c = at(parser, offset);
	return (c >= 0x41 && c <= 0x46) ? c - 0x41 + 10 : (c >= 0x61 && c <= 0x66) ? c - 0x61 + 10 : c - 0x30;
}
export function isZAt(parser: YamlParser, offset: number): boolean {
	return at(parser, offset) === 0;
}
export function isBomAt(parser: YamlParser, offset: number): boolean {
	return checkAt(parser, 0xEF, offset) && checkAt(parser, 0xBB, offset + 1) && checkAt(parser, 0xBF, offset + 2);
}
export function isSpaceAt(parser: YamlParser, offset: number): boolean {
	return at(parser, offset) === 0x20;
}
export function isTabAt(parser: YamlParser, offset: number): boolean {
	return at(parser, offset) === 0x09;
}
export function isBlankAt(parser: YamlParser, offset: number): boolean {
	return isSpaceAt(parser, offset) || isTabAt(parser, offset);
}
export function isBreakAt(parser: YamlParser, offset: number): boolean {
	return checkAt(parser, 0x0D, offset)
		|| checkAt(parser, 0x0A, offset)
		|| (checkAt(parser, 0xC2, offset) && checkAt(parser, 0x85, offset + 1))
		|| (checkAt(parser, 0xE2, offset) && checkAt(parser, 0x80, offset + 1) && checkAt(parser, 0xA8, offset + 2))
		|| (checkAt(parser, 0xE2, offset) && checkAt(parser, 0x80, offset + 1) && checkAt(parser, 0xA9, offset + 2));
}
export function isCrlfAt(parser: YamlParser, offset: number): boolean {
	return checkAt(parser, 0x0D, offset) && checkAt(parser, 0x0A, offset + 1);
}
export function isBreakzAt(parser: YamlParser, offset: number): boolean {
	return isBreakAt(parser, offset) || isZAt(parser, offset);
}
export function isSpacezAt(parser: YamlParser, offset: number): boolean {
	return isSpaceAt(parser, offset) || isBreakzAt(parser, offset);
}
export function isBlankzAt(parser: YamlParser, offset: number): boolean {
	return isBlankAt(parser, offset) || isBreakzAt(parser, offset);
}
export function widthOf(octet: number): number {
	return (octet & 0x80) === 0x00 ? 1 :
		(octet & 0xE0) === 0xC0 ? 2 :
		(octet & 0xF0) === 0xE0 ? 3 :
		(octet & 0xF8) === 0xF0 ? 4 : 0;
}

// yaml_string_t: a zero-filled growable byte string. C tests start[0] and
// start[1], which read 0 past the content because CLEAR and extend zero it.
export class YamlString {
	buf = new Uint8Array(16);
	length = 0;

	ensure(extra: number): void {
		while (this.buf.length - this.length <= extra) {
			const grown = new Uint8Array(this.buf.length * 2);
			grown.set(this.buf);
			this.buf = grown;
		}
	}
	push(octet: number): void {
		this.ensure(5);
		this.buf[this.length++] = octet;
	}
	byteAt(index: number): number {
		return this.buf[index] ?? 0;
	}
	// yaml_private.h CLEAR
	clear(): void {
		this.length = 0;
		this.buf.fill(0);
	}
	// api.c yaml_string_join
	join(other: YamlString): void {
		if (!other.length) return;
		this.ensure(other.length);
		this.buf.set(other.buf.subarray(0, other.length), this.length);
		this.length += other.length;
	}
	bytes(): Uint8Array {
		return this.buf.slice(0, this.length);
	}
}

// scanner.c CACHE
export function cache(parser: YamlParser, length: number): boolean {
	return parser.unread >= length ? true : yamlParserUpdateBuffer(parser, length);
}

// scanner.c SKIP
export function skip(parser: YamlParser): void {
	parser.mark.index++;
	parser.mark.column++;
	parser.unread--;
	parser.bufferPointer += widthOf(at(parser, 0));
}

// scanner.c SKIP_LINE
export function skipLine(parser: YamlParser): void {
	if (isCrlfAt(parser, 0)) {
		parser.mark.index += 2;
		parser.mark.column = 0;
		parser.mark.line++;
		parser.unread -= 2;
		parser.bufferPointer += 2;
	} else if (isBreakAt(parser, 0)) {
		parser.mark.index++;
		parser.mark.column = 0;
		parser.mark.line++;
		parser.unread--;
		parser.bufferPointer += widthOf(at(parser, 0));
	}
}

// scanner.c READ (with the COPY macro)
export function read(parser: YamlParser, string: YamlString): void {
	const width = widthOf(at(parser, 0));
	for (let k = 0; k < width; k++) string.push(parser.buffer[parser.bufferPointer++]);
	parser.mark.index++;
	parser.mark.column++;
	parser.unread--;
}

// scanner.c READ_LINE
export function readLine(parser: YamlParser, string: YamlString): void {
	if (checkAt(parser, 0x0D, 0) && checkAt(parser, 0x0A, 1)) {
		string.push(0x0A);
		parser.bufferPointer += 2;
		parser.mark.index += 2;
		parser.mark.column = 0;
		parser.mark.line++;
		parser.unread -= 2;
	} else if (checkAt(parser, 0x0D, 0) || checkAt(parser, 0x0A, 0)) {
		string.push(0x0A);
		parser.bufferPointer++;
		parser.mark.index++;
		parser.mark.column = 0;
		parser.mark.line++;
		parser.unread--;
	} else if (checkAt(parser, 0xC2, 0) && checkAt(parser, 0x85, 1)) {
		string.push(0x0A);
		parser.bufferPointer += 2;
		parser.mark.index++;
		parser.mark.column = 0;
		parser.mark.line++;
		parser.unread--;
	} else if (checkAt(parser, 0xE2, 0) && checkAt(parser, 0x80, 1) && (checkAt(parser, 0xA8, 2) || checkAt(parser, 0xA9, 2))) {
		string.push(parser.buffer[parser.bufferPointer++]);
		string.push(parser.buffer[parser.bufferPointer++]);
		string.push(parser.buffer[parser.bufferPointer++]);
		parser.mark.index++;
		parser.mark.column = 0;
		parser.mark.line++;
		parser.unread--;
	}
}

// reader.c yaml_parser_set_reader_error
function yamlParserSetReaderError(parser: YamlParser, problem: string, offset: number, value: number): false {
	parser.error = YamlErrorType.READER_ERROR;
	parser.problem = problem;
	parser.problemOffset = offset;
	parser.problemValue = value;
	return false;
}

function rawStartsWith(parser: YamlParser, bytes: readonly number[]): boolean {
	if (parser.rawLast - parser.rawPointer < bytes.length) return false;
	return bytes.every((octet, i) => parser.rawBuffer[parser.rawPointer + i] === octet);
}

// reader.c yaml_parser_determine_encoding
function yamlParserDetermineEncoding(parser: YamlParser): boolean {
	while (!parser.eof && parser.rawLast - parser.rawPointer < 3) {
		if (!yamlParserUpdateRawBuffer(parser)) return false;
	}
	if (rawStartsWith(parser, [0xFF, 0xFE])) {
		parser.encoding = YamlEncoding.UTF16LE;
		parser.rawPointer += 2;
		parser.offset += 2;
	} else if (rawStartsWith(parser, [0xFE, 0xFF])) {
		parser.encoding = YamlEncoding.UTF16BE;
		parser.rawPointer += 2;
		parser.offset += 2;
	} else if (rawStartsWith(parser, [0xEF, 0xBB, 0xBF])) {
		parser.encoding = YamlEncoding.UTF8;
		parser.rawPointer += 3;
		parser.offset += 3;
	} else {
		parser.encoding = YamlEncoding.UTF8;
	}
	return true;
}

// reader.c yaml_parser_update_raw_buffer
function yamlParserUpdateRawBuffer(parser: YamlParser): boolean {
	if (parser.rawPointer === 0 && parser.rawLast === INPUT_RAW_BUFFER_SIZE) return true;
	if (parser.eof) return true;
	if (0 < parser.rawPointer && parser.rawPointer < parser.rawLast) {
		parser.rawBuffer.copyWithin(0, parser.rawPointer, parser.rawLast);
	}
	parser.rawLast -= parser.rawPointer;
	parser.rawPointer = 0;
	const sizeRead = parser.readHandler!(parser.rawBuffer.subarray(parser.rawLast), INPUT_RAW_BUFFER_SIZE - parser.rawLast);
	if (sizeRead === null) {
		return yamlParserSetReaderError(parser, 'input error', parser.offset, -1);
	}
	parser.rawLast += sizeRead;
	if (!sizeRead) parser.eof = true;
	return true;
}

// reader.c yaml_parser_update_buffer
export function yamlParserUpdateBuffer(parser: YamlParser, length: number): boolean {
	let first = true;
	if (parser.eof && parser.rawPointer === parser.rawLast) return true;
	if (parser.unread >= length) return true;
	if (!parser.encoding) {
		if (!yamlParserDetermineEncoding(parser)) return false;
	}
	if (0 < parser.bufferPointer && parser.bufferPointer < parser.bufferLast) {
		const size = parser.bufferLast - parser.bufferPointer;
		parser.buffer.copyWithin(0, parser.bufferPointer, parser.bufferLast);
		parser.bufferPointer = 0;
		parser.bufferLast = size;
	} else if (parser.bufferPointer === parser.bufferLast) {
		parser.bufferPointer = 0;
		parser.bufferLast = 0;
	}
	while (parser.unread < length) {
		if (!first || parser.rawPointer === parser.rawLast) {
			if (!yamlParserUpdateRawBuffer(parser)) return false;
		}
		first = false;
		while (parser.rawPointer !== parser.rawLast) {
			let value = 0;
			let value2 = 0;
			let incomplete = false;
			let octet: number;
			let width = 0;
			const rawUnread = parser.rawLast - parser.rawPointer;
			const raw = parser.rawBuffer;
			const p = parser.rawPointer;
			switch (parser.encoding) {
				case YamlEncoding.UTF8:
					octet = raw[p];
					width = widthOf(octet);
					if (!width) return yamlParserSetReaderError(parser, 'invalid leading UTF-8 octet', parser.offset, octet);
					if (width > rawUnread) {
						if (parser.eof) return yamlParserSetReaderError(parser, 'incomplete UTF-8 octet sequence', parser.offset, -1);
						incomplete = true;
						break;
					}
					value = (octet & 0x80) === 0x00 ? octet & 0x7F :
						(octet & 0xE0) === 0xC0 ? octet & 0x1F :
						(octet & 0xF0) === 0xE0 ? octet & 0x0F :
						(octet & 0xF8) === 0xF0 ? octet & 0x07 : 0;
					for (let k = 1; k < width; k++) {
						octet = raw[p + k];
						if ((octet & 0xC0) !== 0x80) return yamlParserSetReaderError(parser, 'invalid trailing UTF-8 octet', parser.offset + k, octet);
						value = (value << 6) + (octet & 0x3F);
					}
					if (!((width === 1) || (width === 2 && value >= 0x80) || (width === 3 && value >= 0x800) || (width === 4 && value >= 0x10000))) {
						return yamlParserSetReaderError(parser, 'invalid length of a UTF-8 sequence', parser.offset, -1);
					}
					if ((value >= 0xD800 && value <= 0xDFFF) || value > 0x10FFFF) {
						return yamlParserSetReaderError(parser, 'invalid Unicode character', parser.offset, value);
					}
					break;
				case YamlEncoding.UTF16LE:
				case YamlEncoding.UTF16BE: {
					const low = parser.encoding === YamlEncoding.UTF16LE ? 0 : 1;
					const high = parser.encoding === YamlEncoding.UTF16LE ? 1 : 0;
					if (rawUnread < 2) {
						if (parser.eof) return yamlParserSetReaderError(parser, 'incomplete UTF-16 character', parser.offset, -1);
						incomplete = true;
						break;
					}
					value = raw[p + low] + (raw[p + high] << 8);
					if ((value & 0xFC00) === 0xDC00) return yamlParserSetReaderError(parser, 'unexpected low surrogate area', parser.offset, value);
					if ((value & 0xFC00) === 0xD800) {
						width = 4;
						if (rawUnread < 4) {
							if (parser.eof) return yamlParserSetReaderError(parser, 'incomplete UTF-16 surrogate pair', parser.offset, -1);
							incomplete = true;
							break;
						}
						value2 = raw[p + low + 2] + (raw[p + high + 2] << 8);
						if ((value2 & 0xFC00) !== 0xDC00) return yamlParserSetReaderError(parser, 'expected low surrogate area', parser.offset + 2, value2);
						value = 0x10000 + ((value & 0x3FF) << 10) + (value2 & 0x3FF);
					} else {
						width = 2;
					}
					break;
				}
			}
			if (incomplete) break;
			if (!(value === 0x09 || value === 0x0A || value === 0x0D
				|| (value >= 0x20 && value <= 0x7E)
				|| (value === 0x85) || (value >= 0xA0 && value <= 0xD7FF)
				|| (value >= 0xE000 && value <= 0xFFFD)
				|| (value >= 0x10000 && value <= 0x10FFFF))) {
				return yamlParserSetReaderError(parser, 'control characters are not allowed', parser.offset, value);
			}
			parser.rawPointer += width;
			parser.offset += width;
			const b = parser.buffer;
			if (value <= 0x7F) {
				b[parser.bufferLast++] = value;
			} else if (value <= 0x7FF) {
				b[parser.bufferLast++] = 0xC0 + (value >> 6);
				b[parser.bufferLast++] = 0x80 + (value & 0x3F);
			} else if (value <= 0xFFFF) {
				b[parser.bufferLast++] = 0xE0 + (value >> 12);
				b[parser.bufferLast++] = 0x80 + ((value >> 6) & 0x3F);
				b[parser.bufferLast++] = 0x80 + (value & 0x3F);
			} else {
				b[parser.bufferLast++] = 0xF0 + (value >> 18);
				b[parser.bufferLast++] = 0x80 + ((value >> 12) & 0x3F);
				b[parser.bufferLast++] = 0x80 + ((value >> 6) & 0x3F);
				b[parser.bufferLast++] = 0x80 + (value & 0x3F);
			}
			parser.unread++;
		}
		if (parser.eof) {
			parser.buffer[parser.bufferLast++] = 0;
			parser.unread++;
			return true;
		}
	}
	// MAX_FILE_SIZE is half of size_t; a JS input cannot reach it.
	return true;
}
