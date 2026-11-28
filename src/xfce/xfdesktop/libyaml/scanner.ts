// libyaml 0.2.5 src/scanner.c.
// Copyright (c) 2017-2020 Ingy dot Net, (c) 2006-2016 Kirill Simonov.
// SPDX-License-Identifier: MIT
// The vendored C is .parity/xfdesktop-wasm/src/yaml-0.2.5. Token values are
// byte strings; handle and suffix keep embedded NULs (a %00 escape) because C
// stores them and later reads them with strlen.
import { YamlErrorType, YamlScalarStyle, YamlTokenType, newYamlToken, yamlMark, type YamlMark, type YamlToken } from './yaml.ts';
import {
	YamlString, asDigitAt, asHexAt, at, cache, check, checkAt, isAlphaAt, isBlankAt, isBlankzAt, isBomAt, isBreakAt,
	isBreakzAt, isDigitAt, isHexAt, isSpaceAt, isTabAt, isZAt, read, readLine, skip, skipLine, type YamlParser,
} from './reader.ts';

const MAX_NUMBER_LENGTH = 9;
const INT_MAX = 2147483647;

const c = (ch: string): number => ch.charCodeAt(0);

function copyMark(mark: YamlMark): YamlMark {
	return yamlMark(mark.index, mark.line, mark.column);
}

// scanner.c yaml_parser_scan
export function yamlParserScan(parser: YamlParser): YamlToken | null {
	if (parser.streamEndProduced || parser.error) return newYamlToken(YamlTokenType.NO_TOKEN, yamlMark(), yamlMark());
	if (!parser.tokenAvailable) {
		if (!yamlParserFetchMoreTokens(parser)) return null;
	}
	const token = parser.tokens.shift()!;
	parser.tokenAvailable = false;
	parser.tokensParsed++;
	if (token.type === YamlTokenType.STREAM_END) parser.streamEndProduced = true;
	return token;
}

// scanner.c yaml_parser_set_scanner_error
function yamlParserSetScannerError(parser: YamlParser, context: string | null, contextMark: YamlMark, problem: string): false {
	parser.error = YamlErrorType.SCANNER_ERROR;
	parser.context = context;
	parser.contextMark = copyMark(contextMark);
	parser.problem = problem;
	parser.problemMark = copyMark(parser.mark);
	return false;
}

// scanner.c yaml_parser_fetch_more_tokens
export function yamlParserFetchMoreTokens(parser: YamlParser): boolean {
	for (;;) {
		let needMoreTokens = false;
		if (!parser.tokens.length) {
			needMoreTokens = true;
		} else {
			if (!yamlParserStaleSimpleKeys(parser)) return false;
			for (const simpleKey of parser.simpleKeys) {
				if (simpleKey.possible && simpleKey.tokenNumber === parser.tokensParsed) {
					needMoreTokens = true;
					break;
				}
			}
		}
		if (!needMoreTokens) break;
		if (!yamlParserFetchNextToken(parser)) return false;
	}
	parser.tokenAvailable = true;
	return true;
}

// scanner.c yaml_parser_fetch_next_token
function yamlParserFetchNextToken(parser: YamlParser): boolean {
	if (!cache(parser, 1)) return false;
	if (!parser.streamStartProduced) return yamlParserFetchStreamStart(parser);
	if (!yamlParserScanToNextToken(parser)) return false;
	if (!yamlParserStaleSimpleKeys(parser)) return false;
	if (!yamlParserUnrollIndent(parser, parser.mark.column)) return false;
	if (!cache(parser, 4)) return false;
	if (isZAt(parser, 0)) return yamlParserFetchStreamEnd(parser);
	if (parser.mark.column === 0 && check(parser, '%')) return yamlParserFetchDirective(parser);
	if (parser.mark.column === 0
		&& checkAt(parser, c('-'), 0) && checkAt(parser, c('-'), 1) && checkAt(parser, c('-'), 2)
		&& isBlankzAt(parser, 3)) return yamlParserFetchDocumentIndicator(parser, YamlTokenType.DOCUMENT_START);
	if (parser.mark.column === 0
		&& checkAt(parser, c('.'), 0) && checkAt(parser, c('.'), 1) && checkAt(parser, c('.'), 2)
		&& isBlankzAt(parser, 3)) return yamlParserFetchDocumentIndicator(parser, YamlTokenType.DOCUMENT_END);
	if (check(parser, '[')) return yamlParserFetchFlowCollectionStart(parser, YamlTokenType.FLOW_SEQUENCE_START);
	if (check(parser, '{')) return yamlParserFetchFlowCollectionStart(parser, YamlTokenType.FLOW_MAPPING_START);
	if (check(parser, ']')) return yamlParserFetchFlowCollectionEnd(parser, YamlTokenType.FLOW_SEQUENCE_END);
	if (check(parser, '}')) return yamlParserFetchFlowCollectionEnd(parser, YamlTokenType.FLOW_MAPPING_END);
	if (check(parser, ',')) return yamlParserFetchFlowEntry(parser);
	if (check(parser, '-') && isBlankzAt(parser, 1)) return yamlParserFetchBlockEntry(parser);
	if (check(parser, '?') && (parser.flowLevel || isBlankzAt(parser, 1))) return yamlParserFetchKey(parser);
	if (check(parser, ':') && (parser.flowLevel || isBlankzAt(parser, 1))) return yamlParserFetchValue(parser);
	if (check(parser, '*')) return yamlParserFetchAnchor(parser, YamlTokenType.ALIAS);
	if (check(parser, '&')) return yamlParserFetchAnchor(parser, YamlTokenType.ANCHOR);
	if (check(parser, '!')) return yamlParserFetchTag(parser);
	if (check(parser, '|') && !parser.flowLevel) return yamlParserFetchBlockScalar(parser, true);
	if (check(parser, '>') && !parser.flowLevel) return yamlParserFetchBlockScalar(parser, false);
	if (check(parser, '\'')) return yamlParserFetchFlowScalar(parser, true);
	if (check(parser, '"')) return yamlParserFetchFlowScalar(parser, false);
	if (!(isBlankzAt(parser, 0) || check(parser, '-')
		|| check(parser, '?') || check(parser, ':')
		|| check(parser, ',') || check(parser, '[')
		|| check(parser, ']') || check(parser, '{')
		|| check(parser, '}') || check(parser, '#')
		|| check(parser, '&') || check(parser, '*')
		|| check(parser, '!') || check(parser, '|')
		|| check(parser, '>') || check(parser, '\'')
		|| check(parser, '"') || check(parser, '%')
		|| check(parser, '@') || check(parser, '`')) ||
		(check(parser, '-') && !isBlankAt(parser, 1)) ||
		(!parser.flowLevel &&
			(check(parser, '?') || check(parser, ':'))
			&& !isBlankzAt(parser, 1))) return yamlParserFetchPlainScalar(parser);
	return yamlParserSetScannerError(parser, 'while scanning for the next token', parser.mark,
		'found character that cannot start any token');
}

