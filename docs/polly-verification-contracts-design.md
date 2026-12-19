# Polly verification contracts and recorded evidence

**Proposal for discussion.** Give Polly a way to answer “Which checks passed on
the commit I am handing you, and who reviewed it?” Freeze the acceptance criteria
before dispatch. Have a runner execute the checks and a server derive readiness
from the resulting receipt and an independent review. Keep merging human.

## Why this matters

Polly sends acceptance text inside the implementation prompt. Its instructions
describe a registry by the fields to write as work progresses, including branch,
conversation ID, PR URL and readiness (`examples/polly/skills/fanout/SKILL.md:12-43`).
Polly can edit that same file and run gates with OS tools
(`examples/polly/config.yaml:201-207`). A registry entry alone cannot establish
which process ran a test.

The cross-review skill runs shell checks before review and tells Polly how to
reconcile pytest counts manually (`examples/polly/skills/cross-review/SKILL.md:21-29`).
Even a truthful worker might report twelve parametrized cases for three functions.
The comparison requires the same files, command and commit
(`examples/polly/config.yaml:209-217`). And if a fix lands after collection,
neither number tells us whether the new commit passed. Record the execution
first. Leave counting as an optional diagnostic.

### Lessons from a separate prototype

These paths refer to the external `harness-starter-hardened` prototype. No
runtime dependency or source import is proposed.

- Its verifier records elapsed time, exit codes, agent, HEAD, dirtiness and a log,
  yet sets passing solely from the failure count (`harness/harness.py:265-309`).
  A local, uncommitted fix can make broken committed code look green. Reject dirty
  input **and** dirty output even when every command exits zero.
- The commit guard rejects test deletions and verification edits and compares
  recorded commands and exits (`harness/harness.py:677-704`). Move command
  integrity to the dispatch boundary. Keep test removal visible in diff review.
- Reuse the canonical task digest and resume comparison
  (`loops/planner.py:47-49`, `loops/pipeline.py:60-77`), plus the candidate,
  specification and vendor checks (`loops/delivery.py:52-81,92-103`).

## Scope

**Goals** are repeatable command selection, attributable results for a clean
commit, safe retries after interruption and a current independent verdict.
**Non-goals** include proving test adequacy, parsing every test framework,
preventing all test edits, replacing CI or Factory approvals, automatic merging
and defending against a compromised runner. A successful command can still
exercise the wrong behavior.

## Where the records belong

| Option | Benefit | Limitation |
| --- | --- | --- |
| Version the registry alone | Simple to inspect beside the worktree mapping (`examples/polly/skills/fanout/SKILL.md:12-16`). | Anyone with the same file access can rewrite both the expected commands and their results. |
| Use journal notes or Factory labels directly | The journal is append-only and accepts agent notes (`docs/session-journal.md:8-18`, `omnigent/tools/builtins/journal.py:3-6`). Factory checks reviewer authority and full commit values for approvals (`omnigent/factory/signoffs.py:146-160`). | A note can claim any exit code. A ticket approval answers a different question and would require a ticket for every task. |
| **Recommended** — opt-in builtins backed by typed session records | Keep the runner responsible for execution and the session service responsible for identity, ordering and persistence. | Requires a protected append path and a runner capable of isolated execution. |

Follow the journal's schema-only tool pattern, export the classes and register
a separate tool group through ToolManager (`omnigent/tools/builtins/journal.py:13-16,545-554`,
`omnigent/tools/builtins/__init__.py:39-43`, `omnigent/tools/manager.py:251-264`).
Use the session service's ownership boundary for a new verification record type
with runner-only result writes. Do not add result fields to general note writes.
Optionally journal a short summary and run ID. Keep logs out of notes, which have
entry size limits (`docs/session-journal.md:91-100`). Factory integrations could
later link a run while retaining their own approval checks.

## Proposed v1 records

Scope all keys by owning Polly session and repository identity. Reject unknown
versions, duplicate keys and missing or blank required strings. Keep contract,
attempt and review events immutable. Build the following read view from them.

| Record | Fields and meaning |
| --- | --- |
| Contract | `version: 1`, unique `task_id`, exact `acceptance` text, nonempty ordered `commands` array of precise shell strings including file arguments, `digest`. Working directory is always the checkout root. |
| Dispatch | Contract key and digest, approved worktree identity, branch, worker session and canonical `worker_vendor`. Bind the PR repository and number on first verified lookup. |
| Attempt | Unique `run_id`, sequence, task key, contract digest, full `sha`, `clean_tree`, authenticated `runner_id`, worker session and vendor, UTC RFC 3339 `timestamp`, `result`, ordered command results. |
| Command result | Contract index, exact command, integer `exit_code`, monotonic `duration_ms`, access-controlled `log_ref`, outcome. Use null exit for timeout, cancellation or failure to start. Record skipped slots explicitly with null metrics and no log. |
| Review | Run ID, digest, base and head SHA, diff fingerprint, reviewer session, `reviewer_vendor`, verdict, source message ID and UTC timestamp. The evidence view exposes null reviewer fields until review arrives. |

Compute `digest` as lowercase SHA-256 hex over UTF-8 canonical JSON (RFC 8785)
of exactly version, task ID, acceptance and commands. Preserve whitespace inside
strings and command order. Recompute on load. A digest identifies content.
Only access control and a stored original establish which content was approved.

## Dispatch, execution and readiness

