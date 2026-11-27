#!/bin/bash
set -euo pipefail
mkdir -p .parity/compositor
fixture=public/xfwm-compositor-oracle.html
[[ ! -e "$fixture" ]]
cp tooling/xfwm-shadow-oracle/fixture.html "$fixture"
VIBEOS_VARIANT=full ./node_modules/.bin/astro dev --port 4601 --strictPort --host 127.0.0.1 >.parity/compositor/astro.log 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; rm -f "$fixture"' EXIT
for i in $(seq 1 60); do kill -0 "$server"; curl -fsS http://127.0.0.1:4601/xfwm-compositor-oracle.html >/dev/null 2>&1 && break; sleep 1; done
set +e
VIBEOS_WM_BROWSER=chromium node tooling/xfwm-shadow-oracle/compare-browser.mjs 2>&1 | tee .parity/compositor/compare-chromium.log
c=${PIPESTATUS[0]}
VIBEOS_WM_BROWSER=firefox VIBEOS_FIREFOX_HEADED=1 xvfb-run -a -s "-screen 0 1600x1000x24" node tooling/xfwm-shadow-oracle/compare-browser.mjs 2>&1 | tee .parity/compositor/compare-firefox.log
f=${PIPESTATUS[0]}
exit $((c||f))
