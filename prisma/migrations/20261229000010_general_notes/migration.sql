CREATE TABLE `GeneralNote` (
  `id` VARCHAR(191) NOT NULL,
  `clientId` VARCHAR(191) NULL,
  `authorId` VARCHAR(191) NULL,
  `body` TEXT NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  INDEX `GeneralNote_clientId_createdAt_idx` (`clientId`, `createdAt`),
  INDEX `GeneralNote_authorId_idx` (`authorId`),
  PRIMARY KEY (`id`),
  CONSTRAINT `GeneralNote_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `Client`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `GeneralNote_authorId_fkey` FOREIGN KEY (`authorId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
