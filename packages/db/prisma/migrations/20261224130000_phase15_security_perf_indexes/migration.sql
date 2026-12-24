-- Phase 15: hot-path indexes identified in security/quality review.
CREATE INDEX "AuditLog_tenantId_entityType_entityId_createdAt_idx" ON "AuditLog"("tenantId", "entityType", "entityId", "createdAt");
CREATE INDEX "AuditLog_tenantId_action_createdAt_idx" ON "AuditLog"("tenantId", "action", "createdAt");
CREATE INDEX "StockMovement_tenantId_referenceType_referenceId_idx" ON "StockMovement"("tenantId", "referenceType", "referenceId");
CREATE INDEX "Membership_roleId_idx" ON "Membership"("roleId");
CREATE INDEX "BillingPayment_invoiceId_idx" ON "BillingPayment"("invoiceId");
CREATE INDEX "BillingPayment_gatewayTxnId_idx" ON "BillingPayment"("gatewayTxnId");
CREATE INDEX "Notification_tenantId_entityType_entityId_idx" ON "Notification"("tenantId", "entityType", "entityId");
DROP INDEX IF EXISTS "Sale_tenantId_paymentStatus_idx";
CREATE INDEX "Sale_tenantId_paymentStatus_soldAt_idx" ON "Sale"("tenantId", "paymentStatus", "soldAt");
CREATE INDEX "Sale_tenantId_cashierMembershipId_soldAt_idx" ON "Sale"("tenantId", "cashierMembershipId", "soldAt");
