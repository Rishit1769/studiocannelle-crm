-- Additive upload lease for durable PENDING upload recovery.
-- Existing rows keep NULL: READY rows never use a lease, and a legacy PENDING
-- row with no lease is treated as abandoned and eligible for controlled cleanup.

-- AlterTable
ALTER TABLE `Attachment` ADD COLUMN `uploadLeaseExpiresAt` DATETIME(3) NULL;
