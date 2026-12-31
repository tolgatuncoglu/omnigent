# Polly verification contracts and recorded evidence

**Proposal for discussion.** Give Polly a way to answer “Which checks passed on
the commit I am handing you, and who reviewed it?” Freeze the acceptance criteria
before dispatch. Have a runner execute the checks and a server derive readiness
from the resulting receipt and an independent review. Keep merging human.

Line numbers in this document refer to commit `6bd58803`.

## Why this matters

Polly sends acceptance text inside the implementation prompt. Its instructions
describe a registry by the fields to write as work progresses, including branch,
conversation ID, PR URL and readiness (`examples/polly/skills/fanout/SKILL.md:12-43`).
Polly can edit that same file and run gates with OS tools
(`examples/polly/config.yaml:201-207`). A registry entry alone cannot establish
which process ran a test. In v1, server-written receipts protect against
stale results, registry hand-edits and honest mistakes. They assume a trusted
orchestrator and worktree.

The cross-review skill runs shell checks before review and tells Polly how to
reconcile pytest counts manually (`examples/polly/skills/cross-review/SKILL.md:21-29`).
Even a truthful worker might report twelve parametrized cases for three functions.
The comparison requires the same files, command and commit
(`examples/polly/config.yaml:209-217`). And if a fix lands after collection,
neither number tells us whether the new commit passed. Record the execution
first. **Test counts are never part of evidence.** Keep them in diagnostics
only, even when raw test output includes totals.

A local fix can make a broken commit pass. Recording a dirty flag without
checking it would preserve that mistake. Borrow the pattern of freezing a
task digest and comparing it on resume, and require cleanliness for a pass.

## Scope

**Goals** are repeatable command selection, attributable results for a clean
commit, safe retries after interruption and a current independent verdict.
**Non-goals** include proving test adequacy, parsing every test framework,
preventing all test edits, replacing CI or Factory approvals, automatic merging
and defending against a compromised runner. Defending against a deliberately
adversarial orchestrator is also outside v1's scope. A successful command can
still exercise the wrong behavior.

## Where the records belong

| Option | Benefit | Limitation |
| --- | --- | --- |
| Version the registry alone | Simple to inspect beside the worktree mapping (`examples/polly/skills/fanout/SKILL.md:12-16`). | Anyone with the same file access can rewrite both the expected commands and their results. |
| Use journal notes or Factory labels directly | The journal is append-only and accepts agent notes (`docs/session-journal.md:8-18`, `omnigent/tools/builtins/journal.py:3-6`). Factory checks reviewer authority and full commit values for approvals (`omnigent/factory/signoffs.py:146-160`). | A note can claim any exit code. A ticket approval answers a different question and would require a ticket for every task. |
| **Recommended** — server-written `verification` journal entries | Reuse session ordering, persistence and fork handling. Only validated events contribute to readiness. | Requires a new entry kind and a protected append path. |

Follow the journal's schema-only tool pattern, export the classes and register
a separate opt-in group through ToolManager (`omnigent/tools/builtins/journal.py:13-16,545-554`,
`omnigent/tools/builtins/__init__.py:39-44`, `omnigent/tools/manager.py:251-264`).

Extend the existing session journal. Only the server may append a
`verification` entry after validating a human approval, dispatch, authenticated
runner result or review event. Public writes cannot select this kind.
`sys_journal_write_note` containing identical JSON remains an ordinary note.
Derive status by reading typed entries in position order, with no separate
verification database. Preserve the originating session ID when copying a
journal prefix to a fork. Copied entries are history only and confer no
approval or readiness (`docs/session-journal.md:15-26`).

Notes have a 4 KiB limit (`docs/session-journal.md:89-90`). Apply the journal's
16,383-byte stored envelope and 10,000-entry session limits to verification
(`docs/session-journal.md:90-111`). Store one event per entry, including one
per command result. Reference the frozen command by index and logs by opaque
ID. Reject oversized contracts before dispatch. Persist a start entry before
execution and require a final entry for success. A full journal or failed
append blocks progress, even if the process succeeded.

## Proposed v1 records

Scope all keys by owning Polly session and repository identity. Reject unknown
versions, duplicate keys and missing or blank required strings. Keep contract,
attempt and review events immutable. Build the following read view from them.

