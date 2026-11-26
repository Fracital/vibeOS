/* Exercise the actual patched Linux reader with /proc fixtures, not a second
 * parser. Compile against the unpacked private taskmanager-wasm source.
 * No guest or host process is signalled and no /proc files are changed. */
#define _GNU_SOURCE
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <sys/resource.h>
#include "task-manager.h"

static const char *status_text;
static const char *comm_text = "xfce4-taskmanager";
static const char *cmdline_text = "/usr/bin/xfce4-taskmanager\0";
static size_t cmdline_length = sizeof ("/usr/bin/xfce4-taskmanager\0") - 1;

static FILE *
fixture_fopen (const char *path, const char *mode)
{
	static char stat[1024];
	const char *value = NULL;
	size_t size = 0;
	(void) mode;
	if (g_strcmp0 (path, "/proc/42/stat") == 0)
	{
		snprintf (stat, sizeof (stat), "42 (%s) S 1 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 1 65536 1 0\n", comm_text);
		value = stat;
		size = strlen (stat);
	}
	else if (g_strcmp0 (path, "/proc/42/status") == 0)
	{
		value = status_text;
		size = strlen (value);
	}
	else if (g_strcmp0 (path, "/proc/42/cmdline") == 0)
	{
		value = cmdline_text;
		size = cmdline_length;
	}
	else
		return NULL;
	/* fmemopen reads embedded NULs in the cmdline exactly like procfs. */
	return fmemopen ((void *) value, size, "r");
}

#define fopen fixture_fopen
#include "task-manager-linux.c"
#undef fopen

gint
task_pid_compare_fn (gconstpointer a, gconstpointer b)
{
	const Task *left = a, *right = b;
	return (left->pid > right->pid) - (left->pid < right->pid);
}

static void
check_runtime (const char *status, const char *suffix)
{
	Task task;
	status_text = status;
	memset (&task, 0xff, sizeof (task));
	assert (get_task_details (42, &task));
	assert (task.pid == 42);
	assert (task.uid == 1001);
	assert (strcmp (task.name, comm_text) == 0);
	assert (strcmp (task.cmdline, "/usr/bin/xfce4-taskmanager") == 0);
	assert (strcmp (task.runtime_suffix, suffix) == 0);
}

int
main (void)
{
	check_runtime ("Uid:\t1000\t1001\t1000\t1000\nVibeosRuntime:\twasm\n", " (WASM)");
	check_runtime ("VibeosRuntime:\tjs\nUid:\t1000\t1001\t1000\t1000\n", " (JS)");
	check_runtime ("Uid:\t1000\t1001\t1000\t1000\n", "");
	check_runtime ("Uid:\t1000\t1001\t1000\t1000\nVibeosRuntime:\tunknown\n", "");
	check_runtime ("Uid:\t1000\t1001\t1000\t1000\nVibeosRuntimeExtra:\tjs\n", "");
	puts ("PASS patched Linux reader: WASM, JS, same PID runtime switch, missing and unknown field; plain name and cmdline preserved");
	return 0;
}
