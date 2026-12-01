# Jouer un Feature Path de l'IDE lite

Le FP d'un ticket IIP se joue sur le **daemon de dev** de pdo-ide (`crates/pdo-ide-dev`) : le core
de la branche `integration/IIP-11-garde-fermeture` (commit `d0e3b95c`, `[patch]` temporaire de IIP-15 ; d'ordinaire, le tag de `Cargo.toml`) composé avec `pdo-ext-ide` seule, sans iam ni pm. Les
droits par Rôle ne s'y voient pas (tout Actor est l'opérateur local) : ils sont couverts par les
tests Rust des routes (`crates/pdo-ext-ide/tests/rights.rs`).

## 1. Construire

```bash
make ui-install      # les dépendances du bundle de l'extension
make dev-daemon      # le frontend du core (une fois par commit du core), puis target/debug/pdo
```

`make dev-daemon` construit le frontend du core dans `~/.cache/pdo-ide/core-<sha>` (clone du dépôt
local du core, à la branche `CORE_BRANCH` du `Makefile`) et le donne au build par `PDO_FRONTEND_DIST`.

## 2. Lancer un daemon jetable, jamais celui de l'utilisateur

```bash
make dev-daemon-run PORT=6491
```

Il tourne avec un `HOME` jetable (`/tmp/pdo-ide-dev-6491/home`, l'état dans `$HOME/.pdo`), un
environnement propre (`env -i`), `PDO_DAEMON_NO_CLEANUP=1` (le balayage des sessions tmux orphelines
ne touche pas celles du daemon réel) et ce `pdo` en tête du `PATH` (les hooks des harnais l'appellent).
Choisir un port libre, différent de celui du daemon de l'utilisateur.

La CLI suit `PDO_DAEMON_URL`, jamais `PDO_PORT` :

```bash
env -i PATH="$PWD/target/debug:$PATH" HOME=/tmp/pdo-ide-dev-6491/home \
  PDO_DAEMON_URL=http://127.0.0.1:6491 target/debug/pdo run list
```

## 3. Ce qu'on observe

- `curl -s localhost:6491/ext` liste l'extension `ide`.
- Un Run terminé : le bouton « Ouvrir l'IDE lite » de sa barre (juste avant Review) ouvre
  `#/ext/ide/topbar/end/<run>`.
- Un Run archivé : le même bouton, grisé, infobulle « Run archivé : worktree supprimé à
  l'archivage » ; `curl -s localhost:6491/ext/ide/v1/runs/<run>/tree` répond 403 avec cette phrase.
- Les routes : `curl -s 'localhost:6491/ext/ide/v1/runs/<run>/tree?path=src&ignored=true'`,
  `curl -s 'localhost:6491/ext/ide/v1/runs/<run>/file?path=src/lib.rs'`.

Ne jamais arrêter ni redémarrer un daemon que l'on n'a pas lancé.
