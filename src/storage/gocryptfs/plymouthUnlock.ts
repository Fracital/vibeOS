// Plymouth-style LUKS cryptsetup boot unlock overlay.
// Only mounts in the DOM when the gocryptfs vault is encrypted and locked,
// adding zero overhead or visual flicker to unencrypted boots.
import { isValidRecoveryKey, normalizeRecoveryKey } from './format';
import type { LiveEncryptedFs } from './liveEncryptor';

export interface PlymouthUnlockOptions {
	deviceLabel?: string;
	mountPoint?: string;
	container?: HTMLElement;
}

const STYLE_ID = 'vibeos-plymouth-luks-style';

const ensureStyles = (): void => {
	if (document.getElementById(STYLE_ID)) return;
	const style = document.createElement('style');
	style.id = STYLE_ID;
	style.textContent = `
.vibeos-plymouth-overlay {
	position: fixed;
	inset: 0;
	z-index: 2147483640;
	background: radial-gradient(circle at 50% 35%, #161b26 0%, #0b0d12 75%);
	color: #e6edf3;
	font-family: 'Open Sans', system-ui, -apple-system, sans-serif;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	padding: 24px;
	transition: opacity 220ms ease;
}
.vibeos-plymouth-overlay.is-closing {
	opacity: 0;
	pointer-events: none;
}
.vibeos-plymouth-card {
	width: 100%;
	max-width: 440px;
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 16px;
}
.vibeos-plymouth-emblem {
	width: 56px;
	height: 56px;
	border-radius: 14px;
	background: rgba(255, 255, 255, 0.05);
	border: 1px solid rgba(255, 255, 255, 0.12);
	display: flex;
	align-items: center;
	justify-content: center;
	color: #8ab4f8;
}
.vibeos-plymouth-prompt {
	font-family: 'Roboto Mono', 'Inconsolata', monospace;
	font-size: 13px;
	line-height: 1.5;
	text-align: center;
	color: #c9d1d9;
	margin: 0;
}
.vibeos-plymouth-form {
	width: 100%;
	display: flex;
	flex-direction: column;
	gap: 10px;
}
.vibeos-plymouth-input-row {
	display: flex;
	gap: 8px;
}
.vibeos-plymouth-input {
	flex: 1;
	height: 38px;
	padding: 0 12px;
	border-radius: 6px;
	border: 1px solid rgba(255, 255, 255, 0.18);
	background: rgba(0, 0, 0, 0.45);
	color: #f0f6fc;
	font-family: 'Roboto Mono', 'Inconsolata', monospace;
	font-size: 14px;
	outline: none;
}
.vibeos-plymouth-input:focus {
	border-color: #58a6ff;
	box-shadow: 0 0 0 2px rgba(88, 166, 255, 0.25);
}
.vibeos-plymouth-submit {
	height: 38px;
	padding: 0 16px;
	border-radius: 6px;
	border: 1px solid rgba(88, 166, 255, 0.45);
	background: #1f6feb;
	color: #ffffff;
	font-size: 13px;
	font-weight: 600;
	cursor: pointer;
}
.vibeos-plymouth-submit:disabled {
	opacity: 0.55;
	cursor: wait;
}
.vibeos-plymouth-error {
	min-height: 18px;
	font-size: 12px;
	color: #ff7b72;
	text-align: center;
	margin: 0;
}
.vibeos-plymouth-toggle {
	background: transparent;
	border: none;
	color: #8b949e;
	font-size: 12px;
	cursor: pointer;
	text-decoration: underline;
	padding: 4px;
}
.vibeos-plymouth-toggle:hover {
	color: #c9d1d9;
}
@keyframes vibeos-plymouth-shake {
	0%, 100% { transform: translateX(0); }
	20%, 60% { transform: translateX(-7px); }
	40%, 80% { transform: translateX(7px); }
}
.vibeos-plymouth-shake {
	animation: vibeos-plymouth-shake 280ms ease;
}
`;
	document.head.appendChild(style);
};

