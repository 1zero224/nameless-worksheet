ALTER TABLE "task_workload_snapshots"
  ADD COLUMN IF NOT EXISTS "stage_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL;
