"""Immutable Polly verification records and the v1 contract wire format."""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import asdict, dataclass
from datetime import datetime
from typing import Literal


def validate_sha(value: object) -> str:
    """Require a full lowercase Git commit SHA without trimming it."""
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{40}", value):
        raise ValueError("sha must be 40 lowercase hex characters")
    return value


def _validate_text(name: str, value: object) -> None:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{name} must be a nonblank string")
    # Escaped lone surrogates can survive JSON decoding but are invalid in JCS.
    value.encode("utf-8")


ExecutionTier = Literal["worktree", "tamper_resistant"]


@dataclass(frozen=True)
class Approval:
    """Server-recorded approval issued after the contract digest is known."""

    approval_id: str
    approver: str
    execution_tier: ExecutionTier

    def __post_init__(self) -> None:
        _validate_text("approval_id", self.approval_id)
        _validate_text("approver", self.approver)
        if self.execution_tier not in ("worktree", "tamper_resistant"):
            raise ValueError("unknown execution_tier")


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate JSON key")
    return result


@dataclass(frozen=True)
class Contract:
    """The ordered checks for a task, with optional approval outside the digest."""

    task_id: str
    acceptance: str
    commands: tuple[str, ...]
    version: int = 1
    approval: Approval | None = None

    def __post_init__(self) -> None:
        if type(self.version) is not int or self.version != 1:
            raise ValueError("unsupported contract version")
        if not isinstance(self.task_id, str) or not re.fullmatch(
            r"[a-z0-9][a-z0-9_-]{0,63}", self.task_id
        ):
            raise ValueError("invalid task_id")
        _validate_text("acceptance", self.acceptance)
        if not isinstance(self.commands, tuple) or not self.commands:
            raise ValueError("commands must be a nonempty tuple")
        for command in self.commands:
            _validate_text("command", command)
        if self.approval is not None and not isinstance(self.approval, Approval):
            raise ValueError("invalid approval")

    @property
    def digest(self) -> str:
        """SHA-256 of the RFC 8785 subset used by v1.

        The fixed ASCII keys sort identically by code point and UTF-16.
        Compact JSON with literal Unicode gives JCS string escaping and
        preserves array order. The only number allowed is integer 1.
        """
        body = {
            "version": self.version,
            "task_id": self.task_id,
            "acceptance": self.acceptance,
            "commands": self.commands,
        }
        canonical = json.dumps(body, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        return hashlib.sha256(canonical.encode("utf-8")).hexdigest()

    def dumps(self) -> str:
        """Encode the contract, its digest and any approval as JSON."""
        return json.dumps({**asdict(self), "digest": self.digest}, ensure_ascii=False)

    @classmethod
    def loads(cls, text: str | bytes) -> Contract:
        """Reject ambiguous or malformed records and verify the supplied digest."""
        data = json.loads(text, object_pairs_hook=_unique_object)
        if not isinstance(data, dict):
            raise ValueError("expected a contract object")
        approval = data.pop("approval", None)
        if set(data) != {"version", "task_id", "acceptance", "commands", "digest"}:
            raise ValueError("missing or unknown contract key")
        if approval is not None:
            if not isinstance(approval, dict) or set(approval) != {
                "approval_id",
                "approver",
                "execution_tier",
            }:
                raise ValueError("missing or unknown approval key")
            approval = Approval(**approval)
        if not isinstance(data["commands"], list):
            raise ValueError("commands must be an array")
        contract = cls(
            task_id=data["task_id"],
            acceptance=data["acceptance"],
            version=data["version"],
            commands=tuple(data["commands"]),
            approval=approval,
        )
        if contract.digest != data["digest"]:
            raise ValueError("contract digest mismatch")
        return contract


@dataclass(frozen=True)
class CommandResult:
    """One command slot, with null metrics and log reference when skipped."""

    index: int
    exit_code: int | None
    duration_ms: int | None
    log_ref: str | None
    outcome: str


@dataclass(frozen=True)
class Attempt:
    """Evidence from one run in the owning session and repository."""

    run_id: str
    sequence: int
    task_id: str
    contract_digest: str
    sha: str
    clean_tree: bool | None
    runner_id: str
    execution_tier: ExecutionTier
    worker_session_id: str
    worker_vendor: str
    timestamp: datetime
    result: str
    command_results: tuple[CommandResult, ...]
