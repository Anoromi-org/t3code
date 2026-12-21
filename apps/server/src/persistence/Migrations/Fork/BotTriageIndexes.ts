import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Fork migration 5. Partial indexes for bot triage suppression and runless triage-card boundary
 * lookups so ordinary threads and long-lived bot threads avoid full table/JSON scans.
 */
export const ensureBotTriageIndexes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_runs_triage_suppressed_idx
    ON orchestration_v2_projection_runs (thread_id, run_id)
    WHERE json_valid(payload_json)
      AND json_extract(payload_json, '$.triageSuppressed') = 1
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_triage_card_idx
    ON orchestration_v2_projection_turn_items (thread_id, ordinal DESC)
    WHERE run_id IS NULL
      AND type IN ('assistant_message', 'dynamic_tool')
      AND turn_item_id LIKE 'triage-card:%'
  `;
});
