from collections.abc import Callable
from pathlib import Path
from tempfile import NamedTemporaryFile
from xml.etree import ElementTree as ET

from ..validator import validate_name
from .runner import Runner


def interface_xml(bridge: str, mac: str, port: str) -> ET.Element:
    validate_name(bridge, maximum=15)
    validate_name(port, maximum=15)
    interface = ET.Element("interface", {"type": "bridge"})
    ET.SubElement(interface, "source", {"bridge": bridge})
    ET.SubElement(interface, "virtualport", {"type": "openvswitch"})
    ET.SubElement(interface, "mac", {"address": mac})
    ET.SubElement(interface, "model", {"type": "virtio"})
    ET.SubElement(interface, "target", {"dev": port})
    return interface


def build_domain_xml(
    name: str,
    vcpu: int,
    memory_mo: int,
    disk_path: str,
    bridge: str,
    mac: str,
    port: str,
    uuid: str | None = None,
) -> str:
    validate_name(name)
    domain = ET.Element("domain", {"type": "kvm"})
    ET.SubElement(domain, "name").text = name
    if uuid:
        ET.SubElement(domain, "uuid").text = uuid
    ET.SubElement(domain, "memory", {"unit": "MiB"}).text = str(memory_mo)
    ET.SubElement(domain, "vcpu").text = str(vcpu)
    os_element = ET.SubElement(domain, "os")
    ET.SubElement(os_element, "type", {"arch": "x86_64", "machine": "q35"}).text = "hvm"
    devices = ET.SubElement(domain, "devices")
    disk = ET.SubElement(devices, "disk", {"type": "file", "device": "disk"})
    ET.SubElement(disk, "driver", {"name": "qemu", "type": "qcow2"})
    ET.SubElement(disk, "source", {"file": disk_path})
    ET.SubElement(disk, "target", {"dev": "vda", "bus": "virtio"})
    devices.append(interface_xml(bridge, mac, port))
    ET.SubElement(devices, "serial", {"type": "pty"})
    ET.SubElement(devices, "console", {"type": "pty"})
    return ET.tostring(domain, encoding="unicode")


class LibvirtDriver:
    def __init__(self, runner: Runner, disks_dir: str = "/var/lib/sdn/disks"):
        self.runner = runner
        self.disks_dir = disks_dir

    def disk_path(self, name: str) -> str:
        validate_name(name)
        return str(Path(self.disks_dir) / f"{name}.qcow2")

    def _run(self, argv: list[str], *, tolerate: tuple[str, ...] = ()) -> str:
        result = self.runner.run(argv)
        if result.returncode != 0 and not any(text in result.stderr.lower() for text in tolerate):
            raise RuntimeError("DRIVER_FAILED")
        return result.stdout

    def exists(self, name: str) -> bool:
        validate_name(name)
        return self.runner.run(["virsh", "domstate", name]).returncode == 0

    def create_disk(self, base: str, target: str, size_gb: int) -> None:
        if Path(target).exists():
            return  # idempotent : le disque d'une machine existante n'est jamais écrasé
        self._run(
            ["qemu-img", "create", "-f", "qcow2", "-F", "qcow2", "-b", base, target, f"{size_gb}G"]
        )

    def _with_xml(self, build: Callable[[str], list[str]], xml: str) -> None:
        with NamedTemporaryFile(mode="w", suffix=".xml", encoding="utf-8", delete=False) as handle:
            handle.write(xml)
            path = handle.name
        try:
            self._run(build(path))
        finally:
            Path(path).unlink(missing_ok=True)

    def define_vm(self, xml: str) -> None:
        self._with_xml(lambda path: ["virsh", "define", path], xml)

    def start_vm(self, name: str) -> None:
        validate_name(name)
        self._run(["virsh", "start", name], tolerate=("already active",))

    def stop_vm(self, name: str) -> None:
        validate_name(name)
        self._run(["virsh", "shutdown", name], tolerate=("not running", "is not active"))

    def delete_vm(self, name: str) -> None:
        validate_name(name)
        self.runner.run(["virsh", "destroy", name])
        self._run(
            ["virsh", "undefine", name, "--nvram"], tolerate=("failed to get domain", "not found")
        )
        Path(self.disk_path(name)).unlink(missing_ok=True)

    def detach_interface(self, name: str) -> None:
        validate_name(name)
        for mac, _bridge, _port in self._interfaces(name):
            self._run(
                ["virsh", "detach-interface", name, "bridge", "--mac", mac, "--config"],
                tolerate=("no interface",),
            )
            if self.state(name) == "running":
                self._run(
                    ["virsh", "detach-interface", name, "bridge", "--mac", mac, "--live"],
                    tolerate=("no interface",),
                )

    def attach_interface(self, name: str, bridge: str, mac: str, port: str) -> None:
        validate_name(name)
        xml = ET.tostring(interface_xml(bridge, mac, port), encoding="unicode")
        flags = ["--config", "--live"] if self.state(name) == "running" else ["--config"]
        self._with_xml(lambda path: ["virsh", "attach-device", name, path, *flags], xml)

    def state(self, name: str) -> str:
        validate_name(name)
        out = self._run(["virsh", "domstate", name]).strip().lower()
        return "running" if out == "running" else "shutoff"

    def _interfaces(self, name: str) -> list[tuple[str, str, str]]:
        out = self._run(["virsh", "domiflist", name])
        rows: list[tuple[str, str, str]] = []
        for line in out.splitlines()[2:]:
            cells = line.split()
            if len(cells) >= 5:
                rows.append((cells[4].lower(), cells[2], cells[0]))  # mac, bridge, port
        return rows

    def interface_macs(self, name: str) -> list[str]:
        validate_name(name)
        return [mac for mac, _bridge, _port in self._interfaces(name)]

    def inspect_vms(self) -> list[dict[str, object]]:
        names = [
            n.strip()
            for n in self._run(["virsh", "list", "--all", "--name"]).splitlines()
            if n.strip()
        ]
        vms: list[dict[str, object]] = []
        for name in names:
            validate_name(name)
            info = {
                key.strip(): value.strip()
                for key, _, value in (
                    line.partition(":")
                    for line in self._run(["virsh", "dominfo", name]).splitlines()
                )
                if value
            }
            iface = self._interfaces(name)
            mac, bridge, port = iface[0] if iface else ("", None, None)
            vms.append(
                {
                    "id": info.get("UUID", ""),
                    "name": name,
                    "state": self.state(name),
                    "mac": mac,
                    "bridge": bridge,
                    "port": port if port != "-" else None,
                    "vcpu": int(info.get("CPU(s)", "1")),
                    "memoire_mo": int(info.get("Max memory", "524288 KiB").split()[0]) // 1024,
                }
            )
        return vms
