// Corpus for the GRegex oracle (tests/regex-oracle.json, tests/regex-oracle.c).
// Each pattern runs against every text with one replacement, in this order.
const texts = ['', 'a', 'ab', 'aab', 'abc', 'ABC', 'aBc', 'hello world', 'foo bar baz', 'http://example.org/x',
	'https://xfce.org', 'file:///home/u/a b.txt', 'ftp://x', 'x\n', 'a\nb', 'a\r\nb', 'a\rb', 'line\r\n', 'a b',
	'été', 'KK k', 'ſs S', 'straße STRASSE', 'σςΣ', 'ıI iİ', 'café ́',
	'123 ٣٤ ²', 'a_b-c', 'x y', 'tab\there', '\u{1f600}x\u{1f600}', 'aaa', 'aaaa', 'abab', 'abcabc',
	'!w test', '#man', '/usr/bin', '$ ls -l', '=1+2', 'calc 2*3', 'g search terms', 'Mixed CASE text', 'a.b.c', 'a+b',
	'((a))', 'xyz', 'xy', 'foo123bar', '  lead', 'trail  ', 'é̂x', 'क्ष'];

const patterns = [
	'^(file|http|https):\\/\\/(.*)$', '(.*)', '^(.*)$', '.*', '.+', '$', '^', 'a', 'a*', 'a+', 'a?', 'a{2}', 'a{2,}', 'a{,2}',
	'a{1,3}', 'a{ 1 , 3 }', 'a{', 'a{x}', 'x{2,1}', '{', '{2}', 'a**', '*a', '+', 'a|b', 'a|', '|a', '(a|ab)(c|bcd)(d*)',
	'(a)|b', '(?:(a)|b)+', '(a|b)*', '(a*)*', '(a*)+b', '(a?)+', '(a?){3}', '(|a)+', '(a|)+?b', '(a+?)(a*)', '(a+)+$',
	'\\w+', '\\W+', '\\d+', '\\D+', '\\s+', '\\S+', '\\h+', '\\v+', '\\R', 'a\\Rb', '\\N+', '\\X', '\\X\\X', '\\bw', '\\b\\w+\\b', '\\B.',
	'\\Aab', 'c\\Z', 'c\\z', '\\Gab', 'x$', 'x\\Z', 'b$', '(?m)^b', '(?m)a$', '(?m)^$', '(?s).+', '.', '(?i)k', '(?i)K', '(?i)s',
	'(?i)ſ', '(?i)ß', '(?i)ẞ', '(?i)σ+', '(?i)ı', '(?i)i', '(?i)İ', '(?i)[a-z]+', '(?i)[k]', '(?i)[^a-z]+',
	'(?i)abc', 'a(?i)bc', '(a(?i)b|c)', '(?i:a)B', '(?-i:a)', '(?i)(?-i)a', '(?x) a b c', '(?x)a #c\nb', '(?xx)[a b]+', '(?x)[a b]+',
	'(?n)(a)(?<x>b)', '(?U)a+', '(?U)a+?', '(?J)(?<n>a)|(?<n>b)', '(?<n>a)|(?<n>b)', '(?^)a', '(?^i)A',
	'[abc]+', '[^abc]+', '[a-c]+', '[]a]+', '[^]a]+', '[a-]+', '[-a]+', '[\\d-z]+', '[a-\\d]', '[z-a]', '[\\w.]+', '[\\s]+', '[\\b]',
	'[[:alpha:]]+', '[[:digit:]]+', '[[:alnum:]]+', '[[:space:]]+', '[[:upper:]]+', '[[:lower:]]+', '(?i)[[:lower:]]+', '[[:punct:]]+',
	'[[:^alpha:]]+', '[[:word:]]+', '[[:xdigit:]]+', '[[:blank:]]+', '[[:cntrl:]]', '[[:graph:]]+', '[[:print:]]+', '[[:foo:]]', '[[.a.]]',
	'[a', 'a]', '(a', 'a)', '()', '(?:)', '(?)', '(?Q)', '\\', 'a\\', '\\y', '\\q', '\\L', '\\u0041', '\\x41', '\\x{41}', '\\x{110000}',
	'\\x{d800}', '\\101', '\\0101', '\\o{101}', '\\cA', '\\c', '\\e', '\\N{U+41}', '\\Q.*\\E+', '\\Qa', 'a\\E',
	'\\p{L}+', '\\p{Lu}+', '\\pL', '\\PL+', '\\p{^L}+', '\\p{Greek}+', '\\p{greek}+', '\\p{Latin}+', '\\p{Han}', '\\p{Xan}+', '\\p{Xwd}+',
	'\\p{Xps}+', '\\p{Xuc}+', '\\p{Any}+', '\\p{L&}+', '\\p{Nd}+', '\\p{N}+', '\\p{sc:Latin}+', '\\p{scx=Grek}+', '\\p{Bogus}', '\\p{ L u }+',
	'(a)\\1', '(a)\\2', '\\1(a)', '(a)(b)\\2\\1', '(?<x>a)\\k<x>', "(?<x>a)\\k'x'", '(?<x>a)\\k{x}', '(?P<x>a)(?P=x)', '(a)\\g1', '(a)\\g{1}',
	'(a)\\g{-1}', '(a)\\g-1', '(?<x>a)\\g{x}', '(?i)(a)\\1', '(a)\\10', '\\12', '\\81', '(a)?\\1b',
	'(?>a+)b', '(?>a+)', 'a++b', 'a*+', 'a?+a', '(a|ab)++c', '(?=a)a', '(?!a).', '(?<=a)b', '(?<!a)b', '(?<=a|bc)d', '(?<=a+)b', '(?<=a{1,3})b',
	'(?<=(a))b', '(?=(a))a\\1', '(?!(a))b', 'a(?=b)', '(?*a)a', '(*pla:a)a', '(*nla:a).', '(*atomic:a+)b', '(*plb:a)b',
	'(?|(a)|(b))\\1', '(?|(a)(b)|(c))', '(?#comment)a', 'a(?#x)b', '(?#unclosed',
	'(a|b(?R))', '\\((?:[^()]|(?R))*\\)', '(a)(?1)', '(?1)(a)', '(?<p>a)(?&p)', '(?P<p>a)(?P>p)', '(a)\\g<1>', "(a)\\g'1'", '(a)(?-1)', '(?+1)(a)',
	'(?R)', 'a(?R)?b', '^(a|b(?1)c)$',
	'(a)?(?(1)b|c)', '(?(1)a|b)', '(?<n>a)?(?(<n>)b|c)', "(?<n>a)?(?('n')b|c)", '(?<n>a)?(?(n)b|c)', '(?(?=a)ab|c)', '(?(?!a)c|ab)',
	'(?(DEFINE)(?<w>a))(?&w)+', '(?(R)a|b)', '(a)?(?(1)b|c|d)', '(?(VERSION>=10.0)a|b)',
	'a\\Kb', '(?=a\\K)', '(*FAIL)|a', 'a(*F)|b', 'a(*ACCEPT)b', '(a(*ACCEPT)b)c', 'a+(*COMMIT)b', 'a+(*PRUNE)b', 'aa(*SKIP)b|a', 'a(*THEN)b|ac',
	'(*MARK:x)a', '(*UTF)a', '(*UCP)\\w', '(*CR)a$', '(*LF)a$', '(*CRLF)a$', '(*ANYCRLF).+', '(*NOTEMPTY)a*', '(*BOGUS)a', '(*LIMIT_MATCH=10)a',
	'x(?C1)y', '(?C"t")a', 'a(?C)',
	'^!w (.*)', '^#(.+)$', '^=(.*)$', '\\$ (.*)', '^(\\S+) (.*)$', '(?<cmd>\\w+) (?<arg>.*)', '([a-z]+)\\.([a-z]+)', '^\\s*(.*?)\\s*$',
	'(\\w)(\\w)?', '(.)(?=.)', 'a.c', '[.]', '\\.', 'a\\+b', '\\(\\(', '(?i)MIXED', '\\x{1f600}', '.\\x{1f600}', '[\\x{1f600}]',
	'(?i)STRASSE', '(?i)stra\u00dfe', 'e\\X', '\\X+',
	'(a|b)*?c', '((a)|(b))+', '(a(b)?)+', '(?:a(b)?)+', '(a)(?:x|(b))*', '^(?:(a)|b)*$', '(a+|b+)*c', '(.)\\1+', '(?i)(.)\\1',
	'((?:a|b)*)b', '(a(*ACCEPT)|b)c', '(?=a(*ACCEPT)b)a', '(a)(?1)(?1)', '^(a(?1)?b)$', '(?|a(b)|c(d)(e))(f)', '(?<=(a)|(b))c',
	'(?<=\\d{2})x', '(?<=\\bfoo)bar', '(?<!^)a', '\\1', '(a)\\01', '\\0', '\\08', '\\400', '\\777', '[\\101-\\103]+', '[\\x00-\\x1f]',
	'[\\r\\n]', '\\r?\\n', '(?m)^\\w', '(?m)\\w$', '(?m)$', '\\Z', '\\z', '(?s)a.b', 'a.b', '.$', '^.*$', '(?m)^.*$', '\\s*$',
	'[^\\n]+', '[\\h]+', '[\\v]+', '[\\p{Lu}\\d]+', '[^\\p{L}]+', '[\\w&&[^a]]', '[a-z&&b]', '(?i)[\\x{212a}]', '(?i)[^k]', '(?i)\\x{17f}',
	'(?i)[\u00e0-\u00ff]+', '(?i)\u00c9T\u00c9', '\\w\\b', '\\b', '\\B', '^\\b', '\\b$', '(?<=\\w)\\b(?=\\W)', '(?=\\w)\\b',
	'a(?=b)|ab', '(?!ab)a', 'x*+x', '(?>x*)x', '(x+x+)+y', '(a|aa)+$', '(?:a|b)++b', '\\d++\\.', '[a-z]*+[a-z]', '(?U)(a+)(a*)',
	'(?x)  ( a ) \\  b', '(?x)[#]a', '(?x)a\\#b', '(?x)a b(?-x) c', 'a(?i:b|C)d', '(?i:A(?-i)a)',
	'(?<a>.)(?<b>.)\\k<b>\\k<a>', '(?<a1>x)', '(?<1a>x)', '(?<_x>x)\\k<_x>', '(?<\u00e9>x)', '(?P<x>a)|(?P<x>b)',
	'(?(?<=a)b|c)', '(a)?(?(-1)b|c)', '(?(+1)a|b)(c)', '(?(R1)a|b)', '(?(R&x)a|b)(?<x>c)', '(?(VERSION=10.44)a|b)', '(?(DEFINE)a|b)',
	'(*SKIP)a', 'a(*SKIP)b|.', '(?:a(*THEN)b|a)c', '(a(*THEN)b|ac)', 'a(*COMMIT)b|a', '(*COMMIT)a', 'a+(*SKIP)b', '(*MARK:A)a(*SKIP:A)b|.',
	'\\x', '\\xg', '\\x{', '\\x{g}', '\\o', '\\o{8}', '\\c\u00e9', '\\N{x}', '\\N{U+d800}', '\\p', '\\p{', '\\pZ', '\\P{^Lu}',
	'a{65536}', 'a{65535}', 'a{2,65535}', 'x{0}', 'x{0,0}y', '(?:){3}', '(?=a)*a', '(?=a)+a', '(?!a)?b', '\\b+', '^*', '(*ACCEPT)+',
	'\\g', '\\g{0}', '\\g0', '\\g{-2}(a)', '\\k', '\\k<1>', '(?P=)', '(?P', '(?<', '(?<a', '(?<a>', '(?', '(?i', '(?z)', '(?-)',
	'[]', '[^]', '[\\]]', '[\\\\]', '[a\\-z]', '[\\Q]\\E]', '[\\E]', '[a-\\Q\\E]', '[\\N]', '[[:alpha:]-z]', '[a-[:alpha:]]', '[[:alpha:]',
	'(*:A)a(*SKIP:A)b|.', '(*MARK:A)a(*SKIP:B)b|.', 'a(*MARK:A)a(*SKIP:A)b|.', '(*PRUNE:X)a|b', '(*THEN:X)a', '(*MARK)a',
	'(*COMMIT)b', '(*COMMIT)(a|b)c', '(*COMMIT)a+b', '(*COMMIT).b', '(*NO_START_OPT)(*COMMIT)a', '(*PRUNE)a', '(*SKIP)ab', 'x|(*COMMIT)a',
	'(*ACCEPT)?a', '(*FAIL)*a', '(*COMMIT)+a',
	'\\u{41}', '\\U', '(?i)\\p{Lu}', '(?i)[[:upper:]]', '(?i)\\p{Ll}+', '[\\d\\D]+', '[^\\d\\D]', '(?i)\u0131+', '(?i)[\u0130]',
];

const repls = ['\\0', '[\\0|\\1|\\2|\\3]', 'xfce-open \\0', '\\U\\1\\E-\\l\\2', '\\g<cmd>:\\g<arg>', '\\g<x>', '\\x41\\n\\t', '\\', '\\q'];

function corpus() {
	const cases = [];
	patterns.forEach((pattern, i) => {
		for (const [j, text] of texts.entries()) {
			cases.push([pattern, text, repls[(i + j) % repls.length]]);
		}
	});
	return cases;
}

// Script_Extensions of combining marks differ between PCRE2 10.44's Unicode
// 15.0 tables and the JS engine's newer Unicode data, so those pairs are out.
function excluded(pattern, text) {
	return /\\p\{(sc|scx|Greek|greek|Latin)/.test(pattern) && /[\u0300-\u036f]/.test(text);
}

module.exports = { corpus, excluded };
