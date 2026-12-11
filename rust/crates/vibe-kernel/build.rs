// The kernel binary needs its own linker script; the efi member has no build script, so
// this only applies to the x86_64-unknown-none kernel build.
fn main() {
    let dir = std::env::var("CARGO_MANIFEST_DIR").unwrap();
    let target = std::env::var("TARGET").unwrap_or_default();
    if target == "x86_64-unknown-none" {
        println!("cargo:rustc-link-arg-bins=-T{dir}/linker.ld");
        println!("cargo:rustc-link-arg-bins=-znoexecstack");
    }
    println!("cargo:rerun-if-changed=linker.ld");
}
