ALTER TABLE `GeneralNote` ADD COLUMN `deletedAt` DATETIME(3) NULL, ADD COLUMN `deletedById` VARCHAR(191) NULL;
CREATE INDEX `GeneralNote_deletedAt_idx` ON `GeneralNote`(`deletedAt`);
