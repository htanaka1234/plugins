# Upstream pstack releases

[Sync and release pstack](https://github.com/htanaka1234/plugins/actions/workflows/pstack-sync.yml) checks `cursor/plugins` main at 00:23, 06:23, 12:23 and 18:23 UTC. A run takes the latest pstack tree at the start of the check. Multiple upstream commits may land in one release. An unchanged tree produces no commit or release.

Use **Run workflow** on the fork's **main** branch.

| Mode | Behavior |
| --- | --- |
| `check` (manual default) | Check real upstream and build and validate any pending update without publishing. |
| `rehearse` | Create a local synthetic upstream change. Run the same build and tests and push twice to a disposable local Git repository to check retry behavior. No GitHub write permissions. |
| `publish` (scheduled default) | Release a real upstream change only after both validation jobs succeed. |

## What changes

The sync compares the locked upstream commit with the fork before replacing `pstack/` and the specific `cursor-team-kit` inputs in [the lock](../../../adapters/codex/upstream.lock.json). Keep customizations in the fork's adapters and generators. Changes to other upstream plugins, workflows and scripts are never merged. Direct fork edits to imported paths, unexpected generated drift, invalid source trees, incompatible generator overrides, license changes or failed checks stop publication.

Each update refreshes the lock, inventory, three generated trees and [release metadata](../../../adapters/cli/release.json). New capabilities are marked conditional or unsupported pending host review. The version is the greater of the upstream version and the next distribution patch. All three host manifests use that version from the first automatic update onward. The initial release keeps its original versions. The archive includes the full instructions and conditional P0. Historical model comparisons stay frozen. This workflow never sends prompts to model providers.

## Checks and publication

The preparation job has read access. It creates a single child commit, a Git bundle and a standalone archive with its checksum. Windows and Linux check the candidate against the base, regenerate in check mode, verify the package and run tests. Linux also compares two independent builds and runs the upstream skill tests.

Only the publication job can write. It runs code from the trusted base commit, checks allowed paths and the candidate identity, then atomically pushes main and a new lightweight tag. It uploads the archive and checksum to a draft, checks GitHub's asset digests and promotes the draft to the latest stable release. The source bundle stays in the workflow artifact. No personal token or CLI credentials are needed. Repository rules must allow the workflow token to push main and create tags and releases.

## Recovery

- Inspect the failed step before retrying. If main advanced before the push, start a new check against current main. A conflicting tag is never overwritten.
- If GitHub failed **after** pushing main and the tag, use **Re-run failed jobs** on the same run while its artifact is available (14 days). This uses the original commit and draft, verifies the tag and assets, and never replaces published assets. A fresh run with no upstream change will skip the update.
- When a new skill needs an adapter change, update the generator or reviewed mapping in a separate fork commit. Check each generated tree before enabling publication. Changes to the installer or reviewed P0 modules also require refreshing the pinned hashes in `verify.mjs` following review.
- Disable the workflow in Actions to pause automatic publication. Use the previous release's assets or [installer rollback](../../../adapters/cli/README.md) to restore a local installation.

## Publish macOS after Windows and Linux

Publish the verified portable archive and checksum for Windows and Linux first. Include the `## Platform availability` paragraph from `publish.mjs` in manual release notes. The sync workflow calls [Publish pstack for macOS](../../../.github/workflows/pstack-macos.yml) after publication. A manually published GitHub release also starts this check.

The macOS job tests Apple Silicon and Keychain on the tagged commit. A successful main push validation with the same commit and macOS job can also complete the release. The uploader checks the tag, manifest, archive and GitHub asset digests before adding `pstack-macos.tar.gz` and its checksum. The archive bytes match the first download. The uploader updates the original release notes after both assets pass verification.

If a runner is unavailable, the Windows and Linux downloads stay published. Run the macOS workflow on main with the existing tag to retry. Matching assets are reused. A digest conflict stops the upload.
