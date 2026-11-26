const {test}=require('node:test');
const assert=require('node:assert/strict');
const {gtkShadowClipRadius,decorationShadowExtents,parseComputedShadows,windowShadowWidth,provisionalWindowGeometry,gtkWindowUpdateCsdSize,noWindowDecoration,gtkWindowRequisition}=require('../../../.parity/vgtk-tests/widgets/windowRequisition.js');
const {computeGtkWindowHints}=require('../../../.parity/vgtk-tests/widgets/windowGeometry.js');
const zero={top:0,right:0,bottom:0,left:0};
test('GTK decoration extents include transparent layers, ignore inset, and max resize margin',()=>{
 const shadows=parseComputedShadows('rgba(0, 0, 0, 0) 0px 3px 9px 1px, rgba(0, 0, 0, 0.18) 0px 0px 0px 1px, rgb(0, 0, 0) 0px 0px 100px 5px inset');
 assert.equal(gtkShadowClipRadius(9),25);
 assert.deepEqual(decorationShadowExtents(shadows),{top:23,right:26,bottom:29,left:26});
 assert.deepEqual(windowShadowWidth({top:1,right:2,bottom:3,left:4},{top:4,right:3,bottom:2,left:1},{top:40,right:10,bottom:30,left:10},shadows),{top:45,right:31,bottom:35,left:31});
 assert.deepEqual(windowShadowWidth(zero,zero,{top:40,right:40,bottom:40,left:40},[],true),zero);
});
test('frozen terminal pre-map requisitions produce geometry hints and requested content size',()=>{
 // Ref-aefc3ef original terminal-screen.c diagnostic: current grid
 // 27x2; VTE 272x40; vbox natural 291x71. GTK Adwaita CSS decoration
 // 0 3px 9px 1px, margin 10; default header min-height 28 + 8 + 1.
 const shadow=windowShadowWidth(zero,zero,{top:10,right:10,bottom:10,left:10},parseComputedShadows('0px 3px 9px 1px rgba(0, 0, 0, 0.5), 0px 0px 0px 1px rgba(0, 0, 0, 0.23)'));
 const titleHeight=28+2*4+1;
 const decoration={shadow,title:{minimum:{width:100,height:titleHeight},natural:{width:180,height:titleHeight}}};
 const content={minimum:{width:100,height:52},natural:{width:291,height:71}};
 const provisional=provisionalWindowGeometry(content,decoration);
 assert.deepEqual(provisional.csd,{width:52,height:89});
 assert.deepEqual(provisional.windowAllocation,{width:343,height:160});
 assert.deepEqual(provisional.contentAllocation,{width:291,height:71});
 // Same generic provisional allocation consumed by the unmodified
 // terminal_screen_set_window_geometry_hints calculation.
 const grid={columns:27,rows:2},cell={width:10,height:19};
 const baseWidth=provisional.contentRequisition.width-cell.width*grid.columns+provisional.windowAllocation.width-provisional.contentAllocation.width;
 const baseHeight=provisional.contentRequisition.height-cell.height*grid.rows+provisional.windowAllocation.height-provisional.contentAllocation.height;
 const hints={baseWidth,baseHeight,widthInc:cell.width,heightInc:cell.height,minWidth:baseWidth+4*cell.width,minHeight:baseHeight+cell.height};
 assert.deepEqual(hints,{baseWidth:73,baseHeight:122,widthInc:10,heightInc:19,minWidth:113,minHeight:141});
 const terminal={width:272,height:40},padding={width:2,height:2};
 const request={width:Math.max(0,provisional.contentRequisition.width-terminal.width)+padding.width+80*cell.width,height:Math.max(0,provisional.contentRequisition.height-terminal.height)+padding.height+24*cell.height};
 assert.deepEqual(request,{width:821,height:489});
 // GTK default-size stores content coordinates; internal GDK allocation
 // includes the CSD, unlike the native host's content-only WM request.
 assert.deepEqual(gtkWindowUpdateCsdSize(request,decoration),{width:873,height:578});
 assert.deepEqual(gtkWindowUpdateCsdSize(gtkWindowUpdateCsdSize(request,decoration),decoration,false),request);
 assert.deepEqual(provisionalWindowGeometry(content,decoration,0,request).contentAllocation,request);
 const constrain=(n,base,inc)=>base+Math.trunc((n-base)/inc)*inc;
 assert.deepEqual({width:constrain(request.width,baseWidth,10),height:constrain(request.height,baseHeight,19)},{width:813,height:483});
 // compute_hints never adds CSD to an already supplied base.
 assert.deepEqual(computeGtkWindowHints(hints,{width:152,height:141}),{...hints,minWidth:152});
});
test('GTK title and content widths share space, height stacks; undecorated and partial defaults',()=>{
 const content={minimum:{width:15,height:20},natural:{width:30,height:40}};
 const decoration={shadow:{top:1,right:2,bottom:3,left:4},title:{minimum:{width:80,height:10},natural:{width:90,height:12}}};
 assert.deepEqual(gtkWindowRequisition(content,decoration,3),{minimum:{width:86,height:40},natural:{width:96,height:62}});
 const p=provisionalWindowGeometry(content,noWindowDecoration(),3,{width:100,height:-1});
 assert.deepEqual(p.windowAllocation,{width:100,height:46});
 assert.deepEqual(p.contentAllocation,{width:94,height:40});
 assert.deepEqual(gtkWindowUpdateCsdSize({width:-1,height:100},decoration),{width:-1,height:116});
 assert.deepEqual(provisionalWindowGeometry(content,noWindowDecoration(),0,{width:-1,height:-1},{width:20,height:25}).windowAllocation,{width:20,height:25});
});
