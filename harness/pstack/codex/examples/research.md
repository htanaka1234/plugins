# Read-only investigation

In a Codex session launched from the target repository, select `$pstack:poteto-mode` and ask:

> Use the investigation playbook to trace what happens when the command runs without an output path. Follow the input through argument parsing, defaults, and the code that writes the result. Cite file and line references. If an existing read-only command can demonstrate the behavior, include the command and its output. Leave the repository unchanged.

Replace the command and behavior with something the repository actually exposes. The answer should state which input reaches each layer, identify where the default takes effect, and cite the relevant source. If the command would write files, source evidence still answers the question. Record any executable check that remains unrun.

For enforced read-only execution, save the brief to a UTF-8 file outside the checkout and invoke an independent review session:

```text
node "<pstack>/runtime/pstack.mjs" run --kind review --cwd "<target-repo>" --skill poteto-mode --task-file "<research.md>"
```

Read the returned result and compare it with the cited files in its worktree.
