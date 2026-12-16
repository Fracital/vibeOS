// Shared per-OS SVG icon resolver used by Thunar's Devices sidebar and vibeBox VM windows.
// Zero runtime dependencies so both browser bundles and native vibeBox UI bundles can import it directly.
import type { VmOsFamily } from './vibebox/model';

// High-resolution crisp 64x64 vector OS logo icons that scale cleanly at 16px, 24px, 32px, and 64px
// in Thunar's Devices sidebar and vibeBox without pixelation or muddy downsampling.
const wrapOsIconSvg = (body: string, dimmed: boolean): string => {
	const filter = dimmed ? '<defs><filter id="d"><feColorMatrix type="saturate" values="0.25"/></filter></defs>' : '';
	const content = dimmed ? `<g opacity="0.46" filter="url(#d)">${body}</g>` : body;
	return (
		'data:image/svg+xml,' +
		encodeURIComponent(
			`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">${filter}${content}</svg>`
		)
	);
};

// Windows 1.01: classic teal asymmetric 4-pane perspective window logo (#00A8B8).
const WIN101_ICON_BODY =
	'<defs><linearGradient id="w1" x1="0" y1="0" x2="1" y2="1">' +
	'<stop offset="0%" stop-color="#22c8d8"/><stop offset="100%" stop-color="#008fa0"/>' +
	'</linearGradient></defs>' +
	'<rect x="5" y="9" width="54" height="46" rx="2" fill="#004d58"/>' +
	'<rect x="8" y="12" width="17" height="20" fill="url(#w1)"/>' +
	'<rect x="28" y="12" width="28" height="20" fill="url(#w1)"/>' +
	'<rect x="8" y="35" width="17" height="17" fill="#0094a4"/>' +
	'<rect x="28" y="35" width="28" height="17" fill="#0aa8b8"/>';

// Windows 2.03: authentic light-blue asymmetric 4-pane window logo (#38A8E8).
const WIN203_ICON_BODY =
	'<defs><linearGradient id="w2" x1="0" y1="0" x2="1" y2="1">' +
	'<stop offset="0%" stop-color="#5cc4ff"/><stop offset="100%" stop-color="#228cd0"/>' +
	'</linearGradient></defs>' +
	'<rect x="5" y="9" width="54" height="46" rx="2" fill="#134a78"/>' +
	'<rect x="8" y="12" width="19" height="17" fill="url(#w2)"/>' +
	'<rect x="30" y="12" width="26" height="17" fill="url(#w2)"/>' +
	'<rect x="8" y="32" width="19" height="20" fill="#2c98dc"/>' +
	'<rect x="30" y="32" width="26" height="20" fill="#3eb0f2"/>';

// Windows 3.0: classic blue-and-white 4-pane window frame logo with navy title bar.
const WIN30_ICON_BODY =
	'<rect x="5" y="8" width="54" height="48" rx="2" fill="#184a8c"/>' +
	'<rect x="8" y="11" width="48" height="8" fill="#000080"/>' +
	'<rect x="10" y="13" width="4" height="4" fill="#ffffff"/>' +
	'<rect x="49" y="13" width="4" height="4" fill="#ffffff"/>' +
	'<rect x="8" y="22" width="22" height="14" fill="#ffffff"/>' +
	'<rect x="33" y="22" width="23" height="14" fill="#bfe6ff"/>' +
	'<rect x="8" y="39" width="22" height="14" fill="#bfe6ff"/>' +
	'<rect x="33" y="39" width="23" height="14" fill="#ffffff"/>';

// Windows 3.1: classic waving 4-color flag with crisp black frame and left pixel trail.
const WIN31_ICON_BODY =
	'<rect x="5" y="17" width="4" height="4" fill="#111"/>' +
	'<rect x="10" y="23" width="4" height="4" fill="#e02020"/>' +
	'<rect x="5" y="34" width="4" height="4" fill="#111"/>' +
	'<rect x="10" y="40" width="4" height="4" fill="#0078d4"/>' +
	'<path d="M18 11 C28 6 44 16 57 12 L54 50 C42 54 26 44 15 49 Z" fill="#111"/>' +
	'<path d="M21 15 C27 12 32 13 36 15 L35 28 C30 26 25 26 20 28 Z" fill="#e02020"/>' +
	'<path d="M39 16 C44 18 49 18 53 16 L52 30 C47 31 42 30 38 29 Z" fill="#20a820"/>' +
	'<path d="M19 32 C25 30 30 30 34 32 L33 45 C28 43 23 43 18 45 Z" fill="#0080c8"/>' +
	'<path d="M37 33 C42 35 47 35 51 34 L50 47 C45 48 40 47 36 46 Z" fill="#f0d000"/>';

