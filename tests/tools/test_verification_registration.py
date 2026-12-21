"""Polly verification must remain unavailable on a default agent."""

from omnigent.spec.types import AgentSpec
from omnigent.tools import ToolManager

_VERIFICATION_TOOLS = {"sys_verify_freeze", "sys_verify_run", "sys_verify_status"}


def test_verification_tools_are_disabled_by_default() -> None:
    names = ToolManager(AgentSpec(spec_version=1, skills_filter="none")).get_tool_names()
    assert "sys_journal_read" in names
    # Once tool_groups.verification exists, also check that opting in adds exactly this set.
    assert _VERIFICATION_TOOLS.isdisjoint(names)
    assert not {name for name in names if "verif" in name.casefold()}
