# Upgrading a local database from PostgreSQL 18 to 19

Only needed if you have data in the Compose volume `infra_db-data`. CI and the tests create disposable databases. The PostgreSQL 19 image refuses to start on a PostgreSQL 18 volume, so nothing is overwritten if you skip this.

Stop the API and the worker first, and create a `.local` folder if there is none (Git ignores it). Run everything from the repository root with `DB_PASSWORD` exported. The commands work in Bash and PowerShell.

1. Dump the database while the PostgreSQL 18 container is still running:

   ```bash
   docker compose -f infra/compose.yaml exec db pg_dump -U opsledger -Fc -f /tmp/opsledger-18.dump opsledger
   docker compose -f infra/compose.yaml cp db:/tmp/opsledger-18.dump .local/opsledger-18.dump
   docker compose -f infra/compose.yaml down
   ```

2. Keep a copy of the old volume, then remove the original. Do not continue if the copy fails:

   ```bash
   docker volume create infra_db-data-pg18
   docker run --rm --entrypoint cp -v infra_db-data:/from:ro -v infra_db-data-pg18:/to postgres:19.0 -a /from/. /to/
   docker volume rm infra_db-data
   ```

3. Start PostgreSQL 19 and restore:

   ```bash
   docker compose -f infra/compose.yaml up --build -d --wait db
   docker compose -f infra/compose.yaml cp .local/opsledger-18.dump db:/tmp/opsledger-18.dump
   docker compose -f infra/compose.yaml exec db pg_restore -U opsledger -d opsledger --exit-on-error /tmp/opsledger-18.dump
   docker compose -f infra/compose.yaml exec db psql -U opsledger -d opsledger -c "ANALYZE"
   node --env-file=.env --experimental-strip-types scripts/migrate.ts
   ```

The dump holds one database, not roles. If you created a separate worker role for `JOB_DATABASE_URL`, create it again before restoring.

To roll back, check out the previous commit and copy `infra_db-data-pg18` back into `infra_db-data`. Once the new database is verified, delete the dump and the old volume: both contain the full data.

Rehearsed on 2027-01-01 with seeded data: all 29 tables were identical after the restore, as were 200 synthetic 768-dimension vectors and their cosine distances.
