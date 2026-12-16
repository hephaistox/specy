(function () {
  window.STATEMACHINE = {
    title: "Order",
    accentColor: '#F65D60',
    states: [
      { id: "state-1", event: "OrderPlaced",     properties: ["orderId: #A-1042", "amount: 149.00", "currency: EUR", "customerId: C-88"], stateName: "Pending" },
      { id: "state-2", event: "PaymentReceived", properties: ["orderId: #A-1042", "amount: 149.00", "currency: EUR", "customerId: C-88", "paidAt: 2026-03-12"], stateName: "Paid" },
      { id: "state-3", event: "OrderShipped",    properties: ["orderId: #A-1042", "amount: 149.00", "currency: EUR", "customerId: C-88", "paidAt: 2026-03-12", "trackingId: TRK-9001"], stateName: "Shipped" }
    ],
    transitions: [
      { id: "t-1-2", from: "state-1", to: "state-2", command: "ProcessPayment", operation: "chargeCustomer" },
      { id: "t-2-3", from: "state-2", to: "state-3", command: "ShipOrder",      operation: "dispatchParcel" }
    ]
  };
})();
