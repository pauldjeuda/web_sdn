"""Deux implémentations du contrat `infra.yaml` : mémoire (démonstration) et système réel."""

from datetime import datetime, timezone
from typing import Protocol

from .drivers.libvirt_driver import LibvirtDriver, build_domain_xml
from .drivers.ovs_driver import OvsDriver
from .validator import validate_name


class NotFound(Exception):
    """La ressource demandée (pont, machine) n'existe pas."""


class Backend(Protocol):
    def health(self) -> dict[str, object]: ...
    def inspect(self) -> dict[str, object]: ...
    def put_bridge(self, name: str, spec: dict[str, object]) -> None: ...
    def delete_bridge(self, name: str) -> None: ...
    def put_link(self, name: str, spec: dict[str, str]) -> None: ...
    def delete_link(self, name: str, port_a: str, port_b: str) -> None: ...
    def put_vm(self, name: str, spec: dict[str, object]) -> None: ...
    def vm_action(self, name: str, action: str) -> None: ...
    def delete_vm(self, name: str) -> None: ...
    def attach(self, name: str, bridge: str, port: str, mac: str | None) -> None: ...
    def detach(self, name: str) -> None: ...
    def console_port(self, name: str) -> int: ...


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


class MemoryBackend:
    """Émule le système : mêmes réponses que le mode réel, sans toucher à la machine."""

    def __init__(self) -> None:
        self.bridges: dict[str, dict[str, object]] = {}
        self.vms: dict[str, dict[str, object]] = {}
        self.serial = 0

    def health(self) -> dict[str, object]:
        return {
            "status": "ok",
            "version": "0.2.0",
            "mode": "simulated",
            "libvirt": False,
            "ovs": False,
        }

    def _ports(self, bridge: str) -> list[dict[str, object]]:
        return self.bridges[bridge]["ports"]  # type: ignore[return-value]

    def _next_port(self, bridge: str) -> int:
        return max((int(p["port_no"]) for p in self._ports(bridge)), default=0) + 1  # type: ignore[call-overload]

    def inspect(self) -> dict[str, object]:
        return {
            "bridges": [dict(b) for b in self.bridges.values()],
            "vms": [
                {k: v for k, v in vm.items() if k not in {"port_no"}} for vm in self.vms.values()
            ],
            "collected_at": now(),
        }

    def put_bridge(self, name: str, spec: dict[str, object]) -> None:
        if name in self.bridges:
            return
        self.serial += 1
        self.bridges[name] = {
            "name": name,
            "dpid": str(spec.get("dpid") or f"{self.serial:016x}"),
            "controller": spec["controller_target"],
            "fail_mode": spec["fail_mode"],
            "protocols": [spec["protocols"]],
            "ports": [],
        }

    def delete_bridge(self, name: str) -> None:
        self.bridges.pop(name, None)
        for vm in self.vms.values():
            if vm["bridge"] == name:
                vm["bridge"] = vm["port"] = None

    def put_link(self, name: str, spec: dict[str, str]) -> None:
        a, b = spec["bridge_a"], spec["bridge_b"]
        if a not in self.bridges or b not in self.bridges or a == b:
            raise NotFound("BRIDGE_NOT_FOUND")
        for bridge, port, peer in (
            (a, spec["port_a"], spec["port_b"]),
            (b, spec["port_b"], spec["port_a"]),
        ):
            if not any(p["name"] == port for p in self._ports(bridge)):
                self._ports(bridge).append(
                    {
                        "port_no": self._next_port(bridge),
                        "name": port,
                        "mac": "",
                        "state": "up",
                        "type": "patch",
                        "peer": peer,
                    }
                )

    def delete_link(self, name: str, port_a: str, port_b: str) -> None:
        for bridge in self.bridges.values():
            bridge["ports"] = [p for p in bridge["ports"] if p["name"] not in {port_a, port_b}]  # type: ignore[attr-defined]

    def put_vm(self, name: str, spec: dict[str, object]) -> None:
        bridge = str(spec["bridge"])
        if bridge not in self.bridges:
            raise NotFound("BRIDGE_NOT_FOUND")
        previous = self.vms.get(name)
        port = str(spec["port_name"])
        self.vms[name] = {
            "id": previous["id"] if previous else str(spec["id"]),
            "name": name,
            "state": previous["state"] if previous else "defined",
            "mac": str(spec["mac"]).lower(),
            "bridge": bridge,
            "port": port,
            "vcpu": spec["vcpu"],
            "memoire_mo": spec["memoire_mo"],
        }
        if not any(p["name"] == port for p in self._ports(bridge)):
            self._ports(bridge).append(
                {
                    "port_no": self._next_port(bridge),
                    "name": port,
                    "mac": str(spec["mac"]).lower(),
                    "state": "up",
                    "type": "vm",
                }
            )

    def vm_action(self, name: str, action: str) -> None:
        if name not in self.vms:
            raise NotFound("VM_NOT_FOUND")
        self.vms[name]["state"] = "running" if action == "start" else "shutoff"

    def _drop_port(self, vm: dict[str, object]) -> None:
        if vm.get("bridge") in self.bridges:
            bridge = self.bridges[str(vm["bridge"])]
            bridge["ports"] = [p for p in bridge["ports"] if p["name"] != vm.get("port")]  # type: ignore[attr-defined]

    def delete_vm(self, name: str) -> None:
        vm = self.vms.pop(name, None)
        if vm:
            self._drop_port(vm)

    def attach(self, name: str, bridge: str, port: str, mac: str | None) -> None:
        vm = self.vms.get(name)
        if vm is None or bridge not in self.bridges:
            raise NotFound("NOT_FOUND")
        self._drop_port(vm)
        vm["bridge"], vm["port"] = bridge, port
        self._ports(bridge).append(
            {
                "port_no": self._next_port(bridge),
                "name": port,
                "mac": vm["mac"],
                "state": "up",
                "type": "vm",
            }
        )

    def detach(self, name: str) -> None:
        vm = self.vms.get(name)
        if vm:
            self._drop_port(vm)
            vm["bridge"] = vm["port"] = None

    def console_port(self, name: str) -> int:
        raise NotFound("CONSOLE_UNAVAILABLE")


