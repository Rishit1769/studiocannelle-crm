-- Additive auth migration (Phase 1 invite-only authentication).
-- Preserves migrations 1 and 2 unchanged. No data is dropped or rewritten.

-- CreateTable
CREATE TABLE `AuthRateLimit` (
    `key` VARCHAR(128) NOT NULL,
    `count` INTEGER NOT NULL DEFAULT 0,
    `windowStart` DATETIME(3) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AlterTable
ALTER TABLE `User` ADD COLUMN `passwordHash` VARCHAR(512) NULL;

-- AlterTable
ALTER TABLE `VerificationToken` ADD COLUMN `purpose` ENUM('INVITE', 'RECOVERY') NOT NULL DEFAULT 'INVITE';

-- CreateIndex
CREATE INDEX `VerificationToken_identifier_purpose_expiresAt_idx` ON `VerificationToken`(`identifier`, `purpose`, `expiresAt`);

-- CreateIndex
CREATE INDEX `VerificationToken_purpose_expiresAt_idx` ON `VerificationToken`(`purpose`, `expiresAt`);
