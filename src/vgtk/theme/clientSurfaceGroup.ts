import {registerIdentityClientFilter,unregisterIdentityClientFilter} from './pixbufPaint';

// Only a single-page text document with a simple menu bar has the
// validated client paint shape. Do not group arbitrary GTK controls,
// linked buttons, stacks of forms, multiple documents, or other clients.
// Use widget topology, never a program ID, window title or pixel fixture.
export function isSingleDocumentClient(root:HTMLElement):boolean{
 const onlyChild=(node:Element,selector:string)=>node.children.length===1&&node.firstElementChild?.matches(selector)?node.firstElementChild:undefined;
 const window=onlyChild(root,'.g-window[data-vgtk]');if(!window)return false;
 const box=onlyChild(window,'.g-box.vertical[data-vgtk]');if(!box||box.children.length!==2)return false;
 const [bar,notebook]=Array.from(box.children);
 if(!bar.matches('.g-menubar[data-vgtk]')||!notebook.matches('.g-notebook[data-vgtk]'))return false;
 if(!Array.from(bar.children).every(n=>n.matches('.g-menuitem[data-vgtk]'))||bar.querySelector('[data-vgtk]:not(.g-menuitem,.g-label)'))return false;
 if(notebook.children.length!==2)return false;
 const [header,stack]=Array.from(notebook.children);
 if(!header.matches('.g-header[hidden]')||!stack.matches('.g-stack'))return false;
 const scroll=onlyChild(stack,'.g-scrolledwindow[data-vgtk]');if(!scroll)return false;
 // OverlayScrollbar inserts two non-widget wrapper gadgets beside the
 // document. They are part of the scrolled text surface, not controls.
 const widgets=Array.from(scroll.children).filter(n=>n.hasAttribute('data-vgtk'));
 if(widgets.length!==1||!widgets[0].matches('.g-textview[data-vgtk]'))return false;
 const view=widgets[0],overlays=Array.from(scroll.children).filter(n=>n!==view);
 if(overlays.length>2||overlays.some(n=>!n.matches('div:not([data-vgtk])')||!onlyChild(n,'.g-scrollbar.overlay-indicator')||n.querySelector('[data-vgtk]')))return false;
 // No additional GTK widgets inside the text surface or the hidden tab.
 if(view.querySelector('[data-vgtk]')||header.querySelector('[data-vgtk]:not(.g-label)'))return false;
 return !root.querySelector('button,input,select,textarea,.g-dialog,.g-grid,.g-combobox,.g-switch,.g-scale');
}

export function groupNativeClientSurface(root:HTMLElement):()=>void{
 let owned=false,disposed=false,frame=0;
 const view=root.ownerDocument.defaultView;
 const update=()=>{
  frame=0;
  if(disposed)return;
  const eligible=root.isConnected&&root.parentElement?.classList.contains('vo-window-content')&&isSingleDocumentClient(root);
  if(owned&&(!eligible||root.style.filter!=='opacity(1)')){
   if(root.style.filter==='opacity(1)')root.style.removeProperty('filter');
   unregisterIdentityClientFilter(root);owned=false;
  }
  if(!owned&&eligible&&getComputedStyle(root).filter==='none'){
   registerIdentityClientFilter(root);root.style.filter='opacity(1)';owned=true;
  }
 };
 const schedule=()=>{
  if(disposed||frame)return;
  if(view?.requestAnimationFrame)frame=view.requestAnimationFrame(update);
  else update();
 };
 // View creation precedes population by the controller. Observe only this
 // root, and revoke the group as soon as the supported topology changes.
 // No document-wide observer or retained registry of detached clients.
 const observer=new MutationObserver(schedule);
 observer.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['class','hidden']});
 update();
 return ()=>{
  if(disposed)return;
  disposed=true;
  observer.disconnect();
  if(frame){view?.cancelAnimationFrame(frame);frame=0;}
  if(owned){
   if(root.style.filter==='opacity(1)')root.style.removeProperty('filter');
   unregisterIdentityClientFilter(root);owned=false;
  }
 };
}
