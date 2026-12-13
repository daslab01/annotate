#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUILD="$(mktemp -d)"
trap 'rm -rf "$BUILD"' EXIT
clang -fobjc-arc -framework Cocoa -framework WebKit -framework UniformTypeIdentifiers \
    "$ROOT/tests/native_check.m" -o "$BUILD/native_check"
"$BUILD/native_check"
for name in uitest reviewtest; do
    clang -fobjc-arc -framework Cocoa -framework WebKit "$ROOT/mac/$name.m" -o "$BUILD/$name"
    "$BUILD/$name" "$ROOT"
done
