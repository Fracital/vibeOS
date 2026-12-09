// Generated from guest-main.ts by bundle-guest.mjs. Do not edit.
(function() {

// src/userland/procps/top/signals.ts
	function signal_action(sig, batch) {
		if (sig === 1 && batch) return "ignore";
		if ([
			1,
			2,
			3,
			10,
			12,
			13,
			14,
			15
		].includes(sig)) return "exit";
		if ([
			20,
			21,
			22
		].includes(sig)) return "pause";
		if ([18, 28].includes(sig)) return "resize";
		if ([
			9,
			17,
			19
		].includes(sig)) return "ignore";
		return "fatal";
	}
	async function apply_signal(host, sig, batch) {
		switch (signal_action(sig, batch)) {
			case "ignore": return {
				exit: null,
				redraw: false
			};
			case "exit": return {
				exit: 0,
				redraw: false
			};
			case "resize":
				host.invalidate?.();
				return {
					exit: null,
					redraw: true
				};
			case "pause":
				if (!host.suspendSelf) throw Error("Session job control: stop/continue unavailable");
				if (!batch) await host.restore();
				await host.suspendSelf();
				if (!batch) await host.enter();
				host.invalidate?.();
				return {
					exit: null,
					redraw: true
				};
			case "fatal":
				await host.error("top: fatal signal " + sig + "\n");
				return {
					exit: 128 + sig,
					redraw: false
				};
		}
	}

// src/userland/procps/top/top_nls.ts
	const identity = (text) => text;
	const Head_nlstab = Object.create(null);
	const Desc_nlstab = Object.create(null);
	const Norm_nlstab = Object.create(null);
	const Uniq_nlstab = Object.create(null);
	function build_two_nlstabs(gettext) {
		Head_nlstab.EU_PID = gettext("PID");
		Desc_nlstab.EU_PID = gettext("Process Id");
		Head_nlstab.EU_PPD = gettext("PPID");
		Desc_nlstab.EU_PPD = gettext("Parent Process pid");
		Head_nlstab.EU_UED = gettext("UID");
		Desc_nlstab.EU_UED = gettext("Effective User Id");
		Head_nlstab.EU_UEN = gettext("USER");
		Desc_nlstab.EU_UEN = gettext("Effective User Name");
		Head_nlstab.EU_URD = gettext("RUID");
		Desc_nlstab.EU_URD = gettext("Real User Id");
		Head_nlstab.EU_URN = gettext("RUSER");
		Desc_nlstab.EU_URN = gettext("Real User Name");
		Head_nlstab.EU_USD = gettext("SUID");
		Desc_nlstab.EU_USD = gettext("Saved User Id");
		Head_nlstab.EU_USN = gettext("SUSER");
		Desc_nlstab.EU_USN = gettext("Saved User Name");
		Head_nlstab.EU_GID = gettext("GID");
		Desc_nlstab.EU_GID = gettext("Group Id");
		Head_nlstab.EU_GRP = gettext("GROUP");
		Desc_nlstab.EU_GRP = gettext("Group Name");
		Head_nlstab.EU_PGD = gettext("PGRP");
		Desc_nlstab.EU_PGD = gettext("Process Group Id");
		Head_nlstab.EU_TTY = gettext("TTY");
		Desc_nlstab.EU_TTY = gettext("Controlling Tty");
		Head_nlstab.EU_TPG = gettext("TPGID");
		Desc_nlstab.EU_TPG = gettext("Tty Process Grp Id");
		Head_nlstab.EU_SID = gettext("SID");
		Desc_nlstab.EU_SID = gettext("Session Id");
		Head_nlstab.EU_PRI = gettext("PR");
		Desc_nlstab.EU_PRI = gettext("Priority");
		Head_nlstab.EU_NCE = gettext("NI");
		Desc_nlstab.EU_NCE = gettext("Nice Value");
		Head_nlstab.EU_THD = gettext("nTH");
		Desc_nlstab.EU_THD = gettext("Number of Threads");
		Head_nlstab.EU_CPN = gettext("P");
		Desc_nlstab.EU_CPN = gettext("Last Used Cpu (SMP)");
		Head_nlstab.EU_CPU = gettext("%CPU");
		Desc_nlstab.EU_CPU = gettext("CPU Usage");
		Head_nlstab.EU_TME = gettext("TIME");
		Desc_nlstab.EU_TME = gettext("CPU Time");
		Head_nlstab.EU_TM2 = gettext("TIME+");
		Desc_nlstab.EU_TM2 = gettext("CPU Time, hundredths");
		Head_nlstab.EU_MEM = gettext("%MEM");
		Desc_nlstab.EU_MEM = gettext("Memory Usage (RES)");
		Head_nlstab.EU_VRT = gettext("VIRT");
		Desc_nlstab.EU_VRT = gettext("Virtual Image (KiB)");
		Head_nlstab.EU_SWP = gettext("SWAP");
		Desc_nlstab.EU_SWP = gettext("Swapped Size (KiB)");
		Head_nlstab.EU_RES = gettext("RES");
		Desc_nlstab.EU_RES = gettext("Resident Size (KiB)");
		Head_nlstab.EU_COD = gettext("CODE");
		Desc_nlstab.EU_COD = gettext("Code Size (KiB)");
		Head_nlstab.EU_DAT = gettext("DATA");
		Desc_nlstab.EU_DAT = gettext("Data+Stack (KiB)");
		Head_nlstab.EU_SHR = gettext("SHR");
		Desc_nlstab.EU_SHR = gettext("Shared Memory (KiB)");
		Head_nlstab.EU_FL1 = gettext("nMaj");
		Desc_nlstab.EU_FL1 = gettext("Major Page Faults");
		Head_nlstab.EU_FL2 = gettext("nMin");
		Desc_nlstab.EU_FL2 = gettext("Minor Page Faults");
		Head_nlstab.EU_DRT = gettext("nDRT");
		Desc_nlstab.EU_DRT = gettext("Dirty Pages Count");
		Head_nlstab.EU_STA = gettext("S");
		Desc_nlstab.EU_STA = gettext("Process Status");
		Head_nlstab.EU_CMD = gettext("COMMAND");
		Desc_nlstab.EU_CMD = gettext("Command Name/Line");
		Head_nlstab.EU_WCH = gettext("WCHAN");
		Desc_nlstab.EU_WCH = gettext("Sleeping in Function");
		Head_nlstab.EU_FLG = gettext("Flags");
		Desc_nlstab.EU_FLG = gettext("Task Flags <sched.h>");
		Head_nlstab.EU_CGR = gettext("CGROUPS");
		Desc_nlstab.EU_CGR = gettext("Control Groups");
		Head_nlstab.EU_SGD = gettext("SUPGIDS");
		Desc_nlstab.EU_SGD = gettext("Supp Groups IDs");
		Head_nlstab.EU_SGN = gettext("SUPGRPS");
		Desc_nlstab.EU_SGN = gettext("Supp Groups Names");
		Head_nlstab.EU_TGD = gettext("TGID");
		Desc_nlstab.EU_TGD = gettext("Thread Group Id");
		Head_nlstab.EU_OOA = gettext("OOMa");
		Desc_nlstab.EU_OOA = gettext("OOMEM Adjustment");
		Head_nlstab.EU_OOM = gettext("OOMs");
		Desc_nlstab.EU_OOM = gettext("OOMEM Score current");
		Head_nlstab.EU_ENV = gettext("ENVIRON");
		Desc_nlstab.EU_ENV = gettext("Environment vars");
		Head_nlstab.EU_FV1 = gettext("vMj");
		Desc_nlstab.EU_FV1 = gettext("Major Faults delta");
		Head_nlstab.EU_FV2 = gettext("vMn");
		Desc_nlstab.EU_FV2 = gettext("Minor Faults delta");
		Head_nlstab.EU_USE = gettext("USED");
		Desc_nlstab.EU_USE = gettext("Res+Swap Size (KiB)");
		Head_nlstab.EU_NS1 = gettext("nsIPC");
		Desc_nlstab.EU_NS1 = gettext("IPC namespace Inode");
		Head_nlstab.EU_NS2 = gettext("nsMNT");
		Desc_nlstab.EU_NS2 = gettext("MNT namespace Inode");
		Head_nlstab.EU_NS3 = gettext("nsNET");
		Desc_nlstab.EU_NS3 = gettext("NET namespace Inode");
		Head_nlstab.EU_NS4 = gettext("nsPID");
		Desc_nlstab.EU_NS4 = gettext("PID namespace Inode");
		Head_nlstab.EU_NS5 = gettext("nsUSER");
		Desc_nlstab.EU_NS5 = gettext("USER namespace Inode");
		Head_nlstab.EU_NS6 = gettext("nsUTS");
		Desc_nlstab.EU_NS6 = gettext("UTS namespace Inode");
		Head_nlstab.EU_LXC = gettext("LXC");
		Desc_nlstab.EU_LXC = gettext("LXC container name");
		Head_nlstab.EU_RZA = gettext("RSan");
		Desc_nlstab.EU_RZA = gettext("RES Anonymous (KiB)");
		Head_nlstab.EU_RZF = gettext("RSfd");
		Desc_nlstab.EU_RZF = gettext("RES File-based (KiB)");
		Head_nlstab.EU_RZL = gettext("RSlk");
		Desc_nlstab.EU_RZL = gettext("RES Locked (KiB)");
		Head_nlstab.EU_RZS = gettext("RSsh");
		Desc_nlstab.EU_RZS = gettext("RES Shared (KiB)");
		Head_nlstab.EU_CGN = gettext("CGNAME");
		Desc_nlstab.EU_CGN = gettext("Control Group name");
		Head_nlstab.EU_NMA = gettext("NU");
		Desc_nlstab.EU_NMA = gettext("Last Used NUMA node");
		Head_nlstab.EU_LID = gettext("LOGID");
		Desc_nlstab.EU_LID = gettext("Login User Id");
		Head_nlstab.EU_EXE = gettext("EXE");
		Desc_nlstab.EU_EXE = gettext("Executable Path");
		Head_nlstab.EU_RSS = gettext("RSS");
		Desc_nlstab.EU_RSS = gettext("Res Mem (smaps), KiB");
		Head_nlstab.EU_PSS = gettext("PSS");
		Desc_nlstab.EU_PSS = gettext("Proportion RSS,  KiB");
		Head_nlstab.EU_PZA = gettext("PSan");
		Desc_nlstab.EU_PZA = gettext("Proportion Anon, KiB");
		Head_nlstab.EU_PZF = gettext("PSfd");
		Desc_nlstab.EU_PZF = gettext("Proportion File, KiB");
		Head_nlstab.EU_PZS = gettext("PSsh");
		Desc_nlstab.EU_PZS = gettext("Proportion Shrd, KiB");
		Head_nlstab.EU_USS = gettext("USS");
		Desc_nlstab.EU_USS = gettext("Unique RSS, KiB");
		Head_nlstab.EU_IRB = gettext("ioR");
		Desc_nlstab.EU_IRB = gettext("I/O Bytes Read");
		Head_nlstab.EU_IRO = gettext("ioRop");
		Desc_nlstab.EU_IRO = gettext("I/O Read Operations");
		Head_nlstab.EU_IWB = gettext("ioW");
		Desc_nlstab.EU_IWB = gettext("I/O Bytes Written");
		Head_nlstab.EU_IWO = gettext("ioWop");
		Desc_nlstab.EU_IWO = gettext("I/O Write Operations");
		Head_nlstab.EU_AGI = gettext("AGID");
		Desc_nlstab.EU_AGI = gettext("Autogroup Identifier");
		Head_nlstab.EU_AGN = gettext("AGNI");
		Desc_nlstab.EU_AGN = gettext("Autogroup Nice Value");
		Head_nlstab.EU_TM3 = gettext("STARTED");
		Desc_nlstab.EU_TM3 = gettext("Start Time from boot");
		Head_nlstab.EU_TM4 = gettext("ELAPSED");
		Desc_nlstab.EU_TM4 = gettext("Elapsed Running Time");
		Head_nlstab.EU_CUU = gettext("%CUU");
		Desc_nlstab.EU_CUU = gettext("CPU Utilization");
		Head_nlstab.EU_CUC = gettext("%CUC");
		Desc_nlstab.EU_CUC = gettext("Utilization + child");
		Head_nlstab.EU_NS7 = gettext("nsCGROUP");
		Desc_nlstab.EU_NS7 = gettext("CGRP namespace Inode");
		Head_nlstab.EU_NS8 = gettext("nsTIME");
		Desc_nlstab.EU_NS8 = gettext("TIME namespace Inode");
	}
	function build_norm_nlstab(gettext) {
		Norm_nlstab.EXIT_signals_fmt = gettext("	signal %d (%s) was caught by %s, please\n	send bug reports to <procps@freelists.org>\n");
		Norm_nlstab.HELP_cmdline_fmt = "\nUsage:\n %s [options]\n\nOptions:\n -b, --batch-mode                run in non-interactive batch mode\n -c, --cmdline-toggle            reverse last remembered 'c' state\n -d, --delay =SECS [.TENTHS]     iterative delay as SECS [.TENTHS]\n -E, --scale-summary-mem =SCALE  set mem as: k,m,g,t,p,e for SCALE\n -e, --scale-task-mem =SCALE     set mem with: k,m,g,t,p for SCALE\n -H, --threads-show              show tasks plus all their threads\n -i, --idle-toggle               reverse last remembered 'i' state\n -n, --iterations =NUMBER        exit on maximum iterations NUMBER\n -O, --list-fields               output all field names, then exit\n -o, --sort-override =FIELD      force sorting on this named FIELD\n -p, --pid =PIDLIST              monitor only the tasks in PIDLIST\n -S, --accum-time-toggle         reverse last remembered 'S' state\n -s, --secure-mode               run with secure mode restrictions\n -U, --filter-any-user =USER     show only processes owned by USER\n -u, --filter-only-euser =USER   show only processes owned by USER\n -w, --width [=COLUMNS]          change print width [,use COLUMNS]\n -1, --single-cpu-toggle         reverse last remembered '1' state\n\n -h, --help                      display this help text, then exit\n -V, --version                   output version information & exit\n\nFor more details see top(1).";
		Norm_nlstab.BAD_delayint_fmt = gettext("bad delay interval '%s'");
		Norm_nlstab.BAD_niterate_fmt = gettext("bad iterations argument '%s'");
		Norm_nlstab.LIMIT_exceed_fmt = gettext("pid limit (%d) exceeded");
		Norm_nlstab.BAD_mon_pids_fmt = gettext("bad pid '%s'");
		Norm_nlstab.MISSING_args_fmt = gettext("-%c argument missing");
		Norm_nlstab.BAD_widtharg_fmt = gettext("bad width arg '%s'");
		Norm_nlstab.UNKNOWN_opts_fmt = gettext("unknown option '%s'");
		Norm_nlstab.DELAY_secure_txt = gettext("-d disallowed in \"secure\" mode");
		Norm_nlstab.DELAY_badarg_txt = gettext("-d requires positive argument");
		Norm_nlstab.ON_word_only_txt = gettext("On");
		Norm_nlstab.OFF_one_word_txt = gettext("Off");
		Norm_nlstab.VERSION_opts_fmt = gettext("%s from %s");
		Norm_nlstab.FOREST_modes_fmt = gettext("Forest mode %s");
		Norm_nlstab.FAIL_tty_get_txt = gettext("failed tty get");
		Norm_nlstab.FAIL_tty_set_fmt = gettext("failed tty set: %s");
		Norm_nlstab.CHOOSE_group_txt = gettext("Choose field group (1 - 4)");
		Norm_nlstab.DISABLED_cmd_txt = gettext("Command disabled, 'A' mode required");
		Norm_nlstab.DISABLED_win_fmt = gettext("Command disabled, activate %s with '-' or '_'");
		Norm_nlstab.COLORS_nomap_txt = gettext("No colors to map!");
		Norm_nlstab.FAIL_rc_open_fmt = gettext("Failed '%s' open: %s");
		Norm_nlstab.WRITE_rcfile_fmt = gettext("Wrote configuration to '%s'");
		Norm_nlstab.DELAY_change_fmt = gettext("Change delay from %.1f to");
		Norm_nlstab.THREADS_show_fmt = gettext("Show threads %s");
		Norm_nlstab.IRIX_curmode_fmt = gettext("Irix mode %s");
		Norm_nlstab.GET_pid2kill_fmt = gettext("PID to signal/kill [default pid = %d]");
		Norm_nlstab.GET_sigs_num_fmt = gettext("Send pid %d signal [%d/sigterm]");
		Norm_nlstab.FAIL_signals_fmt = gettext("Failed signal pid '%d' with '%d': %s");
		Norm_nlstab.BAD_signalid_txt = gettext("Invalid signal");
		Norm_nlstab.GET_pid2nice_fmt = gettext("PID to renice [default pid = %d]");
		Norm_nlstab.GET_nice_num_fmt = gettext("Renice PID %d to value");
		Norm_nlstab.FAIL_re_nice_fmt = gettext("Failed renice of PID %d to %d: %s");
		Norm_nlstab.NAME_windows_fmt = gettext("Rename window '%s' to (1-3 chars)");
		Norm_nlstab.TIME_accumed_fmt = gettext("Cumulative time %s");
		Norm_nlstab.GET_max_task_fmt = gettext("Maximum tasks = %d, change to (0 is unlimited)");
		Norm_nlstab.BAD_max_task_txt = gettext("Invalid maximum");
		Norm_nlstab.GET_user_ids_txt = gettext("Which user (blank for all)");
		Norm_nlstab.UNKNOWN_cmds_txt = gettext("Unknown command - try 'h' for help");
		Norm_nlstab.SCROLL_coord_fmt = gettext("scroll coordinates: y = %d/%d (tasks), x = %d/%d (fields)");
		Norm_nlstab.FAIL_alloc_c_txt = gettext("failed memory allocate");
		Norm_nlstab.FAIL_alloc_r_txt = gettext("failed memory re-allocate");
		Norm_nlstab.BAD_numfloat_txt = gettext("Unacceptable floating point");
		Norm_nlstab.BAD_username_txt = gettext("Invalid user");
		Norm_nlstab.FOREST_views_txt = gettext("forest view");
		Norm_nlstab.FAIL_widepid_txt = gettext("failed pid maximum size test");
		Norm_nlstab.FAIL_widecpu_txt = gettext("failed number of cpus test");
		Norm_nlstab.RC_bad_files_fmt = gettext("incompatible rcfile, you should delete '%s'");
		Norm_nlstab.RC_bad_entry_fmt = gettext("window entry #%d corrupt, please delete '%s'");
		Norm_nlstab.NOT_onsecure_txt = gettext("Unavailable in secure mode");
		Norm_nlstab.NOT_smp_cpus_txt = gettext("Only 1 cpu detected");
		Norm_nlstab.BAD_integers_txt = gettext("Unacceptable integer");
		Norm_nlstab.SELECT_clash_txt = gettext("conflicting process selections (U/p/u)");
		Norm_nlstab.AMT_kilobyte_txt = gettext("KiB");
		Norm_nlstab.AMT_megabyte_txt = gettext("MiB");
		Norm_nlstab.AMT_gigabyte_txt = gettext("GiB");
		Norm_nlstab.AMT_terabyte_txt = gettext("TiB");
		Norm_nlstab.AMT_petabyte_txt = gettext("PiB");
		Norm_nlstab.AMT_exxabyte_txt = gettext("EiB");
		Norm_nlstab.WORD_threads_txt = gettext("Threads");
		Norm_nlstab.WORD_process_txt = gettext("Tasks");
		Norm_nlstab.WORD_allcpus_txt = gettext("%Cpu(s):");
		Norm_nlstab.WORD_eachcpu_fmt = gettext("%%Cp%c%-3d:");
		Norm_nlstab.WORD_another_txt = gettext("another ");
		Norm_nlstab.FIND_no_next_txt = gettext("Locate next inactive, use \"L\"");
		Norm_nlstab.GET_find_str_txt = gettext("Locate string");
		Norm_nlstab.FIND_no_find_fmt = gettext("%s\"%s\" not found");
		Norm_nlstab.XTRA_fixwide_fmt = gettext("width incr is %d, change to (0 default, -1 auto)");
		Norm_nlstab.XTRA_warncfg_txt = gettext("rcfile has inspect/other-filter error(s), save anyway?");
		Norm_nlstab.XTRA_badflds_fmt = gettext("unrecognized field name '%s'");
		Norm_nlstab.XTRA_winsize_txt = gettext("even using field names only, window is now too small");
		Norm_nlstab.YINSP_demo01_txt = gettext("Open Files");
		Norm_nlstab.YINSP_demo02_txt = gettext("NUMA Info");
		Norm_nlstab.YINSP_demo03_txt = gettext("Log");
		Norm_nlstab.YINSP_deqfmt_txt = gettext("the '=' key will eventually show the actual file read or command(s) executed ...");
		Norm_nlstab.YINSP_deqtyp_txt = gettext("demo");
		Norm_nlstab.YINSP_dstory_txt = gettext("This is simulated output representing the contents of some file or the output\nfrom some command.  Exactly which commands and/or files are solely up to you.\n\nAlthough this text is for information purposes only, it can still be scrolled\nand searched like real output will be.  You are encouraged to experiment with\nthose features as explained in the prologue above.\n\nTo enable real Inspect functionality, entries must be added to the end of the\ntop personal personal configuration file.  You could use your favorite editor\nto accomplish this, taking care not to disturb existing entries.\n\nAnother way to add entries is illustrated below, but it risks overwriting the\nrcfile.  Redirected echoes must not replace (>) but append (>>) to that file.\n\n  /bin/echo -e \"pipe\\tOpen Files\\tlsof -P -p %d 2>&1\" >> ~/.toprc\n  /bin/echo -e \"file\\tNUMA Info\\t/proc/%d/numa_maps\" >> ~/.toprc\n  /bin/echo -e \"pipe\\tLog\\ttail -n200 /var/log/syslog | sort -Mr\" >> ~/.toprc\n\nIf you don't know the location or name of the top rcfile, use the 'W' command\nand note those details.  After backing up the current rcfile, try issuing the\nabove echoes exactly as shown, replacing '.toprc' as appropriate.  The safest\napproach would be to use copy then paste to avoid any typing mistakes.\n\nFinally, restart top to reveal what actual Inspect entries combined with this\nnew command can offer.  The possibilities are endless, especially considering\nthat 'pipe' type entries can include shell scripts too!\n\nFor additional important information, please consult the top(1) man document.\nThen, enhance top with your very own customized 'file' and/or 'pipe' entries.\n\nEnjoy!\n");
		Norm_nlstab.YINSP_noent1_txt = gettext("to enable 'Y' press <Enter> then type 'W' and restart top");
		Norm_nlstab.YINSP_noent2_txt = gettext("to enable 'Y' please consult the top man page (press Enter)");
		Norm_nlstab.YINSP_failed_fmt = gettext("Selection failed with: %s\n");
		Norm_nlstab.YINSP_pidbad_fmt = gettext("unable to inspect, pid %d not found");
		Norm_nlstab.YINSP_pidsee_fmt = gettext("inspect at PID [default pid = %d]");
		Norm_nlstab.YINSP_status_fmt = gettext("%s: %*d-%-*d lines, %*d-%*d columns, %lu bytes read");
		Norm_nlstab.YINSP_waitin_txt = gettext("patience please, working ...");
		Norm_nlstab.YINSP_workin_txt = gettext("working, use Ctrl-C to end ...");
		Norm_nlstab.OSEL_prompts_fmt = gettext("add filter #%d (%s) as: [!]FLD?VAL");
		Norm_nlstab.OSEL_casenot_txt = gettext("ignoring case");
		Norm_nlstab.OSEL_caseyes_txt = gettext("case sensitive");
		Norm_nlstab.OSEL_errdups_txt = gettext("duplicate filter was ignored");
		Norm_nlstab.OSEL_errdelm_fmt = gettext("'%s' filter delimiter is missing");
		Norm_nlstab.OSEL_errvalu_fmt = gettext("'%s' filter value is missing");
		Norm_nlstab.WORD_include_txt = gettext("include");
		Norm_nlstab.WORD_exclude_txt = gettext("exclude");
		Norm_nlstab.OSEL_statlin_fmt = gettext("<Enter> to resume, filters: %s");
		Norm_nlstab.WORD_noneone_txt = gettext("none");
		Norm_nlstab.NUMA_nodenam_fmt = gettext("%%Node%-2d:");
		Norm_nlstab.NUMA_nodeget_fmt = gettext("expand which numa node (0-%d)");
		Norm_nlstab.NUMA_nodebad_txt = gettext("invalid numa node");
		Norm_nlstab.NUMA_nodenot_txt = gettext("sorry, NUMA extensions unavailable");
		Norm_nlstab.WORD_abv_mem_txt = gettext("Mem ");
		Norm_nlstab.WORD_abv_swp_txt = gettext("Swap");
		Norm_nlstab.LIB_errormem_fmt = gettext("library failed memory statistics, at %d: %s");
		Norm_nlstab.LIB_errorcpu_fmt = gettext("library failed cpu statistics, at %d: %s");
		Norm_nlstab.LIB_errorpid_fmt = gettext("library failed pids statistics, at %d: %s");
		Norm_nlstab.BAD_memscale_fmt = gettext("bad memory scaling arg '%s'");
		Norm_nlstab.XTRA_vforest_fmt = gettext("PID to collapse/expand [default pid = %d]");
		Norm_nlstab.XTRA_modebad_txt = gettext("wrong mode, command inactive");
		Norm_nlstab.XTRA_warnold_txt = gettext("saving prevents older top from reading, save anyway?");
		Norm_nlstab.X_SEMAPHORES_fmt = gettext("failed sem_init() at %d: %s");
		Norm_nlstab.X_THREADINGS_fmt = gettext("failed pthread_create() at %d: %s");
		Norm_nlstab.X_RESTRICTED_txt = gettext("sorry, restricted namespace with reduced functionality");
		Norm_nlstab.AGNI_valueof_fmt = gettext("set pid %d AGNI value to");
		Norm_nlstab.AGNI_invalid_txt = gettext("valid AGNI range is -20 to +19");
		Norm_nlstab.AGNI_notopen_fmt = gettext("autogroup open failed, %s");
		Norm_nlstab.AGNI_nowrite_fmt = gettext("autogroup write failed, %s");
		Norm_nlstab.X_BOT_cmdlin_fmt = gettext("command line for pid %d, %s");
		Norm_nlstab.X_BOT_ctlgrp_fmt = gettext("control groups for pid %d, %s");
		Norm_nlstab.X_BOT_envirn_fmt = gettext("environment for pid %d, %s");
		Norm_nlstab.X_BOT_namesp_fmt = gettext("namespaces for pid %d, %s");
		Norm_nlstab.X_BOT_nodata_txt = gettext("n/a");
		Norm_nlstab.X_BOT_supgrp_fmt = gettext("supplementary groups for pid %d, %s");
		Norm_nlstab.X_BOT_msglog_txt = gettext("message log, last 10 messages:");
	}
	function build_uniq_nlstab(gettext) {
		Uniq_nlstab.KEYS_helpbas_fmt = gettext("Help for Interactive Commands~2 - %s\nWindow ~1%s~6: ~1Cumulative mode ~3%s~2.  ~1System~6: ~1Delay ~3%.1f secs~2; ~1Secure mode ~3%s~2.\n\n  Z~5,~1B~5,E,e   Global: '~1Z~2' colors; '~1B~2' bold; '~1E~2'/'~1e~2' summary/task memory scale\n  l,t,m,I,0 Toggle: '~1l~2' load avg; '~1t~2' task/cpu; '~1m~2' memory; '~1I~2' Irix; '~10~2' zeros\n  1,2,3,4,5 Toggle: '~11~2/~12~2/~13~2' cpu/numa views; '~14~2' cpus abreast; '~15~2' P/E-cores\n  f,X       Fields: '~1f~2' add/remove/order/sort; '~1X~2' increase fixed-width fields\n\n  L,&,<,> . Locate: '~1L~2'/'~1&~2' find/again; Move sort column: '~1<~2'/'~1>~2' left/right\n  R,H,J,C . Toggle: '~1R~2' Sort; '~1H~2' Threads; '~1J~2' Num justify; '~1C~2' Coordinates\n  c,i,S,j . Toggle: '~1c~2' Cmd name/line; '~1i~2' Idle; '~1S~2' Time; '~1j~2' Str justify\n  x~5,~1y~5     . Toggle highlights: '~1x~2' sort field; '~1y~2' running tasks\n  z~5,~1b~5     . Toggle: '~1z~2' color/mono; '~1b~2' bold/reverse (only if 'x' or 'y')\n  u,U,o,O . Filter by: '~1u~2'/'~1U~2' effective/any user; '~1o~2'/'~1O~2' other criteria\n  n,#,^O  . Set: '~1n~2'/'~1#~2' max tasks displayed; Show: ~1Ctrl~2+'~1O~2' other filter(s)\n  V,v,F   . Toggle: '~1V~2' forest view; '~1v~2' hide/show children; '~1F~2' keep focused\n\n%s  ^G,K,N,U  View: ctl groups ~1^G~2; cmdline ~1^K~2; environment ~1^N~2; supp groups ~1^U~2\n  Y,!,^E,P  Inspect '~1Y~2'; Combine Cpus '~1!~2'; Scale time ~1^E~2; View namespaces ~1^P~2\n  W,q       Write config file '~1W~2'; Quit '~1q~2'\n          ( commands shown with '.' require a ~1visible~2 task display ~1window~2 ) \nPress '~1h~2' or '~1?~2' for help with ~1Windows~2,\nType 'q' or <Esc> to continue ");
		Uniq_nlstab.WINDOWS_help_fmt = gettext("Help for Windows / Field Groups~2 - \"Current Window\" = ~1 %s ~6\n\n. Use multiple ~1windows~2, each with separate config opts (color,fields,sort,etc)\n. The 'current' window controls the ~1Summary Area~2 and responds to your ~1Commands~2\n  . that window's ~1task display~2 can be turned ~1Off~2 & ~1On~2, growing/shrinking others\n  . with ~1NO~2 task display, some commands will be ~1disabled~2 ('i','R','n','c', etc)\n    until a ~1different window~2 has been activated, making it the 'current' window\n. You ~1change~2 the 'current' window by: ~1 1~2) cycling forward/backward;~1 2~2) choosing\n  a specific field group; or~1 3~2) exiting the color mapping or fields screens\n. Commands ~1available anytime   -------------~2\n    A       . Alternate display mode toggle, show ~1Single~2 / ~1Multiple~2 windows\n    g       . Choose another field group and make it 'current', or change now\n              by selecting a number from: ~1 1~2 =%s;~1 2~2 =%s;~1 3~2 =%s; or~1 4~2 =%s\n. Commands ~1requiring~2 '~1A~2' mode~1  -------------~2\n    G       . Change the ~1Name~5 of the 'current' window/field group\n ~1*~4  a , w   . Cycle through all four windows:  '~1a~5' Forward; '~1w~5' Backward\n ~1*~4  - , _   . Show/Hide:  '~1-~5' ~1Current~2 window; '~1_~5' all ~1Visible~2/~1Invisible~2\n  The screen will be divided evenly between task displays.  But you can make\n  some ~1larger~2 or ~1smaller~2, using '~1n~2' and '~1i~2' commands.  Then later you could:\n ~1*~4  = , +   . Rebalance tasks:  '~1=~5' ~1Current~2 window; '~1+~5' ~1Every~2 window\n              (this also forces the ~1current~2 or ~1every~2 window to become visible)\n\nIn '~1A~2' mode, '~1*~4' keys are your ~1essential~2 commands.  Please try the '~1a~2' and '~1w~2'\ncommands plus the 'g' sub-commands NOW.  Press <Enter> to make 'Current' ");
		Uniq_nlstab.COLOR_custom_fmt = gettext("Help for color mapping~2 - \"Current Window\" = ~1 %s ~6\n\n   color - 04:25:44 up 8 days, 50 min,  7 users,  load average:\n   Tasks:~3  64 ~2total,~3   2 ~3running,~3  62 ~2sleeping,~3   0 ~2stopped,~3\n   %%Cpu(s):~3  76.5 ~2user,~3  11.2 ~2system,~3   0.0 ~2nice,~3  12.3 ~2idle~3\n   ~1 Nasty Message! ~4  -or-  ~1Input Prompt~5\n   ~1  PID TTY     PR  NI %%CPU    TIME+   VIRT SWAP S COMMAND    ~6\n   17284 ~8pts/2  ~7  8   0  0.0   0:00.75  1380    0 S /bin/bash   ~8\n   ~1 8601 pts/1    7 -10  0.4   0:00.03   916    0 R color -b -z~7\n   11005 ~8?      ~7  9   0  0.0   0:02.50  2852 1008 S amor -sessi~8\n   available toggles: ~1B~2 =disable bold globally (~1%s~2),\n       ~1z~2 =color/mono (~1%s~2), ~1b~2 =tasks \"bold\"/reverse (~1%s~2)\n\n1) Select a ~1target~2 as an upper case letter, ~1current target~2 is ~1 %c ~4:\n   S~2 = Summary Data,~1  M~2 = Messages/Prompts,\n   H~2 = Column Heads,~1  T~2 = Task Information\n2) Select a ~1color~2 as a number or use the up/down arrow keys\n   to raise/lower the %d colors value, ~1current color~2 is ~1 %d ~4:\n   0~2 = black,~1  1~2 = red,    ~1  2~2 = green,~1  3~2 = yellow,\n   4~2 = blue, ~1  5~2 = magenta,~1  6~2 = cyan, ~1  7~2 = white\n\n3) Then use these keys when finished:\n   'q' or <Esc> to abort changes to window '~1%s~2'\n   'a' or 'w' to commit & change another, <Enter> to commit and end ");
		Uniq_nlstab.KEYS_helpext_fmt = gettext("  d,k,r,^R '~1d~2' set delay; '~1k~2' kill; '~1r~2' renice; ~1Ctrl~2+'~1R~2' renice autogroup\n");
		Uniq_nlstab.FIELD_header_fmt = gettext("Fields Management~2 for window ~1%s~6, whose current sort field is ~1%s~2\n   Navigate with Up/Dn, Right selects for move then <Enter> or Left commits,\n   'd' or <Space> toggles display, 's' sets sort.  Use 'q' or <Esc> to end!\n");
		Uniq_nlstab.STATE_line_1_fmt = gettext("%s:~3 %3u ~2total,~3 %3u ~2running,~3 %3u ~2sleeping,~3 %3u ~2stopped,~3 %3u ~2zombie~3\n");
		Uniq_nlstab.STATE_lin2x6_fmt = gettext("%s~3 %#5.1f ~2us,~3 %#5.1f ~2sy,~3 %#5.1f ~2ni,~3 %#5.1f ~2id,~3 %#5.1f ~2wa,~3 %#5.1f ~2hi,~3 %#5.1f ~2si~3 ~1");
		Uniq_nlstab.STATE_lin2x7_fmt = gettext("%s~3%#5.1f ~2us,~3%#5.1f ~2sy,~3%#5.1f ~2ni,~3%#5.1f ~2id,~3%#5.1f ~2wa,~3%#5.1f ~2hi,~3%#5.1f ~2si,~3%#5.1f ~2st~3 ~1");
		Uniq_nlstab.MEMORY_line1_fmt = gettext("%s %s:~3 %9.9s~2total,~3 %9.9s~2free,~3 %9.9s~2used,~3 %9.9s~2buff/cache~3 ~1    ");
		Uniq_nlstab.MEMORY_line2_fmt = gettext("%s %s:~3 %9.9s~2total,~3 %9.9s~2free,~3 %9.9s~2used.~3 %9.9s~2avail %s~3");
		Uniq_nlstab.YINSP_hdsels_fmt = gettext("Inspection~2 Pause at: pid ~1%d~6, running ~1%s~6\nUse~2:  left/right then <Enter> to ~1select~5 an option; 'q' or <Esc> to ~1end~5 !\nOptions~2: ~1%s\n");
		Uniq_nlstab.YINSP_hdview_fmt = gettext("Inspection~2 View at pid: ~1%s~3, running ~1%s~3.  Locating: ~1%s~6\nUse~2:  left/right/up/down/etc to ~1navigate~5 the output; 'L'/'&' to ~1locate~5/~1next~5.\nOr~2:   <Enter> to ~1select another~5; 'q' or <Esc> to ~1end~5 !\n");
	}
	function initialize_nls(gettext = identity, validate = false) {
		build_two_nlstabs(gettext);
		build_norm_nlstab(gettext);
		build_uniq_nlstab(gettext);
		if (validate) {
			const tables = {
				Head: Head_nlstab,
				Desc: Desc_nlstab,
				Norm: Norm_nlstab,
				Uniq: Uniq_nlstab
			};
			for (const [i, key] of [
				"EU_PID",
				"EU_PPD",
				"EU_UED",
				"EU_UEN",
				"EU_URD",
				"EU_URN",
				"EU_USD",
				"EU_USN",
				"EU_GID",
				"EU_GRP",
				"EU_PGD",
				"EU_TTY",
				"EU_TPG",
				"EU_SID",
				"EU_PRI",
				"EU_NCE",
				"EU_THD",
				"EU_CPN",
				"EU_CPU",
				"EU_TME",
				"EU_TM2",
				"EU_MEM",
				"EU_VRT",
				"EU_SWP",
				"EU_RES",
				"EU_COD",
				"EU_DAT",
				"EU_SHR",
				"EU_FL1",
				"EU_FL2",
				"EU_DRT",
				"EU_STA",
				"EU_CMD",
				"EU_WCH",
				"EU_FLG",
				"EU_CGR",
				"EU_SGD",
				"EU_SGN",
				"EU_TGD",
				"EU_OOA",
				"EU_OOM",
				"EU_ENV",
				"EU_FV1",
				"EU_FV2",
				"EU_USE",
				"EU_NS1",
				"EU_NS2",
				"EU_NS3",
				"EU_NS4",
				"EU_NS5",
				"EU_NS6",
				"EU_LXC",
				"EU_RZA",
				"EU_RZF",
				"EU_RZL",
				"EU_RZS",
				"EU_CGN",
				"EU_NMA",
				"EU_LID",
				"EU_EXE",
				"EU_RSS",
				"EU_PSS",
				"EU_PZA",
				"EU_PZF",
				"EU_PZS",
				"EU_USS",
				"EU_IRB",
				"EU_IRO",
				"EU_IWB",
				"EU_IWO",
				"EU_AGI",
				"EU_AGN",
				"EU_TM3",
				"EU_TM4",
				"EU_CUU",
				"EU_CUC",
				"EU_NS7",
				"EU_NS8"
			].entries()) if (!tables.Head[key]) throw new Error(`\tHead_nlstab[${i}] == NULL\n`);
			for (const [i, key] of [
				"EU_PID",
				"EU_PPD",
				"EU_UED",
				"EU_UEN",
				"EU_URD",
				"EU_URN",
				"EU_USD",
				"EU_USN",
				"EU_GID",
				"EU_GRP",
				"EU_PGD",
				"EU_TTY",
				"EU_TPG",
				"EU_SID",
				"EU_PRI",
				"EU_NCE",
				"EU_THD",
				"EU_CPN",
				"EU_CPU",
				"EU_TME",
				"EU_TM2",
				"EU_MEM",
				"EU_VRT",
				"EU_SWP",
				"EU_RES",
				"EU_COD",
				"EU_DAT",
				"EU_SHR",
				"EU_FL1",
				"EU_FL2",
				"EU_DRT",
				"EU_STA",
				"EU_CMD",
				"EU_WCH",
				"EU_FLG",
				"EU_CGR",
				"EU_SGD",
				"EU_SGN",
				"EU_TGD",
				"EU_OOA",
				"EU_OOM",
				"EU_ENV",
				"EU_FV1",
				"EU_FV2",
				"EU_USE",
				"EU_NS1",
				"EU_NS2",
				"EU_NS3",
				"EU_NS4",
				"EU_NS5",
				"EU_NS6",
				"EU_LXC",
				"EU_RZA",
				"EU_RZF",
				"EU_RZL",
				"EU_RZS",
				"EU_CGN",
				"EU_NMA",
				"EU_LID",
				"EU_EXE",
				"EU_RSS",
				"EU_PSS",
				"EU_PZA",
				"EU_PZF",
				"EU_PZS",
				"EU_USS",
				"EU_IRB",
				"EU_IRO",
				"EU_IWB",
				"EU_IWO",
				"EU_AGI",
				"EU_AGN",
				"EU_TM3",
				"EU_TM4",
				"EU_CUU",
				"EU_CUC",
				"EU_NS7",
				"EU_NS8"
			].entries()) if (!tables.Desc[key]) throw new Error(`\tDesc_nlstab[${i}] == NULL\n`);
			for (const [i, key] of [
				"AGNI_invalid_txt",
				"AGNI_notopen_fmt",
				"AGNI_nowrite_fmt",
				"AGNI_valueof_fmt",
				"AMT_exxabyte_txt",
				"AMT_gigabyte_txt",
				"AMT_kilobyte_txt",
				"AMT_megabyte_txt",
				"AMT_petabyte_txt",
				"AMT_terabyte_txt",
				"BAD_delayint_fmt",
				"BAD_integers_txt",
				"BAD_max_task_txt",
				"BAD_memscale_fmt",
				"BAD_mon_pids_fmt",
				"BAD_niterate_fmt",
				"BAD_numfloat_txt",
				"BAD_signalid_txt",
				"BAD_username_txt",
				"BAD_widtharg_fmt",
				"CHOOSE_group_txt",
				"COLORS_nomap_txt",
				"DELAY_badarg_txt",
				"DELAY_change_fmt",
				"DELAY_secure_txt",
				"DISABLED_cmd_txt",
				"DISABLED_win_fmt",
				"EXIT_signals_fmt",
				"FAIL_alloc_c_txt",
				"FAIL_alloc_r_txt",
				"FAIL_rc_open_fmt",
				"FAIL_re_nice_fmt",
				"FAIL_signals_fmt",
				"FAIL_tty_get_txt",
				"FAIL_tty_set_fmt",
				"FAIL_widecpu_txt",
				"FAIL_widepid_txt",
				"FIND_no_find_fmt",
				"FIND_no_next_txt",
				"FOREST_modes_fmt",
				"FOREST_views_txt",
				"GET_find_str_txt",
				"GET_max_task_fmt",
				"GET_nice_num_fmt",
				"GET_pid2kill_fmt",
				"GET_pid2nice_fmt",
				"GET_sigs_num_fmt",
				"GET_user_ids_txt",
				"HELP_cmdline_fmt",
				"IRIX_curmode_fmt",
				"LIB_errorcpu_fmt",
				"LIB_errormem_fmt",
				"LIB_errorpid_fmt",
				"LIMIT_exceed_fmt",
				"MISSING_args_fmt",
				"NAME_windows_fmt",
				"NOT_onsecure_txt",
				"NOT_smp_cpus_txt",
				"NUMA_nodebad_txt",
				"NUMA_nodeget_fmt",
				"NUMA_nodenam_fmt",
				"NUMA_nodenot_txt",
				"OFF_one_word_txt",
				"ON_word_only_txt",
				"OSEL_casenot_txt",
				"OSEL_caseyes_txt",
				"OSEL_errdelm_fmt",
				"OSEL_errdups_txt",
				"OSEL_errvalu_fmt",
				"OSEL_prompts_fmt",
				"OSEL_statlin_fmt",
				"RC_bad_entry_fmt",
				"RC_bad_files_fmt",
				"SCROLL_coord_fmt",
				"SELECT_clash_txt",
				"THREADS_show_fmt",
				"TIME_accumed_fmt",
				"UNKNOWN_cmds_txt",
				"UNKNOWN_opts_fmt",
				"VERSION_opts_fmt",
				"WORD_abv_mem_txt",
				"WORD_abv_swp_txt",
				"WORD_allcpus_txt",
				"WORD_another_txt",
				"WORD_eachcpu_fmt",
				"WORD_exclude_txt",
				"WORD_include_txt",
				"WORD_noneone_txt",
				"WORD_process_txt",
				"WORD_threads_txt",
				"WRITE_rcfile_fmt",
				"XTRA_badflds_fmt",
				"XTRA_fixwide_fmt",
				"XTRA_modebad_txt",
				"XTRA_vforest_fmt",
				"XTRA_warncfg_txt",
				"XTRA_warnold_txt",
				"XTRA_winsize_txt",
				"X_BOT_cmdlin_fmt",
				"X_BOT_ctlgrp_fmt",
				"X_BOT_envirn_fmt",
				"X_BOT_msglog_txt",
				"X_BOT_namesp_fmt",
				"X_BOT_nodata_txt",
				"X_BOT_supgrp_fmt",
				"X_RESTRICTED_txt",
				"X_SEMAPHORES_fmt",
				"X_THREADINGS_fmt",
				"YINSP_demo01_txt",
				"YINSP_demo02_txt",
				"YINSP_demo03_txt",
				"YINSP_deqfmt_txt",
				"YINSP_deqtyp_txt",
				"YINSP_dstory_txt",
				"YINSP_failed_fmt",
				"YINSP_noent1_txt",
				"YINSP_noent2_txt",
				"YINSP_pidbad_fmt",
				"YINSP_pidsee_fmt",
				"YINSP_status_fmt",
				"YINSP_waitin_txt",
				"YINSP_workin_txt"
			].entries()) if (!tables.Norm[key]) throw new Error(`\tNorm_nlstab[${i}] == NULL\n`);
			for (const [i, key] of [
				"COLOR_custom_fmt",
				"FIELD_header_fmt",
				"KEYS_helpbas_fmt",
				"KEYS_helpext_fmt",
				"MEMORY_line1_fmt",
				"MEMORY_line2_fmt",
				"STATE_lin2x6_fmt",
				"STATE_lin2x7_fmt",
				"STATE_line_1_fmt",
				"WINDOWS_help_fmt",
				"YINSP_hdsels_fmt",
				"YINSP_hdview_fmt"
			].entries()) if (!tables.Uniq[key]) throw new Error(`\tUniq_nlstab[${i}] == NULL\n`);
		}
	}

// src/userland/procps/top/inspection.ts
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const merge = (spans) => {
		const out = [];
		for (const s of spans) {
			const last = out.at(-1);
			if (last?.kind === s.kind) last.text += s.text;
			else out.push({ ...s });
		}
		return out;
	};
	const safe = (s) => s.replace(/[\x00-\x1f\x7f]/g, (c) => "^" + String.fromCharCode(c.charCodeAt(0) ^ 64));
	const safeMarkup = (s) => safe(s).replace(/~[0-8]/g, "~?");
	function insp_cnt_nl(bytes) {
		const rows = [];
		let start = 0;
		for (let i = 0; i < bytes.length; i++) if (bytes[i] === 10) {
			rows.push(bytes.subarray(start, i));
			start = i + 1;
		}
		if (start < bytes.length) rows.push(bytes.subarray(start));
		return rows;
	}
	function insp_find_ofs(row, needle, col) {
		if (!needle.length) return 1e400;
		for (let i = col; i + needle.length <= row.length; i++) if (needle.every((b, j) => row[i + j] === b)) return i;
		return 1e400;
	}
	function insp_mkrow_raw(row, col, cols, needle) {
		const out = [];
		let used = 0;
		for (let i = col; i < row.length && used < cols; i++) {
			if (needle.length && insp_find_ofs(row, needle, i) === i) {
				const v = safe(dec.decode(needle)).slice(0, cols - used);
				out.push({
					text: v,
					kind: "match"
				});
				used += v.length;
				i += needle.length - 1;
				continue;
			}
			const b = row[i];
			const x = (b < 32 ? "^" + String.fromCharCode(b + 64) : b > 126 ? "<" + b.toString(16).toUpperCase().padStart(2, "0") + ">" : String.fromCharCode(b)).slice(0, cols - used);
			out.push({
				text: x,
				kind: b < 32 || b > 126 ? "control" : "normal"
			});
			used += x.length;
		}
		return merge(out);
	}
	function insp_mkrow_utf8(row, col, cols, needle, width) {
		let start = Math.min(col, row.length);
		while (start < row.length && (row[start] & 192) === 128) start++;
		const value = dec.decode(row.subarray(start)), search = dec.decode(needle);
		const out = [];
		let used = 0;
		for (let i = 0; i < value.length && used < cols;) {
			if (search && value.startsWith(search, i)) {
				const v = safe(dec.decode(enc.encode(search).subarray(0, utf8_embody(search, cols - used, width))));
				out.push({
					text: v,
					kind: "match"
				});
				used += enc.encode(v).length - utf8_delta(v, width);
				i += search.length;
				continue;
			}
			const cp = value.codePointAt(i), c = String.fromCodePoint(cp);
			i += c.length;
			const v = cp < 32 ? "^" + String.fromCharCode(cp + 64) : cp === 127 ? " " : c;
			const n = cp < 32 ? 2 : Math.max(0, width(cp));
			if (used + n > cols) break;
			out.push({
				text: v,
				kind: cp < 32 ? "control" : "normal"
			});
			used += n;
		}
		return merge(out);
	}
	async function inspection_utility(s, host, pid) {
		const proc = s.tasks?.find((p) => Number(p.PIDS_ID_PID) === pid);
		if (!proc) {
			s.message = fmtmk(Norm_nlstab.YINSP_pidbad_fmt, pid);
			return;
		}
		const entries = s.rc.inspect ?? [];
		const command = safeMarkup(String(proc.PIDS_CMD ?? "?"));
		let sel = Math.min(s.inspectIndex ?? 0, entries.length - 1);
		const searches = s.inspectSearch ?? (s.inspectSearch = /* @__PURE__ */ new Map());
		for (;;) {
			const options = entries.map((e, i) => " " + safeMarkup(e.name) + " " + (i === sel ? "~4" : "~1")).join("");
			await host.showText(fmtmk(Uniq_nlstab.YINSP_hdsels_fmt, pid, command, options));
			const key = await host.readKey();
			if (key === null || key === "q" || key === "ESC") return;
			if (key === "LEFT" || key === "END") sel = key === "END" ? entries.length - 1 : (sel + entries.length - 1) % entries.length;
			else if (key === "RIGHT" || key === "HOME") sel = key === "HOME" ? 0 : (sel + 1) % entries.length;
			else if (key === "ENTER") {
				s.inspectIndex = sel;
				const entry = entries[sel];
				let bytes;
				try {
					const target = fmtmk(entry.fmts, pid);
					if (!host.inspectRead) throw Error("Function not implemented");
					bytes = await host.inspectRead(entry.type[0].toLowerCase() === "f" ? "file" : "pipe", target);
				} catch (e) {
					bytes = enc.encode(fmtmk(Norm_nlstab.YINSP_failed_fmt, String(e.message)));
				}
				const rows = insp_cnt_nl(bytes);
				let row = 0, col = 0, found = false, search = searches.get(sel) ?? "";
				for (;;) {
					const size = await host.size(), max = Math.max(1, size.rows - 4);
					row = Math.max(0, Math.min(row, rows.length - 1));
					col = Math.max(0, col);
					const hdr = fmtmk(Uniq_nlstab.YINSP_hdview_fmt, String(pid).slice(0, 5), command.slice(0, 63), search ? safeMarkup(search.length < 22 ? search : search.slice(0, 19) + "...") : " N/A ");
					const status = fmtmk(Norm_nlstab.YINSP_status_fmt, safe(entry.name), String(rows.length).length, bytes.length ? row + 1 : 0, String(rows.length).length, rows.length, String(col + size.columns).length, col + 1, String(col + size.columns).length, col + size.columns, bytes.length);
					const needle = enc.encode(search);
					const width = host.inspectWcwidth ?? (() => 1);
					const utf8 = bytes.some((b) => b >= 128) && !dec.decode(bytes).includes("�");
					const spans = rows.slice(row, row + max).map((r) => utf8 ? insp_mkrow_utf8(r, col, size.columns, needle, width) : insp_mkrow_raw(r, col, size.columns, needle));
					const lines = spans.map((r) => r.map((v) => v.text).join(""));
					if (host.showInspection) await host.showInspection({
						header: hdr,
						status,
						rows: lines,
						spans
					});
					else await host.showText(hdr + status + "\n" + lines.map((l) => l.replace(/~[0-8]/g, "~?")).join("\n"));
					const k = await host.readKey();
					if (k === null || k === "q" || k === "ESC") return;
					if (k === "ENTER") break;
					if (k === "LEFT") col -= 8;
					else if (k === "RIGHT") col += 8;
					else if (k === "UP") row--;
					else if (k === "DOWN") row++;
					else if (k === "PGUP" || k === "b") row -= max - 1;
					else if (k === "PGDN" || k === " ") row += max - 1;
					else if (k === "HOME" || k === "g") row = col = 0;
					else if (k === "END" || k === "G") {
						col = 0;
						row = rows.length - max;
					} else if (k === "=") await (host.promptKey ?? host.prompt).call(host, entry.type + ": " + entry.fmts);
					else if ([
						"L",
						"/",
						"&",
						"n"
					].includes(k)) {
						if (k === "L" || k === "/") {
							const v = await host.prompt(Norm_nlstab.GET_find_str_txt);
							if (v === null) continue;
							search = v;
							searches.set(sel, v);
							found = false;
						}
						if (!search) {
							s.message = Norm_nlstab.FIND_no_next_txt;
							continue;
						}
						const needle = enc.encode(search);
						let match = false;
						for (let r = row; r < rows.length; r++) {
							const c = insp_find_ofs(rows[r], needle, r === row ? col + 1 : 0);
							if (Number.isFinite(c)) {
								row = r;
								col = c;
								found = match = true;
								break;
							}
						}
						if (!match) s.message = fmtmk(Norm_nlstab.FIND_no_find_fmt, found ? Norm_nlstab.WORD_another_txt : "", search);
					}
				}
			}
			s.inspectIndex = sel;
		}
	}

// src/userland/procps/top/top.ts
	const BIGBUFSIZ = 2048;
	const SMLBUFSIZ = 128;
	const SCREENMAX = 512;
	const COLPADSTR = " ";
	const COLPLUSCH = "+";
	const INT_MAX = 0x7fffffff;
	const MONPIDMAX = 20;
	const W_MIN_COL = 3;
	const Scaled_sfxtab = "kmgtpe";
	const encoder$2 = new TextEncoder();
	const decoder$2 = new TextDecoder();
	function fixed(value, precision) {
		if (!Number.isFinite(value)) return Number.isNaN(value) ? "nan" : value < 0 ? "-inf" : "inf";
		const view = /* @__PURE__ */ new DataView(/* @__PURE__ */ new ArrayBuffer(8));
		view.setFloat64(0, Math.abs(value));
		const bits = view.getBigUint64(0);
		const exponent = Number(bits >> 52n & 2047n);
		const mantissa = bits & 4503599627370495n | (exponent ? 1n << 52n : 0n);
		const exp = (exponent || 1) - 1023 - 52;
		let rounded = mantissa * 10n ** BigInt(precision);
		if (exp >= 0) rounded <<= BigInt(exp);
		else {
			const divisor = 1n << BigInt(-exp);
			const remainder = rounded % divisor;
			rounded /= divisor;
			if (remainder * 2n > divisor || remainder * 2n === divisor && rounded & 1n) rounded++;
		}
		const digits = rounded.toString().padStart(precision + 1, "0");
		return (value < 0 || Object.is(value, -0) ? "-" : "") + (precision ? digits.slice(0, -precision) + "." + digits.slice(-precision) : digits);
	}
	function snprintf(size, fmts, ...args) {
		let i = 0;
		const result = fmts.replace(/%([-+ #0]*)(\*|\d+)?(?:\.(\*|\d*))?(hh|ll|[hlzjt])?([%csdiuxXof])/g, (_whole, flags, widthArg, precArg, length, conversion) => {
			if (conversion === "%") return "%";
			let width = widthArg === "*" ? Number(args[i++]) : Number(widthArg || 0);
			if (width < 0) {
				flags += "-";
				width = -width;
			}
			let precision = precArg === "*" ? Number(args[i++]) : precArg == null ? -1 : Number(precArg);
			if (precision < 0) precision = -1;
			const arg = args[i++];
			let value;
			let prefix = "";
			if (conversion === "s") {
				value = String(arg);
				if (precision >= 0) value = decoder$2.decode(encoder$2.encode(value).subarray(0, precision));
			} else if (conversion === "c") value = typeof arg === "string" ? arg[0] ?? "\0" : String.fromCharCode(Number(arg));
			else if (conversion === "f") {
				value = fixed(Number(arg), precision < 0 ? 6 : precision);
				if (flags.includes("#") && precision === 0 && Number.isFinite(Number(arg))) value += ".";
			} else {
				let n = typeof arg === "bigint" ? arg : BigInt(Math.trunc(Number(arg)));
				if ("uxXo".includes(conversion)) n = BigInt.asUintN(length === "l" || length === "ll" || length === "z" ? 64 : 32, n);
				const negative = n < 0n;
				if (negative) n = -n;
				value = precision === 0 && n === 0n ? "" : n.toString(conversion === "o" ? 8 : /[xX]/.test(conversion) ? 16 : 10);
				if (conversion === "X") value = value.toUpperCase();
				value = value.padStart(Math.max(0, precision), "0");
				if (negative) prefix = "-";
				else if (flags.includes("#") && n !== 0n && /[xX]/.test(conversion)) prefix = conversion === "x" ? "0x" : "0X";
				else if (flags.includes("#") && conversion === "o" && !value.startsWith("0")) prefix = "0";
			}
			if (/[dif]/.test(conversion)) {
				if (value.startsWith("-")) {
					prefix = "-";
					value = value.slice(1);
				} else if (!prefix) prefix = flags.includes("+") ? "+" : flags.includes(" ") ? " " : "";
			}
			const pad = Math.max(0, width - encoder$2.encode(prefix + value).length);
			if (flags.includes("-")) return prefix + value + " ".repeat(pad);
			if (flags.includes("0") && !"sc".includes(conversion) && (precision < 0 || conversion === "f")) return prefix + "0".repeat(pad) + value;
			return " ".repeat(pad) + prefix + value;
		});
		return decoder$2.decode(encoder$2.encode(result).subarray(0, size - 1));
	}
	function fmtmk(fmts, ...args) {
		return snprintf(BIGBUFSIZ, fmts, ...args);
	}
	function bye_bye(str, batch, stdout = "") {
		if (str !== null) return {
			stdout,
			stderr: str,
			status: 1
		};
		return {
			stdout: stdout + (batch ? "\n" : ""),
			stderr: "",
			status: 0
		};
	}
	function error_exit(str, myname, batch) {
		return bye_bye(snprintf(256, "%s: %s\n", myname, str), batch);
	}
	function utf8_length(byte) {
		if (byte < 128) return 1;
		if (byte >= 194 && byte <= 223) return 2;
		if (byte >= 224 && byte <= 239) return 3;
		if (byte >= 240 && byte <= 244) return 4;
		return -1;
	}
	function utf8_cols(bytes, p, n, wcwidth) {
		if (n > 1) {
			n = wcwidth(decoder$2.decode(bytes.subarray(p, p + n)).codePointAt(0));
			if (n < 0) n = 1;
		}
		return n;
	}
	function utf8_delta(str, wcwidth) {
		const bytes = encoder$2.encode(str);
		let p = 0, cnum = 0;
		while (p < bytes.length && bytes[p]) {
			const clen = utf8_length(bytes[p]);
			if (clen < 0) return 0;
			cnum += utf8_cols(bytes, p, clen, wcwidth);
			p += clen;
		}
		return p - cnum;
	}
	function utf8_embody(str, width, wcwidth) {
		const bytes = encoder$2.encode(str);
		let p = 0, cnum = 0;
		if (width > 0) while (p < bytes.length && bytes[p]) {
			const clen = utf8_length(bytes[p]);
			if (clen < 0) return width;
			cnum += utf8_cols(bytes, p, clen, wcwidth);
			if (width < cnum) break;
			p += clen;
		}
		return p;
	}
	function capsmk(q, t) {
		const flags = q.winflags, bold = flags & 8 ? t.norm : t.bold;
		const off = t.norm + t.origPair, endline = off + t.clrEol;
		const color = Boolean(flags & 2048) && t.colors > 0;
		const sum = color ? t.setaf(q.summclr) : "";
		const message = (color ? t.setaf(q.msgsclr) : "") + t.reverse;
		const prompt = (color ? t.setaf(q.msgsclr) : "") + bold;
		const header = (color ? t.setaf(q.headclr) : "") + t.reverse;
		const rownorm = color ? off + t.setaf(q.taskclr) : t.norm;
		const rowhigh = rownorm + (flags & 1024 ? bold : t.reverse);
		return {
			captab: [
				t.norm,
				t.norm,
				bold,
				sum,
				message,
				prompt,
				header,
				rowhigh,
				rownorm
			],
			off,
			endline,
			header,
			rownorm,
			rowhigh,
			message,
			prompt
		};
	}
	function show_special(glob, Screen_cols, wcwidth, captab = [], Caps_off = "", Caps_endline = "") {
		let out = "";
		let lin_end;
		while ((lin_end = glob.indexOf("\n")) >= 0) {
			const lin = glob.slice(0, lin_end);
			let room = Screen_cols, sub_beg = 0, row = "";
			while (sub_beg < lin.length && room > 0) {
				const m = /~([0-8])/.exec(lin.slice(sub_beg));
				const sub_end = m ? sub_beg + m.index : lin.length;
				const sub = lin.slice(sub_beg, sub_end);
				const bytes = encoder$2.encode(sub);
				const chunk = decoder$2.decode(bytes.subarray(0, utf8_embody(sub, room, wcwidth)));
				row += (captab[m ? Number(m[1]) : 0] ?? "") + chunk + Caps_off;
				room -= bytes.length - utf8_delta(sub, wcwidth);
				sub_beg = sub_end + 2;
			}
			out += row + Caps_endline + "\n";
			glob = glob.slice(lin_end + 1);
		}
		if (glob) out += decoder$2.decode(encoder$2.encode(glob).subarray(0, utf8_embody(glob, Screen_cols - 1, wcwidth)));
		return out;
	}
	function mkfloat(str, whole) {
		let num;
		if (whole) {
			const match = /^\s*([+-]?)(0[xX][\da-fA-F]+|0[0-7]*|[1-9]\d*)$/.exec(str);
			if (!match) return null;
			const digits = match[2];
			const radix = /^0x/i.test(digits) ? 16 : digits.startsWith("0") ? 8 : 10;
			num = parseInt(digits, radix) * (match[1] === "-" ? -1 : 1);
		} else {
			let tmp = decoder$2.decode(encoder$2.encode(str).subarray(0, 127));
			const parse = (text) => {
				if (/^\s*[+-]?(?:infinity|inf)$/i.test(text)) return text.trimStart().startsWith("-") ? -1e400 : 1e400;
				const hex = /^\s*([+-]?)0x([0-9a-f]*)(?:\.([0-9a-f]*))?(?:p([+-]?\d+))?$/i.exec(text);
				if (hex && (hex[2] || hex[3])) {
					const frac = hex[3] ?? "";
					return parseInt(hex[2] + frac, 16) * 2 ** (Number(hex[4] ?? 0) - frac.length * 4) * (hex[1] === "-" ? -1 : 1);
				}
				if (!/^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null;
				return Number(text);
			};
			let result = parse(tmp);
			if (result === null) {
				tmp = tmp.replace(",", ".");
				result = parse(tmp);
			}
			if (result === null) return null;
			num = result;
		}
		num = Math.fround(num);
		return num < INT_MAX ? num : null;
	}
	function hex_make(num, noz) {
		const buf = BigInt.asUintN(64, BigInt(num)).toString(16).padStart(8, "0");
		return noz ? buf.replace(/0/g, ".") : buf;
	}
	function user_certify(q, str, typ, monpids, getpwnam) {
		monpids.length = 0;
		q.usrseltyp = "";
		q.usrselflg = true;
		if (str) {
			if (str[0] === "!") {
				str = str.slice(1);
				q.usrselflg = false;
			}
			const numeric = /^\s*([+-]?)(0[xX][\da-fA-F]+|0[0-7]*|[1-9]\d*)$/.exec(str);
			let num = null;
			if (numeric) {
				const digits = numeric[2];
				const value = BigInt(/^0x/i.test(digits) ? digits : digits.startsWith("0") ? "0o" + digits : digits);
				num = Number(BigInt.asUintN(32, numeric[1] === "-" ? -value : value));
			} else if (!str) num = 0;
			else num = getpwnam(str);
			if (num === null) return Norm_nlstab.BAD_username_txt;
			q.usrseluid = num;
			q.usrseltyp = typ;
		}
		return null;
	}
	function justify_pad(str, width, justr) {
		return snprintf(SCREENMAX, justr ? "%*.*s%s" : "%-*.*s%s", width, width, str, COLPADSTR);
	}
	function make_chr(ch, width, justr) {
		return justify_pad(snprintf(SMLBUFSIZ, "%c", ch), width, justr);
	}
	function make_num(num, width, justr, col, noz, rc) {
		let buf = "";
		if (!(noz && rc.zero_suppress && (num === 0 || num === 0n))) {
			buf = snprintf(SMLBUFSIZ, "%ld", num);
			if (width < encoder$2.encode(buf).length) {
				if (width <= 0 || width >= SMLBUFSIZ) width = 127;
				buf = buf.slice(0, width - 1) + COLPLUSCH;
				if (col >= 0 && col < 78) rc.autox.add(col);
			}
		}
		return justify_pad(buf, width, justr);
	}
	function make_str(str, width, justr, col, rc) {
		let buf = snprintf(SCREENMAX, "%s", str);
		if (width < encoder$2.encode(str).length) {
			if (width <= 0 || width >= SCREENMAX) width = 511;
			buf = decoder$2.decode(encoder$2.encode(buf).subarray(0, width - 1)) + COLPLUSCH;
			if (col >= 0 && col < 78) rc.autox.add(col);
		}
		return justify_pad(buf, width, justr);
	}
	function make_str_utf8(str, width, justr, col, rc, wcwidth) {
		let delta = utf8_delta(str, wcwidth);
		let buf = snprintf(SCREENMAX, "%s", str);
		if (width + delta < encoder$2.encode(str).length) {
			buf = snprintf(SCREENMAX, "%.*s%c", utf8_embody(str, width - 1, wcwidth), str, COLPLUSCH);
			delta = utf8_delta(buf, wcwidth);
			if (col >= 0 && col < 78) rc.autox.add(col);
		}
		return justify_pad(buf, width + delta, justr);
	}
	function scale_mem(target, num, width, justr, rc) {
		num = Math.fround(num);
		if (rc.zero_suppress && num <= 0) return justify_pad("", width, justr);
		for (let i = 0; i < 5; i++) {
			if (i >= target) {
				const buf = i === 0 ? fixed(num, 0) : fixed(num, 1) + Scaled_sfxtab[i];
				if (width >= buf.length) return justify_pad(buf, width, justr);
			}
			num = Math.fround(num / 1024);
		}
		return justify_pad("?", width, justr);
	}
	function scale_num(num, width, justr, rc) {
		num = Math.fround(num);
		if (rc.zero_suppress && num <= 0) return justify_pad("", width, justr);
		let buf = fixed(num, 0);
		if (width >= buf.length) return justify_pad(buf, width, justr);
		for (const suffix of Scaled_sfxtab) {
			num = Math.fround(num / 1024);
			buf = fixed(num, 1) + suffix;
			if (width >= buf.length) return justify_pad(buf, width, justr);
			buf = fixed(num, 0) + suffix;
			if (width >= buf.length) return justify_pad(buf, width, justr);
		}
		return justify_pad("?", width, justr);
	}
	function scale_pcnt(num, width, justr, xtra, rc) {
		num = Math.fround(num);
		if (rc.zero_suppress && num <= 0) return justify_pad("", width, justr);
		for (let precision = xtra ? 3 : 1; precision >= 0; precision--) {
			const buf = fixed(num, precision);
			if (width >= buf.length) return justify_pad(buf, width, justr);
		}
		return justify_pad("?", width, justr);
	}
	function scale_tics(tics, width, justr, target, hertz, rc) {
		let nt = tics * 100n / hertz;
		if (rc.zero_suppress && nt <= 0n) return justify_pad("", width, justr);
		const cent = nt % 100n;
		const secs = nt /= 100n;
		const mins = nt /= 60n;
		const hour = nt /= 60n;
		const days = nt /= 24n;
		const week = nt / 7n;
		const two = (n) => n.toString().padStart(2, "0");
		if (rc.tics_scaled > target) target += rc.tics_scaled - target;
		const candidates = [
			mins <= 360n ? `${mins}:${two(secs % 60n)}.${two(cent)}` : null,
			mins <= 360n ? `${mins}:${two(secs % 60n)}` : null,
			hour <= 96n ? `${hour},${two(mins % 60n)}` : null,
			days <= 14n ? `${days}d+${hour % 24n}h` : null,
			days <= 14n ? `${days}d` : null,
			`${week}w+${days % 7n}d`,
			`${week}w`
		];
		for (let i = target; i < candidates.length; i++) {
			const buf = candidates[i];
			if (buf !== null && width >= buf.length) return justify_pad(buf, width, justr);
		}
		return justify_pad("?", width, justr);
	}
	const Fieldstab = [
		{
			field: "EU_PID",
			width: 0,
			scale: -1,
			align: true,
			item: "PIDS_ID_PID"
		},
		{
			field: "EU_PPD",
			width: 0,
			scale: -1,
			align: true,
			item: "PIDS_ID_PPID"
		},
		{
			field: "EU_UED",
			width: 5,
			scale: -1,
			align: true,
			item: "PIDS_ID_EUID"
		},
		{
			field: "EU_UEN",
			width: 8,
			scale: -1,
			align: false,
			item: "PIDS_ID_EUSER"
		},
		{
			field: "EU_URD",
			width: 5,
			scale: -1,
			align: true,
			item: "PIDS_ID_RUID"
		},
		{
			field: "EU_URN",
			width: 8,
			scale: -1,
			align: false,
			item: "PIDS_ID_RUSER"
		},
		{
			field: "EU_USD",
			width: 5,
			scale: -1,
			align: true,
			item: "PIDS_ID_SUID"
		},
		{
			field: "EU_USN",
			width: 8,
			scale: -1,
			align: false,
			item: "PIDS_ID_SUSER"
		},
		{
			field: "EU_GID",
			width: 5,
			scale: -1,
			align: true,
			item: "PIDS_ID_EGID"
		},
		{
			field: "EU_GRP",
			width: 8,
			scale: -1,
			align: false,
			item: "PIDS_ID_EGROUP"
		},
		{
			field: "EU_PGD",
			width: 0,
			scale: -1,
			align: true,
			item: "PIDS_ID_PGRP"
		},
		{
			field: "EU_TTY",
			width: 8,
			scale: -1,
			align: false,
			item: "PIDS_TTY_NAME"
		},
		{
			field: "EU_TPG",
			width: 0,
			scale: -1,
			align: true,
			item: "PIDS_ID_TPGID"
		},
		{
			field: "EU_SID",
			width: 0,
			scale: -1,
			align: true,
			item: "PIDS_ID_SESSION"
		},
		{
			field: "EU_PRI",
			width: 3,
			scale: -1,
			align: true,
			item: "PIDS_PRIORITY"
		},
		{
			field: "EU_NCE",
			width: 3,
			scale: -1,
			align: true,
			item: "PIDS_NICE"
		},
		{
			field: "EU_THD",
			width: 3,
			scale: -1,
			align: true,
			item: "PIDS_NLWP"
		},
		{
			field: "EU_CPN",
			width: 0,
			scale: -1,
			align: true,
			item: "PIDS_PROCESSOR"
		},
		{
			field: "EU_CPU",
			width: 5,
			scale: -1,
			align: true,
			item: "PIDS_TICS_ALL_DELTA"
		},
		{
			field: "EU_TME",
			width: 6,
			scale: -1,
			align: true,
			item: "PIDS_TICS_ALL"
		},
		{
			field: "EU_TM2",
			width: 9,
			scale: -1,
			align: true,
			item: "PIDS_TICS_ALL"
		},
		{
			field: "EU_MEM",
			width: 5,
			scale: -1,
			align: true,
			item: "PIDS_MEM_RES"
		},
		{
			field: "EU_VRT",
			width: 7,
			scale: 0,
			align: true,
			item: "PIDS_MEM_VIRT"
		},
		{
			field: "EU_SWP",
			width: 6,
			scale: 0,
			align: true,
			item: "PIDS_VM_SWAP"
		},
		{
			field: "EU_RES",
			width: 6,
			scale: 0,
			align: true,
			item: "PIDS_MEM_RES"
		},
		{
			field: "EU_COD",
			width: 6,
			scale: 0,
			align: true,
			item: "PIDS_MEM_CODE"
		},
		{
			field: "EU_DAT",
			width: 7,
			scale: 0,
			align: true,
			item: "PIDS_MEM_DATA"
		},
		{
			field: "EU_SHR",
			width: 6,
			scale: 0,
			align: true,
			item: "PIDS_MEM_SHR"
		},
		{
			field: "EU_FL1",
			width: 4,
			scale: -1,
			align: true,
			item: "PIDS_FLT_MAJ"
		},
		{
			field: "EU_FL2",
			width: 4,
			scale: -1,
			align: true,
			item: "PIDS_FLT_MIN"
		},
		{
			field: "EU_DRT",
			width: 4,
			scale: -1,
			align: true,
			item: "PIDS_noop"
		},
		{
			field: "EU_STA",
			width: 1,
			scale: -1,
			align: true,
			item: "PIDS_STATE"
		},
		{
			field: "EU_CMD",
			width: -1,
			scale: -1,
			align: false,
			item: "PIDS_CMD"
		},
		{
			field: "EU_WCH",
			width: 10,
			scale: -1,
			align: false,
			item: "PIDS_WCHAN_NAME"
		},
		{
			field: "EU_FLG",
			width: 8,
			scale: -1,
			align: false,
			item: "PIDS_FLAGS"
		},
		{
			field: "EU_CGR",
			width: -1,
			scale: -1,
			align: false,
			item: "PIDS_CGROUP"
		},
		{
			field: "EU_SGD",
			width: -1,
			scale: -1,
			align: false,
			item: "PIDS_SUPGIDS"
		},
		{
			field: "EU_SGN",
			width: -1,
			scale: -1,
			align: false,
			item: "PIDS_SUPGROUPS"
		},
		{
			field: "EU_TGD",
			width: 0,
			scale: -1,
			align: true,
			item: "PIDS_ID_TGID"
		},
		{
			field: "EU_OOA",
			width: 5,
			scale: -1,
			align: true,
			item: "PIDS_OOM_ADJ"
		},
		{
			field: "EU_OOM",
			width: 4,
			scale: -1,
			align: true,
			item: "PIDS_OOM_SCORE"
		},
		{
			field: "EU_ENV",
			width: -1,
			scale: -1,
			align: false,
			item: "PIDS_ENVIRON"
		},
		{
			field: "EU_FV1",
			width: 3,
			scale: -1,
			align: true,
			item: "PIDS_FLT_MAJ_DELTA"
		},
		{
			field: "EU_FV2",
			width: 3,
			scale: -1,
			align: true,
			item: "PIDS_FLT_MIN_DELTA"
		},
		{
			field: "EU_USE",
			width: 6,
			scale: 0,
			align: true,
			item: "PIDS_VM_USED"
		},
		{
			field: "EU_NS1",
			width: 10,
			scale: -1,
			align: true,
			item: "PIDS_NS_IPC"
		},
		{
			field: "EU_NS2",
			width: 10,
			scale: -1,
			align: true,
			item: "PIDS_NS_MNT"
		},
		{
			field: "EU_NS3",
			width: 10,
			scale: -1,
			align: true,
			item: "PIDS_NS_NET"
		},
		{
			field: "EU_NS4",
			width: 10,
			scale: -1,
			align: true,
			item: "PIDS_NS_PID"
		},
		{
			field: "EU_NS5",
			width: 10,
			scale: -1,
			align: true,
			item: "PIDS_NS_USER"
		},
		{
			field: "EU_NS6",
			width: 10,
			scale: -1,
			align: true,
			item: "PIDS_NS_UTS"
		},
		{
			field: "EU_LXC",
			width: 8,
			scale: -1,
			align: false,
			item: "PIDS_LXCNAME"
		},
		{
			field: "EU_RZA",
			width: 6,
			scale: 0,
			align: true,
			item: "PIDS_VM_RSS_ANON"
		},
		{
			field: "EU_RZF",
			width: 6,
			scale: 0,
			align: true,
			item: "PIDS_VM_RSS_FILE"
		},
		{
			field: "EU_RZL",
			width: 6,
			scale: 0,
			align: true,
			item: "PIDS_VM_RSS_LOCKED"
		},
		{
			field: "EU_RZS",
			width: 6,
			scale: 0,
			align: true,
			item: "PIDS_VM_RSS_SHARED"
		},
		{
			field: "EU_CGN",
			width: -1,
			scale: -1,
			align: false,
			item: "PIDS_CGNAME"
		},
		{
			field: "EU_NMA",
			width: 0,
			scale: -1,
			align: true,
			item: "PIDS_PROCESSOR_NODE"
		},
		{
			field: "EU_LID",
			width: 5,
			scale: -1,
			align: true,
			item: "PIDS_ID_LOGIN"
		},
		{
			field: "EU_EXE",
			width: -1,
			scale: -1,
			align: false,
			item: "PIDS_EXE"
		},
		{
			field: "EU_RSS",
			width: 6,
			scale: 0,
			align: true,
			item: "PIDS_SMAP_RSS"
		},
		{
			field: "EU_PSS",
			width: 6,
			scale: 0,
			align: true,
			item: "PIDS_SMAP_PSS"
		},
		{
			field: "EU_PZA",
			width: 6,
			scale: 0,
			align: true,
			item: "PIDS_SMAP_PSS_ANON"
		},
		{
			field: "EU_PZF",
			width: 6,
			scale: 0,
			align: true,
			item: "PIDS_SMAP_PSS_FILE"
		},
		{
			field: "EU_PZS",
			width: 6,
			scale: 0,
			align: true,
			item: "PIDS_SMAP_PSS_SHMEM"
		},
		{
			field: "EU_USS",
			width: 6,
			scale: 0,
			align: true,
			item: "PIDS_SMAP_PRV_TOTAL"
		},
		{
			field: "EU_IRB",
			width: 6,
			scale: -1,
			align: true,
			item: "PIDS_IO_READ_BYTES"
		},
		{
			field: "EU_IRO",
			width: 5,
			scale: -1,
			align: true,
			item: "PIDS_IO_READ_OPS"
		},
		{
			field: "EU_IWB",
			width: 6,
			scale: -1,
			align: true,
			item: "PIDS_IO_WRITE_BYTES"
		},
		{
			field: "EU_IWO",
			width: 5,
			scale: -1,
			align: true,
			item: "PIDS_IO_WRITE_OPS"
		},
		{
			field: "EU_AGI",
			width: 5,
			scale: -1,
			align: true,
			item: "PIDS_AUTOGRP_ID"
		},
		{
			field: "EU_AGN",
			width: 4,
			scale: -1,
			align: true,
			item: "PIDS_AUTOGRP_NICE"
		},
		{
			field: "EU_TM3",
			width: 7,
			scale: -1,
			align: true,
			item: "PIDS_TICS_BEGAN"
		},
		{
			field: "EU_TM4",
			width: 7,
			scale: -1,
			align: true,
			item: "PIDS_TIME_ELAPSED"
		},
		{
			field: "EU_CUU",
			width: 6,
			scale: -1,
			align: true,
			item: "PIDS_UTILIZATION"
		},
		{
			field: "EU_CUC",
			width: 7,
			scale: -1,
			align: true,
			item: "PIDS_UTILIZATION_C"
		},
		{
			field: "EU_NS7",
			width: 10,
			scale: -1,
			align: true,
			item: "PIDS_NS_CGROUP"
		},
		{
			field: "EU_NS8",
			width: 10,
			scale: -1,
			align: true,
			item: "PIDS_NS_TIME"
		},
		{
			field: "eu_CMDLINE",
			width: -1,
			scale: -1,
			align: null,
			item: "PIDS_CMDLINE"
		},
		{
			field: "eu_TICS_ALL_C",
			width: -1,
			scale: -1,
			align: null,
			item: "PIDS_TICS_ALL_C"
		},
		{
			field: "eu_ID_FUID",
			width: -1,
			scale: -1,
			align: null,
			item: "PIDS_ID_FUID"
		},
		{
			field: "eu_CMDLINE_V",
			width: -1,
			scale: -1,
			align: null,
			item: "PIDS_CMDLINE_V"
		},
		{
			field: "eu_ENVIRON_V",
			width: -1,
			scale: -1,
			align: null,
			item: "PIDS_ENVIRON_V"
		},
		{
			field: "eu_TREE_HID",
			width: -1,
			scale: -1,
			align: null,
			item: "PIDS_extra"
		},
		{
			field: "eu_TREE_LVL",
			width: -1,
			scale: -1,
			align: null,
			item: "PIDS_extra"
		},
		{
			field: "eu_TREE_ADD",
			width: -1,
			scale: -1,
			align: null,
			item: "PIDS_extra"
		}
	];
	const EU_MAXPFLGS = 78;
	const field_index = (f) => Fieldstab.findIndex((entry) => entry.field === f);
	const N_col = (f) => Head_nlstab[Fieldstab[f].field];
	function adj_geometry(state, cols, rows, Batch, Width_mode, env, q, Cap_avoid_eol = false) {
		let Screen_cols = Math.max(3, Math.min(SCREENMAX, cols - (Cap_avoid_eol ? 1 : 0))), Screen_rows = rows;
		if (!state.w_set) {
			if (Width_mode > 0) state.w_cols = Width_mode;
			else if (Width_mode < 0) {
				const read = (s) => {
					if (!s || !/^\s*\+?(?:0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)$/.test(s)) return 0;
					const value = s.trim().replace(/^\+/, "");
					const n = /^0[xX]/.test(value) ? Number.parseInt(value, 16) : value.startsWith("0") ? Number.parseInt(value, 8) : Number(value);
					return n > 0 && n <= INT_MAX ? n : 0;
				};
				state.w_cols = Math.max(3, read(env.COLUMNS) || SCREENMAX);
				state.w_rows = read(env.LINES);
				if (state.w_rows) state.w_rows = Math.max(3, state.w_rows);
			}
			state.w_cols = Math.min(SCREENMAX, state.w_cols);
			state.w_set = true;
		}
		if (Batch) {
			if (state.w_cols) Screen_cols = state.w_cols;
			Screen_rows = state.w_rows || INT_MAX;
		} else {
			if (state.w_cols && state.w_cols < Screen_cols) Screen_cols = state.w_cols;
			if (state.w_rows && state.w_rows < Screen_rows) Screen_rows = state.w_rows;
		}
		const clamp = (n) => Math.max(10, Math.min(100, Math.trunc(n)));
		let cpuLen, memLen;
		if (q.double_up) {
			const num = q.double_up + 1, pfx = q.double_up < 2 ? 25 : 12;
			cpuLen = clamp((Screen_cols - 2 * q.double_up - num * (pfx + 2)) / num);
			memLen = clamp((Screen_cols - 2 - 2 * (pfx + 2)) / 2);
			if (num > 2) {
				const cpuGRAPH = 12 + cpuLen + 2, nxtGRAPH = cpuGRAPH + 2;
				let len = cpuGRAPH;
				while (len + nxtGRAPH <= 100) len += nxtGRAPH;
				memLen = len - 14;
			}
		} else memLen = cpuLen = clamp(Screen_cols - 27);
		const graph = (length, style) => ({
			length,
			style,
			adjust: Math.fround(length / 100),
			total: 0n,
			part1: 0n,
			part2: 0n
		});
		return {
			Screen_cols,
			Screen_rows,
			cpuGraph: graph(cpuLen, q.graph_cpus),
			memGraph: graph(memLen, q.graph_mems)
		};
	}
	function build_headers(table, windows, altscr, bot_items = []) {
		const Pids_itms = table.map((_, i) => i < field_index("eu_TREE_HID") ? "PIDS_noop" : "PIDS_extra");
		const ckITEM = (f) => {
			Pids_itms[f] = table[f].item;
		};
		const ck = (f) => ckITEM(field_index(f));
		ck("EU_PID");
		ck("EU_STA");
		ck("EU_CMD");
		for (const w of windows) {
			const flags = w.rc.winflags;
			if (altscr && !(flags & 16)) continue;
			const ckCMDS = () => {
				if (flags & 128) ck("eu_CMDLINE");
			};
			w.columnhdr = altscr ? String(w.winnum) : "";
			for (const f of w.procflgs) {
				if (f >= 78) continue;
				ckITEM(f);
				const entry = table[f];
				switch (entry.field) {
					case "EU_CMD":
						ckCMDS();
						break;
					case "EU_CPU":
						ck("EU_THD");
						break;
					case "EU_TME":
					case "EU_TM2": if (flags & 64) ck("eu_TICS_ALL_C");
				}
				w.columnhdr += justify_pad(N_col(f), entry.width === -1 ? w.varcolsz : entry.width, Boolean(flags & (entry.align ? 131072 : 262144)));
			}
			if (!(flags & 32)) ck("EU_CPU");
			if (flags & 2) {
				ck("EU_CPU");
				ck("EU_PPD");
				ck("EU_TGD");
				ck("EU_TM3");
				ck("eu_TREE_HID");
				ck("eu_TREE_LVL");
				ck("eu_TREE_ADD");
			}
			if (w.usrseltyp) {
				ck("EU_UED");
				ck("EU_URD");
				ck("EU_USD");
				ck("eu_ID_FUID");
			}
			const f = w.rc.sortindx;
			if (f === field_index("EU_CMD")) ckCMDS();
			else {
				ckITEM(f);
				if (table[f].item === "PIDS_TICS_ALL" && flags & 64) ck("eu_TICS_ALL_C");
			}
			for (const f of bot_items) ckITEM(f);
		}
		return Pids_itms;
	}
	function calibrate_fields(table, windows, Screen_cols, altscr, bot_items = []) {
		initialize_nls();
		const EU_XON = 78, EU_XOF = 79;
		for (const w of windows) {
			if (altscr && !(w.rc.winflags & 16)) continue;
			w.pflgsall = [];
			for (let i = 0; i < 78; i++) if (w.rc.fieldscur[i] & 1) {
				const f = (w.rc.fieldscur[i] >> 1) - 37;
				if (w.rc.winflags & 512 && f === w.rc.sortindx) w.pflgsall.push(EU_XON, f, EU_XOF);
				else w.pflgsall.push(f);
			}
			if (!w.pflgsall.length) w.pflgsall.push(field_index("EU_PID"));
			w.varcolsz = 0;
			let varcolcnt = 0;
			let used = altscr ? 1 : 0;
			w.procflgs = [];
			for (let i = w.begpflg; i < w.pflgsall.length; i++) {
				const f = w.pflgsall[i];
				if (f >= 78) {
					w.procflgs.push(f);
					continue;
				}
				const h = N_col(f);
				const len = (table[f].width === -1 ? encoder$2.encode(h).length : table[f].width) + 1;
				if (Screen_cols < used + len) break;
				if (table[f].width === -1) {
					varcolcnt++;
					w.varcolsz += encoder$2.encode(h).length;
				}
				used += len;
				w.procflgs.push(f);
			}
			if (w.procflgs.at(-1) === EU_XON) w.procflgs.pop();
			w.varcolsz += Screen_cols - used;
			if (varcolcnt) w.varcolsz = Math.trunc(w.varcolsz / varcolcnt);
			used = altscr ? 1 : 0;
			w.endpflg = 0;
			for (let i = w.pflgsall.length - 1; i >= 0; i--) {
				const f = w.pflgsall[i];
				if (f >= 78) {
					w.endpflg = i;
					continue;
				}
				const len = (table[f].width === -1 ? encoder$2.encode(N_col(f)).length : table[f].width) + 1;
				if (Screen_cols < used + len) break;
				used += len;
				w.endpflg = i;
			}
			if (w.pflgsall[w.endpflg] === EU_XOF) w.endpflg++;
		}
		return build_headers(table, windows, altscr, bot_items);
	}
	function display_fields(q, focus, extend, cols, rows) {
		const rmax = rows - 4, mxCOL = Math.max(1, Math.trunc(cols / 11));
		if (rmax < Math.ceil(78 / mxCOL)) return {
			error: Norm_nlstab.XTRA_winsize_txt,
			cells: []
		};
		const ncols = Math.ceil(78 / rmax), xadd = ncols > 1 ? 1 : 0;
		const cmax = Math.min(ncols > 1 ? Math.trunc(cols / ncols) : cols, 32 + xadd);
		const smax = cmax - 10 - xadd;
		if (smax < 0) return {
			error: Norm_nlstab.XTRA_winsize_txt,
			cells: []
		};
		const cells = [];
		for (let i = 0; i < 78; i++) {
			const f = (q.fieldscur[i] >> 1) - 37, active = Boolean(q.fieldscur[i] & 1);
			const name = N_col(f), desc = Desc_nlstab[Fieldstab[f].field];
			const label = name.slice(0, 8).padEnd(8), suffix = ("= " + desc.slice(0, Math.max(0, smax - 2))).slice(0, smax).padEnd(smax);
			cells.push({
				x: Math.trunc(i / rmax) * cmax,
				y: i % rmax + 4,
				active,
				focused: i === focus,
				extended: i === focus && extend,
				label,
				suffix,
				text: (active ? "*" : " ") + " " + label + " " + suffix
			});
		}
		return {
			error: null,
			cells
		};
	}
	function fields_utility(rc, ed, key) {
		let w = rc.win[rc.win_index];
		const move = (next) => {
			if (next < 0 || next >= 78) return;
			if (ed.moving) [w.fieldscur[ed.focus], w.fieldscur[next]] = [w.fieldscur[next], w.fieldscur[ed.focus]];
			ed.focus = next;
		};
		switch (key) {
			case "UP":
				move(ed.focus - 1);
				break;
			case "DOWN":
				move(ed.focus + 1);
				break;
			case "LEFT":
			case "ENTER":
				ed.moving = false;
				break;
			case "RIGHT":
				ed.moving = true;
				break;
			case "HOME":
			case "PGUP":
				if (!ed.moving) ed.focus = 0;
				break;
			case "END":
			case "PGDN":
				if (!ed.moving) ed.focus = 77;
				break;
			case " ":
			case "d":
				if (!ed.moving) {
					w.fieldscur[ed.focus] ^= 1;
					w.winflags &= -513;
				}
				break;
			case "s":
				if (!ed.moving) {
					w.sortindx = (w.fieldscur[ed.focus] >> 1) - 37;
					w.winflags &= -515;
				}
				break;
			case "a":
			case "w":
				rc.win_index = (rc.win_index + (key === "a" ? 1 : 3)) % 4;
				w = rc.win[rc.win_index];
				ed.focus = Math.max(0, w.fieldscur.findIndex((x) => (x >> 1) - 37 === w.sortindx));
				ed.moving = false;
				break;
			case "q":
			case "ESC": return false;
		}
		return true;
	}
	function zap_fieldstab(table, once, pid_length, Cpu_cnt, Numa_node_tot, Rc, Thread_mode) {
		initialize_nls();
		const set_width = (fields, width) => {
			for (const f of fields) table[field_index(f)].width = width;
		};
		if (!once) {
			set_width(["EU_CPN"], 1);
			set_width(["EU_NMA"], 2);
			if (pid_length > 10) throw new Error(Norm_nlstab.FAIL_widepid_txt);
			set_width([
				"EU_PID",
				"EU_PPD",
				"EU_PGD",
				"EU_SID",
				"EU_TGD",
				"EU_TPG"
			], Math.max(5, pid_length));
		}
		let Cpu_pmax = 99.9;
		if (Rc.mode_irixps && Cpu_cnt > 1 && !Thread_mode) Cpu_pmax = Math.min(100 * Cpu_cnt, Cpu_cnt > 1e3 ? 9999999 : Cpu_cnt > 100 ? 999999 : Cpu_cnt > 10 ? 99999 : 999.9);
		const cpu_digits = String(Cpu_cnt).length, numa_digits = String(Numa_node_tot).length;
		if (cpu_digits > 5) throw new Error(Norm_nlstab.FAIL_widecpu_txt);
		if (cpu_digits > 1) set_width(["EU_CPN"], cpu_digits);
		if (numa_digits > 2) set_width(["EU_NMA"], numa_digits);
		if (Rc.fixed_widest >= 0) {
			set_width([
				"EU_UED",
				"EU_URD",
				"EU_USD",
				"EU_GID"
			], 5 + Rc.fixed_widest);
			set_width([
				"EU_UEN",
				"EU_URN",
				"EU_USN",
				"EU_GRP",
				"EU_TTY",
				"EU_LXC"
			], 8 + Rc.fixed_widest);
			set_width([
				"EU_WCH",
				"EU_NS1",
				"EU_NS2",
				"EU_NS3",
				"EU_NS4",
				"EU_NS5",
				"EU_NS6",
				"EU_NS7",
				"EU_NS8"
			], 10 + Rc.fixed_widest);
		}
		for (const f of [
			"EU_VRT",
			"EU_SWP",
			"EU_RES",
			"EU_COD",
			"EU_DAT",
			"EU_SHR",
			"EU_USE",
			"EU_RZA",
			"EU_RZF",
			"EU_RZL",
			"EU_RZS",
			"EU_RSS",
			"EU_PSS",
			"EU_PZA",
			"EU_PZF",
			"EU_PZS",
			"EU_USS"
		]) table[field_index(f)].scale = Rc.task_mscale;
		return Cpu_pmax;
	}
	const DEF_FIELDS = [
		75,
		81,
		103,
		105,
		119,
		123,
		129,
		137,
		111,
		117,
		115,
		139,
		76,
		78,
		82,
		84,
		86,
		88,
		90,
		92,
		94,
		96,
		98,
		100,
		106,
		108,
		112,
		120,
		124,
		126,
		130,
		132,
		134,
		140,
		142,
		144,
		146,
		148,
		150,
		152,
		154,
		156,
		158,
		160,
		162,
		164,
		166,
		168,
		170,
		172,
		174,
		176,
		178,
		180,
		182,
		184,
		186,
		188,
		190,
		192,
		194,
		196,
		198,
		200,
		202,
		204,
		206,
		208,
		210,
		212,
		214,
		216,
		218,
		220,
		222,
		224,
		226,
		228,
		230,
		232,
		234,
		236,
		238,
		240,
		242,
		244,
		246,
		248,
		250,
		252,
		254,
		256,
		258,
		260,
		262,
		264,
		266,
		268,
		270,
		272
	];
	const JOB_FIELDS = [
		75,
		77,
		115,
		111,
		117,
		80,
		103,
		105,
		137,
		119,
		123,
		128,
		120,
		79,
		139,
		82,
		84,
		86,
		88,
		90,
		92,
		94,
		96,
		98,
		100,
		106,
		108,
		112,
		124,
		126,
		130,
		132,
		134,
		140,
		142,
		144,
		146,
		148,
		150,
		152,
		154,
		156,
		158,
		160,
		162,
		164,
		166,
		168,
		170,
		172,
		174,
		176,
		178,
		180,
		182,
		184,
		186,
		188,
		190,
		192,
		194,
		196,
		198,
		200,
		202,
		204,
		206,
		208,
		210,
		212,
		214,
		216,
		218,
		220,
		222,
		224,
		226,
		228,
		230,
		232,
		234,
		236,
		238,
		240,
		242,
		244,
		246,
		248,
		250,
		252,
		254,
		256,
		258,
		260,
		262,
		264,
		266,
		268,
		270,
		272
	];
	const MEM_FIELDS = [
		75,
		117,
		119,
		120,
		123,
		125,
		127,
		129,
		131,
		154,
		132,
		156,
		135,
		136,
		102,
		104,
		111,
		139,
		76,
		78,
		80,
		82,
		84,
		86,
		88,
		90,
		92,
		94,
		96,
		98,
		100,
		106,
		108,
		112,
		114,
		140,
		142,
		144,
		146,
		148,
		150,
		152,
		158,
		160,
		162,
		164,
		166,
		168,
		170,
		172,
		174,
		176,
		178,
		180,
		182,
		184,
		186,
		188,
		190,
		192,
		194,
		196,
		198,
		200,
		202,
		204,
		206,
		208,
		210,
		212,
		214,
		216,
		218,
		220,
		222,
		224,
		226,
		228,
		230,
		232,
		234,
		236,
		238,
		240,
		242,
		244,
		246,
		248,
		250,
		252,
		254,
		256,
		258,
		260,
		262,
		264,
		266,
		268,
		270,
		272
	];
	const USR_FIELDS = [
		75,
		77,
		79,
		81,
		85,
		97,
		115,
		111,
		117,
		137,
		139,
		82,
		86,
		88,
		90,
		92,
		94,
		98,
		100,
		102,
		104,
		106,
		108,
		112,
		118,
		120,
		122,
		124,
		126,
		128,
		130,
		132,
		134,
		140,
		142,
		144,
		146,
		148,
		150,
		152,
		154,
		156,
		158,
		160,
		162,
		164,
		166,
		168,
		170,
		172,
		174,
		176,
		178,
		180,
		182,
		184,
		186,
		188,
		190,
		192,
		194,
		196,
		198,
		200,
		202,
		204,
		206,
		208,
		210,
		212,
		214,
		216,
		218,
		220,
		222,
		224,
		226,
		228,
		230,
		232,
		234,
		236,
		238,
		240,
		242,
		244,
		246,
		248,
		250,
		252,
		254,
		256,
		258,
		260,
		262,
		264,
		266,
		268,
		270,
		272
	];
	function osel_add(filters, ch, glob, push, table) {
		const raw = glob.slice(0, 255);
		if (!raw) return null;
		if (filters.some((f) => f.raw === raw)) return Norm_nlstab.OSEL_errdups_txt;
		const inc = glob[0] !== "!";
		if (!inc) glob = glob.slice(1);
		const i = glob.search(/[<=>]/);
		if (i < 0) return fmtmk(Norm_nlstab.OSEL_errdelm_fmt, Norm_nlstab[inc ? "WORD_include_txt" : "WORD_exclude_txt"]);
		const ops = glob[i], name = glob.slice(0, i), pval = glob.slice(i + 1);
		const enu = table.findIndex((_, n) => n < 78 && N_col(n) === name);
		if (enu < 0) return fmtmk(Norm_nlstab.XTRA_badflds_fmt, name);
		if (!pval) return fmtmk(Norm_nlstab.OSEL_errvalu_fmt, Norm_nlstab[inc ? "WORD_include_txt" : "WORD_exclude_txt"]);
		const f = {
			typ: ch,
			raw,
			val: ops === "=" ? pval : justify_pad(pval, table[enu].width, Boolean(table[enu].align)),
			ops,
			inc,
			enu
		};
		if (push) filters.unshift(f);
		else filters.push(f);
		return null;
	}
	function osel_clear(filters) {
		filters.length = 0;
	}
	function osel_matched(filters, enu, str) {
		for (const f of filters) {
			if (f.enu !== enu) continue;
			const a = f.typ === "o" ? str.toLowerCase() : str, b = f.typ === "o" ? f.val.toLowerCase() : f.val;
			if ((f.ops === "<" ? a < b : f.ops === ">" ? a > b : a.includes(b)) !== f.inc) return false;
		}
		return true;
	}
	function default_rc() {
		const colors = [
			[
				1,
				1,
				3,
				1
			],
			[
				6,
				6,
				7,
				6
			],
			[
				5,
				5,
				4,
				5
			],
			[
				3,
				3,
				2,
				3
			]
		];
		const DEF_WINFLGS = 193844;
		return {
			id: "k",
			mode_altscr: 0,
			mode_irixps: 1,
			delay_time: 3,
			win_index: 0,
			win: [
				DEF_FIELDS,
				JOB_FIELDS,
				MEM_FIELDS,
				USR_FIELDS
			].map((fields, i) => ({
				winname: [
					"Def",
					"Job",
					"Mem",
					"Usr"
				][i],
				fieldscur: [...fields],
				winflags: DEF_WINFLGS,
				sortindx: [
					18,
					0,
					21,
					3
				][i],
				maxtasks: 0,
				graph_cpus: 0,
				graph_mems: 0,
				double_up: 0,
				combine_cpus: 0,
				core_types: 0,
				summclr: colors[i][0],
				msgsclr: colors[i][1],
				headclr: colors[i][2],
				taskclr: colors[i][3]
			})),
			fixed_widest: 0,
			summ_mscale: 1,
			task_mscale: 0,
			zero_suppress: 0,
			tics_scaled: 0,
			tail: ""
		};
	}
	function config_osel(tail, rc) {
		const start = "begin: saved other filter data -------------------\n", end = "end  : saved other filter data -------------------\n";
		const body = tail.replace(/^\n+/, "");
		if (!body.startsWith(start)) return null;
		const stop = body.indexOf(end, 51);
		if (stop < 0) return null;
		const lines = body.slice(51, stop).split("\n").filter(Boolean), tmp = [
			[],
			[],
			[],
			[]
		];
		const table = Fieldstab.map((f) => ({ ...f }));
		for (let i = 0; i < lines.length;) {
			const header = /^window #(\d+), osel_tot=(\d+)$/.exec(lines[i++]);
			if (!header) return null;
			const w = Number(header[1]), n = Number(header[2]);
			if (w < 0 || w >= 4 || n > lines.length - i) return null;
			for (let j = 0; j < n; j++) {
				const m = /^\ttype=(\d+),\tfilter=(.*)$/.exec(lines[i++]);
				if (!m || !["111", "79"].includes(m[1]) || osel_add(tmp[w], m[1] === "111" ? "o" : "O", m[2], false, table)) return null;
			}
		}
		rc.win.forEach((w, i) => {
			w.filters = tmp[i];
		});
		return body.slice(stop + 51);
	}
	const RCF_PLUS_H = "\\]^_`abcdefghij";
	const RCF_PLUS_J = "klmnopqrstuvwxyz";
	const CVT_FORMER = "%&*'(-0346789:;<=>?@ACDEFGML)+,./125BHIJKNOPQRSTUVWXYZ[" + RCF_PLUS_H + RCF_PLUS_J;
	function cfg_xform(q, flds, id) {
		if (id === "a") {
			let x = q.winflags;
			q.winflags = 0;
			for (const [old, next] of [
				[1, 8],
				[8, 16],
				[16, 4],
				[512, 512],
				[65536, 0]
			]) if (x & old) {
				x &= ~old;
				q.winflags |= next;
			}
			q.winflags |= x;
			if (flds.length >= 28) return false;
			const p1 = flds.indexOf("["), p2 = flds.indexOf("\\");
			flds = flds.replace("[", "{").replace("\\", "|");
			const dst = Array.from(CVT_FORMER, (c) => c.charCodeAt(0));
			for (let i = 0; i < flds.length; i++) {
				const c = flds[i], j = c.toLowerCase().charCodeAt(0) - 97;
				if (j < 0 || j >= 28) return false;
				dst[i] = CVT_FORMER.charCodeAt(j) | (/[A-Z]/.test(c) ? 128 : 0);
			}
			if (p1 >= 0) dst[p1] |= 128;
			if (p2 >= 0) dst[p2] |= 128;
			const oldSort = "abcdefghijklmnopqrstuvwxyz"[q.sortindx];
			q.sortindx = 0;
			if (oldSort) {
				let j = flds.indexOf(oldSort);
				if (j < 0) j = flds.indexOf(oldSort.toUpperCase());
				if (j >= 0) q.sortindx = (dst[j] & 127) - 37;
			}
			flds = String.fromCharCode(...dst);
		}
		if (flds.length < 86) return false;
		for (let i = 0; i < 86; i++) {
			const c = flds.charCodeAt(i);
			q.fieldscur[i] = (c & 127) << 1 | (c & 128 ? 1 : 0);
		}
		return true;
	}
	function config_insp(rc) {
		rc.inspect = [];
		if (rc.tail && !rc.tail.startsWith("\n")) rc.tail = "\n" + rc.tail;
		for (const raw of rc.tail.split("\n")) {
			if (!raw || raw.startsWith("#")) continue;
			const [type, name, fmts] = raw.replace(/[\x00-\x08\x0b-\x1f]/g, () => {
				rc.questions = true;
				return ".";
			}).split(/\t+/).filter(Boolean);
			if (!type || !name || !fmts || !/[FP]/i.test(type[0])) {
				rc.questions = true;
				continue;
			}
			rc.inspect.push({
				type,
				name,
				fmts,
				farg: fmts.includes("%d")
			});
		}
	}
	function configs_file(input, name) {
		const text = typeof input === "string" ? input : Array.from(input, (c) => String.fromCharCode(c)).join("");
		initialize_nls();
		const Rc = default_rc();
		let pos = text.indexOf("\n") + 1;
		const take = (regex) => {
			const m = text.slice(pos).match(regex);
			if (m) pos += m[0].length;
			return m;
		};
		const p = fmtmk(Norm_nlstab.RC_bad_files_fmt, name);
		const m = take(/^Id:(.), Mode_altscr=([+-]?\d+), Mode_irixps=([+-]?\d+), Delay_time=([+-]?\d+)\.([+-]?\d+), Curwin=([+-]?\d+)\s*/);
		if (!m || !"afghijk".includes(m[1])) return p;
		Rc.id = m[1];
		Rc.compatibility = Rc.id !== "k";
		const [altscr, irixps, whole, fract, i] = m.slice(2).map(Number);
		if (altscr < 0 || altscr > 1 || irixps < 0 || irixps > 1 || whole < 0 || i < 0 || i >= 4) return p;
		Rc.mode_altscr = altscr;
		Rc.mode_irixps = irixps;
		Rc.delay_time = Math.fround(Math.fround(whole) + Math.fround(Math.fround(fract) / 1e3));
		Rc.win_index = i;
		for (let i = 0; i < 4; i++) {
			const w = Rc.win[i];
			const p = fmtmk(Norm_nlstab.RC_bad_entry_fmt, i + 1, name);
			const title = take(/^([^\s]{1,3})\s+fieldscur=/);
			if (!title) return p;
			w.winname = title[1];
			const fieldscur = Rc.id === "k" ? take(/^(?:[ \t\r\n]*[+-]?\d+)+[ \t\r\n]*/) : take(/^[^ \t\r\n]+[ \t\r\n]*/);
			if (!fieldscur) return p;
			let former = "";
			if (Rc.id === "k") {
				const fields = fieldscur[0].trim().split(/\s+/).map(Number);
				for (let j = 0; j < fields.length; j++) w.fieldscur[j] = fields[j];
			} else former = fieldscur[0].replace(/[ \t\r\n]+$/, "");
			const flags = take(/^winflags=([+-]?\d+), sortindx=([+-]?\d+), maxtasks=([+-]?\d+)(?:, graph_cpus=([+-]?\d+), graph_mems=([+-]?\d+)(?:, double_up=([+-]?\d+)(?:, combine_cpus=([+-]?\d+)(?:, core_types=([+-]?\d+))?)?)?)?\s*/);
			if (!flags) return p;
			[
				"winflags",
				"sortindx",
				"maxtasks",
				"graph_cpus",
				"graph_mems",
				"double_up",
				"combine_cpus",
				"core_types"
			].forEach((k, n) => {
				if (flags[n + 1] !== void 0) w[k] = Number(flags[n + 1]);
			});
			if (w.sortindx < 0 || w.sortindx >= 78 || w.maxtasks < 0 || w.graph_cpus < 0 || w.graph_cpus > 2 || w.graph_mems < 0 || w.graph_mems > 2 || w.double_up < 0 || w.double_up >= 8 || w.combine_cpus < 0 || w.core_types < 0 || w.core_types > 3) return p;
			const colors = take(/^summclr=([+-]?\d+), msgsclr=([+-]?\d+), headclr=([+-]?\d+), taskclr=([+-]?\d+)\s*/);
			if (!colors) return p;
			const [summclr, msgsclr, headclr, taskclr] = colors.slice(1).map(Number);
			if ([
				summclr,
				msgsclr,
				headclr,
				taskclr
			].some((n) => n < 0 || n > 255)) return p;
			Object.assign(w, {
				summclr,
				msgsclr,
				headclr,
				taskclr
			});
			switch (Rc.id) {
				case "a":
				case "f": w.winflags |= 131072;
				case "g": if (Rc.id > "a") former += RCF_PLUS_H;
				case "h":
					w.graph_cpus = w.graph_mems = 0;
					Rc.summ_mscale = Rc.task_mscale = 0;
				case "i":
					if (Rc.id > "a") former += RCF_PLUS_J;
					w.double_up = w.combine_cpus = 0;
				case "j":
					if (!cfg_xform(w, former, Rc.id)) return p;
					Rc.tics_scaled = 0;
			}
			if (w.fieldscur.length < 78) return p;
			for (let x = 0; x < 78; x++) {
				const f = (w.fieldscur[x] >> 1) - 37;
				if (f < 0 || f >= 78 || w.fieldscur.indexOf(w.fieldscur[x]) !== x) return p;
			}
		}
		const globals = take(/^Fixed_widest=([+-]?\d+)(?:, Summ_mscale=([+-]?\d+)(?:, Task_mscale=([+-]?\d+)(?:, Zero_suppress=([+-]?\d+)(?:, Tics_scaled=([+-]?\d+))?)?)?)?[^\S\n]*\n?/);
		if (globals) {
			const keys = [
				"fixed_widest",
				"summ_mscale",
				"task_mscale",
				"zero_suppress",
				"tics_scaled"
			];
			const min = [
				-1,
				0,
				0,
				0,
				0
			], max = [
				SCREENMAX,
				5,
				4,
				1,
				6
			];
			keys.forEach((key, i) => {
				if (globals[i + 1] === void 0) return;
				const n = Number(globals[i + 1]);
				Rc[key] = n < min[i] || n > max[i] ? 0 : n;
			});
		}
		Rc.tail = text.slice(pos);
		if (typeof input !== "string") Rc.tail = new TextDecoder().decode(input.subarray(pos));
		const parsed = config_osel(Rc.tail, Rc);
		if (parsed !== null) Rc.tail = parsed;
		else if (Rc.tail.includes("begin: saved other filter data")) Rc.questions = true;
		config_insp(Rc);
		return Rc;
	}
	function parse_args(argv, options, callerPid, getpwnam) {
		initialize_nls();
		const myname = argv[0].split("/").pop() || "top";
		const sopts = "bcd:E:e:Hhin:Oo:p:SsU:u:Vw::1";
		const lopts = {
			"batch-mode": "b",
			"cmdline-toggle": "c",
			delay: "d",
			"scale-summary-mem": "E",
			"scale-task-mem": "e",
			"threads-show": "H",
			help: "h",
			"idle-toggle": "i",
			iterations: "n",
			"list-fields": "O",
			"sort-override": "o",
			pid: "p",
			"accum-time-toggle": "S",
			"secure-mode": "s",
			"filter-any-user": "U",
			"filter-only-euser": "u",
			version: "V",
			width: "w",
			"single-cpu-toggle": "1"
		};
		const heads = Object.values(Head_nlstab);
		let tmp_delay = null;
		let optind = 1;
		let short = "";
		const nonOptions = [];
		const err = (msg) => error_exit(msg, myname, options.batch);
		const getopt_error = (msg) => bye_bye(argv[0] + ": " + msg + "\n", options.batch);
		while (optind < argv.length || short) {
			let ch;
			let cp;
			if (!short) {
				const arg = argv[optind++];
				if (arg === "--") {
					nonOptions.push(...argv.slice(optind));
					break;
				}
				if (arg === "-" || !arg.startsWith("-")) {
					nonOptions.push(arg);
					continue;
				}
				if (arg.startsWith("--")) {
					const eq = arg.indexOf("=");
					const key = arg.slice(2, eq < 0 ? void 0 : eq);
					const names = Object.keys(lopts).filter((name) => name.startsWith(key));
					if (Object.hasOwn(lopts, key)) ch = lopts[key];
					else if (names.length === 1) ch = lopts[names[0]];
					else if (names.length) return getopt_error(`option '${arg}' is ambiguous; possibilities:${names.map((name) => " '--" + name + "'").join("")}`);
					else return getopt_error(`unrecognized option '${arg}'`);
					if (eq >= 0) cp = arg.slice(eq + 1);
					const spec = sopts.indexOf(ch);
					if (sopts[spec + 1] !== ":" && cp !== void 0) return getopt_error(`option '--${Object.keys(lopts).find((name) => lopts[name] === ch)}' doesn't allow an argument`);
					if (sopts[spec + 1] === ":" && sopts[spec + 2] !== ":" && cp === void 0) {
						if (optind >= argv.length) return getopt_error(`option '--${Object.keys(lopts).find((name) => lopts[name] === ch)}' requires an argument`);
						cp = argv[optind++];
					}
				} else {
					short = arg.slice(1);
					continue;
				}
			} else {
				ch = short[0];
				short = short.slice(1);
				const spec = sopts.indexOf(ch);
				if (spec < 0 || ch === ":") return getopt_error(`invalid option -- '${ch}'`);
				if (sopts[spec + 1] === ":") {
					if (short) {
						cp = short;
						short = "";
					} else if (sopts[spec + 2] !== ":") {
						if (optind >= argv.length) return getopt_error(`option requires an argument -- '${ch}'`);
						cp = argv[optind++];
					}
				}
			}
			if (cp === void 0 && !short && optind < argv.length && !argv[optind].startsWith("-")) cp = argv[optind++];
			if (cp !== void 0) {
				if (cp.startsWith("=")) cp = cp.slice(1);
				if (cp === "") cp = argv[optind++];
				if (cp === void 0) return err(fmtmk(Norm_nlstab.MISSING_args_fmt, ch));
			}
			switch (ch) {
				case "1":
					options.cpu_sum = options.cpu_node ? false : !options.cpu_sum;
					options.cpu_node = false;
					options.states = true;
					break;
				case "b":
					options.batch = true;
					break;
				case "c":
					options.cmdline = !options.cmdline;
					break;
				case "d": {
					const tmp = mkfloat(cp, false);
					if (tmp === null) return err(fmtmk(Norm_nlstab.BAD_delayint_fmt, cp));
					if (tmp < 0) return err(Norm_nlstab.DELAY_badarg_txt);
					tmp_delay = tmp;
					continue;
				}
				case "E":
				case "e": {
					const got = (ch === "E" ? "kmgtpe" : "kmgtp").indexOf(cp.toLowerCase());
					if (got < 0 || cp.length > 1) return err(fmtmk(Norm_nlstab.BAD_memscale_fmt, cp));
					if (ch === "E") options.summ_mscale = got;
					else options.task_mscale = got;
					continue;
				}
				case "H":
					options.thread_mode = true;
					break;
				case "h": return bye_bye(null, options.batch, fmtmk(Norm_nlstab.HELP_cmdline_fmt, myname) + "\n");
				case "i":
					options.idle = !options.idle;
					options.maxtasks = 0;
					break;
				case "n": {
					const tmp = mkfloat(cp, true);
					if (tmp === null || tmp < 1) return err(fmtmk(Norm_nlstab.BAD_niterate_fmt, cp));
					options.loops = Math.trunc(tmp);
					continue;
				}
				case "O": return bye_bye(null, options.batch, heads.join("\n") + "\n");
				case "o": {
					if (cp[0] === "+") {
						options.sort_normal = true;
						cp = cp.slice(1);
					} else if (cp[0] === "-") {
						options.sort_normal = false;
						cp = cp.slice(1);
					}
					const i = heads.indexOf(cp);
					if (i === -1) return err(fmtmk(Norm_nlstab.XTRA_badflds_fmt, cp));
					options.forest = false;
					options.sortindx = i;
					continue;
				}
				case "p":
					if (options.usrseltyp) return err(Norm_nlstab.SELECT_clash_txt);
					do {
						if (options.monpids.length >= MONPIDMAX) return err(fmtmk(Norm_nlstab.LIMIT_exceed_fmt, MONPIDMAX));
						const p = /^\s*\d+/.exec(cp);
						if (!p || /[+.-]/.test(cp)) return err(fmtmk(Norm_nlstab.BAD_mon_pids_fmt, cp));
						let pid = Number(BigInt.asIntN(32, BigInt(p[0].trim())));
						if (!pid) pid = callerPid;
						if (!options.monpids.includes(pid)) options.monpids.push(pid);
						const comma = cp.indexOf(",");
						if (comma < 0) break;
						cp = cp.slice(comma + 1);
					} while (cp);
					continue;
				case "S":
					options.ctimes = !options.ctimes;
					break;
				case "s":
					options.secure = true;
					break;
				case "U":
				case "u": {
					if (options.monpids.length || options.usrseltyp) return err(Norm_nlstab.SELECT_clash_txt);
					const errmsg = user_certify(options, cp, ch, options.monpids, getpwnam);
					if (errmsg) return err(errmsg);
					continue;
				}
				case "V": return bye_bye(null, options.batch, fmtmk(Norm_nlstab.VERSION_opts_fmt, myname, "procps-ng 4.0.4") + "\n");
				case "w": {
					const tmp = cp === void 0 ? -1 : mkfloat(cp, true);
					if (cp !== void 0 && (tmp === null || tmp < W_MIN_COL || tmp > SCREENMAX)) return err(fmtmk(Norm_nlstab.BAD_widtharg_fmt, cp));
					options.width_mode = Math.trunc(tmp);
					continue;
				}
			}
			if (cp !== void 0) return err(fmtmk(Norm_nlstab.UNKNOWN_opts_fmt, cp));
		}
		if (nonOptions.length) return err(fmtmk(Norm_nlstab.UNKNOWN_opts_fmt, nonOptions[0]));
		if (tmp_delay !== null) {
			if (options.secure) return err(Norm_nlstab.DELAY_secure_txt);
			options.delay_time = tmp_delay;
		}
		return null;
	}
	function wins_usrselect(p, q) {
		if (!q.usrseltyp) return true;
		if (q.usrseluid === null) throw new Error("Missing selected UID");
		const uid = BigInt(q.usrseluid);
		const match = (item) => {
			const value = p[item];
			if (value === void 0) throw new Error("Unavailable procps item: " + item);
			return BigInt(value) === uid;
		};
		return q.usrseltyp === "U" && (match("PIDS_ID_RUID") || match("PIDS_ID_SUID") || match("PIDS_ID_FUID")) || match("PIDS_ID_EUID") ? q.usrselflg : !q.usrselflg;
	}
	function tree_value(p, key) {
		const v = p[key];
		if (v === void 0) throw new UnknownField(key);
		return BigInt(v);
	}
	function forest_adds(seed, tree, self, level, visited) {
		if (tree.length >= seed.length || visited.has(self)) return;
		visited.add(self);
		const row = seed[self], pid = tree_value(row, "PIDS_ID_PID");
		row.eu_TREE_LVL = Math.min(101, level);
		tree.push(row);
		for (let i = self + 1; i < seed.length; i++) {
			const child = seed[i], tgid = tree_value(child, "PIDS_ID_TGID"), ppid = tree_value(child, "PIDS_ID_PPID");
			if (pid === tgid || pid === ppid && tree_value(child, "PIDS_ID_PID") === tgid) forest_adds(seed, tree, i, level + 1, visited);
		}
	}
	function forest_begin(ppt, Hide_pid = []) {
		const seed = ppt.map((p) => ({
			...p,
			eu_TREE_LVL: 0,
			eu_TREE_HID: "",
			eu_TREE_ADD: 0n
		}));
		seed.sort((a, b) => {
			const x = tree_value(a, "PIDS_TICS_BEGAN"), y = tree_value(b, "PIDS_TICS_BEGAN");
			return x < y ? -1 : x > y ? 1 : 0;
		});
		const tree = [], visited = /* @__PURE__ */ new Set();
		for (let i = 0; i < seed.length; i++) if (!seed[i].eu_TREE_LVL) forest_adds(seed, tree, i, 0, visited);
		for (let i = 0; i < Hide_pid.length; i++) {
			if (Hide_pid[i] <= 0) continue;
			const at = tree.findIndex((p) => tree_value(p, "PIDS_ID_PID") === BigInt(Hide_pid[i]));
			if (at < 0) {
				Hide_pid[i] = -Hide_pid[i];
				continue;
			}
			const parent = tree[at], level = Number(parent.eu_TREE_LVL);
			let children = 0;
			for (let j = at + 1; j < tree.length && Number(tree[j].eu_TREE_LVL) > level; j++) {
				const child = tree[j];
				child.eu_TREE_HID = "z";
				children++;
				parent.eu_TREE_ADD = parent.eu_TREE_ADD === void 0 || child.PIDS_TICS_ALL_DELTA === void 0 ? void 0 : BigInt(parent.eu_TREE_ADD) + BigInt(child.PIDS_TICS_ALL_DELTA);
			}
			if (children) parent.eu_TREE_HID = "x";
		}
		return tree;
	}
	function forest_config(ppt, focus_pid, begtask) {
		const i = ppt.findIndex((p) => tree_value(p, "PIDS_ID_PID") === BigInt(focus_pid));
		if (i < 0) return {
			focus_pid: 0,
			begtask: 0,
			focus_beg: 0,
			focus_end: ppt.length
		};
		let end = i + 1;
		while (end < ppt.length && Number(ppt[end].eu_TREE_LVL) > Number(ppt[i].eu_TREE_LVL)) end++;
		return {
			focus_pid,
			begtask: Math.max(begtask, i),
			focus_beg: i,
			focus_end: end
		};
	}
	function forest_display(p, flags, which, focus_pid = 0) {
		const level = Number(p.eu_TREE_LVL);
		if (!(flags & 2) || !level) return which;
		if (p.eu_TREE_HID === "x") return fmtmk("+%*s%s", 4 * level - 1, "`- ", which);
		if (level > 100) return fmtmk("%400s%s", " +  ", which);
		return focus_pid ? fmtmk("|%*s%s", 4 * level - 1, "`- ", which) : fmtmk("%*s%s", 4 * level, " `- ", which);
	}
	function write_rcfile(Rc, Myname) {
		let out = Myname + "'s Config File (Linux processes with windows)\n";
		const whole = Math.trunc(Rc.delay_time);
		out += fmtmk("Id:k, Mode_altscr=%d, Mode_irixps=%d, Delay_time=%d.%d, Curwin=%d\n", Rc.mode_altscr, Rc.mode_irixps, whole, Math.trunc(Math.fround(Math.fround(Rc.delay_time - whole) * 1e3)), Rc.win_index);
		for (const w of Rc.win) {
			out += w.winname + "	fieldscur=";
			for (let j = 0; j < w.fieldscur.length; j++) {
				if (j && j % 20 === 0) out += "\n		  ";
				out += fmtmk("%4d ", w.fieldscur[j]);
			}
			out += "\n";
			out += fmtmk("	winflags=%d, sortindx=%d, maxtasks=%d, graph_cpus=%d, graph_mems=%d, double_up=%d, combine_cpus=%d, core_types=%d\n", w.winflags, w.sortindx, w.maxtasks, w.graph_cpus, w.graph_mems, w.double_up, w.combine_cpus, w.core_types);
			out += fmtmk("	summclr=%d, msgsclr=%d, headclr=%d, taskclr=%d\n", w.summclr, w.msgsclr, w.headclr, w.taskclr);
		}
		out += fmtmk("Fixed_widest=%d, Summ_mscale=%d, Task_mscale=%d, Zero_suppress=%d, Tics_scaled=%d\n", Rc.fixed_widest, Rc.summ_mscale, Rc.task_mscale, Rc.zero_suppress, Rc.tics_scaled);
		if (Rc.win.some((w) => w.filters?.length)) {
			out += "\nbegin: saved other filter data -------------------\n";
			for (const [i, w] of Rc.win.entries()) if (w.filters?.length) {
				out += fmtmk("window #%d, osel_tot=%d\n", i, w.filters.length);
				for (const f of w.filters) out += fmtmk("	type=%d,	filter=%s\n", f.typ.charCodeAt(0), f.raw);
			}
			out += "end  : saved other filter data -------------------\n";
		}
		if (Rc.tail && Rc.tail !== "\n") out += Rc.tail;
		return out;
	}
	const groupName = (rc) => String(rc.win_index + 1) + ":" + rc.win[rc.win_index].winname;
	const switchWord = (b) => Norm_nlstab[b ? "ON_word_only_txt" : "OFF_one_word_txt"];
	function win_warn(s, alt) {
		s.message = alt ? Norm_nlstab.DISABLED_cmd_txt : fmtmk(Norm_nlstab.DISABLED_win_fmt, groupName(s.rc));
		return false;
	}
	function viz(s) {
		return !s.rc.mode_altscr || Boolean(s.rc.win[s.rc.win_index].winflags & 16) || win_warn(s, false);
	}
	function alt(s) {
		return Boolean(s.rc.mode_altscr) || win_warn(s, true);
	}
	function win_select(s, ch) {
		if (ch === "a" || ch === "w") s.rc.win_index = (s.rc.win_index + (ch === "a" ? 1 : 3)) % 4;
		else if (/^[1-4]$/.test(ch)) s.rc.win_index = Number(ch) - 1;
	}
	function win_reset(s, i) {
		const w = s.rc.win[i], q = s.windows?.[i];
		w.winflags |= 48;
		w.maxtasks = w.combine_cpus = w.core_types = 0;
		osel_clear(w.filters ?? (w.filters = []));
		if (q) {
			q.usrseltyp = "";
			q.selection = {
				usrseltyp: "",
				usrselflg: true,
				usrseluid: null
			};
			q.begpflg = q.begtask = q.varcolbeg = q.focus_pid = 0;
			q.findstr = "";
		}
		s.options.monpids.length = 0;
		s.rc.tics_scaled = 0;
		delete s.bottom;
	}
	const bottomNames = [
		"cgroup",
		"ipc",
		"mnt",
		"net",
		"pid",
		"time",
		"user",
		"uts"
	];
	const bottomMap = {
		"\x07": "cgroup",
		"\v": "cmdline",
		"\f": "messages",
		"": "environ",
		"": "namespaces",
		"": "groups"
	};
	function bottom_items(s) {
		return (s.bottom?.kind === "cgroup" ? ["EU_CGR"] : s.bottom?.kind === "cmdline" ? ["eu_CMDLINE_V"] : s.bottom?.kind === "environ" ? ["eu_ENVIRON_V"] : s.bottom?.kind === "groups" ? ["EU_SGN"] : s.bottom?.kind === "namespaces" ? [
			"EU_NS7",
			"EU_NS1",
			"EU_NS2",
			"EU_NS3",
			"EU_NS4",
			"EU_NS8",
			"EU_NS5",
			"EU_NS6"
		] : []).map(field_index);
	}
	function bot_item_toggle(s, kind) {
		if (s.bottom?.kind === kind) {
			delete s.bottom;
			return;
		}
		if (s.topPid !== null) s.bottom = {
			kind,
			pid: s.topPid,
			focus: -1,
			count: 0
		};
	}
	function bot_item_show(s, cols, rows, wcwidth) {
		const b = s.bottom;
		if (!b) return null;
		const p = s.tasks?.find((p) => Number(p.PIDS_ID_PID) === b.pid);
		if (!p) return null;
		let header = "", parts = [], separator = " ";
		const command = String(p.PIDS_CMD ?? "?");
		const label = (fmt) => fmtmk(fmt, b.pid, command);
		const single = (item, sep) => {
			separator = sep;
			const v = p[item];
			parts = v === void 0 ? ["?"] : String(v).split(sep);
		};
		switch (b.kind) {
			case "messages":
				header = Norm_nlstab.X_BOT_msglog_txt;
				separator = "; ";
				parts = [...s.messages ?? []].reverse();
				break;
			case "cgroup":
				header = label(Norm_nlstab.X_BOT_ctlgrp_fmt);
				single("PIDS_CGROUP", "/");
				break;
			case "groups":
				header = label(Norm_nlstab.X_BOT_supgrp_fmt);
				single("PIDS_SUPGROUPS", ",");
				break;
			case "cmdline":
			case "environ": {
				header = label(b.kind === "cmdline" ? Norm_nlstab.X_BOT_cmdlin_fmt : Norm_nlstab.X_BOT_envirn_fmt);
				const v = p[b.kind === "cmdline" ? "PIDS_CMDLINE_V" : "PIDS_ENVIRON_V"];
				parts = v === void 0 ? ["?"] : String(v).split("\0");
				if (parts.at(-1) === "") parts.pop();
				break;
			}
			case "namespaces":
				header = label(Norm_nlstab.X_BOT_namesp_fmt);
				separator = ", ";
				parts = bottomNames.map((n) => n + ": " + String(p["PIDS_NS_" + n.toUpperCase()] ?? "?").padEnd(10));
		}
		if (!parts.length || parts.length === 1 && ["", "-"].includes(parts[0])) parts = [Norm_nlstab.X_BOT_nodata_txt];
		parts = parts.map((v) => v.replace(/[\x00-\x1f\x7f]/g, (c) => "^" + String.fromCharCode(c.charCodeAt(0) ^ 64)));
		b.count = parts.length;
		if (b.focus >= b.count) b.focus = -1;
		const text = parts.join(separator), n = encoder$2.encode(text).length - utf8_delta(text, wcwidth);
		return {
			header,
			parts,
			separator,
			focus: b.focus,
			reserved: Math.min(rows - 1, 2 + Math.floor(n / Math.max(1, cols)))
		};
	}
	async function wins_colors(s, host) {
		const max = host.colorCount ?? 0;
		if (max <= 0) {
			s.message = Norm_nlstab.COLORS_nomap_txt;
			return;
		}
		const props = {
			S: "summclr",
			M: "msgsclr",
			H: "headclr",
			T: "taskclr"
		};
		let w = s.rc.win[s.rc.win_index], saved = { ...w }, target = "T";
		w.winflags |= 2048;
		let first = true;
		for (;;) {
			host.configureWindow?.(w);
			await host.showText(fmtmk(Uniq_nlstab.COLOR_custom_fmt, groupName(s.rc), switchWord(Boolean(w.winflags & 8)), switchWord(Boolean(w.winflags & 2048)), switchWord(Boolean(w.winflags & 1024)), target, max, w[props[target]], groupName(s.rc)), first ? "color-first" : "color-next");
			first = false;
			const k = await host.readKey();
			if (k === null || k === "q" || k === "ESC") {
				Object.assign(w, {
					winflags: saved.winflags,
					summclr: saved.summclr,
					msgsclr: saved.msgsclr,
					headclr: saved.headclr,
					taskclr: saved.taskclr
				});
				host.configureWindow?.(w);
				return;
			}
			if (k === "ENTER") return;
			if (k in props) target = k;
			else if (/^[0-7]$/.test(k)) w[props[target]] = Number(k);
			else if (k === "UP") w[props[target]] = (w[props[target]] + 1) % max;
			else if (k === "DOWN") w[props[target]] = (w[props[target]] + max - 1) % max;
			else if (k === "B") w.winflags ^= 8;
			else if (k === "b") w.winflags ^= 1024;
			else if (k === "z") w.winflags ^= 2048;
			else if (k === "a" || k === "w") {
				win_select(s, k);
				w = s.rc.win[s.rc.win_index];
				saved = { ...w };
				w.winflags |= 2048;
				target = "T";
			}
		}
	}
	async function help_view(s, host) {
		for (;;) {
			const w = s.rc.win[s.rc.win_index];
			await host.showText(fmtmk(Uniq_nlstab.KEYS_helpbas_fmt, "procps-ng 4.0.4", groupName(s.rc), switchWord(Boolean(w.winflags & 64)), s.rc.delay_time, switchWord(s.options.secure), s.options.secure ? "" : Uniq_nlstab.KEYS_helpext_fmt), "help");
			const key = await host.readKey();
			if (key === null || key === "q" || key === "ESC") return;
			if (![
				"h",
				"H",
				"?"
			].includes(key)) continue;
			for (;;) {
				await host.showText(fmtmk(Uniq_nlstab.WINDOWS_help_fmt, groupName(s.rc), ...s.rc.win.map((w) => w.winname)));
				const k = await host.readKey();
				if (k === null || [
					"ENTER",
					"ESC",
					"q"
				].includes(k)) return;
				win_select(s, k);
				host.configureWindow?.(s.rc.win[s.rc.win_index]);
			}
		}
	}
	async function other_filters(s, host, ch) {
		const w = s.rc.win[s.rc.win_index], filters = w.filters ?? (w.filters = []);
		const glob = await host.prompt(fmtmk(Norm_nlstab.OSEL_prompts_fmt, filters.length + 1, Norm_nlstab[ch === "o" ? "OSEL_casenot_txt" : "OSEL_caseyes_txt"]));
		if (glob) s.message = osel_add(filters, ch, glob, true, s.table) ?? "";
	}
	async function keys_global(s, host, ch) {
		const rc = s.rc, w = rc.win[rc.win_index];
		if (bottomMap[ch]) {
			bot_item_toggle(s, bottomMap[ch]);
			return true;
		}
		if (ch === "	" || ch === "BTAB") {
			const b = s.bottom;
			if (b) b.focus = ch === "	" ? b.focus + 1 >= b.count ? -1 : b.focus + 1 : b.focus < 0 ? b.count - 1 : b.focus - 1;
			return true;
		}
		const pidPrompt = async (fmt) => {
			if (s.topPid === null) {
				s.message = "No available PID";
				return null;
			}
			const raw = await host.prompt(fmtmk(fmt, s.topPid));
			if (raw === null) return null;
			if (!raw) return s.topPid;
			const n = mkfloat(raw, true);
			if (n === null || !Number.isInteger(n)) {
				s.message = Norm_nlstab.BAD_integers_txt;
				return null;
			}
			return n;
		};
		switch (ch) {
			case "?":
			case "h":
				await help_view(s, host);
				break;
			case "B":
				w.winflags ^= 8;
				break;
			case "g": {
				const ch = await (host.promptKey ?? host.prompt).call(host, Norm_nlstab.CHOOSE_group_txt);
				if (ch) win_select(s, ch);
				break;
			}
			case "d":
			case "s": {
				if (s.options.secure) {
					s.message = Norm_nlstab.NOT_onsecure_txt;
					break;
				}
				const raw = await host.prompt(fmtmk(Norm_nlstab.DELAY_change_fmt, rc.delay_time));
				if (raw !== null && raw !== "") {
					const n = mkfloat(raw, false);
					if (n !== null && n >= 0) rc.delay_time = n;
					else s.message = Norm_nlstab.BAD_numfloat_txt;
				}
				break;
			}
			case "E":
				rc.summ_mscale = (rc.summ_mscale + 1) % 6;
				break;
			case "e":
				rc.task_mscale = (rc.task_mscale + 1) % 5;
				break;
			case "f": {
				const ed = {
					focus: Math.max(0, w.fieldscur.findIndex((x) => (x >> 1) - 37 === w.sortindx)),
					moving: false
				};
				for (;;) {
					const q = rc.win[rc.win_index], size = await host.size();
					await host.showFields(fmtmk(Uniq_nlstab.FIELD_header_fmt, groupName(rc), q.winflags & 2 ? Norm_nlstab.FOREST_views_txt : N_col(q.sortindx)), display_fields(q, ed.focus, ed.moving, size.columns, size.rows));
					const key = await host.readKey();
					if (key === null) break;
					const before = q.fieldscur.join(",") + ":" + q.sortindx;
					if (!fields_utility(rc, ed, key)) break;
					if (before !== q.fieldscur.join(",") + ":" + q.sortindx) {
						const win = s.windows?.[rc.win.indexOf(q)];
						if (win) win.begpflg = win.varcolbeg = 0;
					}
				}
				break;
			}
			case "H":
				s.options.thread_mode = !s.options.thread_mode;
				for (const q of s.windows ?? []) q.begtask = q.focus_pid = 0;
				if (!(w.winflags & 8192)) s.message = fmtmk(Norm_nlstab.THREADS_show_fmt, switchWord(s.options.thread_mode));
				break;
			case "I":
				if (s.cpuCount === null || s.cpuCount === void 0) s.message = "CPU count unavailable";
				else if (s.cpuCount > 1) {
					rc.mode_irixps = Number(!rc.mode_irixps);
					s.message = fmtmk(Norm_nlstab.IRIX_curmode_fmt, switchWord(Boolean(rc.mode_irixps)));
				} else s.message = Norm_nlstab.NOT_smp_cpus_txt;
				break;
			case "k": {
				if (s.options.secure) {
					s.message = Norm_nlstab.NOT_onsecure_txt;
					break;
				}
				const pid = await pidPrompt(Norm_nlstab.GET_pid2kill_fmt);
				if (pid === null) break;
				const str = await host.prompt(fmtmk(Norm_nlstab.GET_sigs_num_fmt, pid, 15));
				if (str === null) break;
				const num = str ? host.signalNumber(str) : 15;
				if (num === null || num < 0) {
					s.message = Norm_nlstab.BAD_signalid_txt;
					break;
				}
				if (num > 0) try {
					await host.kill(pid, num);
				} catch (error) {
					s.message = fmtmk(Norm_nlstab.FAIL_signals_fmt, pid, num, String(error.message));
				}
				break;
			}
			case "r": {
				if (s.options.secure) {
					s.message = Norm_nlstab.NOT_onsecure_txt;
					break;
				}
				const pid = await pidPrompt(Norm_nlstab.GET_pid2nice_fmt);
				if (pid === null) break;
				const raw = await host.prompt(fmtmk(Norm_nlstab.GET_nice_num_fmt, pid));
				if (raw === null || raw === "") break;
				const n = mkfloat(raw, true);
				if (n === null || !Number.isInteger(n)) {
					s.message = Norm_nlstab.BAD_integers_txt;
					break;
				}
				try {
					await host.setpriority(pid, n);
				} catch (error) {
					s.message = fmtmk(Norm_nlstab.FAIL_re_nice_fmt, pid, n, String(error.message));
				}
				break;
			}
			case "X": {
				const raw = await host.prompt(fmtmk(Norm_nlstab.XTRA_fixwide_fmt, rc.fixed_widest));
				if (raw !== null && raw !== "") {
					const n = mkfloat(raw, true);
					if (n !== null) rc.fixed_widest = n >= 0 && n <= SCREENMAX ? n : -1;
				}
				break;
			}
			case "Y":
				if (!rc.inspect?.length) await host.prompt(Norm_nlstab.YINSP_noent1_txt);
				else {
					const pid = await pidPrompt(Norm_nlstab.YINSP_pidsee_fmt);
					if (pid) await inspection_utility(s, host, pid);
				}
				break;
			case "Z":
				await wins_colors(s, host);
				break;
			case "0":
				rc.zero_suppress ^= 1;
				break;
			case "":
				rc.tics_scaled = (rc.tics_scaled + 1) % 7;
				break;
			case "ENTER":
			case " ": break;
			default: return false;
		}
		return true;
	}
	function keys_summary(s, ch) {
		const w = s.rc.win[s.rc.win_index];
		switch (ch) {
			case "!":
				if (w.winflags & 4227072) s.message = Norm_nlstab.XTRA_modebad_txt;
				else if (s.cpuCount === null || s.cpuCount === void 0) s.message = "CPU count unavailable";
				else {
					w.combine_cpus = w.combine_cpus ? w.combine_cpus * 2 : 2;
					if (w.combine_cpus >= s.cpuCount) w.combine_cpus = 0;
					w.core_types = 0;
				}
				break;
			case "1":
				if (w.winflags & 4194304) w.winflags &= -32769;
				else w.winflags ^= 32768;
				w.winflags = w.winflags & -4194305 | 8192;
				w.double_up = 0;
				w.core_types = 0;
				break;
			case "2":
			case "3":
				s.message = "NUMA topology unavailable";
				break;
			case "4":
				if (s.cpuCount === null || s.cpuCount === void 0) {
					s.message = "CPU count unavailable";
					break;
				}
				if (++w.double_up >= 8 || w.double_up >= s.cpuCount || w.double_up > 1 && !w.graph_cpus) w.double_up = 0;
				w.winflags &= -4227073;
				break;
			case "5":
				s.message = "CPU core types unavailable";
				break;
			case "C":
				if (viz(s)) w.winflags ^= 524288;
				break;
			case "l":
				w.winflags ^= 16384;
				break;
			case "m":
				if (!(w.winflags & 4096)) w.winflags |= 4096;
				else if (++w.graph_mems > 2) {
					w.graph_mems = 0;
					w.winflags &= -4097;
				}
				break;
			case "t":
				if (!(w.winflags & 8192)) w.winflags |= 8192;
				else if (++w.graph_cpus > 2) {
					w.graph_cpus = 0;
					w.winflags &= -8193;
				}
				if (w.double_up > 1 && !w.graph_cpus) w.double_up = 0;
				break;
			default: return false;
		}
		return true;
	}
	async function keys_task(s, host, ch) {
		const w = s.rc.win[s.rc.win_index], q = s.windows?.[s.rc.win_index];
		const visible = () => viz(s);
		switch (ch) {
			case "#":
			case "n":
				if (visible()) {
					const raw = await host.prompt(fmtmk(Norm_nlstab.GET_max_task_fmt, w.maxtasks));
					if (raw !== null && raw !== "") {
						const n = mkfloat(raw, true);
						if (n !== null && n >= 0) w.maxtasks = n;
						else s.message = Norm_nlstab.BAD_max_task_txt;
					}
				}
				break;
			case "<":
			case ">":
				if (visible() && q) {
					const fields = q.procflgs.filter((f) => f < 78), i = fields.indexOf(w.sortindx), next = fields[i + (ch === "<" ? -1 : 1)];
					if (i >= 0 && next !== void 0) {
						w.sortindx = next;
						w.winflags &= -3;
					}
				}
				break;
			case "b":
				w.winflags ^= 1024;
				break;
			case "c":
				if (visible()) w.winflags ^= 128;
				break;
			case "F":
				if (visible() && q && w.winflags & 2 && s.topPid !== null) q.focus_pid = q.focus_pid === s.topPid ? 0 : s.topPid;
				break;
			case "V":
				if (visible()) {
					w.winflags ^= 2;
					if (!w.fieldscur.some((x) => x & 1 && (x >> 1) - 37 === field_index("EU_CMD"))) s.message = fmtmk(Norm_nlstab.FOREST_modes_fmt, switchWord(Boolean(w.winflags & 2)));
					if (q && !(w.winflags & 2)) q.focus_pid = 0;
				}
				break;
			case "v":
				if (visible() && w.winflags & 2 && s.topPid !== null) {
					const hide = s.hidePids ?? (s.hidePids = []), pid = s.topPid, i = hide.findIndex((n) => Math.abs(n) === pid);
					if (i < 0) hide.push(pid);
					else hide[i] = -hide[i];
					if (!hide.some((n) => n > 0)) hide.length = 0;
				}
				break;
			case "o":
			case "O":
				if (visible()) await other_filters(s, host, ch);
				break;
			case "":
				if (visible()) {
					const text = (w.filters ?? []).slice().reverse().map((f) => "'" + f.raw + "'").join(" + ") || Norm_nlstab.WORD_noneone_txt;
					await host.prompt(fmtmk(Norm_nlstab.OSEL_statlin_fmt, text));
				}
				break;
			case "i":
				if (visible()) {
					if (q) {
						if (w.winflags & 32) {
							q.idleSaved = q.begtask ?? 0;
							q.begtask = 0;
						} else {
							q.begtask = q.idleSaved ?? 0;
							q.idleSaved = 0;
						}
					}
					w.winflags ^= 32;
				}
				break;
			case "J":
				if (visible()) w.winflags ^= 131072;
				break;
			case "j":
				if (visible()) w.winflags ^= 262144;
				break;
			case "R":
				if (visible()) w.winflags = (w.winflags ^ 4) & -3;
				break;
			case "S":
				if (visible()) {
					w.winflags ^= 64;
					s.message = fmtmk(Norm_nlstab.TIME_accumed_fmt, switchWord(Boolean(w.winflags & 64)));
				}
				break;
			case "U":
			case "u":
				if (visible()) {
					const str = await host.prompt(Norm_nlstab.GET_user_ids_txt);
					if (str !== null) {
						const sel = q ? q.selection ?? (q.selection = {
							usrseltyp: "",
							usrselflg: true,
							usrseluid: null
						}) : s.options;
						s.message = user_certify(sel, str, ch, s.options.monpids, host.getpwnam ?? (() => null)) ?? "";
						if (q) {
							q.usrseltyp = sel.usrseltyp;
							q.begtask = 0;
						}
					}
				}
				break;
			case "x":
				if (visible() && w.fieldscur.some((x) => x & 1 && (x >> 1) - 37 === w.sortindx)) {
					w.winflags ^= 512;
					if (q) {
						const index = q.pflgsall.indexOf(w.sortindx);
						if (index >= 0 && index < q.begpflg) q.begpflg = Math.max(0, q.begpflg + (w.winflags & 512 ? 2 : -2));
					}
				}
				break;
			case "y":
				if (visible()) w.winflags ^= 256;
				break;
			case "z":
				if (visible()) w.winflags ^= 2048;
				break;
			default: return false;
		}
		return true;
	}
	async function keys_window(s, host, ch) {
		const w = s.rc.win[s.rc.win_index], q = s.windows?.[s.rc.win_index];
		const active = () => viz(s);
		const scroll = (n) => {
			if (q) q.begtask = Math.max(0, Math.min(Math.max(0, (q.taskCount ?? 0) - 1), (q.begtask ?? 0) + n));
		};
		switch (ch) {
			case "+":
				if (alt(s)) s.rc.win.forEach((_, i) => win_reset(s, i));
				if (s.hidePids) s.hidePids.length = 0;
				break;
			case "-":
				if (alt(s)) w.winflags ^= 16;
				break;
			case "=":
				win_reset(s, s.rc.win_index);
				if (s.hidePids) s.hidePids.length = 0;
				break;
			case "_":
				if (alt(s)) for (const r of s.rc.win) r.winflags ^= 16;
				break;
			case "A":
				s.rc.mode_altscr = Number(!s.rc.mode_altscr);
				break;
			case "a":
			case "w":
				if (alt(s)) win_select(s, ch);
				break;
			case "G":
				if (alt(s)) {
					const name = await host.prompt(fmtmk(Norm_nlstab.NAME_windows_fmt, w.winname));
					if (name) w.winname = decoder$2.decode(encoder$2.encode(name).subarray(0, 3));
				}
				break;
			case "L":
			case "&":
				if (active() && q) {
					if (ch === "L") {
						const find = await host.prompt(Norm_nlstab.GET_find_str_txt);
						if (find === null) break;
						q.findstr = find.slice(0, 255);
						q.found = false;
					} else if (!q.findstr) {
						s.message = Norm_nlstab.FIND_no_next_txt;
						break;
					}
					if (q.findstr) {
						const rows = q.lastRows ?? [];
						let found = false;
						for (const row of rows) {
							if (row.index < (q.begtask ?? 0) || !row.text.includes(q.findstr)) continue;
							q.found = true;
							if (row.index === (q.begtask ?? 0)) continue;
							q.begtask = row.index;
							found = true;
							break;
						}
						if (!found) s.message = fmtmk(Norm_nlstab.FIND_no_find_fmt, q.found ? Norm_nlstab.WORD_another_txt : "", q.findstr);
					}
				}
				break;
			case "UP":
				if (active() && w.winflags & 32) scroll(-1);
				break;
			case "DOWN":
				if (active() && w.winflags & 32) scroll(1);
				break;
			case "PGUP":
				if (active() && w.winflags & 32) scroll(-Math.max(1, (q?.winlines ?? 0) - (s.rc.mode_altscr ? 1 : 2)));
				break;
			case "PGDN":
				if (active() && w.winflags & 32) scroll(Math.max(1, (q?.winlines ?? 0) - (s.rc.mode_altscr ? 1 : 2)));
				break;
			case "HOME":
				if (active() && q && w.winflags & 32) q.begtask = q.begpflg = q.varcolbeg = 0;
				break;
			case "END":
				if (active() && q && w.winflags & 32) {
					scroll((q.taskCount ?? 0) - (q.winlines ?? 0) + 1);
					q.begpflg = q.endpflg;
					q.varcolbeg = 0;
				}
				break;
			case "LEFT":
			case "RIGHT":
				if (active() && q) {
					const fields = q.procflgs.filter((f) => f < 78), varright = fields.length === 1 && s.table[fields[0]].width === -1;
					if (ch === "LEFT") {
						if (varright && (q.varcolbeg ?? 0) > 0) q.varcolbeg = Math.max(0, (q.varcolbeg ?? 0) - 8);
						else if (q.begpflg > 0) {
							q.begpflg--;
							if (q.pflgsall[q.begpflg] > 78) q.begpflg = Math.max(0, q.begpflg - 2);
						}
					} else if (varright) q.varcolbeg = (q.varcolbeg ?? 0) + 8;
					else if (q.begpflg + 1 < q.pflgsall.length) {
						if (q.pflgsall[q.begpflg] > 78) {
							if (q.begpflg + 3 < q.pflgsall.length) q.begpflg += 3;
						} else q.begpflg++;
					}
				}
				break;
			default: return false;
		}
		return true;
	}
	function keys_xtra(s, ch) {
		const id = {
			M: "EU_MEM",
			N: "EU_PID",
			P: "EU_CPU",
			T: "EU_TM2"
		}[ch];
		if (!id) return false;
		const w = s.rc.win[s.rc.win_index];
		w.sortindx = field_index(id);
		w.winflags &= -3;
		return true;
	}
	function sum_rx(these) {
		const scale = these.total > 0n ? Math.fround(100 / Number(these.total)) : 0;
		const pcnt_one = Math.fround(scale * Math.fround(Number(these.part1)));
		let pcnt_two = Math.fround(scale * Math.fround(Number(these.part2)));
		if (Math.fround(pcnt_one + pcnt_two) > 100 || pcnt_two < 0) pcnt_two = 0;
		const pcnt_tot = Math.fround(pcnt_one + pcnt_two);
		let num1 = Math.trunc(Math.fround(pcnt_one * these.adjust) + .5);
		let num2 = Math.trunc(Math.fround(pcnt_two * these.adjust) + .5);
		if (num1 + num2 > these.length) {
			if (num1 > these.length) num1 = these.length;
			num2 = these.length - num1;
		}
		const style = these.style === 1 ? "|" : " ";
		let width = these.length, buf1 = "", buf2 = "";
		if (num1 > 0) {
			buf1 = style.repeat(num1) + (these.style === 1 ? "~7" : "~4");
			width += 2;
		}
		if (num2 > 0) {
			buf2 = style.repeat(num2) + (these.style === 1 ? "~8" : "~6");
			width += 2;
		}
		return {
			pcnt_one,
			pcnt_two,
			pcnt_tot,
			graph: "[~1" + (buf1 + buf2).padEnd(width, " ") + "] ~1"
		};
	}
	function sum_see(s, str, nobuf) {
		s.row += str;
		if (str && s.double_up && !nobuf && ++s.tog <= s.double_up) {
			s.row += s.Adjoin_sp;
			return 0;
		}
		if (!s.row) return 0;
		s.output.push(s.row + "\n");
		s.row = "";
		s.tog = 0;
		return 1;
	}
	function sum_tics(tics, pfx, nobuf, state, graph, coreType, coreFilter) {
		if (coreFilter === 2 && coreType !== 2 || coreFilter === 3 && coreType !== 1) return 0;
		const [us, ni, sy, id, wa, hi, si, st, gu, gn] = tics;
		let idl_frme = id, tot_frme = tics.reduce((a, b) => a + b, 0n);
		if (tot_frme < 1n) idl_frme = tot_frme = 1n;
		const scale = Math.fround(100 / Math.fround(Number(tot_frme)));
		if (graph) {
			const rx = sum_rx({
				...graph,
				total: tot_frme,
				part1: us + ni,
				part2: sy + hi + si + gu + gn
			});
			return sum_see(state, state.double_up > 1 ? fmtmk("%s~3%3.0f%s", pfx, rx.pcnt_tot, rx.graph) : fmtmk("%s ~3%#5.1f~2/%-#5.1f~3 %3.0f%s", pfx, rx.pcnt_one, rx.pcnt_two, rx.pcnt_tot, rx.graph), nobuf);
		}
		const pct = (v) => Math.fround(Math.fround(Number(v)) * scale);
		return sum_see(state, fmtmk(Uniq_nlstab.STATE_lin2x7_fmt, pfx, ...[
			us,
			sy + gu + gn,
			ni,
			idl_frme,
			wa,
			hi,
			si,
			st
		].map(pct)), nobuf);
	}
	function sum_unify(g, tics, id, nobuf, combine_cpus, state, graph) {
		g.accum = g.accum.map((x, i) => x + tics[i]);
		if (!g.ix) g.beg = id;
		if (nobuf || g.ix >= combine_cpus - 1) {
			const n = sum_tics(g.accum, fmtmk("%-7.7s:", fmtmk("%d-%d", g.beg, id)), nobuf, state, graph, 0, 0);
			g.accum = [
				0n,
				0n,
				0n,
				0n,
				0n,
				0n,
				0n,
				0n,
				0n,
				0n
			];
			g.ix = 0;
			return n;
		}
		g.ix++;
		return 0;
	}
	function do_cpus(summary, cpus, q, state, graph, Msg_row, Screen_rows) {
		const start = Msg_row;
		if (q.winflags & 32768) Msg_row += sum_tics(summary.tics, Norm_nlstab.WORD_allcpus_txt, true, state, graph, summary.coreType, q.core_types);
		else {
			const g = {
				ix: 0,
				beg: 0,
				accum: [
					0n,
					0n,
					0n,
					0n,
					0n,
					0n,
					0n,
					0n,
					0n,
					0n
				]
			};
			for (const [i, cpu] of cpus.entries()) {
				const nobuf = i + 1 === cpus.length;
				if (q.combine_cpus) Msg_row += sum_unify(g, cpu.tics, cpu.id, nobuf, q.combine_cpus, state, graph);
				else {
					const chr = q.core_types ? [
						"u",
						"e",
						"p"
					][cpu.coreType] : "u";
					Msg_row += sum_tics(cpu.tics, fmtmk(Norm_nlstab.WORD_eachcpu_fmt, chr, cpu.id), nobuf, state, graph, cpu.coreType, q.core_types);
				}
				if (Msg_row + 1 >= Screen_rows - 1) break;
			}
		}
		Msg_row += sum_see(state, "", true);
		return Msg_row - start;
	}
	function do_memory(m, rc, q, state, graph) {
		const label = Norm_nlstab[[
			"AMT_kilobyte_txt",
			"AMT_megabyte_txt",
			"AMT_gigabyte_txt",
			"AMT_terabyte_txt",
			"AMT_petabyte_txt",
			"AMT_exxabyte_txt"
		][rc.summ_mscale]];
		const mkM = (x) => Math.fround(Math.fround(Number(x)) / Math.pow(1024, rc.summ_mscale));
		const prT = (x) => {
			const str = fmtmk(rc.summ_mscale ? "%#.1f " : "%.0f ", mkM(x));
			return str.length > 9 ? str.slice(0, 8) + "+" : str;
		};
		const my_qued = m.buffers + m.cached, swp_USE = m.swapTotal - m.swapFree;
		const mem = Norm_nlstab.WORD_abv_mem_txt, swp = Norm_nlstab.WORD_abv_swp_txt;
		let n = 0;
		if (graph) {
			const my_used = m.total - m.free - my_qued;
			const my_misc = m.total - m.available - my_used;
			const rx = sum_rx({
				...graph,
				total: m.total,
				part1: my_used,
				part2: my_misc
			});
			const line = (name, pct, total, g) => q.double_up > 1 ? fmtmk("%s %s~3%3.0f%s", label, name, pct, g) : fmtmk("%s %s:~3%#5.1f~2/%-9.9s~3%s", label, name, pct, prT(total), g);
			n += sum_see(state, line(mem, rx.pcnt_tot, m.total, rx.graph), false);
			const sx = sum_rx({
				...graph,
				total: m.swapTotal,
				part1: 0n,
				part2: swp_USE
			});
			n += sum_see(state, line(swp, sx.pcnt_two, m.swapTotal, sx.graph), true);
		} else {
			n += sum_see(state, fmtmk(Uniq_nlstab.MEMORY_line1_fmt, label, mem, prT(m.total), prT(m.free), prT(m.total - m.available), prT(my_qued)), false);
			n += sum_see(state, fmtmk(Uniq_nlstab.MEMORY_line2_fmt, label, swp, prT(m.swapTotal), prT(m.swapFree), prT(swp_USE), prT(m.available), mem), true);
		}
		return n;
	}
	function procps_uptime_sprint(clock, uptime, users, load) {
		const secs = Math.trunc(uptime), days = Math.trunc(secs / 86400), hours = Math.trunc(secs / 3600) % 24, mins = Math.trunc(secs / 60) % 60;
		let out = fmtmk(" %02d:%02d:%02d up ", ...clock);
		if (days) out += fmtmk("%d %s, ", days, days > 1 ? "days" : "day");
		out += hours ? fmtmk("%2d:%02d, ", hours, mins) : fmtmk("%d min, ", mins);
		out += users === null || users < 0 ? " ? " : fmtmk("%2d ", users);
		const label = users !== null && users > 1 ? "users" : "user";
		return out + (load ? fmtmk("%s,  load average: %.2f, %.2f, %.2f", label, ...load) : label + ",  load average: ?, ?, ?");
	}
	async function do_key(s, host, ch) {
		s.message = "";
		if (ch === "ESC" || !ch) return;
		if (ch === "q") {
			s.quit = true;
			return;
		}
		if (ch === "W") {
			if (s.rc.questions) {
				if ((await (host.promptKey ?? host.prompt).call(host, Norm_nlstab.XTRA_warncfg_txt))?.toLowerCase() !== "y") return;
				s.rc.questions = false;
			}
			if (s.rc.compatibility) {
				if ((await (host.promptKey ?? host.prompt).call(host, Norm_nlstab.XTRA_warnold_txt))?.toLowerCase() !== "y") return;
				s.rc.compatibility = false;
			}
			try {
				const path = await host.saveRc(write_rcfile(s.rc, "top"));
				s.message = fmtmk(Norm_nlstab.WRITE_rcfile_fmt, path);
			} catch (error) {
				s.message = String(error.message);
			}
			return;
		}
		if (await keys_global(s, host, ch) || keys_summary(s, ch) || await keys_task(s, host, ch) || await keys_window(s, host, ch) || keys_xtra(s, ch)) return;
		s.message = Norm_nlstab.UNKNOWN_cmds_txt;
	}
	function summary_show(sample, rc, q, Myname, Thread_mode, Screen_cols, Screen_rows, wcwidth, Restrict_some, cpuGraph = null, memGraph = null, caps = null) {
		initialize_nls();
		const state = {
			row: "",
			tog: 0,
			double_up: q.double_up,
			Adjoin_sp: "  ",
			output: []
		};
		let Msg_row = 0;
		const isROOM = (flag, n) => Boolean(q.winflags & flag) && Msg_row + n < Screen_rows - 1;
		const taskLine = () => {
			const t = sample.tasks;
			const sleeping = t.sleeping === null || t.other === null ? null : t.sleeping + t.other;
			const label = Thread_mode ? Norm_nlstab.WORD_threads_txt : Norm_nlstab.WORD_process_txt;
			const nums = [
				t.total,
				t.running,
				sleeping,
				t.stopped,
				t.zombied
			];
			if (nums.some((n) => n === null)) return fmtmk(Uniq_nlstab.STATE_line_1_fmt.replace(/%3u/g, "%3s"), label, ...nums.map((n) => n === null ? "?" : String(n)));
			return fmtmk(Uniq_nlstab.STATE_line_1_fmt, label, ...nums);
		};
		if (Restrict_some) {
			if (isROOM(8192, 1)) {
				state.output.push(taskLine());
				Msg_row++;
			}
		} else {
			if (isROOM(16384, 1)) {
				const name = rc.mode_altscr ? String(rc.win_index + 1) + ":" + q.winname : Myname;
				state.output.push(fmtmk(rc.mode_altscr && q.winflags & 16 ? "%s~6 -%s\n" : "%s -%s\n", name, procps_uptime_sprint(sample.clock, sample.uptime, sample.users, sample.load)));
				Msg_row++;
			}
			if (isROOM(8192, 2)) {
				state.output.push(taskLine());
				Msg_row++;
				if (q.winflags & 4194304) throw new Error("NUMA summary not yet wired");
				if (q.graph_cpus && !cpuGraph) throw new Error("Missing CPU graph geometry");
				if (sample.cpu) Msg_row += do_cpus(sample.cpu, sample.cpus, q, state, q.graph_cpus ? cpuGraph : null, Msg_row, Screen_rows);
				else {
					const prefix = q.winflags & 32768 ? Norm_nlstab.WORD_allcpus_txt : "%Cpu?:";
					const unknown = q.graph_cpus ? " ? (unavailable)" : "    ? us,    ? sy,    ? ni,    ? id,    ? wa,    ? hi,    ? si,    ? st";
					state.output.push(prefix + unknown + "\n");
					Msg_row++;
				}
			}
			if (isROOM(4096, 2)) {
				if (q.graph_mems && !memGraph) throw new Error("Missing memory graph geometry");
				if (sample.mem) Msg_row += do_memory(sample.mem, rc, q, state, q.graph_mems ? memGraph : null);
				else {
					const label = Norm_nlstab[[
						"AMT_kilobyte_txt",
						"AMT_megabyte_txt",
						"AMT_gigabyte_txt",
						"AMT_terabyte_txt",
						"AMT_petabyte_txt",
						"AMT_exxabyte_txt"
					][rc.summ_mscale]];
					const unknown = "        ?";
					if (q.graph_mems) state.output.push(label + " Mem : ? (unavailable)\n", label + " Swap: ? (unavailable)\n");
					else state.output.push(fmtmk(Uniq_nlstab.MEMORY_line1_fmt, label, Norm_nlstab.WORD_abv_mem_txt, unknown, unknown, unknown, unknown) + "\n", fmtmk(Uniq_nlstab.MEMORY_line2_fmt, label, Norm_nlstab.WORD_abv_swp_txt, unknown, unknown, unknown, unknown, Norm_nlstab.WORD_abv_mem_txt) + "\n");
					Msg_row += 2;
				}
			}
		}
		return {
			text: show_special(state.output.join(""), Screen_cols, wcwidth, caps?.captab, caps?.off, caps?.endline),
			rows: Msg_row
		};
	}
	var UnknownField = class extends Error {};
	function task_show(q, table, p, rc, altscr, varcolbeg, forest_display, osel_matched, caps = null) {
		const flags = q.rc.winflags;
		const rSv = (item) => {
			const value = p[item];
			if (value === void 0) throw new UnknownField(item);
			return value;
		};
		const Js = Boolean(flags & 262144), Jn = Boolean(flags & 131072);
		const AUTOX_NO = 78;
		if (flags & 2 && rSv("eu_TREE_HID") === "z") return "";
		let rbuf = altscr ? " " : "";
		for (const i of q.procflgs) {
			if (i >= 78) {
				if (caps && !(flags & 65536) && !(p.PIDS_STATE === "R" && flags & 256)) rbuf += i === 78 ? caps.rowhigh : caps.rownorm;
				continue;
			}
			const { field, width: W, scale: S, item } = table[i];
			const val = () => rSv(item);
			const num = () => Number(val());
			const str = () => String(val());
			const integer = () => {
				const value = val();
				if (typeof value === "string") throw new Error("Expected integer: " + item);
				return value;
			};
			const varUTF8 = (pv) => {
				const physical = varcolbeg ? utf8_embody(pv, varcolbeg, rc.wcwidth) : 0;
				return make_str_utf8(decoder$2.decode(encoder$2.encode(pv).subarray(physical)), q.varcolsz, Js, AUTOX_NO, rc, rc.wcwidth);
			};
			let cp;
			try {
				switch (field) {
					case "EU_STA":
						cp = make_chr(str(), W, Js);
						break;
					case "EU_LID":
						cp = make_num(integer(), W, Jn, i, false, rc);
						break;
					case "EU_AGI":
					case "EU_CPN":
					case "EU_NMA":
					case "EU_PGD":
					case "EU_PID":
					case "EU_PPD":
					case "EU_SID":
					case "EU_TGD":
					case "EU_THD":
					case "EU_TPG":
						cp = make_num(integer(), W, Jn, AUTOX_NO, false, rc);
						break;
					case "EU_AGN":
					case "EU_NCE":
					case "EU_OOA":
					case "EU_OOM":
						cp = make_num(integer(), W, Jn, AUTOX_NO, true, rc);
						break;
					case "EU_FV1":
					case "EU_FV2":
						cp = scale_num(num(), W, Jn, rc);
						break;
					case "EU_PRI":
						cp = num() < -99 || num() > 999 ? make_str("rt", W, Jn, AUTOX_NO, rc) : make_num(integer(), W, Jn, AUTOX_NO, false, rc);
						break;
					case "EU_CPU": {
						if (rc.Restrict_some || rc.Frame_etscale === null) {
							cp = justify_pad("?", W, Jn);
							break;
						}
						let u = Math.fround(num());
						const n = Number(rSv("PIDS_NLWP"));
						if (flags & 2) u = Math.fround(u + Number(rSv("eu_TREE_ADD")));
						u = Math.fround(u * rc.Frame_etscale);
						if (!(flags & 2 && rSv("eu_TREE_HID") === "x") && u > 100 * n) u = 100 * n;
						if (u > rc.Cpu_pmax) u = rc.Cpu_pmax;
						cp = scale_pcnt(u, W, Jn, false, rc);
						break;
					}
					case "EU_CUU":
					case "EU_CUC":
						cp = rc.Restrict_some ? justify_pad("?", W, Jn) : scale_pcnt(num(), W, Jn, true, rc);
						break;
					case "EU_GID":
					case "EU_UED":
					case "EU_URD":
					case "EU_USD":
						cp = make_num(integer(), W, Jn, i, false, rc);
						break;
					case "EU_NS1":
					case "EU_NS2":
					case "EU_NS3":
					case "EU_NS4":
					case "EU_NS5":
					case "EU_NS6":
					case "EU_NS7":
					case "EU_NS8":
						cp = make_num(integer(), W, Jn, i, true, rc);
						break;
					case "EU_COD":
					case "EU_DAT":
					case "EU_PZA":
					case "EU_PZF":
					case "EU_PZS":
					case "EU_PSS":
					case "EU_RES":
					case "EU_RSS":
					case "EU_RZA":
					case "EU_RZF":
					case "EU_RZL":
					case "EU_RZS":
					case "EU_SHR":
					case "EU_SWP":
					case "EU_USE":
					case "EU_USS":
					case "EU_VRT":
						cp = scale_mem(S, num(), W, Jn, rc);
						break;
					case "EU_DRT":
						cp = scale_mem(S, 0, W, Jn, rc);
						break;
					case "EU_FL1":
					case "EU_FL2":
					case "EU_IRB":
					case "EU_IRO":
					case "EU_IWB":
					case "EU_IWO":
						cp = scale_num(num(), W, Jn, rc);
						break;
					case "EU_MEM":
						cp = rc.Restrict_some || rc.mem_TOT === null ? justify_pad("?", W, Jn) : scale_pcnt(Math.fround(Math.fround(Math.fround(num()) * 100) / Math.fround(Number(rc.mem_TOT))), W, Jn, false, rc);
						break;
					case "EU_FLG":
						cp = make_str(hex_make(integer(), true), W, Js, AUTOX_NO, rc);
						break;
					case "EU_TM2":
					case "EU_TME":
						cp = scale_tics(BigInt(flags & 64 ? rSv("PIDS_TICS_ALL_C") : integer()), W, Jn, 0, rc.hertz, rc);
						break;
					case "EU_TM3":
						cp = scale_tics(BigInt(integer()), W, Jn, 1, rc.hertz, rc);
						break;
					case "EU_TM4":
						cp = scale_tics(BigInt(Math.trunc(num() * Number(rc.hertz))), W, Jn, 2, rc.hertz, rc);
						break;
					case "EU_LXC":
					case "EU_TTY":
					case "EU_WCH":
						cp = make_str(str(), W, Js, i, rc);
						break;
					case "EU_GRP":
					case "EU_UEN":
					case "EU_URN":
					case "EU_USN":
						cp = make_str_utf8(str(), W, Js, i, rc, rc.wcwidth);
						break;
					case "EU_CGN":
					case "EU_CGR":
					case "EU_ENV":
					case "EU_EXE":
					case "EU_SGN":
						cp = varUTF8(str());
						break;
					case "EU_SGD":
						cp = make_str(decoder$2.decode(encoder$2.encode(str()).subarray(varcolbeg)), q.varcolsz, Js, AUTOX_NO, rc);
						break;
					case "EU_CMD":
						cp = varUTF8(forest_display());
						break;
					default: continue;
				}
			} catch (error) {
				if (!rc.allowUnknown || !(error instanceof UnknownField)) throw error;
				if (q.rc.filters?.some((f) => f.enu === i)) return "";
				cp = justify_pad("?", W === -1 ? q.varcolsz : W, Boolean(table[i].align ? Jn : Js));
			}
			if (!osel_matched(i, cp)) return "";
			rbuf += cp;
		}
		return rbuf;
	}
	function window_show(q, table, ppt, format, altscr, wmax, winlines, selection, begtask = 0, varcolbeg = 0, matches = (i, cp) => osel_matched(q.rc.filters ?? [], i, cp), caps = null, hidePids = []) {
		const flags = q.rc.winflags;
		if (flags & 2) ppt = forest_begin(ppt, hidePids);
		let item = table[q.rc.sortindx].item;
		if (item === "PIDS_CMD" && flags & 128) item = "PIDS_CMDLINE";
		else if (item === "PIDS_TICS_ALL" && flags & 64) item = "PIDS_TICS_ALL_C";
		const cmp = (a, b) => {
			if (typeof a === "string" && typeof b === "string") {
				const x = encoder$2.encode(a), y = encoder$2.encode(b);
				for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
				return x.length - y.length;
			}
			if (typeof a === "string" || typeof b === "string") throw new Error("Mismatched sort item types");
			return a < b ? -1 : a > b ? 1 : 0;
		};
		if (!(flags & 2) && item !== "PIDS_noop") ppt.sort((a, b) => {
			const x = a[item], y = b[item];
			if (x === void 0 || y === void 0) {
				if (!format.allowUnknown) throw new UnknownField(item);
				return x === void 0 ? y === void 0 ? 0 : 1 : -1;
			}
			return cmp(x, y) * (flags & 4 ? -1 : 1);
		});
		q.taskCount = ppt.length;
		q.winlines = winlines;
		q.firstPid = null;
		let endtask = ppt.length;
		if (flags & 2 && q.focus_pid) {
			const focused = forest_config(ppt, q.focus_pid, begtask);
			q.focus_pid = focused.focus_pid;
			begtask = focused.begtask;
			endtask = focused.focus_end;
		}
		begtask = Math.max(0, Math.min(begtask, Math.max(0, endtask - 1)));
		q.begtask = begtask;
		q.lastRows = [];
		const PUFF = (s) => s.replace(/ +$/, "");
		let text = "\n" + (caps ? caps.header + q.columnhdr + caps.endline : PUFF(q.columnhdr)), lwin = 1;
		wmax = Math.min(wmax, winlines + 1);
		for (let i = 0; i < endtask; i++) {
			const p = ppt[i];
			if (!(flags & 32)) {
				const busy = p.PIDS_TICS_ALL_DELTA;
				if (busy === void 0 && !format.allowUnknown) throw new UnknownField("PIDS_TICS_ALL_DELTA");
				if (busy !== void 0 && Number(busy) <= 0) continue;
			}
			if (!wins_usrselect(p, selection)) continue;
			const cmd = () => {
				const item = flags & 128 ? "PIDS_CMDLINE" : "PIDS_CMD";
				const value = p[item];
				if (typeof value !== "string") throw new UnknownField(item);
				return forest_display(p, flags, value, q.focus_pid ?? 0);
			};
			const row = task_show(q, table, p, format, altscr, varcolbeg, cmd, matches, caps);
			if (row) {
				q.lastRows.push({
					index: i,
					text: row
				});
				if (i < begtask || lwin >= wmax) continue;
				if (q.firstPid === null && p.PIDS_ID_PID !== void 0) q.firstPid = Number(p.PIDS_ID_PID);
				text += "\n" + (caps ? (flags & 256 && p.PIDS_STATE === "R" ? caps.rowhigh : caps.rownorm) + row + caps.endline : PUFF(row));
				lwin++;
			}
		}
		return {
			text,
			rows: lwin
		};
	}
	function frame_hlp(windows, wix, max) {
		let wins = windows.slice(wix).filter((w) => w.rc.winflags & 16).length;
		if (!wins) wins = 1;
		return windows[wix].rc.maxtasks || Math.trunc((max - wins) / wins);
	}
	function frame_make(sample, rc, windows, table, ppt, format, Myname, Thread_mode, Screen_cols, Screen_rows, first, selection, cpuGraph = null, memGraph = null, term = null, onSummary, hidePids = []) {
		const w = windows[rc.win_index];
		const summary = summary_show(sample, rc, w.rc, Myname, Thread_mode, Screen_cols, Screen_rows, format.wcwidth, format.Restrict_some, cpuGraph, memGraph, term ? capsmk(w.rc, term) : null);
		onSummary?.(summary.rows);
		const Max_lines = Screen_rows - summary.rows - 1;
		let text = (first ? "" : "\n\n") + summary.text + (term ? term.clrEol : "");
		if (!rc.mode_altscr) {
			const result = window_show(w, table, ppt, format, false, Max_lines, w.rc.maxtasks || Max_lines, w.selection ?? selection, w.begtask ?? 0, w.varcolbeg ?? 0, void 0, term ? capsmk(w.rc, term) : null, hidePids);
			text += result.text;
		} else {
			let scrlins = 0;
			for (const [i, q] of windows.entries()) {
				if (q.rc.winflags & 16) {
					const result = window_show(q, table, ppt, format, true, Max_lines - scrlins, frame_hlp(windows, i, Max_lines - scrlins), q.selection ?? selection, q.begtask ?? 0, q.varcolbeg ?? 0, void 0, term ? capsmk(q.rc, term) : null, hidePids);
					text += result.text;
					scrlins += result.rows;
				}
				if (Max_lines <= scrlins) break;
			}
		}
		return text;
	}

// src/userland/procps/top/procfs.ts
	var ProcUnavailable = class extends Error {
		path;
		field;
		constructor(path, field) {
			super("Unavailable session proc data: " + path + ": " + field);
			this.path = path;
			this.field = field;
		}
	};
	const decoder$1 = new TextDecoder();
	const integer = (s, path, field) => {
		if (s === void 0 || !/^-?\d+$/.test(s)) throw new ProcUnavailable(path, field);
		return BigInt(s);
	};
	function parse_stat(text, path) {
		const first = text.indexOf(" (");
		const last = text.lastIndexOf(") ");
		if (first < 1 || last <= first) throw new ProcUnavailable(path, "stat");
		const pid = integer(text.slice(0, first), path, "pid");
		const comm = text.slice(first + 2, last);
		const rest = text.slice(last + 2).trim().split(/\s+/);
		if (!/^[A-Za-z]$/.test(rest[0] ?? "")) throw new ProcUnavailable(path, "state");
		return {
			pid,
			comm,
			state: rest[0],
			field: (index) => integer(rest[index - 3], path, String(index))
		};
	}
	function parse_key_values(text) {
		const result = /* @__PURE__ */ new Map();
		for (const line of text.split("\n")) {
			const sep = line.indexOf(":");
			if (sep >= 0) result.set(line.slice(0, sep), line.slice(sep + 1).trim());
		}
		return result;
	}
	function parse_meminfo(text) {
		const values = parse_key_values(text);
		const result = /* @__PURE__ */ new Map();
		for (const [key, val] of values) {
			const m = /^(\d+)\s+kB$/.exec(val);
			if (m) result.set(key, BigInt(m[1]));
		}
		return result;
	}
	function parse_loadavg(text) {
		const m = /^(\d+\.\d+)\s+(\d+\.\d+)\s+(\d+\.\d+)\s+(\d+)\/(\d+)\s+(\d+)\s*$/.exec(text);
		if (!m) throw new ProcUnavailable("/proc/loadavg", "loadavg");
		return {
			avg: m.slice(1, 4).map(Number),
			running: BigInt(m[4]),
			total: BigInt(m[5]),
			lastPid: BigInt(m[6])
		};
	}
	function parse_cpu_stat(text) {
		const cpus = /* @__PURE__ */ new Map();
		for (const line of text.split("\n")) {
			const m = /^(cpu\d*)\s+(.+)$/.exec(line);
			if (!m) continue;
			const vals = m[2].trim().split(/\s+/);
			if (vals.length < 8) throw new ProcUnavailable("/proc/stat", m[1]);
			cpus.set(m[1], vals.map((v, i) => integer(v, "/proc/stat", m[1] + ":" + i)));
		}
		if (!cpus.has("cpu")) throw new ProcUnavailable("/proc/stat", "cpu");
		return cpus;
	}
	async function read_task(reader, pid, tid, items, previous, uptimeSeconds, tolerateUnavailable = false) {
		const base = "/proc/" + pid + (tid === null ? "" : "/task/" + tid);
		const files = /* @__PURE__ */ new Map();
		const avail = /* @__PURE__ */ new Map();
		let parsedStat;
		const parsedKv = /* @__PURE__ */ new Map();
		const isAvailable = (path, field) => {
			const key = path + "\0" + field;
			let hit = avail.get(key);
			if (!hit) {
				hit = Promise.resolve(reader.available(path, field));
				avail.set(key, hit);
			}
			return hit;
		};
		const assert = async (path, field) => {
			if (!await isAvailable(path, field)) throw new ProcUnavailable(path, field);
		};
		const read = async (name, field) => {
			const path = base + "/" + name;
			await assert(path, field);
			let val = files.get(path);
			if (!val) {
				val = reader.read(path).then((bytes) => decoder$1.decode(bytes));
				files.set(path, val);
			}
			return val;
		};
		const statParsed = async (field) => {
			const raw = await read("stat", field);
			return parsedStat ??= parse_stat(raw, base + "/stat");
		};
		const stat = async (index) => (await statParsed(String(index))).field(index);
		const kvMap = async (file, key) => {
			const raw = await read(file, key);
			let map = parsedKv.get(file);
			if (!map) {
				map = parse_key_values(raw);
				parsedKv.set(file, map);
			}
			return map;
		};
		const status = async (key) => {
			const val = (await kvMap("status", key)).get(key);
			if (val === void 0) throw new ProcUnavailable(base + "/status", key);
			return val;
		};
		const status_int = async (key, col = 0) => integer((await status(key)).split(/\s+/)[col], base + "/status", key);
		const kv_int = async (file, key) => integer((await kvMap(file, key)).get(key)?.split(/\s+/)[0], base + "/" + file, key);
		const statm = async (index) => {
			if (await isAvailable(base + "/statm", String(index))) return integer((await read("statm", String(index))).trim().split(/\s+/)[index], base + "/statm", String(index)) * reader.pageBytes / 1024n;
			if (index === 0) return await stat(23) / 1024n;
			if (index === 1) return await stat(24) * reader.pageBytes / 1024n;
			throw new ProcUnavailable(base + "/statm", String(index));
		};
		const scalar = async (file) => integer((await read(file, file)).trim(), base + "/" + file, file);
		const link = async (name) => {
			const path = base + "/" + name;
			await assert(path, "readlink");
			return reader.readlink(path);
		};
		const result = {};
		const statItems = {
			PIDS_ID_PPID: 4,
			PIDS_ID_PGRP: 5,
			PIDS_ID_SESSION: 6,
			PIDS_ID_TPGID: 8,
			PIDS_FLAGS: 9,
			PIDS_FLT_MIN: 10,
			PIDS_FLT_MAJ: 12,
			PIDS_PRIORITY: 18,
			PIDS_NICE: 19,
			PIDS_NLWP: 20,
			PIDS_TICS_BEGAN: 22,
			PIDS_PROCESSOR: 39
		};
		const memItems = {
			PIDS_MEM_VIRT: 0,
			PIDS_MEM_RES: 1,
			PIDS_MEM_SHR: 2,
			PIDS_MEM_CODE: 3,
			PIDS_MEM_DATA: 5
		};
		const vmItems = {
			PIDS_VM_SWAP: "VmSwap",
			PIDS_VM_RSS_ANON: "RssAnon",
			PIDS_VM_RSS_FILE: "RssFile",
			PIDS_VM_RSS_LOCKED: "VmLck",
			PIDS_VM_RSS_SHARED: "RssShmem"
		};
		const smapItems = {
			PIDS_SMAP_RSS: "Rss",
			PIDS_SMAP_PSS: "Pss",
			PIDS_SMAP_PSS_ANON: "Pss_Anon",
			PIDS_SMAP_PSS_FILE: "Pss_File",
			PIDS_SMAP_PSS_SHMEM: "Pss_Shmem"
		};
		const ioItems = {
			PIDS_IO_READ_BYTES: "read_bytes",
			PIDS_IO_READ_OPS: "syscr",
			PIDS_IO_WRITE_BYTES: "write_bytes",
			PIDS_IO_WRITE_OPS: "syscw"
		};
		const ticks = async (cumulative) => {
			let t = await stat(14) + await stat(15);
			if (cumulative) t += await stat(16) + await stat(17);
			return t;
		};
		const elapsed = async () => uptimeSeconds - Number(await stat(22)) / Number(reader.hertz);
		const delta = async (key, current) => {
			const start = await stat(22);
			if (!previous || previous.PIDS_TICS_BEGAN !== start) return key === "PIDS_TICS_ALL" ? current : 0n;
			const old = previous[key];
			if (typeof old !== "bigint" || current < old) throw new ProcUnavailable(base + "/stat", key + " history");
			return current - old;
		};
		const nul = (value) => value.replace(/\0+$/, "").replace(/\0/g, " ");
		for (const item of new Set(items)) try {
			if (item === "PIDS_noop" || item === "PIDS_extra") continue;
			if (Object.hasOwn(statItems, item)) {
				result[item] = await stat(statItems[item]);
				continue;
			}
			if (Object.hasOwn(memItems, item)) {
				result[item] = await statm(memItems[item]);
				continue;
			}
			if (Object.hasOwn(vmItems, item)) {
				result[item] = await status_int(vmItems[item]);
				continue;
			}
			if (Object.hasOwn(smapItems, item)) {
				result[item] = await kv_int("smaps_rollup", smapItems[item]);
				continue;
			}
			if (Object.hasOwn(ioItems, item)) {
				result[item] = await kv_int("io", ioItems[item]);
				continue;
			}
			if (item.startsWith("PIDS_NS_")) {
				const ns = item.slice(8).toLowerCase();
				const value = await link("ns/" + ns);
				const m = /^\w+:\[(\d+)\]$/.exec(value);
				result[item] = integer(m?.[1], base + "/ns/" + ns, item);
				continue;
			}
			switch (item) {
				case "PIDS_ID_PID":
					result[item] = BigInt(tid ?? pid);
					break;
				case "PIDS_ID_TGID":
					result[item] = await status_int("Tgid");
					break;
				case "PIDS_ID_EUID":
					result[item] = await status_int("Uid", 1);
					break;
				case "PIDS_ID_RUID":
					result[item] = await status_int("Uid", 0);
					break;
				case "PIDS_ID_SUID":
					result[item] = await status_int("Uid", 2);
					break;
				case "PIDS_ID_FUID":
					result[item] = await status_int("Uid", 3);
					break;
				case "PIDS_ID_EGID":
					result[item] = await status_int("Gid", 1);
					break;
				case "PIDS_ID_EUSER":
					result[item] = await reader.userName(await status_int("Uid", 1));
					break;
				case "PIDS_ID_RUSER":
					result[item] = await reader.userName(await status_int("Uid", 0));
					break;
				case "PIDS_ID_SUSER":
					result[item] = await reader.userName(await status_int("Uid", 2));
					break;
				case "PIDS_ID_EGROUP":
					result[item] = await reader.groupName(await status_int("Gid", 1));
					break;
				case "PIDS_ID_LOGIN":
					result[item] = BigInt.asIntN(32, await scalar("loginuid"));
					break;
				case "PIDS_STATE":
					result[item] = (await statParsed("3")).state;
					break;
				case "PIDS_CMD":
					result[item] = (await statParsed("2")).comm;
					break;
				case "PIDS_CMDLINE":
					result[item] = nul(await read("cmdline", "cmdline")) || "[" + (await statParsed("2")).comm + "]";
					break;
				case "PIDS_CMDLINE_V":
					result[item] = await read("cmdline", "cmdline");
					break;
				case "PIDS_ENVIRON_V":
					result[item] = await read("environ", "environ");
					break;
				case "PIDS_ENVIRON":
					result[item] = nul(await read("environ", "environ")) || "-";
					break;
				case "PIDS_EXE":
					result[item] = await link("exe");
					break;
				case "PIDS_TTY_NAME":
					result[item] = await reader.ttyName(await stat(7), tid ?? pid);
					break;
				case "PIDS_PROCESSOR_NODE":
					result[item] = await reader.processorNode(await stat(39));
					break;
				case "PIDS_WCHAN_NAME":
					result[item] = (await read("wchan", "wchan")).trim();
					break;
				case "PIDS_OOM_ADJ":
					result[item] = await scalar("oom_score_adj");
					break;
				case "PIDS_OOM_SCORE":
					result[item] = await scalar("oom_score");
					break;
				case "PIDS_TICS_ALL":
					result[item] = await ticks(false);
					break;
				case "PIDS_TICS_ALL_C":
					result[item] = await ticks(true);
					break;
				case "PIDS_TICS_ALL_DELTA": {
					const current = await ticks(false);
					result.PIDS_TICS_ALL = current;
					result.PIDS_TICS_BEGAN = await stat(22);
					result[item] = await delta("PIDS_TICS_ALL", current);
					break;
				}
				case "PIDS_FLT_MAJ_DELTA":
				case "PIDS_FLT_MIN_DELTA": {
					const key = item.slice(0, -6), val = await stat(statItems[key]);
					result[key] = val;
					result.PIDS_TICS_BEGAN = await stat(22);
					result[item] = await delta(key, val);
					break;
				}
				case "PIDS_TIME_ELAPSED":
					result[item] = await elapsed();
					break;
				case "PIDS_UTILIZATION":
				case "PIDS_UTILIZATION_C": {
					const e = await elapsed();
					if (e <= 0) throw new ProcUnavailable(base + "/stat", "elapsed");
					result[item] = Number(await ticks(item.endsWith("_C"))) / Number(reader.hertz) / e * 100;
					break;
				}
				case "PIDS_VM_USED":
					result[item] = await status_int("VmRSS") + await status_int("VmSwap");
					break;
				case "PIDS_SMAP_PRV_TOTAL":
					result[item] = await kv_int("smaps_rollup", "Private_Clean") + await kv_int("smaps_rollup", "Private_Dirty");
					break;
				case "PIDS_SUPGIDS":
				case "PIDS_SUPGROUPS": {
					const raw = (await status("Groups")).trim();
					const gids = raw ? raw.split(/\s+/).map((v) => integer(v, base + "/status", "Groups")) : [];
					result[item] = item === "PIDS_SUPGIDS" ? gids.join(",") : (await Promise.all(gids.map((g) => reader.groupName(g)))).join(",");
					break;
				}
				case "PIDS_CGROUP":
				case "PIDS_CGNAME": {
					const groups = (await read("cgroup", "cgroup")).split("\n").filter((line) => line && !line.endsWith("/")).join(",") || "-";
					const at = groups.indexOf(":name=");
					result[item] = item === "PIDS_CGNAME" && at >= 0 && groups[at + 6] ? groups.slice(at + 6) : groups;
					break;
				}
				case "PIDS_LXCNAME": {
					const raw = await read("cgroup", "cgroup");
					let name = "-";
					for (const delimiter of [
						"lxc.payload.",
						"lxc.payload/",
						"lxc/"
					]) {
						const first = raw.indexOf(delimiter);
						if (first < 0) continue;
						const line = raw.slice(first).split("\n")[0];
						name = line.slice(line.lastIndexOf(delimiter) + delimiter.length).split("/")[0];
						break;
					}
					result[item] = name;
					break;
				}
				case "PIDS_AUTOGRP_ID":
				case "PIDS_AUTOGRP_NICE": {
					const m = /\/autogroup-(\d+) nice (-?\d+)/.exec(await read("autogroup", "autogroup"));
					result[item] = integer(m?.[item.endsWith("_ID") ? 1 : 2], base + "/autogroup", item);
					break;
				}
				default: throw new ProcUnavailable(base, item);
			}
		} catch (error) {
			if (!tolerateUnavailable || !(error instanceof ProcUnavailable)) throw error;
			delete result[item];
		}
		return result;
	}

// src/userland/procps/top/session-proc.ts
	function session_proc_reader(api, caller, identity) {
		const call = async (op, path) => await api.readProc(op, path, caller);
		return {
			available: (path, field) => api.procAvailable(path, field, caller),
			async read(path) {
				const value = await call("read", path);
				if (!(value instanceof Uint8Array) && !ArrayBuffer.isView(value)) throw new ProcUnavailable(path, "read");
				return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
			},
			async list(path) {
				const value = await call("list", path);
				if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) throw new ProcUnavailable(path, "list");
				return value;
			},
			async readlink(path) {
				const value = await call("readlink", path);
				if (typeof value !== "string") throw new ProcUnavailable(path, "readlink");
				return value;
			},
			hertz: 100n,
			pageBytes: 65536n,
			userName: identity.userName,
			groupName: identity.groupName,
			async ttyName(_device, pid) {
				throw new ProcUnavailable("/proc/" + pid + "/stat", "tty_name");
			},
			async processorNode(cpu) {
				throw new ProcUnavailable("/sys/devices/system/cpu/cpu" + cpu, "numa_node");
			}
		};
	}
	const STAT_PREFETCH_FIELDS = {
		PIDS_ID_PPID: ["4"],
		PIDS_ID_PGRP: ["5"],
		PIDS_ID_SESSION: ["6"],
		PIDS_ID_TPGID: ["8"],
		PIDS_FLAGS: ["9"],
		PIDS_FLT_MIN: ["10"],
		PIDS_FLT_MAJ: ["12"],
		PIDS_PRIORITY: ["18"],
		PIDS_NICE: ["19"],
		PIDS_NLWP: ["20"],
		PIDS_TICS_BEGAN: ["22"],
		PIDS_PROCESSOR: ["39"],
		PIDS_STATE: ["3"],
		PIDS_CMD: ["2"],
		PIDS_CMDLINE: ["2"],
		PIDS_TTY_NAME: ["7"],
		PIDS_PROCESSOR_NODE: ["39"],
		PIDS_TICS_ALL: ["14", "15"],
		PIDS_TICS_ALL_C: [
			"14",
			"15",
			"16",
			"17"
		],
		PIDS_TICS_ALL_DELTA: [
			"14",
			"15",
			"22"
		],
		PIDS_FLT_MAJ_DELTA: ["12", "22"],
		PIDS_FLT_MIN_DELTA: ["10", "22"],
		PIDS_TIME_ELAPSED: ["22"],
		PIDS_UTILIZATION: [
			"14",
			"15",
			"22"
		],
		PIDS_UTILIZATION_C: [
			"14",
			"15",
			"16",
			"17",
			"22"
		],
		PIDS_MEM_VIRT: ["23"],
		PIDS_MEM_RES: ["24"]
	};
	const STATM_PREFETCH_FIELDS = {
		PIDS_MEM_VIRT: "0",
		PIDS_MEM_RES: "1",
		PIDS_MEM_SHR: "2",
		PIDS_MEM_CODE: "3",
		PIDS_MEM_DATA: "5"
	};
	const STATUS_PREFETCH_FIELDS = {
		PIDS_ID_TGID: "Tgid",
		PIDS_ID_EUID: "Uid",
		PIDS_ID_RUID: "Uid",
		PIDS_ID_SUID: "Uid",
		PIDS_ID_FUID: "Uid",
		PIDS_ID_EGID: "Gid",
		PIDS_ID_EUSER: "Uid",
		PIDS_ID_RUSER: "Uid",
		PIDS_ID_SUSER: "Uid",
		PIDS_ID_EGROUP: "Gid",
		PIDS_VM_SWAP: "VmSwap",
		PIDS_VM_RSS_ANON: "RssAnon",
		PIDS_VM_RSS_FILE: "RssFile",
		PIDS_VM_RSS_LOCKED: "VmLck",
		PIDS_VM_RSS_SHARED: "RssShmem",
		PIDS_SUPGIDS: "Groups",
		PIDS_SUPGROUPS: "Groups"
	};
	async function session_tasks(reader, items, previous, pids = [], threads = false) {
		const uptimePath = "/proc/uptime";
		if (!await reader.available(uptimePath, "uptime")) throw new ProcUnavailable(uptimePath, "uptime");
		const uptime = Number(new TextDecoder().decode(await reader.read(uptimePath)).split(/\s+/)[0]);
		if (!Number.isFinite(uptime)) throw new ProcUnavailable(uptimePath, "uptime");
		const all = (await reader.list("/proc")).filter((x) => /^\d+$/.test(x)).map(Number);
		const targetPids = pids.length ? all.filter((pid) => pids.includes(pid)) : all;
		if (reader.prefetch && !threads && targetPids.length > 0) {
			const uniqueItems = new Set(items);
			const statFields = /* @__PURE__ */ new Set(), statmFields = /* @__PURE__ */ new Set(), statusFields = /* @__PURE__ */ new Set();
			let needCmdline = false;
			for (const item of uniqueItems) {
				const sf = STAT_PREFETCH_FIELDS[item];
				if (sf) for (const f of sf) statFields.add(f);
				if (Object.hasOwn(STATM_PREFETCH_FIELDS, item)) statmFields.add(STATM_PREFETCH_FIELDS[item]);
				if (Object.hasOwn(STATUS_PREFETCH_FIELDS, item)) statusFields.add(STATUS_PREFETCH_FIELDS[item]);
				if (item === "PIDS_VM_USED") {
					statusFields.add("VmRSS");
					statusFields.add("VmSwap");
				}
				if (item === "PIDS_CMDLINE" || item === "PIDS_CMDLINE_V") needCmdline = true;
			}
			const batch = [];
			for (const pid of targetPids) {
				const base = "/proc/" + pid;
				batch.push({
					op: "available",
					path: base,
					field: ""
				});
				if (statFields.size) {
					for (const f of statFields) batch.push({
						op: "available",
						path: base + "/stat",
						field: f
					});
					batch.push({
						op: "read",
						path: base + "/stat"
					});
				}
				if (statmFields.size) {
					for (const f of statmFields) batch.push({
						op: "available",
						path: base + "/statm",
						field: f
					});
					batch.push({
						op: "read",
						path: base + "/statm"
					});
				}
				if (statusFields.size) {
					for (const f of statusFields) batch.push({
						op: "available",
						path: base + "/status",
						field: f
					});
					batch.push({
						op: "read",
						path: base + "/status"
					});
				}
				if (needCmdline) {
					batch.push({
						op: "available",
						path: base + "/cmdline",
						field: "cmdline"
					});
					batch.push({
						op: "read",
						path: base + "/cmdline"
					});
				}
			}
			await reader.prefetch(batch);
		}
		const rows = /* @__PURE__ */ new Map();
		for (const pid of targetPids) {
			const taskPath = "/proc/" + pid + "/task";
			if (threads && !await reader.available(taskPath, "")) throw new ProcUnavailable(taskPath, "threads");
			const tids = threads ? (await reader.list(taskPath)).filter((x) => /^\d+$/.test(x)).map(Number) : [null];
			for (const tid of tids) {
				const key = tid ?? pid;
				try {
					const p = await read_task(reader, pid, tid, items, previous.get(key) ?? null, uptime, true);
					if (await reader.available("/proc/" + pid, "")) rows.set(key, p);
				} catch (error) {
					if (!await reader.available("/proc/" + pid, "")) continue;
					throw error;
				}
			}
		}
		return {
			rows,
			uptime
		};
	}
	const decode = new TextDecoder();
	async function session_summary(reader, rows, uptime, clock, history) {
		if (reader.prefetch) {
			const batch = [
				{
					op: "available",
					path: "/proc/loadavg",
					field: "loadavg"
				},
				{
					op: "read",
					path: "/proc/loadavg"
				},
				...[
					"MemTotal",
					"MemFree",
					"MemAvailable",
					"SwapTotal",
					"SwapFree",
					"Cached",
					"SReclaimable",
					"Buffers"
				].map((field) => ({
					op: "available",
					path: "/proc/meminfo",
					field
				})),
				{
					op: "read",
					path: "/proc/meminfo"
				},
				...[
					"user",
					"nice",
					"system",
					"idle",
					"iowait",
					"irq",
					"softirq",
					"steal",
					"guest",
					"guest_nice"
				].map((field) => ({
					op: "available",
					path: "/proc/stat",
					field
				})),
				{
					op: "read",
					path: "/proc/stat"
				}
			];
			await reader.prefetch(batch);
		}
		const fields = async (path, keys) => {
			for (const key of keys) if (!await reader.available(path, key)) return false;
			return true;
		};
		let load = null;
		if (await fields("/proc/loadavg", ["loadavg"])) {
			const values = parse_loadavg(decode.decode(await reader.read("/proc/loadavg"))).avg;
			load = [
				values[0],
				values[1],
				values[2]
			];
		}
		let mem = null;
		if (await fields("/proc/meminfo", [
			"MemTotal",
			"MemFree",
			"MemAvailable",
			"SwapTotal",
			"SwapFree"
		])) {
			const m = parse_meminfo(decode.decode(await reader.read("/proc/meminfo")));
			const get = (key) => {
				const v = m.get(key);
				if (v === void 0) throw new ProcUnavailable("/proc/meminfo", key);
				return v;
			};
			const optional = async (key) => await reader.available("/proc/meminfo", key) ? m.get(key) ?? 0n : 0n;
			mem = {
				total: get("MemTotal"),
				free: get("MemFree"),
				available: get("MemAvailable"),
				cached: await optional("Cached") + await optional("SReclaimable"),
				buffers: await optional("Buffers"),
				swapTotal: get("SwapTotal"),
				swapFree: get("SwapFree")
			};
		}
		let cpu = null;
		const cpus = [];
		if (await fields("/proc/stat", [
			"user",
			"nice",
			"system",
			"idle",
			"iowait",
			"irq",
			"softirq",
			"steal",
			"guest",
			"guest_nice"
		])) {
			const current = parse_cpu_stat(decode.decode(await reader.read("/proc/stat")));
			const previous = history.cpu.get("cpu"), now = current.get("cpu");
			if (previous?.length === 10 && now?.length === 10 && now.every((v, i) => v >= previous[i])) cpu = {
				id: -1,
				coreType: 0,
				tics: now.map((v, i) => v - previous[i])
			};
			for (const [key, values] of current) {
				if (key === "cpu" || !await fields("/proc/stat", [
					key + ":user",
					key + ":nice",
					key + ":system",
					key + ":idle",
					key + ":iowait",
					key + ":irq",
					key + ":softirq",
					key + ":steal",
					key + ":guest",
					key + ":guest_nice"
				])) continue;
				const old = history.cpu.get(key);
				if (old?.length === 10 && values.length === 10 && values.every((v, i) => v >= old[i])) cpus.push({
					id: Number(key.slice(3)),
					coreType: 0,
					tics: values.map((v, i) => v - old[i])
				});
			}
			history.cpu = current;
		}
		const tasks = {
			total: rows.size,
			running: 0,
			sleeping: 0,
			other: 0,
			stopped: 0,
			zombied: 0
		};
		let statesKnown = true;
		for (const p of rows.values()) switch (p.PIDS_STATE) {
			case void 0:
				statesKnown = false;
				break;
			case "R":
				tasks.running++;
				break;
			case "S":
			case "D":
				tasks.sleeping++;
				break;
			case "T":
			case "t":
				tasks.stopped++;
				break;
			case "Z":
				tasks.zombied++;
				break;
			default: tasks.other++;
		}
		return {
			clock,
			uptime,
			users: null,
			load,
			cpu,
			cpus,
			mem,
			tasks: statesKnown ? tasks : {
				total: rows.size,
				running: null,
				sleeping: null,
				other: null,
				stopped: null,
				zombied: null
			}
		};
	}

// src/userland/procps/top/session-run.ts
	async function configs_reads(host, myname) {
		const rc = default_rc();
		const restrict = await host.readConfig("/etc/toprc");
		let secure = restrict !== null && restrict.length > 0;
		let restrictDelay = rc.delay_time;
		if (secure) {
			const n = Number.parseFloat((typeof restrict === "string" ? restrict : new TextDecoder().decode(restrict)).split("\n")[1] ?? "");
			if (Number.isFinite(n)) restrictDelay = Math.fround(n);
		}
		let home = host.env.HOME;
		if (!home?.startsWith("/")) home = await host.passwdHome() ?? void 0;
		if (!home?.startsWith("/")) home = void 0;
		let path = home ? home + "/." + myname + "rc" : "";
		let text = path ? await host.readConfig(path) : null;
		if (text === null) {
			let config = host.env.XDG_CONFIG_HOME;
			if (!config?.startsWith("/")) {
				config = home ? home + "/.config" : void 0;
				if (config) await host.mkdir(config, 448).catch(() => {});
			}
			if (config) {
				await host.mkdir(config + "/procps", 448).catch(() => {});
				path = config + "/procps/" + myname + "rc";
				text = await host.readConfig(path);
			}
		}
		const source = text === null ? "/etc/topdefaultrc" : path;
		if (text === null) text = await host.readConfig(source);
		let read = rc;
		if (text !== null) {
			const p = configs_file(text, source);
			if (typeof p === "string") throw Error(p);
			read = p;
		}
		if (await host.uid() === 0) secure = false;
		if (secure) read.delay_time = restrictDelay;
		return {
			rc: read,
			secure,
			path
		};
	}
	function options_from_rc(rc, secure) {
		const w = rc.win[rc.win_index], flags = w.winflags;
		return {
			batch: false,
			loops: -1,
			secure,
			width_mode: 0,
			thread_mode: false,
			delay_time: rc.delay_time,
			summ_mscale: rc.summ_mscale,
			task_mscale: rc.task_mscale,
			cpu_sum: Boolean(flags & 32768),
			cpu_node: Boolean(flags & 4194304),
			states: Boolean(flags & 8192),
			cmdline: Boolean(flags & 128),
			idle: Boolean(flags & 32),
			maxtasks: w.maxtasks,
			sort_normal: Boolean(flags & 4),
			sortindx: w.sortindx,
			forest: Boolean(flags & 2),
			ctimes: Boolean(flags & 64),
			monpids: [],
			usrseltyp: "",
			usrselflg: true,
			usrseluid: null
		};
	}
	function options_to_rc(options, rc) {
		const w = rc.win[rc.win_index];
		rc.delay_time = options.delay_time;
		rc.summ_mscale = options.summ_mscale;
		rc.task_mscale = options.task_mscale;
		for (const [flag, on] of [
			[32768, options.cpu_sum],
			[4194304, options.cpu_node],
			[8192, options.states],
			[128, options.cmdline],
			[32, options.idle],
			[4, options.sort_normal],
			[2, options.forest],
			[64, options.ctimes]
		]) w.winflags = on ? w.winflags | flag : w.winflags & ~flag;
		w.maxtasks = options.maxtasks;
		w.sortindx = options.sortindx;
	}
	async function run_top(host) {
		initialize_nls();
		const name = host.argv[0].split("/").pop() || "top";
		let entered = false, unsubscribe;
		try {
			const { rc, secure, path } = await configs_reads(host, name);
			const opts = options_from_rc(rc, secure);
			const exit = parse_args(host.argv, opts, host.pid, (n) => host.getpwnam(n));
			if (exit) {
				if (exit.stdout) await host.write(exit.stdout);
				if (exit.stderr) await host.error(exit.stderr);
				return exit.status;
			}
			options_to_rc(opts, rc);
			const pending = [];
			let wakeSleep;
			unsubscribe = host.onSignal?.((sig) => {
				if (signal_action(sig, opts.batch) !== "ignore") {
					pending.push(sig);
					wakeSleep?.();
					host.interruptInput?.();
				}
			});
			if (!opts.batch) {
				if (!await host.isatty()) throw Error(Norm_nlstab.FAIL_tty_get_txt);
				await host.enter();
				entered = true;
			}
			const table = Fieldstab.map((f) => ({ ...f }));
			const interactive = {
				rc,
				options: opts,
				table,
				topPid: null,
				message: "",
				quit: false
			};
			const keyHost = {
				colorCount: host.terminfo?.colors ?? 0,
				inspectWcwidth: host.wcwidth,
				inspectRead: host.inspectRead ? (k, t) => host.inspectRead(k, t) : void 0,
				showInspection: host.showInspection ? (p) => host.showInspection(p) : void 0,
				readKey: () => host.readKey(),
				prompt: (t) => host.prompt(t),
				showText: (t, m) => host.showText(t, m),
				showFields: (t, c) => host.showFields(t, c),
				size: () => host.size(),
				configureWindow: (q) => host.configureWindow?.(q),
				getpwnam: (n) => host.getpwnam(n),
				promptKey: host.promptKey ? (t) => host.promptKey(t) : void 0,
				kill: (p, s) => host.kill(p, s),
				setpriority: (p, n) => host.setpriority(p, n),
				signalNumber: (n) => host.signalNumber(n),
				saveRc: async (text) => {
					if (!path) throw Error("No guest configuration directory");
					await host.writeConfig(path, text);
					return path;
				}
			};
			const windows = rc.win.map((w, i) => ({
				rc: w,
				winnum: i + 1,
				begpflg: 0,
				endpflg: 0,
				pflgsall: [],
				procflgs: [],
				varcolsz: 0,
				columnhdr: "",
				usrseltyp: ""
			}));
			interactive.windows = windows;
			interactive.hidePids = [];
			windows[rc.win_index].selection = {
				usrseltyp: opts.usrseltyp,
				usrselflg: opts.usrselflg,
				usrseluid: opts.usrseluid
			};
			const FAST_REDRAW_KEYS = /* @__PURE__ */ new Set([
				"UP",
				"DOWN",
				"LEFT",
				"RIGHT",
				"PGUP",
				"PGDN",
				"HOME",
				"END",
				"<",
				">",
				"M",
				"P",
				"T",
				"N",
				"R",
				"i",
				"c",
				"S",
				"V",
				"x",
				"y",
				"b",
				"z",
				"B",
				"1",
				"l",
				"t",
				"m",
				"E",
				"e",
				"0",
				"!",
				"v",
				"j",
				"J",
				"L",
				"&",
				"n",
				"#",
				"A",
				"a",
				"w",
				"G"
			]);
			const geometry = {
				w_set: false,
				w_cols: 0,
				w_rows: 0
			}, history = { cpu: /* @__PURE__ */ new Map() };
			let previous = /* @__PURE__ */ new Map(), previousUptime = null, first = true, loops = opts.loops;
			let threadMode = opts.thread_mode;
			let cachedRefreshed = null;
			let cachedSample = null;
			let cachedItemsKey = "";
			let cachedPidWidth = null;
			let cachedCpuCount = void 0;
			let lastSampleAt = 0;
			let forceRefresh = true;
			while (!interactive.quit && !host.aborted()) {
				while (pending.length) {
					const result = await apply_signal(host, pending.shift(), opts.batch);
					if (result.exit !== null) return result.exit;
					if (result.redraw) {
						delete interactive.bottom;
						forceRefresh = true;
					}
				}
				const w = windows[rc.win_index];
				for (const q of windows) q.usrseltyp = q.selection?.usrseltyp ?? "";
				const size = await host.size(), g = adj_geometry(geometry, size.columns, size.rows, opts.batch, opts.width_mode, host.env, w.rc);
				const now = Date.now();
				const delayMs = Math.max(1, rc.delay_time * 1e3);
				const reuseBase = !forceRefresh && !opts.batch && cachedRefreshed !== null && cachedSample !== null && threadMode === opts.thread_mode && now - lastSampleAt < delayMs;
				const cpuCount = reuseBase && cachedCpuCount !== void 0 ? cachedCpuCount : cachedCpuCount = await host.cpuCount();
				interactive.cpuCount = cpuCount;
				const pidW = reuseBase && cachedPidWidth !== null ? cachedPidWidth : cachedPidWidth = await host.pidWidth();
				const computedPmax = zap_fieldstab(table, false, pidW, cpuCount ?? 1, 0, rc, opts.thread_mode);
				const Cpu_pmax = cpuCount === null ? 1e400 : computedPmax;
				const items = calibrate_fields(table, rc.mode_altscr ? windows : [w], g.Screen_cols, Boolean(rc.mode_altscr), bottom_items(interactive));
				const itemsKey = items.join(",");
				const needRefresh = !reuseBase || itemsKey !== cachedItemsKey;
				if (threadMode !== opts.thread_mode) {
					previous = /* @__PURE__ */ new Map();
					previousUptime = null;
					threadMode = opts.thread_mode;
				}
				let refreshed;
				let sample;
				if (needRefresh) {
					try {
						refreshed = await session_tasks(host.reader, items, previous, opts.monpids, opts.thread_mode);
					} catch (error) {
						if (!opts.batch && opts.thread_mode && error instanceof ProcUnavailable && error.field === "threads") {
							opts.thread_mode = false;
							threadMode = false;
							interactive.message = error.message;
							refreshed = await session_tasks(host.reader, items, previous, opts.monpids, false);
						} else throw error;
					}
					if (previousUptime === null) {
						if (opts.batch) {
							await host.sleep(100);
							previous = refreshed.rows;
							previousUptime = refreshed.uptime;
							refreshed = await session_tasks(host.reader, items, previous, opts.monpids, opts.thread_mode);
						} else previousUptime = refreshed.uptime;
					}
					sample = await session_summary(host.reader, refreshed.rows, refreshed.uptime, host.clock(), history);
					cachedRefreshed = refreshed;
					cachedSample = sample;
					cachedItemsKey = itemsKey;
					lastSampleAt = Date.now();
					forceRefresh = false;
				} else {
					refreshed = cachedRefreshed;
					sample = cachedSample;
				}
				const et = refreshed.uptime - (previousUptime ?? refreshed.uptime), scale = 100 / (Number(host.reader.hertz) * (et < .01 ? .005 : et) * (rc.mode_irixps ? 1 : cpuCount ?? 1));
				const fmt = {
					hertz: host.reader.hertz,
					Cpu_pmax,
					Frame_etscale: !rc.mode_irixps && cpuCount === null ? null : Math.fround(scale),
					mem_TOT: sample.mem?.total ?? null,
					Restrict_some: false,
					allowUnknown: true,
					zero_suppress: Boolean(rc.zero_suppress),
					tics_scaled: rc.tics_scaled,
					autox: /* @__PURE__ */ new Set(),
					wcwidth: host.wcwidth
				};
				const rows = [...refreshed.rows.values()];
				interactive.tasks = rows;
				host.configureWindow?.(w.rc);
				let summaryRows = 0;
				const bottom = opts.batch ? null : bot_item_show(interactive, g.Screen_cols, g.Screen_rows, host.wcwidth);
				const frame = frame_make(sample, rc, windows, table, rows, fmt, name, opts.thread_mode, g.Screen_cols, g.Screen_rows - (bottom?.reserved ?? 0), opts.batch ? first : true, opts, g.cpuGraph, g.memGraph, opts.batch ? null : host.terminfo ?? null, (n) => summaryRows = n, interactive.hidePids);
				interactive.topPid = w.firstPid ?? null;
				if (opts.batch) await host.write(frame);
				else await host.showFrame(frame, summaryRows, w.columnhdr, interactive.message, bottom);
				interactive.message = "";
				if (needRefresh) {
					previous = refreshed.rows;
					previousUptime = refreshed.uptime;
				}
				first = false;
				if (loops > 0 && !--loops) break;
				if (opts.batch) {
					if (!pending.length) await Promise.race([host.sleep(rc.delay_time * 1e3), new Promise((resolve) => wakeSleep = resolve)]);
					wakeSleep = void 0;
					forceRefresh = true;
				} else {
					const remaining = Math.max(1, rc.delay_time * 1e3 - (Date.now() - lastSampleAt));
					const event = await host.waitInput(remaining);
					if (event.kind === "eof" && !pending.length) break;
					if (event.kind === "key") {
						await do_key(interactive, keyHost, event.key);
						if (interactive.message) {
							const messages = interactive.messages ?? (interactive.messages = []);
							if (messages.at(-1) !== interactive.message) messages.push(interactive.message);
							if (messages.length > 10) messages.shift();
						}
						if (!FAST_REDRAW_KEYS.has(event.key)) forceRefresh = true;
					} else forceRefresh = true;
				}
			}
			if (opts.batch) await host.write("\n");
			return host.aborted() ? 130 : 0;
		} catch (error) {
			await host.error(name + ": " + String(error.message) + "\n");
			return 1;
		} finally {
			unsubscribe?.();
			if (entered) await host.restore();
		}
	}

// src/userland/procps/top/terminal-host.ts
	const E = "\x1B";
	const clear = "\x1B[H\x1B[2J";
	const home = "\x1B[H";
	const clrEos = "\x1B[J";
	const hide = "\x1B[?25l";
	const normal = "\x1B[?12l\x1B[?25h";
	const huge = "\x1B[?12;25h";
	const keypad = "\x1B[?1h\x1B=";
	const local = "\x1B[?1l\x1B>";
	const cup = (x, y) => "\x1B[" + (y + 1) + ";" + (x + 1) + "H";
	const encoder$1 = new TextEncoder();
	const clone = (t) => ({
		...t,
		cc: t.cc.slice()
	});
	const xterm256 = {
		norm: "\x1B(B\x1B[m",
		bold: "\x1B[1m",
		reverse: "\x1B[7m",
		origPair: "\x1B[39;49m",
		clrEol: "\x1B[K",
		colors: 256,
		setaf: (n) => "\x1B[" + (n < 8 ? "3" + n : n < 16 ? "9" + (n - 8) : "38;5;" + n) + "m"
	};
	function whack_terminal(t) {
		const n = clone(t);
		n.lflag |= 1;
		n.lflag &= -667;
		n.oflag &= -6145;
		n.iflag = (n.iflag | 2) & -2;
		n.cc[6] = 1;
		n.cc[5] = 0;
		return n;
	}
	const keys = {
		"\x1BOA": "UP",
		"\x1BOB": "DOWN",
		"\x1BOC": "RIGHT",
		"\x1BOD": "LEFT",
		"\x1BOH": "HOME",
		"\x1BOF": "END",
		"\x1B[2~": "INS",
		"\x1B[3~": "DEL",
		"\x1B[5~": "PGUP",
		"\x1B[6~": "PGDN",
		"\x1B[Z": "BTAB",
		"\x1B	": "BTAB",
		"\x1Bh": "LEFT",
		"\x1Bj": "DOWN",
		"\x1Bk": "UP",
		"\x1Bl": "RIGHT",
		"\x1B\b": "HOME",
		"\x1B\n": "PGDN",
		"\x1B\v": "PGUP",
		"\x1B\f": "END",
		"è": "LEFT",
		"ê": "DOWN",
		"ë": "UP",
		"ì": "RIGHT",
		"": "HOME",
		"": "PGDN",
		"": "PGUP",
		"": "END",
		"\x1B[A": "UP",
		"\x1B[B": "DOWN",
		"\x1B[C": "RIGHT",
		"\x1B[D": "LEFT",
		"\x1B[H": "HOME",
		"\x1B[F": "END",
		"\x1B": "ESC",
		"": "BKSP",
		"\b": "BKSP",
		"\n": "ENTER",
		"\r": "ENTER"
	};
	var TopTerminal = class {
		terminfo = xterm256;
		original = null;
		caps = null;
		msgRow = 0;
		first = true;
		previousRows = [];
		previousSize = "";
		interrupted = false;
		lastKeyAt = 0;
		invalidate() {
			this.first = true;
			this.previousRows = [];
		}
		interruptInput() {
			this.interrupted = true;
		}
		savedKeys = [];
		decoder = new TextDecoder();
		history = [];
		overwrite = false;
		endpoint;
		wcwidth;
		aborted;
		constructor(endpoint, term, wcwidth, aborted = () => false) {
			this.endpoint = endpoint;
			this.wcwidth = wcwidth;
			this.aborted = aborted;
			if (term !== "xterm-256color") throw Error("Unsupported terminfo: " + term);
		}
		configureWindow(q) {
			this.caps = capsmk(q, this.terminfo);
		}
		size = () => this.endpoint.size();
		isatty = () => this.endpoint.isatty();
		async put(s) {
			const b = encoder$1.encode(s);
			for (let at = 0; at < b.length;) {
				const n = await this.endpoint.write(b.subarray(at));
				if (n <= 0 || n > b.length - at) throw Error("Invalid terminal write count");
				at += n;
			}
		}
		async enter() {
			if (this.original) throw Error("Terminal already entered");
			this.original = clone(await this.endpoint.tcgetattr());
			try {
				await this.endpoint.tcsetattr(whack_terminal(this.original), "flush");
				await this.put(keypad + hide);
				this.invalidate();
			} catch (e) {
				await this.restore();
				throw e;
			}
		}
		async restore() {
			const t = this.original;
			if (!t) return;
			this.original = null;
			await this.endpoint.tcsetattr(t, "flush");
			const { rows } = await this.size();
			await this.put(local + cup(0, rows) + "\n\x1B[?12l\x1B[?25h" + this.terminfo.clrEol);
		}
		translate(b, editing) {
			const text = this.decoder.decode(b);
			if (!text) return "";
			if (editing && text.charCodeAt(0) >= 32 && text.charCodeAt(0) !== 127 && !keys[text]) {
				const all = [...text].map((c) => keys[c] ?? c);
				this.savedKeys.push(...all.slice(1));
				return all[0];
			}
			const last = text.lastIndexOf(E);
			const tail = last < 0 ? text : text.slice(last > 0 && text[last - 1] === E ? last - 1 : last);
			if (this.original && tail === String.fromCharCode(this.original.cc[2])) return "BKSP";
			return keys[tail] ?? (text.startsWith(E) && text.length > 1 ? "" : text[0]);
		}
		async read(editing, ms) {
			if (editing && this.savedKeys.length) return {
				kind: "key",
				key: this.savedKeys.shift()
			};
			this.savedKeys = [];
			const start = Date.now(), size = await this.size();
			let lastSizeCheck = start;
			for (;;) {
				if (this.interrupted) {
					this.interrupted = false;
					return { kind: "interrupt" };
				}
				if (this.aborted()) return { kind: "eof" };
				const b = await this.endpoint.read(false, 255);
				if (b === null) return { kind: "eof" };
				if (b.length) {
					this.lastKeyAt = Date.now();
					return {
						kind: "key",
						key: this.translate(b, editing)
					};
				}
				const now = Date.now();
				if (now - start >= ms) return { kind: "refresh" };
				if (now - lastSizeCheck >= 250) {
					lastSizeCheck = now;
					const next = await this.size();
					if (next.rows !== size.rows || next.columns !== size.columns) return { kind: "refresh" };
				}
				const pollMs = editing || now - this.lastKeyAt < 1e3 ? 4 : 16;
				await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(1, ms - (Date.now() - start)))));
			}
		}
		async waitInput(ms) {
			const r = await this.read(false, ms);
			return r.kind === "interrupt" ? { kind: "refresh" } : r;
		}
		async readKey() {
			for (;;) {
				const r = await this.read(false, 1e400);
				if (r.kind === "eof" || r.kind === "interrupt") return null;
				if (r.kind === "key") return r.key;
			}
		}
		width(s) {
			return encoder$1.encode(s).length - utf8_delta(s, this.wcwidth);
		}
		clip(s, cols) {
			return this.decoder.decode(encoder$1.encode(s).subarray(0, utf8_embody(s, Math.max(0, cols), this.wcwidth)));
		}
		async promptKey(text) {
			const { columns } = await this.size(), c = this.caps;
			await this.put(cup(0, this.msgRow) + (c?.prompt ?? "") + this.clip(text, columns - 2) + " " + (c?.off ?? "") + this.terminfo.clrEol + huge);
			try {
				return await this.readKey();
			} finally {
				await this.put(hide);
			}
		}
		async prompt(text) {
			const { columns } = await this.size(), c = this.caps;
			const p = this.clip(text, columns - 2), beg = this.width(p) + 1;
			await this.put(cup(0, this.msgRow) + (c?.prompt ?? "") + p + " " + (c?.off ?? "") + this.terminfo.clrEol + (this.overwrite ? huge : normal));
			let chars = [], cur = 0, h = -1;
			for (;;) {
				const r = await this.read(true, 1e400);
				if (r.kind === "refresh") continue;
				if (r.kind === "eof" || r.kind === "interrupt" || r.key === "ESC") {
					await this.put(hide);
					return null;
				}
				const key = r.key;
				if (key === "ENTER") {
					const val = chars.join("");
					if (val) this.history = [val, ...this.history.filter((v) => v !== val)].slice(0, 50);
					await this.put(hide);
					return val;
				}
				switch (key) {
					case "INS":
						this.overwrite = !this.overwrite;
						await this.put(this.overwrite ? huge : normal);
						break;
					case "DEL":
						chars.splice(cur, 1);
						break;
					case "BKSP":
						if (cur) chars.splice(--cur, 1);
						break;
					case "LEFT":
						cur = Math.max(0, cur - 1);
						break;
					case "RIGHT":
						cur = Math.min(chars.length, cur + 1);
						break;
					case "HOME":
						cur = 0;
						break;
					case "END":
						cur = chars.length;
						break;
					case "UP":
						if (h + 1 < this.history.length) {
							chars = [...this.history[++h]];
							cur = chars.length;
						}
						break;
					case "DOWN":
						if (h >= 0) {
							chars = [...this.history[--h] ?? ""];
							cur = chars.length;
						}
						break;
					default: if ([...key].length === 1 && key.charCodeAt(0) >= 32 && encoder$1.encode(chars.join("")).length < 251 && beg + this.width(chars.join("")) + 2 < columns) chars.splice(cur++, this.overwrite ? 1 : 0, key);
				}
				await this.put(cup(beg, this.msgRow) + this.terminfo.clrEol + chars.join("") + cup(beg + this.width(chars.slice(0, cur).join("")), this.msgRow));
			}
		}
		async showText(text, mode) {
			const { columns } = await this.size(), c = this.caps;
			const prefix = mode === "color-next" ? home : mode === "color-first" ? huge + clear + home : mode === "help" ? huge + clear : clear;
			await this.put(prefix + show_special(text, columns, this.wcwidth, c?.captab, c?.off, this.terminfo.clrEol) + clrEos);
			this.invalidate();
		}
		async showInspection(page) {
			await this.showText(page.header);
			const c = this.caps, { columns } = await this.size();
			this.msgRow = 3;
			await this.put(cup(0, 3) + (c?.header ?? "") + this.clip(page.status, columns).padEnd(columns) + (c?.off ?? "") + this.terminfo.clrEol);
			for (const [i, line] of page.rows.entries()) {
				const spans = page.spans?.[i], rendered = spans ? spans.map((v) => (v.kind === "control" ? c?.message ?? "" : v.kind === "match" ? c?.header ?? "" : this.terminfo.norm) + v.text + (c?.off ?? "")).join("") : line;
				await this.put(cup(0, i + 4) + rendered + this.terminfo.clrEol);
			}
		}
		async showFields(header, view) {
			await this.showText(header);
			const c = this.caps;
			if (view.error) {
				await this.put(cup(0, 4) + view.error);
				return;
			}
			for (const cell of view.cells) {
				const e = cell.extended ? c?.header ?? "" : "", bold = c?.captab[2] ?? this.terminfo.bold, norm = this.terminfo.norm;
				await this.put(cup(cell.x, cell.y) + (cell.active ? "*" : " ") + (cell.active ? bold : norm) + e + " " + (cell.focused ? c?.header ?? "" : "") + cell.label + norm + (cell.active ? bold : "") + e + " " + cell.suffix + norm);
			}
			await this.put(c?.off ?? "");
		}
		async showFrame(text, summaryRows, _header, message, bottom) {
			this.msgRow = summaryRows;
			const c = this.caps, { rows, columns } = await this.size();
			const key = rows + "x" + columns + ":" + (bottom?.reserved ?? 0);
			if (key !== this.previousSize) {
				this.invalidate();
				this.previousSize = key;
			}
			const lines = text.split("\n");
			const limit = rows - (bottom?.reserved ?? 0), visible = lines.slice(0, limit);
			let output = (this.first ? clear : home) + hide;
			for (let i = 0; i < visible.length; i++) {
				const line = visible[i];
				if (this.first || i === summaryRows || this.previousRows[i] !== line) output += line;
				if (i < visible.length - 1) output += "\n";
			}
			if (visible.length < limit) output += "\n\x1B[J";
			await this.put(output);
			this.previousRows = visible;
			this.first = false;
			if (bottom) {
				const y = Math.max(0, rows - bottom.reserved);
				await this.put(cup(0, y) + (c?.header ?? "") + this.clip(bottom.header, columns).padEnd(columns) + (c?.off ?? "") + cup(0, y + 1) + clrEos);
				for (const [i, part] of bottom.parts.entries()) await this.put((i ? bottom.separator : "") + (i === bottom.focus ? this.terminfo.reverse : this.terminfo.norm) + part + this.terminfo.norm);
			}
			if (message) await this.put(cup(0, this.msgRow) + (c?.message ?? "") + " " + this.clip(message, columns - 2) + " " + (c?.off ?? "") + this.terminfo.clrEol);
		}
	};
	function child_terminal_endpoint(ipc) {
		const call = (f, args = {}) => {
			const r = ipc({
				f,
				...args
			});
			if (r.error) throw Error(r.error);
			return r.value;
		};
		const bytes = (v, method) => {
			if (!Array.isArray(v) || !v.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) throw Error("Invalid " + method + " reply");
			return Uint8Array.from(v);
		};
		const ioctl = (request, data) => bytes(call("vibe.pty.ioctl", {
			fd: 0,
			request,
			...data ? { bytes: Array.from(data) } : {}
		}), "ioctl");
		const decode = (b) => {
			if (b.length !== 60) throw Error("Invalid TCGETS reply");
			const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
			return {
				iflag: v.getUint32(0, true),
				oflag: v.getUint32(4, true),
				cflag: v.getUint32(8, true),
				lflag: v.getUint32(12, true),
				line: b[16],
				cc: b.slice(17, 49),
				ispeed: v.getUint32(52, true),
				ospeed: v.getUint32(56, true)
			};
		};
		const encode = (t) => {
			if (t.cc.length !== 32) throw Error("Invalid termios cc");
			const b = /* @__PURE__ */ new Uint8Array(60), v = new DataView(b.buffer);
			v.setUint32(0, t.iflag, true);
			v.setUint32(4, t.oflag, true);
			v.setUint32(8, t.cflag, true);
			v.setUint32(12, t.lflag, true);
			b[16] = t.line;
			b.set(t.cc, 17);
			v.setUint32(52, t.ispeed, true);
			v.setUint32(56, t.ospeed, true);
			return b;
		};
		return {
			async isatty() {
				return call("tty.isatty", { fd: 0 }) === true && call("tty.isatty", { fd: 1 }) === true;
			},
			async tcgetattr() {
				return decode(ioctl(21505));
			},
			async tcsetattr(t, when) {
				ioctl(when === "flush" ? 21508 : when === "drain" ? 21507 : 21506, encode(t));
			},
			async size() {
				const v = call("tty.getWinSize", { fd: 0 });
				if (!Array.isArray(v) || v.length !== 2 || !v.every((n) => Number.isSafeInteger(n) && n > 0)) throw Error("Invalid tty size");
				return {
					columns: v[0],
					rows: v[1]
				};
			},
			async read(wait, max) {
				const r = call("vibe.pty.read", {
					wait,
					max
				});
				return r === null ? null : bytes(r, "read");
			},
			async write(data) {
				const r = call("vibe.pty.write", {
					fd: 1,
					data: Array.from(data)
				});
				if (typeof r !== "number" || !Number.isInteger(r) || r < 0 || r > data.length) throw Error("Invalid tty write");
				return r;
			}
		};
	}

