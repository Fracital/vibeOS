// libyaml 0.2.5 include/yaml.h and the event part of src/api.c.
// Copyright (c) 2017-2020 Ingy dot Net, (c) 2006-2016 Kirill Simonov.
// SPDX-License-Identifier: MIT
// The wasm xfdesktop links libyaml 0.2.5 (sources in
// .parity/xfdesktop-wasm/src/yaml-0.2.5) for icons.screen0.yaml. This port
// keeps its bytes-in, bytes-out model: scalar values, anchors and tags are
// UTF-8 byte arrays, so lengths, marks and strncmp results match C.

export enum YamlEncoding {
	ANY = 0,
	UTF8 = 1,
	UTF16LE = 2,
	UTF16BE = 3,
}

export enum YamlBreak {
	ANY = 0,
	CR = 1,
	LN = 2,
	CRLN = 3,
}

export enum YamlErrorType {
	NO_ERROR = 0,
	MEMORY_ERROR = 1,
	READER_ERROR = 2,
	SCANNER_ERROR = 3,
	PARSER_ERROR = 4,
	COMPOSER_ERROR = 5,
	WRITER_ERROR = 6,
	EMITTER_ERROR = 7,
}

export interface YamlMark {
	index: number;
	line: number;
	column: number;
}

export enum YamlScalarStyle {
	ANY = 0,
	PLAIN = 1,
	SINGLE_QUOTED = 2,
	DOUBLE_QUOTED = 3,
	LITERAL = 4,
	FOLDED = 5,
}

export enum YamlSequenceStyle {
	ANY = 0,
	BLOCK = 1,
	FLOW = 2,
}

export enum YamlMappingStyle {
	ANY = 0,
	BLOCK = 1,
	FLOW = 2,
}

export enum YamlTokenType {
	NO_TOKEN = 0,
	STREAM_START,
	STREAM_END,
	VERSION_DIRECTIVE,
	TAG_DIRECTIVE,
	DOCUMENT_START,
	DOCUMENT_END,
	BLOCK_SEQUENCE_START,
	BLOCK_MAPPING_START,
	BLOCK_END,
	FLOW_SEQUENCE_START,
	FLOW_SEQUENCE_END,
	FLOW_MAPPING_START,
	FLOW_MAPPING_END,
	BLOCK_ENTRY,
	FLOW_ENTRY,
	KEY,
	VALUE,
	ALIAS,
	ANCHOR,
	TAG,
	SCALAR,
}

export interface YamlVersionDirective {
	major: number;
	minor: number;
}

export interface YamlTagDirective {
	handle: Uint8Array;
	prefix: Uint8Array;
}

// yaml_token_t: the union members that apply to the token type are set.
export interface YamlToken {
	type: YamlTokenType;
	startMark: YamlMark;
	endMark: YamlMark;
	encoding: YamlEncoding;
	value: Uint8Array;
	handle: Uint8Array;
	suffix: Uint8Array;
	prefix: Uint8Array;
	style: YamlScalarStyle;
	major: number;
	minor: number;
}

export enum YamlEventType {
	NO_EVENT = 0,
	STREAM_START,
	STREAM_END,
	DOCUMENT_START,
	DOCUMENT_END,
	ALIAS,
	SCALAR,
	SEQUENCE_START,
	SEQUENCE_END,
	MAPPING_START,
	MAPPING_END,
}

// yaml_event_t flattened: data.stream_start.encoding is encoding,
// data.document_start.* are versionDirective, tagDirectives and implicit,
// data.scalar.value is value (data.scalar.length is value.length), and so on.
export interface YamlEvent {
	type: YamlEventType;
	startMark: YamlMark;
	endMark: YamlMark;
	encoding: YamlEncoding;
	versionDirective: YamlVersionDirective | null;
	tagDirectives: YamlTagDirective[];
	implicit: boolean;
	anchor: Uint8Array | null;
	tag: Uint8Array | null;
	value: Uint8Array;
	plainImplicit: boolean;
	quotedImplicit: boolean;
	style: number;
}

