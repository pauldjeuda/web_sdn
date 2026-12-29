from collections.abc import Callable
import ipaddress
import os
from pathlib import Path
import re
import secrets
import stat
import tempfile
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
    cloud_init_path: str | None = None,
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
    features = ET.SubElement(domain, "features")
    ET.SubElement(features, "acpi")
    devices = ET.SubElement(domain, "devices")
    disk = ET.SubElement(devices, "disk", {"type": "file", "device": "disk"})
    ET.SubElement(disk, "driver", {"name": "qemu", "type": "qcow2"})
    ET.SubElement(disk, "source", {"file": disk_path})
    ET.SubElement(disk, "target", {"dev": "vda", "bus": "virtio"})
    if cloud_init_path:
        seed = ET.SubElement(devices, "disk", {"type": "file", "device": "disk"})
        ET.SubElement(seed, "driver", {"name": "qemu", "type": "raw"})
        ET.SubElement(seed, "source", {"file": cloud_init_path})
        ET.SubElement(seed, "target", {"dev": "vdb", "bus": "virtio"})
        ET.SubElement(seed, "readonly")
    devices.append(interface_xml(bridge, mac, port))
    graphics = ET.SubElement(
        devices,
        "graphics",
        {"type": "vnc", "port": "-1", "autoport": "yes", "listen": "127.0.0.1"},
    )
    ET.SubElement(graphics, "listen", {"type": "address", "address": "127.0.0.1"})
    video = ET.SubElement(devices, "video")
    ET.SubElement(video, "model", {"type": "vga", "heads": "1", "primary": "yes"})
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

    def cloud_init_path(self, name: str) -> str:
        validate_name(name)
        return str(Path(self.disks_dir) / f"{name}-cidata.iso")

    def vm_password(self) -> str:
        path = Path(self.disks_dir) / ".vm-password"
        path.parent.mkdir(parents=True, exist_ok=True)
        no_follow = getattr(os, "O_NOFOLLOW", 0)
        try:
            descriptor = os.open(
                path,
                os.O_WRONLY | os.O_CREAT | os.O_EXCL | no_follow,
                0o600,
            )
        except FileExistsError:
            try:
                descriptor = os.open(path, os.O_RDONLY | no_follow)
                with os.fdopen(descriptor, "r", encoding="ascii") as handle:
                    if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
                        raise RuntimeError("VM_PASSWORD_INVALID")
                    os.fchmod(handle.fileno(), 0o600)
                    password = handle.read(256).strip()
            except (OSError, UnicodeError) as error:
                raise RuntimeError("VM_PASSWORD_INVALID") from error
            if not re.fullmatch(r"[A-Za-z0-9_-]{32,}", password):
                raise RuntimeError("VM_PASSWORD_INVALID")
            return password
        except OSError as error:
            raise RuntimeError("VM_PASSWORD_INVALID") from error
        password = secrets.token_urlsafe(32)
        with os.fdopen(descriptor, "w", encoding="ascii") as handle:
            handle.write(password + "\n")
            os.fchmod(handle.fileno(), 0o600)
        return password

    def create_cloud_init(self, name: str, instance_id: str, mac: str, ip: str | None) -> str:
        validate_name(name)
        password = self.vm_password()
        user_data = "\n".join(
            (
                "#cloud-config",
                "users:",
                "  - default",
                "  - name: sdn",
                "    gecos: Atelier SDN",
                "    shell: /bin/bash",
                "    lock_passwd: false",
                f'    plain_text_passwd: "{password}"',
                "chpasswd:",
                "  expire: false",
                "",
            )
        )
        meta_data = f"instance-id: {instance_id}\nlocal-hostname: {name}\n"
        network_config = ""
        if ip is not None:
            address = ipaddress.IPv4Address(ip)
            normalized_mac = mac.lower()
            network_config = "\n".join(
                (
                    "version: 2",
                    "ethernets:",
                    "  lan0:",
                    "    match:",
                    f'      macaddress: "{normalized_mac}"',
                    "    set-name: eth0",
                    "    dhcp4: false",
                    f'    addresses: ["{address}/24"]',
                    "",
                )
            )

        target = Path(self.cloud_init_path(name))
        target.unlink(missing_ok=True)
        with tempfile.TemporaryDirectory(prefix=f".{name}-cidata-", dir=self.disks_dir) as folder:
            source = Path(folder)
            inputs = {
                "user-data": user_data,
                "meta-data": meta_data,
                "network-config": network_config,
            }
            arguments = [
                "genisoimage",
                "-quiet",
                "-output",
                str(target),
                "-volid",
                "cidata",
                "-joliet",
                "-rock",
                "-graft-points",
            ]
            for filename, content in inputs.items():
                path = source / filename
                path.write_text(content, encoding="utf-8")
                arguments.append(f"{filename}={path}")
            self._run(arguments)
        if not target.is_file():
            raise RuntimeError("DRIVER_FAILED")
        os.chmod(target, 0o640)
        return str(target)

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
        Path(self.cloud_init_path(name)).unlink(missing_ok=True)

    def console_port(self, name: str) -> int:
        validate_name(name)
        output = self._run(["virsh", "vncdisplay", name]).strip()
        match = re.fullmatch(r"(?:127\.0\.0\.1)?:(\d+)", output)
        if not match:
            raise RuntimeError("VNC_DISPLAY_INVALID")
        display = int(match.group(1))
        port = display if display >= 5900 else 5900 + display
        if not 5900 <= port <= 65535:
            raise RuntimeError("VNC_DISPLAY_INVALID")
        return port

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
