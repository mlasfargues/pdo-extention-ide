# pdo-ide

L'extension PDO **IDE lite** : depuis la barre d'un Run, une page plein écran sur les fichiers de son
worktree. Vocabulaire : [`CONTEXT.md`](CONTEXT.md) ; décisions : [`docs/adr/`](docs/adr/).

- [`crates/pdo-ext-ide`](crates/pdo-ext-ide/README.md) : l'extension (Rust, routes `/ext/ide/`, UI
  `ui/` en Vite, React et CodeMirror 6). acogni-driver la compose (ADR-0001).
- `crates/pdo-ide-dev` : le daemon de dev (core + extension), non distribué, pour jouer les
  Feature Paths ([`docs/agents/run-scenario.md`](docs/agents/run-scenario.md)).

`make help` liste les commandes (`make fast`, `make scoped`, `make dev-daemon`).

CI (`.github/workflows/ci.yml`, sur chaque PR et sur `main`) : lint et tests de l'UI, lint et tests
Rust de `pdo-ext-ide`, puis build du daemon de dev contre le tag du core déclaré dans `Cargo.toml`.
