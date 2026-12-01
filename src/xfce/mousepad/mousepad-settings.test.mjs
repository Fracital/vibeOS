// Tests for the Mousepad settings port: gsettings-keyfile.ts (GLib keyfile
// GSettings backend), mousepad-settings-store.ts and mousepad-settings.ts.
// The schema table is checked against the upstream XML, and a differential
// runs the same command sequences through a C oracle on the host GLib
// (g_keyfile_settings_backend_new with the compiled Mousepad schema) and
// through the JS port, comparing file bytes and values after every step.
// The differential skips when cc, pkg-config, gio-2.0 or glib-compile-schemas
// is missing. Run: node --test src/xfce/mousepad/mousepad-settings.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync,copyFileSync} from 'node:fs';
import {readFile,writeFile,rename,mkdir,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

// the sources import each other without extensions, as the bundler resolves them
registerHooks({resolve(specifier,context,next){
	if(/^\.\.?\//.test(specifier)&&!/\.[cm]?[jt]s$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier+'.ts',context.parentURL);
		if(existsSync(url))return {url:url.href,shortCircuit:true};
	}
	// TypeScript sources that name a sibling module by its emitted .js name
	if(/^\.\.?\/.*\.js$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier.replace(/\.js$/,'.ts'),context.parentURL);
		if(!existsSync(new URL(specifier,context.parentURL))&&existsSync(url))return {url:url.href,shortCircuit:true};
	}
	return next(specifier,context);
}});
const kf=await import('./gsettings-keyfile.ts');
const store=await import('./mousepad-settings-store.ts');
const ms=await import('./mousepad-settings.ts');
const {GObject}=await import('../../vgtk/object.ts');

const here=dirname(fileURLToPath(import.meta.url));
const root=join(here,'../../..');
const upstream='/home/dev/src/xfce-demo/upstream/mousepad';
const schemaXml=join(upstream,'mousepad/org.xfce.mousepad.gschema.xml');
const buildScript=join(root,'wasm/xfce/mousepad-wasm/build-mousepad-wasm.sh');

// same reading of the schema XML as the generator of the table
const parseSchemaXml=xml=>{
	const unent=s=>s.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&');
	const attrs=s=>Object.fromEntries([...s.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],unent(m[2])]));
	const body=xml.replace(/<!--[\s\S]*?-->/g,'');
	const enums=Object.fromEntries([...body.matchAll(/<enum\s([^>]*)>([\s\S]*?)<\/enum>/g)].map(m=>[attrs(m[1]).id,[...m[2].matchAll(/<value\s([^>]*)\/>/g)].map(v=>{const a=attrs(v[1]);return [a.nick,Number(a.value)];})]));
	const schemas=[...body.matchAll(/<schema\s([^>]*)>([\s\S]*?)<\/schema>/g)].map(m=>{
		const a=attrs(m[1]);
		const keys=[...m[2].matchAll(/<key\s([^>]*)>([\s\S]*?)<\/key>/g)].map(k=>{
			const ka=attrs(k[1]);
			const o={name:ka.name,type:ka.type??'s',default:unent(/<default>([\s\S]*?)<\/default>/.exec(k[2])[1].trim())};
			if(ka.enum)o.enum=ka.enum;
			const r=/<range\s([^>]*)\/>/.exec(k[2]);
			if(r){const ra=attrs(r[1]);o.range=[ra.min,ra.max];}
			return o;
		});
		const children=[...m[2].matchAll(/<child\s([^>]*)\/>/g)].map(c=>{const ca=attrs(c[1]);return [ca.name,ca.schema];});
		return {id:a.id,path:a.path??null,children,keys};
	});
	return {enums,schemas};
};

const hex=s=>Buffer.from(s,'utf8').toString('hex');
const binHex=s=>Buffer.from(s,'latin1').toString('hex');
// a node fs for the port, with a watch registry the test fires by hand
const nodeFs=()=>{
	const watchers=new Map();
	return {
		watchers,
		readFile:async path=>new Uint8Array(await readFile(path)),
		writeFileAtomic:async(path,data)=>{
			await writeFile(path+'.tmp',data);
			await rename(path+'.tmp',path);
		},
		mkdir:async(path,recursive)=>{await mkdir(path,{recursive});},
		stat:async path=>{const s=await stat(path);return {size:s.size,mtime:s.mtimeMs,directory:s.isDirectory(),readonly:false};},
		watch(path,callback){
			watchers.set(path,[...(watchers.get(path)??[]),callback]);
			return ()=>watchers.set(path,(watchers.get(path)??[]).filter(cb=>cb!==callback));
		},
	};
};
const settingNames=Object.values(ms.MOUSEPAD_SETTING).sort((a,b)=>a<b?-1:a>b?1:0);

