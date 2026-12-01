# Review staged and unstaged edits in parallel

Use a repository with a staged change, an unstaged change, and an unignored untracked fixture that belongs to the review. Run the reviewers against the same working state. Keep the parent checkout still until both worktrees have captured it. Record the parent state with `git status --short --untracked-files=all` before starting.

Write two UTF-8 briefs outside the checkout. For example, the first can cover boundaries and the second can cover caller assumptions.

`boundaries.md`

> Review the proposed change and the supplied tests for incorrect behavior at empty inputs, boundary values, and repeated runs. Use read-only commands and existing fixtures. Include the intended behavior, exact command and output for each verified finding, and any checks you could not run. Keep the patch as-is.

`callers.md`

> Trace how current callers use the changed behavior. Include changed, staged, and untracked files in scope. Report only observed failures against existing contracts and include the exact command and output. Keep the patch as-is.

Run one command in each terminal. Substitute the same comparison ref in both commands. Use the merge base with the target branch to include committed branch changes, or use `HEAD` for a working-tree-only review.

```text
node "<pstack>/runtime/pstack.mjs" run --kind review --cwd "<target-repo>" --skill interrogate --base "<comparison-ref>" --task-file "<boundaries.md>"
node "<pstack>/runtime/pstack.mjs" run --kind review --cwd "<target-repo>" --skill interrogate --base "<comparison-ref>" --task-file "<callers.md>"
```

Check that both `result.json` files have matching `base`, `sourceHead`, and `snapshot` values and different `worktree` paths. In each worktree, use `git status --short --untracked-files=all`, `git diff --cached`, and `git diff` to confirm the three classes of changes. Compare the parent checkout's status with its original status. Rerun each reported command in the corresponding worktree before keeping the finding.
