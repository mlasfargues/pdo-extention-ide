SHELL := /usr/bin/env bash
.DEFAULT_GOAL := help
.PHONY: help ui-install lint lint-rust lint-ui test test-rust test-ui fast scoped core-frontend dev-daemon dev-daemon-run

UI := crates/pdo-ext-ide/ui

# The core the workspace builds against: the local clone of the core, at the
# branch of the TEMPORARY [patch] of Cargo.toml (IIP-15, commit d0e3b95c; back
# to the core's next tag with it, see crates/pdo-ext-ide/README.md).
CORE_REPO ?= /home/ubuntu/pdo/repos/prompt-driven-orchestrator
CORE_BRANCH ?= integration/IIP-11-garde-fermeture
CORE_SHA := $(shell git -C "$(CORE_REPO)" rev-parse --short "$(CORE_BRANCH)^{commit}" 2>/dev/null)
# A checkout of that core, outside the repo, for its web UI (the daemon embeds it).
CORE_DIR ?= $(or $(XDG_CACHE_HOME),$(HOME)/.cache)/pdo-ide/core-$(CORE_SHA)
PDO_FRONTEND_DIST ?= $(CORE_DIR)/frontend/dist

# What `scoped` compares the working tree with.
BASE ?= main
PORT ?=

help:
	@echo "make ui-install        Install the UI's dependencies (pnpm, frozen lockfile)"
	@echo "make lint              cargo fmt --check, clippy -D warnings, tsc"
	@echo "make test              Unit level: cargo test -p pdo-ext-ide (routes on a temporary git repo) and vitest"
	@echo "make fast              lint + test"
	@echo "make scoped            lint + test of the parts changed since BASE ($(BASE)), working tree included"
	@echo "make core-frontend     Build the core's web UI at $(CORE_BRANCH) ($(CORE_SHA)) in $(CORE_DIR)"
	@echo "make dev-daemon        Build the development daemon (core + pdo-ext-ide): target/debug/pdo"
	@echo "make dev-daemon-run PORT=<p>  Run it on a throwaway HOME (docs/agents/run-scenario.md)"

ui-install:
	cd $(UI) && pnpm install --frozen-lockfile

lint-rust:
	cargo fmt --all --check
	cargo clippy -p pdo-ext-ide --all-targets -- -D warnings

lint-ui:
	cd $(UI) && pnpm run typecheck

test-rust:
	cargo test -p pdo-ext-ide

test-ui:
	cd $(UI) && pnpm test

lint: lint-rust lint-ui
test: test-rust test-ui
fast: lint test

# Only the halves the delta touches: the Rust crate (its sources, tests,
# manifests) and the UI. A UI change rebuilds the bundle the crate embeds, so
# it also runs the Rust half.
scoped:
	@changed=$$( { git diff --name-only "$(BASE)" -- ; git ls-files --others --exclude-standard ; } | sort -u ); \
	 rust=$$(grep -E '^(Cargo\.(toml|lock)|crates/pdo-ext-ide/)' <<<"$$changed" || true); \
	 ui=$$(grep -E '^crates/pdo-ext-ide/ui/' <<<"$$changed" || true); \
	 if [ -z "$$rust$$ui" ]; then echo "scoped: nothing to check since $(BASE)"; exit 0; fi; \
	 if [ -n "$$ui" ]; then $(MAKE) --no-print-directory lint-ui test-ui || exit 1; fi; \
	 if [ -n "$$rust" ]; then $(MAKE) --no-print-directory lint-rust test-rust || exit 1; fi

# The core's web UI, built once per commit of the core (the daemon embeds it at
# compile time, as acogni-driver's `make core-frontend` does).
core-frontend:
	@test -n "$(CORE_SHA)" || { echo "no branch $(CORE_BRANCH) in $(CORE_REPO)"; exit 1; }
	@if [ ! -d "$(CORE_DIR)/.git" ]; then \
	  mkdir -p "$(dir $(CORE_DIR))" && \
	  git clone --quiet --branch "$(CORE_BRANCH)" "$(CORE_REPO)" "$(CORE_DIR)"; \
	fi
	cd "$(CORE_DIR)/frontend" && pnpm install --frozen-lockfile
	@if [ ! -f "$(CORE_DIR)/frontend/dist/index.html" ]; then cd "$(CORE_DIR)/frontend" && pnpm run build; fi

dev-daemon: core-frontend
	PDO_FRONTEND_DIST="$(PDO_FRONTEND_DIST)" cargo build -p pdo-ide-dev

# A throwaway daemon (never the user's): its own HOME under /tmp, its own
# port, a clean environment, the tested `pdo` first on the PATH.
dev-daemon-run:
	@test -n "$(PORT)" || { echo "PORT=<port> is required (never the user's daemon port)"; exit 1; }
	mkdir -p /tmp/pdo-ide-dev-$(PORT)/home
	cd /tmp/pdo-ide-dev-$(PORT) && env -i PATH="$(CURDIR)/target/debug:$$PATH" TERM="$${TERM:-xterm}" \
	  HOME=/tmp/pdo-ide-dev-$(PORT)/home PDO_DAEMON_NO_CLEANUP=1 \
	  "$(CURDIR)/target/debug/pdo" daemon --bind 127.0.0.1 --port $(PORT)
