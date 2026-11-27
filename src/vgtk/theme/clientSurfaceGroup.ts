import {registerIdentityClientFilter} from './pixbufPaint';

export function groupNativeClientSurface(root:HTMLElement):void{
 if(!root.isConnected||!root.parentElement?.classList.contains('vo-window-content')||getComputedStyle(root).filter!=='none')return;
 registerIdentityClientFilter(root);root.style.filter='opacity(1)';
}
