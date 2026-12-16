"""Unrelated metrics counter helper module."""


class CounterRegistry:
    def __init__(self) -> None:
        self._counts: dict[str, int] = {}

    def inc(self, name: str, delta: int = 1) -> int:
        next_val = self._counts.get(name, 0) + delta
        self._counts[name] = next_val
        return next_val

    def snapshot(self) -> dict[str, int]:
        return dict(self._counts)
