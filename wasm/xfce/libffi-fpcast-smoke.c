/* libffi under function pointer cast emulation (build-libffi-wasm.sh).
 *
 * 1. ffi_call () directly on a function taking an int, a double, an int64
 *    and a float and returning a double, and on one returning an int64.
 * 2. With -DWITH_GOBJECT: a GObject signal without a C marshaller, so GLib
 *    calls its handlers through g_cclosure_marshal_generic () (and the _va
 *    variant), that is through ffi_call (). The handler takes an int, a
 *    double, an int64, a float, a string and the user data and returns a
 *    double; another handler takes only the instance, as GLib allows.
 *
 * build-libffi-wasm.sh runs part 1 without the emulation (GLib itself needs
 * it on wasm32) and both parts with -sEMULATE_FUNCTION_POINTER_CASTS under
 * Node; with the unpatched libffi and the emulation the first call throws
 * "Cannot convert ... to a BigInt". */
#include <ffi.h>
#include <stdint.h>
#include <stdio.h>

static double
mix (int i, double d, int64_t l, float f)
{
	return i + d + (double) (l >> 32) + f;
}

static int64_t
wide (int64_t l, int i)
{
	return l * 2 + i;
}

static int
direct_calls (void)
{
	ffi_cif cif;
	ffi_type *mix_args[] = { &ffi_type_sint, &ffi_type_double, &ffi_type_sint64, &ffi_type_float };
	ffi_type *wide_args[] = { &ffi_type_sint64, &ffi_type_sint };
	int i = -3;
	double d = 0.25;
	int64_t l = (int64_t) 5 << 32;
	float f = 1.5f;
	int64_t big = (int64_t) 0x40000000 << 8;
	void *mix_values[] = { &i, &d, &l, &f };
	void *wide_values[] = { &big, &i };
	double r = 0;
	int64_t r64 = 0;

	if (ffi_prep_cif (&cif, FFI_DEFAULT_ABI, 4, &ffi_type_double, mix_args) != FFI_OK)
		return 0;
	ffi_call (&cif, FFI_FN (mix), &r, mix_values);
	if (ffi_prep_cif (&cif, FFI_DEFAULT_ABI, 2, &ffi_type_sint64, wide_args) != FFI_OK)
		return 0;
	ffi_call (&cif, FFI_FN (wide), &r64, wide_values);
	if (r != -3 + 0.25 + 5 + 1.5 || r64 != big * 2 - 3) {
		printf ("FAIL ffi_call: mix=%g wide=%lld\n", r, (long long) r64);
		return 0;
	}
	printf ("PASS ffi_call: mix(int, double, int64, float)=%g wide(int64, int)=0x%llx\n", r, (long long) r64);
	return 1;
}

#ifndef WITH_GOBJECT
int
main (void)
{
	return direct_calls () ? 0 : 1;
}
#else
#include <glib-object.h>

typedef struct { GObject parent; } Probe;
typedef struct { GObjectClass parent; } ProbeClass;
G_DEFINE_TYPE (Probe, probe, G_TYPE_OBJECT)

static guint probe_signal;
static gint seen_int;
static gdouble seen_double;
static gint64 seen_int64;
static gfloat seen_float;
static gchar *seen_string;
static gint seen_data;
static gint short_calls;

static void
probe_class_init (ProbeClass *klass)
{
	/* NULL c_marshaller: GLib uses g_cclosure_marshal_generic () */
	probe_signal = g_signal_new ("probe", G_TYPE_FROM_CLASS (klass), G_SIGNAL_RUN_LAST, 0,
		NULL, NULL, NULL, G_TYPE_DOUBLE, 5,
		G_TYPE_INT, G_TYPE_DOUBLE, G_TYPE_INT64, G_TYPE_FLOAT, G_TYPE_STRING);
}

static void
probe_init (Probe *self)
{
}

static gdouble
on_probe (Probe *self, gint i, gdouble d, gint64 l, gfloat f, const gchar *s, gpointer data)
{
	seen_int = i;
	seen_double = d;
	seen_int64 = l;
	seen_float = f;
	g_free (seen_string);
	seen_string = g_strdup (s);
	seen_data = GPOINTER_TO_INT (data);
	return d * 2 + i;
}

static void
on_probe_short (Probe *self)
{
	short_calls++;
}

int
main (void)
{
	Probe *p = g_object_new (probe_get_type (), NULL);
	gdouble result = 0;

	if (!direct_calls ())
		return 1;
	/* the short handler first: without an accumulator the last handler's
	 * return value is the emission's */
	g_signal_connect (p, "probe", G_CALLBACK (on_probe_short), NULL);
	g_signal_connect (p, "probe", G_CALLBACK (on_probe), GINT_TO_POINTER (42));
	g_signal_emit (p, probe_signal, 0, -7, 1.25, (gint64) 0x123456789aLL, 0.5f, "vibeOS", &result);
	if (seen_int != -7 || seen_double != 1.25 || seen_int64 != (gint64) 0x123456789aLL || seen_float != 0.5f
		|| g_strcmp0 (seen_string, "vibeOS") != 0 || seen_data != 42 || short_calls != 1 || result != 1.25 * 2 - 7) {
		printf ("FAIL int=%d double=%g int64=%" G_GINT64_FORMAT " float=%g string=%s data=%d short=%d result=%g\n",
			seen_int, seen_double, seen_int64, (double) seen_float, seen_string, seen_data, short_calls, result);
		return 1;
	}
	printf ("PASS generic marshaller: int=%d double=%g int64=0x%" G_GINT64_MODIFIER "x float=%g string=%s data=%d short handler=%d result=%g\n",
		seen_int, seen_double, seen_int64, (double) seen_float, seen_string, seen_data, short_calls, result);
	return 0;
}
#endif
