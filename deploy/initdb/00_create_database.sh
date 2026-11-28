#!/bin/bash
# Runs once, the first time the database container starts with an empty data volume.
# The app connects as an ordinary account that owns only its own tables, never as the database superuser.
set -euo pipefail
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
CREATE ROLE app_user LOGIN PASSWORD '${APP_DB_PASSWORD}' NOSUPERUSER NOCREATEDB NOCREATEROLE;
ALTER DATABASE "$POSTGRES_DB" OWNER TO app_user;
ALTER SCHEMA public OWNER TO app_user;
SQL
# The same steps as `npm run db:init`: the tables, then the rules that make the audit log and the ledger refuse changes.
for file in schema.sql audit_immutability.sql ledger_integrity.sql; do
  echo "Applying $file"
  psql -v ON_ERROR_STOP=1 --username app_user --dbname "$POSTGRES_DB" --single-transaction --file "/schema/$file"
done
