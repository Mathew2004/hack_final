CREATE TABLE "actions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "actions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" bigint NOT NULL,
	"type" text NOT NULL,
	"request" jsonb NOT NULL,
	"city_action_id" text,
	CONSTRAINT "actions_run_id_city_action_id" UNIQUE("run_id","city_action_id")
);
--> statement-breakpoint
ALTER TABLE "runs" DROP CONSTRAINT "runs_instance_city_run_id";--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "generation" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_instance_city_run_id" UNIQUE("instance","city_run_id","generation");