| Record | Fields and meaning |
| --- | --- |
| Contract | `version: 1`, unique `task_id`, exact `acceptance` text, nonempty ordered `commands` array of precise shell strings including file arguments, `digest`, approved execution tier, server-recorded `approval_id` and approver identity. Working directory is always the checkout root. |
| Dispatch | Contract key and digest, approved worktree identity, branch, worker session and canonical `worker_vendor`. Bind the PR repository and number on first verified lookup. |
| Attempt | Unique `run_id`, sequence, task key, contract digest, full `sha`, `clean_tree`, authenticated `runner_id`, observed execution tier, worker session and vendor, UTC RFC 3339 `timestamp`, `result`, ordered command results. |
| Command result | Contract index (resolve exact text on read), integer `exit_code`, monotonic `duration_ms`, access-controlled `log_ref`, outcome. Use null exit for timeout, cancellation or failure to start. Record skipped slots explicitly with null metrics and no log. |
| Review | Run ID, digest, base and head SHA, diff fingerprint, reviewer session, `reviewer_vendor`, verdict, source message ID and UTC timestamp. The evidence view exposes null reviewer fields until review arrives. |

For v1, compute `digest` as lowercase SHA-256 hex over UTF-8 canonical JSON
(RFC 8785) of exactly version, task ID, acceptance and commands. This is a
proposed serialization choice. Preserve whitespace inside strings and command
order. Recompute on load. Store the approval separately from the hashed fields
so the user can approve the digest before the approval ID exists.

## Invariants

1. Only a human-approved contract may be dispatched. Its contents are immutable.
2. The server accepts execution evidence only through the verification tool's
   runner write capability. In unsandboxed worktree mode this authenticates
   the capability holder. A malicious agent sharing the runner's OS account
   could obtain that capability and impersonate the runner.
3. Every command must run in order on a clean tree at the same full SHA and
   exit zero. Missing results and unknown cleanliness block a pass.
4. A changed PR head or contract digest makes prior evidence stale.
5. Readiness requires a matching approval from a known vendor different from
   the implementer's. A missing or stale review cannot authorize handoff.
6. A verification entry copied into a fork never counts toward readiness.

## Dispatch, execution and readiness

1. **Freeze.** A human can supply commands or let Polly propose them.
   `sys_verify_freeze` must raise a mandatory, one-time ASK showing the full
   acceptance text, exact ordered commands, task, repository, execution tier
   and digest. For unsandboxed worktrees the prompt must warn the user,
   “The agent shell shares the runner's OS account and may access its
   credentials. Receipts catch stale results and manual registry edits.
   A malicious orchestrator could forge them. Approve only for trusted code
   and agents.”
   Require an authenticated human decision bound server-side to those values
   and the owning session. Bind the tier alongside the digest and reject
   replay under another tier. Persist the decision ID and human identity.
   This mandatory approval is new machinery in PR 3. A generic
   allow rule, agent reply, timeout or unattended run cannot authorize a freeze,
   even for `["true"]`. Replaying an identical request returns the original
   digest. Reject conflicting input on creation or resume. Changes require a
   new ID and fresh approval that supersedes the old task. Bind the digest to
   dispatch before the worker starts. Resolve vendor from authenticated
   dispatch metadata.
2. **Run.** V1 has **no local-branch mode**. Workers may test before opening
   a PR, but those checks produce no receipt. Once the PR exists, collect the
   worker's completion result from the inbox
   (`examples/polly/skills/fanout/SKILL.md:35-39`). Require a matching result
   and a finished or idle worker session before Polly calls
   `sys_verify_run(task_id, digest, expected_sha)`. Block if state is unknown
   or the worker resumes during verification. Accept no command, path or
   result overrides. Resolve the bound worker worktree and live PR head.
   Require both to match the expected SHA. Acquire an exclusive attempt,
   invalidate prior readiness and reject staged, unstaged, untracked or
   submodule changes. Run at the bound worktree root. Check cleanliness and
   HEAD immediately before and after each command, including after any policy
   wait. Re-read the PR head at finish. Git errors and changed or missing
   heads block success. Never clean the worker's files automatically.
3. **Record.** The server accepts one finalization per attempt using a
   short-lived runner capability bound to session, task, tier, digest, SHA
   and sequence. Stop on first failure. Return `pass` only for exact ordered coverage,
   all zero exits, durable log references and clean checks throughout.
   Record nonzero exits as `fail` and denied, dirty, timed-out or incomplete
   runs as `blocked`. Unknown cleanliness cannot pass. Expire abandoned attempts,
   reject late writes and allocate a fresh sequence for a retry. Never fall back
   to an older green run.
