---
name: cross-review
description: Verify an implementer's diff with an INDEPENDENT, different-vendor sub-agent (diff plus contract only); turn blocking issues into fix-tasks and loop until clean.
---

# cross-review — independent verification

The implementer never signs off on its own work — a different model does, and
review is a sub-agent that returns a structured report, not a transcript
anyone needs to read through.

## Procedure
1. Reuse the supplied diff file, or save the task's diff directly with a shell
   redirect (`gh pr diff <pr> > <absolute shared diff path>` or
   `git -C .worktrees/<task_id> diff <base-sha>...<head-sha> > <absolute shared diff path>`).
   Use a unique snapshot outside the implementer's worktree, record its base and
   head commit SHAs, and leave it unchanged until review finishes. The reviewer
   must be able to read that path. For a different host or sandbox, transfer the
   snapshot first or arrange access to both commits so it can compute the diff;
   never regenerate the diff through model output.
2. Run the deterministic gates first — tests / lint / typecheck via
   `sys_os_shell`. If red, re-dispatch the implementer to drive it green first;
   don't involve the reviewer yet.
   If a pytest result's count must be recorded or reconciled, collect ground
   truth with `python -m pytest --collect-only -q <same files>` against the
   exact file set/command/commit the implementer reported. Never use
   `grep -c 'def test_'` as a pytest count: it counts functions, not collected
   cases, and misses parametrized case expansion.
3. Dispatch a DIFFERENT-vendor sub-agent as reviewer: pick any AVAILABLE worker
   whose vendor differs from the implementer's — `claude_code`, `codex`,
   `opencode`, `cursor`, `hermes`, `agy`, or `pi` (e.g. Claude built it → any of
   `codex` / `opencode` / `cursor` / `hermes` / `agy` / `pi`, and so on). Use a
   task-based title such as `review-auth-refactor`, never the raw vendor name:
   `sys_session_send(agent="claude_code"|"codex"|"opencode"|"cursor"|"hermes"|"agy"|"pi", title="review-<task_slug>",
   args={purpose: "review", input: "Read the diff at <absolute shared diff path>
   (base <base-sha>, head <head-sha>). <The acceptance contract>.
   Review ONLY against the contract. Report blocking / non-blocking /
   suggestions. Do not edit code. If the snapshot is inaccessible, report that
   failure rather than reviewing from a summary."})`. Pass the snapshot path,
   not its contents; do NOT point the reviewer at the implementer's worktree.
   Prepare the snapshot and emit the
   `sys_session_send` call in the SAME turn you decide to review — never end a
   turn having only announced "I'll load cross-review and fetch the diff" with
   no tool call (that dropped turn stalls the run; nothing dispatches and no
   inbox wake arrives). Once the reviewer dispatch is in flight, end your turn;
   collect the inbox-delivered structured report with `sys_read_inbox` when it
   returns. Use `sys_session_get_history` only to debug an empty or unclear
   review result.
4. The reviewer SURFACES issues; it does not fix them.
5. For each **blocking** issue: add a fix-task to the registry scoped to the
   same worktree, and send the concrete fixes back to the SAME implementer
   conversation via `sys_session_send` — reuse the original implementer's
   `agent` + `title` (or address it by `session_id`) with
   `purpose: "implement"`, so the worker keeps its worktree/branch context and
   updates its existing PR. A new title would spawn a fresh worker with no
   memory of the task. Then loop to step 1.
6. When gates are green AND the review is valid, current, and still `pass`
   after polly's decision rules below (so zero blocking issues and no rubric
   0), the PR passes review — mark it ready in the registry (with its PR
   URL) and leave it for the human to merge. polly does NOT merge it.
7. If the contract can't be satisfied after a few loops, stop and escalate to
   the user with specifics.

## Verdict contract (reviewer-facing)
Append ONLY this subsection to the step-3 reviewer `input` so every review
comes back in one shape. polly's decision rules below are for polly; never
paste them into reviewer input.

- `verdict`: `pass` or `fail`.
- `head_sha`: the head SHA the reviewer actually read.
- `blocking_issues`: list of `{title, file, line, evidence, fix}`. Evidence
  is a diff hunk or command output; style preferences are never blocking.
- `rubric`: each category scored 0 (unacceptable), 1 (weak but acceptable) or
  2 (solid) —
  - `correctness`: does what the contract asks, incl. edge and error cases;
  - `tests`: changed behavior is exercised and the tests assert something;
  - `scope`: no edits beyond the contract's files/scope, no drive-by refactors;
  - `contract_fidelity`: meets the contract's intent, not just its letter;
  - `safety`: no secrets, destructive commands, or weakened guardrails;
  - `clarity`: a later worker could pick this up without asking.
- `notes`: non-blocking issues and suggestions.

The reviewer MUST treat each of these as blocking: a test deleted, skipped,
xfailed, or loosened so it asserts less; and any edit to the contract's
acceptance criteria or verification commands (CI config, test selection,
coverage thresholds). The contract is frozen once dispatched; changing it is
the human's call at the plan gate, never the implementer's.

