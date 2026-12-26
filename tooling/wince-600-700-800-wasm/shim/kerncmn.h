#ifndef _VIBE_WINCE_KERNCMN_H_
#define _VIBE_WINCE_KERNCMN_H_

#include <windows.h>
#include <dlist.h>

#ifndef DEBUGCHK
#define DEBUGCHK(exp) ((void)0)
#endif
#ifndef DEBUGMSG
#define DEBUGMSG(cond, printf_exp) ((void)0)
#endif
#ifndef RETAILMSG
#define RETAILMSG(cond, printf_exp) ((void)0)
#endif

#ifndef VERIFY
#define VERIFY(f) (f)
#endif

#ifndef _PREFAST_
#define __in
#define __out
#define __inout
#define __in_opt
#define __out_opt
#define __inout_opt
#endif

#endif
