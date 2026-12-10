#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE="https://gnhustgames.org/granny-source"
UA="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

mkdir -p "$DIR/Build" "$DIR/TemplateData" "$DIR/StreamingAssets"

fetch_file() {
  local rel="$1"
  local url="$2"
  local dest="$DIR/$rel"
  echo "Downloading $rel..."
  curl -fL --retry 3 --max-time 180 -A "$UA" -o "$dest" "$url"
}

fetch_file "TemplateData/unity-logo-dark.png" "$BASE/TemplateData/unity-logo-dark.png" &
fetch_file "TemplateData/progress-bar-empty-dark.png" "$BASE/TemplateData/progress-bar-empty-dark.png" &
fetch_file "TemplateData/progress-bar-full-dark.png" "$BASE/TemplateData/progress-bar-full-dark.png" &
fetch_file "Build/Granny.loader.js" "$BASE/Build/Granny.loader.js" &
fetch_file "Build/Granny.framework.js" "$BASE/Build/Granny.framework.js" &
fetch_file "Build/Granny.data" "$BASE/Build/Granny.data" &
fetch_file "Build/Granny.wasm" "$BASE/Build/Granny.wasm" &
wait

# Split into <20 MiB chunks for Cloudflare Pages 25 MiB per-file limit
split -b 19922944 -d "$DIR/Build/Granny.data" "$DIR/Build/Granny_part"
mv "$DIR/Build/Granny_part00" "$DIR/Build/Granny_part1.data"
mv "$DIR/Build/Granny_part01" "$DIR/Build/Granny_part2.data"
rm -f "$DIR/Build/Granny.data"

split -b 19922944 -d "$DIR/Build/Granny.wasm" "$DIR/Build/Granny_wasm_part"
mv "$DIR/Build/Granny_wasm_part00" "$DIR/Build/Granny_part1.wasm"
mv "$DIR/Build/Granny_wasm_part01" "$DIR/Build/Granny_part2.wasm"
rm -f "$DIR/Build/Granny.wasm"

DATA_BYTES=$(cat "$DIR/Build/Granny_part1.data" "$DIR/Build/Granny_part2.data" | wc -c | tr -d ' ')
WASM_BYTES=$(cat "$DIR/Build/Granny_part1.wasm" "$DIR/Build/Granny_part2.wasm" | wc -c | tr -d ' ')
echo "Verified Granny data bytes: $DATA_BYTES (expected 37294730)"
echo "Verified Granny wasm bytes: $WASM_BYTES (expected 34458936)"
if [ "$DATA_BYTES" != "37294730" ] || [ "$WASM_BYTES" != "34458936" ]; then
  echo "ERROR: Build chunk size mismatch!" >&2
  exit 1
fi

echo "Done! Core Granny assets verified in: $DIR"
ls -lh "$DIR/Build" "$DIR/TemplateData"
