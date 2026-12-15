# Griffin optimization map — hook points for the six-phase token/routing upgrade

Dated 2026-12-05 (14 Azar 1405). Phase 0 of the six-phase brief (Hermes / oh-my-hermes
patterns brought natively into Griffin). Read-only reconnaissance on main @ c0871151; the two
later commits on main touch apps/web only.

Conventions: pure ESM .mjs, no new npm dependencies, new logic in small focused modules wired
into the big files with 5-20 line surgical edits. There is no oxlint and no lint script in this
repo; the verification gate is node --test, the runner CI uses.

## 0. Owner locks the work must sit inside

- 2026-11-02 (model-policy.mjs): every chat runs Sonnet + medium by default; a heavier model or
  effort needs the second confirmation (heavyok:<chat>).
- 2026-11-14 (index.mjs:1176): no engine per agent; accounts fail over within the same kind only.
- Hands-off (owner 2026-12-05): stall.mjs, compact-worker.mjs, and the hub-reporting side of
  accounting.mjs. Not a failover path: providers/adaptive-limiter.mjs (concurrency queue) and
  providers/agent-priority.mjs (nice/oom score).

## 1. Model routing (Phase 1)

- rawModelCandidates(chat) at index.mjs:1137; effort = effortOf(chat.effort) || effortOf(profile effort).
- add(provider, model, effort) appends a candidate; TEAM/PEER front at index.mjs:1168-1175.
- routedCandidates / modelCandidates / balancedCandidates at index.mjs:1228 / 1256 / 1299.
- routeModel(chat) at index.mjs:1413; runModel = routeModel (index.mjs:1475), passed to the runner
  as runLabel (index.mjs:2130).
- Runner: modelOptsOf(l, c) at runner.mjs:846-912 builds sendOptions and carries label.effort;
  emit("run.started", { model, mode, provider, effort, wake }) at runner.mjs:305.
- Account hop on plan/auth errors: pickAccountHop loop in the runner, same kind only.
- Claude: providers/claude.mjs:46-48; default effort comes from the CLI catalog when unset.
- OpenAI-kind: providers/openai.mjs:1028-1037; sendOptions.effort || reasoningEffort, sent as
  reasoning_effort; xhigh/max map to high unless the engine allows xhigh.
- Z.ai: providers/plan-transports.mjs turns the effort into thinking for plan transports.

## 2. Helper (auxiliary) calls (Phase 1)

- helperText at index.mjs:~574. OpenAI-thru: e.call(prompt, model, "low") (index.mjs:588), sent
  as reasoning_effort. Claude half until Phase 1: the third argument was dropped at index.mjs:499
  -> claudeOneShot (claude.mjs:~1962), so titles/summaries ran on the SDK default (medium).
  ChangeReviewers (change-review.mjs) call helperText with medium/high on purpose: review work,
  not light help; the lane cap does not touch them.
- Phase 1 wiring: claudeOneShot/oneShotText take `effort` (claude.mjs:~1962) and index.mjs:499
  passes it through; work-lanes.mjs (LANES, cleanEffort, effortAtMost, quickLaneOn, auxEffort,
  laneEffort, laneOf) is imported by index.mjs: rawModelCandidates' `push` stamps laneOf(chat) on
  every candidate (omitted when standard), so label.lane reaches run.started (runner.mjs:305).

## 3. Token / compaction (Phases 2 and 3)

- compact-worker.mjs is a 16-line stream-chunk merger, not compaction; hands-off.
- Real compaction: compactSession in providers/openai.mjs, main model, trigger at 65 % of window.
- estimateTokens is chars/3 and under-counts Persian; clipToolText (openai.mjs:137) caps a tool
  result at 20 000 chars before it enters history.

### Phase 2 (done 2026-12-06)
- The rules text (prompt.mjs buildRules) was already deterministic: static rules first, then peers,
  knowledge (readdir().sort()), playbook and the capability map (names sorted). Guarded by a test.
- The real instability was the tool LIST: toOpenAITools (providers/openai.mjs) and buildMcpServer
  (providers/claude.mjs) followed Object insertion order, which moves when an MCP server connects
  late. Both now use tool-order.mjs (code-point order by name).
- tool-spillover.mjs (off unless GRIFFIN_SPILLOVER=on; GRIFFIN_SPILLOVER_BYTES, default 6000): a tool
  result over the threshold is masked (redact.mjs maskText), stored in tool_spill (db.mjs; chat-scoped,
  newest 40 per chat, 7 days) and replaced by a shape summary + tool_output_read {id, offset|grep}.
  Readers with their own paging (knowledge_list, repo_read, gitlab_file, chat_read, web_fetch, s3_get),
  non-text results and errors are never spilled. A simulation chat (sim.mjs) keeps blobs in memory.
  Wired in index.mjs right after the sim wrap, so tool_output_read is in the capability map.
