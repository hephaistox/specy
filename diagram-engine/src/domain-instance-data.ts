import type { DiagramFile, DiagramNode } from './types';

/** A diagram node whose position the engine computes (docs/DERIVED-DIAGRAMS.md §2). */
type LayoutNode = Omit<DiagramNode, 'position'> & { position?: DiagramNode['position'] };

/**
 * Hand-written sample of the `domain-instance` metamodel (an object diagram,
 * docs/DERIVED-DIAGRAMS.md §9), mirrored as
 * examples/diagrams/domain-instance-sample.json
 * (`node scripts/export-domain-instance.mjs` regenerates it).
 *
 * The lens: two orders of synthy's `examples/orders/orders.domain`, as its
 * README walks one of them — order #7f3d1ee2 delivered to Ava Harrison in
 * Belfast for 1 380.46 EUR, paid by PayPal — plus a second order of the same
 * customer that was cancelled when its bank transfer failed. Each order is an
 * `aggregate-boundary` holding its card and its owned lines (`lines :
 * OrderLine 1..N`); the payments reference their order from outside and share
 * its Money (`same-value`); the customer is referenced by both; the products
 * the lines name are past the lens depth, so they are ghosts; the Belfast
 * address is exploded into a `value-instance` card (`value-of`).
 *
 * Exercises: entity and value instance cards, state chips, every value kind
 * (`id str num date enum state ref owned value null`), history and check
 * rows (one `ko`), owns / references / value-of / same-value edges, ghosts,
 * two foldable boundaries with their own inner layout, `handles: 'auto'`.
 */

const MODEL_ID = 'orders.Orders.instances.two-orders';
const CLASS_MODEL_ID = 'orders.Orders';

const ORDER_1 = 'Order:7f3d1ee2-5b0c-4e8a-9f21-6d3c8a7b4e15';
const ORDER_2 = 'Order:c41b9a07-2e6d-4f31-8a5c-0b9e7d2f6a38';
const CUSTOMER = 'Customer:7a7cd291-8f4e-4a2b-b6d1-3c5e9f0a7d82';
const PAYMENT_1 = 'Payment:91e0b6f3-4d7a-4c58-a2e9-5f1b8c3d7e46';
const PAYMENT_2 = 'Payment:3d6f2c81-9a4b-4e07-b5d3-7c2e1f8a9b60';
const LINE_1 = `OrderLine:${ORDER_1}#1`;
const LINE_2 = `OrderLine:${ORDER_1}#2`;
const LINE_3 = `OrderLine:${ORDER_2}#1`;
const ADDRESS_1 = `Address:${ORDER_1}.shippingAddress`;
const PRODUCT_A = 'Product:67f14a04-3b2c-4d9e-8f1a-5c6b7d8e9f01';
const PRODUCT_B = 'Product:a2c5e8d1-7f3b-4a6c-9d2e-1b4f5c8a7e93';
const PRODUCT_C = 'Product:2b8e4f6a-1c9d-4e3b-a7f5-8d2c6b1e9a47';
const BOUNDARY_1 = `boundary:${ORDER_1}`;
const BOUNDARY_2 = `boundary:${ORDER_2}`;

const ref = (elementId: string) => ({ modelId: MODEL_ID, elementId });
const rel = (relationId: string) => ({ modelId: MODEL_ID, relationId });
const classRef = (name: string) => ({ modelId: CLASS_MODEL_ID, elementId: `orders:Orders:${name}` });

const ENTITY = { kind: 'entity', kindLabel: 'E', kindTitle: 'Entity', color: '#F65E5E' };
const VALUE = { kind: 'value', kindLabel: 'V', kindTitle: 'Value Type', color: '#8d7e63' };

