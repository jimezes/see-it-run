"""Python part of the sandbox; works on every system. usage: python -B guard.py [--strict] SCRIPT [ARGS...]

Runs SCRIPT with an audit hook (which cannot be removed) that refuses connections, file changes and other programs.
--strict is used when the operating system offers no block of its own: compiled add-ons outside Python's standard
library are refused too, because they could connect or write without Python noticing.
"""
import asyncio, os, runpy, sys, sysconfig

strict = sys.argv[1] == "--strict"
sys.argv = sys.argv[2 if strict else 1:]
sys.dont_write_bytecode = True
sys._qa_loop = asyncio.new_event_loop()  # Windows needs a local socket pair for this, so make it before locking

EVENTS = {
    "os.remove", "os.rename", "os.rmdir", "os.mkdir", "os.link", "os.symlink", "os.truncate", "os.chmod", "os.chown", "os.chflags",
    "os.lockf", "os.utime", "os.setxattr", "os.removexattr", "os.system", "os.exec", "os.posix_spawn", "os.spawn", "os.startfile",
    "os.startfile/2", "os.fork", "os.forkpty", "os.kill", "os.killpg", "signal.pthread_kill", "pty.spawn",
    "subprocess.Popen", "tempfile.mkstemp", "tempfile.mkdtemp", "webbrowser.open", "_winapi.CreateProcess", "_winapi.CreateFile",
    "_winapi.CreateNamedPipe", "_winapi.CreateJunction", "_winapi.TerminateProcess", "winreg.CreateKey", "winreg.SetValue",
    "winreg.DeleteKey", "winreg.DeleteValue", "winreg.ConnectRegistry", "winreg.SaveKey", "winreg.LoadKey",
}
WRITE = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND
STD = [os.path.normcase(os.path.realpath(p)) for p in {sysconfig.get_path("stdlib"), sysconfig.get_path("platstdlib"),
       os.path.join(sys.base_prefix, "DLLs"), sysconfig.get_config_var("DESTSHARED")} if p]
DLLS = {"none", "kernel32", "kernel32.dll", "combase", "ole32", "oleaut32"}  # loaded by ctypes itself


def refused(event, args):
    if event == "open":
        path, mode, flags = args
        if path == os.devnull:
            return False
        return any(c in mode for c in "wax+") if isinstance(mode, str) else isinstance(flags, int) and bool(flags & WRITE)
    if event == "sqlite3.connect":
        return args[0] not in (":memory:", b":memory:")
    if event.startswith("socket."):
        return event not in ("socket.gethostname",)
    if strict and event == "import" and args[1]:
        f = os.path.normcase(os.path.realpath(args[1]))
        return "site-packages" in f or "dist-packages" in f or not any(f.startswith(p + os.sep) for p in STD)
    if strict and event == "ctypes.dlopen":
        return str(args[0]).lower() not in DLLS and "python" not in str(args[0]).lower()
    return event in EVENTS or event.startswith("shutil.")


busy = False


def hook(event, args):
    global busy
    if busy or not refused(event, args):
        return
    busy = True
    try:
        what = event + (f" {str(args[0])[:120]}" if args and isinstance(args[0], (str, bytes, os.PathLike)) else "")
        sys.stderr.write(f"QA-BLOCKED {what}\n")
    finally:
        busy = False
    raise PermissionError(f"see-it-run blocked {event}: make this sub-function a 'call' module")


script = sys.argv[0]
sys.path[0] = os.path.dirname(os.path.abspath(script))
sys.addaudithook(hook)
runpy.run_path(script, run_name="__main__")
