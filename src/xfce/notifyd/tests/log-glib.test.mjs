// GLib adapters used by the old keyfile log migration, checked against the
// host libglib (g_date_time_new_from_iso8601, GKeyFile) compiled at test time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { dateTimeFromIso8601, KeyFile, constantOffset, pathDirname, serializeVariant } from '../xfce-notify-log-util.ts';
import { legacyKeyfileEntries } from '../xfce-notify-log.ts';

const oracleSource = String.raw`
#include <glib.h>
#include <stdio.h>
static void js(const gchar *s) {
	if (s == NULL) { printf("null"); return; }
	putchar('"');
	for (const guchar *p = (const guchar *)s; *p; ++p) {
		if (*p == '"' || *p == '\\') printf("\\%c", *p);
		else if (*p < 0x20) printf("\\u%04x", *p);
		else putchar(*p);
	}
	putchar('"');
}
static void dt(const gchar *text, GTimeZone *tz) {
	GDateTime *d = g_date_time_new_from_iso8601(text, tz);
	if (d == NULL) { printf("null"); return; }
	printf("[\"%" G_GINT64_FORMAT "\",", g_date_time_to_unix(d) * 1000000 + g_date_time_get_microsecond(d));
	js(g_time_zone_get_identifier(g_date_time_get_timezone(d)));
	printf("]");
	g_date_time_unref(d);
}
int main(int argc, char **argv) {
	GTimeZone *utc = g_time_zone_new_utc();
	if (g_strcmp0(argv[1], "variant") == 0) {
		printf("[");
		for (int i = 2; i + 1 < argc; i += 2) {
			GVariant *v = g_variant_parse(G_VARIANT_TYPE(argv[i]), argv[i + 1], NULL, NULL, NULL);
			g_variant_ref_sink(v);
			GBytes *bytes = g_variant_get_data_as_bytes(v);
			gsize n;
			const guchar *p = g_bytes_get_data(bytes, &n);
			printf(i > 2 ? ",\"" : "\"");
			for (gsize k = 0; k < n; ++k) printf("%02x", p[k]);
			printf("\"");
			g_bytes_unref(bytes);
			g_variant_unref(v);
		}
		printf("]\n");
		return 0;
	}
	if (g_strcmp0(argv[1], "iso") == 0) {
		printf("[");
		for (int i = 2; i < argc; ++i) { if (i > 2) printf(","); dt(argv[i], utc); }
		printf("]\n");
		return 0;
	}
	/* keyfile: mirror migrate_old_keyfile field extraction */
	GKeyFile *kf = g_key_file_new();
	if (!g_key_file_load_from_file(kf, argv[2], G_KEY_FILE_NONE, NULL)) { printf("null\n"); return 0; }
	gchar **groups = g_key_file_get_groups(kf, NULL);
	printf("[");
	for (guint i = 0; groups[i] != NULL; ++i) {
		const gchar *g = groups[i];
		if (i) printf(",");
		printf("{\"group\":"); js(g);
		printf(",\"timestamp\":"); dt(g, utc);
		const gchar *keys[] = { "app_name", "app_icon", "summary", "body" };
		for (guint k = 0; k < 4; ++k) {
			gchar *v = g_key_file_get_string(kf, g, keys[k], NULL);
			printf(",\"%s\":", keys[k]); js(v); g_free(v);
		}
		printf(",\"expire\":%d,\"actions\":[", g_key_file_get_integer(kf, g, "expire-timeout", NULL));
		for (gint a = 0; ; ++a) {
			gchar *ik = g_strdup_printf("action-id-%d", a), *lk = g_strdup_printf("action-label-%d", a);
			gchar *id = g_key_file_get_string(kf, g, ik, NULL), *label = g_key_file_get_string(kf, g, lk, NULL);
			g_free(ik); g_free(lk);
			if (id == NULL || label == NULL) { g_free(id); g_free(label); break; }
			if (a) printf(",");
			printf("["); js(id); printf(","); js(label); printf("]");
			g_free(id); g_free(label);
		}
		printf("]}");
	}
	printf("]\n");
	return 0;
}
`;

