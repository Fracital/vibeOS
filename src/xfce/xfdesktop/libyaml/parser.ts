// libyaml 0.2.5 src/parser.c.
// Copyright (c) 2017-2020 Ingy dot Net, (c) 2006-2016 Kirill Simonov.
// SPDX-License-Identifier: MIT
// The vendored C is .parity/xfdesktop-wasm/src/yaml-0.2.5. Tags, handles and
// prefixes are compared and joined as C strings (strcmp, strlen), so a %00
// escape truncates them exactly as in C.
import {
	YamlErrorType, YamlEventType, YamlMappingStyle, YamlScalarStyle, YamlSequenceStyle, YamlTokenType,
	newYamlEvent, yamlMark, cString, type YamlEvent, type YamlMark, type YamlTagDirective, type YamlToken, type YamlVersionDirective,
} from './yaml.ts';
import { YamlParserState as S, type YamlParser } from './reader.ts';
import { yamlParserFetchMoreTokens } from './scanner.ts';

export { yamlParserInitialize, yamlParserSetInput, yamlParserSetInputString, yamlParserSetEncoding, YamlParser } from './reader.ts';

function copyMark(mark: YamlMark): YamlMark {
	return yamlMark(mark.index, mark.line, mark.column);
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((octet, i) => octet === b[i]);
}

// C strcmp(a, b) == 0 on NUL-terminated buffers.
function strEqual(a: Uint8Array, b: Uint8Array): boolean {
	return bytesEqual(cString(a), cString(b));
}

const ascii = (text: string): Uint8Array => Uint8Array.from(text, ch => ch.charCodeAt(0));

// parser.c PEEK_TOKEN
function peekToken(parser: YamlParser): YamlToken | null {
	return (parser.tokenAvailable || yamlParserFetchMoreTokens(parser)) ? parser.tokens[0] : null;
}

// parser.c SKIP_TOKEN
function skipToken(parser: YamlParser): void {
	parser.tokenAvailable = false;
	parser.tokensParsed++;
	parser.streamEndProduced = parser.tokens[0].type === YamlTokenType.STREAM_END;
	parser.tokens.shift();
}

// parser.c yaml_parser_parse: null where C returns 0. After the end of the
// stream or an error, C returns 1 with a zeroed (NO_EVENT) event.
export function yamlParserParse(parser: YamlParser): YamlEvent | null {
	if (parser.streamEndProduced || parser.error || parser.state === S.END) {
		return newYamlEvent(YamlEventType.NO_EVENT, yamlMark(), yamlMark());
	}
	return yamlParserStateMachine(parser);
}

// parser.c yaml_parser_set_parser_error
function yamlParserSetParserError(parser: YamlParser, problem: string, problemMark: YamlMark): null {
	parser.error = YamlErrorType.PARSER_ERROR;
	parser.problem = problem;
	parser.problemMark = copyMark(problemMark);
	return null;
}

// parser.c yaml_parser_set_parser_error_context
function yamlParserSetParserErrorContext(parser: YamlParser, context: string, contextMark: YamlMark, problem: string, problemMark: YamlMark): null {
	parser.error = YamlErrorType.PARSER_ERROR;
	parser.context = context;
	parser.contextMark = copyMark(contextMark);
	parser.problem = problem;
	parser.problemMark = copyMark(problemMark);
	return null;
}

