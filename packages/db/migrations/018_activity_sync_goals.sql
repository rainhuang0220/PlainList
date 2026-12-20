ALTER TABLE chatgpt_activity_connections ADD COLUMN sync_state VARCHAR(20) NULL;

CREATE TABLE IF NOT EXISTS activity_goal_snapshots (
  user_id INT UNSIGNED NOT NULL,
  goal_id BIGINT UNSIGNED NOT NULL,
  effective_week DATE NOT NULL,
  version INT UNSIGNED NOT NULL,
  title VARCHAR(160) NOT NULL,
  description TEXT NULL,
  priority_rank SMALLINT UNSIGNED NOT NULL,
  time_horizon ENUM('near_term','medium_term','long_term') NOT NULL,
  status ENUM('active','paused','achieved','archived') NOT NULL,
  domain VARCHAR(80) NULL,
  success_signals JSON NOT NULL,
  anti_goals JSON NOT NULL,
  PRIMARY KEY (user_id, goal_id, effective_week),
  CONSTRAINT fk_activity_goal_snapshots_goal FOREIGN KEY (goal_id) REFERENCES activity_goals(id) ON DELETE CASCADE,
  CONSTRAINT fk_activity_goal_snapshots_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Legacy weeks were interpreted with whatever goals existed at read time.
-- Freeze that baseline so future edits cannot reinterpret them.
INSERT IGNORE INTO activity_goal_snapshots
  (user_id, goal_id, effective_week, version, title, description, priority_rank, time_horizon, status, domain, success_signals, anti_goals)
SELECT user_id, id, '1000-01-01', version, title, description, priority_rank, time_horizon, status, domain, success_signals, anti_goals
FROM activity_goals;
