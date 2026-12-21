"""Wire compatibility and validation for Polly verification contracts."""

from __future__ import annotations

import json
from dataclasses import FrozenInstanceError, replace
from datetime import UTC, datetime

import pytest

from omnigent.entities.verification import Approval, Attempt, Contract, validate_sha

_CONTRACT = Contract("task_1", " café\n", (' echo "ok" ', "pytest -q"))
_APPROVAL = Approval("decision", "reviewer", "worktree")


def test_known_digest_and_key_order() -> None:
    # Independently hashed from JSON.stringify with keys in JCS order.
    expected = "516b0238b2f02ba35d70d1a209234d2cc84554a3f172f25deb421d31836c719c"
    assert _CONTRACT.digest == expected
    data = json.loads(_CONTRACT.dumps())
    del data["approval"]
    assert Contract.loads(json.dumps(dict(reversed(data.items())))) == _CONTRACT
    assert Contract.loads(json.dumps(data, sort_keys=True)) == _CONTRACT


def test_canonical_control_and_unicode_bytes() -> None:
    contract = Contract("edge", "\\\t\u001f\u007f\u2028😀", ("true",))
    # JCS escapes the backslash and C0 controls, leaving DEL and higher scalars literal.
    expected = (
        rb'{"acceptance":"\\\t\u001f'
        b"\x7f\xe2\x80\xa8\xf0\x9f\x98\x80"
        b'","commands":["true"],"task_id":"edge","version":1}'
    )
    assert contract.canonical_bytes() == expected
    assert contract.digest == "5835b3a3520b2c1012f3a4aec2c3c3c253f4ef4040a640e4eeaf0479fd34e7f2"


@pytest.mark.parametrize("token", ["NaN", "Infinity", "-Infinity"])
def test_nonfinite_numbers_rejected_during_parsing(token: str) -> None:
    with pytest.raises(ValueError, match="invalid JSON constant"):
        Contract.loads('{"version":' + token + "}")


def test_approval_does_not_change_digest() -> None:
    approved = replace(_CONTRACT, approval=_APPROVAL)
    assert approved.digest == _CONTRACT.digest
    assert Contract.loads(approved.dumps().encode()) == approved
    assert Contract.loads(_CONTRACT.dumps()) == _CONTRACT


@pytest.mark.parametrize("field", ["commands", "approval", "acceptance"])
def test_contract_is_immutable(field: str) -> None:
    with pytest.raises(FrozenInstanceError):
        setattr(_CONTRACT, field, None)


def test_exact_text_and_command_order_are_bound_to_digest() -> None:
    loaded = Contract.loads(_CONTRACT.dumps())
    assert loaded.acceptance == " café\n"
    assert loaded.commands == (' echo "ok" ', "pytest -q")
    for changed in (
        replace(loaded, acceptance="edited"),
        replace(loaded, acceptance=loaded.acceptance.strip()),
        replace(loaded, commands=loaded.commands[::-1]),
        replace(loaded, commands=(loaded.commands[0].strip(), loaded.commands[1])),
        replace(loaded, task_id="task_2"),
    ):
        assert changed.digest != loaded.digest
        data = json.loads(changed.dumps())
        data["digest"] = loaded.digest
        with pytest.raises(ValueError, match="digest mismatch"):
            Contract.loads(json.dumps(data))


@pytest.mark.parametrize("task_id", ["a", "0-test_1", "x" * 64])
def test_valid_task_id(task_id: str) -> None:
    assert replace(_CONTRACT, task_id=task_id).task_id == task_id


@pytest.mark.parametrize(
    "task_id", ["", "-a", "_a", "../x", "a/b", "a;id", "a$(id)", "a b", "a\n", "A", "é", "x" * 65]
)
def test_invalid_task_id(task_id: str) -> None:
    with pytest.raises(ValueError, match="task_id"):
        replace(_CONTRACT, task_id=task_id)


def test_full_sha() -> None:
    sha = "0123456789abcdef" * 2 + "01234567"
    assert validate_sha(sha) == sha


@pytest.mark.parametrize("sha", ["a" * 39, "A" * 40, "a" * 40 + "\n", "g" * 40, "f" * 41, None])
def test_invalid_sha(sha: object) -> None:
    with pytest.raises(ValueError, match="sha"):
        validate_sha(sha)


@pytest.mark.parametrize(
    ("key", "value", "error"),
    [
        ("version", 2, "version"),
        ("version", True, "version"),
        ("version", 1.0, "version"),
        ("version", "1", "version"),
        ("acceptance", "  \t", "acceptance"),
        ("acceptance", None, "acceptance"),
        ("commands", [], "nonempty"),
        ("commands", "true", "array"),
        ("commands", ["true", " \n"], "command"),
        ("commands", [""], "command"),
        ("commands", [1.5], "command"),
        ("digest", "0" * 64, "digest mismatch"),
        ("unknown", 1, "unknown"),
    ],
)
def test_invalid_record(key: str, value: object, error: str) -> None:
    data = json.loads(_CONTRACT.dumps())
    data[key] = value
    with pytest.raises(ValueError, match=error):
        Contract.loads(json.dumps(data))


@pytest.mark.parametrize("key", ["version", "task_id", "acceptance", "commands", "digest"])
def test_required_keys(key: str) -> None:
    data = json.loads(_CONTRACT.dumps())
    del data[key]
    with pytest.raises(ValueError, match="missing"):
        Contract.loads(json.dumps(data))


@pytest.mark.parametrize("key", ["approval_id", "approver", "execution_tier", "extra"])
def test_invalid_approval(key: str) -> None:
    data = json.loads(replace(_CONTRACT, approval=_APPROVAL).dumps())
    data["approval"][key] = " "
    with pytest.raises(ValueError, match=key if key != "extra" else "unknown"):
        Contract.loads(json.dumps(data))
    if key != "extra":
        del data["approval"][key]
        with pytest.raises(ValueError, match="missing"):
            Contract.loads(json.dumps(data))


@pytest.mark.parametrize("key", ["version", "approver"])
def test_duplicate_keys_at_each_depth(key: str) -> None:
    text = replace(_CONTRACT, approval=_APPROVAL).dumps()
    with pytest.raises(ValueError, match="duplicate"):
        Contract.loads(text.replace(f'"{key}":', f'"{key}": null, "{key}":'))


def test_unpaired_surrogate_is_invalid_unicode() -> None:
    with pytest.raises(UnicodeEncodeError):
        replace(_CONTRACT, acceptance="bad\ud800")


@pytest.fixture
def attempt() -> Attempt:
    return Attempt(
        run_id="run-1",
        sequence=1,
        task_id=_CONTRACT.task_id,
        contract_digest=_CONTRACT.digest,
        sha="a" * 40,
        clean_tree=True,
        runner_id="runner",
        execution_tier="worktree",
        worker_session_id="worker",
        worker_vendor="vendor",
        timestamp=datetime(2026, 1, 1, tzinfo=UTC),
        result="blocked",
        command_results=(),
    )


@pytest.mark.parametrize("sha", ["a" * 39, "A" * 40, "a" * 40 + "\n"])
def test_attempt_rejects_invalid_sha(attempt: Attempt, sha: str) -> None:
    with pytest.raises(ValueError, match="sha"):
        replace(attempt, sha=sha)


@pytest.mark.parametrize("digest", ["a" * 63, "a" * 65, "A" * 64, "g" * 64, "a" * 64 + "\n"])
def test_attempt_rejects_invalid_digest(attempt: Attempt, digest: str) -> None:
    with pytest.raises(ValueError, match="contract_digest"):
        replace(attempt, contract_digest=digest)