// parser.c yaml_parser_state_machine
function yamlParserStateMachine(parser: YamlParser): YamlEvent | null {
	switch (parser.state) {
		case S.STREAM_START: return yamlParserParseStreamStart(parser);
		case S.IMPLICIT_DOCUMENT_START: return yamlParserParseDocumentStart(parser, true);
		case S.DOCUMENT_START: return yamlParserParseDocumentStart(parser, false);
		case S.DOCUMENT_CONTENT: return yamlParserParseDocumentContent(parser);
		case S.DOCUMENT_END: return yamlParserParseDocumentEnd(parser);
		case S.BLOCK_NODE: return yamlParserParseNode(parser, true, false);
		case S.BLOCK_NODE_OR_INDENTLESS_SEQUENCE: return yamlParserParseNode(parser, true, true);
		case S.FLOW_NODE: return yamlParserParseNode(parser, false, false);
		case S.BLOCK_SEQUENCE_FIRST_ENTRY: return yamlParserParseBlockSequenceEntry(parser, true);
		case S.BLOCK_SEQUENCE_ENTRY: return yamlParserParseBlockSequenceEntry(parser, false);
		case S.INDENTLESS_SEQUENCE_ENTRY: return yamlParserParseIndentlessSequenceEntry(parser);
		case S.BLOCK_MAPPING_FIRST_KEY: return yamlParserParseBlockMappingKey(parser, true);
		case S.BLOCK_MAPPING_KEY: return yamlParserParseBlockMappingKey(parser, false);
		case S.BLOCK_MAPPING_VALUE: return yamlParserParseBlockMappingValue(parser);
		case S.FLOW_SEQUENCE_FIRST_ENTRY: return yamlParserParseFlowSequenceEntry(parser, true);
		case S.FLOW_SEQUENCE_ENTRY: return yamlParserParseFlowSequenceEntry(parser, false);
		case S.FLOW_SEQUENCE_ENTRY_MAPPING_KEY: return yamlParserParseFlowSequenceEntryMappingKey(parser);
		case S.FLOW_SEQUENCE_ENTRY_MAPPING_VALUE: return yamlParserParseFlowSequenceEntryMappingValue(parser);
		case S.FLOW_SEQUENCE_ENTRY_MAPPING_END: return yamlParserParseFlowSequenceEntryMappingEnd(parser);
		case S.FLOW_MAPPING_FIRST_KEY: return yamlParserParseFlowMappingKey(parser, true);
		case S.FLOW_MAPPING_KEY: return yamlParserParseFlowMappingKey(parser, false);
		case S.FLOW_MAPPING_VALUE: return yamlParserParseFlowMappingValue(parser, false);
		case S.FLOW_MAPPING_EMPTY_VALUE: return yamlParserParseFlowMappingValue(parser, true);
		default: return null;
	}
}

// parser.c yaml_parser_parse_stream_start
function yamlParserParseStreamStart(parser: YamlParser): YamlEvent | null {
	const token = peekToken(parser);
	if (!token) return null;
	if (token.type !== YamlTokenType.STREAM_START) {
		return yamlParserSetParserError(parser, 'did not find expected <stream-start>', token.startMark);
	}
	parser.state = S.IMPLICIT_DOCUMENT_START;
	const event = newYamlEvent(YamlEventType.STREAM_START, token.startMark, token.startMark);
	event.encoding = token.encoding;
	skipToken(parser);
	return event;
}

// parser.c yaml_parser_parse_document_start
function yamlParserParseDocumentStart(parser: YamlParser, implicit: boolean): YamlEvent | null {
	let token = peekToken(parser);
	if (!token) return null;
	if (!implicit) {
		while (token.type === YamlTokenType.DOCUMENT_END) {
			skipToken(parser);
			token = peekToken(parser);
			if (!token) return null;
		}
	}
	if (implicit && token.type !== YamlTokenType.VERSION_DIRECTIVE &&
		token.type !== YamlTokenType.TAG_DIRECTIVE &&
		token.type !== YamlTokenType.DOCUMENT_START &&
		token.type !== YamlTokenType.STREAM_END) {
		if (!yamlParserProcessDirectives(parser, false)) return null;
		parser.states.push(S.DOCUMENT_END);
		parser.state = S.BLOCK_NODE;
		const event = newYamlEvent(YamlEventType.DOCUMENT_START, token.startMark, token.startMark);
		event.implicit = true;
		return event;
	} else if (token.type !== YamlTokenType.STREAM_END) {
		const startMark = copyMark(token.startMark);
		const directives = yamlParserProcessDirectives(parser, true);
		if (!directives) return null;
		token = peekToken(parser);
		if (!token) return null;
		if (token.type !== YamlTokenType.DOCUMENT_START) {
			return yamlParserSetParserError(parser, 'did not find expected <document start>', token.startMark);
		}
		parser.states.push(S.DOCUMENT_END);
		parser.state = S.DOCUMENT_CONTENT;
		const endMark = token.endMark;
		const event = newYamlEvent(YamlEventType.DOCUMENT_START, startMark, endMark);
		event.versionDirective = directives.versionDirective;
		event.tagDirectives = directives.tagDirectives;
		event.implicit = false;
		skipToken(parser);
		return event;
	} else {
		parser.state = S.END;
		const event = newYamlEvent(YamlEventType.STREAM_END, token.startMark, token.endMark);
		skipToken(parser);
		return event;
	}
}

