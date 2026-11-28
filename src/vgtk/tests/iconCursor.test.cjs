const {test}=require('node:test');
const assert=require('node:assert/strict');
const c=require('../../../.parity/vgtk-tests/widgets/iconCursor.js');
const {layoutIcons}=require('../../../.parity/vgtk-tests/widgets/iconLayout.js');
// Three columns of 40x30 items at x 10/60/110, rows at y 10/50; a pixbuf cell
// on top (0..16) and a text cell below (18..30), two pixels of cell spacing.
const item=(row,col)=>({x:10+col*50,y:10+row*40,width:40,height:30,row,col,cells:[{x:0,y:0,width:40,height:16},{x:0,y:18,width:40,height:12}]});
const grid=[item(0,0),item(0,1),item(0,2),item(1,0),item(1,1)];

test('get_path_at_pos needs a renderer; get_item_at_coords pads by half the spacing',()=>{
	assert.deepEqual(c.iconItemAtCoords(grid,15,12,6,10,true),{index:0,cell:0});
	assert.deepEqual(c.iconItemAtCoords(grid,15,30,6,10,true),{index:0,cell:1});
	// the two-pixel gap between the renderers hits the item but no cell
	assert.equal(c.iconItemAtCoords(grid,15,27,6,10,true),undefined);
	assert.deepEqual(c.iconItemAtCoords(grid,15,27,6,10,false),{index:0,cell:undefined});
	// column_spacing/2 = 2 extends item 0 to x 52 and item 1 from x 58
	assert.deepEqual(c.iconItemAtCoords(grid,52,12,6,4,false),{index:0,cell:undefined});
	assert.deepEqual(c.iconItemAtCoords(grid,58,12,6,4,false),{index:1,cell:undefined});
	assert.equal(c.iconItemAtCoords(grid,55,12,6,4,false),undefined);
	// gint division: spacing 7 extends by 3
	assert.equal(c.iconItemAtCoords(grid,10,6,7,0,false),undefined);
	assert.deepEqual(c.iconItemAtCoords(grid,10,7,7,0,false),{index:0,cell:undefined});
	// item bounds are inclusive, renderer bounds half open
	assert.deepEqual(c.iconItemAtCoords(grid,50,40,0,0,false),{index:0,cell:undefined});
	assert.equal(c.iconItemAtCoords(grid,200,200,6,10,false),undefined);
});

test('the first spacing-extended item wins even when only_in_cell rejects it',()=>{
	const overlap=[{x:0,y:0,width:10,height:10,row:0,col:0,cells:[{x:0,y:0,width:4,height:10}]},{x:12,y:0,width:10,height:10,row:0,col:1,cells:[{x:0,y:0,width:10,height:10}]}];
	assert.equal(c.iconItemAtCoords(overlap,13,5,0,6,true),undefined);
	assert.deepEqual(c.iconItemAtCoords(overlap,14,5,0,6,true),{index:1,cell:0});
});

test('find_item matches exact row and column offsets',()=>{
	assert.equal(c.iconFindItem(grid,0,1,0),3);
	assert.equal(c.iconFindItem(grid,2,1,0),undefined);
	assert.equal(c.iconFindItem(grid,4,0,1),undefined);
	assert.equal(c.iconFindItem(grid,4,0,-1),3);
});

test('find_item_page_up_down walks one column up to a page away',()=>{
	const column=Array.from({length:6},(_,i)=>({x:0,y:i*20,width:10,height:18,row:i,col:0,cells:[]}));
	assert.equal(c.iconFindItemPageUpDown(column,0,1,50),2);
	assert.equal(c.iconFindItemPageUpDown(column,5,-1,50),3);
	assert.equal(c.iconFindItemPageUpDown(column,5,1,50),5);
	assert.equal(c.iconFindItemPageUpDown(column,0,1,0),0);
	assert.equal(c.iconFindItemPageUpDown(grid,1,1,100),4);
});

