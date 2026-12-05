# Test-only helper (installer 0.1.84 uninstall owner-terminal rows): runs a command with a REAL pseudo-terminal on the
# chosen standard streams and pipes or files on the others, then prints one JSON object:
#   {"status": <exit code>, "tty": <text read from the terminal>, "stdout": <piped stdout>, "stderr": <piped stderr>}
# usage: python3 -I ins0184-pty-run.py <ttys> <stdin> <timeout-s> -- command args...
#   <ttys>  any of the letters i, o, e (stdin, stdout, stderr on the terminal), or "-" for none
#   <stdin> for a stdin that is not the terminal: "null" (/dev/null) or "pipe" (this helper's own stdin is copied in)
import json
import os
import select
import subprocess
import sys
import tempfile
import time


def main():
    ttys, stdin_mode, timeout = sys.argv[1], sys.argv[2], float(sys.argv[3])
    assert sys.argv[4] == '--'
    command = sys.argv[5:]
    master, slave = os.openpty()
    piped_input = sys.stdin.buffer.read() if 'i' not in ttys and stdin_mode == 'pipe' else None
    out_file = tempfile.TemporaryFile()
    err_file = tempfile.TemporaryFile()
    stdin = slave if 'i' in ttys else (subprocess.PIPE if stdin_mode == 'pipe' else subprocess.DEVNULL)
    stdout = slave if 'o' in ttys else out_file
    stderr = slave if 'e' in ttys else err_file
    proc = subprocess.Popen(command, stdin=stdin, stdout=stdout, stderr=stderr, start_new_session=True, close_fds=True)
    os.close(slave)
    if piped_input is not None:
        try:
            proc.stdin.write(piped_input)
            proc.stdin.close()
        except OSError:
            pass
    seen = b''
    deadline = time.time() + timeout
    open_master = True
    while open_master and time.time() < deadline:
        ready, _, _ = select.select([master], [], [], 0.1)
        if ready:
            try:
                chunk = os.read(master, 65536)
            except OSError:
                chunk = b''
            if chunk:
                seen += chunk
            else:
                open_master = False
        elif proc.poll() is not None:
            break
    try:
        status = proc.wait(timeout=max(1, deadline - time.time()))
    except subprocess.TimeoutExpired:
        proc.kill()
        status = proc.wait()
    os.close(master)
    out_file.seek(0)
    err_file.seek(0)
    sys.stdout.write(json.dumps({
        'status': status,
        'tty': seen.decode('utf-8', 'replace'),
        'stdout': out_file.read().decode('utf-8', 'replace'),
        'stderr': err_file.read().decode('utf-8', 'replace'),
    }))


main()
