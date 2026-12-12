// vibeOS desktop entry for vibeNative (vibebox native desktop): the same bootDesktop() that
// src/pages/index.astro calls, in the full native XFCE variant (with host Linux XFCE app
// launching via __vibeNativeLaunchXfceApp), without the page's boot splash.
import '../../../../../src/dom/page.css';
import { bootDesktop } from '../../../../../src/dom/desktop';

if (!document.getElementById('vibeos-root')) {
	const root = document.createElement('div');
	root.id = 'vibeos-root';
	root.setAttribute('aria-label', 'vibeOS desktop');
	root.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;background:#000000';
	document.body.appendChild(root);
}

bootDesktop();
