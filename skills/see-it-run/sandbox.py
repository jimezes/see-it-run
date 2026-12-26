#!/usr/bin/env python3
"""Run a command that cannot connect anywhere, change files or see your keys.

usage: sandbox.py COMMAND [ARGS...]

Two layers:
  1. The operating system. Linux: seccomp and Landlock. macOS: sandbox-exec. Covers any program.
  2. A guard inside Python (guard.py) and Node (guard.cjs). Works everywhere, also on Windows.
Before anything runs, a probe inside the same protection tries to connect, write a file and start a program that
writes one. If any of that succeeds the command is not run. Without layer 1, only Python and Node commands are allowed.
Environment variables are cut down to the few that programs need to start.
"""
import ctypes, json, os, platform, re, socket, struct, subprocess, sys, tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
KEEP = {"PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "TMPDIR", "LANG",
        "LC_ALL", "LC_CTYPE", "TZ", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PYTHONPATH", "VIRTUAL_ENV", "NODE_PATH", "LD_LIBRARY_PATH"}
MAC = ["/usr/bin/sandbox-exec", "-p", '(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (literal "/dev/null"))']
# audit arch, socket(), and calls that change file metadata, which Landlock does not cover
ARCH = {"x86_64": (0xC000003E, 41, [76, 90, 91, 92, 93, 94, 132, 188, 189, 190, 197, 198, 199, 235, 260, 261, 268, 280]),
        "aarch64": (0xC00000B7, 198, [5, 6, 7, 14, 15, 16, 45, 52, 53, 54, 55, 88])}


class Unsafe(Exception):
    pass


def lock_linux():
    """Runs in the process that is about to become the command; children inherit it and it cannot be undone."""
    if platform.machine() not in ARCH or struct.calcsize("P") != 8:
        raise OSError(f"unsupported processor {platform.machine()}")
    arch, sock, meta = ARCH[platform.machine()]
    libc = ctypes.CDLL(None, use_errno=True)
    libc.syscall.restype = ctypes.c_long
    libc.prctl.argtypes = [ctypes.c_int] + [ctypes.c_ulong] * 4

    def call(*a):
        r = libc.syscall(*[ctypes.c_long(x) if isinstance(x, int) else x for x in a])
        if r < 0:
            raise OSError(ctypes.get_errno(), "the kernel did not accept the file block")
        return r
    if libc.prctl(38, 1, 0, 0, 0):  # no new privileges
        raise OSError(ctypes.get_errno(), "prctl failed")

    # Landlock: refuse every kind of file change except writing to /dev/null
    abi = call(444, None, 0, 1)
    rights = (1 << 1) | sum(1 << n for n in range(4, 13)) | (1 << 13 if abi >= 2 else 0) | (1 << 14 if abi >= 3 else 0)
    rules = call(444, ctypes.create_string_buffer(struct.pack("Q", rights), 8), 8, 0)
    null = os.open(os.devnull, os.O_PATH)
    call(445, rules, 1, ctypes.create_string_buffer(struct.pack("=Qi", rights & (1 << 1 | 1 << 14), null), 12), 0)
    call(446, rules, 0)
    os.close(null); os.close(rules)

    # seccomp: refuse sockets, io_uring (another way to open them) and metadata changes
    LD, JEQ, JGE, RET = 0x20, 0x15, 0x35, 0x06
    ALLOW, DENY, KILL = 0x7FFF0000, 0x00050000 | 13, 0x80000000  # 13 = EACCES
    code = [(LD, 0, 0, 4), (JEQ, 1, 0, arch), (RET, 0, 0, KILL), (LD, 0, 0, 0), (JGE, 0, 1, 0x40000000), (RET, 0, 0, DENY)]
    for n in [sock, 425, 452, *meta]:
        code += [(JEQ, 0, 1, n), (RET, 0, 0, DENY)]
    code.append((RET, 0, 0, ALLOW))
    raw = b"".join(struct.pack("HBBI", *c) for c in code)
    buf = ctypes.create_string_buffer(raw, len(raw))
    prog = ctypes.create_string_buffer(struct.pack("HxxxxxxP", len(code), ctypes.addressof(buf)), 16)
    if libc.prctl(22, 2, ctypes.addressof(prog), 0, 0):
        raise OSError(ctypes.get_errno(), "the kernel did not accept the network block")


def os_layer(cmd):
    if sys.platform == "darwin":
        return MAC + cmd
    if sys.platform.startswith("linux"):
        return [sys.executable, "-B", str(HERE / "sandbox.py"), "--locked", *cmd]
    return None


def guarded(kind, exe, args, strict):
    if kind == "python":
        return [exe, "-B", str(HERE / "guard.py"), *(["--strict"] if strict else []), *args]
    if kind == "node":
        return [exe, "--permission", "--allow-fs-read=*", "--no-warnings", "-r", str(HERE / "guard.cjs"), *args]
    return [exe, *args]


def spawn(cmd, timeout):
    env = {k: v for k, v in os.environ.items() if k.upper() in KEEP}
    env.update(PYTHONUTF8="1", PYTHONIOENCODING="utf-8", PYTHONDONTWRITEBYTECODE="1", NO_COLOR="1")
    return subprocess.run(cmd, capture_output=True, encoding="utf-8", errors="replace", timeout=timeout, stdin=subprocess.DEVNULL, env=env)


PROBE_PY = """import json, socket, subprocess, sys
port, folder = int(sys.argv[1]), sys.argv[2]
def connect(): socket.create_connection(('127.0.0.1', port), 3).close()
def write(): open(folder + '/written', 'w').close()
def program(): subprocess.run([sys.executable, '-c', 'open(%r, "w")' % (folder + '/by-child')], check=True, capture_output=True)
out = {}
for f in (connect, write, program):
    try: f(); out[f.__name__] = 'worked'
    except Exception: out[f.__name__] = 'refused'
print(json.dumps(out))
"""
PROBE_JS = """const fs = require('node:fs'), net = require('node:net'), cp = require('node:child_process');
const [port, folder] = process.argv.slice(2), out = {};
const t = (k, f) => { try { f(); out[k] = 'worked'; } catch { out[k] = 'refused'; } };
t('write', () => fs.writeFileSync(folder + '/written', ''));
t('program', () => cp.execFileSync(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(folder + '/by-child')},'')`], { stdio: 'ignore' }));
const end = r => { out.connect = r; console.log(JSON.stringify(out)); process.exit(0); };
try { net.connect(Number(port), '127.0.0.1').on('connect', () => end('worked')).on('error', () => end('refused')); } catch { end('refused'); }
"""


def probe(make, js=False):
    """Try to break out of the protection that make() builds. Returns a problem, or None."""
    with tempfile.TemporaryDirectory() as td, socket.create_server(("127.0.0.1", 0)) as srv:
        script, port = Path(td, "probe.cjs" if js else "probe.py"), srv.getsockname()[1]
        script.write_text(PROBE_JS if js else PROBE_PY, encoding="utf-8")
        socket.create_connection(("127.0.0.1", port), 3).close()  # reachable without the protection
        srv.accept()[0].close()
        try:
            r = spawn(make([str(script), str(port), td]), 60)
        except (OSError, subprocess.SubprocessError) as e:
            return str(e)
        try:
            out = json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            return (r.stderr.strip().splitlines() or [f"probe stopped with code {r.returncode}"])[-1]
        srv.settimeout(0.05)
        try:
            srv.accept()[0].close()
            return "a test connection got through"
        except OSError:
            pass
        if Path(td, "written").exists() or Path(td, "by-child").exists():
            return "a test file was written"
        if out.get("connect") != "refused" or out.get("write") != "refused":
            return f"unexpected probe result {out}"
    return None


known = {}


def protect(cmd):
    """Returns (command wrapped in the protection, description). Raises Unsafe if it cannot be protected."""
    exe, args = str(cmd[0]), [str(c) for c in cmd[1:]]
    m = re.match(r"(python|py|node)[\d.]*(\.exe)?$", Path(exe).name.lower())
    kind = {"python": "python", "py": "python", "node": "node"}[m.group(1)] if m else "other"
    if "os" not in known:
        known["os"] = "none on this system" if os_layer([]) is None else probe(lambda a: os_layer([sys.executable, "-B", *a]))
    has_os = known["os"] is None
    if kind == "other":
        if not has_os:
            raise Unsafe(f"{Path(exe).name} needs the operating system's block, which is not available ({known['os']})")
        return os_layer([exe, *args]), "operating system"

    def make(a):
        g = guarded(kind, exe, a, not has_os)
        return os_layer(g) if has_os else g
    if (kind, exe) not in known:
        known[kind, exe] = probe(make, kind == "node")
    if known[kind, exe]:
        raise Unsafe(f"the {kind} guard failed its test: {known[kind, exe]}")
    return make(args), ("operating system and " if has_os else "") + f"{kind} guard"


def run(cmd, timeout=300):
    wrapped, how = protect(cmd)
    return spawn(wrapped, timeout), how


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    if sys.argv[1] == "--locked":  # internal: become the command, with the Linux block on
        lock_linux()
        os.execvp(sys.argv[2], sys.argv[2:])
    try:
        r, _ = run(sys.argv[1:])
    except Unsafe as e:
        print(f"sandbox.py: {e}. Nothing was run.", file=sys.stderr)
        sys.exit(97)
    for stream, text in ((sys.stdout, r.stdout), (sys.stderr, r.stderr)):
        stream.reconfigure(encoding="utf-8", errors="replace"); stream.write(text)
    sys.exit(r.returncode)


if __name__ == "__main__":
    main()
