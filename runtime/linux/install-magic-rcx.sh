#!/usr/bin/env bash
# Isolated, pinned RC extractor. Does not replace the LibreLane toolchain.
set -euo pipefail
revision=4f53bb3091d1e4a9b2009a58f157a8a4331d4c84
base="${XDG_DATA_HOME:-$HOME/.local/share}/siliconbench"
source_dir="$base/magic-rcx-$revision"
prefix="$base/magic-8.3.684"
mkdir -p "$base"
if [[ ! -d "$source_dir/.git" ]]; then
    git clone https://github.com/RTimothyEdwards/magic.git "$source_dir"
fi
cd "$source_dir"
git checkout --detach "$revision"
./configure --prefix="$prefix" --with-tcl --without-opengl
make -j4
make install
printf 'Installed RC extractor at %s/bin/magic\n' "$prefix"
