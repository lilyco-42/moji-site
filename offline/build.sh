#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
clang --target=wasm32 -O3 -nostdlib -Wl,--no-entry -Wl,--strip-all -Wl,--export=buffer -Wl,--export=checksum -o public/moji-archive.wasm offline/archive.c
