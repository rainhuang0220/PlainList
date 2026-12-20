ALTER TABLE user_profile_traits
  ADD COLUMN manual_title VARCHAR(160) NULL,
  ADD COLUMN manual_impact_ratio DECIMAL(5,4) NULL;

-- The legacy schema did not track edit ownership. Preserve existing effective
-- values until the user explicitly chooses to follow the latest suggestions.
UPDATE user_profile_traits
SET manual_title = title, manual_impact_ratio = impact_ratio
WHERE trait_key <> 'user_portrait';
