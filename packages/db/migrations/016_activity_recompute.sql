CREATE TABLE IF NOT EXISTS activity_source_dates (
  user_id INT UNSIGNED NOT NULL,
  source_id BIGINT UNSIGNED NOT NULL,
  date_key DATE NOT NULL,
  PRIMARY KEY (user_id, date_key, source_id),
  KEY idx_activity_dates_source (source_id, date_key),
  CONSTRAINT fk_activity_dates_source FOREIGN KEY (source_id) REFERENCES activity_sources(id) ON DELETE CASCADE,
  CONSTRAINT fk_activity_dates_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS activity_recompute_queue (
  user_id INT UNSIGNED NOT NULL,
  date_key DATE NOT NULL,
  revision CHAR(36) CHARACTER SET ascii NOT NULL,
  needs_journal BOOLEAN NOT NULL,
  needs_digest BOOLEAN NOT NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, date_key),
  KEY idx_recompute_due (updated_at, user_id),
  CONSTRAINT fk_recompute_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO activity_source_dates (user_id, source_id, date_key)
SELECT DISTINCT f.user_id, f.source_id, f.date_key
FROM activity_facts f JOIN activity_sources s ON s.id = f.source_id AND s.user_id = f.user_id
WHERE s.status = 'active';

-- Record legacy semantic dates beyond the compact localFacts list. No transcript is copied.
INSERT IGNORE INTO activity_source_dates (user_id, source_id, date_key)
SELECT s.user_id, s.id, j.fact_date
FROM activity_sources s
JOIN JSON_TABLE(COALESCE(s.compact_payload, JSON_OBJECT()), '$.dailySemanticFacts[*]'
     COLUMNS (fact_date DATE PATH '$.dateKey' NULL ON ERROR)) j ON TRUE
WHERE s.status = 'active' AND s.source_type = 'chatgpt-local-sync' AND j.fact_date IS NOT NULL;

-- Recover missing dates after old clients acknowledged a source before reconciling it.
INSERT IGNORE INTO activity_recompute_queue (user_id, date_key, revision, needs_journal, needs_digest)
SELECT d.user_id, d.date_key, UUID(), TRUE, TRUE
FROM activity_source_dates d
JOIN activity_sources s ON d.source_id = s.id AND s.user_id = d.user_id
LEFT JOIN chatgpt_daily_journals j ON j.user_id = d.user_id AND j.journal_date = d.date_key
     AND j.source_type = 'chatgpt-local-sync'
WHERE s.source_type = 'chatgpt-local-sync' AND d.date_key >= '2026-08-01'
  AND (j.id IS NULL OR j.status IN ('failed','dirty'));

ALTER TABLE chatgpt_daily_journals ADD COLUMN composition_mode VARCHAR(32) NULL;
ALTER TABLE activity_sources ADD COLUMN excluded_dates JSON NULL;
