CREATE TABLE "workload_rule_sets" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"is_builtin" boolean DEFAULT false NOT NULL,
	"config" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "worksheet_workload_rules" (
	"worksheet_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"rule_set_id" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workload_aliases" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"project_id" uuid NOT NULL,
	"alias_name" text NOT NULL,
	"target_display_name" text NOT NULL,
	"target_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workload_rule_sets" ADD CONSTRAINT "workload_rule_sets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worksheet_workload_rules" ADD CONSTRAINT "worksheet_workload_rules_worksheet_id_worksheets_id_fk" FOREIGN KEY ("worksheet_id") REFERENCES "public"."worksheets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worksheet_workload_rules" ADD CONSTRAINT "worksheet_workload_rules_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worksheet_workload_rules" ADD CONSTRAINT "worksheet_workload_rules_rule_set_id_workload_rule_sets_id_fk" FOREIGN KEY ("rule_set_id") REFERENCES "public"."workload_rule_sets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workload_aliases" ADD CONSTRAINT "workload_aliases_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workload_aliases" ADD CONSTRAINT "workload_aliases_target_user_id_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workload_rule_sets_project_name_key" ON "workload_rule_sets" USING btree ("project_id","name");--> statement-breakpoint
CREATE INDEX "worksheet_workload_rules_project_rule_idx" ON "worksheet_workload_rules" USING btree ("project_id","rule_set_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workload_aliases_project_alias_key" ON "workload_aliases" USING btree ("project_id","alias_name");