// the JS side of the differential: the commands of oracle.c on mousepad-settings.ts
const runJs=async(dir,commands,overrides)=>{
	const conf=join(dir,'Mousepad/settings.conf');
	const fs=nodeFs();
	let logged=0;
	await ms.mousepadSettingsInit({fs,configDir:dir,schemaSource:overrides?store.mousepadSchemaSource(overrides):undefined,warn:()=>{logged=1;}});
	const changed=[];
	for(const setting of settingNames)ms.mousepadSettingConnect(setting,()=>changed.push(setting));
	const out=[];
	const printFile=()=>{
		if(!existsSync(conf))out.push('file missing');
		else out.push('file '+readFileSync(conf).toString('hex'));
	};
	const unhex=h=>Buffer.from(h,'hex').toString('utf8');
	for(const line of commands){
		const a=line.split(' ');
		logged=0;
		changed.length=0;
		if(a[0]==='dump'){
			for(const setting of settingNames){
				const value=kf.variantPrint(ms.mousepadSettingGetVariant(setting));
				const key=ms.mousepadSettingsStore().lookup(setting);
				out.push(setting+'='+value+(key.settings.schema.getKey(key.name).isEnum?' enum='+ms.mousepadSettingGetEnum(setting):''));
			}
			continue;
		}
		if(a[0]==='file'){
			await ms.mousepadSettingsSync();
			printFile();
			continue;
		}
		if(a[0]==='external'){
			await ms.mousepadSettingsSync();
			await fs.writeFileAtomic(conf,Buffer.from(a[1],'hex'));
			for(const cb of fs.watchers.get(conf)??[])cb();
			await ms.mousepadSettingsSync();
			out.push('changed'+(changed.length?' ':'')+[...changed].sort((x,y)=>x<y?-1:x>y?1:0).join(','));
			printFile();
			continue;
		}
		let ret=-1;
		const s=a[1];
		if(a[0]==='bool')ret=ms.mousepadSettingSetVariant(s,{signature:'b',value:Number(a[2])!==0});
		else if(a[0]==='int')ret=ms.mousepadSettingSetInt(s,Number(a[2]));
		else if(a[0]==='uint')ret=ms.mousepadSettingSetVariant(s,{signature:'u',value:Number(a[2])>>>0});
		else if(a[0]==='string')ret=ms.mousepadSettingSetVariant(s,{signature:'s',value:unhex(a[2].slice(1))});
		else if(a[0]==='strv')ret=ms.mousepadSettingSetStrv(s,a[2]==='-'?[]:a[2].split(',').map(x=>unhex(x.slice(1))));
		else if(a[0]==='enum')ret=ms.mousepadSettingSetEnum(s,Number(a[2]));
		else if(a[0]==='variant'){
			const v=kf.variantParseText(a[2],unhex(a[3].slice(1)));
			ret=v?ms.mousepadSettingSetVariant(s,v):2;
		}else if(a[0]==='reset'){
			ms.mousepadSettingReset(s);
			ret=true;
		}
		await ms.mousepadSettingsSync();
		out.push('ret '+Number(ret),'log '+logged);
		printFile();
	}
	await ms.mousepadSettingsFinalize();
	return out;
};

