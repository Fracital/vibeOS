// The page's virtual file system calls the manager makes (Show in File Manager, Create Shortcut
// on Desktop), on the host file system under ~/.local/share/vibebox/native (vbui/host.rs).
import { host } from './vn';

export async function mkdir(path: string, opts?: { recursive?: boolean }): Promise<void> {
	const r = host<{ ok: boolean; error?: string }>('fs.mkdir', { path, recursive: Boolean(opts?.recursive) });
	if (!r?.ok) throw new Error(r?.error ?? `mkdir ${path} failed`);
}

export async function writeFile(path: string, data: string): Promise<void> {
	const r = host<{ ok: boolean; error?: string }>('fs.writeFile', { path, data });
	if (!r?.ok) throw new Error(r?.error ?? `writeFile ${path} failed`);
}
