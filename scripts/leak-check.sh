#!/bin/sh
# Fails when files here (tracked, or new and not ignored) name a private deployment's people, assistant, products or hosts.
# A line that must keep such a word (an old stored value) ends with "leak-check: allow".
# Run from anywhere inside the repo: sh scripts/leak-check.sh
set -eu
cd "$(git rev-parse --show-toplevel)"

deny='\biris\b|آیریس|karsara|کارسرا|p24cloud|192\.168\.220\.|172\.16\.104\.|sokan|سکان‌?بان|sepidar|fanoos|فانوس|ghane|قانع|sajedi|ساجدی|erfan|عرفان|\bmobin|infisical [a-z0-9-]+/(prod|dev|staging)/'

hits=$(git grep --untracked -I -n -i -P "$deny" -- . ':!LICENSE' ':!scripts/leak-check.sh' | grep -v 'leak-check: allow' || true)
if [ -n "$hits" ]; then
  printf '%s\n' "$hits"
  echo "leak-check: the lines above name a private deployment (see scripts/leak-check.sh)." >&2
  exit 1
fi
echo "leak-check: clean"