const EMPTY = new Uint8Array(0);

export function yamlMark(index = 0, line = 0, column = 0): YamlMark {
	return { index, line, column };
}

// The *_EVENT_INIT macros memset the event before filling it.
export function newYamlEvent(type: YamlEventType, startMark: YamlMark, endMark: YamlMark): YamlEvent {
	return {
		type,
		startMark: { ...startMark },
		endMark: { ...endMark },
		encoding: YamlEncoding.ANY,
		versionDirective: null,
		tagDirectives: [],
		implicit: false,
		anchor: null,
		tag: null,
		value: EMPTY,
		plainImplicit: false,
		quotedImplicit: false,
		style: 0,
	};
}

export function newYamlToken(type: YamlTokenType, startMark: YamlMark, endMark: YamlMark): YamlToken {
	return {
		type,
		startMark: { ...startMark },
		endMark: { ...endMark },
		encoding: YamlEncoding.ANY,
		value: EMPTY,
		handle: EMPTY,
		suffix: EMPTY,
		prefix: EMPTY,
		style: YamlScalarStyle.ANY,
		major: 0,
		minor: 0,
	};
}

// C strings stop at the first NUL; strlen and strdup see only that prefix.
export function cString(bytes: Uint8Array): Uint8Array {
	const nul = bytes.indexOf(0);
	return nul < 0 ? bytes : bytes.subarray(0, nul);
}

// api.c yaml_check_utf8
export function yamlCheckUtf8(start: Uint8Array, length = start.length): boolean {
	let pointer = 0;
	const end = length;
	while (pointer < end) {
		let octet = start[pointer];
		const width = (octet & 0x80) === 0x00 ? 1 :
			(octet & 0xE0) === 0xC0 ? 2 :
			(octet & 0xF0) === 0xE0 ? 3 :
			(octet & 0xF8) === 0xF0 ? 4 : 0;
		let value = (octet & 0x80) === 0x00 ? octet & 0x7F :
			(octet & 0xE0) === 0xC0 ? octet & 0x1F :
			(octet & 0xF0) === 0xE0 ? octet & 0x0F :
			(octet & 0xF8) === 0xF0 ? octet & 0x07 : 0;
		if (!width) return false;
		if (pointer + width > end) return false;
		for (let k = 1; k < width; k++) {
			octet = start[pointer + k];
			if ((octet & 0xC0) !== 0x80) return false;
			value = (value << 6) + (octet & 0x3F);
		}
		if (!((width === 1) ||
			(width === 2 && value >= 0x80) ||
			(width === 3 && value >= 0x800) ||
			(width === 4 && value >= 0x10000))) return false;
		pointer += width;
	}
	return true;
}

// The initializers return null where C returns 0 (invalid UTF-8).

// api.c yaml_stream_start_event_initialize
export function yamlStreamStartEventInitialize(encoding: YamlEncoding): YamlEvent {
	const mark = yamlMark();
	const event = newYamlEvent(YamlEventType.STREAM_START, mark, mark);
	event.encoding = encoding;
	return event;
}

// api.c yaml_stream_end_event_initialize
export function yamlStreamEndEventInitialize(): YamlEvent {
	const mark = yamlMark();
	return newYamlEvent(YamlEventType.STREAM_END, mark, mark);
}

// api.c yaml_document_start_event_initialize
export function yamlDocumentStartEventInitialize(versionDirective: YamlVersionDirective | null, tagDirectives: readonly YamlTagDirective[], implicit: boolean): YamlEvent | null {
	const mark = yamlMark();
	const copy: YamlTagDirective[] = [];
	for (const tagDirective of tagDirectives) {
		const handle = cString(tagDirective.handle);
		const prefix = cString(tagDirective.prefix);
		if (!yamlCheckUtf8(handle)) return null;
		if (!yamlCheckUtf8(prefix)) return null;
		copy.push({ handle: handle.slice(), prefix: prefix.slice() });
	}
	const event = newYamlEvent(YamlEventType.DOCUMENT_START, mark, mark);
	event.versionDirective = versionDirective ? { major: versionDirective.major, minor: versionDirective.minor } : null;
	event.tagDirectives = copy;
	event.implicit = implicit;
	return event;
}