// parser.c yaml_parser_parse_document_content
function yamlParserParseDocumentContent(parser: YamlParser): YamlEvent | null {
	const token = peekToken(parser);
	if (!token) return null;
	if (token.type === YamlTokenType.VERSION_DIRECTIVE ||
		token.type === YamlTokenType.TAG_DIRECTIVE ||
		token.type === YamlTokenType.DOCUMENT_START ||
		token.type === YamlTokenType.DOCUMENT_END ||
		token.type === YamlTokenType.STREAM_END) {
		parser.state = parser.states.pop()!;
		return yamlParserProcessEmptyScalar(token.startMark);
	}
	return yamlParserParseNode(parser, true, false);
}

// parser.c yaml_parser_parse_document_end
function yamlParserParseDocumentEnd(parser: YamlParser): YamlEvent | null {
	let implicit = true;
	const token = peekToken(parser);
	if (!token) return null;
	const startMark = copyMark(token.startMark);
	let endMark = copyMark(token.startMark);
	if (token.type === YamlTokenType.DOCUMENT_END) {
		endMark = copyMark(token.endMark);
		skipToken(parser);
		implicit = false;
	}
	parser.tagDirectives.length = 0;
	parser.state = S.DOCUMENT_START;
	const event = newYamlEvent(YamlEventType.DOCUMENT_END, startMark, endMark);
	event.implicit = implicit;
	return event;
}

// parser.c yaml_parser_parse_node
function yamlParserParseNode(parser: YamlParser, block: boolean, indentlessSequence: boolean): YamlEvent | null {
	let anchor: Uint8Array | null = null;
	let tagHandle: Uint8Array | null = null;
	let tagSuffix: Uint8Array | null = null;
	let tag: Uint8Array | null = null;
	let tagMark = yamlMark();
	let token = peekToken(parser);
	if (!token) return null;
	if (token.type === YamlTokenType.ALIAS) {
		parser.state = parser.states.pop()!;
		const event = newYamlEvent(YamlEventType.ALIAS, token.startMark, token.endMark);
		event.anchor = token.value;
		skipToken(parser);
		return event;
	}
	let startMark = copyMark(token.startMark);
	let endMark = copyMark(token.startMark);
	if (token.type === YamlTokenType.ANCHOR) {
		anchor = token.value;
		startMark = copyMark(token.startMark);
		endMark = copyMark(token.endMark);
		skipToken(parser);
		token = peekToken(parser);
		if (!token) return null;
		if (token.type === YamlTokenType.TAG) {
			tagHandle = token.handle;
			tagSuffix = token.suffix;
			tagMark = copyMark(token.startMark);
			endMark = copyMark(token.endMark);
			skipToken(parser);
			token = peekToken(parser);
			if (!token) return null;
		}
	} else if (token.type === YamlTokenType.TAG) {
		tagHandle = token.handle;
		tagSuffix = token.suffix;
		startMark = copyMark(token.startMark);
		tagMark = copyMark(token.startMark);
		endMark = copyMark(token.endMark);
		skipToken(parser);
		token = peekToken(parser);
		if (!token) return null;
		if (token.type === YamlTokenType.ANCHOR) {
			anchor = token.value;
			endMark = copyMark(token.endMark);
			skipToken(parser);
			token = peekToken(parser);
			if (!token) return null;
		}
	}
	if (tagHandle) {
		if (!(tagHandle[0] ?? 0)) {
			tag = cString(tagSuffix!);
		} else {
			for (const tagDirective of parser.tagDirectives) {
				if (strEqual(tagDirective.handle, tagHandle)) {
					const prefix = cString(tagDirective.prefix);
					const suffix = cString(tagSuffix!);
					tag = new Uint8Array(prefix.length + suffix.length);
					tag.set(prefix);
					tag.set(suffix, prefix.length);
					break;
				}
			}
			if (!tag) {
				return yamlParserSetParserErrorContext(parser, 'while parsing a node', startMark, 'found undefined tag handle', tagMark);
			}
		}
	}
	const implicit = (!tag || !(tag[0] ?? 0));
	if (indentlessSequence && token.type === YamlTokenType.BLOCK_ENTRY) {
		endMark = copyMark(token.endMark);
		parser.state = S.INDENTLESS_SEQUENCE_ENTRY;
		return collectionStart(YamlEventType.SEQUENCE_START, anchor, tag, implicit, YamlSequenceStyle.BLOCK, startMark, endMark);
	}
	if (token.type === YamlTokenType.SCALAR) {
		let plainImplicit = false;
		let quotedImplicit = false;
		endMark = copyMark(token.endMark);
		if ((token.style === YamlScalarStyle.PLAIN && !tag)
			|| (tag && strEqual(tag, ascii('!')))) {
			plainImplicit = true;
		} else if (!tag) {
			quotedImplicit = true;
		}
		parser.state = parser.states.pop()!;
		const event = newYamlEvent(YamlEventType.SCALAR, startMark, endMark);
		event.anchor = anchor;
		event.tag = tag;
		event.value = token.value;
		event.plainImplicit = plainImplicit;
		event.quotedImplicit = quotedImplicit;
		event.style = token.style;
		skipToken(parser);
		return event;
	} else if (token.type === YamlTokenType.FLOW_SEQUENCE_START) {
		endMark = copyMark(token.endMark);
		parser.state = S.FLOW_SEQUENCE_FIRST_ENTRY;
		return collectionStart(YamlEventType.SEQUENCE_START, anchor, tag, implicit, YamlSequenceStyle.FLOW, startMark, endMark);
	} else if (token.type === YamlTokenType.FLOW_MAPPING_START) {
		endMark = copyMark(token.endMark);
		parser.state = S.FLOW_MAPPING_FIRST_KEY;
		return collectionStart(YamlEventType.MAPPING_START, anchor, tag, implicit, YamlMappingStyle.FLOW, startMark, endMark);
	} else if (block && token.type === YamlTokenType.BLOCK_SEQUENCE_START) {
		endMark = copyMark(token.endMark);
		parser.state = S.BLOCK_SEQUENCE_FIRST_ENTRY;
		return collectionStart(YamlEventType.SEQUENCE_START, anchor, tag, implicit, YamlSequenceStyle.BLOCK, startMark, endMark);
	} else if (block && token.type === YamlTokenType.BLOCK_MAPPING_START) {
		endMark = copyMark(token.endMark);
		parser.state = S.BLOCK_MAPPING_FIRST_KEY;
		return collectionStart(YamlEventType.MAPPING_START, anchor, tag, implicit, YamlMappingStyle.BLOCK, startMark, endMark);
	} else if (anchor || tag) {
		parser.state = parser.states.pop()!;
		const event = newYamlEvent(YamlEventType.SCALAR, startMark, endMark);
		event.anchor = anchor;
		event.tag = tag;
		event.value = new Uint8Array(0);
		event.plainImplicit = implicit;
		event.quotedImplicit = false;
		event.style = YamlScalarStyle.PLAIN;
		return event;
	}
	return yamlParserSetParserErrorContext(parser,
		block ? 'while parsing a block node' : 'while parsing a flow node', startMark,
		'did not find expected node content', token.startMark);
}

