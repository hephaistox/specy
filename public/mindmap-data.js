(function () {
  var accentColor = '#F65D60';
  var defaultEdgeStyle = { stroke: accentColor, strokeWidth: 2 };

  var conceptNodes = [
    {
      id: 'center',
      type: 'concept',
      position: { x: 22.01, y: 84.18 },
      style: { width: 230 },
      data: {
        title: 'Domain Concept?',
        points: [],
        variant: 'center',
      },
    },
    {
      id: 'name',
      type: 'concept',
      position: { x: -459.24, y: -150.59 },
      style: { width: 260 },
      data: {
        icon: '/assets/icons/name.svg',
        iconAlt: 'Name icon',
        title: 'Name',
        points: [
          'Use a term domain experts already say out loud.',
          'Keep it concise, evocative, and free of tech jargon that does not belong to the model.',
        ],
      },
    },
    {
      id: 'definition',
      type: 'concept',
      position: { x: -66.96, y: -302.15 },
      style: { width: 260 },
      data: {
        icon: '/assets/icons/definition.svg',
        iconAlt: 'Definition icon',
        title: 'Definition & Purpose',
        points: [
          'Explain what the concept is and why it matters from an outside perspective (user, customer, business).',
          'State impacts, objectives, and constraints succinctly.',
        ],
      },
    },
    {
      id: 'identity',
      type: 'concept',
      position: { x: 225.24, y: -280.87 },
      style: { width: 260 },
      data: {
        icon: '/assets/icons/identity.svg',
        iconAlt: 'Identity icon',
        title: 'Identity',
        points: [
          'Describe the identifier that must remain stable as the instance changes state.',
          'Call out the uniqueness strategy (domain, surrogate, or composite key) and consistency rules.',
        ],
      },
    },
    {
      id: 'key-attributes',
      type: 'concept',
      position: { x: 415.90, y: -8.15 },
      style: { width: 260 },
      data: {
        icon: '/assets/icons/key-attributes.svg',
        iconAlt: 'Key attributes icon',
        title: 'Key Attributes',
        points: [
          'List only the attributes that justify the concept\u2019s existence in the domain.',
          'Prefer attributes tied to business rules (reservation date, room, customer) over incidental UI data.',
        ],
      },
    },
    {
      id: 'behavior',
      type: 'concept',
      position: { x: 417.99, y: 258.51 },
      style: { width: 260 },
      data: {
        icon: '/assets/icons/gear.svg',
        iconAlt: 'Behavior icon',
        title: 'Behavior & Lifecycle',
        points: [
          '<b>How the concept instance gets created?</b>',
          'Document how the instance is created, which commands mutate it, and when it is considered complete.',
          'If no lifecycle exists, treat the concept as a value object instead.',
        ],
      },
    },
    {
      id: 'scenarios',
      type: 'concept',
      position: { x: 97.19, y: 340.19 },
      style: { width: 260 },
      data: {
        icon: '/assets/icons/scenarios.svg',
        iconAlt: 'Scenarios icon',
        title: 'Scenarios & Examples',
        points: [
          'Walk through real domain scenarios that exercise the concept.',
          'Call out triggers, events raised, and interactions with surrounding concepts.',
        ],
      },
    },
    {
      id: 'invariants',
      type: 'concept',
      position: { x: -176.76, y: 341.81 },
      style: { width: 260 },
      data: {
        icon: '/assets/icons/invariants.svg',
        iconAlt: 'Invariants icon',
        title: 'Invariants & Rules',
        points: [
          'List the constraints that must always hold true.',
          'For example, a reservation cannot be confirmed if the resource is already booked during that time window.',
        ],
      },
    },
    {
      id: 'relationships',
      type: 'concept',
      position: { x: -464.29, y: 92.68 },
      style: { width: 260 },
      data: {
        icon: '/assets/icons/relationships.svg',
        iconAlt: 'Relationships icon',
        title: 'Relationships',
        points: [
          'Explain how this concept interacts with the rest of the model.',
          'Note aggregations, dependencies, and whether other concepts own or reference it.',
        ],
      },
    },
  ];

  function determineCenterHandle(node) {
    var x = node.position.x, y = node.position.y;
    if (Math.abs(x) > Math.abs(y)) {
      return x >= 0 ? 'source-right' : 'source-left';
    }
    return y >= 0 ? 'source-bottom' : 'source-top';
  }

  function determineTargetHandle(node) {
    var x = node.position.x, y = node.position.y;
    if (Math.abs(x) > Math.abs(y)) {
      return x >= 0 ? 'target-left' : 'target-right';
    }
    return y >= 0 ? 'target-top' : 'target-bottom';
  }

  var conceptEdges = conceptNodes
    .filter(function (node) { return node.id !== 'center'; })
    .map(function (node) {
      return {
        id: 'edge-' + node.id,
        source: 'center',
        target: node.id,
        type: 'bezier',
        sourceHandle: determineCenterHandle(node),
        targetHandle: determineTargetHandle(node),
        markerEnd: 'url(#concept-edge-arrow)',
        style: Object.assign({}, defaultEdgeStyle),
        selected: false,
      };
    });

  var savedPositions = localStorage.getItem('mindmap-node-positions');
  if (savedPositions) {
    var positions = JSON.parse(savedPositions);
    conceptNodes = conceptNodes.map(function (node) {
      return positions[node.id]
        ? Object.assign({}, node, { position: positions[node.id] })
        : node;
    });
  }

  var savedSizes = localStorage.getItem('mindmap-node-sizes');
  if (savedSizes) {
    var sizes = JSON.parse(savedSizes);
    conceptNodes = conceptNodes.map(function (node) {
      return sizes[node.id]
        ? Object.assign({}, node, { style: Object.assign({}, node.style, sizes[node.id]) })
        : node;
    });
  }

  window.MINDMAP = {
    nodes: conceptNodes,
    edges: conceptEdges,
    accentColor: accentColor,
    fitView: true,
  };
})();