let oracle = null;
let workdir = null;
test.before(async () => {
	workdir = await mkdtemp(resolve('.parity', 'notifyd-log-glib-'));
	try {
		const flags = execFileSync('pkg-config', ['--cflags', '--libs', 'glib-2.0'], { encoding: 'utf8' }).trim().split(/\s+/);
		await writeFile(join(workdir, 'oracle.c'), oracleSource);
		execFileSync('cc', ['-O0', '-o', join(workdir, 'oracle'), join(workdir, 'oracle.c'), ...flags]);
		oracle = join(workdir, 'oracle');
	} catch { oracle = null; }
});
test.after(async () => { if (workdir) await rm(workdir, { recursive: true, force: true }); });

const isoCases = [
	'2023-05-01T10:20:30', '2023-05-01T10:20:30.123456+02', '2023-05-01t10:20:30Z', '2023-05-01 10:20:30,5-05:30',
	'20230501T102030+0100', '2016-237T00:00:00Z', '2016237T12:00:00', '2016-W34-3T00:00:00Z', '2016W343T010203',
	'2020-W53-7T00:00:00', '2021-W53-1T00:00:00', '2019-W01-1T00:00:00', '2023-12-31T23:59:60', '2023-12-31T23:59:61.5',
	'2023-12-31T23:59:62', '2023-02-29T00:00:00', '2024-02-29T00:00:00', '2023-05-01T24:00:00', '2023-05-01T10:20:30.',
	'2023-05-01T10:20', '2023-05-01', '2023-05-01T10:20:30+25:00', '2023-05-01T10:20:30+24:59', '2023-05-01T10:20:30+0',
	'0001-01-01T00:00:00', '9999-12-31T23:59:59.999999', '0000-01-01T00:00:00', '2023-05-01T10:20:30.0000001',
	'2023-05-01T10:20:30.9999999', '2023-05-01T10:20:30.1234567890123456789012', '2023-366T00:00:00', '2024-366T00:00:00',
	'T10:20:30', '2023-05-01T1:20:30', '2023-05-01T10:20:30-00:00', '2023-05-01T10:20:30Zx', '2009-W01-1T00:00:00',
];

test('ISO 8601 group names parse exactly like g_date_time_new_from_iso8601', (t) => {
	if (!oracle) return t.skip('host glib-2.0 development files not available');
	const expected = JSON.parse(execFileSync(oracle, ['iso', ...isoCases], { encoding: 'utf8' }));
	const actual = isoCases.map((text) => {
		const parsed = dateTimeFromIso8601(text, 'UTC');
		return parsed && [String(parsed.unixMicros), parsed.timezone];
	});
	for (const [i, text] of isoCases.entries()) assert.deepEqual(actual[i], expected[i], text);
});

test('keyfile log entries match GKeyFile string, integer and escape rules', async (t) => {
	if (!oracle) return t.skip('host glib-2.0 development files not available');
	const samples = {
		basic: '# comment\n\n[2023-05-01T10:20:30.123456+02]\napp_name=Mail\napp_icon = mail-unread\nsummary=New\\smail\\nfrom \\\\ you  \nbody=Hi\r\nexpire-timeout= 5000 \naction-id-0=open\naction-label-0=Open\naction-id-1=x\n' +
			'[2023-05-02T00:00:00]\nsummary=bad\\qescape\nexpire-timeout=12abc\naction-id-0=a\naction-label-0=A\n[2023-05-01T10:20:30.123456+02]\nbody=merged, last wins\napp_name=Mail2\n' +
			'  [bad date]  \nsummary=\xff\nexpire-timeout=99999999999\napp_name[de]=Post\nsummary[de]=x\n[x]\nbody=trailing\\',
		keyBeforeGroup: 'summary=x\n[2023-05-01T00:00:00]\n',
		badLine: '[2023-05-01T00:00:00]\njust text\n',
		badGroup: '[]\n',
		encoding: '[2023-05-01T00:00:00]\nEncoding=latin1\n',
		encodingOk: '[2023-05-01T00:00:00]\nEncoding=utf-8\nsummary=ok\n',
		badKey: '[2023-05-01T00:00:00]\n summary =x\nsum mary=y\nk[de_DE.UTF-8@euro]=z\n',
		badKey2: '[2023-05-01T00:00:00]\nk[x y]=z\n',
		empty: '',
		crlf: '[2023-05-01T00:00:00]\r\nsummary=a\r\nbody=b\r',
		groupTrailing: '[2023-05-01T00:00:00] \t\nsummary=a\n[g]x\n',
	};
	for (const [name, text] of Object.entries(samples)) {
		const path = join(workdir, name + '.ini');
		const bytes = Buffer.from(text, 'latin1');
		await writeFile(path, bytes);
		const expected = JSON.parse(execFileSync(oracle, ['keyfile', path], { encoding: 'utf8' }));
		const entries = legacyKeyfileEntries(bytes, 'UTC');
		const keyfile = KeyFile.load(bytes);
		const actual = entries && entries.map((e, i) => ({
			group: keyfile.groups[i],
			timestamp: e.timestamp && [String(e.timestamp.unixMicros), e.timestamp.timezone],
			app_name: e.appId, app_icon: e.iconId, summary: e.summary, body: e.body,
			expire: e.expireTimeout, actions: e.actions.map((a) => [a.id, a.label]),
		}));
		assert.deepEqual(actual, expected, name);
	}
});

