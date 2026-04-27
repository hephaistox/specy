---
title: "Au-delà du code : les fondements d'une spécification structurée"
description: "Pourquoi une description structurée est nécessaire pour concevoir des systèmes logiciels complexes avec des mécanismes de vérification"
date: 2026-04-26
author: "Jérémie GRODZISKI"
avatar: "/img/authors/JGR-2.png"
tags: ["AI", "specifications", "DDD", "rationale"]
---

## 1. Position

Le code est devenu un produit dérivé de la spécification. Auparavant le code tenait lieu de source de vérité car il était exécutable : ce qui ne tenait pas dans le code n'existait pas. Cela se comprenait tant que l'écriture du code était l'étape lente et délibérée, une étape qui forçait, par sa durée, à clarifier l'intention sous-jacente. Avec les agents IA, cette étape devient la plus rapide. La partie lente est désormais de décider ce que l'on veut, de s'accorder dessus, et de prouver que le système qui s'execute remplit l'intention après l'étapde génération automatique. La spécification prend une place de source primaire, le code devient un produit dérivé.

Ce déplacement du code vers la spécification n'est viable qu'à une condition : la spécification doit être structurée pour être manipulée à la fois par un agent IA et lue par un humain. Des milliers de lignes de contenu textuel ne conviennent ni à l'humain, ni à l'agent. Un fichier en langage formel non documenté ne convient pas à l'humain. Une suite de tickets Jira ne convient pas à l'agent. Notre proposition pour cette double contrainte : un ensemble de fichiers texte structurés selon un métamodèle explicite et reliés entre eux par une chaîne de références résolvables au niveau fichier.

> **Dans RideNow.** La décision produit *« le passager peut annuler sans frais avant qu'un chauffeur ne soit assigné »* existe simultanément sous forme de feature dans un fichier `.prd`, sous forme d'obligation EARS dans un fichier `.sysreq`, et sous forme de commande, événement et invariant dans un fichier `.domain`. Trois fichiers que n'importe quel agent peut parcourir, n'importe quel humain peut lire.

## 2. Trois couches pour bien séparer les niveaux d'abstraction

Nous structurons la spécification en trois couches : un *Product Requirements Document*, un ensemble de *System Requirements*, et un *Domain Model*. Chacune répond à une question distincte, parle un vocabulaire spécifique, s'adresse à une audience déterminée, et reste agnostique des décisions prises dans la couche en aval.

Le **PRD** porte le *pourquoi et pour qui*. Il décrit les personas, les jobs-to-be-done, les features, les success metrics, les hypothèses, les risques. Il parle le langage du produit et se lit comme un document destiné aux parties prenantes. Il ne dit pas comment le système se comportera — il dit pourquoi le système doit exister, pour qui, et les critères d'évaluation de son succès.

Les **System Requirements** portent le *ce que le système doit*. Ils traduisent l'intention produit en exigences testables, écrites en syntaxe EARS — *« \[Tant que …,\] \[Quand|Si|Là où …,\] le système doit *réponse*. »* Chaque requirement est court, scopé à un seul *bounded context*, porte un identifiant, une justification, une priorité MoSCoW (Must, Should, Could, Won't), et une ligne `source` qui pointe vers la feature du PRD qui l'a originée. Il n'y a pas de place pour la justification produit ni pour le choix d'implémentation dans un requirement ; si l'on souhaite l'un ou l'autre, on est dans la mauvaise couche.

Le **Domain Model** porte les *concepts qui seront mis en oeuvre pour répondre à l'exigence*. Les concepts du DDD sont présents mais avec un niveau de formalisation élevé : bounded contexts, agrégats, entités, value types, commandes, événements, invariants, agreements, réactions. Il est indépendant de la stack technique — le même modèle de domaine peut être réalisé avec différents styles architecturaux ou stack technique car ce sont des préoccupations d'implémentation. Il adhère néanmoins à un modèle structurel précis : on y prend des décisions de conception que la couche en amont (système) n'avait pas à prendre.

Ces trois couches permettent de bien séparer les responsabilités et de founir les abstractions adéquate pour que chacune des couches remplisse son rôle. Un document unique qui contient simultanément personas, exigences EARS et entités de domaine est amené à échouer : il est trop vague pour les ingénieurs parce que la prose produit dilue la précision et trop concret pour le produit parce que le détail d'implémentation obscurcit l'intention initiale. 

Et chaque couche évolue à son propre rythme. La stratégie produit tourne sur des trimestres ; les system requirements tournent sur des cycles de feature ; les domain models tournent sur des décisions d'architecture.

