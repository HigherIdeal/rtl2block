#!/bin/sh
# 사용법: tests/run.sh <rtl2block 실행 파일>
set -e
dir=$(cd "$(dirname "$0")" && pwd)
# 구버전 Firefox가 읽지 못하는 문법이 화면 코드에 없는지 본다.
if sed 's,//.*,,' "$dir/../ui/app.js" | grep -nE '\?\.[A-Za-z[(]|\?\?|\|\|=|&&='; then echo "ui/app.js: 구버전 Firefox에 없는 문법" >&2; exit 1; fi
"$1" "$dir/rtl" --report /tmp/rtl2block_test.csv > /dev/null
diff "$dir/expected.csv" /tmp/rtl2block_test.csv
python3 "$dir/model.py" "$1"
if command -v node > /dev/null; then node "$dir/protocol.js"; fi
