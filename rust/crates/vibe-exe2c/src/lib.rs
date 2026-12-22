//! vibe-exe2c: real PE32 x86-32 to C99 to optimized WebAssembly lifter pipeline.

pub mod cfg;
pub mod compile;
pub mod lift;
pub mod pe_loader;

#[cfg(test)]
mod tests {
    use super::cfg::{discover_cfg, CfgOptions};
    use super::lift::lift_program_to_c;
    use super::pe_loader::{ExecSection, LoadedPe32};
    use std::collections::BTreeMap;
    use std::io::Write;
    use std::process::{Command, Stdio};

    fn make_test_pe(code: &[u8]) -> LoadedPe32 {
        let mut data = vec![0u8; 0x1000];
        data[..code.len()].copy_from_slice(code);
        LoadedPe32 {
            path: "test_add.exe".to_string(),
            data,
            image_base: 0x0040_0000,
            size_of_image: 0x2000,
            entry_rva: 0x1000,
            entry_va: 0x0040_1000,
            sections: vec![ExecSection {
                name: ".text".to_string(),
                rva_start: 0x1000,
                rva_end: 0x2000,
                raw_offset: 0,
                raw_size: 0x1000,
                executable: true,
            }],
            iat_by_va: BTreeMap::new(),
            thunks: Vec::new(),
        }
    }

    #[test]
    fn discovers_cfg_and_lifts_x86_add_to_c99() {
        // mov eax, [esp+4]; add eax, [esp+8]; ret
        let code: [u8; 9] = [0x8b, 0x44, 0x24, 0x04, 0x03, 0x44, 0x24, 0x08, 0xc3];
        let pe = make_test_pe(&code);
        let cfg = discover_cfg(&pe, &CfgOptions::default());

        assert!(cfg.functions.contains_key(&0x0040_1000));
        assert_eq!(cfg.total_insns, 3);
        assert_eq!(cfg.total_blocks, 1);
        assert!(!cfg.truncated_by_limit);

        let lifted = lift_program_to_c(&pe, &cfg);
        assert_eq!(lifted.stats.lifted_insns, 3);
        assert_eq!(lifted.stats.fallback_insns, 0);
        assert!(lifted.c_source.contains("fn_00401000"));
        assert!(lifted.c_source.contains("vibe_dispatch"));
        assert!(lifted.c_source.contains("vibe_exec"));
        assert!(lifted.c_source.contains("vibe_get_entry_va"));

        // Validate the emitted C99 parses cleanly with clang targeting wasm32 when available.
        if let Ok(mut child) = Command::new("clang")
            .args([
                "--target=wasm32",
                "-std=c99",
                "-O2",
                "-fsyntax-only",
                "-x",
                "c",
                "-",
            ])
            .stdin(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
        {
            child
                .stdin
                .as_mut()
                .expect("stdin")
                .write_all(lifted.c_source.as_bytes())
                .expect("write C99 source");
            let out = child.wait_with_output().expect("wait clang");
            assert!(
                out.status.success(),
                "clang wasm32 syntax check failed:\n{}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
    }

    #[test]
    fn lifts_branching_function_with_internal_label() {
        // cmp eax, 0; je +3; mov eax, 1; ret; xor eax, eax; ret
        let code: [u8; 14] = [
            0x83, 0xf8, 0x00, // cmp eax, 0
            0x74, 0x06, // je +6 -> 0x40100b
            0xb8, 0x01, 0x00, 0x00, 0x00, // mov eax, 1
            0xc3, // ret
            0x31, 0xc0, // xor eax, eax
            0xc3, // ret
        ];
        let pe = make_test_pe(&code);
        let cfg = discover_cfg(&pe, &CfgOptions::default());

        let func = cfg.functions.get(&0x0040_1000).expect("entry fn");
        assert!(func.blocks.len() >= 2);
        assert!(func.internal_labels.contains(&0x0040_100b));

        let lifted = lift_program_to_c(&pe, &cfg);
        assert_eq!(lifted.stats.fallback_insns, 0);
        assert!(lifted.c_source.contains("L_0040100B") || lifted.c_source.contains("0040100B"));
    }
}
