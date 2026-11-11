from .runner import Runner
from ..validator import validate_name


class OvsDriver:
    def __init__(self, runner: Runner):
        self.runner = runner

    def _run(self, argv: list[str]) -> None:
        result = self.runner.run(argv)
        if result.returncode != 0:
            raise RuntimeError("DRIVER_FAILED")

    def put_bridge(self, name: str, controller_target: str) -> None:
        validate_name(name, maximum=15)
        if not controller_target.startswith("tcp:"):
            raise ValueError("INVALID_CONTROLLER_TARGET")
        self._run(["ovs-vsctl", "--may-exist", "add-br", name])
        self._run(["ovs-vsctl", "set", "bridge", name, "protocols=OpenFlow13"])
        self._run(["ovs-vsctl", "set-fail-mode", name, "secure"])
        self._run(["ovs-vsctl", "set-controller", name, controller_target])

    def delete_bridge(self, name: str) -> None:
        validate_name(name, maximum=15)
        self._run(["ovs-vsctl", "--if-exists", "del-br", name])

    def put_patch(self, bridge_a: str, bridge_b: str) -> None:
        validate_name(bridge_a, maximum=15)
        validate_name(bridge_b, maximum=15)
        left = f"p-{bridge_a}-{bridge_b}"[:15]
        right = f"p-{bridge_b}-{bridge_a}"[:15]
        self._run(
            [
                "ovs-vsctl",
                "--may-exist",
                "add-port",
                bridge_a,
                left,
                "--",
                "set",
                "interface",
                left,
                "type=patch",
                f"options:peer={right}",
            ]
        )
        self._run(
            [
                "ovs-vsctl",
                "--may-exist",
                "add-port",
                bridge_b,
                right,
                "--",
                "set",
                "interface",
                right,
                "type=patch",
                f"options:peer={left}",
            ]
        )

    def delete_patch(self, bridge_a: str, bridge_b: str) -> None:
        validate_name(bridge_a, maximum=15)
        validate_name(bridge_b, maximum=15)
        left = f"p-{bridge_a}-{bridge_b}"[:15]
        right = f"p-{bridge_b}-{bridge_a}"[:15]
        self._run(["ovs-vsctl", "--if-exists", "del-port", bridge_a, left])
        self._run(["ovs-vsctl", "--if-exists", "del-port", bridge_b, right])

    def _value(self, *args: str) -> str:
        result = self.runner.run(["ovs-vsctl", *args])
        if result.returncode != 0:
            raise RuntimeError("DRIVER_FAILED")
        return result.stdout.strip().strip('"')

    def inspect_bridges(self) -> list[dict[str, object]]:
        names = self._value("list-br").splitlines()
        result: list[dict[str, object]] = []
        for name in names:
            validate_name(name, maximum=15)
            ports: list[dict[str, object]] = []
            for port_name in self._value("list-ports", name).splitlines():
                validate_name(port_name, maximum=15)
                port_type = self._value("get", "interface", port_name, "type") or "system"
                peer = self._value("get", "interface", port_name, "options:peer").strip('[]"')
                ofport = self._value("get", "interface", port_name, "ofport")
                ports.append(
                    {
                        "name": port_name,
                        "ofport": int(ofport),
                        "type": port_type,
                        **({"peer": peer} if peer else {}),
                    }
                )
            result.append(
                {
                    "name": name,
                    "dpid": self._value("get", "bridge", name, "datapath_id").strip('[]"'),
                    "controller": self._value("get-controller", name).strip('[]"') or None,
                    "fail_mode": self._value("get", "bridge", name, "fail_mode").strip('[]"'),
                    "protocols": self._value("get", "bridge", name, "protocols")
                    .strip('[]"')
                    .split(", "),
                    "ports": ports,
                }
            )
        return result
