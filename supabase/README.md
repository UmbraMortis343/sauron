# Cloud sync (Supabase)

Project: `marginalia` (ref `zgukrswqvnixzgrnkkzf`, Sydney). The app's URL and publishable key are in `src/main/sync-config.js`.

Tables, all with row-level security:

- `libraries`: one per account (owner = the signed-in user).
- `library_members`: for sharing a library with teammates later.
- `docs`: every paper, highlight, glossary term, discussion and meta record as JSON, keyed by library, collection and id. Deletions are kept as `deleted = true` so other computers hear about them. The server stamps `updated_at` on every write.

Storage: private bucket `pdfs`, one folder per library (`<library id>/<pdf key>.pdf`).

Realtime: `docs` is published, so open apps hear about changes straight away.

Access checks live in the `private` schema (`private.can_read_library`, `private.can_edit_library`), out of reach of the public API.

The read rule on `libraries` checks `owner = auth.uid()` directly before calling `private.can_read_library`. The helper can't see a library created in the same request, so without the direct check, creating a library (which sends the new row back) fails with "new row violates row-level security policy".