// scanner.c yaml_parser_stale_simple_keys
function yamlParserStaleSimpleKeys(parser: YamlParser): boolean {
	for (const simpleKey of parser.simpleKeys) {
		if (simpleKey.possible
			&& (simpleKey.mark.line < parser.mark.line
				|| simpleKey.mark.index + 1024 < parser.mark.index)) {
			if (simpleKey.required) {
				return yamlParserSetScannerError(parser, 'while scanning a simple key', simpleKey.mark,
					'could not find expected \':\'');
			}
			simpleKey.possible = false;
		}
	}
	return true;
}

// scanner.c yaml_parser_save_simple_key
function yamlParserSaveSimpleKey(parser: YamlParser): boolean {
	const required = (!parser.flowLevel && parser.indent === parser.mark.column);
	if (parser.simpleKeyAllowed) {
		const simpleKey = {
			possible: true,
			required,
			tokenNumber: parser.tokensParsed + parser.tokens.length,
			mark: copyMark(parser.mark),
		};
		if (!yamlParserRemoveSimpleKey(parser)) return false;
		parser.simpleKeys[parser.simpleKeys.length - 1] = simpleKey;
	}
	return true;
}

// scanner.c yaml_parser_remove_simple_key
function yamlParserRemoveSimpleKey(parser: YamlParser): boolean {
	const simpleKey = parser.simpleKeys[parser.simpleKeys.length - 1];
	if (simpleKey.possible) {
		if (simpleKey.required) {
			return yamlParserSetScannerError(parser, 'while scanning a simple key', simpleKey.mark,
				'could not find expected \':\'');
		}
	}
	simpleKey.possible = false;
	return true;
}

// scanner.c yaml_parser_increase_flow_level
function yamlParserIncreaseFlowLevel(parser: YamlParser): boolean {
	parser.simpleKeys.push({ possible: false, required: false, tokenNumber: 0, mark: yamlMark() });
	if (parser.flowLevel === INT_MAX) {
		parser.error = YamlErrorType.MEMORY_ERROR;
		return false;
	}
	parser.flowLevel++;
	return true;
}

// scanner.c yaml_parser_decrease_flow_level
function yamlParserDecreaseFlowLevel(parser: YamlParser): boolean {
	if (parser.flowLevel) {
		parser.flowLevel--;
		parser.simpleKeys.pop();
	}
	return true;
}

// scanner.c yaml_parser_roll_indent
function yamlParserRollIndent(parser: YamlParser, column: number, number: number, type: YamlTokenType, mark: YamlMark): boolean {
	if (parser.flowLevel) return true;
	if (parser.indent < column) {
		parser.indents.push(parser.indent);
		if (column > INT_MAX) {
			parser.error = YamlErrorType.MEMORY_ERROR;
			return false;
		}
		parser.indent = column;
		const token = newYamlToken(type, mark, mark);
		if (number === -1) parser.tokens.push(token);
		else parser.tokens.splice(number - parser.tokensParsed, 0, token);
	}
	return true;
}

// scanner.c yaml_parser_unroll_indent
function yamlParserUnrollIndent(parser: YamlParser, column: number): boolean {
	if (parser.flowLevel) return true;
	while (parser.indent > column) {
		parser.tokens.push(newYamlToken(YamlTokenType.BLOCK_END, parser.mark, parser.mark));
		parser.indent = parser.indents.pop()!;
	}
	return true;
}

// scanner.c yaml_parser_fetch_stream_start
function yamlParserFetchStreamStart(parser: YamlParser): boolean {
	parser.indent = -1;
	parser.simpleKeys.push({ possible: false, required: false, tokenNumber: 0, mark: yamlMark() });
	parser.simpleKeyAllowed = true;
	parser.streamStartProduced = true;
	const token = newYamlToken(YamlTokenType.STREAM_START, parser.mark, parser.mark);
	token.encoding = parser.encoding;
	parser.tokens.push(token);
	return true;
}

// scanner.c yaml_parser_fetch_stream_end
function yamlParserFetchStreamEnd(parser: YamlParser): boolean {
	if (parser.mark.column !== 0) {
		parser.mark.column = 0;
		parser.mark.line++;
	}
	if (!yamlParserUnrollIndent(parser, -1)) return false;
	if (!yamlParserRemoveSimpleKey(parser)) return false;
	parser.simpleKeyAllowed = false;
	parser.tokens.push(newYamlToken(YamlTokenType.STREAM_END, parser.mark, parser.mark));
	return true;
}

// scanner.c yaml_parser_fetch_directive
function yamlParserFetchDirective(parser: YamlParser): boolean {
	if (!yamlParserUnrollIndent(parser, -1)) return false;
	if (!yamlParserRemoveSimpleKey(parser)) return false;
	parser.simpleKeyAllowed = false;
	const token = yamlParserScanDirective(parser);
	if (!token) return false;
	parser.tokens.push(token);
	return true;
}

