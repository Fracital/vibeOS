// Shared GNU C-locale CLI boundary. No host filesystem or process access.
export interface CommandResult { stdout: string; stderr: string; status: number }

export function version(name: string, author: string): string {
	return `${name} (GNU coreutils) 9.7\nPackaged by Debian (9.7-3)\nCopyright (C) 2025 Free Software Foundation, Inc.\nLicense GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.\nThis is free software: you are free to change and redistribute it.\nThere is NO WARRANTY, to the extent permitted by law.\n\nWritten by ${author}.\n`;
}

export function ancillary(name: string): string {
	return `      --help        display this help and exit\n      --version     output version information and exit\n\nGNU coreutils online help: <https://www.gnu.org/software/coreutils/>\nReport any translation bugs to <https://translationproject.org/team/>\nFull documentation <https://www.gnu.org/software/coreutils/${name}>\nor available locally via: info '(coreutils) ${name} invocation'\n`;
}

export function quote(value: string): string {
	if (value && /^[a-zA-Z0-9_./:+,=@%~-]+$/.test(value)) return value;
	if (!value.includes("'") && !/[\x00-\x1f\x7f]/.test(value)) return "'" + value + "'";
	if (!value.includes('"') && !/[\x00-\x1f\x7f$`\\]/.test(value)) return '"' + value + '"';
	return "'" + value.replace(/'/g, "'\\''") + "'";
}

export const reasons: Record<string, string> = {
	ENOENT: 'No such file or directory', ENOTDIR: 'Not a directory', EACCES: 'Permission denied',
	EPERM: 'Operation not permitted', ELOOP: 'Too many levels of symbolic links', EINVAL: 'Invalid argument',
	ENAMETOOLONG: 'File name too long', EIO: 'Input/output error', EOVERFLOW: 'Value too large for defined data type',
};
