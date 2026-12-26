#ifndef _VIBE_WINCE_CTYPE_H_
#define _VIBE_WINCE_CTYPE_H_

#include <corecrt.h>

#ifndef isspace
#define isspace(c) ((c) == ' ' || (c) == '\t' || (c) == '\n' || (c) == '\r' || (c) == '\v' || (c) == '\f')
#endif
#ifndef isdigit
#define isdigit(c) ((c) >= '0' && (c) <= '9')
#endif
#ifndef isupper
#define isupper(c) ((c) >= 'A' && (c) <= 'Z')
#endif
#ifndef islower
#define islower(c) ((c) >= 'a' && (c) <= 'z')
#endif
#ifndef isalpha
#define isalpha(c) (isupper(c) || islower(c))
#endif
#ifndef isalnum
#define isalnum(c) (isalpha(c) || isdigit(c))
#endif
#ifndef iswspace
#define iswspace(c) ((c) == L' ' || (c) == L'\t' || (c) == L'\n' || (c) == L'\r' || (c) == L'\v' || (c) == L'\f')
#endif
#ifndef iswdigit
#define iswdigit(c) ((c) >= L'0' && (c) <= L'9')
#endif
#ifndef iswupper
#define iswupper(c) ((c) >= L'A' && (c) <= L'Z')
#endif
#ifndef iswlower
#define iswlower(c) ((c) >= L'a' && (c) <= L'z')
#endif

#endif
