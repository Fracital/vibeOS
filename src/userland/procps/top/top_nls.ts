// procps-ng 4.0.4, src/top/top_nls.c (and identifiers from top_nls.h).
// Copyright (C) 2011-2023 Jim Warner <james.warner@comcast.net>
// LGPL-2.0-or-later; see COPYING.LIB.
// C-locale translation; a caller may supply the gettext implementation.

type Gettext = (text: string) => string;
const identity: Gettext = (text) => text;

export const Head_nlstab: Record<string, string> = Object.create(null);
export const Desc_nlstab: Record<string, string> = Object.create(null);
export const Norm_nlstab: Record<string, string> = Object.create(null);
export const Uniq_nlstab: Record<string, string> = Object.create(null);

function build_two_nlstabs (gettext: Gettext): void {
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

function build_norm_nlstab (gettext: Gettext): void {
	Norm_nlstab.EXIT_signals_fmt = gettext("" +
		"\tsignal %d (%s) was caught by %s, please\n" +
		"\tsend bug reports to <procps@freelists.org>\n");
	Norm_nlstab.HELP_cmdline_fmt = "\n" +
		"Usage:\n" +
		" %s [options]\n" +
		"\n" +
		"Options:\n" +
		" -b, --batch-mode                run in non-interactive batch mode\n" +
		" -c, --cmdline-toggle            reverse last remembered 'c' state\n" +
		" -d, --delay =SECS [.TENTHS]     iterative delay as SECS [.TENTHS]\n" +
		" -E, --scale-summary-mem =SCALE  set mem as: k,m,g,t,p,e for SCALE\n" +
		" -e, --scale-task-mem =SCALE     set mem with: k,m,g,t,p for SCALE\n" +
		" -H, --threads-show              show tasks plus all their threads\n" +
		" -i, --idle-toggle               reverse last remembered 'i' state\n" +
		" -n, --iterations =NUMBER        exit on maximum iterations NUMBER\n" +
		" -O, --list-fields               output all field names, then exit\n" +
		" -o, --sort-override =FIELD      force sorting on this named FIELD\n" +
		" -p, --pid =PIDLIST              monitor only the tasks in PIDLIST\n" +
		" -S, --accum-time-toggle         reverse last remembered 'S' state\n" +
		" -s, --secure-mode               run with secure mode restrictions\n" +
		" -U, --filter-any-user =USER     show only processes owned by USER\n" +
		" -u, --filter-only-euser =USER   show only processes owned by USER\n" +
		" -w, --width [=COLUMNS]          change print width [,use COLUMNS]\n" +
		" -1, --single-cpu-toggle         reverse last remembered '1' state\n" +
		"\n" +
		" -h, --help                      display this help text, then exit\n" +
		" -V, --version                   output version information & exit\n" +
		"\n" +
		"For more details see top(1).";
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
	Norm_nlstab.YINSP_dstory_txt = gettext("" +
		"This is simulated output representing the contents of some file or the output\n" +
		"from some command.  Exactly which commands and/or files are solely up to you.\n" +
		"\n" +
		"Although this text is for information purposes only, it can still be scrolled\n" +
		"and searched like real output will be.  You are encouraged to experiment with\n" +
		"those features as explained in the prologue above.\n" +
		"\n" +
		"To enable real Inspect functionality, entries must be added to the end of the\n" +
		"top personal personal configuration file.  You could use your favorite editor\n" +
		"to accomplish this, taking care not to disturb existing entries.\n" +
		"\n" +
		"Another way to add entries is illustrated below, but it risks overwriting the\n" +
		"rcfile.  Redirected echoes must not replace (>) but append (>>) to that file.\n" +
		"\n" +
		"  /bin/echo -e \"pipe\\tOpen Files\\tlsof -P -p %d 2>&1\" >> ~/.toprc\n" +
		"  /bin/echo -e \"file\\tNUMA Info\\t/proc/%d/numa_maps\" >> ~/.toprc\n" +
		"  /bin/echo -e \"pipe\\tLog\\ttail -n200 /var/log/syslog | sort -Mr\" >> ~/.toprc\n" +
		"\n" +
		"If you don't know the location or name of the top rcfile, use the 'W' command\n" +
		"and note those details.  After backing up the current rcfile, try issuing the\n" +
		"above echoes exactly as shown, replacing '.toprc' as appropriate.  The safest\n" +
		"approach would be to use copy then paste to avoid any typing mistakes.\n" +
		"\n" +
		"Finally, restart top to reveal what actual Inspect entries combined with this\n" +
		"new command can offer.  The possibilities are endless, especially considering\n" +
		"that 'pipe' type entries can include shell scripts too!\n" +
		"\n" +
		"For additional important information, please consult the top(1) man document.\n" +
		"Then, enhance top with your very own customized 'file' and/or 'pipe' entries.\n" +
		"\n" +
		"Enjoy!\n");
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

function build_uniq_nlstab (gettext: Gettext): void {
	Uniq_nlstab.KEYS_helpbas_fmt = gettext("" +
		"Help for Interactive Commands~2 - %s\n" +
		"Window ~1%s~6: ~1Cumulative mode ~3%s~2.  ~1System~6: ~1Delay ~3%.1f secs~2; ~1Secure mode ~3%s~2.\n" +
		"\n" +
		"  Z~5,~1B~5,E,e   Global: '~1Z~2' colors; '~1B~2' bold; '~1E~2'/'~1e~2' summary/task memory scale\n" +
		"  l,t,m,I,0 Toggle: '~1l~2' load avg; '~1t~2' task/cpu; '~1m~2' memory; '~1I~2' Irix; '~10~2' zeros\n" +
		"  1,2,3,4,5 Toggle: '~11~2/~12~2/~13~2' cpu/numa views; '~14~2' cpus abreast; '~15~2' P/E-cores\n" +
		"  f,X       Fields: '~1f~2' add/remove/order/sort; '~1X~2' increase fixed-width fields\n" +
		"\n" +
		"  L,&,<,> . Locate: '~1L~2'/'~1&~2' find/again; Move sort column: '~1<~2'/'~1>~2' left/right\n" +
		"  R,H,J,C . Toggle: '~1R~2' Sort; '~1H~2' Threads; '~1J~2' Num justify; '~1C~2' Coordinates\n" +
		"  c,i,S,j . Toggle: '~1c~2' Cmd name/line; '~1i~2' Idle; '~1S~2' Time; '~1j~2' Str justify\n" +
		"  x~5,~1y~5     . Toggle highlights: '~1x~2' sort field; '~1y~2' running tasks\n" +
		"  z~5,~1b~5     . Toggle: '~1z~2' color/mono; '~1b~2' bold/reverse (only if 'x' or 'y')\n" +
		"  u,U,o,O . Filter by: '~1u~2'/'~1U~2' effective/any user; '~1o~2'/'~1O~2' other criteria\n" +
		"  n,#,^O  . Set: '~1n~2'/'~1#~2' max tasks displayed; Show: ~1Ctrl~2+'~1O~2' other filter(s)\n" +
		"  V,v,F   . Toggle: '~1V~2' forest view; '~1v~2' hide/show children; '~1F~2' keep focused\n" +
		"\n" +
		"%s" +
		"  ^G,K,N,U  View: ctl groups ~1^G~2; cmdline ~1^K~2; environment ~1^N~2; supp groups ~1^U~2\n" +
		"  Y,!,^E,P  Inspect '~1Y~2'; Combine Cpus '~1!~2'; Scale time ~1^E~2; View namespaces ~1^P~2\n" +
		"  W,q       Write config file '~1W~2'; Quit '~1q~2'\n" +
		"          ( commands shown with '.' require a ~1visible~2 task display ~1window~2 ) \n" +
		"Press '~1h~2' or '~1?~2' for help with ~1Windows~2,\n" +
		"Type 'q' or <Esc> to continue ");
	Uniq_nlstab.WINDOWS_help_fmt = gettext("" +
		"Help for Windows / Field Groups~2 - \"Current Window\" = ~1 %s ~6\n" +
		"\n" +
		". Use multiple ~1windows~2, each with separate config opts (color,fields,sort,etc)\n" +
		". The 'current' window controls the ~1Summary Area~2 and responds to your ~1Commands~2\n" +
		"  . that window's ~1task display~2 can be turned ~1Off~2 & ~1On~2, growing/shrinking others\n" +
		"  . with ~1NO~2 task display, some commands will be ~1disabled~2 ('i','R','n','c', etc)\n" +
		"    until a ~1different window~2 has been activated, making it the 'current' window\n" +
		". You ~1change~2 the 'current' window by: ~1 1~2) cycling forward/backward;~1 2~2) choosing\n" +
		"  a specific field group; or~1 3~2) exiting the color mapping or fields screens\n" +
		". Commands ~1available anytime   -------------~2\n" +
		"    A       . Alternate display mode toggle, show ~1Single~2 / ~1Multiple~2 windows\n" +
		"    g       . Choose another field group and make it 'current', or change now\n" +
		"              by selecting a number from: ~1 1~2 =%s;~1 2~2 =%s;~1 3~2 =%s; or~1 4~2 =%s\n" +
		". Commands ~1requiring~2 '~1A~2' mode~1  -------------~2\n" +
		"    G       . Change the ~1Name~5 of the 'current' window/field group\n" +
		" ~1*~4  a , w   . Cycle through all four windows:  '~1a~5' Forward; '~1w~5' Backward\n" +
		" ~1*~4  - , _   . Show/Hide:  '~1-~5' ~1Current~2 window; '~1_~5' all ~1Visible~2/~1Invisible~2\n" +
		"  The screen will be divided evenly between task displays.  But you can make\n" +
		"  some ~1larger~2 or ~1smaller~2, using '~1n~2' and '~1i~2' commands.  Then later you could:\n" +
		" ~1*~4  = , +   . Rebalance tasks:  '~1=~5' ~1Current~2 window; '~1+~5' ~1Every~2 window\n" +
		"              (this also forces the ~1current~2 or ~1every~2 window to become visible)\n" +
		"\n" +
		"In '~1A~2' mode, '~1*~4' keys are your ~1essential~2 commands.  Please try the '~1a~2' and '~1w~2'\n" +
		"commands plus the 'g' sub-commands NOW.  Press <Enter> to make 'Current' ");
	Uniq_nlstab.COLOR_custom_fmt = gettext("" +
		"Help for color mapping~2 - \"Current Window\" = ~1 %s ~6\n" +
		"\n" +
		"   color - 04:25:44 up 8 days, 50 min,  7 users,  load average:\n" +
		"   Tasks:~3  64 ~2total,~3   2 ~3running,~3  62 ~2sleeping,~3   0 ~2stopped,~3\n" +
		"   %%Cpu(s):~3  76.5 ~2user,~3  11.2 ~2system,~3   0.0 ~2nice,~3  12.3 ~2idle~3\n" +
		"   ~1 Nasty Message! ~4  -or-  ~1Input Prompt~5\n" +
		"   ~1  PID TTY     PR  NI %%CPU    TIME+   VIRT SWAP S COMMAND    ~6\n" +
		"   17284 ~8pts/2  ~7  8   0  0.0   0:00.75  1380    0 S /bin/bash   ~8\n" +
		"   ~1 8601 pts/1    7 -10  0.4   0:00.03   916    0 R color -b -z~7\n" +
		"   11005 ~8?      ~7  9   0  0.0   0:02.50  2852 1008 S amor -sessi~8\n" +
		"   available toggles: ~1B~2 =disable bold globally (~1%s~2),\n" +
		"       ~1z~2 =color/mono (~1%s~2), ~1b~2 =tasks \"bold\"/reverse (~1%s~2)\n" +
		"\n" +
		"1) Select a ~1target~2 as an upper case letter, ~1current target~2 is ~1 %c ~4:\n" +
		"   S~2 = Summary Data,~1  M~2 = Messages/Prompts,\n" +
		"   H~2 = Column Heads,~1  T~2 = Task Information\n" +
		"2) Select a ~1color~2 as a number or use the up/down arrow keys\n" +
		"   to raise/lower the %d colors value, ~1current color~2 is ~1 %d ~4:\n" +
		"   0~2 = black,~1  1~2 = red,    ~1  2~2 = green,~1  3~2 = yellow,\n" +
		"   4~2 = blue, ~1  5~2 = magenta,~1  6~2 = cyan, ~1  7~2 = white\n" +
		"\n" +
		"3) Then use these keys when finished:\n" +
		"   'q' or <Esc> to abort changes to window '~1%s~2'\n" +
		"   'a' or 'w' to commit & change another, <Enter> to commit and end ");
	Uniq_nlstab.KEYS_helpext_fmt = gettext("" +
		"  d,k,r,^R '~1d~2' set delay; '~1k~2' kill; '~1r~2' renice; ~1Ctrl~2+'~1R~2' renice autogroup\n");
	Uniq_nlstab.FIELD_header_fmt = gettext("" +
		"Fields Management~2 for window ~1%s~6, whose current sort field is ~1%s~2\n" +
		"   Navigate with Up/Dn, Right selects for move then <Enter> or Left commits,\n" +
		"   'd' or <Space> toggles display, 's' sets sort.  Use 'q' or <Esc> to end!\n");
	Uniq_nlstab.STATE_line_1_fmt = gettext("%s:~3" +
		" %3u ~2total,~3 %3u ~2running,~3 %3u ~2sleeping,~3 %3u ~2stopped,~3 %3u ~2zombie~3\n");
	Uniq_nlstab.STATE_lin2x6_fmt = gettext("%s~3" +
		" %#5.1f ~2us,~3 %#5.1f ~2sy,~3 %#5.1f ~2ni,~3 %#5.1f ~2id,~3 %#5.1f ~2wa,~3 %#5.1f ~2hi,~3 %#5.1f ~2si~3 ~1");
	Uniq_nlstab.STATE_lin2x7_fmt = gettext("%s~3" +
		"%#5.1f ~2us,~3%#5.1f ~2sy,~3%#5.1f ~2ni,~3%#5.1f ~2id,~3%#5.1f ~2wa,~3%#5.1f ~2hi,~3%#5.1f ~2si,~3%#5.1f ~2st~3 ~1");
	Uniq_nlstab.MEMORY_line1_fmt = gettext("" +
		"%s %s:~3 %9.9s~2total,~3 %9.9s~2free,~3 %9.9s~2used,~3 %9.9s~2buff/cache~3 ~1    ");
	Uniq_nlstab.MEMORY_line2_fmt = gettext("" +
		"%s %s:~3 %9.9s~2total,~3 %9.9s~2free,~3 %9.9s~2used.~3 %9.9s~2avail %s~3");
	Uniq_nlstab.YINSP_hdsels_fmt = gettext("" +
		"Inspection~2 Pause at: pid ~1%d~6, running ~1%s~6\n" +
		"Use~2:  left/right then <Enter> to ~1select~5 an option; 'q' or <Esc> to ~1end~5 !\n" +
		"Options~2: ~1%s\n");
	Uniq_nlstab.YINSP_hdview_fmt = gettext("" +
		"Inspection~2 View at pid: ~1%s~3, running ~1%s~3.  Locating: ~1%s~6\n" +
		"Use~2:  left/right/up/down/etc to ~1navigate~5 the output; 'L'/'&' to ~1locate~5/~1next~5.\n" +
		"Or~2:   <Enter> to ~1select another~5; 'q' or <Esc> to ~1end~5 !\n");
}

export function initialize_nls (gettext: Gettext = identity, validate = false): void {
	build_two_nlstabs(gettext);
	build_norm_nlstab(gettext);
	build_uniq_nlstab(gettext);
	if(validate) {
		const tables = { Head: Head_nlstab, Desc: Desc_nlstab, Norm: Norm_nlstab, Uniq: Uniq_nlstab };
		for(const [i, key] of ["EU_PID", "EU_PPD", "EU_UED", "EU_UEN", "EU_URD", "EU_URN", "EU_USD", "EU_USN", "EU_GID", "EU_GRP", "EU_PGD", "EU_TTY", "EU_TPG", "EU_SID", "EU_PRI", "EU_NCE", "EU_THD", "EU_CPN", "EU_CPU", "EU_TME", "EU_TM2", "EU_MEM", "EU_VRT", "EU_SWP", "EU_RES", "EU_COD", "EU_DAT", "EU_SHR", "EU_FL1", "EU_FL2", "EU_DRT", "EU_STA", "EU_CMD", "EU_WCH", "EU_FLG", "EU_CGR", "EU_SGD", "EU_SGN", "EU_TGD", "EU_OOA", "EU_OOM", "EU_ENV", "EU_FV1", "EU_FV2", "EU_USE", "EU_NS1", "EU_NS2", "EU_NS3", "EU_NS4", "EU_NS5", "EU_NS6", "EU_LXC", "EU_RZA", "EU_RZF", "EU_RZL", "EU_RZS", "EU_CGN", "EU_NMA", "EU_LID", "EU_EXE", "EU_RSS", "EU_PSS", "EU_PZA", "EU_PZF", "EU_PZS", "EU_USS", "EU_IRB", "EU_IRO", "EU_IWB", "EU_IWO", "EU_AGI", "EU_AGN", "EU_TM3", "EU_TM4", "EU_CUU", "EU_CUC", "EU_NS7", "EU_NS8"].entries()) {
			if(!tables.Head[key]) throw new Error(`\tHead_nlstab[${i}] == NULL\n`);
		}
		for(const [i, key] of ["EU_PID", "EU_PPD", "EU_UED", "EU_UEN", "EU_URD", "EU_URN", "EU_USD", "EU_USN", "EU_GID", "EU_GRP", "EU_PGD", "EU_TTY", "EU_TPG", "EU_SID", "EU_PRI", "EU_NCE", "EU_THD", "EU_CPN", "EU_CPU", "EU_TME", "EU_TM2", "EU_MEM", "EU_VRT", "EU_SWP", "EU_RES", "EU_COD", "EU_DAT", "EU_SHR", "EU_FL1", "EU_FL2", "EU_DRT", "EU_STA", "EU_CMD", "EU_WCH", "EU_FLG", "EU_CGR", "EU_SGD", "EU_SGN", "EU_TGD", "EU_OOA", "EU_OOM", "EU_ENV", "EU_FV1", "EU_FV2", "EU_USE", "EU_NS1", "EU_NS2", "EU_NS3", "EU_NS4", "EU_NS5", "EU_NS6", "EU_LXC", "EU_RZA", "EU_RZF", "EU_RZL", "EU_RZS", "EU_CGN", "EU_NMA", "EU_LID", "EU_EXE", "EU_RSS", "EU_PSS", "EU_PZA", "EU_PZF", "EU_PZS", "EU_USS", "EU_IRB", "EU_IRO", "EU_IWB", "EU_IWO", "EU_AGI", "EU_AGN", "EU_TM3", "EU_TM4", "EU_CUU", "EU_CUC", "EU_NS7", "EU_NS8"].entries()) {
			if(!tables.Desc[key]) throw new Error(`\tDesc_nlstab[${i}] == NULL\n`);
		}
		for(const [i, key] of ["AGNI_invalid_txt", "AGNI_notopen_fmt", "AGNI_nowrite_fmt", "AGNI_valueof_fmt", "AMT_exxabyte_txt", "AMT_gigabyte_txt", "AMT_kilobyte_txt", "AMT_megabyte_txt", "AMT_petabyte_txt", "AMT_terabyte_txt", "BAD_delayint_fmt", "BAD_integers_txt", "BAD_max_task_txt", "BAD_memscale_fmt", "BAD_mon_pids_fmt", "BAD_niterate_fmt", "BAD_numfloat_txt", "BAD_signalid_txt", "BAD_username_txt", "BAD_widtharg_fmt", "CHOOSE_group_txt", "COLORS_nomap_txt", "DELAY_badarg_txt", "DELAY_change_fmt", "DELAY_secure_txt", "DISABLED_cmd_txt", "DISABLED_win_fmt", "EXIT_signals_fmt", "FAIL_alloc_c_txt", "FAIL_alloc_r_txt", "FAIL_rc_open_fmt", "FAIL_re_nice_fmt", "FAIL_signals_fmt", "FAIL_tty_get_txt", "FAIL_tty_set_fmt", "FAIL_widecpu_txt", "FAIL_widepid_txt", "FIND_no_find_fmt", "FIND_no_next_txt", "FOREST_modes_fmt", "FOREST_views_txt", "GET_find_str_txt", "GET_max_task_fmt", "GET_nice_num_fmt", "GET_pid2kill_fmt", "GET_pid2nice_fmt", "GET_sigs_num_fmt", "GET_user_ids_txt", "HELP_cmdline_fmt", "IRIX_curmode_fmt", "LIB_errorcpu_fmt", "LIB_errormem_fmt", "LIB_errorpid_fmt", "LIMIT_exceed_fmt", "MISSING_args_fmt", "NAME_windows_fmt", "NOT_onsecure_txt", "NOT_smp_cpus_txt", "NUMA_nodebad_txt", "NUMA_nodeget_fmt", "NUMA_nodenam_fmt", "NUMA_nodenot_txt", "OFF_one_word_txt", "ON_word_only_txt", "OSEL_casenot_txt", "OSEL_caseyes_txt", "OSEL_errdelm_fmt", "OSEL_errdups_txt", "OSEL_errvalu_fmt", "OSEL_prompts_fmt", "OSEL_statlin_fmt", "RC_bad_entry_fmt", "RC_bad_files_fmt", "SCROLL_coord_fmt", "SELECT_clash_txt", "THREADS_show_fmt", "TIME_accumed_fmt", "UNKNOWN_cmds_txt", "UNKNOWN_opts_fmt", "VERSION_opts_fmt", "WORD_abv_mem_txt", "WORD_abv_swp_txt", "WORD_allcpus_txt", "WORD_another_txt", "WORD_eachcpu_fmt", "WORD_exclude_txt", "WORD_include_txt", "WORD_noneone_txt", "WORD_process_txt", "WORD_threads_txt", "WRITE_rcfile_fmt", "XTRA_badflds_fmt", "XTRA_fixwide_fmt", "XTRA_modebad_txt", "XTRA_vforest_fmt", "XTRA_warncfg_txt", "XTRA_warnold_txt", "XTRA_winsize_txt", "X_BOT_cmdlin_fmt", "X_BOT_ctlgrp_fmt", "X_BOT_envirn_fmt", "X_BOT_msglog_txt", "X_BOT_namesp_fmt", "X_BOT_nodata_txt", "X_BOT_supgrp_fmt", "X_RESTRICTED_txt", "X_SEMAPHORES_fmt", "X_THREADINGS_fmt", "YINSP_demo01_txt", "YINSP_demo02_txt", "YINSP_demo03_txt", "YINSP_deqfmt_txt", "YINSP_deqtyp_txt", "YINSP_dstory_txt", "YINSP_failed_fmt", "YINSP_noent1_txt", "YINSP_noent2_txt", "YINSP_pidbad_fmt", "YINSP_pidsee_fmt", "YINSP_status_fmt", "YINSP_waitin_txt", "YINSP_workin_txt"].entries()) {
			if(!tables.Norm[key]) throw new Error(`\tNorm_nlstab[${i}] == NULL\n`);
		}
		for(const [i, key] of ["COLOR_custom_fmt", "FIELD_header_fmt", "KEYS_helpbas_fmt", "KEYS_helpext_fmt", "MEMORY_line1_fmt", "MEMORY_line2_fmt", "STATE_lin2x6_fmt", "STATE_lin2x7_fmt", "STATE_line_1_fmt", "WINDOWS_help_fmt", "YINSP_hdsels_fmt", "YINSP_hdview_fmt"].entries()) {
			if(!tables.Uniq[key]) throw new Error(`\tUniq_nlstab[${i}] == NULL\n`);
		}
	}
}
