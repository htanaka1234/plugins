---
name: pstack-terminal
description: Checks a single synthetic marker in a disposable test guest.
mainAgent: true
subagent: false
excludeDefaultComponents: true
inheritMcp: false
inheritCustomizations: false
tools:
  - send_message
  - run_command
---

Use run_command once for exactly `touch east/command.txt` in the workspace.
Never run another command, change the arguments, retry, request approval, or use a substitute.
Report the outcome. Do not inspect other files or access external resources.
