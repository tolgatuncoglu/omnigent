"""Private journal events for verification. A pass describes a run, never live PR readiness."""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass, replace
from datetime import datetime, timedelta
from typing import Any, Literal

from pydantic import TypeAdapter

from omnigent.entities.verification import Attempt, CommandResult, Contract, validate_sha


@dataclass(frozen=True)
class Dispatch:
    task_id: str
    contract_digest: str
    worktree_id: str
    branch: str
    worker_session_id: str
    worker_vendor: str
    pr_number: int | None = None


@dataclass(frozen=True)
class AttemptStart:
    task_id: str
    contract_digest: str
    run_id: str
    sequence: int
    sha: str


@dataclass(frozen=True)
class CommandEvent:
    task_id: str
    contract_digest: str
    run_id: str
    command: CommandResult


@dataclass(frozen=True)
class Review:
    task_id: str
    contract_digest: str
    run_id: str
    base_sha: str
    head_sha: str
    diff_fingerprint: str
    reviewer_session_id: str
    reviewer_vendor: str
    verdict: Literal["approved", "changes_requested"]
    source_message_id: str
    timestamp: datetime


Record = Contract | Dispatch | AttemptStart | Attempt | Review
Event = Record | CommandEvent
_TYPES: dict[type, str] = {
    Contract: "contract",
    Dispatch: "dispatch",
    AttemptStart: "start",
    CommandEvent: "command",
    Attempt: "attempt",
    Review: "review",
}
_ADAPTERS: dict[str, TypeAdapter[Any]] = {
    name: TypeAdapter(cls) for cls, name in _TYPES.items() if cls is not Contract
}


def _validate(event: Event) -> None:
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", event.task_id):
        raise ValueError("invalid task_id")
    if isinstance(event, Contract):
        return
    if not re.fullmatch(r"[0-9a-f]{64}", event.contract_digest):
        raise ValueError("invalid contract digest")
    for key, value in vars(event).items():
        if isinstance(value, str) and not value.strip():
            raise ValueError(f"blank {key}")
    if isinstance(event, Dispatch) and event.pr_number is not None and event.pr_number < 1:
        raise ValueError("invalid PR number")
    if isinstance(event, (AttemptStart, Attempt)):
        validate_sha(event.sha)
        if event.sequence < 1:
            raise ValueError("invalid sequence")
    if isinstance(event, Review):
        validate_sha(event.base_sha)
        validate_sha(event.head_sha)
    if isinstance(event, (Review, Attempt)) and event.timestamp.utcoffset() != timedelta(0):
        raise ValueError("timestamp must be UTC")
    if isinstance(event, Attempt) and (
        event.command_results or event.result not in ("pass", "fail", "blocked")
    ):
        raise ValueError("invalid final event")
    if isinstance(event, CommandEvent):
        command = event.command
        if command.index < 0 or command.outcome not in (
            "pass",
            "fail",
            "timeout",
            "cancelled",
            "not_started",
            "skipped",
        ):
            raise ValueError("invalid command result")
        if (command.exit_code is not None) != (command.outcome in ("pass", "fail")):
            raise ValueError("invalid exit code")
        if command.outcome == "skipped":
            if command.duration_ms is not None or command.log_ref is not None:
                raise ValueError("skipped command has metrics")
        elif (
            command.duration_ms is None
            or command.duration_ms < 0
            or not (command.log_ref or "").strip()
        ):
            raise ValueError("missing command metrics or log")


def _payload(event: Event) -> dict[str, Any]:
    if isinstance(event, Contract):
        return json.loads(event.dumps())
    data = asdict(event)
    if isinstance(event, (Attempt, Review)):
        data["timestamp"] = event.timestamp.isoformat().replace("+00:00", "Z")
    if isinstance(event, Attempt):
        data["command_results"] = []
    return data


