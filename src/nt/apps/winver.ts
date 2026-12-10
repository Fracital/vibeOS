// Faithful TypeScript port of Windows About dialog (winver.exe) for LiberNT / vibeOS.
import type { DesktopAPI, DesktopWindow } from '../../dom/types';
import { VENDORED_UNKERNEL_VERSION } from '../ntoskrnl';
import { WIN32_ICONS, loadNtRuntime } from './win32Chrome';

const BANNER_LOGO_SVG =
	'<svg width="42" height="42" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">' +
	'<rect x="2" y="2" width="9" height="9" fill="#ffffff" fill-opacity="0.95"/>' +
	'<rect x="13" y="2" width="9" height="9" fill="#ffffff" fill-opacity="0.82"/>' +
	'<rect x="2" y="13" width="9" height="9" fill="#ffffff" fill-opacity="0.82"/>' +
	'<rect x="13" y="13" width="9" height="9" fill="#ffffff" fill-opacity="0.95"/>' +
	'</svg>';

export function openWinver(desktop: DesktopAPI): DesktopWindow {
	return desktop.openWindow({
		title: 'About Windows',
		appId: 'wine-winver',
		icon: WIN32_ICONS.winver,
		width: 440,
		height: 320,
		minWidth: 380,
		minHeight: 280,
		resizable: false,
		render: (w) => {
			const root = document.createElement('div');
			root.className = 'w32-root w32-winver';

			const banner = document.createElement('div');
			banner.className = 'w32-winver-banner';
			const logo = document.createElement('div');
			logo.innerHTML = BANNER_LOGO_SVG;
			const titleBox = document.createElement('div');
			const titleEl = document.createElement('div');
			titleEl.className = 'w32-winver-title';
			titleEl.textContent = 'LiberNT 11';
			const subEl = document.createElement('div');
			subEl.className = 'w32-winver-sub';
			subEl.textContent = 'vibeOS Windows NT Compatibility Layer';
			titleBox.append(titleEl, subEl);
			banner.append(logo, titleBox);

			const body = document.createElement('div');
			body.className = 'w32-winver-body';

			const versionLine = document.createElement('div');
			versionLine.textContent = 'LiberNT 11 Pro (vibeOS NT)';

			const buildLine = document.createElement('div');
			buildLine.textContent = 'Version 24H2 (OS Build 26100)';

			const runtimeLine = document.createElement('div');
			runtimeLine.style.color = '#333333';
			runtimeLine.textContent =
				`NT subsystem: TypeScript NT/Win32 compatibility layer (unkernel ${VENDORED_UNKERNEL_VERSION} Linux WASM runtime staged).`;

			const rule = document.createElement('div');
			rule.className = 'w32-winver-rule';

			const regIntro = document.createElement('div');
			regIntro.textContent = 'This operating system environment is licensed under open-source terms to:';

			const ownerLine = document.createElement('div');
			ownerLine.style.paddingLeft = '18px';
			ownerLine.textContent = 'user';

			const orgLine = document.createElement('div');
			orgLine.style.paddingLeft = '18px';
			orgLine.textContent = 'vibeOS / LiberNT';

			body.append(versionLine, buildLine, runtimeLine, rule, regIntro, ownerLine, orgLine);

			const footer = document.createElement('div');
			footer.className = 'w32-winecfg-footer';
			const okBtn = document.createElement('button');
			okBtn.type = 'button';
			okBtn.className = 'w32-btn default';
			okBtn.textContent = 'OK';
			okBtn.addEventListener('click', () => w.close());
			footer.appendChild(okBtn);

			root.append(banner, body, footer);
			w.content.appendChild(root);

			const onKeyDown = (ev: KeyboardEvent): void => {
				if (ev.key === 'Escape' || ev.key === 'Enter') {
					ev.preventDefault();
					w.close();
				}
			};
			root.addEventListener('keydown', onKeyDown);
			okBtn.focus();

			void loadNtRuntime().then((rt) => {
				const cv = 'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion';
				const productName = rt.registry.queryString(cv, 'ProductName', 'LiberNT 11 Pro (vibeOS NT)');
				const releaseId = rt.registry.queryString(cv, 'ReleaseId', '24H2');
				const build = rt.registry.queryString(cv, 'CurrentBuildNumber', '26100');
				const csd = rt.registry.queryString(cv, 'CSDVersion', '');
				const owner = rt.registry.queryString(cv, 'RegisteredOwner', 'user');
				const org = rt.registry.queryString(cv, 'RegisteredOrganization', 'vibeOS / LiberNT');

				titleEl.textContent = productName.replace(/\s*\([^)]*\)\s*$/, '').trim() || 'LiberNT';
				versionLine.textContent = productName;
				buildLine.textContent = `Version ${releaseId} (OS Build ${build}${csd ? `, ${csd}` : ''})`;
				ownerLine.textContent = owner;
				orgLine.textContent = org;
			});

			return () => {
				root.removeEventListener('keydown', onKeyDown);
			};
		},
	});
}
