/* Two-module pty test, program side (see pty-test.c). Started by
 * pty-test through vfork () and execve () with the pty slave as its
 * controlling terminal, or with a pipe as stdout. */
#define _GNU_SOURCE
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <termios.h>
#include <unistd.h>

static volatile sig_atomic_t winched;

static void
on_winch (int sig)
{
	(void) sig;
	winched = 1;
}

static void
say (const char *s)
{
	if (write (1, s, strlen (s)) < 0)
		_exit (99);
}

int
main (int argc, char **argv)
{
	char buf[512], out[700];
	struct winsize ws;
	struct sigaction sa;

	if (argc > 1 && strcmp (argv[1], "pipe") == 0) {
		say ("through the pipe\n");
		return 7;
	}

	snprintf (out, sizeof out, "child: tty=%d sid=%s fg=%s\n", isatty (0),
	          getsid (0) == getpid () ? "self" : "other", tcgetpgrp (0) == getpgrp () ? "self" : "other");
	say (out);
	if (ioctl (0, TIOCGWINSZ, &ws) == 0) {
		snprintf (out, sizeof out, "winsize %dx%d\n", ws.ws_row, ws.ws_col);
		say (out);
	}
	memset (&sa, 0, sizeof sa);
	sa.sa_handler = on_winch;
	sa.sa_flags = 0;	/* read () returns EINTR, so the size is printed at once */
	sigaction (SIGWINCH, &sa, NULL);
	say ("ready\n");

	for (;;) {
		ssize_t n = read (0, buf, sizeof buf - 1);

		if (winched) {
			winched = 0;
			ioctl (0, TIOCGWINSZ, &ws);
			snprintf (out, sizeof out, "winch %dx%d\n", ws.ws_row, ws.ws_col);
			say (out);
		}
		if (n < 0 && errno == EINTR)
			continue;
		if (n <= 0)
			return 3;
		buf[n] = 0;
		if (n > 0 && buf[n - 1] == '\n')
			buf[--n] = 0;
		snprintf (out, sizeof out, "got [%s]\n", buf);
		say (out);
		if (strcmp (buf, "raw") == 0) {
			struct termios t, saved;
			unsigned char c[3];
			size_t got = 0;

			tcgetattr (0, &t);
			saved = t;
			cfmakeraw (&t);
			tcsetattr (0, TCSANOW, &t);
			say ("raw on\r\n");
			while (got < 3) {
				ssize_t k = read (0, c + got, 3 - got);
				if (k <= 0)
					return 4;
				got += (size_t) k;
			}
			snprintf (out, sizeof out, "raw [%02x %02x %02x]\r\n", c[0], c[1], c[2]);
			say (out);
			tcsetattr (0, TCSANOW, &saved);
		} else if (strcmp (buf, "sleep") == 0) {
			say ("sleeping\n");	/* until ^C: SIGINT's default action */
			for (;;) {
				sleep (100);
				if (winched) {
					winched = 0;
					ioctl (0, TIOCGWINSZ, &ws);
					snprintf (out, sizeof out, "winch %dx%d\n", ws.ws_row, ws.ws_col);
					say (out);
				}
			}
		}
	}
}
