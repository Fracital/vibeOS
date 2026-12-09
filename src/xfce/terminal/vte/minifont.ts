// VTE 0.76.6 src/minifont.cc, GTK3 manual graphics path.
// Copyright (C) 2003,2008 Red Hat, Inc.; 2019,2020 Christian Persch
// SPDX-License-Identifier: LGPL-3.0-or-later
import { boxDrawingBitmaps,sextantPolygons,cornerPolygons } from './minifont-tables.ts';
import type { Rgb } from './palette.ts';
import type { DrawingCairo } from './drawing-cairo.ts';
const div=(a:number,b:number)=>Math.trunc(a/b);
export const isLocalGraphic=(c:number)=>(c>=0x2500&&c<=0x259f)||(c>=0x25e2&&c<=0x25e5)||(c>=0x1fb00&&c<=0x1fbaf);
export function drawGraphic(draw:DrawingCairo,c:number,fg:Rgb,x:number,y:number,fontWidth:number,columns:number):void {
	const width=draw.metrics.cellWidth*columns,height=draw.metrics.cellHeight;
	const rect=(xd:number,yd:number,x1:number,y1:number,x2:number,y2:number,alpha=1)=>{
		const l=div(width*x1,xd),t=div(height*y1,yd),r=div(width*x2,xd),b=div(height*y2,yd);
		draw.fillRectangle(x+l,y+t,Math.max(r-l,1),Math.max(b-t,1),fg,alpha);
	};
	if(c===0x2580){rect(1,2,0,0,1,1);return;}
	if(c>=0x2581&&c<=0x2587){rect(1,8,0,0x2588-c,1,8);return;}
	if(c>=0x2588&&c<=0x258f){rect(8,1,0,0,0x2590-c,1);return;}
	if(c===0x2590){rect(2,1,1,0,2,1);return;}
	if(c>=0x2591&&c<=0x2593){draw.fillRectangle(x,y,width,height,fg,(c-0x2590)/4);return;}
	if(c===0x2594){rect(1,8,0,0,1,1);return;}
	if(c===0x2595){rect(8,1,7,0,8,1);return;}
	const quadrants=[4,8,1,13,9,7,11,2,6,14];
	if(c>=0x2596&&c<=0x259f){
		const q=quadrants[c-0x2596];
		// Merge full rows as the upstream rectangle calls do.
		for(let row=0;row<2;row++){
			const bits=(q>>(row*2))&3;
			if(bits===3)rect(2,2,0,row,2,row+1);
			else if(bits)rect(2,2,bits===2?1:0,row,bits===2?2:1,row+1);
		}return;
	}
	if(c>=0x1fb70&&c<=0x1fb75){const v=c-0x1fb70+1;rect(8,1,v,0,v+1,1);return;}
	if(c>=0x1fb76&&c<=0x1fb7b){const v=c-0x1fb76+1;rect(1,8,0,v,1,v+1);return;}
	if(c>=0x1fb7c&&c<=0x1fb7f){const v=c-0x1fb7c;const row=[7,0,0,7][v],col=v<2?0:7;rect(1,8,0,row,1,row+1);rect(8,1,col,0,col+1,1);return;}
	if(c===0x1fb80||c===0x1fb81){for(const row of c===0x1fb80?[0,7]:[0,2,4,7])rect(1,8,0,row,1,row+1);return;}
	if(c>=0x1fb82&&c<=0x1fb86){let v=c-0x1fb82+2;if(v>=4)v++;rect(1,8,0,0,1,v);return;}
	if(c>=0x1fb87&&c<=0x1fb8b){let v=c-0x1fb87+2;if(v>=4)v++;rect(8,1,8-v,0,8,1);return;}
	if(c>=0x1fb8c&&c<=0x1fb90){
		switch(c){case 0x1fb8c:rect(2,1,0,0,1,1,.5);break;case 0x1fb8d:rect(2,1,1,0,2,1,.5);break;case 0x1fb8e:rect(1,2,0,0,1,1,.5);break;case 0x1fb8f:rect(1,2,0,1,1,2,.5);break;case 0x1fb90:rect(1,1,0,0,1,1,.5);break;}return;
	}
	if(c===0x1fb91){rect(1,2,0,0,1,1);rect(1,2,0,1,1,2,.5);return;}
	if(c===0x1fb92){rect(1,2,0,1,1,2);rect(1,2,0,0,1,1,.5);return;}
	if(c===0x1fb93)return;
	if(c===0x1fb94){rect(2,1,1,0,2,1);rect(2,1,0,0,1,1,.5);return;}
	if(c===0x1fb97){rect(1,4,0,1,1,2);rect(1,4,0,3,1,4);return;}
	const ctx=draw.context,leftHalf=div(width,2),upperHalf=div(height,2);
	const light=Math.max(div(fontWidth,5),1),heavy=c>=0x2550&&c<=0x256c?3*light:light+2;
	if(c>=0x2500&&c<=0x257f&&boxDrawingBitmaps[c-0x2500]){
		let bitmap=boxDrawingBitmaps[c-0x2500];
		if(ctx.globalCompositeOperation!=='source-over')ctx.globalCompositeOperation='source-over';
		ctx.globalAlpha=1;
		ctx.fillStyle=draw.cssColor(fg);
		const lh=div(heavy,2),ll=div(light,2);
		const x0=0,x1=leftHalf-lh,x2=leftHalf-ll,x3=x2+light,x4=x1+heavy,x5=width;
		const y0=0,y1=upperHalf-lh,y2=upperHalf-ll,y3=y2+light,y4=y1+heavy,y5=height;
		const xb0=x0,xb1=x1,xb2=x2,xb3=x3,xb4=x4,xb5=x5;
		const yb0=y0,yb1=y1,yb2=y2,yb3=y3,yb4=y4,yb5=y5;
		const xb=[xb0,xb1,xb2,xb3,xb4,xb5],yb=[yb0,yb1,yb2,yb3,yb4,yb5];
		for(let yi=4;yi>=0&&bitmap;yi--){
			const rowBits=bitmap&31;bitmap>>=5;
			if(!rowBits)continue;
			const ry=y+yb[yi],rh=yb[yi+1]-yb[yi];
			for(let xi=4;xi>=0;xi--){
				if(rowBits&(1<<(4-xi)))ctx.fillRect(x+xb[xi],ry,xb[xi+1]-xb[xi],rh);
			}
		}
		return;
	}
	const xc=x+leftHalf,yc=y+upperHalf,xr=x+width,yb=y+height;
	ctx.save();ctx.fillStyle=ctx.strokeStyle=draw.cssColor(fg);ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;
	const line=(points:readonly number[])=>{ctx.beginPath();ctx.moveTo(points[0],points[1]);for(let i=2;i<points.length;i+=2)ctx.lineTo(points[i],points[i+1]);ctx.stroke();};
	const polygon=(xd:number,yd:number,coords:readonly number[],alpha=1)=>{
		ctx.globalAlpha=alpha;ctx.beginPath();ctx.moveTo(x+div(width*coords[0],xd),y+div(height*coords[1],yd));
		for(let i=2;i<coords.length&&coords[i]!==-1;i+=2)ctx.lineTo(x+div(width*coords[i],xd),y+div(height*coords[i+1],yd));
		ctx.fill();ctx.globalAlpha=1;
	};
	try {
		if(c===0x1fbaf){
			const l=x+leftHalf-div(light,2);ctx.fillRect(l,y+div(height,3),light,Math.max(div(height*2,3)-div(height,3),1));c=0x2500;
		}
		if(c>=0x2500&&c<=0x257f&&boxDrawingBitmaps[c-0x2500]){
			let bitmap=boxDrawingBitmaps[c-0x2500];
			const bounds=(half:number,total:number)=>[0,half-div(heavy,2),half-div(light,2),half-div(light,2)+light,half-div(heavy,2)+heavy,total];
			const xb=bounds(leftHalf,width),yb=bounds(upperHalf,height);
			for(let yi=4;yi>=0;yi--)for(let xi=4;xi>=0;xi--){
				if(bitmap&1)ctx.fillRect(x+xb[xi],y+yb[yi],xb[xi+1]-xb[xi],yb[yi+1]-yb[yi]);bitmap>>=1;
			}return;
		}
		if(c>=0x2504&&c<=0x250b||c>=0x254c&&c<=0x254f){
			const v=c-0x2500,size=v&2?height:width,segment=size/((v>>2)===1?8:(v>>2)===2?11:5);
			ctx.setLineDash([segment*2,segment]);ctx.lineWidth=v&1?heavy:light;ctx.lineCap='butt';
			const a=ctx.lineWidth&1?.5:0;
			line(v&2?[xc+a,y,xc+a,yb]:[x,yc+a,xr,yc+a]);return;
		}
		if(c>=0x256d&&c<=0x2570){
			const v=c-0x256d,a=light&1?.5:0,r=Math.max(div(fontWidth+2,3),heavy);
			ctx.lineWidth=light;ctx.lineCap='butt';
			line(v&2?[xc+a,y,xc+a,yc-r+2*a]:[xc+a,yb,xc+a,yc+r]);
			ctx.beginPath();ctx.arc(v===1||v===2?xc-r+2*a:xc+r,v&2?yc-r+2*a:yc+r,r-a,(v+2)*Math.PI/2,(v+3)*Math.PI/2);ctx.stroke();
			line(v===1||v===2?[xc-r+2*a,yc+a,x,yc+a]:[xc+r,yc+a,xr,yc+a]);return;
		}
		if(c>=0x2571&&c<=0x2573){
			const dx=div(light+1,2);ctx.beginPath();ctx.rect(x-dx,y,width+2*dx,height);ctx.clip();ctx.lineCap='square';ctx.lineWidth=light;
			if(c!==0x2571)line([x,y,xr,yb]);if(c!==0x2572)line([xr,y,x,yb]);return;
		}
		if(c>=0x25e2&&c<=0x25e5){polygon(1,1,[[0,1,1,0,1,1],[0,0,1,1,0,1],[0,0,1,0,0,1],[0,0,1,0,1,1]][c-0x25e2]);return;}
		if(c>=0x1fb00&&c<=0x1fb3b){
			let bits=c-0x1fb00+1;if(bits>=0x15)bits++;if(bits>=0x2a)bits++;
			for(let yi=0;yi<=2;yi++)for(let xi=0;xi<=1;xi++){if(bits&1)rect(2,3,xi,yi,xi+1,yi+1);bits>>=1;}return;
		}
		if(c>=0x1fb3c&&c<=0x1fb67){polygon(2,3,sextantPolygons[c-0x1fb3c]);return;}
		if(c>=0x1fb68&&c<=0x1fb6f){polygon(2,2,cornerPolygons[c-0x1fb68]);return;}
		if([0x1fb95,0x1fb96,0x1fb98,0x1fb99].includes(c)){
			// Cairo's repeating 4x4 A8 masks, aligned to the drawing origin.
			for(let yy=y;yy<yb;yy++)for(let xx=x;xx<xr;xx++){
				const mx=((xx%4)+4)%4,my=((yy%4)+4)%4;
				const hit=c===0x1fb95?(mx<2)===(my<2):c===0x1fb96?(mx<2)!==(my<2):c===0x1fb98?mx===my:mx===((2-my+4)%4);
				if(hit)ctx.fillRect(xx,yy,1,1);
			}return;
		}
		if(c>=0x1fb9a&&c<=0x1fb9f){
			const coords=[[0,0,1,0,0,1,1,1],[0,0,1,1,1,0,0,1],[0,0,1,0,0,1],[0,0,1,0,1,1],[0,1,1,0,1,1],[0,0,1,1,0,1]][c-0x1fb9a];polygon(1,1,coords,c>=0x1fb9c?.5:1);return;
		}
		if(c>=0x1fba0&&c<=0x1fbae){
			const m=[1,2,4,8,5,10,12,3,9,6,14,13,11,7,15][c-0x1fba0];
			const a=light&1?.5:0,d=light/2;ctx.lineWidth=light;ctx.lineCap='butt';
			if(m&1)line([x,yc+a,x+d,yc+a,xc+a,y+d,xc+a,y]);
			if(m&2)line([xr,yc+a,xr-d,yc+a,xc+a,y+d,xc+a,y]);
			if(m&4)line([x,yc+a,x+d,yc+a,xc+a,yb-d,xc+a,yb]);
			if(m&8)line([xr,yc+a,xr-d,yc+a,xc+a,yb-d,xc+a,yb]);return;
		}
		throw new Error('unported local graphic '+c.toString(16));
	} finally {ctx.restore();}
}
