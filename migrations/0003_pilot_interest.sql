-- Pilot interest from the pricing page gains the plan asked about. The table (0002) stays private:
-- written by one public POST, read by no route at all. A row cannot exist without consent (CHECK consent = 1).
ALTER TABLE pilot_interest ADD COLUMN plan TEXT NOT NULL DEFAULT 'team' CHECK (plan IN ('team','agency'));
