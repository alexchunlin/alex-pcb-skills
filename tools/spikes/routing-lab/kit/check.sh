#!/usr/bin/env bash
# kit/check.sh <demo dir> [options]  - headless load, fail on console/page errors, save shots/<demo>.png
#   --drag-fp REF:dx,dy        drag footprint REF by dx,dy mm (uses LAB_PAGE.fpScreen)
#   --drag-mm x1,y1,x2,y2      drag between two board points in mm
#   --drag x1,y1,x2,y2         drag between two viewport pixel points
#   --expect-change SELECTOR   readouts compared before/after drags (default .ax-value); a drag that changes none fails
#   --wait MS (default 1500)  --size WxH (default 1400x900)  --page file.html  --shot out.png  --eval JS
# If the demo dir has a file check.args, its contents are appended to the arguments (check-all.sh relies on it).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
[ $# -ge 1 ] || { echo "usage: $0 <demo dir> [options]"; exit 2; }
dir="$1"; shift
extra=()
if [ -f "$dir/check.args" ]; then eval "extra=($(cat "$dir/check.args"))"; fi
exec node "$here/check.js" "$dir" "${extra[@]+"${extra[@]}"}" "$@"
