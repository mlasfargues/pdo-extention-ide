# `pdo-ext-ide`, l'extension IDE lite

L'**IDE lite** d'un Run : une page plein écran, ouverte depuis la barre du Run, qui montre le
**Worktree du Run** (dépôt primaire) en arbre et ses fichiers en onglets, colorés par CodeMirror 6.
Vocabulaire : [`CONTEXT.md`](../../CONTEXT.md) ; décisions : [`docs/adr/`](../../docs/adr/) ;
spec : story IIP-1.

État : lecture (IIP-3), **édition** (IIP-4), Ctrl+P et la recherche plein texte (IIP-7), **vue en
direct des écritures d'agent** (IIP-5), **statut git et Commit IDE** (IIP-6). La décision
d'écriture selon le Rôle iam, et le nom et l'e-mail de l'auteur lus dans iam, sont l'objet
d'IIP-8.

## Ce que fait l'extension

- **Le bouton du Run** : une action `run/toolbar` « Ouvrir l'IDE lite » (icône `SquareCode`),
  juste avant Review. Elle ouvre la page par son lien profond `#/ext/ide/topbar/end/<run>`.
  Sur un Run archivé, le bouton reste visible, grisé, et son infobulle dit
  « Run archivé : worktree supprimé à l'archivage ».
- **Pas d'icône dans la barre du haut** : la page est déclarée en `topbar/end` avec une clause
  `when` jamais vraie (`{"any": []}`) ; on n'y entre que par le lien profond.
- **La page** : en-tête du shell du core (« IDE lite › nom du Run », branche, Node en cours, ✕ et
  Échap) ; barre latérale de 300 px (onglet Fichiers) avec l'arbre, la bascule des fichiers
  ignorés (œil) et « Tout replier » ; onglets d'éditeur (✕, clic milieu, Ctrl+W) ; barre de chemin
  avec « Copier le chemin » et « Enregistrer » ; CodeMirror 6, thémé par les tokens du core ;
  barre d'état (Ln/Col, langage, UTF-8, état). Un fichier binaire ou de plus de 1 Mo n'est pas
  affiché (`EmptyState` avec sa taille).
- **L'édition** : un fichier modifié montre un point dans son onglet (✕ au survol) et dans l'arbre,
  et « ● Non enregistré · Ctrl+S » dans la barre d'état. Ctrl+S ou « Enregistrer » sauvegarde avec
  l'Empreinte lue ; si le fichier a changé sur disque entre-temps, la `Modal` « Le fichier a changé
  sur le disque » propose Annuler, « Recharger la version du disque » ou « Écraser avec ma
  version » (ADR-0003). Fermer un onglet modifié demande confirmation. Tant qu'un fichier n'est pas
  enregistré, la page pose la Garde de fermeture du shell (`shell.setCloseGuard`, IIP-11) : tout
  geste qui la quitte dans PDO (✕, Échap, second clic sur l'entrée de la barre du haut, ouverture
  de Settings, de Stats ou d'une autre page) ouvre d'abord « Fermer l'IDE lite sans enregistrer ? »
  avec la liste des fichiers ; « Annuler » garde tout, « Fermer sans enregistrer » poursuit le
  geste. Échap ferme d'abord un dialogue ou la palette ouverts. Le Précédent du navigateur n'est
  pas gardé ; le navigateur demande confirmation avant de quitter ou recharger l'onglet.
- **Les actions de l'arbre** : menu « ⋯ » au survol de chaque ligne (Nouveau fichier ici et
  Nouveau dossier ici sur un dossier, Renommer avec F2 et un champ en place, Copier le chemin,
  Supprimer avec Suppr et une `ConfirmDialog`) ; « Nouveau fichier » et « Nouveau dossier » à la
  racine dans l'en-tête de l'arbre.
- **Lecture seule** : quand le serveur refuse l'écriture (`writable: false`), un `Banner` « Lecture
  seule » avec la phrase du refus, l'éditeur non modifiable et les gestes d'écriture grisés avec
  cette raison. Un fichier ignoré, binaire ou de plus de 1 Mo n'est jamais éditable.
- **Ctrl+P** (ou la loupe de l'en-tête) ouvre la palette propre à la page (pas une Source du
  Ctrl+K du core) : 600 px centrée sous l'en-tête, sur `--scrim` ; 12 fichiers au plus, classés
  par le serveur (correspondance approximative sur le chemin, bonus au nom du fichier), avec
  icône, nom, dossier et marqueur git (`M`, `A`, `D`, `R`, `U` non suivi). Sans saisie :
  « Récents et modifiés » (les fichiers ouverts dans la page, puis ceux que git voit changés).
  ↑↓, Entrée, Échap (`preventDefault` : la page reste ouverte). Sans résultat, renvoi vers
  Ctrl+Shift+F.
