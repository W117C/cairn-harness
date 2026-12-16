"""Customer CSV importer module."""


def parse_customers(text: str) -> list[tuple[str, int]]:
    """Parse customer CSV lines into (name, amount) tuples.

    Each non-empty line contains `<name>,<amount>`.
    Names may be unquoted (Alice Lee,300), quoted with commas ("Zhang, San",100),
    or contain backslash-escaped quotes ("O\\"Brien, Pat",250).
    """
    rows: list[tuple[str, int]] = []
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        # BUG: naive split breaks customer names that contain commas or escaped quotes
        parts = line.split(",")
        name = parts[0].strip().strip('"')
        amount = int(parts[1].strip())
        rows.append((name, amount))
    return rows
