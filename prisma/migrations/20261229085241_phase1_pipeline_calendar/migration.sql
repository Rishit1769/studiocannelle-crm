-- AlterTable
ALTER TABLE `Client` ADD COLUMN `pipelinePosition` INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `Event` ADD COLUMN `agenda` TEXT NULL;

-- CreateIndex
CREATE INDEX `Client_stage_pipelinePosition_idx` ON `Client`(`stage`, `pipelinePosition`);