export const domainInstanceSample: DiagramFile = {
  version: 1,
  model: {
    id: MODEL_ID,
    name: 'Two orders of Ava Harrison',
    metamodel: 'domain-instance',
    elements: [
      {
        id: ORDER_1,
        type: 'entity-instance',
        data: {
          of: 'Order',
          ofKind: 'entity',
          classRef: classRef('Order'),
          label: 'order #7f3d',
          identity: { name: 'id', value: '7f3d1ee2-5b0c-4e8a-9f21-6d3c8a7b4e15' },
          state: { machine: 'OrderLifecycle', field: 'status', value: 'delivered' },
          slots: [
            { name: 'status', type: 'OrderStatus', valueKind: 'state', value: 'delivered' },
            {
              name: 'totalAmount', type: 'Money', valueKind: 'value', value: '1 380.46 EUR',
              members: [
                { name: 'amount', type: 'decimal', valueKind: 'num', value: '1380.46' },
                { name: 'currency', type: 'string', valueKind: 'str', value: 'EUR' },
              ],
            },
            {
              name: 'shippingAddress', type: 'Address', valueKind: 'value', value: '56 School Lane, Belfast BT5 7PJ, GB', target: ADDRESS_1,
              members: [
                { name: 'street', type: 'string', valueKind: 'str', value: '56 School Lane' },
                { name: 'city', type: 'string', valueKind: 'str', value: 'Belfast' },
                { name: 'zipCode', type: 'string', valueKind: 'str', value: 'BT5 7PJ' },
                { name: 'country', type: 'string', valueKind: 'str', value: 'GB' },
              ],
            },
            { name: 'estimatedDelivery', type: 'date', valueKind: 'date', value: '2025-06-12' },
            { name: 'requiredDeliveryBy', type: 'date', valueKind: 'null', value: null },
            { name: 'placedAt', type: 'datetime', valueKind: 'date', value: '2025-06-07 22:56' },
            { name: 'confirmedAt', type: 'datetime', valueKind: 'date', value: '2025-06-08 03:12' },
            { name: 'shippedAt', type: 'datetime', valueKind: 'date', value: '2025-06-10 22:42' },
            { name: 'deliveredAt', type: 'datetime', valueKind: 'date', value: '2025-06-11 12:25' },
            { name: 'cancelledAt', type: 'datetime', valueKind: 'null', value: null },
            { name: 'createdAt', type: 'datetime', valueKind: 'date', value: '2025-06-07 22:56' },
            { name: 'customer', type: 'Customer', valueKind: 'ref', value: 'Ava Harrison', target: CUSTOMER },
            { name: 'lines', type: 'OrderLine', valueKind: 'owned', value: '2 lines', targets: [LINE_1, LINE_2] },
          ],
          history: [
            { from: '[*]', to: 'draft', on: 'Place a new order', at: '2025-06-07 22:56:42' },
            { from: 'draft', to: 'confirmed', on: 'Confirm an order after payment', at: '2025-06-08 03:12:14' },
            { from: 'confirmed', to: 'shipped', on: 'Ship a confirmed order', at: '2025-06-10 22:42:05' },
            { from: 'shipped', to: 'delivered', on: 'Deliver a shipped order', at: '2025-06-11 12:25:27' },
          ],
          checks: [
            { label: 'totalAmount = Σ lines.total', holds: true, detail: '1380.46 = 1097.80 + 282.66' },
            { label: 'lines is not empty', holds: true, detail: '2 lines' },
            { label: '1 ≤ totalAmount ≤ 10 000', holds: true, detail: '1380.46' },
          ],
        },
      },
      {
        id: LINE_1,
        type: 'value-instance',
        data: {
          of: 'OrderLine',
          ofKind: 'value',
          classRef: classRef('OrderLine'),
          label: 'line 1',
          slots: [
            { name: 'productId', type: 'uuid', valueKind: 'ref', value: 'Product #67f1', target: `ghost:${PRODUCT_A}` },
            { name: 'quantity', type: 'int', valueKind: 'num', value: '2' },
            {
              name: 'productPrice', type: 'Money', valueKind: 'value', value: '548.90 EUR',
              members: [
                { name: 'amount', type: 'decimal', valueKind: 'num', value: '548.90' },
                { name: 'currency', type: 'string', valueKind: 'str', value: 'EUR' },
              ],
            },
            {
              name: 'total', type: 'Money', valueKind: 'value', value: '1 097.80 EUR',
              members: [
                { name: 'amount', type: 'decimal', valueKind: 'num', value: '1097.80' },
                { name: 'currency', type: 'string', valueKind: 'str', value: 'EUR' },
              ],
            },
          ],
          checks: [
            { label: 'total = productPrice × quantity', holds: true, detail: '1097.80 = 548.90 × 2' },
            { label: 'quantity > 0', holds: true, detail: '2' },
          ],
        },
      },
      {
        id: LINE_2,
        type: 'value-instance',
        data: {
          of: 'OrderLine',
          ofKind: 'value',
          classRef: classRef('OrderLine'),
          label: 'line 2',
          slots: [
            { name: 'productId', type: 'uuid', valueKind: 'ref', value: 'Product #a2c5', target: `ghost:${PRODUCT_B}` },
            { name: 'quantity', type: 'int', valueKind: 'num', value: '1' },
            {
              name: 'productPrice', type: 'Money', valueKind: 'value', value: '282.66 EUR',
              members: [
                { name: 'amount', type: 'decimal', valueKind: 'num', value: '282.66' },
                { name: 'currency', type: 'string', valueKind: 'str', value: 'EUR' },
              ],
            },
            {
              name: 'total', type: 'Money', valueKind: 'value', value: '282.66 EUR',
              members: [
                { name: 'amount', type: 'decimal', valueKind: 'num', value: '282.66' },
                { name: 'currency', type: 'string', valueKind: 'str', value: 'EUR' },
              ],
            },
          ],
          checks: [
            { label: 'total = productPrice × quantity', holds: true, detail: '282.66 = 282.66 × 1' },
            { label: 'quantity > 0', holds: true, detail: '1' },
          ],
        },
      },
      {
        id: ADDRESS_1,
        type: 'value-instance',
        data: {
          of: 'Address',
          ofKind: 'value',
          classRef: classRef('Address'),
          label: 'shipping address',
          slots: [
            { name: 'street', type: 'string', valueKind: 'str', value: '56 School Lane' },
            { name: 'city', type: 'string', valueKind: 'str', value: 'Belfast' },
            { name: 'zipCode', type: 'string', valueKind: 'str', value: 'BT5 7PJ' },
            { name: 'country', type: 'string', valueKind: 'str', value: 'GB' },
          ],
        },
      },
      {
        id: ORDER_2,
        type: 'entity-instance',
        data: {
          of: 'Order',
          ofKind: 'entity',
          classRef: classRef('Order'),
          label: 'order #c41b',
          identity: { name: 'id', value: 'c41b9a07-2e6d-4f31-8a5c-0b9e7d2f6a38' },
          state: { machine: 'OrderLifecycle', field: 'status', value: 'cancelled' },
          slots: [
            { name: 'status', type: 'OrderStatus', valueKind: 'state', value: 'cancelled' },
            {
              name: 'totalAmount', type: 'Money', valueKind: 'value', value: '449.97 EUR',
              members: [
                { name: 'amount', type: 'decimal', valueKind: 'num', value: '449.97' },
                { name: 'currency', type: 'string', valueKind: 'str', value: 'EUR' },
              ],
            },
            {
              name: 'shippingAddress', type: 'Address', valueKind: 'value', value: '111 West Street, London SW11 6PF, GB',
              members: [
                { name: 'street', type: 'string', valueKind: 'str', value: '111 West Street' },
                { name: 'city', type: 'string', valueKind: 'str', value: 'London' },
                { name: 'zipCode', type: 'string', valueKind: 'str', value: 'SW11 6PF' },
                { name: 'country', type: 'string', valueKind: 'str', value: 'GB' },
              ],
            },
            { name: 'estimatedDelivery', type: 'date', valueKind: 'date', value: '2025-07-06' },
            { name: 'requiredDeliveryBy', type: 'date', valueKind: 'date', value: '2025-07-10' },
            { name: 'placedAt', type: 'datetime', valueKind: 'date', value: '2025-07-02 09:14' },
            { name: 'confirmedAt', type: 'datetime', valueKind: 'null', value: null },
            { name: 'shippedAt', type: 'datetime', valueKind: 'null', value: null },
            { name: 'deliveredAt', type: 'datetime', valueKind: 'null', value: null },
            { name: 'cancelledAt', type: 'datetime', valueKind: 'date', value: '2025-07-02 09:21' },
            { name: 'createdAt', type: 'datetime', valueKind: 'date', value: '2025-07-02 09:14' },
            { name: 'customer', type: 'Customer', valueKind: 'ref', value: 'Ava Harrison', target: CUSTOMER },
            { name: 'lines', type: 'OrderLine', valueKind: 'owned', value: '1 line', targets: [LINE_3] },
          ],
          history: [
            { from: '[*]', to: 'draft', on: 'Place a new order', at: '2025-07-02 09:14:08' },
            { from: 'draft', to: 'cancelled', on: 'Cancel an order on payment failure', at: '2025-07-02 09:21:40' },
          ],
          checks: [
            { label: 'totalAmount = Σ lines.total', holds: true, detail: '449.97 = 449.97' },
            { label: 'lines is not empty', holds: true, detail: '1 line' },
            { label: 'estimatedDelivery > today', holds: false, detail: 'alert · 2025-07-06 has passed' },
          ],
        },
      },
      {
        id: LINE_3,
        type: 'value-instance',
        data: {
          of: 'OrderLine',
          ofKind: 'value',
          classRef: classRef('OrderLine'),
          label: 'line 1',
          slots: [
            { name: 'productId', type: 'uuid', valueKind: 'ref', value: 'Product #2b8e', target: `ghost:${PRODUCT_C}` },
            { name: 'quantity', type: 'int', valueKind: 'num', value: '3' },
            {
              name: 'productPrice', type: 'Money', valueKind: 'value', value: '149.99 EUR',
              members: [
                { name: 'amount', type: 'decimal', valueKind: 'num', value: '149.99' },
                { name: 'currency', type: 'string', valueKind: 'str', value: 'EUR' },
              ],
            },
            {
              name: 'total', type: 'Money', valueKind: 'value', value: '449.97 EUR',
              members: [
                { name: 'amount', type: 'decimal', valueKind: 'num', value: '449.97' },
                { name: 'currency', type: 'string', valueKind: 'str', value: 'EUR' },
              ],
            },
          ],
          checks: [
            { label: 'total = productPrice × quantity', holds: true, detail: '449.97 = 149.99 × 3' },
            { label: 'quantity > 0', holds: true, detail: '3' },
          ],
        },
      },
      {
        id: CUSTOMER,
        type: 'entity-instance',
        data: {
          of: 'Customer',
          ofKind: 'entity',
          classRef: classRef('Customer'),
          label: 'Ava Harrison',
          identity: { name: 'id', value: '7a7cd291-8f4e-4a2b-b6d1-3c5e9f0a7d82' },
          slots: [
            { name: 'name', type: 'string', valueKind: 'str', value: 'Ava Harrison' },
            {
              name: 'email', type: 'EmailAddress', valueKind: 'value', value: 'ava.harrison712@example.net',
              members: [{ name: 'value', type: 'string', valueKind: 'str', value: 'ava.harrison712@example.net' }],
            },
            { name: 'status', type: 'CustomerStatus', valueKind: 'enum', value: 'active' },
            { name: 'birthDate', type: 'date', valueKind: 'null', value: null },
            {
              name: 'shippingAddress', type: 'Address', valueKind: 'value', value: '111 West Street, London SW11 6PF, GB',
              members: [
                { name: 'street', type: 'string', valueKind: 'str', value: '111 West Street' },
                { name: 'city', type: 'string', valueKind: 'str', value: 'London' },
                { name: 'zipCode', type: 'string', valueKind: 'str', value: 'SW11 6PF' },
                { name: 'country', type: 'string', valueKind: 'str', value: 'GB' },
              ],
            },
            { name: 'createdAt', type: 'datetime', valueKind: 'date', value: '2025-05-08 07:02' },
          ],
        },
      },
      {
        id: PAYMENT_1,
        type: 'entity-instance',
        data: {
          of: 'Payment',
          ofKind: 'entity',
          classRef: classRef('Payment'),
          label: 'payment #91e0',
          identity: { name: 'id', value: '91e0b6f3-4d7a-4c58-a2e9-5f1b8c3d7e46' },
          state: { machine: 'PaymentLifecycle', field: 'status', value: 'captured' },
          slots: [
            {
              name: 'amount', type: 'Money', valueKind: 'value', value: '1 380.46 EUR',
              members: [
                { name: 'amount', type: 'decimal', valueKind: 'num', value: '1380.46' },
                { name: 'currency', type: 'string', valueKind: 'str', value: 'EUR' },
              ],
            },
            { name: 'method', type: 'PaymentMethod', valueKind: 'enum', value: 'paypal' },
            { name: 'status', type: 'PaymentStatus', valueKind: 'state', value: 'captured' },
            { name: 'processedAt', type: 'datetime', valueKind: 'date', value: '2025-06-08 03:04' },
            { name: 'failureReason', type: 'string', valueKind: 'null', value: null },
            { name: 'createdAt', type: 'datetime', valueKind: 'date', value: '2025-06-08 03:04' },
            { name: 'order', type: 'Order', valueKind: 'ref', value: 'order #7f3d', target: ORDER_1 },
          ],
          history: [
            { from: '[*]', to: 'pending', on: 'Process payment for an order', at: '2025-06-08 03:04:25' },
            { from: 'pending', to: 'captured', on: 'Process payment for an order', at: '2025-06-08 03:04:25' },
          ],
          checks: [{ label: 'amount = order.totalAmount', holds: true, detail: '1380.46 = 1380.46' }],
        },
      },
      {
        id: PAYMENT_2,
        type: 'entity-instance',
        data: {
          of: 'Payment',
          ofKind: 'entity',
          classRef: classRef('Payment'),
          label: 'payment #3d6f',
          identity: { name: 'id', value: '3d6f2c81-9a4b-4e07-b5d3-7c2e1f8a9b60' },
          state: { machine: 'PaymentLifecycle', field: 'status', value: 'failed' },
          slots: [
            {
              name: 'amount', type: 'Money', valueKind: 'value', value: '449.97 EUR',
              members: [
                { name: 'amount', type: 'decimal', valueKind: 'num', value: '449.97' },
                { name: 'currency', type: 'string', valueKind: 'str', value: 'EUR' },
              ],
            },
            { name: 'method', type: 'PaymentMethod', valueKind: 'enum', value: 'bankTransfer' },
            { name: 'status', type: 'PaymentStatus', valueKind: 'state', value: 'failed' },
            { name: 'processedAt', type: 'datetime', valueKind: 'null', value: null },
            { name: 'failureReason', type: 'string', valueKind: 'str', value: 'Insufficient funds' },
            { name: 'createdAt', type: 'datetime', valueKind: 'date', value: '2025-07-02 09:20' },
            { name: 'order', type: 'Order', valueKind: 'ref', value: 'order #c41b', target: ORDER_2 },
          ],
          history: [
            { from: '[*]', to: 'pending', on: 'Process payment for an order', at: '2025-07-02 09:20:55' },
            { from: 'pending', to: 'failed', on: 'Handle payment failure', at: '2025-07-02 09:21:12' },
          ],
          checks: [
            { label: 'amount = order.totalAmount', holds: true, detail: '449.97 = 449.97' },
            { label: 'bankTransfer ⇒ order.totalAmount ≥ 50', holds: true, detail: '449.97 ≥ 50' },
          ],
        },
      },
    ],
    relations: [
      { id: 'r0', type: 'owns', sourceElementId: ORDER_1, targetElementId: LINE_1, data: { label: 'lines[1]' } },
      { id: 'r1', type: 'owns', sourceElementId: ORDER_1, targetElementId: LINE_2, data: { label: 'lines[2]' } },
      { id: 'r2', type: 'owns', sourceElementId: ORDER_2, targetElementId: LINE_3, data: { label: 'lines[1]' } },
      { id: 'r3', type: 'references', sourceElementId: ORDER_1, targetElementId: CUSTOMER, data: { label: 'customer' } },
      { id: 'r4', type: 'references', sourceElementId: ORDER_2, targetElementId: CUSTOMER, data: { label: 'customer' } },
      { id: 'r5', type: 'references', sourceElementId: PAYMENT_1, targetElementId: ORDER_1, data: { label: 'order' } },
      { id: 'r6', type: 'references', sourceElementId: PAYMENT_2, targetElementId: ORDER_2, data: { label: 'order' } },
      { id: 'r7', type: 'references', sourceElementId: LINE_1, targetElementId: PRODUCT_A, data: { label: 'productId' } },
      { id: 'r8', type: 'references', sourceElementId: LINE_2, targetElementId: PRODUCT_B, data: { label: 'productId' } },
      { id: 'r9', type: 'references', sourceElementId: LINE_3, targetElementId: PRODUCT_C, data: { label: 'productId' } },
      { id: 'r10', type: 'value-of', sourceElementId: ORDER_1, targetElementId: ADDRESS_1, data: { label: 'shippingAddress' } },
      { id: 'r11', type: 'same-value', sourceElementId: PAYMENT_1, targetElementId: ORDER_1, data: { label: 'amount = totalAmount' } },
      { id: 'r12', type: 'same-value', sourceElementId: PAYMENT_2, targetElementId: ORDER_2, data: { label: 'amount = totalAmount' } },
    ],
  },
  diagram: {
    id: `${MODEL_ID}#objects`,
    name: 'Two orders of Ava Harrison',
    // Top-down so the payments read first, the orders next and what they
    // point at (customer, address, products) last; sides picked from the
    // geometry so the parts below an order never hide an edge.
    layout: { engine: 'dagre', rankdir: 'TB', nodesep: 60, ranksep: 110, groupHeader: 44, groupPadding: 14, handles: 'auto' },
    nodes: ([
      {
        id: BOUNDARY_1,
        type: 'aggregate-boundary',
        data: {
          modelRef: ref(ORDER_1),
          name: 'order #7f3d',
          subtitle: 'Order',
          kind: 'entity',
          kindLabel: 'Boundary',
          level: 3,
          // The order above its two lines (a tree); its outside edges leave from
          // the bottom through the gap between them.
          layout: { rankdir: 'TB', nodesep: 60, ranksep: 70 },
        },
      },
      {
        id: ORDER_1,
        type: 'instance-card',
        parentId: BOUNDARY_1,
        extent: 'parent',
        data: {
          modelRef: ref(ORDER_1),
          classRef: classRef('Order'),
          name: 'order #7f3d',
          of: 'Order',
          ...ENTITY,
          state: 'delivered',
          description: 'A customer order — delivered to Belfast on 11 June 2025.',
          compartments: [
            {
              rows: [
                { left: 'id', right: '7f3d1ee2-…', cls: 'id', val: 'id', title: 'id = 7f3d1ee2-5b0c-4e8a-9f21-6d3c8a7b4e15' },
                { left: 'status', right: 'delivered', val: 'state', title: 'status = delivered (OrderLifecycle)' },
                { left: 'totalAmount', right: '1 380.46 EUR', val: 'value', title: 'Money · amount = 1380.46 · currency = EUR' },
                { left: 'shippingAddress', right: '56 School Lane, Belfast BT5 7PJ, GB', val: 'value', title: 'Address · street = 56 School Lane · city = Belfast · zipCode = BT5 7PJ · country = GB' },
                { left: 'estimatedDelivery', right: '2025-06-12', val: 'date' },
                { left: 'requiredDeliveryBy', right: '—', val: 'null', title: 'requiredDeliveryBy is not set' },
                { left: 'placedAt', right: '2025-06-07 22:56', val: 'date', title: 'placedAt = 2025-06-07 22:56:42' },
                { left: 'confirmedAt', right: '2025-06-08 03:12', val: 'date', title: 'confirmedAt = 2025-06-08 03:12:14' },
                { left: 'shippedAt', right: '2025-06-10 22:42', val: 'date', title: 'shippedAt = 2025-06-10 22:42:05' },
                { left: 'deliveredAt', right: '2025-06-11 12:25', val: 'date', title: 'deliveredAt = 2025-06-11 12:25:27' },
                { left: 'cancelledAt', right: '—', val: 'null', title: 'cancelledAt is not set' },
                { left: 'createdAt', right: '2025-06-07 22:56', val: 'date', title: 'createdAt = 2025-06-07 22:56:42' },
                { left: 'customer', right: 'Ava Harrison', val: 'ref', target: CUSTOMER, title: 'customer → Customer 7a7cd291-…' },
                { left: 'lines', right: '2 lines', val: 'owned', title: 'lines → 2 OrderLine, drawn inside the boundary' },
              ],
            },
            {
              rows: [
                { left: '[*] → draft', right: '2025-06-07 22:56', cls: 'hist', title: 'Place a new order' },
                { left: 'draft → confirmed', right: '2025-06-08 03:12', cls: 'hist', title: 'Confirm an order after payment' },
                { left: 'confirmed → shipped', right: '2025-06-10 22:42', cls: 'hist', title: 'Ship a confirmed order' },
                { left: 'shipped → delivered', right: '2025-06-11 12:25', cls: 'hist', title: 'Deliver a shipped order' },
              ],
            },
            {
              rows: [
                { left: '{ totalAmount = Σ lines.total }', cls: 'inv', val: 'ok', title: '1380.46 = 1097.80 + 282.66' },
                { left: '{ lines is not empty }', cls: 'inv', val: 'ok', title: '2 lines' },
                { left: '{ 1 ≤ totalAmount ≤ 10 000 }', cls: 'inv', val: 'ok', title: '1380.46' },
              ],
            },
          ],
        },
      },
      {
        id: LINE_1,
        type: 'instance-card',
        parentId: BOUNDARY_1,
        extent: 'parent',
        data: {
          modelRef: ref(LINE_1),
          classRef: classRef('OrderLine'),
          name: 'line 1',
          of: 'OrderLine',
          ...VALUE,
          description: 'First line of order #7f3d.',
          compartments: [
            {
              rows: [
                { left: 'productId', right: 'Product #67f1', val: 'ref', target: `ghost:${PRODUCT_A}`, title: 'productId → Product 67f14a04-…' },
                { left: 'quantity', right: '2', val: 'num' },
                { left: 'productPrice', right: '548.90 EUR', val: 'value', title: 'Money · amount = 548.90 · currency = EUR' },
                { left: 'total', right: '1 097.80 EUR', val: 'value', title: 'Money · amount = 1097.80 · currency = EUR' },
              ],
            },
            {
              rows: [
                { left: '{ total = productPrice × quantity }', cls: 'inv', val: 'ok', title: '1097.80 = 548.90 × 2' },
                { left: '{ quantity > 0 }', cls: 'inv', val: 'ok', title: '2' },
              ],
            },
          ],
        },
      },
      {
        id: LINE_2,
        type: 'instance-card',
        parentId: BOUNDARY_1,
        extent: 'parent',
        data: {
          modelRef: ref(LINE_2),
          classRef: classRef('OrderLine'),
          name: 'line 2',
          of: 'OrderLine',
          ...VALUE,
          description: 'Second line of order #7f3d.',
          compartments: [
            {
              rows: [
                { left: 'productId', right: 'Product #a2c5', val: 'ref', target: `ghost:${PRODUCT_B}`, title: 'productId → Product a2c5e8d1-…' },
                { left: 'quantity', right: '1', val: 'num' },
                { left: 'productPrice', right: '282.66 EUR', val: 'value', title: 'Money · amount = 282.66 · currency = EUR' },
                { left: 'total', right: '282.66 EUR', val: 'value', title: 'Money · amount = 282.66 · currency = EUR' },
              ],
            },
            {
              rows: [
                { left: '{ total = productPrice × quantity }', cls: 'inv', val: 'ok', title: '282.66 = 282.66 × 1' },
                { left: '{ quantity > 0 }', cls: 'inv', val: 'ok', title: '1' },
              ],
            },
          ],
        },
      },
      {
        id: BOUNDARY_2,
        type: 'aggregate-boundary',
        data: {
          modelRef: ref(ORDER_2),
          name: 'order #c41b',
          subtitle: 'Order',
          kind: 'entity',
          kindLabel: 'Boundary',
          level: 3,
          // A single line beside its order, so the order's bottom stays free.
          layout: { rankdir: 'LR', ranksep: 60 },
        },
      },
      {
        id: ORDER_2,
        type: 'instance-card',
        parentId: BOUNDARY_2,
        extent: 'parent',
        data: {
          modelRef: ref(ORDER_2),
          classRef: classRef('Order'),
          name: 'order #c41b',
          of: 'Order',
          ...ENTITY,
          state: 'cancelled',
          description: 'A customer order — cancelled on 2 July 2025 when its payment failed.',
          compartments: [
            {
              rows: [
                { left: 'id', right: 'c41b9a07-…', cls: 'id', val: 'id', title: 'id = c41b9a07-2e6d-4f31-8a5c-0b9e7d2f6a38' },
                { left: 'status', right: 'cancelled', val: 'state', title: 'status = cancelled (OrderLifecycle)' },
                { left: 'totalAmount', right: '449.97 EUR', val: 'value', title: 'Money · amount = 449.97 · currency = EUR' },
                { left: 'shippingAddress', right: '111 West Street, London SW11 6PF, GB', val: 'value', title: 'Address · street = 111 West Street · city = London · zipCode = SW11 6PF · country = GB' },
                { left: 'estimatedDelivery', right: '2025-07-06', val: 'date' },
                { left: 'requiredDeliveryBy', right: '2025-07-10', val: 'date' },
                { left: 'placedAt', right: '2025-07-02 09:14', val: 'date', title: 'placedAt = 2025-07-02 09:14:08' },
                { left: 'confirmedAt', right: '—', val: 'null', title: 'confirmedAt is not set' },
                { left: 'shippedAt', right: '—', val: 'null', title: 'shippedAt is not set' },
                { left: 'deliveredAt', right: '—', val: 'null', title: 'deliveredAt is not set' },
                { left: 'cancelledAt', right: '2025-07-02 09:21', val: 'date', title: 'cancelledAt = 2025-07-02 09:21:40' },
                { left: 'createdAt', right: '2025-07-02 09:14', val: 'date', title: 'createdAt = 2025-07-02 09:14:08' },
                { left: 'customer', right: 'Ava Harrison', val: 'ref', target: CUSTOMER, title: 'customer → Customer 7a7cd291-…' },
                { left: 'lines', right: '1 line', val: 'owned', title: 'lines → 1 OrderLine, drawn inside the boundary' },
              ],
            },
            {
              rows: [
                { left: '[*] → draft', right: '2025-07-02 09:14', cls: 'hist', title: 'Place a new order' },
                { left: 'draft → cancelled', right: '2025-07-02 09:21', cls: 'hist', title: 'Cancel an order on payment failure' },
              ],
            },
            {
              rows: [
                { left: '{ totalAmount = Σ lines.total }', cls: 'inv', val: 'ok', title: '449.97 = 449.97' },
                { left: '{ lines is not empty }', cls: 'inv', val: 'ok', title: '1 line' },
                { left: '{ estimatedDelivery > today }', cls: 'inv', val: 'ko', title: 'alert · 2025-07-06 has passed' },
              ],
            },
          ],
        },
      },
      {
        id: LINE_3,
        type: 'instance-card',
        parentId: BOUNDARY_2,
        extent: 'parent',
        data: {
          modelRef: ref(LINE_3),
          classRef: classRef('OrderLine'),
          name: 'line 1',
          of: 'OrderLine',
          ...VALUE,
          description: 'The only line of order #c41b.',
          compartments: [
            {
              rows: [
                { left: 'productId', right: 'Product #2b8e', val: 'ref', target: `ghost:${PRODUCT_C}`, title: 'productId → Product 2b8e4f6a-…' },
                { left: 'quantity', right: '3', val: 'num' },
                { left: 'productPrice', right: '149.99 EUR', val: 'value', title: 'Money · amount = 149.99 · currency = EUR' },
                { left: 'total', right: '449.97 EUR', val: 'value', title: 'Money · amount = 449.97 · currency = EUR' },
              ],
            },
            {
              rows: [
                { left: '{ total = productPrice × quantity }', cls: 'inv', val: 'ok', title: '449.97 = 149.99 × 3' },
                { left: '{ quantity > 0 }', cls: 'inv', val: 'ok', title: '3' },
              ],
            },
          ],
        },
      },
      {
        id: PAYMENT_1,
        type: 'instance-card',
        data: {
          modelRef: ref(PAYMENT_1),
          classRef: classRef('Payment'),
          name: 'payment #91e0',
          of: 'Payment',
          ...ENTITY,
          state: 'captured',
          description: 'The PayPal payment of order #7f3d, captured eight minutes before the order was confirmed.',
          compartments: [
            {
              rows: [
                { left: 'id', right: '91e0b6f3-…', cls: 'id', val: 'id', title: 'id = 91e0b6f3-4d7a-4c58-a2e9-5f1b8c3d7e46' },
                { left: 'amount', right: '1 380.46 EUR', val: 'value', title: 'Money · amount = 1380.46 · currency = EUR' },
                { left: 'method', right: 'paypal', val: 'enum' },
                { left: 'status', right: 'captured', val: 'state', title: 'status = captured (PaymentLifecycle)' },
                { left: 'processedAt', right: '2025-06-08 03:04', val: 'date', title: 'processedAt = 2025-06-08 03:04:25' },
                { left: 'failureReason', right: '—', val: 'null', title: 'failureReason is not set' },
                { left: 'createdAt', right: '2025-06-08 03:04', val: 'date', title: 'createdAt = 2025-06-08 03:04:25' },
                { left: 'order', right: 'order #7f3d', val: 'ref', target: ORDER_1, title: 'order → Order 7f3d1ee2-…' },
              ],
            },
            {
              rows: [
                { left: '[*] → pending', right: '2025-06-08 03:04', cls: 'hist', title: 'Process payment for an order' },
                { left: 'pending → captured', right: '2025-06-08 03:04', cls: 'hist', title: 'Process payment for an order' },
              ],
            },
            {
              rows: [{ left: '{ amount = order.totalAmount }', cls: 'inv', val: 'ok', title: '1380.46 = 1380.46' }],
            },
          ],
        },
      },
      {
        id: PAYMENT_2,
        type: 'instance-card',
        data: {
          modelRef: ref(PAYMENT_2),
          classRef: classRef('Payment'),
          name: 'payment #3d6f',
          of: 'Payment',
          ...ENTITY,
          state: 'failed',
          description: 'The bank transfer of order #c41b, refused for insufficient funds — which cancelled the order.',
          compartments: [
            {
              rows: [
                { left: 'id', right: '3d6f2c81-…', cls: 'id', val: 'id', title: 'id = 3d6f2c81-9a4b-4e07-b5d3-7c2e1f8a9b60' },
                { left: 'amount', right: '449.97 EUR', val: 'value', title: 'Money · amount = 449.97 · currency = EUR' },
                { left: 'method', right: 'bankTransfer', val: 'enum' },
                { left: 'status', right: 'failed', val: 'state', title: 'status = failed (PaymentLifecycle)' },
                { left: 'processedAt', right: '—', val: 'null', title: 'processedAt is not set' },
                { left: 'failureReason', right: 'Insufficient funds', val: 'str' },
                { left: 'createdAt', right: '2025-07-02 09:20', val: 'date', title: 'createdAt = 2025-07-02 09:20:55' },
                { left: 'order', right: 'order #c41b', val: 'ref', target: ORDER_2, title: 'order → Order c41b9a07-…' },
              ],
            },
            {
              rows: [
                { left: '[*] → pending', right: '2025-07-02 09:20', cls: 'hist', title: 'Process payment for an order' },
                { left: 'pending → failed', right: '2025-07-02 09:21', cls: 'hist', title: 'Handle payment failure' },
              ],
            },
            {
              rows: [
                { left: '{ amount = order.totalAmount }', cls: 'inv', val: 'ok', title: '449.97 = 449.97' },
                { left: '{ bankTransfer ⇒ order.totalAmount ≥ 50 }', cls: 'inv', val: 'ok', title: '449.97 ≥ 50' },
              ],
            },
          ],
        },
      },
      {
        id: CUSTOMER,
        type: 'instance-card',
        data: {
          modelRef: ref(CUSTOMER),
          classRef: classRef('Customer'),
          name: 'Ava Harrison',
          of: 'Customer',
          ...ENTITY,
          description: 'A customer who places orders — active since May 2025.',
          compartments: [
            {
              rows: [
                { left: 'id', right: '7a7cd291-…', cls: 'id', val: 'id', title: 'id = 7a7cd291-8f4e-4a2b-b6d1-3c5e9f0a7d82' },
                { left: 'name', right: 'Ava Harrison', val: 'str' },
                { left: 'email', right: 'ava.harrison712@example.net', val: 'value', title: 'EmailAddress · value = ava.harrison712@example.net' },
                { left: 'status', right: 'active', val: 'enum' },
                { left: 'birthDate', right: '—', val: 'null', title: 'birthDate is not set' },
                { left: 'shippingAddress', right: '111 West Street, London SW11 6PF, GB', val: 'value', title: 'Address · street = 111 West Street · city = London · zipCode = SW11 6PF · country = GB' },
                { left: 'createdAt', right: '2025-05-08 07:02', val: 'date', title: 'createdAt = 2025-05-08 07:02:13' },
              ],
            },
          ],
        },
      },
      {
        id: ADDRESS_1,
        type: 'instance-card',
        data: {
          modelRef: ref(ADDRESS_1),
          classRef: classRef('Address'),
          name: 'shipping address',
          of: 'Address',
          ...VALUE,
          description: 'Where order #7f3d was shipped — the shippingAddress value of the order, exploded.',
          compartments: [
            {
              rows: [
                { left: 'street', right: '56 School Lane', val: 'str' },
                { left: 'city', right: 'Belfast', val: 'str' },
                { left: 'zipCode', right: 'BT5 7PJ', val: 'str' },
                { left: 'country', right: 'GB', val: 'str' },
              ],
            },
          ],
        },
      },
      {
        id: `ghost:${PRODUCT_A}`,
        type: 'ghost-card',
        data: { modelRef: ref(PRODUCT_A), name: 'Product #67f1', ...ENTITY, module: 'Product' },
      },
      {
        id: `ghost:${PRODUCT_B}`,
        type: 'ghost-card',
        data: { modelRef: ref(PRODUCT_B), name: 'Product #a2c5', ...ENTITY, module: 'Product' },
      },
      {
        id: `ghost:${PRODUCT_C}`,
        type: 'ghost-card',
        data: { modelRef: ref(PRODUCT_C), name: 'Product #2b8e', ...ENTITY, module: 'Product' },
      },
    ] as LayoutNode[]) as DiagramNode[],
    edges: [
      { id: 'e0', source: ORDER_1, target: LINE_1, type: 'instance-link', data: { modelRef: rel('r0'), label: 'lines[1]', rel: 'owns' } },
      { id: 'e1', source: ORDER_1, target: LINE_2, type: 'instance-link', data: { modelRef: rel('r1'), label: 'lines[2]', rel: 'owns' } },
      { id: 'e2', source: ORDER_2, target: LINE_3, type: 'instance-link', data: { modelRef: rel('r2'), label: 'lines[1]', rel: 'owns' } },
      { id: 'e3', source: ORDER_1, target: CUSTOMER, type: 'instance-link', data: { modelRef: rel('r3'), label: 'customer', rel: 'references' } },
      { id: 'e4', source: ORDER_2, target: CUSTOMER, type: 'instance-link', data: { modelRef: rel('r4'), label: 'customer', rel: 'references' } },
      { id: 'e5', source: PAYMENT_1, target: ORDER_1, type: 'instance-link', data: { modelRef: rel('r5'), label: 'order', rel: 'references' } },
      { id: 'e6', source: PAYMENT_2, target: ORDER_2, type: 'instance-link', data: { modelRef: rel('r6'), label: 'order', rel: 'references' } },
      { id: 'e7', source: LINE_1, target: `ghost:${PRODUCT_A}`, type: 'instance-link', data: { modelRef: rel('r7'), label: 'productId', rel: 'references' } },
      { id: 'e8', source: LINE_2, target: `ghost:${PRODUCT_B}`, type: 'instance-link', data: { modelRef: rel('r8'), label: 'productId', rel: 'references' } },
      { id: 'e9', source: LINE_3, target: `ghost:${PRODUCT_C}`, type: 'instance-link', data: { modelRef: rel('r9'), label: 'productId', rel: 'references' } },
      { id: 'e10', source: ORDER_1, target: ADDRESS_1, type: 'instance-link', data: { modelRef: rel('r10'), label: 'shippingAddress', rel: 'value-of' } },
      { id: 'e11', source: PAYMENT_1, target: ORDER_1, type: 'instance-link', data: { modelRef: rel('r11'), label: 'same Money', rel: 'same-value' } },
      { id: 'e12', source: PAYMENT_2, target: ORDER_2, type: 'instance-link', data: { modelRef: rel('r12'), label: 'same Money', rel: 'same-value' } },
    ],
  },
};
