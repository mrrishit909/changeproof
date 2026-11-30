-- How long each model request took, in milliseconds. Null for rows that never reached the provider.
ALTER TABLE ledger ADD COLUMN latency_ms INTEGER;
