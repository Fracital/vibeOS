// Port of xdg-user-dirs 0.18 xdg-user-dirs-update.c by Alexander Larsson
// <alexl@redhat.com>, under the GNU General Public License version 2
// (COPYING in this directory). Functions follow the C file in source order.
//
// Every string here is a byte string: one char per byte (latin1), so lengths,
// fgets's 512-byte buffer, strlen at a NUL byte and the bytes written match
// the C program. The UpdateIO adapter converts at the filesystem boundary.

export interface UpdateIO {
  getenv (name: string): string | undefined;
  // getpwuid (getuid ())->pw_dir, or null without a passwd entry
  passwdHome (): Promise<string | null>;
  // stat(2); rejects with an errno code on failure
  stat (path: string): Promise<{ isFile: boolean; isDirectory: boolean }>;
  // fopen (path, "r") and every fgets after it: the bytes, or null when the
  // open (or the first read) fails
  readFile (path: string): Promise<string | null>;
  mkdir (path: string, mode: number): Promise<void>;
  // mkstemp(3): the template ends in XXXXXX; resolves the created name
  mkstemp (template: string): Promise<{ fd: number; path: string }>;
  // fopen (path, "w"): O_WRONLY|O_CREAT|O_TRUNC, mode 0666
  fopenWrite (path: string): Promise<number>;
  // fprintf and fclose; upstream checks neither result
  write (fd: number, bytes: string): Promise<void>;
  close (fd: number): Promise<void>;
  rename (from: string, to: string): Promise<void>;
  unlink (path: string): Promise<void>;
  // setlocale (LC_ALL, ""), then the LC_MESSAGES name and nl_langinfo (CODESET)
  setlocale (): { messages: string; codeset: string };
  bindtextdomain (domain: string, dir: string | null): void;
  gettext (msgid: string): string;
  // iconv_open (tocode, "UTF-8"): null when the conversion is unavailable;
  // the converter returns null where iconv(3) fails
  iconv_open (tocode: string): ((utf8: string) => string | null) | null;
  // fd 1 and fd 2, in program order
  output (fd: 1 | 2, bytes: string): void;
}

// Debian's build: ./configure --prefix=/usr --sysconfdir=/etc
const XDGCONFDIR = '/etc/xdg';
const LOCALEDIR = '/usr/share/locale';
const GETTEXT_PACKAGE = 'xdg-user-dirs';

interface Directory {
  name: string;
  path: string;
}

class Exit {
  status: number;
  constructor (status: number)
  {
    this.status = status;
  }
}

const backwards_compat_dirs: Directory[] = [
  { name: 'DESKTOP', path: 'Desktop' },
  { name: 'TEMPLATES', path: 'Templates' },
  { name: 'PUBLICSHARE', path: 'Public' },
];

const errno_of = (error: unknown): string | undefined => (error as { code?: string } | null)?.code;