class RealBackend:
    """Pilote Open vSwitch et libvirt par les commandes autorisées uniquement (aucune coque)."""

    def __init__(
        self,
        ovs: OvsDriver,
        libvirt: LibvirtDriver,
        images_dir: str,
        ovs_available: bool,
        virsh_available: bool,
        default_controller: str,
    ) -> None:
        self.ovs, self.libvirt, self.images_dir = ovs, libvirt, images_dir
        self.ovs_available, self.virsh_available = ovs_available, virsh_available
        self.default_controller = default_controller

    def health(self) -> dict[str, object]:
        ok = self.ovs_available and self.virsh_available
        return {
            "status": "ok" if ok else "degraded",
            "version": "0.2.0",
            "mode": "real",
            "libvirt": self.virsh_available,
            "ovs": self.ovs_available,
        }

    def inspect(self) -> dict[str, object]:
        return {
            "bridges": self.ovs.inspect_bridges(),
            "vms": self.libvirt.inspect_vms() if self.virsh_available else [],
            "collected_at": now(),
        }

    def put_bridge(self, name: str, spec: dict[str, object]) -> None:
        self.ovs.put_bridge(
            name,
            str(spec.get("controller_target") or self.default_controller),
            dpid=str(spec["dpid"]) if spec.get("dpid") else None,
            fail_mode=str(spec["fail_mode"]),
            protocols=str(spec["protocols"]),
        )

    def delete_bridge(self, name: str) -> None:
        self.ovs.delete_bridge(name)

    def put_link(self, name: str, spec: dict[str, str]) -> None:
        for bridge in (spec["bridge_a"], spec["bridge_b"]):
            if not self.ovs.bridge_exists(bridge):
                raise NotFound("BRIDGE_NOT_FOUND")
        self.ovs.put_patch(spec["bridge_a"], spec["port_a"], spec["bridge_b"], spec["port_b"])

    def delete_link(self, name: str, port_a: str, port_b: str) -> None:
        # Le pont de chaque port patch n'est pas connu : on relit l'état OVS.
        owners: dict[str, str] = {}
        for bridge in self.ovs.inspect_bridges():
            for port in bridge["ports"]:  # type: ignore[attr-defined]
                owners[str(port["name"])] = str(bridge["name"])
        if port_a in owners and port_b in owners:
            self.ovs.delete_patch(owners[port_a], port_a, owners[port_b], port_b)

    def put_vm(self, name: str, spec: dict[str, object]) -> None:
        bridge = str(spec["bridge"])
        if not self.ovs.bridge_exists(bridge):
            raise NotFound("BRIDGE_NOT_FOUND")
        if self.libvirt.exists(name):
            return  # idempotent : une machine existante n'est ni redéfinie ni écrasée
        image = str(spec["image"])
        base = f"{self.images_dir}/{image if image.endswith('.qcow2') else image + '.qcow2'}"
        disk = self.libvirt.disk_path(name)
        self.libvirt.create_disk(base, disk, int(str(spec["disque_go"])))
        cloud_init = self.libvirt.create_cloud_init(
            name,
            str(spec["id"]),
            str(spec["mac"]).lower(),
            str(spec["ip"]) if spec.get("ip") is not None else None,
        )
        xml = build_domain_xml(
            name,
            int(str(spec["vcpu"])),
            int(str(spec["memoire_mo"])),
            disk,
            bridge,
            str(spec["mac"]).lower(),
            str(spec["port_name"]),
            uuid=str(spec["id"]),
            cloud_init_path=cloud_init,
        )
        self.libvirt.define_vm(xml)

    def vm_action(self, name: str, action: str) -> None:
        if not self.libvirt.exists(name):
            raise NotFound("VM_NOT_FOUND")
        (self.libvirt.start_vm if action == "start" else self.libvirt.stop_vm)(name)

    def delete_vm(self, name: str) -> None:
        validate_name(name)
        self.libvirt.delete_vm(name)

    def attach(self, name: str, bridge: str, port: str, mac: str | None) -> None:
        if not self.libvirt.exists(name) or not self.ovs.bridge_exists(bridge):
            raise NotFound("NOT_FOUND")
        known = self.libvirt.interface_macs(name)
        chosen = (mac or (known[0] if known else "")).lower()
        if not chosen:
            raise ValueError("MAC_REQUIRED")
        self.libvirt.detach_interface(name)
        self.libvirt.attach_interface(name, bridge, chosen, port)

    def detach(self, name: str) -> None:
        if self.libvirt.exists(name):
            self.libvirt.detach_interface(name)

    def console_port(self, name: str) -> int:
        if not self.libvirt.exists(name) or self.libvirt.state(name) != "running":
            raise NotFound("VM_NOT_RUNNING")
        return self.libvirt.console_port(name)
