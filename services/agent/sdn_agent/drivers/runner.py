from dataclasses import dataclass
import subprocess
from typing import Protocol


@dataclass(frozen=True)
class Result:
    returncode: int
    stdout: str
    stderr: str


class Runner(Protocol):
    def run(self, argv: list[str], timeout: float = 30.0) -> Result: ...


class ProcessRunner:
    def run(self, argv: list[str], timeout: float = 30.0) -> Result:
        if not argv or argv[0] not in {"ovs-vsctl", "virsh", "qemu-img", "ip", "bridge"}:
            raise ValueError("COMMAND_NOT_ALLOWED")
        completed = subprocess.run(
            argv, check=False, capture_output=True, text=True, timeout=timeout, shell=False
        )
        return Result(completed.returncode, completed.stdout, completed.stderr)