// src/userland/procps/top/guest.ts
	const encoder = new TextEncoder();
	const decoder = new TextDecoder();
	const signals = {
		HUP: 1,
		INT: 2,
		QUIT: 3,
		ILL: 4,
		TRAP: 5,
		ABRT: 6,
		BUS: 7,
		FPE: 8,
		KILL: 9,
		USR1: 10,
		SEGV: 11,
		USR2: 12,
		PIPE: 13,
		ALRM: 14,
		TERM: 15,
		STKFLT: 16,
		CHLD: 17,
		CONT: 18,
		STOP: 19,
		TSTP: 20,
		TTIN: 21,
		TTOU: 22,
		URG: 23,
		XCPU: 24,
		XFSZ: 25,
		VTALRM: 26,
		PROF: 27,
		WINCH: 28,
		IO: 29,
		PWR: 30,
		SYS: 31
	};
	const signalNumber = (s) => /^\d+$/.test(s) && Number(s) <= 64 ? Number(s) : signals[s.toUpperCase().replace(/^SIG/, "")] ?? null;
	const procErrnos = {
		2: "EACCES",
		28: "EINVAL",
		29: "EIO",
		52: "ENOSYS",
		63: "EPERM",
		71: "ESRCH"
	};
	const procErrors = {
		EACCES: "Permission denied",
		EINVAL: "Invalid argument",
		EIO: "Input/output error",
		ENOSYS: "Function not implemented",
		EPERM: "Operation not permitted",
		ESRCH: "No such process"
	};
	function guest_proc_error(value) {
		const code = typeof value === "number" ? procErrnos[-value] : /^E[A-Z]+/.exec(value)?.[0];
		return code && procErrors[code] || (typeof value === "number" ? "errno " + -value : value);
	}
	function guest_wcwidth(cp) {
		if (cp === 0) return 0;
		if (cp < 32 || cp >= 127 && cp < 160) return -1;
		if (/\p{Mark}/u.test(String.fromCodePoint(cp)) || cp === 8205 || cp === 65039) return 0;
		return cp >= 4352 && (cp <= 4447 || cp === 9001 || cp === 9002 || cp >= 11904 && cp <= 42191 && cp !== 12351 || cp >= 44032 && cp <= 55203 || cp >= 63744 && cp <= 64255 || cp >= 65040 && cp <= 65049 || cp >= 65072 && cp <= 65135 || cp >= 65280 && cp <= 65376 || cp >= 65504 && cp <= 65510 || cp >= 127744 && cp <= 129791 || cp >= 131072 && cp <= 262141) ? 2 : 1;
	}
	async function run_guest(runtime) {
		const proc = runtime.process, fs = runtime.require("node:fs");
		const send = (m) => runtime.ipc.send(m);
		const call = (f, args = {}) => {
			const r = send({
				f,
				...args
			});
			if (r.error) throw Error(r.error);
			return r.value;
		};
		const read = (path) => {
			const v = fs.readFileSync(path);
			return typeof v === "string" ? encoder.encode(v) : Uint8Array.from(v);
		};
		const optional = (p) => {
			try {
				return read(p);
			} catch (e) {
				if (/ENOENT|not found|no such file/i.test(String(e))) return null;
				throw e;
			}
		};
		const entries = (p) => {
			const b = optional(p);
			return b === null ? [] : decoder.decode(b).split("\n").filter((l) => l && l[0] !== "#").map((l) => l.split(":"));
		};
		const passwd = entries("/etc/passwd"), groups = entries("/etc/group");
		let batchSupported = true;
		const prefetchedAvail = /* @__PURE__ */ new Map();
		const prefetchedRead = /* @__PURE__ */ new Map();
		const reader = session_proc_reader({
			procAvailable: (path, field) => {
				const key = path + "\0" + (field ?? "");
				if (prefetchedAvail.has(key)) return prefetchedAvail.get(key);
				return call("vibe.proc.available", {
					path,
					field
				}) === true;
			},
			readProc: (op, path) => {
				if (op === "read" && prefetchedRead.has(path)) {
					const hit = prefetchedRead.get(path);
					if (hit !== null && hit !== void 0) return hit;
				}
				const v = call("vibe.proc.read", {
					op,
					path
				});
				return op === "read" && Array.isArray(v) ? Uint8Array.from(v) : v;
			}
		}, proc.pid, {
			userName: async (uid) => passwd.find((p) => p[2] === String(uid))?.[0] ?? String(uid),
			groupName: async (gid) => groups.find((p) => p[2] === String(gid))?.[0] ?? String(gid)
		});
		reader.prefetch = (requests) => {
			prefetchedAvail.clear();
			prefetchedRead.clear();
			if (!batchSupported || !requests.length) return;
			for (let i = 0; i < requests.length; i += 2048) {
				const slice = requests.slice(i, i + 2048);
				let res;
				try {
					const r = send({
						f: "vibe.proc.batch",
						ops: slice
					});
					if (r.error) {
						batchSupported = false;
						return;
					}
					res = r.value;
				} catch {
					batchSupported = false;
					return;
				}
				if (!Array.isArray(res) || res.length !== slice.length) {
					batchSupported = false;
					return;
				}
				for (let j = 0; j < slice.length; j++) {
					const req = slice[j], entry = res[j];
					if (!entry?.ok) continue;
					if (req.op === "available") prefetchedAvail.set(req.path + "\0" + (req.field ?? ""), entry.value === true);
					else if (req.op === "read") {
						const v = entry.value;
						if (Array.isArray(v)) prefetchedRead.set(req.path, Uint8Array.from(v));
						else if (v instanceof Uint8Array) prefetchedRead.set(req.path, v);
					}
				}
			}
		};
		const status = "/proc/self/status";
		const uid = async () => {
			if (!await reader.available(status, "Uid")) throw new ProcUnavailable(status, "Uid");
			const s = parse_key_values(decoder.decode(await reader.read(status))).get("Uid");
			const v = Number(s?.split(/\s+/)[0]);
			if (!Number.isSafeInteger(v) || v < 0) throw new ProcUnavailable(status, "Uid");
			return v;
		};
		const endpoint = child_terminal_endpoint(send);
		const terminal = new TopTerminal(endpoint, proc.env.TERM ?? "xterm-256color", guest_wcwidth);
		const argv = proc.argv[1]?.endsWith("/top") ? proc.argv.slice(1) : proc.argv;
		const kill = async (pid, signal) => {
			let result;
			try {
				result = call("vibe.proc.kill", {
					pid,
					signal
				});
			} catch (e) {
				throw Error(guest_proc_error(e.message));
			}
			if (typeof result !== "number") throw Error("Invalid kill reply");
			if (result < 0) throw Error(guest_proc_error(result));
		};
		const inspectRead = async (kind, target) => {
			if (kind === "file") return read(target);
			const cp = runtime.require("node:child_process");
			return new Promise((resolve, reject) => {
				const child = cp.spawn("/bin/sh", ["-c", target], { stdio: [
					"ignore",
					"pipe",
					"ignore"
				] });
				const chunks = [];
				let size = 0;
				child.stdout?.on("data", (b) => {
					const a = typeof b === "string" ? encoder.encode(b) : Uint8Array.from(b);
					chunks.push(a);
					size += a.length;
				});
				child.on("error", reject);
				child.on("close", () => {
					const b = new Uint8Array(size);
					let at = 0;
					for (const a of chunks) {
						b.set(a, at);
						at += a.length;
					}
					resolve(b);
				});
			});
		};
		const host = {
			pid: proc.pid,
			argv,
			env: proc.env,
			reader,
			wcwidth: guest_wcwidth,
			async pidWidth() {
				const path = "/proc/sys/kernel/pid_max";
				if (await reader.available(path, "pid_max")) return decoder.decode(await reader.read(path)).trim().length;
				return Math.max(5, ...(await reader.list("/proc")).filter((s) => /^\d+$/.test(s)).map((s) => s.length));
			},
			async cpuCount() {
				return null;
			},
			readConfig: async (p) => optional(p),
			mkdir: async (p, mode) => fs.mkdirSync(p, {
				recursive: true,
				mode
			}),
			writeConfig: async (p, t) => fs.writeFileSync(p, t),
			saveRc: async () => {
				throw Error("Configuration path not initialized");
			},
			uid,
			passwdHome: async () => {
				const id = String(await uid());
				return passwd.find((p) => p[2] === id)?.[5] ?? null;
			},
			getpwnam: (n) => {
				const v = passwd.find((p) => p[0] === n)?.[2];
				return v === void 0 ? null : Number(v);
			},
			clock: () => {
				const d = /* @__PURE__ */ new Date();
				return [
					d.getHours(),
					d.getMinutes(),
					d.getSeconds()
				];
			},
			write: async (s) => {
				proc.stdout.write(s);
			},
			error: async (s) => {
				proc.stderr.write(s);
			},
			terminfo: terminal.terminfo,
			configureWindow: (q) => terminal.configureWindow(q),
			size: async () => await terminal.isatty() ? terminal.size() : {
				columns: Number(proc.env.COLUMNS) || 80,
				rows: Number(proc.env.LINES) || 24
			},
			isatty: terminal.isatty,
			enter: () => terminal.enter(),
			restore: () => terminal.restore(),
			showFrame: (...a) => terminal.showFrame(...a),
			readKey: () => terminal.readKey(),
			prompt: (s) => terminal.prompt(s),
			promptKey: (s) => terminal.promptKey(s),
			showText: (s, m) => terminal.showText(s, m),
			showFields: (...a) => terminal.showFields(...a),
			showInspection: (p) => terminal.showInspection(p),
			inspectRead,
			waitInput: (ms) => terminal.waitInput(ms),
			sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
			aborted: () => false,
			invalidate: () => terminal.invalidate(),
			interruptInput: () => terminal.interruptInput(),
			kill,
			setpriority: async (pid, nice) => {
				try {
					call("vibe.proc.setpriority", {
						pid,
						nice
					});
				} catch (e) {
					throw Error(guest_proc_error(e.message));
				}
			},
			signalNumber,
			onSignal(receive) {
				const listeners = [];
				for (const sig of [
					"HUP",
					"INT",
					"QUIT",
					"PIPE",
					"ALRM",
					"TERM",
					"USR1",
					"USR2",
					"TSTP",
					"TTIN",
					"TTOU",
					"CONT",
					"WINCH"
				]) {
					const name = "SIG" + sig, fn = () => receive(signals[sig]);
					proc.on(name, fn);
					listeners.push([name, fn]);
				}
				return () => {
					for (const [name, fn] of listeners) proc.removeListener?.(name, fn);
				};
			},
			suspendSelf: async () => {
				let resume;
				const continued = new Promise((resolve) => {
					resume = resolve;
				});
				proc.on("SIGCONT", resume);
				try {
					await kill(proc.pid, 19);
					await continued;
				} finally {
					proc.removeListener?.("SIGCONT", resume);
				}
			}
		};
		return run_top(host);
	}

// src/userland/procps/top/guest-main.ts
	const runtime = globalThis;
	const active = setInterval(() => {}, 1e3);
	run_guest(runtime).then((code) => {
		clearInterval(active);
		runtime.process.exit(code);
	}, (error) => {
		clearInterval(active);
		runtime.process.stderr.write("top: " + String(error?.message ?? error) + "\n");
		runtime.process.exit(1);
	});

})();