/* vibeOS sample file for upstream Mousepad (wasm/xfce/mousepad-wasm) */
#include <stdio.h>

#define GREETING "Hello from Mousepad"

static int
count_words (const char *text)
{
	int words = 0, in_word = 0;

	for (; *text != '\0'; text++) {
		if (*text == ' ') {
			in_word = 0;
		} else if (!in_word) {
			in_word = 1;
			words++;
		}
	}
	return words;
}

int
main (void)
{
	printf ("%s: %d words\n", GREETING, count_words (GREETING));
	return 0;
}
