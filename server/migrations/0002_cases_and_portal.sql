CREATE TYPE "public"."action_status" AS ENUM('PLANNED', 'SENT', 'UNKNOWN', 'ACCEPTED', 'DONE', 'REJECTED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."bank_status" AS ENUM('NEW', 'PENDING', 'APPROVED', 'SUSPENDED');--> statement-breakpoint
CREATE TYPE "public"."case_status" AS ENUM('OPEN', 'CLOSING', 'CLOSED');--> statement-breakpoint
CREATE TYPE "public"."hold_status" AS ENUM('STARTING', 'ACTIVE', 'UNDER_REVIEW', 'LAPSED', 'RELEASED');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('ADMIN', 'OFFICER');--> statement-breakpoint
CREATE TYPE "public"."user_status" AS ENUM('PENDING', 'APPROVED', 'SUSPENDED');--> statement-breakpoint
CREATE TABLE "accounts" (
	"run_id" bigint NOT NULL,
	"account_id" text NOT NULL,
	"bank" text NOT NULL,
	"record" jsonb NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_run_id_account_id_pk" PRIMARY KEY("run_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "allocations" (
	"hold_id" bigint NOT NULL,
	"theft_id" bigint NOT NULL,
	"amount" bigint NOT NULL,
	CONSTRAINT "allocations_hold_id_theft_id_pk" PRIMARY KEY("hold_id","theft_id")
);
--> statement-breakpoint
CREATE TABLE "bank_rules" (
	"run_id" bigint NOT NULL,
	"bank" text NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"withdrawn" text[] DEFAULT '{}' NOT NULL,
	"added" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "bank_rules_run_id_bank_pk" PRIMARY KEY("run_id","bank")
);
--> statement-breakpoint
CREATE TABLE "banks" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"status" "bank_status" DEFAULT 'NEW' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cases" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cases_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" bigint NOT NULL,
	"city_case_id" text,
	"kind" text NOT NULL,
	"status" "case_status" DEFAULT 'OPEN' NOT NULL,
	"customer_id" text NOT NULL,
	"banks" text[] NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"outcome" text,
	"message_to_caller" "bytea",
	"report_to_bank" "bytea",
	"unsure" boolean DEFAULT false NOT NULL,
	"urgent_at" timestamp with time zone,
	"summary" jsonb,
	CONSTRAINT "cases_run_id_city_case_id" UNIQUE("run_id","city_case_id")
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "documents_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" bigint,
	"city_id" text NOT NULL,
	"issuer" text NOT NULL,
	"title" text NOT NULL,
	"issued" text NOT NULL,
	"effective" text NOT NULL,
	"replaces" text,
	"body" text,
	"hash" text NOT NULL,
	CONSTRAINT "documents_run_id_city_id" UNIQUE NULLS NOT DISTINCT("run_id","city_id")
);
--> statement-breakpoint
CREATE TABLE "holds" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "holds_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" bigint NOT NULL,
	"freeze_id" text NOT NULL,
	"case_id" bigint,
	"account_id" text NOT NULL,
	"amount" bigint NOT NULL,
	"permanent" boolean NOT NULL,
	"status" "hold_status" NOT NULL,
	"basis" text,
	"accepted_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	CONSTRAINT "holds_run_id_freeze_id" UNIQUE("run_id","freeze_id")
);
--> statement-breakpoint
CREATE TABLE "llm_calls" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "llm_calls_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" bigint NOT NULL,
	"case_id" bigint,
	"message_id" bigint,
	"task" text NOT NULL,
	"model" text NOT NULL,
	"ok" boolean NOT NULL,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL,
	"cost" numeric(12, 8) DEFAULT '0' NOT NULL,
	"ms" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" bigint NOT NULL,
	"city_message_id" text NOT NULL,
	"case_id" bigint,
	"bank" text NOT NULL,
	"customer_id" text NOT NULL,
	"accounts" text[] NOT NULL,
	"content" "bytea" NOT NULL,
	"reading" jsonb,
	"attached" boolean DEFAULT false NOT NULL,
	"reply" "bytea",
	"reply_tries" integer DEFAULT 0 NOT NULL,
	"replied_at" timestamp with time zone,
	"city_at" timestamp with time zone NOT NULL,
	CONSTRAINT "messages_run_id_city_message_id" UNIQUE("run_id","city_message_id")
);
--> statement-breakpoint
CREATE TABLE "notices" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "notices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"bank" text NOT NULL,
	"body" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" bigint NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "statements" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "statements_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" bigint NOT NULL,
	"case_id" bigint NOT NULL,
	"message_id" bigint,
	"evidence_id" text NOT NULL,
	"info" text NOT NULL,
	"content" "bytea" NOT NULL,
	"reading" jsonb,
	"file_ids" text[] NOT NULL,
	"city_at" timestamp with time zone NOT NULL,
	CONSTRAINT "statements_run_id_evidence_id" UNIQUE("run_id","evidence_id")
);
--> statement-breakpoint
CREATE TABLE "steps" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "steps_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" bigint NOT NULL,
	"case_id" bigint,
	"city_at" timestamp with time zone NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"result" text,
	"reason" text,
	"documents" text[] DEFAULT '{}' NOT NULL,
	"evidence" text[] DEFAULT '{}' NOT NULL,
	"doubts" text[] DEFAULT '{}' NOT NULL,
	"banks" text[] DEFAULT '{}' NOT NULL,
	"key" text
);
--> statement-breakpoint
CREATE TABLE "thefts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "thefts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" bigint NOT NULL,
	"case_id" bigint NOT NULL,
	"transfer_ref" text NOT NULL,
	"victim_customer" text NOT NULL,
	"victim_account" text NOT NULL,
	"amount" bigint NOT NULL,
	"credible" boolean DEFAULT true NOT NULL,
	"trail" text[] DEFAULT '{}' NOT NULL,
	CONSTRAINT "thefts_run_id_transfer_ref" UNIQUE("run_id","transfer_ref")
);
--> statement-breakpoint
CREATE TABLE "transfers" (
	"run_id" bigint NOT NULL,
	"ref" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"amount" bigint NOT NULL,
	"from_account" text,
	"to_account" text,
	"from_bank" text NOT NULL,
	"to_bank" text NOT NULL,
	CONSTRAINT "transfers_run_id_ref_pk" PRIMARY KEY("run_id","ref")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "users_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" "user_role" NOT NULL,
	"bank" text,
	"status" "user_status" DEFAULT 'PENDING' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "actions" ADD COLUMN "case_id" bigint;--> statement-breakpoint
ALTER TABLE "actions" ADD COLUMN "op_key" text;--> statement-breakpoint
ALTER TABLE "actions" ADD COLUMN "idempotency_key" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "actions" ADD COLUMN "status" "action_status" DEFAULT 'PLANNED' NOT NULL;--> statement-breakpoint
ALTER TABLE "actions" ADD COLUMN "ready_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "actions" ADD COLUMN "tries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "actions" ADD COLUMN "next_try_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "actions" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "actions" ADD COLUMN "result" jsonb;--> statement-breakpoint
ALTER TABLE "actions" ADD COLUMN "plan" jsonb;--> statement-breakpoint
ALTER TABLE "actions" ADD COLUMN "rule_version" integer;--> statement-breakpoint
ALTER TABLE "actions" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "case_id" bigint;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_hold_id_holds_id_fk" FOREIGN KEY ("hold_id") REFERENCES "public"."holds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_theft_id_thefts_id_fk" FOREIGN KEY ("theft_id") REFERENCES "public"."thefts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_rules" ADD CONSTRAINT "bank_rules_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holds" ADD CONSTRAINT "holds_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holds" ADD CONSTRAINT "holds_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_calls" ADD CONSTRAINT "llm_calls_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_calls" ADD CONSTRAINT "llm_calls_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_calls" ADD CONSTRAINT "llm_calls_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notices" ADD CONSTRAINT "notices_bank_banks_id_fk" FOREIGN KEY ("bank") REFERENCES "public"."banks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statements" ADD CONSTRAINT "statements_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statements" ADD CONSTRAINT "statements_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statements" ADD CONSTRAINT "statements_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "steps" ADD CONSTRAINT "steps_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "steps" ADD CONSTRAINT "steps_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thefts" ADD CONSTRAINT "thefts_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thefts" ADD CONSTRAINT "thefts_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_bank_banks_id_fk" FOREIGN KEY ("bank") REFERENCES "public"."banks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cases_customer" ON "cases" USING btree ("run_id","customer_id");--> statement-breakpoint
CREATE INDEX "llm_calls_case" ON "llm_calls" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "llm_calls_run" ON "llm_calls" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "steps_case_key" ON "steps" USING btree ("case_id","key");--> statement-breakpoint
CREATE INDEX "transfers_from" ON "transfers" USING btree ("run_id","from_account");--> statement-breakpoint
CREATE INDEX "transfers_to" ON "transfers" USING btree ("run_id","to_account");--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "actions_case" ON "actions" USING btree ("case_id");--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_run_id_op_key" UNIQUE("run_id","op_key");