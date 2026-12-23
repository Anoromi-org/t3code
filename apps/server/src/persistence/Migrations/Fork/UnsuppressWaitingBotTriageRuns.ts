import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const tableExists = (sql: SqlClient.SqlClient, table: string) =>
  sql<{ readonly exists: number }>`
    SELECT EXISTS (
      SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ${table}
    ) AS "exists"
  `.pipe(Effect.map((rows) => rows[0]?.exists === 1));

/**
 * Fork migration 6. Unsuppresses legacy `triageSuppressed` bot runs that still hold unrevealed
 * (`status = 'waiting'`) triage items—or have neither revealed `triage-card:` rows nor dismissed
 * triage entries—so removing the Bot Triage Queue UI never hides unviewed decisions permanently.
 */
export const unsuppressWaitingBotTriageRuns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const hasRequiredTables =
    (yield* tableExists(sql, "orchestration_v2_projection_runs")) &&
    (yield* tableExists(sql, "orchestration_v2_projection_threads")) &&
    (yield* tableExists(sql, "orchestration_v2_projection_turn_items")) &&
    (yield* tableExists(sql, "orchestration_v2_projection_messages"));
  if (!hasRequiredTables) return;

  yield* sql`
    UPDATE orchestration_v2_projection_runs
    SET payload_json = json_remove(payload_json, '$.triageSuppressed')
    WHERE json_valid(payload_json)
      AND json_extract(payload_json, '$.triageSuppressed') = 1
      AND (
        EXISTS (
          SELECT 1
          FROM orchestration_v2_projection_threads AS t
          JOIN json_each(
            CASE
              WHEN json_valid(t.payload_json)
                AND json_type(t.payload_json, '$.bot.triageItems') = 'array'
                THEN json_extract(t.payload_json, '$.bot.triageItems')
              ELSE '[]'
            END
          ) AS item
          WHERE t.thread_id = orchestration_v2_projection_runs.thread_id
            AND json_extract(item.value, '$.status') = 'waiting'
            AND (
              json_extract(item.value, '$.runId') = orchestration_v2_projection_runs.run_id
              OR EXISTS (
                SELECT 1
                FROM orchestration_v2_projection_turn_items AS ti
                WHERE ti.thread_id = orchestration_v2_projection_runs.thread_id
                  AND ti.run_id = orchestration_v2_projection_runs.run_id
                  AND ti.type = 'assistant_message'
                  AND json_valid(ti.payload_json)
                  AND json_extract(ti.payload_json, '$.messageId') = json_extract(item.value, '$.messageId')
              )
              OR EXISTS (
                SELECT 1
                FROM orchestration_v2_projection_messages AS m
                WHERE m.thread_id = orchestration_v2_projection_runs.thread_id
                  AND m.run_id = orchestration_v2_projection_runs.run_id
                  AND m.message_id = json_extract(item.value, '$.messageId')
              )
            )
        )
        OR (
          NOT EXISTS (
            SELECT 1
            FROM orchestration_v2_projection_turn_items AS card
            WHERE card.thread_id = orchestration_v2_projection_runs.thread_id
              AND card.run_id IS NULL
              AND card.turn_item_id LIKE 'triage-card:%'
              AND (
                (
                  json_valid(card.payload_json)
                  AND json_extract(card.payload_json, '$.triageSourceRunId') = orchestration_v2_projection_runs.run_id
                )
                OR EXISTS (
                  SELECT 1
                  FROM orchestration_v2_projection_turn_items AS src
                  WHERE src.thread_id = orchestration_v2_projection_runs.thread_id
                    AND src.run_id = orchestration_v2_projection_runs.run_id
                    AND src.type = 'assistant_message'
                    AND json_valid(src.payload_json)
                    AND card.turn_item_id LIKE ('triage-card:' || json_extract(src.payload_json, '$.messageId') || '#%')
                )
                OR EXISTS (
                  SELECT 1
                  FROM orchestration_v2_projection_messages AS m
                  WHERE m.thread_id = orchestration_v2_projection_runs.thread_id
                    AND m.run_id = orchestration_v2_projection_runs.run_id
                    AND card.turn_item_id LIKE ('triage-card:' || m.message_id || '#%')
                )
              )
          )
          AND NOT EXISTS (
            SELECT 1
            FROM orchestration_v2_projection_threads AS t
            JOIN json_each(
              CASE
                WHEN json_valid(t.payload_json)
                  AND json_type(t.payload_json, '$.bot.triageItems') = 'array'
                  THEN json_extract(t.payload_json, '$.bot.triageItems')
                ELSE '[]'
              END
            ) AS item
            WHERE t.thread_id = orchestration_v2_projection_runs.thread_id
              AND json_extract(item.value, '$.status') = 'dismissed'
              AND (
                json_extract(item.value, '$.runId') = orchestration_v2_projection_runs.run_id
                OR EXISTS (
                  SELECT 1
                  FROM orchestration_v2_projection_turn_items AS ti
                  WHERE ti.thread_id = orchestration_v2_projection_runs.thread_id
                    AND ti.run_id = orchestration_v2_projection_runs.run_id
                    AND ti.type = 'assistant_message'
                    AND json_valid(ti.payload_json)
                    AND json_extract(ti.payload_json, '$.messageId') = json_extract(item.value, '$.messageId')
                )
                OR EXISTS (
                  SELECT 1
                  FROM orchestration_v2_projection_messages AS m
                  WHERE m.thread_id = orchestration_v2_projection_runs.thread_id
                    AND m.run_id = orchestration_v2_projection_runs.run_id
                    AND m.message_id = json_extract(item.value, '$.messageId')
                )
              )
          )
        )
      )
  `;
});
