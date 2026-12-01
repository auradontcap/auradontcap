# AURADONTCAP

Centre de contrôle personnel pour Windows 11 : assistant IA multi-fournisseurs, monitoring matériel, cybersécurité (pilotage de Microsoft Defender), et à terme voix, launcher, clipping, automatisations.

Principe directeur : **aucune fausse donnée**. Un capteur indisponible s'affiche comme indisponible, une fonction non construite est signalée comme telle (pastille grise dans la navigation).

## Lancer

Prérequis : Windows 11, Node.js 20+.

```bash
npm install
npm run start      # compile puis ouvre l'application (développement)
npm run pack       # crée release/win-unpacked/AURADONTCAP.exe (double-clic, avec son icône)
npm run dist       # installeur Windows (electron-builder)
npm test           # 317 tests
```

**Utilisation normale : double-clic sur `AURADONTCAP.exe`** (version portable, aucun .bat, aucune installation). Pour le reconstruire : `npm run dist` → `release/AURADONTCAP.exe`. Il n'est pas signé : au premier lancement, SmartScreen affiche « Informations complémentaires » → « Exécuter quand même ». Les données restent dans `%APPDATA%`.

**IA** : sur l'accueil ou la page Assistant, « Configurer mon IA » (Groq recommandé : gratuit, dans le cloud, aucune charge sur ta carte graphique pendant les jeux ; clé sur console.groq.com/keys). La reconnaissance vocale peut aussi passer par Groq Whisper (cloud, consentement explicite, chaque envoi est journalisé) pour ne rien faire tourner en local.

