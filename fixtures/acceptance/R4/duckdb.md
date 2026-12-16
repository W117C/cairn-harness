# DuckDB for Desktop Event Storage (`duckdb.md`)

- Source: `duckdb.md` (Desktop Storage Brief B)
- License: MIT License

## Write Throughput & Storage Model
DuckDB uses a columnar, vectorized storage engine optimized for bulk appends and analytical compression. Bulk `COPY` or batched 10,000-row inserts reach 400,000+ events per second, while single-row event-by-event inserts suffer high per-transaction overhead (~300–500 rows/sec) and write amplification on row-group checkpoints. Binary size is significantly larger (~25–35 MB).

## Query Capabilities
Exceptional analytical SQL performance: columnar projection pushdown, SIMD vectorized execution, Parquet/JSON direct scanning, and complex window/percentile aggregations over 10 million events complete in ~35 ms (over 20× faster than row-oriented stores). Point updates or single-key lookups are slower (~3–8 ms) compared to B-tree or LMDB key-value indexes.

## Concurrency & Contention (Contradiction Note)
DuckDB enforces a strict single-writer process lock on the database file: two independent processes cannot open the same DuckDB file in read-write mode simultaneously. Brief B directly contradicts Brief A's claim that embedded SQL engines allow seamless concurrent multi-process writes, noting that both SQLite WAL and DuckDB serialize writes to a single active writer (with DuckDB forbidding multi-process read-write sharing altogether unless read-only).

## Suitability Summary
Strong for offline telemetry analytics, cost/latency rollups, and columnar Parquet export; poorly suited as a high-frequency single-event append log or multi-process operational store.