4. **Review.** Only after a pass, bind a review dispatch to the run and a
   read-only snapshot generated from the recorded revisions. The service
   consumes the designated review session's structured verdict directly.
   Require a known canonical reviewer vendor different from the implementer's.
   Reject aliases of the same vendor, ambiguous identities, missing verdicts and
   unresolved blockers. Preserve prior verdicts for audit.
5. **Check.** `sys_verify_status(task_id)` returns the evidence view and reasons
   for any block. Immediately before handoff, refresh PR identity, head, base
   and snapshot fingerprint. Recheck the active digest and latest attempt and
   verdict in one consistent read. Only a current pass plus matching approval
   yields `ready`. A new head requires a new run and review. Changed review
   inputs invalidate approval even on the same head. Unavailable live state
   means unknown. Report readiness as of the observed SHA and time.

This follows Resolve's final live check
(`dev/resolve-agent/skills/resolve-drive-pr/final-review.md:10-17`) and Otto's
head re-read and stale fingerprint rejection
(`dev/agent-skills/otto-pr-review-loop/review_cycle.py:344-351,370-377`).
For example, if a reviewer approves A after a fix pushed B, retain A's receipt
as history and return `stale` for B. A registry edit cannot revive A.

## Execution and policy boundary

### Inputs and authority

Full-match `task_id` against `[a-z0-9][a-z0-9_-]{0,63}` and every commit SHA
against `[0-9a-f]{40}`. Reject invalid input before any process starts. Resolve
the checkout from trusted dispatch metadata and verify its canonical path.
Use Git argv arrays with fixed options and separate validated operands for
runner probes. Never interpolate task IDs, paths, SHAs, acceptance text,
registry data or output into shell strings. Treat contract commands as
human-approved code. Execute their exact bytes without templating, concatenation
or a generated `cd` prefix.

### One evaluation per command

The shell adapter describes the tool and forwards to `_os_env.shell`
(`omnigent/tools/builtins/os_env.py:349-379`). In the background,
`_evaluate_async_tool_call_policy` waits for the server to resolve ASK.
Its caller, `_spawn_async_tool`, treats any unresolved ASK as a denial
(`omnigent/runner/tool_dispatch.py:11231-11233,11375-11378`).

For each POST, use the runner's authenticated `server_client`
(`_server_client_factory`, `omnigent/runner/_entry.py:2201-2204,2233`).
The runner's HTTP identity, which may be a service account, must have edit
access to the owning Polly session. With permissions enabled, `evaluate_policy`
derives `is_read_only=False` from effective `LEVEL_EDIT` or higher, checking
parent access for a child session
(`omnigent/server/routes/sessions/routes_hooks.py:1144-1165`).
For per-user policy rules, `evaluate_policy` uses the recorded turn initiator
as the actor and falls back to the HTTP caller
(`omnigent/server/routes/sessions/routes_hooks.py:1411-1426`).

When a tool call triggers ASK, `evaluate_policy` returns the raw ASK to a
read-only caller. For a caller with edit access, the server rechecks the
policy. If it still returns ASK, `_hold_native_ask_gate` waits for a decision
and the endpoint returns ALLOW or DENY
(`omnigent/server/routes/sessions/routes_hooks.py:1454-1465,1483-1498,1526-1545`).

1. Evaluate the outer `sys_verify_run` under its own name. It takes identifiers
   only. Keep it out of `shell_tools` and `ask_on_os_tools` because neither
   can inspect commands on that outer call.
2. For **each** frozen command, dispatch one real `sys_os_shell` call in the
   owning session with `arguments.command` equal to that command and the
   bounded timeout. In both foreground and background, POST a fresh
   `PHASE_TOOL_CALL` with that exact name and argument object directly to
   `/v1/sessions/{id}/policies/evaluate` before execution. The route for
   `evaluate_policy` starts at `/sessions/{session_id}`
   (`omnigent/server/routes/sessions/routes_hooks.py:1105-1127`).
   `app.include_router` mounts `create_sessions_router` under `/v1`
   (`omnigent/server/app.py:5553-5554,5619-5621`).
   Never reuse the conditional skip in `_spawn_async_tool`
   (`omnigent/runner/tool_dispatch.py:11379-11395`). Missing `server_client`
   or `conversation_id` must block execution. Wait for the server to resolve
   ASK. A raw ASK, denial, timeout or evaluation error blocks the attempt,
   consistent with `_evaluate_async_tool_call_policy`
   (`omnigent/runner/tool_dispatch.py:11253-11272`).
   Never invoke the adapter directly or reuse a previous verdict.