- NOT done: deferred tool/skill loading for non-Claude providers (it needs a tool_search round trip in
  openai.mjs; Claude already defers through ToolSearch). rtk.mjs is untouched.

### Phase 3 (done 2026-12-06)
- pruneMiddle (providers/openai.mjs) is NOT a drop of middle turns: it is the lossless first stage that
  collapses identical (call, result) pairs before the summarizer. compactSession already summarizes
  the middle with the main model. The brief's premise was wrong; the real gaps were the three below.
- checkpoint.mjs: a deterministic (no model) block built from the compacted messages — last goal,
  resource ids (URLs, paths, MR numbers, branches, commit ids), questions to a person with no answer
  in that part, last tool errors, tool calls that returned without error. summarizeMiddle puts it in
  FRONT of the model summary and keeps it when the summarizer fails. "confirmed" = the tool answered.
- The summary call is the auxiliary lane (work-lanes.mjs laneEffort): reasoning_effort low, sent only
  on an engine that already sends an effort (reasoningEffort set), so an engine that ignores it is
  not given one.
- token-estimate.mjs: script-aware and per model family (Latin 1/3 as before; Persian letter gpt 0.4,
  deepseek 0.45, glm 0.5, qwen 0.75, default 0.6), measured 2026-12-06 with the open tokenizers on this
  install's own text (numbers in the module header). Claude and Gemini are not measurable (tokenizer
  not public): they use the default. estimateTokens(messages, family) in openai.mjs, used until real
  usage arrives; contextTokens(session, modelId) passes the family.
- recall-budget.mjs + knowledge.mjs: injectableNotes and reviewedRunbooks now cap recall in tokens as
  well as characters (GRIFFIN_RECALL_MAX_TOKENS, default 12000) and return an audit: every note is
  kept (maybe cut), deferred (over budget or count: in the index, readable with knowledge_list) or
  refused (untrusted, expired, empty). buildRules takes onRecallAudit; index.mjs stores a per-chat
  summary under kv `recallaudit:<chatId>`. Trust decisions stay in knowledge.mjs / knowledge-trust.mjs.

### Phase 4 (done 2026-12-07, read-only workers; write workers NOT done)
- Orchestrator mode, off unless GRIFFIN_ORCHESTRATOR=on. The chat gets run_workers {tasks:[{id, request,
  deps?}], done?} (peers.mjs workersTool; Claude's ALWAYS_LOAD lists it) and a static ORCHESTRATOR_NOTE.
- dag-lanes.mjs (pure): planWaves = acyclic, deps in earlier waves, disjoint `writes` per wave, at most
  GRIFFIN_WORKERS_MAX (default 3) per wave; compactReceipt = <= 400 estimated tokens. The tool runs the
  FIRST ready wave only and returns the rest as `deferred`; the orchestrator resubmits with `done`.
- worker-pick.mjs: code picks the model — light model of the orchestrator's own family
  (HELPER_MODELS.<family>.worker: haiku / glm-5.3-flash), else the owner's GRIFFIN_WORKER_MODELS
  ("account:model,…", the only way out of the vendor), else the same model on low effort. Never a heavy
  model; a heavy parent is not copied. Pinned for the worker's life (a limit ends that task, it does
  not move it).
- worker-tools.mjs: a worker chat (kv worker:<chatId>) gets read tools only, by name (no write, send,
  ask, secret, browser, Telegram, other chats, no more agents) and, like a read-only side chat, no
  shell / file writes / Claude Code built-ins (index.mjs readOnlySide).
- Receipt: built by the server from the worker's own events (tools used, tool failures); the worker's
  words are only the summary. peers.mjs wake() uses it for worker delegates.
- NOT done: workers that WRITE (needs per-worker write scope through providers/file-scope.mjs and a
  worktree each; planWaves already refuses overlapping writes), and the 3-strike stuck guard
  (phase 5).

## 4. Orchestration (Phase 4)

- integrations/mother.mjs is the colleagues' group thread, not a DAG. The real orchestration is
  delegate / subtasks in peers.mjs + peer-tasks.mjs (child chat with parent_chat_id).
- Worktree support: worktrees.mjs (949 lines) and providers/file-scope.mjs.

## 5. Verification (Phase 5)

- verify.mjs re-runs probes outside the model for non-owner chats; follow-through.mjs has
  leavesWorkOpen / FOLLOW_THROUGH_NUDGE; a run ends with run.done + verifyFinishedRun in the runner.

## 6. Accounting (Phase 6)

- accounting.mjs is cross-installation hub reporting; hands-off.
- Per-run usage: runs table (runUsage, db.mjs:808: UPDATE runs SET tokens/turns). Migration
  pattern for new columns: the ALTER TABLE loop at db.mjs:518.
- Consumers: token-usage.mjs (usageParts, aggregateTokenUsage) and usage-advice.mjs.
