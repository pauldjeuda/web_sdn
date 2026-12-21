"""Contrôleur os-ken contre un VRAI Open vSwitch (espace utilisateur). Ignoré si le laboratoire n'est pas démarré.

Démarrer : `bash scripts/lab/ovs-userspace.sh start`, puis `eval "$(bash scripts/lab/ovs-userspace.sh env)"`.
"""

import http.client
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time

import pytest

TOKEN = "jeton-de-test-0123456789"
COOKIE = "0x53444e0000000042"


def lab_up() -> bool:
    if not shutil.which("ovs-vsctl") or not os.getenv("OVS_RUNDIR"):
        return False
    return subprocess.run(["ovs-vsctl", "--timeout=3", "show"], capture_output=True).returncode == 0


pytestmark = pytest.mark.skipif(not lab_up(), reason="laboratoire OVS non démarré")


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def vsctl(*args: str) -> str:
    return subprocess.run(["ovs-vsctl", *args], check=True, capture_output=True, text=True).stdout


def ofctl(*args: str) -> str:
    return subprocess.run(
        ["ovs-ofctl", "-O", "OpenFlow13", *args], check=True, capture_output=True, text=True
    ).stdout


@pytest.fixture
def lab(tmp_path):
    rest, ofp = free_port(), free_port()
    environment = {
        **os.environ,
        "ADAPTER_TOKEN": TOKEN,
        "CONTROLLER_REST_PORT": str(rest),
        "CONTROLLER_OFP_PORT": str(ofp),
        "CONTROLLER_STATE_FILE": str(tmp_path / "etat.json"),
    }
    process = subprocess.Popen(
        [sys.executable, "-m", "sdn_controller"],
        env=environment,
        cwd=Path(__file__).resolve().parents[2],
        stdout=(tmp_path / "controleur.log").open("w"),
        stderr=subprocess.STDOUT,
    )
    for _ in range(100):
        try:
            socket.create_connection(("127.0.0.1", ofp), timeout=0.2).close()
            break
        except OSError:
            time.sleep(0.1)
    for number, name in ((1, "lab-c1"), (2, "lab-c2")):
        vsctl("--if-exists", "del-br", name)
        vsctl(
            "add-br",
            name,
            "--",
            "set",
            "bridge",
            name,
            "datapath_type=netdev",
            "protocols=OpenFlow13",
            "fail_mode=secure",
            f"other-config:datapath-id=00000000000c000{number}",
            "--",
            "set-controller",
            name,
            f"tcp:127.0.0.1:{ofp}",
        )
    vsctl(
        "add-port",
        "lab-c1",
        "p-c1-c2",
        "--",
        "set",
        "interface",
        "p-c1-c2",
        "type=patch",
        "options:peer=p-c2-c1",
    )
    vsctl(
        "add-port",
        "lab-c2",
        "p-c2-c1",
        "--",
        "set",
        "interface",
        "p-c2-c1",
        "type=patch",
        "options:peer=p-c1-c2",
    )

    def call(method, path, body=None):
        connection = http.client.HTTPConnection("127.0.0.1", rest, timeout=10)
        connection.request(
            method,
            path,
            json.dumps(body) if body is not None else None,
            {"authorization": f"Bearer {TOKEN}"},
        )
        response = connection.getresponse()
        data = response.read()
        return response.status, (json.loads(data) if data else None)

    yield call
    process.terminate()
    process.wait(10)
    for name in ("lab-c1", "lab-c2"):
        vsctl("--if-exists", "del-br", name)


def wait_for(predicate, seconds=40):
    deadline = time.time() + seconds
    while time.time() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.5)
    raise AssertionError("condition non atteinte à temps")


def test_vrais_switchs_flux_meters_et_liens(lab) -> None:
    call = lab
    switches = wait_for(
        lambda: [s for s in call("GET", "/switches")[1] if s["connected"]]
        if len([s for s in call("GET", "/switches")[1] if s["connected"]]) == 2
        else None
    )
    dpids = sorted(s["dpid"] for s in switches)
    assert dpids == ["00000000000c0001", "00000000000c0002"]
    first = dpids[0]
    assert [p["name"] for p in next(s for s in switches if s["dpid"] == first)["ports"]] == [
        "p-c1-c2"
    ]

    flows = call("GET", f"/switches/{first}/flows")[1]
    assert COOKIE not in [f["cookie"] for f in flows]
    assert "0x53444e0000000000" in [f["cookie"] for f in flows]  # flux de base posé au raccordement
    assert all(
        f["cookie"] != "0x0000000000000000" or f["match"].get("eth_type") != 0x88CC for f in flows
    )

    rule = {
        "table_id": 0,
        "priority": 150,
        "match": {"in_port": 1, "ipv4_dst": "10.9.0.0/24", "tcp_dst": 22},
        "actions": [{"type": "drop"}],
    }
    assert call("PUT", f"/switches/{first}/flows/{COOKIE}", rule)[0] == 200
    dump = ofctl("dump-flows", "lab-c1")
    assert (
        "cookie=0x53444e0000000042" in dump and "tp_dst=22" in dump and "nw_dst=10.9.0.0/24" in dump
    )
    observed = {f["cookie"]: f for f in call("GET", f"/switches/{first}/flows")[1]}[COOKIE]
    assert (
        observed["match"] == rule["match"] and observed["actions"] == rule["actions"]
    )  # relecture fidèle

    # Une modification hors plateforme est visible : la valeur voulue n'est pas renvoyée.
    ofctl(
        "mod-flows",
        "--strict",
        "lab-c1",
        "priority=150,tcp,in_port=1,nw_dst=10.9.0.0/24,tp_dst=22,actions=output:1",
    )
    drifted = {f["cookie"]: f for f in call("GET", f"/switches/{first}/flows")[1]}[COOKIE]
    assert drifted["actions"] != rule["actions"]

    assert (
        call("PUT", f"/switches/{first}/flows/{COOKIE}", rule)[0] == 200
    )  # la réapplication corrige
    assert {f["cookie"]: f for f in call("GET", f"/switches/{first}/flows")[1]}[COOKIE][
        "actions"
    ] == rule["actions"]

    assert (
        call("PUT", f"/switches/{first}/meters/7", {"rate_kbps": 2000, "burst_kb": 200})[0] == 200
    )
    assert "meter=7" in ofctl("dump-meters", "lab-c1") and "kbps" in ofctl("dump-meters", "lab-c1")
    assert (
        call("PUT", f"/switches/{first}/meters/7", {"rate_kbps": 3000, "burst_kb": 200})[0] == 200
    )
    assert "rate=3000" in ofctl("dump-meters", "lab-c1")
    assert call("DELETE", f"/switches/{first}/meters/7")[0] == 204

    assert call("DELETE", f"/switches/{first}/flows/{COOKIE}")[0] == 204
    assert "0x53444e0000000042" not in ofctl("dump-flows", "lab-c1")
    assert isinstance(call("GET", f"/switches/{first}/stats/ports")[1], list)

    links = wait_for(lambda: call("GET", "/links")[1])
    assert {links[0]["src"]["dpid"], links[0]["dst"]["dpid"]} == set(dpids)


def test_deconnexion_d_un_switch_est_signalee(lab) -> None:
    call = lab
    wait_for(lambda: len([s for s in call("GET", "/switches")[1] if s["connected"]]) == 2)
    vsctl("del-controller", "lab-c1")
    wait_for(
        lambda: [
            s
            for s in call("GET", "/switches")[1]
            if s["dpid"] == "00000000000c0001" and not s["connected"]
        ]
    )
    assert call("GET", "/switches/00000000000c0001/flows")[0] == 404
