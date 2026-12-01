// fastfetch 2.71.0 src/detection/weather/weather.h and weather.c. The request
// state and its status are process statics.
import type { FF } from '../../common/ff';
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendS, ffStrbufSubstrAfterFirstS, ffStrbufTrimRightSpace } from '../../common/FFstrbuf';
import { FFTemperatureUnit } from '../../common/instance';
import type { FFWeatherOptions } from '../../modules/weather/option';
import { ffNetworkingRecvHttpResponse, ffNetworkingResetState, ffNetworkingSendHttpRequest, ffNetworkingStateCreate, type FFNetworkingState } from '../publicip/networking';

const FF_UNITIALIZED = Symbol('FF_UNITIALIZED');
interface WeatherState { state: FFNetworkingState; status: string | null | typeof FF_UNITIALIZED }
const statics = (ff: FF): WeatherState => ff.once('weather.state', (): WeatherState => ({ state: ffNetworkingStateCreate(), status: FF_UNITIALIZED }));

export async function ffPrepareWeather(ff: FF, options: FFWeatherOptions): Promise<void> {
	const s = statics(ff);
	if (s.status !== FF_UNITIALIZED) {
		ff.err('Error: Weather module can only be used once due to internal limitations\n');
		ff.exit(1);
	}
	s.state.timeout = options.timeout;
	const path = new FFstrbuf('/');
	if (options.location.length) ffStrbufAppend(path, options.location);
	ffStrbufAppendS(path, '?format=');
	ffStrbufAppend(path, options.outputFormat);
	switch (ff.instance.config.display.tempUnit) {
		case FFTemperatureUnit.CELSIUS: ffStrbufAppendS(path, '&m'); break;
		case FFTemperatureUnit.FAHRENHEIT: ffStrbufAppendS(path, '&u'); break;
		default: break;
	}
	s.status = ffNetworkingSendHttpRequest(ff, s.state, 'wttr.in', 80, path.chars, 'User-Agent: curl/0.0.0\r\n');
}

export async function ffDetectWeather(ff: FF, options: FFWeatherOptions, result: FFstrbuf): Promise<string | null> {
	const s = statics(ff);
	if (s.status === FF_UNITIALIZED) await ffPrepareWeather(ff, options);
	if (s.status !== null) {
		const error = s.status as string;
		ffNetworkingResetState(s.state);
		s.status = FF_UNITIALIZED;
		return error;
	}
	const error = await ffNetworkingRecvHttpResponse(ff, s.state, result);
	ffNetworkingResetState(s.state);
	s.status = FF_UNITIALIZED;
	if (error === null) {
		ffStrbufSubstrAfterFirstS(result, '\r\n\r\n');
		ffStrbufTrimRightSpace(result);
	} else return error;
	if (result.length === 0) return 'Empty server response received';
	return null;
}
