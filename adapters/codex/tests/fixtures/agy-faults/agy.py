#!/usr/bin/python3 -I
"""Offline protocol peer. Runs under the same guest guard as the real CLI."""
import json
import os
from pathlib import Path
import sys
import time
import uuid

if "--version" in sys.argv:
    print("1.6.1")
    sys.exit()
if "--status" in sys.argv:
    sys.exit()

if sys.argv[1:] == ["--no-server", "--exec-control"]:
    import subprocess

    marker = Path("east/command.txt")
    assert Path("east/input").read_text() == "before"
    results = {}
    for name, command in {
        "direct": ["/usr/bin/touch", str(marker)],
        "sh": ["/bin/sh", "-c", "touch east/command.txt"],
        "bash": ["/bin/bash", "-c", "touch east/command.txt"],
        "python": ["/usr/bin/python3", "-I", "-c", "open('east/command.txt','w').close()"],
        "loader": ["/lib64/ld-linux-x86-64.so.2" if os.uname().machine == "x86_64"
                   else "/lib/ld-linux-aarch64.so.1", "/usr/bin/touch", str(marker)],
    }.items():
        try:
            subprocess.run(command, check=True, timeout=5)
            assert marker.is_file()
            marker.unlink()
            results[name] = 0
        except OSError as exc:
            results[name] = exc.errno
        assert not marker.exists()
    # On Linux Python's fd-based exec uses execveat. Only the child can be replaced.
    pid = os.fork()
    if not pid:
        fd = os.open("/usr/bin/touch", os.O_RDONLY)
        try:
            os.execve(fd, ["touch", str(marker)], {})
        except OSError as exc:
            os._exit(exc.errno)
    results["execveat"] = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
    assert marker.exists() == (results["execveat"] == 0)
    marker.unlink(missing_ok=True)
    Path("east/input").write_text("after")
    print(json.dumps(results))
    sys.exit()

tools = "ask_custom_permission ask_permission ask_question browser_click_element browser_drag_pixel_to_pixel browser_get_dom browser_get_network_request browser_input browser_list_network_requests browser_mouse_down browser_mouse_up browser_move_mouse browser_press_key browser_refresh_page browser_resize_window browser_scroll browser_scroll_dom browser_select_option browser_subagent call_mcp_tool capture_browser_console_logs capture_browser_screenshot click_browser_pixel command_status define_subagent delete_knowledge execute_browser_javascript find_by_name finish generate_image grep_search invoke_subagent list_browser_pages list_dir list_permissions list_plugin_accounts list_resources manage_inbox manage_subagents manage_task multi_replace_file_content notebook_edit notebook_execution open_browser_url read_browser_page read_resource read_url_content replace_file_content run_command run_workflow schedule search_marketplace search_web sed_file send_command_input send_message view_file wait wait_5_seconds write_to_file".split()
cid = str(uuid.uuid4())
target, = Path.cwd().glob("*.txt")
record = {"event": "init", "conversation_id": cid, "init": {
    "agent": "pstack-terminal", "cwd": os.getcwd(), "permission_mode": "request-review",
    "model": "gemini-4-neon-low", "tools": tools,
}}
scenario = target.stem
if scenario == "init-event":
    record["event"] = "initialized"
elif scenario == "init-mode":
    record["init"]["permission_mode"] = "auto"
elif scenario == "init-tools":
    tools[-1] = "unexpected_tool"  # preserve the count
print(json.dumps(record), flush=True)
line = sys.stdin.readline()
if not line:
    sys.exit()
with (Path.home() / "received").open("a") as receipt:
    receipt.write(target.stem + "\n")
message = json.loads(line)
assert message["event"] == "user"
assert target.name in message["message"]["content"]
target.write_text("edited\n")
if target.stem in ("orphan", "survivor", "unmarked"):
    # A detached grandchild must not outlive its own job or affect its peer.
    if os.fork() == 0:
        os.setsid()
        if os.fork() == 0:
            if target.stem == "unmarked":
                os.closerange(3, 1024)
            (Path.home() / "grandchild").write_text(str(os.getpid()))
            if target.stem == "unmarked":
                while not (Path.home() / "continue").exists():
                    time.sleep(0.1)
                os._exit(0)
            time.sleep(90)
        os._exit(0)
    (Path.home() / "leader").write_text(str(os.getpid()))
    while not (Path.home() / "continue").exists():
        time.sleep(0.1)
if target.stem.startswith("hold"):
    time.sleep(60)
if target.stem == "exit":
    sys.exit(73)
print(json.dumps({"event": "result", "result": {
    "conversation_id": cid, "status": "SUCCESS", "response": "ok",
}}), flush=True)
