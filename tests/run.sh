#!/bin/sh
# 사용법: tests/run.sh <rtl2block 실행 파일>
set -e
dir=$(cd "$(dirname "$0")" && pwd)
"$1" "$dir/rtl" --report /tmp/rtl2block_test.csv > /dev/null
diff "$dir/expected.csv" /tmp/rtl2block_test.csv
python3 "$dir/model.py" "$1"
if command -v node > /dev/null; then node "$dir/protocol.js"; fi