1. **Freeze.** At the plan gate show the exact task and commands to the human.
   `sys_verify_freeze` stores the approved contract once. Repeating identical
   input returns its digest. Different input for the same ID fails, including
   on resume. Amendments require approval and a new ID that supersedes the old
   one. Bind the digest to implementation dispatch before the worker starts.
   Resolve vendor from authenticated dispatch metadata. Never take it from a
   registry field or worker message.
2. **Run.** Polly calls `sys_verify_run(task_id, digest, expected_sha)`.
   Accept no command, path or result overrides. Resolve the bound checkout and
   live PR head. Require both to match the full expected SHA. Acquire an
   exclusive attempt for the task, invalidate prior readiness and check Git
   status with staged, unstaged, untracked and submodule changes included.
   Reject a dirty checkout before executing anything. Run in a fresh isolated
   checkout of that commit without copying ignored local files. Check both
   checkouts before and after each command and re-read the PR head at finish.
   A Git error, missing head or changed SHA blocks success. Never clean the
   worker's files automatically.
3. **Record.** Only the authenticated runner may finalize its assigned attempt
   once, using a short-lived capability bound to session, task, digest, SHA and
   sequence. Stop on first failure. Return `pass` only for exact ordered coverage,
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

Polly's example explicitly selects an unsandboxed caller process
(`examples/polly/config.yaml:307-313`). Treat even approved commands as
untrusted because the candidate controls scripts and dependencies. Require an
isolated runner with a disposable checkout, read-only Git metadata, restricted
network, no host credentials or runner tokens, and bounded CPU, time and output.
Keep status probes and receipt writes outside the command sandbox. Terminate
descendants before final inspection. Clean Git status alone cannot detect
transient writes or prove reproducibility.

Authorize both the verification tool and **each exact shell invocation** through
the ordinary shell policy path, including ASK and DENY. Approval of the plan
cannot waive a later policy decision. The OS approval policy names
`sys_os_shell` and GitHub policy has a configured shell tool list
(`docs/POLICIES.md:257-259,385-403`). Calling the environment directly could
miss those checks. Share the policy-checked dispatch to the OS shell adapter
(`omnigent/tools/builtins/os_env.py:349-379`) and honor enforced sandbox settings
(`docs/POLICIES.md:283-296`). Block on missing isolation, approval, policy
support or trustworthy exit status. Never retry through an unrestricted shell.

Keep bounded, redacted logs outside both trees under session access controls.
Treat output as untrusted text. Return opaque references and truncation markers.
Expire logs with the session's configured retention period and show expired
references explicitly. A fork may copy journal history
(`docs/session-journal.md:18-24`), so validate ownership on every read and never
inherit readiness through a copied note.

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
Polly tasks after capability checks for server, runner and independent vendors.
Legacy tasks continue their existing flow without backfilled proof. To migrate,
approve and dispatch a fresh contract. If support disappears mid-task, retain
history and block readiness until restored. Disabling opt-in stops new freezes
without silently downgrading enrolled tasks.

## Test plan and reviewable PRs

Each PR should include the tests for its boundary. Keep the feature off through
the series.

| PR | Acceptance criteria and verification |
| --- | --- |
| 1. Contract format and session storage | Unit fixtures show stable digest across key order, changed digest for reordered commands or edited acceptance, rejection of empty lists and mismatched resume. Concurrent freezes produce one original. Cross-session reads fail. |
| 2. Opt-in tools and dispatch binding | Registration tests show tools absent by default. An integration test binds the approved digest and worker identity before dispatch, rejects spoofed metadata and prevents ordinary journal or registry writes from creating evidence. |
| 3. Isolated execution and receipts | Temporary Git repositories cover staged, unstaged, untracked, dirty submodule, zero-exit mutation and moving HEAD. Verify ordered exits, durations, log access, redaction, timeout and retry races. DENY, unanswered ASK and missing isolation execute nothing. A clean success alone produces a passing attempt. |
| 4. Independent review and status | Replay a same-vendor alias, missing identity, altered snapshot, late approval and head change during lookup. Each blocks readiness. A matching independent approval passes. A failed rerun supersedes green. |
| 5. Polly opt-in and examples | Exercise one end-to-end task from freeze through failed check, fix, fresh review and human handoff. Confirm a subsequent push makes it stale, a parametrized count cannot override results, and legacy and mixed-version sessions follow rollout rules. |

## Draft upstream feature issue

Contributor feature work needs an issue first. Link intermediate PRs with
`Part of #<issue>` and the completing PR with `Closes #<issue>`. Documentation
alone is exempt (`CONTRIBUTING.md:522-558`).

> **Title — Let Polly record verification against a frozen task and PR head**
>
> Polly passes acceptance text in a worker prompt and manually reconciles test
> totals (`examples/polly/skills/fanout/SKILL.md:16-22`,
> `examples/polly/config.yaml:209-217`). After a fix push, how can a human
> tell which checks actually passed on the commit awaiting review?
>
> I propose an opt-in session record for the approved criteria and ordered
> commands. A policy-checked runner would record exits, durations and log links
> for a clean commit. Polly would report ready only after a different vendor
> approves that same candidate. Dirty checkouts, edited contracts and stale
> reviews must block handoff. Existing tasks would keep their current workflow.
>
> Would maintainers support starting with contract validation and persistence
> behind a disabled tool group, then adding execution and review in separate
> PRs? Which session storage and isolated runner boundaries should the first
> implementation target?
