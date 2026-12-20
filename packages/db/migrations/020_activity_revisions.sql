-- A profile can only publish against the exact source revision it analyzed.
CREATE TABLE IF NOT EXISTS user_profile_corpus (
  user_id INT UNSIGNED NOT NULL PRIMARY KEY,
  revision INT UNSIGNED NOT NULL DEFAULT 0,
  analyzed_revision INT UNSIGNED NOT NULL DEFAULT 0,
  CONSTRAINT fk_profile_corpus_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE INDEX idx_profile_trait_history ON user_profile_evidence (trait_id, review_date, id);

-- Existing portraits have no proof of which revision they used. Keep all
-- manual fields and hide unverified automatic suggestions until reanalysis.
INSERT IGNORE INTO user_profile_corpus (user_id, revision)
SELECT DISTINCT user_id, 1 FROM activity_sources;

ALTER TABLE chatgpt_activity_connections ADD COLUMN generation INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN report_sequence INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN issue_codes JSON NULL;

-- Incomplete uploads are invisible to profiles, history and summaries.
-- Preserve the original source identity across upgrades and replacements.
ALTER TABLE activity_sources ADD COLUMN last_upload_id VARCHAR(64) NULL;

CREATE TABLE IF NOT EXISTS activity_upload_batches (
  user_id INT UNSIGNED NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  upload_id VARCHAR(64) NOT NULL,
  batch_index INT UNSIGNED NOT NULL,
  payload JSON NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, idempotency_key, batch_index),
  KEY idx_activity_upload_expiry (user_id, updated_at),
  CONSTRAINT fk_activity_upload_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