// Windows 95: iconic Start-button 4-color flying flag with crisp black outline & detached pixel trail.
const WIN95_ICON_BODY =
	'<rect x="4" y="13" width="4" height="4" fill="#000"/>' +
	'<rect x="11" y="13" width="4" height="4" fill="#e02010"/>' +
	'<rect x="7" y="19" width="4" height="4" fill="#000"/>' +
	'<rect x="4" y="25" width="4" height="4" fill="#000"/>' +
	'<rect x="11" y="25" width="4" height="4" fill="#e02010"/>' +
	'<rect x="4" y="34" width="4" height="4" fill="#000"/>' +
	'<rect x="11" y="34" width="4" height="4" fill="#0070e8"/>' +
	'<rect x="7" y="40" width="4" height="4" fill="#000"/>' +
	'<rect x="4" y="46" width="4" height="4" fill="#000"/>' +
	'<rect x="11" y="46" width="4" height="4" fill="#0070e8"/>' +
	'<path d="M22 9 C32 4 46 15 60 11 L54 53 C42 57 28 46 16 51 Z" fill="#000"/>' +
	'<path d="M25 13 C31 10 35 12 39 14 L36 28 C31 26 27 25 22 27 Z" fill="#ff2414"/>' +
	'<path d="M42 15 C47 17 51 17 56 15 L53 30 C48 31 44 30 39 29 Z" fill="#00b422"/>' +
	'<path d="M21 31 C27 29 31 30 35 32 L32 46 C27 44 23 44 19 46 Z" fill="#0074ec"/>' +
	'<path d="M38 33 C43 35 47 35 52 34 L49 48 C44 49 40 48 35 47 Z" fill="#ffd800"/>';

// Windows 98: crisp pixel-art arched black-framed 4-color flag with bold red/blue/black left trailing bars
// (directly inspired by the Win98 pixel-flag reference).
const WIN98_ICON_BODY =
	// Detached vertical black ticks on far left
	'<rect x="4" y="14" width="4" height="8" fill="#000"/>' +
	'<rect x="4" y="26" width="4" height="8" fill="#000"/>' +
	'<rect x="4" y="38" width="4" height="8" fill="#000"/>' +
	'<rect x="4" y="48" width="4" height="6" fill="#000"/>' +
	// Bold horizontal trailing bars (black top, vivid red, vivid blue, black bottom)
	'<path d="M11 16 h14 v5 h-14 z" fill="#000"/>' +
	'<path d="M11 25 h14 v7 h-14 z" fill="#ff1810"/>' +
	'<path d="M11 36 h14 v7 h-14 z" fill="#1028ff"/>' +
	'<path d="M11 47 h14 v5 h-14 z" fill="#000"/>' +
	// Arched black pixel frame
	'<path d="M34 8 h14 v4 h6 v4 h4 v38 h-6 v-4 h-26 v4 h-4 v-38 h4 v-4 h8 z" fill="#000"/>' +
	// 4 crisp stepped panes: red, neon green, electric blue, bright yellow
	'<path d="M30 16 h9 v11 h-5 v3 h-4 z" fill="#ff1810"/>' +
	'<path d="M44 16 h9 v14 h-5 v-3 h-4 z" fill="#14ee18"/>' +
	'<path d="M30 33 h9 v12 h-5 v2 h-4 z" fill="#1038ff"/>' +
	'<path d="M44 33 h9 v14 h-5 v-2 h-4 z" fill="#fff010"/>';

// Windows ME: vivid Millennium waving flag with bold diagonal 4-color comet speed trail.
const WINME_ICON_BODY =
	'<path d="M4 16 L17 13 L15 18 L5 20 Z" fill="#ff2818"/>' +
	'<path d="M7 26 L18 24 L17 29 L6 31 Z" fill="#18c830"/>' +
	'<path d="M4 37 L16 34 L15 39 L4 42 Z" fill="#1888ff"/>' +
	'<path d="M7 47 L17 45 L16 50 L6 52 Z" fill="#ffe010"/>' +
	'<path d="M21 8 C33 3 47 14 60 9 L55 53 C42 58 28 47 16 52 Z" fill="#121822"/>' +
	'<path d="M24 12 C31 9 35 11 39 13 L37 28 C32 26 27 25 22 27 Z" fill="#ff2c1c"/>' +
	'<path d="M42 14 C47 16 51 16 56 13 L54 29 C49 30 44 29 40 28 Z" fill="#1cd034"/>' +
	'<path d="M21 31 C27 29 31 30 36 32 L33 46 C28 44 24 44 19 46 Z" fill="#188eff"/>' +
	'<path d="M39 33 C44 34 48 34 53 33 L50 48 C45 49 41 48 36 47 Z" fill="#ffe014"/>';