// scanner.c yaml_parser_fetch_document_indicator
function yamlParserFetchDocumentIndicator(parser: YamlParser, type: YamlTokenType): boolean {
	if (!yamlParserUnrollIndent(parser, -1)) return false;
	if (!yamlParserRemoveSimpleKey(parser)) return false;
	parser.simpleKeyAllowed = false;
	const startMark = copyMark(parser.mark);
	skip(parser);
	skip(parser);
	skip(parser);
	const endMark = copyMark(parser.mark);
	parser.tokens.push(newYamlToken(type, startMark, endMark));
	return true;
}

// scanner.c yaml_parser_fetch_flow_collection_start
function yamlParserFetchFlowCollectionStart(parser: YamlParser, type: YamlTokenType): boolean {
	if (!yamlParserSaveSimpleKey(parser)) return false;
	if (!yamlParserIncreaseFlowLevel(parser)) return false;
	parser.simpleKeyAllowed = true;
	const startMark = copyMark(parser.mark);
	skip(parser);
	const endMark = copyMark(parser.mark);
	parser.tokens.push(newYamlToken(type, startMark, endMark));
	return true;
}

// scanner.c yaml_parser_fetch_flow_collection_end
function yamlParserFetchFlowCollectionEnd(parser: YamlParser, type: YamlTokenType): boolean {
	if (!yamlParserRemoveSimpleKey(parser)) return false;
	if (!yamlParserDecreaseFlowLevel(parser)) return false;
	parser.simpleKeyAllowed = false;
	const startMark = copyMark(parser.mark);
	skip(parser);
	const endMark = copyMark(parser.mark);
	parser.tokens.push(newYamlToken(type, startMark, endMark));
	return true;
}

// scanner.c yaml_parser_fetch_flow_entry
function yamlParserFetchFlowEntry(parser: YamlParser): boolean {
	if (!yamlParserRemoveSimpleKey(parser)) return false;
	parser.simpleKeyAllowed = true;
	const startMark = copyMark(parser.mark);
	skip(parser);
	const endMark = copyMark(parser.mark);
	parser.tokens.push(newYamlToken(YamlTokenType.FLOW_ENTRY, startMark, endMark));
	return true;
}

// scanner.c yaml_parser_fetch_block_entry
function yamlParserFetchBlockEntry(parser: YamlParser): boolean {
	if (!parser.flowLevel) {
		if (!parser.simpleKeyAllowed) {
			return yamlParserSetScannerError(parser, null, parser.mark,
				'block sequence entries are not allowed in this context');
		}
		if (!yamlParserRollIndent(parser, parser.mark.column, -1, YamlTokenType.BLOCK_SEQUENCE_START, parser.mark)) return false;
	}
	// In the flow context the parser reports the '-' with better context.
	if (!yamlParserRemoveSimpleKey(parser)) return false;
	parser.simpleKeyAllowed = true;
	const startMark = copyMark(parser.mark);
	skip(parser);
	const endMark = copyMark(parser.mark);
	parser.tokens.push(newYamlToken(YamlTokenType.BLOCK_ENTRY, startMark, endMark));
	return true;
}

// scanner.c yaml_parser_fetch_key
function yamlParserFetchKey(parser: YamlParser): boolean {
	if (!parser.flowLevel) {
		if (!parser.simpleKeyAllowed) {
			return yamlParserSetScannerError(parser, null, parser.mark,
				'mapping keys are not allowed in this context');
		}
		if (!yamlParserRollIndent(parser, parser.mark.column, -1, YamlTokenType.BLOCK_MAPPING_START, parser.mark)) return false;
	}
	if (!yamlParserRemoveSimpleKey(parser)) return false;
	parser.simpleKeyAllowed = !parser.flowLevel;
	const startMark = copyMark(parser.mark);
	skip(parser);
	const endMark = copyMark(parser.mark);
	parser.tokens.push(newYamlToken(YamlTokenType.KEY, startMark, endMark));
	return true;
}

// scanner.c yaml_parser_fetch_value
function yamlParserFetchValue(parser: YamlParser): boolean {
	const simpleKey = parser.simpleKeys[parser.simpleKeys.length - 1];
	if (simpleKey.possible) {
		const token = newYamlToken(YamlTokenType.KEY, simpleKey.mark, simpleKey.mark);
		parser.tokens.splice(simpleKey.tokenNumber - parser.tokensParsed, 0, token);
		if (!yamlParserRollIndent(parser, simpleKey.mark.column, simpleKey.tokenNumber,
			YamlTokenType.BLOCK_MAPPING_START, simpleKey.mark)) return false;
		simpleKey.possible = false;
		parser.simpleKeyAllowed = false;
	} else {
		if (!parser.flowLevel) {
			if (!parser.simpleKeyAllowed) {
				return yamlParserSetScannerError(parser, null, parser.mark,
					'mapping values are not allowed in this context');
			}
			if (!yamlParserRollIndent(parser, parser.mark.column, -1, YamlTokenType.BLOCK_MAPPING_START, parser.mark)) return false;
		}
		parser.simpleKeyAllowed = !parser.flowLevel;
	}
	const startMark = copyMark(parser.mark);
	skip(parser);
	const endMark = copyMark(parser.mark);
	parser.tokens.push(newYamlToken(YamlTokenType.VALUE, startMark, endMark));
	return true;
}

// scanner.c yaml_parser_fetch_anchor
function yamlParserFetchAnchor(parser: YamlParser, type: YamlTokenType): boolean {
	if (!yamlParserSaveSimpleKey(parser)) return false;
	parser.simpleKeyAllowed = false;
	const token = yamlParserScanAnchor(parser, type);
	if (!token) return false;
	parser.tokens.push(token);
	return true;
}

// scanner.c yaml_parser_fetch_tag
function yamlParserFetchTag(parser: YamlParser): boolean {
	if (!yamlParserSaveSimpleKey(parser)) return false;
	parser.simpleKeyAllowed = false;
	const token = yamlParserScanTag(parser);
	if (!token) return false;
	parser.tokens.push(token);
	return true;
}

