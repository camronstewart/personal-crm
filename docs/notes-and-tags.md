# Contact notes, tags, and suggested facts

All of this data lives only in Camron's private Google Sheet. The GitHub repo stays code-only.

## Sheet layout (schema v4)

### Contacts columns (appended after `anniversary`)

| Column | Field | Meaning |
| --- | --- | --- |
| Z | `tags` | Comma-separated tags, e.g. `BYU football, Church` |
| AA | `spouse_name` | Spouse / partner name |
| AB | `kids` | Kids' names, plus ages or birthdays if known |
| AC | `how_we_know` | Church ward, college, work, neighbor, etc. |

Existing columns stay in place:

- `spouse_kids` is kept in sync as `spouse_name` + `kids` so older templates still work.
- `context_note` is the free-text "what we talk about / ask next time" summary. Quick notes are still prepended here as `[YYYY-MM-DD] …` so older draft bots keep seeing them.

### `ContactNotes`

Dated capture log. The app shows only the newest 40 notes per contact.

`note_id, contact_id, noted_on, note_text, created_at`

### `ContactNotesArchive`

When a contact goes past 40 notes, the oldest rows are moved here. Notes are never deleted.

`note_id, contact_id, noted_on, note_text, created_at, archived_at`

### `NoteSuggestions`

Pending AI-suggested facts. They stay here until Camron Accepts or Dismisses them in the PWA.

`suggestion_id, contact_id, fact_text, field_hint, source, source_date, status, created_at, resolved_at`

- `status`: `pending` | `accepted` | `dismissed`
- `field_hint` (optional): `spouse_name` | `kids` | `how_we_know` | `notes` | `tags`

### `TagCatalog`

`tag_name, created_at`

Seeded with: BYU football, Church, College, Work, Family, Neighbor. New tags created in the PWA are appended here.

## PWA / Camron actions (Sign in with Google session)

- `contacts.list` accepts optional `tag` and returns `tags` on each contact plus the catalog.
- `contact.get` returns `notes`, pending `suggestions`, and the tag catalog.
- `contact.save` accepts `spouse_name`, `kids`, `how_we_know`, and `tags` (array or CSV).
- `contact.note` still saves a dated quick note.
- `suggestion.accept` / `suggestion.dismiss` resolve a pending suggestion.
- `tags.list` returns the catalog.

## Bot write format (`suggestion.push`)

Authenticated the same way as other draft-bot writes: POST JSON with the existing `DRAFT_KEY` (`key` or `draft_key`). The Mac `SYNC_KEY` cannot call this action.

```json
{
  "action": "suggestion.push",
  "key": "<DRAFT_KEY>",
  "items": [
    {
      "contact_id": "P-001",
      "fact_text": "Spouse is Sarah",
      "field_hint": "spouse_name",
      "source": "iMessage",
      "source_date": "2026-12-20"
    }
  ]
}
```

Rules:

- `contact_id` must already exist and not be archived.
- `fact_text` is required, single line, max 400 characters.
- Duplicate pending facts for the same contact are skipped.
- At most 12 pending suggestions per contact, 50 items per request.
- Suggestions never write into notes until Camron taps Accept.

A bot may also append a `pending` row directly to `NoteSuggestions` if it has Sheet access, using the same columns. Prefer `suggestion.push` so validation, dedupe, and audit stay in Apps Script.

## Daily AI drafts (`draft.pull`)

`draft.pull` still uses `DRAFT_KEY` and still omits phone numbers and emails. Each item now also includes:

- `contact_id`
- `spouse_name`, `kids`, `how_we_know`, `tags`
- `notes`: recent dated notes (`noted_on`, `note_text`)
- `remember_context`: composed summary of how you know them, family, tags, free-text notes, and recent dated notes
- `context_note`: the same composed summary, so existing drafting routines that only read `context_note` pick up the new facts

Use those fields for lines like "How's Sarah doing?" Pending suggestions are **not** included in `draft.pull`; only accepted notes and saved remember fields are.

## Deploy

After pasting the updated `apps-script/` files into the existing Apps Script project:

1. Run `setup()` once so the new columns and tabs are created.
2. Deploy → Manage deployments → edit the **existing** web app deployment → New version.

Keep the current `/exec` URL. Do not create a second deployment.