export const maybeShowPlymouthLuksPrompt = async (
	vault: LiveEncryptedFs,
	options: PlymouthUnlockOptions = {}
): Promise<void> => {
	if (!(await vault.isEncryptedAndLocked())) return;
	if (typeof document === 'undefined') {
		throw new Error('vault is encrypted and locked; interactive Plymouth prompt requires a DOM');
	}

	ensureStyles();
	const deviceLabel = options.deviceLabel ?? 'vibeos_crypt';
	const mountPoint = options.mountPoint ?? '/home/user';
	const host = options.container ?? document.body;

	return new Promise<void>((resolve) => {
		let recoveryMode = false;
		let busy = false;

		const overlay = document.createElement('div');
		overlay.className = 'vibeos-plymouth-overlay';
		overlay.setAttribute('role', 'dialog');
		overlay.setAttribute('aria-modal', 'true');
		overlay.setAttribute('aria-label', 'Disk decryption prompt');

		const card = document.createElement('div');
		card.className = 'vibeos-plymouth-card';

		const emblem = document.createElement('div');
		emblem.className = 'vibeos-plymouth-emblem';
		emblem.innerHTML =
			'<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';

		const prompt = document.createElement('p');
		prompt.className = 'vibeos-plymouth-prompt';

		const form = document.createElement('form');
		form.className = 'vibeos-plymouth-form';

		const row = document.createElement('div');
		row.className = 'vibeos-plymouth-input-row';

		const input = document.createElement('input');
		input.className = 'vibeos-plymouth-input';
		input.autocomplete = 'off';
		input.spellcheck = false;

		const submit = document.createElement('button');
		submit.className = 'vibeos-plymouth-submit';
		submit.type = 'submit';
		submit.textContent = 'Unlock';

		const errorText = document.createElement('p');
		errorText.className = 'vibeos-plymouth-error';

		const toggle = document.createElement('button');
		toggle.className = 'vibeos-plymouth-toggle';
		toggle.type = 'button';

		const syncMode = (): void => {
			if (recoveryMode) {
				prompt.textContent = `Enter 48-digit recovery key for disk ${deviceLabel} (${mountPoint}):`;
				input.type = 'text';
				input.placeholder = 'XXXXXX-XXXXXX-XXXXXX-XXXXXX-XXXXXX-XXXXXX-XXXXXX-XXXXXX';
				toggle.textContent = 'Use passphrase instead';
			} else {
				prompt.textContent = `Please enter passphrase for disk ${deviceLabel} (${mountPoint}):`;
				input.type = 'password';
				input.placeholder = 'Passphrase';
				toggle.textContent = 'Use recovery key';
			}
			input.value = '';
			errorText.textContent = '';
			input.focus();
		};

		const triggerShake = (message: string): void => {
			errorText.textContent = message;
			card.classList.remove('vibeos-plymouth-shake');
			void card.offsetWidth;
			card.classList.add('vibeos-plymouth-shake');
			input.select();
		};

		toggle.addEventListener('click', () => {
			if (busy) return;
			recoveryMode = !recoveryMode;
			syncMode();
		});

		form.addEventListener('submit', async (event) => {
			event.preventDefault();
			if (busy) return;
			const raw = input.value.trim();
			if (!raw) {
				triggerShake(recoveryMode ? 'Recovery key is required.' : 'Passphrase is required.');
				return;
			}
			const secret = recoveryMode ? normalizeRecoveryKey(raw) : raw;
			if (recoveryMode && !isValidRecoveryKey(secret)) {
				triggerShake('Invalid 48-digit recovery key format or checksum.');
				return;
			}
			busy = true;
			submit.disabled = true;
			submit.textContent = 'Unlocking...';
			errorText.textContent = '';
			try {
				await vault.unlock(secret);
				overlay.classList.add('is-closing');
				setTimeout(() => {
					overlay.remove();
					resolve();
				}, 220);
			} catch {
				busy = false;
				submit.disabled = false;
				submit.textContent = 'Unlock';
				triggerShake(
					recoveryMode
						? 'Recovery key did not match this volume.'
						: 'Bad passphrase. Please try again.'
				);
			}
		});

		row.append(input, submit);
		form.append(row, errorText);
		card.append(emblem, prompt, form, toggle);
		overlay.append(card);
		host.append(overlay);
		syncMode();
	});
};