// scanner.c yaml_parser_fetch_block_scalar
function yamlParserFetchBlockScalar(parser: YamlParser, literal: boolean): boolean {
	if (!yamlParserRemoveSimpleKey(parser)) return false;
	parser.simpleKeyAllowed = true;
	const token = yamlParserScanBlockScalar(parser, literal);
	if (!token) return false;
	parser.tokens.push(token);
	return true;
}

// scanner.c yaml_parser_fetch_flow_scalar
function yamlParserFetchFlowScalar(parser: YamlParser, single: boolean): boolean {
	if (!yamlParserSaveSimpleKey(parser)) return false;
	parser.simpleKeyAllowed = false;
	const token = yamlParserScanFlowScalar(parser, single);
	if (!token) return false;
	parser.tokens.push(token);
	return true;
}

// scanner.c yaml_parser_fetch_plain_scalar
function yamlParserFetchPlainScalar(parser: YamlParser): boolean {
	if (!yamlParserSaveSimpleKey(parser)) return false;
	parser.simpleKeyAllowed = false;
	const token = yamlParserScanPlainScalar(parser);
	if (!token) return false;
	parser.tokens.push(token);
	return true;
}

// scanner.c yaml_parser_scan_to_next_token
function yamlParserScanToNextToken(parser: YamlParser): boolean {
	for (;;) {
		if (!cache(parser, 1)) return false;
		if (parser.mark.column === 0 && isBomAt(parser, 0)) skip(parser);
		if (!cache(parser, 1)) return false;
		while (check(parser, ' ') ||
			((parser.flowLevel || !parser.simpleKeyAllowed) && check(parser, '\t'))) {
			skip(parser);
			if (!cache(parser, 1)) return false;
		}
		if (check(parser, '#')) {
			while (!isBreakzAt(parser, 0)) {
				skip(parser);
				if (!cache(parser, 1)) return false;
			}
		}
		if (isBreakAt(parser, 0)) {
			if (!cache(parser, 2)) return false;
			skipLine(parser);
			if (!parser.flowLevel) parser.simpleKeyAllowed = true;
		} else {
			break;
		}
	}
	return true;
}

// scanner.c yaml_parser_scan_directive
function yamlParserScanDirective(parser: YamlParser): YamlToken | null {
	const startMark = copyMark(parser.mark);
	let token: YamlToken;
	skip(parser);
	const name = yamlParserScanDirectiveName(parser, startMark);
	if (!name) return null;
	const nameText = String.fromCharCode(...name);
	if (nameText === 'YAML') {
		const version = yamlParserScanVersionDirectiveValue(parser, startMark);
		if (!version) return null;
		const endMark = copyMark(parser.mark);
		token = newYamlToken(YamlTokenType.VERSION_DIRECTIVE, startMark, endMark);
		token.major = version.major;
		token.minor = version.minor;
	} else if (nameText === 'TAG') {
		const value = yamlParserScanTagDirectiveValue(parser, startMark);
		if (!value) return null;
		const endMark = copyMark(parser.mark);
		token = newYamlToken(YamlTokenType.TAG_DIRECTIVE, startMark, endMark);
		token.handle = value.handle;
		token.prefix = value.prefix;
	} else {
		yamlParserSetScannerError(parser, 'while scanning a directive', startMark, 'found unknown directive name');
		return null;
	}
	if (!cache(parser, 1)) return null;
	while (isBlankAt(parser, 0)) {
		skip(parser);
		if (!cache(parser, 1)) return null;
	}
	if (check(parser, '#')) {
		while (!isBreakzAt(parser, 0)) {
			skip(parser);
			if (!cache(parser, 1)) return null;
		}
	}
	if (!isBreakzAt(parser, 0)) {
		yamlParserSetScannerError(parser, 'while scanning a directive', startMark, 'did not find expected comment or line break');
		return null;
	}
	if (isBreakAt(parser, 0)) {
		if (!cache(parser, 2)) return null;
		skipLine(parser);
	}
	return token;
}

// scanner.c yaml_parser_scan_directive_name
function yamlParserScanDirectiveName(parser: YamlParser, startMark: YamlMark): Uint8Array | null {
	const string = new YamlString();
	if (!cache(parser, 1)) return null;
	while (isAlphaAt(parser, 0)) {
		read(parser, string);
		if (!cache(parser, 1)) return null;
	}
	if (!string.length) {
		yamlParserSetScannerError(parser, 'while scanning a directive', startMark, 'could not find expected directive name');
		return null;
	}
	if (!isBlankzAt(parser, 0)) {
		yamlParserSetScannerError(parser, 'while scanning a directive', startMark, 'found unexpected non-alphabetical character');
		return null;
	}
	return string.bytes();
}

// scanner.c yaml_parser_scan_version_directive_value
function yamlParserScanVersionDirectiveValue(parser: YamlParser, startMark: YamlMark): { major: number; minor: number } | null {
	if (!cache(parser, 1)) return null;
	while (isBlankAt(parser, 0)) {
		skip(parser);
		if (!cache(parser, 1)) return null;
	}
	const major = yamlParserScanVersionDirectiveNumber(parser, startMark);
	if (major === null) return null;
	if (!check(parser, '.')) {
		yamlParserSetScannerError(parser, 'while scanning a %YAML directive', startMark, 'did not find expected digit or \'.\' character');
		return null;
	}
	skip(parser);
	const minor = yamlParserScanVersionDirectiveNumber(parser, startMark);
	if (minor === null) return null;
	return { major, minor };
}

// scanner.c yaml_parser_scan_version_directive_number
function yamlParserScanVersionDirectiveNumber(parser: YamlParser, startMark: YamlMark): number | null {
	let value = 0;
	let length = 0;
	if (!cache(parser, 1)) return null;
	while (isDigitAt(parser, 0)) {
		if (++length > MAX_NUMBER_LENGTH) {
			yamlParserSetScannerError(parser, 'while scanning a %YAML directive', startMark, 'found extremely long version number');
			return null;
		}
		value = value * 10 + asDigitAt(parser, 0);
		skip(parser);
		if (!cache(parser, 1)) return null;
	}
	if (!length) {
		yamlParserSetScannerError(parser, 'while scanning a %YAML directive', startMark, 'did not find expected version number');
		return null;
	}
	return value;
}

