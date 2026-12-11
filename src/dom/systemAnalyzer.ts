// System Analyzer: the treemap and dependency graph page in public/analyzer/
// (data from tooling/build-analyzer.mjs), opened in a desktop window. The page
// draws on its own canvas inside the frame; the desktop itself stays DOM.
import type { DesktopAPI, DesktopWindow } from './types';
import { assetUrl } from './types';

export const systemAnalyzerUrl = '/analyzer/index.html';
export const systemAnalyzerIcon = 'apps/16/gnome-system-monitor.png';

export function openSystemAnalyzer(api: DesktopAPI, view?: 'fs' | 'arch' | 'targets' | 'pe'): DesktopWindow {
	return api.openWindow({
		title: 'System Analyzer',
		appId: 'system-analyzer',
		icon: systemAnalyzerIcon,
		width: 1180,
		height: 760,
		minWidth: 480,
		minHeight: 320,
		render(win) {
			win.content.classList.add('vo-web-app');
			const iframe = document.createElement('iframe');
			iframe.className = 'vo-web-app-frame';
			iframe.title = 'System Analyzer';
			iframe.src = new URL(assetUrl(systemAnalyzerUrl), document.baseURI).href + (view ? '#' + view : '');
			win.content.append(iframe);
			return () => {
				iframe.src = 'about:blank';
				iframe.remove();
			};
		},
	});
}
