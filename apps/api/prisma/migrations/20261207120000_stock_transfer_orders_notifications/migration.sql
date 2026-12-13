BEGIN;

CREATE TABLE public."StockTransferOrder" (
  id TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "sourceBranchId" TEXT NOT NULL,
  "destinationBranchId" TEXT NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "idempotencyKey" VARCHAR(128) NOT NULL,
  "requestHash" CHAR(64) NOT NULL,
  note VARCHAR(500),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StockTransferOrder_pkey" PRIMARY KEY (id),
  CONSTRAINT "StockTransferOrder_id_tenant_key" UNIQUE (id, "tenantId"),
  CONSTRAINT "StockTransferOrder_tenant_actor_idempotency_key"
    UNIQUE ("tenantId", "actorUserId", "idempotencyKey"),
  CONSTRAINT "StockTransferOrder_distinct_branches"
    CHECK ("sourceBranchId" <> "destinationBranchId"),
  CONSTRAINT "StockTransferOrder_tenant_fkey"
    FOREIGN KEY ("tenantId") REFERENCES public."Tenant"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "StockTransferOrder_sourceBranch_fkey"
    FOREIGN KEY ("sourceBranchId", "tenantId")
    REFERENCES public."Branch"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "StockTransferOrder_destinationBranch_fkey"
    FOREIGN KEY ("destinationBranchId", "tenantId")
    REFERENCES public."Branch"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "StockTransferOrder_actor_fkey"
    FOREIGN KEY ("actorUserId") REFERENCES public."User"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE
);

ALTER TABLE public."StockTransfer"
  ADD COLUMN "orderId" TEXT,
  ADD COLUMN "lineNumber" INTEGER NOT NULL DEFAULT 0;

DROP TRIGGER "StockTransfer_no_mutation" ON public."StockTransfer";

INSERT INTO public."StockTransferOrder"
  (id, "tenantId", "sourceBranchId", "destinationBranchId", "actorUserId",
   "idempotencyKey", "requestHash", note, "createdAt")
SELECT id, "tenantId", "sourceBranchId", "destinationBranchId", "actorUserId",
       "idempotencyKey", "requestHash", note, "createdAt"
FROM public."StockTransfer";

UPDATE public."StockTransfer"
SET "orderId" = id;

ALTER TABLE public."StockTransfer"
  ALTER COLUMN "orderId" SET NOT NULL,
  ADD CONSTRAINT "StockTransfer_orderId_tenant_fkey"
    FOREIGN KEY ("orderId", "tenantId")
    REFERENCES public."StockTransferOrder"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "StockTransfer_line_number_nonnegative"
    CHECK ("lineNumber" >= 0),
  ADD CONSTRAINT "StockTransfer_order_line_key"
    UNIQUE ("tenantId", "orderId", "lineNumber");

CREATE INDEX "StockTransfer_tenant_order_created_idx"
  ON public."StockTransfer" ("tenantId", "orderId", "createdAt");

CREATE INDEX "StockTransferOrder_tenant_source_created_idx"
  ON public."StockTransferOrder" ("tenantId", "sourceBranchId", "createdAt" DESC);
CREATE INDEX "StockTransferOrder_tenant_destination_created_idx"
  ON public."StockTransferOrder" ("tenantId", "destinationBranchId", "createdAt" DESC);

CREATE OR REPLACE FUNCTION public.guard_stock_transfer_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD.status <> 'IN_TRANSIT'
     OR NEW.status NOT IN ('RECEIVED', 'RECEIVED_WITH_VARIANCE', 'REJECTED')
     OR (to_jsonb(NEW) - ARRAY[
       'status', 'receivedQuantity', 'returnedQuantity',
       'resolvedByUserId', 'resolvedAt', 'resolutionNote'
     ]) <> (to_jsonb(OLD) - ARRAY[
       'status', 'receivedQuantity', 'returnedQuantity',
       'resolvedByUserId', 'resolvedAt', 'resolutionNote'
     ]) THEN
    RAISE EXCEPTION 'Stock transfers may only be resolved once from IN_TRANSIT';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "StockTransfer_no_mutation"
  BEFORE UPDATE ON public."StockTransfer"
  FOR EACH ROW EXECUTE FUNCTION public.guard_stock_transfer_transition();

CREATE FUNCTION public.reject_stock_transfer_order_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'Stock transfer orders cannot be changed or deleted';
END;
$$;
CREATE TRIGGER "StockTransferOrder_no_mutation"
  BEFORE UPDATE OR DELETE ON public."StockTransferOrder"
  FOR EACH ROW EXECUTE FUNCTION public.reject_stock_transfer_order_mutation();

CREATE TABLE public."BranchNotification" (
  id TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "transferOrderId" TEXT NOT NULL,
  type VARCHAR(32) NOT NULL,
  "readAt" TIMESTAMPTZ(6),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BranchNotification_pkey" PRIMARY KEY (id),
  CONSTRAINT "BranchNotification_type_check"
    CHECK (type IN ('TRANSFER_SENT', 'TRANSFER_RECEIVED', 'TRANSFER_REJECTED')),
  CONSTRAINT "BranchNotification_tenant_fkey"
    FOREIGN KEY ("tenantId") REFERENCES public."Tenant"(id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "BranchNotification_branch_fkey"
    FOREIGN KEY ("branchId", "tenantId")
    REFERENCES public."Branch"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "BranchNotification_user_fkey"
    FOREIGN KEY ("userId") REFERENCES public."User"(id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "BranchNotification_order_fkey"
    FOREIGN KEY ("transferOrderId", "tenantId")
    REFERENCES public."StockTransferOrder"(id, "tenantId")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "BranchNotification_user_order_type_key"
    UNIQUE ("tenantId", "userId", "transferOrderId", type)
);

CREATE INDEX "BranchNotification_user_branch_unread_created_idx"
  ON public."BranchNotification"
    ("tenantId", "branchId", "userId", "readAt", "createdAt" DESC);

REVOKE ALL ON TABLE public."StockTransferOrder" FROM PUBLIC;
REVOKE ALL ON TABLE public."BranchNotification" FROM PUBLIC;

COMMIT;
