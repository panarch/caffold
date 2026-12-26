"""A single stream-json child. Synchronize the gap through files in its private cwd."""

import json
import sys
import time
from pathlib import Path

servers = []
pending = []
prompts = 0
settings = False


def emit(**frame):
    print(json.dumps(frame), flush=True)


def finish():
    emit(type="result", subtype="success", result="done", is_error=False)
    emit(type="system", subtype="session_state_changed", state="idle")


for line in sys.stdin:
    message = json.loads(line)
    if message["type"] == "control_request":
        request = message["request"]
        kind = request["subtype"]
        body = {}
        if kind == "initialize":
            body["session_state"] = "requires_action" if pending else "idle"
            if settings:
                body["session_state"] = "running"
                if Path("during-hello").exists():
                    finish()
                    settings = False
        elif kind == "mcp_status":
            body["mcpServers"] = servers
        elif kind == "mcp_set_servers":
            servers = [
                dict(
                    name="caffold",
                    config=request["servers"]["caffold"],
                    scope="dynamic",
                    status="connected",
                    tools=[dict(name=name) for name in sys.argv[1:]],
                )
            ]
            body["errors"] = {}
        emit(
            type="control_response",
            response=dict(
                request_id=message["request_id"],
                subtype="success",
                response=body,
                pending_permission_requests=pending if kind == "initialize" else [],
            ),
        )
        if kind == "initialize" and settings:
            while not Path("finish-settings").exists():
                time.sleep(0.01)
            finish()
            settings = False
    elif message["type"] == "user":
        text = message["message"]["content"][0]["text"]
        if text == "/effort high":
            settings = True
            Path("changing").touch()
            continue
        if text == "also this":
            Path("steered").write_text(message["uuid"])
            continue
        prompts += 1
        with open("received", "a") as log:
            print(message["uuid"], file=log)
        if prompts > 1:
            finish()
            continue
        while not Path("detached").exists():
            time.sleep(0.01)
        emit(type="system", subtype="session_state_changed", state="requires_action")
        for key, name in [("ask", "AskUserQuestion"), ("approve", "Bash")]:
            control = dict(
                type="control_request",
                request_id=key,
                request=dict(
                    subtype="can_use_tool",
                    tool_name=name,
                    tool_use_id="tool-" + key,
                    input={"command": "true"},
                ),
            )
            pending.append(control)
            emit(**control)
        Path("emitted").touch()
    elif message["type"] == "control_response":
        response = message["response"]
        key = response["request_id"]
        with open("received", "a") as log:
            print(key, response["response"]["behavior"], file=log)
        pending = [request for request in pending if request["request_id"] != key]
        if not pending:
            finish()