// scanner.c yaml_parser_scan_tag_directive_value
function yamlParserScanTagDirectiveValue(parser: YamlParser, startMark: YamlMark): { handle: Uint8Array; prefix: Uint8Array } | null {
	if (!cache(parser, 1)) return null;
	while (isBlankAt(parser, 0)) {
		skip(parser);
		if (!cache(parser, 1)) return null;
	}
	const handle = yamlParserScanTagHandle(parser, true, startMark);
	if (!handle) return null;
	if (!cache(parser, 1)) return null;
	if (!isBlankAt(parser, 0)) {
		yamlParserSetScannerError(parser, 'while scanning a %TAG directive', startMark, 'did not find expected whitespace');
		return null;
	}
	while (isBlankAt(parser, 0)) {
		skip(parser);
		if (!cache(parser, 1)) return null;
	}
	const prefix = yamlParserScanTagUri(parser, true, true, null, startMark);
	if (!prefix) return null;
	if (!cache(parser, 1)) return null;
	if (!isBlankzAt(parser, 0)) {
		yamlParserSetScannerError(parser, 'while scanning a %TAG directive', startMark, 'did not find expected whitespace or line break');
		return null;
	}
	return { handle, prefix };
}

// scanner.c yaml_parser_scan_anchor
function yamlParserScanAnchor(parser: YamlParser, type: YamlTokenType): YamlToken | null {
	let length = 0;
	const string = new YamlString();
	const startMark = copyMark(parser.mark);
	skip(parser);
	if (!cache(parser, 1)) return null;
	while (isAlphaAt(parser, 0)) {
		read(parser, string);
		if (!cache(parser, 1)) return null;
		length++;
	}
	const endMark = copyMark(parser.mark);
	if (!length || !(isBlankzAt(parser, 0) || check(parser, '?')
		|| check(parser, ':') || check(parser, ',')
		|| check(parser, ']') || check(parser, '}')
		|| check(parser, '%') || check(parser, '@')
		|| check(parser, '`'))) {
		yamlParserSetScannerError(parser, type === YamlTokenType.ANCHOR ?
			'while scanning an anchor' : 'while scanning an alias', startMark,
			'did not find expected alphabetic or numeric character');
		return null;
	}
	const token = newYamlToken(type, startMark, endMark);
	token.value = string.bytes();
	return token;
}

// C strlen on a handle or suffix buffer.
function strlen(bytes: Uint8Array): number {
	const nul = bytes.indexOf(0);
	return nul < 0 ? bytes.length : nul;
}

// scanner.c yaml_parser_scan_tag
function yamlParserScanTag(parser: YamlParser): YamlToken | null {
	let handle: Uint8Array;
	let suffix: Uint8Array;
	const startMark = copyMark(parser.mark);
	if (!cache(parser, 2)) return null;
	if (checkAt(parser, c('<'), 1)) {
		handle = new Uint8Array(0);
		skip(parser);
		skip(parser);
		const uri = yamlParserScanTagUri(parser, true, false, null, startMark);
		if (!uri) return null;
		suffix = uri;
		if (!check(parser, '>')) {
			yamlParserSetScannerError(parser, 'while scanning a tag', startMark, 'did not find the expected \'>\'');
			return null;
		}
		skip(parser);
	} else {
		const scanned = yamlParserScanTagHandle(parser, false, startMark);
		if (!scanned) return null;
		handle = scanned;
		const length = strlen(handle);
		if (handle[0] === c('!') && length > 1 && handle[length - 1] === c('!')) {
			const uri = yamlParserScanTagUri(parser, false, false, null, startMark);
			if (!uri) return null;
			suffix = uri;
		} else {
			const uri = yamlParserScanTagUri(parser, false, false, handle, startMark);
			if (!uri) return null;
			suffix = uri;
			handle = Uint8Array.of(c('!'));
			// The '!' tag: handle '' and suffix '!'.
			if ((suffix[0] ?? 0) === 0) {
				const tmp = handle;
				handle = suffix;
				suffix = tmp;
			}
		}
	}
	if (!cache(parser, 1)) return null;
	if (!isBlankzAt(parser, 0)) {
		if (!parser.flowLevel || !check(parser, ',')) {
			yamlParserSetScannerError(parser, 'while scanning a tag', startMark, 'did not find expected whitespace or line break');
			return null;
		}
	}
	const endMark = copyMark(parser.mark);
	const token = newYamlToken(YamlTokenType.TAG, startMark, endMark);
	token.handle = handle;
	token.suffix = suffix;
	return token;
}

// scanner.c yaml_parser_scan_tag_handle
function yamlParserScanTagHandle(parser: YamlParser, directive: boolean, startMark: YamlMark): Uint8Array | null {
	const string = new YamlString();
	if (!cache(parser, 1)) return null;
	if (!check(parser, '!')) {
		yamlParserSetScannerError(parser, directive ?
			'while scanning a tag directive' : 'while scanning a tag',
			startMark, 'did not find expected \'!\'');
		return null;
	}
	read(parser, string);
	if (!cache(parser, 1)) return null;
	while (isAlphaAt(parser, 0)) {
		read(parser, string);
		if (!cache(parser, 1)) return null;
	}
	if (check(parser, '!')) {
		read(parser, string);
	} else {
		// A lone '!' or part of a URI; a %TAG handle must end in '!'.
		if (directive && !(string.byteAt(0) === c('!') && string.byteAt(1) === 0)) {
			yamlParserSetScannerError(parser, 'while parsing a tag directive', startMark, 'did not find expected \'!\'');
			return null;
		}
	}
	return string.bytes();
}

