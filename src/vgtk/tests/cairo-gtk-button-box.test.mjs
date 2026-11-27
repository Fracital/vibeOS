export function checkGtkButtonBox(module,api,dpr){
 const color=(r,g,b,a=1)=>[r/255,g/255,b/255,a];
 const bg=color(246,245,244),edge=color(205,199,194),dark=color(191,184,177),white=color(255,255,255),transparent=[0,0,0,0];
 const first=color(237,235,233),last=bg;
 const image={direction:'to top',stops:[{color:first,position:{value:2,unit:'px'}},{color:last}],repeating:false};
 const base={corners:[[5,5],[5,5],[5,5],[5,5]],borderWidths:[1,1,1,1],borderColors:[edge,edge,dark,edge],background:transparent,backdrop:bg,image,backgroundClip:'border-box',backgroundOrigin:'padding-box',inset:{x:0,y:1,spread:0,color:white}};
 let checks=0,pixels=0;
 for(const [width,height] of [[104,87],[105,34],[88,32]])for(const style of [base,{...base,backgroundClip:'padding-box',background:color(253,252,251,.75),inset:undefined},{...base,corners:[[5,5],[0,0],[0,0],[5,5]],borderWidths:[1,0,1,1]}])for(const shadow of [{x:0,y:1,radius:2,spread:0,color:[0,0,0,.07]},{x:1,y:-1,radius:3,spread:0,color:color(19,49,120,.42)},{x:-1,y:2,radius:0,spread:1,color:color(19,49,120,.42)}]){
  const a=api.gtkButtonBoxPixels(width,height,dpr,style,shadow),data=module._malloc(63*8),out=module._malloc(a.width*a.height*4);
  try{
   new Float64Array(module.HEAPU8.buffer,data,63).set([...style.corners.flat(),...style.borderWidths,...style.borderColors.flat(),...style.background,...style.backdrop,+(style.backgroundClip==='padding-box'),+(style.backgroundOrigin==='padding-box'),+!!style.image,...first,...last,+!!style.inset,style.inset?.x??0,style.inset?.y??0,style.inset?.spread??0,...(style.inset?.color??transparent),shadow.x,shadow.y,shadow.radius,shadow.spread,...shadow.color]);
   if(!module.ccall('vgtk_test_gtk_button_box','number',Array(6).fill('number'),[a.width,a.height,dpr,a.margin,data,out]))throw Error('GTK button box oracle');
   const expected=new Uint32Array(module.HEAPU8.buffer,out,a.pixels.length);
   let differences=0;const sample=[];
   for(let i=0;i<expected.length;i++)if(expected[i]!==a.pixels[i]){differences++;if(sample.length<5)sample.push([i%a.width,Math.floor(i/a.width),expected[i].toString(16),a.pixels[i].toString(16)]);}
   if(differences)throw Error(JSON.stringify({width,height,dpr,shadow,differences,sample}));
   checks++;pixels+=expected.length;
  }finally{module._free(out);module._free(data);}
 }
 return {checks,pixels};
}
