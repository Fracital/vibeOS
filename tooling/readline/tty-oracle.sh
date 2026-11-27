# Run with all three standard descriptors connected to the actual terminal.
# Output labels, not test itself, report the builtin exit status.
set -o pipefail
printf 'tty-oracle-start\n'
if [ -t 0 ]; then printf 'stdin tty\n'; else printf 'stdin notty\n'; fi
if [ -t 1 ]; then printf 'stdout tty\n'; else printf 'stdout notty\n'; fi
if [ -t 2 ]; then printf 'stderr tty\n'; else printf 'stderr notty\n'; fi
if test -t; then printf 'default tty\n'; else printf 'default notty\n'; fi
if test -t 99; then printf 'missing tty\n'; else printf 'missing notty\n'; fi
if test -t abc; then printf 'invalid tty\n'; else printf 'invalid notty\n'; fi
if test -t -1; then printf 'negative tty\n'; else printf 'negative notty\n'; fi
if test -t +1; then printf 'plus tty\n'; else printf 'plus notty\n'; fi
if test -t 01; then printf 'leading-zero tty\n'; else printf 'leading-zero notty\n'; fi
if [ -t 1 ] | cat; then printf 'pipe-out tty\n'; else printf 'pipe-out notty\n'; fi
if [ -t 0 ] | cat; then printf 'pipe-first-in tty\n'; else printf 'pipe-first-in notty\n'; fi
if [ -t 2 ] | cat; then printf 'pipe-first-err tty\n'; else printf 'pipe-first-err notty\n'; fi
if printf '' | [ -t 0 ]; then printf 'pipe-in tty\n'; else printf 'pipe-in notty\n'; fi
if printf '' | [ -t 1 ]; then printf 'pipe-last-out tty\n'; else printf 'pipe-last-out notty\n'; fi
if [ -t 2 ] |& cat; then printf 'pipe-both tty\n'; else printf 'pipe-both notty\n'; fi
if [ -t 1 ] > tty-oracle-file; then printf 'redirect-out tty\n'; else printf 'redirect-out notty\n'; fi
if [ -t 1 ] 2> tty-oracle-file; then printf 'redirect-other tty\n'; else printf 'redirect-other notty\n'; fi
if [ -t 2 ] 2> tty-oracle-file; then printf 'redirect-err tty\n'; else printf 'redirect-err notty\n'; fi
if [ -t 0 ] < tty-oracle-file; then printf 'redirect-in tty\n'; else printf 'redirect-in notty\n'; fi
if [ -t 0 ] <<< ''; then printf 'here-string tty\n'; else printf 'here-string notty\n'; fi
if [ -t 3 ] 3>&1; then printf 'dup-extra tty\n'; else printf 'dup-extra notty\n'; fi
if [ -t 1 ] 1>&2; then printf 'dup-stdout tty\n'; else printf 'dup-stdout notty\n'; fi
if [ -t 1 ] 2> tty-oracle-file 1>&2; then printf 'dup-after-file tty\n'; else printf 'dup-after-file notty\n'; fi
if [ -t 1 ] 1>&2 2> tty-oracle-file; then printf 'dup-before-file tty\n'; else printf 'dup-before-file notty\n'; fi
if [ -t 1 ] 1>&-; then printf 'closed tty\n'; else printf 'closed notty\n'; fi
if { [ -t 1 ]; } > tty-oracle-file; then printf 'group tty\n'; else printf 'group notty\n'; fi
if ( [ -t 1 ] ) > tty-oracle-file; then printf 'subshell tty\n'; else printf 'subshell notty\n'; fi
if [ -t 1 ]; then printf 'restored tty\n'; else printf 'restored notty\n'; fi
if [[ -t 1 ]]; then printf 'conditional tty\n'; else printf 'conditional notty\n'; fi
if [[ -t 1 ]] > tty-oracle-file; then printf 'conditional-file tty\n'; else printf 'conditional-file notty\n'; fi
if command test -t 1 > tty-oracle-file; then printf 'command-builtin tty\n'; else printf 'command-builtin notty\n'; fi
printf 'substitution %s\n' "$(if [ -t 1 ]; then printf tty; else printf notty; fi)"
# Each test uses a dedicated scratch cwd. Cleanup is part of the oracle.
if ! rm -f tty-oracle-file; then printf 'tty-oracle-cleanup-failed\n'; fi
set +o pipefail
printf 'tty-oracle-end\n'
