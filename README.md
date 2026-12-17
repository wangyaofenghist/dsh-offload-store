# dsh-offload-store

DeepSeek Harness plugin: large tool results are stored in a local, searchable SQLite database; the model sees a short stub with the head of the output and how to get the rest back with `offload_search` / `offload_read`.

```text
[offloaded 3f9c1a2b: bash produced 184201 characters; showing the first 20 lines]
npm test … FAIL src/x.test.ts
Full output is stored locally. Use offload_search("keyword") to find it or
offload_read("3f9c1a2b", offset, limit) to read it back.
```

## Relationship to the built-in spill

The harness already offers opt-in result spilling (`dsh-spill-policy` with `maxInlineTokens`): it replaces an oversized text result with a head/tail preview plus a **file path**, and the model reads or greps that file with its ordinary file tools.

This plugin is the searchable variant: offloaded text goes into a per-project SQLite database instead of loose files, `offload_search` matches across every offloaded result at once, and `offload_read` pages through the original by line. If you already mount `dsh-spill-policy`, you probably do not need this plugin unless you want cross-result search.

## Install

```sh
dsh plugin --profile web add github:wangyaofenghist/dsh-offload-store
```

Restart `dsh web`. The bundle inserts the plugin into the profile. To switch it off without uninstalling, add to the profile's own `cordis.patch.yml`:

```yaml
- id: dsh-offload-store
  disabled: true
```

Requires Node 24 (uses the built-in `node:sqlite`; no native dependencies, no build step). Node prints an `ExperimentalWarning` for `node:sqlite`.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `offload.threshold` | `16384` | Character count above which a result is offloaded. `0` disables offloading. |
| `stub.lines` | `20` | Lines of the original kept in the stub. |
| `store.dir` | `.dsh-offload` | Directory for `store.db`, relative to the session working directory. `<cwd>/.dsh-offload` means the same place. |

## What the model gets

- `offload_search(query, limit?)` — keyword/phrase search over every offloaded result (SQLite FTS5); returns id, tool name, character count, and a snippet (default 5).
- `offload_read(id, offset?, limit?)` — returns the requested line range by line number and says how many lines remain (default 200 from line 0).

The stub is only produced when the final model-facing text content is above the threshold; non-text blocks (images) pass through untouched. Any storage failure keeps the original result (`fail-open`).

## Demo and tests

```sh
node demo.mjs      # stores a ~450 KB bash output, shows the stub, searches, reads back, verifies bytes
node --test test/*.mjs
```

## Known limitations

- Text only: offloaded content is the concatenated text blocks; images are not stored.
- The whole text block set is replaced by one stub; there is no head/tail token budget (that is what `dsh-spill-policy` does).
- `node:sqlite` is experimental in Node 24; the API may change.
- The database is per project directory (`.dsh-offload/store.db`) and is not cleaned up automatically.