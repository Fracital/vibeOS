// Kernel-level cryptsetup CLI backed by LiveEncryptedFs (gocryptfs v2).
// Ready for registration at /bin/cryptsetup in src/dom/kernel.ts.
import {
	GOCRYPTFS_BLOCK_PLAINTEXT_SIZE,
	decryptFileBytes,
	encryptFileBytes,
	formatRecoveryKeyTxt,
	importContentKey,
	randomBytes,
} from './format';
import type { LiveEncryptedFs } from './liveEncryptor';

export interface CryptsetupContext {
	vault: LiveEncryptedFs;
	stdin?: string;
	writeStdout?: (chunk: string) => void;
	writeStderr?: (chunk: string) => void;
}

export interface CryptsetupResult {
	stdout: string;
	stderr: string;
	exitCode: number;
}

const HELP_TEXT = `Usage: cryptsetup [OPTION...] <action> <action-specific>

Actions:
  status <name>                          Show status for mapping (default: vibeos_crypt)
  luksFormat <device>                    Initialize encrypted volume and generate recovery key
  open | luksOpen <device> <name>        Unlock volume with passphrase or 48-digit recovery key
  close | luksClose <name>               Lock active volume and zeroize keys
  reencrypt <device> [--encrypt|--decrypt] [--wait]
                                         Run online background encryption or decryption
  luksDump <device>                      Display gocryptfs v2 / LUKS header and keyslot metadata
  luksChangeKey <device>                 Re-wrap passphrase keyslot with a new passphrase
  benchmark                              Measure WebCrypto AES-256-GCM encryption throughput

Options:
  --passphrase <secret>                  Supply passphrase non-interactively (or via stdin)
  --new-passphrase <secret>              New passphrase for luksChangeKey
  --recovery-key <48-digit-key>          Supply BitLocker-style 48-digit recovery key
  --scrypt-n <power-of-2>                Override scrypt N parameter for luksFormat
  --encrypt                              Encrypt volume online (default for reencrypt)
  --decrypt                              Decrypt volume online back to plaintext
  --wait                                 Wait for online reencrypt job to complete
  -h, --help                             Show this help message
`;

interface ParsedArgs {
	positionals: string[];
	flags: Map<string, string | boolean>;
}

const parseArgv = (argv: string[]): ParsedArgs => {
	const positionals: string[] = [];
	const flags = new Map<string, string | boolean>();
	const valueFlags = new Set([
		'--passphrase',
		'--new-passphrase',
		'--recovery-key',
		'--scrypt-n',
		'-d',
		'--key-file',
	]);
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--') {
			positionals.push(...argv.slice(i + 1));
			break;
		}
		if (arg.startsWith('--') && arg.includes('=')) {
			const eq = arg.indexOf('=');
			flags.set(arg.slice(0, eq), arg.slice(eq + 1));
			continue;
		}
		if (valueFlags.has(arg) && i + 1 < argv.length) {
			flags.set(arg, argv[++i]);
			continue;
		}
		if (arg.startsWith('-')) {
			flags.set(arg, true);
			continue;
		}
		positionals.push(arg);
	}
	return { positionals, flags };
};

const getStringFlag = (flags: Map<string, string | boolean>, name: string): string | null => {
	const value = flags.get(name);
	return typeof value === 'string' ? value : null;
};

const readStdinLine = (stdin?: string): string => {
	if (!stdin) return '';
	const line = stdin.split(/\r?\n/)[0] ?? '';
	return line.trim();
};