// Windows NT 3.1: compact navy-framed vintage 4-color flag with stepped left tail.
const WINNT31_ICON_BODY =
	'<rect x="5" y="20" width="9" height="4" fill="#000080"/>' +
	'<rect x="5" y="38" width="9" height="4" fill="#000080"/>' +
	'<rect x="17" y="10" width="42" height="44" rx="2" fill="#000080"/>' +
	'<rect x="21" y="14" width="15" height="16" fill="#dc2420"/>' +
	'<rect x="40" y="14" width="15" height="16" fill="#209e24"/>' +
	'<rect x="21" y="34" width="15" height="16" fill="#0074cc"/>' +
	'<rect x="40" y="34" width="15" height="16" fill="#ecc808"/>';

// Windows NT 3.51: workstation waving 4-color flag with steel-blue frame & stepped trail.
const WINNT351_ICON_BODY =
	'<rect x="5" y="15" width="5" height="4" fill="#3a5a78"/>' +
	'<rect x="11" y="21" width="6" height="4" fill="#e03020"/>' +
	'<rect x="5" y="33" width="5" height="4" fill="#3a5a78"/>' +
	'<rect x="11" y="39" width="6" height="4" fill="#1880d0"/>' +
	'<path d="M20 10 C31 6 45 15 58 11 L54 52 C42 56 28 47 17 51 Z" fill="#1e3148"/>' +
	'<path d="M23 14 C29 12 34 13 38 15 L36 28 C31 27 26 26 22 28 Z" fill="#e83222"/>' +
	'<path d="M41 16 C46 18 50 17 54 15 L52 29 C48 31 43 30 39 29 Z" fill="#28ac32"/>' +
	'<path d="M21 32 C26 30 31 31 35 32 L33 46 C28 44 24 44 20 46 Z" fill="#1a82d4"/>' +
	'<path d="M38 33 C43 35 47 35 51 34 L49 48 C45 49 40 48 36 47 Z" fill="#f2ca12"/>';

// Windows NT 4.0: classic NT 4.0 waving 4-color flag with teal-accented left trail.
const WINNT4_ICON_BODY =
	'<rect x="4" y="14" width="8" height="4" fill="#008080"/>' +
	'<rect x="8" y="22" width="7" height="4" fill="#111"/>' +
	'<rect x="4" y="34" width="8" height="4" fill="#008080"/>' +
	'<rect x="8" y="42" width="7" height="4" fill="#111"/>' +
	'<path d="M20 9 C32 4 46 15 59 10 L55 53 C42 58 28 47 16 52 Z" fill="#0d0d0d"/>' +
	'<path d="M23 13 C30 10 34 12 38 14 L36 28 C31 26 26 26 21 28 Z" fill="#e82418"/>' +
	'<path d="M41 15 C46 17 50 17 55 15 L53 30 C48 31 43 30 39 29 Z" fill="#18a828"/>' +
	'<path d="M21 31 C26 29 31 30 35 32 L33 46 C28 44 23 44 19 46 Z" fill="#1078d8"/>' +
	'<path d="M38 33 C43 35 47 35 52 34 L50 48 C45 49 40 48 36 47 Z" fill="#f8d010"/>';

// Windows 2000: sleek waving 4-color flag with crisp dark outline and multicolored left pixel trail.
const WIN2K_ICON_BODY =
	'<rect x="5" y="16" width="5" height="4" fill="#98adc4"/>' +
	'<rect x="11" y="21" width="5" height="4" fill="#ef3822"/>' +
	'<rect x="6" y="29" width="5" height="4" fill="#38b828"/>' +
	'<rect x="5" y="37" width="5" height="4" fill="#98adc4"/>' +
	'<rect x="11" y="42" width="5" height="4" fill="#2090f0"/>' +
	'<path d="M20 9 C32 4 46 15 59 10 L55 53 C42 58 28 47 16 52 Z" fill="#1a222d"/>' +
	'<path d="M23 13 C30 10 34 12 38 14 L36 28 C31 26 26 26 21 28 Z" fill="#f23c22"/>' +
	'<path d="M41 15 C46 17 50 17 55 15 L53 30 C48 31 43 30 39 29 Z" fill="#3cc02c"/>' +
	'<path d="M21 31 C26 29 31 30 35 32 L33 46 C28 44 23 44 19 46 Z" fill="#2294f2"/>' +
	'<path d="M38 33 C43 35 47 35 52 34 L50 48 C45 49 40 48 36 47 Z" fill="#ffd418"/>';

