//! 1:1 Native Rust Bash 5.2 & Unix Coreutils Runtime.
//!
//! Shared by vibeDOS, vibeOS, and XFCE Terminal with zero external dependencies
//! and `#![forbid(unsafe_code)]`.

#![forbid(unsafe_code)]

pub mod coreutils;
pub mod eval;
pub mod lexer;
pub mod parser;

pub use eval::{BashSession, ExecResult, Flow, ShellOptions, VfsNode, VirtualFs};
pub use lexer::{lex, LexError, Token, Word, WordPart};
pub use parser::{parse, Command, ParseError, Script};

#[cfg(test)]
mod tests {
    use super::*;

    fn run(script: &str) -> ExecResult {
        let mut s = BashSession::new();
        s.exec(script)
    }

    #[test]
    fn quotes_escapes_and_comments() {
        let r = run(r#"echo 'single $HOME \n' "double $USER \"ok\"" plain\ space # ignored comment"#);
        assert_eq!(r.exit_code, 0);
        assert_eq!(r.stderr, "");
        assert_eq!(r.stdout, "single $HOME \\n double user \"ok\" plain space\n");

        let r2 = run(r#"printf '%s' $'a\tb\nc\x41\102'"#);
        assert_eq!(r2.exit_code, 0);
        assert_eq!(r2.stdout, "a\tb\ncAB");
    }

    #[test]
    fn variable_and_parameter_expansions() {
        let r = run(r#"
            A=hello_world_hello
            EMPTY=""
            echo "${A}"
            echo "${#A}"
            echo "${UNSET:-fallback}"
            echo "${EMPTY:-fallback}"
            echo "${EMPTY-fallback}"
            echo "${NEWVAR:=assigned}:${NEWVAR}"
            echo "${A:+alt}:${UNSET:+alt}"
            echo "${A#*_}"
            echo "${A##*_}"
            echo "${A%_*}"
            echo "${A%%_*}"
            echo "${A/hello/hi}"
            echo "${A//hello/hi}"
            echo "${A:6:5}"
            echo "${A: -5}"
        "#);
        assert_eq!(r.exit_code, 0, "stderr: {}", r.stderr);
        assert_eq!(
            r.stdout,
            concat!(
                "hello_world_hello\n",
                "17\n",
                "fallback\n",
                "fallback\n",
                "\n",
                "assigned:assigned\n",
                "alt:\n",
                "world_hello\n",
                "hello\n",
                "hello_world\n",
                "hello\n",
                "hi_world_hello\n",
                "hi_world_hi\n",
                "world\n",
                "hello\n",
            )
        );
    }

    #[test]
    fn special_variables_and_positional_args() {
        let r = run(r#"
            set -- alpha beta gamma
            echo "$#|$1|$2|$3|$0"
            echo "$*"
            shift
            echo "$#|$1|$2"
            false
            echo "$?"
            true
            echo "$?"
        "#);
        assert_eq!(r.exit_code, 0);
        assert_eq!(
            r.stdout,
            "3|alpha|beta|gamma|bash\nalpha beta gamma\n2|beta|gamma\n1\n0\n"
        );
    }

    #[test]
    fn arithmetic_expansion_full_precedence() {
        let r = run(r#"
            echo $(( 1 + 2 * 3 ))
            echo $(( (1 + 2) * 3 ))
            echo $(( 2 ** 10 ))
            echo $(( 17 % 5 ))
            echo $(( 1 << 4 )) $(( 64 >> 2 ))
            echo $(( 6 & 3 )) $(( 6 | 3 )) $(( 6 ^ 3 ))
            echo $(( 3 < 5 ? 100 : 200 ))
            echo $(( 5 == 5 && 3 != 4 )) $(( 0 || 1 ))
            echo $(( !0 )) $(( !5 )) $(( ~0 ))
            x=10
            echo $(( x += 5 )) $x
            echo $(( ++x )) $(( x++ )) $x
            echo $(( --x )) $(( x-- )) $x
            echo $(( 0xff + 010 ))
        "#);
        assert_eq!(r.exit_code, 0, "stderr: {}", r.stderr);
        assert_eq!(
            r.stdout,
            concat!(
                "7\n",
                "9\n",
                "1024\n",
                "2\n",
                "16 16\n",
                "2 7 5\n",
                "100\n",
                "1 1\n",
                "1 0 -1\n",
                "15 15\n",
                "16 16 17\n",
                "16 16 15\n",
                "263\n",
            )
        );

        let div0 = run("echo $(( 1 / 0 ))");
        assert_ne!(div0.exit_code, 0);
        assert!(div0.stderr.contains("division by 0"));
    }

    #[test]
    fn command_substitution_and_backticks() {
        let r = run(r#"
            A=$(echo "hello $(echo world)")
            B=`printf 'foo\n\n'`
            echo "$A|$B"
        "#);
        assert_eq!(r.exit_code, 0);
        assert_eq!(r.stdout, "hello world|foo\n");
    }

    #[test]
    fn pipelines_lists_and_negation() {
        let r = run(r#"
            true && echo yes || echo no
            false && echo yes || echo no
            ! false && echo negated_ok
            ! true || echo negated_fail
            printf 'c\na\nb\n' | sort | tr a-z A-Z
        "#);
        assert_eq!(r.exit_code, 0);
        assert_eq!(r.stdout, "yes\nno\nnegated_ok\nnegated_fail\nA\nB\nC\n");
    }

    #[test]
    fn redirections_herestring_and_heredoc() {
        let r = run(r#"
            echo line1 > /tmp/out.txt
            echo line2 >> /tmp/out.txt
            cat < /tmp/out.txt
            cat <<< "hello here-string"
            NAME=vibeOS
            cat <<EOF
hi $NAME $((2+2))
EOF
            cat <<'EOF'
literal $NAME $((2+2))
EOF
            nonexistent_cmd 2> /tmp/err.txt
            grep -q "command not found" /tmp/err.txt && echo err_captured
            { echo out_msg; nonexistent_cmd; } &> /tmp/both.txt
            wc -l < /tmp/both.txt
            { echo out_msg; nonexistent_cmd; } 2>&1 | grep -c "out_msg\|not found"
        "#);
        assert_eq!(r.exit_code, 0, "stderr: {}", r.stderr);
        assert_eq!(
            r.stdout,
            concat!(
                "line1\n",
                "line2\n",
                "hello here-string\n",
                "hi vibeOS 4\n",
                "literal $NAME $((2+2))\n",
                "err_captured\n",
                "2\n",
                "2\n",
            )
        );
    }

    #[test]
    fn if_for_while_until_case_and_extended_test() {
        let r = run(r#"
            for n in 1 2 3 4; do
                if [[ $n -eq 1 ]]; then
                    echo one
                elif [[ $n -eq 2 ]]; then
                    echo two
                elif [ "$n" -eq 3 ]; then
                    continue
                else
                    echo other:$n
                fi
            done

            i=0
            sum=0
            while [ $i -lt 5 ]; do
                i=$(( i + 1 ))
                sum=$(( sum + i ))
            done
            echo "sum=$sum"

            u=3
            until [ $u -eq 0 ]; do
                printf '%d' $u
                u=$(( u - 1 ))
            done
            echo ""

            for w in apple banana cherry; do
                case $w in
                    a*) echo "A:$w" ;;
                    b*|c*) echo "BC:$w" ;;
                    *) echo "other" ;;
                esac
            done

            [[ "hello123" =~ ^[a-z]+[0-9]+$ ]] && echo regex_ok
            [[ "foobar" == foo* && ! ( "a" == "b" ) ]] && echo glob_ok
        "#);
        assert_eq!(r.exit_code, 0, "stderr: {}", r.stderr);
        assert_eq!(
            r.stdout,
            concat!(
                "one\n",
                "two\n",
                "other:4\n",
                "sum=15\n",
                "321\n",
                "A:apple\n",
                "BC:banana\n",
                "BC:cherry\n",
                "regex_ok\n",
                "glob_ok\n",
            )
        );
    }

    #[test]
    fn subshell_isolation_and_vfs_visibility() {
        let r = run(r#"
            X=outer
            (
                X=inner
                cd /tmp
                echo "$X:$(pwd)"
                echo "from_sub" > /tmp/sub.txt
                exit 42
            )
            echo "rc=$? X=$X pwd=$(pwd)"
            cat /tmp/sub.txt
        "#);
        assert_eq!(r.exit_code, 0);
        assert_eq!(
            r.stdout,
            "inner:/tmp\nrc=42 X=outer pwd=/home/user\nfrom_sub\n"
        );
    }

    #[test]
    fn functions_locals_and_recursion() {
        let r = run(r#"
            fact() {
                local n=$1
                if [ "$n" -le 1 ]; then
                    echo 1
                    return 0
                fi
                local prev=$(fact $(( n - 1 )))
                echo $(( n * prev ))
            }
            OUTER=keep
            mutate() {
                local OUTER=shadowed
                echo "inside=$OUTER"
                return 7
            }
            echo "5!=$(fact 5)"
            mutate
            echo "rc=$? outside=$OUTER"
        "#);
        assert_eq!(r.exit_code, 0, "stderr: {}", r.stderr);
        assert_eq!(
            r.stdout,
            "5!=120\ninside=shadowed\nrc=7 outside=keep\n"
        );
    }

    #[test]
    fn set_errexit_nounset_and_pipefail() {
        let r1 = run(r#"
            set -e
            echo before
            false
            echo after
        "#);
        assert_eq!(r1.exit_code, 1);
        assert_eq!(r1.stdout, "before\n");

        let r2 = run(r#"
            set -o pipefail
            false | true
            echo "pf=$?"
            set +o pipefail
            false | true
            echo "nopf=$?"
        "#);
        assert_eq!(r2.exit_code, 0);
        assert_eq!(r2.stdout, "pf=1\nnopf=0\n");

        let r3 = run(r#"
            set -u
            echo "$UNDEFINED_VAR"
        "#);
        assert_eq!(r3.exit_code, 1);
        assert!(r3.stderr.contains("unbound variable"));
    }

    #[test]
    fn coreutils_fs_and_windows_path_bridge() {
        let r = run(r#"
            mkdir -p /tmp/proj/sub
            echo "alpha" > /tmp/proj/a.txt
            echo "beta" > /tmp/proj/sub/b.txt
            cp /tmp/proj/a.txt /tmp/proj/c.txt
            mv /tmp/proj/c.txt /tmp/proj/moved.txt
            touch /tmp/proj/empty.txt
            find /tmp/proj -type f -name '*.txt' | sort
            basename /tmp/proj/sub/b.txt .txt
            dirname /tmp/proj/sub/b.txt
            echo "win" > 'C:\hello.txt'
            cat /mnt/c/hello.txt
            rm -rf /tmp/proj
            test -d /tmp/proj && echo still_there || echo removed
        "#);
        assert_eq!(r.exit_code, 0, "stderr: {}", r.stderr);
        assert_eq!(
            r.stdout,
            concat!(
                "/tmp/proj/a.txt\n",
                "/tmp/proj/empty.txt\n",
                "/tmp/proj/moved.txt\n",
                "/tmp/proj/sub/b.txt\n",
                "b\n",
                "/tmp/proj/sub\n",
                "win\n",
                "removed\n",
            )
        );
    }

    #[test]
    fn coreutils_text_pipeline_parity() {
        let r = run(r#"
            cat <<'EOF' > /tmp/log.txt
INFO apple
ERROR banana
INFO apple
WARN cherry
ERROR banana
ERROR banana
INFO apple
EOF
            cat /tmp/log.txt | grep -v WARN | cut -d' ' -f2 | sort | uniq -c | sort -rn | awk '{print $2, $1}' | head -n 2
            grep -in "error" /tmp/log.txt | wc -l
            grep -Eo '[A-Z]+' /tmp/log.txt | sort -u | tr '\n' ','
            echo ""
            printf 'foo bar foo\n' | sed 's/foo/baz/g'
            printf '1\n2\n3\n' | sed -n '2p'
            printf 'a\nb\nc\n' | sed '2d' | tac | rev
            seq 1 2 7 | xargs -n 2 echo pair:
            printf 'hello world' | base64 | base64 -d
            echo ""
            expr 6 \* 7
            printf '%04d %-5s %x\n' 7 hi 255
        "#);
        assert_eq!(r.exit_code, 0, "stderr: {}", r.stderr);
        assert_eq!(
            r.stdout,
            concat!(
                "banana 3\n",
                "apple 3\n",
                "3\n",
                "ERROR,INFO,WARN,\n",
                "baz bar baz\n",
                "2\n",
                "c\n",
                "a\n",
                "pair: 1 3\n",
                "pair: 5 7\n",
                "hello world\n",
                "42\n",
                "0007 hi    ff\n",
            )
        );
    }

    #[test]
    fn aliases_builtins_and_system_info() {
        let r = run(r#"
            alias greet='echo hello'
            greet world
            unalias greet
            export FOO=bar
            env | grep '^FOO='
            unset FOO
            env | grep '^FOO=' || echo unset_ok
            which grep
            type echo
            uname -s
            whoami
            id -u
            hostname
            date +%Y | grep -Eq '^[0-9]{4}$' && echo date_ok
            printf 'one\n\ntwo\n' | nl | wc -l
            printf 'a\nb\n' | tee /tmp/t.txt | wc -l
            cat /tmp/t.txt
        "#);
        assert_eq!(r.exit_code, 0, "stderr: {}", r.stderr);
        assert_eq!(
            r.stdout,
            concat!(
                "hello world\n",
                "FOO=bar\n",
                "unset_ok\n",
                "/usr/bin/grep\n",
                "echo is a shell builtin\n",
                "Linux\n",
                "user\n",
                "1000\n",
                "vibeos\n",
                "date_ok\n",
                "3\n",
                "2\n",
                "a\n",
                "b\n",
            )
        );
    }

    #[test]
    fn ls_flags_globbing_and_cd_dash() {
        let r = run(r#"
            mkdir -p /tmp/lsdir/sub
            echo "12345" > /tmp/lsdir/a.txt
            echo "67890" > /tmp/lsdir/b.txt
            echo "hid" > /tmp/lsdir/.hidden
            echo "nested" > /tmp/lsdir/sub/c.txt
            ls -1 /tmp/lsdir
            ls -a /tmp/lsdir | grep -c '^\.'
            ls -lh /tmp/lsdir/a.txt | awk '{print $5, $9}'
            ls -R /tmp/lsdir | grep 'c.txt'
            cp -r /tmp/lsdir/sub /tmp/lsdir/sub2
            cat /tmp/lsdir/sub2/c.txt
            echo /tmp/lsdir/*.txt
            cd /tmp/lsdir
            pwd
            cd -
            pwd
        "#);
        assert_eq!(r.exit_code, 0, "stderr: {}", r.stderr);
        assert_eq!(
            r.stdout,
            concat!(
                "a.txt\n",
                "b.txt\n",
                "sub\n",
                "3\n",
                "6 /tmp/lsdir/a.txt\n",
                "c.txt\n",
                "nested\n",
                "/tmp/lsdir/a.txt /tmp/lsdir/b.txt\n",
                "/tmp/lsdir\n",
                "/home/user\n",
                "/home/user\n",
            )
        );
    }

    #[test]
    fn set_e_exemptions_and_control_flow() {
        let r = run(r#"
            set -e
            if false; then echo bad; else echo if_ok; fi
            false || echo or_ok
            ! false
            echo after_neg
            for a in 1 2; do
                for b in x y z; do
                    if [ "$b" = "y" ]; then
                        break 2
                    fi
                    echo "$a$b"
                done
            done
        "#);
        assert_eq!(r.exit_code, 0, "stderr: {}", r.stderr);
        assert_eq!(r.stdout, "if_ok\nor_ok\nafter_neg\n1x\n");
    }

    #[test]
    fn sed_captures_echo_flags_cut_c_uniq_d_and_read() {
        let r = run(r#"
            printf 'item-42\n' | sed -E 's/([a-z]+)-([0-9]+)/\2:\1 [&]/'
            echo -ne 'hi\tthere\n'
            printf 'abcdef\n' | cut -c 2-4
            printf 'a\na\nb\nc\nc\n' | uniq -d
            printf 'a1b2c3\n' | tr -d '0-9'
            printf 'x\ny\nz\n' | tail -n +2
            printf 'first\nsecond\n' | cat -n | awk '{print $1, $2}'
            echo "one" | tee /tmp/app.txt > /dev/null
            echo "two" | tee -a /tmp/app.txt > /dev/null
            cat /tmp/app.txt
            read k v <<< "alpha beta gamma"
            echo "$k|$v"
            uname -a | grep -q "vibeos" && echo uname_ok
        "#);
        assert_eq!(r.exit_code, 0, "stderr: {}", r.stderr);
        assert_eq!(
            r.stdout,
            concat!(
                "42:item [item-42]\n",
                "hi\tthere\n",
                "bcd\n",
                "a\n",
                "c\n",
                "abc\n",
                "y\n",
                "z\n",
                "1 first\n",
                "2 second\n",
                "one\n",
                "two\n",
                "alpha|beta gamma\n",
                "uname_ok\n",
            )
        );
    }

    #[test]
    fn implicit_for_args_source_eval_and_exit_codes() {
        let r = run(r#"
            join_dash() {
                local out=""
                for x; do
                    if [ -n "$out" ]; then out="${out}-${x}"; else out="$x"; fi
                done
                echo "$out"
            }
            join_dash a b c
            echo 'SOURCED_VAR=99' > /tmp/inc.sh
            source /tmp/inc.sh
            eval 'echo "val=$SOURCED_VAR"'
        "#);
        assert_eq!(r.exit_code, 0, "stderr: {}", r.stderr);
        assert_eq!(r.stdout, "a-b-c\nval=99\n");

        assert_eq!(run("no_such_command_xyz").exit_code, 127);
        assert_eq!(run("if true; then").exit_code, 2);
        assert_eq!(run("printf 'abc\n' | grep zzz").exit_code, 1);
        assert_eq!(run("[ 1 -eq 2 ]").exit_code, 1);
    }
}
