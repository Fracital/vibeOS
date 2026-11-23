/* Two-module pty test, terminal side (docs/XFCE_TERMINAL_WASM.md).
 *
 * Plays a terminal emulator the way VTE does: posix_openpt (), grantpt (),
 * unlockpt (), ptsname (), the window size on the master, then vfork () a
 * child that starts a session, opens the slave as its controlling terminal,
 * puts it on 0, 1 and 2 and execs pty-child (a separate wasm module in
 * another worker). It then types at the child through the master and
 * checks what the line discipline and the child answer. Every check prints
 * "PASS ..." or "FAIL ..."; the page reads them. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

#include "vibeos-vfork.h"

static int failures;
static int master = -1;
static char seen[65536];
static size_t seen_len;

static void
check (int ok, const char *fmt, ...)
{
	va_list ap;

	printf ("%s ", ok ? "PASS" : "FAIL");
	va_start (ap, fmt);
	vprintf (fmt, ap);
	va_end (ap);
	printf ("\n");
	fflush (stdout);
	if (!ok)
		failures++;
}

/* the terminal's view: everything read from the master so far */
static void
pump (int ms)
{
	struct pollfd p = { master, POLLIN, 0 };

	while (poll (&p, 1, ms) > 0) {
		char buf[4096];
		ssize_t n = read (master, buf, sizeof buf);

		if (n <= 0)
			break;
		if (seen_len + (size_t) n < sizeof seen - 1) {
			memcpy (seen + seen_len, buf, (size_t) n);
			seen_len += (size_t) n;
			seen[seen_len] = 0;
		}
		ms = 50;
	}
}

/* waits until the master output contains WANT */
static int
expect (const char *want, int timeout_ms)
{
	int waited;

	for (waited = 0; waited < timeout_ms; waited += 100) {
		if (strstr (seen, want) != NULL)
			return 1;
		pump (100);
	}
	return strstr (seen, want) != NULL;
}

static void
type (const char *s)
{
	if (write (master, s, strlen (s)) != (ssize_t) strlen (s))
		printf ("FAIL write to the master: %s\n", strerror (errno));
}

static const char *
shown (const char *s)
{
	static char out[2048];
	size_t o = 0;

	for (; *s && o < sizeof out - 8; s++) {
		unsigned char c = (unsigned char) *s;
		if (c == '\r')
			o += snprintf (out + o, sizeof out - o, "\\r");
		else if (c == '\n')
			o += snprintf (out + o, sizeof out - o, "\\n");
		else if (c < 32 || c == 127)
			o += snprintf (out + o, sizeof out - o, "\\x%02x", c);
		else
			out[o++] = (char) c;
	}
	out[o] = 0;
	return out;
}

