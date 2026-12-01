# Fix a regression in a worktree

Use a disposable Git repository with the following two files and commit them as a baseline. The fixture represents a report that should keep rows at or above a threshold.

`filter.mjs`

```js
export function atLeast(values, minimum) {
  return values.filter((value) => value > minimum);
}
```

`filter.test.mjs`

```js
import assert from "node:assert/strict";
import { test } from "node:test";
import { atLeast } from "./filter.mjs";

test("keeps values at or above the threshold", () => {
  assert.deepEqual(atLeast([2, 3, 4], 3), [3, 4]);
});
```

From the fixture repository, run `node --test filter.test.mjs`. It should fail with actual `[4]` and expected `[3, 4]`.

Save this brief to a UTF-8 Markdown file outside the fixture:

> Use the poteto-mode bug-fix playbook. The report drops rows equal to the minimum. Run `node --test filter.test.mjs` in your worktree before editing, fix the cause, then run the same command after editing. Report the before and after outputs. Keep the task local and leave the patch in your worktree for review.

```text
node "<pstack>/runtime/pstack.mjs" run --kind worker --cwd "<fixture-repo>" --skill poteto-mode --task-file "<bug-fix.md>"
```

Inspect the reported worktree using `git -C "<worktree>" diff HEAD`. Confirm the recorded test changes from failure to success and rerun it from that worktree. The original checkout should still show the baseline failure until you choose to integrate the patch.