function collectionStart(type: YamlEventType, anchor: Uint8Array | null, tag: Uint8Array | null, implicit: boolean, style: number, startMark: YamlMark, endMark: YamlMark): YamlEvent {
	const event = newYamlEvent(type, startMark, endMark);
	event.anchor = anchor;
	event.tag = tag;
	event.implicit = implicit;
	event.style = style;
	return event;
}

// parser.c yaml_parser_parse_block_sequence_entry
function yamlParserParseBlockSequenceEntry(parser: YamlParser, first: boolean): YamlEvent | null {
	let token: YamlToken | null;
	if (first) {
		token = peekToken(parser)!;
		parser.marks.push(copyMark(token.startMark));
		skipToken(parser);
	}
	token = peekToken(parser);
	if (!token) return null;
	if (token.type === YamlTokenType.BLOCK_ENTRY) {
		const mark = copyMark(token.endMark);
		skipToken(parser);
		token = peekToken(parser);
		if (!token) return null;
		if (token.type !== YamlTokenType.BLOCK_ENTRY && token.type !== YamlTokenType.BLOCK_END) {
			parser.states.push(S.BLOCK_SEQUENCE_ENTRY);
			return yamlParserParseNode(parser, true, false);
		}
		parser.state = S.BLOCK_SEQUENCE_ENTRY;
		return yamlParserProcessEmptyScalar(mark);
	} else if (token.type === YamlTokenType.BLOCK_END) {
		parser.state = parser.states.pop()!;
		parser.marks.pop();
		const event = newYamlEvent(YamlEventType.SEQUENCE_END, token.startMark, token.endMark);
		skipToken(parser);
		return event;
	}
	return yamlParserSetParserErrorContext(parser, 'while parsing a block collection', parser.marks.pop()!,
		'did not find expected \'-\' indicator', token.startMark);
}

