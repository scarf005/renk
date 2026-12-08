#!/usr/bin/env bash
set -euo pipefail

install_rust() {
  if ! command -v rustup >/dev/null 2>&1; then
    curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs \
      | sh -s -- -y --profile minimal --default-toolchain stable
  fi

  if [ -f "$HOME/.cargo/env" ]; then
    # shellcheck source=/dev/null
    source "$HOME/.cargo/env"
  fi
  rustup target add wasm32-unknown-unknown
}

install_rust

if ! command -v wasm-pack >/dev/null 2>&1; then
  cargo install --locked wasm-pack@0.13.1
fi

corepack enable
pnpm install --frozen-lockfile
pnpm build