- **L'onglet Recherche** (Ctrl+Shift+F) cherche dans le contenu, côté serveur, à partir de
  2 caractères, avec les bascules « Respecter la casse » et « Expression régulière » : ligne de
  synthèse « n résultats dans m fichiers · fichiers ignorés exclus », résultats groupés par
  fichier, occurrences surlignées. Un clic ouvre le fichier à la ligne : curseur au début de
  l'occurrence (sélectionnée), ligne mise en évidence et centrée. Au-delà de **200 lignes**
  (plafond fixé par IIP-7), un `Banner` dit « Seuls les 200 premiers résultats sont montrés :
  précisez la recherche ».
- **Les marqueurs git** (IIP-6) : un fichier changé porte sa lettre dans l'arbre, la palette et
  le panneau Commit (`M` modifié, `A` ajouté, `D` supprimé, `U` non suivi, `R` renommé), son nom
  dans la couleur du marqueur (`M` `--color-st-await`, `A` et `U` `--color-st-done`, `D`
  `--color-st-failed`, nom barré). L'état est relu après une sauvegarde, un geste de l'arbre, un
  commit, et toutes les 5 s tant que la page est visible (les écritures d'agent).
- **Le panneau Commit** (onglet de la barre latérale, avec le nombre de fichiers changés) : case
  « Tout cocher » à état mixte, « MODIFICATIONS n », une ligne par fichier (case, icône, nom qui
  ouvre le fichier, dossier, point s'il n'est pas enregistré, marqueur). **Rien n'est coché par
  défaut.** Un `Banner` prévient si un fichier coché n'est pas enregistré (« Le commit prend la
  version du disque », « Tout enregistrer ») ; message obligatoire ; « Auteur : <nom> » ;
  « Commiter N fichiers » (Ctrl+Entrée), grisé avec sa raison sans case cochée ou sans message.
  Un dépôt verrouillé donne le `Banner` « Commit impossible » avec « Réessayer » ; un succès, un
  toast « Commit <sha> : N fichiers sur <branche> », les cases décochées et le dernier commit
  rappelé. En lecture seule, cases, message et bouton sont grisés avec la raison du refus.
- **Les écritures d'agent en direct** (IIP-5) : tant que la page est ouverte, l'arbre suit le disque
  sans rafraîchir (ajout, suppression, renommage). Une entrée écrite par un agent clignote et
  porte un robot `--color-st-running` qui pulse, environ 8 s, dans l'arbre (et sur un dossier
  replié qui la contient) et dans son onglet ; l'en-tête montre l'`Avatar` d'agent et « écrit N
  fichiers ». Un fichier ouvert **sans modification locale** se recharge seul : flash du contenu,
  « Rechargé : écrit par <node> à hh:mm » dans la barre de chemin. Un fichier ouvert **modifié**
  reçoit le `Banner` `awaiting` « Modifié par un agent pendant votre édition » (Node, heure),
  « Recharger la sienne » ou « Garder la mienne » ; seul « Garder la mienne » permet ensuite
  d'écraser par Ctrl+S (la version de l'agent devient l'Empreinte lue : une nouvelle écriture
  redonne un conflit). Un fichier **supprimé** reçoit le `Banner` `failed` « Supprimé par un
  agent », avec « Recréer avec ma version » (s'il est modifié) et « Fermer l'onglet » ; son nom est
  barré dans l'onglet. Les écritures de la page elle-même (sauvegarde, création, renommage,
  suppression) ne passent pas pour celles d'un agent. Le Node nommé est celui en cours quand le
  lot arrive (le core ne dit pas qui a écrit).
- **L'arbre** se charge dossier par dossier. `.git` n'est jamais montré. Les fichiers ignorés
  (toutes les règles de git, `git check-ignore`) sont masqués ; la bascule les montre en
  italique, avec un cadenas.

## Routes (`/ext/ide/v1/…`)