3. The policy decides whether to prompt again. A policy can record an
   approval checkpoint. When `evaluate_policy` rechecks a later ASK against
   that checkpoint, it can return ALLOW or DENY without another prompt
   (`omnigent/server/routes/sessions/routes_hooks.py:1466-1482,1546-1548`).
   The stateless `ask_on_os_tools` asks again for every `sys_os_shell` call
   (`omnigent/policies/builtins/safety.py:389-395,431-442,478-482`).
4. GitHub policy parses `arguments.command` only for configured shell names
   (`omnigent/policies/builtins/github.py:1922-1924,2179-2185`).
   The documented default is `["sys_os_shell"]` (`docs/POLICIES.md:403`).
   The implementation defaults to a broader set including that name
   (`omnigent/policies/builtins/github.py:100-102`,
   `omnigent/policies/builtins/_shell.py:29-41`). If an active GitHub policy
   explicitly excludes `sys_os_shell`, block enrollment until the operator
   includes it. Do not silently widen policy configuration.

### Execution environment

**Worktree tier (v1).** Use the bound worktree in the configured OS
environment. Preserve enforced sandbox settings (`docs/POLICIES.md:283-296`)
and block if the environment cannot target the worktree or return reliable
exit status. Polly's example uses an unsandboxed caller process
(`examples/polly/config.yaml:307-313`). In that configuration the agent's
shell and runner share an OS user. Keeping receipt credentials out of command
arguments and environment variables reduces accidental disclosure but cannot
prevent deliberate access by a same-user process. Scripts may also use host
credentials, ignored files or transient writes that Git checks miss. Label
each receipt and handoff with its tier.

**Tamper-resistant tier (PR 8).** Block enrollment unless the OS environment
sandboxes the orchestrator's shell, worker shells and verification commands
away from the runner's credentials and write capability. Keep the writer in
a separate trust domain. Check that agent-accessible files, process state and
sockets cannot expose the capability. A disposable checkout alone is
insufficient. Recheck isolation before execution and finalization. Unknown
or lost isolation blocks the attempt without downgrading the tier.

Use a disposable checkout of the verified SHA for this tier, with no ignored
local files, read-only Git metadata, restricted network and no host credentials.
Check both source and disposable trees throughout. In either tier keep bounded,
redacted logs outside the worktree, check session access on read and show
truncation and expiration explicitly.

## Polly skills and rollout

- **Fanout** freezes each approved task, sends the exact contract and digest,
  and adds optional `verification_v1` pointers (task ID, digest, latest run ID)
  alongside the existing conversation and PR tracking
  (`examples/polly/skills/fanout/SKILL.md:30-43`). Resolve records from the
  authenticated session on resume. Treat registry readiness as a display cache.
- **Cross-review** replaces manual gates with the run call. Send only the
  snapshot and contract to the independent reviewer, preserving the isolation
  rule (`examples/polly/config.yaml:182-192`). Ask reviewers to flag deleted or
  weakened tests. Route failures to the worker, rerun fixes, and cite the
  status receipt in the human handoff. Keep same-scope collection for disputed
  counts. Never infer a total from an exit code.
- **Investigate** stays read-only. Freeze on transition to implementation
  (`examples/polly/skills/investigate/SKILL.md:35-39`).

Default the proposed `tool_groups.verification` to off. Enable only for new
Polly tasks after capability checks for server, runner, requested tier and
independent vendors. Block enrollment if the server disables journals via
`-workflows` (`docs/session-journal.md:3-6`) or Polly sets
`tool_groups.journal: false` (`omnigent/tools/manager.py:255-263`).
Require a reachable journal API and the verification entry kind.
Legacy tasks continue their existing flow without backfilled proof. To migrate,
approve and dispatch a fresh contract. If support disappears mid-task, retain
history and block readiness until restored. Disabling opt-in stops new freezes
without silently downgrading enrolled tasks.

## Test plan and reviewable PRs

Each PR should include the tests for its boundary. Keep the feature off through
the series.

