# Exercice de formation TDD — *"Le tarif RideNow en 6 itérations"*

Atelier red/green TDD adossé au cas Uber/RideNow (`content/examples/uber/`).

- **Durée** : 60 min
- **Format** : solo ou pair programming (variantes mob ci-dessous)
- **Langage** : libre — Java/Kotlin/TypeScript/Python recommandés (le SUT est une *pure function*)

---

## 1. Pourquoi ce coin du domaine

Le TDD exige des règles **déterministes** et **observables sans dépendance**. Dans RideNow :

- la géolocation temps-réel et l'appariement chauffeur tirent vers le **test d'intégration** — mauvais candidats ;
- la **facturation** (Payment + surge de Geo) est une fonction pure `f(inputs) → Fare` : pas d'I/O, pas de persistance, pas de réseau — candidat idéal.

Couplage avec Specy : chaque test rouge cite le `REQ-…` qu'il falsifie. Le test n'est **pas l'oracle ultime — l'EARS l'est**. Le test est une instance vérifiable d'une obligation textuelle plus générale (`satisfies REQ-…`).

---

## 2. Objet du SUT

Une seule opération `FareCalculator.estimate(input) → Fare`, où `input` agrège : distance estimée, durée estimée, multiplicateur de surge actif, et marché (paramètres tarifaires + minimum).

Aucun état, aucune persistance, aucun réseau.

---

## 3. Briefing initial (5 min)

Lire à voix haute les énoncés EARS depuis `content/examples/uber/sysreq/payment.md` et `geolocation-routing.md`. C'est le cahier des charges ; chaque itération en consomme un.

| # | Requirement | Règle à coder |
|---|---|---|
| 1 | `REQ-PAY-010` | Estimate = `base + distance × ratePerKm + duration × ratePerMin` |
| 2 | `REQ-GEO-023` | Si surge actif, multiplier le sous-total (avant frais) par le multiplicateur |
| 3 | `REQ-GEO-022` | Multiplicateur de surge plafonné à **5.0×** côté système |
| 4 | `REQ-PAY-013` | Plancher de prix par marché — si total < min, remonter au minimum |
| 5 | `REQ-PAY-014` | La sortie expose un `FareBreakdown` (base, distance, time, surge, total) |
| 6 *(bonus)* | `REQ-PAY-015` | Frais d'annulation après assignment d'un chauffeur |

---

## 4. Les 6 itérations (≈ 8-10 min chacune)

Chaque itération suit strictement **Red → Green → Refactor**. Annoncer à voix haute « je suis rouge » / « je suis vert » — ce ritualisme renforce la discipline.

### Itération 1 — Le tarif nominal (`REQ-PAY-010`)

Détaillée en section 5 ci-dessous (technique de triangulation).

### Itération 2 — Le surge visible (`REQ-GEO-023`)

- **Red** : même trajet, surge = 1.8× → sous-total `20.50 × 1.8 = 36.90€`.
- **Green** : paramètre `surgeMultiplier` (défaut 1.0), multiplier le sous-total.
- *Insight* : « qui a touché au test de l'it. 1 ? » → non. Le défaut 1.0 protège la rétrocompatibilité du contrat de l'opération.

### Itération 3 — Le plafond de surge (`REQ-GEO-022`)

- **Red** : surge = 7.0× en entrée → le système plafonne à 5.0× → `20.50 × 5.0 = 102.50€` (pas 143.50€).
- **Green** : `min(surge, 5.0)` avant multiplication.
- *Insight* : archétype du **garde-fou réglementaire** (« Risk: Regulator caps surge — mitigate »). Le test documente le *pourquoi*, pas juste le *quoi*.

### Itération 4 — Le minimum de marché (`REQ-PAY-013`)

- **Red (paire de tests)** :
  - cas déclenchant : 0.5 km, 2 min, pas de surge → brut `3.70€`, min Paris `6.00€` → attendu `6.00€` ;
  - cas non déclenchant : trajet déjà au-dessus du minimum → **inchangé**.
- **Green** : `max(rawTotal, marketMinimum)`.
- *Insight* : sans la **paire de tests** (un cas qui déclenche, un cas qui ne déclenche pas), `max` peut être remplacé par « toujours le minimum » et passer quand même.

### Itération 5 — Le breakdown exposé (`REQ-PAY-014`)

- **Red** : la sortie doit être un `FareBreakdown` avec champs nommés `baseFare`, `distanceComponent`, `timeComponent`, `surgeComponent`, `total`. Surge = 2.0× sur le trajet de l'it. 1 → `surgeComponent = 20.50€` (le delta), `total = 41.00€`.
- **Green** : remplacer l'`Amount` plat par un objet valeur structuré.
- *Insight* : itération du **refactor visible** — le test fait pression sur la *forme* du résultat, pas seulement sur sa valeur. TDD pilote la conception, pas seulement la correction.

### Itération 6 *(bonus, si temps)* — Annulation après assignment (`REQ-PAY-015`)

- Opération séparée `cancellationFee(rideState) → Amount`.
- **Red** : avant assignment → 0€ ; après assignment → frais publiés du marché.
- *Insight* : une 2ᵉ opération mérite sa propre fonction — TDD résiste à la sur-ingénierie (« on aurait pu tout fourrer dans `estimate` »).

---

## 5. Itération 1 détaillée — la triangulation

Le cas passant minimal est le **cas dégénéré** `distance = 0, duration = 0, surge = none` → le tarif vaut le seul `baseFare` du marché (2.50€ pour Paris).

> Le premier rouge doit forcer **l'existence du type et la forme du contrat**, pas la formule. Attaquer directement `(10 km, 20 min)` demande d'inventer la classe ET trois multiplications d'un coup — trop de design en une fois.