// scanner.c yaml_parser_scan_tag_uri
function yamlParserScanTagUri(parser: YamlParser, uriChar: boolean, directive: boolean, head: Uint8Array | null, startMark: YamlMark): Uint8Array | null {
	let length = head ? strlen(head) : 0;
	const string = new YamlString();
	// The leading '!' of the head is not copied.
	if (length > 1) {
		for (let i = 1; i < length; i++) string.push(head![i]);
	}
	if (!cache(parser, 1)) return null;
	while (isAlphaAt(parser, 0) || check(parser, ';')
		|| check(parser, '/') || check(parser, '?')
		|| check(parser, ':') || check(parser, '@')
		|| check(parser, '&') || check(parser, '=')
		|| check(parser, '+') || check(parser, '$')
		|| check(parser, '.') || check(parser, '%')
		|| check(parser, '!') || check(parser, '~')
		|| check(parser, '*') || check(parser, '\'')
		|| check(parser, '(') || check(parser, ')')
		|| (uriChar && (
			check(parser, ',')
			|| check(parser, '[') || check(parser, ']')
		))) {
		if (check(parser, '%')) {
			if (!yamlParserScanUriEscapes(parser, directive, startMark, string)) return null;
		} else {
			read(parser, string);
		}
		length++;
		if (!cache(parser, 1)) return null;
	}
	if (!length) {
		yamlParserSetScannerError(parser, directive ?
			'while parsing a %TAG directive' : 'while parsing a tag',
			startMark, 'did not find expected tag URI');
		return null;
	}
	return string.bytes();
}

// scanner.c yaml_parser_scan_uri_escapes
function yamlParserScanUriEscapes(parser: YamlParser, directive: boolean, startMark: YamlMark, string: YamlString): boolean {
	let width = 0;
	do {
		let octet = 0;
		if (!cache(parser, 3)) return false;
		if (!(check(parser, '%') && isHexAt(parser, 1) && isHexAt(parser, 2))) {
			return yamlParserSetScannerError(parser, directive ?
				'while parsing a %TAG directive' : 'while parsing a tag',
				startMark, 'did not find URI escaped octet');
		}
		octet = ((asHexAt(parser, 1) << 4) + asHexAt(parser, 2)) & 0xFF;
		if (!width) {
			width = (octet & 0x80) === 0x00 ? 1 :
				(octet & 0xE0) === 0xC0 ? 2 :
				(octet & 0xF0) === 0xE0 ? 3 :
				(octet & 0xF8) === 0xF0 ? 4 : 0;
			if (!width) {
				return yamlParserSetScannerError(parser, directive ?
					'while parsing a %TAG directive' : 'while parsing a tag',
					startMark, 'found an incorrect leading UTF-8 octet');
			}
		} else {
			if ((octet & 0xC0) !== 0x80) {
				return yamlParserSetScannerError(parser, directive ?
					'while parsing a %TAG directive' : 'while parsing a tag',
					startMark, 'found an incorrect trailing UTF-8 octet');
			}
		}
		string.push(octet);
		skip(parser);
		skip(parser);
		skip(parser);
	} while (--width);
	return true;
}

// scanner.c yaml_parser_scan_block_scalar
function yamlParserScanBlockScalar(parser: YamlParser, literal: boolean): YamlToken | null {
	const string = new YamlString();
	const leadingBreak = new YamlString();
	const trailingBreaks = new YamlString();
	let chomping = 0;
	let increment = 0;
	let leadingBlank = false;
	let trailingBlank = false;
	const startMark = copyMark(parser.mark);
	skip(parser);
	if (!cache(parser, 1)) return null;
	if (check(parser, '+') || check(parser, '-')) {
		chomping = check(parser, '+') ? +1 : -1;
		skip(parser);
		if (!cache(parser, 1)) return null;
		if (isDigitAt(parser, 0)) {
			if (check(parser, '0')) {
				yamlParserSetScannerError(parser, 'while scanning a block scalar', startMark, 'found an indentation indicator equal to 0');
				return null;
			}
			increment = asDigitAt(parser, 0);
			skip(parser);
		}
	} else if (isDigitAt(parser, 0)) {
		if (check(parser, '0')) {
			yamlParserSetScannerError(parser, 'while scanning a block scalar', startMark, 'found an indentation indicator equal to 0');
			return null;
		}
		increment = asDigitAt(parser, 0);
		skip(parser);
		if (!cache(parser, 1)) return null;
		if (check(parser, '+') || check(parser, '-')) {
			chomping = check(parser, '+') ? +1 : -1;
			skip(parser);
		}
	}
	if (!cache(parser, 1)) return null;
	while (isBlankAt(parser, 0)) {
		skip(parser);
		if (!cache(parser, 1)) return null;
	}
	if (check(parser, '#')) {
		while (!isBreakzAt(parser, 0)) {
			skip(parser);
			if (!cache(parser, 1)) return null;
		}
	}
	if (!isBreakzAt(parser, 0)) {
		yamlParserSetScannerError(parser, 'while scanning a block scalar', startMark, 'did not find expected comment or line break');
		return null;
	}
	if (isBreakAt(parser, 0)) {
		if (!cache(parser, 2)) return null;
		skipLine(parser);
	}
	const marks = { indent: 0, endMark: copyMark(parser.mark) };
	if (increment) {
		marks.indent = parser.indent >= 0 ? parser.indent + increment : increment;
	}
	if (!yamlParserScanBlockScalarBreaks(parser, marks, trailingBreaks, startMark)) return null;
	if (!cache(parser, 1)) return null;
	while (parser.mark.column === marks.indent && !isZAt(parser, 0)) {
		trailingBlank = isBlankAt(parser, 0);
		if (!literal && leadingBreak.byteAt(0) === 0x0A && !leadingBlank && !trailingBlank) {
			if (trailingBreaks.byteAt(0) === 0) string.push(0x20);
			leadingBreak.clear();
		} else {
			string.join(leadingBreak);
			leadingBreak.clear();
		}
		string.join(trailingBreaks);
		trailingBreaks.clear();
		leadingBlank = isBlankAt(parser, 0);
		while (!isBreakzAt(parser, 0)) {
			read(parser, string);
			if (!cache(parser, 1)) return null;
		}
		if (!cache(parser, 2)) return null;
		readLine(parser, leadingBreak);
		if (!yamlParserScanBlockScalarBreaks(parser, marks, trailingBreaks, startMark)) return null;
	}
	if (chomping !== -1) string.join(leadingBreak);
	if (chomping === 1) string.join(trailingBreaks);
	const token = newYamlToken(YamlTokenType.SCALAR, startMark, marks.endMark);
	token.value = string.bytes();
	token.style = literal ? YamlScalarStyle.LITERAL : YamlScalarStyle.FOLDED;
	return token;
}