| Route | Réponse |
| --- | --- |
| `GET /v1/runs/{run}` | `{run, branch, writable, read_only_reason, author: {name, email}}` ; `author` signe les Commits IDE de l'appelant |
| `GET /v1/runs/{run}/tree?path=<dossier>&ignored=<bool>` | `{path, ignored, entries: [{name, path, kind: "dir"\|"file", ignored}]}`, dossiers d'abord |
| `GET /v1/runs/{run}/file?path=<fichier>` | `{path, size, fingerprint: "sha256:<hex>", binary, too_large, ignored, content}` ; `content` est `null` pour un binaire ou plus de 1 Mo |
| `PUT /v1/runs/{run}/file` `{path, content, fingerprint, force}` | le fichier tel qu'écrit ; 409 `conflict` avec `fingerprint` (celle du disque, `null` si le fichier a disparu) si l'Empreinte est périmée, sauf `force` |
| `POST /v1/runs/{run}/entries` `{path, kind: "file"\|"dir"}` | 201, l'entrée créée (dossiers intermédiaires compris) ; 409 `exists` |
| `POST /v1/runs/{run}/entries/rename` `{from, to}` | l'entrée renommée ; 409 `exists` |
| `DELETE /v1/runs/{run}/entries?path=<chemin>` | 204 ; un dossier est supprimé avec son contenu, un lien symbolique est supprimé lui-même |
| `GET /v1/runs/{run}/files?q=<nom>` | `{query, files: [{path, status}], truncated, limit: 12}` : les meilleurs d'abord ; sans `q`, les fichiers changés selon git, par chemin |
| `GET /v1/runs/{run}/status` | `{files: [{path, status}]}` : les fichiers changés selon git (`git status`, non suivis compris, ignorés exclus, ainsi que les fichiers de PDO : non suivis sous `.pdo/` et tout `.pdo/artifacts/`), par chemin |
| `POST /v1/runs/{run}/commit` `{paths, message}` | 201 `{sha, short, branch, files, message, author}` ; 400 `invalid` sans message, sans chemin ou pour un chemin sans changement ; 409 `locked` si git est occupé (rien n'est commité, à réessayer) |
| `GET /v1/runs/{run}/live?ignored=<bool>` (WebSocket) | la présence de la page sur le worktree : tant que la socket vit, le watcher tourne ; la page envoie `{"ignored": <bool>}` quand sa bascule change. Rien n'y descend que des pings : les lots partent sur `/ws` |
| `GET /v1/runs/{run}/search?q=<texte>&case=<bool>&regex=<bool>` | `{query, case_sensitive, regex, matches: [{path, line, column, length, fragments: [{text, hit}]}], truncated, limit: 200}` ; `column` et `length` en unités UTF-16 (celles de l'éditeur) ; 400 `invalid` sous 2 caractères ou pour une expression invalide |

- **Recherche** : seuls les fichiers que git liste (suivis ou non suivis, `git ls-files
  --exclude-standard`) sont parcourus : jamais un Fichier ignoré ni `.git`, ni un lien qui sort du
  worktree. La recherche plein texte écarte aussi les binaires et les fichiers de plus de 1 Mo.
  Une ligne longue est coupée autour de sa première occurrence (`…`). Les deux routes s'arrêtent
  à leur plafond et le disent (`truncated`).

- **Vue en direct** (`src/live.rs`) : **un watcher par worktree ouvert**, démarré par la première
  page (sa socket `/live`) et arrêté à la fermeture de la dernière. Il surveille chaque dossier du
  worktree un par un, sauf `.git` et les dossiers ignorés (`target/`, `node_modules/` : un build
  n'inonde rien et n'épuise pas les watches du système), un nouveau dossier dès qu'il apparaît.
  Les changements sont **regroupés en lots** de 300 ms (chaque chemin une fois, 200 au plus, puis
  `truncated` : la page relit l'arbre) et publiés sur `/ws` (`Host::publish`) comme l'événement
  d'extension `worktree_changed`, `{run, changes: [{path, change: "created"|"modified"|"removed",
  kind, ignored}], truncated, at}`, **gardé par la lecture du Run** (`run` × `read`, dans son
  Projet) : une connexion dont l'Actor ne lit pas le Run ne reçoit rien. Une entrée ignorée d'un
  dossier surveillé (`build.log`) n'est relayée, marquée `ignored`, que tant qu'une page montre les
  fichiers ignorés. La page écoute `/ws` par sa propre connexion (`openProbedSocket`) ; un `resync`
  ou une reconnexion lui fait relire l'arbre et ses onglets.
- **Droits** : chaque route demande au Host `run` × `read` **et** `ide/worktree` × `read`, visant le
  Run et placées dans son Projet, avant de regarder le disque. Un refus est celui du core (403
  `operation_refused`), identique quel que soit le chemin demandé : rien ne fuit de l'existence des
  fichiers. Un Run inconnu (lecture permise) répond 404.
- **Écriture** : chaque route d'écriture demande en plus `ide/worktree` × `write` sur le Run, par
  un point de décision unique (`access::decide_write`), avant de toucher au disque ; le même point
  donne `writable` et `read_only_reason` à la page. Sans extension de droits (sans iam), le core
  l'accorde : qui lit écrit. Le refus selon le Rôle (Reader en lecture seule) viendra d'iam (IIP-8).
  Un fichier binaire, de plus de 1 Mo ou ignoré répond 422 `not_editable`, y compris pour créer ou
  renommer vers un chemin ignoré.
- **Commit IDE** (ADR-0002) : une écriture, gardée par le même point de décision. Le commit ne
  contient que les chemins cochés, tels qu'ils sont sur le disque (un fichier supprimé est
  commité supprimé), par-dessus la branche du Run. Il est construit dans un index à lui
  (`GIT_INDEX_FILE`, `read-tree` de `HEAD`, `update-index` des seuls chemins, `write-tree`,
  `commit-tree`), jamais par `git add` ; la branche n'avance que depuis le commit lu
  (`update-ref` avec l'ancienne valeur). Ce que les agents ont indexé reste indexé ; seules les
  entrées des chemins commités sont alignées sur le commit, comme le fait `git commit --only`,
  pour que le prochain commit d'un agent ne le défasse pas. L'index partagé est tenu verrouillé
  (`index.lock`, le protocole de git) du début à la fin : si un agent le tient, ou si la branche
  a bougé, la réponse est 409 `locked` et rien n'est commité.
- **Auteur et committer** : le committer est l'identité git du daemon (`git var
  GIT_COMMITTER_IDENT` : sa configuration et son environnement ; `PDO <pdo@localhost>` s'il n'en
  a pas). L'auteur est l'Actor de la requête, sous le nom que le core lui donne
  (`Host::display_name`, celui d'une extension d'identité). L'API d'extension ne donne pas
  d'e-mail : en attendant iam (IIP-8), un Utilisateur identifié signe `<id>@<namespace>.invalid`,
  qui nomme l'Actor sans viser une boîte. **Sans iam** (daemon de dev), l'Actor est l'opérateur
  local, la personne au clavier de la machine du daemon : il signe avec l'identité git du daemon
  (son nom remplacé par celui que le core lui donnerait), auteur et committer sont alors la même
  personne ; sans identité git, « Opérateur local ».
- **Run archivé** : l'`authorize` de l'extension refuse toute opération `ide/worktree` sur un Run
  dont le worktree n'est plus sur disque (`Host::run_worktree`, `present: false`), avec la phrase
  « Run archivé : worktree supprimé à l'archivage ».
- **Garde des chemins** : un chemin absolu, un `..` ou un composant `.git` est refusé (403
  `path_refused`) sans toucher au disque ; puis le chemin est canonicalisé et refusé s'il sort du
  worktree (lien symbolique). Un lien qui sort du worktree n'est pas listé. Les écritures passent
  par la même garde : un chemin à créer doit avoir son plus proche dossier existant dans le
  worktree ; renommer ou supprimer vise l'entrée elle-même. Une sauvegarde écrit dans un fichier
  voisin puis le renomme (permissions conservées) : un lecteur ne voit jamais un fichier à moitié
  écrit.

La Ressource déclarée au catalogue est `ide/worktree`, verbes `read`, `write` et `open_archived`.

### Pourquoi deux boutons pour le Run

La question d'autorisation qu'une action `run/toolbar` pose au core (`POST /authorize`) ne porte
**aucune cible** : cette location ne transmet pas d'`entity`, seulement `run`. L'extension ne peut
donc pas savoir, dans son `authorize`, de quel Run il s'agit. D'où deux actions :

- `open` (`when` : `run.status` ≠ `archived`), gardée par `ide/worktree` × `read` ;
- `open-archived` (`when` : `run.status` = `archived`), gardée par `ide/worktree` ×
  `open_archived`, que l'`authorize` de l'extension refuse toujours avec la phrase ci-dessus : le
  core la grise et met la phrase dans l'infobulle.

Si le core transmet un jour l'`entity` du Run à `run/toolbar`, une seule action suffira.

## Dépendance au core (temporaire)

Le `Cargo.toml` racine déclare `pdo-extension-api` et `pdo-daemon` par le tag **`v2.98.0`** du core,
la première release qui publie `Host::run_worktree` (API d'extension 0.38, IIP-2).

La Garde de fermeture (`shell.setCloseGuard`, API d'extension 0.39, IIP-14) est sur la branche
`integration/IIP-11-garde-fermeture` du core (commit `d0e3b95c`), **ni taguée ni poussée**. Pendant
IIP-11, une section `[patch]` remplace les deux crates du core par ce commit du clone local :

```toml
[patch."https://github.com/Loulen/prompt-driven-orchestrator"]
pdo-extension-api = { git = "file:///home/ubuntu/pdo/repos/prompt-driven-orchestrator", rev = "d0e3b95caee5163d725f6f8fc1b423bda1f0dfae" }
pdo-daemon = { git = "file:///home/ubuntu/pdo/repos/prompt-driven-orchestrator", rev = "d0e3b95caee5163d725f6f8fc1b423bda1f0dfae" }
```

Le `Makefile` construit le frontend du core sur la même branche (`CORE_BRANCH`). Le chemin du
`[patch]` est celui de la machine de développement : ailleurs (la CI comprise), le build Rust
échoue tant que la section est là.

**À remplacer** dès la prochaine release du core : passer le tag de `[workspace.dependencies]` à
cette release, supprimer la section `[patch]`, remettre `CORE_BRANCH` du `Makefile` sur ce tag,
puis `cargo update -p pdo-extension-api -p pdo-daemon`. Recopier aussi
`frontend/public/shared/pdo-extension-ui.d.ts` de ce tag dans `ui/src/pdo-extension-ui.d.ts`
(dans `declare module "@pdo/extension-ui" { … }`) et mettre son en-tête à jour.

## Le bundle d'UI

`ui/` (Vite, React 19, CodeMirror 6, `lucide-react`) produit `ide.js` et ses chunks (un par
langage, chargés à la demande), que `build.rs` embarque et que la crate sert sous `/ext/ide/ui/`.
React et `@pdo/extension-ui` n'y sont pas : l'import map du core les fournit.

- `pnpm install --frozen-lockfile` dans `ui/` (ou `make ui-install`), puis `cargo build` : le
  `build.rs` lance `pnpm run build` (`tsc` puis Vite) dans `$OUT_DIR`.
- Sans Node : `IDE_UI_DIST=<chemin absolu d'un ui/dist déjà construit>`.

