-- Temporary-credential flag: when true the account must set a new password
-- after signing in before any workspace page or API is available.
ALTER TABLE `User` ADD COLUMN `mustChangePassword` BOOLEAN NOT NULL DEFAULT false;
