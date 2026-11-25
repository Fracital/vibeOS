const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buttonBoxChildRequisition}=require('../../../.parity/vgtk-tests/widgets/buttonBox.js');
test('GTK child requisition uses min size, internal padding and 1.5 average grouping',()=>{
	const style={minWidth:85,minHeight:27,padX:4,padY:0};
	const children=[{width:40,height:22},{width:60,height:25},{width:180,height:26}];
	assert.deepEqual(buttonBoxChildRequisition(children,style),[{width:85,height:27},{width:85,height:27},{width:188,height:27}]);
	assert.deepEqual(buttonBoxChildRequisition(children,style,true),[{width:188,height:27},{width:188,height:27},{width:188,height:27}]);
});
