# Un Commit IDE ne prend que les fichiers cochés, sans toucher l'index des agents

Sans ce texte, un agent compétent implémenterait le bouton Commit par `git add -A && git commit`, et embarquerait le travail non commité des Nodes en cours sous le nom de l'humain.
Un Commit IDE porte uniquement les chemins que l'utilisateur a cochés dans le panneau Commit, avec un message obligatoire, en commitant ces chemins seuls (pathspec) sans modifier l'index partagé ; il reste permis pendant qu'un Node tourne. L'auteur git est l'Utilisateur PDO connecté (nom et e-mail d'iam), le committer l'identité git du daemon, pour que l'historique de la branche du Run dise qui a commité.

## Considered Options

- Tout le worktree (`add -A`) : rejeté, il s'approprie les écritures d'agent.
- Seulement les fichiers sauvegardés via l'IDE : rejeté par le métier, qui veut choisir.
- Commit bloqué pendant un Node : rejeté, incohérent avec l'édition toujours permise (ADR-0003).
