#!/usr/bin/env bash
# kit/check-all.sh - run check.sh on kit/template and every demos/*/ dir, print a pass/fail table,
# and write shots/index.js (the list of screenshots, so the gallery only shows shots that exist).
here="$(cd "$(dirname "$0")" && pwd)"; lab="$(dirname "$here")"
pass=0; fail=0; rows=()
for d in "$here/template" "$lab"/demos/*/; do
  [ -f "$d/index.html" ] || continue
  n="$(basename "$d")"
  out="$("$here/check.sh" "$d" 2>&1)"; rc=$?
  if [ $rc -eq 0 ]; then pass=$((pass+1)); rows+=("PASS  $n"); else fail=$((fail+1)); rows+=("FAIL  $n  $(echo "$out" | grep -m1 'FAIL ' | sed 's/^ *//')"); fi
done
"$here/shots-index.sh" >/dev/null
printf '%-6s%s\n' "" "routing-lab check-all"
for r in "${rows[@]}"; do echo "$r"; done
echo "pass $pass  fail $fail"
[ $fail -eq 0 ]
