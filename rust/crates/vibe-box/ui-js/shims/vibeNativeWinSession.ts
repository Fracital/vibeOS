// 100% Rust zero-emulation NativeWinEngine session for desktop vibeBox Native UI.
import type { VmConfig } from '../../../../../src/dom/vibebox/model';
import { NativeVmSession } from './nativeSession';

export {
	isNativeWinPreset,
	nativeWinEditionIdForVm,
	wallpaperThumbnailUrlForEdition,
	wallpaperUrlForEdition,
} from '../../../../../src/dom/vibebox/vibeNativeWinSession';

export class VibeNativeWinSession extends NativeVmSession {
	constructor(config: VmConfig) {
		super(config, 'native');
	}
}
