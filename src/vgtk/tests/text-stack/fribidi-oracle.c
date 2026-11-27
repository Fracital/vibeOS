// Test-only native FriBidi 1.0.16 paragraph levels.
#include <fribidi.h>
#include <emscripten.h>
#include <stdlib.h>
EMSCRIPTEN_KEEPALIVE int oracle_levels(const FriBidiChar *s,int n,int dir,int *out){
  FriBidiCharType *types=malloc(n*sizeof(*types));
  FriBidiBracketType *brackets=malloc(n*sizeof(*brackets));
  FriBidiLevel *levels=malloc(n*sizeof(*levels));
  FriBidiParType base=dir==0?FRIBIDI_PAR_LTR:dir==1?FRIBIDI_PAR_RTL:dir==3?FRIBIDI_PAR_WRTL:FRIBIDI_PAR_WLTR;
  fribidi_get_bidi_types(s,n,types);fribidi_get_bracket_types(s,n,types,brackets);
  int ok=fribidi_get_par_embedding_levels_ex(types,brackets,n,&base,levels);
  for(int i=0;i<n;i++)out[i]=levels[i];
  free(types);free(brackets);free(levels);
  return ok?(FRIBIDI_IS_RTL(base)?1:0):-1;
}
