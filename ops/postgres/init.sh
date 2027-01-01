#!/bin/bash
# Runs once, when the data volume is empty.
set -euo pipefail
psql -v ON_ERROR_STOP=1 -U postgres -d golden_hour <<'SQL'
\getenv owner_pw DB_OWNER_PASSWORD
\getenv app_pw DB_APP_PASSWORD
-- golden_owner runs migrations. golden_app is the runtime role: it owns nothing, so row-level security applies to it.
CREATE ROLE golden_owner LOGIN PASSWORD :'owner_pw' CONNECTION LIMIT 30;
CREATE ROLE golden_app LOGIN PASSWORD :'app_pw' CONNECTION LIMIT 40;
ALTER ROLE golden_app SET statement_timeout = '15s';
ALTER ROLE golden_app SET lock_timeout = '5s';
ALTER DATABASE golden_hour OWNER TO golden_owner;
REVOKE ALL ON DATABASE golden_hour FROM PUBLIC;
GRANT CONNECT ON DATABASE golden_hour TO golden_app;
ALTER SCHEMA public OWNER TO golden_owner;
GRANT USAGE ON SCHEMA public TO golden_app;
ALTER DEFAULT PRIVILEGES FOR ROLE golden_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO golden_app;
ALTER DEFAULT PRIVILEGES FOR ROLE golden_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO golden_app;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
SQL
