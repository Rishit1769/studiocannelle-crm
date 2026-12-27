import { getTestDatabaseUrl, runTestMigrations } from "../integration/helpers/test-db";

export default async function globalSetup(): Promise<void> {
  runTestMigrations(getTestDatabaseUrl());
}
