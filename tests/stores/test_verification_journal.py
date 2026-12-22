"""Private verification persistence against a migrated session database."""

from __future__ import annotations

import json
import random
from dataclasses import replace
from datetime import UTC, datetime

import pytest
from sqlalchemy import delete, select, update

from omnigent.db import compression
from omnigent.db.db_models import SqlSessionJournalEntry
from omnigent.db.utils import get_or_create_engine
from omnigent.entities.session_journal import (
    InvalidJournalEntryError,
    JournalEntryTooLargeError,
    JournalFullError,
)
from omnigent.entities.verification import Approval, Attempt, CommandResult, Contract
from omnigent.entities.verification_records import (
    AttemptStart,
    Dispatch,
    Review,
    VerificationHistory,
    VerificationStatus,
    encode_record,
)
from omnigent.stores import session_journal_store
from omnigent.stores.conversation_store.sqlalchemy_store import SqlAlchemyConversationStore
from omnigent.stores.session_journal_store import SessionJournalStore

OWNER = "a" * 32
REPO = "org/project"
SHA = "b" * 40
NOW = datetime(2026, 1, 1, tzinfo=UTC)
CONTRACT = Contract(
    "task",
    "Preserve whitespace.\n",
    ("first", "second"),
    approval=Approval("id", "human", "worktree"),
)
DIGEST = CONTRACT.digest
DISPATCH = Dispatch("task", DIGEST, "tree", "branch", "worker", "vendor", 1)
START = AttemptStart("task", DIGEST, "run", 1, SHA)
RESULT = CommandResult(0, 0, 123, "log", "pass")
FINAL = Attempt(
    "run",
    1,
    "task",
    DIGEST,
    SHA,
    True,
    "runner",
    "worktree",
    "worker",
    "vendor",
    NOW,
    "pass",
    (RESULT, replace(RESULT, index=1)),
)
REVIEW = Review(
    "task", DIGEST, "run", "c" * 40, SHA, "diff", "reviewer", "other", "approved", "message", NOW
)


@pytest.fixture
def journal(db_uri: str) -> SessionJournalStore:
    SqlAlchemyConversationStore(db_uri).create_conversation(conversation_id=OWNER)
    return SessionJournalStore(db_uri)


def _history(journal: SessionJournalStore, owner: str = OWNER) -> VerificationHistory:
    return journal.read_verification(owner, caller_session_id=owner)


def _status(journal: SessionJournalStore, owner: str = OWNER) -> VerificationStatus:
    return _history(journal, owner).status(REPO, "task", DIGEST, SHA)


def _start(journal: SessionJournalStore) -> None:
    for record in (CONTRACT, DISPATCH, START):
        journal.append_verification(OWNER, REPO, record)


def test_typed_round_trip_and_scope(journal: SessionJournalStore, db_uri: str) -> None:
    _start(journal)
    journal.append_verification(OWNER, REPO, FINAL)
    assert _status(journal) == VerificationStatus(True, FINAL, None)
    journal.append_verification(OWNER, REPO, REVIEW)
    history = _history(SessionJournalStore(db_uri))
    assert [entry.event for entry in history.entries[:3]] == [CONTRACT, DISPATCH, START]
    assert all(not entry.inherited for entry in history.entries)
    assert len(history.entries) == 7
    assert history.status(REPO, "task", DIGEST, SHA) == VerificationStatus(True, FINAL, REVIEW)
    assert not history.status("other", "task", DIGEST, SHA).passing
    assert not history.status(REPO, "other", DIGEST, SHA).passing
    assert not history.status(REPO, "task", "0" * 64, SHA).passing
    assert not history.status(REPO, "task", DIGEST, "0" * 40).passing
    with pytest.raises(PermissionError):
        journal.read_verification(OWNER, caller_session_id="d" * 32)
    assert not journal.list_entries(OWNER).entries
    with pytest.raises(ValueError):
        journal.list_entries(OWNER, kind="verification")
    with get_or_create_engine(db_uri).connect() as conn:
        private_id = conn.scalar(
            select(SqlSessionJournalEntry.id).where(
                SqlSessionJournalEntry.conversation_id == OWNER
            )
        )
    assert journal.get_entry(OWNER, private_id) is None


def test_forged_note_cannot_supply_a_missing_final(journal: SessionJournalStore) -> None:
    _start(journal)
    payload = encode_record(OWNER, REPO, FINAL)[-1]
    for kind in ("note", "status", "plan", "verification"):
        with pytest.raises(InvalidJournalEntryError):
            journal.append(OWNER, kind, payload, idempotency_key="forged")
    note = journal.append(OWNER, "note", {"body": json.dumps(payload)}, idempotency_key="text")
    assert note.entry.kind == "note"
    assert not _status(journal).passing


