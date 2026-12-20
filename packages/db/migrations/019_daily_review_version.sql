-- Version 0 means there is no row. Existing days (even cleared ones) start at 1.
ALTER TABLE daily_reviews ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 1;
