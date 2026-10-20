# Cloud sync (Supabase)

Project: `marginalia` (ref `zgukrswqvnixzgrnkkzf`, Sydney). The app's URL and publishable key are in `src/main/sync-config.js`.

Tables, all with row-level security:

- `libraries`: one per account (owner = the signed-in user).
- `library_members`: for sharing a library with teammates later.
- `docs`: every paper, highlight, glossary term, discussion and meta record as JSON, keyed by library, collection and id. Deletions are kept as `deleted = true` so other computers hear about them. The server stamps `updated_at` on every write.

Allowed `docs.collection` values: papers, annotations, glossary, threads, meta, refs, links (migration `docs_allow_refs_links`). Add new ones here before the app syncs them.

Storage: private bucket `pdfs`, one folder per library (`<library id>/<pdf key>.pdf`), and private bucket `voice` for voice notes (`<library id>/<key>.webm`, 10 MB cap, same read/upload rules as `pdfs`).

Realtime: `docs` is published, so open apps hear about changes straight away.

Access checks live in the `private` schema (`private.can_read_library`, `private.can_edit_library`), out of reach of the public API.

The read rule on `libraries` checks `owner = auth.uid()` directly before calling `private.can_read_library`. The helper can't see a library created in the same request, so without the direct check, creating a library (which sends the new row back) fails with "new row violates row-level security policy".

## Teams

- `libraries.kind` is `personal` (one per account, found by owner) or `team`.
- `library_members` lists who's in a team (role `editor`). Members can leave, and the owner can remove members.
- `library_invites` holds invite codes (8–16 letters and digits, 14 days, up to 20 uses). Only a team's owner can make or see them.
- `join_library(code)` is a function a signed-in user can call: it checks the code and adds them to the team.
- `team_members(lib)` lists a team's people and display names. Only people in that team can call it.
- `profiles.display_name` is each person's name as their team sees it. People can only edit their own.
