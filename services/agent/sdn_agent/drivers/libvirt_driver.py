from xml.etree import ElementTree as ET
from pathlib import Path
from tempfile import NamedTemporaryFile
from .runner import Runner
from ..validator import validate_name


def build_domain_xml(
    name: str, vcpu: int, memory_mo: int, disk_path: str, bridge: str, mac: str, port: str
) -> str:
    validate_name(name)
    validate_name(bridge, maximum=15)
    validate_name(port)
    domain = ET.Element("domain", {"type": "kvm"})
    ET.SubElement(domain, "name").text = name
    ET.SubElement(domain, "memory", {"unit": "MiB"}).text = str(memory_mo)
    ET.SubElement(domain, "vcpu").text = str(vcpu)
    devices = ET.SubElement(domain, "devices")
    disk = ET.SubElement(devices, "disk", {"type": "file", "device": "disk"})
    ET.SubElement(disk, "driver", {"name": "qemu", "type": "qcow2"})
    ET.SubElement(disk, "source", {"file": disk_path})
    ET.SubElement(disk, "target", {"dev": "vda", "bus": "virtio"})
    interface = ET.SubElement(devices, "interface", {"type": "bridge"})
    ET.SubElement(interface, "source", {"bridge": bridge})
    ET.SubElement(interface, "virtualport", {"type": "openvswitch"})
    ET.SubElement(interface, "mac", {"address": mac})
    ET.SubElement(interface, "model", {"type": "virtio"})
    ET.SubElement(interface, "target", {"dev": port})
    return ET.tostring(domain, encoding="unicode")


class LibvirtDriver:
    def __init__(self, runner: Runner):
        self.runner = runner

    def create_disk(self, base: str, target: str, size_gb: int) -> None:
        result = self.runner.run(
            ["qemu-img", "create", "-f", "qcow2", "-F", "qcow2", "-b", base, target, f"{size_gb}G"]
        )
        if result.returncode != 0:
            raise RuntimeError("DRIVER_FAILED")

    def define_vm(
        self, name: str, vcpu: int, memory_mo: int, disk_path: str, bridge: str, mac: str, port: str
    ) -> str:
        xml = build_domain_xml(name, vcpu, memory_mo, disk_path, bridge, mac, port)
        with NamedTemporaryFile(mode="w", suffix=".xml", encoding="utf-8", delete=False) as handle:
            handle.write(xml)
            path = handle.name
        try:
            result = self.runner.run(["virsh", "define", path])
            if result.returncode != 0:
                raise RuntimeError("DRIVER_FAILED")
        finally:
            Path(path).unlink(missing_ok=True)
        return xml

    def start_vm(self, name: str) -> None:
        validate_name(name)
        result = self.runner.run(["virsh", "start", name])
        if result.returncode != 0 and "already active" not in result.stderr.lower():
            raise RuntimeError("DRIVER_FAILED")

    def stop_vm(self, name: str) -> None:
        validate_name(name)
        result = self.runner.run(["virsh", "shutdown", name])
        if result.returncode != 0 and "not running" not in result.stderr.lower():
            raise RuntimeError("DRIVER_FAILED")

    def delete_vm(self, name: str, disk_path: str) -> None:
        validate_name(name)
        self.runner.run(["virsh", "destroy", name])
        result = self.runner.run(["virsh", "undefine", name])
        if result.returncode != 0:
            raise RuntimeError("DRIVER_FAILED")
        disk = Path(disk_path).resolve()
        allowed = Path("/var/lib/sdn/disks").resolve()
        if disk.parent != allowed:
            raise ValueError("INVALID_DISK_PATH")
        disk.unlink(missing_ok=True)

    def inspect_vms(self) -> list[dict[str, object]]:
        result = self.runner.run(["virsh", "list", "--all", "--name"])
        if result.returncode != 0:
            raise RuntimeError("DRIVER_FAILED")
        vms: list[dict[str, object]] = []
        for name in result.stdout.splitlines():
            if not name.strip():
                continue
            validate_name(name)
            state = self.runner.run(["virsh", "domstate", name])
            info = self.runner.run(["virsh", "dominfo", name])
            interfaces = self.runner.run(["virsh", "domiflist", name])
            if state.returncode or info.returncode or interfaces.returncode:
                raise RuntimeError("DRIVER_FAILED")
            details = {
                line.split(":", 1)[0].strip(): line.split(":", 1)[1].strip()
                for line in info.stdout.splitlines()
                if ":" in line
            }
            rows = [
                line.split()
                for line in interfaces.stdout.splitlines()
                if line.strip().startswith(("vnet", "tap"))
            ]
            row = rows[0] if rows else []
            vms.append(
                {
                    "name": name,
                    "state": "running" if state.stdout.strip().lower() == "running" else "shutoff",
                    "mac": row[4] if len(row) > 4 else "",
                    "bridge": row[1] if len(row) > 1 else None,
                    "port": row[0] if row else None,
                    "vcpu": int(details.get("CPU(s)", "1")),
                    "memoire_mo": int(details.get("Max memory", "512 KiB").split()[0]) // 1024,
                }
            )
        return vms
