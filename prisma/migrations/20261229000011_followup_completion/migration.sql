CREATE TABLE `FollowUpCompletion` (
  `id` VARCHAR(191) NOT NULL,
  `clientId` VARCHAR(191) NOT NULL,
  `actorId` VARCHAR(191) NULL,
  `dueAt` DATETIME(3) NOT NULL,
  `completedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `action` TEXT NOT NULL,
  INDEX `FollowUpCompletion_clientId_completedAt_idx` (`clientId`, `completedAt`),
  INDEX `FollowUpCompletion_completedAt_idx` (`completedAt`),
  INDEX `FollowUpCompletion_actorId_idx` (`actorId`),
  PRIMARY KEY (`id`),
  CONSTRAINT `FollowUpCompletion_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `Client`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `FollowUpCompletion_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