// Windows XP: classic vibrant slanted 4-color Luna waving flag with smooth curves & bright highlights.
const WINXP_ICON_BODY =
	'<defs>' +
	'<linearGradient id="xpr" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#ff6b3d"/><stop offset="100%" stop-color="#e02b10"/></linearGradient>' +
	'<linearGradient id="xpg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#9be024"/><stop offset="100%" stop-color="#58a800"/></linearGradient>' +
	'<linearGradient id="xpb" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#48b8ff"/><stop offset="100%" stop-color="#0074e0"/></linearGradient>' +
	'<linearGradient id="xpy" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#ffe040"/><stop offset="100%" stop-color="#f2a400"/></linearGradient>' +
	'</defs>' +
	'<path d="M12 13 C20 8 27 9 33 12 L29 30 C23 27 16 27 8 31 Z" fill="url(#xpr)"/>' +
	'<path d="M37 14 C44 17 51 17 58 13 L54 31 C47 35 40 35 33 32 Z" fill="url(#xpg)"/>' +
	'<path d="M7 35 C15 31 22 31 28 34 L24 52 C18 49 11 49 4 53 Z" fill="url(#xpb)"/>' +
	'<path d="M32 36 C39 39 46 39 53 35 L49 53 C42 57 35 57 28 54 Z" fill="url(#xpy)"/>';

// Windows 7: glossy 4-color waving Aero flag with specular highlight sheen.
const WIN7_ICON_BODY =
	'<defs>' +
	'<linearGradient id="w7r" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ff7448"/><stop offset="50%" stop-color="#f25022"/><stop offset="100%" stop-color="#c42b08"/></linearGradient>' +
	'<linearGradient id="w7g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#a8e430"/><stop offset="50%" stop-color="#7fba00"/><stop offset="100%" stop-color="#548400"/></linearGradient>' +
	'<linearGradient id="w7b" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#58ccff"/><stop offset="50%" stop-color="#00a4ef"/><stop offset="100%" stop-color="#006ec4"/></linearGradient>' +
	'<linearGradient id="w7y" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ffe460"/><stop offset="50%" stop-color="#ffb900"/><stop offset="100%" stop-color="#d88800"/></linearGradient>' +
	'</defs>' +
	'<path d="M11 14 C19 8 27 9 33 13 L29 30 C23 27 16 27 8 31 Z" fill="url(#w7r)"/>' +
	'<path d="M37 15 C44 19 52 18 59 13 L55 31 C48 35 40 35 33 32 Z" fill="url(#w7g)"/>' +
	'<path d="M7 35 C15 31 22 31 28 34 L24 52 C18 49 11 49 4 54 Z" fill="url(#w7b)"/>' +
	'<path d="M32 36 C39 40 47 39 54 35 L50 53 C43 57 35 57 28 53 Z" fill="url(#w7y)"/>' +
	'<path d="M12 15 C19 10 26 11 31 14 L30 18 C24 15 18 15 11 19 Z" fill="#ffffff" opacity="0.28"/>' +
	'<path d="M38 16 C44 20 51 19 57 15 L56 19 C50 23 43 23 37 20 Z" fill="#ffffff" opacity="0.28"/>';

// Windows 8.1: sharp perspective-tilted royal blue 4-pane window (#0078D7).
const WIN81_ICON_BODY =
	'<defs><linearGradient id="w81" x1="0" y1="0" x2="1" y2="1">' +
	'<stop offset="0%" stop-color="#1c8ce8"/><stop offset="100%" stop-color="#005ba1"/>' +
	'</linearGradient></defs>' +
	'<polygon points="6,15 29,12 29,30 6,30" fill="url(#w81)"/>' +
	'<polygon points="32,11.5 58,8 58,30 32,30" fill="url(#w81)"/>' +
	'<polygon points="6,33 29,33 29,51 6,48" fill="url(#w81)"/>' +
	'<polygon points="32,33 58,33 58,55 32,51.5" fill="url(#w81)"/>';