// parser.c yaml_parser_parse_indentless_sequence_entry
function yamlParserParseIndentlessSequenceEntry(parser: YamlParser): YamlEvent | null {
	let token = peekToken(parser);
	if (!token) return null;
	if (token.type === YamlTokenType.BLOCK_ENTRY) {
		const mark = copyMark(token.endMark);
		skipToken(parser);
		token = peekToken(parser);
		if (!token) return null;
		if (token.type !== YamlTokenType.BLOCK_ENTRY &&
			token.type !== YamlTokenType.KEY &&
			token.type !== YamlTokenType.VALUE &&
			token.type !== YamlTokenType.BLOCK_END) {
			parser.states.push(S.INDENTLESS_SEQUENCE_ENTRY);
			return yamlParserParseNode(parser, true, false);
		}
		parser.state = S.INDENTLESS_SEQUENCE_ENTRY;
		return yamlParserProcessEmptyScalar(mark);
	}
	parser.state = parser.states.pop()!;
	return newYamlEvent(YamlEventType.SEQUENCE_END, token.startMark, token.startMark);
}

// parser.c yaml_parser_parse_block_mapping_key
function yamlParserParseBlockMappingKey(parser: YamlParser, first: boolean): YamlEvent | null {
	let token: YamlToken | null;
	if (first) {
		token = peekToken(parser)!;
		parser.marks.push(copyMark(token.startMark));
		skipToken(parser);
	}
	token = peekToken(parser);
	if (!token) return null;
	if (token.type === YamlTokenType.KEY) {
		const mark = copyMark(token.endMark);
		skipToken(parser);
		token = peekToken(parser);
		if (!token) return null;
		if (token.type !== YamlTokenType.KEY &&
			token.type !== YamlTokenType.VALUE &&
			token.type !== YamlTokenType.BLOCK_END) {
			parser.states.push(S.BLOCK_MAPPING_VALUE);
			return yamlParserParseNode(parser, true, true);
		}
		parser.state = S.BLOCK_MAPPING_VALUE;
		return yamlParserProcessEmptyScalar(mark);
	} else if (token.type === YamlTokenType.BLOCK_END) {
		parser.state = parser.states.pop()!;
		parser.marks.pop();
		const event = newYamlEvent(YamlEventType.MAPPING_END, token.startMark, token.endMark);
		skipToken(parser);
		return event;
	}
	return yamlParserSetParserErrorContext(parser, 'while parsing a block mapping', parser.marks.pop()!,
		'did not find expected key', token.startMark);
}

// parser.c yaml_parser_parse_block_mapping_value
function yamlParserParseBlockMappingValue(parser: YamlParser): YamlEvent | null {
	let token = peekToken(parser);
	if (!token) return null;
	if (token.type === YamlTokenType.VALUE) {
		const mark = copyMark(token.endMark);
		skipToken(parser);
		token = peekToken(parser);
		if (!token) return null;
		if (token.type !== YamlTokenType.KEY &&
			token.type !== YamlTokenType.VALUE &&
			token.type !== YamlTokenType.BLOCK_END) {
			parser.states.push(S.BLOCK_MAPPING_KEY);
			return yamlParserParseNode(parser, true, true);
		}
		parser.state = S.BLOCK_MAPPING_KEY;
		return yamlParserProcessEmptyScalar(mark);
	}
	parser.state = S.BLOCK_MAPPING_KEY;
	return yamlParserProcessEmptyScalar(token.startMark);
}