### 1a — RED minimal (cas dégénéré)

```typescript
// satisfies REQ-PAY-010 — degenerate case: no distance, no duration
test("estimate at origin yields base fare", () => {
  const paris: Market = { base: 2.50, perKm: 1.20, perMin: 0.30, minimum: 6.00 };
  const input  = { distance: 0, duration: 0, surge: 1.0, market: paris };

  const fare = FareCalculator.estimate(input);

  expect(fare.total).toBe(2.50);
});
```

Ne compile pas — bon rouge. Pression sur 4 dimensions : nom de l'opération, forme de l'entrée, forme de la sortie, contrat sémantique.

### 1b — GREEN faux mais légal ("Fake it till you make it")

```typescript
class FareCalculator {
  static estimate(_: EstimateInput): Fare {
    return { total: 2.50 };          // hardcode VOLONTAIRE
  }
}
```

Piège fréquent : un stagiaire écrit déjà la formule complète. Réponse : « oui, et tu vas le *prouver* dans 60 s — avec un 2ᵉ test, pas en sautant l'étape. »

### 1c — RED de triangulation (forcer la formule)

```typescript
// satisfies REQ-PAY-010 — distance component
test("estimate scales with distance", () => {
  const paris: Market = { base: 2.50, perKm: 1.20, perMin: 0.30, minimum: 6.00 };
  const input  = { distance: 10, duration: 0, surge: 1.0, market: paris };
  // brut = 2.50 + 12.00 = 14.50 (> 6.00, donc le minimum ne masque pas la formule)

  expect(FareCalculator.estimate(input).total).toBeCloseTo(14.50);
});
```

`return 2.50` ne passe plus → on est forcé d'écrire `base + distance × perKm`, et on s'arrête là.

### 1d — GREEN après triangulation

```typescript
static estimate(input: EstimateInput): Fare {
  const { distance, market } = input;
  return { total: market.base + distance * market.perKm };
}
```

### 1e — RED pour le terme temps

```typescript
// satisfies REQ-PAY-010 — time component
test("estimate scales with duration", () => {
  const paris: Market = { base: 2.50, perKm: 1.20, perMin: 0.30, minimum: 6.00 };
  const input  = { distance: 0, duration: 20, surge: 1.0, market: paris };
  // brut = 2.50 + 6.00 = 8.50 (> 6.00)

  expect(FareCalculator.estimate(input).total).toBeCloseTo(8.50);
});
```

### 1f — GREEN propre

```typescript
static estimate(input: EstimateInput): Fare {
  const { distance, duration, market } = input;
  const total = market.base + distance * market.perKm + duration * market.perMin;
  return { total };
}
```

Optionnel : 4ᵉ test composite `(distance=10, duration=20) → 20.50` comme test de sanité lisible.

### Chronologie de l'itération 1 (≈ 10 min)

| t | Action | État |
|---|---|---|
| 0:00 | Écrire le test "base fare at origin" | RED (ne compile pas) |
| 0:02 | Créer `FareCalculator`, types `Market`, `EstimateInput`, `Fare` | RED (compile, échoue) |
| 0:04 | `return { total: 2.50 }` | **GREEN** |
| 0:05 | Test "scales with distance" | RED |
| 0:06 | `base + distance × perKm` | **GREEN** |
| 0:07 | Test "scales with duration" | RED |
| 0:08 | Ajouter `+ duration × perMin` | **GREEN** |
| 0:09 | Refactor : constantes nommées, vérifier les noms du domaine | **GREEN** |

### Points de pédagogie clés

- **Triangulation vs Obvious Implementation** : Beck décrit deux stratégies rouge→vert. La « fake it » → triangulation est la plus pédagogique en formation car elle rend visible *la pression du test sur la généralisation*. En production sur du code trivial, on saute souvent à « obvious implementation » ; en formation on veut le ralenti.
- **Choix des fixtures = partie du design du test** : on garde le brut au-dessus du minimum (14.50, 8.50) pour que `REQ-PAY-013` ne s'active pas et reste invisible. Une valeur comme `distance=1km, duration=0` (brut 3.70€) déclencherait le minimum et testerait par accident une règle pas encore implémentée.
- **Rappel Specy** : commentaire `// satisfies REQ-PAY-010` sur chaque test → le test est une instance d'une obligation EARS plus générale, pas l'oracle.

---

## 6. Débrief (5 min)

Trois questions au groupe :

1. **Quel test a échoué le plus longtemps avant de passer ?** → typiquement l'it. 5 (refactor de structure). Discuter pourquoi la conception émerge mieux *après* avoir senti la pression du test.
2. **Quel `REQ-…` n'est *pas* couvert par les tests unitaires ?** → `REQ-GEO-024` (surge frozen at confirmation) : appartient à *Ride Management*, exige un test de **collaboration cross-context**, pas un test unitaire. Pivot vers une 2ᵉ session sur les agreements entre bounded contexts.
3. **Combien de tests pourraient être supprimés sans perdre de couverture ?** → en principe aucun : chacun trace une obligation EARS distincte. Critère « **un test, une raison de changer** ».

---

## 7. Variations pour plusieurs sessions

- **Mob programming** : 1h, rotation toutes les 3 min ; chaque rotation finit l'itération en cours.
- **Test-First strict** : interdiction de modifier le code de production sans test rouge préalable. Sanction symbolique en cas de triche.
- **Specy-aware** : chaque test débute par `// satisfies REQ-…` — lien visible aux requirements.
- **Property-based** *(avancé, +30 min)* : remplacer les tests « exemple » par des propriétés, ex. `forAll distance, duration. estimate(d, t).total ≥ marketMinimum`.
