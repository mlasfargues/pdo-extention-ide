# L'édition est toujours permise, gardée par empreinte et par la vue en direct

Sans ce texte, un agent compétent verrouillerait l'éditeur tant qu'un Node du Run tourne, pour éviter que l'humain et l'agent s'écrasent.
Le métier veut pouvoir corriger à tout moment. On ne verrouille donc pas : chaque sauvegarde envoie l'Empreinte lue à l'ouverture et le serveur refuse si le disque a changé ; les Écritures d'agent sont poussées en direct (événements de l'extension sur `/ws`, gardés par la lecture du Run). Un fichier ouvert sans modification se recharge seul ; avec une modification en cours, un bandeau propose « recharger » ou « garder la mienne », et seul ce dernier choix permet d'écraser.

## Considered Options

- Verrou pendant les Nodes : rejeté par le métier.
- Dernier écrit gagne : rejeté, perte silencieuse du travail d'un agent.
- Sondage périodique : rejeté au profit du push, le canal `/ws` existe déjà.
