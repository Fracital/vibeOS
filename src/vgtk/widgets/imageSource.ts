// gtkimage.c separates GtkImage storage types: ICON_NAME and GICON
// (including GFileIcon). A resolved URL is a transport, not an icon name.
// The worker may supply symbolic metadata for either storage type.
export type ImageSource = {kind:'empty'}|{kind:'icon-name';name:string;url:string}|{kind:'file';url:string};
export function imageSource(name:unknown,url:unknown):ImageSource {
 const resolved=typeof url==='string'?url:'';
 if(typeof name==='string'&&name.length)return {kind:'icon-name',name,url:resolved};
 return resolved?{kind:'file',url:resolved}:{kind:'empty'};
}
export function isSymbolicImage(source:ImageSource,baseURI:string):boolean{
 if(source.kind==='empty')return false;
 if(source.url)try{
  const flag=new URL(source.url,baseURI).searchParams.get('symbolic');
  if(flag!==null)return flag==='true'||flag==='1';
 }catch{}
 return source.kind==='icon-name'&&source.name.endsWith('-symbolic');
}
// GtkIconHelper resolves an ICON_NAME image through the screen's icon theme
// at the image's size and the window's scale. The view has no icon theme of
// its own: the session page installs a resolver over the platform worker's
// guest icon lookup. Without one, an image given only a name (xfce4-panel's
// plugin and Panel menus) had no source and showed the browser's empty
// image box.
export type IconNameResolver=(name:string,size:number,scale:number)=>Promise<{url:string;symbolic:boolean}|undefined>;
const resolvers=new WeakMap<Document,IconNameResolver>();
export function setIconNameResolver(document:Document,resolver:IconNameResolver|undefined):void{
 if(resolver)resolvers.set(document,resolver);else resolvers.delete(document);
}
export function iconNameResolver(document:Document):IconNameResolver|undefined{return resolvers.get(document);}
// gtkenums.h GtkIconSize, as gtk_icon_size_lookup reports them.
export function iconSizePixels(size:unknown):number{
 const named:Record<string,number>={menu:16,'small-toolbar':16,'large-toolbar':24,button:16,dnd:32,dialog:48};
 const numbered=[0,16,16,24,16,32,48];
 if(typeof size==='number')return numbered[size]??16;
 if(typeof size==='string')return named[size.replace(/^gtk-icon-size-/,'').replace(/_/g,'-')]??16;
 return 16;
}
