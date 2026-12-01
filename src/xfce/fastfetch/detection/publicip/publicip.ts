// fastfetch 2.71.0 src/detection/publicip/publicip.h and publicip.c. The two
// request states and their statuses are process statics.
import type { FF } from '../../common/ff';
import {
	FFstrbuf, ffStrbufAppendJsonVal, ffStrbufAppendNS, ffStrbufFirstIndexC, ffStrbufFirstIndexS, ffStrbufInitMove, ffStrbufLastIndexC, ffStrbufStartsWithC,
	ffStrbufStartsWithIgnCaseS, ffStrbufSubstrAfter, ffStrbufSubstrAfterFirstS, ffStrbufSubstrBefore, ffStrbufTrimRightSpace,
} from '../../common/FFstrbuf';
import { cstr, sprintf, strtoul } from '../../common/libc';
import { yyjson_get_str, yyjson_obj_get, yyjsonRead } from '../../3rdparty/yyjson';
import type { FFPublicIPOptions } from '../../modules/publicip/option';
import { ffNetworkingRecvHttpResponse, ffNetworkingResetState, ffNetworkingSendHttpRequest, ffNetworkingStateCreate, type FFNetworkingState } from './networking';

export interface FFPublicIpResult { ip: FFstrbuf; location: FFstrbuf }

const FF_UNINITIALIZED = Symbol('FF_UNINITIALIZED');
type Status = string | null | typeof FF_UNINITIALIZED;
interface PublicIpState { states: [FFNetworkingState, FFNetworkingState]; statuses: [Status, Status] }
const statics = (ff: FF): PublicIpState => ff.once('publicip.state', (): PublicIpState => ({ states: [ffNetworkingStateCreate(), ffNetworkingStateCreate()], statuses: [FF_UNINITIALIZED, FF_UNINITIALIZED] }));

// the port after the colon at COLONINDEX, which must end HOST: so this runs
// before any part of the host is trimmed off
function ffPublicIpParseUrlPort(ff: FF, host: FFstrbuf, colonIndex: number): number {
	const portStr = cstr(host.chars.slice(colonIndex + 1));
	const [portValue, portEnd] = strtoul(portStr, 0, 10);
	if (portEnd === 0 || portEnd !== portStr.length || portValue === 0 || portValue > 65535) {
		ff.err('Error: invalid port in the PublicIp module URL\n');
		ff.exit(1);
	}
	return portValue;
}

export async function ffPreparePublicIp(ff: FF, options: FFPublicIPOptions): Promise<void> {
	const s = statics(ff);
	const i = options.ipv6 ? 1 : 0;
	const state = s.states[i];
	if (s.statuses[i] !== FF_UNINITIALIZED) {
		ff.err('Error: PublicIp module can only be used once due to internal limitations\n');
		ff.exit(1);
	}
	state.timeout = options.timeout;
	state.ipv6 = options.ipv6;
	if (options.url.length === 0) {
		state.tfo = true;
		s.statuses[i] = ffNetworkingSendHttpRequest(ff, state, options.ipv6 ? 'v6.ipinfo.io' : 'ipinfo.io', 80, '/json', null);
	} else {
		const host = new FFstrbuf(options.url.chars);
		const hostStartIndex = ffStrbufFirstIndexS(host, '://');
		if (hostStartIndex < host.length) {
			if (hostStartIndex !== 4 || !ffStrbufStartsWithIgnCaseS(host, 'http')) {
				ff.err('Error: only http: protocol is supported. Use `Command` module with `curl` if needed\n');
				ff.exit(1);
			}
			ffStrbufSubstrAfter(host, hostStartIndex + ('://'.length - 1));
		}
		const pathStartIndex = ffStrbufFirstIndexC(host, '/');
		const path = new FFstrbuf();
		if (pathStartIndex !== host.length) {
			ffStrbufAppendNS(path, host.length - pathStartIndex, host.chars.slice(pathStartIndex));
			ffStrbufSubstrBefore(host, pathStartIndex);
		}
		// only one colon can separate a port: a bare IPv6 literal has several and
		// no port, so `[::1]:8080` is the only unambiguous spelling
		let port = 0;
		if (ffStrbufStartsWithC(host, '[')) {
			const bracketEnd = ffStrbufFirstIndexC(host, ']');
			if (bracketEnd === host.length) {
				ff.err("Error: unmatched '[' in the PublicIp module URL\n");
				ff.exit(1);
			}
			if (bracketEnd + 1 < host.length) {
				if (host.chars[bracketEnd + 1] !== ':') {
					ff.err('Error: unexpected characters after the IPv6 literal in the PublicIp module URL\n');
					ff.exit(1);
				}
				// before the brackets are trimmed, which would move the index
				port = ffPublicIpParseUrlPort(ff, host, bracketEnd + 1);
			}
			ffStrbufSubstrBefore(host, bracketEnd);
			ffStrbufSubstrAfter(host, 0); // drop the leading '['
		} else {
			const firstColon = ffStrbufFirstIndexC(host, ':');
			if (firstColon < host.length && firstColon === ffStrbufLastIndexC(host, ':')) {
				port = ffPublicIpParseUrlPort(ff, host, firstColon);
				ffStrbufSubstrBefore(host, firstColon);
			}
		}
		s.statuses[i] = ffNetworkingSendHttpRequest(ff, state, host.chars, port || 80, path.length === 0 ? '/' : path.chars, null);
	}
}

export async function ffDetectPublicIp(ff: FF, options: FFPublicIPOptions, result: FFPublicIpResult): Promise<string | null> {
	const s = statics(ff);
	const i = options.ipv6 ? 1 : 0;
	const state = s.states[i];
	if (s.statuses[i] === FF_UNINITIALIZED) await ffPreparePublicIp(ff, options);
	const status = s.statuses[i];
	if (status !== null) {
		const error = status as string;
		ffNetworkingResetState(state);
		s.statuses[i] = FF_UNINITIALIZED;
		return error;
	}
	const response = new FFstrbuf();
	const error = await ffNetworkingRecvHttpResponse(ff, state, response);
	ffNetworkingResetState(state);
	s.statuses[i] = FF_UNINITIALIZED;
	if (error === null) ffStrbufSubstrAfterFirstS(response, '\r\n\r\n');
	else return error;
	if (response.length === 0) return 'Empty server response received';

	if (options.url.length === 0) {
		const parsed = yyjsonRead(response.chars, 0);
		if ('doc' in parsed) {
			const root = parsed.doc;
			ffStrbufAppendJsonVal(result.ip, yyjson_obj_get(root, 'ip'));
			result.location.chars = sprintf('%s, %s', yyjson_get_str(yyjson_obj_get(root, 'city')), yyjson_get_str(yyjson_obj_get(root, 'country')));
			return null;
		}
	}
	ffStrbufInitMove(result.ip, response);
	ffStrbufTrimRightSpace(result.ip);
	return null;
}
