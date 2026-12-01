# Context Quality Paired Evaluation

Generated: 2026-11-30T11:33:56.873Z

| Case | Arm | Hit | Tokens | Latency ms | Failed | Unknown |
|---|---|---:|---:|---:|---:|---|
| paraphrase-runbook | lexical | false | 0.0 | 0.177 | false | non-real-provider semantic quality |
| paraphrase-runbook | hybrid | true | 9.0 | 0.243 | false | non-real-provider semantic quality |
| compacted-tool-fact | history | true | 4.0 | 0.137 | false | non-real-provider semantic quality |
| compaction-success | sync | true | 17.0 | 1.404 | false | non-real-provider semantic quality |
| compaction-success | prediction | true | 17.0 | 0.043 | false | candidate-build-latency-excluded-from-request; non-real-provider semantic quality |
| compaction-failure | sync | false | 0.0 | 1.142 | true | summarizer-failed; non-real-provider semantic quality |
| compaction-failure | prediction | false | 0.0 | 1.157 | true | summarizer-failed; non-real-provider semantic quality |

## Summary

```json
{
  "total": 7,
  "hits": 4,
  "failed": 2,
  "byArm": {
    "lexical": {
      "total": 1,
      "hits": 0,
      "failed": 0,
      "avgReturnedTokens": 0,
      "avgLatencyMs": 0.1772500000000008
    },
    "hybrid": {
      "total": 1,
      "hits": 1,
      "failed": 0,
      "avgReturnedTokens": 9,
      "avgLatencyMs": 0.24291599999999391
    },
    "history": {
      "total": 1,
      "hits": 1,
      "failed": 0,
      "avgReturnedTokens": 4,
      "avgLatencyMs": 0.13658400000001336
    },
    "sync": {
      "total": 2,
      "hits": 1,
      "failed": 1,
      "avgReturnedTokens": 8.5,
      "avgLatencyMs": 1.2727705000000071
    },
    "prediction": {
      "total": 2,
      "hits": 1,
      "failed": 1,
      "avgReturnedTokens": 8.5,
      "avgLatencyMs": 0.6001875000000041
    }
  }
}
```