> **Dans RideNow.** La feature produit *« Cancellations with fair fees and penalties »* est restée un paragraphe dans le PRD. Elle engendre huit requirements EARS dans le contexte Ride Management (`REQ-RIDE-060` à `REQ-RIDE-067`), trois autres dans Payment (libération du pre-auth, calcul du fee post-assignation) et Driver Management (suspension chauffeur sur annulations excessives). Ces obligations n'allaient jamais tenir dans le même paragraphe que la feature. Le domaine, lui, les réalise par une commande `CancelRequestByRider`, un événement `RideRequestCancelledByRider`, un invariant `noFeeBeforeAssignment` sur l'agrégat `RideRequest`, et une réaction qui déclenche le refund côté Payment. La même intention, à trois granularités différentes, dans trois vocabulaires, sans aucune perte d'information.

## 3. Le métamodèle du domaine

Un modèle de domaine n'est exhaustif que s'il a trois dimensions : la **structure**, le **comportement** et les **propriétés**. Les deux premières sont familières en DDD ; la troisième est ce qui rend le modèle vérifiable par construction, et c'est dans cette dimension que se loge la majeure partie de la valeur ajoutée d'un métamodèle conçu pour être lu et écrit par des agents IA.

La **structure** décrit ce qui existe : les entités avec leur identité, les value types avec leurs contraintes, les agrégats avec leur racine et leurs invariants transactionnels, les bounded contexts avec leurs frontières et leurs context-map patterns. C'est la dimension statique du modèle.

