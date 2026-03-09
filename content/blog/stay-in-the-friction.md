---
title: "Stay in the friction"
description: "You don't have a prompting problem. You have a confrontation problem."
date: 2026-03-09
author: "David PANZA"
avatar: "/img/authors/DPA.jpg"
tags: ["AI", "practices"]
---

Amidst the hype surrounding AI and the era of vibe coding, I have noticed that the myth of the 10x developer often revolves around code production. As if code production were the real bottleneck, I have a strong opinion on the matter, and certain sources reinforce my view (see [The recurring dream of replacing developers](https://www.caimito.net/en/blog/2025/12/07/the-recurring-dream-of-replacing-developers.html)).  Nevertheless, I cannot deny that AI is a powerful accelerator, where execution takes only a few minutes. However, with such power at our disposal, the quality of upstream thinking is paramount.

# The observation

Except that before, execution took time and went through stages of confrontation, which forced maturation. Today, prompt after prompt, we execute at the speed of thought until production. There is no friction, no hindsight, no moment when we make sure we are building the right thing. AI only amplifies in the direction we give it. Before, we thought long and hard to avoid building the wrong thing. Now we think too little and go too far. And the whole experience around consecutive prompting accentuates this corridor of thought. Because yes, our prompts reflect our blind spots: we only question what we already know how to question. What we don't think to ask is precisely what we need to hear, which is the nature of a blind spot!

We believe that by asking AI for more depth (thinking mode, detailed prompts, iterations), we will inevitably get a better answer. At first, perhaps. But at a certain point, a wrong path taken will cause you to drift from prompt to prompt, without anything alerting you. The problem doesn't come from the AI, but from what you ask it. By default, an AI will never tell you that you've asked a bad question. It will simply answer it as best it can.

# A cognitive net

If you're familiar with the rubber duck myth, it's a useful first step: force clarity in the expression of your request. Ask your AI to clarify before executing anything:  `<your request>, is that clear to you?` It's simple, inexpensive, and fast.

Then, since our biases are reflected in our prompts, confronting different perspectives puts us to the test. So let's draw on our experience. In a typical refinement or review workshop, we bring together people with different concerns to test our request. What makes the exercise powerful is not the number of participants, but the fact that everyone looks at the same subject from an angle that no one else would have taken on their own. Of course, in this kind of ceremony, consensus can be difficult to achieve, but often the discussions that arise broaden your field of vision. The idea is not new: [Bono's six thinking hats](https://fr.wikipedia.org/wiki/M%C3%A9thode_des_six_chapeaux) established this principle back in 1985: forcing the adoption of multiple perspectives to break out of unidirectional thinking. What AI changes is that you can practice it alone, on demand, with perspectives calibrated to your own field rather than generic ways of thinking.

It is not a single prompt that generates a plan. It is a panel of personas, each with their own responsibilities, concerns, and acknowledged blind spots. And it is by observing the differences that we derive value. Not from consensus, but from the friction that results. It forces you to think about the pros and cons, to deliberately choose one concern over another, and to accept the compromises.

# Panel setup

Here are the essential points for setting up your persona table:

## Define the name and purpose of the table

Debate a design, review code, refine or confront a vision. Naming your table allows you to invoke it as needed with a simple `<prompt> What does <table name> think?`. A simple markdown `<table name>.md` is sufficient. Inside, define the purpose of the table and the material it will use.

```markdown
// CORE_TEAM.md
# Core Team Panel for Specy

This document defines a panel which evaluates all changes to the Specy language (`.struct`, `.flow`, `.spec` grammars) and to the skills that produce and consume it (`distill`, `dialogue`, `spec`).

The panel is a prompt construct: a single reviewer role-plays all eight perspectives in sequence, ensuring every change is stress-tested from angles that a single viewpoint would miss.
```

My preference for invocation is to use a command that reflects the ceremony or task to be performed (/design-review <subject>, /debate-vision <subject>, /review-ux, /code-review).

```markdown
// .claude/commands/review.md
Review the following proposal using the design panel defined in CORE_TEAM.md at the root of this project.

Read CORE_TEAM.md first to load the panellists and the debate protocol, then apply it to:

$ARGUMENTS

```

## Create a panel of concerns

Rather than talking in pure terms of roles, choose concrete concerns. A provocateur will seek to be disruptive by proposing avenues for profound questioning. A simplifier will challenge the need from the perspective of ease of implementation... each perspective must make sense in relation to the nature of the scope (early maturity or in production, size of the scope, nature of the scope) but also allow for assumed blind spots in order to simulate a credible system of thought. Otherwise, you will only have personas that systematically go in the same direction. The aim here is to maximize friction in order to cover a wide spectrum of perspectives.

Each panelist follows the same format

```markdown
### {N} — Le {Nom du Rôle}

*"{La tagline de la conviction}"*

{Description de la perspective en 1 phrase}

**Watches for:** {liste des signaux d'alerte spécifiques}
**Blind spot:** {le biais reconnu de cette perspective}
```

For example, for a design review, here is an example of a panel:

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

Or to compare two different visions, the composition is completely different:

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

## Define the collaboration protocol

The protocol will be the format for reporting on the collaboration. In concrete terms, it is your interface. Once again, this will depend on your needs and preferences depending on the panel.

For example, for the CORE_TEAM:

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

The logic is therefore:

1. Clarify your request
2. Present the request for discussion
3. Round table discussion among panelists
4. The confrontation between panelists (limiting the rounds, otherwise it will never end)
5. Summarize the debate
6. The verdict with the overall position of the panel

## Maintain your panel

As the debates progress, the behavior of the personas and, above all, their position will give you clues as to their legitimacy at the table. A persona who is always aligned is of little interest. A persona who is unable to align adds noise. Pay attention to:

1. Usable material: an early-stage project does not have the same issues as a project in production. The material to be used will be completely different and does not require the same level of rigor. For example, the CORE_TEAM is not made up of ops or testers because the project is still very early.
2. Priority: I set up the table according to the current objective. In an early phase, I try to explore broadly and diversely. For example, a provocateur will give you very structured insights and push for radical changes. In the early phases, it doesn't cost much to pivot, much less when the project is in production.
3. The balance of the table: always have more down-to-earth personas to anchor the discussions. In the CORE_TEAM, the persona who will maintain and refocus on the overall vision will often be in opposition to the provocateur. The persona of simplicity will often be in opposition to the dogmatism of the DDD evangelist. Creating opposition will make the friction interesting. And without friction, you will derive little value.

Observe the behavior of your personas; this will give you clues as to when the panel needs to evolve.

## Optional - A mini governance system

Just like the builder/checker concept, this type of practice can easily evolve into a governance system. In the section "Forming a panel of concern," the two panels, CORE_TEAM and VISION_TEAM, reflect a separation between execution and management. The VISION_TEAM challenges management; the CORE_TEAM challenges execution. And when execution needs to drift, it goes back to the VISION_TEAM panel. To set up this system: develop your vision with the dedicated panel in a markdown, then put a guarantor on the execution panels (or any other such as OPS, UX).

In the example of the CORE_TEAM

```markdown
### 7 — The Vision Guardian

*"Every grammar decision either brings Specy closer to being a validation oracle or pushes it back towards documentation that rots. Which is this?"*

Guards the strategic vision from `VISION.md`. Every construct must answer: *Can an AI derive a verifiable proof from this?* Does not debate the vision itself (VISION_TEAM.md's territory) but ensures tactical decisions don't undermine it.

**Watches for:** ...
**Blind spot:** ...
```

Refer any legitimate vision deviation to the VISION_TEAM: `submit the deviation to the VISION_TEAM`.

In a larger organization, we could therefore imagine panels maintained and made available by other departments (aka "panel-as-a-service"?), thus creating a catalog of perspectives shared across the organization. Obviously, the panel does not replace real interactions and does not presuppose any delegation of responsibility or decision-making. It simply provides access to a first level of confrontation.

# What this changes

The purpose of a tool is to increase human capabilities. AI is too often positioned as a replacement for a role, when in fact it should be increasing its capabilities. In the same way that GPS is gradually depriving us of our ability to find our way around, AI should not atrophy our ability to reason (see [Avoiding skill atrophy in the age of AI](https://addyo.substack.com/p/avoiding-skill-atrophy-in-the-age)).

This practice ultimately allowed me to reject many of the prompts I was making. Sometimes due to a lack of clarity, or sometimes when my mind was racing too fast and too far. In my case, I was able to improve my prompts overall and, de facto, master the execution that results from them. So I had few surprises at the end. And in the era of vibe coding, that's no small thing! But the most significant gain, in my opinion, is making decisions with full awareness of the trade-offs.

This practice changes our attitude towards AI: moving from "generating" to "confronting." It maintains a constant challenge and broadens our field of vision. We sometimes show inconsistency (just like AI, for that matter). And maintaining the same level of excellence at all times is virtually impossible for us. The panel reflects our perspectives. We only use AI to make these perspectives consistent; a kind of guardrail on our biases.

What would have required a structure and available personnel, AI makes more accessible, without replacing it. And arbitration will always remain human.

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