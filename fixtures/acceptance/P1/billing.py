"""Unrelated billing helper module."""


def calculate_tax(amount_cents: int, rate_bps: int = 600) -> int:
    if amount_cents < 0:
        raise ValueError("amount_cents must be non-negative")
    return (amount_cents * rate_bps + 5000) // 10000


def format_invoice_line(label: str, total_cents: int) -> str:
    return f"{label}: ${total_cents / 100:.2f}"
