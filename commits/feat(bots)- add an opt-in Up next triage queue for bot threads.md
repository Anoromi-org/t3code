# feat(bots): add an opt-in Up next triage queue for bot threads

## Goal

Keep a triage bot's chat feed calm. The user reads one topic at a time in the normal feed;
everything else the bot sends waits in an "Up next" queue until they open it.

## Included Changes

- Opt-in per bot (`triageQueueEnabled`, a switch in the bot dialog). Bot instructions explain
  the optional `<!-- t3:item priority title -->` markers.
- Server: `BotTriageReactor` turns a finished wake's reply into queue items (marked sections, or
  the last reply as one item) through the internal `thread.bot.triage.ingest`. Runs the user
  started stay in the feed. When nothing waits, the wake's top item goes to the feed and the rest
  wait. `thread.bot.triage.open` moves an item to the feed. Shown items are dropped once their
  wake has nothing waiting, so the list empties when caught up. `triageOpenedAt` drives "+N new";
  `triageLastRunId` holds back wakes that finished but are not queued yet.
- Feed: `botTriageFeedFilter` hides waiting runs and sections and wakes not yet queued. It and
  `withoutHiddenRuns` return the same objects while their content is unchanged, so timeline memo
  and projection caches keep hitting.
- Web: an Up next edge above the composer shows the next item, "+N new", Peek (a list of waiting
  items) and a primary Next button. Hovering the edge or a list row previews that item as real
  markdown at the end of the thread. The thread glides to it on a critically damped spring and
  back when the preview ends; the preview keeps its tallest height during a hover session.
  Opening an item scrolls it into view.

## Validation Coverage

`botTriage.test.ts` covers parsing, ordering, the feed filter and reference stability.
`Orchestrator.control-reads.test.ts` covers ingest, opening and pruning. `scrollSpring.test.ts`
covers the spring's path and settle time.
