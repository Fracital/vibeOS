// fastfetch 2.71.0 src/modules/users/users.c and option.h
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendF, ffStrbufAppendS } from '../../common/FFstrbuf';
import { ffOptionInitModuleArg, type FFModuleArgs } from '../../common/option';
import { ffPrintError, ffPrintFormat, ffPrintLogoAndKey, ffStrbufPutTo, FF_PRINT_TYPE_DEFAULT } from '../../common/impl/printing';
import { FF_ARG } from '../../common/impl/format';
import { ffTimeGetAge, ffTimeGetNow, ffTimeToFullStr, ffTimeToShortStr } from '../../common/impl/time';
import { ffJsonConfigGenerateModuleArgsConfig, ffJsonConfigParseModuleArgs } from '../../common/impl/jsonconfig';
import { yyjson_obj_entries, unsafe_yyjson_equals_str, yyjson_get_bool, yyjson_mut_obj_add_arr, yyjson_mut_arr_add_obj, yyjson_mut_obj_add_bool, yyjson_mut_obj_add_null, yyjson_mut_obj_add_str, yyjson_mut_obj_add_strbuf, yyjson_mut_obj_add_strcpy, type YyjsonMutDoc, type YyjsonVal } from '../../3rdparty/yyjson';
import { ffDetectUsers, type FFUserResult } from '../../detection/users/users_linux';
import { defineModule, ffModuleIcon } from '../defineModule';
import { ffModuleDisplayName } from '../module';

export interface FFUsersOptions { moduleArgs: FFModuleArgs; compact: boolean; myselfOnly: boolean }

async function ffPrintUsers(ff: FF, options: FFUsersOptions): Promise<boolean> {
	const users: FFUserResult[] = [];
	const error = await ffDetectUsers(ff, options, users);
	const name = ffModuleDisplayName(ff, ffUsersModuleInfo);
	if (error) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', error);
		return false;
	}
	if (users.length === 0) {
		ffPrintError(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, '%s', 'Unable to detect any users');
		return false;
	}
	if (options.moduleArgs.outputFormat.length === 0) {
		if (options.compact) {
			ffPrintLogoAndKey(ff, name, 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
			const result = new FFstrbuf();
			for (let i = 0; i < users.length; ++i) {
				if (i > 0) ffStrbufAppendS(result, ', ');
				ffStrbufAppend(result, users[i].name);
			}
			ffStrbufPutTo(ff, result);
		} else {
			for (let i = 0; i < users.length; ++i) {
				const user = users[i];
				ffPrintLogoAndKey(ff, name, users.length === 1 ? 0 : (i + 1) & 0xff, options.moduleArgs, FF_PRINT_TYPE_DEFAULT);
				const result = new FFstrbuf(user.name.chars);
				if (user.hostName.length) ffStrbufAppendF(result, '@%s', user.hostName.chars);
				if (user.loginTime) ffStrbufAppendF(result, ' - login time %s', ffTimeToShortStr(ff, user.loginTime));
				ffStrbufPutTo(ff, result);
			}
		}
	} else {
		const now = ffTimeGetNow(ff);
		for (let i = 0; i < users.length; ++i) {
			const user = users[i];
			// uint64_t now - loginTime
			let duration = BigInt.asUintN(64, BigInt(now) - BigInt(user.loginTime));
			const milliseconds = Number(duration % 1000n);
			duration /= 1000n;
			const seconds = Number(duration % 60n);
			duration /= 60n;
			const minutes = Number(duration % 60n);
			duration /= 60n;
			const hours = Number(duration % 24n);
			duration /= 24n;
			const days = Number(BigInt.asUintN(32, duration));
			const age = ffTimeGetAge(ff, user.loginTime, ffTimeGetNow(ff));
			ffPrintFormat(ff, name, users.length === 1 ? 0 : (i + 1) & 0xff, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, [
				FF_ARG.sb(user.name, 'name'), FF_ARG.sb(user.hostName, 'host-name'), FF_ARG.sb(user.sessionName, 'session-name'), FF_ARG.sb(user.clientIp, 'client-ip'),
				FF_ARG.str(ffTimeToShortStr(ff, user.loginTime), 'login-time'), FF_ARG.uint(days, 'days'), FF_ARG.uint(hours, 'hours'),
				FF_ARG.uint(minutes, 'minutes'), FF_ARG.uint(seconds, 'seconds'), FF_ARG.uint(milliseconds, 'milliseconds'),
				FF_ARG.uint(age.years, 'years'), FF_ARG.uint(age.daysOfYear, 'days-of-year'), FF_ARG.double(age.yearsFraction, 'years-fraction'),
			]);
		}
	}
	return true;
}

