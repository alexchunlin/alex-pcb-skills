#!/usr/bin/env bash
# writes shots/index.js listing every shots/*.png so the gallery shows only screenshots that exist
here="$(cd "$(dirname "$0")" && pwd)"; shots="$(dirname "$here")/shots"
{ echo "window.LAB_SHOTS = ["; for f in "$shots"/*.png; do [ -f "$f" ] && echo "  \"$(basename "$f")\","; done; echo "];"; } > "$shots/index.js"
echo "wrote $shots/index.js"
