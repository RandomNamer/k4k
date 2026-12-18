#!/bin/zsh
# Builds sr/bin/k4ksr (arm64, macOS 15+) from sr/k4ksr.swift. Needs Xcode's command line tools.
set -e
cd "${0:A:h}"
mkdir -p bin
xcrun swiftc -O -parse-as-library -target arm64-apple-macos15.0 k4ksr.swift -o bin/k4ksr
echo "built $(pwd)/bin/k4ksr"