def test_inherited_evidence_never_authorizes(journal: SessionJournalStore, db_uri: str) -> None:
    _start(journal)
    journal.append_verification(OWNER, REPO, FINAL)
    journal.append_verification(OWNER, REPO, REVIEW)
    conversations = SqlAlchemyConversationStore(db_uri)
    fork = conversations.fork_conversation(OWNER)
    nested = conversations.fork_conversation(fork.id)
    for owner in (fork.id, nested.id):
        history = _history(journal, owner)
        assert history.complete and history.entries
        assert all(entry.inherited and entry.origin == OWNER for entry in history.entries)
        assert not _status(journal, owner).passing
        journal.append_verification(owner, REPO, FINAL)
        assert not _status(journal, owner).passing
    assert _status(journal).passing


def test_full_journal_and_failed_batch(
    journal: SessionJournalStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    _start(journal)
    monkeypatch.setattr(session_journal_store, "JOURNAL_MAX_ENTRIES", 5)
    with pytest.raises(JournalFullError):
        journal.append_verification(OWNER, REPO, FINAL)
    assert len(_history(journal).entries) == 3
    monkeypatch.setattr(session_journal_store, "JOURNAL_MAX_ENTRIES", 7)
    journal.append_verification(OWNER, REPO, FINAL)
    assert _status(journal).passing
    journal.append(OWNER, "note", {"body": "full"}, idempotency_key="full")
    assert not _status(journal).passing
    with pytest.raises(JournalFullError):
        journal.append_verification(OWNER, REPO, REVIEW)


def test_oversize_does_not_truncate(journal: SessionJournalStore) -> None:
    noise = random.Random(1).randbytes(40000).hex()
    with pytest.raises(JournalEntryTooLargeError):
        journal.append_verification(OWNER, REPO, replace(CONTRACT, acceptance=noise))
    _start(journal)
    with pytest.raises(JournalEntryTooLargeError):
        journal.append_verification(OWNER, REPO, replace(FINAL, runner_id=noise))
    assert len(_history(journal).entries) == 3
    assert not _status(journal).passing


def test_missing_final_after_retry_invalidates_pass(journal: SessionJournalStore) -> None:
    _start(journal)
    journal.append_verification(OWNER, REPO, FINAL)
    journal.append_verification(OWNER, REPO, replace(START, sequence=2, run_id="retry"))
    assert not _status(journal).passing


@pytest.mark.parametrize(
    "fault", ["digest", "unknown", "version", "suffix", "gap", "corrupt", "duplicate"]
)
def test_corrupt_or_truncated_snapshot_is_blocked(
    journal: SessionJournalStore, db_uri: str, fault: str
) -> None:
    _start(journal)
    journal.append_verification(OWNER, REPO, FINAL)
    assert _status(journal).passing
    if fault == "suffix":
        journal.append_verification(OWNER, REPO, replace(START, sequence=2, run_id="retry"))
    table = SqlSessionJournalEntry
    with get_or_create_engine(db_uri).begin() as conn:
        if fault in ("suffix", "gap"):
            conn.execute(
                delete(table).where(
                    table.conversation_id == OWNER,
                    table.position == (6 if fault == "suffix" else 1),
                )
            )
        else:
            content = encode_record(OWNER, REPO, CONTRACT)[0]
            if fault == "digest":
                content["data"]["acceptance"] = "changed"
            if fault == "unknown":
                content["kind"] = "future"
            if fault == "version":
                content["version"] = 2
            raw = json.dumps(content)
            if fault == "duplicate":
                raw = '{"version":1,' + raw[1:]
            conn.execute(
                update(table)
                .where(table.conversation_id == OWNER, table.position == 0)
                .values(content=b"bad" if fault == "corrupt" else compression.encode(raw))
            )
    assert not _history(journal).complete
    assert not _status(journal).passing


@pytest.mark.parametrize(
    "attempt",
    [
        replace(FINAL, clean_tree=None),
        replace(FINAL, worker_vendor="other"),
        replace(FINAL, execution_tier="tamper_resistant"),
        replace(FINAL, result="blocked"),
        replace(FINAL, command_results=(RESULT,)),
        replace(FINAL, command_results=FINAL.command_results[::-1]),
        replace(FINAL, command_results=(replace(RESULT, exit_code=1), FINAL.command_results[1])),
    ],
)
def test_invalid_evidence_cannot_pass(journal: SessionJournalStore, attempt: Attempt) -> None:
    _start(journal)
    journal.append_verification(OWNER, REPO, attempt)
    assert not _status(journal).passing