int
main (void)
{
	struct winsize ws = { 30, 100, 0, 0 };
	char name[64];
	int status = 0, pfd[2];
	pid_t pid, got;

	master = posix_openpt (O_RDWR | O_NOCTTY | O_CLOEXEC);
	check (master >= 0, "posix_openpt () = %d", master);
	check (grantpt (master) == 0 && unlockpt (master) == 0, "grantpt () and unlockpt ()");
	check (ptsname_r (master, name, sizeof name) == 0 && strncmp (name, "/dev/pts/", 9) == 0, "ptsname () = %s", name);
	check (ioctl (master, TIOCSWINSZ, &ws) == 0, "TIOCSWINSZ 30x100 on the master");

	pid = vfork ();
	if (pid == 0) {
		int slave;

		if (setsid () < 0)
			_exit (101);
		slave = open (name, O_RDWR);	/* the session leader acquires it */
		if (slave < 0)
			_exit (102);
		if (ioctl (slave, TIOCSCTTY, 0) < 0)
			_exit (103);
		dup2 (slave, 0);
		dup2 (slave, 1);
		dup2 (slave, 2);
		if (slave > 2)
			close (slave);
		signal (SIGINT, SIG_DFL);
		execl ("/bin/pty-child", "pty-child", "tty", (char *) NULL);
		_exit (127);
	}
	check (pid > 0, "vfork () + execve () started pty-child as pid %d", pid);
	check (fcntl (master, F_GETFD) == FD_CLOEXEC, "the master is still FD_CLOEXEC in the parent after the child's dup2 ()s");

	check (expect ("child: tty=1", 8000), "child: stdin is a tty (isatty)");
	check (expect ("sid=self", 3000), "child: setsid () made it a session leader");
	check (expect ("fg=self", 3000), "child: it is the foreground process group (tcgetpgrp)");
	check (expect ("winsize 30x100", 3000), "child: TIOCGWINSZ on the slave reads the master's 30x100");
	check (expect ("ready", 3000), "child is reading in canonical mode");

	check (tcgetpgrp (master) == pid, "tcgetpgrp (master) = the child (%d)", tcgetpgrp (master));

	type ("hello\r");
	check (expect ("hello\r\n", 3000), "echo: typed \"hello\\r\" echoes \"hello\\r\\n\" (ICRNL, ECHO, ONLCR)");
	check (expect ("got [hello]", 3000), "canonical read: the child read the line \"hello\"");

	type ("abc\x7f" "d\r");
	check (expect ("abc\b \bd", 3000), "VERASE echoes \"\\b \\b\" (ECHOE)");
	check (expect ("got [abd]", 3000), "VERASE: the child read \"abd\"");

	type ("xyz\x15" "ok\r");
	check (expect ("got [ok]", 3000), "VKILL erased the line: the child read \"ok\"");

	type ("raw\r");
	check (expect ("raw on", 3000), "child switched to raw mode (tcsetattr)");
	type ("q\x03z");
	check (expect ("raw [71 03 7a]", 3000), "raw mode: bytes arrive unprocessed, ^C is data without ISIG");

	ws.ws_row = 40;
	ws.ws_col = 120;
	check (ioctl (master, TIOCSWINSZ, &ws) == 0, "TIOCSWINSZ 40x120");
	check (expect ("winch 40x120", 3000), "SIGWINCH reached the foreground process with the new size");

	type ("sleep\r");
	check (expect ("sleeping", 3000), "child sleeps in sleep (100)");
	type ("\x03");
	check (expect ("^C", 3000), "VINTR echoes ^C (ECHOCTL)");
	got = waitpid (pid, &status, 0);
	check (got == pid && WIFSIGNALED (status) && WTERMSIG (status) == SIGINT,
	       "VINTR sent SIGINT to the foreground group: waitpid () = %d, killed by signal %d", got,
	       WIFSIGNALED (status) ? WTERMSIG (status) : -1);
	{
		char buf[64];
		ssize_t n;

		pump (200);
		n = read (master, buf, sizeof buf);
		check (n < 0 && errno == EIO, "after the last slave holder exits the master reads EIO (%zd, %s)", n,
		       n < 0 ? strerror (errno) : "data");
	}

	/* a pipe between two processes */
	check (pipe (pfd) == 0, "pipe ()");
	pid = vfork ();
	if (pid == 0) {
		dup2 (pfd[1], 1);
		close (pfd[0]);
		close (pfd[1]);
		execl ("/bin/pty-child", "pty-child", "pipe", (char *) NULL);
		_exit (127);
	}
	close (pfd[1]);
	{
		char buf[256];
		size_t len = 0;
		ssize_t n;

		while ((n = read (pfd[0], buf + len, sizeof buf - 1 - len)) > 0)
			len += (size_t) n;
		buf[len] = 0;
		check (strcmp (buf, "through the pipe\n") == 0 && n == 0,
		       "the child's stdout was the pipe: read \"%s\" then end of file", shown (buf));
	}
	got = waitpid (pid, &status, 0);
	check (got == pid && WIFEXITED (status) && WEXITSTATUS (status) == 7, "waitpid () = %d, exit status %d", got,
	       WIFEXITED (status) ? WEXITSTATUS (status) : -1);

	/* exec failure inside the vfork () child */
	pid = vfork ();
	if (pid == 0) {
		execl ("/bin/does-not-exist", "x", (char *) NULL);
		_exit (errno == ENOENT ? 42 : 43);
	}
	got = waitpid (pid, &status, 0);
	check (got == pid && WIFEXITED (status) && WEXITSTATUS (status) == 42, "a failed execve () in the child: _exit (42) after ENOENT");

	printf ("terminal output: %s\n", shown (seen));
	printf ("DONE %d failures\n", failures);
	fflush (stdout);
	return failures ? 1 : 0;
}
