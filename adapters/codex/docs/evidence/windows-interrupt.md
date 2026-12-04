# Windows PTY interrupt and resume

**PASS** on 2026-12-04 JST. This was a real-model CLI continuation driven through a dedicated native Windows pseudoconsole. The Desktop distribution supplied the executable. The operator ran the installed plugin independently of its development checkout.

| Input | Observed value |
| --- | --- |
| Adapter base commit | `e087b7734db5cfadfee7937396a35834d5bfb7a2` plus the local regenerated package |
| Installed runner | `%USERPROFILE%\.codex\plugins\cache\pstack-codex\pstack\0.15.50\runtime\continue.mjs` |
| Runner SHA-256 | `073250682b8b612fb21627ba8518dd212cb2da2df1590fe8e6f41f4c6d2da057` |
| Runtime | Desktop 26.1123.13983.0, bundled `app/resources/codex.exe`, Codex 0.173.0-alpha.4.1 |
| Fixture | `dist/desktop-plan-fixture`, HEAD `e3d9c2d2492f3384e0798140adc5bd7d3f418df4` |
| Requested model and effort in run.json | `gpt-6.2-astra`, `low` |
| Restrictions | `review`, all three attempts recorded `sandbox=read-only`, `allowNetwork=false` for worker shell access |
| Budget and usage | 3 attempts, concurrency 1, 220-second shared deadline. Actual elapsed time 72.146 seconds |

## Commands and trigger

The plan specified two steps, `observe` and `sample`, in that order. The first brief asked the reviewer to read the tracked README and identify the function arguments. The second requested one `Start-Sleep -Seconds 30` before inspecting the comparison operators in `range.cjs`. The resume message explained that the sampling window had elapsed and requested only the remaining inspection.

From the checkout root, the operator used these arguments with a separate state directory. The launcher resolved all argument paths to absolute paths.

```powershell
$env:PSTACK_CODEX = Join-Path (Get-AppxPackage -Name OpenAI.Codex).InstallLocation 'app/resources/codex.exe'
$runner = Join-Path $env:USERPROFILE '.codex/plugins/cache/pstack-codex/pstack/0.15.50/runtime/continue.mjs'
$trial = 'dist/windows-interrupt-acceptance'
conhost.exe --headless --width 100 --height 30 node $runner start --plan "$trial/plan.json" --cwd dist/desktop-plan-fixture --kind review --state-dir "$trial/state" --max-attempts 3 --timeout-seconds 220
conhost.exe --headless --width 100 --height 30 node $runner resume --run "$trial/state/continuation-01MSE3" --message-file "$trial/resume.md"
```

The operator launcher polled this trial's second attempt event stream every 100 ms. It required a completed first step, a running second attempt, a real `item.started` event for the waiting command, and no matching completion. It sent byte `0x03` to that pseudoconsole's stdin once. No signal was broadcast to other terminals. A manual rerun can press Ctrl+C in the foreground terminal when the waiting command starts, then substitute the new run directory for the observed one above.

## Observations

Times are JST. Session labels are the first 12 hexadecimal digits of SHA-256 of the session ID. The verifier compared the complete IDs between the checkpoint and the real CLI `thread.started` events.

| Attempt | Step | Session label | Start–finish | Last CLI event | Saved status |
| --- | --- | --- | --- | --- | --- |
| 1 | observe | `56e9dec42551` | 10:28:58.183–10:29:27.663 | `turn.completed` | complete |
| 2 | sample | `a1e978c435d3` | 10:29:27.794–10:29:35.254 | `item.started`, command execution `item_3` | interrupted |
| 3 | sample | `a1e978c435d3` | 10:29:35.855–10:30:08.378 | `turn.completed` | complete |

The second attempt's actual command was the Desktop primary runtime's `pwsh.exe -Command 'Start-Sleep -Seconds 30'`. Ctrl+C was delivered at **10:29:34.918**, 336 ms before the attempt finished. Its child receipt recorded code 1, `stopped=interrupted`, and no stop error. The checkpoint held `observe=complete`, `sample=pending`, and overall `interrupted`. The recorded child PID no longer existed after completion. This trial did not individually probe descendant PIDs.

On resume, the first checkpoint retained its attempt number, session, start time, finish time and completion. The second step reused the interrupted session and completed on attempt 3. The final checkpoint recorded `completedBy=1` and `completedBy=3`, overall `complete`. The recorded Git status was identical after all three attempts and contained the fixture's preexisting untracked model configuration.

Both outer `conhost.exe` processes returned 0, including the interrupted one. The checkpoint and CLI events were necessary to distinguish interruption from completion. The interrupt was injected by a test controller through a native PTY. Pressing Ctrl+C in a visible Desktop chat was outside this trial.