// parser.c yaml_parser_parse_flow_sequence_entry
function yamlParserParseFlowSequenceEntry(parser: YamlParser, first: boolean): YamlEvent | null {
	let token: YamlToken | null;
	if (first) {
		token = peekToken(parser)!;
		parser.marks.push(copyMark(token.startMark));
		skipToken(parser);
	}
	token = peekToken(parser);
	if (!token) return null;
	if (token.type !== YamlTokenType.FLOW_SEQUENCE_END) {
		if (!first) {
			if (token.type === YamlTokenType.FLOW_ENTRY) {
				skipToken(parser);
				token = peekToken(parser);
				if (!token) return null;
			} else {
				return yamlParserSetParserErrorContext(parser, 'while parsing a flow sequence', parser.marks.pop()!,
					'did not find expected \',\' or \']\'', token.startMark);
			}
		}
		if (token.type === YamlTokenType.KEY) {
			parser.state = S.FLOW_SEQUENCE_ENTRY_MAPPING_KEY;
			const event = collectionStart(YamlEventType.MAPPING_START, null, null, true, YamlMappingStyle.FLOW, token.startMark, token.endMark);
			skipToken(parser);
			return event;
		} else if (token.type !== YamlTokenType.FLOW_SEQUENCE_END) {
			parser.states.push(S.FLOW_SEQUENCE_ENTRY);
			return yamlParserParseNode(parser, false, false);
		}
	}
	parser.state = parser.states.pop()!;
	parser.marks.pop();
	const event = newYamlEvent(YamlEventType.SEQUENCE_END, token.startMark, token.endMark);
	skipToken(parser);
	return event;
}

// parser.c yaml_parser_parse_flow_sequence_entry_mapping_key
function yamlParserParseFlowSequenceEntryMappingKey(parser: YamlParser): YamlEvent | null {
	const token = peekToken(parser);
	if (!token) return null;
	if (token.type !== YamlTokenType.VALUE && token.type !== YamlTokenType.FLOW_ENTRY
		&& token.type !== YamlTokenType.FLOW_SEQUENCE_END) {
		parser.states.push(S.FLOW_SEQUENCE_ENTRY_MAPPING_VALUE);
		return yamlParserParseNode(parser, false, false);
	}
	const mark = copyMark(token.endMark);
	skipToken(parser);
	parser.state = S.FLOW_SEQUENCE_ENTRY_MAPPING_VALUE;
	return yamlParserProcessEmptyScalar(mark);
}

// parser.c yaml_parser_parse_flow_sequence_entry_mapping_value
function yamlParserParseFlowSequenceEntryMappingValue(parser: YamlParser): YamlEvent | null {
	let token = peekToken(parser);
	if (!token) return null;
	if (token.type === YamlTokenType.VALUE) {
		skipToken(parser);
		token = peekToken(parser);
		if (!token) return null;
		if (token.type !== YamlTokenType.FLOW_ENTRY
			&& token.type !== YamlTokenType.FLOW_SEQUENCE_END) {
			parser.states.push(S.FLOW_SEQUENCE_ENTRY_MAPPING_END);
			return yamlParserParseNode(parser, false, false);
		}
	}
	parser.state = S.FLOW_SEQUENCE_ENTRY_MAPPING_END;
	return yamlParserProcessEmptyScalar(token.startMark);
}

// parser.c yaml_parser_parse_flow_sequence_entry_mapping_end
function yamlParserParseFlowSequenceEntryMappingEnd(parser: YamlParser): YamlEvent | null {
	const token = peekToken(parser);
	if (!token) return null;
	parser.state = S.FLOW_SEQUENCE_ENTRY;
	return newYamlEvent(YamlEventType.MAPPING_END, token.startMark, token.startMark);
}

// parser.c yaml_parser_parse_flow_mapping_key
function yamlParserParseFlowMappingKey(parser: YamlParser, first: boolean): YamlEvent | null {
	let token: YamlToken | null;
	if (first) {
		token = peekToken(parser)!;
		parser.marks.push(copyMark(token.startMark));
		skipToken(parser);
	}
	token = peekToken(parser);
	if (!token) return null;
	if (token.type !== YamlTokenType.FLOW_MAPPING_END) {
		if (!first) {
			if (token.type === YamlTokenType.FLOW_ENTRY) {
				skipToken(parser);
				token = peekToken(parser);
				if (!token) return null;
			} else {
				return yamlParserSetParserErrorContext(parser, 'while parsing a flow mapping', parser.marks.pop()!,
					'did not find expected \',\' or \'}\'', token.startMark);
			}
		}
		if (token.type === YamlTokenType.KEY) {
			skipToken(parser);
			token = peekToken(parser);
			if (!token) return null;
			if (token.type !== YamlTokenType.VALUE
				&& token.type !== YamlTokenType.FLOW_ENTRY
				&& token.type !== YamlTokenType.FLOW_MAPPING_END) {
				parser.states.push(S.FLOW_MAPPING_VALUE);
				return yamlParserParseNode(parser, false, false);
			}
			parser.state = S.FLOW_MAPPING_VALUE;
			return yamlParserProcessEmptyScalar(token.startMark);
		} else if (token.type !== YamlTokenType.FLOW_MAPPING_END) {
			parser.states.push(S.FLOW_MAPPING_EMPTY_VALUE);
			return yamlParserParseNode(parser, false, false);
		}
	}
	parser.state = parser.states.pop()!;
	parser.marks.pop();
	const event = newYamlEvent(YamlEventType.MAPPING_END, token.startMark, token.endMark);
	skipToken(parser);
	return event;
}

