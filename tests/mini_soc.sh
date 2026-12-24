#!/bin/sh
# example/mini_soc을 Verilator(5 이상)로 시뮬레이션한다.
set -e
dir=$(cd "$(dirname "$0")" && pwd)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
verilator --binary --timing -Wall -Wno-fatal -Wno-DECLFILENAME -DSIM_MODEL -j 4 --Mdir "$out" --top-module mini_soc_tb \
  $(find "$dir/../example/mini_soc" -name '*.*v' | sort) "$dir/mini_soc_tb.sv" > "$out/log" 2>&1 || { cat "$out/log"; exit 1; }
[ -n "$LINT" ] && grep '^%' "$out/log"
"$out/Vmini_soc_tb" | tee "$out/run"
grep -q '^PASS' "$out/run"
