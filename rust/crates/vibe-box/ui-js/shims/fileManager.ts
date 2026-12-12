// Show in File Manager opens the host's own file manager on the VM folder natively.
import type { DesktopAPI, DesktopWindow } from '../../../../../src/dom/types';
import { host } from './vn';

export const openFileManager = (_api: DesktopAPI, startDirectory = '/', _previewFile?: string): DesktopWindow | null => {
	host('fs.open', { path: startDirectory });
	return null;
};
