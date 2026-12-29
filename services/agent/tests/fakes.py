"""Système simulé au niveau des commandes : modélise ovs-vsctl et virsh (sous-ensemble utilisé)."""

import json
from pathlib import Path
from xml.etree import ElementTree as ET

from sdn_agent.drivers.runner import Result


def ovs_json(headings: list[str], rows: list[list[object]]) -> str:
    return json.dumps({"data": rows, "headings": headings})


class FakeSystem:
    def __init__(self, tmp_path: Path) -> None:
        self.calls: list[list[str]] = []
        self.bridges: dict[str, dict[str, object]] = {}
        self.ports: dict[str, dict[str, dict[str, object]]] = {}
        self.domains: dict[str, dict[str, object]] = {}
        self.disks = tmp_path
        self.cloud_init_inputs: dict[str, str] = {}
        self.fail_on: str | None = None

    def run(self, argv: list[str], timeout: float = 30.0) -> Result:
        self.calls.append(argv)
        if self.fail_on and self.fail_on in argv:
            return Result(1, "", "forced failure")
        try:
            if argv[0] == "ovs-vsctl":
                return Result(0, self.ovs(argv[1:]), "")
            if argv[0] == "virsh":
                return Result(0, self.virsh(argv[1:]), "")
            if argv[0] == "qemu-img":
                Path(argv[argv.index("-b") + 2]).write_text("disk")
                return Result(0, "", "")
            if argv[0] == "genisoimage":
                grafts = argv[argv.index("-graft-points") + 1 :]
                self.cloud_init_inputs = {
                    filename: Path(path).read_text(encoding="utf-8")
                    for filename, path in (item.split("=", 1) for item in grafts)
                }
                Path(argv[argv.index("-output") + 1]).write_bytes(b"fake iso")
                return Result(0, "", "")
        except KeyError as error:
            return Result(1, "", f"error: failed to get domain {error}")
        return Result(1, "", "unknown command")

    # --- ovs-vsctl -------------------------------------------------------------------------
    def ovs(self, args: list[str]) -> str:
        if args[0] == "br-exists":
            if args[1] not in self.bridges:
                raise KeyError(args[1])
            return ""
        if args[0] == "list-br":
            return "\n".join(self.bridges)
        if args[0] == "list-ports":
            return "\n".join(self.ports[args[1]])
        if args[0] == "get-controller":
            return str(self.bridges[args[1]].get("controller", ""))
        if "list" in args and "Interface" in args:
            rows = []
            for bridge_ports in self.ports.values():
                for name, port in bridge_ports.items():
                    options = ["map", [["peer", port["peer"]]]] if "peer" in port else ["map", []]
                    rows.append(
                        [
                            name,
                            port["ofport"],
                            port["type"],
                            options,
                            port.get("mac", ["set", []]),
                            "up",
                        ]
                    )
            return ovs_json(["name", "ofport", "type", "options", "mac_in_use", "link_state"], rows)
        if "find" in args and "Bridge" in args:
            name = args[-1].removeprefix("name=")
            bridge = self.bridges[name]
            return ovs_json(
                ["datapath_id", "fail_mode", "protocols", "controller"],
                [
                    [
                        bridge.get("dpid", "0000000000000099"),
                        bridge.get("fail_mode", "secure"),
                        ["set", [bridge.get("protocols", "OpenFlow13")]],
                        ["set", []],
                    ]
                ],
            )
        # Commandes d'écriture composées : segments séparés par "--".
        segments: list[list[str]] = [[]]
        for item in args:
            if item == "--":
                segments.append([])
            else:
                segments[-1].append(item)
        for segment in segments:
            self.write(segment)
        return ""

    def write(self, segment: list[str]) -> None:
        words = [w for w in segment if w not in {"--may-exist", "--if-exists"}]
        if not words:
            return
        if words[0] == "add-br":
            self.bridges.setdefault(words[1], {})
            self.ports.setdefault(words[1], {})
        elif words[0] == "del-br":
            self.bridges.pop(words[1], None)
            self.ports.pop(words[1], None)
        elif words[0] == "set" and words[1] == "bridge":
            for assignment in words[3:]:
                key, _, value = assignment.partition("=")
                self.bridges[words[2]]["dpid" if key == "other-config:datapath-id" else key] = value
        elif words[0] == "set-controller":
            self.bridges[words[1]]["controller"] = words[2]
        elif words[0] == "add-port":
            index = sum(len(p) for p in self.ports.values()) + 1
            self.ports[words[1]].setdefault(words[2], {"ofport": index, "type": "", "mac": ""})
        elif words[0] == "del-port":
            self.ports.get(words[1], {}).pop(words[2], None)
        elif words[0] == "set" and words[1] == "interface":
            port = next(p[words[2]] for p in self.ports.values() if words[2] in p)
            for assignment in words[3:]:
                key, _, value = assignment.partition("=")
                if key == "type":
                    port["type"] = value
                elif key == "options:peer":
                    port["peer"] = value

    # --- virsh ------------------------------------------------------------------------------
    def virsh(self, args: list[str]) -> str:
        verb = args[0]
        if verb == "define":
            root = ET.parse(args[1]).getroot()
            name = root.findtext("name") or ""
            iface = root.find("devices/interface")
            assert iface is not None
            self.domains[name] = {
                "uuid": root.findtext("uuid"),
                "state": "shut off",
                "vcpu": root.findtext("vcpu"),
                "mem": int(root.findtext("memory") or 0) * 1024,
                "iface": self.iface(iface),
                "xml": root,
            }
            return ""
        if verb == "list":
            return "\n".join(self.domains) + "\n"
        name = args[1]
        domain = self.domains[name]
        if verb == "domstate":
            return str(domain["state"]) + "\n"
        if verb == "start":
            domain["state"] = "running"
        elif verb == "vncdisplay":
            return "127.0.0.1:0\n"
        elif verb in {"shutdown", "destroy"}:
            domain["state"] = "shut off"
        elif verb == "undefine":
            del self.domains[name]
        elif verb == "dominfo":
            return f"Name: {name}\nUUID: {domain['uuid']}\nCPU(s): {domain['vcpu']}\nMax memory: {domain['mem'] // 1024} KiB\n"
        elif verb == "domiflist":
            head = " Interface   Type     Source   Model   MAC\n" + "-" * 50 + "\n"
            iface = domain["iface"]
            if not iface:
                return head
            return head + f" {iface['port']}  bridge  {iface['bridge']}  virtio  {iface['mac']}\n"
        elif verb == "detach-interface":
            domain["iface"] = None
        elif verb == "attach-device":
            domain["iface"] = self.iface(ET.parse(args[2]).getroot())
        return ""

    @staticmethod
    def iface(element: ET.Element) -> dict[str, str]:
        return {
            "bridge": element.find("source").attrib["bridge"],  # type: ignore[union-attr]
            "mac": element.find("mac").attrib["address"],  # type: ignore[union-attr]
            "port": element.find("target").attrib["dev"],  # type: ignore[union-attr]
        }
