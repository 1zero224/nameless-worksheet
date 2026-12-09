CREATE TABLE "task_workload_snapshots" (
	"task_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"worksheet_id" uuid NOT NULL,
	"category" text NOT NULL,
	"status" text NOT NULL,
	"duration_sec" integer DEFAULT 0 NOT NULL,
	"cn_chars" integer DEFAULT 0 NOT NULL,
	"jp_chars" integer DEFAULT 0 NOT NULL,
	"page_count" integer DEFAULT 0 NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ai_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"missing_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"manual_override" boolean DEFAULT false NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "task_workload_snapshots" ADD CONSTRAINT "task_workload_snapshots_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_workload_snapshots" ADD CONSTRAINT "task_workload_snapshots_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_workload_snapshots" ADD CONSTRAINT "task_workload_snapshots_worksheet_id_worksheets_id_fk" FOREIGN KEY ("worksheet_id") REFERENCES "public"."worksheets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_workload_snapshots_project_cat_idx" ON "task_workload_snapshots" USING btree ("project_id","category");--> statement-breakpoint
CREATE INDEX "task_workload_snapshots_project_status_idx" ON "task_workload_snapshots" USING btree ("project_id","status");