Les types de `@pdo/extension-ui` sont copiés du core (`ui/src/pdo-extension-ui.d.ts`) ; sous
Vitest, `ui/src/test/extensionUi.tsx` en est le double.

## Tests

- `make test` : `cargo test -p pdo-ext-ide` (les routes sur un vrai dépôt git temporaire, avec un
  Host de test qui joue une extension de droits : Reader, Developer, refus, lecture de l'extension
  retenue, Run archivé, traversée, liens symboliques, `.git`, ignorés, binaire, plus de 1 Mo ;
  écriture accordée et refusée, Empreinte périmée, création, renommage, suppression, gardes de
  chemin sur les écritures ; recherche par nom et plein texte : plafonds, exclusions, droits ;
  statut git et Commit IDE : marqueurs, commit partiel, auteur et committer, index des agents
  intact, fichier ajouté et supprimé, premier commit, worktree lié, refus d'un Reader, dépôt
  verrouillé puis réessayé, message et chemins invalides ; vue en direct : nombre de watchers et
  de threads, publication et garde, lots, ignorés, nouveau dossier, `.git`, refus de la socket) et
  `vitest` (arbre, onglets, page, éditeur modifié et sauvegarde, conflit, lecture seule, actions
  de l'arbre, modèle, commande, palette Ctrl+P, panneau Recherche, marqueurs git, panneau Commit,
  vue en direct : arbre, robot, rechargement d'un fichier propre, bandeaux).
- `make lint` : `cargo fmt --check`, `clippy -D warnings`, `tsc`.
- `make scoped` : les mêmes, limités aux parties changées depuis `BASE`.

## Le daemon de dev

`crates/pdo-ide-dev` compose le core et cette seule extension (`pdo::main_with`), pour jouer les
Feature Paths sans acogni-driver (sans iam : les droits par Rôle se vérifient par les tests Rust).
Il n'est pas distribué. Voir [`docs/agents/run-scenario.md`](../../docs/agents/run-scenario.md).
