# SQLite for Desktop Event Storage (`sqlite.md`)

- Source: `sqlite.md` (Desktop Storage Brief A)
- License: Public Domain (`blessing` / zero copyleft obligations)

## Write Throughput & Storage Model
SQLite stores rows in a single cross-platform B-tree database file. With `PRAGMA journal_mode=WAL` and `synchronous=NORMAL`, batched transactions sustain approximately 45,000–60,000 event inserts per second on NVMe SSDs, whereas unbatched autocommit inserts drop to roughly 1,200 inserts per second due to fsync barriers. The embedded footprint adds ~900 KB to the desktop binary.

## Query Capabilities
Full SQL-92/SQLite dialect support including secondary B-tree indexes, JSON1 path extraction, FTS5 full-text search, and window functions. Point lookups by `session_id` or `event_id` complete in under 0.2 ms for 1 million rows. Complex multi-table analytical aggregations across 10 million rows take ~850 ms because row-oriented pages must be scanned sequentially.

## Concurrency & Contention
SQLite WAL allows readers and a single writer to operate concurrently without blocking each other. Brief A claims that WAL mode eliminates write contention for multi-worker desktop agents and supports seamless concurrent multi-process writes without application-level queuing. However, only one write transaction can hold the WAL write lock at any instant; under bursty parallel subagent writes without busy timeouts, `SQLITE_BUSY` errors occur unless writes are serialized through a single writer queue.

## Suitability Summary
Best balanced choice for mixed OLTP point reads, metadata indexing, and moderate append rates when paired with a single-writer queue or batched commits in a desktop app.
