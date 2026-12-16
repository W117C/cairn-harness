# LMDB for Desktop Event Storage (`lmdb.md`)

- Source: `lmdb.md` (Desktop Storage Brief C)
- License: OpenLDAP Public License (permissive, BSD-like)

## Write Throughput & Storage Model
LMDB (Lightning Memory-Mapped Database) exposes a B+tree key-value store backed directly by `mmap` pages with zero-copy reads. Sequential key appends reach 150,000–250,000 key-value writes per second in batched transactions, with minimal ~100 KB binary footprint. However, keys and values are opaque byte slices, requiring custom binary/JSON serialization and manual secondary index maintenance.

## Query Capabilities
Zero-copy point lookups and prefix range scans (for example, scanning `session_id + seq_id`) execute in microseconds (~0.02 ms), outperforming SQL engines on raw key-prefix replay. LMDB provides NO built-in SQL engine, NO ad-hoc filtering, NO full-text search, and NO aggregation engine; every analytical query requires scanning keys in application code.

## Concurrency & Contention
LMDB uses MVCC (Multi-Version Concurrency Control) with lockless, wait-free multi-reader access across threads and processes, paired with a strict single-writer mutex. Writers never block readers, and readers never block writers, but concurrent writers strictly block behind the single write lock. Additionally, on macOS/desktop filesystems, `mmap` virtual address pre-sizing (`mapsize`) and crash durability semantics require careful capacity management, and long-lived read transactions can prevent page reclamation (causing file bloat).

## Suitability Summary
Optimal for ultra-low-latency key-prefix event replay and embedded caches, provided the application owns schema encoding, single-writer serialization, and query logic.
