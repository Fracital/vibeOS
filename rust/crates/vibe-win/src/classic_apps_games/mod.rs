#![forbid(unsafe_code)]
//! Zero-dependency Rust rewrites of authentic Microsoft Windows built-in GUI
//! diagnostics, system tools, and classic games:
//! - `winver.exe` (`WinVerInfo`)
//! - `msconfig.exe` (`MsConfigEngine`)
//! - `msinfo32.exe` (`MsInfo32Engine`)
//! - `dxdiag.exe` (`DxDiagEngine`)
//! - `cleanmgr.exe` (`CleanMgrEngine`)
//! - `defrag.exe` (`DefragEngine`)
//! - `perfmon.exe` (`PerfMonEngine`)
//! - `sol.exe` (`SolitaireEngine`)
//! - `winmine.exe` (`MinesweeperEngine`)
//! - `freecell.exe` (`FreeCellEngine`)

pub mod classic_games;
pub mod system_gui_tools;

pub use classic_games::{
    Card, CardColor, CellMark, CellState, DrawMode, FreeCellEngine, FreeCellError,
    MinesweeperDifficulty, MinesweeperEngine, MinesweeperStatus, Rank, ScoringMode,
    SolitaireEngine, SolitaireError, Suit, TableauCard, ms_lcg_next, supermove_capacity,
};
pub use system_gui_tools::{
    BootEntry, BootOptions, CleanMgrEngine, CleanupCategory, CleanupItem, CleanupReport,
    ClusterState, DefragAnalysis, DefragEngine, DefragPassReport, DirectXVersion,
    DisplayComponent, DmaResource, DxDiagEngine, DxDisplayDevice, DxInputDevice, DxSoundDevice,
    DxSystemInfo, EnvVarEntry, IoPortResource, IrqResource, MemoryResource, MsConfigApplyResult,
    MsConfigEngine, MsInfo32Engine, NetworkAdapterComponent, PdhCounterPath, PerfCounterSeries,
    PerfMonEngine, PerfSample, PerfStats, RunningTaskEntry, SafeBootMode, ServiceItem,
    ServiceStatus, SoundComponent, StartupItem, StartupLocation, StartupMode,
    StorageDriveComponent, SystemDriverEntry, SystemSummary, WinVerInfo, WindowsRelease,
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    #[test]
    fn winver_all_releases_and_banner_formatting() {
        let expected = [
            (WindowsRelease::Win31, (3, 10, 103), "1985-1992"),
            (WindowsRelease::Win95, (4, 0, 950), "1981-1995"),
            (WindowsRelease::Win98, (4, 10, 2222), "1981-1999"),
            (WindowsRelease::WinMe, (4, 90, 3000), "1981-2000"),
            (WindowsRelease::WinNt4, (4, 0, 1381), "Service Pack 6a"),
            (WindowsRelease::Win2000, (5, 0, 2195), "Service Pack 4"),
            (WindowsRelease::WinXp, (5, 1, 2600), "Service Pack 3"),
            (WindowsRelease::Win7, (6, 1, 7601), "Service Pack 1"),
            (WindowsRelease::Win81, (6, 3, 9600), "6.3"),
            (WindowsRelease::Win10, (10, 0, 19045), "22H2"),
            (WindowsRelease::Win11, (10, 0, 26100), "24H2"),
        ];

        for (rel, mmb, needle) in expected {
            let info = WinVerInfo::for_release(rel).with_registered_user("vida", "vibeOS");
            assert_eq!(info.major_minor_build(), mmb);
            let dialog = info.format_dialog_text();
            assert!(dialog.contains("About Windows"));
            assert!(dialog.contains(needle), "missing {needle} in:\n{dialog}");
            assert!(dialog.contains("vida"));
            assert!(dialog.contains("vibeOS"));
        }
    }

    #[test]
    fn msconfig_general_boot_services_startup_workflow() {
        let mut cfg = MsConfigEngine::new();
        cfg.add_service(ServiceItem {
            name: "ThirdPartyUpdater".into(),
            display_name: "Third Party Updater".into(),
            manufacturer: "Contoso".into(),
            status: ServiceStatus::Running,
            enabled: true,
            is_microsoft: false,
            date_disabled: None,
        });
        cfg.add_startup_item(StartupItem {
            name: "ContosoTray".into(),
            manufacturer: "Contoso".into(),
            command: "C:\\Program Files\\Contoso\\tray.exe".into(),
            location: StartupLocation::HkcuRun,
            enabled: true,
            date_disabled: None,
        });

        // Hide Microsoft services leaves only third-party service visible.
        cfg.set_hide_microsoft_services(true);
        assert_eq!(cfg.visible_services().len(), 1);
        assert_eq!(cfg.visible_services()[0].name, "ThirdPartyUpdater");

        // Disable all visible non-MS services and toggle startup item.
        assert_eq!(cfg.disable_all_visible_services(Some("2026-12-12")), 1);
        assert!(cfg.toggle_startup_item("ContosoTray", Some("2026-12-12")));
        assert!(matches!(cfg.startup_mode, StartupMode::Selective { .. }));

        // Boot options: timeout clamp, safeboot, noguiboot.
        cfg.set_boot_timeout(1);
        assert_eq!(cfg.boot_options.timeout_secs, 3);
        cfg.set_safe_boot(Some(SafeBootMode::Network));
        cfg.set_no_gui_boot(true);
        cfg.set_boot_log(true);
        let switches = cfg.export_bcd_switches();
        assert_eq!(
            switches,
            vec!["/safeboot:network", "/noguiboot", "/bootlog"]
        );

        assert!(cfg.has_pending_changes());
        let res = cfg.apply();
        assert!(res.restart_required);
        assert!(res.modified_count >= 5);
        assert!(!cfg.has_pending_changes());

        // Switching back to Normal re-enables services, startup items, and clears safeboot.
        cfg.set_startup_mode(StartupMode::Normal);
        assert!(cfg.services.iter().all(|s| s.enabled));
        assert!(cfg.startup_items.iter().all(|i| i.enabled));
        assert_eq!(cfg.boot_options.safe_boot, None);
    }

    #[test]
    fn msinfo32_nfo_xml_export_and_irq_sharing() {
        let mut info = MsInfo32Engine::new();
        info.irqs.push(IrqResource {
            irq: 11,
            device: "PCI Device A".into(),
            status: "OK".into(),
        });
        info.irqs.push(IrqResource {
            irq: 11,
            device: "PCI Device B".into(),
            status: "OK".into(),
        });

        let shared = info.shared_irqs();
        assert_eq!(shared.len(), 1);
        assert_eq!(shared[0].0, 11);
        assert_eq!(shared[0].1, vec!["PCI Device A", "PCI Device B"]);

        let xml = info.export_nfo_xml();
        assert!(xml.starts_with("<?xml version=\"1.0\"?>"));
        assert!(xml.contains("<MsInfo>"));
        assert!(xml.contains("<Category name=\"System Summary\">"));
        assert!(xml.contains("<Category name=\"Hardware Resources\">"));
        assert!(xml.contains("<Category name=\"Conflicts/Sharing\">"));
        assert!(xml.contains("<Category name=\"IRQs\">"));
        assert!(xml.contains("<Category name=\"DMA\">"));
        assert!(xml.contains("<Category name=\"I/O\">"));
        assert!(xml.contains("<Category name=\"Memory\">"));
        assert!(xml.contains("<Category name=\"Components\">"));
        assert!(xml.contains("<Category name=\"Display\">"));
        assert!(xml.contains("<Category name=\"Sound Device\">"));
        assert!(xml.contains("<Category name=\"Drives\">"));
        assert!(xml.contains("<Category name=\"Adapter\">"));
        assert!(xml.contains("<Category name=\"Software Environment\">"));
        assert!(xml.contains("PCI Device A"));
        assert!(xml.contains("</MsInfo>"));
    }

    #[test]
    fn dxdiag_generations_and_txt_export() {
        for (ver, expected_str, expected_ddi) in [
            (DirectXVersion::Dx7, "DirectX 7.0 (4.07.00.0700)", "7"),
            (DirectXVersion::Dx9c, "DirectX 9.0c (4.09.0000.0904)", "9"),
            (DirectXVersion::Dx11, "DirectX 11", "11"),
            (DirectXVersion::Dx12, "DirectX 12", "12"),
        ] {
            let dx = DxDiagEngine::for_directx(ver);
            assert!(dx.run_diagnostics().is_empty());
            let txt = dx.export_dxdiag_txt();
            assert!(txt.contains("System Information"));
            assert!(txt.contains("Display Devices"));
            assert!(txt.contains("Sound Devices"));
            assert!(txt.contains("DirectInput Devices"));
            assert!(txt.contains(expected_str));
            assert!(txt.contains(&format!("DDI Version: {}", expected_ddi)));
        }

        let mut dx_warn = DxDiagEngine::for_directx(DirectXVersion::Dx9c);
        dx_warn.displays[0].d3d_enabled = false;
        dx_warn.displays[0].whql_logoed = false;
        let issues = dx_warn.run_diagnostics();
        assert_eq!(issues.len(), 2);
    }

    #[test]
    fn cleanmgr_defrag_and_perfmon_engines() {
        // cleanmgr.exe
        let mut cm = CleanMgrEngine::new('c');
        cm.scan(vec![
            CleanupItem {
                category: CleanupCategory::TemporaryFiles,
                size_bytes: 50_000_000,
                file_count: 120,
                selected: true,
                requires_admin: false,
            },
            CleanupItem {
                category: CleanupCategory::RecycleBin,
                size_bytes: 12_000_000,
                file_count: 14,
                selected: true,
                requires_admin: false,
            },
            CleanupItem {
                category: CleanupCategory::WindowsUpdateCleanup,
                size_bytes: 800_000_000,
                file_count: 450,
                selected: true,
                requires_admin: true,
            },
        ]);
        assert_eq!(cm.total_reclaimable_bytes(), 862_000_000);
        let non_admin_report = cm.execute_cleanup(false);
        assert_eq!(non_admin_report.drive_letter, 'C');
        assert_eq!(non_admin_report.freed_bytes, 62_000_000);
        assert_eq!(non_admin_report.categories_cleaned, 2);
        let admin_report = cm.execute_cleanup(true);
        assert_eq!(admin_report.freed_bytes, 800_000_000);
        assert_eq!(cm.total_reclaimable_bytes(), 0);

        // defrag.exe
        use ClusterState::{File, Free, SystemUnmovable};
        let map = vec![
            File(1),
            Free,
            File(2),
            File(1),
            SystemUnmovable,
            File(2),
            Free,
            File(1),
            Free,
            Free,
        ];
        let mut defrag = DefragEngine::new("C:", map);
        let report = defrag.consolidate_pass();
        assert_eq!(report.before.fragmented_files, 2);
        assert!(report.before.needs_defrag);
        assert_eq!(report.after.fragmented_files, 0);
        assert!(!report.after.needs_defrag);
        assert_eq!(defrag.clusters[4], SystemUnmovable);
        assert!(report.clusters_moved > 0);

        // perfmon.exe
        let mut pm = PerfMonEngine::new(1000);
        let key = pm
            .add_counter("\\Processor(_Total)\\% Processor Time", 1.0, 10)
            .expect("valid PDH path");
        assert_eq!(key, "\\Processor(_Total)\\% Processor Time");
        pm.record_sample(&key, 1000, 15.0);
        pm.record_sample(&key, 2000, 45.0);
        pm.record_sample(&key, 3000, 30.0);
        let st = pm.stats(&key).expect("stats present");
        assert_eq!(st.sample_count, 3);
        assert_eq!(st.last, 30.0);
        assert_eq!(st.minimum, 15.0);
        assert_eq!(st.maximum, 45.0);
        assert!((st.average - 30.0).abs() < 1e-9);
        let csv = pm.export_csv();
        assert!(csv.contains("(PDH-CSV 4.0)"));
        assert!(csv.contains("\\Processor(_Total)\\% Processor Time"));
    }

    #[test]
    fn solitaire_deal_draw_scoring_and_autocomplete() {
        let mut sol = SolitaireEngine::new(42, DrawMode::DrawThree, ScoringMode::Standard);
        // Verify exact 52 unique cards dealt: 28 in tableau (1..=7) + 24 in stock.
        assert_eq!(sol.stock.len(), 24);
        let mut seen = BTreeSet::new();
        for (i, pile) in sol.tableau.iter().enumerate() {
            assert_eq!(pile.len(), i + 1);
            assert!(pile.last().unwrap().face_up);
            for tc in pile {
                seen.insert(tc.card.code());
            }
        }
        for c in &sol.stock {
            seen.insert(c.code());
        }
        assert_eq!(seen.len(), 52);

        // Draw-3 pops 3 cards to waste.
        assert_eq!(sol.draw_from_stock().unwrap(), 3);
        assert_eq!(sol.waste.len(), 3);
        assert_eq!(sol.stock.len(), 21);

        // Vegas Draw-1 enforces 1-pass limit (no recycle).
        let mut vegas = SolitaireEngine::new(7, DrawMode::DrawOne, ScoringMode::Vegas);
        assert_eq!(vegas.score, -52);
        for _ in 0..24 {
            assert_eq!(vegas.draw_from_stock().unwrap(), 1);
        }
        assert_eq!(
            vegas.draw_from_stock(),
            Err(SolitaireError::VegasPassLimitReached)
        );

        // Construct an all-face-up Solitaire board ready for auto-complete to win.
        let mut ordered = SolitaireEngine::new(1, DrawMode::DrawOne, ScoringMode::Standard);
        ordered.stock.clear();
        ordered.waste.clear();
        for p in &mut ordered.tableau {
            p.clear();
        }
        for f in &mut ordered.foundations {
            f.clear();
        }
        // Put each suit descending King..Ace on tableau piles 0..4 so Aces are on top.
        for (suit_idx, suit) in Suit::ALL.iter().enumerate() {
            for r in (1u8..=13).rev() {
                ordered.tableau[suit_idx].push(TableauCard {
                    card: Card::new(Rank::from_u8(r).unwrap(), *suit),
                    face_up: true,
                });
            }
        }
        assert!(ordered.can_auto_complete());
        assert_eq!(ordered.auto_complete_all(), 52);
        assert!(ordered.is_won());
        assert_eq!(ordered.score, 520);
    }

    #[test]
    fn minesweeper_presets_first_click_safe_and_flood_fill() {
        assert_eq!(MinesweeperDifficulty::Beginner.dimensions(), (9, 9, 10));
        assert_eq!(
            MinesweeperDifficulty::Intermediate.dimensions(),
            (16, 16, 40)
        );
        assert_eq!(MinesweeperDifficulty::Expert.dimensions(), (30, 16, 99));

        // First-click safety across 20 different seeds on Expert board.
        for seed in 1..=20 {
            let mut game = MinesweeperEngine::new(MinesweeperDifficulty::Expert, seed);
            let x = (seed as usize * 7) % 30;
            let y = (seed as usize * 5) % 16;
            let st = game.reveal(x, y);
            assert_ne!(st, MinesweeperStatus::Lost);
            assert!(!game.is_mine(x, y));
            assert!(matches!(game.cell(x, y), Some(CellState::Revealed(_))));
        }

        // Deterministic 5x5 board with a single mine at (4, 4) for flood-fill + chord + win.
        let mut board = MinesweeperEngine::from_mines(5, 5, &[(4, 4)]);
        assert_eq!(board.remaining_mines(), 1);
        assert_eq!(board.toggle_mark(4, 4), Some(CellMark::Flag));
        assert_eq!(board.remaining_mines(), 0);
        assert_eq!(board.toggle_mark(4, 4), Some(CellMark::Question));
        assert_eq!(board.remaining_mines(), 1);
        assert_eq!(board.toggle_mark(4, 4), Some(CellMark::None));

        // Clicking (0, 0) flood-fills all 24 safe cells and wins immediately.
        let status = board.reveal(0, 0);
        assert_eq!(status, MinesweeperStatus::Won);
        assert_eq!(board.cell(0, 0), Some(CellState::Revealed(0)));
        assert_eq!(board.cell(3, 3), Some(CellState::Revealed(1)));
        // Win auto-flags the remaining mine at (4, 4).
        assert_eq!(board.cell(4, 4), Some(CellState::Hidden(CellMark::Flag)));
        assert_eq!(board.remaining_mines(), 0);
    }

    #[test]
    fn minesweeper_chord_click_loss_and_timer_cap() {
        let mut board = MinesweeperEngine::from_mines(4, 4, &[(0, 0), (3, 3)]);
        // Reveal (1, 1) -> adjacent to (0, 0) only -> count 1.
        assert_eq!(board.reveal(1, 1), MinesweeperStatus::Playing);
        assert_eq!(board.cell(1, 1), Some(CellState::Revealed(1)));

        board.tick(500);
        board.tick(900);
        assert_eq!(board.elapsed_secs, 999);

        // Flag (0, 0) correctly and chord-click (1, 1) to open all safe neighbors,
        // which flood-fills (2, 0) and wins the 4x4 board.
        assert_eq!(board.toggle_mark(0, 0), Some(CellMark::Flag));
        assert_eq!(board.chord_click(1, 1), MinesweeperStatus::Won);
        assert_eq!(board.cell(0, 1), Some(CellState::Revealed(1)));
        assert_eq!(board.cell(2, 0), Some(CellState::Revealed(0)));

        // Clicking a mine on a fresh board triggers loss and marks ExplodedMine.
        let mut loss_board = MinesweeperEngine::from_mines(4, 4, &[(0, 0), (3, 3)]);
        assert_eq!(loss_board.toggle_mark(1, 0), Some(CellMark::Flag));
        assert_eq!(loss_board.reveal(3, 3), MinesweeperStatus::Lost);
        assert_eq!(loss_board.cell(3, 3), Some(CellState::ExplodedMine));
        assert_eq!(loss_board.cell(0, 0), Some(CellState::RevealedMine));
        assert_eq!(loss_board.cell(1, 0), Some(CellState::WrongFlag));
    }

    #[test]
    fn freecell_exact_microsoft_deal_1_and_11982() {
        // Exact Microsoft FreeCell Deal #1 verification (Jim Horne LCG).
        let deal1 = FreeCellEngine::deal(1);
        for c in 0..4 {
            assert_eq!(deal1.cascades[c].len(), 7);
        }
        for c in 4..8 {
            assert_eq!(deal1.cascades[c].len(), 6);
        }

        let row0: Vec<String> = (0..8).map(|c| deal1.cascades[c][0].code()).collect();
        assert_eq!(row0, vec!["JD", "2D", "9H", "JC", "5D", "7H", "7C", "5H"]);

        let row1: Vec<String> = (0..8).map(|c| deal1.cascades[c][1].code()).collect();
        assert_eq!(row1, vec!["KD", "KC", "9S", "5S", "AD", "QC", "KH", "3H"]);

        let row6: Vec<String> = (0..4).map(|c| deal1.cascades[c][6].code()).collect();
        assert_eq!(row6, vec!["6S", "9C", "2H", "6H"]);

        // Exact Microsoft FreeCell Deal #11982 (the famous unsolvable deal) first row.
        let deal11982 = FreeCellEngine::deal(11982);
        let row0_11982: Vec<String> = (0..8).map(|c| deal11982.cascades[c][0].code()).collect();
        assert_eq!(
            row0_11982,
            vec!["AH", "AS", "4H", "AC", "2D", "6S", "TS", "JS"]
        );

        // Verify all 52 unique cards are present in Deal #11982.
        let all_cards: BTreeSet<String> = deal11982
            .cascades
            .iter()
            .flat_map(|col| col.iter().map(|c| c.code()))
            .collect();
        assert_eq!(all_cards.len(), 52);
    }

    #[test]
    fn freecell_supermove_capacity_and_gameplay_rules() {
        // Formula: (1 + empty_free) * 2^empty_cols
        assert_eq!(supermove_capacity(4, 0), 5);
        assert_eq!(supermove_capacity(4, 1), 10);
        assert_eq!(supermove_capacity(4, 2), 20);
        assert_eq!(supermove_capacity(0, 0), 1);
        assert_eq!(supermove_capacity(2, 3), 24);

        let mut fc = FreeCellEngine::deal(1);
        assert_eq!(fc.max_movable_cards(false), 5);

        // Move top card of cascade 0 (6S) to free cell 0.
        assert!(fc.move_cascade_to_free(0, 0).is_ok());
        assert_eq!(fc.free_cells[0], Card::parse("6S"));
        assert_eq!(fc.max_movable_cards(false), 4);

        // Occupied free cell rejects second card.
        assert_eq!(
            fc.move_cascade_to_free(1, 0),
            Err(FreeCellError::CellOccupied)
        );

        // Build a synthetic end-game state to verify supermove + safe auto-home + win.
        let mut endgame = FreeCellEngine::deal(1);
        endgame.free_cells = [None; 4];
        for c in &mut endgame.cascades {
            c.clear();
        }
        for h in &mut endgame.home_cells {
            h.clear();
        }
        // Place each suit descending K..A in columns 0..4; auto_move_safe_to_home clears all 52.
        for (i, suit) in Suit::ALL.iter().enumerate() {
            for r in (1u8..=13).rev() {
                endgame.cascades[i].push(Card::new(Rank::from_u8(r).unwrap(), *suit));
            }
        }
        // With 4 empty free cells and 4 empty cascades, moving to an empty cascade uses 3 temp cols: (1+4)*2^3 = 40.
        assert_eq!(endgame.max_movable_cards(true), 40);
        assert_eq!(endgame.auto_move_safe_to_home(), 52);
        assert!(endgame.is_won());
    }
}
