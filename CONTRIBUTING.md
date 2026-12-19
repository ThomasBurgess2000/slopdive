# Contributing to Slopdive

Contributions from people working with Codex are welcome. You are responsible for reviewing the change, its provenance and the tests before sharing it.

## Getting started

Read [AGENTS.md](AGENTS.md), [development](docs/DEVELOPMENT.md) and [porting](docs/PORTING.md). Use a fresh clone and a small branch focused on one issue.

```sh
git switch -c codex/desktop-compatibility
python3 -IB scripts/compatibility.py
pnpm run check
pnpm test
```

When using a source snapshot without Git metadata, initialize a local repository and commit the unmodified snapshot first. Record the snapshot version so the maintainer knows your starting point. The installer archive is generated from these sources. Make changes in the source checkout.

## Submit for review

Review your public Git identity first. Stage only the intended paths. Inspect the actual diff, filenames, commit messages and commit author fields. Ensure tests contain synthetic data. Do not add credentials, machine-specific paths, personal information or upstream application files.

When a public upstream exists, fork it, push your topic branch to **your fork** and open a draft pull request. For an offline contribution, commit the change and generate a patch against your local base branch.

```sh
git diff --check main...HEAD
git diff --stat main...HEAD
git format-patch --stdout main..HEAD > ../slopdive-change.patch
```

Inspect the patch including its email headers before choosing how to send it. Codex should obtain explicit approval before transmitting anything. Include the information in the [review template](.github/PULL_REQUEST_TEMPLATE.md). A maintainer can review with `git apply --stat` and import the reviewed series on a new branch with `git am`.

By submitting a contribution, confirm that you can share it under the project's MIT license. Describe any third-party inputs and preserve applicable notices. Report sensitive issues privately using [SECURITY.md](SECURITY.md).