## polly's decision rules (not for reviewer input)
No Polly worker has an enforced read-only mode (every `agents/*/config.yaml`
sets `sandbox: type: none` and `cwd: .`), so reviewer edits are detected, not
prevented. The checks below only see changes inside one monitored review
directory, not the whole filesystem. That directory is an integrity
mechanism, not extra review context. Before dispatching the reviewer:
1. Create a fresh, empty review directory outside every worktree
   (`sys_os_shell('mktemp -d "${TMPDIR:-/tmp}/polly-review-<task_id>.XXXXXXXX"')`)
   and put the step-1 snapshot there as its only file: write it there
   directly, or copy a supplied diff file in. Record the snapshot's base and
   head SHAs.
2. Record the directory's baseline manifest, which covers the snapshot's
   digest:
   `sys_os_shell("set -o pipefail; find <dir> -type f -exec shasum -a 256 {} + | sort")`.
   It must list exactly the one snapshot file. A non-zero exit, or an empty
   manifest while files exist, is a failed baseline. The manifest covers
   regular files only, so changes to symbolic links or empty directories
   aren't detected; any known reviewer edit still voids the review. If you
   can't build that baseline, don't dispatch: a review Polly can't observe
   is invalid. Fix the directory or escalate.
3. The reviewer still gets only the snapshot's absolute path and the
   contract. Add one line to its `input`: work only inside that directory,
   use only the snapshot and contract as evidence, and change nothing.

When the report arrives:
- **Integrity.** Re-run the manifest command. The review is valid only if
  the manifest matches the baseline exactly, with no file added, removed or
  changed. A mismatch, a check that can't run, or any known edit anywhere
  (seen by Polly or reported by the reviewer) makes the review VOID: discard
  it and never act on its findings or edits. If the snapshot changed,
  regenerate it from the recorded base and head commits (step 1's `git diff`
  form) into a new review directory before dispatching a fresh reviewer.
- **Cleanup.** Keep the directory until any clarification round with the
  same reviewer is done, re-checking integrity after each round. Then delete
  it (`rm -rf <dir>`).
- **Currency.** A verdict binds to the `head_sha` it names. If that differs
  from the snapshot's head, or the PR head moved after the snapshot (any new
  push, including a fix round), the verdict is stale: take a new snapshot and
  re-review before marking the PR ready.
- **Coercion.** Turn `pass` into `fail` if there is any blocking issue or any
  rubric 0.
- **Fail with no blocking issues.** Don't mark it ready. If a category scored
  0, either ask the same reviewer conversation to name the concrete issue, or
  turn each 0-scored category into a blocking fix-task (category, reviewer's
  reasoning) and route it through step 5. If nothing scored 0 either, ask the
  reviewer to name the concrete issue behind the `fail`. Don't guess one.

## Fix-loop budget
This is what "a few loops" in step 7 means. Track each round in the registry
(round number, head SHA, blocking issues with file:line, failing-gate count).
- At most 3 fix rounds per PR by default (the user may set another number).
  If after the final round the gates are still red or the review still
  fails, stop and escalate.
- Escalate at once when the same blocking issue comes back for a second time.
  "Same" means the same underlying defect at the same location (file and
  function or nearby lines), even if the reviewer titles it differently: the
  implementer is not converging on it.
- Stop on stagnation: compare a round with the one before. While gates are
  red (no review ran), compare the failing-gate count; once gates are green,
  compare the blocking-issue count. The first green round after red rounds
  sets the blocking-issue baseline and isn't judged for stagnation itself.
  No improvement means escalate instead of starting another round.
- The human can say STOP at any time. Then cancel in-flight workers for this
  PR with `sys_cancel_task` (cancellation is best-effort for some vendors; see
  fanout's Notes), dispatch nothing new, and write the handoff note (fanout's
  "Handoff note").
- Escalating means telling the user the PR, round count, recurring issues
  with file:line, and what you would try next. Leave the branch as it is.
  Never roll back with `git reset --hard` or a force-push on a shared tree or
  pushed branch; a bad round is fixed by a new commit or left for the human.

## Notes
- Cross-review requires a reviewer from a DIFFERENT vendor than the implementer,
  so it needs at least two AVAILABLE workers (per polly's roster preflight). If
  only one worker — or only one vendor that can review this implementer's PR —
  is available on the machine, you CANNOT run independent cross-vendor review:
  don't dispatch a reviewer that can't boot, say so explicitly, and pull in the
  human at the plan gate.
- Give the reviewer ONLY the diff snapshot + contract — never the implementer's
  transcript or worktree. The cross-vendor independence is the whole point.
- Review is a coding sub-agent (`claude_code`/`codex`/`opencode`/`cursor`/`hermes`/`agy`/`pi`) dispatched with
  `purpose: "review"` — a DIFFERENT vendor from the one that built the diff. It
  reports issues and never edits; only the implementer opens a PR, so a stray
  reviewer edit never reaches the deliverable.
- Non-blocking issues / suggestions go in the registry as follow-ups; they
  don't block the PR.
