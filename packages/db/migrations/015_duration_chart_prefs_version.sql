-- Existing rows have revision 1. Revision 0 represents a missing row.
ALTER TABLE duration_chart_prefs
  ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 1 AFTER merges;
