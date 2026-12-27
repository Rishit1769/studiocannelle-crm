-- Additive attachment storage lifecycle migration.
-- Existing Attachment rows default to READY so metadata created before private
-- object storage existed keeps its approved semantics. No data is dropped or
-- rewritten.

-- AlterTable
ALTER TABLE `Attachment` ADD COLUMN `storageState` ENUM('PENDING', 'READY', 'PURGE_PENDING') NOT NULL DEFAULT 'READY';

-- CreateIndex
CREATE INDEX `Attachment_storageState_idx` ON `Attachment`(`storageState`);
