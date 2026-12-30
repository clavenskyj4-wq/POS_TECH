-- Keep the cash received separate from the debt settlement and any customer credit issued.
ALTER TABLE public.cash_transactions
  ADD COLUMN IF NOT EXISTS customer_debt_settlement_amount NUMERIC(12,2)
    CHECK (customer_debt_settlement_amount IS NULL OR customer_debt_settlement_amount >= 0),
  ADD COLUMN IF NOT EXISTS customer_store_credit_issued NUMERIC(12,2)
    CHECK (customer_store_credit_issued IS NULL OR customer_store_credit_issued >= 0);
