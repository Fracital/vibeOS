// Build variant switch. astro.config.mjs defines __VIBEOS_NATIVE__ from the
// VIBEOS_VARIANT environment variable: true for the full build (dist/), false
// for the lite build (dist-lite/), which ships without the native wasm XFCE
// runtimes in /native/. See docs/BUILD_VARIANTS.md.
declare const __VIBEOS_NATIVE__: boolean;

export const nativeEnabled = __VIBEOS_NATIVE__;
