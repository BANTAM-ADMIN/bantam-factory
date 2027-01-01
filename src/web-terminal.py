"""A PTY transport for the web frontend. The CLI itself is unmodified.

stdin is newline-delimited transport JSON; stdout is the original terminal bytes.
No shell is involved. A browser disconnect does not close this process's stdin.
"""
import errno
import fcntl
import json
import os
import pty
import selectors
import signal
import struct
import sys
import termios


def main():
    # The node parent reserves fd 3 for answer drafts. Keep it separate
    # from the PTY so a printed line can never act as a chat event.
    drafts = os.environ.get("BANTAM_WEB_DRAFTS") == "1"
    pid, master = pty.fork()
    if pid == 0:
        os.environ.update(TERM="xterm-256color", COLORTERM="truecolor")
        if drafts:
            os.set_inheritable(3, True)
        os.execv(sys.argv[1], sys.argv[1:])
    if drafts:
        os.close(3)

    def terminate(*_):
        try:
            os.killpg(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass

    signal.signal(signal.SIGTERM, terminate)
    signal.signal(signal.SIGHUP, terminate)
    selector = selectors.DefaultSelector()
    selector.register(master, selectors.EVENT_READ)
    selector.register(0, selectors.EVENT_READ)
    pending = b""
    try:
        while True:
            for key, _ in selector.select():
                if key.fd == master:
                    try:
                        data = os.read(master, 65536)
                    except OSError as error:
                        if error.errno == errno.EIO:
                            return os.waitpid(pid, 0)[1]
                        raise
                    if not data:
                        return os.waitpid(pid, 0)[1]
                    sys.stdout.buffer.write(data)
                    sys.stdout.buffer.flush()
                else:
                    data = os.read(0, 65536)
                    if not data:
                        terminate()
                        return os.waitpid(pid, 0)[1]
                    pending += data
                    while b"\n" in pending:
                        line, pending = pending.split(b"\n", 1)
                        message = json.loads(line)
                        if "input" in message:
                            raw = message["input"].encode("utf-8")
                            while raw:
                                raw = raw[os.write(master, raw):]
                        if "cols" in message:
                            size = struct.pack("HHHH", message["rows"], message["cols"], 0, 0)
                            fcntl.ioctl(master, termios.TIOCSWINSZ, size)
    finally:
        terminate()
        os.close(master)


if __name__ == "__main__":
    status = main()
    code = os.waitstatus_to_exitcode(status) if status is not None else 0
    sys.exit(code if code >= 0 else 128 - code)