// The file-level statics of the C program, one per invocation.
function program (io: UpdateIO)
{
  let default_dirs: Directory[] | null = null;
  let user_dirs: Directory[] | null = null;
  let user_dirs_changed = 0;

  /* Config: */

  let enabled = 1;
  let filename_encoding: string | null = null; /* NULL => utf8 */

  /* Args */
  let dummy_file: string | null = null;

  let filename_converter: ((utf8: string) => string | null) | null = null;

  let home_dir: string | null | undefined;

  const printf = (text: string) => io.output (1, text);
  const fprintf_stderr = (text: string) => io.output (2, text);
  const exit = (status: number): never => {
    throw new Exit (status);
  };

  // concat_strings and strdup_end are string concatenation and slice.

  const has_prefix = (str: string, prefix: string): boolean => str.startsWith (prefix);

  const ascii_toupper = (c: string): string => (c >= 'a' && c <= 'z' ? String.fromCharCode (c.charCodeAt (0) - 32) : c);

  const ascii_str_toupper = (c: string): string => Array.from (c, ascii_toupper).join ('');

  const is_space = (c: string | undefined): boolean => c === ' ' || c === '\t';

  const remove_trailing_whitespace = (s: string): string =>
  {
    let len = s.length;
    while (len > 0 && is_space (s[len - 1]))
      len--;
    return s.slice (0, len);
  };

  const is_regular_file = async (path: string): Promise<number> =>
  {
    try
      {
        return (await io.stat (path)).isFile ? 1 : 0;
      }
    catch
      {
        return 0;
      }
  };

  const is_directory = async (path: string): Promise<number> =>
  {
    try
      {
        return (await io.stat (path)).isDirectory ? 1 : 0;
      }
    catch
      {
        return 0;
      }
  };

  const mkdir_all = async (path: string): Promise<number> =>
  {
    let p = 0;
    let result = 1;
    while (p < path.length)
      {
        /* skip initial slashes */
        while (path[p] === '/')
          p++;

        while (p < path.length && path[p] !== '/')
          p++;

        try
          {
            await io.mkdir (path.slice (0, p), 0o755);
          }
        catch (error)
          {
            if (errno_of (error) !== 'EEXIST')
              {
                result = 0;
                break;
              }
          }
      }
    return result;
  };

  const shell_unescape = (escaped: string): string =>
  {
    let unescaped = '';
    let i = 0;
    while (i < escaped.length)
      {
        if (escaped[i] === '\\' && i + 1 < escaped.length)
          i++;
        unescaped += escaped[i++];
      }
    return unescaped;
  };

  const shell_escape = (unescaped: string): string =>
  {
    let escaped = '';
    for (const c of unescaped)
      {
        if (c === '$' || c === '`' || c === '\\')
          escaped += '\\';
        escaped += c;
      }
    return escaped;
  };

  const filename_from_utf8 = (utf8_path: string): string | null =>
  {
    if (filename_converter === null)
      return utf8_path;
    return filename_converter (utf8_path);
  };

  const get_home_dir = async (): Promise<string> =>
  {
    if (home_dir === undefined)
      {
        const home_env = io.getenv ('HOME');
        if (home_env)
          home_dir = home_env;
        else
          home_dir = await io.passwdHome ();
      }
    // C passes the NULL on to strdup and strlen, which crash; no guest
    // process lacks a passwd entry, so this stays an explicit failure.
    if (home_dir === null)
      throw Error ('no home directory: HOME is unset and getpwuid has no entry');
    return home_dir;
  };

  const get_user_config_file = async (filename: string): Promise<string> =>
  {
    let config_home = io.getenv ('XDG_CONFIG_HOME');
    if (config_home === undefined || config_home === '')
      config_home = (await get_home_dir ()) + '/.config';
    return config_home + '/' + filename;
  };

  const parse_colon_separated_dirs = (dirs: string): string[] =>
  {
    const paths: string[] = [];
    let p: number | null = 0;
    while (p !== null && p < dirs.length)
      {
        const path = p;
        const colon = dirs.indexOf (':', path);
        let len: number;
        if (colon >= 0)
          {
            len = colon - p;
            p = colon + 1;
          }
        else
          {
            len = dirs.length - p;
            p = null;
          }
        paths.push (dirs.substr (path, len));
      }
    return paths;
  };

  const get_config_files = async (filename: string): Promise<string[]> =>
  {
    const paths: string[] = [];

    const file = await get_user_config_file (filename);
    if (await is_regular_file (file))
      paths.push (file);

    const config_dirs = io.getenv ('XDG_CONFIG_DIRS');
    const config_paths = parse_colon_separated_dirs (config_dirs !== undefined ? config_dirs : XDGCONFDIR);

    for (const config_path of config_paths)
      {
        const candidate = config_path + '/' + filename;
        if (await is_regular_file (candidate))
          paths.push (candidate);
      }

    return paths;
  };

  const add_directory = (dirs: Directory[] | null, dir: Directory): Directory[] =>
  {
    const new_dirs = dirs ?? [];
    new_dirs.push (dir);
    return new_dirs;
  };

  const is_true = (str: string): number =>
  {
    let i = 0;
    while (is_space (str[i]))
      i++;
    str = str.slice (i);

    if (str[0] === '1' || has_prefix (str, 'True') || has_prefix (str, 'true'))
      return 1;
    return 0;
  };

  // fgets (buffer, 512, file) until EOF, each line already cut at its first
  // NUL byte (the strlen that follows) and stripped of its newline.
  const fgets_lines = (text: string): string[] =>
  {
    const lines: string[] = [];
    for (let at = 0; at < text.length;)
      {
        const newline = text.indexOf ('\n', at);
        const end = Math.min (newline < 0 ? text.length : newline + 1, at + 511);
        let buffer = text.slice (at, end);
        at = end;
        const nul = buffer.indexOf ('\0');
        if (nul >= 0)
          buffer = buffer.slice (0, nul);
        /* Remove newline at end */
        if (buffer.length > 0 && buffer[buffer.length - 1] === '\n')
          buffer = buffer.slice (0, -1);
        lines.push (buffer);
      }
    return lines;
  };

  const load_config = async (path: string): Promise<void> =>
  {
    const file = await io.readFile (path);
    if (file === null)
      return;

    for (const buffer of fgets_lines (file))
      {
        let i = 0;
        /* Skip whitespace */
        while (is_space (buffer[i]))
          i++;
        let p = buffer.slice (i);

        if (p[0] === '#')
          continue;

        p = remove_trailing_whitespace (p);

        if (has_prefix (p, 'enabled='))
          {
            p = p.slice ('enabled='.length);
            enabled = is_true (p);
          }
        if (has_prefix (p, 'filename_encoding='))
          {
            p = p.slice ('filename_encoding='.length);

            let j = 0;
            while (is_space (p[j]))
              j++;
            p = p.slice (j);

            p = ascii_str_toupper (p);
            p = remove_trailing_whitespace (p);

            if (p === 'UTF8' || p === 'UTF-8')
              filename_encoding = null;
            else if (p === 'LOCALE')
              filename_encoding = io.setlocale ().codeset;
            else
              filename_encoding = p;
          }
      }
  };

  const load_all_configs = async (): Promise<void> =>
  {
    const paths = await get_config_files ('user-dirs.conf');

    /* Load config files in reverse */
    let i = paths.length;
    while (--i >= 0)
      await load_config (paths[i]);
  };

  const load_default_dirs = async (): Promise<void> =>
  {
    const paths = await get_config_files ('user-dirs.defaults');
    if (paths.length === 0)
      {
        fprintf_stderr ('No default user directories\n');
        exit (1);
      }

    const file = await io.readFile (paths[0]);
    if (file === null)
      {
        fprintf_stderr ("Can't open " + paths[0] + '\n');
        exit (1);
      }

    for (const buffer of fgets_lines (file!))
      {
        let p = 0;
        /* Skip whitespace */
        while (is_space (buffer[p]))
          p++;

        if (buffer[p] === '#')
          continue;

        const key = p;
        while (p < buffer.length && !is_space (buffer[p]) && buffer[p] !== '=')
          p++;

        const key_end = p;

        while (is_space (buffer[p]))
          p++;
        if (buffer[p] === '=')
          p++;
        while (is_space (buffer[p]))
          p++;

        const value = buffer.slice (p);
        const name = buffer.slice (key, key_end);

        if (name === '' || value === '')
          continue;

        default_dirs = add_directory (default_dirs, { name, path: value });
      }
  };

  const load_user_dirs = async (): Promise<void> =>
  {
    const user_config_file = await get_user_config_file ('user-dirs.dirs');

    const file = await io.readFile (user_config_file);

    if (file === null)
      return;

    for (const buffer of fgets_lines (file))
      {
        let p = 0;
        /* Skip whitespace */
        while (is_space (buffer[p]))
          p++;

        /* Skip comment lines */
        if (buffer[p] === '#')
          continue;

        if (!has_prefix (buffer.slice (p), 'XDG_'))
          continue;
        p += 4;
        const key = p;

        while (p < buffer.length && !is_space (buffer[p]) && buffer[p] !== '=')
          p++;

        if (p >= buffer.length)
          continue;

        const key_end = p - 4;
        if (key_end <= key || !has_prefix (buffer.slice (key_end), '_DIR'))
          continue;

        if (buffer[p] === '=')
          p++;

        while (is_space (buffer[p]))
          p++;

        if (buffer[p++] !== '"')
          continue;

        if (has_prefix (buffer.slice (p), '$HOME'))
          {
            p += 5;
            if (buffer[p] === '/')
              p++;
            else if (buffer[p] !== '"' && p < buffer.length)
              continue; /* Not ending after $HOME, nor followed by slash. Ignore */
          }
        else if (buffer[p] !== '/')
          continue;
        const value = p;

        while (p < buffer.length)
          {
            if (buffer[p] === '"')
              break;
            if (buffer[p] === '\\' && p + 1 < buffer.length)
              p++;

            p++;
          }
        const value_end = p;

        const name = buffer.slice (key, key_end);

        if (name === '')
          continue;

        user_dirs = add_directory (user_dirs, { name, path: shell_unescape (buffer.slice (value, value_end)) });
      }
  };

  const save_locale = async (): Promise<void> =>
  {
    const user_locale_file = await get_user_config_file ('user-dirs.locale');
    let file: number;
    try
      {
        file = await io.fopenWrite (user_locale_file);
      }
    catch
      {
        fprintf_stderr ("Can't save user-dirs.locale\n");
        return;
      }

    let locale = io.setlocale ().messages;
    /* Skip encoding part */
    const dot = locale.indexOf ('.');
    if (dot >= 0)
      locale = locale.slice (0, dot);
    await io.write (file, locale).catch (() => {});
    await io.close (file).catch (() => {});
  };

  const save_user_dirs = async (): Promise<number> =>
  {
    let res = 1;

    let user_config_file: string;
    if (dummy_file !== null)
      user_config_file = dummy_file;
    else
      user_config_file = await get_user_config_file ('user-dirs.dirs');

    let dir = user_config_file;
    const slash = dir.lastIndexOf ('/');
    if (slash >= 0)
      dir = dir.slice (0, slash);

    let missing = false;
    try
      {
        await io.stat (dir);
      }
    catch (error)
      {
        missing = errno_of (error) === 'ENOENT';
      }
    if (missing)
      {
        try
          {
            await io.mkdir (dir, 0o700);
          }
        catch
          {
            fprintf_stderr ("Can't save user-dirs.dirs, failed to create directory\n");
            return 0;
          }
      }

    let tmp: { fd: number; path: string };
    try
      {
        tmp = await io.mkstemp (user_config_file + 'XXXXXX');
      }
    catch
      {
        fprintf_stderr ("Can't save user-dirs.dirs\n");
        return 0;
      }

    let file = '';
    file += '# This file is written by xdg-user-dirs-update\n';
    file += "# If you want to change or add directories, just edit the line you're\n";
    file += '# interested in. All local changes will be retained on the next run.\n';
    file += '# Format is XDG_xxx_DIR="$HOME/yyy", where yyy is a shell-escaped\n';
    file += '# homedir-relative path, or XDG_xxx_DIR="/yyy", where /yyy is an\n';
    file += '# absolute path. No other format is supported.\n';
    file += '# \n';

    if (user_dirs)
      {
        for (const user_dir of user_dirs)
          {
            const escaped = shell_escape (user_dir.path);
            file += 'XDG_' + user_dir.name + '_DIR="' + (escaped[0] === '/' ? '' : '$HOME/') + escaped + '"\n';
          }
      }

    // stdio buffers the text and writes it at fclose; neither result is checked
    await io.write (tmp.fd, file).catch (() => {});
    await io.close (tmp.fd).catch (() => {});

    try
      {
        await io.rename (tmp.path, user_config_file);
      }
    catch
      {
        await io.unlink (tmp.path).catch (() => {});
        fprintf_stderr ("Can't save user-dirs.dirs\n");
        res = 0;
      }

    return res;
  };

  const localize_path_name = (path: string): string =>
  {
    let res = '';
    let p = 0;

    while (p < path.length)
      {
        let has_slash = 0;
        while (path[p] === '/')
          {
            p++;
            has_slash = 1;
          }

        const element = p;
        while (p < path.length && path[p] !== '/')
          p++;
        const element_end = p;

        const translated = io.gettext (path.slice (element, element_end));

        if (has_slash)
          res += '/';
        res += translated;
      }

    return res;
  };

  const lookup_backwards_compat = (dir: Directory): Directory | null =>
    backwards_compat_dirs.find (compat => compat.name === dir.name) ?? null;

  const find_dir = (dirs: Directory[] | null, name: string): Directory | null =>
  {
    if (dirs === null)
      return null;
    return dirs.find (dir => dir.name === name) ?? null;
  };

  const create_dirs = async (force: number): Promise<void> =>
  {
    if (default_dirs === null)
      return;

    for (const default_dir of default_dirs)
      {
        const user_dir = find_dir (user_dirs, default_dir.name);

        if (user_dir && !force)
          {
            let path_name: string;
            if (user_dir.path[0] === '/')
              path_name = user_dir.path;
            else
              path_name = (await get_home_dir ()) + '/' + user_dir.path;
            if (!(await is_directory (path_name)))
              {
                fprintf_stderr (path_name + ' was removed, reassigning ' + user_dir.name + ' to homedir\n');
                user_dir.path = '';
                user_dirs_changed = 1;
              }
            continue;
          }

        let path_name: string | null = null;
        let relative_path_name: string | null = null;
        if (user_dir === null && !force)
          {
            /* New default dir. Check if its an old named dir. We want to
               reuse that if it exists. */
            const compat_dir = lookup_backwards_compat (default_dir);
            if (compat_dir)
              {
                path_name = (await get_home_dir ()) + '/' + compat_dir.path;
                if (!(await is_directory (path_name)))
                  path_name = null;
                else
                  relative_path_name = compat_dir.path;
              }
          }

        if (path_name === null)
          {
            const translated_name = localize_path_name (default_dir.path);
            relative_path_name = filename_from_utf8 (translated_name);
            if (relative_path_name === null)
              relative_path_name = translated_name;
            if (relative_path_name[0] === '/')
              path_name = relative_path_name; /* default path was absolute, not homedir relative */
            else
              path_name = (await get_home_dir ()) + '/' + relative_path_name;
          }

        if (user_dir === null || relative_path_name !== user_dir.path)
          {
            /* Don't make the directories if we're writing a dummy output file */
            if (dummy_file === null && !(await mkdir_all (path_name)))
              {
                fprintf_stderr ("Can't create dir " + path_name + '\n');
              }
            else
              {
                user_dirs_changed = 1;
                if (user_dir === null)
                  {
                    user_dirs = add_directory (user_dirs, { name: default_dir.name, path: relative_path_name! });
                  }
                else
                  {
                    /* We forced an update */
                    printf ('Moving ' + default_dir.name + ' directory from ' + user_dir.path + ' to ' + relative_path_name + '\n');
                    user_dir.path = relative_path_name!;
                  }
              }
          }
      }
  };

  const main = async (argv: readonly string[]): Promise<number> =>
  {
    let force: number;
    let set_dir: string | null = null;
    let set_value: string | null = null;
    let locale_dir: string | null = null;

    io.setlocale ();

    if (await is_directory (LOCALEDIR))
      locale_dir = LOCALEDIR;
    else
      {
        /* In case LOCALEDIR does not exist, e.g. xdg-user-dirs is installed in
         * a different location than the one determined at compile time, look
         * through the XDG_DATA_DIRS environment variable for alternate locations
         * of the locale files */
        const data_dirs = io.getenv ('XDG_DATA_DIRS');
        if (data_dirs)
          {
            for (const data_path of parse_colon_separated_dirs (data_dirs))
              {
                if (!locale_dir)
                  {
                    const dir = data_path + '/' + 'locale';
                    if (await is_directory (dir))
                      locale_dir = dir;
                  }
              }
          }
      }

    io.bindtextdomain (GETTEXT_PACKAGE, locale_dir);

    force = 0;
    for (let i = 0; i < argv.length; i++)
      {
        if (argv[i] === '--help')
          {
            printf ('Usage: xdg-user-dirs-update [--force] [--dummy-output <path>] [--set DIR path]\n');
            exit (0);
          }
        else if (argv[i] === '--force')
          force = 1;
        else if (argv[i] === '--dummy-output' && i + 1 < argv.length)
          dummy_file = argv[++i];
        else if (argv[i] === '--set' && i + 2 < argv.length)
          {
            set_dir = argv[++i];
            set_value = argv[++i];

            if (set_value[0] !== '/')
              {
                printf ('directory value must be absolute path (was ' + set_value + ')\n');
                exit (1);
              }
          }
        else
          {
            printf ('Invalid argument ' + argv[i] + '\n');
            exit (1);
          }
      }

    await load_all_configs ();
    if (filename_encoding !== null)
      {
        filename_converter = io.iconv_open (filename_encoding);
        if (filename_converter === null)
          {
            fprintf_stderr ("Can't convert from UTF-8 to " + filename_encoding + '\n');
            return 1;
          }
      }

    if (set_dir !== null)
      {
        /* Set a key */

        await load_user_dirs ();

        const home = await get_home_dir ();

        let path = set_value!;
        if (has_prefix (path, home))
          {
            path = path.slice (home.length);
            let j = 0;
            while (path[j] === '/')
              j++;
            path = path.slice (j);
          }

        const dir = find_dir (user_dirs, set_dir);
        if (dir !== null)
          {
            dir.path = path;
          }
        else
          {
            user_dirs = add_directory (user_dirs, { name: set_dir, path });
          }
        if (!(await save_user_dirs ()))
          return 1;
      }
    else
      {
        /* default: update */
        if (!enabled)
          return 0;

        await load_default_dirs ();
        await load_user_dirs ();

        const was_empty = user_dirs === null || user_dirs.length === 0;

        await create_dirs (force);

        if (user_dirs_changed)
          {
            if (!(await save_user_dirs ()))
              return 1;

            if ((force || was_empty) && dummy_file === null)
              await save_locale ();
          }
      }
    return 0;
  };

  return main;
}

// argv without the program name, as byte strings. Resolves the exit status.
export async function main (argv: readonly string[], io: UpdateIO): Promise<number>
{
  try
    {
      return await program (io) (argv);
    }
  catch (error)
    {
      if (error instanceof Exit)
        return error.status;
      throw error;
    }
}