// oracle.c, written to the temp dir and built against the host gio-2.0
const ORACLE=String.raw`// Oracle for mousepad-settings.test.mjs: Mousepad's settings store
// (mousepad-settings-store.c) on the host GLib keyfile backend. Reads one
// command per line on stdin and prints what it did, in the format the JS
// side of the test prints.
#define G_SETTINGS_ENABLE_BACKEND
#include <gio/gio.h>
#include <gio/gsettingsbackend.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { const char *setting; const char *name; GSettings *settings; gboolean is_enum; } Key;
static GHashTable *keys;
static GPtrArray *changed;
static GMainLoop *loop;
static guint timer;
static int logged;
static const char *conf;

static void log_handler (const gchar *d, GLogLevelFlags l, const gchar *m, gpointer u) { logged = 1; }
static GLogWriterOutput log_writer (GLogLevelFlags l, const GLogField *f, gsize n, gpointer u) { logged = 1; return G_LOG_WRITER_HANDLED; }

static gboolean quit (gpointer u) { timer = 0; g_main_loop_quit (loop); return G_SOURCE_REMOVE; }
static void on_changed (GSettings *s, const char *key, gpointer setting)
{
  g_ptr_array_add (changed, g_strdup (setting));
  if (loop && g_main_loop_is_running (loop))
    {
      if (timer) g_source_remove (timer);
      timer = g_timeout_add (400, quit, NULL);
    }
}

static void add_settings (const char *schema_id, GSettingsSchemaSource *source, GSettings *settings)
{
  GSettingsSchema *schema = g_settings_schema_source_lookup (source, schema_id, TRUE);
  gchar **list = g_settings_schema_list_keys (schema), **p;
  const char *prefix = schema_id + strlen ("org.xfce.mousepad") + 1;
  for (p = list; p && *p; p++)
    {
      Key *k = g_new0 (Key, 1);
      GSettingsSchemaKey *sk = g_settings_schema_get_key (schema, *p);
      GVariant *range = g_settings_schema_key_get_range (sk);
      const char *kind;
      g_variant_get (range, "(&sv)", &kind, NULL);
      k->setting = g_strdup_printf ("%s.%s", prefix, *p);
      k->name = g_strdup (*p);
      k->settings = g_object_ref (settings);
      k->is_enum = strcmp (kind, "enum") == 0;
      g_variant_unref (range);
      g_settings_schema_key_unref (sk);
      g_hash_table_insert (keys, (gpointer) k->setting, k);
      g_signal_connect (settings, g_strconcat ("changed::", *p, NULL), G_CALLBACK (on_changed), (gpointer) k->setting);
    }
  g_strfreev (list);
  list = g_settings_schema_list_children (schema);
  for (p = list; p && *p; p++)
    {
      GSettings *child = g_settings_get_child (settings, *p);
      gchar *id = g_strdup_printf ("%s.%s", schema_id, *p);
      add_settings (id, source, child);
      g_free (id);
    }
  g_strfreev (list);
  g_settings_schema_unref (schema);
}

static gchar *unhex (const char *s, gsize *len)
{
  gsize n = strlen (s) / 2, i;
  gchar *out = g_malloc (n + 1);
  for (i = 0; i < n; i++) { char b[3] = { s[2 * i], s[2 * i + 1], 0 }; out[i] = (char) strtol (b, NULL, 16); }
  out[n] = 0;
  if (len) *len = n;
  return out;
}

static void print_file (void)
{
  gchar *data; gsize len, i;
  if (!g_file_get_contents (conf, &data, &len, NULL)) { printf ("file missing\n"); return; }
  printf ("file ");
  for (i = 0; i < len; i++) printf ("%02x", (guchar) data[i]);
  printf ("\n");
  g_free (data);
}

static gint cmp (gconstpointer a, gconstpointer b) { return strcmp (*(const char **) a, *(const char **) b); }

static void dump (void)
{
  GPtrArray *names = g_hash_table_get_keys_as_ptr_array (keys);
  guint i;
  g_ptr_array_sort (names, cmp);
  for (i = 0; i < names->len; i++)
    {
      Key *k = g_hash_table_lookup (keys, names->pdata[i]);
      GVariant *v = g_settings_get_value (k->settings, k->name);
      gchar *t = g_variant_print (v, FALSE);
      if (k->is_enum) printf ("%s=%s enum=%d\n", k->setting, t, g_settings_get_enum (k->settings, k->name));
      else printf ("%s=%s\n", k->setting, t);
      g_free (t);
      g_variant_unref (v);
    }
  g_ptr_array_unref (names);
}

int main (int argc, char **argv)
{
  GSettingsSchemaSource *source;
  GSettingsSchema *schema;
  GSettingsBackend *backend;
  GSettings *root;
  char *line = NULL;
  size_t cap = 0;

  conf = argv[1];
  g_log_set_default_handler (log_handler, NULL);
  g_log_set_writer_func (log_writer, NULL, NULL);
  keys = g_hash_table_new (g_str_hash, g_str_equal);
  changed = g_ptr_array_new_with_free_func (g_free);
  /* mousepad_settings_store_init */
  backend = g_keyfile_settings_backend_new (conf, "/", NULL);
  source = g_settings_schema_source_get_default ();
  schema = g_settings_schema_source_lookup (source, "org.xfce.mousepad", TRUE);
  root = g_settings_new_full (schema, backend, NULL);
  add_settings ("org.xfce.mousepad", source, root);
  loop = g_main_loop_new (NULL, FALSE);

  while (getline (&line, &cap, stdin) > 0)
    {
      gchar **a;
      Key *k = NULL;
      int ret = -1;
      g_strchomp (line);
      if (!*line) continue;
      a = g_strsplit (line, " ", 0);
      logged = 0;
      g_ptr_array_set_size (changed, 0);
      if (a[1]) k = g_hash_table_lookup (keys, a[1]);
      if (strcmp (a[0], "dump") == 0) { dump (); g_strfreev (a); continue; }
      if (strcmp (a[0], "file") == 0) { print_file (); g_strfreev (a); continue; }
      if (strcmp (a[0], "external") == 0)
        {
          /* an empty file arrives as "external" with no argument */
          gsize len; gchar *data = unhex (a[1] ? a[1] : "", &len); guint i;
          g_file_set_contents (conf, data, len, NULL);
          g_free (data);
          timer = g_timeout_add (1500, quit, NULL);
          g_main_loop_run (loop);
          g_ptr_array_sort (changed, cmp);
          printf ("changed");
          for (i = 0; i < changed->len; i++) printf ("%s%s", i ? "," : " ", (char *) changed->pdata[i]);
          printf ("\n");
          print_file ();
          g_strfreev (a);
          continue;
        }
      if (strcmp (a[0], "bool") == 0) ret = g_settings_set_value (k->settings, k->name, g_variant_new_boolean (atoi (a[2])));
      else if (strcmp (a[0], "int") == 0) ret = g_settings_set_value (k->settings, k->name, g_variant_new_int32 ((gint) g_ascii_strtoll (a[2], NULL, 10)));
      else if (strcmp (a[0], "uint") == 0) ret = g_settings_set_value (k->settings, k->name, g_variant_new_uint32 ((guint) g_ascii_strtoll (a[2], NULL, 10)));
      else if (strcmp (a[0], "string") == 0)
        {
          gchar *s = unhex (a[2] + 1, NULL);
          ret = g_settings_set_value (k->settings, k->name, g_variant_new_string (s));
          g_free (s);
        }
      else if (strcmp (a[0], "strv") == 0)
        {
          GPtrArray *v = g_ptr_array_new_with_free_func (g_free);
          if (strcmp (a[2], "-") != 0)
            {
              gchar **items = g_strsplit (a[2], ",", 0), **p;
              for (p = items; *p; p++) g_ptr_array_add (v, unhex (*p + 1, NULL));
              g_strfreev (items);
            }
          g_ptr_array_add (v, NULL);
          ret = g_settings_set_strv (k->settings, k->name, (const gchar * const *) v->pdata);
          g_ptr_array_unref (v);
        }
      else if (strcmp (a[0], "enum") == 0) ret = g_settings_set_enum (k->settings, k->name, atoi (a[2]));
      else if (strcmp (a[0], "variant") == 0)
        {
          gchar *text = unhex (a[3] + 1, NULL);
          GVariant *v = g_variant_parse (G_VARIANT_TYPE (a[2]), text, NULL, NULL, NULL);
          g_free (text);
          if (v) { ret = g_settings_set_value (k->settings, k->name, v); g_variant_unref (v); }
          else ret = 2;
        }
      else if (strcmp (a[0], "reset") == 0) { g_settings_reset (k->settings, k->name); ret = 1; }
      printf ("ret %d\nlog %d\n", ret, logged);
      print_file ();
      fflush (stdout);
      g_strfreev (a);
    }
  g_settings_sync ();
  return 0;
}
`;

