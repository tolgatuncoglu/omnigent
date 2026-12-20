"""Polly verification must remain unavailable on a default agent."""

from omnigent.spec.types import AgentSpec
from omnigent.tools import ToolManager
from omnigent.tools.builtins import INSTANTIABLE_BUILTINS


def test_verification_tools_are_disabled_by_default() -> None:
    names = ToolManager(AgentSpec(spec_version=1, skills_filter="none")).get_tool_names()
    assert "sys_journal_read" in names
    assert not {
        name for name in INSTANTIABLE_BUILTINS.union(names) if name.startswith("sys_verify_")
    }
