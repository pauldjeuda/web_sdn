import json
import re
from typing import Any

from ..validator import validate_name
from .runner import Runner

DPID = re.compile(r"^[0-9a-f]{16}$")


def parse_ovs_json(text: str) -> list[dict[str, Any]]:
    """Convertit la sortie `--format=json` d'ovs-vsctl en liste de lignes nommées."""
    document = json.loads(text)
    headings: list[str] = document["headings"]
    rows: list[dict[str, Any]] = []
    for data in document["data"]:
        rows.append(
            {heading: ovs_value(value) for heading, value in zip(headings, data, strict=True)}
        )
    return rows


def ovs_value(value: Any) -> Any:
    """Décode les types composés OVSDB : ["map", [[k, v]]], ["set", [..]], ["uuid", ".."]."""
    if isinstance(value, list) and len(value) == 2:
        kind, content = value
        if kind == "map":
            return {key: ovs_value(item) for key, item in content}
        if kind == "set":
            return [ovs_value(item) for item in content]
        if kind == "uuid":
            return str(content)
    return value


class OvsDriver:
    def __init__(self, runner: Runner, datapath_type: str | None = None):
        self.runner = runner
        # « netdev » = datapath en espace utilisateur (laboratoire sans module noyau) ; vide = noyau.
        self.datapath_type = datapath_type or None

    def _run(self, argv: list[str]) -> str:
        result = self.runner.run(argv)
        if result.returncode != 0:
            raise RuntimeError("DRIVER_FAILED")
        return result.stdout.strip()

    def bridge_exists(self, name: str) -> bool:
        validate_name(name, maximum=15)
        return self.runner.run(["ovs-vsctl", "br-exists", name]).returncode == 0

    def put_bridge(
        self,
        name: str,
        controller_target: str,
        *,
        dpid: str | None = None,
        fail_mode: str = "secure",
        protocols: str = "OpenFlow13",
    ) -> None:
        validate_name(name, maximum=15)
        if not controller_target.startswith("tcp:") and not controller_target.startswith("ssl:"):
            raise ValueError("INVALID_CONTROLLER_TARGET")
        if dpid is not None and not DPID.fullmatch(dpid):
            raise ValueError("INVALID_DPID")
        # Une seule transaction : le pont n'est jamais visible à moitié configuré.
        argv = [
            "ovs-vsctl",
            "--may-exist",
            "add-br",
            name,
            "--",
            "set",
            "bridge",
            name,
            f"protocols={protocols}",
            f"fail_mode={fail_mode}",
        ]
        if dpid:
            argv.append(f"other-config:datapath-id={dpid}")
        if self.datapath_type:
            argv.append(f"datapath_type={self.datapath_type}")
        argv += ["--", "set-controller", name, controller_target]
        self._run(argv)

    def delete_bridge(self, name: str) -> None:
        validate_name(name, maximum=15)
        self._run(["ovs-vsctl", "--if-exists", "del-br", name])

    def put_patch(self, bridge_a: str, port_a: str, bridge_b: str, port_b: str) -> None:
        for item in (bridge_a, bridge_b):
            validate_name(item, maximum=15)
        for item in (port_a, port_b):
            validate_name(item, maximum=15)
        self._run(
            [
                "ovs-vsctl",
                "--may-exist",
                "add-port",
                bridge_a,
                port_a,
                "--",
                "set",
                "interface",
                port_a,
                "type=patch",
                f"options:peer={port_b}",
                "--",
                "--may-exist",
                "add-port",
                bridge_b,
                port_b,
                "--",
                "set",
                "interface",
                port_b,
                "type=patch",
                f"options:peer={port_a}",
            ]
        )

    def delete_patch(self, bridge_a: str, port_a: str, bridge_b: str, port_b: str) -> None:
        for item in (bridge_a, bridge_b, port_a, port_b):
            validate_name(item, maximum=15)
        self._run(
            [
                "ovs-vsctl",
                "--if-exists",
                "del-port",
                bridge_a,
                port_a,
                "--",
                "--if-exists",
                "del-port",
                bridge_b,
                port_b,
            ]
        )

    def inspect_bridges(self) -> list[dict[str, object]]:
        names = [line for line in self._run(["ovs-vsctl", "list-br"]).splitlines() if line]
        interfaces = parse_ovs_json(
            self._run(
                [
                    "ovs-vsctl",
                    "--format=json",
                    "--columns=name,ofport,type,options,mac_in_use,link_state",
                    "list",
                    "Interface",
                ]
            )
        )
        by_name = {item["name"]: item for item in interfaces}
        bridges: list[dict[str, object]] = []
        for name in names:
            validate_name(name, maximum=15)
            row = parse_ovs_json(
                self._run(
                    [
                        "ovs-vsctl",
                        "--format=json",
                        "--columns=datapath_id,fail_mode,protocols,controller",
                        "find",
                        "Bridge",
                        f"name={name}",
                    ]
                )
            )[0]
            controllers = self._run(["ovs-vsctl", "get-controller", name]).splitlines()
            ports: list[dict[str, object]] = []
            for port in self._run(["ovs-vsctl", "list-ports", name]).splitlines():
                iface = by_name.get(port)
                if not iface or not isinstance(iface["ofport"], int) or iface["ofport"] < 1:
                    continue
                options = iface["options"] if isinstance(iface["options"], dict) else {}
                entry: dict[str, object] = {
                    "port_no": iface["ofport"],
                    "name": port,
                    "mac": iface["mac_in_use"] if isinstance(iface["mac_in_use"], str) else "",
                    "state": "up" if iface["link_state"] == "up" else "down",
                    "type": "patch" if iface["type"] == "patch" else "vm",
                }
                if "peer" in options:
                    entry["peer"] = options["peer"]
                ports.append(entry)
            protocols = (
                row["protocols"] if isinstance(row["protocols"], list) else [row["protocols"]]
            )
            bridges.append(
                {
                    "name": name,
                    "dpid": str(row["datapath_id"] or "").lower(),
                    "controller": controllers[0] if controllers else None,
                    "fail_mode": row["fail_mode"] or "standalone",
                    "protocols": [item for item in protocols if item],
                    "ports": ports,
                }
            )
        return bridges
