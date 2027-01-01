CREATE TYPE "public"."connection_status" AS ENUM('PENDING', 'CONNECTED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."job_status" AS ENUM('READY', 'RUNNING', 'DONE', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."run_status" AS ENUM('JOINING', 'RUNNING', 'ENDED', 'GONE');--> statement-breakpoint
CREATE TABLE "bank_connections" (
	"run_id" bigint NOT NULL,
	"bank" text NOT NULL,
	"status" "connection_status" DEFAULT 'PENDING' NOT NULL,
	"connected_at" timestamp with time zone,
	CONSTRAINT "bank_connections_run_id_bank_pk" PRIMARY KEY("run_id","bank")
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" bigint NOT NULL,
	"n" integer NOT NULL,
	"kind" text NOT NULL,
	"city_at" timestamp with time zone NOT NULL,
	"payload" "bytea" NOT NULL,
	"fingerprint" text NOT NULL,
	"conflict" boolean DEFAULT false NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "events_run_id_n" UNIQUE("run_id","n")
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "jobs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" bigint NOT NULL,
	"event_id" bigint,
	"kind" text NOT NULL,
	"serial_key" text,
	"priority" integer NOT NULL,
	"status" "job_status" DEFAULT 'READY' NOT NULL,
	"run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_id" uuid,
	"leased_until" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "jobs_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"instance" text NOT NULL,
	"city_run_id" text NOT NULL,
	"status" "run_status" DEFAULT 'JOINING' NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"seconds_per_minute" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runs_instance_city_run_id" UNIQUE("instance","city_run_id")
);
--> statement-breakpoint
ALTER TABLE "bank_connections" ADD CONSTRAINT "bank_connections_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jobs_open" ON "jobs" USING btree ("priority","id") WHERE "jobs"."status" in ('READY', 'RUNNING');--> statement-breakpoint
CREATE INDEX "jobs_open_serial" ON "jobs" USING btree ("run_id","serial_key","id") WHERE "jobs"."status" in ('READY', 'RUNNING');