test('schema table matches org.xfce.mousepad.gschema.xml',()=>{
	const parsed=parseSchemaXml(readFileSync(schemaXml,'utf8'));
	assert.deepEqual(store.MOUSEPAD_SCHEMA_ENUMS,parsed.enums);
	assert.deepEqual(JSON.parse(JSON.stringify(store.MOUSEPAD_SCHEMAS)),parsed.schemas);
	assert.equal(parsed.schemas.reduce((n,s)=>n+s.keys.length,0),71);
	// every MOUSEPAD_SETTING name of mousepad-settings.h is a key of the table
	const header=readFileSync(join(upstream,'mousepad/mousepad-settings.h'),'utf8');
	const names=Object.fromEntries([...header.matchAll(/#define MOUSEPAD_SETTING_(\w+) "([^"]+)"/g)].map(m=>[m[1],m[2]]));
	assert.deepEqual({...ms.MOUSEPAD_SETTING},names);
	const s=ms.mousepadSettingsStore;
	assert.equal(s(),null);
});

test('installed schemas and the vendor override match the wasm build',()=>{
	// build-mousepad-wasm.sh copies plugins/shortcuts-plugin/*.gschema.xml, of which there are none
	assert.deepEqual(readdirSync(join(upstream,'plugins/shortcuts-plugin')).filter(f=>f.endsWith('.gschema.xml')),[]);
	const script=readFileSync(buildScript,'utf8');
	const body=/50_vibeos-mousepad\.gschema\.override" <<'OVERRIDE'\n([\s\S]*?)\nOVERRIDE/.exec(script)[1];
	const overrides={};
	let group=null;
	for(const line of body.split('\n')){
		const g=/^\[(.+)\]$/.exec(line);
		if(g){group=g[1];overrides[group]??={};continue;}
		const kv=/^([^=]+)=(.*)$/.exec(line);
		if(kv)overrides[group][kv[1]]=kv[2];
	}
	assert.deepEqual(overrides,store.VIBEOS_MOUSEPAD_OVERRIDES);
	const source=store.mousepadSchemaSource();
	assert.deepEqual(source.lookup('org.xfce.mousepad.preferences.file',true).getKey('monitor-disabling-timer').defaultValue,{signature:'u',value:7000});
	assert.equal(source.lookup('org.xfce.mousepad.plugins.gspell',true),null);
});

test('g_variant_parse and g_variant_print for the schema types',()=>{
	const p=kf.variantParseText;
	const cases=[
		['u','7000',7000],['u','uint32 7000',7000],['u','@u 7',7],['u','@i 7',7],['u','0x1F',31],['u','010',8],['u','08',null],['u','0x',null],
		['u','-1',null],['u','4294967295',4294967295],['u','4294967296',null],['u','+5',5],['u','-0',0],['u','1e3',null],['u','  9  ',9],['u','9 9',null],
		['i','-2147483648',-2147483648],['i','2147483648',null],['i','--5',null],['i','-+5',-5],['b','true',true],['b','True',null],['b','1',null],
		['s',"'a'",'a'],['s','"it\'s"',"it's"],['s',"'\\u00e9\\U0001f600'",'\u00e9\u{1f600}'],['s',"'\\u0000'",null],['s',"'\\ud800'",null],['s',"'\\q'",'q'],
		['s',"'a",null],['s','string \'x\'','x'],['s','just \'x\'',null],['s',"<'x'>",null],['s',"b'x'",null],['s','',null],
		['as','[]',[]],['as','@as []',[]],['as',"['a', \"b\"]",['a','b']],['as',"['a',]",null],['as',"[1]",null],['as',"['a' 'b']",null],['as','nothing',null],
	];
	for(const [type,text,want] of cases){
		const got=p(type,text);
		assert.deepEqual(got?got.value:null,want,type+' '+text);
	}
	const pr=(signature,value)=>kf.variantPrint({signature,value});
	assert.equal(pr('s',"it's"),'"it\'s"');
	assert.equal(pr('s','a"b\\c'),"'a\"b\\\\c'");
	assert.equal(pr('s','\t\n\x01\x7f\u00ad\u200b\u{e0001}'),"'\\t\\n\\u0001\\u007f\\u00ad\\u200b\\U000e0001'");
	assert.equal(pr('as',[]),'[]');
	assert.equal(kf.variantPrint({signature:'as',value:[]},true),'@as []');
	assert.equal(pr('as',['a','b']),"['a', 'b']");
	assert.equal(pr('d',1),'1.0');
	assert.equal(pr('d',0.1),'0.10000000000000001');
	assert.equal(pr('d',1e300),'1.0000000000000001e+300');
	assert.equal(kf.variantPrint({signature:'u',value:5},true),'uint32 5');
});

test('GKeyFile keeps comments, order and bytes on rewrite',()=>{
	const k=new kf.GKeyFile();
	const text='# top\r\n\n[a]\n  x = 1 \ny=\xff\n# tail\n\n[b]   \nz=3\nz=4';
	assert.equal(k.loadFromData(text,kf.G_KEY_FILE_KEEP_COMMENTS|kf.G_KEY_FILE_KEEP_TRANSLATIONS),null);
	assert.equal(k.getValue('a','x'),'1 ');
	assert.equal(k.getValue('b','z'),'4');
	assert.deepEqual(k.getKeys('b'),['z','z']);
	k.setValue('a','w','9');
	k.removeKey('b','z');
	// the older duplicate stays in the file but leaves the lookup map
	assert.equal(k.getValue('b','z'),null);
	k.setValue('c','q','1');
	assert.equal(k.toData(),'# top\n\n[a]\nx=1 \ny=\xff\nw=9\n# tail\n\n[b]\nz=3\n\n[c]\nq=1\n');
	const bad=new kf.GKeyFile();
	assert.ok(bad.loadFromData('[a]\nx=1\nnot a line\ny=2\n',kf.G_KEY_FILE_KEEP_COMMENTS) instanceof kf.GKeyFileError);
	assert.equal(bad.toData(),'[a]\nx=1\n');
	assert.equal(kf.isKeyName('font[de_DE.UTF-8@euro]',22),true);
	assert.equal(kf.isKeyName(' x',2),false);
});

test('settings API: typed getters, enums, connect, bind, reset',async()=>{
	const dir=mkdtempSync(join(tmpdir(),'mousepad-settings-'));
	try{
		const warnings=[];
		await ms.mousepadSettingsInit({fs:nodeFs(),configDir:dir,warn:m=>warnings.push(m)});
		const S=ms.MOUSEPAD_SETTING;
		assert.equal(ms.mousepadSettingGetUint(S.MONITOR_DISABLING_TIMER),7000);
		assert.equal(ms.mousepadSettingGetString(S.FONT),'Monospace 10');
		assert.equal(ms.mousepadSettingGetInt(S.INDENT_WIDTH),-1);
		assert.equal(ms.mousepadSettingGetEnum(S.TOOLBAR_ICON_SIZE),2);
		assert.deepEqual(ms.mousepadSettingGetStrv(S.ENABLED_PLUGINS),[]);
		const seen=[];
		const cb=(settings,key,data)=>seen.push([key,data]);
		ms.mousepadSettingConnect(S.TAB_WIDTH,cb,'d1');
		ms.mousepadSettingSetUint(S.TAB_WIDTH,4);
		assert.equal(ms.mousepadSettingGetUint(S.TAB_WIDTH),4);
		assert.equal(ms.mousepadSettingGetBoolean(S.TAB_WIDTH),false);
		ms.mousepadSettingDisconnect(S.TAB_WIDTH,cb,'d1');
		ms.mousepadSettingReset(S.TAB_WIDTH);
		assert.deepEqual(seen,[['tab-width','d1']]);
		assert.equal(ms.mousepadSettingGetUint(S.TAB_WIDTH),8);
		assert.equal(ms.mousepadSettingSetEnum(S.SMART_HOME_END,9),false);
		assert.equal(ms.mousepadSettingSetString(S.FONT,'Sans\0 9'),true);
		assert.equal(ms.mousepadSettingGetString(S.FONT),'Sans');
		const widget=new GObject({active:false});
		const unbind=ms.mousepadSettingBind(S.SEARCH_MATCH_CASE,widget,'active');
		assert.equal(widget.getProperty('active'),false);
		widget.setProperty('active',true);
		assert.equal(ms.mousepadSettingGetBoolean(S.SEARCH_MATCH_CASE),true);
		ms.mousepadSettingSetBoolean(S.SEARCH_MATCH_CASE,false);
		assert.equal(widget.getProperty('active'),false);
		unbind();
		ms.mousepadSettingsAddRoot('org.xfce.mousepad.plugins.gspell');
		assert.equal(ms.mousepadSettingsStore().lookup('plugins.gspell.preferences.default-language'),null);
		ms.mousepadSettingGetBoolean('no.such.key');
		assert.ok(warnings.some(m=>m.includes('no.such.key')));
		await ms.mousepadSettingsFinalize();
		assert.equal(readFileSync(join(dir,'Mousepad/settings.conf'),'latin1'),'[org/xfce/mousepad/preferences/view]\nfont-name=\'Sans\'\n\n[org/xfce/mousepad/state/search]\nmatch-case=false\n');
	}finally{
		await ms.mousepadSettingsFinalize();
		rmSync(dir,{recursive:true,force:true});
	}
});

// the differential against host GLib
const missing=['cc','pkg-config','glib-compile-schemas'].filter(tool=>spawnSync('sh',['-c','command -v '+tool]).status!==0);
if(!missing.length&&spawnSync('pkg-config',['--exists','gio-2.0']).status!==0)missing.push('gio-2.0');
const skip=missing.length?'missing '+missing.join(', '):false;
const V=(setting,type,text)=>`variant ${setting} ${type} x${hex(text)}`;
const STR=(setting,text)=>`string ${setting} x${hex(text)}`;
const STRV=(setting,items)=>`strv ${setting} ${items.length?items.map(i=>'x'+hex(i)).join(','):'-'}`;
const EXT=text=>'external '+binHex(text);
const VIEW='[org/xfce/mousepad/preferences/view]\n';

const sequences={
	fresh:{commands:[
		'dump','reset state.window.top','file',
		'bool preferences.view.show-line-numbers 1','bool preferences.view.show-line-numbers 0','bool state.window.maximized 1',
		'int preferences.view.indent-width 4','int preferences.view.indent-width 33','int preferences.view.indent-width -2','int preferences.view.tab-width 4',
		'uint preferences.view.tab-width 4','uint preferences.view.tab-width 0','uint preferences.file.monitor-disabling-timer 10000',
		'uint preferences.file.monitor-disabling-timer 10001','uint state.window.width -1','uint state.window.height 1280',
		STR('preferences.view.font-name','Sans 12'),STR('preferences.view.color-scheme',"it's"),STR('preferences.view.color-scheme','a"b\\c'),
		STR('preferences.view.color-scheme',"it's \"both\""),STR('preferences.file.default-encoding','\u00e9 \u00fc \u{1f600} \t\n\x01\x7f\u200b\u00ad\u00a0'),
		STR('preferences.window.default-tab-sizes',''),
		STRV('state.application.enabled-plugins',[]),STRV('state.application.enabled-plugins',['shortcuts']),
		STRV('state.search.search-history',["it's",'b"c','x\\y','\u00e9','']),STRV('state.search.replace-history',['a\nb']),
		'enum preferences.view.smart-home-end 2','enum preferences.view.smart-home-end 7','enum preferences.window.toolbar-icon-size 6',
		'enum preferences.window.toolbar-icon-size 0','enum preferences.file.session-restore 4','enum preferences.view.tab-width 1',
		V('preferences.window.opening-mode','s',"'mixed'"),V('preferences.window.opening-mode','s',"'bogus'"),V('state.search.direction','u','0'),
		V('state.search.direction','i','0'),
		'bool preferences.view.show-whitespace 1','bool preferences.view.show-whitespace.trailing 0','bool preferences.view.show-whitespace.leading 0',
		'reset preferences.view.show-whitespace.leading','reset preferences.view.show-whitespace.trailing','reset preferences.view.font-name',
		'reset preferences.view.font-name','reset state.window.left','dump',
	]},
	handwritten:{initial:'# Mousepad settings, edited by hand\n   # indented comment\n\n'+VIEW+
		'font-name=Sans 10\nfont-name[de]=Serif 9\ncolor-scheme=\'unterminated\ntab-width=uint32 4\nindent-width=@i -1\nright-margin-position=0x50\n'+
		'show-line-numbers = true  \nsmart-home-end=\'sometimes\'\nword-wrap=True\nmatch-braces=true\nmatch-braces=false\n'+
		'[org/xfce/mousepad/preferences/window]\t  \ntoolbar-style="both"\nrecent-menu-items=010\ndefault-tab-sizes=\nopening-mode=window\n'+
		'path-in-title=false # trailing\nfoo=bar\n\n[org/xfce/other]\nx=1\n[org/xfce/mousepad/state/search]\nhistory-size=1e3\n'+
		'search-history=[\'x\', "y"]\nreplace-history=[\'x\',]\ndirection=-0\nreplace-all-location=+2\n'+
		'[org/xfce/mousepad/state/application]\nenabled-plugins=@as []\nsession=[1]\n'+
		'[org/xfce/mousepad/state/window]\r\nwidth=800\r\nheight=  600\ntop=-1\nleft=4294967296\n'+
		'[org/xfce/mousepad/preferences/file]\ndefault-encoding="\xff\xfe"\nmake-backup=\xff\nmonitor-changes=nothing\nautosave-timer=600 \n'+
		'session-restore=<\'always\'>\nauto-reload=just true\n# end comment\n',
	commands:[
		'dump',STR('preferences.view.font-name','Sans 11'),'uint preferences.view.tab-width 2','reset preferences.view.match-braces','dump',
		'bool preferences.view.word-wrap 1','bool preferences.window.always-show-tabs 1',STR('preferences.view.color-scheme','classic'),
		STRV('state.application.enabled-plugins',['shortcuts']),'uint state.window.left 10','reset state.search.history-size',
		'bool preferences.file.auto-reload 1','bool preferences.view.show-whitespace.inside 0','dump',
	]},
	partial:{initial:VIEW+'tab-width=3\nthis line is invalid\nshow-line-numbers=true\n',commands:['dump','bool preferences.view.word-wrap 1']},
	nogroup:{initial:'# c\ntab-width=3\n'+VIEW+'tab-width=5\n',commands:['dump','bool preferences.view.word-wrap 1']},
	encoding:{initial:VIEW+'Encoding=latin1\ntab-width=2\n',commands:['dump','uint preferences.view.tab-width 3']},
	crlf:{initial:'\r\n'+VIEW.replace('\n','\r\n')+'tab-width=6\r\n\r\nword-wrap=true',commands:['dump','bool preferences.view.word-wrap 0','bool preferences.view.auto-indent 1']},
	external:{commands:[
		'bool preferences.view.show-line-numbers 1','uint preferences.view.tab-width 4',
		EXT(VIEW+'show-line-numbers=true\ntab-width=2\nword-wrap=true\n[org/xfce/mousepad/state/window]\nwidth=900\n'),'dump',
		EXT('# added comment\n'+VIEW+'show-line-numbers=true\ntab-width=2\nword-wrap=true\n[org/xfce/mousepad/state/window]\nwidth=900\n'),
		EXT(VIEW+'show-line-numbers=true  \n'),'bool preferences.view.word-wrap 1','dump',
		EXT('garbage\n'+VIEW+'tab-width=7\n'),'dump',EXT(''),'uint state.window.width 700',
	]},
};

const withOracle=async(fn)=>{
	const tmp=mkdtempSync(join(tmpdir(),'mousepad-settings-diff-'));
	try{
		writeFileSync(join(tmp,'oracle.c'),ORACLE);
		const flags=spawnSync('pkg-config',['--cflags','--libs','gio-2.0'],{encoding:'utf8'}).stdout.trim().split(/\s+/);
		const cc=spawnSync('cc',['-O1','-o',join(tmp,'oracle'),join(tmp,'oracle.c'),...flags],{encoding:'utf8'});
		assert.equal(cc.status,0,cc.stderr);
		const schemaDir=(name,override)=>{
			const d=join(tmp,name);
			mkdirSync(d);
			copyFileSync(schemaXml,join(d,'org.xfce.mousepad.gschema.xml'));
			if(override)writeFileSync(join(d,'50_vibeos-mousepad.gschema.override'),'[org.xfce.mousepad.preferences.file]\nmonitor-disabling-timer=7000\n');
			const r=spawnSync('glib-compile-schemas',['--strict',d],{encoding:'utf8'});
			assert.equal(r.status,0,r.stderr);
			return d;
		};
		const schemas={vendor:schemaDir('schemas-vendor',true),plain:schemaDir('schemas-plain',false)};
		mkdirSync(join(tmp,'empty'));
		let n=0;
		const runC=(commands,initial,schema='vendor')=>{
			const dir=join(tmp,'c'+n++);
			mkdirSync(join(dir,'Mousepad'),{recursive:true});
			if(initial!=null)writeFileSync(join(dir,'Mousepad/settings.conf'),Buffer.from(initial,'latin1'));
			const r=spawnSync(join(tmp,'oracle'),[join(dir,'Mousepad/settings.conf')],{input:commands.join('\n')+'\n',encoding:'utf8',
				env:{...process.env,GSETTINGS_SCHEMA_DIR:schemas[schema],XDG_DATA_DIRS:join(tmp,'empty'),GIO_USE_VFS:'local',HOME:tmp,XDG_CONFIG_HOME:dir}});
			assert.equal(r.status,0,'oracle '+(r.signal??'')+' '+r.stderr+' after '+r.stdout.slice(-300));
			return {out:r.stdout.trimEnd().split('\n'),dir};
		};
		const runJ=async(commands,initial,overrides)=>{
			const dir=join(tmp,'j'+n++);
			mkdirSync(join(dir,'Mousepad'),{recursive:true});
			if(initial!=null)writeFileSync(join(dir,'Mousepad/settings.conf'),Buffer.from(initial,'latin1'));
			return {out:await runJs(dir,commands,overrides),dir};
		};
		await fn({runC,runJ});
	}finally{
		rmSync(tmp,{recursive:true,force:true});
	}
};
const compare=(c,j,label)=>{
	assert.equal(j.length,c.length,label+': output length');
	for(let i=0;i<c.length;i++)assert.equal(j[i],c[i],label+': line '+(i+1));
};

test('differential: command sequences against host GLib keyfile backend',{skip},async()=>{
	await withOracle(async({runC,runJ})=>{
		for(const [name,seq] of Object.entries(sequences)){
			const c=runC(seq.commands,seq.initial);
			const j=await runJ(seq.commands,seq.initial);
			compare(c.out,j.out,name);
		}
		// no vendor override: the upstream default 500
		compare(runC(['dump'],null,'plain').out,(await runJ(['dump'],null,{})).out,'plain schema');
	});
});

test('differential: each side reads the file the other wrote',{skip},async()=>{
	await withOracle(async({runC,runJ})=>{
		for(const name of ['fresh','handwritten']){
			const seq=sequences[name];
			const c=runC(seq.commands,seq.initial);
			const j=await runJ(seq.commands,seq.initial);
			const cFile=readFileSync(join(c.dir,'Mousepad/settings.conf'),'latin1');
			const jFile=readFileSync(join(j.dir,'Mousepad/settings.conf'),'latin1');
			const more=['dump','bool preferences.view.word-wrap 0','reset preferences.view.tab-width','dump'];
			// JS continues from the C file and C from the JS file
			const jOnC=await runJ(more,cFile);
			const cOnJ=runC(more,jFile);
			assert.equal(jFile,cFile,name+': same final bytes');
			compare(cOnJ.out,jOnC.out,name+' crossed');
			// a fresh read is compared with C reading its own file, not with the
			// last dump: after a duplicate key is reset, the older duplicate is
			// still in the file and comes back on the next load, in GLib too
			compare(runC(more,cFile).out,jOnC.out,name+': JS reads C file');
			compare((await runJ(more,jFile)).out,cOnJ.out,name+': C reads JS file');
		}
	});
});
