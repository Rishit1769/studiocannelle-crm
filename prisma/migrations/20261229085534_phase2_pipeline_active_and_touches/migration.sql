-- AlterTable
ALTER TABLE `Client` MODIFY `stage` ENUM('NEW', 'CONTACTED', 'ACTIVE', 'INTERESTED', 'DISCOVERY_SCHEDULED', 'PROPOSAL_SENT', 'NEGOTIATION', 'WON', 'LOST', 'NURTURE') NOT NULL DEFAULT 'NEW';

-- AlterTable
ALTER TABLE `StageHistory` MODIFY `fromStage` ENUM('NEW', 'CONTACTED', 'ACTIVE', 'INTERESTED', 'DISCOVERY_SCHEDULED', 'PROPOSAL_SENT', 'NEGOTIATION', 'WON', 'LOST', 'NURTURE') NULL,
    MODIFY `toStage` ENUM('NEW', 'CONTACTED', 'ACTIVE', 'INTERESTED', 'DISCOVERY_SCHEDULED', 'PROPOSAL_SENT', 'NEGOTIATION', 'WON', 'LOST', 'NURTURE') NOT NULL;

-- CreateTable
CREATE TABLE `ClientTouch` (
    `id` VARCHAR(191) NOT NULL,
    `clientId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(24) NOT NULL,
    `ticked` BOOLEAN NOT NULL DEFAULT false,
    `tickedById` VARCHAR(191) NULL,
    `tickedAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `ClientTouch_kind_ticked_idx`(`kind`, `ticked`),
    UNIQUE INDEX `ClientTouch_clientId_kind_key`(`clientId`, `kind`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ClientTouch` ADD CONSTRAINT `ClientTouch_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `Client`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `ClientTouch` ADD CONSTRAINT `ClientTouch_tickedById_fkey` FOREIGN KEY (`tickedById`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE RESTRICT;
