# ADR 0021 — PostgreSQL 19.0 with pgvector 0.8.7

Status: accepted 2027-01-01. Amends the PostgreSQL version in ADR 003.

## Context

The database image was pinned to PostgreSQL 18.6. PostgreSQL 18.7 fixed 53 CVEs, including a buffer overrun in `ts_rank_cd()` (CVE-2026-116317), which hybrid retrieval calls. The same fixes are on the PostgreSQL 19 branch and precede the 19.0 tag. Dependabot proposed 19.0, but the image did not build: only the `FROM` lines changed, while the build still installed the PostgreSQL 18 headers and copied to the 18 paths.

## Decision

Move to PostgreSQL 19.0 and keep pgvector 0.8.7. `infra/Dockerfile.db` now uses the image's own `PG_MAJOR`, so headers and paths follow the `FROM` tag.

pgvector 1.0.0 is not adopted here. Its behaviour changes concern HNSW and IVFFlat indexes; OpsLedger uses exact search only. Version 0.8.7 is tested upstream against PostgreSQL 19.

## Compatibility review

None of the PostgreSQL 19 incompatibilities applies to the schema or queries: there are no `inet`/`cidr` indexes, RADIUS or MD5 authentication, `json_array()` queries or foreign data wrappers. The full-text change affects non-libc locale providers; a dump and restore recomputes the stored `search_vector` column and rebuilds its index in any case.

## Consequences

- An existing local database volume must be migrated. The PostgreSQL 19 image refuses to start on an 18 volume. Follow [postgres-upgrade.md](../postgres-upgrade.md).
- The embedded PGlite lane keeps its own engine version. CI on the native image remains the compatibility gate.
- Image tags stay mutable, as recorded in [limitations](../portfolio/limitations.md).
