// Build variant switch. astro.config.mjs defines __VIBEOS_NATIVE__ from the
// VIBEOS_VARIANT environment variable: true for the full build (dist/), false
// for the lite build (dist-lite/), which ships without the native wasm XFCE
// runtimes in /native/. See docs/BUILD_VARIANTS.md.
// A host page's bundle of src/dom/embed.ts (docs/EMBED.md) defines
// __VIBEOS_EMBED__ instead, and carries no native runtimes either.
declare const __VIBEOS_NATIVE__: boolean | undefined;
declare const __VIBEOS_EMBED__: boolean | undefined;

// (in this order, so a build that defines __VIBEOS_NATIVE__ as false drops the native code)
export const nativeEnabled = typeof __VIBEOS_NATIVE__ !== 'undefined' && __VIBEOS_NATIVE__ &&
	!(typeof __VIBEOS_EMBED__ !== 'undefined' && __VIBEOS_EMBED__);
