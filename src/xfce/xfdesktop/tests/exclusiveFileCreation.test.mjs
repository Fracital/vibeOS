// Run from the integrated tree after the model compilation.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createFileFromTemplate,createFolder,FileOperationError} from '../../../../.parity/xfdesktop-exclusive-tests/xfce/xfdesktop/file-utils.js';
import {GuestFileSystem} from '../../../../.parity/xfdesktop-exclusive-tests/vgtk/platform/guestFs.js';
test('file creation uses real kernel exclusive operations and preserves an existing destination', async () => {
	const { KernelFs } = await import(process.cwd() + '/wasm/xfce/session-wasm/www/kernel-fs.mjs');
	const kernel = new KernelFs({quota:64});
	await kernel.start();
	const fs = new GuestFileSystem(async (op,path,data) => kernel.page(op,path,data));
	await fs.createExclusive('/tmp/source',Uint8Array.of(1,2,3));
	await fs.createExclusive('/tmp/dest',Uint8Array.of(9));
	await assert.rejects(createFileFromTemplate(fs,'/tmp/dest','/tmp/source'),FileOperationError);
	await assert.rejects(createFileFromTemplate(fs,'/tmp/dest'),FileOperationError);
	assert.deepEqual(kernel.page('read','/tmp/dest'),Uint8Array.of(9));
	await createFileFromTemplate(fs,'/tmp/copied','/tmp/source');
	assert.deepEqual(kernel.page('read','/tmp/copied'),Uint8Array.of(1,2,3));
	await createFolder(fs,'/tmp/dir');
	await assert.rejects(createFolder(fs,'/tmp/dir'),FileOperationError);
	const results=await Promise.allSettled([createFileFromTemplate(fs,'/tmp/race'),createFileFromTemplate(fs,'/tmp/race')]);
	assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
});