// api.c yaml_document_end_event_initialize
export function yamlDocumentEndEventInitialize(implicit: boolean): YamlEvent {
	const mark = yamlMark();
	const event = newYamlEvent(YamlEventType.DOCUMENT_END, mark, mark);
	event.implicit = implicit;
	return event;
}

// api.c yaml_alias_event_initialize
export function yamlAliasEventInitialize(anchor: Uint8Array): YamlEvent | null {
	const mark = yamlMark();
	const copy = cString(anchor);
	if (!yamlCheckUtf8(copy)) return null;
	const event = newYamlEvent(YamlEventType.ALIAS, mark, mark);
	event.anchor = copy.slice();
	return event;
}

// api.c yaml_scalar_event_initialize; a negative length means strlen.
export function yamlScalarEventInitialize(anchor: Uint8Array | null, tag: Uint8Array | null, value: Uint8Array, length: number,
	plainImplicit: boolean, quotedImplicit: boolean, style: YamlScalarStyle): YamlEvent | null {
	const mark = yamlMark();
	let anchorCopy: Uint8Array | null = null;
	let tagCopy: Uint8Array | null = null;
	if (anchor) {
		anchorCopy = cString(anchor);
		if (!yamlCheckUtf8(anchorCopy)) return null;
		anchorCopy = anchorCopy.slice();
	}
	if (tag) {
		tagCopy = cString(tag);
		if (!yamlCheckUtf8(tagCopy)) return null;
		tagCopy = tagCopy.slice();
	}
	if (length < 0) length = cString(value).length;
	if (!yamlCheckUtf8(value, length)) return null;
	const event = newYamlEvent(YamlEventType.SCALAR, mark, mark);
	event.anchor = anchorCopy;
	event.tag = tagCopy;
	event.value = value.slice(0, length);
	event.plainImplicit = plainImplicit;
	event.quotedImplicit = quotedImplicit;
	event.style = style;
	return event;
}

// api.c yaml_sequence_start_event_initialize
export function yamlSequenceStartEventInitialize(anchor: Uint8Array | null, tag: Uint8Array | null, implicit: boolean, style: YamlSequenceStyle): YamlEvent | null {
	return collectionStart(YamlEventType.SEQUENCE_START, anchor, tag, implicit, style);
}

// api.c yaml_sequence_end_event_initialize
export function yamlSequenceEndEventInitialize(): YamlEvent {
	const mark = yamlMark();
	return newYamlEvent(YamlEventType.SEQUENCE_END, mark, mark);
}

// api.c yaml_mapping_start_event_initialize
export function yamlMappingStartEventInitialize(anchor: Uint8Array | null, tag: Uint8Array | null, implicit: boolean, style: YamlMappingStyle): YamlEvent | null {
	return collectionStart(YamlEventType.MAPPING_START, anchor, tag, implicit, style);
}

// api.c yaml_mapping_end_event_initialize
export function yamlMappingEndEventInitialize(): YamlEvent {
	const mark = yamlMark();
	return newYamlEvent(YamlEventType.MAPPING_END, mark, mark);
}

function collectionStart(type: YamlEventType, anchor: Uint8Array | null, tag: Uint8Array | null, implicit: boolean, style: number): YamlEvent | null {
	const mark = yamlMark();
	let anchorCopy: Uint8Array | null = null;
	let tagCopy: Uint8Array | null = null;
	if (anchor) {
		anchorCopy = cString(anchor);
		if (!yamlCheckUtf8(anchorCopy)) return null;
		anchorCopy = anchorCopy.slice();
	}
	if (tag) {
		tagCopy = cString(tag);
		if (!yamlCheckUtf8(tagCopy)) return null;
		tagCopy = tagCopy.slice();
	}
	const event = newYamlEvent(type, mark, mark);
	event.anchor = anchorCopy;
	event.tag = tagCopy;
	event.implicit = implicit;
	event.style = style;
	return event;
}
