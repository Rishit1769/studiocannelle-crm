-- CreateTable
CREATE TABLE `TaskSync` (
    `taskId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `externalId` VARCHAR(191) NOT NULL,
    `externalUpdated` VARCHAR(40) NOT NULL,
    `localVersion` INTEGER NOT NULL,
    `conflict` JSON NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `TaskSync_userId_externalId_key`(`userId`, `externalId`),
    PRIMARY KEY (`taskId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `TaskSync` ADD CONSTRAINT `TaskSync_taskId_fkey` FOREIGN KEY (`taskId`) REFERENCES `Task`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