test('select_all_between selects the anchor to cursor rectangle',()=>{
	assert.deepEqual(c.iconItemsBetween(grid,0,4),[0,1,3,4]);
	assert.deepEqual(c.iconItemsBetween(grid,2,3),[0,1,2,3,4]);
	assert.deepEqual(c.iconItemsBetween(grid,1,1),[1]);
});

test('move-cursor picks the adjacent item, the ends, or reports keynav failure',()=>{
	assert.deepEqual(c.iconCursorTarget(grid,undefined,'display-lines',1,0),{item:0,bell:false});
	assert.deepEqual(c.iconCursorTarget(grid,undefined,'visual-positions',-1,0),{item:4,bell:false});
	assert.deepEqual(c.iconCursorTarget(grid,1,'display-lines',1,0),{item:4,bell:false});
	assert.deepEqual(c.iconCursorTarget(grid,2,'display-lines',1,0),{bell:false,keynavFailed:'down'});
	assert.deepEqual(c.iconCursorTarget(grid,0,'visual-positions',-1,0),{bell:false,keynavFailed:'left'});
	assert.deepEqual(c.iconCursorTarget(grid,0,'logical-positions',1,0),{item:1,bell:false});
	assert.deepEqual(c.iconCursorTarget(grid,3,'buffer-ends',-1,0),{item:0,bell:false});
	assert.deepEqual(c.iconCursorTarget(grid,4,'buffer-ends',1,0),{item:4,bell:true});
	assert.deepEqual(c.iconCursorTarget(grid,0,'pages',1,1000),{item:3,bell:false});
	assert.deepEqual(c.iconCursorTarget(grid,3,'pages',1,1000),{item:3,bell:true});
	assert.deepEqual(c.iconCursorTarget([],undefined,'display-lines',1,0),{bell:false,keynavFailed:'down'});
	assert.deepEqual(c.iconCursorTarget([],undefined,'buffer-ends',1,0),{item:undefined,bell:true});
});

test('move-cursor follows RTL columns from the layout',()=>{
	const cell=(width,height)=>({width,height,xpad:0,ypad:0,xalign:0.5,yalign:0.5});
	const o={width:104,height:64,itemWidth:40,columns:-1,margin:0,focus:1,spacing:0,rowSpacing:0,columnSpacing:6,horizontal:false,columnMajor:false,rtl:true};
	const layout=layoutIcons([{cells:[cell(20,10)]},{cells:[cell(20,10)]}],o);
	// item 1 is drawn to the left of item 0 and is the visually-right neighbour of nothing
	assert.ok(layout.items[1].x<layout.items[0].x);
	assert.deepEqual(c.iconCursorTarget(layout.items,0,'visual-positions',-1,0),{item:1,bell:false});
});

test('move bindings: arrows, Home/End, Page keys with any Ctrl/Shift; Ctrl+p/n',()=>{
	assert.deepEqual(c.iconMoveBinding('ArrowUp',false,false,false,false),{step:'display-lines',count:-1});
	assert.deepEqual(c.iconMoveBinding('ArrowDown',true,true,false,false),{step:'display-lines',count:1});
	assert.deepEqual(c.iconMoveBinding('End',false,true,false,false),{step:'buffer-ends',count:1});
	assert.deepEqual(c.iconMoveBinding('PageUp',true,false,false,false),{step:'pages',count:-1});
	assert.deepEqual(c.iconMoveBinding('ArrowLeft',false,false,false,false),{step:'visual-positions',count:-1});
	assert.deepEqual(c.iconMoveBinding('p',true,false,false,false),{step:'display-lines',count:-1});
	assert.deepEqual(c.iconMoveBinding('n',true,false,false,false),{step:'display-lines',count:1});
	assert.equal(c.iconMoveBinding('p',false,false,false,false),undefined);
	assert.equal(c.iconMoveBinding('ArrowUp',false,false,true,false),undefined);
	assert.equal(c.iconMoveBinding('Tab',false,false,false,false),undefined);
});
