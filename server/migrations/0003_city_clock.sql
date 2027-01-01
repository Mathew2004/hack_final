ALTER TABLE "runs" ADD COLUMN "clock_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "clock_seen_at" timestamp with time zone;