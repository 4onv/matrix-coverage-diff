# Matrix Coverage Diff

**Which CI jobs did that matrix edit actually remove?** Compare two resolved GitHub Actions matrices and fail CI if a required combination disappears.

In the synthetic demo, the matrix still has four jobs. It drops Windows with Node.js 22 and adds macOS with Node.js 24. A requirement for Windows with Node.js 22 catches the coverage loss.

## Try it

Download [matrix-coverage-diff.mjs](https://github.com/4onv/matrix-coverage-diff/releases/latest/download/matrix-coverage-diff.mjs) and run it with Node.js 22 or later. It has no dependencies and reads files locally.

```sh
node matrix-coverage-diff.mjs demo
```

```text
Synthetic example
Jobs: 4 → 4
- {"node":22,"os":"windows-latest"} × 1
+ {"node":24,"os":"macos-latest"} × 1
Missing required variant {"os":"windows-latest","node":22}
Gate: fail
```

## Check a change

Save the resolved JSON object for one job's `strategy.matrix` before and after the edit. For a dynamic matrix produced by `fromJSON`, save the JSON emitted by the producer for the same input scenario. To try the check in a clone, use the bundled synthetic files.

```sh
node matrix-coverage-diff.mjs diff examples/before.json examples/after.json --by os,node --require examples/required.json
```

The required file is a JSON array. Each object must match at least one job in the after matrix, and it can list just the fields that matter. For example, `[{"os":"windows-latest","node":22}]` requires those two values in the **same** job.

- Omit `--by` to compare complete rows. Use `--by os,node` to compare job counts for those fields and ignore metadata changes in the diff. Requirements still see complete rows.
- Add `--fail-on-drop` to fail if any compared variant loses jobs, even if other variants are added.
- Add `--json` for a versioned report with added and removed counts, unmet rules, and the gate outcome.
- Run `node matrix-coverage-diff.mjs expand examples/after.json` to inspect the resolved rows.

The command exits **0** for a passing comparison, **1** for a failed gate, and **2** for an invalid input or argument. A report-only diff succeeds even if it shows changes. The bundled `demo` exits 0 after displaying its illustrative failure.

## Format and scope

Input supports literal string, number, and boolean values, Cartesian axes, partial `exclude` rules, and `include` entries. Exclusions filter the original rows. Includes may extend compatible remaining rows or add separate rows. Matches use exact JSON scalar types and case, and multiplicities are preserved. Projected fields must exist in every compared row. Inputs are limited to 1 MiB per file and 256 combinations during expansion.

This first version consumes resolved scalar matrix JSON. YAML parsing, nested objects, expression evaluation, workflow triggers, and job-level conditions are outside its scope. A result describes the matrix plan. Runner availability and step outcomes require a workflow run.

Run `node --test` for the local suite. CI also compares an expanded fixture against a real GitHub Actions matrix with exclusions and include overrides. [Matrix rules](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/run-job-variations) · [Research and alternatives](docs/research-2026-11-30.md)
