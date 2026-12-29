-- CreateTable
CREATE TABLE `CallAudio` (
    `id` VARCHAR(191) NOT NULL,
    `clientId` VARCHAR(191) NOT NULL,
    `callLogId` VARCHAR(191) NULL,
    `recordedById` VARCHAR(191) NULL,
    `recordedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `storageKey` VARCHAR(512) NOT NULL,
    `mimeType` VARCHAR(127) NOT NULL DEFAULT 'audio/mpeg',
    `sizeBytes` INTEGER NOT NULL,
    `durationSeconds` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `CallAudio_storageKey_key`(`storageKey`),
    INDEX `CallAudio_clientId_recordedAt_idx`(`clientId`, `recordedAt`),
    INDEX `CallAudio_callLogId_idx`(`callLogId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `NoteMention` (
    `noteId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `NoteMention_userId_idx`(`userId`),
    PRIMARY KEY (`noteId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `CallAudio` ADD CONSTRAINT `CallAudio_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `Client`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `CallAudio` ADD CONSTRAINT `CallAudio_callLogId_fkey` FOREIGN KEY (`callLogId`) REFERENCES `CallLog`(`id`) ON DELETE SET NULL ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `CallAudio` ADD CONSTRAINT `CallAudio_recordedById_fkey` FOREIGN KEY (`recordedById`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `NoteMention` ADD CONSTRAINT `NoteMention_noteId_fkey` FOREIGN KEY (`noteId`) REFERENCES `GeneralNote`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `NoteMention` ADD CONSTRAINT `NoteMention_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT;