test('image-data hints of any type hash the GVariant normal form', (t) => {
	if (!oracle) return t.skip('host glib-2.0 development files not available');
	const v = (signature, value) => ({ signature, value });
	const many = Array.from({ length: 100 }, (_, i) => 'k' + i);
	const cases = [
		['(iiibiiay)', '(1, 2, 4, false, 8, 3, [byte 1, 2, 3])', [1, 2, 4, false, 8, 3, [1, 2, 3]]],
		['s', "'hello'", 'hello'],
		['ay', '[byte 0xff, 0]', Uint8Array.of(255, 0)],
		['ai', '[1, -2]', [1, -2]],
		['as', "['a', 'bc', '']", ['a', 'bc', '']],
		['as', '[' + many.map((s) => `'${s}'`).join(',') + ']', many],
		['aas', "[['a'], [], ['x', 'yz']]", [['a'], [], ['x', 'yz']]],
		['a{sv}', "{'a': <int32 1>, 'bb': <'x'>}", [['a', v('i', 1)], ['bb', v('s', 'x')]]],
		['(sas)', "('x', ['a', 'bc'])", ['x', ['a', 'bc']]],
		['(ssi)', "('ab', 'c', 7)", ['ab', 'c', 7]],
		['(yv)', "(byte 3, <(int64 -5, 'q')>)", [3, v('(xs)', [-5n, 'q'])]],
		['v', '<uint64 18446744073709551615>', v('t', 18446744073709551615n)],
		['(yx)', '(byte 1, int64 2)', [1, 2n]],
		['a(yi)', '[(byte 1, 2), (byte 3, 4)]', [[1, 2], [3, 4]]],
		['()', '()', []],
		['(bd)', '(true, 1.5)', [true, 1.5]],
		['(ya(ss)b)', "(byte 9, [('k', 'v')], true)", [9, [['k', 'v']], true]],
		['(nqhu)', '(int16 -3, uint16 65535, handle 4, uint32 4000000000)', [-3, 65535, 4, 4000000000]],
		['o', "objectpath '/org/xfce'", '/org/xfce'],
	];
	const expected = JSON.parse(execFileSync(oracle, ['variant', ...cases.flatMap(([type, text]) => [type, text])], { encoding: 'utf8' }));
	cases.forEach(([type, text, value], i) => assert.equal(Buffer.from(serializeVariant(type, value)).toString('hex'), expected[i], type + ' ' + text));
});

test('constant offsets and dirname follow gtimezone.c and g_path_get_dirname', () => {
	assert.equal(constantOffset('UTC'), 0);
	assert.equal(constantOffset('Z'), 0);
	assert.equal(constantOffset('+05:30'), 19800);
	assert.equal(constantOffset('-0800'), -28800);
	assert.equal(constantOffset('+24:59'), 89940);
	assert.equal(constantOffset('+25'), null);
	assert.equal(constantOffset('+05:60'), null);
	assert.equal(constantOffset('America/New_York'), null);
	assert.equal(pathDirname('/tmp/x.png'), '/tmp');
	assert.equal(pathDirname('/tmp//x.png'), '/tmp');
	assert.equal(pathDirname('/tmp/'), '/tmp');
	assert.equal(pathDirname('/tmp/a/x.png'), '/tmp/a');
	assert.equal(pathDirname('/x'), '/');
	assert.equal(pathDirname('x'), '.');
});