export const runCryptsetupCommand = async (
	argv: string[],
	ctx: CryptsetupContext
): Promise<CryptsetupResult> => {
	let stdout = '';
	let stderr = '';
	const out = (text: string): void => {
		stdout += text;
		ctx.writeStdout?.(text);
	};
	const err = (text: string): void => {
		stderr += text;
		ctx.writeStderr?.(text);
	};

	const { positionals, flags } = parseArgv(argv);
	const action = positionals[0];

	if (!action || action === 'help' || flags.has('-h') || flags.has('--help')) {
		out(HELP_TEXT);
		return { stdout, stderr, exitCode: 0 };
	}

	const vault = ctx.vault;

	try {
		if (action === 'status') {
			const name = positionals[1] ?? 'vibeos_crypt';
			const st = vault.getStatus();
			const active = st.initialized && !st.locked;
			out(`/dev/mapper/${name} is ${active ? 'active' : 'inactive'}.\n`);
			out(`  type:        GOCRYPTFS2 / LUKS-COMPAT\n`);
			out(`  cipher:      aes-256-gcm (content) + aes-256-eme (names)\n`);
			out(`  keysize:     256 bits\n`);
			out(`  blocksize:   ${GOCRYPTFS_BLOCK_PLAINTEXT_SIZE} bytes\n`);
			out(`  target mode: ${st.targetMode}\n`);
			out(`  migration:   ${st.state} (${st.filesDone}/${st.filesTotal} files, ${st.bytesDone}/${st.bytesTotal} bytes, ${st.throughputMBs} MiB/s)\n`);
			out(`  workers:     ${vault.pool.workerCount > 0 ? vault.pool.workerCount + ' Web Workers' : 'main-thread WebCrypto'}\n`);
			return { stdout, stderr, exitCode: active ? 0 : 4 };
		}

		if (action === 'luksFormat') {
			const pass = getStringFlag(flags, '--passphrase') ?? readStdinLine(ctx.stdin);
			if (!pass) {
				err('cryptsetup: luksFormat requires --passphrase <secret> or passphrase on stdin\n');
				return { stdout, stderr, exitCode: 1 };
			}
			const scryptNStr = getStringFlag(flags, '--scrypt-n');
			const scryptN = scryptNStr ? Number(scryptNStr) : undefined;
			const { recoveryKey, recoveryKeyId } = await vault.initVault(pass, scryptN ? { scryptN } : {});
			out('Volume initialized with gocryptfs v2 (AES-256-GCM + AES-256-EME).\n');
			out(`Recovery Key ID: ${recoveryKeyId}\n`);
			out(`Recovery Key:    ${recoveryKey}\n`);
			out('\n' + formatRecoveryKeyTxt(recoveryKey, recoveryKeyId));
			return { stdout, stderr, exitCode: 0 };
		}

		if (action === 'open' || action === 'luksOpen') {
			const secret =
				getStringFlag(flags, '--recovery-key') ??
				getStringFlag(flags, '--passphrase') ??
				readStdinLine(ctx.stdin);
			if (!secret) {
				err('cryptsetup: open requires --passphrase, --recovery-key, or secret on stdin\n');
				return { stdout, stderr, exitCode: 1 };
			}
			const { method } = await vault.unlock(secret);
			const mapping = positionals[2] ?? positionals[1] ?? 'vibeos_crypt';
			out(`Unlocked /dev/mapper/${mapping} via ${method} keyslot.\n`);
			return { stdout, stderr, exitCode: 0 };
		}

		if (action === 'close' || action === 'luksClose') {
			const mapping = positionals[1] ?? 'vibeos_crypt';
			vault.lock();
			out(`Closed /dev/mapper/${mapping} and cleared keys from memory.\n`);
			return { stdout, stderr, exitCode: 0 };
		}

		if (action === 'reencrypt') {
			const decrypt = flags.has('--decrypt');
			const wait = flags.has('--wait');
			const job = decrypt ? vault.startDecryptAll() : vault.startEncryptAll();
			if (wait) {
				await job;
				const st = vault.getStatus();
				out(
					`${decrypt ? 'Decryption' : 'Encryption'} complete: ${st.filesDone} files (${st.bytesDone} bytes) at ${st.throughputMBs} MiB/s.\n`
				);
			} else {
				void job;
				out(`Started online background ${decrypt ? 'decryption' : 'encryption'} job.\n`);
			}
			return { stdout, stderr, exitCode: 0 };
		}

		if (action === 'luksDump') {
			const conf = await vault.getConf();
			if (!conf) {
				err('cryptsetup: Device is not a valid gocryptfs/LUKS volume.\n');
				return { stdout, stderr, exitCode: 1 };
			}
			out(`LUKS / gocryptfs Header Information\n`);
			out(`Version:        ${conf.Version}\n`);
			out(`Creator:        ${conf.Creator}\n`);
			out(`FeatureFlags:   ${conf.FeatureFlags.join(', ')}\n`);
			out(`Keyslot 0:      ENABLED (passphrase)\n`);
			out(`  KDF:          scrypt (N=${conf.ScryptObject.N}, R=${conf.ScryptObject.R}, P=${conf.ScryptObject.P})\n`);
			out(`  Salt:         ${conf.ScryptObject.Salt}\n`);
			if (conf.RecoveryEncryptedKey && conf.RecoveryScryptObject) {
				out(`Keyslot 1:      ENABLED (48-digit BitLocker-style recovery key)\n`);
				out(`  Key ID:       ${conf.RecoveryKeyId ?? 'unknown'}\n`);
				out(
					`  KDF:          scrypt (N=${conf.RecoveryScryptObject.N}, R=${conf.RecoveryScryptObject.R}, P=${conf.RecoveryScryptObject.P})\n`
				);
			} else {
				out(`Keyslot 1:      DISABLED\n`);
			}
			return { stdout, stderr, exitCode: 0 };
		}

		if (action === 'luksChangeKey') {
			const current =
				getStringFlag(flags, '--passphrase') ??
				getStringFlag(flags, '--recovery-key') ??
				readStdinLine(ctx.stdin);
			const next = getStringFlag(flags, '--new-passphrase');
			if (!current || !next) {
				err('cryptsetup: luksChangeKey requires --passphrase (or --recovery-key) and --new-passphrase\n');
				return { stdout, stderr, exitCode: 1 };
			}
			await vault.changePassphrase(current, next);
			out('Keyslot 0 passphrase updated.\n');
			return { stdout, stderr, exitCode: 0 };
		}

		if (action === 'benchmark') {
			const sampleBytes = 1024 * 1024; // 1 MiB
			const payload = randomBytes(sampleBytes);
			const key = await importContentKey(randomBytes(32));

			const t0 = performance.now();
			const ct = await encryptFileBytes(key, payload);
			const t1 = performance.now();
			await decryptFileBytes(key, ct);
			const t2 = performance.now();

			const encMBs = (1 / Math.max(0.0001, (t1 - t0) / 1000)).toFixed(1);
			const decMBs = (1 / Math.max(0.0001, (t2 - t1) / 1000)).toFixed(1);
			out('# Tests are approximate using 1 MiB buffer in WebCrypto.\n');
			out('# Algorithm     Key   Encryption   Decryption\n');
			out(`aes-256-gcm    256b  ${encMBs.padStart(7)} MiB/s  ${decMBs.padStart(7)} MiB/s\n`);
			return { stdout, stderr, exitCode: 0 };
		}

		err(`cryptsetup: unknown action '${action}'. Run 'cryptsetup --help' for usage.\n`);
		return { stdout, stderr, exitCode: 1 };
	} catch (error) {
		err(`cryptsetup: ${error instanceof Error ? error.message : String(error)}\n`);
		return { stdout, stderr, exitCode: 1 };
	}
};