// scanner.c yaml_parser_scan_block_scalar_breaks; marks carries the
// *indent and *end_mark out parameters.
function yamlParserScanBlockScalarBreaks(parser: YamlParser, marks: { indent: number; endMark: YamlMark }, breaks: YamlString, startMark: YamlMark): boolean {
	let maxIndent = 0;
	marks.endMark = copyMark(parser.mark);
	for (;;) {
		if (!cache(parser, 1)) return false;
		while ((!marks.indent || parser.mark.column < marks.indent) && isSpaceAt(parser, 0)) {
			skip(parser);
			if (!cache(parser, 1)) return false;
		}
		if (parser.mark.column > maxIndent) maxIndent = parser.mark.column;
		if ((!marks.indent || parser.mark.column < marks.indent) && isTabAt(parser, 0)) {
			return yamlParserSetScannerError(parser, 'while scanning a block scalar', startMark,
				'found a tab character where an indentation space is expected');
		}
		if (!isBreakAt(parser, 0)) break;
		if (!cache(parser, 2)) return false;
		readLine(parser, breaks);
		marks.endMark = copyMark(parser.mark);
	}
	if (!marks.indent) {
		marks.indent = maxIndent;
		if (marks.indent < parser.indent + 1) marks.indent = parser.indent + 1;
		if (marks.indent < 1) marks.indent = 1;
	}
	return true;
}

// scanner.c yaml_parser_scan_flow_scalar
function yamlParserScanFlowScalar(parser: YamlParser, single: boolean): YamlToken | null {
	const string = new YamlString();
	const leadingBreak = new YamlString();
	const trailingBreaks = new YamlString();
	const whitespaces = new YamlString();
	let leadingBlanks: boolean;
	const startMark = copyMark(parser.mark);
	skip(parser);
	for (;;) {
		if (!cache(parser, 4)) return null;
		if (parser.mark.column === 0 &&
			((checkAt(parser, c('-'), 0) && checkAt(parser, c('-'), 1) && checkAt(parser, c('-'), 2)) ||
			(checkAt(parser, c('.'), 0) && checkAt(parser, c('.'), 1) && checkAt(parser, c('.'), 2))) &&
			isBlankzAt(parser, 3)) {
			yamlParserSetScannerError(parser, 'while scanning a quoted scalar', startMark, 'found unexpected document indicator');
			return null;
		}
		if (isZAt(parser, 0)) {
			yamlParserSetScannerError(parser, 'while scanning a quoted scalar', startMark, 'found unexpected end of stream');
			return null;
		}
		if (!cache(parser, 2)) return null;
		leadingBlanks = false;
		while (!isBlankzAt(parser, 0)) {
			if (single && checkAt(parser, c('\''), 0) && checkAt(parser, c('\''), 1)) {
				string.push(c('\''));
				skip(parser);
				skip(parser);
			} else if (check(parser, single ? '\'' : '"')) {
				break;
			} else if (!single && check(parser, '\\') && isBreakAt(parser, 1)) {
				if (!cache(parser, 3)) return null;
				skip(parser);
				skipLine(parser);
				leadingBlanks = true;
				break;
			} else if (!single && check(parser, '\\')) {
				let codeLength = 0;
				switch (at(parser, 1)) {
					case c('0'): string.push(0x00); break;
					case c('a'): string.push(0x07); break;
					case c('b'): string.push(0x08); break;
					case c('t'):
					case c('\t'): string.push(0x09); break;
					case c('n'): string.push(0x0A); break;
					case c('v'): string.push(0x0B); break;
					case c('f'): string.push(0x0C); break;
					case c('r'): string.push(0x0D); break;
					case c('e'): string.push(0x1B); break;
					case c(' '): string.push(0x20); break;
					case c('"'): string.push(0x22); break;
					case c('/'): string.push(0x2F); break;
					case c('\\'): string.push(0x5C); break;
					case c('N'): string.push(0xC2); string.push(0x85); break;
					case c('_'): string.push(0xC2); string.push(0xA0); break;
					case c('L'): string.push(0xE2); string.push(0x80); string.push(0xA8); break;
					case c('P'): string.push(0xE2); string.push(0x80); string.push(0xA9); break;
					case c('x'): codeLength = 2; break;
					case c('u'): codeLength = 4; break;
					case c('U'): codeLength = 8; break;
					default:
						yamlParserSetScannerError(parser, 'while parsing a quoted scalar', startMark, 'found unknown escape character');
						return null;
				}
				skip(parser);
				skip(parser);
				if (codeLength) {
					// unsigned int arithmetic: eight hex digits wrap at 2^32.
					let value = 0;
					if (!cache(parser, codeLength)) return null;
					for (let k = 0; k < codeLength; k++) {
						if (!isHexAt(parser, k)) {
							yamlParserSetScannerError(parser, 'while parsing a quoted scalar', startMark, 'did not find expected hexdecimal number');
							return null;
						}
						value = ((value << 4) + asHexAt(parser, k)) >>> 0;
					}
					if ((value >= 0xD800 && value <= 0xDFFF) || value > 0x10FFFF) {
						yamlParserSetScannerError(parser, 'while parsing a quoted scalar', startMark, 'found invalid Unicode character escape code');
						return null;
					}
					if (value <= 0x7F) {
						string.push(value);
					} else if (value <= 0x7FF) {
						string.push(0xC0 + (value >> 6));
						string.push(0x80 + (value & 0x3F));
					} else if (value <= 0xFFFF) {
						string.push(0xE0 + (value >> 12));
						string.push(0x80 + ((value >> 6) & 0x3F));
						string.push(0x80 + (value & 0x3F));
					} else {
						string.push(0xF0 + (value >> 18));
						string.push(0x80 + ((value >> 12) & 0x3F));
						string.push(0x80 + ((value >> 6) & 0x3F));
						string.push(0x80 + (value & 0x3F));
					}
					for (let k = 0; k < codeLength; k++) skip(parser);
				}
			} else {
				read(parser, string);
			}
			if (!cache(parser, 2)) return null;
		}
		if (!cache(parser, 1)) return null;
		if (check(parser, single ? '\'' : '"')) break;
		if (!cache(parser, 1)) return null;
		while (isBlankAt(parser, 0) || isBreakAt(parser, 0)) {
			if (isBlankAt(parser, 0)) {
				if (!leadingBlanks) read(parser, whitespaces);
				else skip(parser);
			} else {
				if (!cache(parser, 2)) return null;
				if (!leadingBlanks) {
					whitespaces.clear();
					readLine(parser, leadingBreak);
					leadingBlanks = true;
				} else {
					readLine(parser, trailingBreaks);
				}
			}
			if (!cache(parser, 1)) return null;
		}
		if (leadingBlanks) {
			if (leadingBreak.byteAt(0) === 0x0A) {
				if (trailingBreaks.byteAt(0) === 0) {
					string.push(0x20);
				} else {
					string.join(trailingBreaks);
					trailingBreaks.clear();
				}
				leadingBreak.clear();
			} else {
				string.join(leadingBreak);
				string.join(trailingBreaks);
				leadingBreak.clear();
				trailingBreaks.clear();
			}
		} else {
			string.join(whitespaces);
			whitespaces.clear();
		}
	}
	skip(parser);
	const endMark = copyMark(parser.mark);
	const token = newYamlToken(YamlTokenType.SCALAR, startMark, endMark);
	token.value = string.bytes();
	token.style = single ? YamlScalarStyle.SINGLE_QUOTED : YamlScalarStyle.DOUBLE_QUOTED;
	return token;
}

