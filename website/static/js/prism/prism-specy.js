/*
 * Prism grammars for Specy DSLs
 *   - prd     — Product Requirement Document (.prd)
 *   - sysreq  — System Requirements, EARS-based (.sysreq)
 *   - domain  — Domain model, DDD-based (.domain)
 *
 * Derived from EBNF sources:
 *   /home/jeremie/specy-skill/src/grammars/{prd,sysreq,domain}.ebnf
 *
 * Keyword lists mirror the structural productions of each grammar.
 * Pattern order matters — more-specific tokens come before less-specific.
 */
(function (Prism) {

    var STRING = { pattern: /"(?:\\.|[^"\\])*"/, greedy: true };
    var COMMENT = /\/\/.*/;
    var REQ_ID = /\bREQ-[A-Z][A-Z0-9-]*-\d{3}\b/;

    // -------------------------------------------------------------------------
    // .prd — Product Requirement Document
    // -------------------------------------------------------------------------
    Prism.languages.prd = {
        'comment': COMMENT,
        'string': STRING,
        'date': /\b\d{4}-\d{2}-\d{2}\b/,
        'keyword': /\b(?:product|vision|scope|non-goals|problem|situation|complication|question|evidence|summary|source-reference|confidence|supports|persona|role|goals|frustrations|context|weight|job|statement|importance|satisfaction|related-to|desired-outcomes|current-satisfaction|goal|horizon|owner|metric|indicator|target|baseline|measurement|hypothesis|intervention|expected-outcome|mechanism|validation-method|status|proposes|predicts|supported-by|feature|value-proposition|priority|addresses|advances|tested-by|design-references|stories|acceptance-criteria|journey|for|trigger|outcome|steps|step|action|system-response|channel|emotional-tone|order|assumption|impact-if-wrong|validation-plan|underpins|risk|likelihood|impact|mitigation|threatens|constraint|source|constrains|open-question|deadline|blocks|resolution|release|target-date|theme|depends-on|includes|entry-criteria|exit-criteria|type|date)\b/,
        'constant': /\b(?:user-research|analytics|market-research|customer-feedback|domain-expertise|strong|moderate|weak|primary|secondary|excluded|functional|emotional|social|critical|important|nice-to-have|unserved|underserved|adequately-served|overserved|short-term|mid-term|long-term|proposed|testing|validated|invalidated|inconclusive|must|should|could|wont|accepted|in-progress|delivered|deferred|rejected|app|web|sms|email|physical|backoffice|external|confident|anxious|frustrated|delighted|neutral|unvalidated|accept|mitigate|avoid|transfer|regulatory|contractual|technical|organizational|market|open|investigating|resolved|planned|shipped|cancelled|high|medium|low)\b/,
        'boolean': /\b(?:true|false)\b/,
        'number': /-?\b\d+(?:\.\d+)?\b/,
        'operator': /->/,
        'punctuation': /[{}",]/
    };

    // -------------------------------------------------------------------------
    // .sysreq — System Requirements (EARS)
    // -------------------------------------------------------------------------
    Prism.languages.sysreq = {
        'comment': COMMENT,
        'string': STRING,
        'requirement-id': REQ_ID,
        'keyword': /\b(?:requirements|scoped-to|prd-source|priority|source|depends-on|conflicts-with|decomposed-into)\b/,
        'constant': /\b(?:ubiquitous|state-driven|event-driven|unwanted|optional|complex|must|should|could|wont)\b/,
        'type-name': /\b[A-Z][a-zA-Z0-9]*\b/,
        'number': /-?\b\d+(?:\.\d+)?\b/,
        'operator': /::|:/,
        'punctuation': /[{}\[\](),]/
    };

    // -------------------------------------------------------------------------
    // .domain — DDD metamodel
    // -------------------------------------------------------------------------
    Prism.languages.domain = {
        'comment': COMMENT,
        'string': STRING,
        'requirement-id': REQ_ID,
        'cardinality': /\b\d+\.\.(?:\d+|N)\b/,
        'context-pattern': /\b(?:OHS|CS|Conformist|ACL|SharedKernel|PublishedLanguage|Partnership|SeparateWays)\b/,
        'type': /\b(?:string|int|long|decimal|boolean|date|datetime|time|duration|uuid|list|set|map)\b/,
        'builtin': /\b(?:count|sum|now|today|size|isEmpty|isNotEmpty)\b/,
        'boolean': /\b(?:true|false)\b/,
        'keyword': /\b(?:organization|context|map|module|interface|requirements-source|satisfies|depends|on|exposes|enum|value|entity|aggregate|command|query|event|external|error|temporal|domain|application|infrastructure|service|policy|invariant|agreement|reconciliation|escalation|identity|duplicate|detection|fields|references|operations|states|invariants|root|entities|policies|machine|state|final|when|then|precondition|postcondition|rejects|resolves|from|creates|sets|emits|foreach|as|returns|reference|offset|guard|instant|schedule|triggers|trigger|effect|must|enforcement|participants|predicate|compensation|coordination|action|meta|upstream|downstream|symmetric|rejection|alert|event-sourced|choreography|orchestration|step|retry|compensate|suspend|manual)\b/,
        'expression-op': /\b(?:and|or|not|is|defined|in|if|every)\b/,
        'constraint': /\b(?:required|optional|unique|immutable|ordered|default|min|max|range|minLength|maxLength|pattern|past|future|pastOrPresent|futureOrPresent)\b/,
        'type-name': /\b[A-Z][a-zA-Z0-9]*\b/,
        'number': /-?\b\d+(?:\.\d+)?\b/,
        'operator': /::|-->|->|!=|>=|<=|[=<>+*/\-]/,
        'punctuation': /[{}()\[\],.:;]/
    };

}(Prism));
