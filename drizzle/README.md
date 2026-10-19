# drizzle/ (historical)

These SQL files are the project's older migration history. They only cover part of the database (20 of 73 tables) and cannot create a database from scratch. They are kept for reference and are **not** used to install or update databases.

- New database: `npm run db:init` (uses `database/schema.sql`).
- Existing database after a schema change: `npm run db:push`.
- Regenerate `database/schema.sql` after editing `server/db/app-schema.ts`: `npm run db:export`.
- Existing installations adding deliverable file storage can apply `database/deliverable_file_storage_upgrade.sql` after a backup. It adds metadata columns and preserves the version already visible to clients; it does not move legacy file contents (none were stored).

See `docs/OPERATIONS.md`.