**Interface** : design graphite/verre avec accent bleu (changeable dans Personnalisation), menu réductible, palette de commandes `Ctrl+K` (aller à une page ou poser une question à l'IA, envoyée seulement après Entrée), tableau de bord avec hologramme, mesures en direct, tâches/agenda du jour, jeux récents. Tout est alimenté par des données réelles, sans valeur fictive.

**LibreHardwareMonitor** : Monitoring › Capteurs avancés › « Lancement automatique » : choisis `LibreHardwareMonitor.exe`, coche l'option, et il démarre en arrière-plan (réduit dans la zone de notification, serveur web local activé) avec AURADONTCAP. Windows affiche la confirmation administrateur (UAC) à chaque fois : c'est nécessaire pour lire les capteurs, jamais contourné. AURADONTCAP ajuste alors `LibreHardwareMonitor.config` dans le dossier du programme (après ta confirmation). Non testé sur Windows.

**Coffre de notes** (Organisation › Coffre de notes) : notes Markdown dans un dossier de ton choix (compatible Obsidian), liens `[[ ]]`, rétroliens, étiquettes, recherche, aperçu, graphe 3D façon hologramme (aussi affichable dans l'hologramme du tableau de bord : « Mes notes »), filtre par étiquette, note du jour, « IA sur cette note » (résumer, suggérer des liens, poser une question : le texte exact est affiché et rien ne part avant ton clic). Corbeille après confirmation ; rien n'est envoyé à une IA sans ton action.

**Hologramme** : rendu WebGL (calculs faits par la carte graphique, 60 images/s fluides, charge processeur quasi nulle ; repli automatique sur le rendu 2D si WebGL est indisponible). Il s'arrête dès que la fenêtre perd le focus. Un clic sur l'hologramme du tableau de bord ouvre tes notes (graphe 3D) ; dans le graphe : glisser pour tourner, molette pour zoomer, survol = info-bulle, clic = ouvrir la note.

**Économie de processeur** : les mesures lourdes (carte graphique, températures, disques) sont mises en cache ; le monitoring passe à 6 s quand la fenêtre n'a plus le focus (jeu), s'arrête quand elle est réduite ; l'hologramme (et le graphe des notes) s'arrête dès que la fenêtre perd le focus, tourne à ~20 images/s sinon (réglable : Personnalisation › Hologramme : économe / complet / image fixe), sur une couche graphique dédiée ; le temps de jeu est sondé toutes les 60 s.

**À propos de « electron.exe »** : en développement (`npm run start`), Windows affiche le processus sous le nom `electron.exe` avec l'icône d'Electron, c'est normal. Pour obtenir un vrai `AURADONTCAP.exe` avec son nom et son icône dans la barre des tâches, utilisez `npm run pack`. Si l'application tourne déjà (même invisible), la relancer ramène la fenêtre au premier plan ; en cas de fenêtre fantôme, fermez `electron.exe` / `AURADONTCAP.exe` dans le Gestionnaire des tâches.

Pour que Defender et le pare-feu puissent être pilotés à fond (analyses, règles, signatures), lancez l'application en administrateur. Sans cela, les lectures fonctionnent mais certaines actions renverront un refus d'accès, affiché tel quel.

## Températures et capteurs avancés (LibreHardwareMonitor)

Windows n'expose pas la température du processeur, la consommation ni les ventilateurs. AURADONTCAP les lit via LibreHardwareMonitor, sans rien installer à votre place :

1. Téléchargez LibreHardwareMonitor (open source) et lancez-le **en administrateur**.
2. Menu **Options › Remote Web Server › Run**.
3. Les capteurs apparaissent dans AURADONTCAP en quelques secondes (Accueil et Monitoring). Adresse modifiable dans Paramètres (adresses locales uniquement).

Tant qu'il n'est pas lancé, les capteurs concernés restent « indisponibles » avec la raison affichée : aucune valeur n'est estimée. Format lu : `http://127.0.0.1:8085/data.json`, testé sur un arbre au format réel (virgule décimale française, NVMe, sous-matériel de carte mère) mais **pas sur votre vrai LibreHardwareMonitor** : si un capteur manque, dites-le moi avec le nom affiché.

## Architecture

```
src/
  shared/      types et liste blanche des canaux IPC (partagés main/renderer)
  preload/     pont sécurisé : seuls les canaux de la liste blanche passent
  main/
    core/      Logger (JSONL + masquage des clés), JsonStore (écriture atomique),
               Vault (clés chiffrées DPAPI via safeStorage), Registry (IPC validé par zod)
    modules/
      ai/          fournisseurs, clients OpenAI/Anthropic/Gemini, routage par tâche
      monitoring/  collecte systeminformation, échantillonneur à abonnement, alertes
      security/    PowerShell contrôlé, Defender, pare-feu, diagnostic, VirusTotal
      status.ts    état honnête de chaque module (affiché dans l'interface)
  renderer/    React : navigation latérale, pages
tests/         317 tests (noyau, mémoire, organisation, lanceur, projets-fichiers, automatisations, clipping avec vrai FFmpeg, routage, alertes, validations, clients IA simulés, collecte réelle)
```

Chaque module s'enregistre auprès du `Registry` et déclare ses canaux avec un schéma zod : ajouter un module = un dossier + un appel d'enregistrement.

### Sécurité de l'application

- Interface isolée : `contextIsolation`, `sandbox`, pas de `nodeIntegration`, CSP stricte (`connect-src 'none'`), navigation et fenêtres externes bloquées, aucune permission navigateur accordée.
- Les clés API sont chiffrées par Windows (DPAPI). Elles ne sont jamais renvoyées à l'interface ni écrites en clair (le coffre refuse d'écrire si le chiffrement est indisponible).
- PowerShell : scripts constants uniquement. Les paramètres variables passent par variables d'environnement, jamais par concaténation. Chemins et noms validés. `execFile` sans shell.
- Actions sensibles (arrêt de processus, restauration de quarantaine, règle de pare-feu, envoi d'empreinte à VirusTotal) : confirmation native, validation côté principal, trace « audit » au journal.
- L'IA ne peut rien exécuter pour l'instant : elle converse seulement. L'appel d'outils viendra avec une liste d'actions autorisées et confirmation systématique.
- Journal des données envoyées aux fournisseurs (page Confidentialité). Le résumé système n'est joint qu'à la demande, message par message.

## État par phase

| Phase | Contenu | État |
|---|---|---|
| 1 | Audit de l'existant | Sans objet : aucune application existante fournie, projet créé de zéro |
| 2 | Architecture et noyau | Fait |
| 3 | Fournisseurs IA | Fait (fournisseurs, clés multiples, test, modèles, routage, chat streaming, **conversations conservées + mémoire personnelle**). **Reste : appel d’outils avec confirmation** |
| 4 | Voix et avatar | Partiel : reconnaissance 100 % locale (whisper.cpp ou Windows), mot d’activation, micro sur l’accueil et l’assistant. À configurer dans « Assistant vocal » (choisir whisper-cli.exe + modèle ggml). Vérifié avec un faux micro et un faux whisper ; non testé sur un vrai PC Windows. L’hologramme réagit au niveau réel du micro pendant l’écoute et à chaque mot de la synthèse vocale (événements de la voix) ; pas de lecture labiale. |
| 5 | Monitoring | Fait côté application : CPU, RAM, GPU, disques, réseau, historique, alertes, et **températures CPU/disques, consommation, ventilateurs via LibreHardwareMonitor** (voir ci-dessous). Reste : SMART détaillé, HWiNFO |
| 6 | Antivirus | Partiel : écrit et testé sur la logique, **à valider sur Windows** (voir ci-dessous) |
| 7 | Windows, maintenance | Processus, applications installées, services (actions confirmées, services protégés), démarrage, pilotes et correctifs (lecture seule) : faits, non testés sur un vrai Windows. Nettoyage des fichiers temporaires fait ; santé des disques et points de restauration en lecture seule faits ; profils et création de sauvegardes : à faire |
| 8 | Launcher de jeux | Fait : détection Steam (toutes bibliothèques) et Epic, ajout manuel, favoris, masquage, lancement. Temps de jeu mesuré réellement (processus du jeu, seulement quand l’application est ouverte). À valider sur Windows |
| 9 | Projets, fichiers, clipping | Fait : projets, fichiers, clipping FFmpeg (coupe, enregistrement d’écran, tampon de rediffusion). NVENC testé pour de vrai. À valider sur Windows |
| 10 | Automatisations, agenda, notes | Fait : agenda (rappels Windows), tâches, notes, automatisations (seuils, horaires, intervalle, démarrage ; actions à liste fermée) |
| 11 | Tests complets, optimisation | En continu |

## Limites connues (dites franchement)

- **Non testé sur Windows.** Le développement s'est fait sur Linux : tout le code PowerShell/Defender/pare-feu est écrit selon la documentation des cmdlets mais n'a jamais tourné sur une vraie machine Windows. Les parseurs sont testés sur des exemples ; la sortie réelle de `MpCmdRun.exe -Restore -ListAll` en particulier peut différer (la sortie brute est affichée si rien n'est reconnu).
- **Pas de progression fine des analyses** : Defender n'expose pas le nombre de fichiers analysés. On affiche l'état et le temps écoulé.
- **Pas de suppression définitive de quarantaine** depuis l'application pour l'instant.
- **Détection des autres antivirus** : le champ `productState` n'est pas documenté officiellement ; résultat indicatif.
- **Sauvegardes** : la vérification de configuration n'est pas implémentée (affichée « inconnu »).
- **Aucun score de sécurité global** : volontaire.
- Les coûts estimés et quotas des fournisseurs IA ne sont pas affichés (non exposés par la plupart des API).

## Clipping : prérequis

FFmpeg n'est pas fourni. Installe-le avec `winget install Gyan.FFmpeg`, puis ouvre la page **Clipping** (détection automatique, ou indique le chemin de `ffmpeg.exe`). Chaque encodeur NVENC est testé en encodant une image : s'il ne fonctionne pas sur ton PC, il est grisé et expliqué. Raccourci global du replay : `Ctrl+Alt+F10` (clippe les N dernières secondes choisies, même en jeu). Par défaut : 60 images/s, NVENC dès qu'il fonctionne. Avec un FFmpeg récent (build « full » de Gyan), la capture passe aussi par la carte graphique (ddagrab, testée au lancement) ; sinon elle utilise GDI. Pour ne pas gêner le jeu, ffmpeg tourne en priorité basse, avec des réglages NVENC légers (p4, sans B-frames, débit plafonné) ou x264 ultrarapide sur peu de threads. L’enregistrement écrit d’abord en MPEG-TS à cadence constante (comme le replay) puis assemble le MP4 sans ré-encodage à l’arrêt. Non testé avec un vrai GPU NVIDIA.

## Rendu graphique, GPU et jeux

- L'hologramme est rendu en WebGL (carte graphique). Personnalisation → « Accélération graphique » indique si Chromium utilise réellement le GPU ou un rendu logiciel (CPU).
- Au démarrage, Electron est forcé vers la rasterisation GPU (`enable-gpu-rasterization`, `ignore-gpu-blocklist`, `enable-zero-copy`).
- Si un rendu logiciel est détecté, l'hologramme passe automatiquement en mode allégé (≈10 images/s, sans particules).
- Quand un jeu détecté tourne et que la fenêtre AURADONTCAP n'est pas au premier plan, les mesures système sont totalement suspendues ; hologramme et graphe sont déjà à l'arrêt hors focus.
- Ces mesures n'ont pas été faites sur Windows avec un vrai GPU.

## Collecteur matériel natif (sans LibreHardwareMonitor)

- Une sonde PowerShell persistante (une seule, lancée seulement quand une page demande les mesures, arrêtée en jeu/fenêtre réduite) lit chaque seconde les compteurs Windows (WMI `PerfFormattedData`, indépendants de la langue) : fréquence réelle des cœurs, charge et mémoire GPU de tous les fabricants, zones thermiques ACPI, débit disque et réseau, températures SMART des disques (toutes les 15 s).
- Charge CPU par cœur : temps CPU du système mesurés à l'instant de l'échantillon. NVIDIA : `nvidia-smi` en boucle (température, puissance, ventilateur, horloges).
- Limites réelles : la température des cœurs CPU, la consommation CPU, les ventilateurs et les tensions exigent un pilote capteur que Windows n'expose pas ; ils s'affichent « indisponible » (jamais estimés). La zone ACPI est signalée comme approximative. LibreHardwareMonitor reste une source optionnelle si tu le lances toi-même.
- Courbes : axe X = temps (fenêtre glissante de 60 s identique pour tous les graphiques, curseur partagé), une mesure absente interrompt la courbe.
- Page « Matériel » : inventaire complet (CPU, carte mère, BIOS, barrettes, GPU + pilote, disques, réseau, écrans, batterie, périphériques) ; activer/désactiver uniquement Bluetooth, caméras, audio, réseau, imprimantes… après confirmation (droits administrateur requis) ; changement de mode d'alimentation.
- Non testé sur Windows (le script PowerShell a seulement passé la vérification de syntaxe).

## Page Assistant IA

Conversation en bulles avec rendu Markdown sûr (code, listes, citations ; bouton Copier), propositions d'actions validées une à une, zone de saisie auto-extensible (Entrée envoie, Maj+Entrée = nouvelle ligne), micro, et panneau latéral : modèle et type de tâche, contexte joint (mesures du PC, mémoire, actions) avec l'indication exacte de ce qui part vers quel fournisseur au prochain envoi, voix.

## L'IA pilote le PC (sous contrôle)

- Actions proposées activées par défaut. L'IA ne peut rien exécuter seule : elle propose, la commande exacte s'affiche (bloc terminal), tu cliques sur Exécuter, puis une confirmation Windows reprend le texte. Chaque exécution est consignée (Journaux).
- `run_powershell` : n'importe quelle commande PowerShell (utilisateur courant, sans élévation, 60 s max, sortie plafonnée). Les blocs ```powershell des réponses ont aussi un bouton ▶ Exécuter.
- Refusées d'office (garde-fou côté interface ET côté principal) : modifier Defender ou le pare-feu, formater/partitionner, suppression récursive d'un disque/dossier système/profil, `Invoke-Expression`, commandes encodées, comptes utilisateurs.
- `open_url` : lien http(s) ou salon Discord `discord://-/channels/ID_SERVEUR/ID_SALON` (ouvre le salon dans l'appli Discord ; rejoindre automatiquement un vocal n'est pas garanti).
- `create_automation` : tâche automatique (horaire, intervalle, démarrage → ouvrir un lien/salon, notifier, créer une tâche) ; elle ne tourne que pendant que AURADONTCAP est ouvert. Pour une tâche appli fermée, l'IA propose un script `Register-ScheduledTask`.
- Les blocs de code des réponses sont affichés dans un terminal (langage, coloration, copie) sans aucune altération du contenu.
- Non testé sur Windows.

## Mode agent : l'IA contrôle réellement le PC

- Boucle réelle : capture de l'écran principal → modèle « vision » (Gemini, GPT-4o, Claude, Llama 4 sur Groq…) → action réelle (clic, double-clic, clic droit, saisie, touches, molette, ouverture d'un lien ou d'un salon Discord) → nouvelle capture pour vérifier → … jusqu'à « terminé ».
- Déclenchement : `agent_task` proposé par l'IA dans le chat, ou action « L'IA contrôle le PC » dans une automatisation (ex. tous les jours à 8 h : « Dans Discord, rejoins le salon vocal et mets-toi muet »).
- Contrôles : confirmation de départ (dit à quel fournisseur partent les captures), bandeau permanent + bannière toujours visible (exclue des captures), arrêt d'urgence Ctrl+Alt+Q, 40 étapes et 6 min maximum, détection des boucles, chaque étape dans les Journaux, captures déclarées dans « ce qui est envoyé ».
- Jamais piloté : terminaux/PowerShell, Sécurité Windows/Defender/pare-feu, registre, gestionnaire des tâches, fenêtres de mot de passe, AURADONTCAP lui-même (pas d'auto-validation) ; Alt+F4 et la touche Windows refusés. Saisie de texte : validée à chaque fois (interdite en routine sauf case cochée).
- Routines : l'accord est donné une fois à l'enregistrement ; au déclenchement, notification + compte à rebours de 10 s annulable. Elles ne tournent que si AURADONTCAP est ouvert et le PC allumé, déverrouillé.
- Limites réelles : la fiabilité dépend du modèle vision choisi ; écran principal seulement ; jeux en plein écran exclusif non capturables ; non testé sur Windows.

## Vision, capacités des modèles et agent sans vision

- **Capacités explicites par modèle** (`src/shared/capabilities.ts`) : texte entrée/sortie, image en entrée, vision, appel d'outils, JSON, raisonnement. Chacune a sa provenance : *testé*, *réglé par toi*, *catalogue*, *déduit du nom* ou *inconnu*. Un nom absent des listes n'est **jamais** déclaré incapable. Ajouter un modèle = une ligne dans `CATALOG` ou un réglage dans Modèles IA › « Vision du mode agent ».
- **Test réel** (Modèles IA › Vision) : clé → accès au fournisseur → modèle listé → **vraie image PNG** générée par l'application (couleur aléatoire) → réponse vérifiée → sonde d'appel d'outils. La cause d'échec est précise : API inaccessible, clé refusée, modèle inexistant/indisponible, limite de débit, image mal transmise, modèle sans support image, réponse fausse/vide, configuration locale. Un test réussi prime sur tout le reste.
- **Agent à deux modes** : *vision* (capture d'écran → modèle vision) ou *interface* (liste des éléments de la fenêtre active lue par Windows UI Automation → modèle texte, aucune image). Mode `auto` : vision si disponible, sinon interface. Sans modèle vision, l'application affiche « Vision indisponible — les actions texte et les automatisations locales restent utilisables. »
- **Scénarios locaux sans IA** (Automatisations › « Scénario local ») : `ouvrir`, `attendre`, `touches`, `cliquer "nom"`, `verifier "nom"`. Aucune requête vers un fournisseur ; mêmes garde-fous que l'agent (autorisation à l'enregistrement, compte à rebours, Ctrl+Alt+Q, fenêtres protégées).
- Les blocs de raisonnement `<think>…</think>` des modèles Qwen/DeepSeek sont retirés avant lecture de l'action.

Limites : le mode interface dépend de ce que l'application expose à UI Automation (Discord/Electron remplit son arbre d'accessibilité après le premier accès ; l'exécuteur réessaie quelques secondes). Ces scripts PowerShell ont été validés syntaxiquement, pas exécutés sur Windows.

## Fiabilité des données et du processus principal

- Écritures groupées (250 ms) : une rafale de modifications = une seule écriture disque ; tout est vidé à la fermeture (`JsonStore.flushAll`).
- Dernière version saine conservée (`.bak`) ; si un fichier est corrompu, il est mis de côté (`.corrompu-<date>`, jamais écrasé) et la dernière version saine est rechargée.
- Journal : rotation à 5 Mo (une copie `.1`).
- Erreurs inattendues du processus principal journalisées sans fermer l'application ; plantage de l'interface = rechargement automatique (3 fois max).