function ffParseUsersJsonObject(ff: FF, options: FFUsersOptions, module: YyjsonVal): void {
	for (const [key, val] of yyjson_obj_entries(module)) {
		if (unsafe_yyjson_equals_str(key, 'type') || unsafe_yyjson_equals_str(key, 'condition')) continue;
		if (ffJsonConfigParseModuleArgs(ff, key, val, options.moduleArgs)) continue;
		if (unsafe_yyjson_equals_str(key, 'compact')) { options.compact = yyjson_get_bool(val); continue; }
		if (unsafe_yyjson_equals_str(key, 'myselfOnly')) { options.myselfOnly = yyjson_get_bool(val); continue; }
		ffPrintError(ff, ffModuleDisplayName(ff, ffUsersModuleInfo), 0, options.moduleArgs, FF_PRINT_TYPE_DEFAULT, 'Unknown JSON key %s', key.v);
	}
}

function ffGenerateUsersJsonConfig(_ff: FF, options: FFUsersOptions, doc: YyjsonMutDoc, module: YyjsonVal): void {
	ffJsonConfigGenerateModuleArgsConfig(doc, module, options.moduleArgs);
	yyjson_mut_obj_add_bool(doc, module, 'compact', options.compact);
	yyjson_mut_obj_add_bool(doc, module, 'myselfOnly', options.myselfOnly);
}

async function ffGenerateUsersJsonResult(ff: FF, options: FFUsersOptions, doc: YyjsonMutDoc, module: YyjsonVal): Promise<boolean> {
	const results: FFUserResult[] = [];
	const error = await ffDetectUsers(ff, options, results);
	if (error) {
		yyjson_mut_obj_add_str(doc, module, 'error', error);
		return false;
	}
	const arr = yyjson_mut_obj_add_arr(doc, module, 'result');
	for (const user of results) {
		const obj = yyjson_mut_arr_add_obj(doc, arr);
		yyjson_mut_obj_add_strbuf(doc, obj, 'name', user.name);
		yyjson_mut_obj_add_strbuf(doc, obj, 'hostName', user.hostName);
		yyjson_mut_obj_add_strbuf(doc, obj, 'sessionName', user.sessionName);
		yyjson_mut_obj_add_strbuf(doc, obj, 'clientIp', user.clientIp);
		const pstr = ffTimeToFullStr(ff, user.loginTime);
		if (pstr) yyjson_mut_obj_add_strcpy(doc, obj, 'loginTime', pstr);
		else yyjson_mut_obj_add_null(doc, obj, 'loginTime');
	}
	return true;
}

export const ffUsersModuleInfo = defineModule<FFUsersOptions>('Users', {
	initOptions: () => ({ moduleArgs: ffOptionInitModuleArg(ffModuleIcon('Users')), compact: false, myselfOnly: false }),
	destroyOptions: () => {},
	parseJsonObject: ffParseUsersJsonObject,
	printModule: ffPrintUsers,
	generateJsonResult: ffGenerateUsersJsonResult,
	generateJsonConfig: ffGenerateUsersJsonConfig,
});
