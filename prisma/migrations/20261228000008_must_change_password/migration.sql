-- Accounts still on a default or temporary password must change it before use.
-- 20261228000006_forced_password_change adds the same column, so add it only
-- if a database does not have it yet.
SET @add_column := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'User' AND COLUMN_NAME = 'mustChangePassword') = 0,
  'ALTER TABLE `User` ADD COLUMN `mustChangePassword` BOOLEAN NOT NULL DEFAULT false',
  'SELECT 1'
);
PREPARE add_column_statement FROM @add_column;
EXECUTE add_column_statement;
DEALLOCATE PREPARE add_column_statement;
