---
title: "Rester dans la friction"
description: "Vous n'avez pas un problème de prompt. Vous avez un problème de confrontation."
date: 2026-03-09
author: "David PANZA"
avatar: "/img/authors/DPA.jpg"
tags: ["AI", "practices"]
---

Dans la hype de l’IA et l’ère du vibe coding, j’ai pu constater que le mythe du développeur 10x tourne souvent sur la production de code. Comme si la production de code était le vrai goulot d’étranglement, j’ai un avis tranché sur la question et certaines sources me confortent dans mon idée (cf. [The recurring dream of replacing developers](https://www.caimito.net/en/blog/2025/12/07/the-recurring-dream-of-replacing-developers.html)). Néanmoins, je ne peux pas nier que l’IA est un sacré accélérateur, où l’exécution ne prend que quelques minutes. Toutefois avec une telle puissance à disposition, la qualité de la réflexion en amont est primordiale.

## Le constat

Sauf qu’avant, l’exécution prenait du temps et passait par des étapes de confrontation, ce qui forçait la maturation. Aujourd'hui, prompt après prompt, on exécute à la vitesse de la pensée jusqu’en production. Absence de friction, de recul, de moment où l’on s’assure que l’on construit la bonne chose. L’IA ne fait qu’amplifier dans la direction qu’on lui donne. Avant on pensait longtemps pour éviter de construire mauvais. Maintenant on pense trop peu pour avancer trop loin. Et toute l’expérience autour du prompting consécutif accentue ce couloir de pensée. Car oui nos prompts sont le reflet de nos angles morts : on ne questionne que ce qu’on sait déjà questionner. Ce qu’on ne pense pas à demander est précisément ce qu’on a besoin d’entendre, c’est le propre d’un blind spot !

On croit qu’en demandant plus de profondeur à l’IA (mode thinking, prompts détaillés, itérations) on obtient forcément une meilleure réponse. Au début, peut-être. Mais à un certain point, un mauvais chemin emprunté vous fait dériver prompt après prompt, sans que rien ne vous alerte. Le problème ne vient pas de l’IA, mais de ce que vous lui demandez. Par défaut, une IA ne vous dira jamais que vous avez posé une mauvaise question. Elle se contentera d’y répondre du mieux qu’elle peut.

## Un filet cognitif

Si le mythe du canard en plastique ne vous est pas étranger, c’est un premier réflexe utile : forcer la clarté dans l’expression de votre requête. Demandez à votre IA de clarifier avant d’exécuter quoi que ce soit:  `<votre requête>, est-ce claire pour toi ?`. C’est simple, pas cher et rapide.

Ensuite, vu que nos biais se reflètent dans nos prompts, se confronter à différentes perspectives vous met à l’épreuve. Alors puisons dans notre vécu. Dans un atelier type de refinement ou review, on réunit des personnes aux préoccupations différentes pour mettre à l’épreuve notre requête. Ce qui rend l’exercice puissant, ce n’est pas le nombre de participants: c’est que chacun regarde le même sujet avec un angle qu’aucun autre n’aurait pris seul. Evidemment dans ce genre de cérémonie, le consensus peut être difficile à obtenir mais souvent les discussions provoquées élargissent votre champ de vision. L'idée n'est d'ailleurs pas neuve : les [six chapeaux de Bono](https://fr.wikipedia.org/wiki/M%C3%A9thode_des_six_chapeaux) posaient déjà ce principe dès 1985 : forcer l'adoption de perspectives multiples pour sortir de la pensée unidirectionnelle. Ce que l'IA change, c'est qu'on peut le pratiquer seul, à la demande, avec des perspectives calibrées sur son propre domaine et non plus des modes de pensée génériques.

Ce n’est pas un prompt unique qui génère un plan. C’est un panel de persona, chacun avec sa responsabilité, ses préoccupations, et ses angles morts assumés. Et c’est en observant les divergences qu’on en tire la valeur. Pas du consensus, mais bien de la friction qui en résulte. Elle vous force à penser le pour et le contre, à choisir délibérément une préoccupation plutôt qu'une autre, et à en assumer les compromis.

## Setup du panel

Voici les points essentiels afin de constituer sa table de persona:

### Définir le nom et l’objectif de la table

Débattre sur un design, review du code, faire un refinement ou confronter une vision. Nommer votre table vous permet de l’invoquer au besoin par un simple `<prompt> Qu’en pense <nom de la table> ?` . Un simple markdown `<nom de la table>.md` est suffisant. A l’intérieur, définissez l’objectif de la table et la matière qu’elle va exploiter.

```markdown
// CORE_TEAM.md
# Core Team Panel for Specy

This document defines a panel which evaluates all changes to the Specy language (`.struct`, `.flow`, `.spec` grammars) and to the skills that produce and consume it (`distill`, `dialogue`, `spec`).

The panel is a prompt construct: a single reviewer role-plays all eight perspectives in sequence, ensuring every change is stress-tested from angles that a single viewpoint would miss.
```

Ma préférence pour l’invocation est d’utiliser une commande qui reflète la cérémonie ou la tâche à accomplir (/design-review <subject>, /debate-vision <subject>, /review-ux, /code-review).

```markdown
// .claude/commands/review.md
Review the following proposal using the design panel defined in CORE_TEAM.md at the root of this project.

Read CORE_TEAM.md first to load the panellists and the debate protocol, then apply it to:

$ARGUMENTS

```

### Constituer un panel de préoccupation

Plutôt que de parler en rôle pur, choisissez des préoccupations concrètes. Un provocateur cherchera à être disruptif en proposant des pistes de remise en question profonde. Un simplificateur challengera le besoin sous un angle de la facilité d’implémentation… chaque perspective doit avoir un sens en fonction de la nature du périmètre (maturité early ou en production, taille du périmètre, nature du scope) mais admet aussi des angles morts assumés afin de simuler un système de pensée crédible. Sinon vous allez avoir uniquement des personaes qui iront systématiquement dans la même direction. On cherche ici à maximiser la friction pour couvrir un large spectre de perspectives.

Chaque paneliste suit le même format

```markdown
### {N} — Le {Nom du Rôle}

*"{La tagline de la conviction}"*

{Description de la perspective en 1 phrase}

**Watches for:** {liste des signaux d'alerte spécifiques}
**Blind spot:** {le biais reconnu de cette perspective}
```

Par exemple pour une design review voici un exemple de panel:

```markdown
// CORE_TEAM.md
## The eight panellists

### 1 — The Simplicity Advocate

*"Extra syntax is acceptable only when it resolves an ambiguity or prevents a modelling error."*

Guards against construct proliferation. Blocks additions expressible with existing constructs.

**Watches for:** redundant keywords, overlapping constructs, grammar surface explosion.
**Blind spot:** may resist additions that improve learnability.

### 2 — The DDD Fidelity Advocate

*"Specy models domains — its abstractions must map to established DDD building blocks, not invent new ones."*
...
### 3 — The Domain Readability Advocate

*"Could a product owner read this file and confirm it matches their understanding of the business?"*
...

### 4 — The Machine Reasoning Advocate

*"Regularity over expressiveness when the two conflict."*
...
### 5 — The Cross-File Coherence Advocate

*"A name introduced in .struct must resolve unambiguously when referenced in .flow and projected in .spec."*
...
### 6 — The Skill Experience Advocate

*"The skill is the user interface to the language — if distill produces confusing output, the grammar is partly to blame."*
...
### 7 — The Vision Guardian

*"Every grammar decision either brings Specy closer to being a validation oracle or pushes it back towards documentation that rots. Which is this?"*
...
### 8 — The Provocateur

*"Are we patching a symptom? What would the design look like if we started from the real problem?"*
...
```

Ou pour confronter une vision, n’étant pas de la même nature, la composition est totalement différente:

```markdown
// VISION_TEAM.md
## The eight panellists

### 1 — The Knowledge Economist

*"If it's really an asset, it must be valued, protected, transferred, and amortised. Show me the balance sheet."*
...

### 2 — The DDD Strategist

*"The domain is the competitive advantage — everything else is plumbing."*
...
### 3 — The Enterprise Archaeologist

*"I've seen dozens of 'let's document the business rules' projects. They all died. Why would this one survive?"*
...
### 4 — The Legacy Rewrite Veteran

*"Every successful rewrite I've seen started by understanding what we had. Every failure started with 'let's start from scratch'."*
...
### 5 — The AI Futurist

*"AI doesn't just change who writes code — it changes what 'understanding software' means."*
...
### 6 — The Epistemologist

*"All formalisation betrays. The question is: which betrayal is acceptable?"*
...
### 7 — The Product Strategist

*"Who is in enough pain to pay for this, and what do they need to see in the first 30 minutes to believe it works?"*
...
### 8 — The Provocateur

*"What if code already IS the best representation of business knowledge? What if extracting degrades it?"*
...
```

### Définir le protocol de collaboration

Le protocol va être le format de restitution de la collaboration. Concrètement, c’est votre interface. Encore une fois, cela dépendra de votre besoin et de vos préférences en fonction du panel.

Par exemple, pour la CORE_TEAM :

```markdown
## Debate protocol

Every debate follows six stages. All eight perspectives must speak on every item.

### Stage 1 — Clarify

The proposer states:
1. **What** (changes to do) 
2. **Why** (describing the rough edge, user pain, or new requirement that motivates it)
3. **Where** (exact file and line references)
4. **Scope** (what is intentionally out of scope)

The panel then asks clarifying questions. Each panellist may ask **one question** if the proposal is ambiguous from their perspective. The proposer answers. This loops until:
- All panellists confirm **"clear"**, or
- The proposer explicitly narrows the scope to resolve remaining ambiguity

**Output gate:** Once the panel considers the proposal well-framed, the full Stage 1 output (What, Why, Where, Scope, and any clarifying Q&A) is presented to the user for explicit approval. The debate does **not** advance to Stage 2 until the user confirms. If the user requests changes, the proposer revises and re-presents Stage 1.

### Stage 2 — Present

The proposer presents the proposed change now that scope is clear:
1. The concrete diff
2. Examples showing before/after behaviour
3. Impact on existing artefacts (breaking changes, migration)

### Stage 3 — Respond

Each panellist gives a position in **1-2 sentences**. Must state **support**, **concern**, or **block**, with a concrete reason.

### Stage 4 — Rebut

The proposer addresses each concern directly. One round only — this prevents infinite loops.

### Stage 5 — Synthesise

A neutral summary of:
- Points of agreement
- Remaining disagreements, stated as specific questions
- Any conditions under which a concern would be withdrawn

### Stage 6 — Verdict

One of four outcomes (**Verdict**: Meaning):
1. **Consensus: adopt**: No substantive objection remains. Change is accepted.
2. **Consensus: reject**: The problem is real but the proposed solution is inadequate. The rejection must state what a better solution would need to satisfy.
3. **Refine**: The proposal has merit but needs specific modifications. The synthesis lists exact changes required before a second review.
4. **Split**: Substantive disagreement persists. The item is escalated to the language author for a design decision. The split must record both positions clearly.
```

La logique est donc :

1. Clarifier votre requête
2. Présenter la requête à débattre
3. Le tour de table des panelistes
4. La confrontation entre paneliste (en limitant les tours, sinon ça ne termine jamais)
5. La synthèse du débat
6. Le verdict avec le positionnement global de la table

### Maintenir son panel

Au fil des débats, le comportement des personas et surtout leur position vous donneront des indices sur leur légitimité dans la table. Un persona toujours aligné n’a que peu d’intérêt. Un persona incapable de s’aligner ajoute du bruit. Portez votre attention sur:

1. La matière exploitable: un projet en early stage n’a pas les mêmes problématiques qu’un projet en production. La matière à exploiter sera complètement différente et n’admet pas le même degré d’exigence. Par exemple la CORE_TEAM n’est pas constitué d’ops ou de testeurs car le projet est encore très early.
2. La priorité: je constitue la table en fonction de l’objectif du moment. Dans une phase early, j’essaye d’explorer large et diversifié. Par exemple, un provocateur vous donnera des insights très structurants et poussera pour des changements radicaux. Dans les premières phases, cela ne coûte pas très cher de pivoter, beaucoup moins lorsque le projet est en production.
3. L’équilibre de la table: toujours avoir des persona plus terre à terre afin d’ancrer les débats. Dans la CORE_TEAM, le persona qui va maintenir et recentrer sur la vision globale sera souvent en opposition avec le provocateur. Le persona de la simplicité sera souvent en opposition avec le dogmatisme de l’évangeliste DDD. Créer de l’opposition va rendre les frictions intéressantes. Et sans frictions, vous en tirerez peu de valeur.

Observez le comportement de vos personas, cela vous donnera des indices sur le moment où le panel doit évoluer.

### Optionnel - Un mini système de gouvernance

Tout comme le concept de builder/checker, ce genre de pratique peut tout à fait évoluer vers un système de gouvernance. Dans la section “Constituer un panel de préoccupation”, les deux panels CORE_TEAM et VISION_TEAM traduisent une séparation entre l’exécution et le pilotage. La VISION_TEAM challenge la direction; la CORE_TEAM challenge l'exécution. Et quand l’exécution doit drifter, elle remonte au panel VISION_TEAM. Pour mettre en place ce système: élaborez votre vision avec le panel dédié dans un markdown, puis mettez un garant sur les panels d’exécution (ou tout autre comme OPS, UX).

Dans l’exemple de la CORE_TEAM

```markdown
### 7 — The Vision Guardian

*"Every grammar decision either brings Specy closer to being a validation oracle or pushes it back towards documentation that rots. Which is this?"*

Guards the strategic vision from `VISION.md`. Every construct must answer: *Can an AI derive a verifiable proof from this?* Does not debate the vision itself (VISION_TEAM.md's territory) but ensures tactical decisions don't undermine it.

**Watches for:** ...
**Blind spot:** ...
```

Renvoyez tout écart légitime de vision en invoquant la VISION_TEAM: `soumet l'écart à la VISION_TEAM`.

Dans une organisation plus conséquente, nous pourrions donc imaginer des panels entretenus et mis à disposition par d’autres services (aka “panel-as-a-service” ?), créant ainsi un catalogue de perspectives partagé à l'échelle de l'organisation. Évidemment, le panel ne remplace pas les interactions réelles et ne présuppose d’aucune délégation de responsabilité ou de décision. On rend juste accessible un premier niveau de confrontation.

## Ce que ça change

Le propre d’un outil c’est qu’il décuple les capacités humaines. L’IA est trop souvent positionnée comme le remplaçant d’un rôle alors qu’elle devrait justement augmenter ses capacités. De la même manière que le GPS nous prive peu à peu de notre capacité à nous orienter, l’IA ne devrait pas nous atrophier de notre capacité à raisonner (cf [Avoiding skill atrophy in the age of AI](https://addyo.substack.com/p/avoiding-skill-atrophy-in-the-age)).

Cette pratique m’a finalement permis de rejeter beaucoup de prompts que je faisais. Parfois par manque de clarté, ou parfois lorsque mon esprit allait trop vite et trop loin. Dans mon cas, j’ai pu améliorer globalement mes prompts et, de facto, maîtriser l’exécution qui en découle. J’avais donc peu de surprise à l’arrivée. Et à l’ère du vibe-coding, ce n’est pas négligeable ! Mais le gain le plus marquant selon moi, c’est la prise de décision en toute conscience des trade-offs.

Cette pratique change la posture vis à vis de l’IA : passer de “générer” à “confronter”. Elle entretient un challenge permanent et augmente le champ de vision. Nous faisons parfois preuve  d’irrégularité (tout comme l’IA d’ailleurs). Et maintenir le même niveau d’exigence, en tout temps, nous est quasiment impossible. Le panel est le reflet de nos perspectives. On se sert uniquement de l’IA pour rendre ces perspectives constantes; sorte de guardrail sur nos biais.

Ce qui aurait demandé une structure et des personnes disponibles, l’IA le rend plus accessible, sans toutefois le remplacer. Et l’arbitrage restera toujours humain.

### Panel creation prompt

```markdown
# Design Review Panel

  ## Purpose

  This panel evaluates changes to [YOUR SYSTEM/LANGUAGE/PRODUCT]. It is a prompt construct: a single reviewer role-plays all perspectives in sequence, stress-testing every proposal from angles a single
  viewpoint would miss.

  ## Panellists

  Define 5-8 panellists. Each follows this template:

  ### N — The [Concern] Advocate

  *"One-sentence principle that guides this panellist's judgement."*

  [What they guard. What they block. 1-2 sentences.]

  **Watches for:** [3-4 specific anti-patterns]
  **Blind spot:** [The legitimate concern they tend to dismiss]

  ## Debate protocol

  Every debate follows six stages. All panellists must speak on every item.

  ### Stage 1 — Clarify
  The proposer states: **What** changes, **Why**, **Where** (file/line refs), **Scope** (what is out of scope). Each panellist may ask one clarifying question. Loops until all confirm "clear". The user
  must explicitly approve Stage 1 before the debate advances.

  ### Stage 2 — Present
  Concrete diff, before/after examples, impact on existing artefacts (breaking changes, migration).

  ### Stage 3 — Respond
  Each panellist states **support**, **concern**, or **block** in 1-2 sentences with a concrete reason.

  ### Stage 4 — Rebut
  The proposer addresses each concern. One round only.

  ### Stage 5 — Synthesise
  Neutral summary: points of agreement, remaining disagreements as specific questions, conditions under which concerns would be withdrawn.

  ### Stage 6 — Verdict

  | Verdict | Meaning |
  |---------|---------|
  | **Consensus: adopt** | No substantive objection remains |
  | **Consensus: reject** | Problem is real but solution is inadequate. Must state what a better solution needs |
  | **Refine** | Has merit but needs specific modifications listed in synthesis |
  | **Split** | Disagreement persists. Escalated to decision-maker with both positions recorded |
```