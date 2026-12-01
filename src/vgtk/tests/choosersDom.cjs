// treeViewDom.cjs plus the HTMLSelectElement and HTMLOptionElement parts
// GtkComboBoxText uses (options, selectedIndex, selectedOptions, option
// value/text/index/disabled), for the chooser and combo box tests.
'use strict';
const {installDom}=require('./treeViewDom.cjs');
function installChoosersDom(){
	const document=installDom();
	const Base=globalThis.HTMLElement;
	class HTMLOptionElement extends Base{
		constructor(doc,tag){super(doc,tag);this.disabled=false;}
		get value(){return this.getAttribute('value')??this.textContent;}
		set value(v){this.setAttribute('value',String(v));}
		get text(){return this.textContent;}
		get index(){return this.parentNode?this.parentNode.options.indexOf(this):0;}
		get selected(){return Boolean(this.parentNode)&&this.parentNode.selectedIndex===this.index;}
	}
	class HTMLSelectElement extends Base{
		constructor(doc,tag){super(doc,tag);this.current=-1;}
		get options(){return this.children.filter(c=>c instanceof HTMLOptionElement);}
		get selectedIndex(){return this.current<this.options.length?this.current:-1;}
		set selectedIndex(i){i=Number(i);this.current=Number.isInteger(i)&&i>=0&&i<this.options.length?i:-1;}
		get selectedOptions(){const o=this.options[this.selectedIndex];return o?[o]:[];}
	}
	const create=document.createElement.bind(document);
	document.createElement=tag=>{
		const name=String(tag).toLowerCase();
		if(name==='select')return new HTMLSelectElement(document,'select');
		if(name==='option')return new HTMLOptionElement(document,'option');
		return create(tag);
	};
	Object.assign(globalThis,{HTMLSelectElement,HTMLOptionElement});
	return document;
}
module.exports={installChoosersDom};