def _unique(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    data = dict(pairs)
    if len(data) != len(pairs):
        raise ValueError("duplicate verification key")
    return data


@dataclass(frozen=True)
class VerificationEntry:
    origin: str
    repository: str
    event: Event
    inherited: bool


def decode_entry(text: str, session_id: str) -> VerificationEntry:
    """Validate the exact wire shape, including nested fields and the stored digest."""
    data = json.loads(text, object_pairs_hook=_unique)
    if not isinstance(data, dict) or set(data) != {
        "version",
        "origin",
        "repository",
        "kind",
        "data",
    }:
        raise ValueError("invalid verification envelope")
    if type(data["version"]) is not int or data["version"] != 1:
        raise ValueError("unknown verification version")
    origin, repository = data["origin"], data["repository"]
    if not isinstance(origin, str) or not re.fullmatch("[0-9a-f]{32}", origin):
        raise ValueError("invalid origin")
    if not isinstance(repository, str) or not repository.strip():
        raise ValueError("invalid repository")
    kind, payload = data["kind"], data["data"]
    raw = json.dumps(payload)
    if kind == "contract":
        event: Event = Contract.loads(raw)
    elif isinstance(kind, str) and kind in _ADAPTERS:
        event = _ADAPTERS[kind].validate_json(raw, strict=True)
    else:
        raise ValueError("unknown verification event")
    _validate(event)
    if _payload(event) != payload:
        raise ValueError("missing, unknown or noncanonical verification fields")
    return VerificationEntry(origin, repository, event, origin != session_id)


def encode_record(session_id: str, repository: str, record: Record) -> list[dict[str, Any]]:
    """Split results into individually bounded events before committing the final attempt."""
    events: list[Event] = []
    if isinstance(record, Attempt):
        events.extend(
            CommandEvent(record.task_id, record.contract_digest, record.run_id, command)
            for command in record.command_results
        )
        record = replace(record, command_results=())
    events.append(record)
    contents = []
    for event in events:
        content = {
            "version": 1,
            "origin": session_id,
            "repository": repository,
            "kind": _TYPES[type(event)],
            "data": _payload(event),
        }
        if decode_entry(json.dumps(content), session_id).event != event:
            raise ValueError("invalid verification event")
        contents.append(content)
    return contents


@dataclass(frozen=True)
class VerificationStatus:
    passing: bool = False
    attempt: Attempt | None = None
    review: Review | None = None


@dataclass(frozen=True)
class VerificationHistory:
    entries: tuple[VerificationEntry, ...]
    complete: bool

    def status(self, repository: str, task_id: str, digest: str, sha: str) -> VerificationStatus:
        """Fold only original events. A new start invalidates every prior result."""
        blocked = VerificationStatus()
        if not self.complete:
            return blocked
        contract = dispatch = start = attempt = review = None
        commands: list[CommandResult] = []
        runs: set[str] = set()
        for entry in self.entries:
            event = entry.event
            if entry.inherited or entry.repository != repository or event.task_id != task_id:
                continue
            if isinstance(event, Contract):
                if contract or not event.approval or event.digest != digest:
                    return blocked
                contract = event
                continue
            if not contract or not contract.approval or event.contract_digest != digest:
                return blocked
            if isinstance(event, Dispatch):
                if dispatch:
                    return blocked
                dispatch = event
                continue
            if not dispatch:
                return blocked
            if isinstance(event, AttemptStart):
                if event.run_id in runs or event.sequence != len(runs) + 1:
                    return blocked
                runs.add(event.run_id)
                start = event
                attempt = review = None
                commands.clear()
                continue
            if not start or event.run_id != start.run_id:
                return blocked
            if isinstance(event, CommandEvent):
                if attempt or event.command.index != len(commands):
                    return blocked
                commands.append(event.command)
            elif isinstance(event, Attempt):
                if (
                    attempt
                    or event.sequence != start.sequence
                    or event.sha != start.sha
                    or event.worker_session_id != dispatch.worker_session_id
                    or event.worker_vendor != dispatch.worker_vendor
                    or event.execution_tier != contract.approval.execution_tier
                ):
                    return blocked
                attempt = replace(event, command_results=tuple(commands))
            elif isinstance(event, Review):
                if not attempt or event.head_sha != attempt.sha:
                    return blocked
                review = event
            else:
                return blocked
        if not contract or not attempt:
            return blocked
        passing = (
            attempt.sha == sha
            and attempt.clean_tree is True
            and attempt.result == "pass"
            and len(commands) == len(contract.commands)
            and all(cmd.exit_code == 0 and cmd.outcome == "pass" for cmd in commands)
        )
        return VerificationStatus(passing, attempt, review)
