ALTER TABLE "works" ADD COLUMN "publish_status" "publish_status" DEFAULT 'unpublished' NOT NULL;--> statement-breakpoint
ALTER TABLE "works" ADD COLUMN "published_at" text;--> statement-breakpoint
ALTER TABLE "works" ADD COLUMN "publish_url" text;--> statement-breakpoint
CREATE INDEX "works_project_publish_idx" ON "works" USING btree ("project_id","publish_status");--> statement-breakpoint
UPDATE "works" AS w
SET
  "publish_status" = agg.next_status,
  "published_at" = CASE WHEN agg.next_status = 'published' THEN agg.latest_published_at ELSE NULL END,
  "publish_url" = CASE WHEN agg.next_status = 'published' THEN agg.first_publish_url ELSE NULL END
FROM (
  SELECT
    t."work_id",
    CASE
      WHEN COUNT(*) > 0 AND COUNT(*) FILTER (WHERE t."publish_status" <> 'published') = 0 THEN 'published'::"publish_status"
      WHEN COUNT(*) > 0 AND COUNT(*) FILTER (WHERE t."publish_status" = 'unpublished') = 0 AND COUNT(*) FILTER (WHERE t."publish_status" = 'shelved') > 0 THEN 'shelved'::"publish_status"
      ELSE 'unpublished'::"publish_status"
    END AS next_status,
    MAX(t."published_at") AS latest_published_at,
    (ARRAY_AGG(t."publish_url" ORDER BY t."sort_order") FILTER (WHERE t."publish_url" IS NOT NULL AND t."publish_url" <> ''))[1] AS first_publish_url
  FROM "tasks" AS t
  WHERE t."work_id" IS NOT NULL AND t."deleted_at" IS NULL
  GROUP BY t."work_id"
) AS agg
WHERE w."id" = agg."work_id";--> statement-breakpoint
UPDATE "tasks"
SET
  "publish_status" = 'unpublished',
  "published_at" = NULL,
  "publish_url" = NULL
WHERE "work_id" IS NOT NULL
  AND ("publish_status" <> 'unpublished' OR "published_at" IS NOT NULL OR "publish_url" IS NOT NULL);
