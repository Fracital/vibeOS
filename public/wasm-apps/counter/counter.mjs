// This module is executed inside the sandboxed WASM application document.
// It has no direct access to the parent vibeOS desktop.
export async function mount(api) {
	const form = document.createElement('form');
	form.style.cssText = 'display:flex;flex-direction:column;gap:14px;max-width:400px;padding:22px;';
	const title = document.createElement('h2');
	title.textContent = 'Standalone WebAssembly';
	title.style.margin = '0';
	const subtitle = document.createElement('p');
	subtitle.textContent = 'The C calculation runs in WebAssembly. This app has its own JavaScript module and an isolated UI.';
	subtitle.style.margin = '0';
	const first = document.createElement('input');
	const second = document.createElement('input');
	for(const field of [first, second]){
		field.type = 'number';
		field.step = '1';
		field.min = '-1000000';
		field.max = '1000000';
		field.style.cssText = 'width:100%;box-sizing:border-box;padding:9px;border:1px solid #999;border-radius:3px;';
		field.required = true;
	}
	first.value = '21';
	second.value = '21';
	const options = document.createElement('select');
	options.style.cssText = 'padding:8px;border:1px solid #999;border-radius:3px;';
	for(const [value, label] of [['vibeos_add', 'Add'], ['vibeos_multiply', 'Multiply']]){
		const option = document.createElement('option');
		option.value = value;
		option.textContent = label;
		options.append(option);
	}
	const output = document.createElement('output');
	output.style.cssText = 'padding:12px;background:#dcecf9;border:1px solid #9bb9d3;font-size:22px;';
	output.dataset.result = 'true';
	const calculate = () => {
		const a = Number(first.value);
		const b = Number(second.value);
		if(!Number.isInteger(a) || !Number.isInteger(b) || Math.abs(a) > 1000000 || Math.abs(b) > 1000000){
			output.textContent = 'Use integers between -1,000,000 and 1,000,000';
			return;
		}
		const wasm = api.exports;
		const operation = wasm?.[options.value];
		if(typeof operation !== 'function')throw Error('WebAssembly export is unavailable');
		output.textContent = String(operation(a, b));
		api.sendMessage('status', 'WebAssembly result: ' + output.textContent);
	};
	form.addEventListener('submit', event => {event.preventDefault();calculate();});
	const submit = document.createElement('button');
	submit.type = 'submit';
	submit.textContent = 'Run WebAssembly';
	submit.style.cssText = 'padding:9px;background:#dcecf9;border:1px solid #9bb9d3;cursor:pointer;';
	const description = document.createElement('small');
	description.textContent = 'An isolated package installed using its manifest and binary asset broker.';
	description.style.color = '#606060';
	if(api.assetUrl('notes.txt')){
		const response = await fetch(api.assetUrl('notes.txt'));
		const note = (await response.text()).trim();
		if(note)description.textContent = note;
	}
	form.append(title, subtitle, first, second, options, submit, output, description);
	api.root.replaceChildren(form);
	api.sendMessage('status', 'C functions loaded from WebAssembly');
	calculate();
	api.log('WebAssembly multiply(6,7) = ' + api.exports.vibeos_multiply(6, 7));
	api.log('Asset loaded: ' + description.textContent);
	return () => form.remove();
}
