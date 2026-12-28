-- Least-privilege login for the running application (spec §4.3). Migrations and
-- administrator scripts keep their own account; this one cannot change schema.
-- Replace the database name, host and password before running, and never commit
-- the real password.
CREATE USER 'studio_runtime'@'%' IDENTIFIED BY 'REPLACE_WITH_A_LONG_RANDOM_PASSWORD';
GRANT SELECT, INSERT, UPDATE, DELETE ON `studiocanelle`.* TO 'studio_runtime'@'%';
