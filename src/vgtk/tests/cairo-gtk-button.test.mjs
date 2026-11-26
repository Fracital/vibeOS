export function checkGtkButton(module,api,dpr){
 const color=(r,g,b,a=1)=>[r/255,g/255,b/255,a];
 const bg=color(246,245,244),dark=color(191,184,177),edge=color(205,199,194),white=color(255,255,255),transparent=[0,0,0,0];
 const first=color(237,235,233),last=bg;
 const image={direction:'to top',stops:[{color:first,position:{value:2,unit:'px'}},{color:last}],repeating:false};
 const base={corners:[[5,5],[5,5],[5,5],[5,5]],borderWidths:[1,1,1,1],borderColors:[edge,edge,dark,edge],background:transparent,backdrop:bg,image,backgroundClip:'border-box',backgroundOrigin:'padding-box',inset:{x:0,y:1,spread:0,color:white}};
 const variants=[
  base,
  {...base,inset:undefined},
  {...base,image:undefined,background:bg,borderColors:[edge,edge,edge,edge]},
  {...base,backgroundClip:'padding-box',inset:{x:0,y:0,spread:1,color:edge}},
  {...base,corners:[[3,5],[7,8],[6,4],[1,2]],borderWidths:[2,1,3,2],borderColors:[edge,dark,color(11,45,76,.5),white],inset:{x:1,y:-1,spread:2,color:color(10,20,30,.65)}},
  {...base,backgroundOrigin:'border-box',corners:[[0,0],[0,0],[0,0],[0,0]]},
  {...base,backgroundOrigin:'border-box',borderWidths:[0,1,0,2],inset:undefined},
 ];
 let checks=0,pixels=0;
 for(const [width,height] of [[104,87],[105,34],[88,32]])for(let index=0;index<variants.length;index++){
  const style=variants[index],w=width*dpr,h=height*dpr;
  const out=module._malloc(w*h*4),data=module._malloc(55*8);
  try{
   new Float64Array(module.HEAPU8.buffer,data,55).set([...style.corners.flat(),...style.borderWidths,...style.borderColors.flat(),...style.background,...style.backdrop,+(style.backgroundClip==='padding-box'),+(style.backgroundOrigin==='padding-box'),+!!style.image,...first,...last,+!!style.inset,style.inset?.x??0,style.inset?.y??0,style.inset?.spread??0,...(style.inset?.color??transparent)]);
   if(!module.ccall('vgtk_test_gtk_button','number',Array(5).fill('number'),[w,h,dpr,data,out]))throw Error('GTK button oracle');
   const expected=new Uint32Array(module.HEAPU8.buffer,out,w*h),actual=api.gtkButtonCorePixels(width,height,dpr,style);
   let differences=0;const sample=[];
   for(let i=0;i<actual.length;i++)if(actual[i]!==expected[i]){differences++;if(sample.length<5)sample.push({x:i%w,y:Math.floor(i/w),expected:expected[i].toString(16),actual:actual[i].toString(16)});}
   if(differences)throw Error(JSON.stringify({dpr,width,height,index,differences,sample}));
   checks++;pixels+=w*h;
  }finally{module._free(data);module._free(out);}
 }
 return {checks,pixels};
}
