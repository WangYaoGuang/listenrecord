#!/usr/bin/env bash
# 生成用于长音频分段验收的中文 WAV（重复 samples/zh-test.wav）。
# 用法：bash scripts/gen-long-audio.sh [重复次数，默认 6]
# 输出：/tmp/listenrecord-long-<N>.wav，并打印 ffprobe 实测时长。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/src-tauri/samples/zh-test.wav"
COUNT="${1:-6}"
OUT="/tmp/listenrecord-long-${COUNT}.wav"
LIST="$(mktemp)"

if [[ ! -f "$SRC" ]]; then
  echo "缺少样例音频：$SRC" >&2
  exit 1
fi
if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "需要 ffmpeg（本机已有 /usr/local/bin/ffmpeg）" >&2
  exit 1
fi

trap 'rm -f "$LIST"' EXIT
for ((i = 0; i < COUNT; i++)); do
  printf "file '%s'\n" "$SRC" >> "$LIST"
done

ffmpeg -y -v error -f concat -safe 0 -i "$LIST" -c copy "$OUT"
printf '输出：%s\n时长：' "$OUT"
ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 "$OUT"
