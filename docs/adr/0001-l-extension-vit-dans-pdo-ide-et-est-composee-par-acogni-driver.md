# L'extension vit dans pdo-ide et est composée par acogni-driver

Sans ce texte, un agent compétent créerait l'extension dans `acogni-driver/extensions/ide/`, à côté de pm et canvas, et laisserait `pdo-ide` vide.
On garde la crate `pdo-ext-ide` (Rust + `ui/` Vite) dans le dépôt `pdo-ide`, qui porte aussi son backlog (IIP) ; `acogni-driver` la tire en dépendance git derrière une feature Cargo `ide`, comme les autres extensions, et l'enregistre dans `dist`. Un binaire autonome bâti sur `main_with` a été écarté : il ne se combinerait pas avec iam/pm/canvas, alors que les droits par Rôle viennent d'iam.

## Consequences

- Le ticket qui branche l'extension touche deux dépôts (`pdo-ide` et `acogni-driver`).
- L'extension ne lit le worktree d'un Run que par une lecture générique du Host ; le core ne nomme jamais l'extension (règle d'`acogni-driver`).