Le **comportement** décrit ce qui se passe en réaction à un stimuli (externe, interne ou temporel) : 
- les opérations sur les entités, 
- les machines à états qui contraignent les transitions de cycle de vie, 
- les services de domaine qui orchestrent des opérations dépassant le périmètre d'un seul agrégat. 
- les commandes (intentions explicites de modification), 
- les requêtes (lecture d'état courant), 
- les événements internes (faits passés à l'intérieur d'un contexte), 
- les événements externes (faits passés observés depuis un autre contexte), 
- les événements temporels (faits passés produits par l'écoulement du temps), 
- les réactions (règles automatisées qui déclenchent des effets en réponse à des événements). C'est la dimension dynamique du modèle.

Les **propriétés** décrivent ce qui doit être évaluable logiquement : les invariants (prédicats d'état synchrones au sein d'un agrégat), les agreements (prédicats cross-agrégats avec fenêtre d'incohérence et réconciliation), les préconditions et postconditions des opérations (le contrat de chaque opération), les contraintes de cycle de vie (gardes de transitions, invariants scopés à un état particulier), les chaînes d'escalade (séquences ordonnées de compensations en cas d'échec). C'est la dimension contractuelle du modèle, celle qui répond à la question *« qu'est-ce qui doit être vrai à chaque instant ? »*.

Ces détails, qui étaient laissés implicites à l'ére pré-IA, peuvent maintenant être pris en compte dès le départ, parce que les agents IA savent les manipuler avec autant de précision que la structure ou le comportement. Cela permet de disposer d'une vérifiabilité complétement intégrée dès le départ. Ces propriétés sont des citoyens de première classe du métamodèle, avec leur prédicat, leur scope, et leur stratégie d'enforcement.

Le modèle ainsi enrichi introduit une dimension sémantique au sens fort. À l'intérieur d'un *bounded context*, chaque mot a une et une seule signification convenue ; chaque entité, commande, événement, invariant porte un nom canonique ; chaque opération porte un contrat. 

> **Dans RideNow.** Sur l'agrégat `RideRequest` du contexte Ride Management, les trois dimensions co-existent : la **structure** déclare l'entité `RideRequest`, ses champs, son agrégat racine ; le **comportement** déclare la commande `CancelRequestByRider` et la machine à états avec les transitions `unassigned → cancelled` et `assigned → cancelledAfterAssignment` ; ainsi que les événements `RideRequestCancelledByRider` et `RideRequestCancelledAfterAssignment`, enfin la réaction qui déclenche le refund côté Payment ; les **propriétés** déclarent l'invariant `noFeeBeforeAssignment` (avec stratégie d'enforcement par rejet), la précondition `cancellationAllowedFromCurrentState` sur la commande, et la postcondition qui contraint le fee résultant en fonction de l'état antérieur.

## 4. Vérifiabilité par construction

Par *vérifiabilité par construction*, nous entendons : chaque propriété déclarée dans le modèle (invariant, agreement, précondition, postcondition, contrainte d'état) porte un prédicat explicite et un scope explicite, et peut donc être vérifiée automatiquement par un générateur sans qu'un humain ait à traduire la règle métier en code de test. Le *property-based testing* devient une lecture automatique du modèle, pas une discipline parallèle.

Un invariant *« le total de la commande égale la somme des lignes »* déclaré sur l'agrégat `Order` est exécutable par un générateur qui produit des séquences arbitraires de commandes (`AddLine`, `RemoveLine`, `UpdateLine`), exécute chacune, et vérifie le prédicat après chaque commit. Une précondition *« le multiplicateur de surge ne dépasse pas 5,0x »* est exécutable par un générateur qui produit des arguments à la limite et au-delà, et vérifie que l'opération rejette au-delà du seuil avec la raison déclarée. Aucune traduction humaine n'est nécessaire — le prédicat *est* le test.

Les value types portent leur propre rôle de générateurs. Un value type DDD comme `SurgeMultiplier { value : decimal min(1.0) max(5.0) }` n'est pas seulement une garantie d'invariant à la construction — c'est aussi un générateur PBT prêt à l'emploi. La suite de tests peut produire mille multiplicateurs valides à partir de la déclaration seule, exécuter chaque opération qui les consomme, et vérifier la postcondition. Aucune fixture à écrire ; le type a déjà tout ce qui est nécessaire.

Un *computational guide* est une vérification qui exécute de manière déterministe : un test unitaire, une assertion, un check statique, un test PBT. La machine sait dire oui ou non sans ambiguïté. Dans notre contexte, chaque propriété déclarée dans le modèle est candidate à une vérification computationnelle : la précondition, la postcondition, l'invariant, le prédicat d'agreement, la garde de transition. Toutes ces affirmations peuvent être exécutées contre l'état observable du système, en test ou en runtime, sans intervention humaine.

Mais toute vérification n'est pas déterministe. Certains jugements demandent un agent qui agit comme reviewer — par exemple, juger qu'un nom de feature dans le PRD respecte le langage ubiquitaire utilisé dans le domaine, ou décider qu'une description d'invariant est suffisamment claire pour un mainteneur. Ces vérifications sont des *inferential guides* : un LLM lit les fragments concernés, applique une rubrique, retourne un verdict argumenté. Specy ne supprime pas le besoin de jugement contextuel ; il rend l'application de ces *inferential guides* tractable, parce que les couches structurées sont précisément ce qui donne au LLM la rubrique à appliquer. Sans la structure, le LLM doit tout inférer ; avec la structure, il a les fragments à comparer et les règles à vérifier.

La combinaison des deux types de *guides* couvre l'espace de vérification : déterministe pour ce qui est exprimable en prédicat, LLM pour ce qui demande un jugement contextuel. C'est cette combinaison qui rend l'agent IA utile dans le rôle de vérificateur — sujet auquel nous revenons en §6.

Les mêmes déclarations alimentent l'observabilité runtime. Les invariants et les agreements peuvent être évalués en continu contre des flux d'événements en production ; la dérive entre le modèle et la production devient observable. Le modèle n'est plus seulement une description ; c'est un contrat exécutable, à la fois en test et en exploitation.

> **Dans RideNow.** L'agreement *« weeklyPayoutBalancesCaptures »* déclaré dans le contexte Payment énonce que la somme des captures pour une semaine donnée doit égaler la somme des paiements aux chauffeurs pour cette même semaine, avec une fenêtre d'incohérence explicite de six heures après dimanche 23h59 UTC. *Eventually consistent* est une affirmation auditable, avec un prédicat (`sum(captures) == sum(payouts)`), un scope (la semaine), et une fenêtre temporelle nommée. La réconciliation qui maintient l'agreement est déclarée à côté ; si elle échoue, la chaîne d'escalade prend le relais, avec retry, compensation alternative, alerte, suspension, intervention manuelle. La chaîne doit terminer ; le métamodèle l'impose. Aucune des affirmations précédentes n'est de la prose — toutes sont des prédicats que la machine peut exécuter.

## 5. Traçabilité et langage ubiquitaire

Trois couches reliées par une chaîne de provenance résolvable au niveau fichier, et un langage ubiquitaire dont la cohérence devient automatiquement auditable par un agent. C'est ce qui transforme trois zones de responsabilités séparés en une seule spécification cohérente.

La chaîne de provenance se matérialise par trois marqueurs simples, présents dans les fichiers eux-mêmes :

- Chaque ensemble de requirements déclare `prd-source "ride-now.prd"` — un pointeur résolvable vers le PRD en amont.
- Chaque requirement EARS porte une ligne `source "Feature: <nom> — AC: <texte>"` — une référence grep-able vers le critère d'acceptation exact du PRD qu'il formalise.
- Chaque élément de domaine qui réalise un requirement déclare `satisfies [REQ-…]` — un lien inverse, de l'implémentation vers l'obligation.

Cette chaîne fait partie du contenu des fichiers, et un agent ou humain disposant d'un accès au système de fichiers peut la traverser aisément. Deux capacités sont permises par cette chaine de provenance : 
- La **couverture** : *quels requirements `must` n'ont aucun élément de domaine qui déclare `satisfies` ?* — ce sont des trous, et la requête est un seul `grep` sur les fichiers de domaine. 
- L'**analyse d'impact** : *si une feature du PRD change, quels requirements la nomment dans leur `source`, et quels éléments de domaine satisfont ces requirements ?* — les candidats à la revue sont déterministes.

L'auditabilité de l'_ubiquitous language_ est également une conséquence de cette structuration. Cet _ubiquitous language_ est traditionnellement maintenu par discipline humaine et par travail collectif — un effort que les équipes peinent à soutenir à mesure que le périmètre s'étend. Avec un métamodèle structuré et trois couches qui partagent un vocabulaire, cette discipline devient automatisable : un agent peut parcourir les fichiers `.prd`, `.sysreq` et `.domain`, lister les noms qui n'apparaissent que dans une seule couche, et alerter quand le PRD parle de *« passager »* alors que le domaine ne connaît qu'un *« Customer »*. L'_ubiquitous language_ devient un livrable vérifiable.

La traçabilité et l'_ubiquituous language_ produisent un autre bénéfice, plus structurel : le découplage des cadences de changement, et la traçabilité des modifications par niveau. Une couche supérieure, par définition, reste agnostique des modifications qui interviennent dans la couche inférieure — une décision d'architecture du domaine ne réécrit pas le PRD. À l'inverse, un changement dans une couche supérieure remonte explicitement à la chaîne et identifie les éléments aval à reconsidérer. Le couplage est unidirectionnel et auditable, ce qui est exactement la propriété qu'une équipe veut pour s'autoriser à faire évoluer chaque couche à son propre rythme.

> **Dans RideNow.** Quand nous avons touché à la politique d'annulation en cours de construction, nous avons parcouru la chaîne en quelques secondes. *Annulations avec frais et pénalités équitables* &rarr; huit requirements dans Ride Management &rarr; environ quinze éléments de domaine répartis sur `RideRequest`, `Ride`, et les réactions d'annulation &rarr; obligations cross-context sur Payment (refund) et Driver Management (seuil de suspension). Aucun outil à installer — les références étaient dans les fichiers. Une variation du langage ubiquitaire s'est révélée à la même occasion : le PRD parlait de *« cancellation fee »*, le domaine de *« cancellationCharge »*. Deux noms pour une seule chose. Un alerte qu'un agent aurait pu lever pendant la rédaction.

## 6. Conséquence : l'agent IA dans les deux sens

L'agent IA devient utile dans les deux directions de la chaîne. Vers l'aval, il produit l'artefact à partir de l'intention structurée ; vers l'amont, il vérifie l'artefact contre l'intention. C'est la double directionnalité que rend possible des modèles structurés qui est à la fois lisible par lui (texte structuré) et porteur de prédicats vérifiables (les propriétés).

Vers l'**aval** (production), l'agent lit la spécification, identifie les requirements à satisfaire, génère le code qui réalise les éléments de domaine concernés, déclare les `satisfies` correspondants, respecte le langage ubiquitaire, et honore les invariants. La structure lui donne un cadre dans lequel il ne peut pas dériver sans laisser de trace : chaque artefact produit s'inscrit dans la chaîne, et chaque omission devient détectable par les requêtes de couverture.

Vers l'**amont** (vérification), l'agent lit l'artefact produit (qu'il l'ait produit lui-même ou qu'un autre agent l'ait produit), traverse les listes `satisfies` pour vérifier la couverture, exécute les *computational guides* (PBT depuis les préconditions et postconditions, validation des invariants contre des séquences générées, vérification des agreements contre des traces d'événements), applique les *inferential guides* (jugement sur le respect du langage ubiquitaire, clarté des descriptions, cohérence des choix de modélisation). La structure lui donne ce qu'il faut pour produire un verdict, pas seulement un commentaire.

Cette double directionnalité est la conséquence pratique de tout ce qui précède. La séparation en trois couches donne à l'agent un cadre de travail clair pour chaque type de tâche. Les métamodèles de chaque couche (PRD, System Requirements, Domain Model) lui donne des cibles précises pour produire et pour vérifier. La vérifiabilité par construction lui fournit les *computational guides*. La structure partagée à travers les couches lui fournit la rubrique pour les *inferential guides*. La chaîne de traçabilité lui donne une carte d'impact. L'_ubiquitous language_ lui donne les noms à respecter et à auditer.

L'IA amplifie dans la direction qu'on lui donne. Pointez-la sur le code seul et vous obtenez du code rapide, plus, plus tôt — sans aide pour savoir si c'est le bon code. Pointez-la sur l'intention structurée — captée à trois couches, tracée de bout en bout, vérifiable par construction, lisible dans un seul vocabulaire partagé — et l'amplification compose : chaque action produite ou vérifiée s'inscrit dans une chaîne qu'on peut auditer, et chaque dérive devient détectable avant de devenir un incident.

