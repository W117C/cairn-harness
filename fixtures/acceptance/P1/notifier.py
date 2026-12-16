"""Unrelated notification formatter module."""


def build_digest(recipient: str, items: list[str]) -> str:
    header = f"To: {recipient}"
    body = "\n".join(f"- {item}" for item in items) if items else "(empty)"
    return f"{header}\n{body}"
