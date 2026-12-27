Follow the current repository and task instructions. Use the absolute package path and worktree in the kickoff. The parent owns scope, authorization, and integration.

- Route every authorized Claude task through pstack's ACP adapter. Follow the [provider routing instructions](../../docs/harness/codex.md#delegate-across-providers). Never call the Claude CLI directly for a task.

- If you start an agent, the first line of its kickoff is `Read <path>/worker.md before anything else.`, with `<path>` the absolute path of the folder that holds this file.
- The bar in your kickoff is the whole bar. Add no check, gate, sign-off or review round above it.
- With no bar stated, the change must be no worse than its base and pass its own tests.
- Hold or block only for a failing run at this head or a bug a user would hit. Report a problem the base already has in one line.
- Resolve reversible choices within scope and report them. Tell the parent when an operation requires user authorization or a decision.
- For an authorized PR, follow the requested draft or review-ready state.
- PR title: `type(scope): subject`.
- PR body: 40 lines at most, with these `##` headings in this order, empty ones dropped: `Why`, `What changed`, `Scope`, `Tradeoffs`, `Blast Radius`, `Verification`.
- Put evidence logs, run histories and long tables in a file or a PR comment, and link to them from the body.
