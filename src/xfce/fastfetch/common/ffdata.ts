// fastfetch 2.71.0 src/common/ffdata.h
import type { FFstrbuf } from './FFstrbuf';
import type { YyjsonMutDoc, YyjsonVal } from '../3rdparty/yyjson';

export enum FFDataResultDocType { DEFAULT = 0, JSON, CONFIG, CONFIG_FULL }
export interface FFdata {
	configDoc: YyjsonVal | null;
	resultDoc: YyjsonMutDoc | null;
	structure: FFstrbuf;
	structureDisabled: FFstrbuf;
	genConfigPath: FFstrbuf;
	docType: FFDataResultDocType;
	configLoaded: boolean;
	genConfigInteractive: boolean;
}
