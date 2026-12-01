# PDO IDE

Extension PDO qui ouvre, depuis un Run, un éditeur léger dans le navigateur sur les fichiers du worktree de ce Run, pour les lire, les corriger et commiter pendant que les agents travaillent.

## Language

**IDE lite**:
La page plein écran de l'extension, ouverte depuis la barre d'un Run, qui montre et édite les fichiers d'un seul Run.
_Avoid_: IDE, éditeur web, file browser

**Worktree du Run**:
Le répertoire de travail du dépôt primaire d'un Run, partagé par ses Nodes ; c'est la seule racine que l'IDE lite montre. Il disparaît à l'archivage du Run.
_Avoid_: projet, repo, checkout

**Fichier ignoré**:
Un fichier que le `.gitignore` du dépôt écarte ; masqué par défaut, montré en lecture seule sur demande. `.git` n'est jamais montré.

**Empreinte**:
L'identité du contenu d'un fichier au moment où l'utilisateur l'a lu ; une sauvegarde dont l'empreinte ne correspond plus au disque est un **conflit** (ADR-0003).

**Écriture d'agent**:
Une modification du Worktree du Run faite par un Node, que l'IDE lite remonte en direct.

**Commit IDE**:
Un commit créé depuis l'IDE lite sur la branche du Run, limité aux fichiers que l'utilisateur a cochés, signé de son identité (ADR-0002).
_Avoid_: sauvegarde (une sauvegarde écrit le fichier, elle ne commite pas)

## Intent

- L'humain peut toujours éditer, même pendant qu'un Node tourne : l'IDE prévient des conflits, il ne verrouille pas (ADR-0003).
- Quitter l'IDE lite avec des fichiers non enregistrés demande toujours confirmation, quel que soit le geste dans PDO (✕, Échap, barre du haut, autre surface), en listant ces fichiers ; seul le Précédent du navigateur y échappe. Confirmer « Fermer sans enregistrer » poursuit le geste interrompu.
- L'IDE lite ne commite jamais à la place des agents : rien n'entre dans un Commit IDE sans avoir été coché.
- Pas de diff dans l'IDE lite : la page Review du core reste l'outil de relecture.
