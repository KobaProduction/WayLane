"""
WayLane CLI Package

A modern, type-safe CLI built with Typer for managing WayLane instances.
"""

from pydantic import ValidationError
from rich.console import Console
from rich.table import Table

from app.admin_access.adapters.directory_service import AdminOperation
from app.operator_context.adapters import BaseOperation, OperatorType
from app.subscription.adapters.management import SubscriptionManagementOperation

# Initialize console for rich output
console = Console()


def get_admin_operation() -> AdminOperation:
    """Get admin operation instance."""
    return AdminOperation(BaseOperation(OperatorType.CLI), lambda: SubscriptionManagementOperation(OperatorType.CLI))


class BaseCLI:
    """Base class for CLI operations."""

    def __init__(self):
        self.console = console

    def create_table(self, title: str, columns: list) -> Table:
        """Create a rich table with given columns."""
        table = Table(title=title)
        for column in columns:
            table.add_column(column["name"], style=column.get("style", "white"))
        return table

    def format_cli_validation_error(self, errors: ValidationError):
        for error in errors.errors():
            for err in error["msg"].split(";"):
                self.console.print(f"[red]Error: {err}[/red]")