// parser.c yaml_parser_parse_flow_mapping_value
function yamlParserParseFlowMappingValue(parser: YamlParser, empty: boolean): YamlEvent | null {
	let token = peekToken(parser);
	if (!token) return null;
	if (empty) {
		parser.state = S.FLOW_MAPPING_KEY;
		return yamlParserProcessEmptyScalar(token.startMark);
	}
	if (token.type === YamlTokenType.VALUE) {
		skipToken(parser);
		token = peekToken(parser);
		if (!token) return null;
		if (token.type !== YamlTokenType.FLOW_ENTRY
			&& token.type !== YamlTokenType.FLOW_MAPPING_END) {
			parser.states.push(S.FLOW_MAPPING_KEY);
			return yamlParserParseNode(parser, false, false);
		}
	}
	parser.state = S.FLOW_MAPPING_KEY;
	return yamlParserProcessEmptyScalar(token.startMark);
}

// parser.c yaml_parser_process_empty_scalar
function yamlParserProcessEmptyScalar(mark: YamlMark): YamlEvent {
	const event = newYamlEvent(YamlEventType.SCALAR, mark, mark);
	event.value = new Uint8Array(0);
	event.plainImplicit = true;
	event.quotedImplicit = false;
	event.style = YamlScalarStyle.PLAIN;
	return event;
}

// parser.c yaml_parser_process_directives; wanted mirrors the non-NULL
// version_directive_ref and tag_directives refs.
function yamlParserProcessDirectives(parser: YamlParser, wanted: boolean): { versionDirective: YamlVersionDirective | null; tagDirectives: YamlTagDirective[] } | null {
	const defaultTagDirectives: YamlTagDirective[] = [
		{ handle: ascii('!'), prefix: ascii('!') },
		{ handle: ascii('!!'), prefix: ascii('tag:yaml.org,2002:') },
	];
	let versionDirective: YamlVersionDirective | null = null;
	const tagDirectives: YamlTagDirective[] = [];
	let token = peekToken(parser);
	if (!token) return null;
	while (token.type === YamlTokenType.VERSION_DIRECTIVE ||
		token.type === YamlTokenType.TAG_DIRECTIVE) {
		if (token.type === YamlTokenType.VERSION_DIRECTIVE) {
			if (versionDirective) {
				return yamlParserSetParserError(parser, 'found duplicate %YAML directive', token.startMark);
			}
			if (token.major !== 1 || (token.minor !== 1 && token.minor !== 2)) {
				return yamlParserSetParserError(parser, 'found incompatible YAML document', token.startMark);
			}
			versionDirective = { major: token.major, minor: token.minor };
		} else if (token.type === YamlTokenType.TAG_DIRECTIVE) {
			const value = { handle: token.handle, prefix: token.prefix };
			if (!yamlParserAppendTagDirective(parser, value, false, token.startMark)) return null;
			tagDirectives.push(value);
		}
		skipToken(parser);
		token = peekToken(parser);
		if (!token) return null;
	}
	for (const defaultTagDirective of defaultTagDirectives) {
		if (!yamlParserAppendTagDirective(parser, defaultTagDirective, true, token.startMark)) return null;
	}
	return { versionDirective: wanted ? versionDirective : null, tagDirectives: wanted ? tagDirectives : [] };
}

// parser.c yaml_parser_append_tag_directive
function yamlParserAppendTagDirective(parser: YamlParser, value: YamlTagDirective, allowDuplicates: boolean, mark: YamlMark): boolean {
	for (const tagDirective of parser.tagDirectives) {
		if (strEqual(value.handle, tagDirective.handle)) {
			if (allowDuplicates) return true;
			yamlParserSetParserError(parser, 'found duplicate %TAG directive', mark);
			return false;
		}
	}
	parser.tagDirectives.push({ handle: cString(value.handle).slice(), prefix: cString(value.prefix).slice() });
	return true;
}