// Windows 10: sharp perspective-tilted bright cyan 4-pane window (#00ADEF).
const WIN10_ICON_BODY =
	'<defs><linearGradient id="w10" x1="0" y1="0" x2="1" y2="1">' +
	'<stop offset="0%" stop-color="#1cc4ff"/><stop offset="100%" stop-color="#0094d8"/>' +
	'</linearGradient></defs>' +
	'<polygon points="6,15 29,12 29,30 6,30" fill="url(#w10)"/>' +
	'<polygon points="32,11.5 58,8 58,30 32,30" fill="url(#w10)"/>' +
	'<polygon points="6,33 29,33 29,51 6,48" fill="url(#w10)"/>' +
	'<polygon points="32,33 58,33 58,55 32,51.5" fill="url(#w10)"/>';

// Windows 11: crisp 4-tile modern blue gradient (#50E6FF -> #0078D4) with subtle rounded corners.
const WIN11_ICON_BODY =
	'<defs><linearGradient id="w11" x1="0" y1="0" x2="1" y2="1">' +
	'<stop offset="0%" stop-color="#50e6ff"/><stop offset="55%" stop-color="#1ca2f2"/><stop offset="100%" stop-color="#0078d4"/>' +
	'</linearGradient></defs>' +
	'<rect x="7" y="7" width="23" height="23" rx="1.8" fill="url(#w11)"/>' +
	'<rect x="34" y="7" width="23" height="23" rx="1.8" fill="url(#w11)"/>' +
	'<rect x="7" y="34" width="23" height="23" rx="1.8" fill="url(#w11)"/>' +
	'<rect x="34" y="34" width="23" height="23" rx="1.8" fill="url(#w11)"/>';

// ReactOS: authentic silver-blue orbital atom with glowing nucleus and 3 smooth elliptical orbits.
const REACTOS_ICON_BODY =
	'<defs><radialGradient id="rosCore" cx="50%" cy="50%" r="50%">' +
	'<stop offset="0%" stop-color="#ffffff"/><stop offset="55%" stop-color="#60d4ff"/><stop offset="100%" stop-color="#0064b4"/>' +
	'</radialGradient></defs>' +
	'<ellipse cx="32" cy="32" rx="26" ry="10.5" fill="none" stroke="#9ec4dc" stroke-width="3.2"/>' +
	'<ellipse cx="32" cy="32" rx="26" ry="10.5" transform="rotate(60 32 32)" fill="none" stroke="#b8d8ec" stroke-width="3.2"/>' +
	'<ellipse cx="32" cy="32" rx="26" ry="10.5" transform="rotate(-60 32 32)" fill="none" stroke="#78b8e0" stroke-width="3.2"/>' +
	'<circle cx="32" cy="32" r="7.5" fill="url(#rosCore)"/>' +
	'<circle cx="57" cy="32" r="3" fill="#c8e8ff"/>' +
	'<circle cx="19" cy="11" r="3" fill="#c8e8ff"/>' +
	'<circle cx="19" cy="53" r="3" fill="#c8e8ff"/>';

// MS-DOS / FreeDOS crisp retro terminal icon.
const DOS_ICON_BODY =
	'<rect x="5" y="9" width="54" height="42" rx="4" fill="#3a3f47"/>' +
	'<rect x="9" y="13" width="46" height="34" rx="2" fill="#0d1117"/>' +
	'<path d="M15 24 L23 30 L15 36" fill="none" stroke="#38ff6c" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>' +
	'<rect x="27" y="34" width="14" height="3.5" rx="1" fill="#38ff6c"/>' +
	'<rect x="20" y="53" width="24" height="4" rx="1.5" fill="#6a737d"/>';

// Linux crisp penguin icon.
const LINUX_ICON_BODY =
	'<ellipse cx="32" cy="36" rx="16" ry="19" fill="#1e2228"/>' +
	'<circle cx="32" cy="18" r="11" fill="#1e2228"/>' +
	'<ellipse cx="32" cy="39" rx="10" ry="13" fill="#f4f6f8"/>' +
	'<circle cx="28" cy="16" r="2.2" fill="#ffffff"/>' +
	'<circle cx="36" cy="16" r="2.2" fill="#ffffff"/>' +
	'<polygon points="27,20 37,20 32,25" fill="#f5a623"/>' +
	'<ellipse cx="24" cy="54" rx="6" ry="3.2" fill="#f5a623"/>' +
	'<ellipse cx="40" cy="54" rx="6" ry="3.2" fill="#f5a623"/>';

