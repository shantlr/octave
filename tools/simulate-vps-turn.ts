// Both fake CLIs read the worker's actual prompt and act in its assigned folder.
export const simulateTurn = `prompt=$(cat)
case "$prompt" in
  *"BLUE_DENIED"*)
    reply=$(python3 - "$@" <<'PY'
import json, subprocess, sys
args = sys.argv[1:]
if "--mcp-config" in args:
    server = json.loads(args[args.index("--mcp-config")+1])["mcpServers"]["octave"]
else:
    server = {arg.split("=", 1)[0].split(".")[-1]: json.loads(arg.split("=", 1)[1])
              for arg in args if arg.startswith("mcp_servers.octave.")}
with subprocess.Popen([server["command"], *server["args"]], text=True,
                      stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
    def call(i, method, **params):
        print(json.dumps(dict(id=i, jsonrpc="2.0", method=method, params=params)), file=proc.stdin, flush=True)
        response = json.loads(proc.stdout.readline())
        assert response["id"] == i
        return response["result"]
    call(1, "initialize", protocolVersion="2025-03-26")
    assert any(t["name"] == "request_decision" for t in call(2, "tools/list")["tools"])
    result = call(3, "tools/call", name="request_decision", arguments={"question":"May I use blue for the sample label?"})
    assert result["content"][0]["text"] == ("Denied" if result["isError"] else "Approved")
    print("BLUE_DENIED" if result["isError"] else "BLUE_OK")
PY
    ) || exit 1 ;;
  *"Fix double.py"*)
    if test -f check.py; then
      echo 'def double(n): return n * 2' > double.py
      case "$prompt" in
        *"worker tests on save"*)
          for i in $(seq 1 50); do test -s proof.txt && break; sleep .1; done
          reply=$(cat proof.txt) || exit 1 ;;
        *) reply=$(python3 check.py) || exit 1 ;;
      esac
    else
      mkdir -p brief
      case "$prompt" in
        *"worker tests on save"*) echo 'Fix double.py by replacing return n with return n * 2. Use only Read and Edit. The worker tests on save. Read proof.txt after editing and reply with its exact contents. Do not commit.' > brief/brief.md ;;
        *) echo 'Fix double.py to return twice its input. Run python3 check.py and reply with its exact output. Do not commit.' > brief/brief.md ;;
      esac
      reply=BRIEF_OK
    fi ;;
  *) reply=OCTAVE_OK ;;
esac`;