| PR | Acceptance criteria and verification |
| --- | --- |
| 1. Pure contract module | Schema, validation, digest and unit fixtures only, plus a registration test proving the disabled group exposes no tools. Check stable key ordering, sensitivity to command order and acceptance edits, blank commands, path traversal, shell metacharacters in IDs, short or uppercase SHAs and trailing newlines. No storage or execution. |
| 2. Journal persistence | Round-trip typed entries. Reject forged note payloads, cross-session reads and oversized writes. Forked history cannot authorize a run. Full journals and missing final entries cannot yield a pass. |
| 3. Freeze and dispatch | Add a mandatory human ASK gate recording approver identity and tier. Verify the unsandboxed warning appears and allow rules cannot satisfy the gate even for `["true"]`. Reject agent approval, timeout, digest substitution and cross-session replay. Concurrent identical freezes produce one original. Reject changed input on resume and spoofed worker metadata. |
| 4. Policy and command dispatch | Spy on the run call and one shell evaluation per command. Verify exact arguments, ASK resolution, DENY on the second command, missing context and GitHub shell exclusions. Exercise both paths with each context field absent. Resolve ASK mid-background-run and verify zero executions while pending, exactly one after approval and none for a raw ASK or timeout. Assert Git uses argv and hostile metadata never alters shell text. |
| 5. Worktree checks and receipts | Block missing completion, active or resumed workers. Temporary repos cover absent PR, staged, unstaged, untracked and submodule changes, zero-exit mutation and moving HEAD. Verify ordered exits, duration, redacted log access, timeouts, failed retries and late writes. Only a clean complete run passes. |
| 6. Independent review and status | Reject same-vendor aliases, unknown identities, changed snapshots, stale approvals and moving heads. Accept a matching independent approval. A failed rerun supersedes green. |
| 7. Polly opt-in | Exercise freeze, failure, fix, fresh review and human handoff end to end. A push invalidates readiness. Assert counts never enter evidence. Verify legacy and mixed-version behavior. Either journal disable switch blocks enrollment. |
| 8. Tamper-resistant tier | Reject unsandboxed enrollment. Prove agent shells and candidate commands cannot read a runner-only credential fixture or use the writer socket. Test disposable checkout cleanup, isolation loss and refusal to downgrade. Keep worktree mode independently usable. |

## Draft upstream feature issue

Contributor feature work needs an issue first. Link intermediate PRs with
`Part of #<issue>` and the completing PR with `Closes #<issue>`. Documentation
alone is exempt (`CONTRIBUTING.md:522-558`).

Suggested issue fields follow `.github/ISSUE_TEMPLATE/feature_request.yml:1-112`.

### [Feature] Record Polly verification against a frozen task and PR head

#### Problem or use case

Polly passes acceptance text in a worker prompt and manually reconciles test
totals (`examples/polly/skills/fanout/SKILL.md:16-22`,
`examples/polly/config.yaml:209-217`). After a fix push, how can a human
tell which checks actually passed on the commit awaiting review?

#### Proposed solution

Let the user approve exact criteria and commands before dispatch. Record
each policy-checked command's exit, duration and log ID in server-written
journal entries tied to a clean PR head and contract digest. Require independent
cross-vendor approval of the current candidate before handoff. Keep this
opt-in. Initial worktree receipts assume a trusted orchestrator. A later
tamper-resistant tier would require sandboxed agents and isolated credentials.

Would maintainers accept PRs 1–3 (contract validation, journal storage and
human approval) before agreement on the policy and execution design in
PRs 4–5?

#### Alternatives considered

- **Journal notes only** allow agents to assert results without running checks
  (`omnigent/tools/builtins/journal.py:3-6`).
- **Factory labels** bind approvals to commits but would couple verification to
  tickets (`omnigent/factory/signoffs.py:108-125,154-160`).
- **Registry only** leaves results writable by the orchestrator
  (`examples/polly/config.yaml:201-207`).
- **Extend Otto review_cycle receipts** to carry command results. Their head
  and feedback checks are useful precedent
  (`dev/agent-skills/otto-pr-review-loop/review_cycle.py:370-380`), but Polly
  needs trusted execution records before review starts.

#### Suggested dropdown selections

| Field | Selection |
| --- | --- |
| Harness | Not applicable |
| Platform or device | Not platform-specific |
| Harness mode | Not applicable |
| Expected reach | Some users |
| Authentication type | Not authentication-related |
