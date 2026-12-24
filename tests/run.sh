#!/bin/sh
# 사용법: tests/run.sh <rtlcanvas 실행 파일>
set -e
dir=$(cd "$(dirname "$0")" && pwd)
"$1" "$dir/rtl" --report /tmp/rtlcanvas_test.csv > /dev/null
diff "$dir/expected.csv" /tmp/rtlcanvas_test.csv
python3 "$dir/model.py" "$1"
