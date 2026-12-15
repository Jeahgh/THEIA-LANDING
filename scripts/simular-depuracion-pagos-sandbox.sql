-- Ejecutar solamente sobre PostgreSQL local con psql -X -v ON_ERROR_STOP=1.
BEGIN READ ONLY;

-- Los candidatos se excluyen del saldo, pero conservan referencias para Flow.
SELECT i.id, i."flowInvoiceId", i.status, i.amount, s."closedAt"
FROM "BillingInvoice" AS i
JOIN "BillingSubscription" AS s ON s.id = i."subscriptionId"
WHERE i.environment = 'sandbox' AND s.environment = 'sandbox'
  AND s."closedAt" IS NOT NULL AND s."paidUntil" IS NULL
  AND i."isObligation" = false AND i.status IN ('PENDING', 'CANCELED')
  AND i."adminAdjustmentKind" IS NULL
ORDER BY s."closedAt", i.id;

SELECT id, "flowOrder", status, amount, "expiresAt"
FROM "BillingCheckout"
WHERE environment = 'sandbox' AND status IN ('REJECTED', 'EXPIRED')
  AND "paidAt" IS NULL AND "subscriptionId" IS NULL
ORDER BY "expiresAt", id;

-- Las reservas sin respuesta que hayan caducado se concilian antes de cualquier limpieza.
SELECT id, status, "expiresAt"
FROM "BillingCheckout"
WHERE environment = 'sandbox' AND status = 'OPEN' AND "flowOrder" IS NULL
  AND "expiresAt" < CURRENT_TIMESTAMP - INTERVAL '2 minutes'
ORDER BY "expiresAt", id;

-- Comprobar que los importes confirmados y por conciliar quedan fuera de la simulación.
SELECT 'Pagos de mensualidades' AS tipo, COUNT(*) AS registros, COALESCE(SUM(amount), 0) AS clp
FROM "BillingInvoice" WHERE environment = 'sandbox' AND status = 'PAID'
UNION ALL
SELECT 'Pagos pendientes de asignación', COUNT(*), COALESCE(SUM("receivedAmount"), 0)
FROM "BillingCheckout" WHERE environment = 'sandbox' AND status = 'REVIEW';

ROLLBACK;