// scanner.c yaml_parser_scan_plain_scalar
function yamlParserScanPlainScalar(parser: YamlParser): YamlToken | null {
	const string = new YamlString();
	const leadingBreak = new YamlString();
	const trailingBreaks = new YamlString();
	const whitespaces = new YamlString();
	let leadingBlanks = false;
	const indent = parser.indent + 1;
	const startMark = copyMark(parser.mark);
	let endMark = copyMark(parser.mark);
	for (;;) {
		if (!cache(parser, 4)) return null;
		if (parser.mark.column === 0 &&
			((checkAt(parser, c('-'), 0) && checkAt(parser, c('-'), 1) && checkAt(parser, c('-'), 2)) ||
			(checkAt(parser, c('.'), 0) && checkAt(parser, c('.'), 1) && checkAt(parser, c('.'), 2))) &&
			isBlankzAt(parser, 3)) break;
		if (check(parser, '#')) break;
		while (!isBlankzAt(parser, 0)) {
			if (parser.flowLevel
				&& check(parser, ':')
				&& (
					checkAt(parser, c(','), 1)
					|| checkAt(parser, c('?'), 1)
					|| checkAt(parser, c('['), 1)
					|| checkAt(parser, c(']'), 1)
					|| checkAt(parser, c('{'), 1)
					|| checkAt(parser, c('}'), 1)
				)) {
				yamlParserSetScannerError(parser, 'while scanning a plain scalar', startMark, 'found unexpected \':\'');
				return null;
			}
			if ((check(parser, ':') && isBlankzAt(parser, 1))
				|| (parser.flowLevel &&
					(check(parser, ',')
						|| check(parser, '[')
						|| check(parser, ']') || check(parser, '{')
						|| check(parser, '}')))) break;
			if (leadingBlanks || whitespaces.length) {
				if (leadingBlanks) {
					if (leadingBreak.byteAt(0) === 0x0A) {
						if (trailingBreaks.byteAt(0) === 0) {
							string.push(0x20);
						} else {
							string.join(trailingBreaks);
							trailingBreaks.clear();
						}
						leadingBreak.clear();
					} else {
						string.join(leadingBreak);
						string.join(trailingBreaks);
						leadingBreak.clear();
						trailingBreaks.clear();
					}
					leadingBlanks = false;
				} else {
					string.join(whitespaces);
					whitespaces.clear();
				}
			}
			read(parser, string);
			endMark = copyMark(parser.mark);
			if (!cache(parser, 2)) return null;
		}
		if (!(isBlankAt(parser, 0) || isBreakAt(parser, 0))) break;
		if (!cache(parser, 1)) return null;
		while (isBlankAt(parser, 0) || isBreakAt(parser, 0)) {
			if (isBlankAt(parser, 0)) {
				if (leadingBlanks && parser.mark.column < indent && isTabAt(parser, 0)) {
					yamlParserSetScannerError(parser, 'while scanning a plain scalar', startMark, 'found a tab character that violates indentation');
					return null;
				}
				if (!leadingBlanks) read(parser, whitespaces);
				else skip(parser);
			} else {
				if (!cache(parser, 2)) return null;
				if (!leadingBlanks) {
					whitespaces.clear();
					readLine(parser, leadingBreak);
					leadingBlanks = true;
				} else {
					readLine(parser, trailingBreaks);
				}
			}
			if (!cache(parser, 1)) return null;
		}
		if (!parser.flowLevel && parser.mark.column < indent) break;
	}
	const token = newYamlToken(YamlTokenType.SCALAR, startMark, endMark);
	token.value = string.bytes();
	token.style = YamlScalarStyle.PLAIN;
	if (leadingBlanks) parser.simpleKeyAllowed = true;
	return token;
}
