#include <fribidi.h>
#include <stdio.h>

int main(void) {
	const FriBidiChar input[] = { 0x0041, 0x05d0, 0x05d1, 0x0042 };
	FriBidiChar visual[4] = { 0 };
	FriBidiStrIndex positions[4] = { 0 };
	FriBidiParType base = FRIBIDI_PAR_LTR;
	FriBidiLevel levels[4] = { 0 };
	FriBidiLevel result = fribidi_log2vis(input, 4, &base, visual, positions, NULL, levels);
	if (!result || visual[0] != 0x0041 || visual[1] != 0x05d1 ||
	    visual[2] != 0x05d0 || visual[3] != 0x0042 ||
	    positions[0] != 0 || positions[1] != 2 ||
	    positions[2] != 1 || positions[3] != 3) {
		fprintf(stderr, "FAIL FriBidi reorder: max=%u visual=%04x,%04x,%04x,%04x map=%d,%d,%d,%d\n",
			(unsigned) result, (unsigned) visual[0], (unsigned) visual[1],
			(unsigned) visual[2], (unsigned) visual[3], (int) positions[0],
			(int) positions[1], (int) positions[2], (int) positions[3]);
		return 1;
	}
	printf("PASS fribidi wasm32 bidi A Hebrew reversed B; levels=%u,%u,%u,%u\n",
		(unsigned) levels[0], (unsigned) levels[1],
		(unsigned) levels[2], (unsigned) levels[3]);
	return 0;
}
