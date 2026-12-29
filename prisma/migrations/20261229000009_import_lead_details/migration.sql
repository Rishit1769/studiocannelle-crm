ALTER TABLE `Client` ADD COLUMN `externalLeadId` VARCHAR(191) NULL,
    ADD COLUMN `importedDetails` JSON NULL;
CREATE UNIQUE INDEX `Client_externalLeadId_key` ON `Client`(`externalLeadId`);
