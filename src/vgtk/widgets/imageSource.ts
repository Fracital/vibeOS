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
