-- What kind of failure a model request ended in: SDK error class and HTTP status only (for example "OverloadedError 529",
-- "timeout"). Never the provider's message. Null for requests that got a response.
ALTER TABLE ledger ADD COLUMN error_kind TEXT;
