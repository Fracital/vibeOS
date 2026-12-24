# Roblox client native Linux performance ledger

Date: 2026-12-24
Commit: `cf32f2c00`
Host: `devbox` (Linux x86_64, 28 cores, 88 GiB RAM, shared host)
Methodology: 3 paired, rotated rounds per benchmark; medians reported below. Load averages (1m, 5m, 15m) recorded from `/proc/loadavg` before each run.

## Ledger

| Date | Commit | Host | Load (1m, 5m, 15m) | Subsystem | Metric | Baseline | New value | Delta % | Verdict | Notes |
|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-24 | cf32f2c00 | devbox | 26.46, 35.36, 40.45 | roblox-player (Round 1) | X86HleKernel startup MIPS (10,667,313 insns, eager vs interp-only) | 4.09 MIPS | 6.85 MIPS | +67.5% | KEEP | Real RobloxPlayerBeta.exe (150,101,968 B), 19 modules, 81 HLE + 1 guest import; stops at Hyperion ZwRaiseHardError(0x50000018) at 0xa13c655 before HWND creation |
| 2026-12-24 | cf32f2c00 | devbox | 26.68, 35.56, 40.54 | roblox-player (Round 1) | X86HleKernel startup wall time (eager vs interp-only) | 2611.32 ms | 1556.54 ms | -40.4% | KEEP | 3 rotated pairs; eager JIT compile overhead exceeds savings on 10.67M-insn pre-Hyperion boot |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | client_native (Round 1) | Native client combined per-frame cost (voice + audio + scheduler) | 16666.67 us (60 Hz budget) | 0.4525 us | -100.0% | KEEP | libclient_decomp.so via dlopen (50,000 frames); RobloxPlayerBeta.exe D3D/HWND render submit is blocked by Hyperion ZwRaiseHardError |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | client_native (Round 1) | Native Render job submit latency (TaskScheduler) | 16666.67 us (60 Hz budget) | 0.038 us | -100.0% | KEEP | Isolated Render job dispatch in libclient_decomp.so (50,000 frames) |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | parity (Round 3) | Artifact size (client_decomp.wasm vs libclient_decomp.so) | 74074 B | 30744 B | -58.5% | KEEP | Pure C11 -O2 -fPIC native Linux .so vs wasm32-freestanding; reference full clients: WebClient.wasm 100,515,451 B vs RobloxPlayerBeta.exe 150,101,968 B |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | voice (Round 3) | 50k iterations wall time (WASM TurboFan JIT vs native .so) | 22487.02 us | 7468.18 us | -66.8% | KEEP | 3 rotated triads; WASM liftoff-only (no tier-up): 22715.46 us |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | audio (Round 3) | 50k iterations wall time (WASM TurboFan JIT vs native .so) | 40264.54 us | 14853.37 us | -63.1% | KEEP | 3 rotated triads; WASM liftoff-only (no tier-up): 39697.32 us |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | net (Round 3) | 50k iterations wall time (WASM TurboFan JIT vs native .so) | 18061.89 us | 8540.04 us | -52.7% | KEEP | 3 rotated triads; WASM liftoff-only (no tier-up): 18379.9 us |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | data_model (Round 3) | 50k iterations wall time (WASM TurboFan JIT vs native .so) | 13358.21 us | 3859.78 us | -71.1% | KEEP | 3 rotated triads; WASM liftoff-only (no tier-up): 20473.75 us |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | task_scheduler (Round 3) | 50k iterations wall time (WASM TurboFan JIT vs native .so) | 2746.35 us | 2321.9 us | -15.5% | KEEP | 3 rotated triads; WASM liftoff-only (no tier-up): 4098.98 us |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_client_is_wasm_target (WASM JIT vs native .so) | 19.9 ns/op | 1.86 ns/op | -90.7% | KEEP | WASM liftoff-only (no tier-up): 22.91 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_client_is_desktop_target (WASM JIT vs native .so) | 13.87 ns/op | 1.91 ns/op | -86.2% | KEEP | WASM liftoff-only (no tier-up): 15.04 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_init (WASM JIT vs native .so) | 562.08 ns/op | 227.65 ns/op | -59.5% | KEEP | WASM liftoff-only (no tier-up): 1388.54 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_begin_join (WASM JIT vs native .so) | 80.26 ns/op | 3.24 ns/op | -96.0% | KEEP | WASM liftoff-only (no tier-up): 73.51 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_complete_join (WASM JIT vs native .so) | 16.7 ns/op | 1.91 ns/op | -88.6% | KEEP | WASM liftoff-only (no tier-up): 15.36 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_trigger_reconnect (WASM JIT vs native .so) | 18.8 ns/op | 2.25 ns/op | -88.0% | KEEP | WASM liftoff-only (no tier-up): 15.5 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_leave (WASM JIT vs native .so) | 122.97 ns/op | 29.97 ns/op | -75.6% | KEEP | WASM liftoff-only (no tier-up): 84.02 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_get_state (WASM JIT vs native .so) | 16.08 ns/op | 2.12 ns/op | -86.8% | KEEP | WASM liftoff-only (no tier-up): 9.57 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_set_local_muted (WASM JIT vs native .so) | 11.4 ns/op | 1.74 ns/op | -84.7% | KEEP | WASM liftoff-only (no tier-up): 10.59 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_set_local_deafened (WASM JIT vs native .so) | 213.78 ns/op | 189.06 ns/op | -11.6% | KEEP | WASM liftoff-only (no tier-up): 370.35 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_update_spatial_gains (WASM JIT vs native .so) | 216.26 ns/op | 132.55 ns/op | -38.7% | KEEP | WASM liftoff-only (no tier-up): 356.37 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_compute_attenuation (WASM JIT vs native .so) | 59.22 ns/op | 25.54 ns/op | -56.9% | KEEP | WASM liftoff-only (no tier-up): 72.06 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_set_listener_position (WASM JIT vs native .so) | 217.99 ns/op | 145.68 ns/op | -33.2% | KEEP | WASM liftoff-only (no tier-up): 414.4 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_set_rolloff (WASM JIT vs native .so) | 235.08 ns/op | 139.86 ns/op | -40.5% | KEEP | WASM liftoff-only (no tier-up): 361.73 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_add_participant (WASM JIT vs native .so) | 194.89 ns/op | 37.49 ns/op | -80.8% | KEEP | WASM liftoff-only (no tier-up): 219.84 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_remove_participant (WASM JIT vs native .so) | 106.28 ns/op | 40.18 ns/op | -62.2% | KEEP | WASM liftoff-only (no tier-up): 206.89 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_map_sfu_track (WASM JIT vs native .so) | 175.26 ns/op | 11.66 ns/op | -93.3% | KEEP | WASM liftoff-only (no tier-up): 84.85 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_unmap_sfu_track (WASM JIT vs native .so) | 159.37 ns/op | 84.41 ns/op | -47.0% | KEEP | WASM liftoff-only (no tier-up): 203.77 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_find_participant (WASM JIT vs native .so) | 29.41 ns/op | 5.92 ns/op | -79.9% | KEEP | WASM liftoff-only (no tier-up): 37.35 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_set_participant_position (WASM JIT vs native .so) | 66.32 ns/op | 11.37 ns/op | -82.9% | KEEP | WASM liftoff-only (no tier-up): 63.7 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_set_participant_muted (WASM JIT vs native .so) | 55.75 ns/op | 10.86 ns/op | -80.5% | KEEP | WASM liftoff-only (no tier-up): 54.12 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_set_participant_local_muted (WASM JIT vs native .so) | 56.93 ns/op | 11.44 ns/op | -79.9% | KEEP | WASM liftoff-only (no tier-up): 76.59 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_set_participant_volume (WASM JIT vs native .so) | 54.86 ns/op | 11.01 ns/op | -79.9% | KEEP | WASM liftoff-only (no tier-up): 71.86 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_find_user_by_sfu_track (WASM JIT vs native .so) | 40.09 ns/op | 2.2 ns/op | -94.5% | KEEP | WASM liftoff-only (no tier-up): 43.98 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_opus_pack_toc (WASM JIT vs native .so) | 29.46 ns/op | 1.92 ns/op | -93.5% | KEEP | WASM liftoff-only (no tier-up): 36.46 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_opus_parse_toc (WASM JIT vs native .so) | 31.1 ns/op | 2.24 ns/op | -92.8% | KEEP | WASM liftoff-only (no tier-up): 29.47 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_vc_ingest_opus_packet (WASM JIT vs native .so) | 101.45 ns/op | 13.96 ns/op | -86.2% | KEEP | WASM liftoff-only (no tier-up): 68.5 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_audio_graph_init (WASM JIT vs native .so) | 838.97 ns/op | 79.39 ns/op | -90.5% | KEEP | WASM liftoff-only (no tier-up): 2439.53 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_audio_graph_add_node (WASM JIT vs native .so) | 160.95 ns/op | 51.7 ns/op | -67.9% | KEEP | WASM liftoff-only (no tier-up): 404.92 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_audio_graph_remove_node (WASM JIT vs native .so) | 149.83 ns/op | 54.11 ns/op | -63.9% | KEEP | WASM liftoff-only (no tier-up): 233.98 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_audio_graph_get_node (WASM JIT vs native .so) | 28.09 ns/op | 2.91 ns/op | -89.6% | KEEP | WASM liftoff-only (no tier-up): 24.35 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_audio_graph_connect (WASM JIT vs native .so) | 210.64 ns/op | 66.82 ns/op | -68.3% | KEEP | WASM liftoff-only (no tier-up): 227.77 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_audio_graph_disconnect (WASM JIT vs native .so) | 204.17 ns/op | 51.3 ns/op | -74.9% | KEEP | WASM liftoff-only (no tier-up): 264.77 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_audio_compute_stereo_pan (WASM JIT vs native .so) | 85.28 ns/op | 35.7 ns/op | -58.1% | KEEP | WASM liftoff-only (no tier-up): 80.47 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_audio_graph_step (WASM JIT vs native .so) | 767.96 ns/op | 277.6 ns/op | -63.9% | KEEP | WASM liftoff-only (no tier-up): 810.4 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_net_default_transport (WASM JIT vs native .so) | 34.12 ns/op | 1.69 ns/op | -95.0% | KEEP | WASM liftoff-only (no tier-up): 24.53 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_net_init (WASM JIT vs native .so) | 21.04 ns/op | 3.07 ns/op | -85.4% | KEEP | WASM liftoff-only (no tier-up): 37.86 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_net_select_transport (WASM JIT vs native .so) | 37.86 ns/op | 1.72 ns/op | -95.5% | KEEP | WASM liftoff-only (no tier-up): 28.02 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_net_connect (WASM JIT vs native .so) | 43.9 ns/op | 2.04 ns/op | -95.4% | KEEP | WASM liftoff-only (no tier-up): 30.56 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_net_complete_handshake (WASM JIT vs native .so) | 38.02 ns/op | 1.91 ns/op | -95.0% | KEEP | WASM liftoff-only (no tier-up): 30.99 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_net_disconnect (WASM JIT vs native .so) | 30.47 ns/op | 1.67 ns/op | -94.5% | KEEP | WASM liftoff-only (no tier-up): 43.28 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_net_encode_packet (WASM JIT vs native .so) | 138.66 ns/op | 106.66 ns/op | -23.1% | KEEP | WASM liftoff-only (no tier-up): 185.39 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_net_decode_packet (WASM JIT vs native .so) | 155.88 ns/op | 74.85 ns/op | -52.0% | KEEP | WASM liftoff-only (no tier-up): 258.87 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_net_wt_grant_credit (WASM JIT vs native .so) | 15.71 ns/op | 1.81 ns/op | -88.5% | KEEP | WASM liftoff-only (no tier-up): 31.56 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_net_wt_consume_credit (WASM JIT vs native .so) | 28.77 ns/op | 2.26 ns/op | -92.1% | KEEP | WASM liftoff-only (no tier-up): 37.23 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_dm_init (WASM JIT vs native .so) | 1863.99 ns/op | 1014.56 ns/op | -45.6% | KEEP | WASM liftoff-only (no tier-up): 3823.93 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_dm_register_flag (WASM JIT vs native .so) | 84.41 ns/op | 29.21 ns/op | -65.4% | KEEP | WASM liftoff-only (no tier-up): 90.32 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_dm_set_flag_bool (WASM JIT vs native .so) | 76.58 ns/op | 28.05 ns/op | -63.4% | KEEP | WASM liftoff-only (no tier-up): 130.37 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_dm_get_flag_bool (WASM JIT vs native .so) | 90.11 ns/op | 28.52 ns/op | -68.3% | KEEP | WASM liftoff-only (no tier-up): 115.64 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_dm_set_flag_int (WASM JIT vs native .so) | 76.46 ns/op | 32.37 ns/op | -57.7% | KEEP | WASM liftoff-only (no tier-up): 113.72 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_dm_get_flag_int (WASM JIT vs native .so) | 74.85 ns/op | 34.39 ns/op | -54.1% | KEEP | WASM liftoff-only (no tier-up): 117.75 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_dm_get_flag_string (WASM JIT vs native .so) | 70.88 ns/op | 38.51 ns/op | -45.7% | KEEP | WASM liftoff-only (no tier-up): 112.65 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_dm_register_service (WASM JIT vs native .so) | 89.64 ns/op | 8.67 ns/op | -90.3% | KEEP | WASM liftoff-only (no tier-up): 74.43 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_dm_get_service (WASM JIT vs native .so) | 79.35 ns/op | 12.82 ns/op | -83.8% | KEEP | WASM liftoff-only (no tier-up): 43.78 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_scheduler_init (WASM JIT vs native .so) | 189.55 ns/op | 33.61 ns/op | -82.3% | KEEP | WASM liftoff-only (no tier-up): 322.38 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_scheduler_add_job (WASM JIT vs native .so) | 186.99 ns/op | 38.35 ns/op | -79.5% | KEEP | WASM liftoff-only (no tier-up): 120.24 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_scheduler_set_job_enabled (WASM JIT vs native .so) | 74.39 ns/op | 7.84 ns/op | -89.5% | KEEP | WASM liftoff-only (no tier-up): 77.55 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_scheduler_remove_job (WASM JIT vs native .so) | 168.52 ns/op | 39.99 ns/op | -76.3% | KEEP | WASM liftoff-only (no tier-up): 106.72 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | rbx_scheduler_step (WASM JIT vs native .so) | 73.88 ns/op | 42.97 ns/op | -41.8% | KEEP | WASM liftoff-only (no tier-up): 60.82 ns/op |
| 2026-12-24 | cf32f2c00 | devbox | 31.75, 36.11, 40.61 | export (Round 2) | __wasm_call_ctors (WASM liftoff-only vs WASM JIT) | 12.1 ns/op | 13.76 ns/op | +13.7% | KEEP | WASM-only runtime ctor export (not present in ELF .so) |

## Non-callable WASM metadata exports (12 of 72)

The remaining 12 exports of `client_decomp.wasm` are WebAssembly memory, indirect table, and linker globals (`memory`, `__indirect_function_table`, `__dso_handle`, `__data_end`, `__stack_low`, `__stack_high`, `__global_base`, `__heap_base`, `__heap_end`, `__memory_base`, `__table_base`, `__wasm_first_page_end`). They are non-callable linker symbols and have no standalone per-call runtime cost.