// Generic VM crisp display icon.
const GENERIC_VM_ICON_BODY =
	'<rect x="6" y="9" width="52" height="38" rx="4" fill="#526072"/>' +
	'<rect x="10" y="13" width="44" height="30" rx="2" fill="#1c548c"/>' +
	'<rect x="15" y="18" width="18" height="3.5" rx="1" fill="#7cc0ff"/>' +
	'<rect x="15" y="25" width="26" height="3.5" rx="1" fill="#b4dcff"/>' +
	'<rect x="26" y="47" width="12" height="5" fill="#465260"/>' +
	'<rect x="18" y="52" width="28" height="4" rx="1.5" fill="#3a4450"/>';

/** Returns a 64x64 inline SVG data URI matching Thunar's per-OS icon for a VM. */
export function getVmOsIconDataUri(
	osFamily: VmOsFamily | string,
	osLabel = '',
	vmId = '',
	dimmed = false,
): string {
	const hay = `${vmId} ${osLabel} ${osFamily}`.toLowerCase();
	let body: string;
	if (osFamily === 'reactos' || /reactos/.test(hay)) body = REACTOS_ICON_BODY;
	else if (osFamily === 'win11' || /win11|windows\s*11|tiny11/.test(hay)) body = WIN11_ICON_BODY;
	else if (osFamily === 'win81' || /win81|tiny81|win8\b|windows\s*8/.test(hay)) body = WIN81_ICON_BODY;
	else if (osFamily === 'win10' || /win10(?!\d)|windows\s*10(?!\d)|tiny10/.test(hay)) body = WIN10_ICON_BODY;
	else if (osFamily === 'win7' || /win7|tiny7|windows\s*7|vista/.test(hay)) body = WIN7_ICON_BODY;
	else if (/winxp|windows\s*xp|sandboxp/.test(hay)) body = WINXP_ICON_BODY;
	else if (/win101|windows\s*1\.0|windows\s*1(?!\d)/.test(hay)) body = WIN101_ICON_BODY;
	else if (/win203|win20\b|win2\b|windows\s*2\.0|windows\s*2(?!\d)/.test(hay)) body = WIN203_ICON_BODY;
	else if (/win30|windows\s*3\.0/.test(hay)) body = WIN30_ICON_BODY;
	else if (/winnt31|nt\s*3\.1/.test(hay)) body = WINNT31_ICON_BODY;
	else if (/winnt35|nt\s*3\.5/.test(hay)) body = WINNT351_ICON_BODY;
	else if (/winnt4|nt\s*4/.test(hay)) body = WINNT4_ICON_BODY;
	else if (/win31|windows\s*3\.1|windows\s*3(?!\d)/.test(hay)) body = WIN31_ICON_BODY;
	else if (/winme|windows\s*me/.test(hay)) body = WINME_ICON_BODY;
	else if (/win98|windows\s*98/.test(hay)) body = WIN98_ICON_BODY;
	else if (osFamily === 'win2k' || /win2k|windows\s*2000/.test(hay)) body = WIN2K_ICON_BODY;
	else if (osFamily === 'win95' || /win95|windows\s*95/.test(hay)) body = WIN95_ICON_BODY;
	else if (osFamily === 'win98') body = WIN98_ICON_BODY;
	else if (osFamily === 'win31') body = WIN31_ICON_BODY;
	else if (/windows/.test(hay)) body = WIN95_ICON_BODY;
	else if (/linux|ubuntu|debian|arch|alpine|fedora|dsl|buildroot|kolibri/.test(hay)) body = LINUX_ICON_BODY;
	else if (/dos|freedos|ms-dos/.test(hay)) body = DOS_ICON_BODY;
	else body = GENERIC_VM_ICON_BODY;
	return wrapOsIconSvg(body, dimmed);
}

/** Version-dependent crisp icon URL for a VM in Thunar's Devices sidebar and vibeBox. */
export function vmDeviceIconUrl(
	vm: { id?: string; name?: string; osFamily: VmOsFamily | string; osLabel?: string },
	dimmed = false,
): string {
	return getVmOsIconDataUri(vm.osFamily, vm.osLabel ?? vm.name ?? '', vm.id ?? '', dimmed);
}
